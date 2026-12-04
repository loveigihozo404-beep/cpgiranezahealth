import { neon, type NeonQueryFunction } from '@neondatabase/serverless'
import { Pool } from 'pg'
import { requireDatabaseUrl, type Environment } from './env.ts'

export type QueryRow = Record<string, unknown>
type NeonSql = NeonQueryFunction<false, false>

export interface Database {
  query<Row extends QueryRow = QueryRow>(text: string, params?: readonly unknown[]): Promise<Row[]>
}

export function createDatabaseClient(
  connectionString: string,
  driverFactory: (url: string) => NeonSql = (url) => neon(url),
): Database {
  const sql = driverFactory(connectionString)
  return {
    async query<Row extends QueryRow = QueryRow>(text: string, params: readonly unknown[] = []): Promise<Row[]> {
      if (typeof text !== 'string' || text.trim() === '' || text.length > 100_000) {
        throw new TypeError('Invalid internal SQL statement.')
      }
      if (!Array.isArray(params) || params.length > 500) {
        throw new TypeError('Invalid SQL parameter list.')
      }
      const rows = await sql.query(text, [...params])
      return rows as Row[]
    },
  }
}

function createSupabasePool(connectionString: string): Pool {
  // Temporary compatibility mode is deliberately restricted to Vercel Preview.
  // TLS encryption remains enabled, but the server certificate is not verified.
  // Replace this with the official Supabase CA and rejectUnauthorized: true.
  const allowUnverifiedPreviewTls =
    process.env.VERCEL_ENV === 'preview' &&
    process.env.CPGH_SUPABASE_TLS_ALLOW_UNVERIFIED === 'true'

  if (!allowUnverifiedPreviewTls) {
    return new Pool({
      connectionString,
      max: 4,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
      allowExitOnIdle: true,
    })
  }

  // pg-connection-string SSL query options override the explicit ssl object.
  // Remove them so the Pool's explicit TLS configuration is authoritative.
  const parsedUrl = new URL(connectionString)
  for (const key of ['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'uselibpqcompat']) {
    parsedUrl.searchParams.delete(key)
  }

  return new Pool({
    connectionString: parsedUrl.toString(),
    ssl: { rejectUnauthorized: false },
    max: 4,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
    allowExitOnIdle: true,
  })
}

export function createSupabaseDatabaseClient(
  connectionString: string,
  poolFactory = (url: string) => createSupabasePool(url),
): Database {
  const pool = poolFactory(connectionString)
  return {
    async query<Row extends QueryRow = QueryRow>(text: string, params: readonly unknown[] = []): Promise<Row[]> {
      if (typeof text !== 'string' || text.trim() === '' || text.length > 100_000) {
        throw new TypeError('Invalid internal SQL statement.')
      }
      if (!Array.isArray(params) || params.length > 500) {
        throw new TypeError('Invalid SQL parameter list.')
      }
      const result = await pool.query(text, [...params])
      return result.rows as Row[]
    },
  }
}

let cachedUrl: string | undefined
let cachedDatabase: Database | undefined

export function getDatabase(env: Environment = process.env): Database {
  const url = requireDatabaseUrl(env)
  if (!cachedDatabase || cachedUrl !== url) {
    cachedDatabase = env.SUPABASE_DATABASE_URL?.trim()
      ? createSupabaseDatabaseClient(url)
      : createDatabaseClient(url)
    cachedUrl = url
  }
  return cachedDatabase
}
