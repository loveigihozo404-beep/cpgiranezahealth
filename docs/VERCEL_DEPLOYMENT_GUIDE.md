# Vercel deployment preparation

No deployment was performed as part of this work.

## Existing project settings to confirm in Vercel

The repository configuration and checked-in layout support the frontend as Vercel Root Directory:

- Root Directory: `frontend`
- Framework preset: Vite
- Install command: `npm install` (or the project’s existing lockfile-based install)
- Build command: `npm run build`
- Output directory: `dist`
- API functions: `frontend/api/` (includes the catch-all `[...path].ts`)
- SPA behavior: Vercel Vite framework handling; `frontend/vercel.json` keeps the two legacy media rewrites and has no cron. The email worker is scheduled externally with QStash.

Confirm the actual existing Vercel settings before changing any project configuration. The report does not inspect the Vercel dashboard.

## Local checks

From `frontend/` run:

```powershell
npm run typecheck
npm run test:api
npm run build
node db/scripts/verify-schema.mjs
```

The schema verifier is static. It does not prove that PostgreSQL accepts the migration. Never point these checks at production data.

## Environment configuration

Use `frontend/.env.example` as a variable-name checklist. Add values in the Vercel project’s server environment settings for Preview first. Do not put any server-only value in a `VITE_*` variable. `DATABASE_URL` must point to an owner-approved isolated Neon staging database with the reviewed migration applied. The initial migration is still draft/unapplied and has unresolved source-schema discrepancies, so do not configure the production database yet.

| Variable | Scope | Purpose |
|---|---|---|
| `DATABASE_URL` | Server | Neon-compatible PostgreSQL URL; Preview must use isolated staging. |
| `CPGH_PREVIEW_DATABASE_HOST`, `CPGH_PREVIEW_DATABASE_NAME`, `CPGH_PREVIEW_DATABASE_USER` | Preview server only | Exact Neon Preview host, database name containing `preview`, and restricted role prefixed `cpgh_preview_`; must match `DATABASE_URL`. |
| `CPGH_RATE_LIMIT_KEY` | Server | Random secret with at least 32 bytes of entropy for HMAC-based rate-limit identities. |
| `CPGH_SESSION_DAYS` | Server, optional | Session age, 1–30 days; default 7. |
| `CPGH_ALLOWED_ORIGINS` | Server, optional | Exact comma-separated browser origins. |
| `CPGH_GOOGLE_CLIENT_ID` | Server | Expected Google ID-token audience; pair with matching `VITE_GOOGLE_CLIENT_ID`. |
| `CPGH_R2_ACCOUNT_ID`, `CPGH_R2_ACCESS_KEY_ID`, `CPGH_R2_SECRET_ACCESS_KEY`, `CPGH_R2_BUCKET` | Server | R2 S3-compatible access to a private bucket. |
| `CPGH_UPLOAD_SIGNING_KEY` | Server | At least 32 bytes of high-entropy key material protecting upload claims. |
| `CPGH_EMAIL_OUTBOX_KEY` | Server | Canonical 32-byte base64 key shared by auth and outbox worker. Preserve it across deploys. |
| `CPGH_EMAIL_PROVIDER` | Server | `brevo` (optional; only Brevo is implemented). |
| `CPGH_BREVO_API_KEY` | Server | Brevo transactional REST API key; SMTP credentials are not interchangeable. |
| `CPGH_MAIL_FROM`, `CPGH_MAIL_FROM_NAME` | Server | Verified sender identity. |
| `CPGH_EMAIL_WORKER_SECRET` or `CRON_SECRET` | Server | Bearer authorization for the external email worker scheduler. |
| `QSTASH_CURRENT_SIGNING_KEY`, `QSTASH_NEXT_SIGNING_KEY` | Server | Both QStash signing keys; when set, the worker requires a valid signature in addition to Bearer authorization. |
| `VITE_GOOGLE_CLIENT_ID` | Browser | Public Google OAuth Web Client ID only. |
| `VITE_API_BASE_URL` | Browser, optional | Leave empty for same-origin `/api`; set only for a separate local API. |
| `VITE_API_TIMEOUT_MS` | Browser, optional | API request timeout; default 15000 ms. |

## Preview sequence (after database review and owner approval)

1. Verify remaining migration review items in `frontend/db/PHASE1_DATABASE_REPORT.md` using authoritative schema evidence, including the installed session-table variant; test the migration with a PostgreSQL parser and disposable staging database.
2. Provision staging services under the owner’s accounts; use synthetic records only. Configure Preview environment values without copying production data or secrets.
3. Configure R2 CORS for the exact Preview origin. Permit only required `PUT` upload requests and `Content-Type`; keep the bucket private. Add lifecycle expiration for abandoned `cpgh/pending/` objects.
4. Configure an authorized Brevo sender/key and worker secret. Keep email pointed at owner-controlled test addresses during Preview.
5. Create a Vercel Preview deployment only after the owner explicitly approves deployment. Run health, auth, CRUD, direct upload, private access denial, media, and email acceptance checks against Preview.
6. Review logs for secret/personal-data leakage. Confirm QStash delivery and outbox state without exposing verification codes.

## Troubleshooting

- `DATABASE_NOT_CONFIGURED` / `DATABASE_UNAVAILABLE`: Preview `DATABASE_URL` missing, invalid, unreachable, or schema not applied.
- `STORAGE_NOT_CONFIGURED`: one or more server-only R2 settings are missing or invalid.
- Upload PUT fails in browser: verify exact R2 CORS origin/method/header settings and that the signed URL has not expired; the frontend returns a safe error and does not call completion after a failed PUT.
- `EMAIL_UNAVAILABLE`: verify Brevo REST API key, sender, and matching stable outbox key; do not paste credentials into logs or chat.
- `GOOGLE_NOT_CONFIGURED`: configure matching Google Web Client IDs and authorized JS origins.
- API returns 404: confirm Vercel Root Directory remains `frontend` so `frontend/api` is deployed as functions.

## Production cutover checklist

- [ ] Authoritative MariaDB schema and `api_sessions` discrepancy resolved.
- [ ] Migration reviewed and tested on disposable PostgreSQL; all column mappings and data conversion rules approved.
- [ ] Data migration and password-hash compatibility rehearsal approved using a protected backup copy and controlled process (outside this local-only task).
- [ ] Production Neon, R2, Brevo, Google, QStash scheduling, and CORS settings independently reviewed.
- [ ] Preview smoke tests pass with synthetic users and files.
- [ ] Backup, rollback plan, DNS/domain, monitoring, and owner signoff ready.
- [ ] Production deployment separately approved. This task did not deploy or access production.
