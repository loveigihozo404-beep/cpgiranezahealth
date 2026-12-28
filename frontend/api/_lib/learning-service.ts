import type { IncomingHttpHeaders } from 'node:http'
import { ApiError } from './errors.ts'
import type { AuthUser } from './auth.ts'
import { authenticateBearer } from './auth.ts'
import type { Database, QueryRow } from './db.ts'
import { requireJsonObject } from './validation.ts'

type RequestLike = {
  method?: string
  url?: string
  headers: IncomingHttpHeaders | Record<string, string | string[] | undefined>
  body?: unknown
}
type Result = { status: number; body: Record<string, unknown> }
type Question = { id: string; question: string; question_type: string; options: unknown; correct_answers: unknown; points: string | number; sort_order: number }

function header(request: RequestLike, name: string): string | undefined {
  const value = request.headers[name.toLowerCase() as keyof typeof request.headers]
  return Array.isArray(value) ? value[0] : typeof value === 'string' ? value : undefined
}
export function isNumericRecordId(value: string): boolean {
  return /^\d{1,20}$/.test(value)
}
function parseJsonArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (typeof value === 'string') {
    try { const parsed: unknown = JSON.parse(value); return Array.isArray(parsed) ? parsed : [] } catch { return [] }
  }
  return []
}
function canonicalAnswers(value: unknown): string[] {
  return parseJsonArray(value).map(item => String(item).trim().toLocaleLowerCase()).filter(Boolean).sort()
}
export function scoreExamAnswers(questions: Array<Pick<Question, 'id' | 'correct_answers' | 'points'>>, answers: Record<string, unknown>): { score: number; earned: number; possible: number } {
  let earned = 0
  let possible = 0
  for (const question of questions) {
    const points = Number(question.points)
    if (!Number.isFinite(points) || points <= 0) continue
    possible += points
    const submitted: unknown[] = Array.isArray(answers[question.id]) ? answers[question.id] as unknown[] : [answers[question.id]]
    const expected = canonicalAnswers(question.correct_answers)
    const actual = submitted.map((item: unknown) => String(item ?? '').trim().toLocaleLowerCase()).filter(Boolean).sort()
    if (expected.length > 0 && expected.length === actual.length && expected.every((item, index) => item === actual[index])) earned += points
  }
  return { score: possible > 0 ? Math.round((earned / possible) * 10000) / 100 : 0, earned, possible }
}
async function student(request: RequestLike, database: Database): Promise<AuthUser> {
  const user = await authenticateBearer({ authorization: header(request, 'authorization') }, database)
  if (user.role !== 'STUDENT') throw new ApiError(403, 'FORBIDDEN', 'Only students can access course learning.')
  return user
}
async function authorizedEnrollment(database: Database, enrollmentId: string, studentId: string): Promise<QueryRow & { id: string; course_id: string; status: string; price: string }> {
  const rows = await database.query<QueryRow & { id: string; course_id: string; status: string; price: string }>(
    `SELECT e.id::text AS id,e.course_id::text AS course_id,e.status,c.price::text AS price
       FROM enrollments e JOIN courses c ON c.id=e.course_id
      WHERE e.id=$1::numeric AND e.student_id=$2::numeric AND c.is_published=1
      LIMIT 1`,
    [enrollmentId, studentId],
  )
  const enrollment = rows[0]
  if (!enrollment) throw new ApiError(404, 'ENROLLMENT_NOT_FOUND', 'This course enrollment is unavailable.')
  if (!['APPROVED', 'COMPLETED'].includes(String(enrollment.status).toUpperCase())) {
    throw new ApiError(403, 'COURSE_NOT_UNLOCKED', 'Course lessons open after enrollment and payment are confirmed.')
  }
  if (Number(enrollment.price) > 0) {
    const payments = await database.query<QueryRow>(
      `SELECT id FROM course_payments
        WHERE enrollment_id=$1::numeric AND student_id=$2::numeric
          AND course_id=$3::numeric AND status='SUCCESS' AND verified_at IS NOT NULL
        ORDER BY verified_at DESC LIMIT 1`,
      [enrollmentId, studentId, enrollment.course_id],
    )
    if (!payments[0]) throw new ApiError(403, 'PAYMENT_NOT_CONFIRMED', 'GetPaid has not confirmed payment for this course yet.')
  }
  return enrollment
}
export async function handleLearningRoute(request: RequestLike, database: Database): Promise<Result> {
  const user = await student(request, database)
  const url = new URL(request.url ?? '/', 'https://carepath.invalid')
  if ((request.method ?? 'GET').toUpperCase() === 'GET') {
    const enrollmentId = url.searchParams.get('enrollment_id') ?? ''
    if (!isNumericRecordId(enrollmentId)) throw new ApiError(422, 'INVALID_ENROLLMENT', 'A valid enrollment is required.')
    const enrollment = await authorizedEnrollment(database, enrollmentId, user.id)
    const [lessons, progress, exams] = await Promise.all([
      database.query<QueryRow>(
        `SELECT id::text AS id,title,description,content_type,content,sort_order
           FROM course_lessons WHERE course_id=$1::numeric AND is_published=true ORDER BY sort_order,created_at`,
        [enrollment.course_id],
      ),
      database.query<QueryRow>(
        `SELECT lesson_id::text AS lesson_id,completed_at,last_position_seconds
           FROM course_lesson_progress WHERE enrollment_id=$1::numeric AND student_id=$2::numeric`,
        [enrollmentId, user.id],
      ),
      database.query<QueryRow & { id: string; title: string; instructions: string; pass_mark: string; duration_minutes: number | null; max_attempts: number }>(
        `SELECT id::text AS id,title,instructions,pass_mark::text AS pass_mark,duration_minutes,max_attempts
           FROM course_exams WHERE course_id=$1::numeric AND is_published=true ORDER BY created_at DESC LIMIT 1`,
        [enrollment.course_id],
      ),
    ])
    const exam = exams[0]
    let questions: Array<Record<string, unknown>> = []
    let attemptCount = 0
    let attempts: QueryRow[] = []
    if (exam) {
      const [questionRows, attemptRows] = await Promise.all([
        database.query<Question>(
          `SELECT id::text AS id,question,question_type,options,points,sort_order,correct_answers
             FROM course_exam_questions WHERE exam_id=$1::uuid ORDER BY sort_order,created_at`,
          [exam.id],
        ),
        database.query<QueryRow>(
          `SELECT id::text AS id,attempt_number,score,passed,started_at,submitted_at
             FROM course_exam_attempts WHERE exam_id=$1::uuid AND enrollment_id=$2::numeric AND student_id=$3::numeric
             ORDER BY attempt_number DESC`,
          [exam.id, enrollmentId, user.id],
        ),
      ])
      questions = questionRows.map(question => ({
        id: question.id, question: question.question, question_type: question.question_type,
        options: parseJsonArray(question.options), points: Number(question.points), sort_order: question.sort_order,
      }))
      attempts = attemptRows
      attemptCount = attemptRows.length
    }
    const completed = new Set(progress.filter(row => row.completed_at).map(row => String(row.lesson_id)))
    return {
      status: 200,
      body: {
        data: {
          enrollment: { id: enrollment.id, course_id: enrollment.course_id, status: enrollment.status },
          lessons: lessons.map(lesson => ({ ...lesson, completed: completed.has(String(lesson.id)) })),
          exam: exam ? { id: exam.id, title: exam.title, instructions: exam.instructions, pass_mark: Number(exam.pass_mark), duration_minutes: exam.duration_minutes, max_attempts: exam.max_attempts, attempt_count: attemptCount, attempts, questions } : null,
        },
      },
    }
  }

  const body = requireJsonObject(request.body)
  const operation = typeof body.operation === 'string' ? body.operation : ''
  const enrollmentId = typeof body.enrollment_id === 'string' || typeof body.enrollment_id === 'number' ? String(body.enrollment_id) : ''
  if (!isNumericRecordId(enrollmentId)) throw new ApiError(422, 'INVALID_ENROLLMENT', 'A valid enrollment is required.')
  const enrollment = await authorizedEnrollment(database, enrollmentId, user.id)

  if (operation === 'complete_lesson') {
    const lessonId = typeof body.lesson_id === 'string' ? body.lesson_id : ''
    if (!/^[0-9a-f-]{36}$/i.test(lessonId)) throw new ApiError(422, 'INVALID_LESSON', 'Choose a valid lesson.')
    const lessons = await database.query<QueryRow>(
      `SELECT id FROM course_lessons WHERE id=$1::uuid AND course_id=$2::numeric AND is_published=true LIMIT 1`,
      [lessonId, enrollment.course_id],
    )
    if (!lessons[0]) throw new ApiError(404, 'LESSON_NOT_FOUND', 'This lesson is unavailable.')
    await database.query(
      `INSERT INTO course_lesson_progress(lesson_id,enrollment_id,student_id,completed_at,last_position_seconds,updated_at)
       VALUES($1::uuid,$2::numeric,$3::numeric,now(),0,now())
       ON CONFLICT(lesson_id,enrollment_id) DO UPDATE SET completed_at=COALESCE(course_lesson_progress.completed_at,now()),updated_at=now()`,
      [lessonId, enrollmentId, user.id],
    )
    return { status: 200, body: { data: { lesson_id: lessonId, completed: true } } }
  }


  if (operation === 'start_exam') {
    const examId = typeof body.exam_id === 'string' ? body.exam_id : ''
    if (!/^[0-9a-f-]{36}$/i.test(examId)) throw new ApiError(422, 'INVALID_EXAM', 'Choose a valid exam.')
    const incomplete = await database.query<QueryRow>(
      `SELECT count(*)::int AS total,count(*) FILTER (WHERE p.completed_at IS NOT NULL)::int AS completed
         FROM course_lessons l
         LEFT JOIN course_lesson_progress p ON p.lesson_id=l.id AND p.enrollment_id=$2::numeric AND p.student_id=$3::numeric
        WHERE l.course_id=$1::numeric AND l.is_published=true`,
      [enrollment.course_id, enrollmentId, user.id],
    )
    if (Number(incomplete[0]?.total ?? 0) !== Number(incomplete[0]?.completed ?? 0)) throw new ApiError(409, 'LESSONS_NOT_COMPLETED', 'Complete every published lesson before starting the final exam.')
    const exams = await database.query<QueryRow & { id: string; max_attempts: number; duration_minutes: number | null }>(
      `SELECT id::text AS id,max_attempts,duration_minutes FROM course_exams WHERE id=$1::uuid AND course_id=$2::numeric AND is_published=true LIMIT 1`,
      [examId, enrollment.course_id],
    )
    const exam = exams[0]
    if (!exam) throw new ApiError(404, 'EXAM_NOT_FOUND', 'This exam is unavailable.')
    const previous = await database.query<QueryRow & { id: string; attempt_number: number; started_at: string; submitted_at: string | null }>(
      `SELECT id::text AS id,attempt_number,started_at,submitted_at FROM course_exam_attempts
        WHERE exam_id=$1::uuid AND enrollment_id=$2::numeric AND student_id=$3::numeric
        ORDER BY attempt_number DESC LIMIT 1`,
      [examId, enrollmentId, user.id],
    )
    if (previous[0] && !previous[0].submitted_at) {
      return { status: 200, body: { data: { attempt_id: previous[0].id, attempt_number: previous[0].attempt_number, started_at: previous[0].started_at, duration_minutes: exam.duration_minutes, resumed: true } } }
    }
    const attemptNumber = Number(previous[0]?.attempt_number ?? 0) + 1
    if (attemptNumber > Number(exam.max_attempts)) throw new ApiError(409, 'MAX_ATTEMPTS_REACHED', 'You have used all available exam attempts.')
    const inserted = await database.query<QueryRow & { id: string; started_at: string }>(
      `INSERT INTO course_exam_attempts(exam_id,enrollment_id,student_id,attempt_number,answers)
       VALUES($1::uuid,$2::numeric,$3::numeric,$4,'{}'::jsonb)
       RETURNING id::text AS id,started_at`,
      [examId, enrollmentId, user.id, attemptNumber],
    )
    if (!inserted[0]) throw new ApiError(503, 'EXAM_START_FAILED', 'The exam could not be started.')
    return { status: 201, body: { data: { attempt_id: inserted[0].id, attempt_number: attemptNumber, started_at: inserted[0].started_at, duration_minutes: exam.duration_minutes } } }
  }

  if (operation === 'submit_exam') {
    const examId = typeof body.exam_id === 'string' ? body.exam_id : ''
    if (!/^[0-9a-f-]{36}$/i.test(examId)) throw new ApiError(422, 'INVALID_EXAM', 'Choose a valid exam.')
    if (!body.answers || typeof body.answers !== 'object' || Array.isArray(body.answers)) throw new ApiError(422, 'INVALID_ANSWERS', 'Submit your answers before finishing the exam.')
    const incomplete = await database.query<QueryRow>(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE p.completed_at IS NOT NULL)::int AS completed
         FROM course_lessons l
         LEFT JOIN course_lesson_progress p ON p.lesson_id=l.id AND p.enrollment_id=$2::numeric AND p.student_id=$3::numeric
        WHERE l.course_id=$1::numeric AND l.is_published=true`,
      [enrollment.course_id, enrollmentId, user.id],
    )
    if (Number(incomplete[0]?.total ?? 0) !== Number(incomplete[0]?.completed ?? 0)) {
      throw new ApiError(409, 'LESSONS_NOT_COMPLETED', 'Complete every published lesson before taking the final exam.')
    }
    const examRows = await database.query<QueryRow & { title: string; pass_mark: string; max_attempts: number; duration_minutes: number | null }>(
      `SELECT id::text AS id,title,pass_mark::text AS pass_mark,max_attempts,duration_minutes
         FROM course_exams WHERE id=$1::uuid AND course_id=$2::numeric AND is_published=true LIMIT 1`,
      [examId, enrollment.course_id],
    )
    const exam = examRows[0]
    if (!exam) throw new ApiError(404, 'EXAM_NOT_FOUND', 'This exam is unavailable.')
    const attemptId = typeof body.attempt_id === 'string' ? body.attempt_id : ''
    if (!/^[0-9a-f-]{36}$/i.test(attemptId)) throw new ApiError(422, 'INVALID_ATTEMPT', 'Start the exam before submitting answers.')
    const activeAttempts = await database.query<QueryRow & { id: string; attempt_number: number; started_at: string }>(
      `SELECT id::text AS id,attempt_number,started_at FROM course_exam_attempts
        WHERE id=$1::uuid AND exam_id=$2::uuid AND enrollment_id=$3::numeric AND student_id=$4::numeric AND submitted_at IS NULL LIMIT 1`,
      [attemptId, examId, enrollmentId, user.id],
    )
    const activeAttempt = activeAttempts[0]
    if (!activeAttempt) throw new ApiError(409, 'ATTEMPT_NOT_ACTIVE', 'This exam attempt is no longer active. Start a new attempt if one is available.')
    const elapsed = Date.now() - new Date(activeAttempt.started_at).getTime()
    if (exam.duration_minutes && elapsed > Number(exam.duration_minutes) * 60_000) {
      await database.query(`UPDATE course_exam_attempts SET answers='{}'::jsonb,score=0,passed=false,submitted_at=now() WHERE id=$1::uuid AND submitted_at IS NULL`, [attemptId])
      return { status: 200, body: { data: { attempt_id: attemptId, attempt_number: activeAttempt.attempt_number, score: 0, earned_points: 0, possible_points: 0, passed: false, timed_out: true, pass_mark: Number(exam.pass_mark), certificate: null } } }
    }
    const questionRows = await database.query<Question>(
      `SELECT id::text AS id,correct_answers,points FROM course_exam_questions WHERE exam_id=$1::uuid ORDER BY sort_order,created_at`,
      [examId],
    )
    if (!questionRows.length) throw new ApiError(409, 'EXAM_EMPTY', 'This exam has no questions yet. Contact the institute.')
    const answerMap = body.answers as Record<string, unknown>
    const validQuestionIds = new Set(questionRows.map(question => question.id))
    if (Object.keys(answerMap).some(id => !validQuestionIds.has(id))) throw new ApiError(422, 'INVALID_ANSWERS', 'The submitted answers do not match this exam.')
    const result = scoreExamAnswers(questionRows, answerMap)
    const passed = result.score >= Number(exam.pass_mark)
    const savedAttempt = await database.query<QueryRow & { id: string }>(
      `UPDATE course_exam_attempts SET answers=$2::jsonb,score=$3,passed=$4,submitted_at=now()
        WHERE id=$1::uuid AND student_id=$5::numeric AND submitted_at IS NULL
        RETURNING id::text AS id`,
      [attemptId, JSON.stringify(answerMap), result.score, passed, user.id],
    )
    if (!savedAttempt[0]) throw new ApiError(409, 'ATTEMPT_ALREADY_SUBMITTED', 'This exam attempt has already been submitted.')
    let certificate: QueryRow | null = null
    if (passed) {
      await database.query(`UPDATE enrollments SET status='COMPLETED',updated_at=now() WHERE id=$1::numeric AND student_id=$2::numeric AND status='APPROVED'`, [enrollmentId, user.id])
      const certificateRows = await database.query<QueryRow>(
        `INSERT INTO certificates(student_id,course_id,certificate_number,verification_code,issue_date,status,exam_attempt_id)
         VALUES($1::numeric,$2::numeric,'CPGH-' || to_char(current_date,'YYYY') || '-' || upper(substr(md5(random()::text || $3::text || clock_timestamp()::text),1,10)),
           'VC-' || upper(substr(md5(random()::text || $3::text || clock_timestamp()::text),1,12)),current_date,'VALID',$3::uuid)
         ON CONFLICT (student_id,course_id) DO NOTHING
         RETURNING id::text AS id,certificate_number,verification_code,issue_date,status`,
        [user.id, enrollment.course_id, attemptId],
      )
      certificate = certificateRows[0] ?? (await database.query<QueryRow>(
        `SELECT id::text AS id,certificate_number,verification_code,issue_date,status
           FROM certificates WHERE student_id=$1::numeric AND course_id=$2::numeric LIMIT 1`,
        [user.id, enrollment.course_id],
      ))[0] ?? null
    }
    return { status: 200, body: { data: { attempt_id: attemptId, attempt_number: activeAttempt.attempt_number, score: result.score, earned_points: result.earned, possible_points: result.possible, passed, pass_mark: Number(exam.pass_mark), certificate } } }
  }

  throw new ApiError(400, 'INVALID_OPERATION', 'This learning operation is not supported.')
}

export async function handleAdminPaymentsRoute(request: RequestLike, database: Database): Promise<Result> {
  const user = await authenticateBearer({ authorization: header(request, 'authorization') }, database)
  if (user.role !== 'ADMIN') throw new ApiError(403, 'FORBIDDEN', 'Administrator access is required.')
  const rows = await database.query<QueryRow>(
    `SELECT p.id::text AS id,p.enrollment_id::text AS enrollment_id,p.student_id::text AS student_id,
            p.course_id::text AS course_id,p.payment_method,p.amount::text AS amount,p.currency,p.status,
            p.provider_reference,p.checkout_reference,p.verified_at,p.created_at,
            COALESCE(NULLIF(h.name,''),trim(h.first_name || ' ' || h.last_name)) AS student_name,
            h.email AS student_email,c.title AS course_title
       FROM course_payments p
       JOIN health h ON h.id=p.student_id
       JOIN courses c ON c.id=p.course_id
      ORDER BY p.created_at DESC LIMIT 300`,
  )
  return { status: 200, body: { data: rows } }
}

function boundedText(value: unknown, label: string, max: number, required = false): string {
  if (typeof value !== 'string') throw new ApiError(422, 'VALIDATION_ERROR', `${label} is required.`)
  const text = value.trim()
  if ((required && !text) || text.length > max) throw new ApiError(422, 'VALIDATION_ERROR', `${label} is invalid.`)
  return text
}
function jsonArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value) || value.length > 100) throw new ApiError(422, 'VALIDATION_ERROR', `${label} must be a list.`)
  return value
}
export async function handleAdminLearningRoute(request: RequestLike, database: Database): Promise<Result> {
  const user = await authenticateBearer({ authorization: header(request, 'authorization') }, database)
  if (user.role !== 'ADMIN') throw new ApiError(403, 'FORBIDDEN', 'Administrator access is required.')
  const url = new URL(request.url ?? '/', 'https://carepath.invalid')
  if ((request.method ?? 'GET').toUpperCase() === 'GET') {
    const courseId = url.searchParams.get('course_id') ?? ''
    if (!isNumericRecordId(courseId)) throw new ApiError(422, 'INVALID_COURSE', 'Choose a valid course.')
    const [lessons, exams, templates] = await Promise.all([
      database.query<QueryRow>(`SELECT id::text AS id,course_id::text AS course_id,title,description,content_type,content,sort_order,is_published FROM course_lessons WHERE course_id=$1::numeric ORDER BY sort_order,created_at`, [courseId]),
      database.query<QueryRow>(`SELECT id::text AS id,course_id::text AS course_id,title,instructions,pass_mark,duration_minutes,max_attempts,is_published FROM course_exams WHERE course_id=$1::numeric ORDER BY created_at DESC`, [courseId]),
      database.query<QueryRow>(`SELECT id::text AS id,course_id::text AS course_id,name,version,template_config,is_active,updated_at FROM certificate_templates WHERE course_id=$1::numeric ORDER BY is_active DESC,updated_at DESC`, [courseId]),
    ])
    const examIds = exams.map(row => String(row.id))
    let questions: QueryRow[] = []
    if (examIds.length) questions = await database.query<QueryRow>(`SELECT id::text AS id,exam_id::text AS exam_id,question,question_type,options,correct_answers,points,sort_order FROM course_exam_questions WHERE exam_id=ANY($1::uuid[]) ORDER BY sort_order,created_at`, [examIds])
    return { status: 200, body: { data: { lessons, exams, questions, templates } } }
  }
  const body = requireJsonObject(request.body)
  const operation = boundedText(body.operation, 'Operation', 40, true)
  if (operation === 'save_lesson') {
    const courseId = typeof body.course_id === 'string' || typeof body.course_id === 'number' ? String(body.course_id) : ''
    if (!isNumericRecordId(courseId)) throw new ApiError(422, 'INVALID_COURSE', 'Choose a valid course.')
    const title = boundedText(body.title, 'Lesson title', 220, true)
    const description = boundedText(body.description ?? '', 'Lesson description', 4000)
    const content = boundedText(body.content ?? '', 'Lesson content', 500000)
    const contentType = boundedText(body.content_type ?? 'TEXT', 'Lesson type', 20, true).toUpperCase()
    if (!['TEXT','VIDEO','PDF','FILE','LINK'].includes(contentType)) throw new ApiError(422, 'VALIDATION_ERROR', 'Choose a supported lesson type.')
    const sortOrder = Number(body.sort_order ?? 0)
    if (!Number.isSafeInteger(sortOrder) || sortOrder < 0) throw new ApiError(422, 'VALIDATION_ERROR', 'Lesson order must be a non-negative integer.')
    const published = body.is_published === true
    const id = typeof body.id === 'string' ? body.id : ''
    if (id) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ApiError(422, 'INVALID_LESSON', 'Lesson identifier is invalid.')
      const rows = await database.query<QueryRow>(`UPDATE course_lessons SET title=$3,description=$4,content_type=$5,content=$6,sort_order=$7,is_published=$8,updated_at=now() WHERE id=$1::uuid AND course_id=$2::numeric RETURNING id::text AS id`, [id,courseId,title,description,contentType,content,sortOrder,published])
      if (!rows[0]) throw new ApiError(404, 'LESSON_NOT_FOUND', 'Lesson not found for this course.')
      return { status: 200, body: { data: rows[0] } }
    }
    const rows = await database.query<QueryRow>(`INSERT INTO course_lessons(course_id,title,description,content_type,content,sort_order,is_published) VALUES($1::numeric,$2,$3,$4,$5,$6,$7) RETURNING id::text AS id`, [courseId,title,description,contentType,content,sortOrder,published])
    return { status: 201, body: { data: rows[0] } }
  }
  if (operation === 'save_exam') {
    const courseId = typeof body.course_id === 'string' || typeof body.course_id === 'number' ? String(body.course_id) : ''
    if (!isNumericRecordId(courseId)) throw new ApiError(422, 'INVALID_COURSE', 'Choose a valid course.')
    const title = boundedText(body.title, 'Exam title', 220, true)
    const instructions = boundedText(body.instructions ?? '', 'Exam instructions', 4000)
    const passMark = Number(body.pass_mark ?? 70), duration = body.duration_minutes == null || body.duration_minutes === '' ? null : Number(body.duration_minutes), maxAttempts = Number(body.max_attempts ?? 1)
    if (!Number.isFinite(passMark) || passMark < 0 || passMark > 100 || (duration !== null && (!Number.isInteger(duration) || duration < 1 || duration > 600)) || !Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20) throw new ApiError(422, 'VALIDATION_ERROR', 'Exam pass mark, duration or attempts are invalid.')
    const published = body.is_published === true
    const id = typeof body.id === 'string' ? body.id : ''
    if (id) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ApiError(422, 'INVALID_EXAM', 'Exam identifier is invalid.')
      const rows = await database.query<QueryRow>(`UPDATE course_exams SET title=$3,instructions=$4,pass_mark=$5,duration_minutes=$6,max_attempts=$7,is_published=$8,updated_at=now() WHERE id=$1::uuid AND course_id=$2::numeric RETURNING id::text AS id`, [id,courseId,title,instructions,passMark,duration,maxAttempts,published])
      if (!rows[0]) throw new ApiError(404, 'EXAM_NOT_FOUND', 'Exam not found for this course.')
      return { status: 200, body: { data: rows[0] } }
    }
    const rows = await database.query<QueryRow>(`INSERT INTO course_exams(course_id,title,instructions,pass_mark,duration_minutes,max_attempts,is_published) VALUES($1::numeric,$2,$3,$4,$5,$6,$7) RETURNING id::text AS id`, [courseId,title,instructions,passMark,duration,maxAttempts,published])
    return { status: 201, body: { data: rows[0] } }
  }
  if (operation === 'save_question') {
    const examId = typeof body.exam_id === 'string' ? body.exam_id : ''
    if (!/^[0-9a-f-]{36}$/i.test(examId)) throw new ApiError(422, 'INVALID_EXAM', 'Choose a valid exam.')
    const question = boundedText(body.question, 'Question', 3000, true)
    const type = boundedText(body.question_type ?? 'SINGLE_CHOICE', 'Question type', 20, true).toUpperCase()
    if (!['SINGLE_CHOICE','MULTIPLE_CHOICE','TRUE_FALSE'].includes(type)) throw new ApiError(422, 'VALIDATION_ERROR', 'Question type is invalid.')
    const options = jsonArray(body.options, 'Options').map(value => boundedText(value, 'Option', 500, true))
    const correct = jsonArray(body.correct_answers, 'Correct answers').map(value => boundedText(value, 'Correct answer', 500, true))
    const points = Number(body.points ?? 1), sortOrder = Number(body.sort_order ?? 0)
    if (!options.length || !correct.length || correct.some(value => !options.includes(value)) || !Number.isFinite(points) || points <= 0 || points > 100 || !Number.isSafeInteger(sortOrder) || sortOrder < 0) throw new ApiError(422, 'VALIDATION_ERROR', 'Question options, correct answers, points or order are invalid.')
    const exam = await database.query<QueryRow>(`SELECT id FROM course_exams WHERE id=$1::uuid LIMIT 1`, [examId])
    if (!exam[0]) throw new ApiError(404, 'EXAM_NOT_FOUND', 'Exam not found.')
    const id = typeof body.id === 'string' ? body.id : ''
    if (id) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ApiError(422, 'INVALID_QUESTION', 'Question identifier is invalid.')
      const rows = await database.query<QueryRow>(`UPDATE course_exam_questions SET question=$3,question_type=$4,options=$5::jsonb,correct_answers=$6::jsonb,points=$7,sort_order=$8 WHERE id=$1::uuid AND exam_id=$2::uuid RETURNING id::text AS id`, [id,examId,question,type,JSON.stringify(options),JSON.stringify(correct),points,sortOrder])
      if (!rows[0]) throw new ApiError(404, 'QUESTION_NOT_FOUND', 'Question not found for this exam.')
      return { status: 200, body: { data: rows[0] } }
    }
    const rows = await database.query<QueryRow>(`INSERT INTO course_exam_questions(exam_id,question,question_type,options,correct_answers,points,sort_order) VALUES($1::uuid,$2,$3,$4::jsonb,$5::jsonb,$6,$7) RETURNING id::text AS id`, [examId,question,type,JSON.stringify(options),JSON.stringify(correct),points,sortOrder])
    return { status: 201, body: { data: rows[0] } }
  }
  if (operation === 'save_template') {
    const name = boundedText(body.name, 'Template name', 180, true)
    if (!body.template_config || typeof body.template_config !== 'object' || Array.isArray(body.template_config)) throw new ApiError(422, 'VALIDATION_ERROR', 'Template configuration must be an object.')
    const courseId = body.course_id == null || body.course_id === '' ? null : String(body.course_id)
    if (courseId !== null && !isNumericRecordId(courseId)) throw new ApiError(422, 'INVALID_COURSE', 'Template course is invalid.')
    const configText = JSON.stringify({ ...body.template_config, showQr: true })
    if (configText.length > 20000) throw new ApiError(422, 'VALIDATION_ERROR', 'Template configuration is too large.')
    const id = typeof body.id === 'string' ? body.id : ''
    const active = body.is_active === true
    if (active) await database.query(`UPDATE certificate_templates SET is_active=false,updated_at=now() WHERE course_id IS NOT DISTINCT FROM $1::numeric`, [courseId])
    if (id) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ApiError(422, 'INVALID_TEMPLATE', 'Template identifier is invalid.')
      const rows = await database.query<QueryRow>(`UPDATE certificate_templates SET name=$2,template_config=$3::jsonb,is_active=$4,updated_at=now() WHERE id=$1::uuid AND (course_id IS NOT DISTINCT FROM $5::numeric) RETURNING id::text AS id`, [id,name,configText,active,courseId])
      if (!rows[0]) throw new ApiError(404, 'TEMPLATE_NOT_FOUND', 'Certificate template not found.')
      return { status: 200, body: { data: rows[0] } }
    }
    const rows = await database.query<QueryRow>(`INSERT INTO certificate_templates(course_id,name,template_config,is_active,created_by) VALUES($1::numeric,$2,$3::jsonb,$4,$5::numeric) RETURNING id::text AS id`, [courseId,name,configText,active,user.id])
    return { status: 201, body: { data: rows[0] } }
  }
  throw new ApiError(400, 'INVALID_OPERATION', 'This admin learning operation is not supported.')
}

export async function handleCertificateTemplateRoute(request: RequestLike, database: Database): Promise<Result> {
  const user = await authenticateBearer({ authorization: header(request, 'authorization') }, database)
  if (user.role !== 'STUDENT') throw new ApiError(403, 'FORBIDDEN', 'Only students can view their certificate template.')
  const url = new URL(request.url ?? '/', 'https://carepath.invalid')
  const certificateId = url.searchParams.get('certificate_id') ?? ''
  if (!isNumericRecordId(certificateId)) throw new ApiError(422, 'INVALID_CERTIFICATE', 'A valid certificate is required.')
  const certificate = await database.query<QueryRow & { course_id: string }>(
    `SELECT course_id::text AS course_id FROM certificates WHERE id=$1::numeric AND student_id=$2::numeric LIMIT 1`,
    [certificateId, user.id],
  )
  if (!certificate[0]) throw new ApiError(404, 'CERTIFICATE_NOT_FOUND', 'This certificate is unavailable.')
  const templates = await database.query<QueryRow>(
    `SELECT template_config FROM certificate_templates
      WHERE is_active=true AND (course_id=$1::numeric OR course_id IS NULL)
      ORDER BY (course_id IS NOT NULL) DESC,updated_at DESC LIMIT 1`,
    [certificate[0].course_id],
  )
  return { status: 200, body: { data: templates[0]?.template_config ?? {} } }
}
