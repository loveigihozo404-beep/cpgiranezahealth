import assert from 'node:assert/strict'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import test from 'node:test'
import { handleAuthRoute } from '../api/_lib/auth-service.ts'
import { LocalPgBridge } from '../api/_lib/local-pg-bridge.ts'

const enabled = process.env.CPGH_PG_INTEGRATION === '1'

test('isolated PostgreSQL registration, verification, login, session and cleanup', { skip: !enabled }, async () => {
  const database = new LocalPgBridge()
  const email = `pg-integration-${randomUUID()}@example.invalid`
  const password = 'Synthetic-PG-Password-2026!'
  const resetPassword = 'Synthetic-PG-Reset-2026!'
  const rateKey = randomBytes(32).toString('hex')
  const outboxKey = randomBytes(32).toString('base64')
  const idempotencyKey = randomBytes(32).toString('hex')
  const env = {
    CPGH_RATE_LIMIT_KEY: rateKey,
    CPGH_EMAIL_OUTBOX_KEY: outboxKey,
    CPGH_BREVO_API_KEY: 'synthetic-never-sent',
    CPGH_EMAIL_PROVIDER: 'brevo',
    CPGH_MAIL_FROM: 'noreply@example.invalid',
  }
  let userId: string | undefined
  const rateIdentities = [
    createHmac('sha256', rateKey).update('registration\n127.0.0.1').digest('hex'),
    createHmac('sha256', rateKey).update(`auth:verify\n${email}`).digest('hex'),
    createHmac('sha256', rateKey).update(`auth:reset-request\n${email}`).digest('hex'),
    createHmac('sha256', rateKey).update(`auth:reset\n${email}`).digest('hex'),
    createHmac('sha256', rateKey).update(`login\n${email}|127.0.0.1`).digest('hex'),
  ]
  try {
    const probe = await database.query<{ current_database: string; current_user: string }>(
      'SELECT current_database() AS current_database, current_user AS current_user',
    )
    assert.match(probe[0]?.current_database ?? '', /^cpgh_(local|test|preview)_/)
    assert.equal(probe[0]?.current_user, process.env.CPGH_LOCAL_PG_USER)

    const registration = await handleAuthRoute('register', {
      headers: { 'idempotency-key': idempotencyKey }, ip: '127.0.0.1',
      body: { first_name: 'Synthetic', last_name: 'Learner', email, password },
    }, database, env, 7)
    assert.equal(registration.status, 202)
    userId = String((registration.body.user as { id: string }).id)

    const queued = await database.query<{ code_ciphertext: unknown; code_nonce: unknown; code_tag: unknown }>(
      'SELECT code_ciphertext, code_nonce, code_tag FROM api_email_outbox WHERE user_id = $1::numeric AND purpose = $2 ORDER BY id DESC LIMIT 1',
      [userId, 'verify'],
    )
    assert.ok(queued[0], 'registration should write a verification message to the outbox')
    const { decryptOutboxCode } = await import('../api/_lib/email-worker.ts')
    const verificationCode = decryptOutboxCode(queued[0] as never, env)
    assert.match(verificationCode, /^\d{6}$/)

    const verification = await handleAuthRoute('verify-email', {
      headers: {}, ip: '127.0.0.1', body: { email, code: verificationCode },
    }, database, env, 7)
    assert.equal(verification.status, 200)

    const login = await handleAuthRoute('login', {
      headers: {}, ip: '127.0.0.1', body: { email, password },
    }, database, env, 7)
    assert.equal(login.status, 200)
    const token = String(login.body.token)
    assert.equal((login.body.user as { role: string }).role, 'STUDENT')

    const me = await handleAuthRoute('me', { headers: { authorization: `Bearer ${token}` }, ip: '127.0.0.1' }, database, env, 7)
    assert.equal(me.status, 200)
    assert.equal((me.body.user as { email: string }).email, email)

    const resetQueuedResponse = await handleAuthRoute('request-password-reset', {
      headers: { 'idempotency-key': randomBytes(32).toString('hex') }, ip: '127.0.0.1', body: { email },
    }, database, env, 7)
    assert.equal(resetQueuedResponse.status, 202)
    const resetOutbox = await database.query<{ code_ciphertext: unknown; code_nonce: unknown; code_tag: unknown }>(
      'SELECT code_ciphertext, code_nonce, code_tag FROM api_email_outbox WHERE user_id = $1::numeric AND purpose = $2 ORDER BY id DESC LIMIT 1',
      [userId, 'reset'],
    )
    assert.ok(resetOutbox[0], 'password reset should be queued in the outbox')
    const resetCode = decryptOutboxCode(resetOutbox[0] as never, env)
    const resetResult = await handleAuthRoute('reset-password', {
      headers: {}, ip: '127.0.0.1', body: { email, code: resetCode, password: resetPassword },
    }, database, env, 7)
    assert.equal(resetResult.status, 200)
    await assert.rejects(
      handleAuthRoute('me', { headers: { authorization: `Bearer ${token}` }, ip: '127.0.0.1' }, database, env, 7),
    )
    await assert.rejects(
      handleAuthRoute('login', { headers: {}, ip: '127.0.0.1', body: { email, password } }, database, env, 7),
    )
    const resetLogin = await handleAuthRoute('login', {
      headers: {}, ip: '127.0.0.1', body: { email, password: resetPassword },
    }, database, env, 7)
    assert.equal(resetLogin.status, 200)
    const resetToken = String(resetLogin.body.token)
    const resetMe = await handleAuthRoute('me', { headers: { authorization: `Bearer ${resetToken}` }, ip: '127.0.0.1' }, database, env, 7)
    assert.equal((resetMe.body.user as { email: string }).email, email)

    const logout = await handleAuthRoute('logout', { headers: { authorization: `Bearer ${resetToken}` }, ip: '127.0.0.1' }, database, env, 7)
    assert.equal(logout.status, 200)
    await assert.rejects(
      handleAuthRoute('me', { headers: { authorization: `Bearer ${resetToken}` }, ip: '127.0.0.1' }, database, env, 7),
    )
  } finally {
    if (userId) {
      await database.query('DELETE FROM api_email_requests WHERE outbox_id IN (SELECT id FROM api_email_outbox WHERE user_id = $1::numeric)', [userId])
      await database.query('DELETE FROM api_registration_claims WHERE user_id = $1::numeric', [userId])
      await database.query('DELETE FROM api_email_outbox WHERE user_id = $1::numeric', [userId])
      await database.query('DELETE FROM api_email_tokens WHERE user_id = $1::numeric', [userId])
      await database.query('DELETE FROM api_sessions WHERE user_id = $1::numeric', [userId])
      await database.query('DELETE FROM student_profiles WHERE user_id = $1::numeric', [userId])
      await database.query('DELETE FROM health WHERE id = $1::numeric', [userId])
    }
    for (const identity of rateIdentities) {
      await database.query('DELETE FROM api_action_limits WHERE identity_hash = $1', [identity])
    }
  }
})
