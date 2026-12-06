-- Release 1: the Neuvex Console (apps/console).
--
-- People sign in with Google or GitHub, belong to workspaces (a workspace is one vendor
-- in the control plane) with a role, and manage that vendor's primitives, contracts,
-- keys and audit log. Everything the Console keeps of its own lives in the new
-- `console` schema. The Console connects as neuvex_console, which gets exactly the
-- access below.
--
-- Requires the neuvex_console role, created by hand on production as neondb_owner
-- before this runs (see README, "One-time database setup"). The check below stops the
-- migration with a clear message if it is missing.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'neuvex_console') THEN
    RAISE EXCEPTION 'The neuvex_console role does not exist. Create it on production as neondb_owner (README, "One-time database setup"), then rerun the migration.';
  END IF;
END
$$;
--> statement-breakpoint
CREATE SCHEMA "console";
--> statement-breakpoint

-- People ------------------------------------------------------------------------------
-- Not tied to a vendor, so no row-level security: only the Console's role can reach
-- these tables, and it looks people up by their own session or sign-in identity.
CREATE TABLE "console"."users" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "email" text NOT NULL,
  "name" text NOT NULL,
  "avatar_url" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "last_login_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "users_email_format" CHECK (position('@' in "email") > 1),
  CONSTRAINT "users_name_length" CHECK (char_length("name") BETWEEN 1 AND 200)
);
--> statement-breakpoint
CREATE INDEX "users_email_idx" ON "console"."users" (lower("email"));
--> statement-breakpoint
-- One row per way a person signs in. A Google and a GitHub account with the same
-- verified email address belong to the same person.
CREATE TABLE "console"."identities" (
  "provider" text NOT NULL,
  "subject" text NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "console"."users" ("id") ON DELETE CASCADE,
  "email" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "identities_pkey" PRIMARY KEY ("provider", "subject"),
  CONSTRAINT "identities_provider_valid" CHECK ("provider" IN ('google', 'github', 'test'))
);
--> statement-breakpoint
CREATE INDEX "identities_user_idx" ON "console"."identities" ("user_id");
--> statement-breakpoint
-- Signed-in browsers. The cookie holds a random token; only its SHA-256 is stored.
CREATE TABLE "console"."sessions" (
  "id" text PRIMARY KEY,
  "user_id" uuid NOT NULL REFERENCES "console"."users" ("id") ON DELETE CASCADE,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "expires_at" timestamptz NOT NULL,
  CONSTRAINT "sessions_id_format" CHECK ("id" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE INDEX "sessions_user_idx" ON "console"."sessions" ("user_id");
--> statement-breakpoint
CREATE INDEX "sessions_expires_idx" ON "console"."sessions" ("expires_at");
--> statement-breakpoint

-- Workspaces -------------------------------------------------------------------------
-- Everything below belongs to one vendor and has the same row-level security as the
-- control plane: rows are visible only to the vendor set in app.vendor_id.
CREATE TABLE "console"."workspaces" (
  "vendor_id" uuid PRIMARY KEY REFERENCES "control"."vendors" ("id") ON DELETE CASCADE,
  "is_sample" boolean NOT NULL DEFAULT false,
  "created_by" uuid REFERENCES "console"."users" ("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "console"."memberships" (
  "vendor_id" uuid NOT NULL REFERENCES "control"."vendors" ("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "console"."users" ("id") ON DELETE CASCADE,
  "role" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "memberships_pkey" PRIMARY KEY ("vendor_id", "user_id"),
  CONSTRAINT "memberships_role_valid" CHECK ("role" IN ('owner', 'admin', 'developer', 'builder'))
);
--> statement-breakpoint
CREATE INDEX "memberships_user_idx" ON "console"."memberships" ("user_id");
--> statement-breakpoint
-- Single-use invite links. The link holds a random token; only its SHA-256 is stored.
CREATE TABLE "console"."invites" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "vendor_id" uuid NOT NULL REFERENCES "control"."vendors" ("id") ON DELETE CASCADE,
  "token_hash" text NOT NULL,
  "role" text NOT NULL,
  "created_by" uuid REFERENCES "console"."users" ("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "expires_at" timestamptz NOT NULL,
  "accepted_by" uuid REFERENCES "console"."users" ("id") ON DELETE SET NULL,
  "accepted_at" timestamptz,
  "revoked_at" timestamptz,
  CONSTRAINT "invites_token_hash_key" UNIQUE ("token_hash"),
  CONSTRAINT "invites_token_hash_format" CHECK ("token_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "invites_role_valid" CHECK ("role" IN ('admin', 'developer', 'builder'))
);
--> statement-breakpoint
CREATE INDEX "invites_vendor_idx" ON "console"."invites" ("vendor_id");
--> statement-breakpoint
-- Every change made in the Console. The actor's name is copied so the record stays
-- readable after someone leaves.
CREATE TABLE "console"."activity" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "vendor_id" uuid NOT NULL REFERENCES "control"."vendors" ("id") ON DELETE CASCADE,
  "user_id" uuid REFERENCES "console"."users" ("id") ON DELETE SET NULL,
  "actor_name" text NOT NULL,
  "action" text NOT NULL,
  "summary" text NOT NULL,
  "ts" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX "activity_vendor_ts_idx" ON "console"."activity" ("vendor_id", "ts" DESC);
--> statement-breakpoint
-- The draft of a primitive's next contract. Published versions stay in
-- control.contract_versions, which never change.
CREATE TABLE "console"."contract_drafts" (
  "vendor_id" uuid NOT NULL,
  "primitive_id" uuid NOT NULL,
  "rules" jsonb NOT NULL,
  "updated_by" uuid REFERENCES "console"."users" ("id") ON DELETE SET NULL,
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "contract_drafts_pkey" PRIMARY KEY ("vendor_id", "primitive_id"),
  CONSTRAINT "contract_drafts_primitive_fk" FOREIGN KEY ("vendor_id", "primitive_id")
    REFERENCES "control"."primitives" ("vendor_id", "id") ON DELETE CASCADE,
  CONSTRAINT "contract_drafts_rules_shape" CHECK (coalesce(jsonb_typeof("rules" -> 'allow'), 'missing') = 'object')
);
--> statement-breakpoint
-- Who published each contract version, and why.
CREATE TABLE "console"."publications" (
  "vendor_id" uuid NOT NULL,
  "primitive_id" uuid NOT NULL,
  "version" integer NOT NULL,
  "published_by" uuid REFERENCES "console"."users" ("id") ON DELETE SET NULL,
  "publisher_name" text NOT NULL,
  "note" text NOT NULL DEFAULT '',
  CONSTRAINT "publications_pkey" PRIMARY KEY ("vendor_id", "primitive_id", "version"),
  CONSTRAINT "publications_version_fk" FOREIGN KEY ("vendor_id", "primitive_id", "version")
    REFERENCES "control"."contract_versions" ("vendor_id", "primitive_id", "version") ON DELETE CASCADE
);
--> statement-breakpoint
-- A name and creator for each API key, and which key is the Console's own test-bench key.
CREATE TABLE "console"."key_details" (
  "key_id" uuid PRIMARY KEY REFERENCES "control"."vendor_keys" ("id") ON DELETE CASCADE,
  "vendor_id" uuid NOT NULL REFERENCES "control"."vendors" ("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "kind" text NOT NULL DEFAULT 'user',
  "created_by" uuid REFERENCES "console"."users" ("id") ON DELETE SET NULL,
  "creator_name" text NOT NULL,
  CONSTRAINT "key_details_kind_valid" CHECK ("kind" IN ('user', 'test_bench'))
);
--> statement-breakpoint
-- Which OpenAPI operation each imported primitive came from, so a new import can show
-- what changed.
CREATE TABLE "console"."primitive_sources" (
  "vendor_id" uuid NOT NULL,
  "primitive_id" uuid NOT NULL,
  "method" text NOT NULL,
  "path" text NOT NULL,
  "operation_id" text,
  "response_fields" text[] NOT NULL DEFAULT '{}',
  "imported_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "primitive_sources_pkey" PRIMARY KEY ("vendor_id", "primitive_id"),
  CONSTRAINT "primitive_sources_operation_key" UNIQUE ("vendor_id", "method", "path"),
  CONSTRAINT "primitive_sources_primitive_fk" FOREIGN KEY ("vendor_id", "primitive_id")
    REFERENCES "control"."primitives" ("vendor_id", "id") ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE "console"."workspaces" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "console"."workspaces" AS PERMISSIVE FOR ALL TO public
  USING (vendor_id = nullif(current_setting('app.vendor_id', true), '')::uuid)
  WITH CHECK (vendor_id = nullif(current_setting('app.vendor_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "console"."memberships" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "console"."memberships" AS PERMISSIVE FOR ALL TO public
  USING (vendor_id = nullif(current_setting('app.vendor_id', true), '')::uuid)
  WITH CHECK (vendor_id = nullif(current_setting('app.vendor_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "console"."invites" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "console"."invites" AS PERMISSIVE FOR ALL TO public
  USING (vendor_id = nullif(current_setting('app.vendor_id', true), '')::uuid)
  WITH CHECK (vendor_id = nullif(current_setting('app.vendor_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "console"."activity" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "console"."activity" AS PERMISSIVE FOR ALL TO public
  USING (vendor_id = nullif(current_setting('app.vendor_id', true), '')::uuid)
  WITH CHECK (vendor_id = nullif(current_setting('app.vendor_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "console"."contract_drafts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "console"."contract_drafts" AS PERMISSIVE FOR ALL TO public
  USING (vendor_id = nullif(current_setting('app.vendor_id', true), '')::uuid)
  WITH CHECK (vendor_id = nullif(current_setting('app.vendor_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "console"."publications" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "console"."publications" AS PERMISSIVE FOR ALL TO public
  USING (vendor_id = nullif(current_setting('app.vendor_id', true), '')::uuid)
  WITH CHECK (vendor_id = nullif(current_setting('app.vendor_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "console"."key_details" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "console"."key_details" AS PERMISSIVE FOR ALL TO public
  USING (vendor_id = nullif(current_setting('app.vendor_id', true), '')::uuid)
  WITH CHECK (vendor_id = nullif(current_setting('app.vendor_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "console"."primitive_sources" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "console"."primitive_sources" AS PERMISSIVE FOR ALL TO public
  USING (vendor_id = nullif(current_setting('app.vendor_id', true), '')::uuid)
  WITH CHECK (vendor_id = nullif(current_setting('app.vendor_id', true), '')::uuid);
--> statement-breakpoint

-- Lookups across workspaces -------------------------------------------------------------
-- A person's workspace list, and an invite found by its token, are the only reads that
-- cross vendors. Each runs with the owner's rights, returns only what it names, and is
-- closed to everyone but the Console.
CREATE FUNCTION "console"."user_workspaces"(p_user uuid)
RETURNS TABLE (
  vendor_id uuid, slug text, name text, region text, provision_status text,
  role text, is_sample boolean, members integer, owners integer, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT v.id, v.slug, v.name, v.region, v.provision_status, m.role,
         coalesce(w.is_sample, false),
         (SELECT count(*)::integer FROM console.memberships x WHERE x.vendor_id = v.id),
         (SELECT count(*)::integer FROM console.memberships x WHERE x.vendor_id = v.id AND x.role = 'owner'),
         v.created_at
  FROM console.memberships m
  JOIN control.vendors v ON v.id = m.vendor_id
  LEFT JOIN console.workspaces w ON w.vendor_id = v.id
  WHERE m.user_id = p_user
  ORDER BY coalesce(w.is_sample, false), v.created_at
$$;
--> statement-breakpoint
CREATE FUNCTION "console"."find_invite"(p_token_hash text)
RETURNS TABLE (
  id uuid, vendor_id uuid, workspace_name text, role text,
  expires_at timestamptz, accepted_at timestamptz, revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT i.id, i.vendor_id, v.name, i.role, i.expires_at, i.accepted_at, i.revoked_at
  FROM console.invites i
  JOIN control.vendors v ON v.id = i.vendor_id
  WHERE i.token_hash = p_token_hash
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "console"."user_workspaces"(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "console"."find_invite"(text) FROM PUBLIC;
--> statement-breakpoint

-- The Console's access ----------------------------------------------------------------
GRANT USAGE ON SCHEMA "control", "audit", "console" TO "neuvex_console";
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "console" TO "neuvex_console";
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "console"."user_workspaces"(uuid), "console"."find_invite"(text) TO "neuvex_console";
--> statement-breakpoint
-- Vendors: create one (the Console picks its id and acts for it), rename it, delete it.
-- Tiers and provisioning columns stay with the provisioner and with people.
GRANT SELECT, DELETE ON "control"."vendors" TO "neuvex_console";
--> statement-breakpoint
GRANT INSERT ("id", "slug", "name", "region") ON "control"."vendors" TO "neuvex_console";
--> statement-breakpoint
GRANT UPDATE ("name", "updated_at") ON "control"."vendors" TO "neuvex_console";
--> statement-breakpoint
GRANT SELECT ON "control"."vendor_keys" TO "neuvex_console";
--> statement-breakpoint
GRANT INSERT ("vendor_id", "key_prefix", "key_hash", "scopes") ON "control"."vendor_keys" TO "neuvex_console";
--> statement-breakpoint
GRANT UPDATE ("revoked_at") ON "control"."vendor_keys" TO "neuvex_console";
--> statement-breakpoint
GRANT SELECT, DELETE ON "control"."primitives" TO "neuvex_console";
--> statement-breakpoint
GRANT INSERT ("vendor_id", "name", "description") ON "control"."primitives" TO "neuvex_console";
--> statement-breakpoint
GRANT UPDATE ("description") ON "control"."primitives" TO "neuvex_console";
--> statement-breakpoint
-- Contract versions can only be added; a trigger already refuses edits and deletes.
GRANT SELECT ON "control"."contract_versions" TO "neuvex_console";
--> statement-breakpoint
GRANT INSERT ("vendor_id", "primitive_id", "version", "rules") ON "control"."contract_versions" TO "neuvex_console";
--> statement-breakpoint
GRANT SELECT ON "control"."usage_daily" TO "neuvex_console";
--> statement-breakpoint
-- The vendor's own audit log, read-only. Inserts stay with the gateway.
GRANT SELECT ON "audit"."events", "audit"."checkpoints" TO "neuvex_console";
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "audit"."verify_checkpoint"(date) TO "neuvex_console";
--> statement-breakpoint
-- GRANT only warns when the grantor lacks the right to grant, so check the result.
DO $$
BEGIN
  IF NOT has_schema_privilege('neuvex_console', 'control', 'USAGE') THEN
    RAISE EXCEPTION 'neuvex_console has no USAGE on schema control. As neondb_owner, run: GRANT USAGE ON SCHEMA control TO neuvex_migrator WITH GRANT OPTION; then rerun the migration.';
  END IF;
END
$$;
--> statement-breakpoint

-- Audit log: which key made each call, and which fields it asked for -----------------
-- Lets the Console show a decision's key prefix and requested fields. Both columns are
-- written by the gateway from this release on, and are NULL / empty for older rows.
-- audit.event_text() lists the hashed fields by name, so these two stay outside the
-- daily checkpoint hash and every existing checkpoint still verifies.
ALTER TABLE "audit"."events" ADD COLUMN "key_id" uuid;
--> statement-breakpoint
ALTER TABLE "audit"."events" ADD COLUMN "requested_fields" text[] NOT NULL DEFAULT '{}';
