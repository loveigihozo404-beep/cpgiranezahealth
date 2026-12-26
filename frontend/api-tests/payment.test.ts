import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import type { Database, QueryRow } from '../api/_lib/db.ts'
import { handleGetPaidWebhook, verifyGetPaidSignature } from '../api/_lib/payment-service.ts'
import { resolveRoute } from '../api/_lib/routes.ts'

const secret = 'whsec_synthetic_preview_secret_only'

function signed(rawBody: string, timestamp = Math.floor(Date.now() / 1000)): string {
  const t = String(timestamp)
  const digest = createHmac('sha256', secret).update(`${t}.${rawBody}`, 'utf8').digest('hex')
  return `t=${t},v1=${digest}`
}

test('GetPaid signature verification uses the exact raw body and rejects tampering or stale deliveries', () => {
  const raw = '{"id":"evt_synthetic","type":"payment.succeeded"}'
  const signature = signed(raw)
  assert.equal(verifyGetPaidSignature(raw, signature, secret), true)
  assert.equal(verifyGetPaidSignature(raw + ' ', signature, secret), false)
  assert.equal(verifyGetPaidSignature(raw, signed(raw, Math.floor(Date.now() / 1000) - 301), secret), false)
  assert.equal(verifyGetPaidSignature(raw, signature, 'wrong-secret'), false)
})

test('GetPaid payment and webhook routes are registered with narrow methods', () => {
  assert.deepEqual(resolveRoute('/payments/create')?.methods, ['POST'])
  assert.deepEqual(resolveRoute('/payments/status')?.methods, ['GET'])
  assert.deepEqual(resolveRoute('/webhooks/getpaid')?.methods, ['POST'])
})

test('GetPaid successful webhook marks only its matching course payment and enrollment approved', async () => {
  const raw = JSON.stringify({
    id: 'evt_synthetic_success',
    type: 'payment.succeeded',
    createdAt: '2026-12-26T10:00:00.000Z',
    data: { object: {
      id: 'gp_payment_synthetic',
      reference: 'GP-SYNTHETIC',
      status: 'succeeded',
      amount: 25000,
      currency: 'RWF',
      method: 'mtn',
      metadata: { coursePaymentId: '11111111-1111-4111-8111-111111111111' },
    } },
  })
  const calls: Array<{ sql: string; params: readonly unknown[] }> = []
  const database: Database = {
    async query<Row extends QueryRow = QueryRow>(sql: string, params: readonly unknown[] = []): Promise<Row[]> {
      calls.push({ sql, params })
      if (sql.includes('FROM course_payments WHERE id=$1::uuid')) {
        return [{
          id: '11111111-1111-4111-8111-111111111111',
          enrollment_id: '42',
          amount: '25000',
          provider_reference: null,
          payment_method: 'MTN_MOMO',
          status: 'PROCESSING',
        }] as unknown as Row[]
      }
      if (sql.includes('UPDATE course_payments')) return [{ enrollment_id: '42', status: 'SUCCESS' }] as unknown as Row[]
      if (sql.includes('UPDATE enrollments SET status')) return [] as unknown as Row[]
      throw new Error('Unexpected synthetic payment query.')
    },
  }
  const result = await handleGetPaidWebhook({
    method: 'POST',
    headers: { 'getpaid-signature': signed(raw) },
    rawBody: raw,
  }, database, { GETPAID_WEBHOOK_SECRET: secret })

  assert.equal(result.status, 200)
  assert.equal(result.body.status, 'SUCCESS')
  assert.equal(calls.length, 3)
  assert.match(calls[1].sql, /verified_at/)
  assert.deepEqual(calls[2].params, ['42'])
})

test('GetPaid webhook rejects unsigned requests before reading or changing payment records', async () => {
  let queries = 0
  const database: Database = {
    async query<Row extends QueryRow = QueryRow>(): Promise<Row[]> {
      queries += 1
      return []
    },
  }
  await assert.rejects(
    handleGetPaidWebhook({ method: 'POST', headers: {}, rawBody: '{"type":"payment.succeeded"}' }, database, { GETPAID_WEBHOOK_SECRET: secret }),
    (error: unknown) => (error as { code?: string }).code === 'INVALID_WEBHOOK_SIGNATURE',
  )
  assert.equal(queries, 0)
})
