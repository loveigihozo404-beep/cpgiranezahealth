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
    const submitted = Array.isArray(answers[question.id]) ? answers[question.id] : [answers[question.id]]
    const expected = canonicalAnswers(question.correct_answers)
    const actual = submitted.map(item => String(item ?? '').trim().toLocaleLowerCase()).filter(Boolean).sort()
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
    if (!/^\\d{1,20}$/.test(enrollmentId)) throw new ApiError(422, 'INVALID_ENROLLMENT', 'A valid enrollment is required.')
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
          `SELECT id::text AS id,attempt_number,score,passed,submitted_at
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
  if (!/^\\d{1,20}$/.test(enrollmentId)) throw new ApiError(422, 'INVALID_ENROLLMENT', 'A valid enrollment is required.')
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
    const examRows = await database.query<QueryRow & { title: string; pass_mark: string; max_attempts: number }>(
      `SELECT id::text AS id,title,pass_mark::text AS pass_mark,max_attempts
         FROM course_exams WHERE id=$1::uuid AND course_id=$2::numeric AND is_published=true LIMIT 1`,
      [examId, enrollment.course_id],
    )
    const exam = examRows[0]
    if (!exam) throw new ApiError(404, 'EXAM_NOT_FOUND', 'This exam is unavailable.')
    const attempts = await database.query<QueryRow & { attempt_number: number }>(
      `SELECT attempt_number FROM course_exam_attempts WHERE exam_id=$1::uuid AND enrollment_id=$2::numeric AND student_id=$3::numeric ORDER BY attempt_number DESC LIMIT 1`,
      [examId, enrollmentId, user.id],
    )
    const attemptNumber = Number(attempts[0]?.attempt_number ?? 0) + 1
    if (attemptNumber > Number(exam.max_attempts)) throw new ApiError(409, 'MAX_ATTEMPTS_REACHED', 'You have used all available exam attempts.')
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
    const inserted = await database.query<QueryRow & { id: string }>(
      `INSERT INTO course_exam_attempts(exam_id,enrollment_id,student_id,attempt_number,answers,score,passed,submitted_at)
       VALUES($1::uuid,$2::numeric,$3::numeric,$4,$5::jsonb,$6,$7,now())
       RETURNING id::text AS id`,
      [examId, enrollmentId, user.id, attemptNumber, JSON.stringify(answerMap), result.score, passed],
    )
    const attemptId = String(inserted[0]?.id ?? '')
    if (!attemptId) throw new ApiError(503, 'EXAM_SUBMISSION_FAILED', 'Your exam result could not be saved.')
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
      certificate = certificateRows[0] ?? null
    }
    return { status: 200, body: { data: { attempt_id: attemptId, attempt_number: attemptNumber, score: result.score, earned_points: result.earned, possible_points: result.possible, passed, pass_mark: Number(exam.pass_mark), certificate } } }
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
