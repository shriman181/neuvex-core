# neuvex-core

The core of [Neuvex](https://neuvex.cloud): infrastructure that lets AI coding agents safely customize the software people use, while the software company keeps control of its data and logic.

**Use it: [Neuvex Console](https://app.neuvex.cloud)**, sign in with Google or GitHub. **Try it without signing in: [Neuvex Playground](https://neuvex-playground.neuvex.workers.dev).** Play an AI agent against the real gateway. Contracts come from Neon Postgres, the data you get back is cut down and redacted, and every decision lands in an append-only audit log in Neon.

Every Neuvex database is a [Neon](https://neon.com) project or branch (Neon is part of Databricks): one Neon project for the control plane, one per vendor, and a Neon branch for every pull request and every agent sandbox. The Workers run on Cloudflare.

**Status.** In production: the control plane, the gateway with its audit log, a Neon branch per pull request, and the Playground. Built and merged: a Neon project per vendor with a schema-only fixtures branch. Next: the Neuvex Console at app.neuvex.cloud, where software companies sign in and set what AI agents may do. Its spec is [PRODUCT.md](PRODUCT.md).

## Control plane

Eight tables in the `control` schema. Every row belongs to one vendor.

| Table | Holds |
| --- | --- |
| `vendors` | Each software company on Neuvex: slug, tier, its Neon project and region |
| `vendor_keys` | Vendors' API keys, stored only as SHA-256 hashes plus a display prefix |
| `primitives` | Each capability a vendor exposes, named like `email.list_messages` |
| `contract_versions` | The rules for each version of a primitive. Immutable once written |
| `molds` | Interfaces built for a vendor's end users, keyed by the vendor's opaque user ID |
| `mold_versions` | Each published change to a mold, with its bundle and up/down SQL. Immutable |
| `agent_sessions` | Agent build sessions and their Neon sandbox branches |
| `usage_daily` | Molded sessions and primitive calls per vendor per day, for billing |

**Tenant isolation.** Row-level security is on for every table. A connection sees and writes only the rows of the vendor named in `app.vendor_id`, so every transaction from an app must start with:

```sql
SELECT set_config('app.vendor_id', '<vendor uuid>', true);
```

If it is not set, queries return no rows rather than everyone's. Child tables also reference their parent through `(vendor_id, id)`, so a row can never point at another vendor's primitive or mold, even from an admin connection. Table owners (`neuvex_migrator`) and Neon's admin role bypass row-level security; apps never use either.

**Data rules enforced by the database:** contract and mold versions can't be edited or deleted (only removed with their vendor), contracts must have an `allow` block, end-user references can't be email addresses, and slugs and primitive names must follow their formats.

## Gateway

A Cloudflare Worker (`apps/gateway`) that sits between an AI agent and a vendor's API. Before an agent's call goes through, the vendor's backend asks the gateway whether the call is allowed and gets back only the data the agent may see.

```http
POST /v1/check
Authorization: Bearer nvx_live_...
Content-Type: application/json

{
  "primitive": "email.list_messages",
  "action": "read",
  "fields": ["id", "subject", "from"],          // optional
  "session_id": "<agent session uuid>",          // optional
  "end_user_ref": "user_42",                     // optional; your opaque ID, never an email
  "data": [{ "id": "m1", "from": { "address": "ann@x.io" }, "body": "..." }]   // optional
}
```

It checks the key (scope `gateway:check`), loads the latest contract version for that primitive, and answers:

| Outcome | Response |
| --- | --- |
| Allowed | `200` with `decision: "allowed"`, `contract_version`, `allowed_fields`, `redact`, and `data` cut down to allowed fields with redacted paths set to `"[redacted]"` |
| Denied by the contract | `200` with `decision: "denied"`, `reason` (`action_denied`, `action_not_allowed`, `field_denied`, `field_not_allowed`, `missing_scope`, `no_contract`) and `detail` |
| Unknown primitive | `404` |
| Bad or missing key / missing scope | `401` / `403` (not audited: there is no vendor yet) |
| Bad request | `400`, or `413` over 1 MB |

Two read endpoints, each needing its own scope:

| Endpoint | Scope | Returns |
| --- | --- | --- |
| `GET /v1/contracts` | `contracts:read` | Every primitive of the vendor with its latest contract version and rules |
| `GET /v1/audit/summary?recent=12` | `audit:read` | Today's allowed and denied counts, the total, recent decisions (no end-user references or free text), the last 7 daily checkpoints re-verified against the rows, and today's partition |

Every response carries a `Server-Timing` header with the time spent in Neon (`neon;dur=…`) and in total.

Every decision with a known vendor is written to the audit log, daily usage is counted, and the key's `last_used_at` is updated, all in one transaction after the response is sent. `GET /health` answers without touching the database. Rate limits in contracts are stored but not yet enforced.

The Worker talks to Neon over HTTPS with Neon's serverless driver, as `neuvex_gateway`. Every query runs inside a transaction that first sets `app.vendor_id`, so row-level security limits it to the caller's vendor.

## Audit log

The `audit` schema in the control-plane database (in vendor projects from Phase 3).

- **`audit.events`**: one row per gateway decision, partitioned by UTC day. Partitions are created 14 days ahead, with a default partition as a safety net. Append-only: a trigger rejects every update and delete, even from admins, except deletes by the retention job.
- **`audit.checkpoints`**: one row per vendor per finished day: the event count, the last event id, and a SHA-256 hash over the day's events chained to the previous day's hash. `SELECT audit.verify_checkpoint('2026-11-07')` (with `app.vendor_id` set) recomputes it and says whether anything changed.
- **Retention by tier**: developer 7 days, startup 30, scale and enterprise 365.
- **Maintenance** (`audit.run_maintenance()`): partitions ahead, checkpoints for finished days, retention. The gateway's cron runs it every 6 hours, which also keeps Neon from archiving the production branch.

The gateway can insert events and read checkpoints for its own vendor. It cannot read, change or delete events.

## Vendor projects

Every vendor gets its own Neon project, `nvx-<slug>`, in the organization:

```
nvx-<slug>
├── production   root branch: the vendor's audit log, and later its molds' data
└── fixtures     schema-only root branch: the same schema with no real rows;
                 agent sandboxes will branch from here
```

**The vendor template** (`packages/vendor-db`) is what every vendor project runs, applied as the project's owner role:

- `neuvex.settings`: which vendor the project belongs to (set once, then fixed) and its audit retention.
- `neuvex_gateway`: the gateway's role there. It can insert audit events for that vendor only, read checkpoints, and run maintenance. It can't read, change or delete events, or create anything.
- `audit.events` and `audit.checkpoints`: the same append-only, hash-chained log as the control plane's. Retention drops whole daily partitions.

Template migrations are recorded in `neuvex.template_migrations` with a checksum. The runner refuses to continue if an applied migration was edited, or if the project is newer than the code.

**The provisioner** (`packages/provisioner`) does it in steps and saves each step in `control.vendors` before the next:

1. Create the Neon project with a `production` root branch (or find one an earlier run made).
2. Apply the template to production and record the vendor and its retention.
3. Give `neuvex_gateway` a random password, and store its connection string encrypted (AES-256-GCM, bound to the vendor ID) in `vendors.gateway_db_url_enc`.
4. Create `fixtures` as a schema-only branch, and record the template migrations it was copied with.
5. Mark the vendor `ready` with its template version.

It's safe to run again. After a failure (`provision_status = 'failed'`, with `provision_error`), it picks up where it stopped. On a ready vendor it applies any new template migrations and changes nothing else. The vendor row has to exist first. The provisioner can't create vendors, rename them or change tiers.

Run it from GitHub: **Actions → Provision vendor → Run workflow**, then enter the slug.

## Playground

A public page (`apps/playground`) where anyone can play an AI agent for Inboxly, the demo vendor, against the real gateway on Neon. It's live at [neuvex-playground.neuvex.workers.dev](https://neuvex-playground.neuvex.workers.dev).

- The page is static files. Its `/api` routes run in a small Worker that adds a demo key on the server, never in the browser. The key has scopes `gateway:check`, `contracts:read` and `audit:read` for `inboxly-demo` only.
- The Worker calls the gateway over a Cloudflare service binding, with no public network hop.
- Each visitor gets 30 requests a minute, so public traffic can't run up Neon compute.
- Every request uses the fixed end-user reference `playground_visitor`, and the audit panel shows only fixed-shape fields, so nothing a visitor types is shown to anyone else.
- `npm run playground:preview` runs the whole thing locally (page, Playground and gateway code, every migration) on in-memory Postgres at `http://localhost:8790`.

## Console

The web app at **https://app.neuvex.cloud** (`apps/console`), where a software company's team signs in and runs Neuvex. The spec is [PRODUCT.md](PRODUCT.md).

- **Sign-in:** Google or GitHub, no passwords. The Console runs the OAuth flow itself; people, sign-ins and sessions (hashed) are in the `console` schema on Neon. A Google and a GitHub account with the same verified email are one person.
- **Workspaces:** one per vendor in `control.vendors`, with roles (owner, admin, developer, builder) and single-use invite links. Creating one starts its own Neon project through the provisioner, in the background; the workspace works fully meanwhile. Up to 3 per person in the beta.
- **The Inboxly sample:** offered at first sign-in. Its three primitives and contracts match the Playground's, and its audit log starts with the Playground's scenarios run through the real gateway.
- **Connect:** an OpenAPI 3.0/3.1 file (JSON or YAML, up to 1 MB) is read in the browser. Each ticked operation becomes a primitive with a draft contract that is safe by default: GET allows `read`, other actions start off, personal-looking fields are redacted and secret-looking fields denied. A re-import shows new, changed and removed operations and never changes a published contract.
- **Contracts:** drafts are kept apart (`console.contract_drafts`) until published; publishing adds an immutable `control.contract_versions` row and records who and why (`console.publications`). The versions tab diffs any two.
- **Test bench:** runs the live contract through the real gateway (service binding) with the workspace's test-bench key, derived from `CONSOLE_SECRET` so it is never stored, as end user `console_test_bench`. Drafts can be tried in the browser with the same rules engine, unaudited.
- **Keys, audit, usage, activity:** keys shown once and stored as hashes; the audit explorer with filters, detail, CSV export (built in the browser) and daily checkpoints; usage this month; every change in `console.activity`.
- **Isolation:** the Console connects as `neuvex_console`. Every workspace query runs under row-level security for that workspace. Someone who isn't a member gets "not found". The only cross-workspace reads are two owner-rights functions: a person's workspace list and an invite found by its token.

It runs as a Cloudflare **Pages** project, `neuvex-console`: the screens are static files and `/api/*` is a Pages Function (Hono). Pages lets `app.neuvex.cloud` be a CNAME at Hostinger, so neuvex.cloud's DNS and email don't move.

```bash
npm run console:preview          # the whole Console on in-memory Postgres at http://localhost:8791, stand-in sign-in
npm test -w @neuvex/console      # the release 1 acceptance checks against the API (PGlite + the real gateway code)
npm run console:test:browser     # the main workflows in Chrome, desktop and phone, with screenshots
```

### Console: one-time setup

Do these once, in this order, before merging the pull request that adds the Console. Migration 0007 and the Console deploy stop with a clear message if a step is missing.

1. **The database role.** In the Neon Console, open `neuvex-control` → `production` → SQL Editor, signed in as `neondb_owner`, and run the `make_login` block from "One-time database setup" below with `SELECT pg_temp.make_login('neuvex_console');`. It prints `neuvex_console:<password>`. Build its connection string on production's **pooled** address (the same host as `GATEWAY_DATABASE_URL`, with `neuvex_console` and the new password) and save it as the `CONSOLE_DATABASE_URL` repository secret.
2. **`CONSOLE_SECRET`.** Run `openssl rand -base64 32` and save the output as a repository secret. Don't change it later: it derives every workspace's test-bench key.
3. **Google sign-in.** Google Cloud console → Google Auth Platform. Branding: app name Neuvex, support email founder@neuvex.cloud, home page https://neuvex.cloud, privacy https://app.neuvex.cloud/privacy, terms https://app.neuvex.cloud/terms, authorised domain `neuvex.cloud`. Audience: External, **published** (until it's published, only listed test users can sign in). Clients → Create client → Web application, with the redirect URI `https://app.neuvex.cloud/api/auth/google/callback`. Save the client ID and secret as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
4. **GitHub sign-in.** github.com/settings/developers → OAuth Apps → New OAuth App: name Neuvex, homepage https://neuvex.cloud, callback `https://app.neuvex.cloud/api/auth/github/callback`. Generate a client secret. Save them as `OAUTH_GITHUB_CLIENT_ID` and `OAUTH_GITHUB_CLIENT_SECRET` (GitHub doesn't allow secret names starting with `GITHUB_`).
5. **Cloudflare token.** Cloudflare dashboard → My Profile → API Tokens → edit the token in `CLOUDFLARE_API_TOKEN` → add **Account → Cloudflare Pages → Edit** → save. The token value doesn't change.
6. **The address.** At Hostinger, DNS for neuvex.cloud → add a CNAME record: name `app`, target `neuvex-console.pages.dev`, TTL 3600. Leave every other record as it is. The deploy attaches the domain in Cloudflare; the certificate follows within minutes of the record resolving.
7. **Merge.** Deploy runs the migrations, the gateway, the Playground, then the Console, and smoke-tests it at `https://neuvex-console.pages.dev/api/health`.

Neon projects per workspace use the four Provision vendor secrets (`NEON_ORG_API_KEY`, `NEON_ORG_ID`, `PROVISIONER_DATABASE_URL`, `VENDOR_DB_KEY`). Without them the Console works and says Neon projects aren't switched on yet.

Check: `https://app.neuvex.cloud/api/health` returns `"ok":true` with `"database":true` and `"gateway":true`, and `"google"` and `"github"` true once their secrets are set.

## Layout

```
neuvex-core/
  packages/db/                 control-plane schema, migrations, database client
    src/schema/namespace.ts    the `control` Postgres schema
    src/schema/tenancy.ts      the row-level security policy every table uses
    src/schema/*.ts            vendors, primitives, molds, sessions, usage
    src/schema/tables.ts       every control-plane table, re-exported (drizzle-kit reads this)
    src/index.ts               createDb(): Drizzle over Neon's HTTP driver, for Workers
    src/testing.ts             createTestDatabase(): in-memory Postgres set up like Neon
    migrations/                SQL migrations (generated, plus hand-written SQL)
    test/                      migration, isolation and audit tests on in-memory Postgres
    scripts/migrate.ts         applies migrations; prints Postgres's real error if one fails
    scripts/seed-demo.ts       demo vendor with three email primitives
    scripts/create-key.ts      a vendor API key, printed once
    scripts/ensure-key.ts      registers a key you already hold (the Playground's), idempotently
  packages/contracts/          contract rules: evaluate() a call, shape() the data
  packages/sql/                the Db interface: Neon over HTTP; PGlite in tests
  packages/neon-api/           Neon API client: projects, branches, connection strings, schema diff
  packages/vendor-db/          the template every vendor project runs, and its runner
  packages/crypto/             AES-256-GCM for secrets stored in the control plane
  packages/provisioner/        gives a vendor its Neon project (provisionVendor, and a script)
  apps/gateway/                the gateway Worker
    src/app.ts                 routes, validation, decisions
    src/store.ts               the gateway's SQL, over Neon's HTTP driver
    src/index.ts               Worker entry: fetch, and the 6-hourly cron
    test/                      routes with a fake store; the real SQL on in-memory Postgres
  apps/playground/             the public Playground: a page plus a small Worker in front of the gateway
    public/                    the page (HTML, CSS, script, fonts)
    src/app.ts                 /api routes: demo key, rate limit, service binding to the gateway
    scripts/preview.mts        the whole Playground locally on in-memory Postgres
  apps/console/                the Console at app.neuvex.cloud (Cloudflare Pages)
    src/server/                the API: sign-in, workspaces, members, primitives, keys, audit (Hono)
    src/web/                   the screens (React + Vite)
    src/shared/                code both use: roles, the OpenAPI reader, the Inboxly sample
    functions/api/             the Pages Function that serves /api/*
    scripts/preview.mts        the whole Console locally on in-memory Postgres
    test/                      API acceptance checks, and the Chrome test (browser.mjs)
  .github/workflows/
    ci.yml                     typecheck, tests and a Worker bundle on every PR
    db-preview.yml             a Neon branch per pull request, migrated and diffed
    db-migrate.yml             migrates production after a merge to main
    deploy.yml                 migrates, deploys the gateway, then the Playground, smoke-testing each
    provision-vendor.yml       provisions one vendor's Neon project, started by hand
```

## Neon

| | |
| --- | --- |
| Project | `neuvex-control` (`broad-heart-60441201`), AWS Singapore, Postgres 18 |
| Branches | `production` (live), `dev` (day-to-day work), `preview/pr-<n>` (one per pull request, expires after 7 days) |
| Database | `neondb` |

### Roles

Roles were created with SQL, not in the Neon Console, so they get only the rights granted below. Roles created in the Console or API become admins (`neon_superuser`).

| Role | Used by | Can do |
| --- | --- | --- |
| `neuvex_migrator` | CI | Create schemas; create and change tables in `control` |
| `neuvex_gateway` | The gateway Worker | Read primitives and contracts, write audit events and usage, run audit maintenance. Always limited to one vendor by row-level security |
| `neuvex_provisioner` | The Provision vendor workflow and the Console | Find a vendor by slug, read it, update only its provisioning columns, one vendor at a time |
| `neuvex_console` | The Console | Create, rename and delete vendors; manage their primitives, contract versions (add only) and keys; read their audit log; everything in the `console` schema. Always limited to one vendor by row-level security, except two owner-rights lookups |
| `waitlist_writer` | The `neuvex-waitlist` Cloudflare Worker | Insert into `public.waitlist`, nothing else |
| `neondb_owner` | People, in the Neon Console | Everything. Never put it in an app or CI |

The roles' grants live in migrations (0003 for the gateway, 0005 for the provisioner, 0007 for the Console). Only the roles themselves are made by hand.

### One-time database setup (done 7 November 2026)

Run by hand on `production` before this repo existed: `CREATE SCHEMA control`, the roles above with database-generated passwords, and these grants:

```sql
GRANT CREATE ON DATABASE neondb TO neuvex_migrator;
GRANT USAGE, CREATE ON SCHEMA control TO neuvex_migrator;
GRANT INSERT ON public.waitlist TO waitlist_writer;
GRANT USAGE ON SEQUENCE public.waitlist_id_seq TO waitlist_writer;
```

Added for Phase 2, so migrations can grant the gateway access to `control` (the migrator doesn't own that schema, so it needs the right to pass its access on):

```sql
GRANT USAGE ON SCHEMA control TO neuvex_migrator WITH GRANT OPTION;
```

Migration 0003 stops with a clear error if this is missing.

Added for Phase 3, before migration 0005 (which stops with a clear error without it). It creates the provisioner's role with a password generated by the database, and prints `role:password`:

```sql
CREATE OR REPLACE FUNCTION pg_temp.make_login(r text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE pw text := 'Nx_' || replace(gen_random_uuid()::text, '-', '') || upper(substr(md5(random()::text), 1, 8));
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
    EXECUTE format('ALTER ROLE %I WITH LOGIN PASSWORD %L', r, pw);
  ELSE
    EXECUTE format('CREATE ROLE %I WITH LOGIN PASSWORD %L', r, pw);
  END IF;
  RETURN r || ':' || pw;
END $$;
SELECT pg_temp.make_login('neuvex_provisioner');
```

For the Console (before migration 0007), run the same block with `SELECT pg_temp.make_login('neuvex_console');` instead of the last line.

`migrations/0000_baseline.sql` records this starting point.

## GitHub Actions secrets

| Secret | Value |
| --- | --- |
| `NEON_API_KEY` | Neon API key scoped to `neuvex-control` |
| `NEON_PROJECT_ID` | `broad-heart-60441201` |
| `MIGRATOR_DATABASE_URL` | `neuvex_migrator` on production's direct (non-pooled) address |
| `GATEWAY_DATABASE_URL` | `neuvex_gateway` on production's pooled address. Becomes the Worker's `DATABASE_URL` secret on deploy |
| `CLOUDFLARE_API_TOKEN` | Cloudflare API token from the "Edit Cloudflare Workers" template, plus Account → Cloudflare Pages → Edit for the Console |
| `CLOUDFLARE_ACCOUNT_ID` | The Cloudflare account ID |
| `NEON_ORG_API_KEY` | Neon **organization** API key (can create projects). Used only by Provision vendor |
| `NEON_ORG_ID` | The Neon organization ID, `org-...` |
| `PROVISIONER_DATABASE_URL` | `neuvex_provisioner` on production's pooled address |
| `PLAYGROUND_KEY` | The Playground's demo key: `nvx_play_` plus 48 random hex characters (`echo "nvx_play_$(openssl rand -hex 24)"`). Deploy registers its hash for `inboxly-demo` |
| `VENDOR_DB_KEY` | 32 random bytes, base64 (`openssl rand -base64 32`). Encrypts vendor connection strings; the gateway gets the same key in part 2. Never change it without re-encrypting |
| `CONSOLE_DATABASE_URL` | `neuvex_console` on production's pooled address. Becomes the Console's `DATABASE_URL` |
| `CONSOLE_SECRET` | 32 random bytes, base64. Derives each workspace's test-bench key; don't change it |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | The Google OAuth web client (Console setup, step 3) |
| `OAUTH_GITHUB_CLIENT_ID`, `OAUTH_GITHUB_CLIENT_SECRET` | The GitHub OAuth app (Console setup, step 4) |

## How a database change ships

1. Edit or add a table in `packages/db/src/schema/` and re-export it from `tables.ts`.
2. Run `npm run db:generate -- --name=<what_changed>` and commit the new SQL file in `migrations/`.
3. Open a pull request. **Database preview** runs the tests, creates `preview/pr-<n>` from production, runs the migrations there as `neuvex_migrator`, and comments the schema diff on the PR.
4. Merge. **Database migrate (production)** applies the migration to production. The preview branch is deleted when the PR closes.

## How the gateway, Playground and Console ship

Merging changes to `apps/`, `packages/contracts`, `packages/sql` or the migrations runs **Deploy**, in order:

1. **Migrate.** Apply pending migrations to production (sharing a lock with Database migrate), and register the Playground's demo key.
2. **Gateway.** Typecheck, test, deploy with its `DATABASE_URL` secret, and smoke-test. A made-up key must get `401`, which proves the Worker can reach Neon as `neuvex_gateway`.
3. **Playground.** Deploy with `PLAYGROUND_KEY`, then smoke-test. The page must load, and `/api/contracts` and `/api/audit` must come back from Neon through the gateway.
4. **Console.** Build, create the Pages project on the first run, set its secrets from the repository secrets, deploy, attach app.neuvex.cloud, then smoke-test: `/api/health` must reach Neon as `neuvex_console` and the gateway through the service binding.

To try it end to end, add the demo vendor and a key to production, then call the gateway:

```bash
DATABASE_URL='<MIGRATOR_DATABASE_URL>' npm run db:seed:demo -- --allow-production
DATABASE_URL='<MIGRATOR_DATABASE_URL>' npm run db:create-key -- inboxly-demo

curl -s https://neuvex-gateway.<subdomain>.workers.dev/v1/check \
  -H 'authorization: Bearer nvx_live_...' -H 'content-type: application/json' \
  -d '{"primitive":"email.list_messages","action":"read","data":[{"id":"m1","subject":"Hi","from":{"address":"ann@x.io"},"body":"secret"}]}'
```

## Commands

```bash
npm install
npm run db:generate -- --name=add_vendors   # write a migration from schema changes
npm run db:check                             # check migration files are consistent
npm test                                     # run all migrations on in-memory Postgres and test them
npm run db:migrate                           # apply migrations to DATABASE_URL
npm run db:seed:demo                         # add the demo vendor (refuses production without --allow-production)
npm run db:create-key -- <vendor-slug>       # make a vendor API key (add --scopes a,b to change scopes)
npm run gateway:dev                          # run the gateway locally (needs apps/gateway/.dev.vars with DATABASE_URL)
npm run playground:preview                   # the whole Playground locally on in-memory Postgres
KEY=... npm run db:ensure-key -- <slug> --scopes a,b   # register a key you already hold
npm run provision -w @neuvex/provisioner -- <slug>   # provision a vendor (needs the four env vars in the script's header)
npm run typecheck
```

For local work, copy `.env.example` to `.env` and point `DATABASE_URL` at the `dev` branch, never production. Load it with `set -a; source .env; set +a` before running `db:migrate`.

## Troubleshooting

- **"Load failed" or "Failed to connect to the database endpoint" in the Neon Console on Jio networks.** Jio's DNS refuses Neon database hostnames. Set the Mac's DNS to `1.1.1.1` and `8.8.8.8` (System Settings, Wi-Fi, Details, DNS).
- **The production branch shows "Branch archived".** On the free plan Neon archives branches untouched for 24 hours once the project is 14 days old. The first query wakes it, which can take a minute. The gateway's 6-hourly cron keeps production awake once it is deployed.
- **Migration 0003 fails with "neuvex_gateway has no USAGE on schema control".** Run the `WITH GRANT OPTION` line from the one-time setup as `neondb_owner`, then rerun the workflow.
- **The Playground job fails at "Check the demo key is set".** Add the `PLAYGROUND_KEY` secret, then rerun Deploy.
- **The Playground's smoke test gets 401 or 403 from `/api/contracts`.** The key isn't registered or lacks a scope: check the "Register the Playground's demo key" step in the migrate job.
- **Migration 0007 fails with "The neuvex_console role does not exist".** Do step 1 of "Console: one-time setup", then rerun the workflow.
- **The Console job fails at "Create the Pages project".** The Cloudflare token lacks Account → Cloudflare Pages → Edit (Console setup, step 5).
- **Google says "redirect_uri_mismatch".** Sign in at https://app.neuvex.cloud, not the pages.dev address, and check the client's redirect URI matches Console setup, step 3 exactly.
- **app.neuvex.cloud doesn't load but neuvex-console.pages.dev does.** The CNAME at Hostinger is missing or still propagating. Workers & Pages → neuvex-console → Custom domains shows its status.
- **Deploy's gateway smoke test gets 500.** The Worker cannot query Neon: check `GATEWAY_DATABASE_URL` (role `neuvex_gateway`, pooled host) and that migration 0003 ran. Worker logs are under Workers & Pages, `neuvex-gateway`, Logs.
