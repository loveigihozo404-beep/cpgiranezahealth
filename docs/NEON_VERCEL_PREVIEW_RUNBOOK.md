# Neon + Vercel Preview integration runbook

This runbook is for an **empty, isolated Preview database only**. It does not migrate MariaDB data, change the real `giranezahealth` database, edit Production variables, or deploy the site. The checked-in PostgreSQL schema is `frontend/db/migrations/0001_initial_schema.sql`; Vercel does not apply it automatically.

## Current wiring

- Vercel builds the Vite app from `frontend/` using `npm run build` and publishes `dist/` (`frontend/vercel.json`).
- Vercel Node functions are in `frontend/api/`; `frontend/api/index.ts` calls the shared API handler.
- `frontend/api/_lib/db.ts` uses `@neondatabase/serverless` and reads server-only `DATABASE_URL`.
- `frontend/api/_lib/env.ts` also requires `CPGH_RATE_LIMIT_KEY` (32 bytes minimum) for API configuration and rejects loopback PostgreSQL URLs in Vercel Preview/Production.
- The local `cpgh_*` bridge is not the Vercel driver and accepts loopback isolated databases only.
- `frontend/vercel.json` rewrites legacy media paths to API handlers and intentionally defines no Vercel cron. Hobby rejects schedules more frequent than daily, while Preview verification/reset mail needs prompt processing. The `/api/cron/email` handler remains available for a separately configured external scheduler. It always requires `CPGH_EMAIL_WORKER_SECRET` or `CRON_SECRET`; when QStash signing keys are configured, it also verifies the signed request.

## Environment variables

Add values through Vercel **Project Settings → Environment Variables**, scoped to **Preview only**. Mark credentials and keys as secrets. Do not put values in source control, `VITE_*`, build output, issue text, or chat. Vercel applies changed variables to new deployments, so a separately authorized Preview deployment is required after configuration.

| Variable | Required for | Handling |
|---|---|---|
| `DATABASE_URL` | API health and every database-backed API route | Secret. Neon connection URL for the isolated Preview database/branch, with provider TLS parameters. Never use localhost or MariaDB. |
| `CPGH_PREVIEW_DATABASE_HOST` | Preview database URL guard | Exact hostname for the dedicated Neon Preview branch; must match `DATABASE_URL`. |
| `CPGH_PREVIEW_DATABASE_NAME` | Preview database URL guard | Exact Preview database name; must include `preview` and match `DATABASE_URL`. |
| `CPGH_PREVIEW_DATABASE_USER` | Preview database URL guard | Exact restricted role; must start with `cpgh_preview_` and match `DATABASE_URL`. |
| `CPGH_RATE_LIMIT_KEY` | API startup/configuration and rate limiting | Secret, random, at least 32 bytes. |
| `CPGH_ALLOWED_ORIGINS` | Browser API calls | Exact HTTPS origin(s), comma-separated. Include the stable Preview origin used for the test; do not use `*`. |
| `CPGH_SESSION_DAYS` | Optional session lifetime | Config, integer 1–30; defaults to 7. |
| `CPGH_R2_ACCOUNT_ID` | R2 uploads/downloads | Secret/config from the storage owner. |
| `CPGH_R2_ACCESS_KEY_ID` | R2 uploads/downloads | Secret. Use a bucket-scoped key for a Preview-only bucket. |
| `CPGH_R2_SECRET_ACCESS_KEY` | R2 uploads/downloads | Secret. Never reuse a production-only key if a separate scoped key can be provisioned. |
| `CPGH_R2_BUCKET` | R2 uploads/downloads | Preview-only bucket name. |
| `CPGH_UPLOAD_SIGNING_KEY` | Signed upload claims | Secret, random key. |
| `CPGH_EMAIL_PROVIDER` | Email outbox | Set to `brevo` when enabling delivery. |
| `CPGH_BREVO_API_KEY` | Registration, verification, reset and outbox delivery | Secret. Prefer a restricted test/sandbox sender and approved test recipients. |
| `CPGH_MAIL_FROM` | Email delivery | Sender address verified with the provider. |
| `CPGH_MAIL_FROM_NAME` | Email delivery | Display name; defaults to `CP Giraneza Health`. |
| `CPGH_EMAIL_OUTBOX_KEY` | Encrypting queued verification/reset codes | Secret, base64 for exactly 32 bytes. Keep consistent for the lifetime of any outbox rows; do not copy a production key into Preview. |
| `CPGH_EMAIL_WORKER_SECRET` **or** `CRON_SECRET` | Email worker authorization | Secret, random, at least 32 bytes. Use one supported variable. |
| `QSTASH_CURRENT_SIGNING_KEY` and `QSTASH_NEXT_SIGNING_KEY` | QStash request-signature validation | Server-only keys. Set both together; the worker fails closed if only one is configured. |
| `CPGH_GOOGLE_CLIENT_ID` | Optional Google sign-in API verification | Public client ID, not a client secret. |
| `VITE_GOOGLE_CLIENT_ID` | Optional Google sign-in browser UI | Public client ID only. Vite variables are bundled into browser code. |

The environment template is `frontend/.env.example`. Local-only `CPGH_LOCAL_*`, `CPGH_PDO_PGSQL_EXTENSION`, `CPGH_PHP_BINARY`, and `VITE_API_DRIVER` are not Vercel Preview settings. Do not add any database password or server credential with a `VITE_` prefix.

Feature groups can be tested separately: database-backed auth/admin/student CRUD needs `DATABASE_URL` and rate key; Google sign-in also needs both client ID variables and a matching Google OAuth origin; real object storage needs the R2 variables and bucket CORS for the Preview origin; actual email delivery needs the email variables plus a verified, approved test sender/recipient. No real email or object should be sent/created until those owner-provided Preview resources are ready.

## Safe isolated database setup

1. In Neon, create a dedicated project/database for Preview or an empty branch that contains **no production or MariaDB-derived data**. Do not branch from a database containing real users or records. Use a Preview-specific role and password with only the privileges needed for schema setup and application operation.
2. Copy its pooled or direct PostgreSQL connection URL into the Vercel `DATABASE_URL` **Preview scope only**, using the Neon/Vercel UI or another private secret-input mechanism. Do not paste it in this repository or conversation. The Neon serverless driver uses the URL in a server function; the browser must never receive it.
3. Before applying DDL, connect with `psql` from a private terminal and inspect `current_database()`, `current_user`, `inet_server_addr()`, and `current_schema()`. Confirm the intended Preview project/database and that it is empty. Stop if its identity or contents are unexpected. Never run this against Production or the local real `giranezahealth` database.
4. From `frontend/`, apply the reviewed migration as one fail-fast `psql` operation:

   ```powershell
   psql "$env:DATABASE_URL" -X -v ON_ERROR_STOP=1 -f .\db\migrations\0001_initial_schema.sql
   ```

   PowerShell history contains only the variable reference, not the URL. Do not turn on shell tracing or print the environment. The script contains schema DDL only and records `0001_initial_schema` in `public.schema_migrations` in its transaction. If it fails, capture the safe error code/message, check whether the transaction rolled back, and do not retry blindly.

5. Verify on that same connection before configuring Vercel:

   ```sql
   SELECT current_database(), current_user, current_schema(), version();
   SELECT version FROM public.schema_migrations ORDER BY version;
   SELECT table_schema, count(*)
   FROM information_schema.tables
   WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
   GROUP BY table_schema ORDER BY table_schema;
   ```

   Confirm the expected database identity, one migration ledger entry, and only the expected `public` application schema. Then run `npm run verify:schema` locally; this is a static source/manifest check, not a live schema comparison.

6. In Vercel, add the Preview-only environment values in the table. Use a stable Preview origin in `CPGH_ALLOWED_ORIGINS`; exact origin checking means an unlisted deployment hostname will be rejected by browser CORS. Keep Production variables untouched.
7. Only after you authorize a Preview deployment, deploy from a non-production branch or use the Vercel Preview workflow. Do not pass a production flag. Verify `/api/health` returns database connected, then use a synthetic test account and test data only.

## Preview test sequence and evidence needed

Run existing offline checks first from `frontend/`:

```powershell
npm run typecheck
npm run test:api
npm run verify:schema
npm run build
```

`npm run test:api` uses fake database/storage/email providers except for the optional loopback PostgreSQL test. The latter is enabled with `CPGH_PG_INTEGRATION=1` only when the local bridge points to an isolated `cpgh_test_*` database; it does not test Neon or Vercel. It must not be pointed at the hosted Preview URL.

After a Preview exists, run this manual hosted matrix using synthetic accounts and owner-provided test services:

| Area | Minimum evidence |
|---|---|
| Database/API | `/api/health` succeeds; logs show no secret values; DB identity matches the Preview branch. |
| Authentication | Register a synthetic student; verify test email; login; `/auth/me`; logout; password reset and session invalidation. |
| Student | Student reads own profile, updates allowed fields, and cannot access another student's private rows or admin-only routes. |
| Admin | Admin login; list/create/update/delete only disposable records; verify non-admin receives 403/denial on each admin route. |
| CRUD/permissions | Exercise each enabled table/RPC with allowed fields, role checks, ownership scoping, FK restrictions, and audit records. Delete all test records only after their references are cleared. |
| Email | Verify the encrypted outbox queue, Bearer authorization, QStash signature validation, one approved test delivery, retry behavior, and QStash delivery logs. Never use real user addresses. |
| File storage | Use a Preview bucket; upload a harmless synthetic file, verify content/type/size checks, owner/admin access controls, signed download and deletion. Never use the production bucket. |
| Reconnect/runtime | Repeat health/auth after idle period; inspect function errors and Neon connection limits/region. |

The current automated suite does not provide live Neon, Vercel, Brevo, Google OAuth, or R2 evidence. The real PostgreSQL integration test covers authentication and outbox operations through the local bridge only. Mock tests cover the broader route and permission rules. Record each hosted result against the Preview deployment ID and Neon branch name without recording credentials or personal data.

## Current blockers

- No Neon or Vercel CLI is installed in the inspected shell; no relevant credentials are present in process environment, and no local `.env` file exists (only the blank `.env.example`). No remote Vercel or Neon account was inspected.
- Therefore no hosted database connection, DDL application, Vercel Preview deployment, or real email/R2/OAuth test was performed in this task.
- The user must provision/identify an empty Preview-only Neon database and configure Preview-only secrets in Vercel, then authorize a Preview deployment. Production settings and real MariaDB data must remain untouched.
