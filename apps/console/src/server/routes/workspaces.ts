import { Hono } from "hono";
import { actAs, q } from "@neuvex/sql";
import { SAMPLE_PRIMITIVES, SAMPLE_SCENARIOS } from "../../shared/inboxly.js";
import { can } from "../../shared/roles.js";
import { requireUser, type AppEnv } from "../auth.js";
import { REGIONS, activity, checkThroughGateway, registerTestBenchKey } from "../services.js";
import { HttpError, badRequest, forbidden, iso, pgCode, randomHex, text } from "../util.js";

export const SLUG = /^[a-z0-9]([a-z0-9-]{1,38}[a-z0-9])$/;
const RESERVED = new Set(["admin", "api", "app", "console", "neuvex", "www", "mail", "docs", "status", "inboxly-demo"]);
export const WORKSPACE_LIMIT = 3;

const toWorkspace = (r: Record<string, unknown>) => ({
  id: String(r.vendor_id),
  slug: String(r.slug),
  name: String(r.name),
  region: (r.region as string | null) ?? null,
  provisionStatus: String(r.provision_status),
  role: String(r.role),
  isSample: Boolean(r.is_sample),
  members: Number(r.members),
  owners: Number(r.owners),
  createdAt: iso(r.created_at),
});

export const workspaces = new Hono<AppEnv>();

workspaces.get("/api/workspaces", requireUser, async (c) => {
  const rows = await c.get("deps").db.query(q("SELECT * FROM console.user_workspaces($1)", c.get("user").id));
  return c.json({ workspaces: rows.map(toWorkspace), limit: WORKSPACE_LIMIT, regions: REGIONS });
});

workspaces.post("/api/workspaces", requireUser, async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = text(body.name, "Workspace name", { max: 80 });
  const slug = text(body.slug, "Short name", { max: 40 }).toLowerCase();
  if (!SLUG.test(slug)) throw badRequest("The short name can use lower-case letters, numbers and hyphens, 3 to 40 characters, starting and ending with a letter or number.");
  if (RESERVED.has(slug) || slug.startsWith("inboxly-sample")) throw new HttpError(409, "That short name is reserved. Choose another.", "slug_taken");
  const region = typeof body.region === "string" ? body.region : REGIONS[0].id;
  if (!REGIONS.some((r) => r.id === region)) throw badRequest("Choose Singapore, US East or Frankfurt.");

  const { db } = c.get("deps");
  const user = c.get("user");
  const mine = await db.query(q("SELECT * FROM console.user_workspaces($1)", user.id));
  const owned = mine.filter((w) => w.role === "owner" && !w.is_sample).length;
  if (owned >= WORKSPACE_LIMIT) {
    throw new HttpError(409, `During the beta each person can create up to ${WORKSPACE_LIMIT} workspaces. Delete one to make another; the sample doesn't count.`, "limit_reached");
  }

  const id = crypto.randomUUID();
  try {
    await db.transaction([
      actAs(id),
      q("INSERT INTO control.vendors (id, slug, name, region) VALUES ($1, $2, $3, $4)", id, slug, name, region),
      q("INSERT INTO console.workspaces (vendor_id, is_sample, created_by) VALUES ($1, false, $2)", id, user.id),
      q("INSERT INTO console.memberships (vendor_id, user_id, role) VALUES ($1, $2, 'owner')", id, user.id),
      await registerTestBenchKey(c.env, id),
      activity(c, "workspace.created", `Created the workspace ${name} (${slug}).`, id),
    ]);
  } catch (err) {
    if (pgCode(err) === "23505") throw new HttpError(409, "That short name is taken. Choose another.", "slug_taken");
    throw err;
  }
  return c.json({ id, slug, provisioning: c.get("deps").provision !== null }, 201);
});

workspaces.post("/api/workspaces/sample", requireUser, async (c) => {
  const { db } = c.get("deps");
  const user = c.get("user");
  const mine = await db.query(q("SELECT * FROM console.user_workspaces($1)", user.id));
  const existing = mine.find((w) => w.is_sample && w.role === "owner");
  if (existing) return c.json({ id: String(existing.vendor_id), existing: true });

  const id = crypto.randomUUID();
  const slug = `inboxly-sample-${randomHex(4)}`;
  const data = JSON.stringify(SAMPLE_PRIMITIVES);
  await db.transaction([
    actAs(id),
    q("INSERT INTO control.vendors (id, slug, name) VALUES ($1, $2, 'Inboxly (sample)')", id, slug),
    q("INSERT INTO console.workspaces (vendor_id, is_sample, created_by) VALUES ($1, true, $2)", id, user.id),
    q("INSERT INTO console.memberships (vendor_id, user_id, role) VALUES ($1, $2, 'owner')", id, user.id),
    q(
      `WITH p AS (
         INSERT INTO control.primitives (vendor_id, name, description)
         SELECT $1, x.name, x.description FROM jsonb_to_recordset($2::jsonb) AS x(name text, description text)
         RETURNING id, name)
       INSERT INTO control.contract_versions (vendor_id, primitive_id, version, rules)
       SELECT $1, p.id, 1, x.rules FROM p JOIN jsonb_to_recordset($2::jsonb) AS x(name text, rules jsonb) ON x.name = p.name`,
      id,
      data,
    ),
    q(
      `INSERT INTO console.publications (vendor_id, primitive_id, version, publisher_name, note)
       SELECT $1, id, 1, 'Neuvex sample', 'The sample contract, the same as in the Playground.'
       FROM control.primitives WHERE vendor_id = $1`,
      id,
    ),
    q(
      `INSERT INTO console.primitive_sources (vendor_id, primitive_id, method, path, operation_id, response_fields)
       SELECT $1, p.id, x.method, x.path, x."operationId", ARRAY(SELECT jsonb_array_elements_text(x."responseFields"))
       FROM control.primitives p
       JOIN jsonb_to_recordset($2::jsonb) AS x(name text, method text, path text, "operationId" text, "responseFields" jsonb)
         ON x.name = p.name
       WHERE p.vendor_id = $1`,
      id,
      data,
    ),
    await registerTestBenchKey(c.env, id),
    activity(c, "workspace.created", "Added the Inboxly sample.", id),
  ]);

  // The Playground's scenarios through the real gateway, so the audit log, usage and
  // checkpoints start with real decisions. The sample works without them.
  if (c.get("deps").gateway) await Promise.allSettled(SAMPLE_SCENARIOS.map((s) => checkThroughGateway(c, id, s)));
  return c.json({ id, existing: false }, 201);
});

// ---------------------------------------------------------------- one workspace

export const workspace = new Hono<AppEnv>();

workspace.get("/api/w/:wid", async (c) => {
  const ws = c.get("ws");
  const audit = can(ws.role, "audit.read");
  const [, counts, recent] = await c.get("deps").db.transaction([
    actAs(ws.id),
    q(
      `SELECT
         (SELECT count(*)::int FROM control.primitives) AS primitives,
         (SELECT count(DISTINCT primitive_id)::int FROM control.contract_versions) AS published,
         (SELECT count(*)::int FROM console.key_details WHERE kind = 'user') AS keys,
         (SELECT count(*)::int FROM audit.events e JOIN console.key_details d ON d.key_id = e.key_id AND d.kind = 'user') AS key_calls,
         (SELECT count(*)::int FROM console.memberships) AS members`,
    ),
    audit
      ? q(
          `SELECT id, ts, primitive, action, decision, reason, end_user_ref, contract_version, latency_ms
           FROM audit.events ORDER BY ts DESC, id DESC LIMIT 8`,
        )
      : q("SELECT 1 WHERE false"),
  ]);
  const n = counts?.[0] ?? {};
  return c.json({
    workspace: ws,
    regions: REGIONS,
    provisioningAvailable: c.get("deps").provision !== null,
    gatewayUrl: c.env.GATEWAY_PUBLIC_URL ?? "https://neuvex-gateway.neuvex.workers.dev",
    checklist: {
      connected: Number(n.primitives) > 0,
      published: Number(n.published) > 0,
      key: Number(n.keys) > 0,
      call: Number(n.key_calls) > 0,
    },
    counts: { primitives: Number(n.primitives), published: Number(n.published), keys: Number(n.keys), members: Number(n.members) },
    recent: (recent ?? []).map((r) => ({ ...r, id: String(r.id), ts: iso(r.ts) })),
  });
});

workspace.patch("/api/w/:wid", async (c) => {
  const ws = c.get("ws");
  if (!can(ws.role, "settings.edit")) throw forbidden();
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = text(body.name, "Workspace name", { max: 80 });
  await c.get("deps").db.transaction([
    actAs(ws.id),
    q("UPDATE control.vendors SET name = $2, updated_at = now() WHERE id = $1", ws.id, name),
    activity(c, "workspace.renamed", `Renamed the workspace from ${ws.name} to ${name}.`),
  ]);
  return c.json({ ok: true });
});

workspace.delete("/api/w/:wid", async (c) => {
  const ws = c.get("ws");
  if (!can(ws.role, "workspace.delete")) throw forbidden("Only an owner can delete the workspace.");
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  if (body.confirm !== ws.slug) throw badRequest(`Type ${ws.slug} to confirm.`);
  const deps = c.get("deps");
  await deps.db.transaction([actAs(ws.id), q("DELETE FROM control.vendors WHERE id = $1", ws.id)]);
  if (ws.neonProjectId && deps.deleteNeonProject) {
    deps.waitUntil(
      deps.deleteNeonProject(ws.neonProjectId).catch((err: unknown) =>
        console.error(JSON.stringify({ msg: "neon project delete failed", project: ws.neonProjectId, err: String(err) })),
      ),
    );
  }
  return c.json({ ok: true });
});

/** Starts (or resumes) creating the workspace's own Neon project. The screen polls the workspace for progress. */
workspace.post("/api/w/:wid/provision", async (c) => {
  const ws = c.get("ws");
  if (!can(ws.role, "settings.edit")) throw forbidden();
  if (ws.isSample) throw badRequest("The sample has no Neon project of its own.");
  const deps = c.get("deps");
  if (!deps.provision) throw new HttpError(503, "Creating Neon projects isn't switched on for this Console yet.", "not_configured");
  if (ws.provisionStatus === "ready") return c.json({ status: "ready" });
  const [, rows] = await deps.db.transaction([
    actAs(ws.id),
    q("SELECT provision_status, updated_at > now() - interval '90 seconds' AS recent FROM control.vendors WHERE id = $1", ws.id),
  ]);
  if (rows?.[0]?.provision_status === "provisioning" && rows[0].recent) return c.json({ status: "provisioning" });
  deps.waitUntil(
    deps.provision(ws.slug).catch((err: unknown) =>
      console.error(JSON.stringify({ msg: "provision failed", slug: ws.slug, err: String(err) })),
    ),
  );
  return c.json({ status: "provisioning" }, 202);
});

