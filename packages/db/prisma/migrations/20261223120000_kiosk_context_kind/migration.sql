-- ───── Kiosk logins, 9c, review of #185 (Tier C; hand-written): a kiosk login's own context ─────
-- docs/database.md → The request context; docs/plans/phase2.md → P2-9.18.
--
-- 9c's draft signed a kiosk login's request as the institute alone, which is how our own jobs are
-- signed, and passed the login as a plain argument. Every check that lets "no person" through as
-- our own job then let an internet-facing, cookie-authorised request through as well, and the
-- kiosk functions took any active login's id (ids are not secret) from any context without a
-- person. P2-9.12 says the context carries the institute and the login. Now:
--
-- * The signed context names its KIND: `v2:<kind>:<tenant>:<user>:<kiosk login>:<pid>:<µs>:<MAC>`
--   with kind `person` (a person, maybe an institute), `job` (an institute, no one) or `kiosk`
--   (an institute and its login, no person). app_verified_context() refuses v1 values and any
--   kind whose fields do not match it (42501, the one message). The API and the worker sign v2
--   from this release on: deploy them with this migration (until they restart, their
--   transactions fail "invalid request context").
-- * app_current_is_job() and app_current_kiosk_credential_id(): the accessors, called wrapped as
--   the other two (schema-safety.test.ts).
-- * Every check that skipped "no person" as our own job now asks for the job kind; a kiosk
--   login's context (or none) fails closed there. Amended word for word apart from that
--   condition (CREATE OR REPLACE: owners and grants kept).
-- * kiosk_store_punches and kiosk_seen take the login from the signed context, never an
--   argument (9c's overloads dropped; 9a's arguments again).
-- * kiosk_credentials gets a guard (who pairs, who revokes, who records a use), its revoke CHECK
--   allows a revocation naming no one (a job's, or the login's own), and its name CHECK refuses
--   the zod schema's marks too.
--
-- Prisma does not run a migration in one transaction; each statement below can run again.

-- ───────────── app_verified_context(): the kind and the kiosk login too ─────────────
-- Its OUT columns change, so it is dropped and made again, handed to its owner, jantrik_auth,
-- with the same grants, made by that owner (the policies reach it through
-- app_current_tenant_id(); nothing records a dependency on it). As before: the MAC first, over the
-- raw text, then this backend and this transaction; then the kind must name exactly its fields.
-- Nothing is cast before all of it.
DROP FUNCTION IF EXISTS app_verified_context();
CREATE FUNCTION app_verified_context(OUT tenant_id uuid, OUT user_id uuid, OUT kind text,
                                     OUT kiosk_credential_id uuid)
  LANGUAGE plpgsql STABLE PARALLEL RESTRICTED SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    v_raw text := current_setting('app.context', true);
    v_parts text[];
    v_inner bytea;
    v_outer bytea;
  BEGIN
    IF v_raw IS NULL OR v_raw = '' THEN
      RETURN;
    END IF;
    v_parts := string_to_array(v_raw, ':');
    SELECT k.inner_pad, k.outer_pad INTO v_inner, v_outer FROM public.app_context_key k WHERE k.id = 1;
    IF cardinality(v_parts) IS DISTINCT FROM 8
       OR v_parts[1] IS DISTINCT FROM 'v2'
       OR sha256(convert_to(encode(sha256(v_outer || sha256(v_inner
            || convert_to(array_to_string(v_parts[1:7], ':'), 'UTF8'))), 'hex'), 'UTF8'))
          IS DISTINCT FROM sha256(convert_to(v_parts[8], 'UTF8'))
       OR v_parts[6] IS DISTINCT FROM pg_backend_pid()::text
       OR v_parts[7] IS DISTINCT FROM ((extract(epoch FROM now()) * 1000000)::bigint)::text
       -- A person (and maybe an institute); a job: an institute, no one; a kiosk login: an
       -- institute and the login, no person. The API signs nothing else.
       OR NOT coalesce((v_parts[2] = 'person' AND v_parts[4] <> '' AND v_parts[5] = '')
                       OR (v_parts[2] = 'job' AND v_parts[3] <> '' AND v_parts[4] = ''
                           AND v_parts[5] = '')
                       OR (v_parts[2] = 'kiosk' AND v_parts[3] <> '' AND v_parts[4] = ''
                           AND v_parts[5] <> ''), false)
    THEN
      RAISE EXCEPTION 'invalid request context' USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- Signed by the API, so these are a UUID or empty.
    tenant_id := NULLIF(v_parts[3], '')::uuid;
    user_id := NULLIF(v_parts[4], '')::uuid;
    kind := v_parts[2];
    kiosk_credential_id := NULLIF(v_parts[5], '')::uuid;
  END
  $$;
ALTER FUNCTION app_verified_context() OWNER TO jantrik_auth;
SET ROLE jantrik_auth;
REVOKE ALL ON FUNCTION app_verified_context() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_verified_context()
  TO jantrik_app, jantrik_search, jantrik_platform, jantrik_ingest, jantrik_payments, jantrik_owner;
RESET ROLE;

-- ───────────── The two new accessors, as the other two (owner, grants, wrapped calls) ─────────────
-- A job's context: our own work for an institute, no person and no kiosk login. False for none.
CREATE OR REPLACE FUNCTION app_current_is_job() RETURNS boolean
  LANGUAGE sql STABLE PARALLEL RESTRICTED
  AS $$ SELECT coalesce((public.app_verified_context()).kind = 'job', false) $$;
GRANT EXECUTE ON FUNCTION app_current_is_job() TO jantrik_app;
-- A kiosk login's context: its login (kiosk_credentials.id); NULL for any other.
CREATE OR REPLACE FUNCTION app_current_kiosk_credential_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL RESTRICTED
  AS $$ SELECT (public.app_verified_context()).kiosk_credential_id $$;
GRANT EXECUTE ON FUNCTION app_current_kiosk_credential_id() TO jantrik_app;

-- ───────────── "No person" passes as a job only ─────────────
-- Each check below let a context without a person through as our own job. Now only a job's does;
-- a kiosk login's context (or none) fails closed, with the check's own message. Word for word
-- apart from that condition; the same owner (jantrik_owner) and grants (CREATE OR REPLACE).
-- Checked and unchanged, as they already refuse a context without a person or with an institute:
-- payroll_advances_guard (an opening balance needs a person), import_store_punches,
-- retention_institutes, and institute_exports_guard (a download names its person: the CHECK
-- institute_exports_downloads, so the person check refuses any context without one).

-- student_imports (P1-J8k): an import is created by the signed person; a job is not checked.
CREATE OR REPLACE FUNCTION app_student_import_creator() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  BEGIN
    IF NOT (SELECT public.app_current_is_job())
       AND ((SELECT public.app_current_user_id()) IS NULL
            OR NEW.created_by_id IS DISTINCT FROM (SELECT public.app_current_user_id())) THEN
      RAISE EXCEPTION 'an import is created by the signed-in person only'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END
  $$;

-- sms_broadcasts (P6-b21): scheduled by the signed person; a job is not checked.
CREATE OR REPLACE FUNCTION app_sms_broadcast_scheduler() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    v_user uuid := (SELECT public.app_current_user_id());
  BEGIN
    IF NOT (SELECT public.app_current_is_job())
       AND (v_user IS NULL OR NEW.scheduled_by_id IS DISTINCT FROM v_user)
       AND (NEW.status = 'SCHEDULED'
            OR (NEW.scheduled_by_id IS NOT NULL
                AND (TG_OP = 'INSERT' OR NEW.scheduled_by_id IS DISTINCT FROM OLD.scheduled_by_id))) THEN
      RAISE EXCEPTION 'a broadcast is scheduled by the signed-in person only'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END
  $$;

-- sms_broadcast_targets (P6-b21): a scheduled broadcast's targets change only by its scheduler; a job is not checked.
CREATE OR REPLACE FUNCTION app_sms_broadcast_target_scheduler() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    v_user uuid := (SELECT public.app_current_user_id());
    v_broadcast uuid;
    v_status public.broadcast_status;
    v_by uuid;
  BEGIN
    IF (SELECT public.app_current_is_job()) THEN
      IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
      RETURN NEW;
    END IF;
    IF TG_OP = 'DELETE' THEN v_broadcast := OLD.broadcast_id; ELSE v_broadcast := NEW.broadcast_id; END IF;
    SELECT b.status, b.scheduled_by_id INTO v_status, v_by
      FROM public.sms_broadcasts b
      WHERE b.id = v_broadcast
      FOR SHARE;
    IF v_status = 'SCHEDULED' AND (v_user IS NULL OR v_by IS DISTINCT FROM v_user) THEN
      RAISE EXCEPTION 'a broadcast is scheduled by the signed-in person only'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END
  $$;

-- payment_signal_reviews (P7b): a money item is decided by the signed person; a job is not checked.
CREATE OR REPLACE FUNCTION app_payment_signal_review_decider() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF NOT (SELECT public.app_current_is_job())
     AND ((SELECT public.app_current_user_id()) IS NULL
          OR NEW.resolved_by_id IS DISTINCT FROM (SELECT public.app_current_user_id())) THEN
    RAISE EXCEPTION 'a payment is decided by the signed-in person only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;

-- payment_intents (P7b): a decision out of review names the signed person; a job is not checked.
CREATE OR REPLACE FUNCTION payment_intents_resolution_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF OLD.status = 'NEEDS_REVIEW' AND NEW.status IS DISTINCT FROM 'NEEDS_REVIEW' THEN
    IF NEW.resolved_at IS NULL OR NEW.resolved_by_id IS NULL THEN
      RAISE EXCEPTION 'only a person''s decision moves a payment intent out of review'
        USING ERRCODE = 'check_violation';
    END IF;
    -- The decider is the signed person (review round 1, hardening a; as P1-J8k and P6-b21): a
    -- request cannot write someone else's decision. A job's context is not checked; a kiosk
    -- login's has no person and is refused (9c, review of #185).
    IF NOT (SELECT public.app_current_is_job())
       AND ((SELECT public.app_current_user_id()) IS NULL
            OR NEW.resolved_by_id IS DISTINCT FROM (SELECT public.app_current_user_id())) THEN
      RAISE EXCEPTION 'a payment is decided by the signed-in person only'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status = 'PAID' AND NEW.fee_payment_id IS NULL THEN
      RAISE EXCEPTION 'an intent applied from review holds its new payment'
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.refunded_outside_paisa IS NOT NULL
       AND (NEW.refunded_outside_paisa IS NULL
            OR NEW.refunded_outside_paisa < OLD.refunded_outside_paisa
            OR (OLD.refund_reference IS NOT NULL AND NEW.refund_reference IS NULL)) THEN
      RAISE EXCEPTION 'money refunded outside the app stays refunded, with its reference (P7b-N)'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = 'NEEDS_REVIEW' AND OLD.status IS DISTINCT FROM 'NEEDS_REVIEW' THEN
    IF OLD.status = 'PAID' AND NEW.fee_payment_id IS NOT NULL THEN
      RAISE EXCEPTION 'an intent back in review holds no payment: void it first'
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.resolved_by_id := NULL;
    NEW.resolved_at := NULL;
    NEW.resolution_note := NULL;
    NEW.applied_paisa := NULL;
    -- Kept: what was given back outside the app (an applied intent's refunded part).
    NEW.refunded_outside_paisa := OLD.refunded_outside_paisa;
    NEW.refund_reference := OLD.refund_reference;
    RETURN NEW;
  END IF;
  IF ROW(NEW.resolved_by_id, NEW.resolved_at, NEW.resolution_note, NEW.applied_paisa,
         NEW.refunded_outside_paisa, NEW.refund_reference)
     IS DISTINCT FROM
     ROW(OLD.resolved_by_id, OLD.resolved_at, OLD.resolution_note, OLD.applied_paisa,
         OLD.refunded_outside_paisa, OLD.refund_reference) THEN
    RAISE EXCEPTION 'a payment intent''s decision is written only as it leaves review'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

-- payroll's own pay (PY-4, every payroll guard calls it): nobody changes their own pay; a job is not checked.
CREATE OR REPLACE FUNCTION payroll_own_pay_check(p_user uuid) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_me uuid := (SELECT public.app_current_user_id());
BEGIN
  IF NOT (SELECT public.app_current_is_job()) AND (v_me IS NULL OR (p_user = v_me AND NOT EXISTS (
       SELECT 1 FROM public.memberships m
       WHERE m.tenant_id = (SELECT public.app_current_tenant_id()) AND m.user_id = v_me
         AND m.role = 'OWNER' AND m.status = 'ACTIVE'))) THEN
    RAISE EXCEPTION 'OWN_PAY: nobody changes their own pay' USING ERRCODE = 'check_violation';
  END IF;
END
$$;

-- payroll_runs: a run is approved by the person approving it; a job is not checked.
CREATE OR REPLACE FUNCTION payroll_runs_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_me uuid := (SELECT public.app_current_user_id());
BEGIN
  IF OLD.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'PAYROLL_RUN_FINAL: an approved or cancelled run never changes'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'APPROVED' THEN
    IF NOT (SELECT public.app_current_is_job()) AND (v_me IS NULL OR NEW.approved_by_id IS DISTINCT FROM v_me) THEN
      RAISE EXCEPTION 'PAYROLL_APPROVER: a run is approved by the person approving it'
        USING ERRCODE = 'check_violation';
    END IF;
    -- PY-4: never a run that holds the approver's own payslip, unless an ACTIVE OWNER.
    IF EXISTS (SELECT 1 FROM public.payroll_payslips p
               JOIN public.payroll_employees e ON e.tenant_id = p.tenant_id AND e.id = p.employee_id
               WHERE p.tenant_id = NEW.tenant_id AND p.run_id = NEW.id AND p.status <> 'EXCLUDED'
                 AND e.user_id = NEW.approved_by_id)
       AND NOT EXISTS (SELECT 1 FROM public.memberships m
                       WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.approved_by_id
                         AND m.role = 'OWNER' AND m.status = 'ACTIVE') THEN
      RAISE EXCEPTION 'OWN_PAY: nobody approves a run that holds their own payslip'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
         SELECT 1 FROM public.memberships m
         WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.approved_by_id AND m.status = 'ACTIVE'
           AND (m.role = 'OWNER'
                OR (m.role = 'ADMIN' AND EXISTS (
                      SELECT 1 FROM public.payroll_settings s
                      WHERE s.tenant_id = NEW.tenant_id AND s.admins_approve))))
    THEN
      RAISE EXCEPTION 'PAYROLL_APPROVER: the owner approves a run (an admin when the owner allows it)'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- payroll_settings: only the owner lets admins approve; a job is not checked.
CREATE OR REPLACE FUNCTION payroll_settings_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_me uuid := (SELECT public.app_current_user_id());
  v_turns boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- An upsert's insert half also runs when the row exists: it turns the switch on only when
    -- it is not on already.
    v_turns := NEW.admins_approve AND NOT EXISTS (
      SELECT 1 FROM public.payroll_settings s
      WHERE s.tenant_id = NEW.tenant_id AND s.admins_approve);
  ELSE
    v_turns := NEW.admins_approve IS DISTINCT FROM OLD.admins_approve;
  END IF;
  IF v_turns AND NOT (SELECT public.app_current_is_job()) AND (v_me IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.memberships m
       WHERE m.tenant_id = NEW.tenant_id AND m.user_id = v_me
         AND m.role = 'OWNER' AND m.status = 'ACTIVE')) THEN
    RAISE EXCEPTION 'PAYROLL_OWNER_ONLY: only the owner lets admins approve pay runs'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

-- ───────────────────────────── kiosk_credentials: the guard ─────────────────────────────
-- In the style of P1-J8k: what the app may write (SELECT, INSERT, the use and revoke columns) is
-- now also who may write it, so an injection anywhere in the institute cannot plant a login of
-- its own (400 days) or bring a revoked one back (the Redis deny-list lapses after a day).
-- * Paired (INSERT): in a person's request, by an active OWNER or ADMIN of the institute, who is
--   the login's maker; the login starts active and unused.
-- * Revoked once (revoked_at from NULL to a time, never back, never another time or revoker): by
--   the signed person naming themself, by a job naming no one, or by the login itself naming no
--   one (a tablet paired again gives its old login up).
-- * A use (last_used_at, last_ip): by the login itself (each request's touch) or a job.
CREATE OR REPLACE FUNCTION kiosk_credentials_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_me uuid := (SELECT public.app_current_user_id());
  v_job boolean := (SELECT public.app_current_is_job());
  v_login uuid := (SELECT public.app_current_kiosk_credential_id());
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF v_me IS NULL OR NEW.created_by_id IS DISTINCT FROM v_me OR NOT EXISTS (
         SELECT 1 FROM public.memberships m
         WHERE m.tenant_id = NEW.tenant_id AND m.user_id = v_me AND m.status = 'ACTIVE'
           AND m.role IN ('OWNER', 'ADMIN')) THEN
      RAISE EXCEPTION 'KIOSK_LOGIN_MAKER: a tablet is paired by an active owner or admin, in their own request, as themself'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.revoked_at IS NOT NULL OR NEW.revoked_by_id IS NOT NULL
       OR NEW.last_used_at IS NOT NULL OR NEW.last_ip IS NOT NULL THEN
      RAISE EXCEPTION 'KIOSK_LOGIN_FRESH: a login starts active and unused'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.revoked_at IS NOT NULL THEN
    IF NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
       OR NEW.revoked_by_id IS DISTINCT FROM OLD.revoked_by_id THEN
      RAISE EXCEPTION 'KIOSK_LOGIN_STAYS_REVOKED: a revoked login stays revoked, as it was'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.revoked_at IS NOT NULL OR NEW.revoked_by_id IS NOT NULL THEN
    IF NOT ((v_me IS NOT NULL AND NEW.revoked_by_id IS NOT DISTINCT FROM v_me)
            OR (NEW.revoked_by_id IS NULL AND (v_job OR v_login IS NOT DISTINCT FROM OLD.id))) THEN
      RAISE EXCEPTION 'KIOSK_LOGIN_REVOKER: a login is revoked by the signed person as themself, by a job or by itself (naming no one)'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF (NEW.last_used_at IS DISTINCT FROM OLD.last_used_at OR NEW.last_ip IS DISTINCT FROM OLD.last_ip)
     AND NOT (v_job OR v_login IS NOT DISTINCT FROM OLD.id) THEN
    RAISE EXCEPTION 'KIOSK_LOGIN_USE: a use is recorded by the login itself or a job'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION kiosk_credentials_guard() FROM PUBLIC;
DROP TRIGGER IF EXISTS kiosk_credentials_guard ON kiosk_credentials;
CREATE TRIGGER kiosk_credentials_guard BEFORE INSERT OR UPDATE ON kiosk_credentials
  FOR EACH ROW EXECUTE FUNCTION kiosk_credentials_guard();

-- ───────────────────────────── kiosk_credentials: CHECKs ─────────────────────────────
-- A revocation may name no one (a job's, or the login's own); a revoker never without one.
ALTER TABLE kiosk_credentials DROP CONSTRAINT IF EXISTS kiosk_credentials_revoked;
ALTER TABLE kiosk_credentials
  ADD CONSTRAINT kiosk_credentials_revoked CHECK (revoked_by_id IS NULL OR revoked_at IS NOT NULL);
-- The name: the zod schema's marks too (Arabic letter mark, LRM, RLM, the line and paragraph
-- separators, the byte-order mark), as KIOSK_LOGIN_NAME_RE.
ALTER TABLE kiosk_credentials DROP CONSTRAINT IF EXISTS kiosk_credentials_name;
ALTER TABLE kiosk_credentials
  ADD CONSTRAINT kiosk_credentials_name
    CHECK (char_length(name) BETWEEN 1 AND 60 AND name = btrim(name) AND name ~ '\S'
      AND name !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]');

-- ───────────────────────────── kiosk_store_punches, kiosk_seen ─────────────────────────────
-- The login comes from the signed context (app_current_kiosk_credential_id(), a kiosk login's
-- context only), never an argument: 9c's draft took it as p_credential_id, which any context
-- without a person could fill with any active login's id. Back to 9a's arguments.
-- * A person's request (the person signed, 9b-2): as before.
-- * A kiosk login's request (the institute and the login signed, no person): the login must be an
--   active one (not revoked) of p_device_id, read under the kiosk's lock (revoking takes it too);
--   otherwise 42501 KIOSK_LOGIN_REFUSED.
-- * Anything else (a job's context, none): 42501 KIOSK_NO_CONTEXT.
-- Everything else is 9a's body unchanged. Dropped and created as jantrik_ingest, so it owns them
-- and its own REVOKE and GRANT hold: EXECUTE for jantrik_app only, search_path pinned.
SET ROLE jantrik_ingest;

DROP FUNCTION IF EXISTS kiosk_store_punches(uuid, timestamptz, jsonb, uuid);
DROP FUNCTION IF EXISTS kiosk_seen(uuid, timestamptz, uuid);
DROP FUNCTION IF EXISTS kiosk_store_punches(uuid, timestamptz, jsonb);
DROP FUNCTION IF EXISTS kiosk_seen(uuid, timestamptz);

CREATE FUNCTION kiosk_store_punches(p_device_id uuid, p_now timestamptz, p_rows jsonb)
RETURNS TABLE (u text, t timestamp, stored boolean, flags text[])
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := (SELECT public.app_current_tenant_id());
  v_user uuid := (SELECT public.app_current_user_id());
  v_login uuid := (SELECT public.app_current_kiosk_credential_id());
  v_zone text;
  v_start time;
  v_end time;
  v_cap int;
  v_bad int;
  v_result jsonb;
  v_last timestamptz;
  v_dropped int;
BEGIN
  -- A person's request (9b-2), or a kiosk login's (9c: its institute and login signed, no
  -- person). Anything else (no institute, a job's context) is refused.
  IF v_tenant IS NULL OR (v_user IS NULL) = (v_login IS NULL) THEN
    RAISE EXCEPTION 'KIOSK_NO_CONTEXT' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'KIOSK_BAD_ROWS' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_now IS NULL OR NOT isfinite(p_now) OR p_now > now() + interval '1 minute' THEN
    RAISE EXCEPTION 'KIOSK_BAD_NOW' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF jsonb_array_length(p_rows) > 50 THEN
    RAISE EXCEPTION 'KIOSK_TOO_MANY_ROWS' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Each element's shape, from the JSON itself, before any cast: a check that is not true (NULL
  -- included) makes the element bad. Then its time must be a real date (2026-13-01 is not).
  SELECT count(*) FILTER (
           WHERE (jsonb_typeof(e.value) = 'object'
                  AND jsonb_typeof(e.value -> 'u') = 'string'
                  AND (e.value ->> 'u') ~ '^[1-9][0-9]{2,8}$'
                  AND jsonb_typeof(e.value -> 't') = 'string'
                  AND (e.value ->> 't')
                        ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2} ([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]$'
                  AND jsonb_typeof(e.value -> 'd') = 'string'
                  AND (e.value ->> 'd') IN ('IN', 'OUT')) IS NOT TRUE)
    INTO v_bad
  FROM jsonb_array_elements(p_rows) AS e(value);
  IF v_bad = 0 THEN
    BEGIN
      PERFORM (e.value ->> 't')::timestamp FROM jsonb_array_elements(p_rows) AS e(value);
    EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
      v_bad := 1;
    END;
  END IF;
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'KIOSK_BAD_ROW' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- The institute's status and its ATTENDANCE module are the request's checks, as for the import:
  -- every request transaction (request-transaction.service.ts) and @RequireModule('ATTENDANCE').
  SELECT tn.timezone, coalesce(s.device_hours_start, '05:00'), coalesce(s.device_hours_end, '20:00'),
         coalesce(s.device_max_punches_per_minute, 60)
    INTO v_zone, v_start, v_end, v_cap
  FROM public.attendance_devices d
  JOIN public.tenants tn ON tn.id = d.tenant_id
  LEFT JOIN public.attendance_settings s ON s.tenant_id = d.tenant_id
  WHERE d.tenant_id = v_tenant AND d.id = p_device_id AND d.is_active AND d.kind = 'KIOSK'
  FOR NO KEY UPDATE OF d;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'KIOSK_DEVICE_NOT_FOUND' USING ERRCODE = 'no_data_found';
  END IF;
  -- A kiosk login's request: its login must be an active one of this kiosk (read under the
  -- kiosk's lock, which switching the kiosk off or revoking a login waits for).
  IF v_login IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.kiosk_credentials c
       WHERE c.tenant_id = v_tenant AND c.id = v_login AND c.device_id = p_device_id
         AND c.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'KIOSK_LOGIN_REFUSED' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- The window, in the institute's zone (the shapes above make every cast below exact).
  SELECT count(*) FILTER (
           WHERE (x.t AT TIME ZONE v_zone) < p_now - interval '12 hours'
              OR (x.t AT TIME ZONE v_zone) > p_now + interval '1 minute')
    INTO v_bad
  FROM jsonb_to_recordset(p_rows) AS x(t timestamp(0));
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'KIOSK_BAD_ROW' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Each row's fate in one statement, as ingest_store_punches decides an upload's:
  --   * a punch of that ID and second already stored: a duplicate;
  --   * the first copy in this call: c = the kiosk's punches stored in its minute + the first
  --     copies before it in that minute; c >= 5N drops it, N <= c < 5N stores it with BURST;
  --   * a later copy in this call: a duplicate of the first, or dropped with it.
  WITH r AS (
    SELECT e.ord, x.u, x.t, x.d::public.punch_direction AS d,
           date_trunc('minute', x.t) AS minute,
           CASE WHEN x.t::time < v_start OR x.t::time > v_end
                THEN ARRAY['OUTSIDE_HOURS'] ELSE '{}'::text[] END AS f
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e(value, ord)
    CROSS JOIN LATERAL jsonb_to_record(e.value) AS x(u text, t timestamp(0), d text)
  ), per_minute AS (
    SELECT date_trunc('minute', p.device_time) AS minute, count(*) AS n
    FROM public.device_punches p
    WHERE p.tenant_id = v_tenant AND p.device_id = p_device_id
      AND p.device_time >= (SELECT min(r.minute) FROM r)
      AND p.device_time < (SELECT max(r.minute) FROM r) + interval '1 minute'
    GROUP BY 1
  ), seen AS (
    SELECT r.*, coalesce(pm.n, 0) AS n, p.flags AS stored_flags,
           p.device_time IS NOT NULL AS stored_before,
           row_number() OVER (PARTITION BY r.u, r.t ORDER BY r.ord) AS copy
    FROM r
    LEFT JOIN per_minute pm ON pm.minute = r.minute
    LEFT JOIN public.device_punches p
      ON p.tenant_id = v_tenant AND p.device_id = p_device_id
     AND p.device_user_id = r.u AND p.device_time = r.t
  ), counted AS (
    SELECT s.*,
           CASE WHEN NOT s.stored_before AND s.copy = 1
                THEN s.n - 1 + count(*) FILTER (WHERE NOT s.stored_before AND s.copy = 1)
                                 OVER (PARTITION BY s.minute ORDER BY s.ord) END AS in_minute
    FROM seen s
  ), fate AS (
    SELECT k.*,
           CASE WHEN k.stored_before THEN 'DUPLICATE'
                WHEN max(k.in_minute) OVER (PARTITION BY k.u, k.t) >= 5 * v_cap THEN 'DROPPED'
                WHEN k.copy > 1 THEN 'DUPLICATE'
                ELSE 'STORE' END AS fate
    FROM counted k
  ), ins AS (
    INSERT INTO public.device_punches (id, tenant_id, device_id, device_user_id, device_time,
                                       punched_at, local_date, received_at, verify_type, state,
                                       direction, flags)
    SELECT public.ingest_uuid7(p_now), v_tenant, p_device_id, o.u, o.t, o.t AT TIME ZONE v_zone,
           o.t::date, p_now, 4, CASE WHEN o.d = 'IN' THEN 0 ELSE 1 END, o.d,
           o.f || CASE WHEN o.in_minute >= v_cap THEN ARRAY['BURST'] ELSE '{}'::text[] END
    FROM fate o
    WHERE o.fate = 'STORE'
    ORDER BY o.ord
    ON CONFLICT (tenant_id, device_id, device_user_id, device_time) DO NOTHING
    RETURNING device_user_id, device_time, flags
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
             'u', o.u, 't', o.t,
             'stored', o.fate = 'STORE' AND i.device_time IS NOT NULL,
             'flags', CASE WHEN i.device_time IS NOT NULL THEN to_jsonb(i.flags)
                           WHEN o.stored_before THEN to_jsonb(o.stored_flags) END)
           ORDER BY o.ord), '[]'::jsonb),
         max(o.t AT TIME ZONE v_zone) FILTER (WHERE o.fate = 'STORE' AND i.device_time IS NOT NULL),
         count(*) FILTER (WHERE o.fate = 'DROPPED')
    INTO v_result, v_last, v_dropped
  FROM fate o
  LEFT JOIN ins i ON i.device_user_id = o.u AND i.device_time = o.t;

  UPDATE public.attendance_devices d
  SET last_seen_at = p_now,
      last_punch_at = greatest(d.last_punch_at, v_last),
      last_flood_at = CASE WHEN v_dropped > 0 THEN p_now ELSE d.last_flood_at END,
      last_flood_dropped = CASE WHEN v_dropped > 0 THEN v_dropped ELSE d.last_flood_dropped END
  WHERE d.tenant_id = v_tenant AND d.id = p_device_id;

  RETURN QUERY
  SELECT x.u, x.t, x.stored, x.flags
  FROM jsonb_array_elements(v_result) WITH ORDINALITY AS e(value, ord)
  CROSS JOIN LATERAL jsonb_to_record(e.value) AS x(u text, t timestamp, stored boolean, flags text[])
  ORDER BY e.ord;
END $$;

CREATE FUNCTION kiosk_seen(p_device_id uuid, p_now timestamptz)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_tenant uuid := (SELECT public.app_current_tenant_id());
  v_user uuid := (SELECT public.app_current_user_id());
  v_login uuid := (SELECT public.app_current_kiosk_credential_id());
BEGIN
  -- A person's request (9b-2), or a kiosk login's (9c: its institute and login signed, no
  -- person). Anything else (no institute, a job's context) is refused.
  IF v_tenant IS NULL OR (v_user IS NULL) = (v_login IS NULL) THEN
    RAISE EXCEPTION 'KIOSK_NO_CONTEXT' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_now IS NULL OR NOT isfinite(p_now) OR p_now > now() + interval '1 minute' THEN
    RAISE EXCEPTION 'KIOSK_BAD_NOW' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- A kiosk login's request: its login must be an active one of this kiosk.
  IF v_login IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.kiosk_credentials c
       WHERE c.tenant_id = v_tenant AND c.id = v_login AND c.device_id = p_device_id
         AND c.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'KIOSK_LOGIN_REFUSED' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE public.attendance_devices d
  SET last_seen_at = p_now
  WHERE d.tenant_id = v_tenant AND d.id = p_device_id AND d.is_active AND d.kind = 'KIOSK';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'KIOSK_DEVICE_NOT_FOUND' USING ERRCODE = 'no_data_found';
  END IF;
END $$;

REVOKE ALL ON FUNCTION kiosk_store_punches(uuid, timestamptz, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kiosk_store_punches(uuid, timestamptz, jsonb) TO jantrik_app;
REVOKE ALL ON FUNCTION kiosk_seen(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kiosk_seen(uuid, timestamptz) TO jantrik_app;

RESET ROLE;
