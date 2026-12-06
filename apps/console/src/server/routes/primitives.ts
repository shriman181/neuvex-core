import { Hono } from "hono";
import { isContractRules, type ContractRules } from "@neuvex/contracts";
import { actAs, q, type Query } from "@neuvex/sql";
import { FIELD_NAME, HTTP_METHODS, PRIMITIVE_NAME, draftRules, type HttpMethod } from "../../shared/openapi.js";
import { can } from "../../shared/roles.js";
import type { AppEnv, Ctx } from "../auth.js";
import { activity, checkThroughGateway } from "../services.js";
import { HttpError, UUID, badRequest, forbidden, iso, notFound, optionalText, pgCode } from "../util.js";

const ACTION = /^[a-z][a-z0-9_]{0,39}$/;
const SCOPE = /^[a-z][a-z0-9_.:-]{0,63}$/;
const PATH = /^[A-Za-z0-9_]{1,128}(\.[A-Za-z0-9_]{1,128}){0,3}$/;

function list(value: unknown, field: string, pattern: RegExp, max: number): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > max) throw badRequest(`${field} must be a list of up to ${max} names.`);
  const out: string[] = [];
  for (const v of value) {
    if (typeof v !== "string" || !pattern.test(v.trim())) throw badRequest(`"${String(v)}" isn't a valid name in ${field}.`);
    if (!out.includes(v.trim())) out.push(v.trim());
  }
  return out;
}

/** Checks and normalises contract rules sent by the editor. */
export function cleanRules(raw: unknown): ContractRules {
  if (!isContractRules(raw)) throw badRequest("A contract needs an allow block with a list of actions.");
  const r = raw as ContractRules & { allow: Record<string, unknown>; deny?: Record<string, unknown> };
  const rules: ContractRules = { allow: { actions: list(r.allow.actions, "Allowed actions", ACTION, 20) } };
  if (r.allow.fields !== undefined && r.allow.fields !== null) rules.allow.fields = list(r.allow.fields, "Allowed fields", FIELD_NAME, 200);
  const scopes = list(r.allow.scopes, "Required scopes", SCOPE, 20);
  if (scopes.length) rules.allow.scopes = scopes;
  const denyActions = list(r.deny?.actions, "Denied actions", ACTION, 20);
  const denyFields = list(r.deny?.fields, "Denied fields", FIELD_NAME, 200);
  if (denyActions.length || denyFields.length) {
    rules.deny = {};
    if (denyActions.length) rules.deny.actions = denyActions;
    if (denyFields.length) rules.deny.fields = denyFields;
  }
  const redact = list(r.redact, "Redacted paths", PATH, 200);
  if (redact.length) rules.redact = redact;
  if (r.rateLimit !== undefined && r.rateLimit !== null) {
    const n = Number(r.rateLimit);
    if (!Number.isInteger(n) || n < 1 || n > 100_000) throw badRequest("The rate limit must be a whole number of calls per minute, 1 to 100,000.");
    rules.rateLimit = n;
  }
  return rules;
}

const LATEST = `LEFT JOIN LATERAL (
    SELECT c.version, c.published_at, c.rules FROM control.contract_versions c
    WHERE c.vendor_id = p.vendor_id AND c.primitive_id = p.id ORDER BY c.version DESC LIMIT 1) cv ON true`;

export const primitives = new Hono<AppEnv>();

primitives.get("/api/w/:wid/primitives", async (c) => {
  const ws = c.get("ws");
  const drafts = can(ws.role, "drafts.read");
  const [, rows] = await c.get("deps").db.transaction([
    actAs(ws.id),
    q(
      `SELECT p.id, p.name, p.description, p.created_at, cv.version, cv.published_at, cv.rules,
              d.updated_at AS draft_updated_at, s.method, s.path
       FROM control.primitives p
       ${LATEST}
       LEFT JOIN console.contract_drafts d ON d.vendor_id = p.vendor_id AND d.primitive_id = p.id
       LEFT JOIN console.primitive_sources s ON s.vendor_id = p.vendor_id AND s.primitive_id = p.id
       ORDER BY p.name`,
    ),
  ]);
  return c.json({
    primitives: (rows ?? []).map((r) => ({
      id: String(r.id),
      name: String(r.name),
      description: (r.description as string | null) ?? "",
      version: r.version === null ? null : Number(r.version),
      publishedAt: iso(r.published_at),
      rules: r.rules ?? null,
      hasDraft: drafts && r.draft_updated_at !== null,
      draftUpdatedAt: drafts ? iso(r.draft_updated_at) : null,
      source: r.method ? { method: String(r.method), path: String(r.path) } : null,
    })),
  });
});

primitives.get("/api/w/:wid/primitives/:pid", async (c) => {
  const ws = c.get("ws");
  const pid = c.req.param("pid");
  if (!UUID.test(pid)) throw notFound();
  const [, prim, versions, draft] = await c.get("deps").db.transaction([
    actAs(ws.id),
    q(
      `SELECT p.id, p.name, p.description, p.created_at, s.method, s.path, s.operation_id, s.response_fields
       FROM control.primitives p
       LEFT JOIN console.primitive_sources s ON s.vendor_id = p.vendor_id AND s.primitive_id = p.id
       WHERE p.id = $1`,
      pid,
    ),
    q(
      `SELECT c.version, c.rules, c.published_at, pb.publisher_name, pb.note
       FROM control.contract_versions c
       LEFT JOIN console.publications pb ON pb.vendor_id = c.vendor_id AND pb.primitive_id = c.primitive_id AND pb.version = c.version
       WHERE c.primitive_id = $1 ORDER BY c.version DESC`,
      pid,
    ),
    q(
      `SELECT d.rules, d.updated_at, coalesce(u.name, 'Someone who left') AS updated_by
       FROM console.contract_drafts d LEFT JOIN console.users u ON u.id = d.updated_by WHERE d.primitive_id = $1`,
      pid,
    ),
  ]);
  const p = prim?.[0];
  if (!p) throw notFound();
  const d = can(ws.role, "drafts.read") ? draft?.[0] : undefined;
  return c.json({
    primitive: {
      id: String(p.id),
      name: String(p.name),
      description: (p.description as string | null) ?? "",
      createdAt: iso(p.created_at),
      source: p.method
        ? { method: String(p.method), path: String(p.path), operationId: (p.operation_id as string | null) ?? null, responseFields: (p.response_fields as string[]) ?? [] }
        : null,
    },
    versions: (versions ?? []).map((v) => ({
      version: Number(v.version),
      rules: v.rules,
      publishedAt: iso(v.published_at),
      publishedBy: (v.publisher_name as string | null) ?? "Neuvex",
      note: (v.note as string | null) ?? "",
    })),
    draft: d ? { rules: d.rules, updatedAt: iso(d.updated_at), updatedBy: String(d.updated_by) } : null,
  });
});

function requireEdit(c: Ctx) {
  if (!can(c.get("ws").role, "contracts.edit")) throw forbidden();
}

primitives.post("/api/w/:wid/primitives", async (c) => {
  requireEdit(c);
  const ws = c.get("ws");
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!PRIMITIVE_NAME.test(name) || name.length > 120) {
    throw badRequest("Name it <area>.<operation> in lower case, like email.list_messages.");
  }
  const description = optionalText(body.description, "Description", 300);
  const rules = body.rules === undefined ? ({ allow: { actions: ["read"] } } as ContractRules) : cleanRules(body.rules);
  try {
    const [, rows] = await c.get("deps").db.transaction([
      actAs(ws.id),
      q(
        `WITH p AS (INSERT INTO control.primitives (vendor_id, name, description) VALUES ($1, $2, $3) RETURNING id, vendor_id)
         INSERT INTO console.contract_drafts (vendor_id, primitive_id, rules, updated_by)
         SELECT vendor_id, id, $4::jsonb, $5 FROM p RETURNING primitive_id`,
        ws.id,
        name,
        description || null,
        JSON.stringify(rules),
        c.get("user").id,
      ),
      activity(c, "primitive.created", `Added the primitive ${name}.`),
    ]);
    return c.json({ id: String(rows?.[0]?.primitive_id) }, 201);
  } catch (err) {
    if (pgCode(err) === "23505") throw new HttpError(409, `There's already a primitive called ${name}.`, "name_taken");
    throw err;
  }
});

primitives.patch("/api/w/:wid/primitives/:pid", async (c) => {
  requireEdit(c);
  const ws = c.get("ws");
  const pid = c.req.param("pid");
  if (!UUID.test(pid)) throw notFound();
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const description = optionalText(body.description, "Description", 300);
  const [, rows] = await c.get("deps").db.transaction([
    actAs(ws.id),
    q("UPDATE control.primitives SET description = $2 WHERE id = $1 RETURNING name", pid, description || null),
  ]);
  if (!rows?.length) throw notFound();
  await c.get("deps").db.transaction([actAs(ws.id), activity(c, "primitive.edited", `Edited the description of ${String(rows[0]!.name)}.`)]);
  return c.json({ ok: true });
});

primitives.delete("/api/w/:wid/primitives/:pid", async (c) => {
  requireEdit(c);
  const ws = c.get("ws");
  const pid = c.req.param("pid");
  if (!UUID.test(pid)) throw notFound();
  const [, rows] = await c.get("deps").db.transaction([
    actAs(ws.id),
    q(
      `DELETE FROM control.primitives p WHERE p.id = $1
         AND NOT EXISTS (SELECT 1 FROM control.contract_versions c WHERE c.primitive_id = p.id)
       RETURNING name`,
      pid,
    ),
  ]);
  if (!rows?.length) throw new HttpError(409, "Only primitives that were never published can be removed, so the audit log can always point to the contract a call ran under.", "published");
  await c.get("deps").db.transaction([actAs(ws.id), activity(c, "primitive.removed", `Removed the unpublished primitive ${String(rows[0]!.name)}.`)]);
  return c.json({ ok: true });
});

primitives.put("/api/w/:wid/primitives/:pid/draft", async (c) => {
  requireEdit(c);
  const ws = c.get("ws");
  const pid = c.req.param("pid");
  if (!UUID.test(pid)) throw notFound();
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const rules = cleanRules(body.rules);
  const [, rows] = await c.get("deps").db.transaction([
    actAs(ws.id),
    q(
      `INSERT INTO console.contract_drafts (vendor_id, primitive_id, rules, updated_by)
       SELECT p.vendor_id, p.id, $2::jsonb, $3 FROM control.primitives p WHERE p.id = $1
       ON CONFLICT (vendor_id, primitive_id) DO UPDATE SET rules = EXCLUDED.rules, updated_by = EXCLUDED.updated_by, updated_at = now()
       RETURNING updated_at`,
      pid,
      JSON.stringify(rules),
      c.get("user").id,
    ),
  ]);
  if (!rows?.length) throw notFound();
  return c.json({ rules, updatedAt: iso(rows[0]!.updated_at) });
});

primitives.delete("/api/w/:wid/primitives/:pid/draft", async (c) => {
  requireEdit(c);
  const ws = c.get("ws");
  const pid = c.req.param("pid");
  if (!UUID.test(pid)) throw notFound();
  await c.get("deps").db.transaction([actAs(ws.id), q("DELETE FROM console.contract_drafts WHERE primitive_id = $1", pid)]);
  return c.json({ ok: true });
});

primitives.post("/api/w/:wid/primitives/:pid/publish", async (c) => {
  requireEdit(c);
  const ws = c.get("ws");
  const pid = c.req.param("pid");
  if (!UUID.test(pid)) throw notFound();
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const note = optionalText(body.note, "Note", 500);
  if (!note) throw badRequest("Say in a few words why you're publishing this version.");
  const user = c.get("user");
  const [, rows] = await c.get("deps").db.transaction([
    actAs(ws.id),
    q(
      `WITH v AS (
         INSERT INTO control.contract_versions (vendor_id, primitive_id, version, rules)
         SELECT d.vendor_id, d.primitive_id,
                coalesce((SELECT max(c.version) FROM control.contract_versions c WHERE c.primitive_id = d.primitive_id), 0) + 1,
                d.rules
         FROM console.contract_drafts d WHERE d.primitive_id = $1
         RETURNING vendor_id, primitive_id, version),
       pub AS (
         INSERT INTO console.publications (vendor_id, primitive_id, version, published_by, publisher_name, note)
         SELECT vendor_id, primitive_id, version, $2, $3, $4 FROM v
         RETURNING version),
       cleared AS (
         DELETE FROM console.contract_drafts WHERE primitive_id = $1 AND EXISTS (SELECT 1 FROM v))
       SELECT pub.version, (SELECT name FROM control.primitives WHERE id = $1) AS name FROM pub`,
      pid,
      user.id,
      user.name,
      note,
    ),
  ]);
  const row = rows?.[0];
  if (!row) throw new HttpError(409, "There's no draft to publish. Edit the contract first.", "no_draft");
  await c.get("deps").db.transaction([
    actAs(ws.id),
    activity(c, "contract.published", `Published version ${Number(row.version)} of ${String(row.name)}: ${note}`),
  ]);
  return c.json({ version: Number(row.version) });
});

// ---------------------------------------------------------------- test bench

primitives.post("/api/w/:wid/test-bench", async (c) => {
  const ws = c.get("ws");
  if (!can(ws.role, "testbench.use")) throw forbidden();
  const raw = await c.req.text();
  if (raw.length > 256_000) throw new HttpError(413, "Keep test-bench data under 256 KB.", "too_large");
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw badRequest("The request isn't valid JSON.");
  }
  if (typeof body.primitive !== "string" || !PRIMITIVE_NAME.test(body.primitive)) throw badRequest("Choose a primitive.");
  if (typeof body.action !== "string" || !ACTION.test(body.action)) throw badRequest("Choose an action.");
  const request: Record<string, unknown> = { primitive: body.primitive, action: body.action };
  if (body.fields !== undefined && body.fields !== null) {
    const fields = list(body.fields, "Fields", FIELD_NAME, 200);
    if (fields.length) request.fields = fields;
  }
  if (body.data !== undefined && body.data !== null) request.data = body.data;
  const answer = await checkThroughGateway(c, ws.id, request);
  return c.json(answer);
});

// ---------------------------------------------------------------- OpenAPI import

primitives.get("/api/w/:wid/import/sources", async (c) => {
  const ws = c.get("ws");
  if (!can(ws.role, "contracts.edit")) throw forbidden();
  const [, rows] = await c.get("deps").db.transaction([
    actAs(ws.id),
    q(
      `SELECT p.name, s.method, s.path, s.response_fields
       FROM console.primitive_sources s JOIN control.primitives p ON p.vendor_id = s.vendor_id AND p.id = s.primitive_id
       ORDER BY s.path, s.method`,
    ),
    q("SELECT name FROM control.primitives"),
  ]);
  return c.json({
    sources: (rows ?? []).map((r) => ({ primitive: String(r.name), method: String(r.method), path: String(r.path), responseFields: (r.response_fields as string[]) ?? [] })),
  });
});

interface IncomingOp {
  method: HttpMethod;
  path: string;
  operationId: string | null;
  name: string;
  description: string;
  responseFields: string[];
  nestedFields: string[];
}

function cleanOp(raw: unknown): IncomingOp {
  const o = (raw ?? {}) as Record<string, unknown>;
  const method = String(o.method ?? "").toLowerCase();
  if (!(HTTP_METHODS as readonly string[]).includes(method)) throw badRequest("An operation has an unknown HTTP method.");
  const path = typeof o.path === "string" ? o.path.trim() : "";
  if (!path.startsWith("/") || path.length > 300) throw badRequest("An operation has a path that isn't valid.");
  const name = typeof o.name === "string" ? o.name.trim() : "";
  if (!PRIMITIVE_NAME.test(name) || name.length > 120) throw badRequest(`"${name}" isn't a valid primitive name. Use <area>.<operation> in lower case.`);
  const nested = Array.isArray(o.nestedFields) ? o.nestedFields.filter((f): f is string => typeof f === "string" && PATH.test(f)).slice(0, 400) : [];
  return {
    method: method as HttpMethod,
    path,
    operationId: typeof o.operationId === "string" ? o.operationId.slice(0, 200) : null,
    name,
    description: optionalText(o.description, "Description", 300),
    responseFields: list(o.responseFields, "Response fields", FIELD_NAME, 200),
    nestedFields: nested,
  };
}

primitives.post("/api/w/:wid/import", async (c) => {
  requireEdit(c);
  const ws = c.get("ws");
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  if (!Array.isArray(body.operations) || body.operations.length === 0) throw badRequest("Tick at least one operation to import.");
  if (body.operations.length > 200) throw badRequest("Import up to 200 operations at a time.");
  const ops = body.operations.map(cleanOp);

  const db = c.get("deps").db;
  const [, existingSources, existingNames] = await db.transaction([
    actAs(ws.id),
    q("SELECT method, path FROM console.primitive_sources"),
    q("SELECT name FROM control.primitives"),
  ]);
  const sourceKeys = new Set((existingSources ?? []).map((s) => `${String(s.method)} ${String(s.path)}`));
  const taken = new Set((existingNames ?? []).map((n) => String(n.name)));

  const statements: Query[] = [actAs(ws.id)];
  let created = 0;
  let updated = 0;
  const seen = new Set<string>();
  for (const op of ops) {
    const key = `${op.method} ${op.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (sourceKeys.has(key)) {
      // Already imported: record the new response fields. Contracts never change on import.
      statements.push(
        q(
          "UPDATE console.primitive_sources SET response_fields = $3, operation_id = $4, imported_at = now() WHERE method = $1 AND path = $2",
          op.method,
          op.path,
          op.responseFields,
          op.operationId,
        ),
      );
      updated++;
      continue;
    }
    if (taken.has(op.name)) throw new HttpError(409, `There's already a primitive called ${op.name}. Rename it before importing.`, "name_taken");
    taken.add(op.name);
    statements.push(
      q(
        `WITH p AS (INSERT INTO control.primitives (vendor_id, name, description) VALUES ($1, $2, $3) RETURNING id, vendor_id),
         d AS (INSERT INTO console.contract_drafts (vendor_id, primitive_id, rules, updated_by) SELECT vendor_id, id, $4::jsonb, $5 FROM p)
         INSERT INTO console.primitive_sources (vendor_id, primitive_id, method, path, operation_id, response_fields)
         SELECT vendor_id, id, $6, $7, $8, $9 FROM p`,
        ws.id,
        op.name,
        op.description || null,
        JSON.stringify(draftRules(op)),
        c.get("user").id,
        op.method,
        op.path,
        op.operationId,
        op.responseFields,
      ),
    );
    created++;
  }
  const filename = optionalText(body.filename, "File name", 200);
  statements.push(
    activity(
      c,
      "primitives.imported",
      `Imported ${filename || "an OpenAPI document"}: ${created} new primitive${created === 1 ? "" : "s"} as drafts${updated ? `, ${updated} updated` : ""}.`,
    ),
  );
  await db.transaction(statements);
  return c.json({ created, updated });
});
