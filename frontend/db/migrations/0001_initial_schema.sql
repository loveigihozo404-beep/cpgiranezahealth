-- CP Giraneza Health PostgreSQL schema foundation.
-- Derived from the previously captured LOCAL MariaDB information_schema
-- snapshot and checked-in backend/migrations/*.sql. This file contains no data.
-- Do not apply to production until the recorded review items in
-- PHASE1_DATABASE_REPORT.md have been resolved and source data is backed up.
--
-- Unsigned BIGINT fields use NUMERIC(20,0) with MySQL's unsigned range check.
-- Auto-generated IDs additionally have a signed BIGINT ceiling matching their
-- PostgreSQL BIGINT sequences. Imported values above that ceiling must be
-- rejected until a different allocator is approved.

BEGIN;

CREATE SEQUENCE "admissions_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "admission_applications_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "api_email_outbox_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "api_email_tokens_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "api_login_attempts_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "api_sessions_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "audit_logs_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "careers_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "certificates_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "contact_messages_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "courses_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "course_categories_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "course_schedules_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "documents_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "email_verifications_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "enrollments_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "gallery_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "health_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "homecare_requests_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "homecare_services_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "job_applications_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "news_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "notifications_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "partnership_requests_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "private_files_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "site_settings_id_seq" AS BIGINT START WITH 1 NO CYCLE;
CREATE SEQUENCE "student_profiles_id_seq" AS BIGINT START WITH 1 NO CYCLE;

CREATE TABLE "schema_migrations" (
  "version" VARCHAR(160) NOT NULL,
  "applied_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "schema_migrations_pkey" PRIMARY KEY ("version")
);

CREATE TABLE "course_categories" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.course_categories_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "name" VARCHAR(150) NOT NULL,
  "slug" VARCHAR(150) NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "course_categories_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "careers" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.careers_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "slug" VARCHAR(220) NOT NULL,
  "job_title" VARCHAR(200) NOT NULL,
  "department" VARCHAR(150) NOT NULL,
  "location" VARCHAR(150) NOT NULL,
  "employment_type" VARCHAR(80) NOT NULL,
  "description" TEXT NOT NULL,
  "requirements" JSONB NOT NULL,
  "deadline" DATE NULL,
  "is_published" SMALLINT NOT NULL DEFAULT 0 CHECK ("is_published" BETWEEN -128 AND 127),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "careers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "careers_requirements_json_check" CHECK (jsonb_typeof("requirements") IS NOT NULL)
);

CREATE TABLE "health" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.health_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "first_name" VARCHAR(100) NOT NULL,
  "last_name" VARCHAR(100) NOT NULL,
  "email" VARCHAR(255) NOT NULL,
  "phone" VARCHAR(32) NULL,
  "password_hash" VARCHAR(255) NOT NULL,
  "role" VARCHAR(20) NOT NULL DEFAULT 'student',
  "email_verified" SMALLINT NOT NULL DEFAULT 0 CHECK ("email_verified" BETWEEN -128 AND 127),
  "name" VARCHAR(160) NOT NULL,
  "status" VARCHAR(20) NOT NULL DEFAULT 'pending',
  "notes" TEXT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_login_at" TIMESTAMPTZ NULL,
  "is_archived" SMALLINT NOT NULL DEFAULT 0 CHECK ("is_archived" BETWEEN -128 AND 127),
  CONSTRAINT "health_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "student_profiles" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.student_profiles_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "user_id" NUMERIC(20,0) NOT NULL CHECK ("user_id" BETWEEN 0 AND 18446744073709551615),
  "date_of_birth" DATE NULL,
  "age" INTEGER NULL,
  "gender" VARCHAR(10) NULL CHECK ("gender" IS NULL OR "gender" IN ('FEMALE','MALE','OTHER')),
  "programme" VARCHAR(180) NULL,
  "location" VARCHAR(180) NULL,
  "district" VARCHAR(180) NULL,
  "province" VARCHAR(180) NULL,
  "student_number" VARCHAR(120) NULL,
  "profile_image" VARCHAR(255) NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "languages" VARCHAR(180) NULL,
  "identification_number" VARCHAR(120) NULL,
  "country" VARCHAR(120) NULL,
  CONSTRAINT "student_profiles_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "courses" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.courses_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "category_id" NUMERIC(20,0) NULL CHECK ("category_id" IS NULL OR "category_id" BETWEEN 0 AND 18446744073709551615),
  "title" VARCHAR(200) NOT NULL,
  "slug" VARCHAR(200) NOT NULL,
  "description" TEXT NOT NULL,
  "objectives" JSONB NOT NULL,
  "requirements" JSONB NOT NULL,
  "duration" VARCHAR(80) NOT NULL,
  "price" NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  "image_url" VARCHAR(255) NULL,
  "is_published" SMALLINT NOT NULL DEFAULT 0 CHECK ("is_published" BETWEEN -128 AND 127),
  "is_featured" SMALLINT NOT NULL DEFAULT 0 CHECK ("is_featured" BETWEEN -128 AND 127),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "cover_path" VARCHAR(255) NULL,
  "material_path" VARCHAR(255) NULL,
  "material_name" VARCHAR(200) NULL,
  "material_type" VARCHAR(100) NULL,
  "material_size" NUMERIC(20,0) NULL CHECK ("material_size" IS NULL OR "material_size" BETWEEN 0 AND 18446744073709551615),
  "is_material_public" SMALLINT NOT NULL DEFAULT 0 CHECK ("is_material_public" BETWEEN -128 AND 127),
  CONSTRAINT "courses_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "courses_objectives_json_check" CHECK (jsonb_typeof("objectives") IS NOT NULL),
  CONSTRAINT "courses_requirements_json_check" CHECK (jsonb_typeof("requirements") IS NOT NULL)
);

CREATE TABLE "course_schedules" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.course_schedules_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "course_id" NUMERIC(20,0) NOT NULL CHECK ("course_id" BETWEEN 0 AND 18446744073709551615),
  "starts_at" TIMESTAMP WITHOUT TIME ZONE NOT NULL,
  "ends_at" TIMESTAMP WITHOUT TIME ZONE NOT NULL,
  "location" VARCHAR(180) NOT NULL,
  "trainer" VARCHAR(180) NULL,
  "max_seats" INTEGER NOT NULL,
  "available_seats" INTEGER NOT NULL DEFAULT 0,
  "status" VARCHAR(50) NOT NULL DEFAULT 'OPEN',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "course_schedules_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "admissions" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.admissions_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "user_id" NUMERIC(20,0) NOT NULL CHECK ("user_id" BETWEEN 0 AND 18446744073709551615),
  "programme" VARCHAR(180) NOT NULL,
  "application_status" VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK ("application_status" IN ('pending','approved','rejected')),
  "application_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reviewed_by" NUMERIC(20,0) NULL CHECK ("reviewed_by" IS NULL OR "reviewed_by" BETWEEN 0 AND 18446744073709551615),
  "reviewed_at" TIMESTAMPTZ NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "admissions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "admission_applications" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.admission_applications_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "reference" VARCHAR(80) NOT NULL,
  "user_id" NUMERIC(20,0) NULL CHECK ("user_id" IS NULL OR "user_id" BETWEEN 0 AND 18446744073709551615),
  "full_name" VARCHAR(180) NOT NULL,
  "email" VARCHAR(255) NOT NULL,
  "phone" VARCHAR(32) NOT NULL,
  "date_of_birth" DATE NULL,
  "sex" VARCHAR(20) NULL,
  "nationality" VARCHAR(120) NULL,
  "residence" VARCHAR(180) NULL,
  "address" TEXT NULL,
  "education_level" VARCHAR(120) NULL,
  "institution" VARCHAR(180) NULL,
  "graduation_year" VARCHAR(10) NULL,
  "languages" VARCHAR(180) NULL,
  "personal_statement" TEXT NULL,
  "first_choice_id" NUMERIC(20,0) NULL CHECK ("first_choice_id" IS NULL OR "first_choice_id" BETWEEN 0 AND 18446744073709551615),
  "first_choice_title" VARCHAR(200) NULL,
  "second_choice_id" NUMERIC(20,0) NULL CHECK ("second_choice_id" IS NULL OR "second_choice_id" BETWEEN 0 AND 18446744073709551615),
  "second_choice_title" VARCHAR(200) NULL,
  "documents" JSONB NOT NULL,
  "status" VARCHAR(32) NOT NULL DEFAULT 'SUBMITTED' CHECK ("status" IN ('DRAFT','SUBMITTED','UNDER_REVIEW','ADDITIONAL_INFO_REQUIRED','ACCEPTED','REJECTED')),
  "status_note" TEXT NULL,
  "submitted_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "admission_applications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "admission_applications_documents_json_check" CHECK (jsonb_typeof("documents") IS NOT NULL)
);

CREATE TABLE "api_action_limits" (
  "identity_hash" CHAR(64) NOT NULL,
  "window_start" TIMESTAMP WITHOUT TIME ZONE NOT NULL,
  "attempts" BIGINT NOT NULL CHECK ("attempts" BETWEEN 0 AND 4294967295),
  CONSTRAINT "api_action_limits_pkey" PRIMARY KEY ("identity_hash")
);

CREATE TABLE "api_email_outbox" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.api_email_outbox_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "user_id" NUMERIC(20,0) NOT NULL CHECK ("user_id" BETWEEN 0 AND 18446744073709551615),
  "purpose" VARCHAR(16) NOT NULL,
  "token_hash" VARCHAR(255) NOT NULL,
  "code_ciphertext" BYTEA NOT NULL CHECK (octet_length("code_ciphertext") <= 64),
  "code_nonce" BYTEA NOT NULL CHECK (octet_length("code_nonce") = 12),
  "code_tag" BYTEA NOT NULL CHECK (octet_length("code_tag") = 16),
  "status" VARCHAR(16) NOT NULL DEFAULT 'queued' CHECK ("status" IN ('queued','processing','sent','failed','cancelled')),
  "attempts" SMALLINT NOT NULL DEFAULT 0 CHECK ("attempts" BETWEEN 0 AND 255),
  "max_attempts" SMALLINT NOT NULL DEFAULT 5 CHECK ("max_attempts" BETWEEN 0 AND 255),
  "available_at" TIMESTAMP WITHOUT TIME ZONE NOT NULL,
  "locked_until" TIMESTAMP WITHOUT TIME ZONE NULL,
  "lease_token" CHAR(32) NULL,
  "last_error_code" VARCHAR(40) NULL,
  "sent_at" TIMESTAMP WITHOUT TIME ZONE NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "api_email_outbox_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "api_email_requests" (
  "idempotency_key" CHAR(64) NOT NULL,
  "outbox_id" NUMERIC(20,0) NOT NULL CHECK ("outbox_id" BETWEEN 0 AND 18446744073709551615),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "api_email_requests_pkey" PRIMARY KEY ("idempotency_key")
);

CREATE TABLE "api_email_tokens" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.api_email_tokens_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "user_id" NUMERIC(20,0) NOT NULL CHECK ("user_id" BETWEEN 0 AND 18446744073709551615),
  "purpose" VARCHAR(16) NOT NULL,
  "token_hash" VARCHAR(255) NOT NULL,
  "expires_at" TIMESTAMP WITHOUT TIME ZONE NOT NULL,
  "attempts" BIGINT NOT NULL DEFAULT 0 CHECK ("attempts" BETWEEN 0 AND 4294967295),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "api_email_tokens_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "api_google_accounts" (
  "google_sub" VARCHAR(255) NOT NULL,
  "user_id" NUMERIC(20,0) NOT NULL CHECK ("user_id" BETWEEN 0 AND 18446744073709551615),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "api_google_accounts_pkey" PRIMARY KEY ("google_sub")
);

CREATE TABLE "api_login_attempts" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.api_login_attempts_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "identity_hash" CHAR(64) NOT NULL,
  "attempted_at" TIMESTAMP WITHOUT TIME ZONE NOT NULL,
  CONSTRAINT "api_login_attempts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "api_registration_claims" (
  "email_hash" CHAR(64) NOT NULL,
  "user_id" NUMERIC(20,0) NOT NULL CHECK ("user_id" BETWEEN 0 AND 18446744073709551615),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "api_registration_claims_pkey" PRIMARY KEY ("email_hash")
);

CREATE TABLE "api_sessions" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.api_sessions_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "user_id" NUMERIC(20,0) NOT NULL CHECK ("user_id" BETWEEN 0 AND 18446744073709551615),
  "token_hash" CHAR(64) NOT NULL,
  "expires_at" TIMESTAMP WITHOUT TIME ZONE NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "api_sessions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "audit_logs" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.audit_logs_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "user_id" NUMERIC(20,0) NULL CHECK ("user_id" IS NULL OR "user_id" BETWEEN 0 AND 18446744073709551615),
  "action" VARCHAR(120) NOT NULL,
  "target_type" VARCHAR(120) NOT NULL,
  "target_id" NUMERIC(20,0) NULL CHECK ("target_id" IS NULL OR "target_id" BETWEEN 0 AND 18446744073709551615),
  "description" TEXT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "certificates" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.certificates_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "student_id" NUMERIC(20,0) NOT NULL CHECK ("student_id" BETWEEN 0 AND 18446744073709551615),
  "course_id" NUMERIC(20,0) NOT NULL CHECK ("course_id" BETWEEN 0 AND 18446744073709551615),
  "certificate_number" VARCHAR(120) NOT NULL,
  "verification_code" VARCHAR(120) NOT NULL,
  "issue_date" DATE NOT NULL,
  "status" VARCHAR(40) NOT NULL DEFAULT 'VALID',
  "file_path" VARCHAR(255) NULL,
  "file_name" VARCHAR(255) NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "file_type" VARCHAR(100) NULL,
  "file_size" NUMERIC(20,0) NULL CHECK ("file_size" IS NULL OR "file_size" BETWEEN 0 AND 18446744073709551615),
  CONSTRAINT "certificates_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "contact_messages" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.contact_messages_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "name" VARCHAR(180) NOT NULL,
  "email" VARCHAR(255) NOT NULL,
  "phone" VARCHAR(32) NULL,
  "subject" VARCHAR(180) NOT NULL,
  "message" TEXT NOT NULL,
  "status" VARCHAR(50) NOT NULL DEFAULT 'NEW',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "contact_messages_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "documents" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.documents_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "user_id" NUMERIC(20,0) NOT NULL CHECK ("user_id" BETWEEN 0 AND 18446744073709551615),
  "admission_id" NUMERIC(20,0) NULL CHECK ("admission_id" IS NULL OR "admission_id" BETWEEN 0 AND 18446744073709551615),
  "document_type" VARCHAR(120) NOT NULL,
  "file_name" VARCHAR(255) NOT NULL,
  "file_path" VARCHAR(255) NOT NULL,
  "status" VARCHAR(50) NOT NULL DEFAULT 'uploaded',
  "uploaded_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "documents_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "email_verifications" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.email_verifications_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "user_id" NUMERIC(20,0) NOT NULL CHECK ("user_id" BETWEEN 0 AND 18446744073709551615),
  "code_hash" VARCHAR(255) NOT NULL,
  "expires_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "attempts" SMALLINT NOT NULL DEFAULT 0 CHECK ("attempts" BETWEEN 0 AND 255),
  "verified_at" TIMESTAMPTZ NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "email_verifications_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "enrollments" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.enrollments_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "student_id" NUMERIC(20,0) NOT NULL CHECK ("student_id" BETWEEN 0 AND 18446744073709551615),
  "course_id" NUMERIC(20,0) NOT NULL CHECK ("course_id" BETWEEN 0 AND 18446744073709551615),
  "schedule_id" NUMERIC(20,0) NULL CHECK ("schedule_id" IS NULL OR "schedule_id" BETWEEN 0 AND 18446744073709551615),
  "status" VARCHAR(16) NOT NULL DEFAULT 'PENDING' CHECK ("status" IN ('PENDING','APPROVED','REJECTED','WAITLISTED','COMPLETED','CANCELLED')),
  "application_note" TEXT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "enrollments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "gallery" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.gallery_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "category" VARCHAR(120) NOT NULL,
  "caption" VARCHAR(255) NULL,
  "image_url" VARCHAR(255) NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "image_path" VARCHAR(255) NULL,
  CONSTRAINT "gallery_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "homecare_requests" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.homecare_requests_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "name" VARCHAR(180) NOT NULL,
  "phone" VARCHAR(32) NOT NULL,
  "email" VARCHAR(255) NULL,
  "service_id" NUMERIC(20,0) NULL CHECK ("service_id" IS NULL OR "service_id" BETWEEN 0 AND 18446744073709551615),
  "preferred_date" DATE NULL,
  "location" VARCHAR(180) NOT NULL,
  "message" TEXT NULL,
  "status" VARCHAR(60) NOT NULL DEFAULT 'NEW',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "attachment_path" VARCHAR(255) NULL,
  "attachment_name" VARCHAR(200) NULL,
  CONSTRAINT "homecare_requests_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "homecare_services" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.homecare_services_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "name" VARCHAR(180) NOT NULL,
  "description" TEXT NOT NULL,
  "is_active" SMALLINT NOT NULL DEFAULT 1 CHECK ("is_active" BETWEEN -128 AND 127),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "homecare_services_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "job_applications" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.job_applications_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "career_id" NUMERIC(20,0) NULL CHECK ("career_id" IS NULL OR "career_id" BETWEEN 0 AND 18446744073709551615),
  "full_name" VARCHAR(180) NOT NULL,
  "email" VARCHAR(255) NOT NULL,
  "phone" VARCHAR(32) NULL,
  "cover_message" TEXT NOT NULL,
  "resume_url" VARCHAR(255) NULL,
  "status" VARCHAR(60) NOT NULL DEFAULT 'NEW',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resume_path" VARCHAR(255) NULL,
  "resume_name" VARCHAR(200) NULL,
  "resume_type" VARCHAR(100) NULL,
  "resume_size" NUMERIC(20,0) NULL CHECK ("resume_size" IS NULL OR "resume_size" BETWEEN 0 AND 18446744073709551615),
  CONSTRAINT "job_applications_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "news" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.news_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "title" VARCHAR(220) NOT NULL,
  "slug" VARCHAR(220) NOT NULL,
  "category" VARCHAR(120) NOT NULL,
  "excerpt" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "image_url" VARCHAR(255) NULL,
  "author_id" NUMERIC(20,0) NULL CHECK ("author_id" IS NULL OR "author_id" BETWEEN 0 AND 18446744073709551615),
  "published_at" TIMESTAMPTZ NULL,
  "is_published" SMALLINT NOT NULL DEFAULT 0 CHECK ("is_published" BETWEEN -128 AND 127),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "news_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "notifications" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.notifications_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "user_id" NUMERIC(20,0) NOT NULL CHECK ("user_id" BETWEEN 0 AND 18446744073709551615),
  "title" VARCHAR(220) NOT NULL,
  "message" TEXT NOT NULL,
  "type" VARCHAR(80) NOT NULL DEFAULT 'SYSTEM',
  "read_at" TIMESTAMPTZ NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "partnership_requests" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.partnership_requests_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "organization_name" VARCHAR(200) NOT NULL,
  "contact_person" VARCHAR(180) NOT NULL,
  "email" VARCHAR(255) NOT NULL,
  "phone" VARCHAR(32) NULL,
  "partnership_type" VARCHAR(120) NOT NULL,
  "message" TEXT NOT NULL,
  "status" VARCHAR(50) NOT NULL DEFAULT 'NEW',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "partnership_requests_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "password_resets" (
  "email" VARCHAR(255) NOT NULL,
  "code_hash" VARCHAR(255) NOT NULL,
  "expires_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "attempts" SMALLINT NOT NULL DEFAULT 0 CHECK ("attempts" BETWEEN 0 AND 255),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "password_resets_pkey" PRIMARY KEY ("email")
);

CREATE TABLE "private_files" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.private_files_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "bucket" VARCHAR(40) NOT NULL,
  "path" VARCHAR(240) NOT NULL,
  "disk_name" CHAR(64) NOT NULL,
  "owner_id" NUMERIC(20,0) NULL CHECK ("owner_id" IS NULL OR "owner_id" BETWEEN 0 AND 18446744073709551615),
  "guest_hash" CHAR(64) NULL,
  "original_name" VARCHAR(200) NOT NULL,
  "mime" VARCHAR(100) NOT NULL,
  "size" NUMERIC(20,0) NOT NULL CHECK ("size" BETWEEN 0 AND 18446744073709551615),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "private_files_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "site_settings" (
  "id" NUMERIC(20,0) NOT NULL DEFAULT nextval('public.site_settings_id_seq'::regclass) CHECK ("id" BETWEEN 0 AND 18446744073709551615),
  "key" VARCHAR(150) NOT NULL,
  "value" JSONB NOT NULL,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "site_settings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "site_settings_value_json_check" CHECK (jsonb_typeof("value") IS NOT NULL)
);

-- MariaDB 10.4.32 local read-only INFORMATION_SCHEMA/SHOW CREATE audit.
-- Nullable source columns are used for every SET NULL action.
ALTER TABLE "admissions" ADD CONSTRAINT "fk_admissions_user" FOREIGN KEY ("user_id") REFERENCES "health" ("id") ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE "admissions" ADD CONSTRAINT "fk_admissions_reviewer" FOREIGN KEY ("reviewed_by") REFERENCES "health" ("id") ON DELETE SET NULL ON UPDATE RESTRICT;
ALTER TABLE "audit_logs" ADD CONSTRAINT "fk_audit_logs_user" FOREIGN KEY ("user_id") REFERENCES "health" ("id") ON DELETE SET NULL ON UPDATE RESTRICT;
ALTER TABLE "certificates" ADD CONSTRAINT "fk_certificates_course" FOREIGN KEY ("course_id") REFERENCES "courses" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "certificates" ADD CONSTRAINT "fk_certificates_student" FOREIGN KEY ("student_id") REFERENCES "health" ("id") ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE "courses" ADD CONSTRAINT "fk_courses_category" FOREIGN KEY ("category_id") REFERENCES "course_categories" ("id") ON DELETE SET NULL ON UPDATE RESTRICT;
ALTER TABLE "course_schedules" ADD CONSTRAINT "fk_schedules_course" FOREIGN KEY ("course_id") REFERENCES "courses" ("id") ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE "documents" ADD CONSTRAINT "fk_documents_admission" FOREIGN KEY ("admission_id") REFERENCES "admissions" ("id") ON DELETE SET NULL ON UPDATE RESTRICT;
ALTER TABLE "documents" ADD CONSTRAINT "fk_documents_user" FOREIGN KEY ("user_id") REFERENCES "health" ("id") ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE "email_verifications" ADD CONSTRAINT "fk_email_verifications_user" FOREIGN KEY ("user_id") REFERENCES "health" ("id") ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE "enrollments" ADD CONSTRAINT "fk_enrollments_course" FOREIGN KEY ("course_id") REFERENCES "courses" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "enrollments" ADD CONSTRAINT "fk_enrollments_schedule" FOREIGN KEY ("schedule_id") REFERENCES "course_schedules" ("id") ON DELETE SET NULL ON UPDATE RESTRICT;
ALTER TABLE "enrollments" ADD CONSTRAINT "fk_enrollments_student" FOREIGN KEY ("student_id") REFERENCES "health" ("id") ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE "homecare_requests" ADD CONSTRAINT "fk_homecare_requests_service" FOREIGN KEY ("service_id") REFERENCES "homecare_services" ("id") ON DELETE SET NULL ON UPDATE RESTRICT;
ALTER TABLE "job_applications" ADD CONSTRAINT "fk_job_applications_career" FOREIGN KEY ("career_id") REFERENCES "careers" ("id") ON DELETE SET NULL ON UPDATE RESTRICT;
ALTER TABLE "news" ADD CONSTRAINT "fk_news_author" FOREIGN KEY ("author_id") REFERENCES "health" ("id") ON DELETE SET NULL ON UPDATE RESTRICT;
ALTER TABLE "notifications" ADD CONSTRAINT "fk_notifications_user" FOREIGN KEY ("user_id") REFERENCES "health" ("id") ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE "student_profiles" ADD CONSTRAINT "fk_student_profiles_user" FOREIGN KEY ("user_id") REFERENCES "health" ("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- Preserve the existing NUMERIC columns and BIGINT sequences, but reject
-- imported/manual generated IDs that cannot be represented by those sequences.
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "admission_applications" ADD CONSTRAINT "admission_applications_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "api_email_outbox" ADD CONSTRAINT "api_email_outbox_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "api_email_tokens" ADD CONSTRAINT "api_email_tokens_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "api_login_attempts" ADD CONSTRAINT "api_login_attempts_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "api_sessions" ADD CONSTRAINT "api_sessions_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "careers" ADD CONSTRAINT "careers_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "contact_messages" ADD CONSTRAINT "contact_messages_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "courses" ADD CONSTRAINT "courses_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "course_categories" ADD CONSTRAINT "course_categories_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "course_schedules" ADD CONSTRAINT "course_schedules_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "documents" ADD CONSTRAINT "documents_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "email_verifications" ADD CONSTRAINT "email_verifications_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "gallery" ADD CONSTRAINT "gallery_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "health" ADD CONSTRAINT "health_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "homecare_requests" ADD CONSTRAINT "homecare_requests_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "homecare_services" ADD CONSTRAINT "homecare_services_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "job_applications" ADD CONSTRAINT "job_applications_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "news" ADD CONSTRAINT "news_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "partnership_requests" ADD CONSTRAINT "partnership_requests_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "private_files" ADD CONSTRAINT "private_files_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "site_settings" ADD CONSTRAINT "site_settings_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);
ALTER TABLE "student_profiles" ADD CONSTRAINT "student_profiles_id_signed_bigint_check" CHECK ("id" <= 9223372036854775807);

CREATE UNIQUE INDEX "uq_admission_applications_reference" ON "admission_applications" (lower("reference"));
CREATE INDEX "idx_admission_applications_user" ON "admission_applications" ("user_id");
CREATE UNIQUE INDEX "uq_api_action_limits_identity_casefold" ON "api_action_limits" (lower("identity_hash"));
CREATE INDEX "fk_admissions_reviewer" ON "admissions" ("reviewed_by");
CREATE INDEX "idx_admissions_status" ON "admissions" ("application_status");
CREATE INDEX "idx_admissions_user" ON "admissions" ("user_id");
CREATE INDEX "idx_api_email_outbox_claimable" ON "api_email_outbox" ("status", "available_at", "id");
CREATE INDEX "idx_api_email_outbox_user_purpose_status" ON "api_email_outbox" ("user_id", "purpose", "status");
CREATE INDEX "idx_api_email_requests_outbox" ON "api_email_requests" ("outbox_id");
CREATE UNIQUE INDEX "uq_api_email_requests_idempotency_casefold" ON "api_email_requests" (lower("idempotency_key"));
CREATE UNIQUE INDEX "uq_api_email_tokens_user_purpose" ON "api_email_tokens" ("user_id", lower("purpose"));
CREATE INDEX "idx_api_google_accounts_user" ON "api_google_accounts" ("user_id");
CREATE UNIQUE INDEX "uq_api_google_accounts_sub_casefold" ON "api_google_accounts" (lower("google_sub"));
CREATE INDEX "idx_api_login_attempts_identity_time" ON "api_login_attempts" ("identity_hash", "attempted_at");
CREATE INDEX "idx_api_login_attempts_attempted_at" ON "api_login_attempts" ("attempted_at");
CREATE UNIQUE INDEX "uq_api_registration_claims_user" ON "api_registration_claims" ("user_id");
CREATE UNIQUE INDEX "uq_api_registration_claims_email_casefold" ON "api_registration_claims" (lower("email_hash"));
CREATE INDEX "idx_api_sessions_user_id" ON "api_sessions" ("user_id");
CREATE INDEX "idx_api_sessions_expires_at" ON "api_sessions" ("expires_at");
CREATE UNIQUE INDEX "uq_api_sessions_token_hash" ON "api_sessions" (lower("token_hash"));
CREATE INDEX "idx_audit_logs_user" ON "audit_logs" ("user_id");
CREATE UNIQUE INDEX "uq_careers_slug" ON "careers" (lower("slug"));
CREATE INDEX "idx_certificates_student" ON "certificates" ("student_id");
CREATE INDEX "fk_certificates_course" ON "certificates" ("course_id");
CREATE UNIQUE INDEX "uq_certificates_code" ON "certificates" (lower("verification_code"));
CREATE UNIQUE INDEX "uq_certificates_number" ON "certificates" (lower("certificate_number"));
CREATE INDEX "fk_courses_category" ON "courses" ("category_id");
CREATE INDEX "idx_courses_published" ON "courses" ("is_published", "is_featured");
CREATE UNIQUE INDEX "uq_courses_slug" ON "courses" (lower("slug"));
CREATE UNIQUE INDEX "uq_course_categories_name" ON "course_categories" (lower("name"));
CREATE UNIQUE INDEX "uq_course_categories_slug" ON "course_categories" (lower("slug"));
CREATE INDEX "idx_schedules_course" ON "course_schedules" ("course_id", "starts_at");
CREATE INDEX "idx_documents_admission" ON "documents" ("admission_id");
CREATE INDEX "idx_documents_user" ON "documents" ("user_id");
CREATE INDEX "idx_email_verifications_user" ON "email_verifications" ("user_id");
CREATE INDEX "fk_enrollments_course" ON "enrollments" ("course_id");
CREATE INDEX "fk_enrollments_schedule" ON "enrollments" ("schedule_id");
CREATE INDEX "idx_enrollments_student" ON "enrollments" ("student_id", "status");
CREATE UNIQUE INDEX "uq_enrollment_student_schedule" ON "enrollments" ("student_id", "schedule_id");
CREATE INDEX "idx_homecare_requests_service" ON "homecare_requests" ("service_id");
CREATE UNIQUE INDEX "uq_homecare_name" ON "homecare_services" (lower("name"));
CREATE INDEX "idx_job_applications_career" ON "job_applications" ("career_id");
CREATE UNIQUE INDEX "uq_news_slug" ON "news" (lower("slug"));
CREATE INDEX "idx_news_author" ON "news" ("author_id");
CREATE INDEX "idx_notifications_user" ON "notifications" ("user_id", "read_at");
CREATE UNIQUE INDEX "uq_health_email" ON "health" (lower("email"));
CREATE UNIQUE INDEX "uq_password_resets_email_casefold" ON "password_resets" (lower("email"));
CREATE UNIQUE INDEX "uq_private_files_bucket_path" ON "private_files" (lower("bucket"), lower("path"));
CREATE UNIQUE INDEX "uq_private_files_disk_name" ON "private_files" (lower("disk_name"));
CREATE UNIQUE INDEX "uq_schema_migrations_version_casefold" ON "schema_migrations" (lower("version"));
CREATE UNIQUE INDEX "uq_site_settings_key" ON "site_settings" (lower("key"));
CREATE UNIQUE INDEX "uq_student_profiles_user" ON "student_profiles" ("user_id");
CREATE INDEX "idx_student_profiles_programme" ON "student_profiles" ("programme");

ALTER SEQUENCE "admissions_id_seq" OWNED BY "admissions"."id";
ALTER SEQUENCE "admission_applications_id_seq" OWNED BY "admission_applications"."id";
ALTER SEQUENCE "api_email_outbox_id_seq" OWNED BY "api_email_outbox"."id";
ALTER SEQUENCE "api_email_tokens_id_seq" OWNED BY "api_email_tokens"."id";
ALTER SEQUENCE "api_login_attempts_id_seq" OWNED BY "api_login_attempts"."id";
ALTER SEQUENCE "api_sessions_id_seq" OWNED BY "api_sessions"."id";
ALTER SEQUENCE "audit_logs_id_seq" OWNED BY "audit_logs"."id";
ALTER SEQUENCE "careers_id_seq" OWNED BY "careers"."id";
ALTER SEQUENCE "certificates_id_seq" OWNED BY "certificates"."id";
ALTER SEQUENCE "contact_messages_id_seq" OWNED BY "contact_messages"."id";
ALTER SEQUENCE "courses_id_seq" OWNED BY "courses"."id";
ALTER SEQUENCE "course_categories_id_seq" OWNED BY "course_categories"."id";
ALTER SEQUENCE "course_schedules_id_seq" OWNED BY "course_schedules"."id";
ALTER SEQUENCE "documents_id_seq" OWNED BY "documents"."id";
ALTER SEQUENCE "email_verifications_id_seq" OWNED BY "email_verifications"."id";
ALTER SEQUENCE "enrollments_id_seq" OWNED BY "enrollments"."id";
ALTER SEQUENCE "gallery_id_seq" OWNED BY "gallery"."id";
ALTER SEQUENCE "health_id_seq" OWNED BY "health"."id";
ALTER SEQUENCE "homecare_requests_id_seq" OWNED BY "homecare_requests"."id";
ALTER SEQUENCE "homecare_services_id_seq" OWNED BY "homecare_services"."id";
ALTER SEQUENCE "job_applications_id_seq" OWNED BY "job_applications"."id";
ALTER SEQUENCE "news_id_seq" OWNED BY "news"."id";
ALTER SEQUENCE "notifications_id_seq" OWNED BY "notifications"."id";
ALTER SEQUENCE "partnership_requests_id_seq" OWNED BY "partnership_requests"."id";
ALTER SEQUENCE "private_files_id_seq" OWNED BY "private_files"."id";
ALTER SEQUENCE "site_settings_id_seq" OWNED BY "site_settings"."id";
ALTER SEQUENCE "student_profiles_id_seq" OWNED BY "student_profiles"."id";

CREATE OR REPLACE FUNCTION "cpgh_touch_updated_at"() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  NEW."updated_at" := statement_timestamp();
  RETURN NEW;
END;
$$;

CREATE TRIGGER "trg_admissions_updated_at" BEFORE UPDATE ON "admissions" FOR EACH ROW EXECUTE FUNCTION "cpgh_touch_updated_at"();
CREATE TRIGGER "trg_admission_applications_updated_at" BEFORE UPDATE ON "admission_applications" FOR EACH ROW EXECUTE FUNCTION "cpgh_touch_updated_at"();
CREATE TRIGGER "trg_api_email_outbox_updated_at" BEFORE UPDATE ON "api_email_outbox" FOR EACH ROW EXECUTE FUNCTION "cpgh_touch_updated_at"();
CREATE TRIGGER "trg_careers_updated_at" BEFORE UPDATE ON "careers" FOR EACH ROW EXECUTE FUNCTION "cpgh_touch_updated_at"();
CREATE TRIGGER "trg_certificates_updated_at" BEFORE UPDATE ON "certificates" FOR EACH ROW EXECUTE FUNCTION "cpgh_touch_updated_at"();
CREATE TRIGGER "trg_contact_messages_updated_at" BEFORE UPDATE ON "contact_messages" FOR EACH ROW EXECUTE FUNCTION "cpgh_touch_updated_at"();
CREATE TRIGGER "trg_courses_updated_at" BEFORE UPDATE ON "courses" FOR EACH ROW EXECUTE FUNCTION "cpgh_touch_updated_at"();
CREATE TRIGGER "trg_course_categories_updated_at" BEFORE UPDATE ON "course_categories" FOR EACH ROW EXECUTE FUNCTION "cpgh_touch_updated_at"();
CREATE TRIGGER "trg_course_schedules_updated_at" BEFORE UPDATE ON "course_schedules" FOR EACH ROW EXECUTE FUNCTION "cpgh_touch_updated_at"();
CREATE TRIGGER "trg_enrollments_updated_at" BEFORE UPDATE ON "enrollments" FOR EACH ROW EXECUTE FUNCTION "cpgh_touch_updated_at"();
CREATE TRIGGER "trg_gallery_updated_at" BEFORE UPDATE ON "gallery" FOR EACH ROW EXECUTE FUNCTION "cpgh_touch_updated_at"();
CREATE TRIGGER "trg_health_updated_at" BEFORE UPDATE ON "health" FOR EACH ROW EXECUTE FUNCTION "cpgh_touch_updated_at"();
CREATE TRIGGER "trg_homecare_requests_updated_at" BEFORE UPDATE ON "homecare_requests" FOR EACH ROW EXECUTE FUNCTION "cpgh_touch_updated_at"();
CREATE TRIGGER "trg_homecare_services_updated_at" BEFORE UPDATE ON "homecare_services" FOR EACH ROW EXECUTE FUNCTION "cpgh_touch_updated_at"();
CREATE TRIGGER "trg_job_applications_updated_at" BEFORE UPDATE ON "job_applications" FOR EACH ROW EXECUTE FUNCTION "cpgh_touch_updated_at"();
CREATE TRIGGER "trg_news_updated_at" BEFORE UPDATE ON "news" FOR EACH ROW EXECUTE FUNCTION "cpgh_touch_updated_at"();
CREATE TRIGGER "trg_notifications_updated_at" BEFORE UPDATE ON "notifications" FOR EACH ROW EXECUTE FUNCTION "cpgh_touch_updated_at"();
CREATE TRIGGER "trg_partnership_requests_updated_at" BEFORE UPDATE ON "partnership_requests" FOR EACH ROW EXECUTE FUNCTION "cpgh_touch_updated_at"();
CREATE TRIGGER "trg_site_settings_updated_at" BEFORE UPDATE ON "site_settings" FOR EACH ROW EXECUTE FUNCTION "cpgh_touch_updated_at"();
CREATE TRIGGER "trg_student_profiles_updated_at" BEFORE UPDATE ON "student_profiles" FOR EACH ROW EXECUTE FUNCTION "cpgh_touch_updated_at"();

-- email_verifications and password_resets are legacy tables, not used by the
-- active Node auth contract (which uses api_email_tokens). Deliberately omit
-- their legacy MySQL expiry auto-update behavior: unrelated changes to attempts
-- must not renew a credential. Active api_email_tokens expiry is unchanged.

INSERT INTO "schema_migrations" ("version") VALUES ('0001_initial_schema');

COMMIT;
