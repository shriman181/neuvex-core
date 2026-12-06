import { Hono } from "hono";
import { actAs, q } from "@neuvex/sql";
import { INVITE_ROLES, ROLE_LABELS, can, isRole } from "../../shared/roles.js";
import { requireUser, type AppEnv, type Ctx } from "../auth.js";
import { activity } from "../services.js";
import { HttpError, UUID, badRequest, forbidden, iso, notFound, randomHex, sha256Hex } from "../util.js";

const INVITE_DAYS = 7;

export const members = new Hono<AppEnv>();

members.get("/api/w/:wid/members", async (c) => {
  const ws = c.get("ws");
  if (!can(ws.role, "members.manage")) throw forbidden();
  const [, people, invites] = await c.get("deps").db.transaction([
    actAs(ws.id),
    q(
      `SELECT m.user_id, m.role, m.created_at, u.name, u.email, u.avatar_url
       FROM console.memberships m JOIN console.users u ON u.id = m.user_id
       ORDER BY m.created_at`,
    ),
    q(
      `SELECT i.id, i.role, i.created_at, i.expires_at, coalesce(u.name, 'Someone who left') AS created_by
       FROM console.invites i LEFT JOIN console.users u ON u.id = i.created_by
       WHERE i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
       ORDER BY i.created_at DESC`,
    ),
  ]);
  const me = c.get("user").id;
  return c.json({
    members: (people ?? []).map((p) => ({
      userId: String(p.user_id),
      name: String(p.name),
      email: String(p.email),
      avatarUrl: (p.avatar_url as string | null) ?? null,
      role: String(p.role),
      joinedAt: iso(p.created_at),
      you: String(p.user_id) === me,
    })),
    invites: (invites ?? []).map((i) => ({
      id: String(i.id),
      role: String(i.role),
      createdAt: iso(i.created_at),
      expiresAt: iso(i.expires_at),
      createdBy: String(i.created_by),
    })),
  });
});

async function memberRole(c: Ctx, userId: string): Promise<string | null> {
  const ws = c.get("ws");
  const [, rows] = await c.get("deps").db.transaction([actAs(ws.id), q("SELECT role FROM console.memberships WHERE user_id = $1", userId)]);
  return rows?.[0] ? String(rows[0].role) : null;
}

members.patch("/api/w/:wid/members/:uid", async (c) => {
  const ws = c.get("ws");
  const uid = c.req.param("uid");
  if (!can(ws.role, "members.manage")) throw forbidden();
  if (!UUID.test(uid)) throw notFound();
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  if (!isRole(body.role)) throw badRequest("Choose owner, admin, developer or builder.");
  const current = await memberRole(c, uid);
  if (!current) throw notFound();
  if ((current === "owner" || body.role === "owner") && !can(ws.role, "owners.manage")) throw forbidden("Only an owner can make or change owners.");
  const [, rows] = await c.get("deps").db.transaction([
    actAs(ws.id),
    q(
      `UPDATE console.memberships SET role = $2
       WHERE user_id = $1 AND ($2 = 'owner' OR role <> 'owner'
         OR (SELECT count(*) FROM console.memberships WHERE role = 'owner') > 1)
       RETURNING (SELECT name FROM console.users WHERE id = $1) AS name`,
      uid,
      body.role,
    ),
  ]);
  if (!rows?.length) throw new HttpError(409, "A workspace needs at least one owner. Make someone else an owner first.", "last_owner");
  await c.get("deps").db.transaction([
    actAs(ws.id),
    activity(c, "member.role_changed", `Changed ${String(rows[0]!.name)}'s role from ${ROLE_LABELS[current as "owner"]} to ${ROLE_LABELS[body.role]}.`),
  ]);
  return c.json({ ok: true });
});

members.delete("/api/w/:wid/members/:uid", async (c) => {
  const ws = c.get("ws");
  const uid = c.req.param("uid");
  const self = uid === c.get("user").id;
  if (!self && !can(ws.role, "members.manage")) throw forbidden();
  if (!UUID.test(uid)) throw notFound();
  const current = await memberRole(c, uid);
  if (!current) throw notFound();
  if (current === "owner" && !self && !can(ws.role, "owners.manage")) throw forbidden("Only an owner can remove an owner.");
  const [, rows] = await c.get("deps").db.transaction([
    actAs(ws.id),
    q(
      `DELETE FROM console.memberships
       WHERE user_id = $1 AND (role <> 'owner' OR (SELECT count(*) FROM console.memberships WHERE role = 'owner') > 1)
       RETURNING (SELECT name FROM console.users WHERE id = $1) AS name`,
      uid,
    ),
  ]);
  if (!rows?.length) throw new HttpError(409, "A workspace needs at least one owner. Make someone else an owner first.", "last_owner");
  await c.get("deps").db.transaction([
    actAs(ws.id),
    activity(c, self ? "member.left" : "member.removed", self ? `Left the workspace.` : `Removed ${String(rows[0]!.name)} from the workspace.`),
  ]);
  return c.json({ ok: true });
});

members.post("/api/w/:wid/invites", async (c) => {
  const ws = c.get("ws");
  if (!can(ws.role, "members.manage")) throw forbidden();
  if (ws.isSample) throw badRequest("The sample is yours alone. Create a workspace to invite your team.");
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const role = body.role;
  if (typeof role !== "string" || !(INVITE_ROLES as readonly string[]).includes(role)) throw badRequest("Choose admin, developer or builder.");
  const token = randomHex(24);
  const expires = new Date(Date.now() + INVITE_DAYS * 86_400_000);
  await c.get("deps").db.transaction([
    actAs(ws.id),
    q(
      "INSERT INTO console.invites (vendor_id, token_hash, role, created_by, expires_at) VALUES ($1, $2, $3, $4, $5)",
      ws.id,
      await sha256Hex(token),
      role,
      c.get("user").id,
      expires.toISOString(),
    ),
    activity(c, "invite.created", `Created an invite link for a ${ROLE_LABELS[role as "admin"].toLowerCase()}.`),
  ]);
  return c.json({ link: `${new URL(c.req.url).origin}/invite/${token}`, expiresAt: expires.toISOString() }, 201);
});

members.delete("/api/w/:wid/invites/:id", async (c) => {
  const ws = c.get("ws");
  if (!can(ws.role, "members.manage")) throw forbidden();
  const id = c.req.param("id");
  if (!UUID.test(id)) throw notFound();
  const [, rows] = await c.get("deps").db.transaction([
    actAs(ws.id),
    q("UPDATE console.invites SET revoked_at = now() WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING role", id),
  ]);
  if (!rows?.length) throw notFound();
  await c.get("deps").db.transaction([actAs(ws.id), activity(c, "invite.revoked", `Revoked an invite link for a ${String(rows[0]!.role)}.`)]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- accepting an invite

export const invites = new Hono<AppEnv>();

async function findInvite(c: Ctx) {
  const token = c.req.param("token") ?? "";
  if (!/^[0-9a-f]{48}$/.test(token)) return null;
  const [row] = await c.get("deps").db.query(q("SELECT * FROM console.find_invite($1)", await sha256Hex(token)));
  if (!row) return null;
  const status = row.revoked_at ? "revoked" : row.accepted_at ? "used" : new Date(String(row.expires_at)) < new Date() ? "expired" : "open";
  return { id: String(row.id), vendorId: String(row.vendor_id), workspaceName: String(row.workspace_name), role: String(row.role), status };
}

invites.get("/api/invites/:token", async (c) => {
  const invite = await findInvite(c);
  if (!invite) throw notFound();
  return c.json({ workspaceName: invite.workspaceName, role: invite.role, status: invite.status });
});

invites.post("/api/invites/:token/accept", requireUser, async (c) => {
  const invite = await findInvite(c);
  if (!invite) throw notFound();
  const user = c.get("user");
  const db = c.get("deps").db;
  const [, already] = await db.transaction([actAs(invite.vendorId), q("SELECT role FROM console.memberships WHERE user_id = $1", user.id)]);
  if (already?.length) return c.json({ workspaceId: invite.vendorId, already: true });
  if (invite.status !== "open") {
    throw new HttpError(410, invite.status === "expired" ? "This invite link has expired. Ask for a new one." : "This invite link has already been used or was revoked.", "invite_closed");
  }
  const [, joined] = await db.transaction([
    actAs(invite.vendorId),
    q(
      `WITH inv AS (
         UPDATE console.invites SET accepted_by = $2, accepted_at = now()
         WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()
         RETURNING vendor_id, role)
       INSERT INTO console.memberships (vendor_id, user_id, role)
       SELECT vendor_id, $2, role FROM inv
       ON CONFLICT (vendor_id, user_id) DO NOTHING
       RETURNING role`,
      invite.id,
      user.id,
    ),
  ]);
  if (!joined?.length) throw new HttpError(410, "This invite link has already been used.", "invite_closed");
  await db.transaction([
    actAs(invite.vendorId),
    activity(c, "member.joined", `Joined as ${ROLE_LABELS[invite.role as "admin"].toLowerCase()} from an invite link.`, invite.vendorId),
  ]);
  return c.json({ workspaceId: invite.vendorId, already: false });
});
