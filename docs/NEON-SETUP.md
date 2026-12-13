# Neon connection and storage setup

Target: organization `org-aged-cake-23140032`, project `little-moon-32173718`, branch `production`.

## Current verification status

The local link and `neon.ts` were created by Neon CLI 9.15.5. **The link is offline and unverified.** The saved DEFAULT session was expired, the initial 90-second browser request timed out, and a separate `neon login` also timed out after ten minutes. Project inspection and configuration planning returned `Not signed in`. No Neon deployment, database import or real object-storage test has succeeded in this setup attempt. Project region and bucket availability remain unverified.

Local evidence: `npm run build` completed successfully; `npm run typecheck` passed; `npm test` passed all 107 tests; `npm run test:production-ui` passed; `npm audit` reported zero vulnerabilities. The HTTP/storage verification script also passes strict TypeScript checking, but has not been run against live services. The normal local preview runs against the existing local database until authentication and the remote transfer are completed.

`neon.ts` declares a private `uploads` bucket. Existing ACCADIO account authentication and branch/factory roles remain managed by this app. Neon Auth and public object access are not needed.

## Runtime wiring

- Root `.env.local` is loaded before `.env`; external process variables take precedence. Files stay ignored by Git and Vercel source uploads.
- Application traffic uses pooled `DATABASE_URL` with `pg`. Migration tooling also recognizes Neon's `DATABASE_URL_UNPOOLED`, as well as `DATABASE_DIRECT_URL`. Vercel Fluid compute attaches the pool through `@vercel/functions`.
- If `AWS_ENDPOINT_URL_S3` is configured, images use Neon S3 storage with `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION` and bucket `uploads` (override with `NEON_STORAGE_BUCKET`). Otherwise the previous private Blob/local development adapters remain available.
- Object keys stay in Postgres. Reference image and handover photo reads continue through authenticated, branch/assignment-scoped API routes. Raw storage credentials are never exposed to the browser.
- Writes request `If-None-Match: *`, WebP content type and private/no-store caching. The real-service verification must confirm the provider honors overwrite prevention; failures must not silently fall back to an unprotected overwrite.

## Setup commands

```powershell
neon login
neon init -y --org-id org-aged-cake-23140032 --project-id little-moon-32173718 --branch production --services postgres,object-storage
neon config plan
neon deploy
```

Before deploy, verify the project's region supports Object Storage and inspect the plan for unintended service removals. Signing in is required: an offline `.neon` link does not establish a working connection or provision anything.

Keep root `.env.local` private. Add a stable, randomly generated `DELIVERY_CODE_SECRET` for the API, and configure the deployment origin, cron and SMS secrets before live deployment. Use `sslmode=verify-full` for the direct import connection.

## Preserve local accounts and orders

A fresh offline export and isolated restore was verified during setup under `.local/neon-export-2026-12-13T05-51-46-068Z`. It preserves 8 accounts, credential hashes and 3 orders. Keep that private directory and the original database intact.

Use the import procedure in [DEPLOYMENT.md](DEPLOYMENT.md). Rehearse on a disposable child branch first. A schema-and-data export must be restored into an empty destination before running subsequent application migrations. Do not bootstrap replacement accounts over existing data.

## Real end-to-end proof

After the services are authenticated and provisioned, create a disposable `accadio-verify-*` branch, pull its environment variables into a private file, and run:

```powershell
npm run verify:neon -- .local/PRIVATE_VERIFICATION_ENV
```

This refuses production branch names and local database fallback. It starts a real HTTP API and exercises Postgres-backed sign-in, a draft order, reference image upload, WebP normalization, a persisted storage reference, authenticated image reads, anonymous and other-branch denial, overwrite prevention and deletion. It creates disposable users/orders only on that verification branch. Remove only the test branch created for the verification after checking the results.

Then run `npm run build`, `npm run typecheck`, `npm test`, `npm run test:production-ui` and start the normal app against the intended branch. A passing local suite or build alone does not prove a live Neon connection.
