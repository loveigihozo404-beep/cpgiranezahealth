import { uploadDirectFile } from './directUpload'

const configuredApiBase = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim()
const localApiDriver = ((import.meta.env.VITE_API_DRIVER as string | undefined)?.trim().toLowerCase() || 'mariadb')
const API_BASE = configuredApiBase
  || (import.meta.env.DEV && localApiDriver === 'postgres'
    ? 'http://127.0.0.1:4002/api'
    : import.meta.env.DEV ? 'http://127.0.0.1:4001/api' : '/api')
const AUTH_STORAGE_KEY = 'cpgh_session'
const AUTH_REQUEST_KEY = 'cpgh_auth_idempotency'
const authIdempotencyKeys = new Map<string, string>()
const DEFAULT_API_TIMEOUT_MS = 15000
const API_TIMEOUT_MS = (() => {
  const configured = Number(import.meta.env.VITE_API_TIMEOUT_MS)
  return Number.isFinite(configured) && configured >= 1000 && configured <= 300000
    ? configured
    : DEFAULT_API_TIMEOUT_MS
})()

export class ApiRequestError extends Error {
  code?: string
  retryAfterSeconds?: number

  constructor(message: string, code?: string, retryAfterSeconds?: number) {
    super(message)
    this.name = 'ApiRequestError'
    this.code = code
    this.retryAfterSeconds = retryAfterSeconds
  }
}

export function getAuthIdempotencyKey(action: string, email: string): string {
  const normalizedEmail = email.trim().toLowerCase()
  const cacheKey = `${action}\n${normalizedEmail}`
  const cachedKey = authIdempotencyKeys.get(cacheKey)
  if (cachedKey) return cachedKey
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(AUTH_REQUEST_KEY) || 'null')
    if (
      stored?.action === action
      && stored?.email === normalizedEmail
      && typeof stored?.key === 'string'
      && /^[a-f0-9]{64}$/.test(stored.key)
    ) {
      authIdempotencyKeys.set(cacheKey, stored.key)
      return stored.key
    }
  } catch {
    // Generate a new request key if session storage is unavailable or invalid.
  }

  const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('')
  authIdempotencyKeys.set(cacheKey, key)
  try {
    window.sessionStorage.setItem(AUTH_REQUEST_KEY, JSON.stringify({ action, email: normalizedEmail, key }))
  } catch {
    // The request remains protected from duplicate accounts by the backend's email claim.
  }
  return key
}

function clearAuthIdempotencyKey(action: string, email: string): void {
  const normalizedEmail = email.trim().toLowerCase()
  authIdempotencyKeys.delete(`${action}\n${normalizedEmail}`)
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(AUTH_REQUEST_KEY) || 'null')
    if (stored?.action === action && stored?.email === normalizedEmail) {
      window.sessionStorage.removeItem(AUTH_REQUEST_KEY)
    }
  } catch {
    // Session storage is optional; the server remains the source of truth.
  }
}

export function getUploadToken(): string {
  let token = window.sessionStorage.getItem('cpgh_upload_token')
  if (!token) { token = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join(''); window.sessionStorage.setItem('cpgh_upload_token', token) }
  return token
}
export async function privateFileUrl(bucket: string, path: string): Promise<string> {
  const session = readStoredSession()
  const headers: Record<string,string> = { 'X-Upload-Token': getUploadToken() }
  if (session?.access_token) headers.Authorization = 'Bearer ' + session.access_token
  const response = await fetch(API_BASE + '/files?bucket=' + encodeURIComponent(bucket) + '&path=' + encodeURIComponent(path), { headers })
  if (!response.ok) throw new Error('File is unavailable or access was denied.')
  const url = URL.createObjectURL(await response.blob())
  window.setTimeout(() => URL.revokeObjectURL(url), 300000)
  return url
}

export type CourseMaterialInfo = {
  available: boolean
  restricted?: boolean
  name?: string
  type?: string
  size?: number
  canPreview?: boolean
}

export async function getCourseMaterialInfo(slug: string): Promise<CourseMaterialInfo> {
  return apiFetch(`/course-material?slug=${encodeURIComponent(slug)}&info=1`)
}

export async function fetchCourseMaterialFile(slug: string, download = false): Promise<Blob> {
  const session = readStoredSession()
  const headers = new Headers()
  if (session?.access_token) headers.set('Authorization', `Bearer ${String(session.access_token)}`)
  const response = await fetch(`${API_BASE}/course-material?slug=${encodeURIComponent(slug)}&download=${download ? '1' : '0'}`, { headers })
  if (!response.ok) {
    let message = 'Course material is unavailable or access was denied.'
    let code: string | undefined
    try {
      const body = await response.json()
      if (typeof body?.error === 'string') message = body.error
      if (typeof body?.code === 'string') code = body.code
    } catch {
      // Keep a safe message if the server did not return JSON.
    }
    throw new ApiRequestError(message, code)
  }
  return response.blob()
}

function readStoredSession() {
  try {
    const raw = window.localStorage.getItem(AUTH_STORAGE_KEY)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function writeStoredSession(session: Record<string, unknown> | null) {
  try {
    if (!session) {
      window.localStorage.removeItem(AUTH_STORAGE_KEY)
      return
    }
    window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session))
  } catch {
    // Local storage can be blocked in some private browsing contexts.
  }
}

export async function apiFetch(path: string, init: RequestInit = {}, timeoutMs = API_TIMEOUT_MS) {
  const session = readStoredSession()
  const headers = new Headers(init.headers || {})
  if (!(init.body instanceof FormData)) headers.set('Content-Type', 'application/json')
  headers.set('X-Upload-Token', getUploadToken())
  if (session?.access_token) headers.set('Authorization', `Bearer ${String(session.access_token)}`)
  const controller = new AbortController()
  const callerSignal = init.signal
  const abortFromCaller = () => controller.abort(callerSignal?.reason)
  if (callerSignal?.aborted) abortFromCaller()
  else callerSignal?.addEventListener('abort', abortFromCaller, { once: true })
  let timedOut = false
  const boundedTimeout = Number.isFinite(timeoutMs) ? Math.max(1000, Math.min(300000, timeoutMs)) : API_TIMEOUT_MS
  const timeoutId = window.setTimeout(() => {
    timedOut = true
    controller.abort()
  }, boundedTimeout)

  try {
    const response = await fetch(`${API_BASE}${path}`, { ...init, headers, signal: controller.signal })
    const text = await response.text()
    let body: any
    try { body = text ? JSON.parse(text) : {} } catch {
      throw new ApiRequestError('The API returned an invalid response. Check API routing.', 'INVALID_RESPONSE')
    }
    if (!response.ok) {
      const message = body?.error || body?.message || 'Request failed.'
      throw new ApiRequestError(
        message,
        body?.code,
        typeof body?.retryAfterSeconds === 'number' ? body.retryAfterSeconds : undefined,
      )
    }
    return body
  } catch (error: unknown) {
    if (error instanceof ApiRequestError) throw error
    if (timedOut) {
      throw new ApiRequestError(
        'The request timed out. The server may still have received it. Do not retry automatically; retrying registration in this session uses the same request key.',
        'REQUEST_TIMEOUT',
      )
    }
    if (callerSignal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
      throw new ApiRequestError('The request was cancelled.', 'REQUEST_CANCELLED')
    }
    if (error instanceof TypeError) {
      throw new ApiRequestError(
        `Cannot connect to the application API at ${API_BASE}. Start the backend server or set VITE_API_BASE_URL.`,
        'NETWORK_ERROR',
      )
    }
    throw error
  } finally {
    window.clearTimeout(timeoutId)
    callerSignal?.removeEventListener('abort', abortFromCaller)
  }
}

export async function uploadSiteImage(file: File) {
  if (!file.size) throw new Error('The selected image is empty.')
  if (file.size > 8 * 1024 * 1024) throw new Error('Images must be 8 MB or smaller.')
  const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']
  if (!allowedTypes.includes(file.type.toLowerCase())) {
    throw new Error('Choose a JPEG, PNG, WebP, or GIF image.')
  }

  const result = await uploadDirectFile(
    file,
    async () => apiFetch('/uploads/images', { method: 'POST', body: JSON.stringify({ action: 'create-upload', name: file.name, type: file.type, size: file.size }) }),
    async uploadToken => apiFetch('/uploads/images', { method: 'POST', body: JSON.stringify({ action: 'complete-upload', uploadToken }) }, 120_000),
  )
  const apiOrigin = API_BASE.replace(/\/api\/?$/, '') || window.location.origin
  return {
    url: new URL(result.url, apiOrigin).toString(),
    name: String(result.name ?? file.name),
    type: String(result.type ?? file.type),
    size: Number(result.size ?? file.size),
  }
}

export async function uploadSiteVideo(file: File) {
  if (!file.size) throw new Error('The selected video is empty.')
  if (file.size > 100 * 1024 * 1024) throw new Error('Videos must be 100 MB or smaller.')
  const allowedTypes = ['video/mp4', 'video/webm', 'video/ogg']
  if (!allowedTypes.includes(file.type.toLowerCase())) {
    throw new Error('Choose an MP4, WebM, or Ogg video.')
  }

  const result = await uploadDirectFile(
    file,
    async () => apiFetch('/uploads/videos', { method: 'POST', body: JSON.stringify({ action: 'create-upload', name: file.name, type: file.type, size: file.size }) }),
    async uploadToken => apiFetch('/uploads/videos', { method: 'POST', body: JSON.stringify({ action: 'complete-upload', uploadToken }) }, 120_000),
    fetch,
    300_000,
  )
  const apiOrigin = API_BASE.replace(/\/api\/?$/, '') || window.location.origin
  return {
    url: new URL(result.url, apiOrigin).toString(),
    name: String(result.name ?? file.name),
    type: String(result.type ?? file.type),
    size: Number(result.size ?? file.size),
  }
}

class QueryBuilder {
  private table: string
  private selectColumns: string | undefined
  private filters: Array<{ field: string; op: string; value: unknown }> = []
  private orderBy?: { field: string; ascending: boolean }
  private limitValue?: number
  private countMode?: string
  private headMode = false
  private singleMode = false

  constructor(table: string, select?: string) {
    this.table = table
    this.selectColumns = select ?? '*'
  }

  select(select: string = '*', options: { count?: string; head?: boolean } = {}) {
    this.selectColumns = select
    this.countMode = options.count
    this.headMode = options.head === true
    return this
  }

  eq(field: string, value: unknown) {
    this.filters.push({ field, op: 'eq', value })
    return this
  }

  in(field: string, values: unknown[]) {
    this.filters.push({ field, op: 'in', value: values })
    return this
  }

  is(field: string, value: unknown) {
    this.filters.push({ field, op: 'is', value })
    return this
  }

  order(field: string, options: { ascending?: boolean } = {}) {
    this.orderBy = { field, ascending: options.ascending !== false }
    return this
  }

  limit(value: number) {
    this.limitValue = value
    return this
  }

  maybeSingle() {
    this.singleMode = true
    return this
  }

  single() {
    this.singleMode = true
    return this
  }

  async execute(): Promise<{ data: unknown; error: null | { message: string }; count?: number }> {
    const payload = {
      op: 'select',
      select: this.selectColumns,
      filters: this.filters,
      orderBy: this.orderBy,
      limit: this.limitValue,
      count: this.countMode,
      head: this.headMode,
      maybeSingle: this.singleMode,
    }
    const response = await apiFetch(`/db/${this.table}`, { method: 'POST', body: JSON.stringify(payload) })
    const rows = Array.isArray(response?.data) ? response.data : response?.data ? [response.data] : []
    const data = this.singleMode ? rows[0] ?? null : rows
    return { data, error: null, count: response?.count ?? (Array.isArray(rows) ? rows.length : 0) }
  }

  then<TResult1 = { data: unknown; error: null | { message: string }; count?: number }, TResult2 = never>(
    onfulfilled?: ((value: { data: unknown; error: null | { message: string }; count?: number }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ) {
    return this.execute().then(onfulfilled, onrejected)
  }
}

class MutationBuilder {
  private table: string
  private op: 'insert' | 'update' | 'delete' | 'upsert'
  private values: Record<string, unknown>
  private filters: Array<{ field: string; op: string; value: unknown }> = []
  private conflictColumns?: string
  private selectColumns = '*'
  private singleMode = false

  constructor(table: string, op: 'insert' | 'update' | 'delete' | 'upsert', values: Record<string, unknown> = {}, conflictColumns?: string) {
    this.table = table
    this.op = op
    this.values = values
    this.conflictColumns = conflictColumns
  }

  eq(field: string, value: unknown) {
    this.filters.push({ field, op: 'eq', value })
    return this
  }

  in(field: string, values: unknown[]) {
    this.filters.push({ field, op: 'in', value: values })
    return this
  }

  is(field: string, value: unknown) {
    this.filters.push({ field, op: 'is', value })
    return this
  }

  select(select = '*') {
    this.selectColumns = select
    return this
  }

  single() {
    this.singleMode = true
    return this
  }

  async execute(): Promise<{ data: unknown; error: null | { message: string } }> {
    if (this.op === 'upsert') {
      const columns = this.conflictColumns?.split(',').map(column => column.trim()).filter(Boolean)
      if (!columns?.length || columns.some(column => !(column in this.values))) {
        throw new Error('Upsert requires conflict columns that are present in the row.')
      }
      const lookup = new QueryBuilder(this.table).select('*')
      columns.forEach(column => lookup.eq(column, this.values[column]))
      const { data, error } = await lookup.maybeSingle()
      if (error) throw new Error(error.message)
      if (data) {
        const update = new MutationBuilder(this.table, 'update', this.values)
        columns.forEach(column => update.eq(column, this.values[column]))
        return update.execute()
      }
      return new MutationBuilder(this.table, 'insert', this.values).execute()
    }
    const payload = {
      op: this.op,
      values: this.values,
      filters: this.filters,
      select: this.selectColumns,
      maybeSingle: this.singleMode,
      updates: this.values,
    }
    const response = await apiFetch(`/db/${this.table}`, { method: 'POST', body: JSON.stringify(payload) })
    const data = response?.data ?? null
    return { data, error: null }
  }

  then<TResult1 = { data: unknown; error: null | { message: string } }, TResult2 = never>(
    onfulfilled?: ((value: { data: unknown; error: null | { message: string } }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ) {
    return this.execute().then(onfulfilled, onrejected)
  }
}

const auth = {
  async signInWithPassword({ email, password }: { email: string; password: string }) {
    try {
      const data = await apiFetch('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) })
      const session = data.session || { access_token: data.token, user: data.user }
      writeStoredSession(session)
      return { data: { user: data.user, session }, error: null }
    } catch (error: unknown) {
      return { data: { user: null, session: null }, error: error as { message: string; code?: string } }
    }
  },

  async signInWithGoogle({ credential, intent }: { credential: string; intent: 'signup' | 'login' }) {
    try {
      const data = await apiFetch('/auth/google', { method: 'POST', body: JSON.stringify({ credential, intent }) })
      if (data.session) writeStoredSession(data.session)
      return { data: { user: data.user || null, session: data.session || null, created: data.created === true }, error: null }
    } catch (error: unknown) {
      return { data: { user: null, session: null, created: false }, error: error as { message: string } }
    }
  },

  async signUp({ email, password, options }: { email: string; password: string; options?: { data?: Record<string, unknown>; emailRedirectTo?: string } }) {
    try {
      const meta = options?.data || {}
      const fullName = String(meta.full_name || '').trim()
      const parts = fullName.split(/\s+/)
      const payload = {
        first_name: parts[0] || 'Student',
        last_name: parts.slice(1).join(' ') || 'User',
        email: String(email).trim().toLowerCase(),
        phone: String(meta.phone || ''),
        password,
        sex: meta.sex,
        age: meta.age,
        diploma: meta.diploma,
        languages: meta.languages,
        identification_number: meta.identification_number,
        residence: meta.residence,
        address: meta.address,
        country: meta.country,
        request_status: meta.request_status,
        role: 'student',
      }
      const idempotencyKey = getAuthIdempotencyKey('registration', payload.email)
      const data = await apiFetch('/auth/register', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(payload),
      })
      if (data.session) writeStoredSession(data.session)
      return { data: { session: data.session || null, user: data.user || null }, error: null }
    } catch (error: unknown) {
      return { data: { user: null, session: null }, error: error as { message: string } }
    }
  },

  async resetPasswordForEmail(email: string) {
    try {
      const idempotencyKey = getAuthIdempotencyKey('password-reset-request', email)
      const data = await apiFetch('/auth/request-password-reset', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ email }),
      })
      clearAuthIdempotencyKey('password-reset-request', email)
      return { data, error: null }
    } catch (error: unknown) {
      if (['EMAIL_DELIVERY_FAILED', 'EMAIL_REQUEST_SUPERSEDED'].includes(String((error as { code?: unknown })?.code ?? ''))) {
        clearAuthIdempotencyKey('password-reset-request', email)
      }
      return { data: {}, error: error as { message: string } }
    }
  },

  async completePasswordReset({ email, code, password }: { email: string; code: string; password: string }) {
    try {
      const data = await apiFetch('/auth/reset-password', { method: 'POST', body: JSON.stringify({ email, code, password }) })
      return { data, error: null }
    } catch (error: unknown) {
      return { data: null, error: error as { message: string } }
    }
  },

  async getSession() {
    const session = readStoredSession()
    if (!session?.access_token || (session.expires_at && session.expires_at * 1000 <= Date.now())) { writeStoredSession(null); return { data: { session: null }, error: null } }
    try { const result = await apiFetch('/auth/me'); return { data: { session: { ...session, user: result.user } }, error: null } }
    catch (error) { writeStoredSession(null); return { data: { session: null }, error } }
  },

  async getUser() {
    const { data, error } = await auth.getSession()
    return { data: { user: data.session?.user || null }, error }
  },

  async updateUser({ password }: { password?: string }) {
    if (!password) return { data: { user: null }, error: { message: 'Password is required.' } }
    try {
      await apiFetch('/auth/update-password', { method: 'POST', body: JSON.stringify({ password }) })
      writeStoredSession(null)
      return { data: { user: null }, error: null }
    } catch (error: unknown) {
      return { data: { user: null }, error: error as { message: string } }
    }
  },

  async signOut() {
    try {
      if (readStoredSession()?.access_token) {
        await apiFetch('/auth/logout', { method: 'POST' })
      }
      return { error: null }
    } catch (error: unknown) {
      return { error: error as { message: string } }
    } finally {
      writeStoredSession(null)
    }
  },

  onAuthStateChange(callback: (event: string, session: unknown) => void) {
    const handle = () => callback('SIGNED_IN', readStoredSession())
    handle()
    return {
      data: {
        subscription: {
          unsubscribe: () => undefined,
        },
      },
    }
  },

  async resend({ email, type }: { email: string; type?: string }) {
    try {
      const idempotencyKey = getAuthIdempotencyKey('verification-resend', email)
      const data = await apiFetch('/auth/resend-verification', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ email, type }),
      })
      clearAuthIdempotencyKey('verification-resend', email)
      return { data, error: null }
    } catch (error: unknown) {
      if (['EMAIL_DELIVERY_FAILED', 'EMAIL_REQUEST_SUPERSEDED'].includes(String((error as { code?: unknown })?.code ?? ''))) {
        clearAuthIdempotencyKey('verification-resend', email)
      }
      return { data: {}, error: error as { message: string; retryAfterSeconds?: number } }
    }
  },

  async verifyEmail({ email, code }: { email: string; code: string }) {
    try {
      const data = await apiFetch('/auth/verify-email', { method: 'POST', body: JSON.stringify({ email, code }) })
      clearAuthIdempotencyKey('registration', email)
      clearAuthIdempotencyKey('verification-resend', email)
      return { data, error: null }
    } catch (error: unknown) {
      return { data: null, error: error as { message: string; retryAfterSeconds?: number } }
    }
  },
}

export const apiClient: any = {
  auth,
  from: (table: string) => ({
    select: (select = '*') => new QueryBuilder(table, select),
    insert: (values: Record<string, unknown>) => new MutationBuilder(table, 'insert', values),
    update: (values: Record<string, unknown>) => new MutationBuilder(table, 'update', values),
    delete: () => new MutationBuilder(table, 'delete'),
    upsert: (values: Record<string, unknown>, options?: { onConflict?: string }) => new MutationBuilder(table, 'upsert', values, options?.onConflict),
  }),
  rpc: async (name: string, params: Record<string, unknown> = {}) => {
    const response = await apiFetch(`/rpc/${name}`, { method: 'POST', body: JSON.stringify(params) })
    return { data: response?.data ?? null, error: null }
  },

}

export const isApiConfigured = true

export type AppRole = 'ADMIN' | 'STUDENT'
export type EnrollmentStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'WAITLISTED' | 'COMPLETED' | 'CANCELLED'

export interface Profile {
  id: string
  full_name: string
  email: string
  phone?: string
  sex?: string
  role: AppRole
  avatar_url?: string
  avatar_path?: string
  diploma?: string
  age?: number | string
  languages?: string
  identification_number?: string
  residence?: string
  address?: string
  country?: string
  request_status?: 'PENDING' | 'ACTIVE' | 'APPROVED' | 'REJECTED' | 'SUSPENDED'
  created_at: string
  updated_at: string
}

export interface Course {
  id: string
  category_id?: string
  title: string
  slug: string
  description: string
  objectives: string[]
  requirements: string[]
  duration: string
  price: number
  image_url?: string
  cover_path?: string
  material_path?: string | null
  material_name?: string | null
  material_type?: string | null
  material_size?: number | null
  is_material_public?: boolean
  is_published: boolean
  is_featured: boolean
  created_at: string
  updated_at: string
}

export interface CourseSchedule {
  id: string
  course_id: string
  starts_at: string
  ends_at: string
  location: string
  trainer?: string
  max_seats: number
  available_seats: number
  status: string
  created_at: string
}

export interface Enrollment {
  id: string
  student_id: string
  course_id: string
  schedule_id?: string
  status: EnrollmentStatus
  application_note?: string
  created_at: string
  updated_at: string
  profiles?: Profile
  courses?: Course
}

export interface Certificate {
  id: string
  student_id: string
  course_id: string
  certificate_number: string
  verification_code: string
  issue_date: string
  status: string
  file_path?: string
  file_name?: string
  file_type?: string
  file_size?: number
  profiles?: Profile
  courses?: Course
}

export interface NewsItem {
  id: string
  title: string
  slug: string
  category: string
  excerpt: string
  content: string
  image_url?: string
  author_id?: string
  published_at?: string
  is_published: boolean
  created_at: string
}

export interface GalleryItem {
  id: string
  category: string
  caption?: string
  image_url: string
  image_path?: string
  created_at: string
}

export interface Career {
  id: string
  slug: string
  job_title: string
  department: string
  location: string
  employment_type: string
  description: string
  requirements: string[]
  deadline?: string
  is_published: boolean
  created_at: string
}

export interface JobApplication {
  id: string
  career_id?: string
  full_name: string
  email: string
  phone?: string
  cover_message: string
  resume_url?: string
  resume_path?: string
  resume_name?: string
  resume_type?: string
  resume_size?: number
  status: string
  created_at: string
  careers?: Career
}

export interface HomecareService {
  id: string
  name: string
  description: string
  is_active: boolean
}

export interface HomecareRequest {
  id: string
  name: string
  phone: string
  email?: string
  service_id?: string
  preferred_date?: string
  location: string
  message?: string
  attachment_path?: string
  attachment_name?: string
  status: string
  created_at: string
  homecare_services?: HomecareService
}

export interface ContactMessage {
  id: string
  name: string
  email: string
  phone?: string
  subject: string
  message: string
  status: string
  created_at: string
}

export interface PartnershipRequest {
  id: string
  organization_name: string
  contact_person: string
  email: string
  phone?: string
  partnership_type: string
  message: string
  status: string
  created_at: string
}

export interface Notification {
  id: string
  user_id: string
  title: string
  message: string
  type: string
  read_at?: string
  created_at: string
  profiles?: Profile
}

export interface SiteSetting {
  key: string
  value: Record<string, unknown>
  updated_at: string
}

export interface AuditLog {
  id: string
  actor_id?: string
  action: string
  entity: string
  entity_id?: string
  metadata: Record<string, unknown>
  created_at: string
  profiles?: Profile
}

export async function getCurrentProfile(): Promise<Profile | null> {
  const { data: { user } } = await auth.getUser()
  if (!user) return null
  return getProfileByUserId(String(user.id))
}

export async function getProfileByUserId(userId: string): Promise<Profile | null> {
  const { data, error } = await apiClient.from('profiles').select('*').eq('id', userId).maybeSingle()
  if (error) throw error
  return data as Profile | null
}

export async function ensureStudentProfile(userId: string): Promise<Profile | null> {
  const { data: { user } } = await auth.getUser()
  if (!user || user.id !== userId) return null
  const existing = await getProfileByUserId(String(userId))
  if (existing) return existing
  const { data, error } = await apiClient.from('profiles').insert({
    id: userId,
    full_name: user.email?.split('@')[0] || 'Student',
    email: user.email || '',
    role: 'STUDENT',
    country: 'Rwanda',
    request_status: 'PENDING',
  }).select().single()
  if (error) throw error
  return data as Profile
}

export function isAdminRole(role: string | null | undefined): boolean {
  return role?.toUpperCase() === 'ADMIN'
}

export async function isAdmin(): Promise<boolean> {
  const profile = await getCurrentProfile()
  return isAdminRole(profile?.role)
}

export function getErrorMessage(err: unknown, fallback = 'The operation failed. Please try again.'): string {
  if (err instanceof Error) return err.message || fallback
  if (typeof err === 'string') return err
  if (err && typeof err === 'object') {
    const e = err as { message?: string; error_description?: string; code?: string; details?: string; hint?: string }
    if (e.message) return e.code ? `${e.message} (${e.code})` : e.message
    if (e.error_description) return e.error_description
    if (e.code) return `${e.code}${e.details ? `: ${e.details}` : ''}`
  }
  return fallback
}

export async function logAudit(
  action: string,
  entity: string,
  entityId?: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  try {
    await apiClient.rpc('write_audit_log', {
      p_action: action,
      p_entity: entity,
      p_entity_id: entityId ?? null,
      p_metadata: metadata,
    })
  } catch (error) {
    console.error(`[audit] write_audit_log failed for ${action} on ${entity} (non-fatal):`, getErrorMessage(error), error)
  }
}
