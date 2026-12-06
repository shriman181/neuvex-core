// The Console's API, served under /api by a Cloudflare Pages Function. The screens are
// static files in the same Pages project.

import { Hono } from "hono";
import { neonDb, q } from "@neuvex/sql";
import { requireWorkspace, sameOrigin, type AppEnv } from "./auth.js";
import { account } from "./routes/account.js";
import { audit } from "./routes/audit.js";
import { keys } from "./routes/keys.js";
import { invites, members } from "./routes/members.js";
import { primitives } from "./routes/primitives.js";
import { workspace, workspaces } from "./routes/workspaces.js";
import { neonProjectDeleterFromEnv, provisionerFromEnv } from "./services.js";
import { HttpError, type Deps, type Env } from "./util.js";

export interface AppOptions {
  /** Builds a request's dependencies. Tests and the local preview pass their own. */
  deps?: (env: Env, waitUntil: (work: Promise<unknown>) => void) => Deps;
}

export function defaultDeps(env: Env, waitUntil: (work: Promise<unknown>) => void): Deps {
  if (!env.DATABASE_URL) throw new HttpError(503, "The Console isn't connected to its database yet.", "not_configured");
  return {
    db: neonDb(env.DATABASE_URL),
    gateway: env.GATEWAY ?? null,
    provision: provisionerFromEnv(env),
    deleteNeonProject: neonProjectDeleterFromEnv(env),
    waitUntil,
    now: () => new Date(),
  };
}

export function createApp(options: AppOptions = {}) {
  const app = new Hono<AppEnv>();
  const build = options.deps ?? defaultDeps;

  app.use("/api/*", async (c, next) => {
    let waitUntil: (work: Promise<unknown>) => void;
    try {
      const ctx = c.executionCtx;
      waitUntil = (work) => ctx.waitUntil(work);
    } catch {
      waitUntil = (work) => void work.catch(() => {});
    }
    c.set("deps", build(c.env, waitUntil));
    c.header("cache-control", "no-store");
    await next();
  });
  app.use("/api/*", sameOrigin);

  app.get("/api/health", async (c) => {
    const deps = c.get("deps");
    const database = await deps.db
      .query(q("SELECT 1 AS ok"))
      .then(() => true)
      .catch(() => false);
    const gateway = deps.gateway
      ? await deps.gateway
          .fetch("https://neuvex-gateway/health")
          .then((r) => r.ok)
          .catch(() => false)
      : false;
    const env = c.env;
    return c.json(
      {
        ok: database && gateway,
        database,
        gateway,
        google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
        github: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
        testBench: Boolean(env.CONSOLE_SECRET),
        neonProjects: deps.provision !== null,
      },
      database ? 200 : 503,
    );
  });

  // Every /api/w/:wid route needs the person to be a member of that workspace.
  app.use("/api/w/:wid", requireWorkspace);
  app.use("/api/w/:wid/*", requireWorkspace);

  app.route("/", account);
  app.route("/", workspaces);
  app.route("/", invites);
  app.route("/", workspace);
  app.route("/", members);
  app.route("/", primitives);
  app.route("/", keys);
  app.route("/", audit);

  app.all("/api/*", (c) => c.json({ error: "Not found.", code: "not_found" }, 404));

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message, code: err.code }, err.status as 400);
    console.error(JSON.stringify({ msg: "console error", path: new URL(c.req.url).pathname, err: String(err), stack: (err as Error).stack }));
    return c.json({ error: "Something went wrong on our side. Try again, and if it keeps happening email operations@neuvex.cloud.", code: "server_error" }, 500);
  });

  return app;
}
