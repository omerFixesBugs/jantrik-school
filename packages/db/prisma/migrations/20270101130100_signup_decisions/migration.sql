-- The platform's sign-up pages (self-serve step 6c, docs/plans/self-serve-saas.md → "Part 2 as
-- built: the platform side (6c)", SS-6c.1 to SS-6c.11; Tier C). The SMS purpose is
-- 20270101130000_signup_decision_sms_purpose, applied first.
--
-- A platform admin decides a sign-up request that waits (APPROVAL mode, or a cap: SS-6a.12),
-- grants a phone another trial, and lists the requests. Every function here is a definer owned by
-- jantrik_platform, EXECUTE for jantrik_platform_app only (granted before OWNER TO), pinned
-- (pg_temp last); the admin's need a live session (app_current_platform_admin_id) and audit in
-- platform_audit_logs; those that lock refuse a transaction that is not READ COMMITTED (MD-31),
-- and lock before they read. None takes the modules, the trial or a status from its caller: an
-- approval moves the request on, and 6a's steps make the institute from the request row.
--   * signup_requests: who decided and when (decided_at, decided_by), the reject reason, and who
--     granted another trial and why (trial_released_by, trial_release_reason); CHECKs pin them
--     (only a queued request is decided, and a queued one goes on only by an approval).
--   * signup_request_view(id) made again in place (invoker, its grant kept): + decidedAt, so the
--     steps know an approved request (its SMS, SS-6c.5).
--   * platform_list_signup_requests(state, institute, offset, limit) (SS-6c.3): one page, newest
--     first; the phone masked here, so no whole phone leaves for the list.
--   * platform_approve_signup(request, slug, ip) (SS-6c.4): under the open's lock, a waiting
--     request whose type is still active and whose link name (or the admin's new one) nobody has
--     or holds becomes RECEIVED with its institute's id; audited SIGNUP_APPROVED.
--   * platform_reject_signup(request, reason, ip) (SS-6c.6): REJECTED with its reason, the phone
--     cleared (returned once, for the SMS), the link name free; audited SIGNUP_REJECTED.
--   * platform_release_signup_trial(request, reason, ip) (SS-6c.7): a COMPLETED request no longer
--     holds its phone; audited SIGNUP_TRIAL_RELEASED.
--   * platform_signup_slug_held(slug) (SS-6c.9): whether a live request holds a link name, for the
--     admin's create.
--   * platform_system_signup_released(phone hash) (SS-6c.7): the institutes of the phone's released
--     requests, which the API's owner check passes over (no session: the public sign-up asks).
--   * platform_sms_logs: a decision's SMS row keeps the phone masked, and only so (SS-6c.5).
--   * platform_get_settings made again in place: + signupMode, signupDailyCap (SS-6c.1).
--   * platform_system_signup_sweep made again in place: the 90 days' forgetting also clears
--     another trial's reason (otherwise 20270101120100's, word for word).
--   * platform_list_institutes made again in place (SS-6c.8): + the self-serve filters TODAY and
--     NO_PLAN; otherwise word for word 20261231140000's:
--       diff <(sed -n '/^CREATE OR REPLACE FUNCTION platform_list_institutes(/,/^\$\$;/p' \
--                20261231140000_billing_unpaid_grace/migration.sql) \
--            <(sed -n '/^CREATE OR REPLACE FUNCTION platform_list_institutes(/,/^\$\$;/p' \
--                20270101130100_signup_decisions/migration.sql)
-- Deploy: every changed function keeps its signature; the previous release runs none of the new
-- ones.

-- ─────────────────────────── The decisions' columns ───────────────────────────
-- AlterTable
ALTER TABLE "signup_requests" ADD COLUMN     "decided_at" TIMESTAMPTZ(3),
ADD COLUMN     "decided_by" UUID,
ADD COLUMN     "reject_reason" TEXT,
ADD COLUMN     "trial_release_reason" TEXT,
ADD COLUMN     "trial_released_by" UUID;

-- decided_by and trial_released_by are platform admins' ids (no foreign key, as the rest of the
-- row: it outlives nothing it names). A waiting request is undecided; only a queued one is ever
-- decided, and a queued one goes on only by an approval (review round 1: 6a's submit writes a
-- queued request PENDING_APPROVAL and any other RECEIVED, undecided; approve and reject decide a
-- waiting one; the sweep abandons or deletes, the forgetting clears names, none decides); a
-- REJECTED one was decided with a reason (only an admin rejects, SS-6c.6); a released one is
-- COMPLETED with who, and why until the person is forgotten (the 90 days' forgetting clears the
-- reason, free text, and keeps when and who; the audit keeps the reason).
ALTER TABLE "signup_requests"
  ADD CONSTRAINT signup_requests_decided CHECK ((decided_at IS NULL) = (decided_by IS NULL)),
  ADD CONSTRAINT signup_requests_waiting_undecided CHECK (
    state <> 'PENDING_APPROVAL' OR decided_at IS NULL),
  ADD CONSTRAINT signup_requests_decision_queued CHECK (
    decided_at IS NULL OR queued_reason IS NOT NULL),
  ADD CONSTRAINT signup_requests_queued_decided CHECK (
    queued_reason IS NULL OR decided_at IS NOT NULL
    OR state NOT IN ('RECEIVED', 'USER_READY', 'INSTITUTE_READY', 'COMPLETED')),
  ADD CONSTRAINT signup_requests_rejected CHECK (
    CASE WHEN state = 'REJECTED'
         THEN decided_at IS NOT NULL AND reject_reason IS NOT NULL
              AND char_length(btrim(reject_reason)) BETWEEN 3 AND 500
         ELSE reject_reason IS NULL END),
  ADD CONSTRAINT signup_requests_released CHECK (
    CASE WHEN trial_released_at IS NULL
         THEN trial_released_by IS NULL AND trial_release_reason IS NULL
         WHEN forgotten_at IS NOT NULL
         THEN state = 'COMPLETED' AND trial_released_by IS NOT NULL
              AND trial_release_reason IS NULL
         ELSE state = 'COMPLETED' AND trial_released_by IS NOT NULL
              AND trial_release_reason IS NOT NULL
              AND char_length(btrim(trial_release_reason)) BETWEEN 3 AND 500 END);

-- ─────────────────────────── A decision's SMS, masked in the log ───────────────────────────
-- The SMS that says a request was approved or not (SS-6c.5, SS-6c.6) goes to a person who may
-- never have an account (a rejected one's phone is cleared from the request), so its
-- platform_sms_logs row keeps the phone masked, +8801dXXXXXddd, and only so (review round 1). An
-- OTP row either way, as 6a has it (a sign-up code's masked, a login code's whole); every other
-- row keeps the whole phone, as before. The API stores such a row's error with each run of 6 or
-- more digits masked (SmsProcessor, maskedError).
ALTER TABLE "platform_sms_logs"
  DROP CONSTRAINT platform_sms_logs_phone_bd_format,
  ADD CONSTRAINT platform_sms_logs_phone_bd_format CHECK (
    CASE WHEN purpose = 'SIGNUP_DECISION' THEN phone ~ '^\+8801[3-9]X{5}[0-9]{3}$'
         ELSE phone ~ '^\+8801[3-9][0-9]{8}$'
              OR (purpose = 'OTP' AND phone ~ '^\+8801[3-9]X{5}[0-9]{3}$') END);

-- ─────────────────────────── A request as the steps read it ───────────────────────────
-- 20270101120100's, + decidedAt: set when a platform admin approved it (SS-6c.4), so whichever run
-- registers it sends the approval's SMS (SS-6c.5). Made again in place by its owner (the
-- migrations' role): the signature and the grant (jantrik_platform only) are kept.
CREATE OR REPLACE FUNCTION signup_request_view(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT jsonb_build_object(
    'id', r.id, 'state', r.state, 'phone', r.phone, 'locale', r.locale,
    'ownerName', r.owner_name, 'instituteNameBn', r.institute_name_bn,
    'instituteNameEn', r.institute_name_en, 'instituteTypeKey', r.institute_type_key,
    'slug', r.slug, 'modules', to_jsonb(r.modules), 'studentCount', r.student_count,
    'userId', r.user_id, 'userCreated', r.user_created, 'instituteId', r.institute_id,
    'attempts', r.attempts, 'createdAt', r.created_at, 'decidedAt', r.decided_at)
  FROM public.signup_requests r WHERE r.id = p_id
$$;

-- ─────────────────────────── The requests page (SS-6c.3) ───────────────────────────
-- One page of requests, newest first. `p_state`: WAITING (PENDING_APPROVAL), UNFINISHED
-- (RECEIVED, USER_READY, INSTITUTE_READY), COMPLETED, REJECTED, ABANDONED; NULL: every state; any
-- other value: none. `p_institute`: that institute's requests only (its page, SS-6c.7). The phone
-- leaves masked (+8801dXXXXXddd, as a sign-up code's log row keeps it, SS-6a.26), never whole. The
-- request's names while it has them; the institute's own name (and link name) once it exists, so
-- a forgotten request (SS-6a.25) shows the institute, never the person. `slug_free`, for a waiting
-- request only: whether its link name passes the approval's check now (SS-6a.30: a hold lasts 7
-- days). `total` is the count before paging.
CREATE FUNCTION platform_list_signup_requests(p_state text, p_institute uuid, p_offset int,
                                              p_limit int)
RETURNS TABLE (id uuid, state text, queued_reason text, created_at timestamptz,
               updated_at timestamptz, completed_at timestamptz, decided_at timestamptz,
               decided_by_name text, reject_reason text, trial_released_at timestamptz,
               trial_released_by_name text, trial_release_reason text, institute_id uuid,
               institute_name text, institute_slug text, institute_name_bn text,
               institute_name_en text, type_key text, type_name_bn text, type_name_en text,
               slug text, modules text[], student_count int, terms_version text,
               phone_masked text, locale text, attempts int, last_error text,
               forgotten boolean, slug_free boolean, total bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  WITH page AS (
    SELECT r.*, count(*) OVER () AS total
    FROM public.signup_requests r
    -- The gate: it raises 'platform session required' without a live admin's session (a
    -- one-time filter, evaluated before the scan, so also when there is no row).
    WHERE public.app_current_platform_admin_id() IS NOT NULL
      AND (p_institute IS NULL OR r.institute_id = p_institute)
      AND (p_state IS NULL
           OR CASE p_state
                WHEN 'WAITING' THEN r.state = 'PENDING_APPROVAL'
                WHEN 'UNFINISHED' THEN r.state IN ('RECEIVED', 'USER_READY', 'INSTITUTE_READY')
                WHEN 'COMPLETED' THEN r.state = 'COMPLETED'
                WHEN 'REJECTED' THEN r.state = 'REJECTED'
                WHEN 'ABANDONED' THEN r.state = 'ABANDONED'
                ELSE false
              END)
    ORDER BY r.created_at DESC, r.id DESC
    OFFSET greatest(coalesce(p_offset, 0), 0)
    LIMIT least(greatest(coalesce(p_limit, 25), 1), 100)
  )
  SELECT p.id, p.state::text, p.queued_reason, p.created_at, p.updated_at, p.completed_at,
         p.decided_at, d.name, p.reject_reason, p.trial_released_at, rb.name,
         p.trial_release_reason, p.institute_id, t.name, t.slug, p.institute_name_bn,
         p.institute_name_en, p.institute_type_key, it.name_bn, it.name_en, p.slug,
         p.modules::text[], p.student_count, p.terms_version,
         CASE WHEN p.phone IS NULL THEN NULL
              ELSE substr(p.phone, 1, 6) || 'XXXXX' || right(p.phone, 3) END,
         p.locale::text, p.attempts, p.last_error, p.forgotten_at IS NOT NULL,
         CASE WHEN p.state = 'PENDING_APPROVAL' THEN NOT (
           EXISTS (SELECT 1 FROM public.tenants x WHERE x.slug = p.slug)
           OR EXISTS (SELECT 1 FROM public.signup_requests o
                      WHERE o.slug = p.slug AND o.id <> p.id
                        AND (o.state IN ('RECEIVED', 'USER_READY', 'INSTITUTE_READY')
                             OR (o.state = 'PENDING_APPROVAL'
                                 AND o.created_at > now() - interval '7 days'))))
         END,
         p.total
  FROM page p
  LEFT JOIN public.tenants t ON t.id = p.institute_id
  LEFT JOIN public.institute_types it ON it.key = p.institute_type_key
  LEFT JOIN public.platform_admins d ON d.id = p.decided_by
  LEFT JOIN public.platform_admins rb ON rb.id = p.trial_released_by
  ORDER BY p.created_at DESC, p.id DESC
$$;
REVOKE ALL ON FUNCTION platform_list_signup_requests(text, uuid, int, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_list_signup_requests(text, uuid, int, int)
  TO jantrik_platform_app;
ALTER FUNCTION platform_list_signup_requests(text, uuid, int, int) OWNER TO jantrik_platform;

-- ─────────────────────────── Approve (SS-6c.4) ───────────────────────────
-- A waiting request goes on: RECEIVED with the id its institute will get, so the steps (the
-- approval's after its commit, the nightly job's, or the person's own retry) make it from the row
-- as a submit does (SS-6a.7): the person, the institute with the picked modules and CORE, its
-- owner ACTIVE, the trial. Under the open's lock (platform_system_signup_open), so the link
-- name's check and the change are one decision against every sign-up: the name (the request's, or
-- `p_slug`, the admin's pick, a valid link name) must be no institute's and held by no other live
-- request (unfinished, or waiting under 7 days: the open's rule, SS-6a.14), else SLUG_TAKEN and
-- nothing changes (a hold lasts 7 days, SS-6a.30, B-N5). The type must still be active. Then the
-- request's row, locked: only a waiting one (two admins at once: the second finds it RECEIVED,
-- PLATFORM_SIGNUP_NOT_WAITING). The modules, the students and the type come from the row; the
-- admin chooses only the link name. An older Terms version is accepted (default, owner to
-- confirm): the audit row keeps the one accepted. Returns the request as the steps read it (the
-- API checks the phone's institutes before its commit: one trial per phone).
CREATE FUNCTION platform_approve_signup(p_request_id uuid, p_slug text, p_ip text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  r record;
  v_slug text;
  v_institute uuid := gen_random_uuid();
BEGIN
  IF v_admin IS NULL THEN RAISE EXCEPTION 'PLATFORM_SESSION_REQUIRED'; END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: sign-ups are approved under READ COMMITTED only';
  END IF;
  -- A link name as the open takes one (RESERVED_SLUGS in @jantrik/shared, the same list).
  IF p_slug IS NOT NULL
     AND (char_length(p_slug) NOT BETWEEN 3 AND 40 OR p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
          OR p_slug IN ('admin', 'api', 'app', 'assets', 'docs', 'help', 'jantrik', 'login', 'mail',
                        'platform', 'setup', 'static', 'status', 'support', 'www')) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_SLUG';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('signup_requests:open', 0));
  SELECT s.id, s.state::text AS state, s.slug, s.institute_type_key, s.modules,
         s.student_count, s.terms_version, s.queued_reason
  INTO r
  FROM public.signup_requests s WHERE s.id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  IF r.state <> 'PENDING_APPROVAL' THEN RAISE EXCEPTION 'PLATFORM_SIGNUP_NOT_WAITING'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.institute_types t
                 WHERE t.key = r.institute_type_key AND t.is_active) THEN
    RAISE EXCEPTION 'PLATFORM_SIGNUP_TYPE_GONE';
  END IF;
  v_slug := coalesce(p_slug, r.slug);
  IF EXISTS (SELECT 1 FROM public.tenants t WHERE t.slug = v_slug)
     OR EXISTS (SELECT 1 FROM public.signup_requests o
                WHERE o.slug = v_slug AND o.id <> r.id
                  AND (o.state IN ('RECEIVED', 'USER_READY', 'INSTITUTE_READY')
                       OR (o.state = 'PENDING_APPROVAL'
                           AND o.created_at > now() - interval '7 days'))) THEN
    RAISE EXCEPTION 'PLATFORM_SLUG_TAKEN';
  END IF;
  UPDATE public.signup_requests
  SET state = 'RECEIVED', slug = v_slug, institute_id = v_institute, decided_at = now(),
      decided_by = v_admin, updated_at = now()
  WHERE id = r.id;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, entity, entity_id, details,
                                          ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'SIGNUP_APPROVED', 'signup_request', r.id::text,
          jsonb_build_object('slug', v_slug,
                             'slugBefore', CASE WHEN v_slug <> r.slug THEN r.slug END,
                             'instituteType', r.institute_type_key,
                             'modules', to_jsonb(r.modules), 'studentCount', r.student_count,
                             'termsVersion', r.terms_version, 'queuedReason', r.queued_reason,
                             'instituteId', v_institute),
          p_ip);
  RETURN public.signup_request_view(r.id);
END $$;
REVOKE ALL ON FUNCTION platform_approve_signup(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_approve_signup(uuid, text, text) TO jantrik_platform_app;
ALTER FUNCTION platform_approve_signup(uuid, text, text) OWNER TO jantrik_platform;

-- ─────────────────────────── Reject (SS-6c.6) ───────────────────────────
-- A waiting request is REJECTED with the admin's reason (3 to 500 characters; kept with the row
-- until its deletion 90 days on, SS-6a.15, and in the audit, never sent to the person): its phone
-- is cleared and its link name is free. Returns the phone and the language once, for the SMS
-- that says it was not approved; nothing else reads the phone. Only a waiting request (two
-- admins at once: the second PLATFORM_SIGNUP_NOT_WAITING).
CREATE FUNCTION platform_reject_signup(p_request_id uuid, p_reason text, p_ip text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  r record;
BEGIN
  IF v_admin IS NULL THEN RAISE EXCEPTION 'PLATFORM_SESSION_REQUIRED'; END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: sign-ups are rejected under READ COMMITTED only';
  END IF;
  IF p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION 'PLATFORM_REASON_REQUIRED';
  END IF;
  SELECT s.id, s.state::text AS state, s.phone, s.locale::text AS locale, s.slug,
         s.queued_reason
  INTO r
  FROM public.signup_requests s WHERE s.id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  IF r.state <> 'PENDING_APPROVAL' THEN RAISE EXCEPTION 'PLATFORM_SIGNUP_NOT_WAITING'; END IF;
  UPDATE public.signup_requests
  SET state = 'REJECTED', phone = NULL, reject_reason = btrim(p_reason), decided_at = now(),
      decided_by = v_admin, updated_at = now()
  WHERE id = r.id;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, entity, entity_id, details,
                                          ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'SIGNUP_REJECTED', 'signup_request', r.id::text,
          jsonb_build_object('reason', btrim(p_reason), 'slug', r.slug,
                             'queuedReason', r.queued_reason),
          p_ip);
  RETURN jsonb_build_object('phone', r.phone, 'locale', r.locale);
END $$;
REVOKE ALL ON FUNCTION platform_reject_signup(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_reject_signup(uuid, text, text) TO jantrik_platform_app;
ALTER FUNCTION platform_reject_signup(uuid, text, text) OWNER TO jantrik_platform;

-- ─────────────────────────── Another trial (SS-6c.7) ───────────────────────────
-- A COMPLETED request no longer holds its phone (signup_requests_one_live_per_phone skips a
-- released one): the phone may sign up again, once. The admin's reason (3 to 500 characters) is
-- kept on the request until its person is forgotten (90 days after it completed, the sweep), and
-- in the audit; a request forgotten already keeps it in the audit only. Only a completed request
-- not released yet (a waiting one is approved or rejected; an unfinished one is being finished):
-- else PLATFORM_SIGNUP_NOT_RELEASABLE.
CREATE FUNCTION platform_release_signup_trial(p_request_id uuid, p_reason text, p_ip text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  r record;
BEGIN
  IF v_admin IS NULL THEN RAISE EXCEPTION 'PLATFORM_SESSION_REQUIRED'; END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: trials are released under READ COMMITTED only';
  END IF;
  IF p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION 'PLATFORM_REASON_REQUIRED';
  END IF;
  SELECT s.id, s.state::text AS state, s.trial_released_at, s.institute_id, s.slug,
         s.forgotten_at INTO r
  FROM public.signup_requests s WHERE s.id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  IF r.state <> 'COMPLETED' OR r.trial_released_at IS NOT NULL THEN
    RAISE EXCEPTION 'PLATFORM_SIGNUP_NOT_RELEASABLE';
  END IF;
  UPDATE public.signup_requests
  SET trial_released_at = now(), trial_released_by = v_admin,
      trial_release_reason = CASE WHEN r.forgotten_at IS NULL THEN btrim(p_reason) END,
      updated_at = now()
  WHERE id = r.id;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'SIGNUP_TRIAL_RELEASED', r.institute_id,
          'signup_request', r.id::text,
          jsonb_build_object('reason', btrim(p_reason), 'slug', r.slug), p_ip);
END $$;
REVOKE ALL ON FUNCTION platform_release_signup_trial(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_release_signup_trial(uuid, text, text) TO jantrik_platform_app;
ALTER FUNCTION platform_release_signup_trial(uuid, text, text) OWNER TO jantrik_platform;

-- ─────────────────────────── A held link name (SS-6c.9) ───────────────────────────
-- Whether a live sign-up request holds the link name (unfinished, or waiting for approval under
-- 7 days: the open's rule, SS-6a.14), for the admin's create: it refuses a held name, so a later
-- approval does not fail on it. Nothing else of the request.
CREATE FUNCTION platform_signup_slug_held(p_slug text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  -- The gate: app_current_platform_admin_id() raises 'platform session required'
  -- (insufficient_privilege) without a live admin's session; its value is not needed here.
  PERFORM public.app_current_platform_admin_id();
  RETURN EXISTS (SELECT 1 FROM public.signup_requests r
                 WHERE r.slug = p_slug
                   AND (r.state IN ('RECEIVED', 'USER_READY', 'INSTITUTE_READY')
                        OR (r.state = 'PENDING_APPROVAL'
                            AND r.created_at > now() - interval '7 days')));
END $$;
REVOKE ALL ON FUNCTION platform_signup_slug_held(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_signup_slug_held(text) TO jantrik_platform_app;
ALTER FUNCTION platform_signup_slug_held(text) OWNER TO jantrik_platform;

-- ─────────────────────────── The released phone's institutes (SS-6c.7) ───────────────────────────
-- The institutes of the phone's COMPLETED requests a platform admin released, oldest first: the
-- API's owner check ("sign in instead", SS-6a.13) passes over them, so another trial granted to a
-- phone that still owns its first institute can be used. Any other institute the phone owns still
-- sends it to sign in. Nothing else of the requests. A hash that is not one is a bug.
CREATE FUNCTION platform_system_signup_released(p_phone_hash text) RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF p_phone_hash IS NULL OR p_phone_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'PLATFORM_BAD_SIGNUP';
  END IF;
  RETURN ARRAY(SELECT r.institute_id FROM public.signup_requests r
               WHERE r.phone_hash = p_phone_hash AND r.state = 'COMPLETED'
                 AND r.trial_released_at IS NOT NULL
               ORDER BY r.completed_at, r.id);
END $$;
REVOKE ALL ON FUNCTION platform_system_signup_released(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_system_signup_released(text) TO jantrik_platform_app;
ALTER FUNCTION platform_system_signup_released(text) OWNER TO jantrik_platform;

-- ─────────────────────────── Replaced in place by their owner ───────────────────────────
-- (the signatures, grants and settings are kept)
SET ROLE jantrik_platform;

-- The settings (20261231120000's), + the sign-up's mode and daily cap (SS-6c.1).
CREATE OR REPLACE FUNCTION platform_get_settings() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT jsonb_build_object(
    'smsCostPerSegmentPaisa', s.sms_cost_per_segment_paisa,
    'monthlyMinimumPaisa', s.monthly_minimum_paisa,
    'billingModels', s.billing_models,
    'trialDays', s.trial_days,
    'trialSmsDailyCap', s.trial_sms_daily_cap,
    'bkashNumber', s.bkash_number,
    'signupMode', s.signup_mode,
    'signupDailyCap', s.signup_daily_cap,
    'updatedAt', s.updated_at, 'updatedBy', a.name,
    'modulePrices', (SELECT jsonb_agg(jsonb_build_object('module', k.key,
                                                         'unitPaisa', coalesce(p.unit_paisa, 0),
                                                         'updatedAt',
                                                           CASE WHEN p.updated_by_id IS NULL
                                                                THEN NULL ELSE p.updated_at END,
                                                         'updatedBy', pa.name)
                                      ORDER BY k.key)
                     FROM unnest(enum_range(NULL::public.module_key)) AS k (key)
                     LEFT JOIN public.platform_module_prices p ON p.module_key = k.key
                     LEFT JOIN public.platform_admins pa ON pa.id = p.updated_by_id))
  FROM public.platform_settings s
  LEFT JOIN public.platform_admins a ON a.id = s.updated_by_id
  WHERE s.id = 1 AND public.app_current_platform_admin_id() IS NOT NULL
$$;

-- The institute list (SS-6c.8): 20261231140000's, + `p_self_serve` TODAY (a self-serve institute
-- made today, in its own time zone: "signed up today") and NO_PLAN (a self-serve institute, not a
-- deleted one's tombstone, with no plan row, or one with no plan name, no trial end and no
-- owner's choice: "self-serve, no plan", which the nightly sign-up job should finish, SS-6a.11).
CREATE OR REPLACE FUNCTION platform_list_institutes(p_search text, p_type text, p_status text, p_plan text,
                                         p_trial_ended boolean, p_overdue boolean, p_offset int,
                                         p_limit int, p_self_serve text DEFAULT NULL)
RETURNS TABLE (id uuid, name text, slug text, type_key text, type_name_bn text, type_name_en text,
               status text, plan_name text, trial_ends_on date, created_at timestamptz,
               owner_name text, owner_name_bn text, owner_phone text, owner_status text,
               owner_invited_at timestamptz, active_students bigint, sms_this_month bigint,
               overdue_count bigint, overdue_paisa bigint, total bigint, origin text,
               exit_kind text, exit_delete_after date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  WITH q AS (
    SELECT CASE WHEN nullif(btrim(p_search), '') IS NULL THEN NULL
                ELSE '%' || replace(replace(replace(btrim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%'
           END AS pattern
  ), page AS (
    SELECT t.id, t.name, t.slug, it.key AS type_key, it.name_bn AS type_name_bn,
           it.name_en AS type_name_en, t.status::text AS status, s.plan_name, s.trial_ends_on,
           t.created_at, t.timezone, t.origin::text AS origin, x.kind::text AS exit_kind,
           x.delete_after AS exit_delete_after, count(*) OVER () AS total
    FROM public.tenants t
    JOIN public.institute_types it ON it.id = t.institute_type_id
    LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
    -- The open exit (at most one: tenant_exits_one_open), not purged.
    LEFT JOIN public.tenant_exits x
      ON x.institute_id = t.id AND x.cancelled_at IS NULL AND x.deleted_at IS NULL
    CROSS JOIN q
    WHERE public.app_current_platform_admin_id() IS NOT NULL
      AND (q.pattern IS NULL OR t.name ILIKE q.pattern OR t.slug ILIKE q.pattern)
      AND (p_type IS NULL OR it.key = p_type)
      AND (p_status IS NULL OR t.status::text = p_status)
      AND (p_plan IS NULL OR s.plan_name = p_plan)
      AND (NOT coalesce(p_trial_ended, false)
           OR (t.status = 'TRIAL' AND s.trial_ends_on < (now() AT TIME ZONE t.timezone)::date))
      AND (NOT coalesce(p_overdue, false)
           OR EXISTS (SELECT 1 FROM public.platform_invoices i
                      WHERE i.tenant_id = t.id AND i.status = 'ISSUED'
                        AND i.due_on < (now() AT TIME ZONE t.timezone)::date))
      AND (p_self_serve IS NULL
           OR (t.origin = 'SELF_SERVE'
               AND CASE p_self_serve
                     WHEN 'ALL' THEN true
                     WHEN 'TRIAL' THEN t.status = 'TRIAL'
                     WHEN 'LAPSED' THEN x.kind IS NOT DISTINCT FROM 'TRIAL_LAPSED'
                     WHEN 'UNPAID' THEN x.kind IS NOT DISTINCT FROM 'UNPAID'
                     WHEN 'PAST_DELETE' THEN coalesce(x.kind IN ('TRIAL_LAPSED', 'UNPAID'), false)
                       AND x.delete_after < (now() AT TIME ZONE t.timezone)::date
                     WHEN 'TODAY' THEN (t.created_at AT TIME ZONE t.timezone)::date
                       = (now() AT TIME ZONE t.timezone)::date
                     WHEN 'NO_PLAN' THEN t.status <> 'DELETED'
                       AND (s.tenant_id IS NULL
                            OR (s.plan_name IS NULL AND s.trial_ends_on IS NULL
                                AND s.subscribed_at IS NULL))
                     ELSE false
                   END))
    ORDER BY t.created_at DESC, t.id DESC
    OFFSET greatest(coalesce(p_offset, 0), 0)
    LIMIT least(greatest(coalesce(p_limit, 25), 1), 100)
  )
  SELECT p.id, p.name, p.slug, p.type_key, p.type_name_bn, p.type_name_en, p.status, p.plan_name,
         p.trial_ends_on, p.created_at, o.name, o.name_bn, o.phone, o.status, o.invited_at,
         (SELECT count(*) FROM public.students st
          WHERE st.tenant_id = p.id AND st.status = 'ACTIVE' AND st.deleted_at IS NULL),
         (SELECT count(*) FROM public.sms_logs l
          WHERE l.tenant_id = p.id AND l.status IN ('QUEUED', 'SENT')
            AND l.local_date >= date_trunc('month', now() AT TIME ZONE p.timezone)::date),
         b.overdue_count, b.overdue_paisa,
         p.total, p.origin, p.exit_kind, p.exit_delete_after
  FROM page p
  LEFT JOIN LATERAL (
    -- The owner shown: an active one first, else the latest invitation.
    SELECT sp.name, sp.name_bn, sp.phone, m.status::text AS status, m.invited_at
    FROM public.memberships m
    LEFT JOIN public.staff_profiles sp ON sp.tenant_id = m.tenant_id AND sp.user_id = m.user_id
    WHERE m.tenant_id = p.id AND m.role = 'OWNER'
    ORDER BY (m.status = 'ACTIVE') DESC, m.invited_at DESC NULLS LAST, m.created_at
    LIMIT 1
  ) o ON true
  CROSS JOIN LATERAL (
    SELECT count(*) AS overdue_count, coalesce(sum(i.total_paisa - i.paid_paisa), 0) AS overdue_paisa
    FROM public.platform_invoices i
    WHERE i.tenant_id = p.id AND i.status = 'ISSUED'
      AND i.due_on < (now() AT TIME ZONE p.timezone)::date
  ) b
  ORDER BY p.created_at DESC, p.id DESC
$$;
-- The nightly sweep (20270101120100's), + the forgetting clears another trial's reason (free
-- text, review round 1; signup_requests_released): otherwise word for word, as
--   diff <(sed -n '/^CREATE FUNCTION platform_system_signup_sweep(/,/^END \$\$;/p' \
--            20270101120100_signup_functions/migration.sql) \
--        <(sed -n '/^CREATE OR REPLACE FUNCTION platform_system_signup_sweep(/,/^END \$\$;/p' \
--            20270101130100_signup_decisions/migration.sql)
-- shows.
CREATE OR REPLACE FUNCTION platform_system_signup_sweep() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_deleted int;
  v_expired int;
  v_forgotten int;
  v_unfinished jsonb;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: sign-ups are swept under READ COMMITTED only';
  END IF;
  WITH d AS (
    DELETE FROM public.signup_requests
    WHERE state IN ('REJECTED', 'ABANDONED') AND updated_at < now() - interval '90 days'
    RETURNING 1)
  SELECT count(*) INTO v_deleted FROM d;
  WITH a AS (
    UPDATE public.signup_requests
    SET state = 'ABANDONED', phone = NULL, last_error = 'NOT_DECIDED', updated_at = now()
    WHERE state = 'PENDING_APPROVAL' AND updated_at < now() - interval '90 days'
    RETURNING 1)
  SELECT count(*) INTO v_expired FROM a;
  WITH f AS (
    UPDATE public.signup_requests
    SET owner_name = NULL, institute_name_bn = NULL, institute_name_en = NULL, ip = NULL,
        user_id = NULL, trial_release_reason = NULL, forgotten_at = now(), updated_at = now()
    WHERE state = 'COMPLETED' AND forgotten_at IS NULL
      AND completed_at < now() - interval '90 days'
    RETURNING 1)
  SELECT count(*) INTO v_forgotten FROM f;
  SELECT coalesce(jsonb_agg(public.signup_request_view(u.id) ORDER BY u.updated_at, u.created_at,
                                                                      u.id),
                  '[]'::jsonb)
  INTO v_unfinished
  FROM (SELECT s.id, s.updated_at, s.created_at FROM public.signup_requests s
        WHERE s.state IN ('RECEIVED', 'USER_READY', 'INSTITUTE_READY')
          AND s.updated_at < now() - interval '15 minutes'
        ORDER BY s.updated_at, s.created_at, s.id
        LIMIT 200) u;
  RETURN jsonb_build_object('deleted', v_deleted, 'expired', v_expired,
                            'forgotten', v_forgotten, 'unfinished', v_unfinished);
END $$;

RESET ROLE;
