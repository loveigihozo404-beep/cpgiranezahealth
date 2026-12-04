import { ApiError } from './errors.ts'

export type Environment = Record<string, string | undefined>

export interface ApiConfig {
  databaseUrl: string | null
  allowedOrigins: ReadonlySet<string>
  sessionDays: number
}

const DEFAULT_ORIGINS = [
  'https://cpgiranezahealth.rw',
  'http://127.0.0.1:5175',
  'http://localhost:5175',
  'http://127.0.0.1:5173',
  'http://localhost:5173',
]

function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '127.0.0.1' || hostname === '[::1]'
}

function parseAllowedOrigins(raw: string | undefined, env?: Environment): Set<string> {
  const values = raw === undefined ? DEFAULT_ORIGINS : raw.split(',').map((part) => part.trim()).filter(Boolean)
  const origins = new Set<string>()
  for (const value of values) {
    let parsed: URL
    try {
      parsed = new URL(value)
    } catch {
      throw new ApiError(500, 'INVALID_SERVER_CONFIGURATION', 'The API origin configuration is invalid.')
    }
    if (
      value === '*'
      || parsed.origin !== value.replace(/\/$/, '')
      || parsed.username !== ''
      || parsed.password !== ''
      || !['http:', 'https:'].includes(parsed.protocol)
      || (parsed.protocol === 'http:' && !isLoopback(parsed.hostname))
    ) {
      throw new ApiError(500, 'INVALID_SERVER_CONFIGURATION', 'The API origin configuration is invalid.')
    }
    origins.add(parsed.origin)
  }
  if (env) addVercelPreviewOrigins(origins, env)
  return origins
}

function addVercelPreviewOrigins(origins: Set<string>, env: Environment): void {
  if (env.VERCEL_ENV?.trim().toLowerCase() !== 'preview' || env.VERCEL?.trim() !== '1') return

  for (const variable of ['VERCEL_URL', 'VERCEL_BRANCH_URL'] as const) {
    const hostname = env[variable]?.trim().toLowerCase()
    if (!hostname) continue

    let parsed: URL
    try {
      parsed = new URL(`https://${hostname}`)
    } catch {
      throw new ApiError(500, 'INVALID_SERVER_CONFIGURATION', 'The Vercel Preview origin configuration is invalid.')
    }
    if (
      parsed.protocol !== 'https:'
      || parsed.hostname !== hostname
      || parsed.username !== ''
      || parsed.password !== ''
      || parsed.port !== ''
      || parsed.pathname !== '/'
      || parsed.search !== ''
      || parsed.hash !== ''
      || !parsed.hostname.endsWith('.vercel.app')
    ) {
      throw new ApiError(500, 'INVALID_SERVER_CONFIGURATION', 'The Vercel Preview origin configuration is invalid.')
    }
    origins.add(parsed.origin)
  }
}

export function readApiConfig(env: Environment = process.env): ApiConfig {
  const daysRaw = env.CPGH_SESSION_DAYS?.trim()
  const sessionDays = daysRaw === undefined || daysRaw === '' ? 7 : Number(daysRaw)
  if (!Number.isInteger(sessionDays) || sessionDays < 1 || sessionDays > 30) {
    throw new ApiError(500, 'INVALID_SERVER_CONFIGURATION', 'The API session configuration is invalid.')
  }
  return {
    databaseUrl: env.SUPABASE_DATABASE_URL?.trim() || env.DATABASE_URL?.trim() || null,
    allowedOrigins: parseAllowedOrigins(env.CPGH_ALLOWED_ORIGINS, env),
    sessionDays,
  }
}

export function requireDatabaseUrl(env: Environment = process.env): string {
  const supabaseConfigured = env.SUPABASE_DATABASE_URL?.trim()
  const configured = supabaseConfigured || env.DATABASE_URL?.trim()
  if (!configured) {
    throw new ApiError(503, 'DATABASE_NOT_CONFIGURED', 'The API database is not configured.')
  }
  let parsed: URL
  try {
    parsed = new URL(configured)
  } catch {
    throw new ApiError(503, 'DATABASE_CONFIGURATION_INVALID', 'The API database configuration is invalid.')
  }
  if (
    !['postgres:', 'postgresql:'].includes(parsed.protocol)
    || !parsed.hostname
    || !parsed.username
    || !parsed.password
  ) {
    throw new ApiError(503, 'DATABASE_CONFIGURATION_INVALID', 'The API database configuration is invalid.')
  }
  const vercelEnvironment = env.VERCEL_ENV?.toLowerCase()
  const deployed = ['preview', 'production'].includes(vercelEnvironment ?? '')
    || (env.VERCEL === '1' && vercelEnvironment !== 'development')
  const hostname = parsed.hostname.toLowerCase()
  const loopback = isLoopback(hostname)
    || /^127(?:\.\d{1,3}){3}$/.test(hostname)
    || hostname === '0.0.0.0'
    || hostname === '[::]'
  if (deployed && loopback) {
    throw new ApiError(503, 'DATABASE_CONFIGURATION_INVALID', 'A hosted PostgreSQL database is required in deployed environments.')
  }
  if (vercelEnvironment === 'preview' && supabaseConfigured) {
    const expectedHost = env.CPGH_SUPABASE_DATABASE_HOST?.trim().toLowerCase() ?? ''
    const expectedDatabase = env.CPGH_SUPABASE_DATABASE_NAME?.trim() ?? ''
    const expectedUser = env.CPGH_SUPABASE_DATABASE_USER?.trim() ?? ''
    let databaseName = ''
    let databaseUser = ''
    try {
      databaseName = decodeURIComponent(parsed.pathname.replace(/^[/]+/, ''))
      databaseUser = decodeURIComponent(parsed.username)
    } catch {
      throw new ApiError(503, 'DATABASE_CONFIGURATION_INVALID', 'The Supabase Preview database configuration is invalid.')
    }
    if (
      !expectedHost
      || hostname !== expectedHost
      || (!hostname.endsWith('.supabase.com') && !hostname.endsWith('.supabase.co'))
      || !expectedDatabase
      || databaseName !== expectedDatabase
      || !expectedUser
      || databaseUser !== expectedUser
    ) {
      throw new ApiError(503, 'DATABASE_CONFIGURATION_INVALID', 'The Preview database target does not match its isolated Supabase configuration.')
    }
  } else if (vercelEnvironment === 'preview') {
    const expectedHost = env.CPGH_PREVIEW_DATABASE_HOST?.trim().toLowerCase() ?? ''
    const expectedDatabase = env.CPGH_PREVIEW_DATABASE_NAME?.trim() ?? ''
    const expectedUser = env.CPGH_PREVIEW_DATABASE_USER?.trim() ?? ''
    let databaseName = ''
    let databaseUser = ''
    try {
      databaseName = decodeURIComponent(parsed.pathname.replace(/^[/]+/, ''))
      databaseUser = decodeURIComponent(parsed.username)
    } catch {
      throw new ApiError(503, 'DATABASE_CONFIGURATION_INVALID', 'The Preview database configuration is invalid.')
    }
    if (
      !hostname.endsWith('.neon.tech')
      || !expectedHost
      || hostname !== expectedHost
      || !expectedDatabase.toLowerCase().includes('preview')
      || databaseName !== expectedDatabase
      || !expectedUser.startsWith('cpgh_preview_')
      || databaseUser !== expectedUser
    ) {
      throw new ApiError(503, 'DATABASE_CONFIGURATION_INVALID', 'The Preview database target does not match its isolated Neon configuration.')
    }
  }
  return configured
}

export function requireRateLimitKey(env: Environment = process.env): string {
  const key = env.CPGH_RATE_LIMIT_KEY ?? ''
  if (Buffer.byteLength(key, 'utf8') < 32) {
    throw new ApiError(503, 'RATE_LIMIT_NOT_CONFIGURED', 'The API rate limiter is not configured.')
  }
  return key
}

export function validateRuntimeEnvironment(env: Environment = process.env): { valid: boolean; missing: string[] } {
  const missing: string[] = []
  try {
    requireDatabaseUrl(env)
  } catch {
    missing.push('DATABASE_URL')
  }
  try {
    requireRateLimitKey(env)
  } catch {
    missing.push('CPGH_RATE_LIMIT_KEY')
  }
  return { valid: missing.length === 0, missing }
}
