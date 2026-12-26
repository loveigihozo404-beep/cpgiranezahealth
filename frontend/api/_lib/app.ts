import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { ApiError, safeErrorResponse } from './errors.ts'
import { readApiConfig, type Environment } from './env.ts'
import { getDatabase, type Database } from './db.ts'
import { normalizeApiPath, resolveRoute } from './routes.ts'
import { handleAuthRoute } from './auth-service.ts'
import { handleDatabaseRoute, handleRpcRoute } from './business-service.ts'
import { handleStorageRoute } from './storage-service.ts'
import { handleEmailWorkerRoute } from './email-worker.ts'
import { handleGetPaidWebhook, handlePaymentCreate, handlePaymentStatus } from './payment-service.ts'

export type ApiRequest = IncomingMessage & { body?: unknown; rawBody?: Buffer | string; ip?: string }
export type ApiResponse = ServerResponse

export interface ApiDependencies {
  env?: Environment
  getDatabase?: (env: Environment) => Database | Promise<Database>
  logger?: (entry: Record<string, unknown>) => void
  requestId?: () => string
}

function sendJson(response: ApiResponse, status: number, body: Record<string, unknown>, head = false): void {
  response.statusCode = status
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Cache-Control', 'no-store')
  const serialized = JSON.stringify(body)
  response.setHeader('Content-Length', Buffer.byteLength(serialized, 'utf8'))
  response.end(head ? undefined : serialized)
}

function isAllowedOrigin(origin: string | undefined, allowedOrigins: ReadonlySet<string>): boolean {
  return !origin || allowedOrigins.has(origin)
}

async function ensureRequestBody(request: ApiRequest): Promise<void> {
  if (request.body !== undefined || !['POST', 'PUT', 'PATCH'].includes((request.method ?? '').toUpperCase())) return
  const stream = request as IncomingMessage & AsyncIterable<Buffer | Uint8Array | string>
  if (typeof stream[Symbol.asyncIterator] !== 'function') return
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > 1_048_576) throw new ApiError(413, 'REQUEST_TOO_LARGE', 'The request body is too large.')
    chunks.push(buffer)
  }
  const rawBody = Buffer.concat(chunks)
  request.rawBody = rawBody
  if (!rawBody.length) return
  const contentType = String(request.headers['content-type'] ?? '').toLowerCase()
  if (contentType.includes('application/json')) {
    try {
      request.body = JSON.parse(rawBody.toString('utf8')) as unknown
    } catch {
      throw new ApiError(400, 'INVALID_JSON', 'Request body must be valid JSON.')
    }
  } else {
    request.body = rawBody
  }
}

function safeOriginParts(value: string): { scheme: string; hostname: string; port: string } | null {
  try {
    const parsed = new URL(value)
    if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) return null
    return {
      scheme: parsed.protocol.slice(0, -1),
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? '443' : '80'),
    }
  } catch {
    return null
  }
}

function logPreviewOriginMismatch(
  env: Environment,
  logger: (entry: Record<string, unknown>) => void,
  originHeaderPresent: boolean,
  origin: string | undefined,
  allowedOrigins: ReadonlySet<string>,
): void {
  if ((env.VERCEL_ENV ?? '').trim().toLowerCase() !== 'preview') return

  const normalizedConfiguredOrigins = [...allowedOrigins]
    .map(safeOriginParts)
    .filter((value): value is NonNullable<typeof value> => value !== null)

  try {
    logger({
      event: 'preview_origin_validation_failed',
      originHeaderPresent,
      parsedOrigin: origin ? safeOriginParts(origin) : null,
      allowedOriginsConfigured: env.CPGH_ALLOWED_ORIGINS !== undefined,
      normalizedConfiguredOrigins,
      comparisonMatched: origin !== undefined && allowedOrigins.has(origin),
      deploymentEnvironment: 'preview',
    })
  } catch {
    // Diagnostics must never change the deny decision or the response.
  }
}

function setCorsHeaders(response: ApiResponse, origin: string | undefined, allowedOrigins: ReadonlySet<string>): void {
  response.setHeader('Vary', 'Origin')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('Referrer-Policy', 'no-referrer')
  response.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS')
  response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Upload-Token, Idempotency-Key, Range')
  response.setHeader('Access-Control-Expose-Headers', 'Accept-Ranges, Content-Length, Content-Range, Content-Disposition')
  response.setHeader('Access-Control-Max-Age', '600')
  if (origin && allowedOrigins.has(origin)) response.setHeader('Access-Control-Allow-Origin', origin)
}

function safeRouteName(path: string): string {
  return resolveRoute(path)?.name ?? 'unmatched'
}

export function createApiHandler(dependencies: ApiDependencies = {}) {
  const env = dependencies.env ?? process.env
  const dbFactory = dependencies.getDatabase ?? ((source: Environment) => getDatabase(source))
  const logger = dependencies.logger ?? ((entry: Record<string, unknown>) => console.error(JSON.stringify(entry)))
  const createRequestId = dependencies.requestId ?? randomUUID

  return async (request: ApiRequest, response: ApiResponse): Promise<void> => {
    const requestId = createRequestId()
    const method = (request.method ?? 'GET').toUpperCase()
    const originHeader = request.headers.origin
    const origin = typeof originHeader === 'string' ? originHeader : undefined
    const path = normalizeApiPath(request.url)
    response.setHeader('X-Request-Id', requestId)

    try {
      const config = readApiConfig(env)
      setCorsHeaders(response, origin, config.allowedOrigins)
      if (!isAllowedOrigin(origin, config.allowedOrigins)) {
        logPreviewOriginMismatch(
          env,
          logger,
          originHeader !== undefined,
          origin,
          config.allowedOrigins,
        )
        throw new ApiError(403, 'FORBIDDEN_ORIGIN', 'Origin is not allowed.')
      }
      if (method === 'OPTIONS') {
        response.statusCode = 204
        response.end()
        return
      }
      if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
        response.setHeader('Allow', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS')
        throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'This request method is not supported.')
      }
      if (!path) throw new ApiError(400, 'INVALID_PATH', 'The API path is invalid.')
      const route = resolveRoute(path)
      if (!route) throw new ApiError(404, 'NOT_FOUND', 'API endpoint not found.')
      if (!route.methods.includes(method)) {
        response.setHeader('Allow', `${route.methods.join(', ')}, OPTIONS`)
        throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Use a supported request method for this endpoint.')
      }
      await ensureRequestBody(request)
      if (route.name === 'api-root') {
        sendJson(response, 200, {
          ok: true,
          service: 'CP Giraneza Health API',
          phase: 6,
          status: 'frontend-integrated',
          health: '/api/health',
          requestId,
        }, method === 'HEAD')
        return
      }
      if (route.name === 'health') {
        try {
          const database = await dbFactory(env)
          const rows = await database.query<{ ok: number }>('SELECT 1 AS ok')
          if (Number(rows[0]?.ok) !== 1) throw new Error('Health probe returned no result.')
        } catch (error) {
          const detail = error instanceof Error ? error : new Error('Unknown database error')
          logger({
            event: 'api_database_probe_failed',
            requestId,
            errorName: detail.name,
            errorCode: typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : 'UNKNOWN',
            errorMessage: detail.message.replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[redacted-connection]').slice(0, 240),
          })
          throw new ApiError(503, 'DATABASE_UNAVAILABLE', 'The API database is not ready.')
        }
        sendJson(response, 200, { ok: true, service: 'CP Giraneza Health API', database: 'connected', requestId }, method === 'HEAD')
        return
      }
      if (route.name.startsWith('auth/') && route.implemented) {
        const database = await dbFactory(env)
        const result = await handleAuthRoute(route.name.slice('auth/'.length), request, database, env, config.sessionDays)
        sendJson(response, result.status, result.body, method === 'HEAD')
        return
      }
      if (route.name === 'db-table' || route.name === 'rpc') {
        const database = await dbFactory(env)
        const table = /^\/db\/([a-z_]+)$/.exec(path)?.[1]
        const functionName = /^\/rpc\/([a-z_]+)$/.exec(path)?.[1]
        const result = route.name === 'db-table' && table
          ? await handleDatabaseRoute(table, request, database, env)
          : route.name === 'rpc' && functionName
            ? await handleRpcRoute(functionName, request, database, env)
            : null
        if (!result) throw new ApiError(400, 'INVALID_PATH', 'The API path is invalid.')
        sendJson(response, result.status, result.body, method === 'HEAD')
        return
      }
      if (['files','course-material','uploads-images','uploads-videos','legacy-image-media','legacy-video-media'].includes(route.name)) {
        const database = await dbFactory(env)
        await handleStorageRoute(route.name, request, response, database, env)
        return
      }
      if (route.name === 'email-worker') {
        const database = await dbFactory(env)
        await handleEmailWorkerRoute(request, response, database, env)
        return
      }
      if (route.name === 'getpaid-webhook') {
        const database = await dbFactory(env)
        const result = await handleGetPaidWebhook(request, database, env)
        sendJson(response, result.status, result.body, method === 'HEAD')
        return
      }
      if (route.name === 'payment-create' || route.name === 'payment-status') {
        const database = await dbFactory(env)
        const result = route.name === 'payment-create'
          ? await handlePaymentCreate(request, database, env)
          : await handlePaymentStatus(request, database)
        sendJson(response, result.status, result.body, method === 'HEAD')
        return
      }
      if (route.name === 'unknown-db-table') throw new ApiError(404, 'UNKNOWN_TABLE', 'This data collection is not available.')
      if (route.name === 'unknown-rpc') throw new ApiError(404, 'UNKNOWN_FUNCTION', 'This API function is not available.')
      throw new ApiError(501, 'NOT_IMPLEMENTED', 'This recognized API route is not implemented.')
    } catch (error) {
      const safe = safeErrorResponse(error, requestId)
      if (safe.status >= 500) {
        const detail = error instanceof Error ? error : new Error('Unknown API error')
        const databaseCode = typeof (error as { code?: unknown })?.code === 'string'
          ? (error as { code: string }).code
          : 'UNKNOWN'
        logger({
          event: 'api_request_failed',
          requestId,
          method,
          route: safeRouteName(path),
          code: safe.body.code,
          errorName: detail.name,
          databaseCode,
          errorMessage: detail.message
            .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[redacted-connection]')
            .replace(/password\s*[=:]\s*[^\s,;]+/gi, 'password=[redacted]')
            .slice(0, 300),
        })
      }
      if (safe.body.retryAfterSeconds !== undefined) response.setHeader('Retry-After', safe.body.retryAfterSeconds)
      sendJson(response, safe.status, safe.body, method === 'HEAD')
    }
  }
}
