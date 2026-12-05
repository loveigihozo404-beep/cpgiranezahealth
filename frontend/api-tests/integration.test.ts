import assert from 'node:assert/strict'
import test from 'node:test'
import type { Database, QueryRow } from '../api/_lib/db.ts'
import { handleAuthRoute, verifyGoogleIdentity } from '../api/_lib/auth-service.ts'
import { resolveRoute } from '../api/_lib/routes.ts'
import { uploadDirectFile } from '../src/lib/directUpload.ts'

const AUTH_ENV = {
  CPGH_GOOGLE_CLIENT_ID: 'synthetic-google-client.apps.example',
  CPGH_RATE_LIMIT_KEY: 'synthetic-rate-limit-key-for-google-tests-only',
}

function googleResponse(overrides: Record<string, unknown> = {}) {
  return new Response(JSON.stringify({
    sub: 'synthetic-google-subject',
    email: 'student@example.rw',
    email_verified: 'true',
    aud: AUTH_ENV.CPGH_GOOGLE_CLIENT_ID,
    azp: AUTH_ENV.CPGH_GOOGLE_CLIENT_ID,
    iss: 'https://accounts.google.com',
    exp: 2_000_000_000,
    name: 'Synthetic Student',
    given_name: 'Synthetic',
    family_name: 'Student',
    ...overrides,
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

test('Google credential verifier accepts the expected synthetic verified identity', async () => {
  const identity = await verifyGoogleIdentity(
    'synthetic-id-token', AUTH_ENV.CPGH_GOOGLE_CLIENT_ID,
    async (input, init) => {
      assert.equal(new URL(String(input)).origin, 'https://oauth2.googleapis.com')
      assert.equal(init?.redirect, 'error')
      return googleResponse()
    },
    1_900_000_000,
  )
  assert.equal(identity.email, 'student@example.rw')
})

test('Google credential verifier rejects audience, issuer, expiry, and unverified email mismatches', async () => {
  for (const override of [
    { aud: 'another-client' },
    { iss: 'https://attacker.example' },
    { exp: 1_800_000_000 },
    { email_verified: 'false' },
  ]) {
    await assert.rejects(
      verifyGoogleIdentity('synthetic-id-token', AUTH_ENV.CPGH_GOOGLE_CLIENT_ID, async () => googleResponse(override), 1_900_000_000),
      (error: unknown) => (error as { code?: string }).code === 'INVALID_GOOGLE_CREDENTIAL',
    )
  }
})

test('Google auth route executes the verified identity transaction query and returns the legacy session shape', async () => {
  const sqlCalls: string[] = []
  const database: Database = {
    async query<Row extends QueryRow = QueryRow>(sql: string): Promise<Row[]> {
      sqlCalls.push(sql)
      if (sql.includes('INSERT INTO api_action_limits')) return [{ attempts: 1 }] as unknown as Row[]
      if (sql.includes('WITH mapped AS MATERIALIZED')) {
        assert.match(sql, /ON CONFLICT \(lower\(email\)\) DO NOTHING/)
        assert.match(sql, /upper\(h\.role\) IN \('ADMIN','STUDENT'\)/)
        assert.match(sql, /INSERT INTO api_sessions/)
        return [{ id: '909', email: 'student@example.rw', role: 'STUDENT', created: true }] as unknown as Row[]
      }
      throw new Error('Unexpected synthetic test query.')
    },
  }
  const result = await handleAuthRoute('google', {
    headers: {}, ip: '127.0.0.1', body: { intent: 'signup', credential: 'synthetic-id-token' },
  }, database, AUTH_ENV, 7, {
    nowSeconds: () => 1_900_000_000,
    googleFetch: async () => googleResponse(),
  })
  assert.equal(result.status, 200)
  assert.equal(result.body.created, true)
  assert.equal((result.body.user as Record<string, unknown>).role, 'STUDENT')
  assert.ok((result.body.session as Record<string, unknown>).access_token)
  assert.equal(sqlCalls.length, 2)
  assert.equal(resolveRoute('/auth/google')?.implemented, true)
})

test('Google login without a client configuration does not call the provider', async () => {
  let queries = 0
  const database: Database = { async query() { queries += 1; return [] } }
  await assert.rejects(
    handleAuthRoute('google', { headers: {}, body: { credential: 'synthetic-id-token' } }, database, {}, 7),
    (error: unknown) => (error as { code?: string }).code === 'GOOGLE_NOT_CONFIGURED',
  )
  assert.equal(queries, 0)
})

test('direct upload uses the signed HTTPS URL, omits cookies, and only completes after storage accepts bytes', async () => {
  const file = Object.assign(new Blob(['synthetic-pdf-bytes'], { type: 'application/pdf' }), { name: 'sample.pdf' })
  const calls: Array<{ url: string; init?: RequestInit }> = []
  let completedToken = ''
  const result = await uploadDirectFile(
    file,
    async () => ({ uploadUrl: `https://${'a'.repeat(32)}.r2.cloudflarestorage.com/signed-object`, uploadToken: 'synthetic-upload-token', headers: { 'content-type': 'application/pdf' } }),
    async token => { completedToken = token; return 'stored-file-reference' },
    async (input, init) => { calls.push({ url: String(input), init }); return new Response(null, { status: 200 }) },
  )
  assert.equal(result, 'stored-file-reference')
  assert.equal(completedToken, 'synthetic-upload-token')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].init?.method, 'PUT')
  assert.equal(calls[0].init?.credentials, 'omit')
})

test('direct upload never calls completion when the storage PUT fails', async () => {
  let completed = false
  const file = Object.assign(new Blob(['x']), { name: 'sample.pdf' })
  await assert.rejects(uploadDirectFile(
    file,
    async () => ({ uploadUrl: `https://${'a'.repeat(32)}.r2.cloudflarestorage.com/signed-object`, uploadToken: 'synthetic-upload-token' }),
    async () => { completed = true },
    async () => new Response(null, { status: 403 }),
  ), /storage CORS/)
  assert.equal(completed, false)
})

test('direct upload accepts signed Supabase URLs for course materials and approved media buckets', async () => {
  const file = Object.assign(new Blob(['synthetic-pdf-bytes'], { type: 'application/pdf' }), { name: 'lesson.pdf' })
  const calls: string[] = []
  for (const bucket of ['course-files', 'site-images', 'site-videos']) {
    const result = await uploadDirectFile(
      file,
      async () => ({
        uploadUrl: `https://zqwpqwfbrfrhutnbisui.supabase.co/storage/v1/object/upload/sign/${bucket}/0123456789abcdef.pdf?token=synthetic`,
        uploadToken: 'synthetic-api-token',
        headers: { 'content-type': 'application/pdf' },
      }),
      async token => token,
      async input => { calls.push(String(input)); return new Response(null, { status: 200 }) },
    )
    assert.equal(result, 'synthetic-api-token')
  }
  assert.equal(calls.length, 3)
  for (const uploadUrl of [
    'https://zqwpqwfbrfrhutnbisui.supabase.co/storage/v1/object/upload/sign/other-bucket/file.pdf?token=synthetic',
    'https://attacker.example/storage/v1/object/upload/sign/course-files/file.pdf?token=synthetic',
    'https://zqwpqwfbrfrhutnbisui.supabase.co/storage/v1/object/upload/sign/course-files/file.pdf',
  ]) {
    await assert.rejects(uploadDirectFile(
      file,
      async () => ({ uploadUrl, uploadToken: 'synthetic-api-token' }),
      async () => 'unexpected',
      async () => { throw new Error('Untrusted URL must not receive bytes') },
    ), /could not be authorized/)
  }
})

test('direct upload refuses a URL outside Cloudflare R2 before sending file bytes', async () => {
  const file = Object.assign(new Blob(['synthetic']), { name: 'sample.pdf' })
  let sent = false
  await assert.rejects(uploadDirectFile(
    file,
    async () => ({ uploadUrl: 'https://attacker.example/upload', uploadToken: 'synthetic-upload-token' }),
    async () => 'unexpected',
    async () => { sent = true; return new Response(null, { status: 200 }) },
  ), /could not be authorized/)
  assert.equal(sent, false)
})
