import { createHash, randomBytes } from 'node:crypto'
import type { IncomingHttpHeaders } from 'node:http'
import { ApiError } from './errors.ts'
import type { Database, QueryRow } from './db.ts'
import type { Environment } from './env.ts'
import { authenticateBearer, parseBearerToken, type AuthUser } from './auth.ts'
import { consumeRateLimit } from './rate-limit.ts'
import { requireAdmin } from './permissions.ts'
import { requireJsonObject, validateEmail, validateSlug } from './validation.ts'

type Operation = 'select' | 'insert' | 'update' | 'delete'
type Filter = { field: string; op: string; value?: unknown }
type Collection = { readonly columns: readonly string[] }
type RequestLike = { headers: IncomingHttpHeaders | Record<string, string | string[] | undefined>; body?: unknown; ip?: string }
type Result = { status: number; body: Record<string, unknown> }

const FILE_REFERENCE_FIELDS: Record<string, Record<string,{bucket:string;metadata:readonly string[]}>> = {
  courses:{material_path:{bucket:'course-files',metadata:['material_name','material_type','material_size']}},
  certificates:{file_path:{bucket:'certificates',metadata:['file_name','file_type','file_size']}},
  documents:{file_path:{bucket:'admission-files',metadata:['file_name']}},
  job_applications:{resume_path:{bucket:'career-files',metadata:['resume_name','resume_type','resume_size']}},
  homecare_requests:{attachment_path:{bucket:'homecare-files',metadata:['attachment_name']}},
  gallery:{image_path:{bucket:'gallery',metadata:[]}},
}

function requestUploadGuestHash(request:RequestLike):string|null {
  const raw=request.headers['x-upload-token']
  const token=Array.isArray(raw)?raw[0]:raw
  return typeof token==='string'&&/^[a-f0-9]{64}$/i.test(token)?createHash('sha256').update(token.toLowerCase()).digest('hex'):null
}

function validateStoredPath(value:unknown):string {
  if(typeof value!=='string'||value.length>240||value===''||value.includes('..')||value.includes('\\')||value.startsWith('/')||!/^[A-Za-z0-9][A-Za-z0-9/._-]{0,239}$/.test(value)) {
    throw new ApiError(422,'INVALID_PATH','The uploaded file reference is invalid.')
  }
  return value
}

async function getAuthorizedFileReference(
  pathValue:unknown,bucket:string,user:AuthUser|null,request:RequestLike,database:Database,
):Promise<{path:string;name:string;type:string;size:string|number}> {
  const path=validateStoredPath(pathValue)
  const rows=await database.query<{path:string;original_name:string;mime:string;size:string|number;owner_id:string|null;guest_hash:string|null}>(
    'SELECT path,original_name,mime,size::text AS size,owner_id::text AS owner_id,guest_hash FROM private_files WHERE lower(bucket)=lower($1) AND path=$2 LIMIT 1',[bucket,path])
  const file=rows[0]
  if(!file)throw new ApiError(422,'FILE_UNAVAILABLE','Choose an uploaded file that is available in this account.')
  const guest=requestUploadGuestHash(request)
  const allowed=user?.role==='ADMIN'||Boolean(user&&String(file.owner_id??'')===user.id)||Boolean(!file.owner_id&&file.guest_hash&&guest&&file.guest_hash===guest)
  if(!allowed)throw new ApiError(403,'FORBIDDEN','The uploaded file belongs to another account or browser session.')
  return {path:file.path,name:file.original_name,type:file.mime,size:file.size}
}

async function hydrateFileReferences(table:string,values:Record<string,unknown>,user:AuthUser|null,request:RequestLike,database:Database):Promise<Record<string,unknown>> {
  const next={...values}
  for(const [pathField,config] of Object.entries(FILE_REFERENCE_FIELDS[table]??{})) {
    if(!Object.hasOwn(next,pathField)||next[pathField]===null||next[pathField]===''){
      for(const field of config.metadata)delete next[field]
      continue
    }
    const file=await getAuthorizedFileReference(next[pathField],config.bucket,user,request,database)
    next[pathField]=file.path
    if(config.metadata[0]==='material_name'){next.material_name=file.name;next.material_type=file.type;next.material_size=Number(file.size)}
    else if(config.metadata[0]==='file_name'){next.file_name=file.name; if(config.metadata[1])next.file_type=file.type; if(config.metadata[2])next.file_size=Number(file.size)}
    else if(config.metadata[0]==='resume_name'){next.resume_name=file.name;next.resume_type=file.type;next.resume_size=Number(file.size)}
    else if(config.metadata[0]==='attachment_name')next.attachment_name=file.name
  }
  if(table==='admission_applications'&&Array.isArray(next.documents)) {
    if(next.documents.length>10)throw new ApiError(422,'VALIDATION_ERROR','Application documents must be a list of at most 10 files.')
    const docs=[]
    for(const item of next.documents){
      if(!isPlainObject(item))throw new ApiError(422,'VALIDATION_ERROR','Application file details are invalid.')
      const file=await getAuthorizedFileReference(item.path,'admission-files',user,request,database)
      docs.push({path:file.path,name:file.name,type:file.type,size:Number(file.size)})
    }
    next.documents=docs
  }
  if(next.cover_path!==undefined&&next.cover_path!==null&&next.cover_path!=='')throw new ApiError(422,'INVALID_FILE_REFERENCE','Course cover files must use the supported public image upload.')
  if(next.resume_url!==undefined&&next.resume_url!==null&&next.resume_url!=='')throw new ApiError(422,'INVALID_FILE_REFERENCE','Resume files must be uploaded through the private file service.')
  return next
}

const COLLECTIONS: Record<string, Collection> = {
  profiles: { columns: ['id','first_name','last_name','email','phone','role','email_verified','name','status','created_at','updated_at','last_login_at','is_archived','age','gender','programme','location','district','province','student_number','profile_image','languages','identification_number','country','full_name','request_status','sex','diploma','residence','address','avatar_url','avatar_path'] },
  health: { columns: ['id','first_name','last_name','email','phone','password_hash','role','email_verified','name','status','notes','created_at','updated_at','last_login_at','is_archived'] },
  student_profiles: { columns: ['id','user_id','date_of_birth','age','gender','programme','location','district','province','student_number','profile_image','created_at','updated_at','languages','identification_number','country'] },
  courses: { columns: ['id','category_id','title','slug','description','objectives','requirements','duration','price','image_url','is_published','is_featured','created_at','updated_at','cover_path','material_path','material_name','material_type','material_size','is_material_public'] },
  course_categories: { columns: ['id','name','slug','created_at','updated_at'] },
  course_schedules: { columns: ['id','course_id','starts_at','ends_at','location','trainer','max_seats','available_seats','status','created_at','updated_at'] },
  enrollments: { columns: ['id','student_id','course_id','schedule_id','status','application_note','created_at','updated_at'] },
  admission_applications: { columns: ['id','reference','user_id','full_name','email','phone','date_of_birth','sex','nationality','residence','address','education_level','institution','graduation_year','languages','personal_statement','first_choice_id','first_choice_title','second_choice_id','second_choice_title','documents','status','status_note','submitted_at','updated_at'] },
  admissions: { columns: ['id','user_id','programme','application_status','application_date','reviewed_by','reviewed_at','created_at','updated_at'] },
  certificates: { columns: ['id','student_id','course_id','certificate_number','verification_code','issue_date','status','file_path','file_name','created_at','updated_at','file_type','file_size'] },
  careers: { columns: ['id','slug','job_title','department','location','employment_type','description','requirements','deadline','is_published','created_at','updated_at'] },
  job_applications: { columns: ['id','career_id','full_name','email','phone','cover_message','resume_url','status','created_at','updated_at','resume_path','resume_name','resume_type','resume_size'] },
  contact_messages: { columns: ['id','name','email','phone','subject','message','status','created_at','updated_at'] },
  gallery: { columns: ['id','category','caption','image_url','created_at','updated_at','image_path'] },
  news: { columns: ['id','title','slug','category','excerpt','content','image_url','author_id','published_at','is_published','created_at','updated_at'] },
  notifications: { columns: ['id','user_id','title','message','type','read_at','created_at','updated_at'] },
  site_settings: { columns: ['id','key','value','updated_at'] },
  homecare_services: { columns: ['id','name','description','is_active','created_at','updated_at'] },
  homecare_requests: { columns: ['id','name','phone','email','service_id','preferred_date','location','message','status','created_at','updated_at','attachment_path','attachment_name'] },
  partnership_requests: { columns: ['id','organization_name','contact_person','email','phone','partnership_type','message','status','created_at','updated_at'] },
  documents: { columns: ['id','user_id','admission_id','document_type','file_name','file_path','status','uploaded_at'] },
  audit_logs: { columns: ['id','user_id','action','target_type','target_id','description','created_at','entity','entity_id','actor_id','metadata'] },
}
export const BUSINESS_COLLECTIONS: ReadonlySet<string> = new Set(Object.keys(COLLECTIONS))

const PUBLIC_READ = new Set(['courses','course_categories','course_schedules','news','gallery','careers','homecare_services','site_settings'])
const OWNER_READ: Record<string, string> = {
  profiles: 'id', health: 'id', student_profiles: 'user_id', enrollments: 'student_id', certificates: 'student_id',
  notifications: 'user_id', admission_applications: 'user_id', admissions: 'user_id', documents: 'user_id',
}
const PUBLIC_INSERT = new Set(['contact_messages','partnership_requests','homecare_requests','job_applications','admission_applications'])
const PUBLIC_FIELDS: Record<string, readonly string[]> = {
  contact_messages: ['name','email','phone','subject','message'],
  partnership_requests: ['organization_name','contact_person','email','phone','partnership_type','message'],
  homecare_requests: ['name','phone','email','service_id','preferred_date','location','message','attachment_path','attachment_name'],
  job_applications: ['career_id','full_name','email','phone','cover_message','resume_url','resume_path','resume_name','resume_type','resume_size'],
  admission_applications: ['full_name','email','phone','date_of_birth','sex','nationality','residence','address','education_level','institution','graduation_year','languages','personal_statement','first_choice_id','first_choice_title','second_choice_id','second_choice_title','documents'],
}
const ADMIN_WRITE: Record<string, readonly string[]> = {
  courses: ['category_id','title','slug','description','objectives','requirements','duration','price','image_url','is_published','is_featured','cover_path','material_path','material_name','material_type','material_size','is_material_public'],
  course_categories: ['name','slug'],
  course_schedules: ['course_id','starts_at','ends_at','location','trainer','max_seats','available_seats','status'],
  enrollments: ['status','application_note'],
  admission_applications: ['status','status_note'],
  certificates: ['student_id','course_id','certificate_number','verification_code','issue_date','status','file_path','file_name','file_type','file_size'],
  careers: ['slug','job_title','department','location','employment_type','description','requirements','deadline','is_published'],
  job_applications: ['status'],
  contact_messages: ['status'],
  gallery: ['category','caption','image_url','image_path'],
  news: ['title','slug','category','excerpt','content','image_url','author_id','published_at','is_published'],
  notifications: ['user_id','title','message','type','read_at'],
  site_settings: ['key','value'],
  homecare_services: ['name','description','is_active'],
  homecare_requests: ['status'],
  partnership_requests: ['status'],
}
const ADMIN_DELETE = new Set(['courses','course_categories','course_schedules','admission_applications','news','gallery','careers','job_applications','contact_messages','notifications','site_settings','homecare_services','homecare_requests','partnership_requests'])
const PROFILE_SELF_FIELDS = new Set(['full_name','phone','age','sex','diploma','residence','address','country','avatar_url','avatar_path','updated_at'])
const PROFILE_ADMIN_FIELDS = new Set([...PROFILE_SELF_FIELDS,'languages','identification_number','role','request_status','is_archived'])
const BOOLEAN_FIELDS = new Set(['email_verified','is_archived','is_published','is_featured','is_material_public','is_active'])
const JSON_FIELDS = new Set(['objectives','requirements','documents','value','metadata'])
const NUMERIC_FIELDS = new Set(['id','user_id','student_id','course_id','category_id','schedule_id','career_id','service_id','admission_id','reviewed_by','author_id','first_choice_id','second_choice_id','target_id','entity_id','age','max_seats','available_seats','material_size','resume_size','file_size','size'])
const DATE_FIELDS = new Set(['date_of_birth','deadline','issue_date','preferred_date'])
const TIMESTAMP_FIELDS = new Set(['starts_at','ends_at','published_at','application_date','reviewed_at','created_at','updated_at','last_login_at','read_at','submitted_at','uploaded_at'])
const STRING_LIMITS: Record<string, number> = {
  first_name:100,last_name:100,email:255,phone:32,name:180,full_name:180,slug:220,title:220,job_title:180,
  category:120,caption:255,location:180,trainer:180,department:180,employment_type:80,price:80,duration:80,
  status:60,request_status:20,role:20,reference:80,certificate_number:120,verification_code:120,student_number:120,
  profile_image:255,image_url:255,cover_path:255,material_path:255,material_name:200,material_type:100,
  file_path:255,file_name:255,file_type:100,resume_url:255,resume_path:255,resume_name:200,resume_type:100,
  document_type:120,organization_name:200,contact_person:180,partnership_type:120,subject:180,key:150,type:80,
  country:120,nationality:120,programme:180,diploma:180,education_level:120,institution:180,graduation_year:10,
  sex:20,gender:10,identification_number:120,languages:180,district:180,province:180,residence:180,address:10000,
}
const REQUIRED_INSERT: Record<string, readonly string[]> = {
  courses:['title','slug'], course_categories:['name','slug'], course_schedules:['course_id','starts_at','ends_at'],
  enrollments:['course_id'], admission_applications:['full_name','email','phone','first_choice_id'],
  certificates:['student_id','course_id','certificate_number','verification_code','issue_date'],
  careers:['slug','job_title','department','location','employment_type','description'],
  job_applications:['full_name','email','cover_message'], contact_messages:['name','email','subject','message'],
  gallery:['category','image_url'], news:['title','slug','category','excerpt','content'],
  notifications:['user_id','title','message'], site_settings:['key','value'],
  homecare_services:['name','description'], homecare_requests:['name','phone','location'],
  partnership_requests:['organization_name','contact_person','email','partnership_type','message'],
}
const READ_ONLY_FILE_COLUMNS = new Set(['cover_path','material_path','material_name','material_type','material_size','file_path','file_name','file_type','file_size','resume_url','resume_path','resume_name','resume_type','resume_size','attachment_path','attachment_name','image_path'])
const PRIVATE_PATH_RESPONSE_FIELDS = new Set(['cover_path','material_path','file_path','resume_url','resume_path','attachment_path','image_path','avatar_path'])
const UNAVAILABLE_PATH_FIELDS = new Set([...PRIVATE_PATH_RESPONSE_FIELDS])
const DELETE_FILE_REFERENCE: Record<string, readonly string[]> = {
  gallery:['image_path'], job_applications:['resume_path','resume_url'], homecare_requests:['attachment_path'],
}

function dbError(error: unknown): never {
  const code = (error as { code?: unknown })?.code
  if (code === '23505') throw new ApiError(409, 'DUPLICATE_RECORD', 'A record with these unique values already exists.')
  if (code === '23503') throw new ApiError(409, 'RECORD_IN_USE', 'This record is linked to other records and cannot be changed.')
  if (code === '23514' || code === '22003' || code === '22P02' || code === '23502') throw new ApiError(422, 'VALIDATION_ERROR', 'One or more values are invalid for this record.')
  throw error
}

function quote(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new ApiError(400, 'INVALID_FIELD', 'A requested field is invalid.')
  return `"${name}"`
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}

function optionalUserHeaders(headers: RequestLike['headers']): string | null {
  const raw = headers.authorization
  if (raw === undefined) return null
  if (typeof raw !== 'string' || !raw.trim()) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in to continue.')
  if (!parseBearerToken(headers)) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in to continue.')
  return raw
}

async function getOptionalUser(request: RequestLike, database: Database): Promise<AuthUser | null> {
  const authorization = optionalUserHeaders(request.headers)
  return authorization ? authenticateBearer(request.headers, database) : null
}

function collectionName(name: string): string {
  if (!Object.hasOwn(COLLECTIONS, name)) throw new ApiError(404, 'UNKNOWN_TABLE', 'This data collection is not available.')
  return name
}

function normalizeBaseColumn(table: string, field: string): string {
  if (table === 'profiles') {
    const aliases: Record<string,string> = { full_name:'name', request_status:'status', sex:'gender', diploma:'programme', residence:'location', address:'district', avatar_url:'profile_image', avatar_path:'profile_image' }
    return aliases[field] ?? field
  }
  if (table === 'audit_logs') {
    const aliases: Record<string,string> = { entity:'target_type', entity_id:'target_id', actor_id:'user_id', metadata:'description' }
    return aliases[field] ?? field
  }
  return field
}

function assertBaseField(table: string, field: string, permitSensitive = false, permitPrivatePath = false): string {
  if (typeof field !== 'string' || !/^[a-z_][a-z0-9_]*$/.test(field)) throw new ApiError(400, 'INVALID_FIELD', 'A requested field is invalid.')
  if (UNAVAILABLE_PATH_FIELDS.has(field) && !permitPrivatePath) throw new ApiError(403,'FORBIDDEN_FIELD','Private file references are not available for this account.')
  const mapped = normalizeBaseColumn(table, field)
  if (!COLLECTIONS[table].columns.includes(field) && !COLLECTIONS[table].columns.includes(mapped)) {
    throw new ApiError(400, 'INVALID_FIELD', `Unknown field: ${field}`)
  }
  if (!permitSensitive && ['password_hash','notes'].includes(mapped) && table !== 'health') {
    throw new ApiError(403, 'FORBIDDEN_FIELD', 'This field is not available through the API.')
  }
  if (mapped === 'password_hash') throw new ApiError(403, 'FORBIDDEN_FIELD', 'This field is not available through the API.')
  return mapped
}

function selectAllColumns(table: string, permitPrivatePath = false): string[] {
  if (table === 'profiles') return COLLECTIONS.health.columns.filter((field)=>!['password_hash','notes'].includes(field))
  if (table === 'audit_logs') return COLLECTIONS.audit_logs.columns.filter((field)=>!['entity','entity_id','actor_id','metadata'].includes(field))
  return COLLECTIONS[table].columns.filter((field)=>!['password_hash','notes'].includes(field) && (permitPrivatePath || !UNAVAILABLE_PATH_FIELDS.has(field)))
}

function splitSelection(selectText: string): string[] {
  if (selectText.length > 2000) throw new ApiError(400, 'INVALID_SELECT', 'The selection is too long.')
  const output: string[] = []
  let start = 0
  let depth = 0
  for (let i = 0; i < selectText.length; i++) {
    if (selectText[i] === '(') depth++
    else if (selectText[i] === ')') depth--
    if (depth < 0 || depth > 1) throw new ApiError(400, 'INVALID_SELECT', 'The selection expression is invalid.')
    if (selectText[i] === ',' && depth === 0) {
      output.push(selectText.slice(start, i).trim())
      start = i + 1
    }
  }
  if (depth !== 0) throw new ApiError(400, 'INVALID_SELECT', 'The selection expression is invalid.')
  output.push(selectText.slice(start).trim())
  return output.filter(Boolean)
}

type Relation = 'profiles' | 'courses' | 'course_categories' | 'careers' | 'course_schedules'
const RELATION_FIELDS: Record<Relation, readonly string[]> = {
  profiles:['id','name','full_name','email'], courses:['id','title','slug','description','duration','price','image_url','material_path','material_name','material_type','material_size'], course_categories:['id','name','slug'],
  careers:['id','job_title'], course_schedules:['id','location','trainer','starts_at','ends_at'],
}
const RELATION_JOIN: Record<string, Partial<Record<Relation,{ table:string; alias:string; on:string }>>> = {
  enrollments: {
    profiles:{table:'health',alias:'rel_profiles',on:'rel_profiles.id = t.student_id'},
    courses:{table:'courses',alias:'rel_courses',on:'rel_courses.id = t.course_id'},
    course_schedules:{table:'course_schedules',alias:'rel_course_schedules',on:'rel_course_schedules.id = t.schedule_id'},
  },
  certificates: {
    profiles:{table:'health',alias:'rel_profiles',on:'rel_profiles.id = t.student_id'},
    courses:{table:'courses',alias:'rel_courses',on:'rel_courses.id = t.course_id'},
  },
  courses:{course_categories:{table:'course_categories',alias:'rel_course_categories',on:'rel_course_categories.id = t.category_id'}},
  course_schedules:{courses:{table:'courses',alias:'rel_courses',on:'rel_courses.id = t.course_id'}},
  job_applications:{careers:{table:'careers',alias:'rel_careers',on:'rel_careers.id = t.career_id'}},
  audit_logs:{profiles:{table:'health',alias:'rel_profiles',on:'rel_profiles.id = t.user_id'}},
  admission_applications:{profiles:{table:'health',alias:'rel_profiles',on:'rel_profiles.id = t.user_id'}},
  admissions:{profiles:{table:'health',alias:'rel_profiles',on:'rel_profiles.id = t.user_id'}},
  documents:{profiles:{table:'health',alias:'rel_profiles',on:'rel_profiles.id = t.user_id'}},
}

function parseSelection(table: string, value: unknown, permitPrivatePath = false): { all: boolean; fields: string[]; relations: Array<{ name:Relation; fields:string[] }> } {
  const raw = value === undefined || value === null ? '*' : value
  if (typeof raw !== 'string') throw new ApiError(400, 'INVALID_SELECT', 'Select must be a string.')
  const expressions = splitSelection(raw || '*')
  if (!expressions.length || expressions.length > 40) throw new ApiError(400, 'INVALID_SELECT', 'The selection is invalid.')
  const all = expressions.includes('*')
  if (all && expressions.some((item) => item !== '*' && !/^([a-z_]+)\([^()]*\)$/.test(item))) throw new ApiError(400, 'INVALID_SELECT', 'Select all fields with relations, or provide a scalar field list.')
  const fields: string[] = []
  const relations: Array<{name:Relation;fields:string[]}> = []
  for (const expression of expressions) {
    if (expression === '*') continue
    const relationMatch = /^([a-z_]+)\(([^()]*)\)$/.exec(expression)
    if (relationMatch) {
      const relationName = relationMatch[1] as Relation
      const possible = RELATION_JOIN[table]?.[relationName]
      if (!possible) throw new ApiError(400, 'INVALID_SELECT', `The ${relationName} relation is not supported for this collection.`)
      const relationFields = relationMatch[2].trim() === '' || relationMatch[2].trim() === '*' ? [...RELATION_FIELDS[relationName]] : splitSelection(relationMatch[2]).map((field) => field.trim())
      if (relationFields.some((field) => !RELATION_FIELDS[relationName].includes(field))) throw new ApiError(400, 'INVALID_FIELD', 'An unknown related field was requested.')
      relations.push({ name:relationName, fields:relationFields })
      continue
    }
    const mapped = assertBaseField(table, expression, false, permitPrivatePath)
    fields.push(expression)
    if (mapped !== expression) fields.push(mapped)
  }
  return { all, fields: [...new Set(fields)], relations }
}

function relationExpression(alias: string, relation: Relation, field: string): string {
  const column = relation === 'profiles' && field === 'full_name' ? 'name' : field
  return `${alias}.${quote(column)} AS ${quote(`__rel_${relation}_${field}`)}`
}

function profileFieldExpression(field: string): string {
  const aliases: Record<string,string> = {
    full_name:'t."name"', request_status:'t."status"', sex:'sp."gender"', diploma:'sp."programme"',
    residence:'sp."location"', address:'sp."district"', avatar_url:'sp."profile_image"', avatar_path:'sp."profile_image"',
    age:'sp."age"', gender:'sp."gender"', programme:'sp."programme"', location:'sp."location"', district:'sp."district"',
    province:'sp."province"', student_number:'sp."student_number"', profile_image:'sp."profile_image"', languages:'sp."languages"',
    identification_number:'sp."identification_number"', country:'sp."country"',
  }
  return aliases[field] ? `${aliases[field]} AS ${quote(field)}` : `t.${quote(field)}`
}

function auditFieldExpression(field: string): string {
  const aliases: Record<string,string> = { entity:'target_type', entity_id:'target_id', actor_id:'user_id', metadata:'description' }
  const actual = aliases[field] ?? field
  return `t.${quote(actual)} AS ${quote(field)}`
}

function databaseValue(table: string, field: string, value: unknown): unknown {
  if (value === undefined) return null
  const actual = normalizeBaseColumn(table, field)
  if (BOOLEAN_FIELDS.has(actual)) {
    if (value === true || value === 1 || value === '1') return 1
    if (value === false || value === 0 || value === '0') return 0
    throw new ApiError(422, 'VALIDATION_ERROR', `${field} must be true or false.`)
  }
  if (JSON_FIELDS.has(actual)) {
    if (value === null) return null
    if (typeof value !== 'object') throw new ApiError(422, 'VALIDATION_ERROR', `${field} must be JSON.`)
    return JSON.stringify(value)
  }
  return value
}

function buildFilterSql(table: string, filtersValue: unknown, params: unknown[], alias = 't'): string[] {
  if (filtersValue === undefined) return []
  if (!Array.isArray(filtersValue) || filtersValue.length > 50) throw new ApiError(400, 'INVALID_FILTER', 'Filters must be a list of at most 50 items.')
  const conditions: string[] = []
  for (const item of filtersValue) {
    if (!isPlainObject(item)) throw new ApiError(400, 'INVALID_FILTER', 'Each filter must be an object.')
    const field = item.field
    const operator = item.op ?? 'eq'
    if (typeof field !== 'string') throw new ApiError(400, 'INVALID_FIELD', 'A filter field is required.')
    const mapped = assertBaseField(table, field)
    let column: string
    if (table === 'profiles' && ['age','gender','programme','location','district','province','student_number','profile_image','languages','identification_number','country','sex','diploma','residence','address','avatar_url','avatar_path'].includes(field)) {
      const sql: Record<string,string> = { age:'age',gender:'gender',programme:'programme',location:'location',district:'district',province:'province',student_number:'student_number',profile_image:'profile_image',languages:'languages',identification_number:'identification_number',country:'country',sex:'gender',diploma:'programme',residence:'location',address:'district',avatar_url:'profile_image',avatar_path:'profile_image' }
      column = `sp.${quote(sql[field])}`
    } else {
      column = `${alias}.${quote(mapped)}`
    }
    const value = item.value
    if (operator === 'is' && value === null) {
      conditions.push(`${column} IS NULL`)
    } else if (operator === 'is' && typeof value === 'boolean' && BOOLEAN_FIELDS.has(mapped)) {
      params.push(value ? 1 : 0)
      conditions.push(`${column} = $${params.length}`)
    } else if (operator === 'eq') {
      if (value === null) conditions.push(`${column} IS NULL`)
      else {
        params.push(field === 'email' ? validateEmail(value) : databaseValue(table, field, value))
        conditions.push(field === 'email' ? `lower(${column}) = $${params.length}` : `${column} = $${params.length}`)
      }
    } else if (operator === 'in' && Array.isArray(value) && value.length <= 100) {
      if (!value.length) conditions.push('FALSE')
      else {
        const markers = value.map((entry) => {
          params.push(field === 'email' ? validateEmail(entry) : databaseValue(table, field, entry))
          return `$${params.length}`
        })
        conditions.push(field === 'email' ? `lower(${column}) IN (${markers.join(',')})` : `${column} IN (${markers.join(',')})`)
      }
    } else {
      throw new ApiError(400, 'INVALID_FILTER', 'Only eq, in, and null/boolean is filters are supported.')
    }
  }
  return conditions
}

function addIdentityScope(table: string, user: AuthUser | null, conditions: string[], params: unknown[]): void {
  if (!user || user.role === 'ADMIN') return
  const ownerField = OWNER_READ[table]
  if (!ownerField) throw new ApiError(403, 'FORBIDDEN', 'You do not have permission to access this collection.')
  if (table === 'profiles') conditions.push(`t."id" = $${params.push(user.id)}`)
  else conditions.push(`t.${quote(ownerField)} = $${params.push(user.id)}`)
}

function parseDbResultValue(value: unknown): unknown {
  if (typeof value === 'string' && (value.startsWith('{') || value.startsWith('['))) {
    try { return JSON.parse(value) } catch { return value }
  }
  return value
}

function safePublicImageReference(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048 || /[\\\u0000-\u001f]/.test(value)) return null
  if (/^\/uploads\/images\/[a-f0-9]{32}\.(?:jpg|png|webp|gif)$/i.test(value)) return value
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null
    return url.toString()
  } catch {
    return null
  }
}

function transformRow(table: string, raw: QueryRow, user: AuthUser | null): QueryRow {
  const row: QueryRow = { ...raw }
  const relations: Record<string, Record<string, unknown>> = {}
  for (const [key, value] of Object.entries(row)) {
    const relationName = key.startsWith('__rel_') ? (Object.keys(RELATION_FIELDS) as Relation[]).find((name)=>key.startsWith(`__rel_${name}_`)) : undefined
    if (relationName) {
      const relationField: string = key.slice(`__rel_${relationName}_`.length)
      const relationValues = relations[relationName] ?? (relations[relationName] = {})
      relationValues[relationField] = value
      delete row[key]
    } else if (key.startsWith('__sp_')) {
      row[key.slice(5)] = value
      delete row[key]
    }
  }
  if (table === 'profiles') {
    row.full_name = row.name || `${row.first_name ?? ''} ${row.last_name ?? ''}`.trim()
    row.role = String(row.role ?? '').toUpperCase()
    row.request_status = String(row.status ?? '').toUpperCase()
    row.is_archived = row.is_archived === true || row.is_archived === 1 || row.is_archived === '1'
    row.sex = row.gender ?? null
    row.diploma = row.programme ?? null
    row.residence = row.location ?? null
    row.address = row.district ?? null
    row.country = row.country ?? (row.province ? 'Rwanda' : null)
    row.avatar_url = safePublicImageReference(row.profile_image) ?? null
    row.avatar_path = row.profile_image ?? null
  }
  if (['health','profiles','student_profiles'].includes(table)) {
    const publicImage = safePublicImageReference(row.profile_image)
    if (publicImage) row.profile_image = publicImage
    else delete row.profile_image
    if (table !== 'profiles') row.avatar_url = publicImage
  }
  if (table === 'audit_logs') {
    row.entity = row.target_type ?? null
    row.entity_id = row.target_id == null ? null : String(row.target_id)
    row.actor_id = row.user_id == null ? null : String(row.user_id)
    row.metadata = typeof row.description === 'string' ? parseDbResultValue(row.description) : row.description ?? {}
  }
  if (typeof row.id === 'number' || typeof row.id === 'bigint') row.id = String(row.id)
  for (const field of NUMERIC_FIELDS) {
    if (row[field] !== null && row[field] !== undefined && (typeof row[field] === 'number' || typeof row[field] === 'bigint')) row[field] = String(row[field])
  }
  for (const field of BOOLEAN_FIELDS) {
    if (field in row) row[field] = row[field] === true || row[field] === 1 || row[field] === '1' || row[field] === 't'
  }
  for (const field of JSON_FIELDS) if (field in row) row[field] = parseDbResultValue(row[field])
  delete row.password_hash
  const mayViewFileReference = user?.role === 'ADMIN' || Boolean(user && OWNER_READ[table])
  if (!mayViewFileReference) for (const field of PRIVATE_PATH_RESPONSE_FIELDS) delete row[field]
  if (table === 'profiles' || table === 'health') delete row.notes
  if (table === 'courses' || table === 'gallery') {
    const image = safePublicImageReference(row.image_url)
    if (image) row.image_url = image
    else delete row.image_url
  }
  if (table === 'courses' && (!user || user.role !== 'ADMIN')) {
    for (const field of ['material_path','material_name','material_type','material_size','is_material_public']) delete row[field]
  }
  for (const [relation, related] of Object.entries(relations)) {
    const values = Object.fromEntries(Object.entries(related).map(([field,value]) => [field, field === 'id' && value != null ? String(value) : value]))
    row[relation] = Object.values(values).every((value) => value === null || value === undefined) ? null : values
  }
  return row
}

async function selectRows(table: string, body: Record<string,unknown>, user: AuthUser | null, database: Database): Promise<Result> {
  if (table === 'audit_logs') requireAdmin(user)
  if (table === 'health' || table === 'student_profiles' || table === 'admissions' || table === 'documents') {
    if (!user) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in to continue.')
    if (user.role !== 'ADMIN' && !OWNER_READ[table]) throw new ApiError(403, 'FORBIDDEN', 'You do not have permission to access this collection.')
  } else if (!PUBLIC_READ.has(table) && !user) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in to continue.')
  }
  if (user?.role === 'STUDENT' && !PUBLIC_READ.has(table) && !OWNER_READ[table]) {
    throw new ApiError(403, 'FORBIDDEN', 'You do not have permission to access this collection.')
  }
  const selection = parseSelection(table, body.select, user?.role === 'ADMIN' || Boolean(user && OWNER_READ[table]))
  const params: unknown[] = []
  const where = buildFilterSql(table, body.filters, params)
  if ((!user || user.role !== 'ADMIN') && ['courses','news','careers'].includes(table)) where.push(`t."is_published" = 1`)
  if ((!user || user.role !== 'ADMIN') && table === 'course_schedules') where.push(`EXISTS (SELECT 1 FROM courses public_course WHERE public_course.id = t.course_id AND public_course.is_published = 1)`)
  if ((!user || user.role !== 'ADMIN') && table === 'homecare_services') where.push(`t."is_active" = 1`)
  if ((!user || user.role !== 'ADMIN') && table === 'site_settings') {
    params.push('content.%','brand.%')
    where.push(`(t."key" LIKE $${params.length - 1} OR t."key" LIKE $${params.length})`)
  }
  if (user?.role === 'STUDENT' && !PUBLIC_READ.has(table)) addIdentityScope(table, user, where, params)
  const joins: string[] = []
  if (table === 'profiles') joins.push('LEFT JOIN "student_profiles" sp ON sp."user_id" = t."id"')
  for (const relation of selection.relations) {
    const join = RELATION_JOIN[table]?.[relation.name]
    if (!join) throw new ApiError(400, 'INVALID_SELECT', 'The requested relationship is not available.')
    joins.push(`LEFT JOIN ${quote(join.table)} ${join.alias} ON ${join.on}`)
  }
  const baseSelect = selection.all
    ? [selectAllColumns(table, user?.role === 'ADMIN' || Boolean(user && OWNER_READ[table])).map((field)=>`t.${quote(field)}`).join(', '), ...(table === 'profiles' ? ['sp."age" AS "__sp_age"','sp."gender" AS "__sp_gender"','sp."programme" AS "__sp_programme"','sp."location" AS "__sp_location"','sp."district" AS "__sp_district"','sp."province" AS "__sp_province"','sp."student_number" AS "__sp_student_number"','sp."profile_image" AS "__sp_profile_image"','sp."languages" AS "__sp_languages"','sp."identification_number" AS "__sp_identification_number"','sp."country" AS "__sp_country"'] : [])]
    : selection.fields.map((field) => table === 'profiles' ? profileFieldExpression(field) : table === 'audit_logs' ? auditFieldExpression(field) : `t.${quote(normalizeBaseColumn(table, field))} AS ${quote(field)}`)
  if (!selection.all && !baseSelect.length) baseSelect.push('t."id"')
  for (const relation of selection.relations) {
    const join = RELATION_JOIN[table]![relation.name]!
    for (const field of relation.fields) baseSelect.push(relationExpression(join.alias, relation.name, field))
  }
  const from = `FROM ${quote(table === 'profiles' ? 'health' : table)} t ${joins.join(' ')}`
  const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : ''
  let total: number | undefined
  if (body.count !== undefined && body.count !== null) {
    if (body.count !== 'exact') throw new ApiError(400, 'INVALID_COUNT', 'Only exact count mode is supported.')
    const countRows = await database.query<{ count: number | string }>(`SELECT COUNT(*)::int AS count ${from}${whereSql}`, params)
    total = Number(countRows[0]?.count ?? 0)
    if (body.head === true) return { status:200, body:{ data:[], count:total } }
  } else if (body.head === true) {
    throw new ApiError(400, 'INVALID_COUNT', 'Head requests require exact count mode.')
  }
  let sql = `SELECT ${baseSelect.join(', ')} ${from}${whereSql}`
  const order = body.orderBy
  if (order !== undefined && order !== null) {
    if (!isPlainObject(order) || typeof order.field !== 'string' || typeof order.ascending !== 'boolean' && order.ascending !== undefined) throw new ApiError(400, 'INVALID_SORT', 'The sort specification is invalid.')
    const mapped = assertBaseField(table, order.field)
    const expression = table === 'profiles' && ['age','gender','programme','location','district','province','student_number','profile_image','languages','identification_number','country','sex','diploma','residence','address','avatar_url','avatar_path'].includes(order.field)
      ? `sp.${quote(normalizeBaseColumn(table,order.field))}`
      : table === 'audit_logs' ? `t.${quote(normalizeBaseColumn(table,order.field))}` : `t.${quote(mapped)}`
    sql += ` ORDER BY ${expression} ${order.ascending === false ? 'DESC' : 'ASC'}`
  }
  let limit = 500
  if (body.limit !== undefined && body.limit !== null) {
    const parsed = typeof body.limit === 'number' ? body.limit : typeof body.limit === 'string' && /^\d+$/.test(body.limit) ? Number(body.limit) : NaN
    if (!Number.isSafeInteger(parsed) || parsed < 0) throw new ApiError(400, 'INVALID_LIMIT', 'Limit must be a non-negative integer.')
    limit = Math.min(500, parsed)
  }
  sql += ` LIMIT ${limit}`
  const rows = await database.query<QueryRow>(sql, params)
  const data = rows.map((row) => transformRow(table, row, user))
  return { status:200, body:{ data, count:total ?? data.length } }
}

function validateValues(table: string, input: unknown, allowed: readonly string[], operation: 'insert'|'update'): Record<string,unknown> {
  if (!isPlainObject(input)) throw new ApiError(422, 'VALIDATION_ERROR', 'Mutation values must be an object.')
  const keys = Object.keys(input)
  if (!keys.length || keys.length > 80) throw new ApiError(422, 'VALIDATION_ERROR', 'Provide valid mutation values.')
  const values: Record<string,unknown> = {}
  for (const field of keys) {
    if (field === 'id' || field === 'created_at' || field === 'updated_at') {
      if (field === 'id' && operation === 'insert' && table === 'job_applications') continue
      if (field === 'created_at') continue
      if (field === 'updated_at') continue
      throw new ApiError(403, 'FORBIDDEN_FIELD', `The ${field} field is managed by the server.`)
    }
    if (!allowed.includes(field)) throw new ApiError(403, 'FORBIDDEN_FIELD', `The ${field} field cannot be changed through this operation.`)
    let value = input[field]
    if (typeof value === 'string') value = value.trim()
    if (typeof value === 'string' && value.length > 100_000) throw new ApiError(422, 'VALIDATION_ERROR', `The ${field} value is too long.`)
    const max = STRING_LIMITS[field]
    if (typeof value === 'string' && max !== undefined && value.length > max) throw new ApiError(422, 'VALIDATION_ERROR', `The ${field} value is too long.`)
    if (field === 'email' && value !== null && value !== '') value = validateEmail(value)
    if (field === 'slug' && value !== null && value !== '') value = validateSlug(value)
    if (BOOLEAN_FIELDS.has(normalizeBaseColumn(table, field)) && value !== null && ![true,false,0,1,'0','1'].includes(value as never)) throw new ApiError(422, 'VALIDATION_ERROR', `${field} must be true or false.`)
    if (NUMERIC_FIELDS.has(field) && value === '') value = null
    else if (NUMERIC_FIELDS.has(field) && value !== null) {
      if (typeof value === 'boolean' || !/^(0|[1-9]\d{0,19})$/.test(String(value))) throw new ApiError(422, 'VALIDATION_ERROR', `${field} must be a non-negative integer.`)
      value = String(value)
    }
    if (DATE_FIELDS.has(field) && value === '') value = null
    if (DATE_FIELDS.has(field) && value !== null) {
      const validShape = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      const parsed = validShape ? new Date(`${value}T00:00:00.000Z`) : null
      if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0,10) !== value) throw new ApiError(422, 'VALIDATION_ERROR', `${field} must be a valid date.`)
    }
    if (TIMESTAMP_FIELDS.has(field) && value === '') value = null
    if (TIMESTAMP_FIELDS.has(field) && value !== null && (typeof value !== 'string' || Number.isNaN(Date.parse(value)))) throw new ApiError(422, 'VALIDATION_ERROR', `${field} must be a valid timestamp.`)
    if (JSON_FIELDS.has(field) && value !== null && (typeof value !== 'object' || Array.isArray(value) && field === 'value' || field === 'value' && !isPlainObject(value) && !Array.isArray(value))) throw new ApiError(422, 'VALIDATION_ERROR', `${field} must contain valid JSON.`)
    if (field === 'status' && typeof value === 'string') value = value.toUpperCase()
    if (field === 'role' && typeof value === 'string') value = value.toUpperCase()
    if (field === 'request_status' && typeof value === 'string') value = value.toUpperCase()
    values[field] = value
  }
  for (const field of operation === 'insert' ? REQUIRED_INSERT[table] ?? [] : []) {
    if (values[field] === null || values[field] === undefined || values[field] === '') throw new ApiError(422, 'VALIDATION_ERROR', `Missing required field: ${field}.`)
  }
  if (table === 'site_settings' && 'value' in values && (!isPlainObject(values.value) && !Array.isArray(values.value))) throw new ApiError(422, 'VALIDATION_ERROR', 'Site setting values must be a JSON object or array.')
  return values
}

function mutationWhere(table: string, filtersValue: unknown, params: unknown[], user: AuthUser, allowKey = false): string[] {
  if (!Array.isArray(filtersValue) || filtersValue.length === 0 || filtersValue.length > 50) throw new ApiError(422, 'FILTER_REQUIRED', 'Updates and deletes require an exact record filter.')
  const exact = filtersValue.some((filter) => isPlainObject(filter) && (filter.field === 'id' && (filter.op ?? 'eq') === 'eq' || allowKey && table === 'site_settings' && filter.field === 'key' && (filter.op ?? 'eq') === 'eq'))
  if (!exact) throw new ApiError(422, 'FILTER_REQUIRED', 'Updates and deletes require an exact record filter.')
  const conditions = buildFilterSql(table, filtersValue, params)
  if (table === 'profiles' && user.role !== 'ADMIN') conditions.push(`t."id" = $${params.push(user.id)}`)
  if (table === 'notifications' && user.role !== 'ADMIN') conditions.push(`t."user_id" = $${params.push(user.id)}`)
  return conditions
}

function mutationValuesWithMatchingId(body: Record<string, unknown>, operation: 'insert'|'update'): unknown {
  const input = body.updates ?? body.values
  if (operation !== 'update' || !isPlainObject(input) || !Object.hasOwn(input, 'id')) return input
  const filters = body.filters
  const match = Array.isArray(filters) ? filters.find((filter) => isPlainObject(filter) && filter.field === 'id' && (filter.op ?? 'eq') === 'eq') : undefined
  if (!isPlainObject(match) || String(input.id) !== String(match.value)) return input
  const { id: _id, ...safe } = input
  return safe
}

function dropNullFileMetadata(values: Record<string, unknown>): Record<string, unknown> {
  const safe = { ...values }
  for (const field of Object.keys(safe)) {
    if (READ_ONLY_FILE_COLUMNS.has(field) && (safe[field] === null || safe[field] === '')) delete safe[field]
  }
  return safe
}

async function dropUnchangedFileMetadata(table: string, values: Record<string, unknown>, body: Record<string, unknown>, user:AuthUser, request:RequestLike, database: Database): Promise<Record<string, unknown>> {
  const fileFields = Object.keys(values).filter((field) => READ_ONLY_FILE_COLUMNS.has(field))
  if (!fileFields.length) return values
  const filters = body.filters
  const idFilter = Array.isArray(filters) ? filters.find((filter) => isPlainObject(filter) && filter.field === 'id' && (filter.op ?? 'eq') === 'eq') : undefined
  if (!isPlainObject(idFilter) || !/^\d{1,20}$/.test(String(idFilter.value ?? ''))) {
    if (fileFields.every((field) => values[field] === null || values[field] === '')) {
      const safe = { ...values }
      for (const field of fileFields) delete safe[field]
      return safe
    }
    throw new ApiError(422,'FILTER_REQUIRED','File references can only be attached to an existing record.')
  }
  const pathConfigs=FILE_REFERENCE_FIELDS[table]??{}
  const requestedPaths=Object.keys(pathConfigs).filter((field)=>Object.hasOwn(values,field))
  const metadataFields=new Set(Object.values(pathConfigs).flatMap((value)=>value.metadata))
  const directMetadata=fileFields.filter((field)=>metadataFields.has(field))
  const columns=[...new Set([...requestedPaths,...directMetadata])].map(quote).join(',')
  if(!columns){
    const safe={...values}
    for(const field of fileFields)delete safe[field]
    return safe
  }
  const rows = await database.query<QueryRow>(`SELECT ${columns} FROM ${quote(table)} WHERE id=$1::numeric LIMIT 1`,[String(idFilter.value)])
  if (!rows[0]) throw new ApiError(404,'NOT_FOUND','The record is unavailable.')
  const safe = { ...values }
  for(const [pathField,config] of Object.entries(pathConfigs)){
    const current=rows[0][pathField]
    if(!Object.hasOwn(values,pathField)){
      for(const field of config.metadata)delete safe[field]
      continue
    }
    const incoming=values[pathField]
    if(incoming===null||incoming===''){
      safe[pathField]=null
      for(const field of config.metadata)safe[field]=null
      continue
    }
    const file=await getAuthorizedFileReference(incoming,config.bucket,user,request,database)
    if(current!=null&&String(current)===file.path){
      delete safe[pathField]
      for(const field of config.metadata)delete safe[field]
      continue
    }
    safe[pathField]=file.path
    if(config.metadata[0]==='material_name'){safe.material_name=file.name;safe.material_type=file.type;safe.material_size=Number(file.size)}
    else if(config.metadata[0]==='file_name'){safe.file_name=file.name;if(config.metadata[1])safe.file_type=file.type;if(config.metadata[2])safe.file_size=Number(file.size)}
    else if(config.metadata[0]==='resume_name'){safe.resume_name=file.name;safe.resume_type=file.type;safe.resume_size=Number(file.size)}
    else if(config.metadata[0]==='attachment_name')safe.attachment_name=file.name
  }
  for(const field of fileFields)if(!Object.hasOwn(pathConfigs,field)&&!metadataFields.has(field))delete safe[field]
  return safe
}

async function validatePublicMaterialPermission(table: string, values: Record<string, unknown>, body: Record<string, unknown>, database: Database): Promise<void> {
  if (table !== 'courses' || ![true,1,'1'].includes(values.is_material_public as never)) return
  const filters = body.filters
  const idFilter = Array.isArray(filters) ? filters.find((filter) => isPlainObject(filter) && filter.field === 'id' && (filter.op ?? 'eq') === 'eq') : undefined
  if (!isPlainObject(idFilter) || !/^\d{1,20}$/.test(String(idFilter.value ?? ''))) {
    throw new ApiError(422,'MATERIAL_REQUIRED','Public material download requires an existing uploaded course document.')
  }
  const rows = await database.query<{ material_path: string | null }>('SELECT material_path FROM courses WHERE id=$1::numeric LIMIT 1',[String(idFilter.value)])
  const materialPath=values.material_path!==undefined?values.material_path:rows[0]?.material_path
  if (typeof materialPath!=='string'||!materialPath) throw new ApiError(422,'MATERIAL_REQUIRED','Public material download requires an existing uploaded course document.')
  const file=await database.query<{id:string}>('SELECT id::text AS id FROM private_files WHERE bucket=\'course-files\' AND path=$1 LIMIT 1',[materialPath])
  if(!file[0])throw new ApiError(422,'MATERIAL_REQUIRED','Public material download requires an existing uploaded course document.')
}

async function protectReferencedFileDelete(table: string, filters: unknown, database: Database): Promise<void> {
  const fields = DELETE_FILE_REFERENCE[table]
  if (!fields) return
  if (!Array.isArray(filters)) return
  const idFilter = filters.find((filter) => isPlainObject(filter) && filter.field === 'id' && (filter.op ?? 'eq') === 'eq')
  if (!isPlainObject(idFilter) || !/^\d{1,20}$/.test(String(idFilter.value ?? ''))) return
  const rows = await database.query<QueryRow>(`SELECT ${fields.map(quote).join(',')} FROM ${quote(table)} WHERE id=$1::numeric LIMIT 1`,[String(idFilter.value)])
  if (rows[0] && fields.some((field)=>rows[0][field] !== null && rows[0][field] !== undefined && rows[0][field] !== '')) {
    throw new ApiError(409,'FILE_IN_USE','This record references an uploaded file. Remove or migrate the file through the authorized file service before deleting the record.')
  }
}

function preparedInsert(table: string, values: Record<string,unknown>, actorId: string | null, action: string): { sql:string; params:unknown[] } {
  if (!values || !Object.keys(values).length) throw new ApiError(422, 'VALIDATION_ERROR', 'No supported values were provided.')
  const fields = Object.keys(values)
  const params = fields.map((field) => databaseValue(table, field, values[field]))
  const actorParam = `$${params.push(actorId)}`
  const actionParam = `$${params.push(action)}`
  const tableParam = `$${params.push(table)}`
  const descriptionParam = `$${params.push(JSON.stringify({ source:'business-api', operation:action.toLowerCase() }))}`
  const markers = fields.map((_,index) => `$${index+1}`)
  const sql = `WITH written AS (
      INSERT INTO ${quote(table)} (${fields.map(quote).join(',')}) VALUES (${markers.join(',')}) RETURNING *
    ), logged AS (
      INSERT INTO audit_logs (user_id,action,target_type,target_id,description)
      SELECT ${actorParam}::numeric,${actionParam},${tableParam},written.id::numeric,${descriptionParam} FROM written RETURNING id
    )
    SELECT written.*, (SELECT COUNT(*) FROM logged)::int AS __audit_count FROM written`
  return { sql, params }
}

function preparedUpdate(table: string, values: Record<string,unknown>, where: string[], params: unknown[], actor: AuthUser): {sql:string;params:unknown[]} {
  if (!Object.keys(values).length) throw new ApiError(422, 'VALIDATION_ERROR', 'No supported values were provided.')
  const assignments = Object.keys(values).map((field) => `${quote(field)} = $${params.push(databaseValue(table, field, values[field]))}`).join(',')
  const actorParam = `$${params.push(actor.id)}`
  const sql = `WITH written AS (
      UPDATE ${quote(table)} t SET ${assignments} WHERE ${where.join(' AND ')} RETURNING t.*
    ), logged AS (
      INSERT INTO audit_logs (user_id,action,target_type,target_id,description)
      SELECT ${actorParam}::numeric,'UPDATE',$${params.push(table)},written.id::numeric,$${params.push(JSON.stringify({source:'business-api',operation:'update'}))} FROM written RETURNING id
    )
    SELECT written.*, (SELECT COUNT(*) FROM logged)::int AS __audit_count FROM written`
  return {sql,params}
}

async function writeMutation(table: string, op: Operation, values: Record<string,unknown>, body: Record<string,unknown>, user: AuthUser, database: Database, request:RequestLike): Promise<Result> {
  if (table === 'profiles') return updateProfile(op,values,body,user,database,request)
  if (table === 'audit_logs') throw new ApiError(403, 'IMMUTABLE_AUDIT_LOG', 'Audit history can only be appended with the audit RPC.')
  if (table === 'health' || table === 'student_profiles' || table === 'admissions') throw new ApiError(403, 'PROTECTED_COLLECTION', 'Use the supported account or admissions operation.')
  if (table === 'documents') throw new ApiError(403, 'PROTECTED_COLLECTION', 'Documents are managed through their owning application.')
  if (table === 'enrollments' && op === 'insert' && user.role === 'STUDENT') return studentEnrollment(values,user,database)
  if (table === 'notifications' && op === 'update' && user.role === 'STUDENT') {
    if (Object.keys(values).some((field) => field !== 'read_at')) throw new ApiError(403, 'FORBIDDEN', 'Students can only mark their own notifications as read.')
  } else if (user.role !== 'ADMIN') {
    const allowed = table === 'enrollments' && op === 'insert' || table === 'notifications' && op === 'delete'
    if (!allowed) throw new ApiError(403, 'FORBIDDEN', 'Administrator access is required for this operation.')
  }
  if (op === 'insert' && !PUBLIC_INSERT.has(table) && user.role !== 'ADMIN') throw new ApiError(403, 'FORBIDDEN', 'You do not have permission to create this record.')
  if (op === 'insert' && user.role === 'STUDENT' && table !== 'enrollments' && table !== 'admission_applications') throw new ApiError(403, 'FORBIDDEN', 'You do not have permission to create this record.')
  if (op === 'update' && user.role === 'STUDENT' && table !== 'notifications') throw new ApiError(403, 'FORBIDDEN', 'You do not have permission to update this record.')
  if (op === 'delete' && user.role === 'STUDENT' && table !== 'notifications') throw new ApiError(403, 'FORBIDDEN', 'You do not have permission to delete this record.')
  if (op === 'delete' && !ADMIN_DELETE.has(table) && !(table === 'notifications' && user.role === 'STUDENT')) throw new ApiError(403, 'DELETE_DISABLED', 'Permanent deletion is disabled for this collection.')

  if (op === 'insert') {
    const allowed = PUBLIC_INSERT.has(table) ? PUBLIC_FIELDS[table] : ADMIN_WRITE[table]
    if (!allowed) throw new ApiError(403, 'PROTECTED_COLLECTION', 'This collection does not support direct inserts.')
    const normalized = values
    const value = await preparePublicInsert(table,normalized,user,database,request)
    const statement = preparedInsert(table,value,user.id,'CREATE')
    try {
      const rows = await database.query<QueryRow>(statement.sql,statement.params)
      const row = rows[0] ? transformRow(table,rows[0],user) : null
      return {status:201,body:{data:row,count:rows.length}}
    } catch (error) { dbError(error) }
  }
  if (op === 'update') {
    const allowed = user.role === 'ADMIN' ? ADMIN_WRITE[table] : table === 'notifications' ? ['read_at'] : []
    if (!allowed) throw new ApiError(403, 'FORBIDDEN', 'You do not have permission to update this collection.')
    const normalized = values
    if (table === 'admission_applications' && normalized.status !== undefined && !['DRAFT','SUBMITTED','UNDER_REVIEW','ADDITIONAL_INFO_REQUIRED','ACCEPTED','REJECTED'].includes(String(normalized.status))) throw new ApiError(422,'VALIDATION_ERROR','The application status is invalid.')
    if (table === 'enrollments' && normalized.status !== undefined && !['PENDING','APPROVED','REJECTED','WAITLISTED','COMPLETED','CANCELLED'].includes(String(normalized.status))) throw new ApiError(422,'VALIDATION_ERROR','The enrollment status is invalid.')
    if (table === 'certificates' && normalized.status !== undefined && !['VALID','REVOKED','EXPIRED'].includes(String(normalized.status))) throw new ApiError(422,'VALIDATION_ERROR','The certificate status is invalid.')
    const params: unknown[] = []
    const where = mutationWhere(table,body.filters,params,user,table === 'site_settings')
    if (table === 'notifications' && user.role !== 'ADMIN') where.push(`t."user_id" = $${params.push(user.id)}`)
    const statement = preparedUpdate(table,normalized,where,params,user)
    try {
      const rows = await database.query<QueryRow>(statement.sql,statement.params)
      return {status:200,body:{data:rows[0] ? transformRow(table,rows[0],user) : null,count:rows.length}}
    } catch (error) { dbError(error) }
  }
  const params: unknown[] = []
  const where = mutationWhere(table,body.filters,params,user,table === 'site_settings')
  if (table === 'courses') return deleteCourse(where,params,user,database)
  if (table === 'profiles') return {status:200,body:{data:null,count:0}}
  await protectReferencedFileDelete(table,body.filters,database)
  if (table === 'notifications' && user.role !== 'ADMIN') where.push(`t."user_id" = $${params.push(user.id)}`)
  const sql = `WITH removed AS (DELETE FROM ${quote(table)} t WHERE ${where.join(' AND ')} RETURNING t.*), logged AS (
      INSERT INTO audit_logs (user_id,action,target_type,target_id,description)
      SELECT $${params.push(user.id)}::numeric,'DELETE',$${params.push(table)},removed.id::numeric,$${params.push(JSON.stringify({source:'business-api',operation:'delete'}))} FROM removed RETURNING id
    ) SELECT removed.id::text AS id,(SELECT COUNT(*) FROM logged)::int AS __audit_count FROM removed`
  try {
    const rows = await database.query<QueryRow>(sql,params)
    return {status:200,body:{data:null,count:rows.length}}
  } catch (error) { dbError(error) }
}

async function preparePublicInsert(table: string, values: Record<string,unknown>, user: AuthUser | null, database: Database, request:RequestLike): Promise<Record<string,unknown>> {
  const next = { ...values }
  if (table === 'contact_messages' || table === 'partnership_requests' || table === 'homecare_requests' || table === 'job_applications') next.status = 'NEW'
  if (table === 'homecare_requests' && next.service_id != null) {
    const service = await database.query<{ id: string }>('SELECT id::text AS id FROM homecare_services WHERE id = $1::numeric AND is_active = 1 LIMIT 1',[next.service_id])
    if (!service[0]) throw new ApiError(422,'SERVICE_UNAVAILABLE','Choose an available service.')
  }
  if (table === 'admission_applications') {
    if (next.documents !== undefined && (!Array.isArray(next.documents) || next.documents.length > 10)) throw new ApiError(422,'VALIDATION_ERROR','Application documents must be a list of at most 10 files.')
    next.user_id = user?.role === 'STUDENT' ? user.id : null
    next.reference = `CPGH-ADM-${new Date().getUTCFullYear()}-${randomBytes(8).toString('hex').toUpperCase()}`
    next.status = 'SUBMITTED'
    next.documents = Array.isArray(next.documents) ? next.documents : []
    for (const choice of ['first','second'] as const) {
      const idField = `${choice}_choice_id`
      const titleField = `${choice}_choice_title`
      if (next[idField] == null || next[idField] === '') { next[idField] = null; next[titleField] = null; continue }
      const selected = await database.query<{ title:string }>('SELECT title FROM courses WHERE id = $1::numeric AND is_published = 1 LIMIT 1',[next[idField]])
      if (!selected[0]) throw new ApiError(422,'COURSE_UNAVAILABLE','Choose an available programme.')
      next[titleField] = selected[0].title
    }
  }
  return hydrateFileReferences(table,next,user,request,database)
}

async function studentEnrollment(values: Record<string,unknown>,user:AuthUser,database:Database):Promise<Result> {
  const allowed = ['course_id','schedule_id','application_note']
  const cleaned: Record<string,unknown> = {}
  for (const [key,value] of Object.entries(values)) if (allowed.includes(key)) cleaned[key] = value
  if (cleaned.course_id == null) throw new ApiError(422,'VALIDATION_ERROR','Choose a course.')
  const params = [user.id,cleaned.course_id,cleaned.schedule_id ?? null,cleaned.application_note ?? null]
  const sql = `WITH request_lock AS MATERIALIZED (
      SELECT pg_advisory_xact_lock(hashtextextended('enrollment:' || $1::text || ':' || $2::text,0))
    ), course AS MATERIALIZED (
      SELECT id FROM courses CROSS JOIN request_lock WHERE id = $2::numeric AND is_published = 1
    ), schedule AS MATERIALIZED (
      SELECT NULL::numeric AS id WHERE $3::numeric IS NULL AND EXISTS (SELECT 1 FROM course)
      UNION ALL SELECT id FROM course_schedules WHERE $3::numeric IS NOT NULL AND id = $3::numeric AND course_id = $2::numeric
        AND upper(COALESCE(status,'')) NOT IN ('CLOSED','CANCELLED','FULL') AND COALESCE(available_seats,1) > 0
    ), existing AS MATERIALIZED (
      SELECT e.id FROM enrollments e CROSS JOIN request_lock WHERE e.student_id = $1::numeric AND e.course_id = $2::numeric AND upper(e.status) IN ('PENDING','APPROVED','WAITLISTED') LIMIT 1
    ), created AS (
      INSERT INTO enrollments (student_id,course_id,schedule_id,status,application_note)
      SELECT $1::numeric,$2::numeric,(SELECT id FROM schedule LIMIT 1),'PENDING',$4
       WHERE EXISTS (SELECT 1 FROM course) AND ($3::numeric IS NULL OR EXISTS (SELECT 1 FROM schedule)) AND NOT EXISTS (SELECT 1 FROM existing)
      RETURNING *
    ), logged AS (
      INSERT INTO audit_logs (user_id,action,target_type,target_id,description)
      SELECT $1::numeric,'CREATE','enrollments',created.id::numeric,'{"source":"business-api","operation":"enrollment"}' FROM created RETURNING id
    )
    SELECT created.*,(SELECT COUNT(*) FROM logged)::int AS __audit_count,
           EXISTS(SELECT 1 FROM course) AS __course_available,
           EXISTS(SELECT 1 FROM existing) AS __already_enrolled,
           ($3::numeric IS NULL OR EXISTS(SELECT 1 FROM schedule)) AS __schedule_available
      FROM created
    UNION ALL SELECT NULL::numeric,NULL::numeric,NULL::numeric,NULL::numeric,NULL::text,NULL::text,NULL::timestamptz,NULL::timestamptz,
      0::int,EXISTS(SELECT 1 FROM course),EXISTS(SELECT 1 FROM existing),($3::numeric IS NULL OR EXISTS(SELECT 1 FROM schedule))
     WHERE NOT EXISTS(SELECT 1 FROM created)`
  try {
    const rows = await database.query<QueryRow>(sql,params)
    const row = rows[0]
    if (!row) throw new ApiError(503,'DATABASE_UNAVAILABLE','The enrollment could not be completed.')
    if (row.id == null) {
      if (row.__course_available === false) throw new ApiError(422,'COURSE_UNAVAILABLE','This course is not available for enrollment.')
      if (row.__schedule_available === false) throw new ApiError(422,'SCHEDULE_UNAVAILABLE','Choose an available schedule for this course.')
      throw new ApiError(409,'ENROLLMENT_EXISTS','An active enrollment already exists for this course.')
    }
    const result = { ...row }
    for (const key of ['__audit_count','__course_available','__already_enrolled','__schedule_available']) delete result[key]
    return {status:201,body:{data:transformRow('enrollments',result,user),count:1}}
  } catch (error) { dbError(error) }
}

async function updateProfile(op:Operation,values:Record<string,unknown>,body:Record<string,unknown>,user:AuthUser,database:Database,request:RequestLike):Promise<Result> {
  const filters = body.filters
  if (op === 'delete' || op === 'update') {
    if (!Array.isArray(filters) || filters.length !== 1 || !isPlainObject(filters[0]) || filters[0].field !== 'id' || (filters[0].op ?? 'eq') !== 'eq') {
      throw new ApiError(422,'FILTER_REQUIRED','Profile changes require exactly one id filter.')
    }
  }
  if (op === 'delete') {
    requireAdmin(user)
    const params:unknown[]=[]
    const where = mutationWhere('profiles',body.filters,params,user)
    const idFilter = (body.filters as Filter[]).find((filter) => filter.field === 'id' && (filter.op ?? 'eq') === 'eq')
    const id = String(idFilter?.value ?? '')
    const sql = `WITH target AS MATERIALIZED (SELECT id,upper(role) AS role FROM health t WHERE ${where.join(' AND ')} FOR UPDATE),
      archived AS (UPDATE health h SET is_archived = 1,status = CASE WHEN upper(status) IN ('ACTIVE','APPROVED') THEN 'SUSPENDED' ELSE status END
        FROM target WHERE h.id = target.id AND target.role = 'STUDENT' RETURNING h.id),
      revoked AS (DELETE FROM api_sessions s USING archived a WHERE s.user_id = a.id RETURNING s.token_hash),
      logged AS (INSERT INTO audit_logs(user_id,action,target_type,target_id,description) SELECT $${params.push(user.id)}::numeric,'ARCHIVE','profiles',id::numeric,'{"source":"business-api","operation":"soft-delete"}' FROM archived RETURNING id)
      SELECT id::text AS id,(SELECT COUNT(*) FROM logged)::int AS __audit_count FROM archived`
    try {
      const rows = await database.query<QueryRow>(sql,params)
      if (!rows.length) {
        const target = await database.query<{role:string}>('SELECT upper(role) AS role FROM health WHERE id = $1::numeric LIMIT 1',[id])
        if (target[0]?.role === 'ADMIN') throw new ApiError(403,'FORBIDDEN','Administrator accounts cannot be deleted from the student list.')
      }
      return {status:200,body:{data:null,count:rows.length}}
    } catch (error) { dbError(error) }
  }
  if (op === 'insert') {
    if (user.role !== 'STUDENT' || String(values.id ?? '') !== user.id || String(values.email ?? '').toLowerCase() !== user.email.toLowerCase()) throw new ApiError(403,'FORBIDDEN','A profile can only be initialized for the signed-in account.')
    const insert = `WITH account AS (SELECT id,email,first_name,last_name,name,role,status,email_verified,is_archived,phone,created_at,updated_at FROM health WHERE id=$1::numeric),
      profile_created AS (INSERT INTO student_profiles(user_id,country) SELECT id,$2 FROM account ON CONFLICT (user_id) DO NOTHING RETURNING user_id),
      logged AS (INSERT INTO audit_logs(user_id,action,target_type,target_id,description) SELECT $1::numeric,'CREATE','profiles',$1::numeric,'{"source":"business-api","operation":"profile-init"}' FROM profile_created RETURNING id)
      SELECT account.*,sp.age,sp.gender,sp.programme,sp.location,sp.district,sp.province,sp.student_number,sp.profile_image,sp.languages,sp.identification_number,sp.country
        FROM account LEFT JOIN student_profiles sp ON sp.user_id=account.id`
    const rows = await database.query<QueryRow>(insert,[user.id,values.country ?? null])
    if (!rows[0]) throw new ApiError(404,'NOT_FOUND','The signed-in account is not available.')
    return {status:201,body:{data:transformRow('profiles',rows[0],user),count:1}}
  }
  if (op !== 'update') throw new ApiError(403,'PROTECTED_COLLECTION','Profile records cannot be changed this way.')
  const allowed = user.role === 'ADMIN' ? [...PROFILE_ADMIN_FIELDS] : [...PROFILE_SELF_FIELDS]
  for (const field of Object.keys(values)) if (!allowed.includes(field)) throw new ApiError(403,'FORBIDDEN_FIELD','You cannot change account roles, approval status, or administrator-only fields.')
  const input = validateValues('profiles',values,allowed,'update')
  for(const field of ['avatar_url','avatar_path'])if(input[field]!==undefined&&input[field]!==null&&input[field]!==''){
    const file=await getAuthorizedFileReference(input[field],'profile-images',user,request,database)
    input[field]=file.path
  }
  if (!Array.isArray(filters) || !filters.some((filter) => isPlainObject(filter) && filter.field === 'id' && (filter.op ?? 'eq') === 'eq')) throw new ApiError(422,'FILTER_REQUIRED','Profile updates require an exact id filter.')
  const idFilter = filters.find((filter) => isPlainObject(filter) && filter.field === 'id' && (filter.op ?? 'eq') === 'eq') as Filter
  const targetId = String(idFilter.value ?? '')
  if (!/^\d{1,20}$/.test(targetId)) throw new ApiError(422,'VALIDATION_ERROR','Choose a valid profile.')
  if (user.role !== 'ADMIN' && targetId !== user.id) throw new ApiError(403,'FORBIDDEN','You can only update your own profile.')
  if (input.role !== undefined && !['ADMIN','STUDENT'].includes(String(input.role))) throw new ApiError(422,'VALIDATION_ERROR','The role is invalid.')
  if (input.request_status !== undefined && !['ACTIVE','APPROVED','PENDING','REJECTED','SUSPENDED'].includes(String(input.request_status))) throw new ApiError(422,'VALIDATION_ERROR','The account status is invalid.')
  const healthMap:Record<string,string>={full_name:'name',phone:'phone',role:'role',request_status:'status',is_archived:'is_archived'}
  const studentMap:Record<string,string>={age:'age',sex:'gender',diploma:'programme',residence:'location',address:'district',country:'country',avatar_url:'profile_image',avatar_path:'profile_image',languages:'languages',identification_number:'identification_number'}
  const healthFields=Object.keys(input).filter((field)=>healthMap[field])
  const studentFields=Object.keys(input).filter((field)=>studentMap[field])
  if (!healthFields.length && !studentFields.length) throw new ApiError(422,'VALIDATION_ERROR','No profile fields were provided.')
  const params:unknown[]=[targetId]
  const healthSet=healthFields.map((field)=>`${quote(healthMap[field])}=$${params.push(field==='role'?String(input[field]).toLowerCase():field==='request_status'?String(input[field]).toLowerCase():field==='is_archived'?Number(Boolean(input[field])):input[field])}`).join(',')
  const studentSet=studentFields.map((field)=>`${quote(studentMap[field])}=$${params.push(input[field])}`).join(',')
  const roleDemotion = input.role === 'STUDENT' || input.is_archived === true || input.is_archived === 1 || ['REJECTED','SUSPENDED','PENDING'].includes(String(input.request_status ?? '').toUpperCase())
  const demotionParam = `$${params.push(roleDemotion)}`
  const lockParam = `$${params.push(user.id)}`
  const sql=`WITH admin_lock AS MATERIALIZED (SELECT pg_advisory_xact_lock(7281361)), admin_count AS MATERIALIZED (
      SELECT COUNT(*)::int AS n FROM health CROSS JOIN admin_lock WHERE upper(role)='ADMIN' AND COALESCE(is_archived,0)=0 AND email_verified=1 AND upper(status) IN ('ACTIVE','APPROVED')
    ), target AS MATERIALIZED (SELECT id,upper(role) AS role FROM health WHERE id=$1::numeric FOR UPDATE),
    permitted AS MATERIALIZED (SELECT target.id,target.role,admin_count.n FROM target CROSS JOIN admin_count WHERE target.role <> 'ADMIN' OR NOT ${demotionParam} OR admin_count.n > 1),
    changed_health AS (UPDATE health h SET ${healthSet || 'updated_at=CURRENT_TIMESTAMP'} FROM permitted p WHERE h.id=p.id RETURNING h.id),
    changed_profile AS (${studentFields.length ? `INSERT INTO student_profiles(user_id${studentFields.map((field)=>`,${quote(studentMap[field])}`).join('')})
      SELECT $1::numeric${studentFields.map((field)=>`,${`$${params.push(input[field])}`}`).join('')}
      WHERE EXISTS(SELECT 1 FROM permitted) ON CONFLICT(user_id) DO UPDATE SET ${studentSet} RETURNING user_id` : 'SELECT NULL::numeric AS user_id WHERE FALSE'}),
    written AS (SELECT id FROM changed_health UNION SELECT user_id AS id FROM changed_profile),
    logged AS (INSERT INTO audit_logs(user_id,action,target_type,target_id,description)
      SELECT ${lockParam}::numeric,'UPDATE','profiles',written.id::numeric,'{"source":"business-api","operation":"profile-update"}' FROM written RETURNING id)
    SELECT written.id::text AS id,admin_count.n AS active_admins,target.role AS prior_role,
      (${demotionParam} AND target.role='ADMIN' AND admin_count.n<=1) AS last_admin_blocked
      FROM written CROSS JOIN admin_count CROSS JOIN target LIMIT 1`
  try {
    const rows=await database.query<QueryRow>(sql,params)
    if (!rows[0]) {
      const countRows=await database.query<{n:number|string;role:string}>('SELECT COUNT(*)::int AS n,(SELECT upper(role) FROM health WHERE id=$1::numeric) AS role FROM health WHERE upper(role)=\'ADMIN\' AND COALESCE(is_archived,0)=0 AND email_verified=1 AND upper(status) IN (\'ACTIVE\',\'APPROVED\')',[targetId])
      if (countRows[0]?.role==='ADMIN' && roleDemotion && Number(countRows[0]?.n)<=1) throw new ApiError(409,'LAST_ADMIN','The last active administrator cannot be demoted or archived.')
      return {status:200,body:{data:null,count:0}}
    }
    if (rows[0].last_admin_blocked === true) throw new ApiError(409,'LAST_ADMIN','The last active administrator cannot be demoted or archived.')
    const refreshed=await selectRows('profiles',{select:'*',filters:[{field:'id',op:'eq',value:targetId}],limit:1},user,database)
    return {status:200,body:{...refreshed.body,count:1}}
  } catch(error) { dbError(error) }
}

async function deleteCourse(where:string[],params:unknown[],user:AuthUser,database:Database):Promise<Result> {
  requireAdmin(user)
  const sql=`WITH target AS MATERIALIZED (SELECT t.id FROM courses t WHERE ${where.join(' AND ')} FOR UPDATE),
    usage AS MATERIALIZED (SELECT EXISTS(SELECT 1 FROM course_schedules s JOIN target t ON t.id=s.course_id) OR
      EXISTS(SELECT 1 FROM enrollments e JOIN target t ON t.id=e.course_id) OR
      EXISTS(SELECT 1 FROM certificates c JOIN target t ON t.id=c.course_id) OR
      EXISTS(SELECT 1 FROM admission_applications a JOIN target t ON (t.id=a.first_choice_id OR t.id=a.second_choice_id)) OR
      EXISTS(SELECT 1 FROM courses c JOIN target t ON t.id=c.id WHERE c.cover_path IS NOT NULL OR c.material_path IS NOT NULL) AS linked),
    removed AS (DELETE FROM courses c USING target,usage WHERE c.id=target.id AND usage.linked=FALSE RETURNING c.*),
    logged AS (INSERT INTO audit_logs(user_id,action,target_type,target_id,description) SELECT $${params.push(user.id)}::numeric,'DELETE','courses',id::numeric,'{"source":"business-api","operation":"delete"}' FROM removed RETURNING id)
    SELECT CASE WHEN EXISTS(SELECT 1 FROM removed) THEN 'deleted' WHEN EXISTS(SELECT 1 FROM target) AND (SELECT linked FROM usage) THEN 'linked' ELSE 'missing' END AS outcome,
      (SELECT id::text FROM removed LIMIT 1) AS id,(SELECT COUNT(*) FROM logged)::int AS __audit_count`
  try {
    const rows=await database.query<{outcome:string;id:string|null}>(sql,params)
    if (rows[0]?.outcome==='linked') throw new ApiError(409,'COURSE_IN_USE','This course has linked records. Unpublish it instead; no records were deleted.')
    return {status:200,body:{data:null,count:rows[0]?.outcome==='deleted'?1:0}}
  } catch(error) { dbError(error) }
}

export async function handleDatabaseRoute(collection:string,request:RequestLike,database:Database,env:Environment):Promise<Result> {
  const table=collectionName(collection)
  const body=requireJsonObject(request.body)
  const operation=(body.op ?? 'select') as string
  if (!['select','insert','update','delete'].includes(operation)) throw new ApiError(400,'INVALID_OPERATION','This database operation is not supported.')
  const auth=await getOptionalUser(request,database)
  if (operation==='select') return selectRows(table,body,auth,database)
  if (operation==='insert' && table==='profiles') {
    if (!auth || auth.role !== 'STUDENT') throw new ApiError(403,'FORBIDDEN','Only a signed-in student can initialize their own profile.')
    if (!isPlainObject(body.values)) throw new ApiError(422,'VALIDATION_ERROR','Mutation values must be an object.')
    const values = body.values
    const allowed = new Set(['id','email','role','request_status','full_name','country'])
    if (Object.keys(values).some((field)=>!allowed.has(field))) throw new ApiError(403,'FORBIDDEN_FIELD','A profile can only be initialized for the signed-in account.')
    if (String(values.id ?? '') !== auth.id || String(values.email ?? '').trim().toLowerCase() !== auth.email.toLowerCase() || values.role !== undefined && String(values.role).toUpperCase() !== 'STUDENT' || values.request_status !== undefined && String(values.request_status).toUpperCase() !== 'PENDING') {
      throw new ApiError(403,'FORBIDDEN','A profile can only be initialized for the signed-in account.')
    }
    if (values.full_name !== undefined) validateValues('profiles',{full_name:values.full_name},['full_name'],'insert')
    const country = values.country === undefined ? undefined : validateValues('profiles',{country:values.country},['country'],'insert').country
    return updateProfile('insert',{id:auth.id,email:auth.email,country},body,auth,database,request)
  }
  if (operation==='insert' && PUBLIC_INSERT.has(table)) {
    const values=validateValues(table,body.values,PUBLIC_FIELDS[table],'insert')
    await consumeRateLimit(database,env,`public-form:${table}`,request.ip || 'unknown',15,3600)
    const prepared=await preparePublicInsert(table,values,auth,database,request)
    const statement=preparedInsert(table,prepared,auth?.id ?? null,'CREATE')
    try {
      const rows=await database.query<QueryRow>(statement.sql,statement.params)
      return {status:201,body:{data:rows[0]?transformRow(table,rows[0],auth):null,count:rows.length}}
    } catch(error) { dbError(error) }
  }
  if (!auth) throw new ApiError(401,'UNAUTHENTICATED','Sign in to continue.')
  if (operation==='insert' && table==='enrollments' && auth.role==='STUDENT') {
    const values=validateValues(table,body.values,['student_id','course_id','schedule_id','application_note'],'insert')
    await consumeRateLimit(database,env,'student-enrollment',`${auth.id}:${values.course_id}`,8,3600)
    return studentEnrollment(values,auth,database)
  }
  if (operation==='insert' && auth.role==='ADMIN' && ADMIN_WRITE[table]) {
    let values=validateValues(table,body.values,ADMIN_WRITE[table],'insert')
    values=await hydrateFileReferences(table,values,auth,request,database)
    if (table==='courses' && [true,1,'1'].includes(values.is_material_public as never) && !values.material_path) throw new ApiError(422,'MATERIAL_REQUIRED','Public material download requires an existing uploaded course document.')
    values=dropNullFileMetadata(values)
    if (!Object.keys(values).length) throw new ApiError(422,'VALIDATION_ERROR','No supported values were provided.')
    const statement=preparedInsert(table,values,auth.id,'CREATE')
    try { const rows=await database.query<QueryRow>(statement.sql,statement.params); return {status:201,body:{data:rows[0]?transformRow(table,rows[0],auth):null,count:rows.length}} }
    catch(error) { dbError(error) }
  }
  if (operation==='update' || operation==='delete' || operation==='insert') {
    let values:Record<string,unknown>={}
    if (operation!=='delete') {
      const allowed=table==='profiles'
        ? auth.role==='ADMIN'?[...PROFILE_ADMIN_FIELDS]:[...PROFILE_SELF_FIELDS]
        : auth.role==='ADMIN'?ADMIN_WRITE[table] ?? []:table==='notifications'&&operation==='update'?['read_at']:[]
      const input=mutationValuesWithMatchingId(body,operation as 'insert'|'update')
      values=validateValues(table,input,allowed,operation)
      if (operation==='update' && table!=='profiles') values=await dropUnchangedFileMetadata(table,values,body,auth,request,database)
      if (operation==='update') await validatePublicMaterialPermission(table,values,body,database)
      else if (operation==='insert') {
        values=await hydrateFileReferences(table,values,auth,request,database)
        values=dropNullFileMetadata(values)
      }
    }
    return writeMutation(table,operation as Operation,values,body,auth,database,request)
  }
  throw new ApiError(400,'INVALID_OPERATION','This database operation is not supported.')
}

export async function handleRpcRoute(name:string,request:RequestLike,database:Database,env:Environment):Promise<Result> {
  const body=requireJsonObject(request.body)
  const user=await getOptionalUser(request,database)
  if (name==='write_audit_log') {
    requireAdmin(user)
    const action=String(body.p_action ?? 'UNKNOWN').trim()
    const targetType=String(body.p_entity ?? 'system').trim()
    if (!/^[A-Za-z0-9_.:-]{1,120}$/.test(action) || !/^[A-Za-z0-9_.:-]{1,120}$/.test(targetType)) throw new ApiError(422,'VALIDATION_ERROR','Audit action metadata is invalid.')
    const targetId=body.p_entity_id == null ? null : String(body.p_entity_id)
    if (targetId !== null && !/^\d{1,20}$/.test(targetId)) throw new ApiError(422,'VALIDATION_ERROR','Audit target id is invalid.')
    let metadata=body.p_metadata ?? {}
    if (!isPlainObject(metadata) && !Array.isArray(metadata)) throw new ApiError(422,'VALIDATION_ERROR','Audit metadata must be JSON.')
    const description=JSON.stringify(metadata)
    if (description.length>8192) throw new ApiError(422,'VALIDATION_ERROR','Audit metadata is too large.')
    await database.query('INSERT INTO audit_logs(user_id,action,target_type,target_id,description) VALUES($1::numeric,$2,$3,$4::numeric,$5)',[user!.id,action,targetType,targetId,description])
    return {status:200,body:{data:null}}
  }
  if (name==='lookup_admission_application') {
    const reference=typeof body.p_reference==='string'?body.p_reference.trim().toUpperCase():''
    const email=validateEmail(body.p_email)
    if (!/^CPGH-ADM-[0-9]{4}-[A-F0-9]{16}$/.test(reference)) return {status:200,body:{data:[]}}
    await consumeRateLimit(database,env,'admission-lookup',`${reference}|${email}|${request.ip || 'unknown'}`,20,900)
    const rows=await database.query<QueryRow>(`SELECT reference,full_name,status,status_note,first_choice_title,second_choice_title,submitted_at,updated_at
      FROM admission_applications WHERE upper(reference)=$1 AND lower(email)=$2 LIMIT 1`,[reference,email])
    for(const row of rows){if(row.id!==undefined)row.id=String(row.id)}
    return {status:200,body:{data:rows}}
  }
  if (name==='issue_eligible_certificates') {
    if (!user || user.role !== 'STUDENT') throw new ApiError(403,'FORBIDDEN','Only a signed-in student can request their own certificates.')
    const account = await database.query<{id:string;email_verified:boolean;status:string;name:string}>(
      `SELECT id::text AS id,email_verified,status,COALESCE(NULLIF(name,''),trim(COALESCE(first_name,'') || ' ' || COALESCE(last_name,''))) AS name
       FROM health WHERE id=$1::numeric AND lower(email)=$2 LIMIT 1`,[user.id,user.email])
    const student = account[0]
    const emailVerified = student ? ['true','1','t'].includes(String(student.email_verified).toLowerCase()) : false
    if (!student || !emailVerified || !['ACTIVE','APPROVED','STUDENT'].includes(String(student.status ?? '').toUpperCase())) {
      throw new ApiError(403,'CERTIFICATE_ACCOUNT_NOT_ELIGIBLE','Your student account must be active and email-verified before certificates can be issued.')
    }
    // Enrollment status alone is never enough: a real, submitted, passing exam attempt
    // for this exact student, enrollment and course is required before a certificate exists.
    const issued = await database.query<QueryRow>(
      `INSERT INTO certificates(student_id,course_id,certificate_number,verification_code,issue_date,status,exam_attempt_id)
       SELECT e.student_id,e.course_id,
         'CPGH-' || to_char(current_date,'YYYY') || '-' || upper(substr(md5(random()::text || e.id::text || passed_attempt.id::text || clock_timestamp()::text),1,10)),
         'VC-' || upper(substr(md5(random()::text || e.id::text || passed_attempt.id::text || clock_timestamp()::text),1,12)),
         current_date,'VALID',passed_attempt.id
       FROM enrollments e
       JOIN LATERAL (
         SELECT ea.id
           FROM course_exam_attempts ea
           JOIN course_exams ce ON ce.id=ea.exam_id AND ce.course_id=e.course_id AND ce.is_published=true
          WHERE ea.enrollment_id=e.id AND ea.student_id=e.student_id
            AND ea.passed=true AND ea.submitted_at IS NOT NULL
          ORDER BY ea.submitted_at DESC LIMIT 1
       ) passed_attempt ON true
       WHERE e.student_id=$1::numeric
         AND upper(COALESCE(e.status,''))='COMPLETED'
         AND NOT EXISTS (SELECT 1 FROM certificates c WHERE c.student_id=e.student_id AND c.course_id=e.course_id)
       ON CONFLICT (student_id,course_id) DO NOTHING
       RETURNING id::text AS id,student_id::text AS student_id,course_id::text AS course_id,certificate_number,verification_code,issue_date,status,exam_attempt_id::text AS exam_attempt_id`,
      [user.id])
    return {status:200,body:{data:issued,count:issued.length}}
  }
  if (name==='verify_certificate') {
    const code=typeof body.p_code==='string'?body.p_code.trim():''
    if (!code || code.length>120) throw new ApiError(422,'VALIDATION_ERROR','Enter a valid certificate number or code.')
    await consumeRateLimit(database,env,'certificate-lookup',`${code}|${request.ip || 'unknown'}`,60,900)
    const rows=await database.query<QueryRow>(`SELECT c.certificate_number,c.verification_code,h.name AS holder_name,co.title AS course_title,
        c.issue_date,upper(c.status) AS status,COALESCE(active_template.template_config,'{}'::jsonb) AS template_config
      FROM certificates c
      JOIN health h ON h.id=c.student_id
      JOIN courses co ON co.id=c.course_id
      LEFT JOIN LATERAL (
        SELECT template_config FROM certificate_templates
        WHERE is_active=true AND (course_id=c.course_id OR course_id IS NULL)
        ORDER BY (course_id IS NOT NULL) DESC,updated_at DESC LIMIT 1
      ) active_template ON true
      WHERE (c.verification_code=$1 OR c.certificate_number=$1) LIMIT 1`,[code])
    return {status:200,body:{data:rows}}
  }
  throw new ApiError(404,'UNKNOWN_FUNCTION','This API function is not available.')
}
