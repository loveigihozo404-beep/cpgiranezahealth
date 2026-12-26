-- CarePath learning, payment, examination and certificate-template foundation.
-- DRAFT FOR REVIEW ONLY. Never run against Production.
-- Apply only after a separately isolated Preview database is provisioned and verified.
-- This migration intentionally does not seed or modify existing student/course data.

BEGIN;

CREATE TABLE IF NOT EXISTS public.course_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  enrollment_id NUMERIC(20,0) NOT NULL REFERENCES public.enrollments(id) ON DELETE RESTRICT,
  student_id NUMERIC(20,0) NOT NULL REFERENCES public.health(id) ON DELETE RESTRICT,
  course_id NUMERIC(20,0) NOT NULL REFERENCES public.courses(id) ON DELETE RESTRICT,
  provider VARCHAR(40) NOT NULL,
  payment_method VARCHAR(40) NOT NULL,
  amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  currency VARCHAR(3) NOT NULL DEFAULT 'RWF',
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING','PROCESSING','SUCCESS','FAILED','CANCELLED','REFUNDED','EXPIRED')),
  idempotency_key VARCHAR(128) NOT NULL UNIQUE,
  provider_reference VARCHAR(180) NULL,
  checkout_reference VARCHAR(180) NULL,
  provider_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  verified_at TIMESTAMPTZ NULL,
  expires_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT course_payments_provider_reference_unique UNIQUE (provider, provider_reference)
);
CREATE INDEX IF NOT EXISTS course_payments_student_created_idx
  ON public.course_payments(student_id, created_at DESC);
CREATE INDEX IF NOT EXISTS course_payments_enrollment_status_idx
  ON public.course_payments(enrollment_id, status);

CREATE TABLE IF NOT EXISTS public.course_lessons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id NUMERIC(20,0) NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  title VARCHAR(220) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  content_type VARCHAR(20) NOT NULL DEFAULT 'TEXT'
    CHECK (content_type IN ('TEXT','VIDEO','PDF','FILE','LINK')),
  content TEXT NOT NULL DEFAULT '',
  private_file_path VARCHAR(255) NULL,
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  is_published BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS course_lessons_course_order_idx
  ON public.course_lessons(course_id, sort_order, created_at);

CREATE TABLE IF NOT EXISTS public.course_lesson_progress (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lesson_id UUID NOT NULL REFERENCES public.course_lessons(id) ON DELETE CASCADE,
  enrollment_id NUMERIC(20,0) NOT NULL REFERENCES public.enrollments(id) ON DELETE CASCADE,
  student_id NUMERIC(20,0) NOT NULL REFERENCES public.health(id) ON DELETE CASCADE,
  completed_at TIMESTAMPTZ NULL,
  last_position_seconds INTEGER NOT NULL DEFAULT 0 CHECK (last_position_seconds >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT course_lesson_progress_unique UNIQUE (lesson_id, enrollment_id)
);

CREATE TABLE IF NOT EXISTS public.course_exams (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id NUMERIC(20,0) NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  title VARCHAR(220) NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  pass_mark NUMERIC(5,2) NOT NULL DEFAULT 70 CHECK (pass_mark BETWEEN 0 AND 100),
  duration_minutes INTEGER NULL CHECK (duration_minutes IS NULL OR duration_minutes BETWEEN 1 AND 600),
  max_attempts INTEGER NOT NULL DEFAULT 1 CHECK (max_attempts BETWEEN 1 AND 20),
  is_published BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS public.course_exam_questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID NOT NULL REFERENCES public.course_exams(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  question_type VARCHAR(20) NOT NULL DEFAULT 'SINGLE_CHOICE'
    CHECK (question_type IN ('SINGLE_CHOICE','MULTIPLE_CHOICE','TRUE_FALSE')),
  options JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(options) = 'array'),
  correct_answers JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(correct_answers) = 'array'),
  points NUMERIC(7,2) NOT NULL DEFAULT 1 CHECK (points > 0),
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS course_exam_questions_exam_order_idx
  ON public.course_exam_questions(exam_id, sort_order);

CREATE TABLE IF NOT EXISTS public.course_exam_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID NOT NULL REFERENCES public.course_exams(id) ON DELETE RESTRICT,
  enrollment_id NUMERIC(20,0) NOT NULL REFERENCES public.enrollments(id) ON DELETE RESTRICT,
  student_id NUMERIC(20,0) NOT NULL REFERENCES public.health(id) ON DELETE RESTRICT,
  attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
  answers JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(answers) = 'object'),
  score NUMERIC(7,2) NULL CHECK (score IS NULL OR score BETWEEN 0 AND 100),
  passed BOOLEAN NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  submitted_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT course_exam_attempt_number_unique UNIQUE (exam_id, enrollment_id, attempt_number)
);
CREATE INDEX IF NOT EXISTS course_exam_attempts_student_idx
  ON public.course_exam_attempts(student_id, exam_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.certificate_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id NUMERIC(20,0) NULL REFERENCES public.courses(id) ON DELETE RESTRICT,
  name VARCHAR(180) NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  template_config JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(template_config) = 'object'),
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  created_by NUMERIC(20,0) NULL REFERENCES public.health(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT certificate_templates_course_version_unique UNIQUE (course_id, version)
);
CREATE INDEX IF NOT EXISTS certificate_templates_active_idx
  ON public.certificate_templates(course_id, is_active);

ALTER TABLE public.certificates
  ADD COLUMN IF NOT EXISTS exam_attempt_id UUID NULL
  REFERENCES public.course_exam_attempts(id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX IF NOT EXISTS certificates_exam_attempt_unique
  ON public.certificates(exam_attempt_id)
  WHERE exam_attempt_id IS NOT NULL;

COMMIT;
