import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import type { IncomingHttpHeaders } from 'node:http'
import { ApiError } from './errors.ts'
import type { Database, QueryRow } from './db.ts'
import type { Environment } from './env.ts'
import { authenticateBearer } from './auth.ts'
import { consumeRateLimit } from './rate-limit.ts'
import { requireJsonObject } from './validation.ts'

type RequestLike = {
  method?: string
  url?: string
  headers: IncomingHttpHeaders | Record<string, string | string[] | undefined>
  body?: unknown
  rawBody?: Buffer | string
  ip?: string
}
type Result = { status: number; body: Record<string, unknown> }

function header(request: RequestLike, name: string): string | undefined {
  const value = request.headers[name.toLowerCase() as keyof typeof request.headers]
  return Array.isArray(value) ? value[0] : typeof value === 'string' ? value : undefined
}

function getPaidSecret(env: Environment): string {
  const key = env.GETPAID_SECRET_KEY?.trim() ?? ''
  if (!key) throw new ApiError(503, 'PAYMENTS_NOT_CONFIGURED', 'Mobile money payments are not configured yet.')
  if (env.VERCEL_ENV === 'preview' && !key.startsWith('sk_test_')) {
    throw new ApiError(503, 'PAYMENT_ENVIRONMENT_MISMATCH', 'Preview payments must use a GetPaid test key.')
  }
  if (env.VERCEL_ENV === 'production' && !key.startsWith('sk_live_')) {
    throw new ApiError(503, 'PAYMENT_ENVIRONMENT_MISMATCH', 'Production payments require a verified GetPaid live key.')
  }
  if (!key.startsWith('sk_test_') && !key.startsWith('sk_live_')) {
    throw new ApiError(503, 'PAYMENTS_NOT_CONFIGURED', 'The GetPaid API key format is invalid.')
  }
  return key
}

export function normalizeRwandaPhone(value: unknown): { phone: string; method: 'MTN_MOMO' | 'AIRTEL_MONEY' } {
  if (typeof value !== 'string') throw new ApiError(422, 'INVALID_PHONE', 'Enter an MTN or Airtel Rwanda phone number.')
  let digits = value.replace(/[\s()-]/g, '')
  if (digits.startsWith('+')) digits = digits.slice(1)
  if (digits.startsWith('0')) digits = '25' + digits
  if (!/^2507\d{8}$/.test(digits)) throw new ApiError(422, 'INVALID_PHONE', 'Use a Rwanda mobile number, for example 078XXXXXXX or 072XXXXXXX.')
  const subscriber = digits.slice(3)
  const prefix = `0${subscriber.slice(0, 2)}`
  if (prefix === '078' || prefix === '079') return { phone: '+' + digits, method: 'MTN_MOMO' }
  if (prefix === '072' || prefix === '073') return { phone: '+' + digits, method: 'AIRTEL_MONEY' }
  throw new ApiError(422, 'UNSUPPORTED_NETWORK', 'This phone number is not an MTN or Airtel Rwanda number.')
}

function safePaymentResult(row: QueryRow): Record<string, unknown> {
  const payload = row.provider_payload && typeof row.provider_payload === 'object'
    ? row.provider_payload as Record<string, unknown>
    : {}
  return {
    paymentId: String(row.id),
    status: String(row.status),
    amount: Number(row.amount),
    currency: String(row.currency ?? 'RWF'),
    reference: row.checkout_reference ?? null,
    failureReason: typeof payload.failureReason === 'string' ? payload.failureReason : null,
  }
}

export async function handlePaymentCreate(
  request: RequestLike,
  database: Database,
  env: Environment,
  fetcher: typeof fetch = fetch,
): Promise<Result> {
  const authorization = header(request, 'authorization')
  const user = await authenticateBearer({ authorization }, database)
  if (user.role !== 'STUDENT') throw new ApiError(403, 'FORBIDDEN', 'Only students can pay for a course.')

  const body = requireJsonObject(request.body)
  const enrollmentId = typeof body.enrollment_id === 'string' || typeof body.enrollment_id === 'number' ? String(body.enrollment_id) : ''
  if (!/^\d{1,20}$/.test(enrollmentId)) throw new ApiError(422, 'INVALID_ENROLLMENT', 'Choose a valid course enrollment.')
  const payer = normalizeRwandaPhone(body.phone)
  const idempotencyHeader = header(request, 'idempotency-key')
  const idempotencyKey = idempotencyHeader?.trim() || randomUUID()
  if (!/^[A-Za-z0-9:_-]{8,128}$/.test(idempotencyKey)) throw new ApiError(422, 'INVALID_IDEMPOTENCY_KEY', 'The payment request key is invalid.')

  await consumeRateLimit(database, env, 'getpaid-create', user.id, 8, 3600)

  const enrollmentRows = await database.query<QueryRow & {
    id: string; course_id: string; student_id: string; status: string; title: string; price: string; is_published: unknown
  }>(
    `SELECT e.id::text AS id,e.course_id::text AS course_id,e.student_id::text AS student_id,
       e.status,c.title,c.price::text AS price,c.is_published
     FROM enrollments e INNER JOIN courses c ON c.id=e.course_id
     WHERE e.id=$1::numeric AND e.student_id=$2::numeric LIMIT 1`,
    [enrollmentId, user.id],
  )
  const enrollment = enrollmentRows[0]
  if (!enrollment || ![true, 1, '1', 't'].includes(enrollment.is_published as never)) {
    throw new ApiError(404, 'ENROLLMENT_NOT_FOUND', 'This course enrollment is unavailable.')
  }
  const enrollmentStatus = String(enrollment.status).toUpperCase()
  if (enrollmentStatus === 'WAITLISTED') {
    throw new ApiError(409, 'COURSE_WAITLISTED', 'This course is currently full. Wait until a place is confirmed before paying.')
  }
  if (!['PENDING', 'APPROVED'].includes(enrollmentStatus)) {
    throw new ApiError(409, 'ENROLLMENT_CLOSED', 'This enrollment is no longer available for payment.')
  }
  const amount = Number(enrollment.price)
  if (!Number.isSafeInteger(amount) || amount < 100 || amount > 10_000_000) {
    throw new ApiError(422, 'COURSE_NOT_PAYABLE', 'The course price must be between 100 and 10,000,000 RWF for GetPaid mobile money.')
  }
  const secret = getPaidSecret(env)

  const prior = await database.query<QueryRow & { id: string; status: string; amount: string; currency: string; provider_reference: string | null; checkout_reference: string | null }>(
    `SELECT id::text AS id,status,amount::text AS amount,currency,provider_reference,checkout_reference
     FROM course_payments WHERE enrollment_id=$1::numeric AND student_id=$2::numeric
       AND status IN ('SUCCESS','PROCESSING','PENDING')
     ORDER BY created_at DESC LIMIT 1`,
    [enrollmentId, user.id],
  )
  if (prior[0]) {
    if (prior[0].status === 'SUCCESS') return { status: 200, body: { data: safePaymentResult(prior[0]), alreadyPaid: true } }
    if (prior[0].provider_reference) return { status: 200, body: { data: safePaymentResult(prior[0]), reusedPendingPayment: true } }
    throw new ApiError(409, 'PAYMENT_REQUEST_IN_PROGRESS', 'A payment request for this enrollment is still being prepared. Please wait before retrying.')
  }

  const existingKey = await database.query<QueryRow & { id: string; status: string; amount: string; currency: string; provider_reference: string | null; checkout_reference: string | null }>(
    `SELECT id::text AS id,status,amount::text AS amount,currency,provider_reference,checkout_reference
     FROM course_payments WHERE idempotency_key=$1 LIMIT 1`,
    [idempotencyKey],
  )
  if (existingKey[0]) {
    if (existingKey[0].provider_reference) return { status: 200, body: { data: safePaymentResult(existingKey[0]), reusedPendingPayment: true } }
    throw new ApiError(409, 'PAYMENT_REQUEST_IN_PROGRESS', 'This payment request is already being processed. Please wait before retrying.')
  }

  let paymentRows: Array<QueryRow & { id: string }> = []
  try {
    paymentRows = await database.query<QueryRow & { id: string }>(
      `INSERT INTO course_payments
         (enrollment_id,student_id,course_id,provider,payment_method,amount,currency,status,idempotency_key,expires_at)
       VALUES ($1::numeric,$2::numeric,$3::numeric,'GETPAID',$4,$5::numeric,'RWF','PENDING',$6,now()+interval '10 minutes')
       RETURNING id::text AS id`,
      [enrollmentId, user.id, enrollment.course_id, payer.method, amount, idempotencyKey],
    )
  } catch (error) {
    if ((error as { code?: string })?.code === '23505') {
      const active = await database.query<QueryRow & { id: string; status: string; amount: string; currency: string; provider_reference: string | null; checkout_reference: string | null }>(
        `SELECT id::text AS id,status,amount::text AS amount,currency,provider_reference,checkout_reference
         FROM course_payments WHERE enrollment_id=$1::numeric AND student_id=$2::numeric
           AND status IN ('SUCCESS','PROCESSING','PENDING')
         ORDER BY created_at DESC LIMIT 1`,
        [enrollmentId, user.id],
      )
      if (active[0]?.status === 'SUCCESS') return { status: 200, body: { data: safePaymentResult(active[0]), alreadyPaid: true } }
      if (active[0]?.provider_reference) return { status: 200, body: { data: safePaymentResult(active[0]), reusedPendingPayment: true } }
      if (active[0]) throw new ApiError(409, 'PAYMENT_REQUEST_IN_PROGRESS', 'A payment request for this enrollment is still being prepared. Please wait before retrying.')
    }
    throw error
  }
  const paymentId = paymentRows[0]?.id
  if (!paymentId) throw new ApiError(503, 'PAYMENT_RECORD_FAILED', 'The payment request could not be saved.')

  let providerResponse: Response
  try {
    providerResponse = await fetcher('https://api.getpaid.rw/api/v1/payments', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secret}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        amount,
        phone: payer.phone,
        description: `CarePath course: ${enrollment.title}`,
        metadata: {
          coursePaymentId: paymentId,
          enrollmentId,
          studentId: user.id,
          courseId: enrollment.course_id,
        },
      }),
      signal: AbortSignal.timeout(12_000),
    })
  } catch {
    await database.query(`UPDATE course_payments SET status='FAILED',updated_at=now() WHERE id=$1::uuid AND status='PENDING'`, [paymentId])
    throw new ApiError(502, 'PAYMENT_PROVIDER_UNAVAILABLE', 'GetPaid could not be reached. Please try again.')
  }

  let providerPayload: Record<string, unknown>
  try {
    providerPayload = await providerResponse.json() as Record<string, unknown>
  } catch {
    providerPayload = {}
  }
  const providerId = typeof providerPayload.id === 'string' ? providerPayload.id : ''
  const providerReference = typeof providerPayload.reference === 'string' ? providerPayload.reference : null
  const providerAmount = Number(providerPayload.amount)
  if (!providerResponse.ok || !providerId || providerAmount !== amount) {
    await database.query(
      `UPDATE course_payments SET status='FAILED',provider_payload=$2::jsonb,updated_at=now() WHERE id=$1::uuid AND status='PENDING'`,
      [paymentId, JSON.stringify({ httpStatus: providerResponse.status, error: providerPayload.error ?? providerPayload.message ?? 'Provider rejected the payment request.' })],
    )
    throw new ApiError(502, 'PAYMENT_PROVIDER_REJECTED', 'GetPaid could not start this payment. Check the phone number and try again.')
  }

  const providerStatus = typeof providerPayload.status === 'string' ? providerPayload.status.toLowerCase() : 'pending'
  if (!['pending', 'succeeded', 'failed'].includes(providerStatus)) {
    throw new ApiError(502, 'PAYMENT_PROVIDER_STATUS_INVALID', 'GetPaid returned an unsupported payment status.')
  }
  const initialStatus = providerStatus === 'succeeded' ? 'SUCCESS' : providerStatus === 'failed' ? 'FAILED' : 'PROCESSING'
  const failureReason = typeof providerPayload.failureReason === 'string' ? providerPayload.failureReason.slice(0, 240) : null
  const initialSummary = {
    id: providerId,
    reference: providerReference,
    status: providerStatus,
    method: providerPayload.method,
    amount: providerAmount,
    currency: typeof providerPayload.currency === 'string' ? providerPayload.currency : 'RWF',
    failureReason,
  }
  const saved = await database.query<QueryRow & { id: string; status: string; amount: string; currency: string; checkout_reference: string | null; provider_payload: unknown }>(
    `UPDATE course_payments
       SET provider_reference=COALESCE(provider_reference,$2),
           checkout_reference=COALESCE(checkout_reference,$3),
           provider_payload=CASE WHEN status IN ('SUCCESS','FAILED','CANCELLED','REFUNDED','EXPIRED') THEN provider_payload ELSE $4::jsonb END,
           status=CASE WHEN status IN ('SUCCESS','FAILED','CANCELLED','REFUNDED','EXPIRED') THEN status ELSE $5 END,
           verified_at=CASE WHEN status IN ('SUCCESS','FAILED','CANCELLED','REFUNDED','EXPIRED') THEN verified_at WHEN $5='SUCCESS' THEN now() ELSE NULL END,
           updated_at=now()
     WHERE id=$1::uuid
     RETURNING id::text AS id,status,amount::text AS amount,currency,checkout_reference,provider_payload`,
    [paymentId, providerId, providerReference, JSON.stringify(initialSummary), initialStatus],
  )
  if (!saved[0]) throw new ApiError(503, 'PAYMENT_RECORD_FAILED', 'The payment was started but its reference could not be saved.')
  if (saved[0].status === 'SUCCESS') {
    await database.query(`UPDATE enrollments SET status='APPROVED',updated_at=now() WHERE id=$1::numeric AND status='PENDING'`, [enrollmentId])
  }
  return {
    status: 201,
    body: {
      data: safePaymentResult(saved[0]),
      message: saved[0].status === 'SUCCESS'
        ? 'Payment confirmed. Your enrollment is approved.'
        : saved[0].status === 'FAILED'
          ? failureReason || 'GetPaid declined this payment. Please try again.'
          : 'Payment request created. In test mode, approve or reject it from the GetPaid dashboard simulator; no real phone prompt is sent.',
      network: payer.method,
    },
  }
}

export async function handlePaymentStatus(
  request: RequestLike,
  database: Database,
  env: Environment,
  fetcher: typeof fetch = fetch,
): Promise<Result> {
  const authorization = header(request, 'authorization')
  const user = await authenticateBearer({ authorization }, database)
  const url = new URL(request.url ?? '/', 'https://carepath.invalid')
  const paymentId = url.searchParams.get('id') ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(paymentId)) throw new ApiError(422, 'INVALID_PAYMENT', 'A valid payment ID is required.')
  const rows = await database.query<QueryRow & {
    id: string; status: string; amount: string; currency: string; checkout_reference: string | null;
    provider_reference: string | null; payment_method: string; provider_payload: unknown; enrollment_id: string
  }>(
    `SELECT id::text AS id,status,amount::text AS amount,currency,checkout_reference,
       provider_reference,payment_method,provider_payload,enrollment_id::text AS enrollment_id
     FROM course_payments WHERE id=$1::uuid AND student_id=$2::numeric LIMIT 1`,
    [paymentId, user.id],
  )
  const row = rows[0]
  if (!row) throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'This payment could not be found.')

  if (row.status === 'PROCESSING' && row.provider_reference) {
    const secret = getPaidSecret(env)
    let providerResponse: Response
    try {
      providerResponse = await fetcher(`https://api.getpaid.rw/api/v1/payments/${encodeURIComponent(row.provider_reference)}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${secret}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(10000),
      })
    } catch {
      return { status: 200, body: { data: safePaymentResult(row), providerCheck: 'temporarily_unavailable' } }
    }
    const provider = await providerResponse.json().catch(() => ({})) as Record<string, unknown>
    if (providerResponse.ok) {
      const providerId = typeof provider.id === 'string' ? provider.id : ''
      const amount = Number(provider.amount)
      const currency = typeof provider.currency === 'string' ? provider.currency.toUpperCase() : 'RWF'
      const method = typeof provider.method === 'string' ? provider.method.toLowerCase() : ''
      const metadata = provider.metadata && typeof provider.metadata === 'object' ? provider.metadata as Record<string, unknown> : {}
      const providerStatus = typeof provider.status === 'string' ? provider.status.toLowerCase() : ''
      const expectedMethod = row.payment_method === 'MTN_MOMO' ? ['mtn', 'mtn_momo'] : ['airtel', 'airtel_money']
      if (
        providerId === row.provider_reference
        && amount === Number(row.amount)
        && currency === 'RWF'
        && (!method || expectedMethod.includes(method))
        && (!metadata.coursePaymentId || metadata.coursePaymentId === paymentId)
        && ['pending', 'succeeded', 'failed'].includes(providerStatus)
      ) {
        const nextStatus = providerStatus === 'succeeded' ? 'SUCCESS' : providerStatus === 'failed' ? 'FAILED' : 'PROCESSING'
        const failureReason = typeof provider.failureReason === 'string' ? provider.failureReason.slice(0, 240) : null
        const summary = {
          id: providerId,
          reference: typeof provider.reference === 'string' ? provider.reference : row.checkout_reference,
          status: providerStatus,
          amount,
          currency,
          method: method || null,
          failureReason,
          settledAt: typeof provider.settledAt === 'string' ? provider.settledAt : null,
        }
        const updated = await database.query<QueryRow>(
          `UPDATE course_payments
             SET status=$2,provider_payload=$3::jsonb,
                 checkout_reference=COALESCE($4,checkout_reference),
                 verified_at=CASE WHEN $2='SUCCESS' THEN COALESCE(verified_at,now()) ELSE NULL END,
                 updated_at=now()
           WHERE id=$1::uuid AND status IN ('PENDING','PROCESSING')
           RETURNING id::text AS id,status,amount::text AS amount,currency,checkout_reference,provider_payload`,
          [paymentId, nextStatus, JSON.stringify(summary), summary.reference],
        )
        if (updated[0]) {
          Object.assign(row, updated[0])
          if (nextStatus === 'SUCCESS') {
            await database.query(`UPDATE enrollments SET status='APPROVED',updated_at=now() WHERE id=$1::numeric AND status='PENDING'`, [row.enrollment_id])
          }
        }
      }
    }
  }
  return { status: 200, body: { data: safePaymentResult(row) } }
}

export function verifyGetPaidSignature(rawBody: string | Buffer, signatureHeader: string, secret: string, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  if (!secret.startsWith('whsec_') || signatureHeader.length > 1024) return false
  const parts = new Map(signatureHeader.split(',').map(part => {
    const [key, value] = part.trim().split('=', 2)
    return [key, value] as [string, string]
  }))
  const timestamp = parts.get('t') ?? ''
  const signature = parts.get('v1') ?? ''
  if (!/^\d{10}$/.test(timestamp) || !/^[a-f0-9]{64}$/i.test(signature)) return false
  const sentAt = Number(timestamp)
  if (!Number.isSafeInteger(sentAt) || Math.abs(nowSeconds - sentAt) > 300) return false
  const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody.toString()}`, 'utf8').digest()
  const supplied = Buffer.from(signature, 'hex')
  return supplied.length === expected.length && timingSafeEqual(supplied, expected)
}

