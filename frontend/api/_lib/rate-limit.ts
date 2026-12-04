import { createHmac } from 'node:crypto'
import { ApiError } from './errors.ts'
import { requireRateLimitKey, type Environment } from './env.ts'
import type { Database } from './db.ts'

const RATE_LIMIT_SQL = `INSERT INTO api_action_limits (identity_hash, window_start, attempts)
VALUES ($1, to_timestamp($2::double precision)::timestamp, 1)
ON CONFLICT (identity_hash) DO UPDATE SET
  attempts = CASE WHEN api_action_limits.window_start <> EXCLUDED.window_start
                  THEN 1 ELSE api_action_limits.attempts + 1 END,
  window_start = EXCLUDED.window_start
RETURNING attempts`

export async function consumeRateLimit(
  database: Database,
  env: Environment,
  scope: string,
  identity: string,
  limit: number,
  windowSeconds: number,
  nowMs = Date.now(),
): Promise<{ remaining: number; resetAt: number }> {
  if (!/^[a-z0-9:_-]{1,64}$/i.test(scope) || identity.length < 1 || identity.length > 512) {
    throw new ApiError(400, 'INVALID_RATE_LIMIT_KEY', 'The rate-limit identity is invalid.')
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 100_000 || !Number.isInteger(windowSeconds) || windowSeconds < 1 || windowSeconds > 86_400) {
    throw new ApiError(500, 'INVALID_SERVER_CONFIGURATION', 'The API rate-limit configuration is invalid.')
  }
  const key = requireRateLimitKey(env)
  const digest = createHmac('sha256', key).update(`${scope}\n${identity}`, 'utf8').digest('hex')
  const nowSeconds = Math.floor(nowMs / 1000)
  const bucketStart = Math.floor(nowSeconds / windowSeconds) * windowSeconds
  const rows = await database.query<{ attempts: number | string }>(RATE_LIMIT_SQL, [digest, bucketStart])
  if (!rows[0]) throw new ApiError(503, 'RATE_LIMIT_UNAVAILABLE', 'Request protection is temporarily unavailable.')
  const attempts = Number(rows[0].attempts)
  if (!Number.isSafeInteger(attempts) || attempts < 1) {
    throw new ApiError(503, 'RATE_LIMIT_UNAVAILABLE', 'Request protection is temporarily unavailable.')
  }
  const resetAt = bucketStart + windowSeconds
  if (attempts > limit) {
    throw new ApiError(429, 'RATE_LIMITED', 'Too many requests. Wait and try again.', Math.max(1, resetAt - nowSeconds))
  }
  return { remaining: Math.max(0, limit - attempts), resetAt }
}

export function rateLimitStatementForTests(): string {
  return RATE_LIMIT_SQL
}
