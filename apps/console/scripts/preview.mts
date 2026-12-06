// The whole Console locally, no Neon or Cloudflare needed:
//   npm run preview -w @neuvex/console   →  http://localhost:8791
// Serves the built screens (dist/), runs the Console API and the real gateway code on
// in-memory Postgres with every migration, and uses the stand-in sign-in (APP_ENV=development).
// A stand-in provisioner marks new workspaces' Neon projects ready after a few seconds.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { createTestDatabase } from "@neuvex/db/testing";
import { pgliteDb } from "@neuvex/sql/testing";
import { handle as gatewayHandle } from "../../gateway/src/app.ts";
import { createStore } from "../../gateway/src/store.ts";
import { createApp } from "../src/server/app.ts";

const PORT = Number(process.env.PORT ?? 8791);
const dist = join(import.meta.dirname, "../dist");
const pg = await createTestDatabase();
const store = createStore(pgliteDb(pg, "neuvex_gateway"));
const later = (p: Promise<unknown>) => void p.catch((e) => console.error(e));
const gateway = { fetch: (input: string | Request, init?: RequestInit) => gatewayHandle(new Request(input, init), { store, waitUntil: later }) };

const app = createApp({
  deps: () => ({
    db: pgliteDb(pg, "neuvex_console"),
    gateway,
    provision: async (slug) => {
      await pg.query("UPDATE control.vendors SET provision_status = 'provisioning', updated_at = now() WHERE slug = $1", [slug]);
      await new Promise((r) => setTimeout(r, 3000));
      await pg.query(
        `UPDATE control.vendors SET provision_status = 'ready', neon_project_id = 'local-' || slug,
           neon_production_branch_id = 'br-production', neon_fixtures_branch_id = 'br-fixtures', provisioned_at = now(), updated_at = now()
         WHERE slug = $1`,
        [slug],
      );
    },
    deleteNeonProject: async () => {},
    waitUntil: later,
    now: () => new Date(),
  }),
});
const env = { DATABASE_URL: "local", APP_ENV: "development", GATEWAY_PUBLIC_URL: "https://neuvex-gateway.neuvex.workers.dev" };

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

http
  .createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
    try {
      if (url.pathname.startsWith("/api/")) {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
        const r = await app.fetch(
          new Request(url, { method: req.method, headers, ...(req.method !== "GET" && req.method !== "HEAD" ? { body: Buffer.concat(chunks) } : {}) }),
          env,
        );
        const out: Record<string, string | string[]> = {};
        r.headers.forEach((v, k) => {
          if (k !== "set-cookie") out[k] = v;
        });
        const cookies = r.headers.getSetCookie();
        if (cookies.length) out["set-cookie"] = cookies;
        res.writeHead(r.status, out);
        res.end(Buffer.from(await r.arrayBuffer()));
        return;
      }
      const path = normalize(url.pathname).replace(/^(\.\.[/\\])+/, "");
      const file = path === "/" ? "/index.html" : path;
      let data: Buffer;
      let type = types[extname(file)] ?? "application/octet-stream";
      try {
        data = await readFile(join(dist, file));
      } catch {
        data = await readFile(join(dist, "index.html")); // the screens handle their own routes
        type = types[".html"]!;
      }
      res.writeHead(200, { "content-type": type });
      res.end(data);
    } catch (err) {
      console.error(err);
      res.writeHead(500);
      res.end("preview error");
    }
  })
  .listen(PORT, () => console.log(`Console preview ready on http://localhost:${PORT}`));
