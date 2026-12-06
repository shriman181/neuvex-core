import { Hono } from "hono";
import { actAs, q } from "@neuvex/sql";
import { can } from "../../shared/roles.js";
import type { AppEnv } from "../auth.js";
import { KEY_SCOPES, activity } from "../services.js";
import { HttpError, UUID, badRequest, forbidden, iso, notFound, randomBase64Url, sha256Hex, text } from "../util.js";

const SCOPE = /^[a-z][a-z0-9_.:-]{0,63}$/;

export const keys = new Hono<AppEnv>();

keys.get("/api/w/:wid/keys", async (c) => {
  const ws = c.get("ws");
  if (!can(ws.role, "keys.manage")) throw forbidden();
  const [, rows] = await c.get("deps").db.transaction([
    actAs(ws.id),
    q(
      `SELECT k.id, k.key_prefix, k.scopes, k.created_at, k.last_used_at, k.revoked_at,
              coalesce(d.name, 'Key') AS name, coalesce(d.kind, 'user') AS kind, coalesce(d.creator_name, 'Neuvex') AS creator
       FROM control.vendor_keys k LEFT JOIN console.key_details d ON d.key_id = k.id
       ORDER BY (k.revoked_at IS NOT NULL), coalesce(d.kind, 'user') DESC, k.created_at DESC`,
    ),
  ]);
  return c.json({
    keys: (rows ?? []).map((k) => ({
      id: String(k.id),
      name: String(k.name),
      prefix: String(k.key_prefix),
      scopes: (k.scopes as string[]) ?? [],
      kind: String(k.kind),
      creator: String(k.creator),
      createdAt: iso(k.created_at),
      lastUsedAt: iso(k.last_used_at),
      revokedAt: iso(k.revoked_at),
    })),
    scopes: KEY_SCOPES,
  });
});

keys.post("/api/w/:wid/keys", async (c) => {
  const ws = c.get("ws");
  if (!can(ws.role, "keys.manage")) throw forbidden();
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = text(body.name, "Key name", { max: 80 });
  if (!Array.isArray(body.scopes) || body.scopes.length === 0) throw badRequest("Choose at least one scope.");
  const scopes: string[] = [];
  for (const s of body.scopes) {
    if (typeof s !== "string" || !SCOPE.test(s.trim())) throw badRequest(`"${String(s)}" isn't a valid scope.`);
    if (!scopes.includes(s.trim())) scopes.push(s.trim());
  }
  if (scopes.length > 20) throw badRequest("A key can hold up to 20 scopes.");
  const key = `nvx_live_${randomBase64Url(32)}`;
  const user = c.get("user");
  const [, rows] = await c.get("deps").db.transaction([
    actAs(ws.id),
    q(
      `WITH k AS (
         INSERT INTO control.vendor_keys (vendor_id, key_prefix, key_hash, scopes) VALUES ($1, $2, $3, $4) RETURNING id)
       INSERT INTO console.key_details (key_id, vendor_id, name, kind, created_by, creator_name)
       SELECT id, $1, $5, 'user', $6, $7 FROM k RETURNING key_id`,
      ws.id,
      key.slice(0, 13),
      await sha256Hex(key),
      scopes,
      name,
      user.id,
      user.name,
    ),
    activity(c, "key.created", `Created the key ${name} (${key.slice(0, 13)}…) with ${scopes.join(", ")}.`),
  ]);
  return c.json({ id: String(rows?.[0]?.key_id), key, prefix: key.slice(0, 13), scopes }, 201);
});

keys.post("/api/w/:wid/keys/:kid/revoke", async (c) => {
  const ws = c.get("ws");
  if (!can(ws.role, "keys.manage")) throw forbidden();
  const kid = c.req.param("kid");
  if (!UUID.test(kid)) throw notFound();
  const [, rows] = await c.get("deps").db.transaction([
    actAs(ws.id),
    q(
      `UPDATE control.vendor_keys k SET revoked_at = now()
       WHERE k.id = $1 AND k.revoked_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM console.key_details d WHERE d.key_id = k.id AND d.kind = 'test_bench')
       RETURNING k.key_prefix, (SELECT name FROM console.key_details d WHERE d.key_id = k.id) AS name`,
      kid,
    ),
  ]);
  if (!rows?.length) throw new HttpError(409, "That key is already revoked, or it's the Console's own test-bench key.", "not_revocable");
  await c.get("deps").db.transaction([
    actAs(ws.id),
    activity(c, "key.revoked", `Revoked the key ${String(rows[0]!.name ?? "Key")} (${String(rows[0]!.key_prefix)}…).`),
  ]);
  return c.json({ ok: true });
});
