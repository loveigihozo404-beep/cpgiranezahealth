import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { IncomingHttpHeaders, ServerResponse } from 'node:http'
import { ApiError } from './errors.ts'
import type { AuthUser } from './auth.ts'
import { authenticateBearer, parseBearerToken } from './auth.ts'
import type { Database, QueryRow } from './db.ts'
import type { Environment } from './env.ts'
import { consumeRateLimit } from './rate-limit.ts'
import {
  createUploadToken, newObjectId, presignCopy, presignDelete, presignGet, presignHead, presignPut,
  privateObjectKey, readR2Config, r2Fetch, safeDispositionName, safeObjectName, verifyUploadToken,
} from './r2-storage.ts'

type StorageRequest = { method?: string; url?: string; headers: IncomingHttpHeaders | Record<string, string | string[] | undefined>; body?: unknown; ip?: string }
type StoredFile = QueryRow & { id: string; bucket: string; path: string; disk_name: string; owner_id: string | null; guest_hash: string | null; original_name: string; mime: string; size: string | number }
type FileType = { mime: string; extension: string }
type StorageEnv = Environment & Record<string, string | undefined>

const PRIVATE_BUCKETS = new Set(['course-files','certificates','gallery','career-files','profile-images','homecare-files','admission-files'])
const GUEST_BUCKETS = new Set(['career-files','homecare-files','admission-files'])
const IMAGE_TYPES: Record<string, FileType> = {
  'image/jpeg': { mime:'image/jpeg', extension:'jpg' },
  'image/png': { mime:'image/png', extension:'png' },
  'image/webp': { mime:'image/webp', extension:'webp' },
  'image/gif': { mime:'image/gif', extension:'gif' },
}
const PRIVATE_IMAGE_TYPES: Record<string,FileType>={
  'image/jpeg':{mime:'image/jpeg',extension:'jpg'},
  'image/png':{mime:'image/png',extension:'png'},
  'image/webp':{mime:'image/webp',extension:'webp'},
}
const PRIVATE_FILE_TYPES: Record<string,FileType>={
  'application/pdf':{mime:'application/pdf',extension:'pdf'},
  ...PRIVATE_IMAGE_TYPES,
}
const COURSE_TYPES: Record<string, FileType> = {
  'application/pdf': { mime:'application/pdf', extension:'pdf' },
  'image/jpeg': { mime:'image/jpeg', extension:'jpg' },
  'image/png': { mime:'image/png', extension:'png' },
  'image/webp': { mime:'image/webp', extension:'webp' },
  'application/msword': { mime:'application/msword', extension:'doc' },
  'application/vnd.ms-powerpoint': { mime:'application/vnd.ms-powerpoint', extension:'ppt' },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { mime:'application/vnd.openxmlformats-officedocument.wordprocessingml.document', extension:'docx' },
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': { mime:'application/vnd.openxmlformats-officedocument.presentationml.presentation', extension:'pptx' },
  'application/zip': { mime:'application/zip', extension:'zip' },
}
const MIME_EXTENSIONS: Record<string, readonly string[]> = {
  'application/pdf':['pdf'], 'image/jpeg':['jpg','jpeg'], 'image/png':['png'], 'image/webp':['webp'],
  'application/msword':['doc'], 'application/vnd.ms-powerpoint':['ppt'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':['docx'],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation':['pptx'], 'application/zip':['zip'],
  'image/gif':['gif'], 'video/mp4':['mp4'], 'video/webm':['webm'], 'video/ogg':['ogv'],
}

function header(headers: StorageRequest['headers'], name: string): string | undefined {
  const value = headers[name.toLowerCase()]
  return Array.isArray(value) ? value[0] : value
}

function query(request: StorageRequest): URLSearchParams {
  try { return new URL(request.url ?? '/', 'http://vercel.internal').searchParams }
  catch { throw new ApiError(400, 'INVALID_PATH', 'The request path is invalid.') }
}

function jsonBody(request: StorageRequest): Record<string, unknown> {
  const body = request.body
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.getPrototypeOf(body) !== Object.prototype && Object.getPrototypeOf(body) !== null) {
    throw new ApiError(400, 'INVALID_JSON', 'A JSON object is required for this operation.')
  }
  return body as Record<string, unknown>
}

async function optionalUser(request: StorageRequest, database: Database): Promise<AuthUser | null> {
  const authorization = header(request.headers, 'authorization')
  if (authorization === undefined) return null
  if (!parseBearerToken({ authorization })) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in to continue.')
  return authenticateBearer({ authorization }, database)
}

function guestHash(request: StorageRequest): string | null {
  const token = header(request.headers, 'x-upload-token') ?? ''
  return /^[a-f0-9]{64}$/i.test(token) ? createHash('sha256').update(token.toLowerCase()).digest('hex') : null
}

function publicFlag(value: unknown): boolean { return value === true || value === 1 || value === '1' || value === 't' || value === 'true' }

function validateType(bucket: string, endpoint: 'private'|'image'|'video', name: string, mimeValue: unknown, sizeValue: unknown): { type: FileType; size: number; max: number } {
  const mime = typeof mimeValue === 'string' ? mimeValue.trim().toLowerCase() : ''
  const extension = name.split('.').pop()?.toLowerCase() ?? ''
  const size = typeof sizeValue === 'number' ? sizeValue : typeof sizeValue === 'string' && /^\d+$/.test(sizeValue) ? Number(sizeValue) : NaN
  const max = endpoint === 'image' ? 8 * 1024 * 1024 : endpoint === 'video' ? 100 * 1024 * 1024 : bucket === 'course-files' ? 25 * 1024 * 1024 : 10 * 1024 * 1024
  let type: FileType | undefined
  if (endpoint === 'image') type = IMAGE_TYPES[mime]
  else if (endpoint === 'video') type = ({ 'video/mp4':{mime:'video/mp4',extension:'mp4'}, 'video/webm':{mime:'video/webm',extension:'webm'}, 'video/ogg':{mime:'video/ogg',extension:'ogv'} } as Record<string,FileType>)[mime]
  else if (bucket === 'course-files') type = COURSE_TYPES[mime]
  else if (bucket==='profile-images') type = PRIVATE_IMAGE_TYPES[mime]
  else type = PRIVATE_FILE_TYPES[mime]
  if (!type || !MIME_EXTENSIONS[mime]?.includes(extension) || size < 1 || size > max || !Number.isSafeInteger(size)) {
    throw new ApiError(422, 'INVALID_FILE', `Use an accepted file type and size no greater than ${Math.floor(max / 1024 / 1024)} MB.`)
  }
  if (endpoint === 'image' && !['jpg','jpeg','png','webp','gif'].includes(extension)) throw new ApiError(422, 'INVALID_IMAGE', 'Upload a valid JPEG, PNG, WebP, or GIF image.')
  return { type, size, max }
}

function assertUploadPermission(bucket: string, endpoint: 'private'|'image'|'video', user: AuthUser | null, guest: string | null): void {
  if (endpoint !== 'private') {
    if (user?.role !== 'ADMIN') throw new ApiError(user ? 403 : 401, user ? 'FORBIDDEN' : 'UNAUTHENTICATED', 'Administrator access is required.')
    return
  }
  if (!PRIVATE_BUCKETS.has(bucket)) throw new ApiError(422, 'VALIDATION_ERROR', 'The storage bucket is not available.')
  if (['course-files','certificates','gallery'].includes(bucket) && user?.role !== 'ADMIN') {
    throw new ApiError(user ? 403 : 401, user ? 'FORBIDDEN' : 'UNAUTHENTICATED', 'Administrator access is required.')
  }
  if (bucket === 'profile-images' && !user) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in to continue.')
  if (!user && (!GUEST_BUCKETS.has(bucket) || !guest)) throw new ApiError(401, 'UNAUTHENTICATED', 'A valid upload authorization is required.')
}

function assertUploadClaim(payload: Record<string, unknown>, bucket: string, user: AuthUser | null, guest: string | null): void {
  if (payload.bucket !== bucket || typeof payload.diskName !== 'string' || typeof payload.path !== 'string'
    || typeof payload.originalName !== 'string' || typeof payload.mime !== 'string' || !Number.isSafeInteger(payload.size)) {
    throw new ApiError(400, 'INVALID_UPLOAD_TOKEN', 'The upload authorization is invalid or expired.')
  }
  if (payload.ownerId !== null && payload.ownerId !== undefined && String(payload.ownerId) !== user?.id) throw new ApiError(403, 'FORBIDDEN', 'This upload authorization belongs to another account.')
  if (payload.ownerId == null && (typeof payload.guestHash !== 'string' || payload.guestHash !== guest)) throw new ApiError(403, 'FORBIDDEN', 'This upload authorization belongs to another browser session.')
}

type SupabaseStorageConfig = { url: string; key: string }

function readSupabaseStorageConfig(env: StorageEnv): SupabaseStorageConfig {
  const rawUrl = String(env.SUPABASE_URL ?? '').trim()
  const key = String(env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim()
  let parsed: URL
  try { parsed = new URL(rawUrl) } catch { throw new ApiError(503, 'STORAGE_UNAVAILABLE', 'Image storage is not configured.') }
  if (parsed.protocol !== 'https:' || !parsed.hostname.endsWith('.supabase.co') || !key) {
    throw new ApiError(503, 'STORAGE_UNAVAILABLE', 'Image storage is not configured.')
  }
  return { url: parsed.origin, key }
}

function supabaseStorageHeaders(config: SupabaseStorageConfig, extra?: HeadersInit): Headers {
  const headers = new Headers(extra)
  headers.set('apikey', config.key)
  headers.set('authorization', `Bearer ${config.key}`)
  return headers
}

function createSupabaseUploadToken(config: SupabaseStorageConfig, claims: Record<string, unknown>): string {
  const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url')
  const signature = createHmac('sha256', config.key).update(payload).digest('base64url')
  return `${payload}.${signature}`
}

function verifySupabaseUploadToken(config: SupabaseStorageConfig, token: unknown): Record<string, unknown> {
  if (typeof token !== 'string' || token.length > 4096) throw new ApiError(400, 'INVALID_UPLOAD_TOKEN', 'The upload authorization is invalid or expired.')
  const parts = token.split('.')
  if (parts.length !== 2) throw new ApiError(400, 'INVALID_UPLOAD_TOKEN', 'The upload authorization is invalid or expired.')
  const expected = createHmac('sha256', config.key).update(parts[0]).digest()
  let supplied: Buffer
  try { supplied = Buffer.from(parts[1], 'base64url') } catch { throw new ApiError(400, 'INVALID_UPLOAD_TOKEN', 'The upload authorization is invalid or expired.') }
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new ApiError(400, 'INVALID_UPLOAD_TOKEN', 'The upload authorization is invalid or expired.')
  let claims: Record<string, unknown>
  try {
    const parsed = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid claims')
    claims = parsed as Record<string, unknown>
  } catch { throw new ApiError(400, 'INVALID_UPLOAD_TOKEN', 'The upload authorization is invalid or expired.') }
  if (typeof claims.exp !== 'number' || claims.exp < Date.now()) throw new ApiError(400, 'INVALID_UPLOAD_TOKEN', 'The upload authorization is invalid or expired.')
  return claims
}

function supabaseObjectPath(bucket: string, path: string, isPublic = false): string {
  return `/storage/v1/object/${isPublic ? 'public/' : ''}${bucket}/${encodeURIComponent(path)}`
}

async function initializeSupabaseUpload(config: SupabaseStorageConfig,bucket:string,path:string): Promise<string> {
  if(!PRIVATE_BUCKETS.has(bucket)&&!['site-images','site-videos'].includes(bucket)) throw new ApiError(422,'VALIDATION_ERROR','The storage bucket is not available.')
  const endpoint = new URL(`/storage/v1/object/upload/sign/${bucket}/${encodeURIComponent(path)}`, config.url)
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: supabaseStorageHeaders(config, { 'content-type': 'application/json' }),
    body: JSON.stringify({ upsert: false }),
  })
  if (!response.ok) throw new ApiError(503, 'STORAGE_UNAVAILABLE', 'File storage could not prepare the upload.')
  let result: Record<string, unknown>
  try { result = await response.json() as Record<string, unknown> } catch { throw new ApiError(503, 'STORAGE_UNAVAILABLE', 'File storage returned an invalid upload authorization.') }
  const signedPath = typeof result.url === 'string' ? result.url : ''
  const signedToken = typeof result.token === 'string' ? result.token : ''
  if (!signedPath.startsWith(`/object/upload/sign/${bucket}/`) || !signedToken) {
    throw new ApiError(503, 'STORAGE_UNAVAILABLE', 'File storage returned an invalid upload authorization.')
  }
  const uploadUrl = new URL(`/storage/v1${signedPath}`, config.url)
  uploadUrl.searchParams.set('token', signedToken)
  return uploadUrl.toString()
}

async function createSupabaseSignedDownload(config:SupabaseStorageConfig,bucket:string,path:string,filename:string,expiresIn=300):Promise<string>{
  const endpoint=new URL(`/storage/v1/object/sign/${bucket}/${encodeURIComponent(path)}`,config.url)
  const response=await fetch(endpoint,{method:'POST',headers:supabaseStorageHeaders(config,{'content-type':'application/json'}),body:JSON.stringify({expiresIn,download:filename})})
  if(!response.ok)throw new ApiError(503,'STORAGE_UNAVAILABLE','The file download could not be prepared.')
  let result:Record<string,unknown>
  try{result=await response.json() as Record<string,unknown>}catch{throw new ApiError(503,'STORAGE_UNAVAILABLE','Storage returned an invalid download authorization.')}
  const signed=typeof result.signedURL==='string'?result.signedURL:typeof result.signedUrl==='string'?result.signedUrl:''
  if(!signed)throw new ApiError(503,'STORAGE_UNAVAILABLE','Storage returned an invalid download authorization.')
  return new URL(signed,config.url).toString()
}

async function deleteSupabaseObject(config:SupabaseStorageConfig,bucket:string,path:string):Promise<void>{
  const response=await fetch(new URL(supabaseObjectPath(bucket,path),config.url),{method:'DELETE',headers:supabaseStorageHeaders(config)})
  if(!response.ok&&response.status!==404)throw new ApiError(503,'STORAGE_UNAVAILABLE','The file could not be removed.')
}

async function r2Head(config: ReturnType<typeof readR2Config>, key: string): Promise<{ size: number; mime: string }> {
  const result = await r2Fetch(presignHead(config, key), 'HEAD')
  if (result.status === 404) throw new ApiError(404, 'FILE_UNAVAILABLE', 'The uploaded file is unavailable.')
  if (!result.ok) throw new ApiError(503, 'STORAGE_UNAVAILABLE', 'File storage is temporarily unavailable.')
  const size = Number(result.headers.get('content-length'))
  const mime = result.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? ''
  if (!Number.isSafeInteger(size) || size < 0) throw new ApiError(503, 'STORAGE_UNAVAILABLE', 'File metadata could not be verified.')
  return { size, mime }
}

function sniffMatches(bytes: Uint8Array, mime: string): boolean {
  const text = Buffer.from(bytes).toString('latin1')
  if (mime === 'application/pdf') return text.startsWith('%PDF-')
  if (mime === 'image/png') return Buffer.from(bytes).subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
  if (mime === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (mime === 'image/gif') return text.startsWith('GIF87a') || text.startsWith('GIF89a')
  if (mime === 'image/webp') return text.slice(0,4) === 'RIFF' && text.slice(8,12) === 'WEBP'
  if (mime === 'video/mp4') return text.slice(4,8) === 'ftyp'
  if (mime === 'video/webm') return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3
  if (mime === 'video/ogg') return text.startsWith('OggS')
  if (mime === 'application/msword' || mime === 'application/vnd.ms-powerpoint') return Buffer.from(bytes).subarray(0,8).equals(Buffer.from([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]))
  if (mime === 'application/zip' || mime.includes('openxmlformats')) return text.startsWith('PK\x03\x04') || text.startsWith('PK\x05\x06') || text.startsWith('PK\x07\x08')
  return false
}

async function verifyObjectBytes(config: ReturnType<typeof readR2Config>, key: string, mime: string): Promise<void> {
  const signed = presignGet(config, key, 'application/octet-stream', 'inline', 60)
  const response = await r2Fetch(signed, 'GET', fetch, { range: 'bytes=0-63' })
  if (!response.ok && response.status !== 206) throw new ApiError(422, 'INVALID_FILE_CONTENT', 'The uploaded file content does not match its declared type.')
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (!sniffMatches(bytes, mime)) throw new ApiError(422, 'INVALID_FILE_CONTENT', 'The uploaded file content does not match its declared type.')
}

function fileAccessSql(file: StoredFile, user: AuthUser | null, guest: string | null, write: boolean): { sql: string; params: unknown[] } | null {
  if (user?.role === 'ADMIN') return { sql:'TRUE', params:[] }
  if (user && String(file.owner_id ?? '') === user.id) return { sql:'TRUE', params:[] }
  if (!file.owner_id && file.guest_hash && guest && file.guest_hash === guest) return { sql:'TRUE', params:[] }
  if (write) return null
  if (user && file.bucket === 'course-files') return {
    sql:`EXISTS (SELECT 1 FROM courses c JOIN enrollments e ON e.course_id=c.id
      WHERE c.material_path=$1 AND e.student_id=$2::numeric AND upper(e.status) IN ('APPROVED','COMPLETED'))`, params:[file.path,user.id],
  }
  if (user && file.bucket === 'certificates') return {
    sql:'EXISTS (SELECT 1 FROM certificates WHERE file_path=$1 AND student_id=$2::numeric)', params:[file.path,user.id],
  }
  if (user && file.bucket === 'admission-files') return {
    sql:`EXISTS (SELECT 1 FROM documents d WHERE d.file_path=$1 AND d.user_id=$2::numeric)
      OR EXISTS (SELECT 1 FROM admission_applications a WHERE a.user_id=$2::numeric AND a.documents @> $3::jsonb)`,
    params:[file.path,user.id,JSON.stringify([{path:file.path}])],
  }
  return null
}

async function assertFileAccess(database: Database, file: StoredFile, user: AuthUser | null, guest: string | null, write: boolean): Promise<void> {
  const condition = fileAccessSql(file,user,guest,write)
  if (!condition) throw new ApiError(403,'FORBIDDEN','File is unavailable or access was denied.')
  if (condition.sql !== 'TRUE') {
    const rows = await database.query<{ allowed: boolean }>(`SELECT (${condition.sql}) AS allowed`,condition.params)
    if (!publicFlag(rows[0]?.allowed)) throw new ApiError(403,'FORBIDDEN','File is unavailable or access was denied.')
  }
}

function fileIdPath(value: unknown): string {
  if (typeof value !== 'string' || value.length > 240 || value === '' || value.includes('..') || value.includes('\\') || value.startsWith('/') || !/^[A-Za-z0-9][A-Za-z0-9/._-]{0,239}$/.test(value)) {
    throw new ApiError(422,'INVALID_PATH','The file reference is invalid.')
  }
  return value
}

async function findFile(database: Database, bucket: string, path: string): Promise<StoredFile | null> {
  const rows = await database.query<StoredFile>('SELECT id::text AS id,bucket,path,disk_name,owner_id::text AS owner_id,guest_hash,original_name,mime,size::text AS size FROM private_files WHERE lower(bucket)=lower($1) AND path=$2 LIMIT 1',[bucket,path])
  return rows[0] ?? null
}

async function handleInitUpload(endpoint: 'private'|'image'|'video', request: StorageRequest, database: Database, env: StorageEnv): Promise<{ status:number; body:Record<string,unknown> }> {
  const body = jsonBody(request)
  const bucket = endpoint === 'private' ? String(body.bucket ?? '') : endpoint === 'image' ? 'site-images' : 'site-videos'
  const user = await optionalUser(request,database)
  const guest = guestHash(request)
  assertUploadPermission(bucket,endpoint,user,guest)
  const originalName = safeObjectName(body.name ?? body.filename, endpoint === 'image' ? 'image' : endpoint === 'video' ? 'video' : 'file')
  const { type,size } = validateType(bucket,endpoint,originalName,body.type ?? body.mime,body.size)
  await consumeRateLimit(database,env,'file-upload',user?.id ?? guest ?? request.ip ?? 'anonymous',30,3600)
  // New objects use Supabase Storage so course documents do not depend on a separately billed R2 account.
  const diskName = `s${newObjectId(31)}`
  const publicMedia = endpoint !== 'private'
  const path = `${newObjectId(publicMedia ? 16 : 24)}.${type.extension}`
  const expiresAt = Date.now() + 15 * 60 * 1000
  const config = readSupabaseStorageConfig(env)
  const token = createSupabaseUploadToken(config,{bucket,path,diskName,originalName,mime:type.mime,size,ownerId:user?.id ?? null,guestHash:user ? null : guest,publicMedia,exp:expiresAt})
  const uploadUrl = await initializeSupabaseUpload(config,bucket,path)
  if (endpoint === 'private') return { status:200, body:{ data:{ path,name:originalName,type:type.mime,size },uploadToken:token,uploadUrl,headers:{'content-type':type.mime},expiresAt,name:originalName,type:type.mime,size } }
  return { status:200, body:{ uploadToken:token,uploadUrl,headers:{'content-type':type.mime},expiresAt,name:originalName,type:type.mime,size } }
}

async function handleCompleteUpload(endpoint: 'private'|'image'|'video', request: StorageRequest, database: Database, env: StorageEnv): Promise<{ status:number; body:Record<string,unknown> }> {
  const body = jsonBody(request)
  const token = body.uploadToken ?? body.upload_token
  const bucket = endpoint === 'private' ? String(body.bucket ?? '') : endpoint === 'image' ? 'site-images' : 'site-videos'
  const config = readSupabaseStorageConfig(env)
  const claims = verifySupabaseUploadToken(config,token)
  const user = await optionalUser(request,database)
  const guest = guestHash(request)
  assertUploadPermission(bucket,endpoint,user,guest)
  assertUploadClaim(claims,bucket,user,guest)
  const diskName = String(claims.diskName)
  const logicalPath = String(claims.path)
  const expectedSize = Number(claims.size)
  const mime = String(claims.mime)
  const name = String(claims.originalName)
  if(!diskName.startsWith('s')||!/^s[a-f0-9]{62}$/.test(diskName)) throw new ApiError(400,'INVALID_UPLOAD_TOKEN','The upload authorization is invalid or expired.')
  const existing = await findFile(database,bucket,logicalPath)
  if (existing && existing.disk_name === diskName && existing.mime === mime && String(existing.size) === String(expectedSize)) {
    if (endpoint === 'private') return {status:200,body:{data:{path:existing.path,name:existing.original_name,type:existing.mime,size:Number(existing.size)}}}
    return {status:200,body:{url:`/api/media/${endpoint === 'image' ? 'images' : 'videos'}/${existing.path}`,name:existing.original_name,type:existing.mime,size:Number(existing.size)}}
  }
  const objectPath = supabaseObjectPath(bucket,logicalPath)
  const head = await fetch(new URL(objectPath,config.url),{method:'HEAD',headers:supabaseStorageHeaders(config)})
  if(head.status===404) throw new ApiError(404,'FILE_UNAVAILABLE','The uploaded file is unavailable.')
  if(!head.ok) throw new ApiError(503,'STORAGE_UNAVAILABLE','File storage is temporarily unavailable.')
  const actualSize=Number(head.headers.get('content-length'))
  const actualMime=head.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()??''
  if(actualSize!==expectedSize||actualMime!==mime) throw new ApiError(422,'INVALID_FILE_SIZE','The uploaded file metadata did not match its authorization.')
  const bytesResponse=await fetch(new URL(objectPath,config.url),{headers:supabaseStorageHeaders(config,{range:'bytes=0-63'})})
  if(!bytesResponse.ok&&bytesResponse.status!==206) throw new ApiError(422,'INVALID_FILE_CONTENT','The uploaded file content could not be verified.')
  const bytes=new Uint8Array(await bytesResponse.arrayBuffer())
  if(!sniffMatches(bytes,mime)) throw new ApiError(422,'INVALID_FILE_CONTENT','The uploaded file content does not match its declared type.')
  try {
    await database.query('INSERT INTO private_files(bucket,path,disk_name,owner_id,guest_hash,original_name,mime,size) VALUES($1,$2,$3,$4::numeric,$5,$6,$7,$8::numeric)',[
      bucket,logicalPath,diskName,claims.ownerId ?? null,claims.guestHash ?? null,name,mime,expectedSize,
    ])
  } catch(error) {
    const duplicate=await findFile(database,bucket,logicalPath).catch(()=>null)
    if(!duplicate||duplicate.disk_name!==diskName) throw error
  }
  if(endpoint==='private') return {status:201,body:{data:{path:logicalPath,name,type:mime,size:expectedSize}}}
  return {status:201,body:{url:`/api/media/${endpoint==='image'?'images':'videos'}/${logicalPath}`,name,type:mime,size:expectedSize}}
}

async function handlePrivateFiles(request: StorageRequest, response: ServerResponse, database: Database, env: StorageEnv): Promise<void> {
  const method = (request.method ?? 'GET').toUpperCase()
  const user = await optionalUser(request,database)
  const params = query(request)
  let body: Record<string,unknown> = {}
  if (method !== 'GET' && method !== 'HEAD') body = jsonBody(request)
  const bucket = String(params.get('bucket') ?? body.bucket ?? '')
  if (!PRIVATE_BUCKETS.has(bucket)) throw new ApiError(422,'VALIDATION_ERROR','The storage bucket is not available.')
  const path = fileIdPath(params.get('path') ?? body.path)
  const file = await findFile(database,bucket,path)
  if (!file) throw new ApiError(404,'FILE_UNAVAILABLE','File is unavailable or access was denied.')
  const write = method !== 'GET' && method !== 'HEAD'
  await assertFileAccess(database,file,user,guestHash(request),write)
  const supabaseBacked=file.disk_name.startsWith('s')
  const supabaseConfig=supabaseBacked?readSupabaseStorageConfig(env):null
  const config=supabaseBacked?null:readR2Config(env)
  const objectKey=supabaseBacked?null:privateObjectKey(file.disk_name)
  if (method === 'GET' || method === 'HEAD') {
    const infoOnly = params.get('info') === '1'
    if (infoOnly) {
      response.statusCode = 200
      response.setHeader('Content-Type','application/json; charset=utf-8')
      response.setHeader('Cache-Control','no-store')
      response.end(JSON.stringify({data:{name:file.original_name,type:file.mime,size:Number(file.size)}}))
      return
    }
    const head=supabaseConfig
      ? await fetch(new URL(supabaseObjectPath(bucket,path),supabaseConfig.url),{method:'HEAD',headers:supabaseStorageHeaders(supabaseConfig)})
      : await r2Fetch(presignHead(config!,objectKey!),'HEAD')
    if (head.status === 404) throw new ApiError(404,'FILE_UNAVAILABLE','File is unavailable.')
    if (!head.ok) throw new ApiError(503,'STORAGE_UNAVAILABLE','File storage is temporarily unavailable.')
    if(method==='HEAD'){
      response.statusCode=200
      response.setHeader('Content-Type',file.mime)
      response.setHeader('Content-Length',String(file.size))
      response.setHeader('Content-Disposition',safeDispositionName(file.original_name,'attachment'))
      response.setHeader('Cache-Control','private, no-store')
      response.setHeader('X-Content-Type-Options','nosniff')
      response.end()
      return
    }
    const disposition = safeDispositionName(file.original_name,'attachment')
    const downloadUrl=supabaseConfig
      ? await createSupabaseSignedDownload(supabaseConfig,bucket,path,file.original_name,300)
      : presignGet(config!,objectKey!,file.mime,disposition,300).url
    response.statusCode = 307
    response.setHeader('Location',downloadUrl)
    response.setHeader('Cache-Control','private, no-store')
    response.setHeader('X-Content-Type-Options','nosniff')
    response.end()
    return
  }
  if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH' && method !== 'DELETE') throw new ApiError(405,'METHOD_NOT_ALLOWED','Use GET, POST, PUT, PATCH, or DELETE for this file.')
  const action = String(body.action ?? '')
  if (action === 'delete') {
    if(supabaseConfig) await deleteSupabaseObject(supabaseConfig,bucket,path)
    else {
      const removed = await r2Fetch(presignDelete(config!,objectKey!),'DELETE')
      if (!removed.ok && removed.status !== 404) throw new ApiError(503,'STORAGE_UNAVAILABLE','The file could not be removed.')
    }
    await database.query('DELETE FROM private_files WHERE id=$1::numeric',[file.id])
    response.statusCode=200; response.setHeader('Content-Type','application/json; charset=utf-8'); response.setHeader('Cache-Control','no-store'); response.end(JSON.stringify({ok:true})); return
  }
  if (action === 'move') {
    const to = fileIdPath(body.to)
    if(supabaseConfig) {
      const moved=await fetch(new URL('/storage/v1/object/move',supabaseConfig.url),{
        method:'POST',headers:supabaseStorageHeaders(supabaseConfig,{'content-type':'application/json'}),
        body:JSON.stringify({bucketId:bucket,sourceKey:path,destinationKey:to}),
      })
      if(!moved.ok) throw new ApiError(503,'STORAGE_UNAVAILABLE','The file could not be moved in storage.')
    }
    try { await database.query('UPDATE private_files SET path=$1 WHERE id=$2::numeric',[to,file.id]) }
    catch (error) { if ((error as {code?:string}).code === '23505') throw new ApiError(409,'DUPLICATE_FILE_PATH','That file reference is already in use.'); throw error }
    response.statusCode=200; response.setHeader('Content-Type','application/json; charset=utf-8'); response.setHeader('Cache-Control','no-store'); response.end(JSON.stringify({data:{path:to}})); return
  }
  throw new ApiError(400,'INVALID_OPERATION','Choose a supported file operation.')
}

async function handleCourseMaterial(request: StorageRequest, response: ServerResponse, database: Database, env: StorageEnv): Promise<void> {
  const params = query(request)
  const slug = params.get('slug') ?? ''
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 180) throw new ApiError(422,'VALIDATION_ERROR','A valid course slug is required.')
  const rows = await database.query<QueryRow & {id:string;material_path:string|null;material_name:string|null;material_type:string|null;material_size:string|null;is_material_public:unknown;is_published:unknown;price:string|null}>(
    'SELECT id::text AS id,material_path,material_name,material_type,material_size::text AS material_size,is_material_public,is_published,price::text AS price FROM courses WHERE slug=$1 AND is_published=1 LIMIT 1',[slug])
  const course = rows[0]
  if (!course) throw new ApiError(404,'NOT_FOUND','Course material is unavailable.')
  const infoOnly = params.get('info') === '1'
  if (!course.material_path) {
    if (infoOnly) { response.statusCode=200; response.setHeader('Content-Type','application/json; charset=utf-8'); response.setHeader('Cache-Control','no-store'); response.end(JSON.stringify({available:false,restricted:false})); return }
    throw new ApiError(404,'NOT_FOUND','Course material is unavailable.')
  }
  const file = await findFile(database,'course-files',fileIdPath(course.material_path))
  if (!file) {
    if (infoOnly) { response.statusCode=200; response.setHeader('Content-Type','application/json; charset=utf-8'); response.setHeader('Cache-Control','no-store'); response.end(JSON.stringify({available:false,restricted:false})); return }
    throw new ApiError(404,'NOT_FOUND','Course material is unavailable.')
  }
  const supabaseBacked=file.disk_name.startsWith('s')
  const supabaseConfig=supabaseBacked?readSupabaseStorageConfig(env):null
  const config=supabaseBacked?null:readR2Config(env)
  const objectKey=supabaseBacked?null:privateObjectKey(file.disk_name)
  const exists=supabaseConfig
    ? await fetch(new URL(supabaseObjectPath('course-files',file.path),supabaseConfig.url),{method:'HEAD',headers:supabaseStorageHeaders(supabaseConfig)})
    : await r2Fetch(presignHead(config!,objectKey!),'HEAD')
  if (exists.status === 404) {
    if (infoOnly) { response.statusCode=200; response.setHeader('Content-Type','application/json; charset=utf-8'); response.setHeader('Cache-Control','no-store'); response.end(JSON.stringify({available:false,restricted:false})); return }
    throw new ApiError(404,'NOT_FOUND','Course material is unavailable.')
  }
  if (!exists.ok) throw new ApiError(503,'STORAGE_UNAVAILABLE','File storage is temporarily unavailable.')
  const user = await optionalUser(request,database)
  const isPublic = publicFlag(course.is_material_public)
  const isPaidCourse = Number(course.price ?? 0) > 0
  if (!isPublic || isPaidCourse) {
    const isAdmin = user?.role === 'ADMIN'
    const isStudent = user?.role === 'STUDENT'
    if (!isAdmin && !isStudent) {
      if (infoOnly) { response.statusCode=200; response.setHeader('Content-Type','application/json; charset=utf-8'); response.setHeader('Cache-Control','no-store'); response.end(JSON.stringify(isPaidCourse ? {available:false,restricted:true,requiresPayment:true} : {available:false,restricted:true})); return }
      throw new ApiError(user ? 403 : 401,'FORBIDDEN','Sign in with a student account to access course materials.')
    }
    // Enable only after the isolated Preview payment flow has passed end-to-end tests.
    if (!isAdmin && isPaidCourse && env.CPGH_ENFORCE_PAID_COURSE_ACCESS === 'true') {
      const accessRows = await database.query<{allowed:boolean}>(
        `SELECT EXISTS (
          SELECT 1
          FROM course_payments p
          INNER JOIN enrollments e
            ON e.id = p.enrollment_id
           AND e.student_id = p.student_id
           AND e.course_id = p.course_id
          WHERE p.student_id = $1::numeric
            AND p.course_id = $2::numeric
            AND p.status = 'SUCCESS'
            AND p.verified_at IS NOT NULL
            AND upper(COALESCE(e.status, '')) IN ('APPROVED','COMPLETED')
        ) AS allowed`,
        [user!.id, course.id],
      )
      if (!accessRows[0]?.allowed) {
        if (infoOnly) { response.statusCode=200; response.setHeader('Content-Type','application/json; charset=utf-8'); response.setHeader('Cache-Control','no-store'); response.end(JSON.stringify({available:false,restricted:true,requiresPayment:true})); return }
        throw new ApiError(403,'PAYMENT_REQUIRED','Complete payment for this course to access its learning materials.')
      }
    }
  }
  const name = safeObjectName(course.material_name || file.original_name,'course-material')
  const mime = file.mime
  if((request.method??'GET').toUpperCase()==='HEAD'){
    response.statusCode=200
    response.setHeader('Content-Type',mime)
    response.setHeader('Content-Length',String(file.size))
    response.setHeader('Accept-Ranges','bytes')
    response.setHeader('Cache-Control','private, no-store')
    response.setHeader('X-Content-Type-Options','nosniff')
    response.end()
    return
  }
  if (infoOnly) {
    response.statusCode=200; response.setHeader('Content-Type','application/json; charset=utf-8'); response.setHeader('Cache-Control','no-store')
    response.end(JSON.stringify({available:true,restricted:false,name,type:mime,size:Number(file.size),canPreview:mime==='application/pdf'})); return
  }
  const disposition = params.get('download') === '1' || mime !== 'application/pdf' ? 'attachment' : 'inline'
  const downloadUrl=supabaseConfig
    ? await createSupabaseSignedDownload(supabaseConfig,'course-files',file.path,name,300)
    : presignGet(config!,objectKey!,mime,safeDispositionName(name,disposition),300).url
  response.statusCode=307
  response.setHeader('Location',downloadUrl)
  response.setHeader('Cache-Control','private, no-store')
  response.setHeader('X-Content-Type-Options','nosniff')
  response.setHeader('Content-Security-Policy',"sandbox; default-src 'none'")
  response.end()
}

async function handlePublicMedia(request: StorageRequest,response: ServerResponse,database: Database,env: StorageEnv,kind:'image'|'video',filename:string):Promise<void> {
  const pattern = kind==='image' ? /^([a-f0-9]{32})\.(jpg|png|webp|gif)$/i : /^([a-f0-9]{32})\.(mp4|webm|ogv)$/i
  const match=pattern.exec(filename)
  if (!match) throw new ApiError(404,'NOT_FOUND','Media is unavailable.')
  const bucket = kind==='image'?'site-images':'site-videos'
  const file=await findFile(database,bucket,filename)
  if (!file) throw new ApiError(404,'NOT_FOUND','Media is unavailable.')
  if(file.disk_name.startsWith('s')) {
    const config=readSupabaseStorageConfig(env)
    const publicUrl=new URL(supabaseObjectPath(bucket,filename,true),config.url)
    const head=await fetch(publicUrl,{method:'HEAD'})
    if(head.status===404) throw new ApiError(404,'NOT_FOUND','Media is unavailable.')
    if(!head.ok) throw new ApiError(503,'STORAGE_UNAVAILABLE','Media storage is temporarily unavailable.')
    response.setHeader('X-Content-Type-Options','nosniff')
    response.setHeader('Accept-Ranges','bytes')
    response.setHeader('Cache-Control','public, max-age=60, stale-while-revalidate=30')
    response.setHeader('Content-Type',file.mime)
    const contentLength=head.headers.get('content-length')
    if(contentLength)response.setHeader('Content-Length',contentLength)
    if((request.method??'GET').toUpperCase()==='HEAD'){response.statusCode=200;response.end();return}
    response.statusCode=307;response.setHeader('Location',publicUrl.toString());response.end();return
  }
  if (kind === 'image') {
    const config = readSupabaseStorageConfig(env)
    const publicUrl = new URL(supabaseObjectPath('site-images',filename,true),config.url)
    const head = await fetch(publicUrl,{method:'HEAD'})
    if (head.status===404) {
      // Keep previously uploaded R2 images readable while new uploads move to Supabase.
      try {
        const legacyConfig = readR2Config(env)
        const legacyHead = await r2Fetch(presignHead(legacyConfig,privateObjectKey(file.disk_name)),'HEAD')
        if (legacyHead.ok) {
          response.setHeader('X-Content-Type-Options','nosniff')
          response.setHeader('Accept-Ranges','bytes')
          response.setHeader('Cache-Control','public, max-age=60, stale-while-revalidate=30')
          response.setHeader('Content-Type',file.mime)
          const legacyLength=legacyHead.headers.get('content-length')
          if (legacyLength) response.setHeader('Content-Length',legacyLength)
          if ((request.method??'GET').toUpperCase()==='HEAD') { response.statusCode=200; response.end(); return }
          const legacyUrl=presignGet(legacyConfig,privateObjectKey(file.disk_name),file.mime,safeDispositionName(file.original_name,'inline'),300)
          response.statusCode=307; response.setHeader('Location',legacyUrl.url); response.end()
          return
        }
      } catch (error) {
        // Missing legacy R2 configuration is expected after the Supabase-only migration.
        if (!(error instanceof ApiError) || error.code !== 'STORAGE_NOT_CONFIGURED') throw error
      }
      throw new ApiError(404,'NOT_FOUND','Media is unavailable.')
    }
    if (!head.ok) throw new ApiError(503,'STORAGE_UNAVAILABLE','Media storage is temporarily unavailable.')
    response.setHeader('X-Content-Type-Options','nosniff')
    response.setHeader('Accept-Ranges','bytes')
    response.setHeader('Cache-Control','public, max-age=60, stale-while-revalidate=30')
    response.setHeader('Content-Type',file.mime)
    const contentLength=head.headers.get('content-length')
    if (contentLength) response.setHeader('Content-Length',contentLength)
    if ((request.method??'GET').toUpperCase()==='HEAD') { response.statusCode=200; response.end(); return }
    response.statusCode=307; response.setHeader('Location',publicUrl.toString()); response.end()
    return
  }
  const config=readR2Config(env)
  const head=await r2Fetch(presignHead(config,privateObjectKey(file.disk_name)),'HEAD')
  if (head.status===404) throw new ApiError(404,'NOT_FOUND','Media is unavailable.')
  if (!head.ok) throw new ApiError(503,'STORAGE_UNAVAILABLE','Media storage is temporarily unavailable.')
  response.setHeader('X-Content-Type-Options','nosniff')
  response.setHeader('Accept-Ranges','bytes')
  response.setHeader('Cache-Control','public, max-age=60, stale-while-revalidate=30')
  response.setHeader('Content-Type',file.mime)
  const contentLength=head.headers.get('content-length')
  if (contentLength) response.setHeader('Content-Length',contentLength)
  if ((request.method??'GET').toUpperCase()==='HEAD') { response.statusCode=200; response.end(); return }
  const signed=presignGet(config,privateObjectKey(file.disk_name),file.mime,safeDispositionName(file.original_name,'inline'),300)
  response.statusCode=307; response.setHeader('Location',signed.url); response.end()
}

export async function handleStorageRoute(
  routeName:string,request:StorageRequest,response:ServerResponse,database:Database,env:StorageEnv,
):Promise<void> {
  if (routeName==='files') {
    const method=(request.method??'GET').toUpperCase()
    if (method==='POST' && request.body && typeof request.body==='object' && !Array.isArray(request.body) && ['create-upload','complete-upload'].includes(String((request.body as Record<string,unknown>).action))) {
      const action=String((request.body as Record<string,unknown>).action)
      const result=action==='create-upload'?await handleInitUpload('private',request,database,env):await handleCompleteUpload('private',request,database,env)
      response.statusCode=result.status; response.setHeader('Content-Type','application/json; charset=utf-8'); response.setHeader('Cache-Control','no-store'); response.end(JSON.stringify(result.body)); return
    }
    if (method==='POST' && request.body && typeof request.body==='object' && !Array.isArray(request.body) && (request.body as Record<string,unknown>).action==='init') throw new ApiError(400,'INVALID_OPERATION','Use create-upload, upload the file directly to its signed storage URL, then call complete-upload.')
    if (method==='POST' && request.headers['content-type'] && String(request.headers['content-type']).toLowerCase().includes('multipart/form-data')) throw new ApiError(415,'DIRECT_UPLOAD_REQUIRED','This API accepts signed direct uploads; the browser client must upload to the signed storage URL.')
    return handlePrivateFiles(request,response,database,env)
  }
  if (routeName==='course-material') return handleCourseMaterial(request,response,database,env)
  if (routeName==='uploads-images' || routeName==='uploads-videos') {
    const endpoint=routeName==='uploads-images'?'image':'video'
    if (request.method!=='POST') throw new ApiError(405,'METHOD_NOT_ALLOWED','Use POST for uploads.')
    const action=String((request.body as Record<string,unknown>|undefined)?.action ?? '')
    if (action==='create-upload') {
      const result=await handleInitUpload(endpoint,request,database,env)
      response.statusCode=result.status; response.setHeader('Content-Type','application/json; charset=utf-8'); response.setHeader('Cache-Control','no-store'); response.end(JSON.stringify(result.body)); return
    }
    if (action==='complete-upload') {
      const result=await handleCompleteUpload(endpoint,request,database,env)
      response.statusCode=result.status; response.setHeader('Content-Type','application/json; charset=utf-8'); response.setHeader('Cache-Control','no-store'); response.end(JSON.stringify(result.body)); return
    }
    if (request.headers['content-type'] && String(request.headers['content-type']).toLowerCase().includes('multipart/form-data')) throw new ApiError(415,'DIRECT_UPLOAD_REQUIRED','This API accepts signed direct uploads; the browser client must upload to the signed storage URL.')
    throw new ApiError(400,'INVALID_OPERATION','Choose create-upload or complete-upload.')
  }
  const mediaMatch=/^legacy-(image|video)-media$/.exec(routeName)
  if (mediaMatch) {
    const pathname=new URL(request.url??'/', 'http://vercel.internal').pathname
    const filename=pathname.split('/').pop()??''
    return handlePublicMedia(request,response,database,env,mediaMatch[1] as 'image'|'video',filename)
  }
  throw new ApiError(404,'NOT_FOUND','API endpoint not found.')
}
