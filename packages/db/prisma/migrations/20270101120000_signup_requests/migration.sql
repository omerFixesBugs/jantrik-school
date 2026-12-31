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
--   * signup_name_hidden(name) (review round 2, A2): the names' hidden characters and stacks of
--     marks, exactly as the API's nameHasHiddenText refuses them; the table's CHECK and the open
--     function call it on each name.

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

-- ─────────────────────────── The names' hidden characters (review round 2, A2) ───────────────────────────
-- True when a name holds what the API's names refuse (packages/shared names.ts,
-- nameHasHiddenText): a control (C0, C1), a line or paragraph separator, a format character or a
-- default-ignorable code point (direction marks, overrides and isolates, the zero-width space,
-- the byte-order mark, the variation selectors, the combining grapheme joiner, the Khmer inherent
-- vowels, the Mongolian selectors, the tags and the other astral format characters), the Hangul
-- and braille blanks; or more than 4 combining marks in a row (a stack no script needs). ZWNJ
-- and ZWJ (U+200C, U+200D) are Bangla's own and pass. A database regex has no Unicode
-- properties, so both classes are listed: generated from Unicode 17.0's tables (Node 24's), by
-- testing every code point but the surrogates with the API's own expressions and writing each run
-- as a range (\u for the first plane, \U beyond it). signup-names.test.ts checks every code point
-- against nameHasHiddenText, alone and five times over: on any Node, all this refuses the API
-- refuses too; exact parity only on the Unicode this was made from, which the function's comment
-- names (review round 3, SS-6a.37; on another one that test is skipped and says that a migration
-- should make this again). Run by jantrik_platform (its functions write the table) and by the
-- table's owner; no login.
CREATE FUNCTION signup_name_hidden(p_name text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, public, pg_temp AS $$
SELECT p_name ~ '[\u0001-\u001F\u007F-\u009F\u00AD\u034F\u0600-\u0605\u061C\u06DD\u070F\u0890\u0891\u08E2\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B\u200E\u200F\u2028-\u202E\u2060-\u206F\u2800\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF0-\uFFFB\U000110BD\U000110CD\U00013430-\U0001343F\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0000-\U000E0FFF]|[\u0300-\u036F\u0483-\u0489\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E4\u06E7\u06E8\u06EA-\u06ED\u0711\u0730-\u074A\u07A6-\u07B0\u07EB-\u07F3\u07FD\u0816-\u0819\u081B-\u0823\u0825-\u0827\u0829-\u082D\u0859-\u085B\u0897-\u089F\u08CA-\u08E1\u08E3-\u0903\u093A-\u093C\u093E-\u094F\u0951-\u0957\u0962\u0963\u0981-\u0983\u09BC\u09BE-\u09C4\u09C7\u09C8\u09CB-\u09CD\u09D7\u09E2\u09E3\u09FE\u0A01-\u0A03\u0A3C\u0A3E-\u0A42\u0A47\u0A48\u0A4B-\u0A4D\u0A51\u0A70\u0A71\u0A75\u0A81-\u0A83\u0ABC\u0ABE-\u0AC5\u0AC7-\u0AC9\u0ACB-\u0ACD\u0AE2\u0AE3\u0AFA-\u0AFF\u0B01-\u0B03\u0B3C\u0B3E-\u0B44\u0B47\u0B48\u0B4B-\u0B4D\u0B55-\u0B57\u0B62\u0B63\u0B82\u0BBE-\u0BC2\u0BC6-\u0BC8\u0BCA-\u0BCD\u0BD7\u0C00-\u0C04\u0C3C\u0C3E-\u0C44\u0C46-\u0C48\u0C4A-\u0C4D\u0C55\u0C56\u0C62\u0C63\u0C81-\u0C83\u0CBC\u0CBE-\u0CC4\u0CC6-\u0CC8\u0CCA-\u0CCD\u0CD5\u0CD6\u0CE2\u0CE3\u0CF3\u0D00-\u0D03\u0D3B\u0D3C\u0D3E-\u0D44\u0D46-\u0D48\u0D4A-\u0D4D\u0D57\u0D62\u0D63\u0D81-\u0D83\u0DCA\u0DCF-\u0DD4\u0DD6\u0DD8-\u0DDF\u0DF2\u0DF3\u0E31\u0E34-\u0E3A\u0E47-\u0E4E\u0EB1\u0EB4-\u0EBC\u0EC8-\u0ECE\u0F18\u0F19\u0F35\u0F37\u0F39\u0F3E\u0F3F\u0F71-\u0F84\u0F86\u0F87\u0F8D-\u0F97\u0F99-\u0FBC\u0FC6\u102B-\u103E\u1056-\u1059\u105E-\u1060\u1062-\u1064\u1067-\u106D\u1071-\u1074\u1082-\u108D\u108F\u109A-\u109D\u135D-\u135F\u1712-\u1715\u1732-\u1734\u1752\u1753\u1772\u1773\u17B4-\u17D3\u17DD\u180B-\u180D\u180F\u1885\u1886\u18A9\u1920-\u192B\u1930-\u193B\u1A17-\u1A1B\u1A55-\u1A5E\u1A60-\u1A7C\u1A7F\u1AB0-\u1ADD\u1AE0-\u1AEB\u1B00-\u1B04\u1B34-\u1B44\u1B6B-\u1B73\u1B80-\u1B82\u1BA1-\u1BAD\u1BE6-\u1BF3\u1C24-\u1C37\u1CD0-\u1CD2\u1CD4-\u1CE8\u1CED\u1CF4\u1CF7-\u1CF9\u1DC0-\u1DFF\u20D0-\u20F0\u2CEF-\u2CF1\u2D7F\u2DE0-\u2DFF\u302A-\u302F\u3099\u309A\uA66F-\uA672\uA674-\uA67D\uA69E\uA69F\uA6F0\uA6F1\uA802\uA806\uA80B\uA823-\uA827\uA82C\uA880\uA881\uA8B4-\uA8C5\uA8E0-\uA8F1\uA8FF\uA926-\uA92D\uA947-\uA953\uA980-\uA983\uA9B3-\uA9C0\uA9E5\uAA29-\uAA36\uAA43\uAA4C\uAA4D\uAA7B-\uAA7D\uAAB0\uAAB2-\uAAB4\uAAB7\uAAB8\uAABE\uAABF\uAAC1\uAAEB-\uAAEF\uAAF5\uAAF6\uABE3-\uABEA\uABEC\uABED\uFB1E\uFE00-\uFE0F\uFE20-\uFE2F\U000101FD\U000102E0\U00010376-\U0001037A\U00010A01-\U00010A03\U00010A05\U00010A06\U00010A0C-\U00010A0F\U00010A38-\U00010A3A\U00010A3F\U00010AE5\U00010AE6\U00010D24-\U00010D27\U00010D69-\U00010D6D\U00010EAB\U00010EAC\U00010EFA-\U00010EFF\U00010F46-\U00010F50\U00010F82-\U00010F85\U00011000-\U00011002\U00011038-\U00011046\U00011070\U00011073\U00011074\U0001107F-\U00011082\U000110B0-\U000110BA\U000110C2\U00011100-\U00011102\U00011127-\U00011134\U00011145\U00011146\U00011173\U00011180-\U00011182\U000111B3-\U000111C0\U000111C9-\U000111CC\U000111CE\U000111CF\U0001122C-\U00011237\U0001123E\U00011241\U000112DF-\U000112EA\U00011300-\U00011303\U0001133B\U0001133C\U0001133E-\U00011344\U00011347\U00011348\U0001134B-\U0001134D\U00011357\U00011362\U00011363\U00011366-\U0001136C\U00011370-\U00011374\U000113B8-\U000113C0\U000113C2\U000113C5\U000113C7-\U000113CA\U000113CC-\U000113D0\U000113D2\U000113E1\U000113E2\U00011435-\U00011446\U0001145E\U000114B0-\U000114C3\U000115AF-\U000115B5\U000115B8-\U000115C0\U000115DC\U000115DD\U00011630-\U00011640\U000116AB-\U000116B7\U0001171D-\U0001172B\U0001182C-\U0001183A\U00011930-\U00011935\U00011937\U00011938\U0001193B-\U0001193E\U00011940\U00011942\U00011943\U000119D1-\U000119D7\U000119DA-\U000119E0\U000119E4\U00011A01-\U00011A0A\U00011A33-\U00011A39\U00011A3B-\U00011A3E\U00011A47\U00011A51-\U00011A5B\U00011A8A-\U00011A99\U00011B60-\U00011B67\U00011C2F-\U00011C36\U00011C38-\U00011C3F\U00011C92-\U00011CA7\U00011CA9-\U00011CB6\U00011D31-\U00011D36\U00011D3A\U00011D3C\U00011D3D\U00011D3F-\U00011D45\U00011D47\U00011D8A-\U00011D8E\U00011D90\U00011D91\U00011D93-\U00011D97\U00011EF3-\U00011EF6\U00011F00\U00011F01\U00011F03\U00011F34-\U00011F3A\U00011F3E-\U00011F42\U00011F5A\U00013440\U00013447-\U00013455\U0001611E-\U0001612F\U00016AF0-\U00016AF4\U00016B30-\U00016B36\U00016F4F\U00016F51-\U00016F87\U00016F8F-\U00016F92\U00016FE4\U00016FF0\U00016FF1\U0001BC9D\U0001BC9E\U0001CF00-\U0001CF2D\U0001CF30-\U0001CF46\U0001D165-\U0001D169\U0001D16D-\U0001D172\U0001D17B-\U0001D182\U0001D185-\U0001D18B\U0001D1AA-\U0001D1AD\U0001D242-\U0001D244\U0001DA00-\U0001DA36\U0001DA3B-\U0001DA6C\U0001DA75\U0001DA84\U0001DA9B-\U0001DA9F\U0001DAA1-\U0001DAAF\U0001E000-\U0001E006\U0001E008-\U0001E018\U0001E01B-\U0001E021\U0001E023\U0001E024\U0001E026-\U0001E02A\U0001E08F\U0001E130-\U0001E136\U0001E2AE\U0001E2EC-\U0001E2EF\U0001E4EC-\U0001E4EF\U0001E5EE\U0001E5EF\U0001E6E3\U0001E6E6\U0001E6EE\U0001E6EF\U0001E6F5\U0001E8D0-\U0001E8D6\U0001E944-\U0001E94A\U000E0100-\U000E01EF]{5,}'
$$;
REVOKE ALL ON FUNCTION signup_name_hidden(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION signup_name_hidden(text) TO jantrik_platform;
COMMENT ON FUNCTION signup_name_hidden(text) IS
  'Its classes are generated from Unicode 17.0 (Node 24); signup-names.test.ts checks them.';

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
  -- No hidden character and no stack of marks in a name (review round 1, A2; round 2):
  -- signup_name_hidden, on each name alone (a run of marks across two names is none), exactly
  -- what the API's zod schema (displayNameSchema) refuses. The schema also wants a letter: not
  -- here, as a letter class in the database follows its locale. A forgotten name (NULL) passes.
  ADD CONSTRAINT signup_requests_names CHECK (
    char_length(btrim(owner_name)) BETWEEN 1 AND 100
    AND char_length(btrim(institute_name_bn)) BETWEEN 2 AND 120
    AND char_length(btrim(institute_name_en)) BETWEEN 2 AND 120
    AND NOT signup_name_hidden(owner_name)
    AND NOT signup_name_hidden(institute_name_bn)
    AND NOT signup_name_hidden(institute_name_en)),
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
