-- Sign-up, the server side (self-serve step 6a, docs/plans/self-serve-saas.md → "Part 2 as built:
-- sign-up, the server side (6a)", SS-6a.1 to SS-6a.16; Tier C). The functions are
-- 20270101120100_signup_functions, applied next.
--   * platform_settings.signup_mode (SS-6a.4): OPEN, APPROVAL or CLOSED; CLOSED by default
--     (default, owner to confirm), so nothing changes until a platform admin opens sign-up.
--     signup_daily_cap (SS-6a.12): the global daily cap of sign-ups that go through by themselves
--     (30; any value from 0 to 1 000); past it a request waits for approval.
--   * signup_requests (SS-6a.6): one row per proven sign-up. A platform table, Jantrik's own record
--     (institute_id, like tenant_exits; no RLS; grants only: jantrik_platform SELECT, INSERT,
--     UPDATE and DELETE, through its definer functions; jantrik_app has nothing). The phone is
--     kept as an HMAC (phone_hash); the plain phone only while the request is not finished (the
--     steps and an approval need it), a CHECK clears it from every finished state. One live
--     request per phone (signup_requests_one_live_per_phone): a COMPLETED one stays, so a phone
--     gets one self-serve trial (SS-6a.13) until a platform admin releases it (step 6c,
--     trial_released_at). No foreign key, as platform_trial_reminders: an institute's row is
--     never deleted (the purge keeps a tombstone), and a user's id is only a progress note.
--     Exit class JANTRIK (never exported). Ninety days after it is COMPLETED the nightly sweep
--     forgets the person in it (review round 1, B-S4): the names, the address and the user's id
--     are cleared and forgotten_at set; the institute's id, the link name, the type, the modules,
--     the Terms version, the dates, user_created and the phone's hash stay (one trial per phone).
--   * user_created (review round 1, A3): whether step 2 made the person (true) or found them
--     (false). Only a person the sign-up made is signed in by it.
--   * platform_sms_logs.phone (review round 1): a sign-up code's row keeps the phone masked
--     (+8801dXXXXXddd); every other row keeps the whole phone, as before.
--   * No role gets UPDATE on tenants.origin: a sign-up's institute is SELF_SERVE from its insert
--     (the next migration's policy), so nothing ever flips an origin (5a-5's commit-time count,
--     SS-5a2.10).

-- CreateEnum
CREATE TYPE "signup_mode" AS ENUM ('OPEN', 'APPROVAL', 'CLOSED');

-- CreateEnum
CREATE TYPE "signup_state" AS ENUM ('RECEIVED', 'USER_READY', 'INSTITUTE_READY', 'COMPLETED', 'PENDING_APPROVAL', 'REJECTED', 'ABANDONED');

-- ─────────────────────────── The settings (SS-6a.4, SS-6a.12) ───────────────────────────
-- AlterTable
ALTER TABLE "platform_settings" ADD COLUMN     "signup_daily_cap" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "signup_mode" "signup_mode" NOT NULL DEFAULT 'CLOSED';

ALTER TABLE "platform_settings"
  ADD CONSTRAINT platform_settings_signup_daily_cap CHECK (signup_daily_cap BETWEEN 0 AND 1000);

-- ─────────────────────────── The requests (SS-6a.6) ───────────────────────────
-- CreateTable
CREATE TABLE "signup_requests" (
    "id" UUID NOT NULL,
    "phone_hash" TEXT NOT NULL,
    "phone" TEXT,
    "ip" TEXT,
    "locale" "locale" NOT NULL DEFAULT 'bn',
    "owner_name" TEXT,
    "institute_name_bn" TEXT,
    "institute_name_en" TEXT,
    "institute_type_key" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "modules" "module_key"[],
    "student_count" INTEGER,
    "terms_version" TEXT NOT NULL,
    "state" "signup_state" NOT NULL,
    "queued_reason" TEXT,
    "user_id" UUID,
    "user_created" BOOLEAN,
    "institute_id" UUID,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "trial_released_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(3),
    "forgotten_at" TIMESTAMPTZ(3),

    CONSTRAINT "signup_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "signup_requests_slug_idx" ON "signup_requests"("slug");

-- CreateIndex
CREATE INDEX "signup_requests_created_at_idx" ON "signup_requests"("created_at");

-- CreateIndex
CREATE INDEX "signup_requests_ip_created_at_idx" ON "signup_requests"("ip", "created_at");

-- CreateIndex
CREATE INDEX "signup_requests_state_updated_at_idx" ON "signup_requests"("state", "updated_at");

-- CreateIndex
CREATE INDEX "signup_requests_unfinished_institute_idx" ON "signup_requests"("institute_id") WHERE (state <> 'COMPLETED'::signup_state);

-- CreateIndex
CREATE UNIQUE INDEX "signup_requests_one_live_per_phone" ON "signup_requests"("phone_hash") WHERE ((state <> ALL (ARRAY['REJECTED'::signup_state, 'ABANDONED'::signup_state])) AND (trial_released_at IS NULL));

-- What a row may hold. The functions check the same before they write; these hold it for any
-- later writer.
ALTER TABLE "signup_requests"
  ADD CONSTRAINT signup_requests_phone_hash CHECK (phone_hash ~ '^[0-9a-f]{64}$'),
  -- The plain phone only while the request is not finished, and only a Bangladeshi mobile in
  -- E.164 (the API's bdPhoneSchema).
  ADD CONSTRAINT signup_requests_phone CHECK (
    CASE WHEN state IN ('RECEIVED', 'USER_READY', 'INSTITUTE_READY', 'PENDING_APPROVAL')
         THEN phone IS NOT NULL AND phone ~ '^\+8801[3-9][0-9]{8}$'
         ELSE phone IS NULL END),
  ADD CONSTRAINT signup_requests_ip CHECK (char_length(ip) BETWEEN 1 AND 64),
  -- No control, direction or invisible character in a name (review round 1, A2): the C0 and C1
  -- controls, the soft hyphen, the Arabic and Syriac format marks, the Hangul and braille blanks,
  -- the zero-width space, the direction marks, embeddings, overrides and isolates, the word
  -- joiner and the invisible operators, the line and paragraph separators, the byte-order mark,
  -- the interlinear annotations and the tags (donation_text_hidden's class, with the blanks and
  -- the tags). ZWNJ and ZWJ (U+200C, U+200D) are Bangla's own and allowed. The API's zod schema
  -- (signupNameSchema) refuses the same and more, and wants a letter.
  ADD CONSTRAINT signup_requests_names CHECK (
    char_length(btrim(owner_name)) BETWEEN 1 AND 100
    AND char_length(btrim(institute_name_bn)) BETWEEN 2 AND 120
    AND char_length(btrim(institute_name_en)) BETWEEN 2 AND 120
    AND concat(owner_name, institute_name_bn, institute_name_en) !~ '[\u0001-\u001F\u007F-\u009F\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890\u0891\u08E2\u115F\u1160\u180E\u200B\u200E\u200F\u2028-\u202E\u2060-\u2064\u2066-\u206F\u2800\u3164\uFEFF\uFFA0\uFFF9-\uFFFB\U000E0001\U000E0020-\U000E007F]'),
  -- The person forgotten (B-S4): only a COMPLETED request, and then nothing of them is left; an
  -- unforgotten request has every name and its address.
  ADD CONSTRAINT signup_requests_forgotten CHECK (
    CASE WHEN forgotten_at IS NULL
         THEN owner_name IS NOT NULL AND institute_name_bn IS NOT NULL
              AND institute_name_en IS NOT NULL AND ip IS NOT NULL
         ELSE state = 'COMPLETED' AND owner_name IS NULL AND institute_name_bn IS NULL
              AND institute_name_en IS NULL AND ip IS NULL AND user_id IS NULL END),
  ADD CONSTRAINT signup_requests_type_key CHECK (char_length(institute_type_key) BETWEEN 1 AND 64),
  ADD CONSTRAINT signup_requests_slug CHECK (
    char_length(slug) BETWEEN 3 AND 40 AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  -- CORE always (the functions write each module once, in module_key's order).
  ADD CONSTRAINT signup_requests_modules CHECK (modules IS NOT NULL AND 'CORE' = ANY (modules)),
  ADD CONSTRAINT signup_requests_student_count CHECK (student_count BETWEEN 1 AND 100000),
  ADD CONSTRAINT signup_requests_terms CHECK (char_length(terms_version) BETWEEN 1 AND 40),
  -- Why a request waits, only while it waits or was decided (an admin's reject, an abandon).
  ADD CONSTRAINT signup_requests_queued_reason CHECK (
    queued_reason IS NULL OR queued_reason IN ('APPROVAL_MODE', 'ADDRESS_CAP', 'DAILY_CAP')),
  ADD CONSTRAINT signup_requests_pending_reason CHECK (
    state <> 'PENDING_APPROVAL' OR queued_reason IS NOT NULL),
  -- The institute's id is chosen when the request goes ahead (OPEN, or an approval in 6c); the
  -- person's from step 2 on.
  ADD CONSTRAINT signup_requests_institute CHECK (
    state NOT IN ('RECEIVED', 'USER_READY', 'INSTITUTE_READY', 'COMPLETED')
    OR institute_id IS NOT NULL),
  ADD CONSTRAINT signup_requests_user CHECK (
    state NOT IN ('USER_READY', 'INSTITUTE_READY', 'COMPLETED') OR user_id IS NOT NULL
    OR forgotten_at IS NOT NULL),
  -- Whether step 2 made the person (A3): known from step 2 on, kept when the person is forgotten.
  ADD CONSTRAINT signup_requests_user_created CHECK (
    state NOT IN ('USER_READY', 'INSTITUTE_READY', 'COMPLETED') OR user_created IS NOT NULL),
  ADD CONSTRAINT signup_requests_completed CHECK ((state = 'COMPLETED') = (completed_at IS NOT NULL)),
  ADD CONSTRAINT signup_requests_attempts CHECK (attempts >= 0),
  ADD CONSTRAINT signup_requests_last_error CHECK (last_error ~ '^[A-Z][A-Z0-9_]{0,63}$');

-- Grants only, no RLS: a platform table (tenant_exits, platform_trial_reminders). Nothing for
-- jantrik_app: the API reaches it only through the platform module's functions.
REVOKE ALL ON "signup_requests" FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON "signup_requests" TO jantrik_platform;

-- ─────────────────────────── A sign-up code's phone, masked in the log ───────────────────────────
-- (Review round 1.) platform_sms_logs keeps who Jantrik sent an SMS to, for the cost. A sign-up
-- code goes to anyone who asks for one (no account), so its row keeps only the operator digit
-- and the last three: +8801dXXXXXddd. Only an OTP row may be masked; a login code's row and every
-- other row keep the whole phone, as before (nobody reads the column; the cost needs only the
-- segments).
ALTER TABLE "platform_sms_logs"
  DROP CONSTRAINT platform_sms_logs_phone_bd_format,
  ADD CONSTRAINT platform_sms_logs_phone_bd_format CHECK (
    phone ~ '^\+8801[3-9][0-9]{8}$'
    OR (purpose = 'OTP' AND phone ~ '^\+8801[3-9]X{5}[0-9]{3}$'));
