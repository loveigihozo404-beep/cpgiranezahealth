import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto'
import { ApiError } from './errors.ts'
import type { Environment } from './env.ts'

export interface R2Config {
  accountId: string
  accessKeyId: string
  secretAccessKey: string
  bucket: string
  uploadSigningKey: string
}

export type R2Method = 'GET' | 'HEAD' | 'PUT' | 'DELETE'

function encode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
}

function canonicalPath(pathname: string): string {
  return pathname.split('/').map((part) => encode(decodeURIComponent(part))).join('/')
}

function canonicalQuery(entries: Iterable<[string, string]>): string {
  return [...entries].map(([key, value]) => [encode(key), encode(value)] as const)
    .sort((left, right) => left[0].localeCompare(right[0]) || left[1].localeCompare(right[1]))
    .map(([key, value]) => `${key}=${value}`).join('&')
}

function hmac(key: Buffer | string, value: string, encoding?: 'hex'): Buffer | string {
  const digest = createHmac('sha256', key).update(value, 'utf8')
  return encoding ? digest.digest(encoding) : digest.digest()
}

function signingKey(secret: string, date: string): Buffer {
  const dateKey = hmac(`AWS4${secret}`, date) as Buffer
  const regionKey = hmac(dateKey, 'auto') as Buffer
  const serviceKey = hmac(regionKey, 's3') as Buffer
  return hmac(serviceKey, 'aws4_request') as Buffer
}

function amzDate(date: Date): { stamp: string; day: string } {
  const stamp = date.toISOString().replace(/[:-]|\.\d{3}/g, '')
  return { stamp, day: stamp.slice(0, 8) }
}

export function readR2Config(env: Environment): R2Config {
  const accountId = env.CPGH_R2_ACCOUNT_ID?.trim() ?? ''
  const accessKeyId = env.CPGH_R2_ACCESS_KEY_ID?.trim() ?? ''
  const secretAccessKey = env.CPGH_R2_SECRET_ACCESS_KEY ?? ''
  const bucket = env.CPGH_R2_BUCKET?.trim() ?? ''
  const uploadSigningKey = env.CPGH_UPLOAD_SIGNING_KEY ?? ''
  if (!/^[a-f0-9]{32}$/i.test(accountId) || !/^[A-Za-z0-9_-]{8,128}$/.test(accessKeyId)
    || secretAccessKey.length < 20 || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)
    || Buffer.byteLength(uploadSigningKey, 'utf8') < 32) {
    throw new ApiError(503, 'STORAGE_NOT_CONFIGURED', 'File storage is not configured.')
  }
  return { accountId, accessKeyId, secretAccessKey, bucket, uploadSigningKey }
}

export interface SignedR2Request {
  url: string
  headers: Record<string, string>
  expiresAt: number
}

export function signR2Request(
  config: R2Config,
  method: R2Method,
  key: string,
  options: { expiresIn?: number; contentType?: string; query?: Record<string, string>; headers?: Record<string, string>; now?: Date } = {},
): SignedR2Request {
  if (!/^[a-zA-Z0-9/_-]{1,240}$/.test(key) || key.includes('..') || key.startsWith('/')) {
    throw new ApiError(400, 'INVALID_PATH', 'The storage object reference is invalid.')
  }
  const expiresIn = options.expiresIn ?? 300
  if (!Number.isInteger(expiresIn) || expiresIn < 30 || expiresIn > 900) throw new ApiError(500, 'INVALID_SERVER_CONFIGURATION', 'The storage URL lifetime is invalid.')
  const now = options.now ?? new Date()
  const { stamp, day } = amzDate(now)
  const host = `${config.accountId}.r2.cloudflarestorage.com`
  const url = new URL(`https://${host}/${encode(config.bucket)}/${key.split('/').map(encode).join('/')}`)
  const credentialScope = `${day}/auto/s3/aws4_request`
  const headers: Record<string, string> = { host }
  if (options.contentType) headers['content-type'] = options.contentType.trim().toLowerCase()
  for (const [name, value] of Object.entries(options.headers ?? {})) headers[name.toLowerCase()] = value.trim().replace(/\s+/g, ' ')
  const signedHeaders = Object.keys(headers).sort().join(';')
  url.searchParams.set('X-Amz-Algorithm', 'AWS4-HMAC-SHA256')
  url.searchParams.set('X-Amz-Credential', `${config.accessKeyId}/${credentialScope}`)
  url.searchParams.set('X-Amz-Date', stamp)
  url.searchParams.set('X-Amz-Expires', String(expiresIn))
  url.searchParams.set('X-Amz-SignedHeaders', signedHeaders)
  for (const [name, value] of Object.entries(options.query ?? {})) url.searchParams.set(name, value)
  const signedQuery = canonicalQuery([...url.searchParams.entries()])
  const canonicalHeaders = Object.keys(headers).sort().map((name) => `${name}:${headers[name]}\n`).join('')
  const canonicalRequest = [method, canonicalPath(url.pathname), signedQuery, canonicalHeaders, signedHeaders, 'UNSIGNED-PAYLOAD'].join('\n')
  const stringToSign = ['AWS4-HMAC-SHA256', stamp, credentialScope, createHash('sha256').update(canonicalRequest).digest('hex')].join('\n')
  const signature = hmac(signingKey(config.secretAccessKey, day), stringToSign, 'hex') as string
  url.searchParams.set('X-Amz-Signature', signature)
  const outputHeaders = { ...headers }
  delete outputHeaders.host
  return { url: url.toString(), headers: outputHeaders, expiresAt: now.getTime() + expiresIn * 1000 }
}

export function presignPut(config: R2Config, key: string, contentType: string, expiresIn = 600, contentLength?:number): SignedR2Request {
  if(contentLength!==undefined&&(!Number.isSafeInteger(contentLength)||contentLength<1||contentLength>100*1024*1024))throw new ApiError(500,'INVALID_SERVER_CONFIGURATION','The signed upload size is invalid.')
  const signed=signR2Request(config, 'PUT', key, { contentType, expiresIn,headers:contentLength===undefined?undefined:{'content-length':String(contentLength)} })
  // Browsers set Content-Length from the Blob and forbid JavaScript from overriding it.
  delete signed.headers['content-length']
  return signed
}

export function presignGet(config: R2Config, key: string, contentType: string, disposition: string, expiresIn = 300): SignedR2Request {
  return signR2Request(config, 'GET', key, { expiresIn, query: { 'response-content-type': contentType, 'response-content-disposition': disposition } })
}

export function presignHead(config: R2Config, key: string, expiresIn = 60): SignedR2Request {
  return signR2Request(config, 'HEAD', key, { expiresIn })
}

export function presignDelete(config: R2Config, key: string, expiresIn = 60): SignedR2Request {
  return signR2Request(config, 'DELETE', key, { expiresIn })
}

export function presignCopy(config: R2Config, sourceKey: string, destinationKey: string, contentType: string, expiresIn = 60): SignedR2Request {
  const source = `/${config.bucket}/${sourceKey.split('/').map(encode).join('/')}`
  return signR2Request(config, 'PUT', destinationKey, {
    expiresIn,
    contentType,
    headers: { 'x-amz-copy-source': source },
  })
}

export async function r2Fetch(request: SignedR2Request, method: R2Method, fetcher: typeof fetch = fetch, extraHeaders: Record<string, string> = {}): Promise<Response> {
  try {
    return await fetcher(request.url, { method, headers: { ...request.headers, ...extraHeaders }, redirect: 'error' })
  } catch {
    throw new ApiError(503, 'STORAGE_UNAVAILABLE', 'File storage is temporarily unavailable.')
  }
}

export function safeObjectName(value: unknown, fallback = 'file'): string {
  if (typeof value !== 'string') throw new ApiError(422, 'INVALID_FILE', 'A valid file name is required.')
  const base = value.normalize('NFKC').split(/[\\/]/).pop()?.replace(/[\u0000-\u001f\u007f\r\n]/g, '_').trim() ?? ''
  const safe = base.replace(/[^\p{L}\p{N} ._()-]/gu, '_').replace(/\s+/g, ' ').slice(0, 180).trim()
  if (!safe || safe === '.' || safe === '..') return fallback
  return safe
}

export function safeDispositionName(name: string, disposition: 'inline' | 'attachment'): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\;]/g, '_').slice(0, 160) || 'file'
  const encoded = encodeURIComponent(name).replace(/['()]/g, (value) => `%${value.charCodeAt(0).toString(16).toUpperCase()}`).replace(/\*/g, '%2A')
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encoded}`
}

export function createUploadToken(config: R2Config, payload: Record<string, unknown>): string {
  const nonce=randomBytes(12)
  const key=createHash('sha256').update(config.uploadSigningKey,'utf8').digest()
  const cipher=createCipheriv('aes-256-gcm',key,nonce)
  cipher.setAAD(Buffer.from('cpgh-upload-authorization-v1','utf8'))
  const ciphertext=Buffer.concat([cipher.update(JSON.stringify(payload),'utf8'),cipher.final()])
  return `v1.${nonce.toString('base64url')}.${ciphertext.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}`
}

export function verifyUploadToken(config: R2Config, token: unknown, nowMs = Date.now()): Record<string, unknown> {
  if (typeof token !== 'string' || token.length > 4096) throw new ApiError(400, 'INVALID_UPLOAD_TOKEN', 'The upload authorization is invalid or expired.')
  const [version,encodedNonce,encodedCiphertext,encodedTag,extra] = token.split('.')
  if(version!=='v1'||!encodedNonce||!encodedCiphertext||!encodedTag||extra)throw new ApiError(400, 'INVALID_UPLOAD_TOKEN', 'The upload authorization is invalid or expired.')
  let payload: unknown
  try {
    const nonce=Buffer.from(encodedNonce,'base64url')
    const ciphertext=Buffer.from(encodedCiphertext,'base64url')
    const tag=Buffer.from(encodedTag,'base64url')
    if(nonce.length!==12||tag.length!==16||ciphertext.length>2048)throw new Error('invalid')
    const key=createHash('sha256').update(config.uploadSigningKey,'utf8').digest()
    const decipher=createDecipheriv('aes-256-gcm',key,nonce)
    decipher.setAAD(Buffer.from('cpgh-upload-authorization-v1','utf8'))
    decipher.setAuthTag(tag)
    payload=JSON.parse(Buffer.concat([decipher.update(ciphertext),decipher.final()]).toString('utf8'))
  } catch { throw new ApiError(400, 'INVALID_UPLOAD_TOKEN', 'The upload authorization is invalid or expired.') }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !Number.isSafeInteger((payload as { exp?: number }).exp) || Number((payload as { exp: number }).exp) <= nowMs) {
    throw new ApiError(400, 'INVALID_UPLOAD_TOKEN', 'The upload authorization is invalid or expired.')
  }
  return payload as Record<string, unknown>
}

export function privateObjectKey(diskName: string, pending = false): string {
  if (!/^[a-f0-9]{64}$/.test(diskName)) throw new ApiError(400, 'INVALID_PATH', 'The storage object reference is invalid.')
  return `cpgh/${pending ? 'pending' : 'objects'}/${diskName}`
}

export function newObjectId(bytes = 24): string {
  return randomBytes(bytes).toString('hex')
}
