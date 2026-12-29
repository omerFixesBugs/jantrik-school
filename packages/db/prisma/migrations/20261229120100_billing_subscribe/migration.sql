-- Subscribing and the first invoice (self-serve step 5a, docs/plans/self-serve-saas.md → "Part 4
-- as built: subscribing and the monthly invoices (5a)", SS-5a.1 to SS-5a.14; Tier C). After
-- 20261229120000_billing_part_month (the CHECKs that held billing to the 1st of a month).
--   * set_plan(…) (SS-5a.2): platform_set_plan's body, moved into an invoker helper (as step 3
--     moved the billing SQL into generate_invoices), so the platform's plan form and an owner's
--     subscription save a plan through the same SQL. EXECUTE for jantrik_platform only, owned like
--     generate_invoices. platform_set_plan keeps its signature, grants and session check (replaced
--     in place by its owner) and calls it as ADMIN.
--   * generate_invoices(…, p_first) (SS-5a.6 to SS-5a.8): a last argument, the first invoices (the
--     rest of the month a self-serve subscriber's billing starts in, by days). The six-argument
--     helper is dropped once its two callers are made again with `false`. The system's runs bill
--     self-serve institutes only (`platformMade`, SYSTEM only).
--   * platform_system_first_invoices() (SS-5a.7): the first invoices, for the daily job; SYSTEM,
--     cause FIRST_INVOICE. No parameters and no session. (An owner's choice issues its own first
--     invoice through generate_invoices' p_tenant: the review of #215, round 1, SF7.)
--   * billing_offer() and platform_system_billing_offer() (SS-5a.4, SS-5a.5): what an owner may
--     choose (the list prices and minimum, the packages on sale, the billing models) with its
--     version; the second reads it on the platform login for GET /billing.
--   * billing_version() (SS-5a.4): the institute's own version (status, plan row, modules on).
--   * billing_apply_subscription(…) and billing_subscribe(…) (SS-5a.10): an owner's choice. The
--     first (jantrik_platform's, EXECUTE for jantrik_auth only) writes it and re-checks everything
--     from the signed context; the second (jantrik_auth's, EXECUTE for jantrik_app only) checks
--     the owner and calls it.
--   * platform_void_held() (SS-5a.9, SS-3.7): the institutes the latest monthly run held off.
--   * platform_list_invoices: its month filter finds a first invoice (which starts mid-month)
--     under its month.
--   * Billed since the last run (SS-5a.14, the review of #215, round 1): two columns the owner's
--     choice sets and the run that writes the institute's invoice clears, and when the owner last
--     chose (subscribed_at, SF5), below.
-- Every definer pins search_path with pg_temp last, names its tables with `public.`, and is
-- granted before OWNER TO (docs/database.md → definer rules).
--
-- set_plan is word for word 20261228135700's platform_set_plan but who acts. To check, from
-- packages/db/prisma/migrations:
--   diff <(sed -n '/^CREATE FUNCTION platform_set_plan(/,/^END \$\$;/p' \
--          20261228135700_platform_packages/migration.sql) \
--        <(sed -n '/^CREATE FUNCTION set_plan(/,/^END \$\$;/p' \
--          20261229120100_billing_subscribe/migration.sql)
-- shows only: the name, the four new parameters (p_admin, p_actor, p_cause, p_user) and no
-- SECURITY DEFINER; v_admin from p_admin and v_cause; the actor check at the top (as
-- generate_invoices'); the billing start check after the lock (PLATFORM_BAD_BILLING_START: a
-- platform-made institute's billing still starts on the 1st); and the two audit INSERTs (the
-- actor, `|| v_cause`, the institute row's actor and `via`). So the platform's form saves exactly
-- as before.
-- generate_invoices is word for word 20261228164400's but the first invoices and `platformMade`:
--   diff <(sed -n '/^CREATE FUNCTION generate_invoices(/,/^END \$\$;/p' \
--          20261228164400_platform_system_actor/migration.sql) \
--        <(sed -n '/^CREATE FUNCTION generate_invoices(/,/^END \$\$;/p' \
--          20261229120100_billing_subscribe/migration.sql)
-- shows only: p_first and its check; v_start (the run's month, or the billing start), v_days and
-- v_month_days; the loop's three new columns; the quick look's `platformMade` (SYSTEM) and its
-- first-invoice CASE; after the lock, the first invoice's range, the same CASE, and `exists` and
-- `voided` moved into a second CASE (with v_start for v_period: the same for a month's run); the
-- lines by days (first invoices only) and each line's amount (its own, or as before); the
-- invoice's period_start and cycle; the audit rows' periodStart (v_start) and a first invoice's
-- periodEnd and days; and the run's row written for the first invoices only when one was issued.
-- So the admin's button and the monthly run (for a self-serve institute) bill exactly as before.
-- Since the review of #215 (round 1), generate_invoices also works out each setting the owner had
-- since the last run (SS-5a.14) and bills the dearest, takes p_tenant (SF7), skips `yearly` and a
-- lapsed trial its owner did not choose for (SF5) among the first invoices, and lets an owner's
-- own choice past a void (SF4), so those diffs show these too. set_plan's diff also shows the
-- bookkeeping columns left out of its audit snapshots.

-- ─────────────────────────── Billed since the last run (SS-5a.14) ───────────────────────────
-- A run bills the highest setting in force since the last run, so an owner cannot switch a module
-- or a dearer package off just before a run and on again just after it (the review of #215, round
-- 1). Written only by the definers (billing_apply_subscription sets them, generate_invoices clears
-- them): jantrik_app has no UPDATE on either table (tested), jantrik_auth only its three module
-- columns (4b), and jantrik_platform's table grants (20261022000000) cover the new columns.
--   * tenant_modules.bill_next_run: made billable on its own by an owner's choice since the last run
--     (on, not the package's own, every module it needs on): switched on, kept beside another
--     package or building one's own, or made usable. The next run bills the module even if it is
--     off again by then.
--   * tenant_subscriptions.bill_next_packages: each package the owner left since the last run, as
--     the institute's copy (id, names, modules, bands), in the order left; the next run bills the
--     dearest of them and the plan as it stands. A JSON array (CHECK); '[]': none.
-- And when the owner last chose (the same review, SF5): tenant_subscriptions.subscribed_at, set by
-- billing_apply_subscription only. A lapsed trial is billed (its first invoice) only when its
-- owner chose after the lapse: a billing start a platform admin set on it issues nothing.
ALTER TABLE "tenant_modules" ADD COLUMN "bill_next_run" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "tenant_subscriptions"
  ADD COLUMN "bill_next_packages" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "subscribed_at" TIMESTAMPTZ(3),
  ADD CONSTRAINT tenant_subscriptions_bill_next_packages
    CHECK (jsonb_typeof(bill_next_packages) = 'array');

-- ─────────────────────────── The plan SQL (SS-5a.2) ───────────────────────────
-- An institute's plan: its name, pricing (every module's price and the minimum, a flat price, or a
-- package copied from the list), cycle, discount, days to pay, trial end and billing start. As
-- 20261228135700's platform_set_plan: a price for every module and nothing else; a package must be
-- on sale and is copied from the list (names, modules, bands) when it is newly chosen or
-- re-copied, and kept as it is otherwise (PLATFORM_STALE when the list changed since it was seen);
-- audited on both sides. Who acts: `p_actor` ADMIN with the session's admin (`p_admin`) and the
-- request's ip, no cause and no person; or SYSTEM with no admin and no ip, a cause, and the person
-- it acted for (`p_user`, an owner subscribing on /billing), which the platform's row carries in
-- its details and the institute's row as its actor. Anything else is PLATFORM_BAD_ACTOR, before
-- anything is read. Billing starts on the 1st of a month but for a self-serve institute
-- (PLATFORM_BAD_BILLING_START, after the institute's lock), whose first invoice covers the rest of
-- its month by days (SS-5a.6). An invoker (not a definer: it acts only with the rights of the
-- definer that calls it), search_path pinned, EXECUTE for jantrik_platform only, owned like
-- generate_invoices. Its name does not start with platform_: it needs no session itself (its
-- callers decide who acts). Only platform_set_plan and billing_apply_subscription call it
-- (pinned in schema-safety.test.ts).
CREATE FUNCTION set_plan(
  p_tenant_id uuid, p_plan_name text, p_pricing text, p_module_prices jsonb, p_minimum_paisa int,
  p_flat_paisa int, p_package_id uuid, p_package_seen_at timestamptz, p_cycle text,
  p_yearly_discount_percent int, p_due_days int, p_trial_ends_on date, p_billing_starts_on date,
  p_ip text, p_admin uuid, p_actor public.platform_actor, p_cause text, p_user uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := p_admin;
  -- A SYSTEM row's cause and the person it acted for (SS-5a.2), in its platform audit row's
  -- details; none for ADMIN.
  v_cause jsonb := jsonb_strip_nulls(jsonb_build_object('cause', p_cause, 'userId', p_user));
  v_old jsonb;
  v_new jsonb;
  v_current uuid;
  v_copy boolean := false;
  -- The package the plan row ends with: the institute's copy as it is (all NULL without one), or
  -- the list package being copied. The row written carries it either way: a CHECK is tested on the
  -- row an upsert proposes, before ON CONFLICT turns it into an update.
  v_pkg_id uuid;
  v_pkg_name_bn text;
  v_pkg_name_en text;
  v_pkg_modules public.module_key[];
  v_pkg_on_sale boolean;
  v_pkg_at timestamptz;
BEGIN
  -- The actor fits (as generate_invoices'): ADMIN for an admin, with no cause and no person; SYSTEM
  -- for no admin and no ip, with a cause (and the person it acted for, if any). Checked before
  -- anything is read or written.
  IF NOT coalesce((p_actor = 'ADMIN' AND p_admin IS NOT NULL AND p_cause IS NULL
                   AND p_user IS NULL)
                  OR (p_actor = 'SYSTEM' AND p_admin IS NULL AND p_ip IS NULL
                      AND p_cause IS NOT NULL), false) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_ACTOR';
  END IF;
  -- A price for every module and nothing else, each whole paisa in range; the minimum in range.
  IF p_module_prices IS NULL OR jsonb_typeof(p_module_prices) <> 'object'
     OR EXISTS (SELECT 1 FROM unnest(enum_range(NULL::public.module_key)) AS k (key)
                WHERE NOT p_module_prices ? k.key::text)
     OR EXISTS (SELECT 1 FROM jsonb_each(p_module_prices) e
                WHERE e.key <> ALL (enum_range(NULL::public.module_key)::text[])
                   OR CASE WHEN jsonb_typeof(e.value) = 'number'
                           THEN e.value::numeric NOT BETWEEN 0 AND 100000000
                                OR e.value::numeric <> trunc(e.value::numeric)
                           ELSE true END)
     OR p_minimum_paisa IS NULL OR p_minimum_paisa NOT BETWEEN 0 AND 100000000 THEN
    RAISE EXCEPTION 'PLATFORM_BAD_PRICES';
  END IF;
  IF (p_pricing = 'PACKAGE' AND p_package_id IS NULL)
     OR (p_package_id IS NULL AND p_package_seen_at IS NOT NULL) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_PACKAGE';
  END IF;
  PERFORM 1 FROM public.tenants WHERE id = p_tenant_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  -- Billing starts on the 1st of a month (the CHECK held it until 5a), but for a self-serve
  -- institute, whose first invoice covers the rest of its month by days (SS-5a.6).
  IF p_billing_starts_on IS NOT NULL
     AND p_billing_starts_on <> date_trunc('month', p_billing_starts_on)::date
     AND NOT EXISTS (SELECT 1 FROM public.tenants t
                     WHERE t.id = p_tenant_id AND t.origin = 'SELF_SERVE') THEN
    RAISE EXCEPTION 'PLATFORM_BAD_BILLING_START';
  END IF;
  -- The plan as audited: not the billing's own bookkeeping (SS-5a.14, SF5), which no plan save
  -- sets.
  SELECT to_jsonb(s) - 'id' - 'tenant_id' - 'created_at' - 'updated_at' - 'student_limit'
         - 'sms_daily_cap' - 'core_paisa' - 'attendance_paisa' - 'fees_paisa' - 'exams_paisa'
         - 'bill_next_packages' - 'subscribed_at',
         s.package_id, s.package_id, s.package_name_bn, s.package_name_en, s.package_modules
  INTO v_old, v_current, v_pkg_id, v_pkg_name_bn, v_pkg_name_en, v_pkg_modules
  FROM public.tenant_subscriptions s WHERE s.tenant_id = p_tenant_id
  FOR UPDATE;
  IF v_old IS NOT NULL THEN
    SELECT v_old || jsonb_build_object('module_prices',
                                       coalesce(jsonb_object_agg(p.module_key, p.unit_paisa),
                                                '{}'::jsonb))
    INTO v_old FROM public.tenant_module_prices p WHERE p.tenant_id = p_tenant_id;
    SELECT v_old || jsonb_build_object('package_bands',
                                       coalesce(jsonb_agg(jsonb_build_object(
                                                  'up_to_students', b.up_to_students,
                                                  'price_paisa', b.price_paisa)
                                                ORDER BY b.up_to_students NULLS LAST),
                                                '[]'::jsonb))
    INTO v_old FROM public.tenant_package_bands b WHERE b.tenant_id = p_tenant_id;
  END IF;
  -- The package: copied from the list when it is a new choice or "Use the list package".
  IF p_package_id IS NOT NULL
     AND (p_package_id IS DISTINCT FROM v_current OR p_package_seen_at IS NOT NULL) THEN
    SELECT p.id, p.name_bn, p.name_en, p.modules, p.on_sale, p.updated_at
    INTO v_pkg_id, v_pkg_name_bn, v_pkg_name_en, v_pkg_modules, v_pkg_on_sale, v_pkg_at
    FROM public.platform_packages p WHERE p.id = p_package_id FOR SHARE;
    IF NOT FOUND OR p_package_seen_at IS NULL
       OR (p_package_id IS DISTINCT FROM v_current AND NOT v_pkg_on_sale) THEN
      RAISE EXCEPTION 'PLATFORM_BAD_PACKAGE';
    END IF;
    IF v_pkg_at <> p_package_seen_at THEN RAISE EXCEPTION 'PLATFORM_STALE'; END IF;
    v_copy := true;
  END IF;
  INSERT INTO public.tenant_subscriptions AS s (
    id, tenant_id, plan_name, pricing, minimum_paisa, flat_paisa, cycle, yearly_discount_percent,
    due_days, trial_ends_on, billing_starts_on, package_id, package_name_bn, package_name_en,
    package_modules)
  VALUES (
    gen_random_uuid(), p_tenant_id, p_plan_name, p_pricing::public.plan_pricing, p_minimum_paisa,
    p_flat_paisa, p_cycle::public.billing_cycle, p_yearly_discount_percent, p_due_days,
    p_trial_ends_on, p_billing_starts_on,
    v_pkg_id, v_pkg_name_bn, v_pkg_name_en, coalesce(v_pkg_modules, '{}'::public.module_key[]))
  ON CONFLICT (tenant_id) DO UPDATE SET
    plan_name = excluded.plan_name, pricing = excluded.pricing,
    minimum_paisa = excluded.minimum_paisa, flat_paisa = excluded.flat_paisa,
    cycle = excluded.cycle, yearly_discount_percent = excluded.yearly_discount_percent,
    due_days = excluded.due_days, trial_ends_on = excluded.trial_ends_on,
    billing_starts_on = excluded.billing_starts_on,
    package_id = excluded.package_id, package_name_bn = excluded.package_name_bn,
    package_name_en = excluded.package_name_en, package_modules = excluded.package_modules,
    updated_at = now();
  INSERT INTO public.tenant_module_prices AS p (id, tenant_id, module_key, unit_paisa)
  SELECT gen_random_uuid(), p_tenant_id, e.key::public.module_key, e.value::int
  FROM jsonb_each(p_module_prices) e
  ON CONFLICT (tenant_id, module_key) DO UPDATE
    SET unit_paisa = excluded.unit_paisa, updated_at = now()
    WHERE p.unit_paisa <> excluded.unit_paisa;
  -- A new copy of the bands replaces the old one whole.
  IF v_copy THEN
    DELETE FROM public.tenant_package_bands WHERE tenant_id = p_tenant_id;
    INSERT INTO public.tenant_package_bands (id, tenant_id, up_to_students, price_paisa)
    SELECT gen_random_uuid(), p_tenant_id, b.up_to_students, b.price_paisa
    FROM public.platform_package_bands b WHERE b.package_id = p_package_id;
  END IF;
  SELECT (to_jsonb(s) - 'id' - 'tenant_id' - 'created_at' - 'updated_at' - 'student_limit'
          - 'sms_daily_cap' - 'core_paisa' - 'attendance_paisa' - 'fees_paisa' - 'exams_paisa'
          - 'bill_next_packages' - 'subscribed_at')
         || jsonb_build_object('module_prices',
                               (SELECT jsonb_object_agg(p.module_key, p.unit_paisa)
                                FROM public.tenant_module_prices p
                                WHERE p.tenant_id = p_tenant_id),
                               'package_bands',
                               (SELECT coalesce(jsonb_agg(jsonb_build_object(
                                         'up_to_students', b.up_to_students,
                                         'price_paisa', b.price_paisa)
                                       ORDER BY b.up_to_students NULLS LAST), '[]'::jsonb)
                                FROM public.tenant_package_bands b
                                WHERE b.tenant_id = p_tenant_id))
  INTO v_new FROM public.tenant_subscriptions s WHERE s.tenant_id = p_tenant_id;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), v_admin, p_actor, 'INSTITUTE_PLAN', p_tenant_id,
          'tenant_subscription', p_tenant_id::text,
          jsonb_build_object('before', v_old, 'after', v_new) || v_cause, p_ip);
  INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                 old_values, new_values)
  VALUES (gen_random_uuid(), p_tenant_id, p_user, 'tenant_subscription', p_tenant_id, 'UPDATE',
          v_old, v_new
                 || CASE WHEN p_actor = 'SYSTEM'
                         THEN jsonb_build_object('via', 'system', 'cause', p_cause)
                         ELSE jsonb_build_object('via', 'platform', 'platformAdminId', v_admin)
                    END);
END $$;

REVOKE ALL ON FUNCTION set_plan(uuid, text, text, jsonb, integer, integer, uuid, timestamptz, text,
                                integer, integer, date, date, text, uuid, platform_actor, text,
                                uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION set_plan(uuid, text, text, jsonb, integer, integer, uuid, timestamptz,
                                   text, integer, integer, date, date, text, uuid, platform_actor,
                                   text, uuid)
  TO jantrik_platform;

-- ─────────────────────────── The platform's plan form ───────────────────────────
-- Replaced in place by its owner: the signature, grants and settings are kept. The session check
-- is the same call as before (it raises without a live session); the plan is the helper's.
SET ROLE jantrik_platform;

CREATE OR REPLACE FUNCTION platform_set_plan(
  p_tenant_id uuid, p_plan_name text, p_pricing text, p_module_prices jsonb, p_minimum_paisa int,
  p_flat_paisa int, p_package_id uuid, p_package_seen_at timestamptz, p_cycle text,
  p_yearly_discount_percent int, p_due_days int, p_trial_ends_on date, p_billing_starts_on date,
  p_ip text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
BEGIN
  PERFORM public.set_plan(p_tenant_id, p_plan_name, p_pricing, p_module_prices, p_minimum_paisa,
                          p_flat_paisa, p_package_id, p_package_seen_at, p_cycle,
                          p_yearly_discount_percent, p_due_days, p_trial_ends_on,
                          p_billing_starts_on, p_ip, v_admin, 'ADMIN', NULL, NULL);
END $$;

RESET ROLE;

-- ─────────────────────────── The billing SQL, with the first invoices ───────────────────────────
-- As 20261228164400's (its comment holds for a month's run), and two changes:
--   * SYSTEM only (SS-5a.8): a run by the system bills self-serve institutes only; a platform-made
--     one is skipped as `platformMade` (unlocked), and a platform admin bills it with the button
--     (SS-15). The button (ADMIN) bills every institute, as before.
--   * `p_first` (SS-5a.6, SS-5a.7; SYSTEM only, with no month and no issue date): the first
--     invoices. A self-serve subscriber with a MONTHLY plan (else `yearly`: billed in whole years
--     by the month's run, from a 1st) whose billing_starts_on is not after its own today and not
--     before the 1st of the month before it (else `notStarted`, `old`): an ACTIVE one, or a lapsed
--     trial that subscribed (an open TRIAL_LAPSED exit; ARCHIVED, or TRIAL until the move; its
--     owner chose after the lapse: subscribed_at, SF5), gets one invoice from its billing start to
--     the end of that month, issued today: cycle MONTHLY, one month on each line, and each line
--     (the MINIMUM line too) × the days ÷ the month's days, rounded to the paisa (round() of a
--     positive numeric: half up); the total is the sum. The lines are worked out as a month's run works them out (the active students counted
--     now). `exists` (a live invoice over those days; looked for before the lock too) and `voided`
--     (SS-3.3, word for word) hold as for a month's run; so does `free`: no ৳0 invoice. The run's
--     audit row (cause FIRST_INVOICE) is written only when it issued one (it runs daily).
--   * `p_tenant` (the review of #215, round 1, SF7; first invoices only): one institute's first
--     invoice, by the same SQL, in the owner's own choice (billing_apply_subscription); NULL:
--     every institute (the daily sweep). A void does not hold it (SF4): the choice came after it.
-- Run only inside platform_generate_invoices, platform_system_generate_invoices,
-- platform_system_first_invoices and billing_apply_subscription (pinned in
-- schema-safety.test.ts).
CREATE FUNCTION generate_invoices(p_month date, p_issued_on date, p_ip text, p_admin uuid,
                                  p_actor public.platform_actor, p_cause text, p_first boolean,
                                  p_tenant uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := p_admin;
  -- A SYSTEM row's cause (SS-3.1), in its platform audit rows' details; none for ADMIN.
  v_cause jsonb := jsonb_strip_nulls(jsonb_build_object('cause', p_cause));
  v_period date := date_trunc('month', p_month)::date;
  r record;
  c record;
  v_months int;
  -- The invoice's first day: the run's month (v_period), or a first invoice's billing start.
  v_start date;
  v_end date;
  -- A first invoice (SS-5a.6): the days it covers, of the days in its month.
  v_days int;
  v_month_days int;
  v_active bigint;
  v_lines jsonb;
  v_month_paisa bigint;
  v_band_to int;
  v_band_price int;
  v_band_from int;
  v_subtotal bigint;
  v_discount bigint;
  v_total bigint;
  v_issued date;
  v_invoice uuid;
  v_reason text;
  v_created int := 0;
  v_skipped jsonb := '{}'::jsonb;
  -- The institutes a SYSTEM run skipped as `voided` (SS-3.3), in the run's order.
  v_voided jsonb := '[]'::jsonb;
  -- The settings since the last run (SS-5a.14): each worked out in full; the dearest is billed.
  v_set record;
  v_pricing public.plan_pricing;
  v_bands jsonb;
  v_pkg_name_bn text;
  v_pkg_name_en text;
  v_pkg_modules public.module_key[];
  v_set_lines jsonb;
  v_set_subtotal bigint;
  v_set_discount bigint;
  -- The held package billed (a copy from bill_next_packages), or NULL: the plan as it stands.
  v_held jsonb;
BEGIN
  -- The actor fits (SS-3.2): ADMIN for an admin, with no cause; SYSTEM for no admin and no ip,
  -- with a cause. Checked before anything is read or written.
  IF NOT coalesce((p_actor = 'ADMIN' AND p_admin IS NOT NULL AND p_cause IS NULL)
                  OR (p_actor = 'SYSTEM' AND p_admin IS NULL AND p_ip IS NULL
                      AND p_cause IS NOT NULL), false) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_ACTOR';
  END IF;
  -- The first invoices (SS-5a.7) are the system's alone, with no month and no issue date (each is
  -- issued today, from its own billing start); a month's run says which month, and bills every
  -- institute (one institute: first invoices only, SF7). Before anything is read.
  IF p_first IS NULL
     OR (p_first AND (p_actor IS DISTINCT FROM 'SYSTEM' OR p_month IS NOT NULL
                      OR p_issued_on IS NOT NULL))
     OR (NOT p_first AND p_tenant IS NOT NULL) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_ACTOR';
  END IF;
  -- READ COMMITTED only (SS-3.2, review round 2): each institute is locked, then read, which sees
  -- a change committed meanwhile only at that level (MD-31; as 20261129140500's seat guards). The
  -- API's transactions are READ COMMITTED and check it first. Not mapped by platformDbError: a
  -- server fault, a logged 500, never a 4xx (and not 40001: a retry cannot fix it).
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: invoices are generated under READ COMMITTED only';
  END IF;
  IF NOT p_first AND (p_month IS NULL
     OR v_period > (date_trunc('month', now() AT TIME ZONE 'Asia/Dhaka') + interval '1 month')::date) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_MONTH';
  END IF;
  IF p_issued_on IS NOT NULL
     AND (p_issued_on > (now() AT TIME ZONE 'Asia/Dhaka')::date
          OR p_issued_on < (now() AT TIME ZONE 'Asia/Dhaka')::date - 400) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_DATE';
  END IF;
  FOR r IN
    SELECT t.id, t.status, t.timezone, s.plan_name, s.pricing, s.minimum_paisa, s.flat_paisa,
           s.cycle, s.yearly_discount_percent, s.due_days, s.billing_starts_on,
           -- Self-serve step 5a: the marker, the institute's own today, and (first invoices only)
           -- an open TRIAL_LAPSED exit: a lapsed trial that subscribed (SS-5a.3), its owner's
           -- choice made after the lapse (subscribed_at; the review of #215, round 1, SF5): a
           -- plan a platform admin set on it is no subscription (`trial` or `suspended`).
           t.origin, (now() AT TIME ZONE t.timezone)::date AS today,
           p_first AND EXISTS (SELECT 1 FROM public.tenant_exits e
                               WHERE e.institute_id = t.id AND e.cancelled_at IS NULL
                                 AND e.kind = 'TRIAL_LAPSED'
                                 AND s.subscribed_at >= e.created_at) AS lapsed
    FROM public.tenants t
    LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
    WHERE p_tenant IS NULL OR t.id = p_tenant
    ORDER BY t.created_at, t.id
  LOOP
    -- A quick look first (no lock): trial, suspended or without a plan is skipped at once.
    v_reason := CASE
      -- SYSTEM only (SS-5a.8): the system's runs bill self-serve institutes only; a platform-made
      -- one is billed by an admin's button, as before (SS-15). Never locked by them.
      WHEN p_actor = 'SYSTEM' AND r.origin IS DISTINCT FROM 'SELF_SERVE' THEN 'platformMade'
      -- A first invoice (SS-5a.7): a subscriber with a plan whose billing has started by its own
      -- today, at most since the 1st of the month before (nothing older is billed by itself): a
      -- lapsed trial that subscribed (read-only), or an ACTIVE one, from its billing start to the
      -- end of that month (a start on the 1st: the whole month, the month's run's unless it ran
      -- before the subscription; whichever comes second finds the first's invoice).
      WHEN p_first THEN CASE
        WHEN r.plan_name IS NULL THEN 'noPlan'
        -- A yearly plan (a platform admin's deal: the owner chooses MONTHLY only) is billed in
        -- whole years from a 1st by the month's run or the button, never by a month's first
        -- invoice (the review of #215, round 1): else the order of the runs on the 1st decides.
        WHEN r.cycle <> 'MONTHLY' THEN 'yearly'
        WHEN r.billing_starts_on IS NULL OR r.billing_starts_on > r.today THEN 'notStarted'
        WHEN r.billing_starts_on < (date_trunc('month', r.today) - interval '1 month')::date
          THEN 'old'
        WHEN r.lapsed AND r.status IN ('TRIAL', 'ARCHIVED') THEN NULL
        WHEN r.status = 'TRIAL' THEN 'trial'
        WHEN r.status <> 'ACTIVE' THEN 'suspended'
        -- Billed already (any live invoice over its part month): never locked again.
        WHEN EXISTS (SELECT 1 FROM public.platform_invoices i
                     WHERE i.tenant_id = r.id AND i.status <> 'VOID'
                       AND i.period_start <= (date_trunc('month', r.billing_starts_on)
                                              + interval '1 month - 1 day')::date
                       AND i.period_end >= r.billing_starts_on) THEN 'exists'
      END
      WHEN r.status = 'TRIAL' THEN 'trial'
      WHEN r.status <> 'ACTIVE' THEN 'suspended'
      WHEN r.plan_name IS NULL THEN 'noPlan'
    END;
    IF v_reason IS NULL THEN
      -- A candidate: lock it, then decide on its current state (a change committed meanwhile
      -- counts). The lock and the read are two statements: a plan save holds the institute's row
      -- without updating it, so a read in the locking statement would keep the snapshot taken
      -- before the wait and bill the old plan's pricing and minimum with the new module prices,
      -- which the next statements read (the review of 2c). For a package, the old package's names
      -- and modules with the new copy's bands.
      PERFORM 1 FROM public.tenants t WHERE t.id = r.id FOR NO KEY UPDATE;
      SELECT t.id, t.status, t.timezone, s.plan_name, s.pricing, s.minimum_paisa, s.flat_paisa,
             s.cycle, s.yearly_discount_percent, s.due_days, s.billing_starts_on,
             s.package_name_bn, s.package_name_en, s.package_modules, s.bill_next_packages,
             t.origin, (now() AT TIME ZONE t.timezone)::date AS today,
             p_first AND EXISTS (SELECT 1 FROM public.tenant_exits e
                                 WHERE e.institute_id = t.id AND e.cancelled_at IS NULL
                                   AND e.kind = 'TRIAL_LAPSED'
                                   AND s.subscribed_at >= e.created_at) AS lapsed
      INTO c
      FROM public.tenants t
      LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
      WHERE t.id = r.id;
      IF p_first THEN
        -- The rest of the month billing starts in, one month on each line (SS-5a.6).
        v_months := 1;
        v_start := c.billing_starts_on;
        v_end := (date_trunc('month', v_start) + interval '1 month - 1 day')::date;
      ELSE
        v_months := CASE WHEN c.cycle = 'YEARLY' THEN 12 ELSE 1 END;
        v_start := v_period;
        v_end := (v_period + make_interval(months => v_months) - interval '1 day')::date;
      END IF;
      v_reason := CASE
        WHEN p_actor = 'SYSTEM' AND c.origin IS DISTINCT FROM 'SELF_SERVE' THEN 'platformMade'
        WHEN p_first THEN CASE
          WHEN c.plan_name IS NULL THEN 'noPlan'
          WHEN c.cycle <> 'MONTHLY' THEN 'yearly'
          WHEN c.billing_starts_on IS NULL OR c.billing_starts_on > c.today THEN 'notStarted'
          WHEN c.billing_starts_on < (date_trunc('month', c.today) - interval '1 month')::date
            THEN 'old'
          WHEN c.lapsed AND c.status IN ('TRIAL', 'ARCHIVED') THEN NULL
          WHEN c.status = 'TRIAL' THEN 'trial'
          WHEN c.status <> 'ACTIVE' THEN 'suspended'
        END
        WHEN c.status = 'TRIAL' THEN 'trial'
        WHEN c.status <> 'ACTIVE' THEN 'suspended'
        WHEN c.plan_name IS NULL THEN 'noPlan'
        WHEN c.billing_starts_on IS NULL OR c.billing_starts_on > v_period THEN 'notStarted'
      END;
      -- Then the invoices over these days, for every run (v_start: the run's month, or the first
      -- invoice's billing start).
      v_reason := coalesce(v_reason, CASE
        WHEN EXISTS (SELECT 1 FROM public.platform_invoices i
                     WHERE i.tenant_id = c.id AND i.status <> 'VOID'
                       AND i.period_start <= v_end AND i.period_end >= v_start) THEN 'exists'
        -- SYSTEM only (SS-3.3): a VOID invoice over these months holds the institute until an
        -- admin bills it again: until a live invoice of it is created after the void by an
        -- admin's run (its INVOICE_ISSUE row, written with it, says ADMIN), never by a system
        -- run. That row is written in the invoice's own transaction, so it has the invoice's
        -- created_at (both now()), and names the institute, so the audit log's
        -- (target_tenant_id, created_at) index finds it. An ADMIN row with another created_at,
        -- such as one an admin's session writes through platform_audit naming a system-issued
        -- invoice, does not count (review round 3). Not for an owner's own choice (p_tenant; the
        -- review of #215, round 1, SF4): made now, it came after every void there is, and asks
        -- for the invoice again (a lapsed trial whose first invoice an admin voided may choose
        -- again, and stays read-only until it is issued); the daily sweep still holds.
        WHEN p_actor = 'SYSTEM' AND p_tenant IS NULL
             AND EXISTS (SELECT 1 FROM public.platform_invoices i
                         WHERE i.tenant_id = c.id AND i.status = 'VOID'
                           AND i.period_start <= v_end AND i.period_end >= v_start
                           AND NOT EXISTS (
                             SELECT 1 FROM public.platform_invoices l
                             JOIN public.platform_audit_logs a
                               ON a.target_tenant_id = c.id AND a.created_at > i.voided_at
                              AND a.created_at = l.created_at
                              AND a.action = 'INVOICE_ISSUE' AND a.entity = 'platform_invoice'
                              AND a.entity_id = l.id::text AND a.actor = 'ADMIN'
                             WHERE l.tenant_id = c.id AND l.status <> 'VOID'
                               AND l.created_at > i.voided_at)) THEN 'voided'
      END);
    END IF;
    IF v_reason IS NULL THEN
      SELECT count(*) INTO v_active FROM public.students st
      WHERE st.tenant_id = c.id AND st.status = 'ACTIVE' AND st.deleted_at IS NULL;
      -- The settings to bill by (SS-5a.14): the plan as it stands (0), then each package the owner
      -- left since the last run, in the order left (bill_next_packages). Each is worked out in
      -- full, with the same students, the institute's own prices and minimum, and by days for a
      -- first invoice; the dearest total is billed, the plan on a tie. In every one, a module is
      -- billed when it was usable since the last run: flagged (bill_next_run: made billable on its
      -- own by an owner's choice since then), or on now with every module it needs on or flagged
      -- (SS-2b.10). A flagged module that needs another is not
      -- checked again: its flag says it was usable. Without flags or held packages (a
      -- platform-made institute always), the plan alone, as before.
      v_total := NULL;
      v_held := NULL;
      FOR v_set IN
        SELECT 0::bigint AS n, NULL::jsonb AS pkg
        UNION ALL
        SELECT h.n, h.pkg
        FROM jsonb_array_elements(coalesce(c.bill_next_packages, '[]'::jsonb))
               WITH ORDINALITY AS h (pkg, n)
        ORDER BY 1
      LOOP
        v_pricing := CASE WHEN v_set.pkg IS NULL THEN c.pricing ELSE 'PACKAGE' END;
        IF v_pricing = 'FLAT' THEN
          v_set_lines := jsonb_build_array(
            jsonb_build_object('kind', 'FLAT', 'active', NULL, 'unit', c.flat_paisa, 'sort', 0));
        ELSIF v_pricing = 'PACKAGE' THEN
          -- The institute's copy (its bands are tenant_package_bands), or a held copy (its own).
          IF v_set.pkg IS NULL THEN
            SELECT coalesce(jsonb_agg(jsonb_build_object('up_to_students', b.up_to_students,
                                                         'price_paisa', b.price_paisa)),
                            '[]'::jsonb)
            INTO v_bands
            FROM public.tenant_package_bands b WHERE b.tenant_id = c.id;
            v_pkg_name_bn := c.package_name_bn;
            v_pkg_name_en := c.package_name_en;
            v_pkg_modules := c.package_modules;
          ELSE
            v_bands := coalesce(v_set.pkg -> 'bands', '[]'::jsonb);
            v_pkg_name_bn := v_set.pkg ->> 'nameBn';
            v_pkg_name_en := v_set.pkg ->> 'nameEn';
            v_pkg_modules := ARRAY(SELECT jsonb_array_elements_text(v_set.pkg -> 'modules'))
                               ::public.module_key[];
          END IF;
          -- The band of the active students counted now (as the MODULE lines'): the first whose
          -- upper count reaches them, else the open band (NULL, the last).
          SELECT b.up_to_students, b.price_paisa INTO v_band_to, v_band_price
          FROM jsonb_to_recordset(v_bands) AS b (up_to_students int, price_paisa int)
          WHERE b.up_to_students IS NULL OR b.up_to_students >= v_active
          ORDER BY b.up_to_students NULLS LAST
          LIMIT 1;
          IF NOT FOUND THEN
            -- Not possible through the plan's functions. The plan: nothing to bill it by; a held
            -- copy: no setting to bill by.
            IF v_set.pkg IS NULL THEN
              v_reason := 'noPackage';
              EXIT;
            END IF;
            CONTINUE;
          END IF;
          -- Its lowest count: the band below's upper count + 1, or 0 for the first band.
          SELECT coalesce(max(b.up_to_students) + 1, 0) INTO v_band_from
          FROM jsonb_to_recordset(v_bands) AS b (up_to_students int, price_paisa int)
          WHERE b.up_to_students < coalesce(v_band_to, 2147483647);
          -- One PACKAGE line, the band's price a month (৳0 is written too: it names the plan).
          -- `active` stays NULL (the amount is the price, not per student); `students` is the
          -- count that picked the band. Sort 0: CORE, always included, is never a line beside it.
          v_set_lines := jsonb_build_array(jsonb_build_object(
            'kind', 'PACKAGE', 'active', NULL, 'students', v_active, 'unit', v_band_price,
            'sort', 0, 'nameBn', v_pkg_name_bn, 'nameEn', v_pkg_name_en,
            'from', v_band_from, 'to', v_band_to));
          -- The modules on outside the package, per student as in 2b (CORE never: it is always
          -- included), billed as above when usable since the last run. A required module inside
          -- the package counts as on only if it is on (or flagged) in tenant_modules.
          SELECT v_set_lines || coalesce(jsonb_agg(jsonb_build_object(
                                           'kind', 'MODULE', 'module', p.module_key,
                                           'active', v_active, 'unit', p.unit_paisa,
                                           'sort', array_position(
                                                     enum_range(NULL::public.module_key),
                                                     p.module_key) - 1)
                                         ORDER BY p.module_key), '[]'::jsonb)
          INTO v_set_lines
          FROM public.tenant_module_prices p
          WHERE p.tenant_id = c.id AND p.unit_paisa > 0 AND p.module_key <> 'CORE'
            AND p.module_key <> ALL (v_pkg_modules)
            AND EXISTS (SELECT 1 FROM public.tenant_modules tm
                        WHERE tm.tenant_id = c.id AND tm.module_key = p.module_key
                          AND (tm.bill_next_run
                               OR (tm.enabled
                                   AND NOT EXISTS (
                                     SELECT 1 FROM public.module_needs() n
                                     WHERE n.module_key = p.module_key
                                       AND NOT EXISTS (
                                         SELECT 1 FROM public.tenant_modules m
                                         WHERE m.tenant_id = c.id AND m.module_key = n.needs
                                           AND (m.enabled OR m.bill_next_run))))));
        ELSE
          -- CORE always; the other modules when usable since the last run, as above. A price of
          -- 0 (or no row) is free: no line. A module on while its required module is off does
          -- nothing and is not billed (the owner, 28 Dec 2026, SS-2b.10), so the minimum below is
          -- compared without it. In module_key's order (CORE first, then PLATFORM_MODULES'),
          -- sorted by the key's place.
          SELECT coalesce(jsonb_agg(jsonb_build_object(
                            'kind', 'MODULE', 'module', p.module_key, 'active', v_active,
                            'unit', p.unit_paisa,
                            'sort', array_position(enum_range(NULL::public.module_key),
                                                   p.module_key) - 1)
                          ORDER BY p.module_key), '[]'::jsonb)
          INTO v_set_lines
          FROM public.tenant_module_prices p
          WHERE p.tenant_id = c.id AND p.unit_paisa > 0
            AND (p.module_key = 'CORE'
                 OR EXISTS (SELECT 1 FROM public.tenant_modules tm
                            WHERE tm.tenant_id = c.id AND tm.module_key = p.module_key
                              AND (tm.bill_next_run
                                   OR (tm.enabled
                                       AND NOT EXISTS (
                                         SELECT 1 FROM public.module_needs() n
                                         WHERE n.module_key = p.module_key
                                           AND NOT EXISTS (
                                             SELECT 1 FROM public.tenant_modules m
                                             WHERE m.tenant_id = c.id AND m.module_key = n.needs
                                               AND (m.enabled OR m.bill_next_run)))))));
          -- Below the monthly minimum, a MINIMUM line adds the difference (for each month).
          SELECT coalesce(sum((l->>'unit')::bigint * (l->>'active')::bigint), 0)
          INTO v_month_paisa FROM jsonb_array_elements(v_set_lines) l;
          IF v_month_paisa < c.minimum_paisa THEN
            v_set_lines := v_set_lines || jsonb_build_array(jsonb_build_object(
              'kind', 'MINIMUM', 'active', NULL, 'unit', c.minimum_paisa - v_month_paisa,
              'sort', 900));
          END IF;
        END IF;
        -- A first invoice (SS-5a.6): each line × its days ÷ the month's days, rounded to the
        -- paisa, half up (round() of a positive numeric), the MINIMUM line too; the total is their
        -- sum.
        IF p_first THEN
          v_days := v_end - v_start + 1;
          v_month_days := extract(day FROM v_end)::int;
          SELECT coalesce(jsonb_agg(l.v || jsonb_build_object(
                            'amount', round((l.v->>'unit')::numeric
                                            * coalesce((l.v->>'active')::numeric, 1)
                                            * v_days / v_month_days)::bigint)
                          ORDER BY l.n), '[]'::jsonb)
          INTO v_set_lines FROM jsonb_array_elements(v_set_lines) WITH ORDINALITY AS l (v, n);
        END IF;
        -- A line's amount: its own (a first invoice's), else unit × students × months.
        SELECT coalesce(sum(coalesce((l->>'amount')::bigint,
                                     (l->>'unit')::bigint * coalesce((l->>'active')::bigint, 1)
                                       * v_months)), 0)
        INTO v_set_subtotal FROM jsonb_array_elements(v_set_lines) l;
        v_set_discount := CASE WHEN v_months = 12
                               THEN round(v_set_subtotal * c.yearly_discount_percent / 100.0)::bigint
                               ELSE 0 END;
        -- The dearest so far (the plan, first, wins a tie).
        IF v_total IS NULL OR v_set_subtotal - v_set_discount > v_total THEN
          v_lines := v_set_lines;
          v_subtotal := v_set_subtotal;
          v_discount := v_set_discount;
          v_total := v_set_subtotal - v_set_discount;
          v_held := v_set.pkg;
        END IF;
      END LOOP;
      IF v_reason IS NOT NULL THEN
        NULL; -- noPackage (2c): nothing to bill it by
      ELSIF v_total <= 0 THEN
        v_reason := 'free';
      ELSIF v_subtotal > 2147483647 THEN
        v_reason := 'tooLarge'; -- a mistyped price: skip it, the others still get theirs
      END IF;
    END IF;
    IF v_reason IS NOT NULL THEN
      v_skipped := jsonb_set(v_skipped, ARRAY[v_reason],
                             to_jsonb(coalesce((v_skipped->>v_reason)::int, 0) + 1));
      IF v_reason = 'voided' THEN -- SYSTEM only (above)
        v_voided := v_voided || to_jsonb(c.id::text);
      END IF;
      CONTINUE;
    END IF;

    v_issued := coalesce(p_issued_on, (now() AT TIME ZONE c.timezone)::date);
    v_invoice := NULL;
    INSERT INTO public.platform_invoices (id, tenant_id, period_start, period_end, cycle,
                                          issued_on, due_on, total_paisa)
    VALUES (gen_random_uuid(), c.id, v_start,
            v_end, CASE WHEN p_first THEN 'MONTHLY'::public.billing_cycle ELSE c.cycle END,
            v_issued, v_issued + c.due_days, v_total)
    ON CONFLICT (tenant_id, period_start) WHERE status <> 'VOID' DO NOTHING
    RETURNING id INTO v_invoice;
    IF v_invoice IS NULL THEN -- issued meanwhile by another admin
      v_skipped := jsonb_set(v_skipped, ARRAY['exists'],
                             to_jsonb(coalesce((v_skipped->>'exists')::int, 0) + 1));
      CONTINUE;
    END IF;
    -- A PACKAGE line keeps the count that picked its band (`students`) and names its package and
    -- band; every other line as in 2b.
    INSERT INTO public.platform_invoice_lines (id, tenant_id, invoice_id, kind, module_key,
                                               active_students, unit_paisa, months, amount_paisa,
                                               sort_order, package_name_bn, package_name_en,
                                               band_from_students, band_to_students)
    SELECT gen_random_uuid(), c.id, v_invoice, (l->>'kind')::public.invoice_line_kind,
           (l->>'module')::public.module_key,
           coalesce((l->>'active')::int, (l->>'students')::int), (l->>'unit')::int, v_months,
           coalesce((l->>'amount')::bigint,
                    (l->>'unit')::bigint * coalesce((l->>'active')::bigint, 1) * v_months)::int,
           (l->>'sort')::int, l->>'nameBn', l->>'nameEn', (l->>'from')::int, (l->>'to')::int
    FROM jsonb_array_elements(v_lines) l;
    IF v_discount > 0 THEN
      INSERT INTO public.platform_invoice_lines (id, tenant_id, invoice_id, kind, active_students,
                                                 unit_paisa, months, amount_paisa, sort_order)
      VALUES (gen_random_uuid(), c.id, v_invoice, 'DISCOUNT', NULL, 0, 12, -v_discount, 901);
    END IF;
    INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                            entity_id, details, ip)
    VALUES (gen_random_uuid(), v_admin, p_actor, 'INVOICE_ISSUE', c.id, 'platform_invoice',
            v_invoice::text,
            jsonb_build_object('periodStart', v_start, 'totalPaisa', v_total,
                               'issuedOn', v_issued, 'activeStudents', v_active) || v_cause
              -- A first invoice (SS-5a.6): its last day and the days it covers.
              || CASE WHEN p_first
                      THEN jsonb_build_object('periodEnd', v_end, 'days', v_days,
                                              'monthDays', v_month_days)
                      ELSE '{}'::jsonb END
              -- A package held since the last run billed instead of the plan (SS-5a.14).
              || CASE WHEN v_held IS NOT NULL
                      THEN jsonb_build_object('heldPackageId', v_held ->> 'id')
                      ELSE '{}'::jsonb END,
            p_ip);
    INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                   new_values)
    VALUES (gen_random_uuid(), c.id, NULL, 'platform_invoice', v_invoice, 'CREATE',
            jsonb_build_object('periodStart', v_start, 'totalPaisa', v_total,
                               'issuedOn', v_issued)
              || CASE WHEN p_first THEN jsonb_build_object('periodEnd', v_end, 'days', v_days)
                      ELSE '{}'::jsonb END
              || CASE WHEN p_actor = 'SYSTEM' THEN jsonb_build_object('via', 'system')
                      ELSE jsonb_build_object('via', 'platform', 'platformAdminId', v_admin) END);
    -- Everything since the last run is billed now (SS-5a.14): the held packages and the modules'
    -- flags are cleared, for this institute only and only now that its invoice is written (one
    -- skipped keeps them for the next run). Under the institute's lock, taken above, which every
    -- choice takes first; in a choice's order (the plan row, then the modules). updated_at stays:
    -- it marks a real switch (module_off_since, P2-1.7).
    UPDATE public.tenant_subscriptions SET bill_next_packages = '[]'::jsonb
    WHERE tenant_id = c.id AND bill_next_packages <> '[]'::jsonb;
    UPDATE public.tenant_modules SET bill_next_run = false
    WHERE tenant_id = c.id AND bill_next_run;
    v_created := v_created + 1;
  END LOOP;
  -- The run's row; the first invoices' (daily) only when they issued one.
  IF p_first AND v_created = 0 THEN
    RETURN jsonb_build_object('created', v_created, 'skipped', v_skipped);
  END IF;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, entity, details, ip)
  VALUES (gen_random_uuid(), v_admin, p_actor, 'INVOICES_GENERATE', 'platform_invoice',
          jsonb_build_object('month', v_period, 'issuedOn', p_issued_on, 'created', v_created,
                             'skipped', v_skipped) || v_cause
            -- SYSTEM only (SS-3.3): the ids of the institutes the run held, kept in its audit
            -- details (no page shows them yet: SS-3.7).
            || CASE WHEN p_actor = 'SYSTEM' THEN jsonb_build_object('voidedTenants', v_voided)
                    ELSE '{}'::jsonb END, p_ip);
  RETURN jsonb_build_object('created', v_created, 'skipped', v_skipped);
END $$;

REVOKE ALL ON FUNCTION generate_invoices(date, date, text, uuid, platform_actor, text, boolean,
                                         uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION generate_invoices(date, date, text, uuid, platform_actor, text, boolean,
                                            uuid)
  TO jantrik_platform;

-- Its two callers, made again by their owner (signatures, grants and settings kept) with
-- `p_first` false and no institute: they bill as before.
SET ROLE jantrik_platform;

CREATE OR REPLACE FUNCTION platform_system_generate_invoices() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RETURN public.generate_invoices(date_trunc('month', now() AT TIME ZONE 'Asia/Dhaka')::date,
                                  NULL, NULL, NULL, 'SYSTEM', 'MONTHLY_INVOICES', false, NULL);
END $$;

CREATE OR REPLACE FUNCTION platform_generate_invoices(p_month date, p_issued_on date, p_ip text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
BEGIN
  RETURN public.generate_invoices(p_month, p_issued_on, p_ip, v_admin, 'ADMIN', NULL, false,
                                  NULL);
END $$;

RESET ROLE;

-- The six-argument helper, now uncalled (by its owner, the migration's role).
DROP FUNCTION generate_invoices(date, date, text, uuid, platform_actor, text);

-- ─────────────────────────── The first invoices (SS-5a.7) ───────────────────────────
-- No parameters and no session: every first invoice due today, as SYSTEM with cause
-- FIRST_INVOICE. It takes nothing from its caller. Idempotent (a second run, or one at the same
-- time, issues nothing more). The daily job's safety net: an owner's choice issues its own first
-- invoice in its transaction (billing_apply_subscription, SF7).
-- A definer owned by jantrik_platform, EXECUTE for jantrik_platform_app only (PlatformSystemService).
CREATE FUNCTION platform_system_first_invoices() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RETURN public.generate_invoices(NULL, NULL, NULL, NULL, 'SYSTEM', 'FIRST_INVOICE', true, NULL);
END $$;

REVOKE ALL ON FUNCTION platform_system_first_invoices() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_system_first_invoices() TO jantrik_platform_app;
ALTER FUNCTION platform_system_first_invoices() OWNER TO jantrik_platform;

-- ─────────────────────────── The offer (SS-5a.4, SS-5a.5) ───────────────────────────
-- What an owner may choose on /billing, from the list: the billing models (SS-2c.7), the list
-- minimum, every module's list price (a missing row: 0), and when the models allow packages, the
-- packages on sale in the list's order with their modules and bands (`seenAt`: the package's last
-- change, in UTC). `onSale`: a package can be chosen, or the models allow modules and a module's
-- price or the minimum is above 0. `version`: an md5 of all of it but `onSale` (the same text
-- whatever the session's time zone: no timestamp is printed in it but `seenAt`, as UTC).
-- An invoker, search_path pinned, EXECUTE for jantrik_platform only (platform_system_billing_offer
-- and billing_apply_subscription), owned like generate_invoices.
CREATE FUNCTION billing_offer() RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  WITH o AS (
    SELECT jsonb_build_object(
      'models', s.billing_models,
      'minimumPaisa', s.monthly_minimum_paisa,
      'modulePrices', (SELECT jsonb_object_agg(k.key, coalesce(p.unit_paisa, 0))
                       FROM unnest(enum_range(NULL::public.module_key)) AS k (key)
                       LEFT JOIN public.platform_module_prices p ON p.module_key = k.key),
      'packages',
        CASE WHEN s.billing_models IN ('PACKAGES', 'BOTH') THEN
          (SELECT coalesce(jsonb_agg(jsonb_build_object(
                    'id', pk.id, 'nameBn', pk.name_bn, 'nameEn', pk.name_en,
                    'modules', to_jsonb(pk.modules),
                    'bands', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                                                'upToStudents', b.up_to_students,
                                                'pricePaisa', b.price_paisa)
                                              ORDER BY b.up_to_students NULLS LAST), '[]'::jsonb)
                              FROM public.platform_package_bands b WHERE b.package_id = pk.id),
                    'seenAt', to_char(pk.updated_at AT TIME ZONE 'UTC',
                                      'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
                  ORDER BY pk.sort_order, pk.created_at, pk.id), '[]'::jsonb)
           FROM public.platform_packages pk WHERE pk.on_sale)
          ELSE '[]'::jsonb END) AS v
    FROM public.platform_settings s
    WHERE s.id = 1
  )
  SELECT o.v || jsonb_build_object(
           'onSale',
             (o.v ->> 'models' IN ('PACKAGES', 'BOTH') AND jsonb_array_length(o.v -> 'packages') > 0)
             OR (o.v ->> 'models' IN ('MODULES', 'BOTH')
                 AND ((o.v ->> 'minimumPaisa')::int > 0
                      OR EXISTS (SELECT 1 FROM jsonb_each_text(o.v -> 'modulePrices') e
                                 WHERE e.value::int > 0))),
           'version', md5(o.v::text))
  FROM o
$$;

REVOKE ALL ON FUNCTION billing_offer() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_offer() TO jantrik_platform;

-- The offer for GET /billing, read on the platform login (PlatformSystemService): no parameters,
-- no session, no write; it names no institute. A definer owned by jantrik_platform, EXECUTE for
-- jantrik_platform_app only.
CREATE FUNCTION platform_system_billing_offer() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT public.billing_offer()
$$;

REVOKE ALL ON FUNCTION platform_system_billing_offer() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_system_billing_offer() TO jantrik_platform_app;
ALTER FUNCTION platform_system_billing_offer() OWNER TO jantrik_platform;

-- The institute's own version (SS-5a.4): an md5 of its status, its plan row's last write (the
-- row version's transaction, `xmin`, and updated_at in UTC) and the modules on. Every plan save
-- (set_plan rewrites the row, even within a millisecond of another), module switch, activation and
-- lapse changes it. The signed context's institute only. An invoker,
-- search_path pinned: jantrik_app runs it in GET /billing (it reads what the app may read of its
-- own institute) and jantrik_platform inside billing_apply_subscription; owned like
-- generate_invoices.
CREATE FUNCTION billing_version() RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT md5(concat_ws('|', t.status::text, coalesce(s.xmin::text, '-'),
                       coalesce(to_char(s.updated_at AT TIME ZONE 'UTC',
                                        'YYYY-MM-DD"T"HH24:MI:SS.US'), '-'),
                       coalesce((SELECT string_agg(m.module_key::text, ',' ORDER BY m.module_key)
                                 FROM public.tenant_modules m
                                 WHERE m.tenant_id = t.id AND m.enabled), '-')))
  FROM public.tenants t
  LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
  WHERE t.id = (SELECT public.app_current_tenant_id())
$$;

REVOKE ALL ON FUNCTION billing_version() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_version() TO jantrik_app, jantrik_platform;

-- ─────────────────────────── An owner's choice (SS-5a.1 to SS-5a.5, SS-5a.10) ───────────────────────────
-- The writes of an owner's subscription, or of an ACTIVE subscriber's change (SS-14). Takes the
-- institute and the person from the signed context only, and re-checks everything itself (it
-- trusts no caller): refuses, before writing anything,
--   * BILLING_READ_COMMITTED: a transaction not READ COMMITTED (it locks, then reads);
--   * BILLING_NOT_OWNER: no person in the context, or one who is not an ACTIVE OWNER;
--   * BILLING_BAD_CHOICE: a module list that is NULL, holds a NULL, CORE, an unknown key or a
--     duplicate; a package id that is not a uuid, not in the list, or off sale (but the
--     institute's own current one, kept as it is); a model the billing models do not allow;
--   * BILLING_CLOSED: not self-serve; an open exit but TRIAL_LAPSED; a status other than TRIAL or
--     ACTIVE (ARCHIVED or TRIAL with the lapse's exit); a lapsed trial whose first invoice is
--     issued (it waits for the payment; 5b lifts it); an ACTIVE plan that is FLAT or YEARLY (a
--     platform admin's deal); nothing on sale;
--   * BILLING_CHANGED: `p_version` is not billing_version() or `p_offer_version` not the offer's,
--     read under the locks (a lost update: the page reloads);
--   * BILLING_MODULE_MISSING: a module to switch on has no row (a fault).
-- Lock, then read: the institute's row FOR NO KEY UPDATE first (as the plan form, a module switch,
-- the lapse and the billing take it), then everything in separate statements, then a list package
-- being copied FOR SHARE (as set_plan), then the offer. The plan through set_plan as SYSTEM with
-- cause BILLING_SUBSCRIBE and the owner; the first subscription (from a trial, a lapsed trial, or
-- an ACTIVE institute without a plan) copies the list prices and minimum, MONTHLY, no discount,
-- 10 days to pay; a later change keeps the institute's own prices, discount and days to pay, and
-- its current package as it is. Billing starts: a lapsed trial today; a trial the day after it
-- ends (today if that has passed); an ACTIVE institute where it started (today without one). The
-- modules: CORE, the package's and the ones chosen on, every other off; each switch audited on
-- both sides (the owner as the institute row's actor, the platform's row SYSTEM). A TRIAL (not
-- lapsed) becomes ACTIVE (INSTITUTE_ACTIVATE, both sides). What it switches on and the package it
-- leaves are kept for the next run (SS-5a.14). A first subscription whose billing has started
-- gets its first invoice here, by generate_invoices for this institute alone (SF7). Returns
-- {"status", "billingStartsOn", "modulesChanged", "firstInvoiceIssued"}. A definer owned by
-- jantrik_platform, EXECUTE for jantrik_auth only (billing_subscribe is its only caller, pinned in
-- schema-safety.test.ts), granted before OWNER TO, pinned.
CREATE FUNCTION billing_apply_subscription(p_package text, p_modules text[], p_version text,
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
  -- The packages held for the next run (SS-5a.14), and the copy of the one this choice leaves.
  v_holds jsonb;
  v_copy jsonb;
  -- The modules billable on their own before the choice (SS-5a.14).
  v_before public.module_key[];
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
         s.bill_next_packages,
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
         AND (c.pricing = 'FLAT' OR c.cycle = 'YEARLY')) THEN
    RAISE EXCEPTION 'BILLING_CLOSED';
  END IF;
  IF p_version IS NULL OR p_version IS DISTINCT FROM public.billing_version() THEN
    RAISE EXCEPTION 'BILLING_CHANGED';
  END IF;
  v_today := (now() AT TIME ZONE c.timezone)::date;
  v_first := c.lapsed OR c.status = 'TRIAL' OR c.plan_name IS NULL;
  -- The package: the institute's own, kept as it is (an ACTIVE subscriber's current one), or the
  -- list's, held FOR SHARE until it is copied.
  IF v_package IS NOT NULL THEN
    v_keep := NOT v_first AND c.pricing = 'PACKAGE' AND v_package = c.package_id;
    IF v_keep THEN
      v_pkg_modules := c.package_modules;
      v_name := c.package_name_en;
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
  IF (v_package IS NOT NULL AND NOT v_keep AND NOT v_listed)
     OR (v_package IS NOT NULL AND NOT v_keep AND v_offer ->> 'models' = 'MODULES')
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
  -- Billed since the last run (SS-5a.14): the package this choice leaves (an ACTIVE subscriber's,
  -- for build your own or another package) is held, as the institute's copy (names, modules,
  -- bands), until the next run that writes the institute's invoice; that run bills the dearest of
  -- the plan and every package held, then clears them. So a package in force at any time since
  -- the last run is billed at the next, as a module switched on is. Read before set_plan
  -- replaces the copy. The current package kept as it is leaves nothing. A lapsed trial's choice
  -- replaces its earlier ones (read-only: none of them was ever in force).
  v_holds := CASE WHEN c.lapsed THEN '[]'::jsonb
                  ELSE coalesce(c.bill_next_packages, '[]'::jsonb) END;
  IF NOT v_first AND c.pricing = 'PACKAGE' AND c.package_id IS NOT NULL AND NOT v_keep THEN
    SELECT jsonb_build_object(
             'id', s.package_id, 'nameBn', s.package_name_bn, 'nameEn', s.package_name_en,
             'modules', to_jsonb(s.package_modules),
             'bands', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                                         'up_to_students', b.up_to_students,
                                         'price_paisa', b.price_paisa)
                                       ORDER BY b.up_to_students NULLS LAST), '[]'::jsonb)
                       FROM public.tenant_package_bands b WHERE b.tenant_id = v_tenant))
    INTO v_copy
    FROM public.tenant_subscriptions s WHERE s.tenant_id = v_tenant;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_holds) h WHERE h.value = v_copy) THEN
      v_holds := v_holds || jsonb_build_array(v_copy);
    END IF;
  END IF;
  PERFORM public.set_plan(
    v_tenant, v_name, CASE WHEN v_package IS NULL THEN 'PER_STUDENT' ELSE 'PACKAGE' END,
    v_prices, v_minimum, CASE WHEN v_first THEN 0 ELSE c.flat_paisa END,
    v_package, v_seen, 'MONTHLY', CASE WHEN v_first THEN 0 ELSE c.yearly_discount_percent END,
    CASE WHEN v_first THEN 10 ELSE c.due_days END, c.trial_ends_on, v_start,
    NULL, NULL, 'SYSTEM', 'BILLING_SUBSCRIBE', v_user);
  -- When the owner chose (SF5): what makes a lapsed trial's plan a subscription for the billing.
  UPDATE public.tenant_subscriptions SET bill_next_packages = v_holds, subscribed_at = now()
  WHERE tenant_id = v_tenant;
  IF c.lapsed THEN
    UPDATE public.tenant_modules SET bill_next_run = false
    WHERE tenant_id = v_tenant AND bill_next_run;
  END IF;
  -- Billed since the last run (SS-5a.14): the modules billable on their own before the choice
  -- (on, not the current package's own, every module they need on), to compare with after it.
  v_before := ARRAY(
    SELECT m.module_key FROM public.tenant_modules m
    WHERE m.tenant_id = v_tenant AND m.enabled
      AND NOT (m.module_key = ANY (CASE WHEN c.pricing = 'PACKAGE'
                                        THEN coalesce(c.package_modules, '{}')
                                        ELSE '{}'::public.module_key[] END))
      AND NOT EXISTS (SELECT 1 FROM public.module_needs() n
                      WHERE n.module_key = m.module_key
                        AND NOT EXISTS (SELECT 1 FROM public.tenant_modules x
                                        WHERE x.tenant_id = v_tenant AND x.module_key = n.needs
                                          AND x.enabled)));
  -- The modules: CORE (never switched here), the package's, and the ones chosen. A module
  -- switched off keeps its flag (billable since the last run, it is billed at the next).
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
  -- One rule flags them all (the review of #215, round 1, MF1 and its two addenda): every module
  -- billable on its own after the choice that was not before it is flagged, so the next run
  -- bills it even if it is off again by then. Billable on its own: on, not one of the new
  -- package's own (they go with the package, held when it is left), and every module it needs
  -- on (SS-2b.10). That is a module switched on; a package's module kept beside another package,
  -- or kept building one's own; and a module whose needed module was just switched on (usable
  -- now). The needed module is flagged only when it became billable itself: on at the last run,
  -- that run billed it in advance. A module switched on while one it needs stays off is not
  -- flagged; a plan saved unchanged flags nothing.
  UPDATE public.tenant_modules d SET bill_next_run = true
  WHERE d.tenant_id = v_tenant AND d.enabled AND NOT d.bill_next_run AND d.module_key <> 'CORE'
    AND NOT (d.module_key = ANY (v_pkg_modules))
    AND NOT (d.module_key = ANY (v_before))
    AND NOT EXISTS (SELECT 1 FROM public.module_needs() n
                    WHERE n.module_key = d.module_key
                      AND NOT EXISTS (SELECT 1 FROM public.tenant_modules m
                                      WHERE m.tenant_id = v_tenant AND m.module_key = n.needs
                                        AND m.enabled));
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

REVOKE ALL ON FUNCTION billing_apply_subscription(text, text[], text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_apply_subscription(text, text[], text, text) TO jantrik_auth;
ALTER FUNCTION billing_apply_subscription(text, text[], text, text) OWNER TO jantrik_platform;

-- An owner's choice on /billing (PUT /billing/subscription): a definer owned by jantrik_auth (the
-- owner of the auth definers that act in an owner's signed context), EXECUTE for jantrik_app only,
-- pinned. It checks READ COMMITTED and an ACTIVE OWNER from the signed context, and calls
-- billing_apply_subscription, which re-checks both and does the rest. jantrik_auth gets no right
-- but EXECUTE on that function: no grant on a plan, module or platform table.
CREATE FUNCTION billing_subscribe(p_package text, p_modules text[], p_version text,
                                  p_offer_version text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_tenant uuid := (SELECT public.app_current_tenant_id());
  v_user uuid := (SELECT public.app_current_user_id());
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'BILLING_READ_COMMITTED: a plan is chosen under READ COMMITTED only';
  END IF;
  IF v_tenant IS NULL OR v_user IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.memberships m
                    WHERE m.tenant_id = v_tenant AND m.user_id = v_user
                      AND m.role = 'OWNER' AND m.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'BILLING_NOT_OWNER';
  END IF;
  RETURN public.billing_apply_subscription(p_package, p_modules, p_version, p_offer_version);
END $$;

REVOKE ALL ON FUNCTION billing_subscribe(text, text[], text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_subscribe(text, text[], text, text) TO jantrik_app;
ALTER FUNCTION billing_subscribe(text, text[], text, text) OWNER TO jantrik_auth;

-- ─────────────────────────── The institutes a void holds off (SS-5a.9, SS-3.7) ───────────────────────────
-- The latest monthly system run (INVOICES_GENERATE, SYSTEM, cause MONTHLY_INVOICES): when, its
-- month, and the institutes it skipped as `voided` (its `voidedTenants`), in the run's order, each
-- with its name and slug (one deleted since is left out). No run yet: nulls and no institute. A
-- definer owned by jantrik_platform, EXECUTE for jantrik_platform_app only; a live session.
CREATE FUNCTION platform_void_held() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT coalesce(
    (SELECT jsonb_build_object(
              'runAt', l.created_at, 'month', l.details ->> 'month',
              'institutes',
                (SELECT coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name,
                                                              'slug', t.slug)
                                           ORDER BY v.n), '[]'::jsonb)
                 FROM jsonb_array_elements_text(coalesce(l.details -> 'voidedTenants', '[]'::jsonb))
                        WITH ORDINALITY AS v (id, n)
                 JOIN public.tenants t ON t.id::text = v.id))
     FROM public.platform_audit_logs l
     WHERE l.actor = 'SYSTEM' AND l.action = 'INVOICES_GENERATE'
       AND l.details ->> 'cause' = 'MONTHLY_INVOICES'
     ORDER BY l.created_at DESC, l.id DESC
     LIMIT 1),
    jsonb_build_object('runAt', NULL, 'month', NULL, 'institutes', '[]'::jsonb))
  WHERE public.app_current_platform_admin_id() IS NOT NULL
$$;

REVOKE ALL ON FUNCTION platform_void_held() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_void_held() TO jantrik_platform_app;
ALTER FUNCTION platform_void_held() OWNER TO jantrik_platform;

-- ─────────────────────────── The platform's invoice list ───────────────────────────
-- Word for word 20261023000000's but the month filter: an invoice starting in that month (a first
-- invoice starts on its billing start, SS-5a.6), not only on its 1st. Replaced in place by its
-- owner: the signature, grants and settings are kept.
SET ROLE jantrik_platform;

CREATE OR REPLACE FUNCTION platform_list_invoices(p_tenant_id uuid, p_status text, p_overdue boolean,
                                       p_period date, p_offset int, p_limit int)
RETURNS TABLE (id uuid, tenant_id uuid, tenant_name text, tenant_slug text, period_start date,
               period_end date, cycle text, issued_on date, due_on date, status text,
               total_paisa int, paid_paisa int, overdue boolean, total bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT i.id, i.tenant_id, t.name, t.slug, i.period_start, i.period_end, i.cycle::text,
         i.issued_on, i.due_on, i.status::text, i.total_paisa, i.paid_paisa,
         (i.status = 'ISSUED' AND i.due_on < (now() AT TIME ZONE t.timezone)::date),
         count(*) OVER ()
  FROM public.platform_invoices i
  JOIN public.tenants t ON t.id = i.tenant_id
  WHERE public.app_current_platform_admin_id() IS NOT NULL
    AND (p_tenant_id IS NULL OR i.tenant_id = p_tenant_id)
    AND (p_status IS NULL OR i.status::text = p_status)
    AND (p_period IS NULL
         OR (i.period_start >= date_trunc('month', p_period)::date
             AND i.period_start < (date_trunc('month', p_period) + interval '1 month')::date))
    AND (NOT coalesce(p_overdue, false)
         OR (i.status = 'ISSUED' AND i.due_on < (now() AT TIME ZONE t.timezone)::date))
  ORDER BY i.issued_on DESC, i.created_at DESC, i.id DESC
  OFFSET greatest(coalesce(p_offset, 0), 0)
  LIMIT least(greatest(coalesce(p_limit, 25), 1), 100)
$$;

RESET ROLE;
