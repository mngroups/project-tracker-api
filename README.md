# Project Tracker API

The backend of the Project Tracker app, built from `monexa-api-template`. It pairs with the Next.js frontend in `project-tracker`. The stack is Fastify 5 on [`@mono/server-kit`](../mono-server-kit), with:
- central OIDC auth, RBAC and the response envelope;
- PostgreSQL + Drizzle;
- Zod schemas as the single source for validation, serialization and OpenAPI;
- Vitest with 100% coverage enforced;
- Docker **or** Vercel deployment, chosen per app.

## Quick start

Registry access is the same as in the FE template:
- Set `export GITLAB_PACKAGE_GROUP_ID="123456"` in your shell profile.
- Create a personal GitLab token with `read_package_registry`.
  - On macOS, save it in Keychain Access as a password item named `monexa-gitlab-npm`, with the username from `id -un` as the account.
  - Elsewhere, provide it as `GITLAB_NPM_TOKEN`.
- `pnpm registry:run <args>` runs pnpm with a temporary npm config that is deleted when pnpm exits. Never commit a token or a generated `.npmrc`.

```bash
pnpm registry:run install    # or: pnpm registry:run add <pkg>
docker compose up -d         # Postgres :5433, RustFS (S3) :9002 (console :9003), bucket monexa-dev + CORS
pnpm dev:issuer              # stand-in for the central auth service on :9000 (skip it when monexa-auth runs: same port)
cp .env.example .env
pnpm db:migrate
pnpm db:seed                  # optional demo data; set SEED_ORG_ID (id of "PT Contoh Klien" in monexa-auth) in .env; seeds DEMO-01/DEMO-02, never overwrites other projects
pnpm dev                     # http://localhost:8080
```

To run it with the FE template, set `API_BASE_URL=http://localhost:8080` in its `.env` and client `project-tracker`, log in as `pm` / `pm123` (Project Manager, `project:all`), `member` / `member123` (Team Member) or `client` / `client123` (Client). All belong to the dev org "PT Contoh Klien". Edit `dev/issuer.json` to add users or permissions.

## Tenancy

Every table has `org_id` and every query filters by the token's `org_id` (see `src/auth-context.ts`). A token without an org gets 403.

## Client access

A user without `project:manage`, `project.internal:view` or `project.intake:manage` (a Client) only sees the projects they are a member of: lists, summary, home, notifications, the feed and every nested route answer as if other projects did not exist (404). PM, Tim and Marketing (`project.intake:manage`) keep org-wide visibility; Marketing still never sees internal tasks or files.

Membership lives in `project_members`. A PM lists a project's members with `GET /v1/projects/:id/members` and removes one with `DELETE /v1/projects/:id/members/:userId`. The visibility rule is one helper, `visibleProjects` in `src/features/projects/scope.ts`; the project lookup (`findProject`) applies it, so nested features inherit it. `pnpm db:seed` adds `SEED_CLIENT_USER_ID` to the demo projects.

A PM gives a client access with `POST /v1/projects/:id/members` (`{ email, name }`): the API asks monexa-auth (`src/integrations/auth-provisioning.ts`, a `client_credentials` token with scope `members:provision`) to create the user when the email is new and add them to the org with the `CLIENT_ROLE_NAME` role, then adds the membership. A newly created account comes back with a `temporary_password` once (response is `no-store`); a failure answers 502 with `data.reason` from the auth service. The project is resolved through the caller's scope before anything is provisioned.

**Deploy note:** existing clients see no projects until they are added as members (run the migration, then add them).

## Calon project (client intake)

A prospective client describes what they need before a project exists. Staff (`project.intake:manage`) create links under `/v1/intake-links`: one public link per org (rotating it revokes the old one), one website link per org (for the form on the company site: it accepts only `website-lead-v1`, and replacing the public link never affects it) and any number of invite links (one prefilled draft each). The raw token is returned once at creation; only its SHA-256 hash is stored. The login-free routes `/v1/intake/:token...` (hidden from the spec, 10 requests per minute per client IP, so run with `TRUST_PROXY=true` and have the FE forward the visitor's `X-Forwarded-For`) take the org only from the token. Public links take one submission per request and no file uploads; invite links support a draft, up to 5 files and one submission.

Staff review under `/v1/intakes`, reject with a reason, or approve with `project.intake:approve`: that creates the project (template, description digest, the intake's files) in one transaction and, after it commits, creates the client's login through the auth provisioning client and adds them as a member. If the account step fails the project stays and the response says `client_access: "failed"`. `GET /v1/notifications` lists `intakes_pending` for staff. `pnpm db:seed` prints demo tokens once.

## Billing and invoices

Each project can carry a contract value, optional PPN and a payment schedule (`payment_terms`)
built from a preset: DP + percent terms, per milestone, lump sum, or monthly retainer. Terms turn
into draft invoices when their trigger fires: project started or completed, milestone approved
(in the approval transaction), a due date or retainer day (daily cron, Asia/Jakarta date), or by
hand. The team issues a draft (number `{prefix}/YYYY/MM/NNNN`, snapshot of issuer, client and
letterhead), records payments with withheld PPh 23, and clients see issued invoices only.

- **Permission:** grant `project.billing:manage` in monexa-auth to the roles that run billing
  (PM / finance). `project:all` includes it. Clients only need `project:view`.
- **PPN:** 12% of DPP nilai lain (11/12 of the price), both rounded down.
- **PDF:** `GET /v1/invoices/:id/pdf`, rendered on demand with React-PDF. The page background is
  the org's letterhead (Settings → Template Dokumen, an A4 JPEG/PNG uploaded under
  `letterheads/`); the logo comes from monexa-auth (`/branding/orgs/:slug/logo`, needs the
  `org_slug` token claim). No logo or letterhead still renders a plain page.
- **Try it:** `pnpm tsx scripts/render-sample-invoice.ts <letterhead.png> [logo.png] [out.pdf]`.
  `pnpm db:seed` gives DEMO-01 a DP 30/40/30 schedule with a paid DP and an issued second term.

## Emails

Clients get email through [Resend](https://resend.com) when something needs them. Every email is
a row in `email_outbox` first (unique `dedupe_key` per org, so nothing is sent twice), then a
best-effort send inside the same request or cron run. There are no background jobs.

| Kind                | When                                                                                                                                                |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `approval_request`  | A milestone is submitted. Goes to project members except the submitter                                                                              |
| `invoice_issued`    | An invoice is issued. Goes to `billing_email` plus members, with the PDF attached                                                                   |
| `approval_reminder` | Daily cron: 3, 6, 9… days after the latest submit, while still awaiting approval                                                                    |
| `invoice_reminder`  | Daily cron: 3 days before due, on the due date, then 1, 8, 15… days overdue (Jakarta)                                                               |
| `weekly_summary`    | Weekly cron: one per member of each project with a `weekly_updates` row, opt-out link                                                               |
| `intake_submitted`  | A calon project is submitted (any link). Goes to every active member granted `project.intake:manage` (Marketing and PMs), Reply-To the lead's email |
| `project_created`   | A client project is created, by hand or by approving a calon project. Goes to every active member granted `project:manage`, except the creator      |

The two staff emails find their recipients by permission in monexa-auth
(`src/integrations/auth-directory.ts`, `GET /api/service/orgs/:orgId/members`, scope
`members:manage`), not by role name. When that lookup fails, the daily cron queues what the last
two days missed. Internal projects send none.
- **Kill switch:** `EMAIL_ENABLED=false` (the default). Action emails still queue and the daily
  reconcile fills any that a crash lost, so turning it on later sends what is still relevant.
- **Budget:** at most `EMAIL_DAILY_BUDGET` sends per Jakarta day. Over budget, rows stay
  `pending` and go in priority order (invoice issued, approval, calon project, new project,
  invoice reminder, approval reminder, weekly) on the next flush. A row older than its max age (3 days for action emails,
  1 for reminders, 2 for weekly) is `skipped` as `stale`.
- **Relevance:** right before sending, a row is re-checked: an approval whose milestone is no
  longer awaiting approval, an invoice now paid or void, a calon project already decided, or an
  archived project is `skipped` as `irrelevant`. Invoice
  emails show the outstanding amount read live.
- **Unsubscribe:** only the weekly summary can be turned off, through
  `${APP_URL}/email/berhenti?t=<token>` (FE page) or one-click `POST /v1/email/unsubscribe?t=`.
  The token is an HMAC of org + address (`EMAIL_LINK_SECRET`) and never appears in request logs.
- **Reading the outbox:** `status` is `pending`, `sent` (`provider_id` = Resend id), `failed`
  (after 5 attempts) or `skipped`. `last_error` holds the provider error or the skip reason.
  Quota and rate-limit errors (429) defer without using an attempt.

  ```sql
  select kind, status, attempts, last_error, created_at from email_outbox
  where org_id = '<org>' order by created_at desc limit 20;
  ```

- **Smoke test against Resend:** set `RESEND_API_KEY`, `EMAIL_ENABLED=true` and
  `EMAIL_REDIRECT_TO=<your inbox>`, then issue an invoice. One email arrives, subject prefixed
  `[→ <original recipients>]`, PDF attached.

## New app from this template

1. Copy the repo and rename `name` in `package.json`.
2. Register a client for the app in the central auth service and grant its permissions there.
3. Set the env vars below, then add your features under `src/features/`.

## Adding a feature

Follow the layering below:

| File            | Holds                                                            |
| --------------- | ---------------------------------------------------------------- |
| `schema.ts`     | Zod request/response schemas, the single source of truth         |
| `repository.ts` | Drizzle queries only                                             |
| `service.ts`    | Business logic. No Fastify, no SQL                               |
| `routes.ts`     | Validate, `requirePermission`, call the service, `reply.ok(...)` |

Then:
1. Add the table to `src/db/schema/` and run `pnpm db:generate`.
2. Add the permission strings to `src/permissions.ts`.
3. Register the routes in `src/app.ts`.
4. Run `pnpm openapi`. A test fails while `openapi/openapi.json` is stale.

In routes that have a response schema, **call** `reply.ok(...)` and don't `return` it.

## Environment

| Variable                                               | Default                                 | Notes                                                                                                                                                                                                               |
| ------------------------------------------------------ | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                                                 | `8080`                                  |                                                                                                                                                                                                                     |
| `LOG_LEVEL`                                            | `info`                                  |                                                                                                                                                                                                                     |
| `DATABASE_URL`                                         | required                                | On Vercel, use a pooler (PgBouncer transaction mode or the provider's pooler)                                                                                                                                       |
| `DB_POOL_MAX`                                          | `10`                                    | Use 1–3 on Vercel                                                                                                                                                                                                   |
| `AUTH_MODE`                                            | required                                | `credentials` or `sso`                                                                                                                                                                                              |
| `AUTH_ISSUER`, `AUTH_CLIENT_ID`, `AUTH_CLIENT_SECRET`  | required                                | The central OIDC client for this app                                                                                                                                                                                |
| `AUTH_REDIRECT_URIS`                                   | –                                       | `sso`: comma-separated FE callback URLs                                                                                                                                                                             |
| `AUTH_IDP_HINT`                                        | –                                       | `sso`: e.g. `google`                                                                                                                                                                                                |
| `AUTH_POST_LOGOUT_REDIRECT_URI`                        | –                                       | `sso`: where global logout returns to                                                                                                                                                                               |
| `AUTH_SERVICE_CLIENT_ID`, `AUTH_SERVICE_CLIENT_SECRET` | `AUTH_CLIENT_ID` / `AUTH_CLIENT_SECRET` | Credentials for the `client_credentials` grant: scope `members:provision` creates client accounts in monexa-auth, scope `members:manage` lists who holds which permission (to email Marketing and Project Managers) |
| `AUTH_ADMIN_BASE_URL`                                  | origin of `AUTH_ISSUER`                 | Where `POST /api/service/orgs/:orgId/members/provision` lives                                                                                                                                                       |
| `CLIENT_ROLE_NAME`                                     | `Client`                                | Role name (among this app's roles in monexa-auth) given to provisioned clients                                                                                                                                      |
| `CORS_ORIGINS`                                         | –                                       | Comma-separated. Leave empty for no CORS, since the FE calls this API from the server                                                                                                                               |
| `RATE_LIMIT_MAX` / `LOGIN_RATE_LIMIT_MAX`              | `300` / `10`                            | Per minute. Keyed by user when authenticated, by username on `/v1/auth/login`, and by client IP otherwise. The login limit also covers `/v1/auth/callback`. `/health` and `/ready` are never limited                |
| `TRUST_PROXY`                                          | `false`                                 | Set to `true` behind a proxy that sets `X-Forwarded-For` (load balancer, Vercel), so anonymous limits use the real client IP                                                                                        |
| `CRON_SECRET`                                          | required (min 16 chars)                 | Bearer secret Vercel Cron sends to `GET /internal/cron/daily` (00:05 UTC snapshots) and `/weekly` (Monday 00:15 UTC); other callers get 401.                                                                        |
| `REPORTS_SECRET`                                       | – (min 32 chars)                        | Bearer secret Monexa Insight sends to `GET /internal/reports/business`. Unset: no such route. Must differ from `CRON_SECRET`                                                                                        |
| `S3_BUCKET`, `S3_REGION`                               | required                                |                                                                                                                                                                                                                     |
| `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE`                   | – / `false`                             | For S3-compatible storage such as RustFS                                                                                                                                                                            |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`             | –                                       | Set both or neither. With neither, the AWS credential chain is used                                                                                                                                                 |
| `UPLOAD_MAX_BYTES`, `UPLOAD_ALLOWED_TYPES`             | `26214400`, PDF/images/Office/zip/text  | Limits for presigned uploads                                                                                                                                                                                        |
| `EMAIL_ENABLED`                                        | `false`                                 | Kill switch for client emails. Off: action emails still queue in `email_outbox`, nothing is sent; reminders and weekly summaries are not queued                                                                     |
| `EMAIL_FROM`                                           | `notifikasi@mngroup.id`                 | Sender address (domain verified in Resend)                                                                                                                                                                          |
| `EMAIL_REDIRECT_TO`                                    | –                                       | Non-production: every email goes to this inbox, original recipients in the subject                                                                                                                                  |
| `EMAIL_LINK_SECRET`                                    | required when `EMAIL_ENABLED=true`      | At least 32 chars. Signs unsubscribe links                                                                                                                                                                          |
| `EMAIL_DAILY_BUDGET`                                   | `90`                                    | Max emails per Jakarta day (Resend free tier: 100/day)                                                                                                                                                              |
| `APP_URL`                                              | first `CORS_ORIGINS` entry              | FE base URL for links in emails                                                                                                                                                                                     |
| `RESEND_API_KEY`                                       | –                                       | Unset: emails are only logged (local dev)                                                                                                                                                                           |
| `PAYMENT_CREDENTIALS_KEY`                              | –                                       | Online payments (Midtrans): base64 of 32 bytes that seals each org's gateway keys. Set with the next two or not at all; `APP_URL` is then required                                                                  |
| `PAY_LINK_SECRET`                                      | –                                       | At least 32 chars. Derives the invoice pay link tokens                                                                                                                                                              |
| `PUBLIC_API_URL`                                       | –                                       | Public base URL of this API, used for Midtrans notification URLs                                                                                                                                                    |

An empty value counts as unset. A bad env fails at boot, and the error names the keys but never their values.

## Auth modes

| App needs             | `AUTH_MODE`   | `AUTH_IDP_HINT` | Central service config                                                 |
| --------------------- | ------------- | --------------- | ---------------------------------------------------------------------- |
| In-app login form     | `credentials` | –               | –                                                                      |
| Monexa single sign-on | `sso`         | –               | Client registered with the FE callback URL                             |
| Google login required | `sso`         | `google`        | Client accepts only the Google IdP (and optionally a Workspace domain) |

Permissions come from the token's `permissions` claim, which the central service manages per client. A change takes effect at the next token refresh.

## Deployment

- **Vercel:** Git integration, with a preview per branch and production on `main`. `vercel.json` writes `.npmrc` to `/tmp` through `scripts/write-npmrc.sh` (never into the deployed directory), serves only the empty `public/` as static files, and routes everything else to `api/index.js`, which serves `src/vercel.ts` bundled into `vercel-bundle/` by `scripts/bundle-vercel.mjs` (a cold start then reads a few files instead of hundreds). Set `GITLAB_NPM_TOKEN` and `GITLAB_PACKAGE_GROUP_ID` in Vercel, and put the function region next to the database.
  - **Migrations** run in the build (`scripts/vercel-build.sh`), but **only for production**. Previews skip them, because a preview would otherwise apply an unreviewed branch's migrations to the Preview database, which is often the production one.
  - Set `MIGRATE_ON_PREVIEW=true` only when previews have their own database.
  - Set `MIGRATION_DATABASE_URL` to a direct connection when `DATABASE_URL` points at a transaction pooler.
- **Client intake (public links):**
  - Run the API with `TRUST_PROXY=true` behind the FE/proxy, and have the FE forward the visitor's `X-Forwarded-For`; otherwise every visitor shares one rate-limit bucket (and a client reaching the API directly could spoof the header, so keep the API private to the FE/proxy).
  - Uncommitted intake uploads: a presigned upload that is never committed stays in the bucket, and the API has no cleanup job yet. **Do not add an age-based lifecycle rule on `intake/`**: approved intakes share their storage key with the project attachment, so expiring the prefix would delete project files. Clean up orphans by comparing the prefix with `intake_attachments.s3_key` (a follow-up job).
  - Public links have no per-org submission cap yet: the honeypot and the per-IP rate limit are the only protection.
  - The raw token is never logged: the request log shows `/v1/intake/:token`.
- **Docker:**

  ```bash
  docker build --secret id=gitlab_npm_token,env=GITLAB_NPM_TOKEN --build-arg GITLAB_PACKAGE_GROUP_ID=... -t api .
  ```

  Run migrations as a release step before rollout: `node dist/db/migrate.js` in the image, or the **Migrate** GitHub workflow. Then start the container.

Use Vercel for small, internal or bursty apps. Use Docker for steady high traffic, long requests, or when you need workers.

Migrations never run at boot.

## Scripts

`registry:run`, `dev`, `dev:issuer`, `build`, `start`, `db:generate`, `db:migrate`, `db:studio`, `openapi`, `lint`, `typecheck`, `test:coverage`.
