# PostgreSQL application architecture and readiness

## Shared API architecture

The TypeScript API under `frontend/api/_lib/` is the shared application API for PostgreSQL. It owns authentication, registration, verification/reset tokens, sessions and permissions, table/RPC operations, uploads, audit logging, rate limiting, and email outbox delivery. It uses PostgreSQL SQL (`$1` parameters, `RETURNING`, CTEs, `ON CONFLICT`, row locks and `SKIP LOCKED`).

On Vercel, `frontend/api/index.ts` runs this API with the Neon serverless driver. `DATABASE_URL` must identify an owner-approved hosted PostgreSQL database reachable by the Vercel function and configured for TLS. Never use `localhost`, a developer connection string, the MariaDB URL, or a browser-visible `VITE_*` database variable. Vercel `Preview` must use an isolated hosted staging database; production needs a separately authorized URL and cutover.

For local PostgreSQL development, `frontend/scripts/local-api-server.ts` runs the same TypeScript handler on `127.0.0.1:4002`. Its database transport calls a loopback-only PHP bridge using XAMPP `PDO_PGSQL`, avoiding a second implementation of API/query behavior. SQL and parameters are sent separately; the bridge translates Node `$n` placeholders to PDO positional placeholders and never logs SQL, values, or driver errors. A generated local-only bearer token protects the bridge. The local adapter refuses remote hosts and database names outside `cpgh_local_*`, `cpgh_test_*`, and `cpgh_preview_*`. It therefore cannot select the real `giranezahealth` database.

The current local fallback remains the PHP/MariaDB API on port 4001. Set local Vite `VITE_API_DRIVER=postgres` to route the browser to port 4002; the default `mariadb` preserves current behavior. `VITE_API_BASE_URL`, when explicitly set, overrides this local routing choice. This toggle affects API selection only; it does not migrate data or switch production.

## Local PostgreSQL setup (isolated database only)

Use a disposable PostgreSQL database whose name begins `cpgh_local_` or `cpgh_test_` on loopback. Do not point this adapter at `giranezahealth`. Apply the reviewed schema to the isolated database and use synthetic accounts/data only. Enter values in a private PowerShell session, not a project `.env` file or shell history:

```powershell
$env:CPGH_LOCAL_API_DATABASE = 'postgres'
$env:CPGH_LOCAL_API_PORT = '4002'
$env:CPGH_LOCAL_PG_DSN = 'pgsql:host=127.0.0.1;port=55432;dbname=cpgh_test_local'
$env:CPGH_LOCAL_PG_USER = 'postgres'
$secure = Read-Host 'Enter the isolated PostgreSQL test password' -AsSecureString
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $env:CPGH_LOCAL_PG_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
$tokenBytes = New-Object byte[] 32
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($tokenBytes)
$env:CPGH_LOCAL_PG_BRIDGE_TOKEN = [Convert]::ToBase64String($tokenBytes)
$rateBytes = New-Object byte[] 32
$rng.GetBytes($rateBytes)
$env:CPGH_RATE_LIMIT_KEY = [Convert]::ToBase64String($rateBytes)
$env:CPGH_PDO_PGSQL_EXTENSION = 'php_pdo_pgsql.dll'
$env:CPGH_LOCAL_API_DATABASE = 'postgres'
$repoRoot = (Resolve-Path '..').Path # Run from frontend/.
$bridge = Start-Process -FilePath 'C:\xampp\php\php.exe' `
  -ArgumentList '-d extension=php_pdo_pgsql.dll -S 127.0.0.1:4003 -t . pg-bridge.php' `
  -WorkingDirectory (Join-Path $repoRoot 'backend') -WindowStyle Hidden -PassThru
Remove-Item Env:CPGH_LOCAL_PG_PASSWORD -ErrorAction SilentlyContinue
$api = Start-Process -FilePath (Get-Command node).Source `
  -ArgumentList '--experimental-strip-types scripts/local-api-server.ts' `
  -WorkingDirectory (Get-Location).Path -WindowStyle Hidden -PassThru
$env:CPGH_LOCAL_PG_DSN = $null
$env:CPGH_LOCAL_PG_USER = $null
$env:CPGH_LOCAL_PG_BRIDGE_TOKEN = $null
$env:CPGH_RATE_LIMIT_KEY = $null
$env:VITE_API_DRIVER = 'postgres'
try { npm run dev }
finally {
  Stop-Process -Id $api.Id,$bridge.Id -ErrorAction SilentlyContinue
  Remove-Item Env:VITE_API_DRIVER -ErrorAction SilentlyContinue
}
```

Run the block from `frontend/`; stop Vite with Ctrl+C to stop the two hidden loopback servers. The PostgreSQL API and PHP bridge bind loopback only. To use the existing fallback, leave `VITE_API_DRIVER` blank or set it to `mariadb`, and run the existing PHP API on port 4001. The project does not include automatic schema creation in either server. Run the bridge compiler unit test with `C:\xampp\php\php.exe backend/tests/pg_sql_bridge_test.php` from the repository root.

## Hosted Vercel configuration

Set server-only values in the Vercel project's environment settings after the database owner provisions the hosted database. Use separate values for Preview and Production. Do not write real values to source control.

| Variable | Required use |
|---|---|
| `DATABASE_URL` | Hosted PostgreSQL URL, including the provider-required TLS settings. Must be reachable from Vercel functions. |
| `CPGH_PREVIEW_DATABASE_HOST`, `CPGH_PREVIEW_DATABASE_NAME`, `CPGH_PREVIEW_DATABASE_USER` | Preview-only exact Neon host/database/restricted role allowlist; API rejects Preview URLs that do not match. Database names contain `preview`; role starts `cpgh_preview_`. |
| `CPGH_RATE_LIMIT_KEY` | At least 32 bytes of random secret material. |
| `CPGH_SESSION_DAYS` | Optional integer from 1 to 30; defaults to 7. |
| `CPGH_ALLOWED_ORIGINS` | Comma-separated exact browser origins. |
| `CPGH_GOOGLE_CLIENT_ID` | Optional Google Web Client ID for Google sign-in. |
| `CPGH_R2_ACCOUNT_ID`, `CPGH_R2_ACCESS_KEY_ID`, `CPGH_R2_SECRET_ACCESS_KEY`, `CPGH_R2_BUCKET` | Required for Cloudflare R2-backed file operations. |
| `CPGH_UPLOAD_SIGNING_KEY` | Random secret for upload claims. |
| `CPGH_EMAIL_PROVIDER`, `CPGH_BREVO_API_KEY`, `CPGH_MAIL_FROM`, `CPGH_MAIL_FROM_NAME` | Required for Brevo email delivery. |
| `CPGH_EMAIL_OUTBOX_KEY` | Base64-encoded 32-byte key used to encrypt queued verification/reset codes. Preserve the existing value through a migration. |
| `CPGH_EMAIL_WORKER_SECRET` or `CRON_SECRET` | Secret Bearer authorization for the email worker route; at least 32 bytes. |
| `QSTASH_CURRENT_SIGNING_KEY`, `QSTASH_NEXT_SIGNING_KEY` | Set both server-only keys to require QStash signature validation in addition to Bearer authorization. |

These values do not constitute deployment authorization. Verify provider networking, TLS, connection limits, external QStash scheduling, storage, email, and OAuth settings in an isolated Preview before a separately approved deployment.

## Local PHP/MariaDB compatibility inventory

The local PHP API is a legacy MySQL/MariaDB implementation and has not been converted to PostgreSQL. `backend/config.php` hardcodes a `mysql:` PDO DSN and `backend/Dockerfile` installs `pdo_mysql`. `backend/migrate.php` and `backend/migrations/*.sql` use MySQL DDL (`ENGINE=InnoDB`, `AUTO_INCREMENT`, `UNSIGNED`, `ON UPDATE CURRENT_TIMESTAMP`). Do not run these migrations on PostgreSQL.

Runtime incompatibilities found in `backend/api.php`, `backend/security.php`, `backend/validation.php` and helper scripts include:

- `NOW()`, `UTC_TIMESTAMP()`, `DATE_ADD`, `DATE_SUB`, `TIMESTAMPDIFF`, and `UNIX_TIMESTAMP` date expressions.
- `INSERT IGNORE`, `ON DUPLICATE KEY UPDATE`, and MySQL `VALUES(column)` upsert syntax.
- `PDO::lastInsertId()` after inserts instead of PostgreSQL `INSERT ... RETURNING`.
- `DATABASE()` and MySQL-shaped `information_schema.TABLES/COLUMNS` metadata fields.
- Backtick-quoted dynamic identifiers, relying on MySQL `LIMIT`/locking syntax, and MySQL-specific DDL/migration statements.
- MySQL PDO row-count/error assumptions and PHP's positional `?` parameter convention.

These remain intentionally in the MariaDB fallback. The shared TypeScript PostgreSQL API is the compatibility path; no silent SQL rewriting or partial PDO_PGSQL mode is enabled for the legacy PHP handlers.

## Functionality coverage and remaining readiness gates

The shared TypeScript API has route implementations and automated tests for password login, registration/idempotency, email verification and reset flows, bearer sessions, role/ownership permissions, CRUD, private/public uploads, audit entries, rate limiting, and email outbox processing. Existing synthetic tests exercise these behaviors with a query double. The local bridge adds parameter-translation and target-guard tests.

The optional `npm run test:postgres` integration test requires `CPGH_PG_INTEGRATION=1`, the loopback PHP bridge, and a `cpgh_test_*` database with the PostgreSQL DDL installed. It creates and then removes a synthetic account, exercises real registration, encrypted outbox storage, email verification, password reset, login, session revocation and logout against PostgreSQL, and is skipped by default. It never uses `giranezahealth`. The mock tests do not prove the full suite against a populated PostgreSQL schema or real external services. Before cutover, verify compatibility with existing password hashes and the migrated email encryption key; test admin/student CRUD, R2, Brevo, OAuth and Vercel Preview; and review the schema mapping risks in `frontend/db/PHASE1_DATABASE_REPORT.md`. Production remains not ready until actual data migration, app-level PostgreSQL verification, rollback/backup plan, and owner approval are complete.
