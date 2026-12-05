import { createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingHttpHeaders, ServerResponse } from 'node:http'
import { ApiError } from './errors.ts'
import type { Database, QueryRow } from './db.ts'
import type { Environment } from './env.ts'

const OUTBOX_AAD = 'cpgh-email-outbox-v1'
const BREVO_URL = 'https://api.brevo.com/v3/smtp/email'
const MAX_BATCH = 5

type OutboxJob = QueryRow & {
  id: string
  user_id: string
  purpose: 'verify'|'reset'
  token_hash: string
  code_ciphertext: Uint8Array|string
  code_nonce: Uint8Array|string
  code_tag: Uint8Array|string
  attempts: number|string
  max_attempts: number|string
  lease_token: string
}
type EmailAccount = { email:string; email_verified:unknown; is_archived:unknown }
type WorkerEnvironment = Environment & Record<string,string|undefined>
type RequestLike = {
  method?:string
  url?:string
  headers:IncomingHttpHeaders|Record<string,string|string[]|undefined>
  body?:unknown
  rawBody?:string|Uint8Array
  [Symbol.asyncIterator]?:()=>AsyncIterator<string|Uint8Array>
}

function secretKey(env:WorkerEnvironment):Buffer {
  const encoded=env.CPGH_EMAIL_OUTBOX_KEY?.trim()??''
  if (!/^[A-Za-z0-9+/]{43}=$/.test(encoded)) throw new ApiError(503,'EMAIL_UNAVAILABLE','The email queue is not configured.')
  const key=Buffer.from(encoded,'base64')
  if (key.length!==32||key.toString('base64')!==encoded) throw new ApiError(503,'EMAIL_UNAVAILABLE','The email queue is not configured.')
  return key
}

type MailConfig={provider:'brevo'|'resend';apiKey:string;from:string;fromName:string}
function mailConfig(env:WorkerEnvironment):MailConfig {
  const requested=(env.CPGH_EMAIL_PROVIDER?.trim().toLowerCase()??'')
  const provider=requested || (env.RESEND_API_KEY?.trim()?'resend':'brevo')
  if(provider!=='brevo'&&provider!=='resend') throw new ApiError(503,'EMAIL_UNAVAILABLE','The configured email provider is not supported.')
  // Vercel dashboard copy/paste can leave embedded line breaks in secret/config values.
  // Remove only CR/LF characters; never log or expose either value.
  const apiKey=((provider==='resend'?env.RESEND_API_KEY:env.CPGH_BREVO_API_KEY)??'').replace(/[\\r\\n]/g,'').trim()
  const rawFrom=((provider==='resend'?env.RESEND_FROM:env.CPGH_MAIL_FROM)??'').replace(/[\\r\\n]+/g,' ').trim()
  let from=rawFrom
  let fromName=(env.CPGH_MAIL_FROM_NAME?.trim()??'CP Giraneza Health').replace(/[\\r\\n\\u0000-\\u001f\\u007f]/g,' ').slice(0,100)
  if(provider==='resend'){
    const formatted=/^([^<>\\r\\n]{1,100})\\s*<([^<>\\s]+@[^<>\\s]+)>$/.exec(rawFrom)
    if(formatted){fromName=formatted[1].trim()||fromName;from=formatted[2].trim()}
  }
  const invalidReasons = {
    apiKeyMissing: apiKey.length === 0,
    apiKeyLengthInvalid: apiKey.length > 0 && (apiKey.length < 20 || apiKey.length > 512),
    apiKeyHasNewline: /[\\r\\n]/.test(apiKey),
    senderMissing: from.length === 0,
    senderEmailInvalid: from.length > 0 && !/^\\S+@\\S+\\.\\S+$/.test(from),
    senderHasNewline: /[\\r\\n]/.test(from),
  }
  if (Object.values(invalidReasons).some(Boolean)) {
    // Safe diagnostics only: never log API keys, sender addresses, or secret values.
    try {
      console.error(JSON.stringify({
        event: 'email_provider_configuration_invalid',
        provider,
        apiKeyPresent: apiKey.length > 0,
        apiKeyLength: apiKey.length,
        senderPresent: from.length > 0,
        senderDisplayNameFormat: provider === 'resend' ? rawFrom.includes('<') && rawFrom.includes('>') : false,
        invalidReasons,
      }))
    } catch {
      // Diagnostics must never change the configuration error.
    }
    throw new ApiError(503,'EMAIL_UNAVAILABLE',provider==='resend'?'Resend email delivery is not configured.':'Brevo email delivery is not configured.')
  }
  return {provider,apiKey,from,fromName}
}

export function validateEmailDeliveryConfiguration(env:Environment):void {
  mailConfig(env as WorkerEnvironment)
}

function asBytes(value:Uint8Array|string):Buffer {
  if (value instanceof Uint8Array) return Buffer.from(value)
  if (typeof value==='string'&&/^\\x[0-9a-f]*$/i.test(value)) return Buffer.from(value.slice(2),'hex')
  if (typeof value==='string') return Buffer.from(value,'base64')
  throw new ApiError(503,'EMAIL_UNAVAILABLE','The email queue payload is unavailable.')
}

export function decryptOutboxCode(job:Pick<OutboxJob,'code_ciphertext'|'code_nonce'|'code_tag'>,env:WorkerEnvironment):string {
  const nonce=asBytes(job.code_nonce)
  const ciphertext=asBytes(job.code_ciphertext)
  const tag=asBytes(job.code_tag)
  if(nonce.length!==12||tag.length!==16||ciphertext.length>64) throw new ApiError(503,'EMAIL_UNAVAILABLE','The email queue payload is unavailable.')
  try {
    const decipher=createDecipheriv('aes-256-gcm',secretKey(env),nonce)
    decipher.setAAD(Buffer.from(OUTBOX_AAD,'utf8'))
    decipher.setAuthTag(tag)
    const code=Buffer.concat([decipher.update(ciphertext),decipher.final()]).toString('utf8')
    if(!/^\d{6}$/.test(code)) throw new Error('invalid')
    return code
  } catch { throw new ApiError(503,'EMAIL_UNAVAILABLE','The email queue payload is unavailable.') }
}

function emailContent(purpose:'verify'|'reset',code:string):{subject:string;textContent:string;htmlContent:string} {
  const action=purpose==='verify'?'verify your email address':'reset your password'
  const subject=purpose==='verify'?'Verify your CP Giraneza Health email':'Reset your CP Giraneza Health password'
  return {
    subject,
    textContent:`Use this code to ${action}: ${code}\n\nThis code expires 15 minutes after delivery. If you did not request this, you can ignore this message.`,
    htmlContent:`<!doctype html><html><body><p>Use this code to ${action}:</p><p style="font-size:28px;font-weight:700;letter-spacing:6px">${code}</p><p>This code expires 15 minutes after delivery. If you did not request this, you can ignore this message.</p></body></html>`,
  }
}

export type BrevoSendResult={accepted:boolean;errorCode?:string}

export async function sendBrevoCode(
  email:string,purpose:'verify'|'reset',code:string,env:WorkerEnvironment,fetcher:typeof fetch=fetch,
):Promise<BrevoSendResult> {
  const config=mailConfig(env)
  if(!/^\S+@\S+\.\S+$/.test(email)||/[\r\n]/.test(email)||!/^\d{6}$/.test(code)||!['verify','reset'].includes(purpose)) return {accepted:false,errorCode:'invalid_message'}
  const content=emailContent(purpose,code)
  const controller=new AbortController()
  const timeout=setTimeout(()=>controller.abort(),8_000)
  const prefix=config.provider
  const endpoint=prefix==='resend'?'https://api.resend.com/emails':BREVO_URL
  const payload=prefix==='resend'
    ? {from:`${config.fromName} <${config.from}>`,to:[email],subject:content.subject,text:content.textContent,html:content.htmlContent}
    : {sender:{email:config.from,name:config.fromName},to:[{email}],subject:content.subject,textContent:content.textContent,htmlContent:content.htmlContent}
  try {
    const response=await fetcher(endpoint,{
      method:'POST',signal:controller.signal,
      headers:{'accept':'application/json','content-type':'application/json',[prefix==='resend'?'authorization':'api-key']:`${prefix==='resend'?'Bearer ':''}${config.apiKey}`},
      body:JSON.stringify(payload),
    })
    if(response.status>=200&&response.status<300) return {accepted:true}
    if(response.status===401||response.status===403) return {accepted:false,errorCode:`${prefix}_auth_${response.status}`}
    if(response.status===429) return {accepted:false,errorCode:`${prefix}_rate_limited`}
    if(response.status>=500) return {accepted:false,errorCode:`${prefix}_server_${response.status}`}
    return {accepted:false,errorCode:`${prefix}_rejected_${response.status}`}
  } catch(error) {
    return {accepted:false,errorCode:error instanceof Error&&error.name==='AbortError'?`${prefix}_timeout`:`${prefix}_network_error`}
  } finally { clearTimeout(timeout) }
}

function bool(value:unknown):boolean{return value===true||value===1||value==='1'||value==='t'||value==='true'}
function retryDelay(attempt:number):number{return Math.min(3600,30*(2**Math.max(0,attempt-1)))}

async function claimNext(database:Database):Promise<OutboxJob|null> {
  const leaseToken=randomBytes(16).toString('hex')
  const rows=await database.query<OutboxJob>(`WITH candidate AS MATERIALIZED (
    SELECT id FROM api_email_outbox
     WHERE (status='queued' AND available_at <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))
        OR (status='processing' AND (locked_until IS NULL OR locked_until <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')))
     ORDER BY available_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE api_email_outbox e SET status='processing',attempts=e.attempts+1,
      locked_until=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') + INTERVAL '120 seconds',lease_token=$1,updated_at=CURRENT_TIMESTAMP
      FROM candidate c WHERE e.id=c.id
    RETURNING e.id::text AS id,e.user_id::text AS user_id,e.purpose,e.token_hash,e.code_ciphertext,e.code_nonce,e.code_tag,
      e.attempts,e.max_attempts,e.lease_token
  ) SELECT * FROM claimed`,[leaseToken])
  return rows[0]??null
}

async function updateCancelled(database:Database,job:OutboxJob,reason:string):Promise<void>{
  await database.query("UPDATE api_email_outbox SET status='cancelled',locked_until=NULL,lease_token=NULL,last_error_code=$1,updated_at=CURRENT_TIMESTAMP WHERE id=$2::numeric AND status='processing' AND lease_token=$3",[reason,job.id,job.lease_token])
}

async function processOne(database:Database,job:OutboxJob,env:WorkerEnvironment,fetcher:typeof fetch):Promise<'sent'|'failed'|'queued'|'cancelled'> {
  const accountRows=await database.query<EmailAccount>('SELECT email,email_verified,is_archived FROM health WHERE id=$1::numeric LIMIT 1',[job.user_id])
  const account=accountRows[0]
  const tokenRows=await database.query<{token_hash:string}>('SELECT token_hash FROM api_email_tokens WHERE user_id=$1::numeric AND lower(purpose)=lower($2) LIMIT 1',[job.user_id,job.purpose])
  const token=tokenRows[0]
  const reason=!account?'account_missing':bool(account.is_archived)?'account_archived':job.purpose==='verify'&&bool(account.email_verified)?'already_verified':!token?'token_missing':token.token_hash!==job.token_hash?'token_mismatch':null
  if(reason){await updateCancelled(database,job,reason);return 'cancelled'}
  const refreshed=await database.query<{token_hash:string}>(`UPDATE api_email_tokens SET expires_at=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')+INTERVAL '15 minutes'
    WHERE user_id=$1::numeric AND lower(purpose)=lower($2) AND token_hash=$3 RETURNING token_hash`,[job.user_id,job.purpose,job.token_hash])
  if(!refreshed[0]){await updateCancelled(database,job,'token_superseded');return 'cancelled'}
  const code=decryptOutboxCode(job,env)
  const result=await sendBrevoCode(account!.email,job.purpose,code,env,fetcher)
  const attempt=Number(job.attempts)
  const maxAttempts=Number(job.max_attempts)
  if(result.accepted){
    await database.query("UPDATE api_email_outbox SET status='sent',sent_at=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),locked_until=NULL,lease_token=NULL,last_error_code=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=$1::numeric AND status='processing' AND lease_token=$2",[job.id,job.lease_token])
    return 'sent'
  }
  const failureCode=result.errorCode??'delivery_failed'
  if(attempt>=maxAttempts){
    await database.query("UPDATE api_email_outbox SET status='failed',locked_until=NULL,lease_token=NULL,last_error_code=$1,updated_at=CURRENT_TIMESTAMP WHERE id=$2::numeric AND status='processing' AND lease_token=$3",[failureCode,job.id,job.lease_token])
    return 'failed'
  }
  const delay=retryDelay(attempt)
  await database.query(`UPDATE api_email_outbox SET status='queued',available_at=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')+($1::text||' seconds')::interval,
    locked_until=NULL,lease_token=NULL,last_error_code=$2,updated_at=CURRENT_TIMESTAMP WHERE id=$3::numeric AND status='processing' AND lease_token=$4`,[delay,failureCode,job.id,job.lease_token])
  return 'queued'
}

export async function dispatchOutboxBatch(
  database:Database,env:WorkerEnvironment,fetcher:typeof fetch=fetch,maxJobs=MAX_BATCH,
):Promise<{processed:number;sent:number;failed:number;queued:number;cancelled:number}> {
  secretKey(env)
  mailConfig(env)
  if(!Number.isInteger(maxJobs)||maxJobs<1||maxJobs>MAX_BATCH) throw new ApiError(400,'INVALID_BATCH','The email worker batch size is invalid.')
  const totals={processed:0,sent:0,failed:0,queued:0,cancelled:0}
  for(let i=0;i<maxJobs;i++){
    const job=await claimNext(database)
    if(!job)break
    const result=await processOne(database,job,env,fetcher)
    totals.processed++; totals[result]++
  }
  return totals
}

function requestHeader(headers:RequestLike['headers'],name:string):string|undefined{
  const value=headers[name.toLowerCase()]
  return Array.isArray(value)?value[0]:value
}

function safeSecretEqual(left:string,right:string):boolean{
  const a=Buffer.from(left,'utf8');const b=Buffer.from(right,'utf8')
  return a.length===b.length&&timingSafeEqual(a,b)
}

type QStashClaims={iss:string;sub:string;exp:number;nbf:number;iat:number;body:string;jti:string}

function decodeBase64Url(value:string):Buffer{
  if(!/^[A-Za-z0-9_-]+$/.test(value)||value.length%4===1)throw new Error('invalid')
  const decoded=Buffer.from(value,'base64url')
  if(decoded.toString('base64url')!==value)throw new Error('invalid')
  return decoded
}

function readQStashKeys(env:WorkerEnvironment):{current:string;next:string}|null{
  const current=env.QSTASH_CURRENT_SIGNING_KEY?.trim()??''
  const next=env.QSTASH_NEXT_SIGNING_KEY?.trim()??''
  if(!current&&!next)return null
  if(Buffer.byteLength(current,'utf8')<32||Buffer.byteLength(next,'utf8')<32){
    throw new ApiError(503,'EMAIL_WORKER_NOT_CONFIGURED','QStash signature verification is not configured.')
  }
  return {current,next}
}

async function originalRequestBody(request:RequestLike):Promise<Buffer>{
  const raw=request.rawBody??request.body
  if(typeof raw==='string')return Buffer.from(raw,'utf8')
  if(raw instanceof Uint8Array)return Buffer.from(raw)
  if(raw!==undefined&&raw!==null)throw new Error('unavailable')

  const chunks:Buffer[]=[]
  let size=0
  if(request[Symbol.asyncIterator]){
    for await(const chunk of request as AsyncIterable<string|Uint8Array>){
      const bytes=typeof chunk==='string'?Buffer.from(chunk,'utf8'):Buffer.from(chunk)
      size+=bytes.length
      if(size>1_048_576)throw new Error('too_large')
      chunks.push(bytes)
    }
  }
  return Buffer.concat(chunks,size)
}

function requestDestinationUrl(request:RequestLike):string{
  const rawUrl=request.url
  if(!rawUrl||rawUrl.length>4096)throw new Error('unavailable')
  const absolute=/^https:\/\//i.test(rawUrl)
    ? new URL(rawUrl)
    : (()=>{
        const host=requestHeader(request.headers,'x-forwarded-host')??requestHeader(request.headers,'host')
        const proto=(requestHeader(request.headers,'x-forwarded-proto')??'https').split(',')[0].trim().toLowerCase()
        if(!host||/[\s,/@\\]/.test(host)||proto!=='https')throw new Error('unavailable')
        return new URL(rawUrl,`https://${host}`)
      })()
  if(absolute.protocol!=='https:'||absolute.username||absolute.password||absolute.hash)throw new Error('unavailable')
  return absolute.toString()
}

async function verifyQStashSignature(request:RequestLike,signature:string,keys:{current:string;next:string},nowSeconds=Math.floor(Date.now()/1000)):Promise<void>{
  try{
    if(signature.length>8192)throw new Error('invalid')
    const parts=signature.split('.')
    if(parts.length!==3)throw new Error('invalid')
    const [encodedHeader,encodedClaims,encodedSignature]=parts
    const header=JSON.parse(decodeBase64Url(encodedHeader).toString('utf8')) as {alg?:unknown;typ?:unknown}
    if(header.alg!=='HS256'||header.typ!=='JWT')throw new Error('invalid')
    const claims=JSON.parse(decodeBase64Url(encodedClaims).toString('utf8')) as QStashClaims
    if(claims.iss!=='Upstash'||typeof claims.sub!=='string'||claims.sub!==requestDestinationUrl(request)
      ||!Number.isSafeInteger(claims.exp)||claims.exp<=nowSeconds
      ||!Number.isSafeInteger(claims.nbf)||claims.nbf>nowSeconds
      ||!Number.isSafeInteger(claims.iat)||claims.iat>nowSeconds
      ||typeof claims.jti!=='string'||claims.jti.length<1||claims.jti.length>256
      ||typeof claims.body!=='string')throw new Error('invalid')

    const signingInput=`${encodedHeader}.${encodedClaims}`
    const supplied=decodeBase64Url(encodedSignature)
    const matches=[keys.current,keys.next].some(key=>{
      const expected=createHmac('sha256',key).update(signingInput,'utf8').digest()
      return supplied.length===expected.length&&timingSafeEqual(supplied,expected)
    })
    if(!matches)throw new Error('invalid')

    const body=await originalRequestBody(request)
    const expectedBodyHash=createHash('sha256').update(body).digest('base64url')
    if(claims.body.replace(/=+$/,'')!==expectedBodyHash)throw new Error('invalid')
  }catch{
    throw new ApiError(401,'UNAUTHENTICATED','A valid QStash signature is required.')
  }
}

export async function handleEmailWorkerRoute(request:RequestLike,response:ServerResponse,database:Database,env:WorkerEnvironment,fetcher:typeof fetch=fetch):Promise<void>{
  const method=(request.method??'GET').toUpperCase()
  if(method!=='POST'&&method!=='GET')throw new ApiError(405,'METHOD_NOT_ALLOWED','Use GET or POST to dispatch email.')
  const secrets=[env.CPGH_EMAIL_WORKER_SECRET,env.CRON_SECRET].map((value)=>value?.trim()??'').filter(Boolean)
  if(!secrets.length||secrets.some((secret)=>Buffer.byteLength(secret,'utf8')<32))throw new ApiError(503,'EMAIL_WORKER_NOT_CONFIGURED','The email worker is not configured.')
  const authorization=requestHeader(request.headers,'authorization')??''
  const supplied=authorization.startsWith('Bearer ')?authorization.slice(7):''
  let authorized=false
  for(const secret of secrets)authorized=safeSecretEqual(secret,supplied)||authorized
  if(!authorized)throw new ApiError(401,'UNAUTHENTICATED','Worker authorization is required.')
  const signingKeys=readQStashKeys(env)
  if(signingKeys){
    const signature=requestHeader(request.headers,'upstash-signature')??''
    if(!signature)throw new ApiError(401,'UNAUTHENTICATED','A valid QStash signature is required.')
    await verifyQStashSignature(request,signature,signingKeys)
  }
  const result=await dispatchOutboxBatch(database,env,fetcher)
  response.statusCode=200;response.setHeader('Content-Type','application/json; charset=utf-8');response.setHeader('Cache-Control','no-store');response.end(JSON.stringify({ok:true,...result}))
}
