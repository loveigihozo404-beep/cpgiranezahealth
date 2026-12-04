# QStash email worker scheduling

This runbook configures an external scheduler for the existing POST /api/cron/email route. The route and outbox implementation remain in frontend/api/_lib/email-worker.ts; Vercel Cron is intentionally absent from frontend/vercel.json because Vercel Hobby permits no more than one scheduled invocation per day. Do not use this runbook to change Production until a separately approved cutover.

## Environment and callback isolation

Create separate QStash schedules for Preview and Production. Each schedule targets that environment's HTTPS deployment URL plus /api/cron/email; never point Preview at Production or at a local database URL.

For each Vercel environment, configure:

- CPGH_EMAIL_WORKER_SECRET (or CRON_SECRET): unique Bearer secret for that environment, at least 32 bytes. Configure the schedule's Authorization header as Bearer <that environment's secret>.
- QSTASH_CURRENT_SIGNING_KEY and QSTASH_NEXT_SIGNING_KEY: both signing keys from QStash. The worker validates Upstash-Signature and fails closed if only one key is configured.
- The worker's existing mail configuration: environment-specific CPGH_EMAIL_OUTBOX_KEY, CPGH_BREVO_API_KEY, CPGH_MAIL_FROM, and CPGH_EMAIL_PROVIDER=brevo. Preview must use approved test sender/recipient settings and its own outbox key. Do not copy Production values into Preview.

Keep the QStash management token in the QStash console or a protected operator secret store; it is not required by the API runtime. Do not put it in Vite variables, source control, logs, or this document. QStash signs each request. The callback URL configured in QStash must exactly match the HTTPS URL seen by the function because signature verification binds the request to its destination and body. Use the final canonical Vercel URL, without redirects or query strings.

## Schedule and capacity

Use one-minute scheduling (* * * * *) when prompt verification/reset email is required. The worker claims at most five outbox jobs per invocation. A one-minute schedule creates 1,440 scheduled deliveries per day per active environment, before retries. QStash lists 1,000 messages/day on Free; retries consume additional messages. Therefore one-minute Production cadence exceeds the listed Free allowance. Use QStash usage-based billing for that cadence, or choose two-minute cadence (*/2 * * * *) if the owner accepts slower delivery; that creates 720 scheduled deliveries/day per active environment before retries. Do not keep Preview and Production schedules active together on Free without accounting for combined usage. Check current QStash pricing and usage before enabling any schedule.

Daily Vercel Hobby scheduling is not a suitable substitute: queued verification/reset emails could wait nearly a day, and database retry delays would also be deferred. The worker refreshes token expiry when sending, but that does not make a long delivery wait acceptable for registration or password reset.

## Delivery and duplicate behavior

The API stores email work in PostgreSQL before delivery. Auth request idempotency keys prevent duplicate queue records for replays. The worker claims rows with FOR UPDATE SKIP LOCKED, a 120-second lease, and a lease token, so overlapping scheduler invocations do not normally claim the same row concurrently. Worker-level provider retries use a bounded exponential delay and the row's maximum-attempt count. QStash retries failed HTTP deliveries; PostgreSQL remains the source of truth for individual email retry state.

Delivery is at least once, not exactly once. If Brevo accepts a message but the worker cannot persist its sent status before failing, lease recovery may resend it. Monitor this ambiguity; HTTP acceptance alone is not proof of mailbox delivery.

## Safe setup and test sequence

1. Keep the currently active Production email scheduler unchanged until the replacement callback has been verified against the intended Production API and database. The repository cannot prove the deployed Production handler or schedule; inspect the Production deployment and logs first.
2. Deploy Preview only after the Preview code is approved. Provision an empty, isolated Preview Neon database and apply the reviewed schema only after confirming its database and role identity.
3. Configure Preview-only database, mail, Bearer, and QStash signing variables. Set the exact Preview origin in CPGH_ALLOWED_ORIGINS.
4. Create a Preview QStash schedule with the Preview HTTPS callback and Preview Bearer header. Use an approved synthetic mailbox. Verify success, rejection of missing/invalid Bearer auth, rejection of missing/invalid/expired signatures, outbox status, provider delivery, and safe logs. Never call the Production callback for testing.
5. Disable/delete the Preview schedule after its test window. Record the Preview URL, deployment ID, schedule state, test result, and outbox counts without secrets, email codes, or personal data.
6. Production replacement requires separate approval. Verify the live Production handler and existing schedule, provision Production-only secrets, and establish successful QStash callbacks while the existing scheduler remains active. Confirm QStash delivery and monitor queue state before removing any old Vercel Cron configuration in an approved Production release. If the current Production endpoint is not the compatible worker, stop: uninterrupted replacement has not been established.

## Monitoring and rollback

Monitor QStash schedule state, delivery history, retries, failed/dead-letter deliveries, and daily message usage. In Vercel, monitor function status/duration and safe error codes. In PostgreSQL, monitor queued/processing/failed counts and the age of the oldest due queued row. Never log codes, authorization headers, connection strings, or message bodies. Investigate queue growth or repeated provider errors before increasing cadence.

Rollback by disabling the relevant QStash schedule and restoring the prior scheduler only after confirming it is active and compatible with the current Vercel plan. Keep queued and failed outbox rows. Overlapping invocations are guarded by row locks and leases, but delivery remains at least once.
