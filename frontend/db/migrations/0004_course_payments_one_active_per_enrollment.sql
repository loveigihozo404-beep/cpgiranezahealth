-- Allow only one in-flight GetPaid payment per enrollment.
-- Failed attempts can be retried; successful payments remain unique per enrollment.
BEGIN;
CREATE UNIQUE INDEX IF NOT EXISTS course_payments_one_active_per_enrollment_idx
  ON public.course_payments(enrollment_id)
  WHERE status IN ('PENDING','PROCESSING');
COMMIT;
