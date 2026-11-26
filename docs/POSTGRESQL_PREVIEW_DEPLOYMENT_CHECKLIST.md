# PostgreSQL Preview deployment checklist

**Current architecture decision:** Vercel frontend + TypeScript API + isolated Neon PostgreSQL + Brevo + authorized email worker. PHP/MariaDB remains a local fallback. `backend/PREVIEW_DEPLOYMENT.md` describes the superseded PHP/Railway Preview architecture; do not use it for this deployment. That existing file is retained unchanged.

This checklist is preparation only. It does not authorize staging, committing, pushing, deploying, changing Vercel settings, applying DDL, importing accounts, or sending mail.

## Repository files needed for a Vercel Preview

Set Vercel Root Directory to `frontend`, so these files are inside the project root:

- `frontend/package.json` and `frontend/package-lock.json` — Vite build, Neon and bcrypt dependencies, checks.
- `frontend/vercel.json`: Vite build/output and media rewrites. It intentionally has no Vercel cron; schedule the email worker externally with QStash after Preview resources are authorized.
- `frontend/api/index.ts`, `frontend/api/[...path].ts`, and all `frontend/api/_lib/*.ts` — Node API entry points, Neon adapter, authentication, permissions, CRUD/RPC, email and storage handlers.
- Local PostgreSQL development is provided by `frontend/scripts/local-api-server.ts`, outside Vercel's discovered `api/` tree. A guarded one-time Admin bootstrap utility is `frontend/scripts/bootstrap-preview-admin.ts`.
- `frontend/scripts/preview-admin-guard.ts` and `frontend/api-tests/preview-admin-guard.test.ts` enforce and test the bootstrap utility's Preview target checks.
- `frontend/src/lib/apiClient.ts` and `frontend/src/lib/directUpload.ts` — same-origin production API selection and direct R2 upload flow.
- `frontend/db/migrations/0001_initial_schema.sql` — PostgreSQL DDL only; do not run the MariaDB importer for a synthetic Preview.
- `frontend/.env.example` — variable names only; never fill or deploy this file.

Supporting validation files to retain with the implementation: `frontend/api-tests/**`, `frontend/db/schema-manifest.json`, `frontend/db/scripts/verify-schema.mjs`, `frontend/db/scripts/verify-migration-compatibility.mjs`, `frontend/tsconfig.api.json`, `frontend/tsconfig.api-tests.json`, and the PostgreSQL readiness/runbook docs. `backend/pg-bridge.php`, `backend/pg-sql.php`, and `backend/tests/pg_sql_bridge_test.php` support local PostgreSQL testing only; they are not Vercel functions. Do not include the PHP/Railway Docker deployment as the Preview API.

In the current worktree, API, migration, test, Vercel config, env example, and documentation paths are untracked; `frontend/package.json`, `frontend/package-lock.json`, `frontend/src/lib/apiClient.ts`, and other PHP files are modified. None are staged. A Git-based Preview cannot contain these changes until separately reviewed, staged, committed, and pushed to the feature branch. This checklist does not perform those actions.

## Vercel Project Settings

In **Project → Settings → Build and Deployment**:

1. Root Directory: `frontend`.
2. Framework Preset: `Vite`.
3. Install Command: `npm install` (or the existing lockfile-aware automatic install).
4. Build Command: `npm run build`.
5. Output Directory: `dist`.
6. Node.js Version: `24.x` (or a currently supported version compatible with the dependency engine; verify before changing project-wide settings).
7. Confirm the Preview branch/deployment is not the Production branch and Preview protection is enabled for the test URL.

The API client uses `/api` in production when `VITE_API_BASE_URL` is unset. Keep `VITE_API_BASE_URL` **unset** for this same-origin Vercel API. Do not point it at the old PHP/Railway service. Do not set `VITE_API_DRIVER` in Vercel; it is local-only.

## Preview environment variables

Configure values in **Project → Settings → Environment Variables**, scoped to **Preview only**. Use the Neon/R2/Brevo owner consoles directly; never put values in source files, `VITE_*`, build logs, or chat. The user reports `DATABASE_URL` is already Preview-only; this was not independently verified.

| Variable | Preview requirement |
|---|---|
| `DATABASE_URL` | Neon URL for a dedicated empty Preview database/branch, not production and not the MariaDB URL. |
| `CPGH_PREVIEW_DATABASE_HOST` | Exact Neon Preview endpoint hostname from the isolated branch; API URL validation requires exact match. |
| `CPGH_PREVIEW_DATABASE_NAME` | Exact database name; must include `preview` and match the URL path. |
| `CPGH_PREVIEW_DATABASE_USER` | Exact restricted Preview role; must start with `cpgh_preview_` and match the URL username. |
| `CPGH_RATE_LIMIT_KEY` | Random secret, at least 32 bytes. |
| `CPGH_ALLOWED_ORIGINS` | Exact HTTPS Preview origin. Defaults do not include arbitrary `*.vercel.app` origins, so this is needed for browser-origin requests. |
| `CPGH_SESSION_DAYS` | Optional; integer 1–30, default 7. |
| `CPGH_EMAIL_OUTBOX_KEY` | Preview-only base64 key for exactly 32 bytes; use a new key for an empty synthetic Preview database. |
| `CPGH_EMAIL_PROVIDER` | `brevo`. |
| `CPGH_BREVO_API_KEY`, `CPGH_MAIL_FROM`, `CPGH_MAIL_FROM_NAME` | Preview/test provider key and verified test sender. Use only owner-approved test recipients. |
| `CPGH_EMAIL_WORKER_SECRET` **or** `CRON_SECRET` | Random secret, at least 32 bytes, for the worker bearer check. Set one. |
| `CPGH_R2_ACCOUNT_ID`, `CPGH_R2_ACCESS_KEY_ID`, `CPGH_R2_SECRET_ACCESS_KEY`, `CPGH_R2_BUCKET` | Optional until storage tests; use a separate Preview bucket and restricted key. |
| `CPGH_UPLOAD_SIGNING_KEY` | Preview-only random signing key for uploads. |
| `CPGH_GOOGLE_CLIENT_ID`, `VITE_GOOGLE_CLIENT_ID` | Optional; matching public OAuth client ID values only if Google sign-in is in scope. `VITE_GOOGLE_CLIENT_ID` is public browser config, never a client secret. |

Do not copy production email-outbox keys, provider credentials, R2 keys, or real account data into Preview. Vercel Cron targets Production and is not a Preview scheduler. For Preview, use a separate QStash schedule with the Preview callback URL, Preview Bearer secret, Preview database, and approved test mailbox. Do not activate that schedule until Preview email configuration is verified. Never trigger Production worker routes as part of Preview tests.

## Neon isolation and empty-target check (before any DDL)

1. Prefer a dedicated Neon Preview project/database created empty. If using a Neon branch, create it from a known-empty development branch; do not branch from Production or a branch containing MariaDB-derived or real account data.
2. Use a Preview-specific database role. The database URL is not evidence that the database is isolated. In Neon’s SQL Editor, select the exact Preview branch/database and run identity-only/read-only checks first:

   ```sql
   SELECT current_database() AS database_name,
          current_user AS database_role,
          current_schema() AS schema_name,
          inet_server_addr() AS server_address,
          version() AS postgres_version;

   SELECT nspname AS non_system_schema
   FROM pg_namespace
   WHERE nspname NOT IN ('pg_catalog', 'information_schema')
     AND nspname NOT LIKE 'pg_toast%'
     AND nspname NOT LIKE 'pg_temp_%'
   ORDER BY nspname;

   SELECT n.nspname AS schema_name, c.relkind, count(*) AS object_count
   FROM pg_class AS c
   JOIN pg_namespace AS n ON n.oid = c.relnamespace
   WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
     AND n.nspname NOT LIKE 'pg_toast%'
     AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
   GROUP BY n.nspname, c.relkind
   ORDER BY n.nspname, c.relkind;
   ```

3. Confirm the database/role/host are the intended Neon Preview resource and that no application tables, sequences, views, or other app schemas exist. Stop if identity or inventory is unexpected. Do not query account tables.
4. Only after a separately authorized migration action, apply `frontend/db/migrations/0001_initial_schema.sql` to this verified empty Preview database, then verify `public.schema_migrations` contains exactly `0001_initial_schema` and the expected public objects exist. Never use `frontend/db/scripts/migrate-mariadb-to-postgres.php` here: it copies source accounts and requires the source and target database names to be `giranezahealth`.

## Hosted smoke-test plan (synthetic Preview resources only)

1. **Routing/config:** open Preview; confirm API calls remain same-origin under `/api`; `GET /api/health` reports connected. Confirm the result belongs to the intended Neon Preview database without exposing the URL.
2. **Student auth:** register using an approved test mailbox; receive a test verification message; verify; login; check `/auth/me`; logout; request and complete password reset; confirm old session invalidation. No real user addresses.
3. **Admin setup:** run `npm run bootstrap:preview-admin` interactively only after the hosted Neon Preview database is isolated and migrated. For this local CLI process, set `VERCEL_ENV=preview`, `CPGH_PREVIEW_ADMIN_BOOTSTRAP=I_CONFIRM_PREVIEW_ONLY`, `CPGH_PREVIEW_DATABASE_HOST`, `CPGH_PREVIEW_DATABASE_NAME`, and `CPGH_PREVIEW_DATABASE_USER` to the exact Neon Preview identity; use the Preview-only `DATABASE_URL`. These bootstrap guard variables are local process settings, not public Vercel deployment variables. The tool requires a non-superuser role, matching Neon host/database/role, no existing Admin, and an `@example.invalid` synthetic email. Password input is hidden and only a bcrypt hash is stored. Never run against Production or a real-account database.
4. **Admin and student permissions:** with the synthetic accounts, test allowed CRUD and denied routes/fields; student ownership isolation; admin-only operations; last-admin protection; audit events; FK-restricted deletes. Use disposable records only.
5. **Storage:** use the Preview R2 bucket; test a harmless synthetic upload, type/size validation, signed retrieval, owner/admin authorization, and deletion. Verify Preview-origin CORS and that the Production bucket is not selected.
6. **Email worker:** use only the test provider configuration/test mailbox. Verify authorized QStash dispatch and signature, queued/sent state, retry/error handling, and no code/secret logging. Preview email scheduling is not configured by Vercel Cron.
7. **Stability:** repeat health/auth after idle and inspect Vercel function errors, Neon connectivity/limits, CORS, and safe logs. Record Preview deployment ID and Neon branch name, never secrets or personal data.

## Current blockers

- Vercel dashboard settings and environment values were not inspected. `DATABASE_URL` presence is user-reported; actual Neon target identity/emptiness and migration state remain unverified. The Preview API now fails closed unless the three isolation variables above match its Neon URL.
- API/schema/Vercel files remain untracked locally. A Git Preview deployment cannot include them until a separate reviewed commit/push, which is outside this preparation task.
- The synthetic Admin utility is implemented and locally typechecked/tested, but has not been run against a hosted Preview database. It requires `VERCEL_ENV=preview`, exact expected Neon host/database/role variables, a restricted role, explicit confirmation, and interactive hidden password entry. It accepts only database names containing `preview` and `@example.invalid` synthetic identities, and refuses to proceed if an Admin already exists.
- The retained `backend/PREVIEW_DEPLOYMENT.md` still describes the rejected PHP/Railway/MySQL architecture. This checklist supersedes it; do not follow that guide for the selected architecture.
- No migrations, imports, hosted tests, real email sends, pushes, or deployments were performed.
