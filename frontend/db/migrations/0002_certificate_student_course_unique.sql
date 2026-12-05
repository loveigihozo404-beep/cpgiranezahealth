-- Ensure a student can receive only one certificate for each course.
-- The matching unique index is also applied to the live Production database.
CREATE UNIQUE INDEX IF NOT EXISTS certificates_student_course_unique
  ON public.certificates (student_id, course_id);
