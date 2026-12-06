import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase } from "../src/testing.js";

// What neuvex_console, the Console's role, can and cannot do (migration 0007).

const VENDOR_A = "00000000-0000-4000-8000-0000000000a1";
const VENDOR_B = "00000000-0000-4000-8000-0000000000b1";
const USER = "00000000-0000-4000-8000-0000000000c1";

let pg: PGlite;

async function asConsole<T>(vendorId: string | null, fn: () => Promise<T>): Promise<T> {
  await pg.exec("SET ROLE neuvex_console");
  await pg.query("SELECT set_config('app.vendor_id', $1, false)", [vendorId ?? ""]);
  try {
    return await fn();
  } finally {
    await pg.exec("RESET ROLE");
    await pg.query("SELECT set_config('app.vendor_id', '', false)");
  }
}

const rows = async (sql: string, params: unknown[] = []) =>
  (await pg.query<Record<string, unknown>>(sql, params)).rows;

beforeAll(async () => {
  pg = await createTestDatabase();
  await pg.query(`INSERT INTO console.users (id, email, name) VALUES ($1, 'ann@example.com', 'Ann')`, [USER]);
});

afterAll(async () => {
  await pg?.close();
});

describe("console access", () => {
  it("creates a vendor only for the vendor it acts for", async () => {
    await asConsole(VENDOR_A, async () => {
      await pg.query("INSERT INTO control.vendors (id, slug, name, region) VALUES ($1, 'acme', 'Acme', 'aws-ap-southeast-1')", [VENDOR_A]);
      await pg.query("INSERT INTO console.memberships (vendor_id, user_id, role) VALUES ($1, $2, 'owner')", [VENDOR_A, USER]);
      await expect(
        pg.query("INSERT INTO control.vendors (id, slug, name) VALUES ($1, 'globex', 'Globex')", [VENDOR_B]),
      ).rejects.toThrow(/row-level security/);
    });
    await asConsole(VENDOR_B, async () => {
      await pg.query("INSERT INTO control.vendors (id, slug, name) VALUES ($1, 'globex', 'Globex')", [VENDOR_B]);
    });
  });

  it("cannot change a vendor's tier or provisioning columns", async () => {
    await asConsole(VENDOR_A, async () => {
      await expect(pg.query("UPDATE control.vendors SET tier = 'enterprise' WHERE id = $1", [VENDOR_A])).rejects.toThrow(/permission denied/);
      await expect(pg.query("UPDATE control.vendors SET provision_status = 'ready' WHERE id = $1", [VENDOR_A])).rejects.toThrow(/permission denied/);
      const renamed = await pg.query("UPDATE control.vendors SET name = 'Acme Mail' WHERE id = $1", [VENDOR_A]);
      expect(renamed.affectedRows).toBe(1);
    });
  });

  it("lists a person's workspaces across vendors through user_workspaces only", async () => {
    await asConsole(null, async () => {
      expect(await rows("SELECT id FROM control.vendors")).toEqual([]);
      expect(await rows("SELECT vendor_id FROM console.memberships")).toEqual([]);
      const list = await rows("SELECT vendor_id, role, members, owners FROM console.user_workspaces($1)", [USER]);
      expect(list).toEqual([{ vendor_id: VENDOR_A, role: "owner", members: 1, owners: 1 }]);
    });
  });

  it("adds contract versions but never edits them", async () => {
    await asConsole(VENDOR_A, async () => {
      const [p] = (await pg.query<{ id: string }>("INSERT INTO control.primitives (vendor_id, name) VALUES ($1, 'email.list') RETURNING id", [VENDOR_A])).rows;
      await pg.query(`INSERT INTO control.contract_versions (vendor_id, primitive_id, version, rules) VALUES ($1, $2, 1, '{"allow":{"actions":["read"]}}')`, [VENDOR_A, p!.id]);
      await pg.query("INSERT INTO console.publications (vendor_id, primitive_id, version, publisher_name, note) VALUES ($1, $2, 1, 'Ann', 'first')", [VENDOR_A, p!.id]);
      await expect(pg.query(`UPDATE control.contract_versions SET rules = '{"allow":{"actions":["delete"]}}'`)).rejects.toThrow(/permission denied/);
    });
  });

  it("reads its own vendor's audit log, and never writes to it", async () => {
    await pg.query(
      `INSERT INTO audit.events (vendor_id, request_id, primitive, action, decision, reason)
       VALUES ($1, gen_random_uuid(), 'email.list', 'read', 'allowed', 'allowed'),
              ($2, gen_random_uuid(), 'crm.get', 'read', 'denied', 'action_denied')`,
      [VENDOR_A, VENDOR_B],
    );
    await asConsole(VENDOR_A, async () => {
      expect(await rows("SELECT primitive FROM audit.events")).toEqual([{ primitive: "email.list" }]);
      await expect(
        pg.query("INSERT INTO audit.events (vendor_id, request_id, primitive, action, decision, reason) VALUES ($1, gen_random_uuid(), 'x.y', 'read', 'allowed', 'allowed')", [VENDOR_A]),
      ).rejects.toThrow(/permission denied/);
    });
  });

  it("cannot create keys for another vendor", async () => {
    await asConsole(VENDOR_A, async () => {
      await expect(
        pg.query("INSERT INTO control.vendor_keys (vendor_id, key_prefix, key_hash, scopes) VALUES ($1, 'nvx_live_abcd', repeat('a', 64), '{gateway:check}')", [VENDOR_B]),
      ).rejects.toThrow(/row-level security/);
    });
  });

  it("finds an invite by its token hash, whatever vendor it acts for", async () => {
    await asConsole(VENDOR_A, async () => {
      await pg.query("INSERT INTO console.invites (vendor_id, token_hash, role, expires_at) VALUES ($1, repeat('b', 64), 'developer', now() + interval '7 days')", [VENDOR_A]);
    });
    await asConsole(null, async () => {
      expect(await rows("SELECT workspace_name, role FROM console.find_invite(repeat('b', 64))")).toEqual([
        { workspace_name: "Acme Mail", role: "developer" },
      ]);
    });
  });

  it("deleting a vendor removes its Console rows and contract history", async () => {
    await asConsole(VENDOR_A, async () => {
      await pg.query("DELETE FROM control.vendors WHERE id = $1", [VENDOR_A]);
    });
    expect(await rows("SELECT count(*)::int AS n FROM console.memberships WHERE vendor_id = $1", [VENDOR_A])).toEqual([{ n: 0 }]);
    expect(await rows("SELECT count(*)::int AS n FROM control.contract_versions WHERE vendor_id = $1", [VENDOR_A])).toEqual([{ n: 0 }]);
    expect(await rows("SELECT count(*)::int AS n FROM console.invites WHERE vendor_id = $1", [VENDOR_A])).toEqual([{ n: 0 }]);
  });
});
