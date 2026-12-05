export type SignedUpload = {
  uploadToken: string
  uploadUrl: string
  headers?: Record<string, string>
}

/** Upload bytes only to the short-lived URL returned by the trusted API. */
export async function uploadDirectFile<TFile extends Blob & { name: string }, TResult>(
  file: TFile,
  initialize: () => Promise<SignedUpload>,
  complete: (uploadToken: string) => Promise<TResult>,
  fetcher: typeof fetch = fetch,
  timeoutMs = 300_000,
): Promise<TResult> {
  const authorization = await initialize()
  if (!authorization || typeof authorization.uploadUrl !== 'string' || typeof authorization.uploadToken !== 'string') {
    throw new Error('The file upload could not be authorized. Please try again.')
  }
  let target: URL
  try {
    target = new URL(authorization.uploadUrl)
  } catch {
    throw new Error('The file upload could not be authorized. Please try again.')
  }
  const isR2Target = /^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/i.test(target.hostname)
  const supabaseUploadMatch = /^\/storage\/v1\/object\/upload\/sign\/([a-z0-9-]+)\/.+$/i.exec(target.pathname)
  const allowedSupabaseBuckets = new Set([
    'course-files', 'certificates', 'gallery', 'career-files', 'profile-images',
    'homecare-files', 'admission-files', 'site-images', 'site-videos',
  ])
  const isSupabaseTarget = target.hostname === 'zqwpqwfbrfrhutnbisui.supabase.co'
    && target.username === ''
    && target.password === ''
    && target.port === ''
    && target.searchParams.has('token')
    && supabaseUploadMatch !== null
    && allowedSupabaseBuckets.has(supabaseUploadMatch[1].toLowerCase())
  if (target.protocol !== 'https:' || target.hash !== '' || (!isR2Target && !isSupabaseTarget)) {
    throw new Error('The file upload could not be authorized. Please try again.')
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), Math.max(1_000, Math.min(timeoutMs, 300_000)))
  try {
    const response = await fetcher(target.toString(), {
      method: 'PUT',
      headers: authorization.headers,
      body: file,
      signal: controller.signal,
      credentials: 'omit',
      redirect: 'error',
    })
    if (!response.ok) throw new Error('The file could not be uploaded to storage. Check storage CORS and try again.')
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('The file could not be uploaded')) throw error
    throw new Error('The file upload was interrupted. Check your connection and try again.')
  } finally {
    clearTimeout(timeout)
  }
  return complete(authorization.uploadToken)
}
