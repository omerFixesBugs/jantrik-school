-- Sign-up's functions (self-serve step 6a, docs/plans/self-serve-saas.md → "Part 2 as built:
-- sign-up, the server side (6a)", SS-6a.4 to SS-6a.15; Tier C). The table and the settings are
-- 20270101120000_signup_requests, applied first.
--
-- Every function here is a definer owned by jantrik_platform, EXECUTE for jantrik_platform_app
-- only (granted before OWNER TO), pinned (pg_temp last), READ COMMITTED only where it locks. The
-- system ones need no session and are pinned with their parameters in SYSTEM_PLATFORM
-- (schema-safety.test.ts); the settings function needs an admin's session.
--   * platform_system_signup_mode() (SS-6a.4): the setting, for the code and the submit.
--   * platform_system_signup_open(...) (SS-6a.7 step 1, SS-6a.12, SS-6a.13, SS-6a.14): writes the
--     proven request, or says why not. It takes the form's values only to record them in the
--     request: it sets no price, no status and no module of any institute.
--   * platform_system_signup_user(request, user, created) and
--     platform_system_signup_institute(request) (SS-6a.7 steps 2 and 3): how far it got; step 2
--     records whether it made the person (review round 1, A3).
--   * platform_system_signup_resumable(phone hash) (review round 1, A4): the institute of the
--     phone's unfinished request, for the API's owner check to pass over.
--   * signup_planned_slug() and the tenants insert policy app_insert_platform_origin made again
--     (SS-6a.7 step 3): a sign-up's institute is SELF_SERVE from its insert, so nothing ever
--     flips an origin (5a-5's commit-time count, SS-5a2.10, records its levels from the start);
--     made now (no later created_at) in Asia/Dhaka, the launch's only zone (review round 2, B):
--     signup_made_now(created_at, statement start), never a later Dhaka day (review round 3).
--   * platform_system_register_institute(request) (SS-6a.7 step 4, SS-6a.8): the trial from the
--     settings and the audit row. Its only parameter is the request: the
--     institute comes from the request, the modules from the institute, the trial from the
--     settings; never anything from the caller.
--   * platform_system_signup_failed(request, code) (SS-6a.7): a failed try, counted.
--   * platform_system_signup_sweep() (SS-6a.11): the nightly job's deletions, the people of
--     completed requests forgotten 90 days on (review round 1, B-S4), and its list of stopped
--     requests to finish.
--   * platform_system_admission_code(institute, day, phone, body, segments) (review round 1, A1;
--     round 2, A): a self-serve institute's admission code logged as it is issued, under the lock
--     its own SMS take, only while the day's SMS of every kind are under its plan's ceiling.
--   * platform_set_signup_settings(mode, cap, ip) (SS-6a.4, SS-6a.12): an admin's change, audited
--     as SETTINGS_SIGNUP (its form is step 6c's).
--   * billing_apply_subscription(…) made again (the security review of 6a, finding 3): an owner's
--     choice on /billing waits for the sign-up's registration (BILLING_CLOSED until it is
--     COMPLETED). Last in this file, with its diff against 20261231140000's.

-- ─────────────────────────── A request as the steps read it ───────────────────────────
-- Invoker rights, read in the caller's (jantrik_platform's functions); EXECUTE for jantrik_platform
-- only, as package_snapshot. The plain phone is in it while the request is unfinished: the steps
-- need it (the person, the owner's membership).
CREATE FUNCTION signup_request_view(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT jsonb_build_object(
    'id', r.id, 'state', r.state, 'phone', r.phone, 'locale', r.locale,
    'ownerName', r.owner_name, 'instituteNameBn', r.institute_name_bn,
    'instituteNameEn', r.institute_name_en, 'instituteTypeKey', r.institute_type_key,
    'slug', r.slug, 'modules', to_jsonb(r.modules), 'studentCount', r.student_count,
    'userId', r.user_id, 'userCreated', r.user_created, 'instituteId', r.institute_id,
    'attempts', r.attempts, 'createdAt', r.created_at)
  FROM public.signup_requests r WHERE r.id = p_id
$$;
REVOKE ALL ON FUNCTION signup_request_view(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION signup_request_view(uuid) TO jantrik_platform;

-- ─────────────────────────── The mode (SS-6a.4) ───────────────────────────
-- CLOSED when the settings row is missing: closed is the safe answer.
CREATE FUNCTION platform_system_signup_mode() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT coalesce((SELECT s.signup_mode::text FROM public.platform_settings s WHERE s.id = 1),
                  'CLOSED')
$$;
REVOKE ALL ON FUNCTION platform_system_signup_mode() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_system_signup_mode() TO jantrik_platform_app;
ALTER FUNCTION platform_system_signup_mode() OWNER TO jantrik_platform;

-- ─────────────────────────── Step 1: the request (SS-6a.7) ───────────────────────────
-- The API has proven the phone (a signup code, the sign-up token), passed Turnstile, the
-- honeypot and the ticket, checked the form (zod) and that the phone owns no institute. Here,
-- under one lock for every sign-up (a request's checks and its insert are one decision), in this
-- order; the answer's `outcome`:
--   CLOSED                  signup_mode is CLOSED: nothing written.
--   SIGN_IN_INSTEAD         the phone had its self-serve trial (a COMPLETED request, SS-6a.13).
--   PENDING                 the phone's request already waits for approval: nothing new.
--   RESUME                  the phone's request stopped part-way: the steps go on with it (its
--                           values, not the new form's), with `request`.
--   UNKNOWN_INSTITUTE_TYPE  no active institute type with that key.
--   SLUG_TAKEN              an institute has the link name, or another phone's request holds it
--                           (unfinished; or waiting for approval, for 7 days, SS-6a.14). Taken
--                           and held get one answer.
--   PENDING (`reason`)      written as PENDING_APPROVAL: APPROVAL mode (APPROVAL_MODE); OPEN but
--                           the address has had 3 sign-ups today (ADDRESS_CAP) or everyone
--                           signup_daily_cap (DAILY_CAP), SS-6a.12. Today is Dhaka's.
--   CREATE                  written as RECEIVED with the institute's id chosen now, with
--                           `request`.
-- The modules are stored with CORE added, each once, in module_key's order. The values are
-- checked here too, a bug if one fails (PLATFORM_BAD_SIGNUP, nothing written): the formats and
-- lengths, a hidden character or a stack of marks in a name (signup_name_hidden, on each name, as
-- the table's signup_requests_names; review round 1, A2, and round 2: exactly what the zod schema
-- refuses), and a reserved link name (RESERVED_SLUGS in @jantrik/shared, the same list;
-- signup-requests.test.ts checks each; B-N2). The zod schema checks more: a name needs a letter,
-- and its runs of spaces become one (a letter class here would follow the database's locale).
CREATE FUNCTION platform_system_signup_open(
  p_phone text, p_phone_hash text, p_ip text, p_locale text, p_owner_name text,
  p_institute_name_bn text, p_institute_name_en text, p_institute_type_key text, p_slug text,
  p_modules text[], p_student_count integer, p_terms_version text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_mode text;
  v_cap int;
  v_live record;
  v_day_start timestamptz;
  v_reason text;
  v_id uuid := gen_random_uuid();
  v_institute uuid;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: sign-ups are opened under READ COMMITTED only';
  END IF;
  IF p_phone IS NULL OR p_phone !~ '^\+8801[3-9][0-9]{8}$'
     OR p_phone_hash IS NULL OR p_phone_hash !~ '^[0-9a-f]{64}$'
     OR p_ip IS NULL OR char_length(p_ip) NOT BETWEEN 1 AND 64
     OR p_locale IS NULL OR p_locale NOT IN ('bn', 'en')
     OR p_owner_name IS NULL OR char_length(btrim(p_owner_name)) NOT BETWEEN 1 AND 100
     OR p_institute_name_bn IS NULL OR char_length(btrim(p_institute_name_bn)) NOT BETWEEN 2 AND 120
     OR p_institute_name_en IS NULL OR char_length(btrim(p_institute_name_en)) NOT BETWEEN 2 AND 120
     OR p_institute_type_key IS NULL OR char_length(p_institute_type_key) NOT BETWEEN 1 AND 64
     OR p_slug IS NULL OR char_length(p_slug) NOT BETWEEN 3 AND 40
     OR p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
     OR p_slug IN ('admin', 'api', 'app', 'assets', 'docs', 'help', 'jantrik', 'login', 'mail',
                   'platform', 'setup', 'static', 'status', 'support', 'www')
     OR public.signup_name_hidden(p_owner_name)
     OR public.signup_name_hidden(p_institute_name_bn)
     OR public.signup_name_hidden(p_institute_name_en)
     OR p_modules IS NULL
     OR EXISTS (SELECT 1 FROM unnest(p_modules) m
                WHERE m IS NULL OR m = 'CORE'
                   OR m <> ALL (enum_range(NULL::public.module_key)::text[]))
     OR (p_student_count IS NOT NULL AND p_student_count NOT BETWEEN 1 AND 100000)
     OR p_terms_version IS NULL OR char_length(p_terms_version) NOT BETWEEN 1 AND 40 THEN
    RAISE EXCEPTION 'PLATFORM_BAD_SIGNUP';
  END IF;
  SELECT s.signup_mode::text, s.signup_daily_cap INTO v_mode, v_cap
  FROM public.platform_settings s WHERE s.id = 1;
  IF NOT FOUND OR v_mode = 'CLOSED' THEN
    RETURN jsonb_build_object('outcome', 'CLOSED');
  END IF;
  -- One decision at a time: the phone's, the link name's and the caps' checks see every request
  -- written before, and two sign-ups cannot both take the last place under a cap.
  PERFORM pg_advisory_xact_lock(hashtextextended('signup_requests:open', 0));
  -- The phone's live request (at most one: signup_requests_one_live_per_phone).
  SELECT r.id, r.state::text AS state INTO v_live
  FROM public.signup_requests r
  WHERE r.phone_hash = p_phone_hash AND r.state NOT IN ('REJECTED', 'ABANDONED')
    AND r.trial_released_at IS NULL;
  IF FOUND THEN
    IF v_live.state = 'COMPLETED' THEN
      RETURN jsonb_build_object('outcome', 'SIGN_IN_INSTEAD');
    ELSIF v_live.state = 'PENDING_APPROVAL' THEN
      RETURN jsonb_build_object('outcome', 'PENDING');
    END IF;
    RETURN jsonb_build_object('outcome', 'RESUME',
                              'request', public.signup_request_view(v_live.id));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.institute_types t
                 WHERE t.key = p_institute_type_key AND t.is_active) THEN
    RETURN jsonb_build_object('outcome', 'UNKNOWN_INSTITUTE_TYPE');
  END IF;
  IF EXISTS (SELECT 1 FROM public.tenants t WHERE t.slug = p_slug)
     OR EXISTS (SELECT 1 FROM public.signup_requests r
                WHERE r.slug = p_slug
                  AND (r.state IN ('RECEIVED', 'USER_READY', 'INSTITUTE_READY')
                       OR (r.state = 'PENDING_APPROVAL'
                           AND r.created_at > now() - interval '7 days'))) THEN
    RETURN jsonb_build_object('outcome', 'SLUG_TAKEN');
  END IF;
  v_day_start := date_trunc('day', now() AT TIME ZONE 'Asia/Dhaka') AT TIME ZONE 'Asia/Dhaka';
  IF v_mode = 'APPROVAL' THEN
    v_reason := 'APPROVAL_MODE';
  ELSIF (SELECT count(*) FROM public.signup_requests r
         WHERE r.ip = p_ip AND r.created_at >= v_day_start AND r.queued_reason IS NULL) >= 3 THEN
    v_reason := 'ADDRESS_CAP';
  ELSIF (SELECT count(*) FROM public.signup_requests r
         WHERE r.created_at >= v_day_start AND r.queued_reason IS NULL) >= v_cap THEN
    v_reason := 'DAILY_CAP';
  ELSE
    v_institute := gen_random_uuid();
  END IF;
  INSERT INTO public.signup_requests (
    id, phone_hash, phone, ip, locale, owner_name, institute_name_bn, institute_name_en,
    institute_type_key, slug, modules, student_count, terms_version, state, queued_reason,
    institute_id, created_at, updated_at)
  VALUES (
    v_id, p_phone_hash, p_phone, p_ip, p_locale::public.locale, btrim(p_owner_name),
    btrim(p_institute_name_bn), btrim(p_institute_name_en), p_institute_type_key, p_slug,
    ARRAY(SELECT k FROM unnest(enum_range(NULL::public.module_key)) AS k
          WHERE k = 'CORE' OR k::text = ANY (p_modules) ORDER BY k),
    p_student_count, p_terms_version,
    CASE WHEN v_reason IS NULL THEN 'RECEIVED' ELSE 'PENDING_APPROVAL' END::public.signup_state,
    v_reason, v_institute, now(), now());
  IF v_reason IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'PENDING', 'reason', v_reason);
  END IF;
  RETURN jsonb_build_object('outcome', 'CREATE', 'request', public.signup_request_view(v_id));
END $$;
REVOKE ALL ON FUNCTION platform_system_signup_open(text, text, text, text, text, text, text, text,
                                                   text, text[], integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_system_signup_open(text, text, text, text, text, text, text,
                                                      text, text, text[], integer, text)
  TO jantrik_platform_app;
ALTER FUNCTION platform_system_signup_open(text, text, text, text, text, text, text, text, text,
                                           text[], integer, text) OWNER TO jantrik_platform;

-- ─────────────────────────── Steps 2 and 3: how far it got (SS-6a.7) ───────────────────────────
-- Step 2: the person (found or made by app_find_or_create_user in the API), and whether this
-- sign-up made them (p_user_created; review round 1, A3): the API signs in only a person it made,
-- never one who had an account (a password or other ways in of their own). Recorded once, from
-- RECEIVED; again with the same person, nothing (a retry, whatever it says it made); anything
-- else is a bug (PLATFORM_SIGNUP_STATE), a forgotten request (no person kept) too (review round 2,
-- B nit: IS NOT DISTINCT FROM, as a NULL never equals). Answers what is recorded.
CREATE FUNCTION platform_system_signup_user(p_request_id uuid, p_user_id uuid,
                                            p_user_created boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r record;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: sign-ups move under READ COMMITTED only';
  END IF;
  IF p_request_id IS NULL OR p_user_id IS NULL OR p_user_created IS NULL THEN
    RAISE EXCEPTION 'PLATFORM_BAD_SIGNUP';
  END IF;
  SELECT s.state::text AS state, s.user_id, s.user_created INTO r
  FROM public.signup_requests s WHERE s.id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  IF r.state = 'RECEIVED' THEN
    UPDATE public.signup_requests
    SET state = 'USER_READY', user_id = p_user_id, user_created = p_user_created,
        updated_at = now()
    WHERE id = p_request_id;
    RETURN p_user_created;
  ELSIF NOT (r.state IN ('USER_READY', 'INSTITUTE_READY', 'COMPLETED')
             AND r.user_id IS NOT DISTINCT FROM p_user_id) THEN
    RAISE EXCEPTION 'PLATFORM_SIGNUP_STATE';
  END IF;
  RETURN r.user_created;
END $$;
REVOKE ALL ON FUNCTION platform_system_signup_user(uuid, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_system_signup_user(uuid, uuid, boolean) TO jantrik_platform_app;
ALTER FUNCTION platform_system_signup_user(uuid, uuid, boolean) OWNER TO jantrik_platform;

-- Step 3: the institute (made by InstituteProvisioning in the API, with the request's id for it,
-- SELF_SERVE from its insert: the policy below). Only once that institute exists, self-serve,
-- with the request's link name, made after the request.
CREATE FUNCTION platform_system_signup_institute(p_request_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r record;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: sign-ups move under READ COMMITTED only';
  END IF;
  SELECT s.state::text AS state, s.institute_id, s.slug, s.created_at INTO r
  FROM public.signup_requests s WHERE s.id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  IF r.state IN ('INSTITUTE_READY', 'COMPLETED') THEN RETURN; END IF;
  IF r.state <> 'USER_READY' THEN RAISE EXCEPTION 'PLATFORM_SIGNUP_STATE'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tenants t
                 WHERE t.id = r.institute_id AND t.slug = r.slug AND t.origin = 'SELF_SERVE'
                   AND t.created_at >= r.created_at) THEN
    RAISE EXCEPTION 'PLATFORM_SIGNUP_NO_INSTITUTE';
  END IF;
  UPDATE public.signup_requests SET state = 'INSTITUTE_READY', updated_at = now()
  WHERE id = p_request_id;
END $$;
REVOKE ALL ON FUNCTION platform_system_signup_institute(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_system_signup_institute(uuid) TO jantrik_platform_app;
ALTER FUNCTION platform_system_signup_institute(uuid) OWNER TO jantrik_platform;

-- ─────────────────────────── Step 3: self-serve from its insert (SS-6a.7) ───────────────────────────
-- jantrik_app creates institutes (InstituteProvisioning), and a restrictive policy kept them
-- PLATFORM (SS-4a.1, 20261228222051_trial_lapse_columns). A sign-up's institute is SELF_SERVE
-- from its insert instead of flipped by its registration: 5a-5 records a self-serve institute's
-- student levels at each commit and handles a transaction that flips an origin, but not a student
-- statement running beside another transaction's flip (SS-5a2.10); with no flip there is none.
-- So the policy is made again: a PLATFORM row as before, or a SELF_SERVE row that is the
-- context's institute (the one the app's transaction is for) with the link name a sign-up request
-- in USER_READY planned for that id, and a TRIAL that is not suspended (review round 1, B-N1: the
-- registration needs a TRIAL; nothing else is a sign-up's), made now and in Asia/Dhaka (review
-- round 2, B: jantrik_app may insert created_at and timezone, and the registration counts the
-- trial from the day it was made in its zone; a created_at a year ahead gave a trial a year long,
-- another zone moves the day by one either way. Asia/Dhaka is the only zone at launch; default,
-- owner to confirm, SS-6a.33). "Now" has a minute's slack: Prisma fills created_at from the
-- API's own clock as it sends the insert (its now() default is the client's), a little after the
-- statement's start on the database's clock, and the two clocks may differ by a little; the
-- registration counts from least(created_at, now()), so the slack never moves a trial by more
-- than that minute; and never on a later Dhaka day than the statement's (review round 3: an insert
-- at 23:59:30 with a created_at of 00:00:20, inside the minute, made a registration run after
-- midnight count the trial from the next day; default, owner to confirm, SS-6a.38). Both are
-- signup_made_now(created_at, statement_timestamp()), tested at that boundary. Only the API's
-- sign-up step knows that id (a random uuid the request holds). Still restrictive, for
-- jantrik_app's inserts only; jantrik_app still has no UPDATE on tenants, and no role any UPDATE
-- on origin.
--
-- signup_planned_slug(): that request's link name, or NULL. A definer of jantrik_platform (the
-- requests are its, and no login reads them), no parameter (the institute is the verified
-- context's, app_current_tenant_id), nothing of the request but the name the caller is inserting.
-- EXECUTE for jantrik_app only (the policy runs as the inserting role), granted before OWNER TO,
-- pinned; the policy is its only user (schema-safety.test.ts).
-- It holds the request FOR KEY SHARE until the insert's transaction ends (review round 1, B-S3),
-- so VOLATILE: a failed try (platform_system_signup_failed, FOR UPDATE) waits for the institute's
-- insert to commit or roll back, and then sees whether the institute exists. Never abandoned while
-- its institute is being made.
-- Any jantrik_app transaction in that planned institute's context may also call it directly
-- (review round 2, B nit; no change): it learns the link name it would insert, and holds that one
-- request until it ends, so that request's steps wait meanwhile, and nothing else. Only the
-- sign-up's own step has that context (the institute's id is the request's secret uuid; no
-- membership exists before it), so this is the step holding its own request.
CREATE FUNCTION signup_planned_slug() RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT r.slug FROM public.signup_requests r
  WHERE r.institute_id = (SELECT public.app_current_tenant_id()) AND r.state = 'USER_READY'
  ORDER BY r.created_at LIMIT 1
  FOR KEY SHARE
$$;
REVOKE ALL ON FUNCTION signup_planned_slug() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION signup_planned_slug() TO jantrik_app;
ALTER FUNCTION signup_planned_slug() OWNER TO jantrik_platform;

-- signup_made_now(created_at, now): a sign-up's institute's created_at is now (review rounds 2
-- and 3, SS-6a.33, SS-6a.38): at most a minute after the statement's start, and on no later day
-- in Asia/Dhaka. Not a definer (it reads nothing); EXECUTE for jantrik_app, the role the policy
-- runs as.
CREATE FUNCTION signup_made_now(p_created_at timestamptz, p_now timestamptz) RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog, public, pg_temp AS $$
SELECT p_created_at <= p_now + interval '1 minute'
   AND (p_created_at AT TIME ZONE 'Asia/Dhaka')::date <= (p_now AT TIME ZONE 'Asia/Dhaka')::date
$$;
REVOKE ALL ON FUNCTION signup_made_now(timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION signup_made_now(timestamptz, timestamptz) TO jantrik_app;

DROP POLICY app_insert_platform_origin ON "tenants";
CREATE POLICY app_insert_platform_origin ON "tenants" AS RESTRICTIVE FOR INSERT TO jantrik_app
  WITH CHECK (origin = 'PLATFORM'
              OR (origin = 'SELF_SERVE' AND status = 'TRIAL' AND suspended_at IS NULL
                  AND public.signup_made_now(created_at, statement_timestamp())
                  AND timezone = 'Asia/Dhaka'
                  AND id = (SELECT public.app_current_tenant_id())
                  AND slug = (SELECT public.signup_planned_slug())));

-- ─────────────────────────── Step 4: the trial (SS-6a.7, SS-6a.8) ───────────────────────────
-- The request's institute (self-serve from its insert) gets its trial: a plan row with no plan
-- name, trial_ends_on the day the institute was made (its own time zone; review round 1, B-S1: a
-- request finished days later by the nightly job gets the same end as on its sign-up day, as its
-- owner could use it since; never a day after today, review round 2, B: least(created_at, now()),
-- whatever wrote created_at) + trial_days, sms_daily_cap trial_sms_daily_cap
-- (SS-4a.2), and the platform audit row (SYSTEM, INSTITUTE_CREATE, cause SELF_SERVE_SIGNUP) with
-- the modules the institute has on. The request becomes COMPLETED and forgets the plain phone. Only
-- from INSTITUTE_READY, for the request's SELF_SERVE TRIAL institute; a COMPLETED request answers
-- again with registered false (a retry). A plan row already there with a plan or a trial end (a
-- platform admin set one after a stopped sign-up; the owner's /billing waits for this) is kept:
-- the institute is billed or ends from it, so it gets no trial; its empty SMS ceiling becomes the
-- trial's; the request is completed and the audit row says so (planBefore). A row of limits alone
-- is no plan: it gets the trial. It never writes tenants. Locks the request, then the institute,
-- then its plan row, and reads them again.
CREATE FUNCTION platform_system_register_institute(p_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r record;
  t record;
  p record;
  v_days int;
  v_cap int;
  v_today date;
  v_ends date;
  v_modules public.module_key[];
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: institutes are registered under READ COMMITTED only';
  END IF;
  SELECT s.id, s.state::text AS state, s.institute_id, s.slug, s.created_at INTO r
  FROM public.signup_requests s WHERE s.id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  IF r.state = 'COMPLETED' THEN
    RETURN jsonb_build_object('registered', false, 'tenantId', r.institute_id);
  END IF;
  IF r.state <> 'INSTITUTE_READY' THEN RAISE EXCEPTION 'PLATFORM_SIGNUP_STATE'; END IF;
  PERFORM 1 FROM public.tenants x WHERE x.id = r.institute_id FOR NO KEY UPDATE;
  SELECT x.id, x.slug, x.name, x.origin::text AS origin, x.status::text AS status, x.timezone,
         x.created_at, it.key AS type_key
  INTO t
  FROM public.tenants x JOIN public.institute_types it ON it.id = x.institute_type_id
  WHERE x.id = r.institute_id;
  IF NOT FOUND OR t.slug <> r.slug OR t.created_at < r.created_at OR t.origin <> 'SELF_SERVE' THEN
    RAISE EXCEPTION 'PLATFORM_SIGNUP_STATE';
  END IF;
  SELECT ps.trial_days, ps.trial_sms_daily_cap INTO v_days, v_cap
  FROM public.platform_settings ps WHERE ps.id = 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_SETTINGS_MISSING'; END IF;
  -- What the institute has on: never the request's list, never the caller's.
  v_modules := ARRAY(SELECT m.module_key FROM public.tenant_modules m
                     WHERE m.tenant_id = t.id AND m.enabled ORDER BY m.module_key);
  -- A plan row written meanwhile (the institute's row lock above holds every platform write and
  -- an owner's choice off until this commits).
  SELECT s.plan_name, s.trial_ends_on, s.subscribed_at, s.sms_daily_cap INTO p
  FROM public.tenant_subscriptions s WHERE s.tenant_id = t.id FOR UPDATE;
  -- A real plan or a trial end already there (a platform admin set one after a stopped sign-up;
  -- the owner's /billing waits for this, finding 3): billed or ending from it, so it is kept and
  -- no trial is added; an SMS ceiling it has none of becomes the trial's (the security review of
  -- 6a, finding 2: a self-serve institute never sends without one). Limits alone
  -- (platform_set_limits: no plan, no trial end) are no plan (finding 1): the trial is set below,
  -- or it would never end.
  IF FOUND AND (p.plan_name IS NOT NULL OR p.trial_ends_on IS NOT NULL
                OR p.subscribed_at IS NOT NULL) THEN
    UPDATE public.tenant_subscriptions
    SET sms_daily_cap = coalesce(sms_daily_cap, v_cap), updated_at = now()
    WHERE tenant_id = t.id
    RETURNING sms_daily_cap INTO v_cap;
    INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                            entity_id, details, ip)
    VALUES (gen_random_uuid(), NULL, 'SYSTEM', 'INSTITUTE_CREATE', t.id, 'tenant', t.id::text,
            jsonb_build_object('cause', 'SELF_SERVE_SIGNUP', 'signupRequestId', r.id,
                               'name', t.name, 'slug', t.slug, 'instituteType', t.type_key,
                               'modules', to_jsonb(v_modules), 'planBefore', true,
                               'trialDays', NULL, 'trialEndsOn', p.trial_ends_on,
                               'smsDailyCap', v_cap),
            NULL);
    UPDATE public.signup_requests
    SET state = 'COMPLETED', phone = NULL, completed_at = now(), updated_at = now()
    WHERE id = r.id;
    RETURN jsonb_build_object('registered', true, 'tenantId', t.id,
                              'trialEndsOn', p.trial_ends_on);
  END IF;
  IF t.status <> 'TRIAL' THEN RAISE EXCEPTION 'PLATFORM_SIGNUP_STATE'; END IF;
  v_today := (least(t.created_at, now()) AT TIME ZONE t.timezone)::date;
  v_ends := v_today + v_days;
  -- The trial, into a new row or a row of limits alone: the admin's limits stay, an SMS ceiling
  -- the admin set stays (default, owner to confirm), an empty one becomes the trial's.
  INSERT INTO public.tenant_subscriptions AS s (id, tenant_id, trial_ends_on, sms_daily_cap)
  VALUES (gen_random_uuid(), t.id, v_ends, v_cap)
  ON CONFLICT (tenant_id) DO UPDATE
    SET trial_ends_on = excluded.trial_ends_on,
        sms_daily_cap = coalesce(s.sms_daily_cap, excluded.sms_daily_cap),
        updated_at = now()
  RETURNING s.sms_daily_cap INTO v_cap;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), NULL, 'SYSTEM', 'INSTITUTE_CREATE', t.id, 'tenant', t.id::text,
          jsonb_build_object('cause', 'SELF_SERVE_SIGNUP', 'signupRequestId', r.id,
                             'name', t.name, 'slug', t.slug, 'instituteType', t.type_key,
                             'modules', to_jsonb(v_modules), 'trialDays', v_days,
                             'trialEndsOn', v_ends, 'smsDailyCap', v_cap), NULL);
  UPDATE public.signup_requests
  SET state = 'COMPLETED', phone = NULL, completed_at = now(), updated_at = now()
  WHERE id = r.id;
  RETURN jsonb_build_object('registered', true, 'tenantId', t.id, 'trialEndsOn', v_ends);
END $$;
REVOKE ALL ON FUNCTION platform_system_register_institute(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_system_register_institute(uuid) TO jantrik_platform_app;
ALTER FUNCTION platform_system_register_institute(uuid) OWNER TO jantrik_platform;

-- ─────────────────────────── A failed try (SS-6a.7) ───────────────────────────
-- Counts it on an unfinished request with its code (an API error code, or UNKNOWN). The link name
-- taken by another institute, or the type gone, before this request's institute was made, can
-- never succeed: the request is ABANDONED (the phone forgotten, the phone and the name free).
-- Answers the request's state; a finished request is left as it is. Never while its institute is
-- being made (review round 1, B-S3): that insert holds the request FOR KEY SHARE until it commits
-- (signup_planned_slug), so the FOR UPDATE below waits for it, and the check after it sees the
-- institute.
CREATE FUNCTION platform_system_signup_failed(p_request_id uuid, p_error text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r record;
  v_error text := CASE WHEN p_error ~ '^[A-Z][A-Z0-9_]{0,63}$' THEN p_error ELSE 'UNKNOWN' END;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: sign-ups move under READ COMMITTED only';
  END IF;
  SELECT s.state::text AS state, s.institute_id INTO r
  FROM public.signup_requests s WHERE s.id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  IF r.state NOT IN ('RECEIVED', 'USER_READY', 'INSTITUTE_READY') THEN RETURN r.state; END IF;
  IF v_error IN ('SLUG_TAKEN', 'UNKNOWN_INSTITUTE_TYPE') AND r.state <> 'INSTITUTE_READY'
     AND NOT EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = r.institute_id) THEN
    UPDATE public.signup_requests
    SET state = 'ABANDONED', phone = NULL, attempts = attempts + 1, last_error = v_error,
        updated_at = now()
    WHERE id = p_request_id;
    RETURN 'ABANDONED';
  END IF;
  UPDATE public.signup_requests
  SET attempts = attempts + 1, last_error = v_error, updated_at = now()
  WHERE id = p_request_id;
  RETURN r.state;
END $$;
REVOKE ALL ON FUNCTION platform_system_signup_failed(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_system_signup_failed(uuid, text) TO jantrik_platform_app;
ALTER FUNCTION platform_system_signup_failed(uuid, text) OWNER TO jantrik_platform;

-- ─────────────────────────── The nightly sweep (SS-6a.11) ───────────────────────────
-- Deletes REJECTED and ABANDONED requests 90 days after they were decided; abandons a request that
-- waited 90 days for approval (the phone forgotten; deleted 90 days later); forgets the person of
-- a request COMPLETED 90 days ago (review round 1, B-S4, default, owner to confirm): its names, its
-- address and the user's id cleared, forgotten_at set. What stays is the platform's record of an
-- institute it made: the institute's id, the link name, the type, the modules, the Terms version,
-- the dates, user_created and the phone's hash (one trial per phone, SS-6a.13). Returns the counts
-- and the unfinished requests untouched for 15 minutes (a submit still running is left alone), the
-- least recently tried first (B-N6: one that keeps failing does not hold the others back), at
-- most 200 a night, for the job to finish.
CREATE FUNCTION platform_system_signup_sweep() RETURNS jsonb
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
        user_id = NULL, forgotten_at = now(), updated_at = now()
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
REVOKE ALL ON FUNCTION platform_system_signup_sweep() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_system_signup_sweep() TO jantrik_platform_app;
ALTER FUNCTION platform_system_signup_sweep() OWNER TO jantrik_platform;

-- ─────────────────────────── The phone's unfinished request (review round 1, A4) ───────────────────────────
-- The institute of the phone's request that stopped part-way (RECEIVED, USER_READY or
-- INSTITUTE_READY), or NULL. Its owner is the phone's person from step 3 on, so the API's check
-- "this phone owns an institute: sign in instead" passes over this one institute: a retry (the
-- same token, or a new code) goes on with the request instead of being sent away while its
-- institute has no trial yet. Nothing else of the request. A hash that is not one is a bug.
CREATE FUNCTION platform_system_signup_resumable(p_phone_hash text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF p_phone_hash IS NULL OR p_phone_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'PLATFORM_BAD_SIGNUP';
  END IF;
  RETURN (SELECT r.institute_id FROM public.signup_requests r
          WHERE r.phone_hash = p_phone_hash
            AND r.state IN ('RECEIVED', 'USER_READY', 'INSTITUTE_READY')
            AND r.trial_released_at IS NULL);
END $$;
REVOKE ALL ON FUNCTION platform_system_signup_resumable(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_system_signup_resumable(text) TO jantrik_platform_app;
ALTER FUNCTION platform_system_signup_resumable(text) OWNER TO jantrik_platform;

-- ─────────────────────────── A self-serve institute's admission code (review round 1, A1; round 2, A) ───────────────────────────
-- The public admission form's codes are sent outside the institute's own daily SMS cap (its
-- applicants are not its people; ADMISSION_OTP_PER_TENANT_PER_DAY limits them), but a self-serve
-- institute's plan has a ceiling Jantrik pays for (a trial's is small, SS-4a.2): on any day its
-- SMS of every kind (its own, the form's codes and the status page's) never pass it (review round
-- 2, A; SS-6a.31). So its code is logged as it is issued, here, under the lock its own SMS take
-- (TenantSmsService: pg_advisory_xact_lock on 'sms:' || its id), and only while the day's SMS that
-- count (QUEUED or SENT, the codes included) are fewer than the ceiling: its own SMS then count
-- the code at once, and an SMS and a code at once wait for each other. The code's job sends it
-- and marks this row; it writes no other. For the API's public admission path (no institute
-- context), in the transaction that also spends the code's other budgets (Redis), so a code they
-- refuse leaves no row. Answers:
--   {ceiling: null}                a platform-made institute: nothing written (unchanged: its job
--                                  logs its code, which keeps its own budget);
--   {ceiling: n, smsLogId: null}   a self-serve one with no room today; n is its plan's
--                                  sms_daily_cap, or 0 without one (a sign-up before its trial is
--                                  registered), as AttendanceSettingsService.platformSmsCap;
--   {ceiling: n, smsLogId: id}     the code's row, QUEUED.
-- p_day is the institute's local date (sms_logs.local_date), p_body the text with the code
-- masked, p_segments the real text's. Nothing else of the institute is read or written.
-- jantrik_platform reads sms_logs' counting columns already (20261022000000) and may now insert
-- a queued admission code's row, and no other: these columns, and a policy for that kind of row.
GRANT INSERT (id, tenant_id, phone, purpose, status, segments, body, local_date, send_after)
  ON sms_logs TO jantrik_platform;
CREATE POLICY platform_admission_code ON sms_logs FOR INSERT TO jantrik_platform
  WITH CHECK (purpose = 'ADMISSION_OTP' AND status = 'QUEUED');
CREATE FUNCTION platform_system_admission_code(p_tenant_id uuid, p_day date, p_phone text,
                                               p_body text, p_segments integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_origin text;
  v_ceiling int;
  v_used int;
  v_id uuid;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: admission codes are logged under READ COMMITTED only';
  END IF;
  IF p_tenant_id IS NULL OR p_day IS NULL
     OR p_phone IS NULL OR p_phone !~ '^\+8801[3-9][0-9]{8}$'
     OR p_body IS NULL OR char_length(p_body) NOT BETWEEN 1 AND 1000
     OR p_segments IS NULL OR p_segments NOT BETWEEN 1 AND 10 THEN
    RAISE EXCEPTION 'PLATFORM_BAD_REQUEST';
  END IF;
  SELECT t.origin::text INTO v_origin FROM public.tenants t WHERE t.id = p_tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  IF v_origin IS DISTINCT FROM 'SELF_SERVE' THEN
    RETURN jsonb_build_object('ceiling', NULL);
  END IF;
  -- The institute's SMS lock (TenantSmsService's queue, queueAll, releaseHeld, recordOutsideCap),
  -- then the ceiling and the day's count: with the insert, one step for them. READ COMMITTED, so
  -- each statement after the lock sees what its last holder committed.
  PERFORM pg_advisory_xact_lock(hashtextextended('sms:' || p_tenant_id::text, 0));
  SELECT coalesce((SELECT s.sms_daily_cap FROM public.tenant_subscriptions s
                   WHERE s.tenant_id = p_tenant_id), 0)
  INTO v_ceiling;
  SELECT count(*) INTO v_used FROM public.sms_logs l
  WHERE l.tenant_id = p_tenant_id AND l.local_date = p_day AND l.status IN ('QUEUED', 'SENT');
  IF v_used >= v_ceiling THEN
    RETURN jsonb_build_object('ceiling', v_ceiling, 'smsLogId', NULL);
  END IF;
  v_id := gen_random_uuid();
  INSERT INTO public.sms_logs (id, tenant_id, phone, purpose, status, segments, body, local_date,
                               send_after)
  VALUES (v_id, p_tenant_id, p_phone, 'ADMISSION_OTP', 'QUEUED', p_segments, p_body, p_day, now());
  RETURN jsonb_build_object('ceiling', v_ceiling, 'smsLogId', v_id);
END $$;
REVOKE ALL ON FUNCTION platform_system_admission_code(uuid, date, text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_system_admission_code(uuid, date, text, text, integer)
  TO jantrik_platform_app;
ALTER FUNCTION platform_system_admission_code(uuid, date, text, text, integer)
  OWNER TO jantrik_platform;

-- ─────────────────────────── An admin's settings (SS-6a.4, SS-6a.12) ───────────────────────────
-- As platform_set_trial_settings: both values, audited as SETTINGS_SIGNUP with both before and
-- after. Its form on /platform/settings is step 6c's.
CREATE FUNCTION platform_set_signup_settings(p_mode text, p_daily_cap int, p_ip text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_mode text;
  v_cap int;
BEGIN
  IF v_admin IS NULL THEN RAISE EXCEPTION 'PLATFORM_SESSION_REQUIRED'; END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('OPEN', 'APPROVAL', 'CLOSED')
     OR p_daily_cap IS NULL OR p_daily_cap < 0 OR p_daily_cap > 1000 THEN
    RAISE EXCEPTION 'PLATFORM_BAD_SIGNUP_SETTINGS';
  END IF;
  SELECT s.signup_mode::text, s.signup_daily_cap INTO v_mode, v_cap
  FROM public.platform_settings s WHERE s.id = 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_SETTINGS_MISSING'; END IF;
  UPDATE public.platform_settings
  SET signup_mode = p_mode::public.signup_mode, signup_daily_cap = p_daily_cap
  WHERE id = 1;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, entity, entity_id, details,
                                          ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'SETTINGS_SIGNUP', 'platform_settings', '1',
          jsonb_build_object('from', jsonb_build_object('signupMode', v_mode,
                                                        'signupDailyCap', v_cap),
                             'to', jsonb_build_object('signupMode', p_mode,
                                                      'signupDailyCap', p_daily_cap)), p_ip);
END $$;
REVOKE ALL ON FUNCTION platform_set_signup_settings(text, int, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_set_signup_settings(text, int, text) TO jantrik_platform_app;
ALTER FUNCTION platform_set_signup_settings(text, int, text) OWNER TO jantrik_platform;

-- ─────────────────────────── /billing waits for the registration ───────────────────────────
-- billing_apply_subscription(…) (the security review of 6a, finding 3): made again in place by
-- its owner (jantrik_platform; the signature, the owner, the grant, EXECUTE for jantrik_auth only,
-- SECURITY DEFINER and the pinned search_path kept), word for word 20261231140000's but one
-- check: BILLING_CLOSED while the institute has a sign-up request that is not COMPLETED. Between
-- step 3 (the institute, its owner ACTIVE and able to sign in) and the registration there is no
-- plan row; a choice then would make one without an SMS ceiling (set_plan writes none), and the
-- registration would keep it. The registration writes the trial's ceiling, so the owner chooses
-- after it: minutes later, or after the nightly job (default, owner to confirm; GET /billing still
-- shows the trial's offer meanwhile, and the choice answers 409 BILLING_CLOSED). The sign-up's
-- request is read, not locked, after the institute's lock (FOR NO KEY UPDATE, as before): the
-- registration takes the request's lock, then the institute's, so the two never wait on each
-- other in a cycle, and a choice that waited for a registration's commit reads it COMPLETED.
--   diff <(sed -n '/^CREATE OR REPLACE FUNCTION billing_apply_subscription(/,/^END \$\$;/p' \
--            20261231140000_billing_unpaid_grace/migration.sql) \
--        <(sed -n '/^CREATE OR REPLACE FUNCTION billing_apply_subscription(/,/^END \$\$;/p' \
--            20270101120100_signup_functions/migration.sql)
SET ROLE jantrik_platform;
CREATE OR REPLACE FUNCTION billing_apply_subscription(p_package text, p_modules text[], p_version text,
                                           p_offer_version text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_tenant uuid := (SELECT public.app_current_tenant_id());
  v_user uuid := (SELECT public.app_current_user_id());
  v_package uuid;
  c record;
  v_today date;
  v_first boolean;
  v_keep boolean := false;
  v_offer jsonb;
  v_pkg record;
  -- The list package chosen is in the list and on sale.
  v_listed boolean := false;
  -- This month's paid setting (the ledger's row over today, while only the owner changed the
  -- setting since it was settled), and whether the package chosen is its package, restored as it
  -- was paid (S1).
  v_paid jsonb;
  v_restore boolean := false;
  v_pkg_modules public.module_key[] := '{}';
  v_on public.module_key[];
  v_extra int;
  v_name text;
  v_seen timestamptz;
  v_prices jsonb;
  v_minimum int;
  v_start date;
  v_key public.module_key;
  v_want boolean;
  v_was boolean;
  v_changed int := 0;
  -- The first invoice issued with the choice (SF7): the sweep's answer for this institute.
  v_run jsonb;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'BILLING_READ_COMMITTED: a plan is chosen under READ COMMITTED only';
  END IF;
  IF v_tenant IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION 'BILLING_NOT_OWNER';
  END IF;
  IF p_modules IS NULL OR array_position(p_modules, NULL) IS NOT NULL
     OR EXISTS (SELECT 1 FROM unnest(p_modules) AS m (key)
                WHERE m.key = 'CORE'
                   OR NOT (m.key = ANY (enum_range(NULL::public.module_key)::text[])))
     OR (SELECT count(*) <> count(DISTINCT m.key) FROM unnest(p_modules) AS m (key))
     OR (p_package IS NOT NULL
         AND p_package !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
    RAISE EXCEPTION 'BILLING_BAD_CHOICE';
  END IF;
  v_package := p_package::uuid;
  IF NOT EXISTS (SELECT 1 FROM public.memberships m
                 WHERE m.tenant_id = v_tenant AND m.user_id = v_user
                   AND m.role = 'OWNER' AND m.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'BILLING_NOT_OWNER';
  END IF;
  PERFORM 1 FROM public.tenants t WHERE t.id = v_tenant FOR NO KEY UPDATE;
  SELECT t.origin, t.status, t.timezone, s.plan_name, s.pricing, s.cycle, s.minimum_paisa,
         s.flat_paisa, s.yearly_discount_percent, s.due_days, s.trial_ends_on,
         s.billing_starts_on, s.package_id, s.package_name_en, s.package_modules,
         EXISTS (SELECT 1 FROM public.tenant_exits e
                 WHERE e.institute_id = t.id AND e.cancelled_at IS NULL
                   AND e.kind = 'TRIAL_LAPSED') AS lapsed,
         EXISTS (SELECT 1 FROM public.tenant_exits e
                 WHERE e.institute_id = t.id AND e.cancelled_at IS NULL
                   AND e.kind IS DISTINCT FROM 'TRIAL_LAPSED') AS other_exit
  INTO c
  FROM public.tenants t
  LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
  WHERE t.id = v_tenant;
  IF NOT FOUND OR c.origin IS DISTINCT FROM 'SELF_SERVE' OR c.other_exit
     OR c.status IS NULL
     OR (c.lapsed AND c.status NOT IN ('TRIAL', 'ARCHIVED'))
     OR (NOT c.lapsed AND c.status NOT IN ('TRIAL', 'ACTIVE'))
     -- A lapsed trial whose first invoice is issued waits for its payment (5b lifts it).
     OR (c.lapsed AND c.billing_starts_on IS NOT NULL
         AND EXISTS (SELECT 1 FROM public.platform_invoices i
                     WHERE i.tenant_id = v_tenant AND i.status <> 'VOID'
                       AND i.period_end >= c.billing_starts_on))
     -- An ACTIVE plan a platform admin made FLAT or YEARLY is theirs to change.
     OR (NOT c.lapsed AND c.status = 'ACTIVE' AND c.plan_name IS NOT NULL
         AND (c.pricing = 'FLAT' OR c.cycle = 'YEARLY'))
     -- A sign-up's institute until its trial is registered (self-serve step 6a, the security
     -- review's finding 3): its plan row, with the trial's SMS ceiling, is the registration's.
     OR EXISTS (SELECT 1 FROM public.signup_requests r
                WHERE r.institute_id = v_tenant AND r.state <> 'COMPLETED') THEN
    RAISE EXCEPTION 'BILLING_CLOSED';
  END IF;
  -- Self-serve step 5c (SS-5c.6; the owner, 31 Dec 2026): the trial lapse committed after this
  -- choice began (its exit written later than now(), at the millisecond both columns keep).
  IF EXISTS (SELECT 1 FROM public.tenant_exits e
             WHERE e.institute_id = v_tenant AND e.cancelled_at IS NULL
               AND e.kind = 'TRIAL_LAPSED' AND e.created_at > now()::timestamptz(3)) THEN
    RAISE EXCEPTION 'BILLING_CHANGED';
  END IF;
  IF p_version IS NULL OR p_version IS DISTINCT FROM public.billing_version() THEN
    RAISE EXCEPTION 'BILLING_CHANGED';
  END IF;
  v_today := (now() AT TIME ZONE c.timezone)::date;
  v_first := c.lapsed OR c.status = 'TRIAL' OR c.plan_name IS NULL;
  -- The package: the institute's own, kept as it is (an ACTIVE subscriber's current one); the one
  -- this month's invoice paid for, restored from the paid setting (S1: an ACTIVE subscriber that
  -- left it within the month); or the list's, held FOR SHARE until it is copied.
  IF v_package IS NOT NULL THEN
    v_keep := NOT v_first AND c.pricing = 'PACKAGE' AND v_package = c.package_id;
    IF NOT v_keep AND NOT v_first THEN
      -- Only while every change to the priced setting since the month was settled is the
      -- owner's own (the addendum to S1): a platform admin's change since (its history row,
      -- ADMIN) is never undone; the package then goes the list's way. billing_paid() decides it,
      -- the same function GET /billing reads (BillingPaid.backFree; the review of #215, round 3,
      -- N-c), under the institute's lock taken above.
      SELECT CASE WHEN (p.v ->> 'backFree')::boolean THEN p.v -> 'setting' END INTO v_paid
      FROM (SELECT public.billing_paid() AS v) p;
      v_restore := coalesce(v_paid ->> 'pricing' = 'PACKAGE'
                            AND v_paid -> 'package' ->> 'id' = v_package::text, false);
    END IF;
    IF v_keep THEN
      v_pkg_modules := c.package_modules;
      v_name := c.package_name_en;
    ELSIF v_restore THEN
      v_pkg_modules := ARRAY(SELECT m.key::public.module_key
                             FROM jsonb_array_elements_text(v_paid -> 'package' -> 'modules')
                                    WITH ORDINALITY AS m (key, n)
                             ORDER BY m.n);
      v_name := v_paid -> 'package' ->> 'nameEn';
    ELSE
      SELECT p.name_en, p.modules, p.on_sale, p.updated_at INTO v_pkg
      FROM public.platform_packages p WHERE p.id = v_package FOR SHARE;
      IF FOUND THEN
        v_listed := v_pkg.on_sale;
        v_pkg_modules := coalesce(v_pkg.modules, '{}');
        v_name := v_pkg.name_en;
        v_seen := v_pkg.updated_at;
      END IF;
    END IF;
  ELSE
    v_name := 'Build your own';
  END IF;
  v_offer := public.billing_offer();
  IF p_offer_version IS NULL OR p_offer_version IS DISTINCT FROM v_offer ->> 'version' THEN
    RAISE EXCEPTION 'BILLING_CHANGED';
  END IF;
  IF NOT coalesce((v_offer ->> 'onSale')::boolean, false) THEN
    RAISE EXCEPTION 'BILLING_CLOSED';
  END IF;
  -- The modules beside the package (or all of them, building one's own).
  SELECT count(*) INTO v_extra FROM unnest(p_modules) AS m (key)
  WHERE NOT (m.key::public.module_key = ANY (v_pkg_modules));
  IF (v_package IS NOT NULL AND NOT v_keep AND NOT v_restore
      AND (NOT v_listed OR v_offer ->> 'models' = 'MODULES'))
     OR (v_package IS NULL AND v_offer ->> 'models' = 'PACKAGES')
     OR (v_extra > 0 AND v_offer ->> 'models' = 'PACKAGES') THEN
    RAISE EXCEPTION 'BILLING_BAD_CHOICE';
  END IF;
  IF v_first THEN
    v_prices := v_offer -> 'modulePrices';
    v_minimum := (v_offer ->> 'minimumPaisa')::int;
  ELSE
    SELECT jsonb_object_agg(k.key, coalesce(p.unit_paisa, 0)) INTO v_prices
    FROM unnest(enum_range(NULL::public.module_key)) AS k (key)
    LEFT JOIN public.tenant_module_prices p ON p.tenant_id = v_tenant AND p.module_key = k.key;
    v_minimum := c.minimum_paisa;
  END IF;
  v_start := CASE
    WHEN c.lapsed THEN v_today
    WHEN c.status = 'TRIAL' THEN greatest(coalesce(c.trial_ends_on + 1, v_today), v_today)
    ELSE coalesce(c.billing_starts_on, v_today)
  END;
  PERFORM public.set_plan(
    v_tenant, v_name, CASE WHEN v_package IS NULL THEN 'PER_STUDENT' ELSE 'PACKAGE' END,
    v_prices, v_minimum, CASE WHEN v_first THEN 0 ELSE c.flat_paisa END,
    v_package, v_seen, 'MONTHLY', CASE WHEN v_first THEN 0 ELSE c.yearly_discount_percent END,
    CASE WHEN v_first THEN 10 ELSE c.due_days END, c.trial_ends_on, v_start,
    NULL, NULL, 'SYSTEM', 'BILLING_SUBSCRIBE', v_user,
    CASE WHEN v_restore THEN v_paid -> 'package' END);
  -- When the owner chose (SF5): what makes a lapsed trial's plan a subscription for the billing.
  UPDATE public.tenant_subscriptions SET subscribed_at = now() WHERE tenant_id = v_tenant;
  -- The modules: CORE (never switched here), the package's, and the ones chosen.
  v_on := ARRAY(SELECT DISTINCT k FROM unnest(v_pkg_modules || p_modules::public.module_key[]) AS k);
  FOR v_key IN SELECT k.key FROM unnest(enum_range(NULL::public.module_key)) AS k (key)
               WHERE k.key <> 'CORE' ORDER BY k.key
  LOOP
    v_want := v_key = ANY (v_on);
    SELECT m.enabled INTO v_was
    FROM public.tenant_modules m
    WHERE m.tenant_id = v_tenant AND m.module_key = v_key
    FOR UPDATE;
    IF NOT FOUND THEN
      IF v_want THEN RAISE EXCEPTION 'BILLING_MODULE_MISSING'; END IF;
      CONTINUE;
    END IF;
    CONTINUE WHEN v_was = v_want;
    UPDATE public.tenant_modules
    SET enabled = v_want, enabled_at = CASE WHEN v_want THEN now() END, updated_at = now()
    WHERE tenant_id = v_tenant AND module_key = v_key;
    INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                   old_values, new_values)
    VALUES (gen_random_uuid(), v_tenant, v_user, 'tenant_module', v_tenant, 'UPDATE',
            jsonb_build_object('module', v_key, 'enabled', v_was),
            jsonb_build_object('module', v_key, 'enabled', v_want, 'via', 'system',
                               'cause', 'BILLING_SUBSCRIBE'));
    INSERT INTO public.platform_audit_logs (id, actor, action, target_tenant_id, entity,
                                            entity_id, details)
    VALUES (gen_random_uuid(), 'SYSTEM',
            CASE WHEN v_want THEN 'INSTITUTE_MODULE_ON' ELSE 'INSTITUTE_MODULE_OFF' END,
            v_tenant, 'tenant_module', v_key::text,
            jsonb_build_object('module', v_key, 'cause', 'BILLING_SUBSCRIBE', 'userId', v_user));
    v_changed := v_changed + 1;
  END LOOP;
  -- A trial (not lapsed) becomes ACTIVE: the lapse and the reminders stop.
  IF NOT c.lapsed AND c.status = 'TRIAL' THEN
    UPDATE public.tenants SET status = 'ACTIVE', updated_at = now() WHERE id = v_tenant;
    INSERT INTO public.platform_audit_logs (id, actor, action, target_tenant_id, entity,
                                            entity_id, details)
    VALUES (gen_random_uuid(), 'SYSTEM', 'INSTITUTE_ACTIVATE', v_tenant, 'tenant', v_tenant::text,
            jsonb_build_object('from', 'TRIAL', 'to', 'ACTIVE', 'billingStartsOn', v_start,
                               'cause', 'BILLING_SUBSCRIBE', 'userId', v_user));
    INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                   old_values, new_values)
    VALUES (gen_random_uuid(), v_tenant, v_user, 'tenant', v_tenant, 'UPDATE',
            jsonb_build_object('status', 'TRIAL'),
            jsonb_build_object('status', 'ACTIVE', 'billingStartsOn', v_start, 'via', 'system',
                               'cause', 'BILLING_SUBSCRIBE'));
  END IF;
  -- The setting the choice leaves in force (SS-5a.14): recorded once, after the plan, the modules
  -- and the status, so no step between is ever in force. A first subscription's row starts
  -- billing: no day before it is priced (a trial's, or a read-only lapsed trial's earlier choice).
  -- Before the first invoice below, which bills it.
  PERFORM public.billing_record_setting(v_tenant, v_first, 'OWNER');
  -- A first subscription whose billing has started (a lapsed trial, a trial past its end, an
  -- ACTIVE institute without a plan) gets its first invoice now, in this transaction (the review
  -- of #215, round 1, SF7): the sweep's own SQL for this institute alone, SYSTEM with cause
  -- FIRST_INVOICE, with every check and hold the sweep has (`exists`, `voided`, `free`…); the
  -- 09:00 sweep stays the safety net. Under the institute's lock taken above.
  IF v_first AND v_start <= v_today THEN
    v_run := public.generate_invoices(NULL, NULL, NULL, NULL, 'SYSTEM', 'FIRST_INVOICE', true,
                                      v_tenant);
  END IF;
  RETURN jsonb_build_object(
    'status', CASE WHEN NOT c.lapsed AND c.status = 'TRIAL' THEN 'ACTIVE' ELSE c.status::text END,
    'billingStartsOn', v_start, 'modulesChanged', v_changed > 0,
    'firstInvoiceIssued', coalesce((v_run ->> 'created')::int, 0) > 0);
END $$;
RESET ROLE;
