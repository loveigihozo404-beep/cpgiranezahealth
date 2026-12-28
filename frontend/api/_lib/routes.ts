export interface RouteDefinition {
  name: string
  methods: readonly string[]
  implemented: boolean
  legacyPath: string
}

const AUTH_ROUTES: Record<string, readonly string[]> = {
  '/auth/me': ['GET'],
  '/auth/login': ['POST'],
  '/auth/google': ['POST'],
  '/auth/register': ['POST'],
  '/auth/logout': ['POST'],
  '/auth/update-password': ['POST'],
  '/auth/verify-email': ['POST'],
  '/auth/resend-verification': ['POST'],
  '/auth/request-password-reset': ['POST'],
  '/auth/reset-password': ['POST'],
}

export const LEGACY_DB_TABLES = new Set([
  'admissions', 'audit_logs', 'careers', 'certificates', 'contact_messages', 'course_categories',
  'course_schedules', 'courses', 'documents', 'enrollments', 'gallery', 'health', 'homecare_requests',
  'homecare_services', 'job_applications', 'news', 'notifications', 'partnership_requests', 'site_settings',
  'student_profiles', 'admission_applications', 'profiles',
])

// Keep every implemented RPC allowlisted here; otherwise route resolution rejects it before
// handleRpcRoute can dispatch the implementation.
export const LEGACY_RPC_NAMES = new Set([
  'write_audit_log',
  'lookup_admission_application',
  'verify_certificate',
  'issue_eligible_certificates',
])

export function resolveRoute(path: string): RouteDefinition | null {
  if (path === '/') return { name: 'api-root', methods: ['GET'], implemented: true, legacyPath: '/api' }
  if (path === '/health') return { name: 'health', methods: ['GET'], implemented: true, legacyPath: '/api/health' }
  if (AUTH_ROUTES[path]) return { name: path.slice(1), methods: AUTH_ROUTES[path], implemented: true, legacyPath: `/api${path}` }
  if (path === '/files') return { name: 'files', methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'], implemented: true, legacyPath: '/api/files' }
  if (path === '/course-material') return { name: 'course-material', methods: ['GET', 'HEAD'], implemented: true, legacyPath: '/api/course-material' }
  if (path === '/uploads/images') return { name: 'uploads-images', methods: ['POST'], implemented: true, legacyPath: '/api/uploads/images' }
  if (path === '/uploads/videos') return { name: 'uploads-videos', methods: ['POST'], implemented: true, legacyPath: '/api/uploads/videos' }
  if (path === '/cron/email') return { name: 'email-worker', methods: ['GET', 'POST'], implemented: true, legacyPath: '/api/cron/email' }
  if (path === '/certificate-template') return { name: 'certificate-template', methods: ['GET'], implemented: true, legacyPath: '/api/certificate-template' }
  if (path === '/admin/learning') return { name: 'admin-learning', methods: ['GET', 'POST'], implemented: true, legacyPath: '/api/admin/learning' }
  if (path === '/admin/payments') return { name: 'admin-payments', methods: ['GET'], implemented: true, legacyPath: '/api/admin/payments' }
  if (path === '/learning') return { name: 'learning', methods: ['GET', 'POST'], implemented: true, legacyPath: '/api/learning' }
  if (path === '/payments/create') return { name: 'payment-create', methods: ['POST'], implemented: true, legacyPath: '/api/payments/create' }
  if (path === '/payments/status') return { name: 'payment-status', methods: ['GET'], implemented: true, legacyPath: '/api/payments/status' }
  if (/^\/media\/(?:images|videos)\/[a-f0-9]{32}\.(?:jpg|png|webp|gif|mp4|webm|ogv)$/i.test(path)) {
    const isVideo = path.startsWith('/media/videos/')
    return { name: isVideo ? 'legacy-video-media' : 'legacy-image-media', methods: ['GET', 'HEAD'], implemented: true, legacyPath: isVideo ? '/uploads/videos/:filename' : '/uploads/images/:filename' }
  }
  const dbMatch = /^\/db\/([a-z_]+)$/.exec(path)
  if (dbMatch) {
    if (!LEGACY_DB_TABLES.has(dbMatch[1])) return { name: 'unknown-db-table', methods: ['POST'], implemented: false, legacyPath: '/api/db/:table' }
    return { name: 'db-table', methods: ['POST'], implemented: true, legacyPath: '/api/db/:table' }
  }
  const rpcMatch = /^\/rpc\/([a-z_]+)$/.exec(path)
  if (rpcMatch) {
    if (!LEGACY_RPC_NAMES.has(rpcMatch[1])) return { name: 'unknown-rpc', methods: ['POST'], implemented: false, legacyPath: '/api/rpc/:function' }
    return { name: 'rpc', methods: ['POST'], implemented: true, legacyPath: '/api/rpc/:function' }
  }
  return null
}

export function normalizeApiPath(url: string | undefined): string {
  let pathname: string
  try {
    pathname = new URL(url || '/api', 'http://vercel.internal').pathname
  } catch {
    return ''
  }
  if (pathname === '/api') return '/'
  if (pathname.startsWith('/api/')) pathname = pathname.slice(4)
  if (pathname === '') pathname = '/'
  if (pathname.includes('\\\\') || pathname.includes('\\0')) return ''
  return pathname
}
