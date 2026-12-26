# CarePath course payment, learning, exams and automatic certificates

## Scope
This work is limited to the user-approved flow:
1. Student chooses a published course and sees its price.
2. Student requests payment and receives a provider-generated checkout/reference.
3. Course access is granted only after a server-verified successful payment.
4. Student studies published lessons and tracks progress.
5. Student takes the course exam. The server grades it; only a passing result qualifies.
6. A certificate is generated immediately from the active Admin-managed template and is verifiable.

## Safety gates
- Work only on `feature/carepath-learning-payments-certificates`; never merge to `main` or deploy to Production without explicit user approval.
- Do not apply migrations until Preview is proven to use a database isolated from Production. The existing Preview database connection was not yet proven isolated.
- No live payment credentials or live transactions during Preview. Use provider sandbox/test mode only.
- Never trust a browser redirect, screenshot, or client-supplied "paid" flag. Verify provider signatures and query transaction status server-to-server.
- Enforce ownership and successful payment on every lesson/material endpoint, not only in the UI.
- Keep provider secrets server-side. Use idempotency keys and unique provider references.
- Do not claim 0% fees until BK/provider confirms all merchant, settlement, integration and monthly charges in writing.
- Certificate eligibility is determined server-side from a submitted passing exam attempt. Existing manual enrollment completion must not issue a certificate.
- Snapshot the selected certificate template/version into each issued certificate so later template edits do not alter already-issued certificates.

## Data foundation
Migration `0003_learning_payments_exams_templates.sql` is a draft only. It defines payments, lessons, lesson progress, exams, questions, attempts and Admin certificate templates, and associates a certificate with its qualifying exam attempt. It has NOT been applied to any database.

## Implementation order
A. Verify and provision an isolated Preview database and its branch-scoped credentials.
B. Add server-side payment intent, provider callback/webhook signature verification, status reconciliation and student/admin payment views. Provider adapter remains sandbox-only until BK onboarding is complete.
C. Close the existing course-material authorization gap: require a matching enrollment with a SUCCESS payment before returning paid course content. Public preview content remains explicitly configured.
D. Add Admin lesson and exam authoring; student lesson/progress and exam-taking UI.
E. Add server grading, pass/retake rules, and one-time certificate issuance.
F. Add Admin certificate template editor (layout, logo, colors, labels, wording, signatory text, optional expiry) and PDF/QR rendering. Freeze template version on issuance.

## Outstanding decisions
- Provider and fee model: no live provider selected. BK/eKash/UrubutoPay onboarding and written fee schedule are pending.
- Currency and international payments: default course currency is RWF for the first Preview flow; confirm supported currencies before live.
- Exam pass mark, allowed attempts, and lesson completion requirements should be Admin-configurable per course.
- Certificate fields and wording are Admin-configurable; preserve the existing certificate verification endpoint and identifiers.

## Verification checklist
- Unpaid student cannot retrieve lesson files or course materials.
- Pending/failed/expired/refunded payment never grants access.
- Duplicate webhook/redirect cannot double-grant access or duplicate payment.
- Verified payment unlocks only the matching student/course enrollment.
- Student A cannot read Student B's payments, lessons progress, or attempts.
- Exam answers and correct options never appear in student-facing payloads.
- Only server-graded passing attempts can issue a certificate; one certificate per qualifying course.
- Admin template edit creates a new version; existing certificates remain unchanged.
- All tests run against isolated Preview data only.
