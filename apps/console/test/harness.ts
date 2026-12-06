// Runs the Console's API against in-memory Postgres (every migration, real roles and
// row-level security) and the real gateway code, with no Cloudflare or Neon.

import type { PGlite } from "@electric-sql/pglite";
import { createTestDatabase } from "@neuvex/db/testing";
import { pgliteDb } from "@neuvex/sql/testing";
import { handle as gatewayHandle } from "../../gateway/src/app.ts";
import { createStore } from "../../gateway/src/store.ts";
import { createApp } from "../src/server/app.ts";
import type { Env } from "../src/server/util.ts";

export interface Harness {
  pg: PGlite;
  env: Env;
  /** Waits for audit writes and other background work to finish. */
  flush(): Promise<void>;
  provisioned: string[];
  gateway: (path: string, key: string, body?: unknown) => Promise<{ status: number; body: Record<string, unknown> }>;
  browser(): Browser;
  close(): Promise<void>;
}

export interface Browser {
  cookie: string;
  call(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; body: any; headers: Headers }>;
  signIn(name: string, email: string): Promise<void>;
}

export async function createHarness(options: { provision?: boolean; envOverrides?: Partial<Env> } = {}): Promise<Harness> {
  const pg = await createTestDatabase();
  const pending: Promise<unknown>[] = [];
  const waitUntil = (p: Promise<unknown>) => void pending.push(p.catch(() => {}));
  const store = createStore(pgliteDb(pg, "neuvex_gateway"));
  const gatewayFetcher = {
    fetch: (input: string | Request, init?: RequestInit) => gatewayHandle(new Request(input, init), { store, waitUntil }),
  };
  const provisioned: string[] = [];
  const env: Env = {
    DATABASE_URL: "postgres://unused",
    APP_ENV: "test",
    CONSOLE_SECRET: "test-console-secret-0123456789",
    GATEWAY_PUBLIC_URL: "https://neuvex-gateway.example.workers.dev",
    ...options.envOverrides,
  };
  const app = createApp({
    deps: (_env, wait) => ({
      db: pgliteDb(pg, "neuvex_console"),
      gateway: gatewayFetcher,
      provision: options.provision
        ? async (slug) => {
            provisioned.push(slug);
            // Stand-in for the provisioner: mark the vendor ready the way it would.
            await pg.query(
              `UPDATE control.vendors SET provision_status = 'ready', neon_project_id = 'proj-' || slug,
                 neon_production_branch_id = 'br-prod', neon_fixtures_branch_id = 'br-fix', provisioned_at = now()
               WHERE slug = $1`,
              [slug],
            );
          }
        : null,
      deleteNeonProject: null,
      waitUntil: (p) => {
        wait(p);
        waitUntil(p);
      },
      now: () => new Date(),
    }),
  });

  const flush = async () => {
    while (pending.length) await Promise.all(pending.splice(0));
  };

  const browser = (): Browser => {
    const b: Browser = {
      cookie: "",
      async call(method, path, body, headers = {}) {
        const res = await app.request(
          path,
          {
            method,
            headers: {
              ...(body !== undefined ? { "content-type": "application/json" } : {}),
              ...(method !== "GET" ? { "x-neuvex": "1" } : {}),
              ...(b.cookie ? { cookie: b.cookie } : {}),
              ...headers,
            },
            ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
          },
          env,
        );
        for (const sc of res.headers.getSetCookie()) {
          const [pair] = sc.split(";");
          const [name, value] = pair!.split("=");
          if (name === "nvx_session") b.cookie = value ? `nvx_session=${value}` : "";
        }
        const type = res.headers.get("content-type") ?? "";
        const parsed = type.includes("json") ? await res.json() : await res.text();
        return { status: res.status, body: parsed, headers: res.headers };
      },
      async signIn(name, email) {
        const r = await b.call("POST", "/api/auth/test", { name, email });
        if (r.status !== 200) throw new Error(`sign-in failed: ${JSON.stringify(r.body)}`);
      },
    };
    return b;
  };

  return {
    pg,
    env,
    flush,
    provisioned,
    async gateway(path, key, body) {
      const res = await gatewayFetcher.fetch(`https://neuvex-gateway${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    },
    browser,
    close: () => pg.close(),
  };
}
