# Neuvex — product spec (release 1: the Console)

Status: approved 6 Dec 2026 (drafted 30 Nov); release 1 built in this repo. Website: https://neuvex.cloud. App: https://app.neuvex.cloud
(this repo, `apps/console`). Live demo: the [Playground](https://neuvex-playground.neuvex.workers.dev).

**Decisions.**
- **Sign-in:** Google and GitHub only, with no passwords. The Console runs the OAuth sign-in itself and keeps
  people, sign-ins and sessions in the control plane on Neon (`console` schema). *Changed from Neon's managed
  Better Auth on 6 Dec 2026:* Neon Auth keeps its session cookie on Neon's own domain, which Safari blocks for an
  app on app.neuvex.cloud, so Safari users couldn't stay signed in.
- **Email:** none in this release. Invites are links you copy.
- **Neon projects:** one per workspace, created when the workspace is created. The Inboxly sample needs no project of its own.
- **Calls to the vendor's API:** Neuvex makes none in this release and stores no credentials for it.
- **Price:** free during the beta, with no payments.
- **AI:** none in this release. Agents arrive in release 3, and their tabs show "coming soon" until then.

## Who it is for, and the job it does

Release 1 is for the **vendor team**: the engineers and product managers at a software company with an API.
Their customers want AI agents to work with the product. Today the company either says no, or hands out
raw API keys with no limits, no record and no way back.

The Console lets the team say exactly what an agent may do with each part of their product, prove it with a
checked call, and see every decision in an audit log they can trust. It does this in one place, in about
15 minutes from sign-up.

## The three releases

| Release | Target week | Adds |
|---|---|---|
| 1. Console | from 7 Dec 2026 | Sign-in, workspaces, connecting an app, contracts, keys, audit, the Inboxly sample (this document) |
| 2. Molds | from 14 Dec 2026 | Molds inbox, review, publish and rollback; molds run on Cloudflare Workers for Platforms; a mold waiting for review in the sample; rate limits enforced |
| 3. Agents | from 21 Dec 2026 | MCP server for Claude Code and Cursor (Neon Auth as the sign-in server), `npx neuvex` CLI, agent sessions on a Neon fixtures branch with a Daytona workspace, and the built-in builder (Claude through OpenRouter) |

Releases 2 and 3 each get their own section in this file, agreed before work on them starts.

## Modules

### 1. Sign-in and accounts
- Sign in with Google or GitHub. The Console runs the OAuth flow and stores people, their sign-in identities and
  sessions (as SHA-256 hashes) in `console.users`, `console.identities` and `console.sessions` on the
  `neuvex-control` project. A Google and a GitHub account with the same verified email are one person.
- "Sign out" on every page.
- **Account page:** name and email (from Google or GitHub), and the workspaces you belong to.
- **Export my data** downloads a JSON file. **Delete my account** is refused while you are the only owner of a
  workspace that has other members.
- **Local stand-in sign-in.** For development and tests, a stand-in sign-in lets you choose a test person.
  It only works when `APP_ENV` is `test` or `development`, and the server refuses it in production
  (as in Lavinora).

### 2. Workspaces and teams
- A **workspace** is one vendor in the control plane. It has a name, a short slug, and the region of its
  Neon project: Singapore, US East or Frankfurt.
- **Creating a workspace** creates the vendor's own Neon project in that region, using the existing
  provisioner:
  1. The project itself (`nvx-<slug>`).
  2. The Neuvex template, a gateway login and a schema-only fixtures branch.

  This runs in the background with retries. The Console shows each step, then **Ready**, or **Failed** with
  the error and a **Retry** button.
- **Limit:** each person can create up to **3 workspaces** during the beta. Neon projects are a limited
  resource on our plan, and the sample does not count towards the 3.
- **Roles**

| Role | Can |
|---|---|
| Owner | Everything, including deleting the workspace and changing roles. A workspace always keeps at least one owner |
| Admin | Manage members, invites and workspace settings, and everything a developer can |
| Developer | Connect the app, edit and publish contracts, create and revoke keys, use the test bench, read the audit log and usage |
| Builder | Read primitives and published contracts. From release 3, build and submit molds |

- **Invites** are single-use links with a role, valid for 7 days. The invitee signs in to accept. No email
  is sent: whoever creates the invite copies the link and sends it themselves.
- **Members page:** list members, change roles, remove someone, and revoke open invites.
- A person who is not a member gets **"not found"** for a workspace's pages and API, so workspace IDs can't be
  probed.

### 3. Connect your app
- **Import an OpenAPI 3.0 or 3.1 document** (JSON or YAML, up to 1 MB), by uploading the file or pasting it.
- Neuvex lists every operation. Each operation you tick becomes a **primitive** named `<area>.<operation>`
  in lower case, for example `email.list_messages`. The area comes from the operation's first tag, and you
  can rename any primitive before saving.
- Each new primitive gets a **draft contract that is safe by default**:
  - **Actions:** the HTTP method sets the action (GET read, POST create, PUT and PATCH update, DELETE delete).
    Only `read` is allowed by default; every other action has to be switched on.
  - **Fields:** the allowed fields are the top-level properties of the success response.
  - **Personal fields are redacted:** fields whose names look personal, such as `email`, `phone`,
    `address`, `name` or `date_of_birth`.
  - **Secret fields are denied:** fields whose names look secret, such as `password`, `token`, `secret` or
    `api_key`.
  - Nothing is live until someone publishes it.
- **Add or edit primitives by hand:** name, description, actions and fields.
- **Importing again** shows what changed: new, removed and changed operations. A new import never changes a
  published contract.
- Swagger 2.0 and GraphQL are not supported in this release. The repo ships an Inboxly OpenAPI file to try
  the import with.

### 4. Contracts
- **One editor per primitive:**
  - allowed actions;
  - allowed fields and denied fields;
  - redacted paths, such as `from.address`;
  - scopes the caller's key must hold;
  - a rate limit per end user per minute. It is saved now and enforced from release 2.
- **Drafts and versions:**
  - **Publish** creates a new version that can never be changed, and records who published it, when, and
    why (a note).
  - Drafts stay separate until published.
  - The **versions list** shows each version, and the difference between any two.
  - The gateway always uses the latest published version.
- **Test bench.** Pick a primitive, an action and fields, and paste sample JSON:
  - You see the decision, its reason, and the data as an agent would receive it. This is the Playground's
    side-by-side view, for your own contracts.
  - The test bench calls the real gateway with the workspace's own test key, so every test is a real,
    audited decision (end user `console_test_bench`).

### 5. API keys
- **Create a key** with a name and its scopes (`gateway:check`, `contracts:read`, `audit:read`):
  - The full key is shown once; Neuvex stores only its hash.
  - The list shows each key's prefix, scopes, creator and last use.
  - **Revoke** takes effect on the next call.
- **Quick start panel:** a `curl` command and a TypeScript `fetch` snippet for `POST /v1/check`, filled in
  with the workspace's own primitives.
- **`@neuvex/sdk`:** a small TypeScript client in this repo (`packages/sdk`). It is published to npm once
  the `@neuvex` organisation exists there.

### 6. Audit, usage and activity
- **Audit explorer:**
  - Every gateway decision for the workspace: time, primitive, action, decision, reason, end user,
    key prefix, contract version and how long the check took.
  - Filter by dates, primitive, decision and end user. Open one decision to see the fields asked for, the
    fields removed and the fields redacted.
  - The audit log never stores the data itself, so the explorer can't show it either.
- **Checkpoints:** the daily chained checkpoints and whether each one verifies.
- **Export:** the audit log for a date range as CSV (up to 100,000 rows at a time).
- **Usage:** primitive calls per day for the current month.
- **Activity:** every change made in the Console, with who made it and when:
  - contracts published;
  - primitives imported or edited;
  - keys created or revoked;
  - members, roles and invites changed;
  - workspace settings changed.

### 7. The Inboxly sample
- **When it's offered:** on the welcome screen after the first sign-in (ticked by default), and from the
  workspace list at any time.
- **What it is:** a workspace labelled **Sample**, owned by you. It has:
  - Inboxly's three primitives (`email.list_messages`, `email.get_message`, `email.update_labels`) and
    their contracts, the same as in the Playground;
  - a test key;
  - the Inboxly OpenAPI file.

  It has no Neon project of its own.
- **Audit history:** when the sample is added, Neuvex runs the Playground's scenarios through the real
  gateway with the sample's key. So the audit explorer, usage and checkpoints start with real decisions,
  not made-up rows.
- **Editing:** everything in the sample can be edited and published, like any workspace. Deleting the
  sample and adding it again starts it fresh.
- Release 2 adds a mold waiting for review.

### 8. Legal, security and help
- **Terms and Privacy pages** are plain-language drafts. Have a lawyer review them before signing paying
  customers.
- **`docs/SECURITY.md`** covers how each workspace is kept apart, what the audit log holds, where data lives,
  and how to report a problem.
- **Browser protection:** a content security policy and the usual security headers.
- **Health check:** `/api/health` reports whether the Console can reach the database and the gateway.
- The **Molds** and **Agents** tabs say "Coming soon" and link to the Playground.

## Screens

- Sign in
- Welcome (create a workspace, or add the sample)
- Workspaces
- **Workspace home**
  - A setup checklist: connect the app, publish a contract, create a key, make the first checked call.
  - The latest decisions.
- Connect
- **Primitives:** the list, then for each one its contract editor, versions and test bench
- Keys
- Audit
- Usage
- Activity
- Members
- Workspace settings
- Account
- Accept an invite
- Terms and Privacy
- Molds and Agents ("coming soon")

## How it runs

- **One Pages project:** `apps/console` is a Cloudflare Pages project (`neuvex-console`) at app.neuvex.cloud. It
  serves the React app as static files and the API (Hono) under `/api` from a Pages Function. Pages lets
  app.neuvex.cloud be a CNAME at Hostinger, so neuvex.cloud's DNS and email stay where they are.
- **Database:** the Console reaches the control plane on Neon as `neuvex_console` (migration 0007), with
  row-level security per workspace, the same way the gateway does.
- **Audit:** the gateway now also records each call's key and requested fields (`audit.events.key_id`,
  `requested_fields`), so the explorer can show the key prefix.
- **Test bench:** it calls the gateway through a service binding, as the Playground does.
- **Provisioning:** workspaces are provisioned with the existing provisioner, in the background after the
  workspace is created; it resumes where it stopped if interrupted. The Neon organisation API key is a secret of
  the Console. A workspace works fully while its Neon project is being created.
- **Tests:** the twelve acceptance checks as API tests against the stand-in sign-in on PGlite, with the real
  gateway code, plus the Google and GitHub callbacks against stubbed providers. A Chrome test covers the main workflows at desktop and phone sizes, with
  screenshots. All of these run in CI on every pull request.
- **Deploy:** `deploy.yml` gains a Console job after the gateway job: build, secrets, `wrangler pages deploy`,
  attach app.neuvex.cloud, smoke test. New migrations ship the way they do today.

## Not in this release

**Coming in release 2:**
- molds, their review, publishing and rollback, and the mold runtime;
- enforced rate limits.

**Coming in release 3:**
- the MCP server and the CLI;
- agent sessions, Neon fixtures branches for agents, and Daytona;
- the built-in builder, and AI that drafts contracts.

**Not planned yet:**
- email (invites and alerts);
- passwords, SSO and SCIM;
- Swagger 2.0 and GraphQL;
- calling the vendor's API or storing its credentials;
- payments and custom roles;
- a separate docs site.

## Acceptance checks (an evaluator can verify)

1. **Sign-in.** Sign in with Google. In another browser, sign in with GitHub as a second person. Sign out and
   in again: your workspaces are still there.
2. **The sample.** On the welcome screen, keep "Add the Inboxly sample" ticked. The sample has three
   primitives with published contracts, and its audit log already shows the decisions from the Playground's
   scenarios.
3. **The test bench, allowed.** In the sample, test `email.list_messages`, action `read`, with sample
   messages. The result is **allowed**, and `from.address` comes back as `[redacted]`.
4. **The test bench, denied.** Ask `email.get_message` for `headers`: the result is **denied**
   (`field_denied`). Both tests appear in the audit explorer within seconds.
5. **A real workspace.** Create a workspace in Singapore. The Console shows each step, then **Ready**. In
   the Neon console, a project `nvx-<slug>` exists with a production branch and a fixtures branch.
6. **The import.** Import the Inboxly OpenAPI file into the new workspace:
   - each ticked operation becomes a primitive;
   - GET operations are allowed `read` only;
   - fields named like `email` or `phone` are redacted, and fields like `password` or `token` are denied;
   - nothing is published yet.
7. **Versions.** Edit a contract and publish it with a note:
   - version 2 appears, with the difference from version 1;
   - version 1 cannot be edited;
   - the test bench uses version 2 at once.
8. **Keys.**
   - Create a key with `gateway:check`.
   - Run the Quick start `curl`: it returns a decision, which appears in the audit log with the key's
     prefix.
   - Revoke the key: the same `curl` returns 401.
9. **Roles.**
   - Invite a developer and a builder by link.
   - The developer can publish contracts but cannot see the Members page.
   - The builder can read contracts but cannot edit them or see keys.
   - A person from another workspace gets "not found" for this workspace's pages and API.
10. **Isolation.** A key from one workspace cannot check against another workspace's primitives or read
    its audit log.
11. **Exports and accounts.**
    - The audit CSV for a date range matches the explorer.
    - Export my data gives a JSON file.
    - Delete my account is refused while I am the only owner of a workspace with other members.
12. **Layout.** The Molds and Agents tabs say "Coming soon". Every page works at phone width: the Chrome
    test's screenshots show it.
