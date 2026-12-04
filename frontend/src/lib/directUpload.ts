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
  const isR2Target = /^[a-f0-9]{32}\\.r2\\.cloudflarestorage\\.com$/i.test(target.hostname)
  const isSupabaseImageTarget = target.hostname === 'zqwpqwfbrfrhutnbisui.supabase.co'
    && target.pathname.startsWith('/storage/v1/object/upload/sign/site-images/')
    && target.searchParams.has('token')
  if (target.protocol !== 'https:' || (!isR2Target && !isSupabaseImageTarget)) {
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
