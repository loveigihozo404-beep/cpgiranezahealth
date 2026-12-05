import { createCipheriv, createHash, randomBytes, randomInt } from 'node:crypto'
import type { IncomingHttpHeaders } from 'node:http'
import bcrypt from 'bcryptjs'
import { ApiError } from './errors.ts'
import type { Database, QueryRow } from './db.ts'
import type { Environment } from './env.ts'
import { authenticateBearer, parseBearerToken } from './auth.ts'
import { consumeRateLimit } from './rate-limit.ts'
import { hashPassword, verifyPassword } from './passwords.ts'
import { requireJsonObject, validateEmail, validateNewPassword } from './validation.ts'
import { dispatchOutboxBatch, validateEmailDeliveryConfiguration } from './email-worker.ts'

export interface AuthRequest {
  headers: IncomingHttpHeaders | Record<string, string | string[] | undefined>
  body?: unknown
  ip?: string
}

export interface AuthResult {
  status: number
  body: Record<string, unknown>
}

type AccountRow = QueryRow & {
  id: string | number
  email: string
  password_hash?: string
  first_name?: string
  last_name?: string
  role?: string
  status?: string
  email_verified?: number | boolean | string
  is_archived?: number | boolean | string
  email_verified_token_id?: string | number | null
  email_verified_token_hash?: string | null
  email_verified_attempts?: number | string | null
  reset_token_id?: string | number | null
  reset_token_hash?: string | null
  reset_attempts?: number | string | null
}

type GoogleIdentity = {
  sub: string
  email: string
  email_verified: boolean | string
  aud: string
  azp?: string
  iss: string
  exp: number | string
  name?: string
  given_name?: string
  family_name?: string
}

export interface AuthServiceOptions {
  googleFetch?: typeof fetch
  nowSeconds?: () => number
}

export async function verifyGoogleIdentity(
  credential: string,
  clientId: string,
  fetcher: typeof fetch = fetch,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<GoogleIdentity> {
  const url = new URL('https://oauth2.googleapis.com/tokeninfo')
  url.searchParams.set('id_token', credential)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10_000)
  let response: Response
  try {
    response = await fetcher(url, { method: 'GET', redirect: 'error', signal: controller.signal })
  } catch {
    throw new ApiError(503, 'GOOGLE_VERIFICATION_FAILED', 'Google sign-in could not verify your account. Please try again.')
  } finally {
    clearTimeout(timeout)
  }
  if (!response.ok) throw new ApiError(401, 'INVALID_GOOGLE_CREDENTIAL', 'Google did not provide a valid account for this application.')
  let identity: GoogleIdentity
  try {
    identity = await response.json() as GoogleIdentity
  } catch {
    throw new ApiError(503, 'GOOGLE_VERIFICATION_FAILED', 'Google sign-in could not verify your account. Please try again.')
  }
  const expiresAt = Number(identity?.exp)
  const verifiedEmail = identity?.email_verified === true || String(identity?.email_verified).toLowerCase() === 'true'
  const email = typeof identity?.email === 'string' ? identity.email.trim().toLowerCase() : ''
  if (!identity || typeof identity.sub !== 'string' || identity.sub.length < 1 || identity.sub.length > 255
    || identity.aud !== clientId || !['accounts.google.com', 'https://accounts.google.com'].includes(identity.iss)
    || (identity.azp !== undefined && identity.azp !== '' && identity.azp !== clientId)
    || !Number.isSafeInteger(expiresAt) || expiresAt <= nowSeconds || !verifiedEmail
    || email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ApiError(401, 'INVALID_GOOGLE_CREDENTIAL', 'Google did not provide a valid, verified account for this application.')
  }
  return { ...identity, email }
}

async function googleLogin(database: Database, request: AuthRequest, env: Environment, sessionDays: number, options: AuthServiceOptions): Promise<AuthResult> {
  const clientId = env.CPGH_GOOGLE_CLIENT_ID?.trim() ?? ''
  if (!clientId || clientId.length > 512) throw new ApiError(503, 'GOOGLE_NOT_CONFIGURED', 'Google sign-in is not configured.')
  const body = jsonBody(request)
  const intent = body.intent ?? 'signup'
  if (intent !== 'signup' && intent !== 'login') throw new ApiError(422, 'INVALID_AUTH_ACTION', 'Choose a valid Google authentication action.')
  if (typeof body.credential !== 'string' || body.credential.trim() === '' || body.credential.length > 16_384) {
    throw new ApiError(422, 'INVALID_GOOGLE_CREDENTIAL', 'A valid Google credential is required.')
  }
  await consumeRateLimit(database, env, 'google-auth', request.ip || 'unknown', 10, 900)
  const identity = await verifyGoogleIdentity(body.credential.trim(), clientId, options.googleFetch, options.nowSeconds?.())
  const name = (identity.name ?? '').trim().slice(0, 160)
  const parts = name.split(/\s+/, 2)
  const firstName = (identity.given_name?.trim() || parts[0] || 'Google').slice(0, 100)
  const lastName = (identity.family_name?.trim() || parts[1] || 'User').slice(0, 100)
  const fullName = (name || `${firstName} ${lastName}`).slice(0, 160)
  const randomPasswordHash = await bcrypt.hash(randomBytes(32).toString('hex'), 12)
  const token = randomBytes(32).toString('hex')
  const tokenHash = createHash('sha256').update(token, 'utf8').digest('hex')
  const expiresAt = new Date(Date.now() + sessionDays * 86_400_000)
  const expiresAtSql = expiresAt.toISOString().replace('T', ' ').slice(0, 19)
  const rows = await database.query<{ id: string; email: string; role: string; created: boolean }>(
    `WITH mapped AS MATERIALIZED (
       SELECT user_id FROM api_google_accounts WHERE google_sub = $1 LIMIT 1
     ), email_match AS MATERIALIZED (
       SELECT id FROM health WHERE lower(email) = $2 AND NOT EXISTS (SELECT 1 FROM mapped) LIMIT 1
     ), inserted AS (
       INSERT INTO health (first_name,last_name,email,phone,password_hash,role,email_verified,name,status)
       SELECT $3,$4,$2,NULL,$5,'student',1,$6,'active'
        WHERE $7 = 'signup' AND NOT EXISTS (SELECT 1 FROM mapped) AND NOT EXISTS (SELECT 1 FROM email_match)
       ON CONFLICT (lower(email)) DO NOTHING
       RETURNING id
     ), candidate AS MATERIALIZED (
       SELECT user_id AS id, FALSE AS created FROM mapped
       UNION ALL SELECT id, FALSE FROM email_match
       UNION ALL SELECT id, TRUE FROM inserted
     ), activated AS (
       UPDATE health h SET email_verified=1,
         status=CASE WHEN lower(h.role)='student' AND upper(h.status)='PENDING' THEN 'ACTIVE' ELSE h.status END
        FROM candidate c WHERE h.id=c.id AND COALESCE(h.is_archived,0)=0
          AND upper(h.role) IN ('ADMIN','STUDENT')
          AND upper(h.status) IN ('ACTIVE','APPROVED','PENDING')
          AND (upper(h.status)<>'PENDING' OR lower(h.role)='student')
       RETURNING h.id,h.email,upper(h.role) AS role,(SELECT created FROM candidate WHERE id=h.id) AS created
     ), profile AS (
       INSERT INTO student_profiles(user_id) SELECT id FROM activated WHERE created
       ON CONFLICT (user_id) DO NOTHING RETURNING user_id
     ), linked AS (
       INSERT INTO api_google_accounts(google_sub,user_id)
       SELECT $1,id FROM activated WHERE NOT EXISTS (SELECT 1 FROM mapped)
       ON CONFLICT DO NOTHING RETURNING user_id
     ), usable AS MATERIALIZED (
       SELECT a.* FROM activated a
        WHERE EXISTS (SELECT 1 FROM mapped WHERE mapped.user_id=a.id)
           OR EXISTS (SELECT 1 FROM linked WHERE linked.user_id=a.id)
     ), session AS (
       INSERT INTO api_sessions(user_id,token_hash,expires_at)
       SELECT id,$8,$9::timestamp FROM usable RETURNING user_id
     )
     SELECT u.id::text AS id,u.email,u.role,u.created
       FROM usable u JOIN session s ON s.user_id=u.id
      LIMIT 1`,
    [identity.sub, identity.email, firstName, lastName, randomPasswordHash, fullName, intent, tokenHash, expiresAtSql],
  )
  const account = rows[0]
  if (!account) {
    if (intent === 'login') throw new ApiError(404, 'GOOGLE_ACCOUNT_NOT_FOUND', 'No local account uses this Google identity yet. Create an account first.')
    throw new ApiError(403, 'ACCOUNT_RESTRICTED', 'This account is unavailable for Google sign-in.')
  }
  const user = { id: account.id, email: account.email, role: String(account.role).toUpperCase() }
  return { status: 200, body: { token, session: { access_token: token, expires_at: Math.floor(expiresAt.getTime() / 1000), user }, user, created: account.created === true } }
}

const EMAIL_OUTBOX_AAD = 'cpgh-email-outbox-v1'
const CODE_ATTEMPT_LIMIT = 5

function databaseBoolean(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 't' || value === 'true'
}

async function compareEmailCode(code: string, encodedHash: string): Promise<boolean> {
  const compatibleHash = encodedHash.startsWith('$2y$') ? `$2b$${encodedHash.slice(4)}` : encodedHash
  try {
    return await bcrypt.compare(code, compatibleHash)
  } catch {
    return false
  }
}

function jsonBody(request: AuthRequest): Record<string, unknown> {
  return requireJsonObject(request.body)
}

function safeHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function emailRequestIdempotencyHash(headers: AuthRequest['headers']): string {
  const supplied = safeHeader(headers['idempotency-key'])?.trim()
  if (supplied !== undefined && !/^[A-Za-z0-9._:-]{16,128}$/.test(supplied)) {
    throw new ApiError(400, 'INVALID_IDEMPOTENCY_KEY', 'The idempotency key is invalid.')
  }
  const key = supplied ?? randomBytes(32).toString('hex')
  return createHash('sha256').update(key, 'utf8').digest('hex')
}

function requireOutboxKey(env: Environment): Buffer {
  const encoded = env.CPGH_EMAIL_OUTBOX_KEY?.trim() ?? ''
  if (!/^[A-Za-z0-9+/]{43}=$/.test(encoded)) {
    throw new ApiError(503, 'EMAIL_UNAVAILABLE', 'The email queue is not configured.')
  }
  const key = Buffer.from(encoded, 'base64')
  if (key.length !== 32 || key.toString('base64') !== encoded) {
    throw new ApiError(503, 'EMAIL_UNAVAILABLE', 'The email queue is not configured.')
  }
  return key
}

function secureEmailCode(env: Environment): { hash: string; ciphertext: Buffer; nonce: Buffer; tag: Buffer } {
  const key = requireOutboxKey(env)
  const code = String(randomInt(100_000, 1_000_000))
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from(EMAIL_OUTBOX_AAD, 'utf8'))
  const ciphertext = Buffer.concat([cipher.update(code, 'utf8'), cipher.final()])
  return { hash: bcrypt.hashSync(code, 10), ciphertext, nonce, tag: cipher.getAuthTag() }
}

function normalizeOptionalText(value: unknown, label: string, maxLength: number): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') throw new ApiError(422, 'VALIDATION_ERROR', `${label} is invalid.`)
  const normalized = value.trim()
  if (normalized.length > maxLength) throw new ApiError(422, 'VALIDATION_ERROR', `${label} is too long.`)
  return normalized || null
}

function validateRegistration(body: Record<string, unknown>) {
  const firstName = typeof body.first_name === 'string' ? body.first_name.trim() : ''
  const lastName = typeof body.last_name === 'string' ? body.last_name.trim() : ''
  if (!firstName || !lastName || firstName.length > 100 || lastName.length > 100 || `${firstName} ${lastName}`.trim().length > 160) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Enter a valid first and last name.')
  }
  const email = validateEmail(body.email)
  if (email.length > 255) throw new ApiError(422, 'VALIDATION_ERROR', 'Enter a valid email address.')
  const password = validateNewPassword(body.password)
  const phone = normalizeOptionalText(body.phone, 'Phone number', 32)
  if (phone && !/^\+\d{8,15}$/.test(phone)) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Enter a valid international phone number.')
  }
  let age: number | null = null
  if (body.age !== undefined && body.age !== null && body.age !== '') {
    age = typeof body.age === 'number' ? body.age : typeof body.age === 'string' && /^\d{1,3}$/.test(body.age) ? Number(body.age) : NaN
    if (!Number.isInteger(age) || age < 1 || age > 120) throw new ApiError(422, 'VALIDATION_ERROR', 'Enter a valid age between 1 and 120.')
  }
  const rawGender = normalizeOptionalText(body.sex, 'Sex', 10)?.toUpperCase() ?? null
  if (rawGender && !['FEMALE', 'MALE', 'OTHER'].includes(rawGender)) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Choose a valid gender option.')
  }
  const programme = normalizeOptionalText(body.diploma, 'Programme', 180)
  const location = normalizeOptionalText(body.residence, 'Residence', 180)
  const district = normalizeOptionalText(body.address, 'Address', 180)
  const country = normalizeOptionalText(body.country, 'Country', 120)
  const languages = normalizeOptionalText(body.languages, 'Languages', 180)
  const identificationNumber = normalizeOptionalText(body.identification_number, 'Identification number', 120)
  return { firstName, lastName, name: `${firstName} ${lastName}`.trim(), email, password, phone, age, gender: rawGender, programme, location, district, province: country === 'Rwanda' ? 'Rwanda' : null, country, languages, identificationNumber }
}

function emailRequestLookupSql(): string {
  return `SELECT e.purpose, e.status, e.user_id::text AS user_id, lower(h.email) AS email
            FROM api_email_requests r
            JOIN api_email_outbox e ON e.id = r.outbox_id
            JOIN health h ON h.id = e.user_id
           WHERE r.idempotency_key = $1
           LIMIT 1`
}

async function findEmailRequest(database: Database, idempotencyHash: string, email: string, purpose: 'verify' | 'reset') {
  const rows = await database.query<{ purpose: string; status: string; user_id: string; email: string }>(emailRequestLookupSql(), [idempotencyHash])
  const item = rows[0]
  if (!item) return null
  if (item.email !== email || item.purpose !== purpose) {
    throw new ApiError(409, 'IDEMPOTENCY_KEY_REUSED', 'The idempotency key was already used for a different request.')
  }
  return item
}

function queuedEmailResponse(status: string, message = 'Email queued for delivery.'): AuthResult {
  return { status: 202, body: { ok: true, status, message } }
}

async function replayEmailRequest(database: Database, idempotencyHash: string, email: string, purpose: 'verify' | 'reset', generic = false): Promise<AuthResult | null> {
  const item = await findEmailRequest(database, idempotencyHash, email, purpose)
  if (!item) return null
  if (generic) {
    return { status: 202, body: { ok: true, message: 'If the account is eligible, an email request has been recorded.' } }
  }
  if (!generic && item.status === 'failed') {
    throw new ApiError(503, 'EMAIL_DELIVERY_FAILED', 'Email delivery failed. Request a new code or contact support.')
  }
  if (!generic && item.status === 'cancelled') {
    throw new ApiError(409, 'EMAIL_REQUEST_SUPERSEDED', 'This email request was superseded. Request a new code.')
  }
  return queuedEmailResponse(item.status, 'The email request is already queued or has been processed.')
}

const QUEUE_EMAIL_SQL = `WITH request_lock AS MATERIALIZED (
  SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0)) AS acquired
), active_job AS MATERIALIZED (
  SELECT e.id, e.status
    FROM api_email_outbox e CROSS JOIN request_lock
   WHERE e.user_id = $1::numeric AND e.purpose = $2
     AND (e.status = 'queued' OR (e.status = 'processing' AND e.locked_until > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')))
   ORDER BY e.id DESC LIMIT 1
), stale_jobs AS (
  UPDATE api_email_outbox e
     SET status = 'cancelled', locked_until = NULL, lease_token = NULL
   WHERE e.user_id = $1::numeric AND e.purpose = $2 AND e.status = 'processing'
     AND (e.locked_until IS NULL OR e.locked_until <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))
     AND NOT EXISTS (SELECT 1 FROM active_job)
   RETURNING e.id
), token AS (
  INSERT INTO api_email_tokens (user_id, purpose, token_hash, expires_at, attempts)
  SELECT $1::numeric, $2, $3, (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') + INTERVAL '15 minutes', 0
   WHERE NOT EXISTS (SELECT 1 FROM active_job)
  ON CONFLICT (user_id, lower(purpose)) DO UPDATE
    SET token_hash = EXCLUDED.token_hash, expires_at = EXCLUDED.expires_at, attempts = 0, created_at = CURRENT_TIMESTAMP
  RETURNING user_id
), new_job AS (
  INSERT INTO api_email_outbox (user_id, purpose, token_hash, code_ciphertext, code_nonce, code_tag, status, available_at)
  SELECT token.user_id, $2, $3, $4, $5, $6, 'queued', CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
    FROM token CROSS JOIN (SELECT count(*) FROM stale_jobs) AS stale_job_barrier
  RETURNING id, status
), selected_job AS (
  SELECT id, status FROM active_job
  UNION ALL
  SELECT id, status FROM new_job
), request_row AS (
  INSERT INTO api_email_requests (idempotency_key, outbox_id)
  SELECT $7, id FROM selected_job
  RETURNING outbox_id
)
SELECT selected_job.id::text AS id, selected_job.status
  FROM selected_job JOIN request_row ON request_row.outbox_id = selected_job.id
LIMIT 1`

async function queueEmail(database: Database, userId: string, purpose: 'verify' | 'reset', idempotencyHash: string, env: Environment): Promise<{ status: string } | null> {
  const code = secureEmailCode(env)
  const rows = await database.query<{ id: string; status: string }>(QUEUE_EMAIL_SQL, [userId, purpose, code.hash, code.ciphertext, code.nonce, code.tag, idempotencyHash])
  return rows[0] ?? null
}

async function registration(database: Database, request: AuthRequest, env: Environment): Promise<AuthResult> {
  validateEmailDeliveryConfiguration(env)
  const values = validateRegistration(jsonBody(request))
  const idempotencyHash = emailRequestIdempotencyHash(request.headers)
  const replay = await replayEmailRequest(database, idempotencyHash, values.email, 'verify')
  if (replay) {
    const prior = await findEmailRequest(database, idempotencyHash, values.email, 'verify')
    return { status: 202, body: {
      user: { id: prior?.user_id ?? null, email: values.email, role: 'STUDENT' },
      session: null,
      status: prior?.status ?? 'queued',
      message: 'Your account is pending email verification. The verification email is queued for delivery.',
    } }
  }
  await consumeRateLimit(database, env, 'registration', request.ip || 'unknown', 10, 900)
  const emailCode = secureEmailCode(env)
  const passwordHash = await hashPassword(values.password)
  const emailHash = createHash('sha256').update(values.email, 'utf8').digest('hex')
  const sql = `WITH new_user AS (
    INSERT INTO health (first_name, last_name, email, phone, password_hash, role, email_verified, name, status)
    VALUES ($1, $2, $3, $4, $5, 'student', 0, $6, 'pending')
    ON CONFLICT (lower(email)) DO NOTHING
    RETURNING id, email
  ), profile AS (
    INSERT INTO student_profiles (user_id, age, gender, programme, location, district, province, country, languages, identification_number)
    SELECT id, $7, $8, $9, $10, $11, $12, $13, $14, $15 FROM new_user
    RETURNING user_id
  ), token AS (
    INSERT INTO api_email_tokens (user_id, purpose, token_hash, expires_at, attempts)
    SELECT id, 'verify', $16, (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') + INTERVAL '15 minutes', 0 FROM new_user
    RETURNING user_id
  ), outbox AS (
    INSERT INTO api_email_outbox (user_id, purpose, token_hash, code_ciphertext, code_nonce, code_tag, status, available_at)
    SELECT token.user_id, 'verify', $16, $17, $18, $19, 'queued', CURRENT_TIMESTAMP AT TIME ZONE 'UTC' FROM token
    RETURNING id, user_id, status
  ), claim AS (
    INSERT INTO api_registration_claims (email_hash, user_id)
    SELECT $20, id FROM new_user
    RETURNING user_id
  ), request_row AS (
    INSERT INTO api_email_requests (idempotency_key, outbox_id)
    SELECT $21, id FROM outbox
    RETURNING outbox_id
  )
  SELECT new_user.id::text AS id, new_user.email, outbox.status
    FROM new_user
    JOIN profile ON profile.user_id = new_user.id
    JOIN outbox ON outbox.user_id = new_user.id
    JOIN claim ON claim.user_id = new_user.id
    JOIN request_row ON request_row.outbox_id = outbox.id
   LIMIT 1`
  let rows: Array<{ id: string; email: string; status: string }>
  try {
    rows = await database.query<{ id: string; email: string; status: string }>(sql, [
      values.firstName, values.lastName, values.email, values.phone, passwordHash, values.name,
      values.age, values.gender, values.programme, values.location, values.district, values.province,
      values.country, values.languages, values.identificationNumber, emailCode.hash,
      emailCode.ciphertext, emailCode.nonce, emailCode.tag, emailHash, idempotencyHash,
    ])
  } catch (error) {
    if ((error as { code?: unknown })?.code === '23505') {
      const prior = await replayEmailRequest(database, idempotencyHash, values.email, 'verify')
      if (prior) return prior
      throw new ApiError(409, 'EMAIL_EXISTS', 'An account already exists for that email address.')
    }
    throw error
  }
  if (rows[0]) {
    // Production uses the configured transactional provider; attempt the first delivery immediately.
    // The durable outbox remains authoritative and can be retried by the protected worker.
    if (env.CPGH_EMAIL_PROVIDER?.trim()) {
      try { await dispatchOutboxBatch(database, env, fetch, 1) } catch { /* Registration remains committed; queued mail can be retried. */ }
    }
    return { status: 202, body: {
      user: { id: rows[0].id, email: values.email, role: 'STUDENT' },
      session: null,
      status: rows[0].status,
      message: 'Your account is pending email verification. The verification email is queued for delivery.',
    } }
  }
  const prior = await replayEmailRequest(database, idempotencyHash, values.email, 'verify')
  if (prior) {
    const item = await findEmailRequest(database, idempotencyHash, values.email, 'verify')
    return { status: 202, body: { user: { id: item?.user_id ?? null, email: values.email, role: 'STUDENT' }, session: null, status: item?.status ?? 'queued', message: 'Your account is pending email verification. The verification email is queued for delivery.' } }
  }
  const existing = await database.query<{ id: string }>('SELECT id::text AS id FROM health WHERE lower(email) = $1 LIMIT 1', [values.email])
  if (existing[0]) throw new ApiError(409, 'EMAIL_EXISTS', 'An account already exists for that email address.')
  throw new ApiError(503, 'REGISTRATION_UNAVAILABLE', 'Registration could not be queued. Please try again later.')
}

async function login(database: Database, request: AuthRequest, env: Environment, sessionDays: number): Promise<AuthResult> {
  const body = jsonBody(request)
  const email = validateEmail(body.email)
  if (typeof body.password !== 'string' || body.password.length === 0 || Buffer.byteLength(body.password, 'utf8') > 1024) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Enter a valid email address and password.')
  }
  const identity = `${email}|${request.ip || 'unknown'}`
  await consumeRateLimit(database, env, 'login', identity, 10, 900)
  const rows = await database.query<AccountRow>(
    `SELECT id::text AS id, email, password_hash, upper(role) AS role, upper(status) AS status,
            email_verified, is_archived, first_name, last_name
       FROM health WHERE lower(email) = $1 LIMIT 1`,
    [email],
  )
  const account = rows[0]
  const verification = await verifyPassword(body.password, account?.password_hash)
  if (!account || !verification.supported || !verification.valid) {
    throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.')
  }
  if (databaseBoolean(account.is_archived)) throw new ApiError(403, 'ACCOUNT_ARCHIVED', 'This account is archived. Contact the admissions office.')
  if (!databaseBoolean(account.email_verified)) throw new ApiError(403, 'EMAIL_NOT_CONFIRMED', 'Verify your email address before signing in.')
  if (!['ACTIVE', 'APPROVED'].includes(String(account.status).toUpperCase())) {
    throw new ApiError(403, 'ACCOUNT_RESTRICTED', 'Your account is awaiting approval or is restricted.')
  }
  const role = String(account.role).toUpperCase()
  if (!['ADMIN', 'STUDENT'].includes(role)) throw new ApiError(403, 'INVALID_ROLE', 'This account does not have an allowed role.')

  const token = randomBytes(32).toString('hex')
  const tokenHash = createHash('sha256').update(token, 'utf8').digest('hex')
  const expiresAt = new Date(Date.now() + sessionDays * 86_400_000)
  const expiresAtSql = expiresAt.toISOString().replace('T', ' ').slice(0, 19)
  const rehash = verification.needsRehash ? await hashPassword(body.password) : null
  const created = await database.query<{ id: string; email: string; role: string }>(
    `WITH updated AS (
       UPDATE health
          SET last_login_at = CURRENT_TIMESTAMP, password_hash = COALESCE($3, password_hash)
        WHERE id = $1::numeric AND password_hash = $2 AND email_verified = 1
          AND COALESCE(is_archived, 0) = 0 AND upper(status) IN ('ACTIVE', 'APPROVED')
          AND upper(role) IN ('ADMIN', 'STUDENT')
        RETURNING id, email, upper(role) AS role
     ), new_session AS (
       INSERT INTO api_sessions (user_id, token_hash, expires_at)
       SELECT id, $4, $5::timestamp FROM updated
       RETURNING user_id
     )
     SELECT updated.id::text AS id, updated.email, updated.role
       FROM updated JOIN new_session ON new_session.user_id = updated.id
      LIMIT 1`,
    [account.id, account.password_hash, rehash, tokenHash, expiresAtSql],
  )
  if (!created[0]) throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.')
  const user = { id: created[0].id, email: created[0].email, role: created[0].role }
  const expiresAtSeconds = Math.floor(expiresAt.getTime() / 1000)
  return { status: 200, body: { token, session: { access_token: token, expires_at: expiresAtSeconds, user }, user } }
}

async function currentUser(database: Database, request: AuthRequest): Promise<AuthResult> {
  const user = await authenticateBearer(request.headers, database)
  return { status: 200, body: { user: { id: user.id, email: user.email, role: user.role } } }
}

async function logout(database: Database, request: AuthRequest): Promise<AuthResult> {
  const token = parseBearerToken(request.headers)
  if (token) {
    const tokenHash = createHash('sha256').update(token, 'utf8').digest('hex')
    await database.query('DELETE FROM api_sessions WHERE token_hash = $1', [tokenHash])
  }
  return { status: 200, body: { ok: true } }
}

async function updatePassword(database: Database, request: AuthRequest): Promise<AuthResult> {
  const token = parseBearerToken(request.headers)
  const user = await authenticateBearer(request.headers, database)
  const password = validateNewPassword(jsonBody(request).password)
  const passwordHash = await hashPassword(password)
  const tokenHash = createHash('sha256').update(token!, 'utf8').digest('hex')
  const rows = await database.query<{ id: string }>(
    `WITH updated AS (
       UPDATE health h SET password_hash = $2
        WHERE h.id = $1::numeric AND h.email_verified = 1 AND COALESCE(h.is_archived, 0) = 0
          AND upper(h.status) IN ('ACTIVE', 'APPROVED') AND upper(h.role) IN ('ADMIN', 'STUDENT')
          AND EXISTS (SELECT 1 FROM api_sessions s WHERE s.user_id = h.id AND s.token_hash = $3
                       AND s.expires_at > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))
        RETURNING h.id
     ), revoked AS (
       DELETE FROM api_sessions s USING updated u WHERE s.user_id = u.id RETURNING s.token_hash
     )
     SELECT id::text AS id FROM updated LIMIT 1`,
    [user.id, passwordHash, tokenHash],
  )
  if (!rows[0]) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in to continue.')
  return { status: 200, body: { ok: true } }
}

async function findEmailActionAccount(database: Database, email: string, purpose: 'verify' | 'reset'): Promise<AccountRow | null> {
  const rows = await database.query<AccountRow>(
    `SELECT h.id::text AS id, lower(h.email) AS email, h.email_verified, h.is_archived,
            t.id::text AS ${purpose === 'verify' ? 'email_verified_token_id' : 'reset_token_id'},
            t.token_hash AS ${purpose === 'verify' ? 'email_verified_token_hash' : 'reset_token_hash'},
            t.attempts AS ${purpose === 'verify' ? 'email_verified_attempts' : 'reset_attempts'}
       FROM health h
       LEFT JOIN api_email_tokens t ON t.user_id = h.id AND t.purpose = $2
         AND t.expires_at > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AND t.attempts < ${CODE_ATTEMPT_LIMIT}
      WHERE lower(h.email) = $1
      LIMIT 1`,
    [email, purpose],
  )
  return rows[0] ?? null
}

async function incrementCodeAttempt(database: Database, tokenId: string | number | null | undefined): Promise<void> {
  if (!tokenId) return
  await database.query(
    `UPDATE api_email_tokens SET attempts = attempts + 1
      WHERE id = $1::numeric AND attempts < $2
        AND expires_at > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')`,
    [tokenId, CODE_ATTEMPT_LIMIT],
  )
}

async function verifyEmail(database: Database, request: AuthRequest, env: Environment): Promise<AuthResult> {
  const body = jsonBody(request)
  const email = validateEmail(body.email)
  if (typeof body.code !== 'string' || !/^\d{6}$/.test(body.code)) throw new ApiError(422, 'INVALID_CODE', 'Enter the six-digit code.')
  await consumeRateLimit(database, env, 'auth:verify', email, 10, 900)
  const account = await findEmailActionAccount(database, email, 'verify')
  const tokenId = account?.email_verified_token_id
  const tokenHash = account?.email_verified_token_hash
  if (!account || databaseBoolean(account.is_archived) || !tokenId || !tokenHash || !await compareEmailCode(body.code, tokenHash)) {
    await incrementCodeAttempt(database, tokenId)
    throw new ApiError(422, 'INVALID_CODE', 'The code is invalid or expired.')
  }
  const rows = await database.query<{ id: string }>(
    `WITH target AS MATERIALIZED (
       SELECT h.id, t.id AS token_id, t.token_hash
         FROM health h JOIN api_email_tokens t ON t.user_id = h.id
        WHERE h.id = $1::numeric AND lower(h.email) = $2 AND COALESCE(h.is_archived, 0) = 0
          AND t.id = $3::numeric AND t.purpose = 'verify' AND t.token_hash = $4
          AND t.attempts < $5 AND t.expires_at > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
        FOR UPDATE OF h, t
     ), activated AS (
       UPDATE health h SET email_verified = 1,
         status = CASE WHEN lower(h.role) = 'student' AND upper(h.status) = 'PENDING' THEN 'ACTIVE' ELSE h.status END
        FROM target WHERE h.id = target.id RETURNING h.id
     ), consumed AS (
       DELETE FROM api_email_tokens t USING target WHERE t.id = target.token_id RETURNING t.id
     ), cancelled AS (
       UPDATE api_email_outbox e SET status = 'cancelled', locked_until = NULL, lease_token = NULL
        FROM target WHERE e.user_id = target.id AND e.purpose = 'verify' AND e.token_hash = target.token_hash
          AND e.status IN ('queued', 'processing') RETURNING e.id
     )
     SELECT id::text AS id FROM activated LIMIT 1`,
    [account.id, email, tokenId, tokenHash, CODE_ATTEMPT_LIMIT],
  )
  if (!rows[0]) throw new ApiError(422, 'INVALID_CODE', 'The code is invalid or expired.')
  return { status: 200, body: { ok: true } }
}

async function requestEmailAction(database: Database, request: AuthRequest, env: Environment, purpose: 'verify' | 'reset'): Promise<AuthResult> {
  validateEmailDeliveryConfiguration(env)
  const email = validateEmail(jsonBody(request).email)
  requireOutboxKey(env)
  const idempotencyHash = emailRequestIdempotencyHash(request.headers)
  const replay = await replayEmailRequest(database, idempotencyHash, email, purpose, true)
  if (replay) return replay
  await consumeRateLimit(database, env, purpose === 'reset' ? 'auth:reset-request' : 'auth:resend', email, 10, 900)
  const rows = await database.query<AccountRow>(
    `SELECT id::text AS id, lower(email) AS email, email_verified, is_archived
       FROM health WHERE lower(email) = $1 LIMIT 1`,
    [email],
  )
  const account = rows[0]
  const eligible = account && !databaseBoolean(account.is_archived) && (purpose === 'reset' || !databaseBoolean(account.email_verified))
  if (eligible) {
    if (purpose === 'verify') {
      const recent = await database.query<{ retry_after: number | string }>(
        `SELECT GREATEST(1, 60 - FLOOR(EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - created_at))))::int AS retry_after
           FROM api_email_tokens WHERE user_id = $1::numeric AND purpose = 'verify'
             AND created_at > CURRENT_TIMESTAMP - INTERVAL '60 seconds' LIMIT 1`,
        [account.id],
      )
      if (recent[0]) {
        throw new ApiError(429, 'RESEND_COOLDOWN', 'Please wait before requesting another verification email.', Number(recent[0].retry_after))
      }
    }
    let queued: { status: string } | null
    try {
      queued = await queueEmail(database, String(account.id), purpose, idempotencyHash, env)
    } catch (error) {
      if ((error as { code?: unknown })?.code === '23505') {
        const duplicate = await replayEmailRequest(database, idempotencyHash, email, purpose, true)
        if (duplicate) return duplicate
        throw new ApiError(409, 'IDEMPOTENCY_KEY_REUSED', 'The idempotency key was already used for a different request.')
      }
      throw error
    }
    if (!queued) {
      const duplicate = await replayEmailRequest(database, idempotencyHash, email, purpose, true)
      if (duplicate) return duplicate
      throw new ApiError(503, 'EMAIL_UNAVAILABLE', 'The email request could not be queued. Please try again later.')
    }
    if (env.CPGH_EMAIL_PROVIDER?.trim()) {
      try { await dispatchOutboxBatch(database, env, fetch, 1) } catch { /* Keep the durable request queued for retry. */ }
    }
  }
  return { status: 202, body: { ok: true, message: 'If the account is eligible, an email request has been recorded.' } }
}

async function resetPassword(database: Database, request: AuthRequest, env: Environment): Promise<AuthResult> {
  const body = jsonBody(request)
  const email = validateEmail(body.email)
  if (typeof body.code !== 'string' || !/^\d{6}$/.test(body.code)) throw new ApiError(422, 'INVALID_CODE', 'Enter the six-digit code.')
  const password = validateNewPassword(body.password)
  await consumeRateLimit(database, env, 'auth:reset', email, 10, 900)
  const account = await findEmailActionAccount(database, email, 'reset')
  const tokenId = account?.reset_token_id
  const tokenHash = account?.reset_token_hash
  if (!account || databaseBoolean(account.is_archived) || !tokenId || !tokenHash || !await compareEmailCode(body.code, tokenHash)) {
    await incrementCodeAttempt(database, tokenId)
    throw new ApiError(422, 'INVALID_CODE', 'The code is invalid or expired.')
  }
  const newHash = await hashPassword(password)
  const rows = await database.query<{ id: string }>(
    `WITH target AS MATERIALIZED (
       SELECT h.id, t.id AS token_id, t.token_hash
         FROM health h JOIN api_email_tokens t ON t.user_id = h.id
        WHERE h.id = $1::numeric AND lower(h.email) = $2 AND COALESCE(h.is_archived, 0) = 0
          AND t.id = $3::numeric AND t.purpose = 'reset' AND t.token_hash = $4
          AND t.attempts < $5 AND t.expires_at > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
        FOR UPDATE OF h, t
     ), updated AS (
       UPDATE health h SET password_hash = $6 FROM target WHERE h.id = target.id RETURNING h.id
     ), revoked AS (
       DELETE FROM api_sessions s USING updated u WHERE s.user_id = u.id RETURNING s.token_hash
     ), consumed AS (
       DELETE FROM api_email_tokens t USING target WHERE t.id = target.token_id RETURNING t.id
     ), cancelled AS (
       UPDATE api_email_outbox e SET status = 'cancelled', locked_until = NULL, lease_token = NULL
        FROM target WHERE e.user_id = target.id AND e.purpose = 'reset' AND e.token_hash = target.token_hash
          AND e.status IN ('queued', 'processing') RETURNING e.id
     )
     SELECT id::text AS id FROM updated LIMIT 1`,
    [account.id, email, tokenId, tokenHash, CODE_ATTEMPT_LIMIT, newHash],
  )
  if (!rows[0]) throw new ApiError(422, 'INVALID_CODE', 'The code is invalid or expired.')
  return { status: 200, body: { ok: true } }
}

export async function handleAuthRoute(
  route: string,
  request: AuthRequest,
  database: Database,
  env: Environment,
  sessionDays: number,
  options: AuthServiceOptions = {},
): Promise<AuthResult> {
  switch (route) {
    case 'register': return registration(database, request, env)
    case 'login': return login(database, request, env, sessionDays)
    case 'google': return googleLogin(database, request, env, sessionDays, options)
    case 'me': return currentUser(database, request)
    case 'logout': return logout(database, request)
    case 'update-password': return updatePassword(database, request)
    case 'verify-email': return verifyEmail(database, request, env)
    case 'resend-verification': return requestEmailAction(database, request, env, 'verify')
    case 'request-password-reset': return requestEmailAction(database, request, env, 'reset')
    case 'reset-password': return resetPassword(database, request, env)
    default: throw new ApiError(501, 'NOT_IMPLEMENTED', 'This authentication route is not implemented.')
  }
}
