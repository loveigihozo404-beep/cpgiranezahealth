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

function normalizeRwandaPhone(value: unknown): { phone: string; method: 'MTN_MOMO' | 'AIRTEL_MONEY' } {
  if (typeof value !== 'string') throw new ApiError(422, 'INVALID_PHONE', 'Enter an MTN or Airtel Rwanda phone number.')
  let digits = value.replace(/[\s()-]/g, '')
  if (digits.startsWith('+')) digits = digits.slice(1)
  if (digits.startsWith('0')) digits = '25' + digits
  if (!/^2507\d{8}$/.test(digits)) throw new ApiError(422, 'INVALID_PHONE', 'Use a Rwanda mobile number, for example 078XXXXXXX or 072XXXXXXX.')
  const local = digits.slice(3)
  const prefix = local.slice(0, 3)
  if (prefix === '078' || prefix === '079') return { phone: '+' + digits, method: 'MTN_MOMO' }
  if (prefix === '072' || prefix === '073') return { phone: '+' + digits, method: 'AIRTEL_MONEY' }
  throw new ApiError(422, 'UNSUPPORTED_NETWORK', 'This phone number is not an MTN or Airtel Rwanda number.')
}

function safePaymentResult(row: QueryRow): Record<string, unknown> {
  return {
    paymentId: String(row.id),
    status: String(row.status),
    amount: Number(row.amount),
    currency: String(row.currency ?? 'RWF'),
    reference: row.checkout_reference ?? null,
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
  if (['CANCELLED', 'REJECTED', 'WITHDRAWN'].includes(String(enrollment.status).toUpperCase())) {
    throw new ApiError(409, 'ENROLLMENT_CLOSED', 'This enrollment is no longer available for payment.')
  }
  const amount = Number(enrollment.price)
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new ApiError(422, 'COURSE_NOT_PAYABLE', 'This course does not have a valid paid-course price.')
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

  const paymentRows = await database.query<QueryRow & { id: string }>(
    `INSERT INTO course_payments
       (enrollment_id,student_id,course_id,provider,payment_method,amount,currency,status,idempotency_key,expires_at)
     VALUES ($1::numeric,$2::numeric,$3::numeric,'GETPAID',$4,$5::numeric,'RWF','PENDING',$6,now()+interval '10 minutes')
     RETURNING id::text AS id`,
    [enrollmentId, user.id, enrollment.course_id, payer.method, amount, idempotencyKey],
  )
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

  const saved = await database.query<QueryRow & { id: string; status: string; amount: string; currency: string; checkout_reference: string | null }>(
    `UPDATE course_payments
       SET provider_reference=$2,checkout_reference=$3,provider_payload=$4::jsonb,status='PROCESSING',updated_at=now()
     WHERE id=$1::uuid
     RETURNING id::text AS id,status,amount::text AS amount,currency,checkout_reference`,
    [paymentId, providerId, providerReference, JSON.stringify({ id: providerId, reference: providerReference, status: providerPayload.status, method: providerPayload.method, amount: providerAmount })],
  )
  if (!saved[0]) throw new ApiError(503, 'PAYMENT_RECORD_FAILED', 'The payment was started but its reference could not be saved.')
  return {
    status: 201,
    body: {
      data: safePaymentResult(saved[0]),
      message: 'Payment prompt sent. Approve it on your phone; course access opens after GetPaid confirms the payment.',
      network: payer.method,
    },
  }
}

export async function handlePaymentStatus(request: RequestLike, database: Database): Promise<Result> {
  const authorization = header(request, 'authorization')
  const user = await authenticateBearer({ authorization }, database)
  const url = new URL(request.url ?? '/', 'https://carepath.invalid')
  const paymentId = url.searchParams.get('id') ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(paymentId)) throw new ApiError(422, 'INVALID_PAYMENT', 'A valid payment ID is required.')
  const rows = await database.query<QueryRow>(
    `SELECT id::text AS id,status,amount::text AS amount,currency,checkout_reference
     FROM course_payments WHERE id=$1::uuid AND student_id=$2::numeric LIMIT 1`,
    [paymentId, user.id],
  )
  if (!rows[0]) throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'This payment could not be found.')
  return { status: 200, body: { data: safePaymentResult(rows[0]) } }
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

export async function handleGetPaidWebhook(
  request: RequestLike,
  database: Database,
  env: Environment,
): Promise<Result> {
  const secret = env.GETPAID_WEBHOOK_SECRET?.trim() ?? ''
  if (!secret.startsWith('whsec_')) throw new ApiError(503, 'WEBHOOK_NOT_CONFIGURED', 'The GetPaid webhook secret is not configured.')
  const rawBody = request.rawBody
  const signature = header(request, 'getpaid-signature') ?? ''
  if (!rawBody || !verifyGetPaidSignature(rawBody, signature, secret)) {
    throw new ApiError(400, 'INVALID_WEBHOOK_SIGNATURE', 'The GetPaid webhook signature is invalid.')
  }

  let event: Record<string, unknown>
  try {
    const parsed = JSON.parse(rawBody.toString())
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid event')
    event = parsed as Record<string, unknown>
  } catch {
    throw new ApiError(400, 'INVALID_WEBHOOK_BODY', 'The GetPaid webhook body is invalid.')
  }

  const eventType = typeof event.type === 'string' ? event.type : ''
  if (!['payment.succeeded', 'payment.failed'].includes(eventType)) {
    return { status: 200, body: { received: true, ignored: true } }
  }
  const data = event.data
  const paymentObject = data && typeof data === 'object' && !Array.isArray(data)
    ? (data as Record<string, unknown>).object
    : null
  if (!paymentObject || typeof paymentObject !== 'object' || Array.isArray(paymentObject)) {
    throw new ApiError(400, 'INVALID_WEBHOOK_BODY', 'The GetPaid payment event is incomplete.')
  }
  const payment = paymentObject as Record<string, unknown>
  const metadata = payment.metadata && typeof payment.metadata === 'object' && !Array.isArray(payment.metadata)
    ? payment.metadata as Record<string, unknown>
    : {}
  const paymentId = typeof metadata.coursePaymentId === 'string' ? metadata.coursePaymentId : ''
  const providerId = typeof payment.id === 'string' ? payment.id : ''
  const amount = Number(payment.amount)
  if (!/^[0-9a-f-]{36}$/i.test(paymentId) || !providerId || !Number.isSafeInteger(amount) || amount <= 0) {
    throw new ApiError(400, 'INVALID_WEBHOOK_BODY', 'The GetPaid payment details are invalid.')
  }

  const rows = await database.query<QueryRow & {
    id: string; enrollment_id: string; amount: string; provider_reference: string | null; payment_method: string; status: string
  }>(
    `SELECT id::text AS id,enrollment_id::text AS enrollment_id,amount::text AS amount,
       provider_reference,payment_method,status
     FROM course_payments WHERE id=$1::uuid AND provider='GETPAID' LIMIT 1`,
    [paymentId],
  )
  const stored = rows[0]
  if (!stored) return { status: 200, body: { received: true, ignored: true } }
  if (Number(stored.amount) !== amount || (stored.provider_reference && stored.provider_reference !== providerId)) {
    throw new ApiError(400, 'WEBHOOK_PAYMENT_MISMATCH', 'The GetPaid event does not match the stored payment.')
  }
  const currency = typeof payment.currency === 'string' ? payment.currency.toUpperCase() : 'RWF'
  if (currency !== 'RWF') throw new ApiError(400, 'WEBHOOK_CURRENCY_MISMATCH', 'The payment currency does not match this course.')
  const method = typeof payment.method === 'string' ? payment.method.toLowerCase() : ''
  if (method && !['mtn', 'airtel', 'mtn_momo', 'airtel_money'].includes(method)) {
    throw new ApiError(400, 'WEBHOOK_METHOD_MISMATCH', 'The payment method is not supported.')
  }

  const providerStatus = typeof payment.status === 'string' ? payment.status.toLowerCase() : ''
  if (eventType === 'payment.succeeded' && providerStatus !== 'succeeded') {
    throw new ApiError(400, 'WEBHOOK_STATUS_MISMATCH', 'The successful payment event does not contain a succeeded payment.')
  }
  if (eventType === 'payment.failed' && providerStatus && providerStatus !== 'failed') {
    throw new ApiError(400, 'WEBHOOK_STATUS_MISMATCH', 'The failed payment event has an unexpected payment status.')
  }
  const nextStatus = eventType === 'payment.succeeded' ? 'SUCCESS' : 'FAILED'
  const eventSummary = {
    eventId: typeof event.id === 'string' ? event.id : null,
    eventType,
    paymentId: providerId,
    reference: typeof payment.reference === 'string' ? payment.reference : null,
    status: typeof payment.status === 'string' ? payment.status : null,
    amount,
    currency,
    method: method || null,
    settledAt: typeof payment.settledAt === 'string' ? payment.settledAt : null,
  }
  const updated = await database.query<QueryRow & { enrollment_id: string; status: string }>(
    `UPDATE course_payments
       SET status=CASE WHEN status='SUCCESS' THEN 'SUCCESS' ELSE $2 END,
           provider_reference=COALESCE(provider_reference,$3),
           checkout_reference=COALESCE($4,checkout_reference),
           provider_payload=$5::jsonb,
           verified_at=CASE WHEN $2='SUCCESS' THEN COALESCE(verified_at,now()) ELSE verified_at END,
           updated_at=now()
     WHERE id=$1::uuid
     RETURNING enrollment_id::text AS enrollment_id,status`,
    [paymentId, nextStatus, providerId, eventSummary.reference, JSON.stringify(eventSummary)],
  )
  if (updated[0]?.status === 'SUCCESS') {
    await database.query(
      `UPDATE enrollments SET status='APPROVED',updated_at=now()
       WHERE id=$1::numeric AND upper(status) IN ('PENDING','WAITLISTED')`,
      [updated[0].enrollment_id],
    )
  }
  return { status: 200, body: { received: true, processed: true, status: updated[0]?.status ?? nextStatus } }
}
