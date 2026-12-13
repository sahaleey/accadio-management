# Neon and Vercel release guide

The source is prepared for two Vercel projects: a Next.js frontend and a Node.js Fastify API. Neon, Vercel, private Blob and a real SMS provider have **not** been provisioned or connected. Do not treat the local test results as a completed live deployment.

## Verified locally

- Production frontend build and bundled API/CLI/serverless builds.
- API suite: 107 passing tests, including branch/factory permissions, sessions, delivery checks, private storage, Neon storage configuration, SMS bridge contract, serverless request handling and cleanup retries.
- Isolated browser workflows across Owner, branch/factory Admin, Production, Packing and Rider, including responsive reports and document printing.
- Dependency audit: no reported vulnerabilities.
- Offline database export restored into an isolated PostgreSQL engine with matching hashes for every row in all 45 tables (including migration history). Existing 8 accounts, credential hashes and 3 orders preserved. Source database never opened by the exporter.

The export's engine reports PostgreSQL 19. A real Neon restore rehearsal is still required against the selected Neon version; local PGlite testing does not establish remote compatibility.

## Environment and projects

Use [.env.production.example](../.env.production.example) as a template. Never commit credentials or send them through chat. Frontend variables must not contain database, Blob, SMS or delivery-code secrets.

| Project / machine | Variables | Settings |
| --- | --- | --- |
| Vercel API | `NODE_ENV=production`, `APP_ORIGIN`, pooled `DATABASE_URL`, `DELIVERY_CODE_SECRET`, `CRON_SECRET`; Neon `AWS_*` storage variables, or `BLOB_READ_WRITE_TOKEN`; SMS variables when available | Root `apps/api`; Framework **Other** (`null` in config); Node 22.x or 24.x; build `npm run build`; output `public` |
| Vercel frontend | `API_INTERNAL_URL`; optional public map tile URL | Root `apps/web`; Next.js preset; same Node major as API; build `npm run build` |
| Private operator machine | API environment plus direct `DATABASE_DIRECT_URL` | Runs exports, import, migrations and preflight; never exposed to the browser |

Enable Vercel's option to include source files outside each project root, since this npm workspace shares `packages/`. Install from the committed root lockfile; preserve optional native packages for Linux `sharp` and Argon2. Do not select Edge runtime. Keep preview deployments on a separate Neon database/branch and private Blob store; previews must never mutate production data or send customer SMS.

Set `APP_ORIGIN` to the exact HTTPS frontend origin and `API_INTERNAL_URL` to the exact HTTPS API origin, with no trailing slash. The frontend proxies `/api/v1/*` to the API. Secure cookies remain attached to the frontend origin and writes still require the matching Origin and CSRF token. Do not add permissive CORS. If API Deployment Protection is enabled, the frontend proxy and cron need an authorized configuration; otherwise it will return the Vercel login page instead of API JSON. Verify this in staging.

Vercel Node functions and rewrites are configured explicitly so the app factory is not mistaken for a listening server. See [Vercel Node runtime](https://vercel.com/docs/functions/runtimes/node-js) and [project configuration](https://vercel.com/docs/project-configuration/vercel-json).

## Create the services later

1. Create a Neon staging project/database near the API region. Use a **pooled** runtime URL with TLS certificate verification (`sslmode=verify-full`) and a **direct** URL for operator work. The runtime uses a small pool of three connections per instance. See [Neon connection pooling](https://neon.com/docs/connect/connection-pooling).
2. Create the two Vercel projects and assign their stable HTTPS origins. Configure environment values separately for Preview and Production, then rebuild after changing the frontend API origin.
3. Prefer the **private Neon `uploads` bucket** declared in `neon.ts`. Run `neon deploy` on the verified project/branch to provision it and pull `AWS_ENDPOINT_URL_S3`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_REGION`. The backend reads root `.env.local` before `.env`; already-set process variables take precedence. `NEON_STORAGE_BUCKET` defaults to `uploads`. The S3 adapter requires signed requests and path-style addressing. See [Neon object storage](https://neon.com/docs/storage/get-started). A private Vercel Blob store remains an alternative; it is not required when Neon storage is configured. All reads remain behind authenticated, scoped API routes.
4. Generate separate secrets locally with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Keep the delivery-code secret stable across releases and instances; rotation invalidates open codes. Keep `CRON_SECRET` and the SMS token separate.
5. Run `npm run release:preflight` from the private operator environment. It checks configuration shape, without printing credentials or contacting services. It deliberately fails until external launch requirements are supplied.

Image uploads now accept **3 MiB** before base64 encoding, keeping requests within Vercel's default 4.5 MB function limit without depending on a larger-body beta. Existing stored images remain readable. See [function limits](https://vercel.com/docs/functions/limitations).

## Preserve existing local data

Stop the local preview cleanly with Ctrl+C. Keep the API stopped throughout the final export and cutover so no new orders are left behind locally. Do not delete a database lock or run `setup:local` on a live destination.

```powershell
npm run db:export:local
```

This creates a private timestamped directory under `.local`, containing a cold database backup, `accadio.sql`, copied photos (if any), and a manifest. It checks an isolated restore against every table's contents and verifies referenced photos exist. No credentials are printed. Keep the whole directory private and store an additional protected backup separately.

First rehearse against a **new, empty staging Neon database**. The full SQL export includes schema, migration history, seeds, data and sequences, so **do not run migrations or bootstrap on the destination before importing**.

```powershell
# Replace EXPORT_FOLDER with the private directory printed by export.
npm run db:import:neon -- EXPORT_FOLDER
npm run assets:transfer -- EXPORT_FOLDER
```

These are dry runs: they validate local files and make no remote connection. After configuring the private direct URL (`DATABASE_DIRECT_URL` or Neon `DATABASE_URL_UNPOOLED`) and Neon storage credentials (or the alternative private Blob token), the explicit `--apply` versions perform the transfer:

```powershell
npm run db:import:neon -- EXPORT_FOLDER --apply
npm run assets:transfer -- EXPORT_FOLDER --apply
```

The database tool refuses a nonempty destination, restores in one transaction, compares all row fingerprints before committing, then revokes old sessions, ends old rider shifts, invalidates open delivery codes and clears simulated SMS/rate-limit state. Passwords, business data and audit history remain intact. Photo transfer checks bytes and hashes, uses the original deterministic storage keys, and refuses overwrites of different existing content. It is retryable; do not launch until both transfers succeed.

Only the dry runs and local restore have been exercised so far. Neon import and real Blob transfer remain untested until those services exist. Do not blindly retry a failed live import against another populated database or edit constraints to bypass an error.

For subsequent releases, build first and run `npm run db:migrate:built` once from the operator machine using `DATABASE_DIRECT_URL`. Migrations are not run on serverless cold starts. Take a Neon restore point/backup before any release migration. Bootstrap is only for an intentionally new installation, not this data transfer.

## Real SMS connection

No SMS vendor has been selected. Production never exposes delivery codes to staff or uses the development inbox. An unconfigured sender blocks code requests with `SMS_NOT_CONFIGURED`.

The prepared adapter calls an operator-owned HTTPS bridge:

```http
POST SMS_WEBHOOK_URL
Authorization: Bearer SMS_WEBHOOK_TOKEN
Content-Type: application/json
Idempotency-Key: unique-code-id

{"to":"booked recipient number","body":"handover message","idempotencyKey":"unique-code-id"}
```

The bridge must authenticate requests, map the booked number to the vendor's required format, enforce idempotency, comply with the selected provider's sender/template requirements, and return success only after the vendor accepts the message. It must not log codes. The API uses a ten-second timeout, forbids redirects and fails closed on errors. A successful vendor request followed by a database failure may leave an unusable message; the rider must request a fresh code after the resend cooldown. There is no durable SMS outbox in this release. Provider delivery receipts, sender registration and a real recipient test are still required before enabling live deliveries.

## Scheduled cleanup and launch checks

The API cron calls protected `GET /api/v1/internal/maintenance` daily at 02:00 UTC (07:30 IST), authenticated by Vercel's `CRON_SECRET` bearer header. It removes GPS older than seven days, expired simulated inbox entries and up to 500 abandoned photos older than one day per run. Confirmed handover photos remain retained. Serverless instances do not rely on background timers. Daily cleanup means physical deletion may occur up to one schedule interval after expiry; use a more frequent supported schedule if the volume or retention requirement needs it. Failed photo deletions keep their metadata for retry. Verify cron invocation and alert on failures/backlogs.

Before live cutover, verify:

- Imported account/order totals, unchanged credential hashes, branch/factory permissions and new order numbering.
- Sign-in, CSRF, HTTPS secure cookies, password recovery links and session revocation through the frontend domain.
- Private photo upload/read/delete and denial for other branches, other riders and logged-out visitors.
- Invoice and packing printouts, QR links using the public origin and physical handover checks.
- On-duty GPS from a real phone over HTTPS, stale/denied location behavior, fleet updates and ending shifts.
- Customer SMS receipt, wrong/expired/reused code rejection and successful handover after an API redeployment.
- Scheduled cleanup authorization, real execution, monitoring, backup restore rehearsal and rollback procedure.

Keep the old local database and export unchanged until the new deployment is verified. If cutover fails, keep the new deployment unavailable and return to the previous data source. Once live orders have been written to Neon, do not switch back to an older local snapshot without reconciling those writes.
