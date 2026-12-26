import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import { normalizeRwandaPhone, verifyGetPaidSignature } from '../api/_lib/payment-service.ts'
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

test('Rwanda mobile numbers map to the correct MTN or Airtel network', () => {
  assert.deepEqual(normalizeRwandaPhone('0781234567'), { phone: '+250781234567', method: 'MTN_MOMO' })
  assert.deepEqual(normalizeRwandaPhone('+250 79 123 4567'), { phone: '+250791234567', method: 'MTN_MOMO' })
  assert.deepEqual(normalizeRwandaPhone('0721234567'), { phone: '+250721234567', method: 'AIRTEL_MONEY' })
  assert.deepEqual(normalizeRwandaPhone('+250731234567'), { phone: '+250731234567', method: 'AIRTEL_MONEY' })
  assert.throws(() => normalizeRwandaPhone('0751234567'))
})

test('GetPaid payment and webhook routes are registered with narrow methods', () => {
  assert.deepEqual(resolveRoute('/payments/create')?.methods, ['POST'])
  assert.deepEqual(resolveRoute('/payments/status')?.methods, ['GET'])
})

