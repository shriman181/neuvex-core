import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { INBOXLY_OPENAPI } from "../src/shared/inboxly.ts";
import { planImport, readOperations } from "../src/shared/openapi.ts";
import { createHarness, type Browser, type Harness } from "./harness.ts";

// The release 1 acceptance checks (PRODUCT.md), run against the API.

let h: Harness;
let ann: Browser;
let sampleId: string;
let wsId: string;

beforeAll(async () => {
  h = await createHarness({ provision: true });
  ann = h.browser();
  await ann.signIn("Ann Owner", "ann@acme.example");
});

afterAll(async () => {
  await h?.close();
});

async function events(b: Browser, ws: string, query = "") {
  await h.flush();
  const r = await b.call("GET", `/api/w/${ws}/audit${query}`);
  expect(r.status).toBe(200);
  return r.body.events as Array<Record<string, any>>;
}

describe("1. sign-in", () => {
  it("knows who is signed in, and nobody otherwise", async () => {
    const me = await ann.call("GET", "/api/me");
    expect(me.body.user).toMatchObject({ name: "Ann Owner", email: "ann@acme.example" });
    const stranger = await h.browser().call("GET", "/api/me");
    expect(stranger.body.user).toBeNull();
    expect((await h.browser().call("GET", "/api/workspaces")).status).toBe(401);
  });

  it("refuses the stand-in sign-in in production", async () => {
    const prod = await createHarness({ envOverrides: { APP_ENV: "production" } });
    const r = await prod.browser().call("POST", "/api/auth/test", { name: "X", email: "x@y.example" });
    expect(r.status).toBe(404);
    await prod.close();
  });

  it("refuses state-changing requests without the Console's header", async () => {
    const r = await ann.call("POST", "/api/workspaces/sample", {}, { "x-neuvex": "" });
    expect(r.status).toBe(403);
  });

  it("signs in with Google, and with GitHub as the same person when the email matches", async () => {
    const g = await createHarness({
      envOverrides: { GOOGLE_CLIENT_ID: "gid", GOOGLE_CLIENT_SECRET: "gsecret", GITHUB_CLIENT_ID: "hid", GITHUB_CLIENT_SECRET: "hsecret" },
    });
    const payload = btoa(JSON.stringify({ iss: "https://accounts.google.com", aud: "gid", sub: "g-123", email: "bea@globex.example", email_verified: true, name: "Bea", exp: Date.now() / 1000 + 600 }));
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith("https://oauth2.googleapis.com/token")) return Response.json({ id_token: `x.${payload}.y` });
      if (url.startsWith("https://github.com/login/oauth/access_token")) return Response.json({ access_token: "gho_test" });
      if (url === "https://api.github.com/user") return Response.json({ id: 77, login: "bea", name: null, avatar_url: "https://avatars.example/77" });
      if (url === "https://api.github.com/user/emails") return Response.json([{ email: "bea@globex.example", primary: true, verified: true }]);
      throw new Error(`unexpected fetch ${url}`);
    });
    try {
      for (const provider of ["google", "github"] as const) {
        const b = g.browser();
        const start = await b.call("GET", `/api/auth/${provider}/start?next=/w/abc`);
        expect(start.status).toBe(302);
        const state = new URL(start.headers.get("location")!).searchParams.get("state");
        const oauthCookie = start.headers.getSetCookie().find((c) => c.startsWith("nvx_oauth="))!.split(";")[0]!;
        const done = await b.call("GET", `/api/auth/${provider}/callback?code=abc&state=${state}`, undefined, { cookie: oauthCookie });
        expect(done.status).toBe(302);
        expect(done.headers.get("location")).toBe("/w/abc");
        expect((await b.call("GET", "/api/me")).body.user.email).toBe("bea@globex.example");
      }
      const people = await g.pg.query("SELECT count(*)::int AS n FROM console.users");
      expect(people.rows).toEqual([{ n: 1 }]);
      const ids = await g.pg.query("SELECT provider FROM console.identities ORDER BY provider");
      expect(ids.rows).toEqual([{ provider: "github" }, { provider: "google" }]);

      // A callback whose state doesn't match the cookie is refused.
      const bad = await g.browser().call("GET", "/api/auth/google/callback?code=abc&state=forged");
      expect(bad.headers.get("location")).toBe("/signin?error=sign_in_expired");
    } finally {
      fetchMock.mockRestore();
      await g.close();
    }
  });
});

describe("2. the sample", () => {
  it("adds three published primitives and real decisions in the audit log", async () => {
    const r = await ann.call("POST", "/api/workspaces/sample", {});
    expect(r.status).toBe(201);
    sampleId = r.body.id;
    const prims = await ann.call("GET", `/api/w/${sampleId}/primitives`);
    expect(prims.body.primitives.map((p: any) => [p.name, p.version])).toEqual([
      ["email.get_message", 1],
      ["email.list_messages", 1],
      ["email.update_labels", 1],
    ]);
    const log = await events(ann, sampleId);
    expect(log).toHaveLength(7);
    expect(log.filter((e) => e.decision === "denied")).toHaveLength(4);
    expect(log.every((e) => e.endUserRef === "console_test_bench" && e.keyPrefix?.startsWith("nvx_test_"))).toBe(true);
  });

  it("adding it again returns the same sample", async () => {
    const r = await ann.call("POST", "/api/workspaces/sample", {});
    expect(r.body).toEqual({ id: sampleId, existing: true });
  });
});

describe("3-4. the test bench", () => {
  it("allows list_messages and redacts from.address", async () => {
    const r = await ann.call("POST", `/api/w/${sampleId}/test-bench`, {
      primitive: "email.list_messages",
      action: "read",
      data: [{ id: "m1", from: { name: "Priya", address: "priya@x.example" }, subject: "Hi", body: "secret", thread_token: "t" }],
    });
    expect(r.status).toBe(200);
    expect(r.body.body.decision).toBe("allowed");
    expect(r.body.body.data).toEqual([{ id: "m1", from: { name: "Priya", address: "[redacted]" }, subject: "Hi" }]);
  });

  it("denies headers on get_message, and both tests are in the audit log", async () => {
    const r = await ann.call("POST", `/api/w/${sampleId}/test-bench`, { primitive: "email.get_message", action: "read", fields: ["id", "headers"] });
    expect(r.body.body).toMatchObject({ decision: "denied", reason: "field_denied", detail: "headers" });
    const log = await events(ann, sampleId);
    expect(log).toHaveLength(9);
    expect(log[0]).toMatchObject({ primitive: "email.get_message", decision: "denied", requestedFields: ["id", "headers"] });
  });
});

describe("5. a real workspace", () => {
  it("creates the workspace, then its Neon project", async () => {
    const r = await ann.call("POST", "/api/workspaces", { name: "Acme Mail", slug: "acme-mail", region: "aws-ap-southeast-1" });
    expect(r.status).toBe(201);
    wsId = r.body.id;
    const p = await ann.call("POST", `/api/w/${wsId}/provision`, {});
    expect(p.status).toBe(202);
    await h.flush();
    expect(h.provisioned).toEqual(["acme-mail"]);
    const home = await ann.call("GET", `/api/w/${wsId}`);
    expect(home.body.workspace).toMatchObject({ name: "Acme Mail", slug: "acme-mail", provisionStatus: "ready", role: "owner" });
    expect(home.body.checklist).toEqual({ connected: false, published: false, key: false, call: false });
  });

  it("refuses a taken short name and a bad one", async () => {
    expect((await ann.call("POST", "/api/workspaces", { name: "Again", slug: "acme-mail" })).status).toBe(409);
    expect((await ann.call("POST", "/api/workspaces", { name: "Bad", slug: "Not OK!" })).status).toBe(400);
  });

  it("limits each person to three workspaces, not counting the sample", async () => {
    await ann.call("POST", "/api/workspaces", { name: "Two", slug: "acme-two" });
    await ann.call("POST", "/api/workspaces", { name: "Three", slug: "acme-three" });
    const fourth = await ann.call("POST", "/api/workspaces", { name: "Four", slug: "acme-four" });
    expect(fourth.status).toBe(409);
    expect(fourth.body.code).toBe("limit_reached");
  });
});

describe("6. the import", () => {
  it("turns operations into draft primitives that are safe by default", async () => {
    const ops = readOperations(INBOXLY_OPENAPI);
    const sources = await ann.call("GET", `/api/w/${wsId}/import/sources`);
    const plan = planImport(ops, sources.body.sources);
    expect(plan.rows.every((r) => r.status === "new")).toBe(true);
    const r = await ann.call("POST", `/api/w/${wsId}/import`, {
      filename: "inboxly-openapi.json",
      operations: plan.rows.map((row) => ({ ...row, description: row.summary })),
    });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ created: 7, updated: 0 });

    const prims = (await ann.call("GET", `/api/w/${wsId}/primitives`)).body.primitives as any[];
    expect(prims.map((p) => p.name).sort()).toEqual([
      "account.get_account",
      "contacts.list_contacts",
      "email.delete_message",
      "email.get_message",
      "email.list_messages",
      "email.send_message",
      "email.update_labels",
    ]);
    expect(prims.every((p) => p.version === null && p.hasDraft)).toBe(true);

    const byName = async (name: string) => {
      const id = prims.find((p) => p.name === name).id;
      return (await ann.call("GET", `/api/w/${wsId}/primitives/${id}`)).body;
    };
    const contacts = await byName("contacts.list_contacts");
    expect(contacts.draft.rules.allow.actions).toEqual(["read"]);
    expect(contacts.draft.rules.redact).toEqual(expect.arrayContaining(["name", "email", "phone"]));
    const accountDraft = (await byName("account.get_account")).draft.rules;
    expect(accountDraft.deny.fields).toEqual(["api_token", "password"]);
    expect(accountDraft.allow.fields).not.toContain("password");
    expect((await byName("email.send_message")).draft.rules.allow.actions).toEqual([]);
    expect((await byName("email.list_messages")).draft.rules.redact).toEqual(expect.arrayContaining(["from.address", "from.name"]));
  });

  it("a second import shows what changed and never touches contracts", async () => {
    const changed = structuredClone(INBOXLY_OPENAPI) as any;
    changed.paths["/contacts"].get.responses["200"].content["application/json"].schema.items.properties.avatar = { type: "string" };
    delete changed.paths["/account"];
    const sources = await ann.call("GET", `/api/w/${wsId}/import/sources`);
    const plan = planImport(readOperations(changed), sources.body.sources);
    expect(plan.rows.find((r) => r.path === "/contacts")?.status).toBe("changed");
    expect(plan.rows.filter((r) => r.status === "unchanged")).toHaveLength(5);
    expect(plan.removed.map((r) => r.primitive)).toEqual(["account.get_account"]);
  });
});

let listId: string;

describe("7. versions", () => {
  it("publishes version 1 and 2 from drafts; the test bench uses the latest at once", async () => {
    const prims = (await ann.call("GET", `/api/w/${wsId}/primitives`)).body.primitives as any[];
    listId = prims.find((p) => p.name === "email.list_messages").id;
    expect((await ann.call("POST", `/api/w/${wsId}/primitives/${listId}/publish`, { note: "" })).status).toBe(400);
    const v1 = await ann.call("POST", `/api/w/${wsId}/primitives/${listId}/publish`, { note: "First version from the import" });
    expect(v1.body).toEqual({ version: 1 });
    expect((await ann.call("POST", `/api/w/${wsId}/primitives/${listId}/publish`, { note: "again" })).status).toBe(409);

    const draft = await ann.call("PUT", `/api/w/${wsId}/primitives/${listId}/draft`, {
      rules: { allow: { actions: ["read"], fields: ["id", "subject"] }, redact: [] },
    });
    expect(draft.status).toBe(200);
    const v2 = await ann.call("POST", `/api/w/${wsId}/primitives/${listId}/publish`, { note: "Subjects only" });
    expect(v2.body).toEqual({ version: 2 });

    const detail = await ann.call("GET", `/api/w/${wsId}/primitives/${listId}`);
    expect(detail.body.versions.map((v: any) => [v.version, v.publishedBy, v.note])).toEqual([
      [2, "Ann Owner", "Subjects only"],
      [1, "Ann Owner", "First version from the import"],
    ]);
    expect(detail.body.draft).toBeNull();

    const test = await ann.call("POST", `/api/w/${wsId}/test-bench`, {
      primitive: "email.list_messages",
      action: "read",
      data: [{ id: "m1", subject: "Hi", body: "secret" }],
    });
    expect(test.body.body).toMatchObject({ decision: "allowed", contract_version: 2, data: [{ id: "m1", subject: "Hi" }] });
  });

  it("refuses malformed rules", async () => {
    const r = await ann.call("PUT", `/api/w/${wsId}/primitives/${listId}/draft`, { rules: { allow: { actions: ["Read Everything"] } } });
    expect(r.status).toBe(400);
  });

  it("can't remove a published primitive", async () => {
    expect((await ann.call("DELETE", `/api/w/${wsId}/primitives/${listId}`)).status).toBe(409);
  });
});

let liveKey: string;

describe("8. keys", () => {
  it("creates a key shown once, audits its calls with its prefix, and revokes it", async () => {
    const created = await ann.call("POST", `/api/w/${wsId}/keys`, { name: "Backend", scopes: ["gateway:check"] });
    expect(created.status).toBe(201);
    liveKey = created.body.key;
    expect(liveKey).toMatch(/^nvx_live_/);
    const list = (await ann.call("GET", `/api/w/${wsId}/keys`)).body.keys as any[];
    expect(list.find((k) => k.name === "Backend")).toMatchObject({ prefix: liveKey.slice(0, 13), creator: "Ann Owner", kind: "user" });
    expect(JSON.stringify(list)).not.toContain(liveKey);

    const check = await h.gateway("/v1/check", liveKey, { primitive: "email.list_messages", action: "read" });
    expect(check.status).toBe(200);
    const log = await events(ann, wsId);
    expect(log[0]).toMatchObject({ keyPrefix: liveKey.slice(0, 13), primitive: "email.list_messages" });
    expect((await ann.call("GET", `/api/w/${wsId}`)).body.checklist).toEqual({ connected: true, published: true, key: true, call: true });

    const keyId = list.find((k) => k.name === "Backend").id;
    expect((await ann.call("POST", `/api/w/${wsId}/keys/${keyId}/revoke`, {})).status).toBe(200);
    const after = await h.gateway("/v1/check", liveKey, { primitive: "email.list_messages", action: "read" });
    expect(after.status).toBe(401);
  });

  it("won't revoke the test-bench key", async () => {
    const list = (await ann.call("GET", `/api/w/${wsId}/keys`)).body.keys as any[];
    const bench = list.find((k) => k.kind === "test_bench");
    expect((await ann.call("POST", `/api/w/${wsId}/keys/${bench.id}/revoke`, {})).status).toBe(409);
  });
});

describe("9. roles", () => {
  let dev: Browser;
  let builder: Browser;
  let outsider: Browser;

  it("invites a developer and a builder by link", async () => {
    dev = h.browser();
    builder = h.browser();
    outsider = h.browser();
    await dev.signIn("Dev", "dev@acme.example");
    await builder.signIn("Bo Builder", "bo@acme.example");
    await outsider.signIn("Olu", "olu@other.example");
    for (const [b, role] of [[dev, "developer"], [builder, "builder"]] as const) {
      const inv = await ann.call("POST", `/api/w/${wsId}/invites`, { role });
      expect(inv.status).toBe(201);
      const token = inv.body.link.split("/invite/")[1];
      expect((await b.call("GET", `/api/invites/${token}`)).body).toMatchObject({ workspaceName: "Acme Mail", role, status: "open" });
      expect((await b.call("POST", `/api/invites/${token}/accept`, {})).body).toEqual({ workspaceId: wsId, already: false });
      expect((await outsider.call("POST", `/api/invites/${token}/accept`, {})).status).toBe(410);
    }
  });

  it("a developer can publish contracts but not see members", async () => {
    const prims = (await dev.call("GET", `/api/w/${wsId}/primitives`)).body.primitives as any[];
    const labels = prims.find((p) => p.name === "email.update_labels").id;
    await dev.call("PUT", `/api/w/${wsId}/primitives/${labels}/draft`, { rules: { allow: { actions: ["update"], fields: ["labels"] } } });
    expect((await dev.call("POST", `/api/w/${wsId}/primitives/${labels}/publish`, { note: "Labels on" })).body).toEqual({ version: 1 });
    expect((await dev.call("GET", `/api/w/${wsId}/members`)).status).toBe(403);
  });

  it("a builder can read published contracts but not drafts, edits or keys", async () => {
    const prims = (await builder.call("GET", `/api/w/${wsId}/primitives`)).body.primitives as any[];
    expect(prims.every((p) => p.hasDraft === false)).toBe(true);
    const detail = await builder.call("GET", `/api/w/${wsId}/primitives/${listId}`);
    expect(detail.body.versions).toHaveLength(2);
    expect(detail.body.draft).toBeNull();
    expect((await builder.call("PUT", `/api/w/${wsId}/primitives/${listId}/draft`, { rules: { allow: { actions: ["read"] } } })).status).toBe(403);
    expect((await builder.call("GET", `/api/w/${wsId}/keys`)).status).toBe(403);
    expect((await builder.call("GET", `/api/w/${wsId}/audit`)).status).toBe(403);
  });

  it("someone from another workspace gets not found", async () => {
    expect((await outsider.call("GET", `/api/w/${wsId}`)).status).toBe(404);
    expect((await outsider.call("GET", `/api/w/${wsId}/primitives`)).status).toBe(404);
    expect((await outsider.call("GET", `/api/w/00000000-0000-4000-8000-000000000000`)).status).toBe(404);
  });

  it("the last owner can't be demoted, and only owners make owners", async () => {
    const members = (await ann.call("GET", `/api/w/${wsId}/members`)).body.members as any[];
    const annId = members.find((m) => m.you).userId;
    expect((await ann.call("PATCH", `/api/w/${wsId}/members/${annId}`, { role: "developer" })).status).toBe(409);
    const devId = members.find((m) => m.name === "Dev").userId;
    expect((await ann.call("PATCH", `/api/w/${wsId}/members/${devId}`, { role: "admin" })).status).toBe(200);
    expect((await dev.call("PATCH", `/api/w/${wsId}/members/${devId}`, { role: "owner" })).status).toBe(403);
  });
});

describe("10. isolation", () => {
  it("a key from one workspace can't check against another's primitives or read its audit log", async () => {
    const other = (await ann.call("POST", `/api/w/${sampleId}/keys`, { name: "Sample key", scopes: ["gateway:check", "audit:read"] })).body.key;
    // The sample has no email.send_message; Acme Mail does.
    const r = await h.gateway("/v1/check", other, { primitive: "email.send_message", action: "create" });
    expect(r.status).toBe(404);
    const summary = await h.gateway("/v1/audit/summary", other);
    const acmeEvents = (await events(ann, wsId)).length;
    expect(summary.body.total).not.toBe(acmeEvents);
  });
});

describe("11. exports and accounts", () => {
  it("exports the audit log in pages matching the explorer", async () => {
    const all = await events(ann, sampleId, "?limit=5000");
    const paged: any[] = [];
    let next: string | null = null;
    do {
      const r = await ann.call("GET", `/api/w/${sampleId}/audit?limit=4${next ? `&before=${next}` : ""}`);
      paged.push(...r.body.events);
      next = r.body.next;
    } while (next);
    expect(paged.map((e) => e.id)).toEqual(all.map((e) => e.id));
  });

  it("export my data gives a JSON file", async () => {
    const r = await ann.call("GET", "/api/account/export");
    expect(r.headers.get("content-disposition")).toContain("attachment");
    const data = r.body;
    expect(data.person.email).toBe("ann@acme.example");
    expect(data.workspaces.length).toBeGreaterThanOrEqual(4);
    expect(data.activity.length).toBeGreaterThan(5);
  });

  it("refuses to delete the account of the only owner of a workspace with members", async () => {
    const r = await ann.call("DELETE", "/api/account");
    expect(r.status).toBe(409);
    expect(r.body.error).toContain("Acme Mail");
  });

  it("deletes an account and the workspaces only that person was in", async () => {
    const solo = h.browser();
    await solo.signIn("Solo", "solo@x.example");
    await solo.call("POST", "/api/workspaces/sample", {});
    const r = await solo.call("DELETE", "/api/account");
    expect(r.body).toEqual({ ok: true, deletedWorkspaces: 1 });
    expect((await solo.call("GET", "/api/me")).body.user).toBeNull();
  });

  it("records activity for each change", async () => {
    const r = await ann.call("GET", `/api/w/${wsId}/activity`);
    const actions = (r.body.activity as any[]).map((a) => a.action);
    for (const a of ["workspace.created", "primitives.imported", "contract.published", "key.created", "key.revoked", "invite.created", "member.joined", "member.role_changed"]) {
      expect(actions).toContain(a);
    }
  });

  it("reports health", async () => {
    const r = await ann.call("GET", "/api/health");
    expect(r.body).toMatchObject({ database: true, gateway: true });
  });
});
