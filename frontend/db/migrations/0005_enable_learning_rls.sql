-- Enable RLS on CarePath learning/payment tables in the isolated Preview database.
-- Server-side API uses the privileged database role and performs explicit student/admin
-- authorization. No direct anon/authenticated policies are granted for these tables.
BEGIN;
ALTER TABLE public.course_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_lessons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_lesson_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_exams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_exam_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_exam_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.certificate_templates ENABLE ROW LEVEL SECURITY;
COMMIT;
