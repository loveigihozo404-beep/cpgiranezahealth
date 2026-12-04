import { createHash } from 'node:crypto'
import type { IncomingHttpHeaders } from 'node:http'
import { ApiError } from './errors.ts'
import type { Database } from './db.ts'

export interface AuthUser {
  id: string
  email: string
  role: 'ADMIN' | 'STUDENT'
  request_status: string
  email_verified: boolean
  is_archived: boolean
  profile: Record<string, unknown>
}

function databaseBoolean(value: number | boolean | string | null | undefined): boolean {
  return value === true || value === 1 || value === '1' || value === 't' || value === 'true'
}

export function parseBearerToken(headers: IncomingHttpHeaders | Record<string, string | string[] | undefined>): string | null {
  const authorization = headers.authorization
  if (typeof authorization !== 'string') return null
  const match = /^Bearer ([a-f0-9]{64})$/i.exec(authorization.trim())
  return match ? match[1].toLowerCase() : null
}

export async function authenticateBearer(
  headers: IncomingHttpHeaders | Record<string, string | string[] | undefined>,
  database: Database,
): Promise<AuthUser> {
  const token = parseBearerToken(headers)
  if (!token) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in to continue.')
  const tokenHash = createHash('sha256').update(token, 'utf8').digest('hex')
  const rows = await database.query<{
    id: string
    email: string
    first_name: string
    last_name: string
    name: string | null
    role: string
    status: string
    email_verified: number | boolean
    is_archived: number | boolean
    created_at: string
    updated_at: string
    age: number | null
    gender: string | null
    programme: string | null
    location: string | null
    district: string | null
    province: string | null
    student_number: string | null
    profile_image: string | null
    languages: string | null
    identification_number: string | null
    country: string | null
  }>(
    `SELECT h.id::text AS id, h.email, h.first_name, h.last_name, h.name,
            upper(h.role) AS role, upper(h.status) AS status,
            h.email_verified, h.is_archived, h.created_at, h.updated_at,
            sp.age, sp.gender, sp.programme, sp.location, sp.district,
            sp.province, sp.student_number, sp.profile_image, sp.languages,
            sp.identification_number, sp.country
       FROM api_sessions s
       JOIN health h ON h.id = s.user_id
       LEFT JOIN student_profiles sp ON sp.user_id = h.id
      WHERE s.token_hash = $1
        AND s.expires_at > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
        AND h.email_verified = 1
        AND COALESCE(h.is_archived, 0) = 0
        AND upper(h.status) IN ('ACTIVE', 'APPROVED')
        AND upper(h.role) IN ('ADMIN', 'STUDENT')
      LIMIT 1`,
    [tokenHash],
  )
  const row = rows[0]
  if (!row) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in to continue.')
  const role = row.role.toUpperCase()
  if (role !== 'ADMIN' && role !== 'STUDENT') throw new ApiError(403, 'INVALID_ROLE', 'This account does not have an allowed role.')
  const user: AuthUser = {
    id: String(row.id),
    email: row.email,
    role,
    request_status: row.status.toUpperCase(),
    email_verified: databaseBoolean(row.email_verified),
    is_archived: databaseBoolean(row.is_archived),
    profile: {
      id: String(row.id),
      full_name: row.name || `${row.first_name} ${row.last_name}`.trim(),
      email: row.email,
      role,
      request_status: row.status.toUpperCase(),
      email_verified: databaseBoolean(row.email_verified),
      created_at: row.created_at,
      updated_at: row.updated_at,
      age: row.age,
      sex: row.gender,
      diploma: row.programme,
      residence: row.location,
      address: row.district,
      country: row.country || (row.province ? 'Rwanda' : null),
      student_number: row.student_number,
      avatar_url: row.profile_image,
      avatar_path: row.profile_image,
      languages: row.languages,
      identification_number: row.identification_number,
      is_archived: databaseBoolean(row.is_archived),
      first_name: row.first_name,
      last_name: row.last_name,
    },
  }
  return user
}
