import assert from 'node:assert/strict'
import { createCipheriv, createHash, createHmac } from 'node:crypto'
import test from 'node:test'
import type { Database, QueryRow } from '../api/_lib/db.ts'
import { ApiError } from '../api/_lib/errors.ts'
import { dispatchOutboxBatch, handleEmailWorkerRoute, sendBrevoCode } from '../api/_lib/email-worker.ts'
import { createUploadToken, presignGet, presignPut, readR2Config, verifyUploadToken } from '../api/_lib/r2-storage.ts'
import { handleStorageRoute } from '../api/_lib/storage-service.ts'

const R2_ENV={
  CPGH_R2_ACCOUNT_ID:'a'.repeat(32), CPGH_R2_ACCESS_KEY_ID:'syntheticaccesskey',
  CPGH_R2_SECRET_ACCESS_KEY:'synthetic-r2-secret-'.padEnd(40,'x'), CPGH_R2_BUCKET:'cpgh-private-test',
  CPGH_UPLOAD_SIGNING_KEY:'synthetic-upload-signing-key-'.padEnd(40,'x'),
  CPGH_RATE_LIMIT_KEY:'synthetic-rate-limit-key-'.padEnd(40,'x'),
}
const SUPABASE_STORAGE_ENV={
  CPGH_RATE_LIMIT_KEY:'synthetic-rate-limit-key-'.padEnd(40,'x'),
  SUPABASE_URL:'https://zqwpqwfbrfrhutnbisui.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY:'synthetic-supabase-service-role-key-'.padEnd(48,'s'),
}
const EMAIL_ENV={
  CPGH_EMAIL_OUTBOX_KEY:Buffer.alloc(32,7).toString('base64'),
  CPGH_BREVO_API_KEY:'synthetic-brevo-api-key-'.padEnd(32,'x'),
  CPGH_MAIL_FROM:'noreply@example.rw', CPGH_MAIL_FROM_NAME:'CP Giraneza Health',
  CPGH_EMAIL_WORKER_SECRET:'synthetic-worker-secret-'.padEnd(40,'x'),
}
const QSTASH_ENV={
  ...EMAIL_ENV,
  QSTASH_CURRENT_SIGNING_KEY:'synthetic-qstash-current-signing-key-'.padEnd(48,'c'),
  QSTASH_NEXT_SIGNING_KEY:'synthetic-qstash-next-signing-key-'.padEnd(48,'n'),
}

class TestResponse {
  statusCode=200
  headers:Record<string,string|number>={}
  body=''
  setHeader(name:string,value:string|number){this.headers[name.toLowerCase()]=value;return this}
  end(value?:string|Uint8Array){this.body=value===undefined?'':Buffer.from(value).toString('utf8');return this}
}

function mockRequest(method:string,url:string,headers:Record<string,string>={},body?:unknown){
  return {method,url,headers,body} as never
}

function sessionRow(role:'ADMIN'|'STUDENT'='ADMIN',id='909'):QueryRow{
  return {id,email:`synthetic-${role.toLowerCase()}@example.rw`,first_name:'Synthetic',last_name:role==='ADMIN'?'Admin':'Student',name:`Synthetic ${role}`,role,status:'ACTIVE',email_verified:1,is_archived:0,created_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-01T00:00:00Z',age:null,gender:null,programme:null,location:null,district:null,province:null,student_number:null,profile_image:null,languages:null,identification_number:null,country:'Rwanda'}
}

function storageDatabase(existingFile?:QueryRow,session:QueryRow=sessionRow()):{database:Database;calls:Array<{sql:string;params:readonly unknown[]}>}{
  const calls:Array<{sql:string;params:readonly unknown[]}>=[]
  const database:Database={async query<Row extends QueryRow=QueryRow>(text:string,params:readonly unknown[]=[]):Promise<Row[]>{
    calls.push({sql:text,params})
    if(text.includes('FROM api_sessions'))return [session] as unknown as Row[]
    if(text.includes('INSERT INTO api_action_limits'))return [{attempts:1}] as unknown as Row[]
    if(text.includes('FROM private_files'))return existingFile?[existingFile] as unknown as Row[]:[]
    return []
  }}
  return {database,calls}
}

function encryptCode(code:string){
  const nonce=Buffer.alloc(12,5)
  const cipher=createCipheriv('aes-256-gcm',Buffer.alloc(32,7),nonce)
  cipher.setAAD(Buffer.from('cpgh-email-outbox-v1','utf8'))
  const ciphertext=Buffer.concat([cipher.update(code,'utf8'),cipher.final()])
  return {nonce,ciphertext,tag:cipher.getAuthTag()}
}

function signQStashRequest(body:string,url:string,key=QSTASH_ENV.QSTASH_CURRENT_SIGNING_KEY,overrides:Record<string,unknown>={}){
  const now=Math.floor(Date.now()/1000)
  const header=Buffer.from(JSON.stringify({alg:'HS256',typ:'JWT'})).toString('base64url')
  const claims=Buffer.from(JSON.stringify({
    iss:'Upstash',sub:url,exp:now+300,nbf:now-1,iat:now-1,jti:'synthetic-qstash-jti',
    body:createHash('sha256').update(body).digest('base64url'),...overrides,
  })).toString('base64url')
  const input=`${header}.${claims}`
  return `${input}.${createHmac('sha256',key).update(input).digest('base64url')}`
}

function syntheticEmailDatabase(providerAttempts=1,maxAttempts=5):{database:Database;calls:Array<{sql:string;params:readonly unknown[]}>}{
  const calls:Array<{sql:string;params:readonly unknown[]}>=[]
  const encrypted=encryptCode('482631')
  let claimed=false
  const database:Database={async query<Row extends QueryRow=QueryRow>(text:string,params:readonly unknown[]=[]):Promise<Row[]>{
    calls.push({sql:text,params})
    if(text.includes('WITH candidate AS MATERIALIZED')){
      if(claimed)return []
      claimed=true
      return [{id:'808',user_id:'909',purpose:'verify',token_hash:'synthetic-token-hash',code_ciphertext:encrypted.ciphertext,code_nonce:encrypted.nonce,code_tag:encrypted.tag,attempts:providerAttempts,max_attempts:maxAttempts,lease_token:String(params[0])}] as unknown as Row[]
    }
    if(text.includes('FROM health WHERE id='))return [{email:'synthetic-student@example.rw',email_verified:0,is_archived:0}] as unknown as Row[]
    if(text.includes('FROM api_email_tokens'))return [{token_hash:'synthetic-token-hash'}] as unknown as Row[]
    if(text.includes('UPDATE api_email_tokens'))return [{token_hash:'synthetic-token-hash'}] as unknown as Row[]
    return []
  }}
  return {database,calls}
}

test('R2 signs short-lived PUT and GET requests with content type and safe disposition',()=>{
  const config=readR2Config(R2_ENV)
  const put=presignPut(config,'cpgh/pending/'+'1'.repeat(64),'application/pdf',300,1024)
  assert.match(put.url,/X-Amz-Expires=300/)
  assert.equal(put.headers['content-type'],'application/pdf')
  assert.match(new URL(put.url).searchParams.get('X-Amz-SignedHeaders')??'',/content-length;content-type/)
  assert.equal('content-length' in put.headers,false)
  const get=presignGet(config,'cpgh/objects/'+'2'.repeat(64),'application/pdf','attachment; filename="course.pdf"',120)
  assert.equal(new URL(get.url).searchParams.get('response-content-type'),'application/pdf')
  assert.equal(new URL(get.url).searchParams.get('X-Amz-Expires'),'120')
  assert.equal(put.url.includes(R2_ENV.CPGH_R2_SECRET_ACCESS_KEY),false)
})

test('signed upload claim is bound and expires',()=>{
  const config=readR2Config(R2_ENV)
  const token=createUploadToken(config,{bucket:'course-files',diskName:'a'.repeat(64),path:'b'.repeat(48)+'.pdf',exp:1})
  assert.throws(()=>verifyUploadToken(config,token,2),(error:unknown)=>error instanceof ApiError&&error.code==='INVALID_UPLOAD_TOKEN')
})

test('private upload initialization requires an authorized admin, type, and size',async()=>{
  const token='6'.repeat(64)
  const authorized=storageDatabase()
  const originalFetch=globalThis.fetch
  globalThis.fetch=async(input,init)=>{
    const url=new URL(String(input))
    assert.equal(init?.method,'POST')
    assert.match(url.pathname,/^\/storage\/v1\/object\/upload\/sign\/course-files\//)
    return new Response(JSON.stringify({url:`/object/upload/sign/course-files/${url.pathname.split('/').pop()}`,token:'synthetic-supabase-signed-token'}),{status:200,headers:{'content-type':'application/json'}})
  }
  const goodResponse=new TestResponse()
  try{
    await handleStorageRoute('files',mockRequest('POST','/api/files',{authorization:`Bearer ${token}`},{action:'create-upload',bucket:'course-files',name:'lesson.pdf',type:'application/pdf',size:4096}),goodResponse as never,authorized.database,SUPABASE_STORAGE_ENV)
  }finally{globalThis.fetch=originalFetch}
  const initialized=JSON.parse(goodResponse.body)
  assert.equal(goodResponse.statusCode,200)
  assert.match(initialized.data.path,/^[a-f0-9]{48}\.pdf$/)
  assert.equal(typeof initialized.uploadToken,'string')
  assert.match(initialized.uploadUrl,/zqwpqwfbrfrhutnbisui\.supabase\.co\/storage\/v1\/object\/upload\/sign\/course-files\//)
  assert.equal(JSON.stringify(initialized).includes('synthetic-supabase-service-role-key'),false)

  const anonymous=storageDatabase()
  const denied=new TestResponse()
  await assert.rejects(()=>handleStorageRoute('files',mockRequest('POST','/api/files',{'x-upload-token':'7'.repeat(64)},{action:'create-upload',bucket:'course-files',name:'lesson.pdf',type:'application/pdf',size:4096}),denied as never,anonymous.database,R2_ENV),ApiError)
  const invalid=new TestResponse()
  await assert.rejects(()=>handleStorageRoute('files',mockRequest('POST','/api/files',{authorization:`Bearer ${token}`},{action:'create-upload',bucket:'course-files',name:'malware.exe',type:'application/pdf',size:4096}),invalid as never,storageDatabase().database,R2_ENV),ApiError)
  const oversized=new TestResponse()
  await assert.rejects(()=>handleStorageRoute('uploads-videos',mockRequest('POST','/api/uploads/videos',{authorization:`Bearer ${token}`},{action:'create-upload',name:'film.mp4',type:'video/mp4',size:100*1024*1024+1}),oversized as never,storageDatabase().database,R2_ENV),ApiError)
})

test('Supabase site image uploads are admin-only, signed server-side, verified, and publicly served',async()=>{
  const auth=`Bearer ${'6'.repeat(64)}`
  const database=storageDatabase()
  const originalFetch=globalThis.fetch
  const png=Uint8Array.from([137,80,78,71,13,10,26,10])
  let signedPath=''
  let calls=0
  globalThis.fetch=async(input,init)=>{
    calls+=1
    const url=new URL(String(input))
    const method=init?.method??'GET'
    if(method==='POST'&&url.pathname.startsWith('/storage/v1/object/upload/sign/site-images/')){
      assert.equal(new Headers(init?.headers).get('apikey'),SUPABASE_STORAGE_ENV.SUPABASE_SERVICE_ROLE_KEY)
      signedPath=url.pathname.split('/').pop()??''
      return new Response(JSON.stringify({url:`/object/upload/sign/site-images/${signedPath}`,token:'synthetic-supabase-signed-token'}),{status:200,headers:{'content-type':'application/json'}})
    }
    if(method==='HEAD')return new Response(null,{status:200,headers:{'content-length':String(png.length),'content-type':'image/png'}})
    if(method==='GET')return new Response(Buffer.from(png),{status:206,headers:{'content-range':`bytes 0-${png.length-1}/${png.length}`,'content-type':'image/png'}})
    throw new Error(`Unexpected Supabase Storage request: ${method} ${url.pathname}`)
  }
  try{
    const initializedResponse=new TestResponse()
    await handleStorageRoute('uploads-images',mockRequest('POST','/api/uploads/images',{authorization:auth},{action:'create-upload',name:'logo.png',type:'image/png',size:png.length}),initializedResponse as never,database.database,SUPABASE_STORAGE_ENV)
    const initialized=JSON.parse(initializedResponse.body)
    assert.equal(initializedResponse.statusCode,200)
    assert.ok(initialized.uploadUrl.startsWith('https://zqwpqwfbrfrhutnbisui.supabase.co/storage/v1/object/upload/sign/site-images/'))
    assert.equal(new URL(initialized.uploadUrl).searchParams.get('token'),'synthetic-supabase-signed-token')
    assert.equal(JSON.stringify(initialized).includes(SUPABASE_STORAGE_ENV.SUPABASE_SERVICE_ROLE_KEY),false)
    assert.equal(calls,1)

    const completedResponse=new TestResponse()
    await handleStorageRoute('uploads-images',mockRequest('POST','/api/uploads/images',{authorization:auth},{action:'complete-upload',uploadToken:initialized.uploadToken}),completedResponse as never,database.database,SUPABASE_STORAGE_ENV)
    const completed=JSON.parse(completedResponse.body)
    assert.equal(completedResponse.statusCode,201)
    assert.equal(completed.url,`/api/media/images/${signedPath}`)
    assert.match(database.calls.map(call=>call.sql).join('\\n'),/INSERT INTO private_files/)
    assert.equal(calls,3)

    let deniedFetch=false
    globalThis.fetch=async()=>{deniedFetch=true;return new Response(null,{status:500})}
    await assert.rejects(()=>handleStorageRoute('uploads-images',mockRequest('POST','/api/uploads/images',{authorization:auth},{action:'create-upload',name:'logo.png',type:'image/png',size:png.length}),new TestResponse() as never,storageDatabase(undefined,sessionRow('STUDENT','701')).database,SUPABASE_STORAGE_ENV),ApiError)
    assert.equal(deniedFetch,false)

    const filename='a'.repeat(32)+'.png'
    const mediaFile={id:'33',bucket:'site-images',path:filename,disk_name:'b'.repeat(32),owner_id:'909',guest_hash:null,original_name:'logo.png',mime:'image/png',size:String(png.length)}
    globalThis.fetch=async(_input,init)=>init?.method==='HEAD'?new Response(null,{status:200,headers:{'content-length':String(png.length),'content-type':'image/png'}}):new Response(null,{status:404})
    const publicResponse=new TestResponse()
    await handleStorageRoute('legacy-image-media',mockRequest('GET',`/api/media/images/${filename}`),publicResponse as never,storageDatabase(mediaFile).database,SUPABASE_STORAGE_ENV)
    assert.equal(publicResponse.statusCode,307)
    assert.equal(publicResponse.headers.location,`https://zqwpqwfbrfrhutnbisui.supabase.co/storage/v1/object/public/site-images/${filename}`)
  }finally{globalThis.fetch=originalFetch}
})

test('public image serving falls back to legacy R2 objects without breaking existing gallery URLs',async()=>{
  const filename='c'.repeat(32)+'.jpg'
  const file={id:'44',bucket:'site-images',path:filename,disk_name:'d'.repeat(64),owner_id:'909',guest_hash:null,original_name:'legacy.jpg',mime:'image/jpeg',size:'321'}
  const originalFetch=globalThis.fetch
  const requests:string[]=[]
  globalThis.fetch=async(input,init)=>{
    const url=new URL(String(input));requests.push(url.hostname)
    if(url.hostname==='zqwpqwfbrfrhutnbisui.supabase.co')return new Response(null,{status:404})
    if(url.hostname.endsWith('.r2.cloudflarestorage.com')&&init?.method==='HEAD')return new Response(null,{status:200,headers:{'content-length':'321','content-type':'image/jpeg'}})
    return new Response(null,{status:404})
  }
  try{
    const response=new TestResponse()
    await handleStorageRoute('legacy-image-media',mockRequest('GET',`/api/media/images/${filename}`),response as never,storageDatabase(file).database,{...SUPABASE_STORAGE_ENV,...R2_ENV})
    assert.equal(response.statusCode,307)
    assert.ok(String(response.headers.location).includes('.r2.cloudflarestorage.com'))
    assert.deepEqual(requests,['zqwpqwfbrfrhutnbisui.supabase.co','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.r2.cloudflarestorage.com'])
  }finally{globalThis.fetch=originalFetch}
})

test('private file access is limited to the owner or an administrator and deletion removes the object first',async()=>{
  const file={id:'22',bucket:'course-files',path:'a'.repeat(48)+'.pdf',disk_name:'b'.repeat(64),owner_id:'701',guest_hash:null,original_name:'private.pdf',mime:'application/pdf',size:'12'}
  const originalFetch=globalThis.fetch
  const operations:string[]=[]
  globalThis.fetch=async(_input,init)=>{
    const method=init?.method??'GET';operations.push(method)
    if(method==='HEAD')return new Response(null,{status:200,headers:{'content-length':'12','content-type':'application/pdf'}})
    if(method==='DELETE')return new Response(null,{status:204})
    return new Response(null,{status:404})
  }
  try{
    const owned=new TestResponse()
    await handleStorageRoute('files',mockRequest('GET',`/api/files?bucket=course-files&path=${file.path}`,{authorization:`Bearer ${'6'.repeat(64)}`}),owned as never,storageDatabase(file,sessionRow('STUDENT','701')).database,R2_ENV)
    assert.equal(owned.statusCode,307)
    assert.match(String(owned.headers.location),/X-Amz-Expires=300/)
    const ownerHead=new TestResponse()
    await handleStorageRoute('files',mockRequest('HEAD',`/api/files?bucket=course-files&path=${file.path}`,{authorization:`Bearer ${'6'.repeat(64)}`}),ownerHead as never,storageDatabase(file,sessionRow('STUDENT','701')).database,R2_ENV)
    assert.equal(ownerHead.statusCode,200)
    assert.equal(ownerHead.headers['content-length'],'12')
    const denied=new TestResponse()
    await assert.rejects(()=>handleStorageRoute('files',mockRequest('GET',`/api/files?bucket=course-files&path=${file.path}`,{authorization:`Bearer ${'6'.repeat(64)}`}),denied as never,storageDatabase(file,sessionRow('STUDENT','702')).database,R2_ENV),ApiError)
    const adminDb=storageDatabase(file)
    const removed=new TestResponse()
    await handleStorageRoute('files',mockRequest('POST','/api/files',{authorization:`Bearer ${'6'.repeat(64)}`},{bucket:'course-files',path:file.path,action:'delete'}),removed as never,adminDb.database,R2_ENV)
    assert.deepEqual(operations,['HEAD','HEAD','DELETE'])
    assert.equal(removed.statusCode,200)
    assert.match(adminDb.calls.at(-1)!.sql,/DELETE FROM private_files/)
  }finally{globalThis.fetch=originalFetch}
})

test('course material info distinguishes public, restricted, unpublished and fileless records',async(t)=>{
  const config=readR2Config(R2_ENV)
  const originalFetch=globalThis.fetch
  globalThis.fetch=async()=>new Response(null,{status:200,headers:{'content-length':'1234','content-type':'application/pdf'}})
  const file={id:'1',bucket:'course-files',path:'a'.repeat(48)+'.pdf',disk_name:'b'.repeat(64),owner_id:null,guest_hash:null,original_name:'guide.pdf',mime:'application/pdf',size:'1234'}
  const courseDb=(isPublic:unknown,path:string|null='a'.repeat(48)+'.pdf',published=1):Database=>({async query<Row extends QueryRow=QueryRow>(text:string):Promise<Row[]>{
    if(text.includes('FROM courses WHERE slug='))return published?[{id:'4',material_path:path,material_name:'guide.pdf',material_type:'application/pdf',material_size:'1234',is_material_public:isPublic,is_published:published}] as unknown as Row[]:[]
    if(text.includes('FROM private_files'))return path?[file] as unknown as Row[]:[]
    return []
  }})
  try{
    const publicResponse=new TestResponse()
    await handleStorageRoute('course-material',mockRequest('GET','/api/course-material?slug=synthetic-course&info=1'),publicResponse as never,courseDb(1),R2_ENV)
    assert.deepEqual(JSON.parse(publicResponse.body),{available:true,restricted:false,name:'guide.pdf',type:'application/pdf',size:1234,canPreview:true})
    const materialHead=new TestResponse()
    await handleStorageRoute('course-material',mockRequest('HEAD','/api/course-material?slug=synthetic-course'),materialHead as never,courseDb(1),R2_ENV)
    assert.equal(materialHead.statusCode,200)
    assert.equal(materialHead.headers['content-length'],'1234')
    const restrictedResponse=new TestResponse()
    await handleStorageRoute('course-material',mockRequest('GET','/api/course-material?slug=synthetic-course&info=1'),restrictedResponse as never,courseDb(0),R2_ENV)
    assert.deepEqual(JSON.parse(restrictedResponse.body),{available:false,restricted:true})
    const emptyResponse=new TestResponse()
    await handleStorageRoute('course-material',mockRequest('GET','/api/course-material?slug=synthetic-course&info=1'),emptyResponse as never,courseDb(0,null),R2_ENV)
    assert.deepEqual(JSON.parse(emptyResponse.body),{available:false,restricted:false})
    await assert.rejects(()=>handleStorageRoute('course-material',mockRequest('GET','/api/course-material?slug=synthetic-course'),new TestResponse() as never,courseDb(0),R2_ENV),ApiError)
    const unpublishedDb:Database={async query<Row extends QueryRow=QueryRow>():Promise<Row[]>{return []}}
    await assert.rejects(()=>handleStorageRoute('course-material',mockRequest('GET','/api/course-material?slug=synthetic-course&info=1'),new TestResponse() as never,unpublishedDb,R2_ENV),ApiError)
  }finally{globalThis.fetch=originalFetch}
})

test('any authenticated student can access restricted course material before enrollment approval',async()=>{
  const originalFetch=globalThis.fetch
  globalThis.fetch=async(input,init)=>{
    const method=init?.method??'GET'
    if(method==='HEAD')return new Response(null,{status:200,headers:{'content-length':'1234','content-type':'application/pdf'}})
    if(method==='GET')return new Response(Buffer.from('video-segment'),{status:206,headers:{'content-range':'bytes 0-12/13'}})
    return new Response(null,{status:404})
  }
  const courseFile={id:'4',bucket:'course-files',path:'a'.repeat(48)+'.pdf',disk_name:'b'.repeat(64),owner_id:null,guest_hash:null,original_name:'guide.pdf',mime:'application/pdf',size:'1234'}
  const studentDb:Database={async query<Row extends QueryRow=QueryRow>(text:string):Promise<Row[]>{
    if(text.includes('FROM api_sessions'))return [sessionRow('STUDENT','701')] as unknown as Row[]
    if(text.includes('FROM courses WHERE slug='))return [{id:'4',material_path:courseFile.path,material_name:'guide.pdf',material_type:'application/pdf',material_size:'1234',is_material_public:isPublic,is_published:1,price:'25000'}] as unknown as Row[]
    if(text.includes('FROM private_files'))return [courseFile] as unknown as Row[]
    if(text.includes('FROM enrollments'))throw new Error('Enrollment approval must not be queried for course material access.')
    return []
  }}
  try{
    const studentInfo=new TestResponse()
    await handleStorageRoute('course-material',mockRequest('GET','/api/course-material?slug=synthetic-course&info=1',{authorization:`Bearer ${'6'.repeat(64)}`}),studentInfo as never,studentDb,R2_ENV)
    assert.equal(JSON.parse(studentInfo.body).available,true)
    const studentDownload=new TestResponse()
    await handleStorageRoute('course-material',mockRequest('GET','/api/course-material?slug=synthetic-course&download=1',{authorization:`Bearer ${'6'.repeat(64)}`}),studentDownload as never,studentDb,R2_ENV)
    assert.equal(studentDownload.statusCode,307)
    assert.match(String(studentDownload.headers.location),/^https:\/\//)
  }finally{globalThis.fetch=originalFetch}
})

test('Brevo accepts synthetic verification mail and only returns acceptance status',async()=>{
  const {database,calls}=syntheticEmailDatabase()
  let sentBody=''
  const fakeFetch:typeof fetch=async(_input,init)=>{sentBody=String(init?.body??'');return new Response('{"messageId":"synthetic-message"}',{status:201})}
  const result=await dispatchOutboxBatch(database,EMAIL_ENV,fakeFetch,1)
  assert.deepEqual(result,{processed:1,sent:1,failed:0,queued:0,cancelled:0})
  assert.equal(sentBody.includes('synthetic-student@example.rw'),true)
  assert.equal(sentBody.includes('482631'),true)
  assert.equal(sentBody.includes(EMAIL_ENV.CPGH_BREVO_API_KEY),false)
  assert.match(calls.map(call=>call.sql).join('\n'),/status='sent'/)
})

test('Brevo authentication failures are safely classified and retried',async()=>{
  const {database,calls}=syntheticEmailDatabase()
  const result=await dispatchOutboxBatch(database,EMAIL_ENV,async()=>new Response('{"message":"secret-bearing provider detail"}',{status:401}),1)
  assert.deepEqual(result,{processed:1,sent:0,failed:0,queued:1,cancelled:0})
  const retry=calls.find(call=>call.sql.includes("SET status='queued'"))
  assert.ok(retry)
  assert.equal(retry!.params[1],'brevo_auth_401')
  assert.equal(JSON.stringify(result).includes('secret-bearing provider detail'),false)
})

test('Brevo reset delivery and exhausted retry status are handled without exposing provider details',async()=>{
  let resetBody=''
  const reset=await sendBrevoCode('synthetic-student@example.rw','reset','482631',EMAIL_ENV,async(_input,init)=>{resetBody=String(init?.body??'');return new Response('{}',{status:202})})
  assert.deepEqual(reset,{accepted:true})
  assert.match(resetBody,/Reset your CP Giraneza Health password/)
  const exhausted=syntheticEmailDatabase(1,1)
  const result=await dispatchOutboxBatch(exhausted.database,EMAIL_ENV,async()=>new Response('provider detail must stay private',{status:401}),1)
  assert.deepEqual(result,{processed:1,sent:0,failed:1,queued:0,cancelled:0})
  assert.equal(exhausted.calls.find(call=>call.sql.includes("SET status='failed'"))?.params[0],'brevo_auth_401')
})

test('email dispatch refuses missing provider or encryption configuration before claiming outbox rows',async()=>{
  let queries=0
  const database:Database={async query<Row extends QueryRow=QueryRow>():Promise<Row[]>{queries++;return []}}
  await assert.rejects(()=>dispatchOutboxBatch(database,{...EMAIL_ENV,CPGH_EMAIL_OUTBOX_KEY:undefined}),ApiError)
  await assert.rejects(()=>dispatchOutboxBatch(database,{...EMAIL_ENV,CPGH_BREVO_API_KEY:undefined}),ApiError)
  assert.equal(queries,0)
})

test('email worker fails closed without a valid bearer secret',async()=>{
  const response=new TestResponse()
  const database:Database={async query<Row extends QueryRow=QueryRow>():Promise<Row[]>{throw new Error('Database must not be queried before auth.')}}
  await assert.rejects(()=>handleEmailWorkerRoute({method:'POST',headers:{}},response as never,database,EMAIL_ENV),ApiError)
  assert.equal(response.body,'')
  const cronResponse=new TestResponse()
  const idleDatabase:Database={async query<Row extends QueryRow=QueryRow>():Promise<Row[]>{return []}}
  await handleEmailWorkerRoute({method:'GET',headers:{authorization:`Bearer ${EMAIL_ENV.CPGH_EMAIL_WORKER_SECRET}`}},cronResponse as never,idleDatabase,{...EMAIL_ENV,CPGH_EMAIL_WORKER_SECRET:undefined,CRON_SECRET:EMAIL_ENV.CPGH_EMAIL_WORKER_SECRET})
  assert.equal(cronResponse.statusCode,200)
  assert.equal(JSON.parse(cronResponse.body).processed,0)
})

test('QStash worker accepts current and next signing keys only with the existing bearer authorization',async()=>{
  const url='https://preview.example.rw/api/cron/email'
  const body=''
  for(const key of [QSTASH_ENV.QSTASH_CURRENT_SIGNING_KEY,QSTASH_ENV.QSTASH_NEXT_SIGNING_KEY]){
    const response=new TestResponse()
    const database:Database={async query<Row extends QueryRow=QueryRow>():Promise<Row[]>{return []}}
    await handleEmailWorkerRoute({
      method:'POST',url,headers:{authorization:`Bearer ${EMAIL_ENV.CPGH_EMAIL_WORKER_SECRET}`,'upstash-signature':signQStashRequest(body,url,key)},body,
    },response as never,database,QSTASH_ENV)
    assert.equal(response.statusCode,200)
    assert.equal(JSON.parse(response.body).processed,0)
    assert.equal(response.body.includes(QSTASH_ENV.QSTASH_CURRENT_SIGNING_KEY),false)
    assert.equal(response.body.includes(EMAIL_ENV.CPGH_EMAIL_WORKER_SECRET),false)
  }
})

test('QStash worker rejects a missing signature before querying the outbox',async()=>{
  let queries=0
  const database:Database={async query<Row extends QueryRow=QueryRow>():Promise<Row[]>{queries++;return []}}
  await assert.rejects(
    ()=>handleEmailWorkerRoute({method:'POST',url:'https://preview.example.rw/api/cron/email',headers:{authorization:`Bearer ${EMAIL_ENV.CPGH_EMAIL_WORKER_SECRET}`},body:''},new TestResponse() as never,database,QSTASH_ENV),
    (error:unknown)=>error instanceof ApiError&&error.status===401&&error.code==='UNAUTHENTICATED'&&!error.message.includes(QSTASH_ENV.QSTASH_CURRENT_SIGNING_KEY),
  )
  assert.equal(queries,0)
})

test('QStash worker rejects invalid and expired signatures before querying the outbox',async()=>{
  const url='https://preview.example.rw/api/cron/email'
  const body=''
  const invalid=signQStashRequest(body,url,'synthetic-wrong-qstash-key-'.padEnd(48,'x'))
  const expired=signQStashRequest(body,url,QSTASH_ENV.QSTASH_CURRENT_SIGNING_KEY,{exp:Math.floor(Date.now()/1000)-1})
  for(const signature of [invalid,expired]){
    let queries=0
    const database:Database={async query<Row extends QueryRow=QueryRow>():Promise<Row[]>{queries++;return []}}
    await assert.rejects(
      ()=>handleEmailWorkerRoute({method:'POST',url,headers:{authorization:`Bearer ${EMAIL_ENV.CPGH_EMAIL_WORKER_SECRET}`,'upstash-signature':signature},body},new TestResponse() as never,database,QSTASH_ENV),
      (error:unknown)=>error instanceof ApiError&&error.status===401&&error.code==='UNAUTHENTICATED',
    )
    assert.equal(queries,0)
  }
})

test('QStash worker rejects a body changed after signature creation',async()=>{
  const url='https://preview.example.rw/api/cron/email'
  const signedBody='{"task":"dispatch"}'
  const signature=signQStashRequest(signedBody,url)
  let queries=0
  const database:Database={async query<Row extends QueryRow=QueryRow>():Promise<Row[]>{queries++;return []}}
  await assert.rejects(
    ()=>handleEmailWorkerRoute({method:'POST',url,headers:{authorization:`Bearer ${EMAIL_ENV.CPGH_EMAIL_WORKER_SECRET}`,'upstash-signature':signature},body:'{"task":"changed"}'},new TestResponse() as never,database,QSTASH_ENV),
    (error:unknown)=>error instanceof ApiError&&error.status===401&&error.code==='UNAUTHENTICATED',
  )
  assert.equal(queries,0)
})

test('QStash worker fails closed when either signing key is missing',async()=>{
  let queries=0
  const database:Database={async query<Row extends QueryRow=QueryRow>():Promise<Row[]>{queries++;return []}}
  await assert.rejects(
    ()=>handleEmailWorkerRoute({method:'POST',url:'https://preview.example.rw/api/cron/email',headers:{authorization:`Bearer ${EMAIL_ENV.CPGH_EMAIL_WORKER_SECRET}`,'upstash-signature':'synthetic-signature'},body:''},new TestResponse() as never,database,{...QSTASH_ENV,QSTASH_NEXT_SIGNING_KEY:undefined}),
    (error:unknown)=>error instanceof ApiError&&error.status===503&&error.code==='EMAIL_WORKER_NOT_CONFIGURED',
  )
  assert.equal(queries,0)
})


test('paid course access requires a verified successful payment and a usable enrollment',async()=>{
  const originalFetch=globalThis.fetch
  globalThis.fetch=async()=>new Response(null,{status:200,headers:{'content-length':'1234','content-type':'application/pdf'}})
  const courseFile={id:'4',bucket:'course-files',path:'a'.repeat(48)+'.pdf',disk_name:'b'.repeat(64),owner_id:null,guest_hash:null,original_name:'guide.pdf',mime:'application/pdf',size:'1234'}
  const token='6'.repeat(64)
  const makeDatabase=(paid:boolean,isPublic=0)=>{
    const calls:string[]=[]
    const database:Database={async query<Row extends QueryRow=QueryRow>(text:string):Promise<Row[]>{
      calls.push(text)
      if(text.includes('FROM api_sessions'))return [sessionRow('STUDENT','701')] as unknown as Row[]
      if(text.includes('FROM courses WHERE slug='))return [{id:'4',material_path:courseFile.path,material_name:'guide.pdf',material_type:'application/pdf',material_size:'1234',is_material_public:0,is_published:1}] as unknown as Row[]
      if(text.includes('FROM private_files'))return [courseFile] as unknown as Row[]
      if(text.includes('FROM course_payments p'))return [{allowed:paid}] as unknown as Row[]
      return []
    }}
    return {database,calls}
  }
  try{
    const unpaid=makeDatabase(false)
    const denied=new TestResponse()
    await handleStorageRoute('course-material',mockRequest('GET','/api/course-material?slug=synthetic-course&info=1',{authorization:`Bearer ${token}`}),denied as never,unpaid.database,{...R2_ENV,CPGH_ENFORCE_PAID_COURSE_ACCESS:'true'})
    assert.deepEqual(JSON.parse(denied.body),{available:false,restricted:true,requiresPayment:true})
    const accessSql=unpaid.calls.find(sql=>sql.includes('FROM course_payments p'))??''
    assert.match(accessSql,/p\.verified_at IS NOT NULL/)
    assert.match(accessSql,/NOT IN \('CANCELLED','REJECTED','WITHDRAWN'\)/)

    const paid=makeDatabase(true)
    const allowed=new TestResponse()
    await handleStorageRoute('course-material',mockRequest('GET','/api/course-material?slug=synthetic-course&info=1',{authorization:`Bearer ${token}`}),allowed as never,paid.database,{...R2_ENV,CPGH_ENFORCE_PAID_COURSE_ACCESS:'true'})
    assert.equal(JSON.parse(allowed.body).available,true)

    const publicUnpaid=makeDatabase(false,1)
    const publicDenied=new TestResponse()
    await handleStorageRoute('course-material',mockRequest('GET','/api/course-material?slug=synthetic-course&info=1',{authorization:`Bearer ${token}`}),publicDenied as never,publicUnpaid.database,{...R2_ENV,CPGH_ENFORCE_PAID_COURSE_ACCESS:'true'})
    assert.deepEqual(JSON.parse(publicDenied.body),{available:false,restricted:true,requiresPayment:true})
  }finally{globalThis.fetch=originalFetch}
})
