// The Console's links to the rest of Neuvex: the gateway (for the test bench and the
// sample's first decisions), the provisioner (a Neon project per workspace) and the
// activity log.

import { importKey } from "@neuvex/crypto";
import { createNeonApi } from "@neuvex/neon-api";
import { controlPlane, provisionVendor } from "@neuvex/provisioner";
import { actAs, neonDb, q, type Query } from "@neuvex/sql";
import type { Ctx } from "./auth.js";
import { HttpError, hmacHex, sha256Hex, testDoublesAllowed, type Env } from "./util.js";

export const REGIONS = [
  { id: "aws-ap-southeast-1", label: "Singapore" },
  { id: "aws-us-east-1", label: "US East (N. Virginia)" },
  { id: "aws-eu-central-1", label: "Frankfurt" },
] as const;

export const KEY_SCOPES = ["gateway:check", "contracts:read", "audit:read"] as const;
export const TEST_BENCH_END_USER = "console_test_bench";

/** One line in the workspace's activity log. Add it to the same transaction as the change. */
export function activity(c: Ctx, action: string, summary: string, vendorId?: string): Query {
  const user = c.get("user");
  return q(
    "INSERT INTO console.activity (vendor_id, user_id, actor_name, action, summary) VALUES ($1, $2, $3, $4, $5)",
    vendorId ?? c.get("ws").id,
    user.id,
    user.name,
    action,
    summary.slice(0, 500),
  );
}

// ---------------------------------------------------------------- the test-bench key

function consoleSecret(env: Env): string {
  if (env.CONSOLE_SECRET && env.CONSOLE_SECRET.length >= 16) return env.CONSOLE_SECRET;
  if (testDoublesAllowed(env)) return "local-development-console-secret";
  throw new HttpError(503, "The test bench isn't set up yet: the Console has no CONSOLE_SECRET.", "not_configured");
}

/**
 * Each workspace has one key the Console uses for the test bench and the sample's first
 * calls. It's derived from CONSOLE_SECRET and the workspace ID, so it never has to be
 * stored; only its hash is in control.vendor_keys, like every other key.
 */
export async function testBenchKey(env: Env, vendorId: string): Promise<string> {
  return `nvx_test_${(await hmacHex(consoleSecret(env), `test-bench:${vendorId}`)).slice(0, 48)}`;
}

/** Statements that register the workspace's test-bench key, if it isn't already. */
export async function registerTestBenchKey(env: Env, vendorId: string): Promise<Query> {
  const key = await testBenchKey(env, vendorId);
  return q(
    `WITH k AS (
       INSERT INTO control.vendor_keys (vendor_id, key_prefix, key_hash, scopes)
       SELECT $1, $2, $3, $4 WHERE NOT EXISTS (SELECT 1 FROM control.vendor_keys WHERE key_hash = $3)
       RETURNING id)
     INSERT INTO console.key_details (key_id, vendor_id, name, kind, creator_name)
     SELECT id, $1, 'Console test bench', 'test_bench', 'Neuvex Console' FROM k`,
    vendorId,
    key.slice(0, 13),
    await sha256Hex(key),
    [...KEY_SCOPES],
  );
}

export interface GatewayAnswer {
  status: number;
  body: Record<string, unknown>;
  ms: number;
}

/** POST /v1/check through the service binding, as the workspace's test-bench key. */
export async function checkThroughGateway(c: Ctx, vendorId: string, request: Record<string, unknown>): Promise<GatewayAnswer> {
  const gateway = c.get("deps").gateway;
  if (!gateway) throw new HttpError(503, "The gateway isn't connected to the Console.", "gateway_unavailable");
  const key = await testBenchKey(c.env, vendorId);
  const send = () =>
    gateway.fetch("https://neuvex-gateway/v1/check", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ ...request, end_user_ref: TEST_BENCH_END_USER }),
    });
  const started = Date.now();
  let res = await send().catch(() => null);
  if (res?.status === 401) {
    // The key isn't registered yet (a workspace from before CONSOLE_SECRET was set).
    await c.get("deps").db.transaction([actAs(vendorId), await registerTestBenchKey(c.env, vendorId)]);
    res = await send().catch(() => null);
  }
  if (!res) throw new HttpError(502, "Couldn't reach the gateway. Try again in a moment.", "gateway_unavailable");
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body, ms: Date.now() - started };
}

// ---------------------------------------------------------------- a Neon project per workspace

export function provisionerFromEnv(env: Env): ((slug: string) => Promise<void>) | null {
  const { NEON_ORG_API_KEY, PROVISIONER_DATABASE_URL, VENDOR_DB_KEY } = env;
  if (!NEON_ORG_API_KEY || !PROVISIONER_DATABASE_URL || !VENDOR_DB_KEY) return null;
  return async (slug) => {
    await provisionVendor(
      {
        control: controlPlane(neonDb(PROVISIONER_DATABASE_URL)),
        neon: createNeonApi({ apiKey: NEON_ORG_API_KEY, orgId: env.NEON_ORG_ID?.trim() || undefined }),
        connect: neonDb,
        secretKey: await importKey(VENDOR_DB_KEY),
        defaultRegion: REGIONS[0].id,
        log: (message) => console.log(JSON.stringify({ msg: "provision", slug, detail: message })),
      },
      slug,
    );
  };
}

export function neonProjectDeleterFromEnv(env: Env): ((projectId: string) => Promise<void>) | null {
  if (!env.NEON_ORG_API_KEY) return null;
  const neon = createNeonApi({ apiKey: env.NEON_ORG_API_KEY, orgId: env.NEON_ORG_ID?.trim() || undefined });
  return (projectId) => neon.deleteProject(projectId);
}
