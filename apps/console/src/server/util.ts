import type { Db } from "@neuvex/sql";

/** What the Console's server code uses of a service binding (the gateway) or a fake. */
export interface FetcherLike {
  fetch(input: string | Request, init?: RequestInit): Promise<Response>;
}

export interface Env {
  /** neuvex_console on the control plane's pooled address. */
  DATABASE_URL: string;
  /** "production" unless set. "development" or "test" turns on the stand-in sign-in. */
  APP_ENV?: string;
  /** Derives each workspace's test-bench key. 32+ random bytes, base64. */
  CONSOLE_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /** Service binding to the neuvex-gateway Worker. */
  GATEWAY?: FetcherLike;
  /** The gateway's public address, shown in Quick start snippets. */
  GATEWAY_PUBLIC_URL?: string;
  /** Provisioning a workspace's own Neon project. All four, or none. */
  NEON_ORG_API_KEY?: string;
  NEON_ORG_ID?: string;
  PROVISIONER_DATABASE_URL?: string;
  VENDOR_DB_KEY?: string;
  /** Test doubles for Google and GitHub; ignored unless APP_ENV is development or test. */
  GOOGLE_AUTH_URL?: string;
  GOOGLE_TOKEN_URL?: string;
  GITHUB_AUTH_URL?: string;
  GITHUB_TOKEN_URL?: string;
  GITHUB_API_URL?: string;
}

/** Everything a request handler needs, built once per request (or injected by tests). */
export interface Deps {
  db: Db;
  gateway: FetcherLike | null;
  /** Gives a workspace its own Neon project; null when the four secrets aren't set. */
  provision: ((slug: string) => Promise<void>) | null;
  deleteNeonProject: ((projectId: string) => Promise<void>) | null;
  waitUntil: (work: Promise<unknown>) => void;
  now: () => Date;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code = "error",
  ) {
    super(message);
  }
}

export const notFound = () => new HttpError(404, "Not found.", "not_found");
export const forbidden = (message = "Your role can't do that in this workspace.") => new HttpError(403, message, "forbidden");
export const badRequest = (message: string, code = "invalid") => new HttpError(400, message, code);

export function testDoublesAllowed(env: Env): boolean {
  return env.APP_ENV === "development" || env.APP_ENV === "test";
}

const hex = (bytes: ArrayBuffer | Uint8Array) =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function sha256Hex(text: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

export function randomHex(bytes = 32): string {
  return hex(crypto.getRandomValues(new Uint8Array(bytes)));
}

export function randomBase64Url(bytes = 32): string {
  let s = "";
  for (const b of crypto.getRandomValues(new Uint8Array(bytes))) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function text(value: unknown, field: string, { min = 1, max = 200 } = {}): string {
  if (typeof value !== "string") throw badRequest(`${field} is required.`);
  const v = value.trim();
  if (v.length < min) throw badRequest(min <= 1 ? `${field} is required.` : `${field} must be at least ${min} characters.`);
  if (v.length > max) throw badRequest(`${field} must be at most ${max} characters.`);
  return v;
}

export function optionalText(value: unknown, field: string, max = 500): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw badRequest(`${field} must be text.`);
  const v = value.trim();
  if (v.length > max) throw badRequest(`${field} must be at most ${max} characters.`);
  return v;
}

/** Postgres error code, if the error came from Postgres. */
export function pgCode(err: unknown): string | undefined {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = e?.code ?? e?.cause?.code;
  return typeof code === "string" ? code : undefined;
}

export const iso = (v: unknown): string | null =>
  v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString();
