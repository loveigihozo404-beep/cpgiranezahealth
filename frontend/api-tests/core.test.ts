import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import bcrypt from 'bcryptjs'
import { createApiHandler, type ApiRequest, type ApiResponse } from '../api/_lib/app.ts'
import loginFunction from '../api/auth/login.ts'
import { authenticateBearer, parseBearerToken, type AuthUser } from '../api/_lib/auth.ts'
import { writeAuditLog } from '../api/_lib/audit.ts'
import { ApiError } from '../api/_lib/errors.ts'
import { readApiConfig, requireDatabaseUrl, requireRateLimitKey, validateRuntimeEnvironment } from '../api/_lib/env.ts'
import { createDatabaseClient, type Database, type QueryRow } from '../api/_lib/db.ts'
import { requireAdmin, requireOwnerOrAdmin, requireStudent } from '../api/_lib/permissions.ts'
import { consumeRateLimit, rateLimitStatementForTests } from '../api/_lib/rate-limit.ts'
import { LEGACY_DB_TABLES, LEGACY_RPC_NAMES, normalizeApiPath, resolveRoute } from '../api/_lib/routes.ts'
import { hashPassword, verifyPassword } from '../api/_lib/passwords.ts'
import { BUSINESS_COLLECTIONS } from '../api/_lib/business-service.ts'
import { requireJsonObject, validateEmail, validateIdentifier, validateNewPassword, validateSlug } from '../api/_lib/validation.ts'

class MockResponse {
  statusCode = 200
  headers: Record<string, string | number> = {}
  body = ''

  setHeader(name: string, value: string | number): this {
    this.headers[name.toLowerCase()] = value
    return this
  }

  end(body?: string | Uint8Array): this {
    this.body = body === undefined ? '' : String(body)
    return this
  }
}

function fakeDatabase<T extends QueryRow>(reply: T[] = []) {
  const calls: Array<{ text: string; params: readonly unknown[] }> = []
  const database: Database = {
    async query<Row extends QueryRow = QueryRow>(text: string, params: readonly unknown[] = []): Promise<Row[]> {
      calls.push({ text, params })
      return reply as unknown as Row[]
    },
  }
  return { database, calls }
}

function scriptedDatabase(replies: QueryRow[][]) {
  const calls: Array<{ text: string; params: readonly unknown[] }> = []
  const pending = [...replies]
  const database: Database = {
    async query<Row extends QueryRow = QueryRow>(text: string, params: readonly unknown[] = []): Promise<Row[]> {
      calls.push({ text, params })
      const next = pending.shift()
      if (!next) throw new Error('Synthetic database script had no reply for a query.')
      return next as Row[]
    },
  }
  return { database, calls, remaining: () => pending.length }
}

const SYNTHETIC_AUTH_ENV = {
  CPGH_RATE_LIMIT_KEY: 'synthetic-rate-key-'.padEnd(32, 'x'),
  CPGH_EMAIL_OUTBOX_KEY: Buffer.alloc(32, 7).toString('base64'),
  CPGH_BREVO_API_KEY: 'synthetic-brevo-key-'.padEnd(32, 'x'),
  CPGH_MAIL_FROM: 'noreply@example.rw',
}

const SYNTHETIC_PREVIEW_ORIGIN = 'https://cpgiranezahealth-pdhsa85oj-cpgiranezahealth.vercel.app'
const SYNTHETIC_PREVIEW_DEPLOYMENT_ORIGIN = 'https://cpgiranezahealth-7kppu4i5i-cpgiranezahealth.vercel.app'
const SYNTHETIC_PREVIEW_BRANCH_ORIGIN = 'https://cpgiranezahealth-git-feature-postgresql-b90ea2-cpgiranezahealth.vercel.app'
const SYNTHETIC_PREVIEW_ORIGIN_ENV = {
  VERCEL_ENV: 'preview',
  CPGH_AUTH_PROVIDER: 'supabase',
  SUPABASE_URL: 'https://zqwpqwfbrfrhutnbisui.supabase.co',
  SUPABASE_ANON_KEY: 'synthetic-preview-anon-key',
  SUPABASE_DATABASE_URL: 'postgresql://cpgh_test_runtime_login:synthetic-only@db.zqwpqwfbrfrhutnbisui.supabase.co:5432/postgres?sslmode=verify-full',
  CPGH_SUPABASE_DATABASE_HOST: 'db.zqwpqwfbrfrhutnbisui.supabase.co',
  CPGH_SUPABASE_DATABASE_NAME: 'postgres',
  CPGH_SUPABASE_DATABASE_USER: 'cpgh_test_runtime_login',
  CPGH_ALLOWED_ORIGINS: SYNTHETIC_PREVIEW_ORIGIN,
}
const SYNTHETIC_PREVIEW_VERCEL_ENV = {
  ...SYNTHETIC_PREVIEW_ORIGIN_ENV,
  VERCEL: '1',
  VERCEL_URL: 'cpgiranezahealth-7kppu4i5i-cpgiranezahealth.vercel.app',
  VERCEL_BRANCH_URL: 'cpgiranezahealth-git-feature-postgresql-b90ea2-cpgiranezahealth.vercel.app',
}

function syntheticAccount(overrides: Record<string, unknown> = {}) {
  return {
    id: '701', email: 'synthetic.student@example.rw', password_hash: '', first_name: 'Synthetic', last_name: 'Student',
    role: 'STUDENT', status: 'ACTIVE', email_verified: 1, is_archived: 0,
    ...overrides,
  }
}

function syntheticAuthRow(role = 'STUDENT', id = '701') {
  return {
    id, email: 'synthetic.student@example.rw', first_name: 'Synthetic', last_name: 'Student', name: 'Synthetic Student',
    role, status: 'ACTIVE', email_verified: 1, is_archived: 0,
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', age: null,
    gender: null, programme: null, location: null, district: null, province: null, student_number: null,
    profile_image: null, languages: null, identification_number: null, country: 'Rwanda',
  }
}

test('explicit Vercel login function routes POST requests into the JSON API handler', async () => {
  const response = new MockResponse()
  await loginFunction(
    {
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: 'https://not-allowed.example.invalid' },
      body: {},
    } as unknown as ApiRequest,
    response as unknown as ApiResponse,
  )
  assert.equal(response.statusCode, 403)
  assert.match(String(response.headers['content-type']), /application\/json/)
  assert.equal(JSON.parse(response.body).code, 'FORBIDDEN_ORIGIN')
})

async function request(
  url: string,
  options: { method?: string; headers?: Record<string, string | string[] | undefined>; body?: unknown; ip?: string; env?: Record<string, string | undefined>; getDatabase?: () => Database | Promise<Database>; logger?: (entry: Record<string, unknown>) => void } = {},
) {
  const response = new MockResponse()
  const handler = createApiHandler({
    env: options.env ?? {},
    getDatabase: options.getDatabase,
    logger: options.logger ?? (() => undefined),
    requestId: () => 'synthetic-request-id',
  })
  await handler(
    { method: options.method ?? 'GET', url, headers: options.headers ?? {}, body: options.body, ip: options.ip } as unknown as ApiRequest,
    response as unknown as ApiResponse,
  )
  let json: unknown = null
  if (response.body) json = JSON.parse(response.body)
  return { response, json }
}

test('path normalization and route dispatch preserve the current API paths', () => {
  assert.equal(normalizeApiPath('/api'), '/')
  assert.equal(normalizeApiPath('/api/health?full=1'), '/health')
  assert.equal(resolveRoute('/auth/login')?.methods[0], 'POST')
  assert.equal(resolveRoute('/db/courses')?.legacyPath, '/api/db/:table')
  assert.equal(resolveRoute('/rpc/verify_certificate')?.name, 'rpc')
  assert.equal(resolveRoute('/rpc/issue_eligible_certificates')?.name, 'rpc')
  assert.equal(LEGACY_RPC_NAMES.has('issue_eligible_certificates'), true)
  assert.equal(resolveRoute('/course-material')?.methods[0], 'GET')
  assert.equal(resolveRoute('/api/not-a-route'), null)
  assert.equal(LEGACY_DB_TABLES.has('profiles'), true)
  assert.equal(LEGACY_RPC_NAMES.has('lookup_admission_application'), true)
  assert.deepEqual([...BUSINESS_COLLECTIONS].sort(), [...LEGACY_DB_TABLES].sort())
})

test('Vercel config keeps the Vite output, media routes, and SPA fallback', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'))
  assert.equal(config.framework, 'vite')
  assert.equal(config.outputDirectory, 'dist')
  const rewrites = config.rewrites.map((rewrite: { source: string; destination: string }) => [rewrite.source, rewrite.destination])
  assert.deepEqual(rewrites, [
    ['/uploads/images/:filename', '/api/media/images/:filename'],
    ['/uploads/videos/:filename', '/api/media/videos/:filename'],
    ['/api/:path*', '/api/[...path]'],
    ['/(.*)', '/index.html'],
  ])
  assert.equal(rewrites.at(-1)?.[1], '/index.html')
})

test('API root identifies the Phase 6 frontend-integrated API', async () => {
  const { response, json } = await request('/api')
  assert.equal(response.statusCode, 200)
  assert.equal((json as any).status, 'frontend-integrated')
  assert.equal((json as any).phase, 6)
  assert.equal((json as any).health, '/api/health')
  assert.match(String(response.headers['content-type']), /application\/json/)
})

test('health returns 200 only after an actual injected database probe succeeds', async () => {
  const { database, calls } = fakeDatabase([{ ok: 1 }])
  const { response, json } = await request('/api/health', { getDatabase: () => database })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(json, { ok: true, service: 'CP Giraneza Health API', database: 'connected', requestId: 'synthetic-request-id' })
  assert.equal(calls[0]?.text, 'SELECT 1 AS ok')
})

test('health fails closed when database is unconfigured or the probe fails', async () => {
  const missing = await request('/api/health')
  assert.equal(missing.response.statusCode, 503)
  assert.equal((missing.json as any).code, 'DATABASE_UNAVAILABLE')
  const secret = 'synthetic database password must not escape'
  const { database } = fakeDatabase([])
  database.query = async () => { throw new Error(secret) }
  const failed = await request('/api/health', { getDatabase: () => database })
  assert.equal(failed.response.statusCode, 503)
  assert.equal(JSON.stringify(failed.json).includes(secret), false)
})

test('implemented auth routes dispatch while unconfigured Google and unrelated future routes fail safely', async () => {
  const { database } = fakeDatabase([])
  const pending = await request('/api/auth/google', {
    method: 'POST', env: SYNTHETIC_AUTH_ENV, getDatabase: () => database,
  })
  assert.equal(pending.response.statusCode, 503)
  assert.equal((pending.json as any).code, 'GOOGLE_NOT_CONFIGURED')
  assert.equal(resolveRoute('/auth/login')?.implemented, true)
  assert.equal(resolveRoute('/auth/google')?.implemented, true)
  const wrongMethod = await request('/api/auth/login', { method: 'GET' })
  assert.equal(wrongMethod.response.statusCode, 405)
  assert.match(String(wrongMethod.response.headers.allow), /POST/)
  const unknown = await request('/api/future-endpoint')
  assert.equal(unknown.response.statusCode, 404)
})

test('CORS permits configured local and production origins and rejects other origins', async () => {
  const preflight = await request('/api/auth/login', {
    method: 'OPTIONS',
    headers: { origin: 'http://127.0.0.1:5175' },
  })
  assert.equal(preflight.response.statusCode, 204)
  assert.equal(preflight.response.headers['access-control-allow-origin'], 'http://127.0.0.1:5175')
  assert.match(String(preflight.response.headers['access-control-allow-headers']), /Authorization/)
  const denied = await request('/api/health', { headers: { origin: 'https://attacker.invalid' } })
  assert.equal(denied.response.statusCode, 403)
  assert.equal(denied.response.headers['access-control-allow-origin'], undefined)
})

test('Preview origin diagnostics contain only sanitized metadata and do not expose request secrets', async () => {
  const entries: Array<Record<string, unknown>> = []
  const origin = 'https://user:origin-secret@untrusted.example:8443/private/path?token=query-secret'
  const { response, json } = await request('/api/auth/login', {
    method: 'POST',
    env: SYNTHETIC_PREVIEW_ORIGIN_ENV,
    headers: {
      origin,
      cookie: 'session=cookie-secret',
      authorization: 'Bearer authorization-secret',
    },
    body: { password: 'body-password-secret' },
    logger: (entry) => entries.push(entry),
  })

  assert.equal(response.statusCode, 403)
  assert.equal((json as any).code, 'FORBIDDEN_ORIGIN')
  assert.equal(entries.length, 1)
  assert.deepEqual(entries[0], {
    event: 'preview_origin_validation_failed',
    originHeaderPresent: true,
    parsedOrigin: { scheme: 'https', hostname: 'untrusted.example', port: '8443' },
    allowedOriginsConfigured: true,
    normalizedConfiguredOrigins: [{
      scheme: 'https', hostname: 'cpgiranezahealth-pdhsa85oj-cpgiranezahealth.vercel.app', port: '443',
    }],
    comparisonMatched: false,
    deploymentEnvironment: 'preview',
  })
  const output = JSON.stringify({ entries, json })
  for (const secret of [
    'origin-secret', 'query-secret', '/private/path', 'cookie-secret',
    'authorization-secret', 'body-password-secret',
  ]) assert.equal(output.includes(secret), false)
})

test('Preview origin diagnostics accept the exact configured Preview origin', async () => {
  const entries: Array<Record<string, unknown>> = []
  const { response } = await request('/api/health', {
    env: SYNTHETIC_PREVIEW_ORIGIN_ENV,
    headers: { origin: SYNTHETIC_PREVIEW_ORIGIN },
    getDatabase: () => fakeDatabase([{ ok: 1 }]).database,
    logger: (entry) => entries.push(entry),
  })

  assert.equal(response.statusCode, 200)
  assert.equal(response.headers['access-control-allow-origin'], SYNTHETIC_PREVIEW_ORIGIN)
  assert.equal(entries.length, 0)
})

test('Preview accepts exact Vercel deployment and branch hosts while rejecting other vercel.app origins', async () => {
  for (const origin of [SYNTHETIC_PREVIEW_DEPLOYMENT_ORIGIN, SYNTHETIC_PREVIEW_BRANCH_ORIGIN]) {
    const { response } = await request('/api/health', {
      env: SYNTHETIC_PREVIEW_VERCEL_ENV,
      headers: { origin },
      getDatabase: () => fakeDatabase([{ ok: 1 }]).database,
      logger: () => undefined,
    })
    assert.equal(response.statusCode, 200)
    assert.equal(response.headers['access-control-allow-origin'], origin)
  }

  const untrusted = await request('/api/health', {
    env: SYNTHETIC_PREVIEW_VERCEL_ENV,
    headers: { origin: 'https://different-project.vercel.app' },
    logger: () => undefined,
  })
  assert.equal(untrusted.response.statusCode, 403)
})

test('Vercel deployment hosts are added only for Preview and invalid system hosts fail closed', () => {
  const production = readApiConfig({
    VERCEL: '1',
    VERCEL_ENV: 'production',
    VERCEL_URL: 'cpgiranezahealth-7kppu4i5i-cpgiranezahealth.vercel.app',
    VERCEL_BRANCH_URL: 'cpgiranezahealth-git-feature-postgresql-b90ea2-cpgiranezahealth.vercel.app',
    CPGH_ALLOWED_ORIGINS: 'https://cpgiranezahealth.rw',
  })
  assert.equal(production.allowedOrigins.has(SYNTHETIC_PREVIEW_DEPLOYMENT_ORIGIN), false)
  assert.equal(production.allowedOrigins.has(SYNTHETIC_PREVIEW_BRANCH_ORIGIN), false)

  assert.throws(() => readApiConfig({
    ...SYNTHETIC_PREVIEW_VERCEL_ENV,
    VERCEL_URL: 'attacker.example.invalid',
  }), (error: unknown) => error instanceof ApiError && error.code === 'INVALID_SERVER_CONFIGURATION')
})

test('Origin rejections do not add diagnostics outside Vercel Preview', async () => {
  const entries: Array<Record<string, unknown>> = []
  const { response } = await request('/api/health', {
    env: { VERCEL_ENV: 'production', CPGH_ALLOWED_ORIGINS: SYNTHETIC_PREVIEW_ORIGIN },
    headers: { origin: 'https://untrusted.example.invalid' },
    logger: (entry) => entries.push(entry),
  })

  assert.equal(response.statusCode, 403)
  assert.equal(entries.length, 0)
})

test('server environment parsing validates database URL, origins, session limits, and rate secret without revealing values', () => {
  assert.equal(readApiConfig({}).sessionDays, 7)
  assert.throws(() => readApiConfig({ CPGH_SESSION_DAYS: '0' }), ApiError)
  assert.throws(() => readApiConfig({ CPGH_ALLOWED_ORIGINS: '*' }), ApiError)
  assert.throws(() => requireDatabaseUrl({ DATABASE_URL: 'mysql://user:private@db.invalid/name' }), (error: unknown) => {
    assert.equal(error instanceof ApiError && error.code, 'DATABASE_CONFIGURATION_INVALID')
    assert.equal(String(error).includes('private'), false)
    return true
  })
  assert.throws(() => requireDatabaseUrl({ DATABASE_URL: 'postgresql://synthetic:secret@localhost/app', VERCEL: '1' }), (error: unknown) => {
    assert.equal(error instanceof ApiError && error.code, 'DATABASE_CONFIGURATION_INVALID')
    assert.equal(String(error).includes('secret'), false)
    return true
  })
  assert.throws(() => requireDatabaseUrl({ DATABASE_URL: 'postgresql://synthetic:secret@127.0.0.1/app', VERCEL_ENV: 'preview' }), (error: unknown) => {
    assert.equal(error instanceof ApiError && error.code, 'DATABASE_CONFIGURATION_INVALID')
    return true
  })
  const previewDatabaseUrl = 'postgresql://cpgh_preview_api:secret@ep-preview-123.neon.tech/giranezahealth_preview?sslmode=require'
  const previewEnvironment = {
    DATABASE_URL: previewDatabaseUrl,
    VERCEL_ENV: 'preview',
    CPGH_PREVIEW_DATABASE_HOST: 'ep-preview-123.neon.tech',
    CPGH_PREVIEW_DATABASE_NAME: 'giranezahealth_preview',
    CPGH_PREVIEW_DATABASE_USER: 'cpgh_preview_api',
  }
  assert.equal(requireDatabaseUrl(previewEnvironment), previewDatabaseUrl)
  assert.throws(() => requireDatabaseUrl({ ...previewEnvironment, CPGH_PREVIEW_DATABASE_HOST: 'ep-production-456.neon.tech' }), ApiError)
  assert.throws(() => requireDatabaseUrl({ ...previewEnvironment, CPGH_PREVIEW_DATABASE_NAME: 'giranezahealth' }), ApiError)
  assert.throws(() => requireDatabaseUrl({ ...previewEnvironment, CPGH_PREVIEW_DATABASE_USER: 'postgres' }), ApiError)
  assert.throws(() => requireDatabaseUrl({ DATABASE_URL: previewDatabaseUrl, VERCEL_ENV: 'preview' }), ApiError)
  assert.throws(() => requireRateLimitKey({ CPGH_RATE_LIMIT_KEY: 'short' }), ApiError)
  assert.deepEqual(validateRuntimeEnvironment({}), { valid: false, missing: ['DATABASE_URL', 'CPGH_RATE_LIMIT_KEY'] })
  assert.deepEqual(validateRuntimeEnvironment({ DATABASE_URL: 'postgresql://synthetic:secret@db.invalid/app', CPGH_RATE_LIMIT_KEY: 's'.repeat(32) }), { valid: true, missing: [] })
})

test('Neon query helper uses the SQL driver parameter interface without opening a real connection', async () => {
  const calls: Array<{ text: string; params: unknown[] }> = []
  const injectedDriver = {
    query: async (text: string, params: unknown[] = []) => {
      calls.push({ text, params })
      return [{ value: params[0] }]
    },
  }
  const database = createDatabaseClient(
    'postgresql://synthetic:synthetic-only@db.invalid/app',
    () => injectedDriver as any,
  )
  const rows = await database.query('SELECT $1::text AS value', ['synthetic parameter'])
  assert.deepEqual(rows, [{ value: 'synthetic parameter' }])
  assert.deepEqual(calls, [{ text: 'SELECT $1::text AS value', params: ['synthetic parameter'] }])
})

test('request validation rejects malformed and oversized payloads and normalizes valid values', () => {
  assert.deepEqual(requireJsonObject('{"safe":true}'), { safe: true })
  assert.throws(() => requireJsonObject('[]'), ApiError)
  assert.throws(() => requireJsonObject('{'), ApiError)
  assert.throws(() => requireJsonObject('x'.repeat(1_048_577)), (error: unknown) => error instanceof ApiError && error.status === 413)
  assert.equal(validateEmail(' Owner@Example.RW '), 'owner@example.rw')
  assert.equal(validateNewPassword('Synthetic!42'), 'Synthetic!42')
  assert.throws(() => validateNewPassword('short'), ApiError)
  assert.throws(() => validateNewPassword('é'.repeat(40)), ApiError)
  assert.equal(validateIdentifier('student_profiles'), 'student_profiles')
  assert.throws(() => validateIdentifier('x; DROP TABLE health'), ApiError)
  assert.equal(validateSlug('course-2026'), 'course-2026')
  assert.throws(() => validateSlug('../private'), ApiError)
})

test('bcrypt password support verifies synthetic PHP $2y$ and Node $2b$ hashes and rejects unknown formats', async () => {
  const cleartext = 'Synthetic-Password-42'
  const syntheticHash = await bcrypt.hash(cleartext, 4)
  assert.match(syntheticHash, /^\$2b\$/)
  assert.deepEqual(await verifyPassword(cleartext, syntheticHash), { supported: true, valid: true, needsRehash: true })
  const phpStyle = `$2y$${syntheticHash.slice(4)}`
  const phpResult = await verifyPassword(cleartext, phpStyle)
  assert.deepEqual(phpResult, { supported: true, valid: true, needsRehash: true })
  assert.equal((await verifyPassword('wrong synthetic password', phpStyle)).valid, false)
  assert.deepEqual(await verifyPassword(cleartext, '!REG-synthetic-only'), { supported: false, valid: false, needsRehash: false })
  const newHash = await hashPassword(cleartext)
  assert.match(newHash, /^\$2b\$12\$/)
  assert.equal((await verifyPassword(cleartext, newHash)).valid, true)
})

test('bearer authentication hashes tokens and checks active verified records without selecting password hashes', async () => {
  const token = 'a'.repeat(64)
  let captured: { text: string; params: readonly unknown[] } | undefined
  const row = {
    id: '96', email: 'student@example.rw', first_name: 'Synthetic', last_name: 'Student', name: null,
    role: 'STUDENT', status: 'ACTIVE', email_verified: 1, is_archived: 0,
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', age: null,
    gender: null, programme: null, location: null, district: null, province: null, student_number: null,
    profile_image: null, languages: null, identification_number: null, country: null,
  }
  const database: Database = {
    async query<Row extends QueryRow = QueryRow>(text: string, params: readonly unknown[] = []): Promise<Row[]> {
      captured = { text, params }
      return [row as unknown as Row]
    },
  }
  assert.equal(parseBearerToken({ authorization: `Bearer ${token}` }), token)
  const user = await authenticateBearer({ authorization: `Bearer ${token}` }, database)
  assert.equal(user.role, 'STUDENT')
  assert.equal(user.profile.full_name, 'Synthetic Student')
  assert.equal(captured?.params[0], createHash('sha256').update(token).digest('hex'))
  assert.equal(captured?.text.includes('password_hash'), false)
  assert.equal(captured?.params.includes(token), false)
})

test('bearer authentication fails closed on missing or invalid tokens before querying', async () => {
  const { database, calls } = fakeDatabase([])
  await assert.rejects(authenticateBearer({}, database), (error: unknown) => error instanceof ApiError && error.status === 401)
  await assert.rejects(authenticateBearer({ authorization: 'Bearer short' }, database), (error: unknown) => error instanceof ApiError && error.status === 401)
  assert.equal(calls.length, 0)
})

test('role and ownership checks deny access unless the role or owner matches', () => {
  const student: AuthUser = { id: '8', email: 'synthetic@example.rw', role: 'STUDENT', request_status: 'ACTIVE', email_verified: true, is_archived: false, profile: {} }
  assert.equal(requireStudent(student), student)
  assert.throws(() => requireAdmin(student), (error: unknown) => error instanceof ApiError && error.status === 403)
  assert.equal(requireOwnerOrAdmin(student, '8'), student)
  assert.throws(() => requireOwnerOrAdmin(student, '9'), ApiError)
  assert.throws(() => requireAdmin(null), (error: unknown) => error instanceof ApiError && error.status === 401)
})

test('rate limit storage uses atomic parameterized SQL and only stores an HMAC of the identity', async () => {
  const now = 1_800_000_000_000
  const { database, calls } = fakeDatabase([{ attempts: 2 }])
  const result = await consumeRateLimit(database, { CPGH_RATE_LIMIT_KEY: 'k'.repeat(32) }, 'login', 'synthetic identity', 5, 60, now)
  assert.equal(result.remaining, 3)
  assert.match(rateLimitStatementForTests(), /ON CONFLICT \(identity_hash\) DO UPDATE/)
  assert.match(rateLimitStatementForTests(), /RETURNING attempts/)
  assert.equal(calls[0].params.length, 2)
  assert.equal(calls[0].params[1], Math.floor(now / 60_000) * 60)
  assert.notEqual(calls[0].params[0], 'synthetic identity')
  assert.match(String(calls[0].params[0]), /^[a-f0-9]{64}$/)
})

test('rate limiter returns 429 with retry timing after the configured threshold', async () => {
  const { database } = fakeDatabase([{ attempts: 6 }])
  await assert.rejects(
    consumeRateLimit(database, { CPGH_RATE_LIMIT_KEY: 'k'.repeat(32) }, 'login', 'synthetic identity', 5, 60, 1_800_000_000_000),
    (error: unknown) => error instanceof ApiError && error.status === 429 && error.retryAfterSeconds !== undefined,
  )
})

test('audit helper parameterizes event values and rejects unsafe action names', async () => {
  const { database, calls } = fakeDatabase([])
  await writeAuditLog(database, { userId: '7', action: 'course.updated', targetType: 'course', targetId: '42' })
  assert.match(calls[0].text, /VALUES \(\$1, \$2, \$3, \$4, \$5\)/)
  assert.deepEqual(calls[0].params, ['7', 'course.updated', 'course', '42', null])
  await assert.rejects(writeAuditLog(database, { userId: null, action: 'x; DROP TABLE health', targetType: 'course' }), TypeError)
})

test('registration creates a pending student and encrypted outbox request without persisting plaintext password or code', async () => {
  const fake = scriptedDatabase([
    [], [{ attempts: 1 }], [{ id: '702', email: 'new.student@example.rw', status: 'queued' }],
  ])
  const password = 'Synthetic-Registration-42'
  const { response, json } = await request('/api/auth/register', {
    method: 'POST', ip: '192.0.2.21', env: SYNTHETIC_AUTH_ENV, getDatabase: () => fake.database,
    headers: { 'idempotency-key': 'a'.repeat(64) },
    body: {
      first_name: 'New', last_name: 'Student', email: ' New.Student@Example.RW ', password,
      phone: '+250788123456', age: 22, sex: 'female', diploma: 'Nursing', country: 'Rwanda',
      role: 'admin', request_status: 'approved',
    },
  })
  assert.equal(response.statusCode, 202)
  assert.deepEqual((json as any).user, { id: '702', email: 'new.student@example.rw', role: 'STUDENT' })
  assert.equal((json as any).session, null)
  assert.equal((json as any).status, 'queued')
  assert.match(fake.calls[2].text, /'student', 0, .*'pending'/s)
  assert.match(fake.calls[2].text, /api_registration_claims/)
  assert.match(fake.calls[2].text, /api_email_outbox/)
  assert.equal(fake.calls[2].params.includes(password), false)
  assert.equal(fake.calls[2].params.some((value) => typeof value === 'string' && /^\d{6}$/.test(value)), false)
  assert.ok(Buffer.isBuffer(fake.calls[2].params.find((value) => Buffer.isBuffer(value))))
  assert.equal(fake.remaining(), 0)
})

test('registration rejects invalid email and weak password before database writes', async () => {
  const fake = scriptedDatabase([])
  const base = { first_name: 'Synthetic', last_name: 'Person', email: 'not-an-email', password: 'weak' }
  const invalidEmail = await request('/api/auth/register', { method: 'POST', body: base, env: SYNTHETIC_AUTH_ENV, getDatabase: () => fake.database })
  assert.equal(invalidEmail.response.statusCode, 422)
  assert.equal(fake.calls.length, 0)
  const weakPassword = await request('/api/auth/register', {
    method: 'POST', body: { ...base, email: 'safe@example.rw' }, env: SYNTHETIC_AUTH_ENV, getDatabase: () => fake.database,
  })
  assert.equal(weakPassword.response.statusCode, 422)
  assert.equal(fake.calls.length, 0)
})

test('registration refuses to create a pending account when Brevo is not configured', async () => {
  const fake = scriptedDatabase([])
  const result = await request('/api/auth/register', {
    method: 'POST', env: { ...SYNTHETIC_AUTH_ENV, CPGH_BREVO_API_KEY: undefined }, getDatabase: () => fake.database,
    body: { first_name: 'Synthetic', last_name: 'Applicant', email: 'synthetic-new@example.rw', password: 'Synthetic!Pass2026' },
  })
  assert.equal(result.response.statusCode, 503)
  assert.equal((result.json as any).code, 'EMAIL_UNAVAILABLE')
  assert.equal(fake.calls.length, 0)
})

test('registration handles duplicate addresses without creating a second account', async () => {
  const fake = scriptedDatabase([[], [{ attempts: 1 }], [], [], [{ id: '70' }]])
  const { response, json } = await request('/api/auth/register', {
    method: 'POST', env: SYNTHETIC_AUTH_ENV, getDatabase: () => fake.database,
    headers: { 'idempotency-key': 'b'.repeat(64) },
    body: { first_name: 'Synthetic', last_name: 'Student', email: 'synthetic.student@example.rw', password: 'Synthetic-Password-42' },
  })
  assert.equal(response.statusCode, 409)
  assert.equal((json as any).code, 'EMAIL_EXISTS')
  assert.equal(fake.calls.at(-1)?.text.includes('SELECT id::text AS id FROM health'), true)
})

test('registration idempotency replays the existing queued response without inserting another account', async () => {
  const fake = scriptedDatabase([[{ purpose: 'verify', status: 'queued', user_id: '702', email: 'new.student@example.rw' }], [{ purpose: 'verify', status: 'queued', user_id: '702', email: 'new.student@example.rw' }]])
  const { response, json } = await request('/api/auth/register', {
    method: 'POST', env: SYNTHETIC_AUTH_ENV, getDatabase: () => fake.database,
    headers: { 'idempotency-key': 'c'.repeat(64) },
    body: { first_name: 'New', last_name: 'Student', email: 'new.student@example.rw', password: 'Synthetic-Password-42' },
  })
  assert.equal(response.statusCode, 202)
  assert.equal((json as any).user.id, '702')
  assert.equal(fake.calls.length, 2)
  assert.equal(fake.calls.some((call) => call.text.includes('INSERT INTO health')), false)
})

test('login verifies bcrypt, creates only a hashed 7-day session, and returns the token once', async () => {
  const storedHash = `$2y$${(await bcrypt.hash('Synthetic-Login-42', 4)).slice(4)}`
  const fake = scriptedDatabase([
    [{ attempts: 1 }], [syntheticAccount({ password_hash: storedHash, email_verified: '1', is_archived: '0' })], [{ id: '701', email: 'synthetic.student@example.rw', role: 'STUDENT' }],
  ])
  const { response, json } = await request('/api/auth/login', {
    method: 'POST', env: SYNTHETIC_AUTH_ENV, ip: '192.0.2.22', getDatabase: () => fake.database,
    body: { email: ' Synthetic.Student@Example.RW ', password: 'Synthetic-Login-42' },
  })
  assert.equal(response.statusCode, 200)
  assert.match((json as any).token, /^[a-f0-9]{64}$/)
  assert.equal((json as any).user.role, 'STUDENT')
  assert.equal((json as any).session.access_token, (json as any).token)
  assert.match(fake.calls[2].text, /INSERT INTO api_sessions/)
  assert.equal(fake.calls[2].params.includes((json as any).token), false)
  assert.equal(fake.calls[1].params.includes('Synthetic-Login-42'), false)
  assert.equal(fake.remaining(), 0)
})

test('login accepts a verified active synthetic administrator and creates its session', async () => {
  const storedHash = await bcrypt.hash('Synthetic-Admin-Login-42', 4)
  const fake = scriptedDatabase([
    [{ attempts: 1 }],
    [syntheticAccount({ email: 'synthetic.admin@example.rw', role: 'admin', password_hash: storedHash })],
    [{ id: '702', email: 'synthetic.admin@example.rw', role: 'ADMIN' }],
  ])
  const { response, json } = await request('/api/auth/login', {
    method: 'POST', env: SYNTHETIC_AUTH_ENV, getDatabase: () => fake.database,
    body: { email: 'synthetic.admin@example.rw', password: 'Synthetic-Admin-Login-42' },
  })
  assert.equal(response.statusCode, 200)
  assert.equal((json as any).user.role, 'ADMIN')
  assert.match((json as any).session.access_token, /^[a-f0-9]{64}$/)
  assert.match(fake.calls[2].text, /INSERT INTO api_sessions/)
  assert.equal(fake.remaining(), 0)
})

test('login rejects wrong credentials, unverified accounts, and blocked accounts', async () => {
  const storedHash = await bcrypt.hash('Synthetic-Login-42', 4)
  const wrong = scriptedDatabase([[{ attempts: 1 }], [syntheticAccount({ password_hash: storedHash })]])
  const wrongResult = await request('/api/auth/login', { method: 'POST', env: SYNTHETIC_AUTH_ENV, getDatabase: () => wrong.database, body: { email: 'synthetic.student@example.rw', password: 'Wrong-Synthetic-42' } })
  assert.equal(wrongResult.response.statusCode, 401)
  assert.equal((wrongResult.json as any).code, 'INVALID_CREDENTIALS')
  const unverified = scriptedDatabase([[{ attempts: 1 }], [syntheticAccount({ password_hash: storedHash, email_verified: 0 })]])
  const unverifiedResult = await request('/api/auth/login', { method: 'POST', env: SYNTHETIC_AUTH_ENV, getDatabase: () => unverified.database, body: { email: 'synthetic.student@example.rw', password: 'Synthetic-Login-42' } })
  assert.equal(unverifiedResult.response.statusCode, 403)
  assert.equal((unverifiedResult.json as any).code, 'EMAIL_NOT_CONFIRMED')
  const blocked = scriptedDatabase([[{ attempts: 1 }], [syntheticAccount({ password_hash: storedHash, status: 'SUSPENDED' })]])
  const blockedResult = await request('/api/auth/login', { method: 'POST', env: SYNTHETIC_AUTH_ENV, getDatabase: () => blocked.database, body: { email: 'synthetic.student@example.rw', password: 'Synthetic-Login-42' } })
  assert.equal(blockedResult.response.statusCode, 403)
  assert.equal((blockedResult.json as any).code, 'ACCOUNT_RESTRICTED')
})

test('login rate limiting stops before account lookup', async () => {
  const fake = scriptedDatabase([[{ attempts: 11 }]])
  const { response, json } = await request('/api/auth/login', { method: 'POST', env: SYNTHETIC_AUTH_ENV, getDatabase: () => fake.database, body: { email: 'safe@example.rw', password: 'Synthetic-Password-42' } })
  assert.equal(response.statusCode, 429)
  assert.equal((json as any).code, 'RATE_LIMITED')
  assert.equal(fake.calls.length, 1)
})

test('me returns only allowed identity fields and rejects an expired or invalid session', async () => {
  const token = 'd'.repeat(64)
  const authRow = {
    id: '701', email: 'synthetic.student@example.rw', first_name: 'Synthetic', last_name: 'Student', name: null,
    role: 'STUDENT', status: 'ACTIVE', email_verified: 1, is_archived: 0,
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', age: null, gender: null, programme: null,
    location: null, district: null, province: null, student_number: null, profile_image: null, languages: null,
    identification_number: null, country: null,
  }
  const active = scriptedDatabase([[authRow]])
  const { response, json } = await request('/api/auth/me', { headers: { authorization: `Bearer ${token}` }, getDatabase: () => active.database })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(json, { user: { id: '701', email: 'synthetic.student@example.rw', role: 'STUDENT' } })
  const expired = scriptedDatabase([[]])
  const invalid = await request('/api/auth/me', { headers: { authorization: `Bearer ${token}` }, getDatabase: () => expired.database })
  assert.equal(invalid.response.statusCode, 401)
})

test('logout revokes only the supplied session by its SHA-256 digest', async () => {
  const token = 'e'.repeat(64)
  const fake = scriptedDatabase([[]])
  const { response, json } = await request('/api/auth/logout', { method: 'POST', headers: { authorization: `Bearer ${token}` }, getDatabase: () => fake.database })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(json, { ok: true })
  assert.equal(fake.calls[0].text, 'DELETE FROM api_sessions WHERE token_hash = $1')
  assert.equal(fake.calls[0].params[0], createHash('sha256').update(token).digest('hex'))
  assert.equal(fake.calls[0].params.includes(token), false)
})

test('password update authenticates, hashes the new password, and revokes all account sessions', async () => {
  const token = 'f'.repeat(64)
  const authRow = {
    id: '701', email: 'synthetic.student@example.rw', first_name: 'Synthetic', last_name: 'Student', name: null,
    role: 'STUDENT', status: 'ACTIVE', email_verified: 1, is_archived: 0,
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', age: null, gender: null, programme: null,
    location: null, district: null, province: null, student_number: null, profile_image: null, languages: null,
    identification_number: null, country: null,
  }
  const fake = scriptedDatabase([[authRow], [{ id: '701' }]])
  const { response, json } = await request('/api/auth/update-password', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, getDatabase: () => fake.database,
    body: { password: 'Synthetic-New-Password-42' },
  })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(json, { ok: true })
  assert.match(fake.calls[1].text, /DELETE FROM api_sessions/)
  assert.match(fake.calls[1].text, /RETURNING s\.token_hash/)
  assert.doesNotMatch(fake.calls[1].text, /RETURNING s\.id/)
  assert.equal(fake.calls[1].params.includes('Synthetic-New-Password-42'), false)
  assert.match(String(fake.calls[1].params[1]), /^\$2b\$12\$/)
})

test('email verification consumes a valid synthetic code and activates a pending student', async () => {
  const code = '483921'
  const tokenHash = `$2y$${(await bcrypt.hash(code, 4)).slice(4)}`
  const fake = scriptedDatabase([
    [{ attempts: 1 }], [{ id: '701', email: 'synthetic.student@example.rw', email_verified: 0, is_archived: 0, email_verified_token_id: '991', email_verified_token_hash: tokenHash, email_verified_attempts: 0 }], [{ id: '701' }],
  ])
  const { response, json } = await request('/api/auth/verify-email', {
    method: 'POST', env: SYNTHETIC_AUTH_ENV, getDatabase: () => fake.database,
    body: { email: 'synthetic.student@example.rw', code },
  })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(json, { ok: true })
  assert.match(fake.calls[2].text, /email_verified = 1/)
  assert.match(fake.calls[2].text, /status = CASE/)
  assert.equal(fake.calls[2].params.includes(code), false)
})

test('email verification rejects wrong and expired codes and increments only available attempts', async () => {
  const tokenHash = await bcrypt.hash('111111', 4)
  const wrong = scriptedDatabase([
    [{ attempts: 1 }], [{ id: '701', email: 'synthetic.student@example.rw', email_verified: 0, is_archived: 0, email_verified_token_id: '991', email_verified_token_hash: tokenHash }], [],
  ])
  const wrongResult = await request('/api/auth/verify-email', { method: 'POST', env: SYNTHETIC_AUTH_ENV, getDatabase: () => wrong.database, body: { email: 'synthetic.student@example.rw', code: '222222' } })
  assert.equal(wrongResult.response.statusCode, 422)
  assert.equal((wrongResult.json as any).code, 'INVALID_CODE')
  assert.match(wrong.calls[2].text, /attempts = attempts \+ 1/)
  const expired = scriptedDatabase([[{ attempts: 1 }], [{ id: '701', email: 'synthetic.student@example.rw', email_verified: 0, is_archived: 0, email_verified_token_id: null, email_verified_token_hash: null }]])
  const expiredResult = await request('/api/auth/verify-email', { method: 'POST', env: SYNTHETIC_AUTH_ENV, getDatabase: () => expired.database, body: { email: 'synthetic.student@example.rw', code: '222222' } })
  assert.equal(expiredResult.response.statusCode, 422)
  assert.equal(expired.calls.length, 2)
})

test('resend verification enforces the cooldown without exposing a verification code', async () => {
  const fake = scriptedDatabase([
    [], [{ attempts: 1 }], [{ id: '701', email: 'synthetic.student@example.rw', email_verified: 0, is_archived: 0 }], [{ retry_after: 41 }],
  ])
  const { response, json } = await request('/api/auth/resend-verification', {
    method: 'POST', env: SYNTHETIC_AUTH_ENV, getDatabase: () => fake.database,
    headers: { 'idempotency-key': 'r'.repeat(64) }, body: { email: 'synthetic.student@example.rw', type: 'signup' },
  })
  assert.equal(response.statusCode, 429)
  assert.equal((json as any).code, 'RESEND_COOLDOWN')
  assert.equal((json as any).retryAfterSeconds, 41)
  assert.equal(fake.calls.some((call) => call.text.includes('INSERT INTO api_email_outbox')), false)
})

test('resend and reset requests queue encrypted codes; reset response is generic for unknown email', async () => {
  const resend = scriptedDatabase([
    [], [{ attempts: 1 }], [{ id: '701', email: 'synthetic.student@example.rw', email_verified: 0, is_archived: 0 }], [], [{ id: '812', status: 'queued' }],
  ])
  const resent = await request('/api/auth/resend-verification', {
    method: 'POST', env: SYNTHETIC_AUTH_ENV, getDatabase: () => resend.database,
    headers: { 'idempotency-key': 's'.repeat(64) }, body: { email: 'synthetic.student@example.rw' },
  })
  assert.equal(resent.response.statusCode, 202)
  assert.deepEqual(resent.json, { ok: true, message: 'If the account is eligible, an email request has been recorded.' })
  assert.equal(resend.calls[4].text.includes('AES'), false)
  assert.ok(resend.calls[4].params.some((value) => Buffer.isBuffer(value)))
  assert.equal(resend.calls[4].params.some((value) => typeof value === 'string' && /^\d{6}$/.test(value)), false)
  assert.match(resend.calls[4].text, /api_email_tokens/)
  const reset = scriptedDatabase([[], [{ attempts: 1 }], []])
  const resetResult = await request('/api/auth/request-password-reset', {
    method: 'POST', env: SYNTHETIC_AUTH_ENV, getDatabase: () => reset.database,
    headers: { 'idempotency-key': 't'.repeat(64) }, body: { email: 'missing.synthetic@example.rw' },
  })
  assert.equal(resetResult.response.statusCode, 202)
  assert.deepEqual(resetResult.json, { ok: true, message: 'If the account is eligible, an email request has been recorded.' })
  const replay = scriptedDatabase([[{ purpose: 'reset', status: 'failed', user_id: '701', email: 'missing.synthetic@example.rw' }]])
  const replayResult = await request('/api/auth/request-password-reset', {
    method: 'POST', env: SYNTHETIC_AUTH_ENV, getDatabase: () => replay.database,
    headers: { 'idempotency-key': 't'.repeat(64) }, body: { email: 'missing.synthetic@example.rw' },
  })
  assert.equal(replayResult.response.statusCode, 202)
  assert.deepEqual(replayResult.json, resetResult.json)
})

test('password reset validates the code, updates the hash, and invalidates sessions and tokens', async () => {
  const code = '627184'
  const tokenHash = await bcrypt.hash(code, 4)
  const fake = scriptedDatabase([
    [{ attempts: 1 }], [{ id: '701', email: 'synthetic.student@example.rw', is_archived: 0, reset_token_id: '992', reset_token_hash: tokenHash, reset_attempts: 0 }], [{ id: '701' }],
  ])
  const result = await request('/api/auth/reset-password', {
    method: 'POST', env: SYNTHETIC_AUTH_ENV, getDatabase: () => fake.database,
    body: { email: 'synthetic.student@example.rw', code, password: 'Synthetic-Reset-Password-42' },
  })
  assert.equal(result.response.statusCode, 200)
  assert.deepEqual(result.json, { ok: true })
  assert.match(fake.calls[2].text, /DELETE FROM api_sessions/)
  assert.match(fake.calls[2].text, /RETURNING s\.token_hash/)
  assert.doesNotMatch(fake.calls[2].text, /RETURNING s\.id/)
  assert.match(fake.calls[2].text, /DELETE FROM api_email_tokens/)
  assert.match(String(fake.calls[2].params[5]), /^\$2b\$12\$/)
  assert.equal(fake.calls[2].params.includes(code), false)
})

test('password reset rejects an incorrect or expired code without changing a password', async () => {
  const tokenHash = await bcrypt.hash('111111', 4)
  const wrong = scriptedDatabase([
    [{ attempts: 1 }], [{ id: '701', email: 'synthetic.student@example.rw', is_archived: 0, reset_token_id: '992', reset_token_hash: tokenHash }], [],
  ])
  const result = await request('/api/auth/reset-password', {
    method: 'POST', env: SYNTHETIC_AUTH_ENV, getDatabase: () => wrong.database,
    body: { email: 'synthetic.student@example.rw', code: '222222', password: 'Synthetic-Reset-Password-42' },
  })
  assert.equal(result.response.statusCode, 422)
  assert.equal((result.json as any).code, 'INVALID_CODE')
  assert.match(wrong.calls[2].text, /attempts = attempts \+ 1/)
  assert.equal(wrong.calls.some((call) => call.text.includes('UPDATE health SET password_hash')), false)
})

test('public course reads are restricted to published rows and use bound filter values', async () => {
  const fake = scriptedDatabase([[{ id: '44', title: 'Synthetic course', is_published: 1, image_url: '/uploads/images/0123456789abcdef0123456789abcdef.png', material_path: 'private/course-44.pdf', material_name: 'course.pdf' }]])
  const result = await request('/api/db/courses', {
    method: 'POST', getDatabase: () => fake.database,
    body: { op: 'select', select: 'id,title', filters: [{ field: 'title', op: 'eq', value: "x' OR 1=1 --" }], orderBy: { field: 'id', ascending: false }, limit: 20 },
  })
  assert.equal(result.response.statusCode, 200)
  assert.equal((result.json as any).data[0].id, '44')
  assert.equal((result.json as any).data[0].image_url, '/uploads/images/0123456789abcdef0123456789abcdef.png')
  assert.equal('material_path' in (result.json as any).data[0], false)
  assert.equal('material_name' in (result.json as any).data[0], false)
  assert.match(fake.calls[0].text, /t\."is_published" = 1/)
  assert.doesNotMatch(fake.calls[0].text, /material_path|password_hash/)
  assert.equal(fake.calls[0].text.includes("x' OR 1=1 --"), false)
  assert.ok(fake.calls[0].params.includes("x' OR 1=1 --"))
})

test('public course schedule reads exclude schedules for unpublished courses', async () => {
  const fake = scriptedDatabase([[]])
  const result = await request('/api/db/course_schedules', {
    method: 'POST', getDatabase: () => fake.database, body: { op: 'select', select: 'id,course_id' },
  })
  assert.equal(result.response.statusCode, 200)
  assert.match(fake.calls[0].text, /public_course\.is_published = 1/)
})

test('wildcard selections can include frontend nested relations and normalize their result shape', async () => {
  const token = '6'.repeat(64)
  const fake = scriptedDatabase([
    [syntheticAuthRow('ADMIN')],
    [{ id: '88', student_id: '701', course_id: '44', __rel_profiles_full_name: 'Synthetic Student', __rel_profiles_email: 'synthetic.student@example.rw', __rel_courses_title: 'Synthetic Course' }],
  ])
  const result = await request('/api/db/enrollments', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, getDatabase: () => fake.database,
    body: { op: 'select', select: '*, profiles(full_name,email), courses(title)' },
  })
  assert.equal(result.response.statusCode, 200)
  assert.match(fake.calls[1].text, /LEFT JOIN "health" rel_profiles/)
  assert.match(fake.calls[1].text, /LEFT JOIN "courses" rel_courses/)
  assert.deepEqual((result.json as any).data[0].profiles, { full_name: 'Synthetic Student', email: 'synthetic.student@example.rw' })
  assert.deepEqual((result.json as any).data[0].courses, { title: 'Synthetic Course' })
})

test('student reads are scoped to the authenticated owner and admin collections remain private', async () => {
  const token = 'a'.repeat(64)
  const ownerDb = scriptedDatabase([[syntheticAuthRow()], []])
  const owner = await request('/api/db/admission_applications', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, getDatabase: () => ownerDb.database,
    body: { op: 'select', select: 'id,user_id', filters: [{ field: 'user_id', op: 'eq', value: '888' }] },
  })
  assert.equal(owner.response.statusCode, 200)
  assert.match(ownerDb.calls[1].text, /t\."user_id" = \$2/)
  assert.deepEqual(ownerDb.calls[1].params, ['888', '701'])
  const healthDb = scriptedDatabase([[syntheticAuthRow()], [{ id: '701' }]])
  const health = await request('/api/db/health', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, getDatabase: () => healthDb.database,
    body: { op: 'select', select: 'id', filters: [{ field: 'email', op: 'eq', value: 'synthetic.student@example.rw' }] },
  })
  assert.equal(health.response.statusCode, 200)
  assert.match(healthDb.calls[1].text, /t."id" = \$2/)
  assert.deepEqual(healthDb.calls[1].params, ['synthetic.student@example.rw', '701'])
  const otherHealthDb = scriptedDatabase([[syntheticAuthRow()], []])
  const otherHealth = await request('/api/db/health', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, getDatabase: () => otherHealthDb.database,
    body: { op: 'select', select: 'id', filters: [{ field: 'id', op: 'eq', value: '999' }] },
  })
  assert.equal(otherHealth.response.statusCode, 200)
  assert.deepEqual(otherHealthDb.calls[1].params, ['999', '701'])
})

test('password hashes and file references are protected by the appropriate role and ownership rules', async () => {
  const token = '7'.repeat(64)
  const health = scriptedDatabase([[syntheticAuthRow('ADMIN')], []])
  const result = await request('/api/db/health', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, getDatabase: () => health.database,
    body: { op: 'select', select: '*' },
  })
  assert.equal(result.response.statusCode, 200)
  assert.doesNotMatch(health.calls[1].text, /password_hash|notes/)
  const adminPaths = await request('/api/db/courses', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, getDatabase: () => scriptedDatabase([[syntheticAuthRow('ADMIN')],[]]).database,
    body: { op: 'select', select: 'id,material_path' },
  })
  assert.equal(adminPaths.response.statusCode, 200)
  const studentPaths = await request('/api/db/courses', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, getDatabase: () => scriptedDatabase([[syntheticAuthRow('STUDENT')]]).database,
    body: { op: 'select', select: 'id,material_path' },
  })
  assert.equal(studentPaths.response.statusCode, 403)
  assert.equal((studentPaths.json as any).code, 'FORBIDDEN_FIELD')
})

test('public contact submission accepts only the insert allowlist and assigns initial status server-side', async () => {
  const env = { ...SYNTHETIC_AUTH_ENV }
  const fake = scriptedDatabase([
    [{ attempts: 1 }],
    [{ id: '77', name: 'Synthetic', email: 'synthetic@example.rw', subject: 'Question', message: 'Hello', status: 'NEW' }],
  ])
  const result = await request('/api/db/contact_messages', {
    method: 'POST', env, ip: '203.0.113.12', getDatabase: () => fake.database,
    body: { op: 'insert', values: { name: 'Synthetic', email: 'synthetic@example.rw', subject: 'Question', message: 'Hello' } },
  })
  assert.equal(result.response.statusCode, 201)
  assert.equal(fake.calls.length, 2)
  assert.match(fake.calls[1].text, /INSERT INTO "contact_messages"/)
  assert.ok(fake.calls[1].params.includes('NEW'))
  assert.equal(fake.calls[1].params.includes('203.0.113.12'), false)
  const forged = await request('/api/db/contact_messages', {
    method: 'POST', env, ip: '203.0.113.13', getDatabase: () => scriptedDatabase([]).database,
    body: { op: 'insert', values: { name: 'Synthetic', email: 'synthetic@example.rw', subject: 'Question', message: 'Hello', status: 'APPROVED' } },
  })
  assert.equal(forged.response.statusCode, 403)
})

test('student enrollment enforces identity, published course, schedule association and duplicate protection in one statement', async () => {
  const token = 'b'.repeat(64)
  const fake = scriptedDatabase([
    [syntheticAuthRow()], [{ attempts: 1 }],
    [{ id: '88', student_id: '701', course_id: '44', schedule_id: null, status: 'PENDING', application_note: null, created_at: '2026-01-02T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', __audit_count: 1, __course_available: true, __already_enrolled: false, __schedule_available: true }],
  ])
  const result = await request('/api/db/enrollments', {
    method: 'POST', env: SYNTHETIC_AUTH_ENV, ip: '203.0.113.14', headers: { authorization: `Bearer ${token}` }, getDatabase: () => fake.database,
    body: { op: 'insert', values: { student_id: '999', course_id: '44', application_note: 'Synthetic enrollment' } },
  })
  assert.equal(result.response.statusCode, 201)
  assert.equal((result.json as any).data.student_id, '701')
  assert.equal('__course_available' in (result.json as any).data, false)
  assert.equal(fake.calls[2].params[0], '701')
  assert.match(fake.calls[2].text, /SELECT NULL::numeric AS id WHERE \$3::numeric IS NULL/)
  assert.match(fake.calls[2].text, /course_id = \$2::numeric/)
  assert.match(fake.calls[2].text, /pg_advisory_xact_lock/)
  assert.match(fake.calls[2].text, /upper\(e\.status\) IN \('PENDING','APPROVED','WAITLISTED'\)/)
})

test('profile initialization is limited to the signed-in student and ignores client role/status claims', async () => {
  const token = 'c'.repeat(64)
  const fake = scriptedDatabase([
    [syntheticAuthRow()],
    [{ id: '701', email: 'synthetic.student@example.rw', first_name: 'Synthetic', last_name: 'Student', name: 'Synthetic Student', role: 'student', status: 'active', email_verified: 1, is_archived: 0, phone: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', age: null, gender: null, programme: null, location: null, district: null, province: null, student_number: null, profile_image: null, languages: null, identification_number: null, country: 'Rwanda' }],
  ])
  const result = await request('/api/db/profiles', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, getDatabase: () => fake.database,
    body: { op: 'insert', values: { id: '701', email: 'synthetic.student@example.rw', full_name: 'Synthetic Student', role: 'STUDENT', country: 'Rwanda', request_status: 'PENDING' } },
  })
  assert.equal(result.response.statusCode, 201)
  assert.match(fake.calls[1].text, /INSERT INTO student_profiles/)
  assert.match(fake.calls[1].text, /LEFT JOIN student_profiles sp ON sp\.user_id=account\.id/)
  assert.doesNotMatch(fake.calls[1].text, /profile\.age/)
  assert.match(fake.calls[1].text, /INSERT INTO audit_logs/)
  const adminClaim = await request('/api/db/profiles', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, getDatabase: () => scriptedDatabase([[syntheticAuthRow()]]).database,
    body: { op: 'insert', values: { id: '701', email: 'synthetic.student@example.rw', role: 'ADMIN' } },
  })
  assert.equal(adminClaim.response.statusCode, 403)
})

test('course update preserves unchanged stored file metadata and rejects attempts to replace it', async () => {
  const token = 'd'.repeat(64)
  const unchanged = scriptedDatabase([
    [syntheticAuthRow('ADMIN')], [{ material_path: 'private/course-44.pdf' }],
    [{path:'private/course-44.pdf',original_name:'course.pdf',mime:'application/pdf',size:'42',owner_id:'701',guest_hash:null}],
    [{ id: '44', title: 'Updated synthetic course', material_path: 'private/course-44.pdf', is_published: 1 }],
  ])
  const accepted = await request('/api/db/courses', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, getDatabase: () => unchanged.database,
    body: { op: 'update', filters: [{ field: 'id', op: 'eq', value: '44' }], updates: { id: '44', title: 'Updated synthetic course', material_path: 'private/course-44.pdf', created_at: '2025-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' } },
  })
  assert.equal(accepted.response.statusCode, 200)
  assert.equal((accepted.json as any).data.material_path, 'private/course-44.pdf')
  assert.equal(unchanged.calls.length, 4)
  assert.doesNotMatch(unchanged.calls[2].text.split(')\n      SELECT written')[0], /"material_path" =/)
  const changed = scriptedDatabase([[syntheticAuthRow('ADMIN')], [{ material_path: 'private/course-44.pdf' }], []])
  const rejected = await request('/api/db/courses', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, getDatabase: () => changed.database,
    body: { op: 'update', filters: [{ field: 'id', op: 'eq', value: '44' }], updates: { material_path: 'private/other.pdf' } },
  })
  assert.equal(rejected.response.statusCode, 422)
  assert.equal(changed.calls.length, 3)
})

test('admin course creation accepts legacy client timestamps but stores server-generated timestamps', async () => {
  const token = '5'.repeat(64)
  const fake = scriptedDatabase([
    [syntheticAuthRow('ADMIN')],
    [{ id: '45', title: 'Synthetic course', slug: 'synthetic-course', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }],
  ])
  const result = await request('/api/db/courses', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, getDatabase: () => fake.database,
    body: { op: 'insert', values: { title: 'Synthetic course', slug: 'synthetic-course', created_at: '2000-01-01T00:00:00Z', updated_at: '2000-01-01T00:00:00Z' } },
  })
  assert.equal(result.response.statusCode, 201)
  assert.match(fake.calls[1].text, /INSERT INTO "courses" \("title","slug"\)/)
  assert.equal(fake.calls[1].params.includes('2000-01-01T00:00:00Z'), false)
})

test('admin profile updates serialize last-admin checks without creating an empty student profile', async () => {
  const token = 'e'.repeat(64)
  const fake = scriptedDatabase([
    [syntheticAuthRow('ADMIN')], [{ id: '702', prior_role: 'STUDENT', active_admins: 2, last_admin_blocked: false }],
    [{ id: '702', first_name: 'Synthetic', last_name: 'Admin', name: 'Synthetic Admin', email: 'synthetic.admin@example.rw', role: 'admin', status: 'active', email_verified: 1, is_archived: 0, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', age: null, gender: null, programme: null, location: null, district: null, province: null, student_number: null, profile_image: null, languages: null, identification_number: null, country: null }],
  ])
  const result = await request('/api/db/profiles', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, getDatabase: () => fake.database,
    body: { op: 'update', filters: [{ field: 'id', op: 'eq', value: '702' }], updates: { id: '702', role: 'ADMIN', updated_at: '2026-01-02T00:00:00Z' } },
  })
  assert.equal(result.response.statusCode, 200)
  assert.match(fake.calls[1].text, /pg_advisory_xact_lock\(7281361\)/)
  assert.match(fake.calls[1].text, /FOR UPDATE/)
  assert.match(fake.calls[1].text, /SELECT NULL::numeric AS user_id WHERE FALSE/)
  assert.doesNotMatch(fake.calls[1].text, /INSERT INTO student_profiles/)
})

test('course deletes fail safely while schedule, enrollment, certificate or admission references exist', async () => {
  const token = 'f'.repeat(64)
  const fake = scriptedDatabase([[syntheticAuthRow('ADMIN')], [{ outcome: 'linked', id: null }]])
  const result = await request('/api/db/courses', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, getDatabase: () => fake.database,
    body: { op: 'delete', filters: [{ field: 'id', op: 'eq', value: '44' }] },
  })
  assert.equal(result.response.statusCode, 409)
  assert.equal((result.json as any).code, 'COURSE_IN_USE')
  assert.match(fake.calls[1].text, /admission_applications/)
})

test('database errors return stable safe JSON without exposing driver details', async () => {
  const fake = scriptedDatabase([[syntheticAuthRow()]])
  fake.database.query = async () => { throw Object.assign(new Error('synthetic private database detail'), { code: '23505' }) }
  const result = await request('/api/db/courses', {
    method: 'POST', headers: { authorization: `Bearer ${'1'.repeat(64)}` }, getDatabase: () => fake.database,
    body: { op: 'select', select: '*' },
  })
  assert.equal(result.response.statusCode, 500)
  assert.equal((result.json as any).code, 'INTERNAL_ERROR')
  assert.equal(JSON.stringify(result.json).includes('synthetic private database detail'), false)
})

test('admission lookup and certificate verification RPCs return only approved public fields', async () => {
  const env = { ...SYNTHETIC_AUTH_ENV }
  const admission = scriptedDatabase([
    [{ attempts: 1 }],
    [{ reference: 'CPGH-ADM-2026-0123456789ABCDEF', full_name: 'Synthetic Applicant', status: 'SUBMITTED', status_note: null, first_choice_title: 'Synthetic Course', second_choice_title: null, submitted_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }],
  ])
  const admissionResult = await request('/api/rpc/lookup_admission_application', {
    method: 'POST', env, ip: '203.0.113.15', getDatabase: () => admission.database,
    body: { p_reference: 'CPGH-ADM-2026-0123456789ABCDEF', p_email: 'synthetic@example.rw' },
  })
  assert.equal(admissionResult.response.statusCode, 200)
  assert.equal('id' in (admissionResult.json as any).data[0], false)
  assert.equal(admission.calls.length, 2)
  const certificate = scriptedDatabase([
    [{ attempts: 1 }], [{
      certificate_number: 'SYN-001', verification_code: 'VC-SYNTHETIC', holder_name: 'Synthetic Holder',
      course_title: 'Synthetic Course', issue_date: '2026-01-01', status: 'VALID',
      template_config: { heading: 'Certificate of Completion', showQr: true },
    }],
  ])
  const certificateResult = await request('/api/rpc/verify_certificate', {
    method: 'POST', env, ip: '203.0.113.16', getDatabase: () => certificate.database,
    body: { p_code: 'SYNTHETIC-CODE' },
  })
  assert.equal(certificateResult.response.statusCode, 200)
  const row = (certificateResult.json as any).data[0]
  assert.equal(row.certificate_number, 'SYN-001')
  assert.equal(row.verification_code, 'VC-SYNTHETIC')
  assert.equal(row.status, 'VALID')
  assert.deepEqual(row.template_config, { heading: 'Certificate of Completion', showQr: true })
  assert.equal('student_id' in row, false)
  assert.equal('file_path' in row, false)
  assert.match(certificate.calls[1].text, /certificate_templates/)
  assert.doesNotMatch(certificate.calls[1].text, /upper\\(c\\.status\\)='VALID'/)
  const revoked = scriptedDatabase([
    [{ attempts: 1 }], [{
      certificate_number: 'SYN-REVOKED', verification_code: 'VC-REVOKED', holder_name: 'Synthetic Holder',
      course_title: 'Synthetic Course', issue_date: '2026-01-01', status: 'REVOKED', template_config: {},
    }],
  ])
  const revokedResult = await request('/api/rpc/verify_certificate', {
    method: 'POST', env, ip: '203.0.113.17', getDatabase: () => revoked.database,
    body: { p_code: 'VC-REVOKED' },
  })
  assert.equal(revokedResult.response.statusCode, 200)
  assert.equal((revokedResult.json as any).data[0].status, 'REVOKED')
})

test('administrator certificate templates always save with unique QR enabled', async () => {
  const token = '7'.repeat(64)
  const fake = scriptedDatabase([[syntheticAuthRow('ADMIN')], [], [{ id: '00000000-0000-4000-8000-000000000001' }]])
  const result = await request('/api/admin/learning', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    env: { ...SYNTHETIC_AUTH_ENV },
    getDatabase: () => fake.database,
    body: {
      operation: 'save_template',
      course_id: '44',
      name: 'Synthetic QR template',
      template_config: { heading: 'Certificate of Completion', showQr: false },
      is_active: true,
    },
  })
  assert.equal(result.response.statusCode, 201)
  assert.deepEqual(JSON.parse(fake.calls[2].params[2] as string), { heading: 'Certificate of Completion', showQr: true })
})

test('audit RPC requires an administrator and always records the authenticated actor', async () => {
  const token = '9'.repeat(64)
  const fake = scriptedDatabase([[syntheticAuthRow('ADMIN')], []])
  const result = await request('/api/rpc/write_audit_log', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, getDatabase: () => fake.database,
    body: { p_action: 'UPDATE', p_entity: 'courses', p_entity_id: '44', p_actor_id: '999', p_metadata: { source: 'synthetic' } },
  })
  assert.equal(result.response.statusCode, 200)
  assert.match(fake.calls[1].text, /INSERT INTO audit_logs/)
  assert.equal(fake.calls[1].params[0], '701')
  assert.equal(fake.calls[1].params.includes('999'), false)
})

test('enabling public course material requires a stored document and unknown file references stay blocked', async () => {
  const token = '8'.repeat(64)
  const missing = scriptedDatabase([[syntheticAuthRow('ADMIN')], [{ material_path: null }]])
  const result = await request('/api/db/courses', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, getDatabase: () => missing.database,
    body: { op: 'update', filters: [{ field: 'id', op: 'eq', value: '44' }], updates: { is_material_public: true } },
  })
  assert.equal(result.response.statusCode, 422)
  assert.equal((result.json as any).code, 'MATERIAL_REQUIRED')
  assert.equal(missing.calls.length, 2)
  const create = scriptedDatabase([[syntheticAuthRow('ADMIN')]])
  const uploadAttempt = await request('/api/db/courses', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, getDatabase: () => create.database,
    body: { op: 'insert', values: { title: 'Synthetic new course', slug: 'synthetic-new-course', cover_path: 'private/fake.pdf' } },
  })
  assert.equal(uploadAttempt.response.statusCode, 422)
  assert.equal((uploadAttempt.json as any).code, 'INVALID_FILE_REFERENCE')
  assert.equal(create.calls.length, 1)
})


test('certificate backfill requires a submitted passing exam, not just a COMPLETED enrollment', async () => {
  const token = '6'.repeat(64)
  const fake = scriptedDatabase([
    [syntheticAuthRow('STUDENT')],
    [{ id: '701', email_verified: true, status: 'ACTIVE', name: 'Synthetic Student' }],
    [],
  ])
  const result = await request('/api/rpc/issue_eligible_certificates', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    env: SYNTHETIC_AUTH_ENV,
    getDatabase: () => fake.database,
    body: {},
  })
  assert.equal(result.response.statusCode, 200)
  assert.equal((result.json as any).count, 0)
  const issuanceSql = fake.calls[2]?.text ?? ''
  assert.match(issuanceSql, /JOIN LATERAL/)
  assert.match(issuanceSql, /ea\.passed=true/)
  assert.match(issuanceSql, /ea\.submitted_at IS NOT NULL/)
  assert.match(issuanceSql, /ea\.enrollment_id=e\.id/)
  assert.match(issuanceSql, /exam_attempt_id/)
  assert.match(issuanceSql, /ON CONFLICT \(student_id,course_id\) DO NOTHING/)
})


test('a passing final exam immediately issues one certificate tied to that submitted attempt', async () => {
  const token = '5'.repeat(64)
  const examId = '00000000-0000-4000-8000-000000000021'
  const attemptId = '00000000-0000-4000-8000-000000000022'
  const questionId = '00000000-0000-4000-8000-000000000023'
  const fake = scriptedDatabase([
    [syntheticAuthRow('STUDENT')],
    [{ id: '88', course_id: '44', status: 'APPROVED', price: '0' }],
    [{ total: 1, completed: 1 }],
    [{ id: examId, title: 'Final exam', pass_mark: '70', max_attempts: 3, duration_minutes: null }],
    [{ id: attemptId, attempt_number: 1, started_at: new Date().toISOString() }],
    [{ id: questionId, correct_answers: ['A'], points: 1 }],
    [{ id: attemptId }],
    [],
    [{ id: '901', certificate_number: 'CPGH-2026-SYNTHETIC', verification_code: 'VC-SYNTHETIC', issue_date: '2026-12-28', status: 'VALID' }],
  ])
  const result = await request('/api/learning', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    env: SYNTHETIC_AUTH_ENV,
    getDatabase: () => fake.database,
    body: { operation: 'submit_exam', enrollment_id: '88', exam_id: examId, attempt_id: attemptId, answers: { [questionId]: 'A' } },
  })
  assert.equal(result.response.statusCode, 200)
  const data = (result.json as any).data
  assert.equal(data.passed, true)
  assert.equal(data.score, 100)
  assert.equal(data.certificate.certificate_number, 'CPGH-2026-SYNTHETIC')
  assert.match(fake.calls[8].text, /INSERT INTO certificates/)
  assert.match(fake.calls[8].text, /exam_attempt_id/)
  assert.equal(fake.calls[8].params[2], attemptId)
})

test('a failing final exam does not create a certificate or complete the enrollment', async () => {
  const token = '4'.repeat(64)
  const examId = '00000000-0000-4000-8000-000000000031'
  const attemptId = '00000000-0000-4000-8000-000000000032'
  const questionId = '00000000-0000-4000-8000-000000000033'
  const fake = scriptedDatabase([
    [syntheticAuthRow('STUDENT')],
    [{ id: '88', course_id: '44', status: 'APPROVED', price: '0' }],
    [{ total: 1, completed: 1 }],
    [{ id: examId, title: 'Final exam', pass_mark: '70', max_attempts: 3, duration_minutes: null }],
    [{ id: attemptId, attempt_number: 1, started_at: new Date().toISOString() }],
    [{ id: questionId, correct_answers: ['A'], points: 1 }],
    [{ id: attemptId }],
  ])
  const result = await request('/api/learning', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    env: SYNTHETIC_AUTH_ENV,
    getDatabase: () => fake.database,
    body: { operation: 'submit_exam', enrollment_id: '88', exam_id: examId, attempt_id: attemptId, answers: { [questionId]: 'B' } },
  })
  assert.equal(result.response.statusCode, 200)
  assert.equal((result.json as any).data.passed, false)
  assert.equal((result.json as any).data.certificate, null)
  assert.equal(fake.calls.some(call => /INSERT INTO certificates/.test(call.text)), false)
  assert.equal(fake.calls.some(call => /UPDATE enrollments SET status='COMPLETED'/.test(call.text)), false)
})
