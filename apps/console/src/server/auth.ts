// Sign-in with Google or GitHub (OAuth authorization-code flow), sessions, and the
// middleware that loads the signed-in person and their role in a workspace.
//
// The Console runs the sign-in itself rather than through Neon Auth: Neon Auth keeps its
// session cookie on Neon's own domain, which Safari blocks for an app on another domain.
// People, sign-in identities and sessions are stored in the control plane on Neon.

import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { actAs, q, type Db } from "@neuvex/sql";
import { isRole, type Role } from "../shared/roles.js";
import { HttpError, UUID, notFound, randomHex, sha256Hex, testDoublesAllowed, type Deps, type Env } from "./util.js";

export interface User {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  sessionId: string;
}

export interface Workspace {
  id: string;
  slug: string;
  name: string;
  region: string | null;
  provisionStatus: string;
  provisionError: string | null;
  neonProjectId: string | null;
  isSample: boolean;
  role: Role;
  createdAt: string;
}

export type AppEnv = { Bindings: Env; Variables: { deps: Deps; user: User; ws: Workspace } };
export type Ctx = Context<AppEnv>;

const SESSION_COOKIE = "nvx_session";
const STATE_COOKIE = "nvx_oauth";
const SESSION_DAYS = 30;

const secure = (c: Context) => new URL(c.req.url).protocol === "https:";

// ---------------------------------------------------------------- providers

export type Provider = "google" | "github";

const GOOGLE = { auth: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token" };
const GITHUB = { auth: "https://github.com/login/oauth/authorize", token: "https://github.com/login/oauth/access_token", api: "https://api.github.com" };

function endpoint(env: Env, override: string | undefined, real: string) {
  return testDoublesAllowed(env) && override ? override : real;
}

export function providers(env: Env) {
  return {
    google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    github: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
    test: testDoublesAllowed(env),
  };
}

const redirectUri = (c: Context, provider: Provider) => `${new URL(c.req.url).origin}/api/auth/${provider}/callback`;

/** Only paths inside the Console may be used as the place to land after signing in. */
export function safeNext(next: string | undefined | null): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.includes("\\") || next.startsWith("/api")) return "/";
  return next.slice(0, 500);
}

export function startSignIn(c: Ctx, provider: Provider) {
  const env = c.env;
  if (!providers(env)[provider]) return c.redirect(`/signin?error=${provider}_not_configured`);
  const state = randomHex(16);
  const next = safeNext(c.req.query("next"));
  setCookie(c, STATE_COOKIE, `${provider}.${state}.${encodeURIComponent(next)}`, {
    httpOnly: true,
    secure: secure(c),
    sameSite: "Lax",
    path: "/api/auth",
    maxAge: 600,
  });
  if (provider === "google") {
    const u = new URL(endpoint(env, env.GOOGLE_AUTH_URL, GOOGLE.auth));
    u.searchParams.set("client_id", env.GOOGLE_CLIENT_ID!);
    u.searchParams.set("redirect_uri", redirectUri(c, "google"));
    u.searchParams.set("response_type", "code");
    u.searchParams.set("scope", "openid email profile");
    u.searchParams.set("state", state);
    u.searchParams.set("prompt", "select_account");
    return c.redirect(u.toString());
  }
  const u = new URL(endpoint(env, env.GITHUB_AUTH_URL, GITHUB.auth));
  u.searchParams.set("client_id", env.GITHUB_CLIENT_ID!);
  u.searchParams.set("redirect_uri", redirectUri(c, "github"));
  u.searchParams.set("scope", "read:user user:email");
  u.searchParams.set("state", state);
  u.searchParams.set("allow_signup", "true");
  return c.redirect(u.toString());
}

interface Profile {
  subject: string;
  email: string;
  name: string;
  avatarUrl: string | null;
}

class SignInError extends Error {}

function decodeJwtPayload(jwt: string): Record<string, unknown> {
  const part = jwt.split(".")[1];
  if (!part) throw new SignInError("google_rejected");
  const b64 = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
  const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
}

async function googleProfile(c: Ctx, code: string): Promise<Profile> {
  const env = c.env;
  const res = await fetch(endpoint(env, env.GOOGLE_TOKEN_URL, GOOGLE.token), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: redirectUri(c, "google"),
      grant_type: "authorization_code",
    }),
  }).catch(() => null);
  if (!res) throw new SignInError("provider_unreachable");
  if (!res.ok) throw new SignInError("google_rejected");
  const body = (await res.json()) as { id_token?: string };
  if (!body.id_token) throw new SignInError("google_rejected");
  // The ID token comes straight from Google's token endpoint over TLS, so its signature
  // needn't be checked here (OpenID Connect Core 3.1.3.7); its claims still are.
  const claims = decodeJwtPayload(body.id_token);
  const issuers = ["accounts.google.com", "https://accounts.google.com"];
  if (!issuers.includes(String(claims.iss)) || claims.aud !== env.GOOGLE_CLIENT_ID || Number(claims.exp) * 1000 < Date.now()) {
    throw new SignInError("google_rejected");
  }
  if (!(claims.email_verified === true || claims.email_verified === "true") || typeof claims.email !== "string") {
    throw new SignInError("email_unverified");
  }
  return {
    subject: String(claims.sub),
    email: claims.email,
    name: typeof claims.name === "string" && claims.name.trim() ? claims.name : claims.email.split("@")[0]!,
    avatarUrl: typeof claims.picture === "string" ? claims.picture : null,
  };
}

async function githubProfile(c: Ctx, code: string): Promise<Profile> {
  const env = c.env;
  const res = await fetch(endpoint(env, env.GITHUB_TOKEN_URL, GITHUB.token), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      code,
      client_id: env.GITHUB_CLIENT_ID!,
      client_secret: env.GITHUB_CLIENT_SECRET!,
      redirect_uri: redirectUri(c, "github"),
    }),
  }).catch(() => null);
  if (!res) throw new SignInError("provider_unreachable");
  const token = res.ok ? ((await res.json()) as { access_token?: string }).access_token : undefined;
  if (!token) throw new SignInError("github_rejected");
  const api = endpoint(env, env.GITHUB_API_URL, GITHUB.api);
  const headers = { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "neuvex-console" };
  const [userRes, emailsRes] = await Promise.all([fetch(`${api}/user`, { headers }), fetch(`${api}/user/emails`, { headers })]);
  if (!userRes.ok || !emailsRes.ok) throw new SignInError("github_rejected");
  const user = (await userRes.json()) as { id: number; login: string; name: string | null; avatar_url?: string };
  const emails = (await emailsRes.json()) as Array<{ email: string; primary: boolean; verified: boolean }>;
  const email = emails.find((e) => e.primary && e.verified) ?? emails.find((e) => e.verified);
  if (!email) throw new SignInError("email_unverified");
  return {
    subject: String(user.id),
    email: email.email,
    name: user.name?.trim() || user.login,
    avatarUrl: user.avatar_url ?? null,
  };
}

export async function finishSignIn(c: Ctx, provider: Provider) {
  const fail = (code: string) => c.redirect(`/signin?error=${code}`);
  const raw = getCookie(c, STATE_COOKIE);
  deleteCookie(c, STATE_COOKIE, { path: "/api/auth" });
  if (c.req.query("error")) return fail("cancelled");
  const [cookieProvider, expected, nextEnc] = (raw ?? "").split(".");
  const code = c.req.query("code");
  if (!raw || cookieProvider !== provider || !code || !expected || c.req.query("state") !== expected) return fail("sign_in_expired");
  let next = "/";
  try {
    next = safeNext(decodeURIComponent(nextEnc ?? ""));
  } catch {
    /* keep the default */
  }
  let profile: Profile;
  try {
    profile = provider === "google" ? await googleProfile(c, code) : await githubProfile(c, code);
  } catch (err) {
    return fail(err instanceof SignInError ? err.message : "provider_unreachable");
  }
  const userId = await upsertPerson(c.get("deps").db, provider, profile);
  await createSession(c, userId);
  return c.redirect(next);
}

/**
 * Finds or creates the person behind a sign-in. A new Google or GitHub identity whose
 * verified email matches an existing person joins that person's account.
 */
export async function upsertPerson(db: Db, provider: Provider | "test", p: Profile): Promise<string> {
  const email = p.email.trim().slice(0, 320);
  const name = p.name.trim().slice(0, 200) || email.split("@")[0]!;
  const [found] = await db.query(q("SELECT user_id FROM console.identities WHERE provider = $1 AND subject = $2", provider, p.subject));
  if (found) {
    const id = String(found.user_id);
    await db.query(
      q("UPDATE console.users SET last_login_at = now(), avatar_url = coalesce($2, avatar_url) WHERE id = $1", id, p.avatarUrl),
    );
    return id;
  }
  const [row] = await db.query(
    q(
      `WITH existing AS (
         SELECT id FROM console.users WHERE lower(email) = lower($3) ORDER BY created_at LIMIT 1),
       created AS (
         INSERT INTO console.users (email, name, avatar_url)
         SELECT $3, $4, $5 WHERE NOT EXISTS (SELECT 1 FROM existing)
         RETURNING id),
       person AS (SELECT id FROM existing UNION ALL SELECT id FROM created),
       linked AS (
         INSERT INTO console.identities (provider, subject, user_id, email)
         SELECT $1, $2, id, $3 FROM person
         RETURNING user_id)
       SELECT user_id FROM linked`,
      provider,
      p.subject,
      email,
      name,
      p.avatarUrl,
    ),
  );
  if (!row) throw new Error("could not record the sign-in");
  return String(row.user_id);
}

// ---------------------------------------------------------------- sessions

export async function createSession(c: Ctx, userId: string): Promise<void> {
  const token = randomHex(32);
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  await c.get("deps").db.query(
    q("INSERT INTO console.sessions (id, user_id, expires_at) VALUES ($1, $2, $3)", await sha256Hex(token), userId, expires.toISOString()),
  );
  setCookie(c, SESSION_COOKIE, token, { httpOnly: true, secure: secure(c), sameSite: "Lax", path: "/", expires });
}

export async function endSession(c: Ctx, everywhere = false): Promise<void> {
  const token = getCookie(c, SESSION_COOKIE);
  if (token && /^[0-9a-f]{64}$/.test(token)) {
    const sid = await sha256Hex(token);
    await c.get("deps").db.query(
      everywhere
        ? q("DELETE FROM console.sessions WHERE user_id = (SELECT user_id FROM console.sessions WHERE id = $1)", sid)
        : q("DELETE FROM console.sessions WHERE id = $1", sid),
    );
  }
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
}

async function sessionId(c: Ctx): Promise<string | null> {
  const token = getCookie(c, SESSION_COOKIE);
  return token && /^[0-9a-f]{64}$/.test(token) ? sha256Hex(token) : null;
}

const USER_SQL = `SELECT u.id, u.email, u.name, u.avatar_url, s.id AS sid
  FROM console.sessions s JOIN console.users u ON u.id = s.user_id
  WHERE s.id = $1 AND s.expires_at > now()`;

const toUser = (r: Record<string, unknown>): User => ({
  id: String(r.id),
  email: String(r.email),
  name: String(r.name),
  avatarUrl: (r.avatar_url as string | null) ?? null,
  sessionId: String(r.sid),
});

export async function currentUser(c: Ctx): Promise<User | null> {
  const sid = await sessionId(c);
  if (!sid) return null;
  const [row] = await c.get("deps").db.query(q(USER_SQL, sid));
  return row ? toUser(row) : null;
}

export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = await currentUser(c);
  if (!user) throw new HttpError(401, "Please sign in.", "unauthenticated");
  c.set("user", user);
  await next();
};

/**
 * For /api/w/:wid/*: loads the person and their role in the workspace in one round trip.
 * Someone who isn't a member gets "not found", the same as for a workspace that doesn't
 * exist, so workspace IDs can't be probed.
 */
export const requireWorkspace: MiddlewareHandler<AppEnv> = async (c, next) => {
  const wid = c.req.param("wid") ?? "";
  const sid = await sessionId(c);
  if (!sid) throw new HttpError(401, "Please sign in.", "unauthenticated");
  if (!UUID.test(wid)) throw notFound();
  const [, users, wss] = await c.get("deps").db.transaction([
    actAs(wid),
    q(USER_SQL, sid),
    q(
      `SELECT v.id, v.slug, v.name, v.region, v.provision_status, v.provision_error, v.neon_project_id,
              v.created_at, m.role, coalesce(w.is_sample, false) AS is_sample
       FROM control.vendors v
       JOIN console.memberships m ON m.vendor_id = v.id
       LEFT JOIN console.workspaces w ON w.vendor_id = v.id
       WHERE v.id = $1
         AND m.user_id = (SELECT user_id FROM console.sessions WHERE id = $2 AND expires_at > now())`,
      wid,
      sid,
    ),
  ]);
  const u = users?.[0];
  if (!u) throw new HttpError(401, "Please sign in.", "unauthenticated");
  c.set("user", toUser(u));
  const w = wss?.[0];
  if (!w || !isRole(w.role)) throw notFound();
  c.set("ws", {
    id: String(w.id),
    slug: String(w.slug),
    name: String(w.name),
    region: (w.region as string | null) ?? null,
    provisionStatus: String(w.provision_status),
    provisionError: (w.provision_error as string | null) ?? null,
    neonProjectId: (w.neon_project_id as string | null) ?? null,
    isSample: Boolean(w.is_sample),
    role: w.role,
    createdAt: new Date(String(w.created_at)).toISOString(),
  });
  await next();
};

/** Same-origin guard for anything that changes state (cookies are SameSite=Lax too). */
export const sameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const origin = c.req.header("origin");
    if (origin && origin !== "null" && new URL(origin).host !== new URL(c.req.url).host) {
      throw new HttpError(403, "Cross-site request blocked.", "forbidden");
    }
    if (c.req.header("x-neuvex") !== "1") throw new HttpError(403, "Missing request header.", "forbidden");
  }
  await next();
};
