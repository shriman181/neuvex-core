# AGENTS.md — neuvex-core

Neuvex lets AI coding agents safely customize the software people use, while the
software company keeps control of its data and logic. This repo holds the control
plane, the gateway, the Console (app.neuvex.cloud) and sandbox infrastructure.

## Read first
- `PRODUCT.md` is the spec. Build only what the current release section says.
  Releases 2 and 3 need their own agreed section before any work starts.
- `README.md` describes the control plane, gateway and audit log.

## Stack
- Node 22 (`.nvmrc`), TypeScript, npm workspaces: `packages/*` and `apps/*`.
- Neon Postgres for every database: one project for the control plane, one per
  vendor, a branch per pull request and per agent sandbox.
- Cloudflare Workers for the gateway (`apps/gateway`), Console and Playground.
- Tests with Vitest.

## Commands (run from the repo root)
- Install: `npm ci`
- Typecheck: `npm run typecheck`
- Tests: `npm test`
- DB migrations: `npm run db:generate`, `npm run db:migrate`, `npm run db:check`
- Gateway locally: `npm run gateway:dev`
- Console preview: `npm run console:preview`
- Console browser tests: `npm run console:test:browser`
Run typecheck and tests before every PR.

## Database rules (never break these)
- Every app transaction starts with
  `SELECT set_config('app.vendor_id', '<vendor uuid>', true);`
  Row-level security relies on it. Never work around RLS.
- Each app uses its own login: the gateway `neuvex_gateway`, the Console
  `neuvex_console` (pooled address), vendor provisioning `neuvex_provisioner`.
  Apps never connect as `neuvex_migrator` or Neon's admin role.
- `contract_versions` and `mold_versions` are immutable. Add a new version
  instead of editing one.
- `audit.events` is append-only. Never update or delete audit rows.
- `end_user_ref` is the vendor's opaque user ID, never an email address.
- Local work uses the Neon `dev` branch, never production. Never commit `.env`;
  copy `.env.example`.

## Security rules
- Vendor API keys are stored only as SHA-256 hashes plus a display prefix.
- Sign-in is Google or GitHub OAuth only. No passwords.
- The local stand-in sign-in works only when `APP_ENV` is `test` or
  `development`. Never enable it in production.
- No secrets in code, logs or test fixtures.
- Non-members get "not found" for a workspace's pages and API, never "forbidden".

## Working style
- Small PRs, one change each, with tests. Each PR gets its own Neon branch in CI.
- Match the existing code style in the package you are changing.
- If the spec and the code disagree, stop and ask rather than guess.
