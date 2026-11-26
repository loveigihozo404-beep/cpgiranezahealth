# Storage and email setup

## Cloudflare R2

The backend signs short-lived S3-compatible URLs; browser uploads go directly to the signed HTTPS URL. Private objects are not made public. Configure these server-only Vercel variables: `CPGH_R2_ACCOUNT_ID`, `CPGH_R2_ACCESS_KEY_ID`, `CPGH_R2_SECRET_ACCESS_KEY`, `CPGH_R2_BUCKET`, and a high-entropy `CPGH_UPLOAD_SIGNING_KEY` (at least 32 bytes). Never use a browser `VITE_*` prefix for them.

Configure bucket CORS for exact authorized site origins. Permit the signed `PUT` and required `Content-Type` header. Media downloads use signed redirects and support byte range requests through R2. Configure lifecycle cleanup for abandoned objects under `cpgh/pending/`; periodically reconcile storage objects against `private_files` metadata. No R2 account, bucket, lifecycle policy, or CORS policy was created or changed.

## Brevo email

The worker uses the Brevo transactional **REST API**. Configure `CPGH_BREVO_API_KEY`, `CPGH_MAIL_FROM`, optional `CPGH_MAIL_FROM_NAME`, and `CPGH_EMAIL_PROVIDER=brevo`. SMTP login/password values are not used by this integration.

`CPGH_EMAIL_OUTBOX_KEY` must be a stable canonical base64 encoding of exactly 32 random bytes. The registration API and email worker must receive the same key on all deployments; replacing it makes already-encrypted queued messages unreadable. The `/api/cron/email` route always requires a Bearer secret (`CRON_SECRET` or `CPGH_EMAIL_WORKER_SECRET`) and processes at most five items per call. No Vercel cron is configured because Hobby permits only daily schedules, which is too slow for verification and reset mail. Use the separate QStash schedule described in `QSTASH_EMAIL_SCHEDULING_RUNBOOK.md`; set both `QSTASH_CURRENT_SIGNING_KEY` and `QSTASH_NEXT_SIGNING_KEY` so signed requests are required.

Provider HTTP acceptance is not proof of mailbox delivery. Validate a controlled test address, QStash worker execution, final outbox `sent` status, and provider delivery events in an approved Preview environment. This work made no real Brevo request.
