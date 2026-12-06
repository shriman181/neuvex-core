import { Hono } from "hono";
import { actAs, q } from "@neuvex/sql";
import { can } from "../../shared/roles.js";
import type { AppEnv } from "../auth.js";
import { badRequest, forbidden, iso, notFound } from "../util.js";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PAGE = 5000;

function day(value: string | undefined, fallback: Date): string {
  if (!value) return fallback.toISOString().slice(0, 10);
  if (!DAY.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) throw badRequest("Dates look like 2026-12-07.");
  return value;
}

const event = (r: Record<string, unknown>) => ({
  id: String(r.id),
  ts: iso(r.ts),
  primitive: String(r.primitive),
  action: String(r.action),
  decision: String(r.decision),
  reason: String(r.reason),
  detail: (r.detail as string | null) ?? null,
  endUserRef: (r.end_user_ref as string | null) ?? null,
  keyPrefix: (r.key_prefix as string | null) ?? null,
  contractVersion: r.contract_version === null ? null : Number(r.contract_version),
  latencyMs: r.latency_ms === null ? null : Number(r.latency_ms),
  scopes: (r.scopes as string[]) ?? [],
  requestedFields: (r.requested_fields as string[]) ?? [],
  redactedFields: (r.redacted_fields as string[]) ?? [],
  requestId: String(r.request_id),
  sessionId: (r.session_id as string | null) ?? null,
});

export const audit = new Hono<AppEnv>();

audit.get("/api/w/:wid/audit", async (c) => {
  const ws = c.get("ws");
  if (!can(ws.role, "audit.read")) throw forbidden();
  const now = c.get("deps").now();
  const from = day(c.req.query("from"), new Date(now.getTime() - 6 * 86_400_000));
  const to = day(c.req.query("to"), now);
  if (from > to) throw badRequest("The start date is after the end date.");
  const primitive = c.req.query("primitive")?.trim() || null;
  const decision = c.req.query("decision") || null;
  if (decision && decision !== "allowed" && decision !== "denied") throw badRequest("Decision is allowed or denied.");
  const endUser = c.req.query("end_user")?.trim() || null;
  const before = c.req.query("before");
  if (before && !/^\d{1,19}$/.test(before)) throw badRequest("Bad page cursor.");
  const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 50) || 50, 1), MAX_PAGE);

  const [, rows] = await c.get("deps").db.transaction([
    actAs(ws.id),
    q(
      `SELECT e.id, e.ts, e.primitive, e.action, e.decision, e.reason, e.detail, e.end_user_ref, e.contract_version,
              e.latency_ms, e.scopes, e.requested_fields, e.redacted_fields, e.request_id, e.session_id, k.key_prefix
       FROM audit.events e LEFT JOIN control.vendor_keys k ON k.id = e.key_id
       WHERE e.ts >= ($1::date)::timestamp AT TIME ZONE 'UTC'
         AND e.ts < (($2::date) + 1)::timestamp AT TIME ZONE 'UTC'
         AND ($3::text IS NULL OR e.primitive = $3)
         AND ($4::text IS NULL OR e.decision = $4)
         AND ($5::text IS NULL OR e.end_user_ref = $5)
         AND ($6::bigint IS NULL OR e.id < $6)
       ORDER BY e.id DESC
       LIMIT $7`,
      from,
      to,
      primitive,
      decision,
      endUser,
      before ?? null,
      limit + 1,
    ),
  ]);
  const page = (rows ?? []).slice(0, limit).map(event);
  return c.json({
    from,
    to,
    events: page,
    next: (rows ?? []).length > limit ? page[page.length - 1]?.id ?? null : null,
  });
});

audit.get("/api/w/:wid/audit/:id", async (c) => {
  const ws = c.get("ws");
  if (!can(ws.role, "audit.read")) throw forbidden();
  const id = c.req.param("id");
  if (!/^\d{1,19}$/.test(id)) throw notFound();
  const [, rows] = await c.get("deps").db.transaction([
    actAs(ws.id),
    q(
      `SELECT e.*, k.key_prefix, cv.rules
       FROM audit.events e
       LEFT JOIN control.vendor_keys k ON k.id = e.key_id
       LEFT JOIN control.primitives p ON p.name = e.primitive
       LEFT JOIN control.contract_versions cv ON cv.primitive_id = p.id AND cv.version = e.contract_version
       WHERE e.id = $1`,
      id,
    ),
  ]);
  const r = rows?.[0];
  if (!r) throw notFound();
  return c.json({ event: event(r), rules: r.rules ?? null });
});

audit.get("/api/w/:wid/checkpoints", async (c) => {
  const ws = c.get("ws");
  if (!can(ws.role, "audit.read")) throw forbidden();
  const [, rows] = await c.get("deps").db.transaction([
    actAs(ws.id),
    q(
      `SELECT day, row_count, prev_hash, hash, created_at, audit.verify_checkpoint(day) AS verified
       FROM audit.checkpoints ORDER BY day DESC LIMIT 30`,
    ),
  ]);
  return c.json({
    checkpoints: (rows ?? []).map((r) => ({
      day: String(r.day instanceof Date ? r.day.toISOString().slice(0, 10) : r.day).slice(0, 10),
      events: Number(r.row_count),
      hash: String(r.hash),
      prevHash: String(r.prev_hash),
      verified: r.verified === null ? null : Boolean(r.verified),
      createdAt: iso(r.created_at),
    })),
  });
});

audit.get("/api/w/:wid/usage", async (c) => {
  const ws = c.get("ws");
  if (!can(ws.role, "audit.read")) throw forbidden();
  const [, days, byPrimitive] = await c.get("deps").db.transaction([
    actAs(ws.id),
    q(
      `SELECT day::text AS day, primitive_calls FROM control.usage_daily
       WHERE day >= date_trunc('month', now() AT TIME ZONE 'UTC')::date ORDER BY day`,
    ),
    q(
      `SELECT primitive, count(*)::int AS calls, count(*) FILTER (WHERE decision = 'denied')::int AS denied
       FROM audit.events WHERE ts >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
       GROUP BY primitive ORDER BY calls DESC LIMIT 50`,
    ),
  ]);
  const list = (days ?? []).map((d) => ({ day: String(d.day).slice(0, 10), calls: Number(d.primitive_calls) }));
  return c.json({
    month: c.get("deps").now().toISOString().slice(0, 7),
    days: list,
    total: list.reduce((s, d) => s + d.calls, 0),
    byPrimitive: (byPrimitive ?? []).map((p) => ({ primitive: String(p.primitive), calls: Number(p.calls), denied: Number(p.denied) })),
  });
});

audit.get("/api/w/:wid/activity", async (c) => {
  const ws = c.get("ws");
  if (!can(ws.role, "activity.read")) throw forbidden();
  const [, rows] = await c.get("deps").db.transaction([
    actAs(ws.id),
    q("SELECT id, ts, actor_name, action, summary FROM console.activity ORDER BY ts DESC LIMIT 300"),
  ]);
  return c.json({
    activity: (rows ?? []).map((r) => ({ id: String(r.id), ts: iso(r.ts), actor: String(r.actor_name), action: String(r.action), summary: String(r.summary) })),
  });
});
