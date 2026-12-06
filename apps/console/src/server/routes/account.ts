import { Hono } from "hono";
import { actAs, q, type Query } from "@neuvex/sql";
import { currentUser, endSession, createSession, finishSignIn, providers, requireUser, startSignIn, upsertPerson, type AppEnv } from "../auth.js";
import { HttpError, iso, testDoublesAllowed, text } from "../util.js";

export const account = new Hono<AppEnv>();

account.get("/api/auth/providers", (c) => c.json(providers(c.env)));
account.get("/api/auth/google/start", (c) => startSignIn(c, "google"));
account.get("/api/auth/github/start", (c) => startSignIn(c, "github"));
account.get("/api/auth/google/callback", (c) => finishSignIn(c, "google"));
account.get("/api/auth/github/callback", (c) => finishSignIn(c, "github"));

/** The stand-in sign-in for local development and tests. Refused in production. */
account.post("/api/auth/test", async (c) => {
  if (!testDoublesAllowed(c.env)) throw new HttpError(404, "Not found.", "not_found");
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = text(body.name, "Name", { max: 80 });
  const email = text(body.email, "Email", { max: 200 }).toLowerCase();
  const userId = await upsertPerson(c.get("deps").db, "test", { subject: email, email, name, avatarUrl: null });
  await createSession(c, userId);
  return c.json({ ok: true });
});

account.post("/api/auth/signout", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  await endSession(c, body.everywhere === true);
  return c.json({ ok: true });
});

account.get("/api/me", async (c) => {
  const user = await currentUser(c);
  if (!user) return c.json({ user: null, workspaces: [], providers: providers(c.env) });
  const rows = await c.get("deps").db.query(q("SELECT * FROM console.user_workspaces($1)", user.id));
  return c.json({
    user: { id: user.id, email: user.email, name: user.name, avatarUrl: user.avatarUrl },
    workspaces: rows.map((r) => ({
      id: String(r.vendor_id),
      slug: String(r.slug),
      name: String(r.name),
      role: String(r.role),
      isSample: Boolean(r.is_sample),
      provisionStatus: String(r.provision_status),
    })),
    providers: providers(c.env),
  });
});

account.get("/api/account/export", requireUser, async (c) => {
  const user = c.get("user");
  const db = c.get("deps").db;
  const [[person], identities, workspaces] = await Promise.all([
    db.query(q("SELECT id, email, name, avatar_url, created_at, last_login_at FROM console.users WHERE id = $1", user.id)),
    db.query(q("SELECT provider, email, created_at FROM console.identities WHERE user_id = $1 ORDER BY created_at", user.id)),
    db.query(q("SELECT vendor_id, slug, name, role, is_sample FROM console.user_workspaces($1)", user.id)),
  ]);
  const statements: Query[] = [];
  for (const w of workspaces) {
    statements.push(actAs(String(w.vendor_id)));
    statements.push(q("SELECT vendor_id, ts, action, summary FROM console.activity WHERE user_id = $1 ORDER BY ts", user.id));
  }
  const results = statements.length ? await db.transaction(statements) : [];
  const activity = results.filter((_, i) => i % 2 === 1).flat();
  const data = {
    exportedAt: new Date().toISOString(),
    person: person ? { ...person, created_at: iso(person.created_at), last_login_at: iso(person.last_login_at) } : null,
    signIns: identities.map((i) => ({ provider: i.provider, email: i.email, since: iso(i.created_at) })),
    workspaces: workspaces.map((w) => ({ id: w.vendor_id, slug: w.slug, name: w.name, role: w.role, sample: w.is_sample })),
    activity: activity.map((a) => ({ workspace: a.vendor_id, at: iso(a.ts), action: a.action, summary: a.summary })),
  };
  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="neuvex-account-${new Date().toISOString().slice(0, 10)}.json"`,
      "cache-control": "no-store",
    },
  });
});

account.delete("/api/account", requireUser, async (c) => {
  const user = c.get("user");
  const deps = c.get("deps");
  const rows = await deps.db.query(q("SELECT * FROM console.user_workspaces($1)", user.id));
  const blocking = rows.filter((w) => w.role === "owner" && Number(w.owners) === 1 && Number(w.members) > 1);
  if (blocking.length) {
    throw new HttpError(
      409,
      `You're the only owner of ${blocking.map((w) => String(w.name)).join(", ")}, which ${blocking.length === 1 ? "has" : "have"} other members. Make someone else an owner, or remove the members, first.`,
      "sole_owner",
    );
  }
  const solo = rows.filter((w) => Number(w.members) === 1);
  const projects: string[] = [];
  const statements: Query[] = [];
  for (const w of solo) {
    statements.push(actAs(String(w.vendor_id)));
    statements.push(q("DELETE FROM control.vendors WHERE id = $1 RETURNING neon_project_id", String(w.vendor_id)));
  }
  statements.push(q("DELETE FROM console.users WHERE id = $1", user.id));
  const results = await deps.db.transaction(statements);
  for (const r of results.flat()) if (typeof r.neon_project_id === "string") projects.push(r.neon_project_id);
  if (deps.deleteNeonProject) for (const p of projects) deps.waitUntil(deps.deleteNeonProject(p).catch(() => {}));
  await endSession(c);
  return c.json({ ok: true, deletedWorkspaces: solo.length });
});
