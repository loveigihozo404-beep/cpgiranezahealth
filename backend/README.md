# Local CarePath API

This local PHP API connects the React frontend to the existing XAMPP MariaDB
database without replacing its tables or accounts. The API binds to loopback
only (`127.0.0.1`).

## Start the application

1. Start MySQL from the XAMPP Control Panel.
2. Before running migrations, verify `CPGH_DB_NAME` points to the intended
   database. `migrate.php` applies additive schema changes to that database;
   never use the test harness or test data against `giranezahealth`.

   ```powershell
   & 'C:\xampp\php\php.exe' 'backend\migrate.php'
   ```

3. Run `backend\start-api-local-4001.ps1` and keep its console open.
4. In another terminal, run `cd frontend` followed by `npm run dev`.
5. Open `http://127.0.0.1:5173`.

The API health endpoint is `http://127.0.0.1:4001/api/health`. It is a
database-independent liveness response. The current
local defaults use the XAMPP database `giranezahealth` and the local `root`
account without a password. Override them with the `CPGH_DB_HOST`,
`CPGH_DB_PORT`, `CPGH_DB_NAME`, `CPGH_DB_USER`, and `CPGH_DB_PASSWORD`
environment variables when your local database uses different credentials.
Never expose this development server to a public network or use the XAMPP
root account in production.

Vite's development API default is `http://127.0.0.1:4001/api`. The normal
local API launcher explicitly selects development mode and the existing
`giranezahealth` database. The separate isolated test launcher also uses port
4001 and cannot run at the same time.

API completion logs contain only the HTTP method, normalized route, status,
and duration in milliseconds. Request bodies, query strings, credentials,
tokens, email addresses, and verification codes are not included.
Database writes that conflict with an existing unique value return HTTP 409
with a generic duplicate-record response; raw database errors are not exposed.

The frontend may use `VITE_API_BASE_URL` to select a different API base URL.
`VITE_API_TIMEOUT_MS` configures the shared API timeout (default 15000 ms;
accepted values are 1000-300000 ms). Registration POSTs are not retried
automatically; the browser reuses an idempotency key on manual retry.

## Isolated test API

The opt-in test launcher is `backend\start-api-test.ps1`. It uses only the
local `cpgh_test_20261116_1005` database and binds to `127.0.0.1:4001`. Before
starting the server, it performs a read-only database-name check and aborts if
the test database is unavailable. It routes mail only to the local test sink
at `127.0.0.1:2525`, with no SMTP credentials; do not run it without a local
capture sink when testing registration. It sets an isolated test-only outbox
key. `backend\start-email-worker-test.ps1` uses the same isolated database and
key and routes mail only to the local sink. It also clears Google sign-in and
private-storage settings so test requests cannot contact Google or use
configured production storage. The test scripts refuse to start if the
isolated database preflight fails.

The frontend's development default targets port 4001. Use
`start-api-local-4001.ps1` for normal local login, or
`start-api-test.ps1` for isolated tests. The production frontend continues to
use the relative `/api` path. `start-api.bat` delegates to the normal local
launcher; no normal local launcher starts an API on port 4000.

Do not start a server on port 4001 with `php -S` directly. With no explicit
`CPGH_ENV`, port 4001 remains guarded as test mode and rejects
`giranezahealth`. The normal and test launchers explicitly select their own
runtime and database.

## Production routing requirements

This repository contains a Vite static frontend and a local PHP API. It has no
Vercel, Cloudflare Worker/Pages, Apache rewrite, or other production routing
configuration. Public GET checks redirect `cpgiranezahealth.rw` to
`www.cpgiranezahealth.rw`; the homepage returns 200, but `/login`, `/register`,
and `/api/health` return 404. The responses include Cloudflare and Vercel edge
headers, which confirm the request reaches those edges but do not identify the
deployed source project or a PHP backend origin. Plain PHP files must not be
assumed to execute on a static frontend host.

Before production auth can work, configure the actual origin/edge to:

1. Serve the built `frontend/dist` files and rewrite non-file SPA paths such as
   `/login` and `/register` to `/index.html`.
2. Route `/api/*` to a PHP-capable backend running `backend/router.php`; do not
   send API paths to the SPA fallback. The PHP backend must have network access
   to the existing `giranezahealth` MySQL database.
3. Keep `VITE_API_BASE_URL=/api` when the edge proxies the API on the same
   origin, or set it to the full `/api` base URL of the confirmed PHP backend.
   For a cross-origin API, set `CPGH_ALLOWED_ORIGINS` to the exact frontend
   origin.
4. Apply additive migrations, set the SMTP and persistent
   `CPGH_EMAIL_OUTBOX_KEY` backend environment, and run the CLI email worker.

No production rewrite was added because the backend origin and hosting platform
are not present in this workspace. Verify that `GET /api/health` returns HTTP
200 JSON after the origin/edge configuration is deployed.

## Registration email and verification

Registration creates the pending student account, profile, hashed verification
token, encrypted email-outbox entry, and email claim in one database
transaction. It returns HTTP 202 after the durable queue commit; it does not
wait for SMTP. Repeated registration with the same idempotency key replays the
original request, and the email claim prevents concurrent duplicate accounts.
The account remains unverified and cannot log in until the code is verified.

Apply `migrations/002_auth_email_outbox.sql` and
`migrations/003_auth_sessions_and_login_limits.sql` through `migrate.php`
before using the updated auth routes. Migration 003 additively provisions the
session and login-rate-limit tables used by the API. Set `CPGH_EMAIL_OUTBOX_KEY` to a persistent,
base64-encoded random 32-byte key shared by the API and worker. Keep the key
outside source control and do not rotate it while queued messages remain.
Generate a key with:

```powershell
& 'C:\xampp\php\php.exe' -r "echo base64_encode(random_bytes(32)), PHP_EOL;"
```

Run `backend\email-worker.php` as a separate long-running CLI process with
`CPGH_EMAIL_WORKER_ENABLED=1` and the same database, SMTP, and outbox-key
environment as the API. The worker retries delivery up to five times with
bounded exponential backoff; exhausted jobs remain marked failed and are
logged by outbox ID only. SMTP codes are encrypted at rest and are never
written to logs. The stored `last_error_code` may identify a sanitized SMTP
stage and response number (for example, `smtp_authentication_535`); SMTP reply
text and credentials are not logged. Delivery is at-least-once if SMTP accepts
a message but the worker cannot persist its acknowledgement, so a retry may
deliver the same verification code again.

The worker sends verification and password-reset codes through the existing
PHP TLS-enabled SMTP transport; no Composer mail library is required. Resend
and reset-request endpoints also return after queueing. New password-registered
students remain pending until verification; restricted accounts remain unable
to sign in.
Configure these SMTP and outbox variables in the API and worker environments:

```powershell
$env:CPGH_SMTP_HOST = 'smtp.example.com'
$env:CPGH_SMTP_PORT = '587'
$env:CPGH_SMTP_TLS = 'starttls'
$env:CPGH_SMTP_USER = 'your-provider-smtp-user'
$secureSmtpPassword = Read-Host 'SMTP password or provider app password' -AsSecureString
$env:CPGH_SMTP_PASSWORD = [System.Net.NetworkCredential]::new('', $secureSmtpPassword).Password
$env:CPGH_MAIL_FROM = 'verified-sender@example.com'
$env:CPGH_SMTP_TIMEOUT_SECONDS = '15'
$env:CPGH_EMAIL_OUTBOX_KEY = '<persistent-base64-32-byte-key>'
& '.\backend\start-api.bat'
```

Use port `465` with `CPGH_SMTP_TLS=tls` for implicit TLS. The sender address
must be accepted by your provider. Many providers require an app-specific SMTP
password rather than your account login password. `CPGH_SMTP_TIMEOUT_SECONDS`
sets one deadline for the complete SMTP exchange, including connection, TLS,
commands, and replies. It defaults to 15 seconds and accepts values from 1 to
60. Keep both API and worker running after changing settings, then clear the
password variable and secure string when finished. Do not place SMTP secrets
in frontend variables, source control, or chat. The API will not queue email
unless SMTP and outbox-key configuration are valid.

### Brevo on this Windows development machine

For Brevo, use an SMTP key (not the Brevo account password or an API key) and a
sender address verified in Brevo. Start the normal API with
`backend\start-api-local-4001.ps1`; it prompts for the SMTP key using hidden
input and asks for the SMTP login shown in the Brevo account (press Enter to
keep the existing value `bb39ad001@smtp-brevo.com`). It configures
`smtp-relay.brevo.com`, port 587, STARTTLS, and verified sender
`loveigihozo404@gmail.com`. The key is not written to disk or displayed, and
remains in the launcher and its child processes only while they run.

On first launch, the script creates a random 32-byte outbox encryption key and
stores it in `backend\.brevo-outbox-key.dpapi`, protected by Windows DPAPI for
the current Windows user. The file is ignored by Git. The API and its hidden
email worker inherit the same key and database settings. Keep the file and use
the same Windows account while queued messages exist; do not replace it or
move the project to another account. Keep the launcher window open. Press
Ctrl+C there to stop the API and worker. `start-api-brevo.ps1` is the shared
implementation used by the normal launcher.

## Google sign-in

Google sign-up and sign-in use Google Identity Services and create/link accounts
in the local `health` table. Configure the same Google OAuth Web Client ID in
both the frontend and backend before enabling the Google button:

- Set `VITE_GOOGLE_CLIENT_ID` in `frontend/.env` to the Web Client ID.
- Set `CPGH_GOOGLE_CLIENT_ID` in the backend environment to that same ID.
- In Google Cloud Console, authorize each frontend origin (for example
  `http://localhost:5173` and `http://127.0.0.1:5173`) as a JavaScript origin.

The backend verifies the Google credential and audience before creating a
local session. New Google accounts are created as active students because
Google has verified their email. Existing accounts with the same verified
email are linked without changing their role or account status.

## Administrator access

Existing `health` administrator accounts remain unchanged and can sign in with
their existing email and password. To create an additional local administrator
explicitly, set `CPGH_ADMIN_EMAIL`, `CPGH_ADMIN_NAME`, and a unique,
strong `CPGH_ADMIN_PASSWORD` in the current terminal and run
`C:\xampp\php\php.exe backend\create-admin.php`. The script only runs in CLI
mode, refuses an existing email, and stores a password hash. Do not put these
values in source control or send passwords through chat.

To reset the password for an existing local administrator, open PowerShell in
the project folder and run:

```powershell
$env:CPGH_ADMIN_EMAIL = 'admin@example.com'
$securePassword = Read-Host 'Enter a new unique administrator password (14+ characters)' -AsSecureString
$env:CPGH_ADMIN_PASSWORD = [System.Net.NetworkCredential]::new('', $securePassword).Password
& 'C:\xampp\php\php.exe' 'backend\reset-admin-password.php'
Remove-Item Env:CPGH_ADMIN_PASSWORD
Remove-Variable securePassword
```

The reset script only runs in CLI mode, only updates an existing administrator,
and invalidates that account's active sessions. Choose a new password rather
than reusing one that has been shared or exposed.

Sessions contain only token hashes and expire after seven days by default.
Failed sign-ins are rate-limited.

## Scope

The local API provides password-hash-backed login and student registration,
admin-protected database reads and writes, public read access to published
website data, and safe public form inserts. It adapts the existing `health`
and `student_profiles` tables to the frontend's `profiles` shape. Filesystem
Website images can be uploaded by administrators from the Website Content,
Branding, Courses, News, and Gallery editors. The API accepts JPEG, PNG, WebP,
and GIF images up to 8 MB, verifies their image content, and stores them under
`backend/uploads/images`; the PHP development server serves the resulting
image URLs. Back up this uploads folder along with the database. These local
filesystem uploads are intended for development and do not provide the
redundancy, CDN, or storage isolation needed for a public production service.
Administrators can also upload MP4, WebM, and Ogg videos up to 100 MB from
Website Content → Images & Video. The selected video is published in the public
Gallery and can be opened separately from the editor. The API stores videos in
`backend/uploads/videos`; the included API launcher sets PHP upload limits for
these files. Back up this directory along with the images and database.
Private files are handled by `/api/files` for admission, career, course
material, certificate, gallery, profile-image, and homecare buckets. Configure
`CPGH_PRIVATE_STORAGE` as a writable directory outside the web root; the API
uses opaque disk names and checks role or ownership before allowing access.
Use durable, access-restricted storage for production.
