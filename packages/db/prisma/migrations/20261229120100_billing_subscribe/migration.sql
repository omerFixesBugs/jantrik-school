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
--   * billing_version() (SS-5a.4): the institute's own version (status, plan row, modules on, and
--     the paid period: the review of #215, round 3, N-b).
--   * billing_paid() (SS-5a.14; the review of #215, round 3, N-c): what this month paid for and
--     whether going back to it is free, the one source for GET /billing and the restore.
--   * billing_apply_subscription(…) and billing_subscribe(…) (SS-5a.10): an owner's choice. The
--     first (jantrik_platform's, EXECUTE for jantrik_auth only) writes it and re-checks everything
--     from the signed context; the second (jantrik_auth's, EXECUTE for jantrik_app only) checks
--     the owner and calls it.
--   * platform_void_held() (SS-5a.9, SS-3.7): the institutes the latest monthly run held off.
--   * platform_list_invoices: its month filter finds a first invoice (which starts mid-month)
--     under its month.
--   * Charging by days (SS-5a.14, the owner's decision of 29 Dec 2026): tenant_billing_settings,
--     the history of a self-serve institute's priced setting (billing_record_setting, called by
--     every definer that changes a plan, a module or the status: billing_apply_subscription,
--     platform_set_plan, platform_set_module, platform_set_institute_status); the billing ledger,
--     each monthly period's paid setting and count and the invoice that billed its catch-up
--     (tenant_billing_periods; the security review of #215); the CATCH_UP lines
--     (platform_invoice_lines.catch_up_*); the pricing of a setting (billing_setting,
--     billing_setting_lines, billing_setting_month), which the run's own lines and the catch-up
--     share; billing_catch_up; and platform_get_invoice with the catch-up lines.
--     And when the owner last chose (subscribed_at; the review of #215, round 1, SF5).
-- Every definer pins search_path with pg_temp last, names its tables with `public.`, and is
-- granted before OWNER TO (docs/database.md → definer rules).
--
-- set_plan is word for word 20261228135700's platform_set_plan but who acts. To check, from
-- packages/db/prisma/migrations:
--   diff <(sed -n '/^CREATE FUNCTION platform_set_plan(/,/^END \$\$;/p' \
--          20261228135700_platform_packages/migration.sql) \
--        <(sed -n '/^CREATE FUNCTION set_plan(/,/^END \$\$;/p' \
--          20261229120100_billing_subscribe/migration.sql)
-- shows only: the name, the five new parameters (p_admin, p_actor, p_cause, p_user,
-- p_package_copy) and no SECURITY DEFINER; v_admin from p_admin and v_cause; the actor check at
-- the top (as generate_invoices'); the billing start check after the lock
-- (PLATFORM_BAD_BILLING_START: a platform-made institute's billing still starts on the 1st); the
-- package restored from a paid copy (p_package_copy, SYSTEM only: the review of #215, round 2,
-- S1), beside the list's copy; and the two audit INSERTs (the actor, `|| v_cause`, the institute
-- row's actor and `via`). So the platform's form (which passes no copy) saves exactly as before.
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
-- Since the review of #215 (round 1) and the owner's decisions of 29 Dec 2026, generate_invoices
-- also prices the institute's setting through billing_setting_lines (the same lines, moved out so
-- that a catch-up prices a past setting with the same SQL), adds a past month's catch-up and marks
-- it billed, in the billing ledger it writes (SS-5a.14), takes p_tenant (SF7), skips a lapsed trial its
-- owner did not choose for (SF5) among the first invoices, gives a yearly plan's first month by
-- days (SS-5a.7) and lets an owner's own choice past a void (SF4), so those diffs show these too.
-- set_plan's diff also shows subscribed_at left out of its audit snapshots.

-- ─────────────────────────── Charging by days (SS-5a.14) ───────────────────────────
-- The owner's decision of 29 Dec 2026: each setting is billed for the days it was in effect. A
-- month's invoice (in advance) bills the setting in force when it was written, its paid setting; a
-- dearer setting in force on some of the month's days adds a line by days, its catch-up, on the
-- next invoice written once the month is over. A removal is never refunded (the owner, 29 Dec
-- 2026).
--   * tenant_billing_settings: a self-serve institute's priced setting each time it changed (the
--     moment, under the institute's lock, and the setting as billing_setting() gives it). The
--     first row, a first subscription's and an admin's activation's `starts` billing: a day is
--     priced only from the latest such row before its end, so no trial day (nor a read-only
--     lapsed trial's earlier choice) is ever charged. A tenant table: forced RLS, tenant_isolation;
--     jantrik_app reads its own (the export, as the invoices); jantrik_platform reads and inserts
--     (platform_read, platform_insert): only billing_record_setting writes it, inside the
--     definers. Append-only: no UPDATE, no DELETE for anyone. Each row says who made the change
--     (`actor`, the review of #215, round 2, S1): OWNER (billing_apply_subscription, the owner's
--     choice), ADMIN (the platform's forms); SYSTEM is kept for a system change (none records
--     one yet). The package this month paid for is restored only while every row since the month
--     was settled is OWNER's (billing_apply_subscription), so a restore never undoes an admin's.
--   * tenant_billing_periods (the security review of #215, scans 3 to 5): the billing ledger,
--     the one record of what each monthly period of a self-serve institute was billed at and
--     whether its catch-up was billed. One row per MONTHLY period settled (a month, or a first
--     part month by days), with an invoice or at ৳0, keyed by the institute and the period's last
--     day (every period ends with its month: one row per month); a yearly plan's year has none.
--     Its baseline, set once when the period is first settled: the paid setting (`setting`) and
--     the active students counted (`active_students`); its catch-up is priced at this count only,
--     never the count of the run that bills it (the review of #215, round 2, MF1). `invoice_id`,
--     the invoice that billed it, or NULL with `free_reason` when it came to ৳0 (no ৳0 invoice is
--     issued, SS-5a.5; SETTING_FREE or NO_STUDENTS, kept as information): a period at ৳0 is final,
--     no run bills it again. The one later change: a voided month billed again by the admin's
--     button takes the new invoice, at the same baseline (or, coming to ৳0 then, becomes a ৳0
--     row: N3, round 2); but a lapsed trial whose first invoice was
--     voided, choosing again (SF4, owner-confirmed), is billed and settled anew at its new choice
--     (its catch-up never billed: nothing was priced against the old baseline).
--     `caught_up_by`, the invoice that billed its catch-up, lines or not, set once and never
--     cleared (a void or a reissue never resets it: never billed twice). Written by
--     generate_invoices only, under the institute's lock. A tenant table as the history is
--     (jantrik_app reads it; jantrik_platform reads, inserts and updates `invoice_id`,
--     `free_reason` (a voided month billed again at ৳0 becomes a ৳0 row: the review of #215,
--     round 2, N3), `caught_up_by`, `updated_at` and, for SF4's exception, the baseline; never the
--     institute or the period's end); no DELETE for anyone.
--   * platform_invoice_lines.catch_up_from, catch_up_to (the days, in one month) and
--     catch_up_setting (the dearer setting), set exactly on a CATCH_UP line (CHECK).
-- And when the owner last chose (the review of #215, round 1, SF5): tenant_subscriptions.
-- subscribed_at, set by billing_apply_subscription only. A lapsed trial is billed (its first
-- invoice) only when its owner chose after the lapse: a billing start a platform admin set on it
-- issues nothing.
ALTER TABLE "tenant_subscriptions" ADD COLUMN "subscribed_at" TIMESTAMPTZ(3);

CREATE TYPE "billing_setting_actor" AS ENUM ('OWNER', 'ADMIN', 'SYSTEM');

CREATE TABLE "tenant_billing_settings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "effective_at" TIMESTAMPTZ(6) NOT NULL,
    "setting" JSONB NOT NULL,
    "starts" BOOLEAN NOT NULL DEFAULT false,
    "actor" "billing_setting_actor" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_billing_settings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "tenant_billing_settings_tenant_id_id_key" ON "tenant_billing_settings"("tenant_id", "id");

CREATE UNIQUE INDEX "tenant_billing_settings_tenant_id_effective_at_key" ON "tenant_billing_settings"("tenant_id", "effective_at");

ALTER TABLE "tenant_billing_settings" ADD CONSTRAINT "tenant_billing_settings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TYPE "free_period_reason" AS ENUM ('SETTING_FREE', 'NO_STUDENTS');

CREATE TABLE "tenant_billing_periods" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "setting" JSONB NOT NULL,
    "active_students" INTEGER NOT NULL,
    "invoice_id" UUID,
    "free_reason" "free_period_reason",
    "caught_up_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_billing_periods_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "tenant_billing_periods_tenant_id_period_end_key" ON "tenant_billing_periods"("tenant_id", "period_end");

ALTER TABLE "tenant_billing_periods" ADD CONSTRAINT "tenant_billing_periods_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "tenant_billing_periods" ADD CONSTRAINT "tenant_billing_periods_tenant_id_invoice_id_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "platform_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "tenant_billing_periods" ADD CONSTRAINT "tenant_billing_periods_tenant_id_caught_up_by_fkey" FOREIGN KEY ("tenant_id", "caught_up_by") REFERENCES "platform_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "platform_invoice_lines" ADD COLUMN "catch_up_from" DATE,
ADD COLUMN "catch_up_setting" JSONB,
ADD COLUMN "catch_up_to" DATE;

ALTER TABLE tenant_billing_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_billing_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenant_billing_settings
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
GRANT SELECT ON tenant_billing_settings TO jantrik_app;
GRANT SELECT, INSERT ON tenant_billing_settings TO jantrik_platform;
CREATE POLICY platform_read ON tenant_billing_settings FOR SELECT TO jantrik_platform
  USING (true);
CREATE POLICY platform_insert ON tenant_billing_settings FOR INSERT TO jantrik_platform
  WITH CHECK (true);

ALTER TABLE tenant_billing_settings
  ADD CONSTRAINT tenant_billing_settings_setting
    CHECK (jsonb_typeof(setting) = 'object'
           AND setting ->> 'pricing' IN ('PER_STUDENT', 'PACKAGE', 'FLAT'));

ALTER TABLE tenant_billing_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_billing_periods FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenant_billing_periods
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
GRANT SELECT ON tenant_billing_periods TO jantrik_app;
GRANT SELECT, INSERT ON tenant_billing_periods TO jantrik_platform;
GRANT UPDATE (invoice_id, free_reason, caught_up_by, updated_at, period_start, setting,
               active_students)
  ON tenant_billing_periods TO jantrik_platform;
CREATE POLICY platform_read ON tenant_billing_periods FOR SELECT TO jantrik_platform USING (true);
CREATE POLICY platform_insert ON tenant_billing_periods FOR INSERT TO jantrik_platform
  WITH CHECK (true);
CREATE POLICY platform_update ON tenant_billing_periods FOR UPDATE TO jantrik_platform
  USING (true) WITH CHECK (true);
ALTER TABLE tenant_billing_periods
  ADD CONSTRAINT tenant_billing_periods_period
    CHECK (period_end >= period_start
           AND period_end = (date_trunc('month', period_start) + interval '1 month - 1 day')::date),
  ADD CONSTRAINT tenant_billing_periods_setting
    CHECK (jsonb_typeof(setting) = 'object'
           AND setting ->> 'pricing' IN ('PER_STUDENT', 'PACKAGE', 'FLAT')),
  ADD CONSTRAINT tenant_billing_periods_students CHECK (active_students >= 0),
  -- Billed by an invoice, or at ৳0 for a reason: never both, never neither.
  ADD CONSTRAINT tenant_billing_periods_billed
    CHECK ((invoice_id IS NULL) = (free_reason IS NOT NULL)),
  ADD CONSTRAINT tenant_billing_periods_no_students
    CHECK (free_reason IS DISTINCT FROM 'NO_STUDENTS' OR active_students = 0),
  -- A period's catch-up is billed on a later invoice, never on its own.
  ADD CONSTRAINT tenant_billing_periods_caught_up CHECK (caught_up_by <> invoice_id);
ALTER TABLE platform_invoice_lines
  ADD CONSTRAINT platform_invoice_lines_catch_up
    CHECK ((kind = 'CATCH_UP') = (catch_up_from IS NOT NULL)
       AND (kind = 'CATCH_UP') = (catch_up_to IS NOT NULL)
       AND (kind = 'CATCH_UP') = (catch_up_setting IS NOT NULL)
       AND (catch_up_from IS NULL
            OR (catch_up_to >= catch_up_from
                AND date_trunc('month', catch_up_from) = date_trunc('month', catch_up_to))));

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
-- its month by days (SS-5a.6). `p_package_copy` (SYSTEM only; the review of #215, round 2, S1): an
-- owner's return, within the month, to the package this month's invoice paid for: the package
-- (`p_package_id`, no `p_package_seen_at`) is restored from that paid copy (the ledger's setting:
-- names, modules, bands), on sale or not, never read from the list. An invoker (not a definer: it acts only with the rights of the
-- definer that calls it), search_path pinned, EXECUTE for jantrik_platform only, owned like
-- generate_invoices. Its name does not start with platform_: it needs no session itself (its
-- callers decide who acts). Only platform_set_plan and billing_apply_subscription call it
-- (pinned in schema-safety.test.ts).
CREATE FUNCTION set_plan(
  p_tenant_id uuid, p_plan_name text, p_pricing text, p_module_prices jsonb, p_minimum_paisa int,
  p_flat_paisa int, p_package_id uuid, p_package_seen_at timestamptz, p_cycle text,
  p_yearly_discount_percent int, p_due_days int, p_trial_ends_on date, p_billing_starts_on date,
  p_ip text, p_admin uuid, p_actor public.platform_actor, p_cause text, p_user uuid,
  p_package_copy jsonb)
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
  -- The package restored from this month's paid copy (p_package_copy), not from the list.
  v_restore boolean := false;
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
     OR (p_package_id IS NULL AND p_package_seen_at IS NOT NULL)
     -- A paid copy restored (S1): only an owner's choice (SYSTEM) passes one, for its package and
     -- not seen in the list, with its bands.
     OR (p_package_copy IS NOT NULL
         AND NOT coalesce(p_actor = 'SYSTEM' AND p_package_seen_at IS NULL
                          AND jsonb_typeof(p_package_copy) = 'object'
                          AND p_package_copy ->> 'id' = p_package_id::text
                          AND jsonb_typeof(p_package_copy -> 'modules') = 'array'
                          AND jsonb_typeof(p_package_copy -> 'bands') = 'array'
                          AND jsonb_array_length(p_package_copy -> 'bands') > 0, false)) THEN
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
  -- The plan as audited: not when the owner last chose (subscribed_at, SF5), which no plan save
  -- sets.
  SELECT to_jsonb(s) - 'id' - 'tenant_id' - 'created_at' - 'updated_at' - 'student_limit'
         - 'sms_daily_cap' - 'core_paisa' - 'attendance_paisa' - 'fees_paisa' - 'exams_paisa'
         - 'subscribed_at',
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
  -- The package: restored from this month's paid copy (S1, above); or copied from the list when it
  -- is a new choice or "Use the list package".
  IF p_package_copy IS NOT NULL THEN
    v_pkg_id := p_package_id;
    v_pkg_name_bn := p_package_copy ->> 'nameBn';
    v_pkg_name_en := p_package_copy ->> 'nameEn';
    v_pkg_modules := ARRAY(SELECT m.key::public.module_key
                           FROM jsonb_array_elements_text(p_package_copy -> 'modules')
                                  WITH ORDINALITY AS m (key, n)
                           ORDER BY m.n);
    v_restore := true;
  ELSIF p_package_id IS NOT NULL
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
  -- A new copy of the bands replaces the old one whole: the list's, or the paid copy's (S1).
  IF v_copy THEN
    DELETE FROM public.tenant_package_bands WHERE tenant_id = p_tenant_id;
    INSERT INTO public.tenant_package_bands (id, tenant_id, up_to_students, price_paisa)
    SELECT gen_random_uuid(), p_tenant_id, b.up_to_students, b.price_paisa
    FROM public.platform_package_bands b WHERE b.package_id = p_package_id;
  ELSIF v_restore THEN
    DELETE FROM public.tenant_package_bands WHERE tenant_id = p_tenant_id;
    INSERT INTO public.tenant_package_bands (id, tenant_id, up_to_students, price_paisa)
    SELECT gen_random_uuid(), p_tenant_id, b.up_to_students, b.price_paisa
    FROM jsonb_to_recordset(p_package_copy -> 'bands') AS b (up_to_students int, price_paisa int);
  END IF;
  SELECT (to_jsonb(s) - 'id' - 'tenant_id' - 'created_at' - 'updated_at' - 'student_limit'
          - 'sms_daily_cap' - 'core_paisa' - 'attendance_paisa' - 'fees_paisa' - 'exams_paisa'
          - 'subscribed_at')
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
                                uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION set_plan(uuid, text, text, jsonb, integer, integer, uuid, timestamptz,
                                   text, integer, integer, date, date, text, uuid, platform_actor,
                                   text, uuid, jsonb)
  TO jantrik_platform;

-- ─────────────────────────── A priced setting (SS-5a.14) ───────────────────────────
-- What an institute's invoice bills, as a value: billing_setting() reads it from the plan, and
-- billing_setting_lines() prices it for a count of active students. The run prices its own month
-- through them, and a catch-up prices a past setting through them, so the two cannot drift. Each
-- is an invoker owned by the migration's role, search_path pinned, EXECUTE for jantrik_platform
-- only (its definers run them; jantrik_platform reads every table they read).

-- The institute's priced setting now: NULL without a plan. One of
--   {"pricing": "PER_STUDENT", "minimumPaisa": …, "modules": {module: paisa, …}},
--   {"pricing": "PACKAGE", "package": {"id", "nameBn", "nameEn", "modules": […],
--                                      "bands": [{"up_to_students", "price_paisa"}, …]},
--    "modules": {…}},
--   {"pricing": "FLAT", "flatPaisa": …}.
-- `modules`: the modules billable on their own, at the institute's own price: priced above 0, on
-- (CORE always), every module it needs on (SS-2b.10), and beside a package not CORE nor one of
-- the package's own. The bands in order, the open one last. So two settings that bill alike are
-- equal, and a change that bills nothing differently (a module at ৳0, a minimum under a package)
-- is no change.
CREATE FUNCTION billing_setting(p_tenant uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  WITH s AS (
    SELECT s.* FROM public.tenant_subscriptions s
    WHERE s.tenant_id = p_tenant AND s.plan_name IS NOT NULL
  ), billable AS (
    SELECT p.module_key, p.unit_paisa
    FROM s
    JOIN public.tenant_module_prices p ON p.tenant_id = p_tenant
    WHERE p.unit_paisa > 0
      AND (s.pricing <> 'PACKAGE'
           OR (p.module_key <> 'CORE' AND p.module_key <> ALL (s.package_modules)))
      AND (p.module_key = 'CORE'
           OR EXISTS (SELECT 1 FROM public.tenant_modules tm
                      WHERE tm.tenant_id = p_tenant AND tm.module_key = p.module_key
                        AND tm.enabled))
      AND NOT EXISTS (SELECT 1 FROM public.module_needs() n
                      WHERE n.module_key = p.module_key
                        AND NOT EXISTS (SELECT 1 FROM public.tenant_modules tm
                                        WHERE tm.tenant_id = p_tenant
                                          AND tm.module_key = n.needs AND tm.enabled))
  )
  SELECT CASE s.pricing
    WHEN 'FLAT' THEN jsonb_build_object('pricing', 'FLAT', 'flatPaisa', s.flat_paisa)
    WHEN 'PACKAGE' THEN jsonb_build_object(
      'pricing', 'PACKAGE',
      'package', jsonb_build_object(
        'id', s.package_id, 'nameBn', s.package_name_bn, 'nameEn', s.package_name_en,
        'modules', to_jsonb(s.package_modules),
        'bands', (SELECT coalesce(jsonb_agg(jsonb_build_object('up_to_students', b.up_to_students,
                                                               'price_paisa', b.price_paisa)
                                            ORDER BY b.up_to_students NULLS LAST), '[]'::jsonb)
                  FROM public.tenant_package_bands b WHERE b.tenant_id = p_tenant)),
      'modules', (SELECT coalesce(jsonb_object_agg(m.module_key, m.unit_paisa), '{}'::jsonb)
                  FROM billable m))
    ELSE jsonb_build_object(
      'pricing', 'PER_STUDENT', 'minimumPaisa', s.minimum_paisa,
      'modules', (SELECT coalesce(jsonb_object_agg(m.module_key, m.unit_paisa), '{}'::jsonb)
                  FROM billable m))
  END
  FROM s
$$;

REVOKE ALL ON FUNCTION billing_setting(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_setting(uuid) TO jantrik_platform;

-- A setting's month for `p_active` active students: the lines a month's invoice writes, in their
-- order (the shape generate_invoices inserts), or NULL for a package without a band for that
-- count (`noPackage`: not possible through the plan's functions).
--   * FLAT: one FLAT line, the flat price; no minimum.
--   * PACKAGE: one PACKAGE line, the price of the band the count falls in (the first whose upper
--     count reaches it, else the open band; ৳0 is written too: it names the plan; `students` is
--     the count that picked it, from the band below's upper count + 1), then a MODULE line per
--     module beside it; no minimum.
--   * PER_STUDENT: a MODULE line per module (CORE first, then module_key's order), then, below
--     the minimum, a MINIMUM line (sort 900) with the difference.
CREATE FUNCTION billing_setting_lines(p_setting jsonb, p_active bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_lines jsonb;
  v_month bigint;
  v_band_to int;
  v_band_price int;
  v_band_from int;
BEGIN
  IF p_setting IS NULL OR p_active IS NULL THEN
    RETURN NULL;
  END IF;
  IF p_setting ->> 'pricing' = 'FLAT' THEN
    RETURN jsonb_build_array(jsonb_build_object(
      'kind', 'FLAT', 'active', NULL, 'unit', (p_setting ->> 'flatPaisa')::int, 'sort', 0));
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('kind', 'MODULE', 'module', m.key,
                                               'active', p_active, 'unit', m.value::int,
                                               'sort', m.n - 1)
                            ORDER BY m.n), '[]'::jsonb)
  INTO v_lines
  FROM (SELECT e.key, e.value,
               array_position(enum_range(NULL::public.module_key), e.key::public.module_key) AS n
        FROM jsonb_each_text(coalesce(p_setting -> 'modules', '{}'::jsonb)) e) m;
  IF p_setting ->> 'pricing' = 'PACKAGE' THEN
    SELECT b.up_to_students, b.price_paisa INTO v_band_to, v_band_price
    FROM jsonb_to_recordset(coalesce(p_setting -> 'package' -> 'bands', '[]'::jsonb))
           AS b (up_to_students int, price_paisa int)
    WHERE b.up_to_students IS NULL OR b.up_to_students >= p_active
    ORDER BY b.up_to_students NULLS LAST
    LIMIT 1;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    SELECT coalesce(max(b.up_to_students) + 1, 0) INTO v_band_from
    FROM jsonb_to_recordset(p_setting -> 'package' -> 'bands')
           AS b (up_to_students int, price_paisa int)
    WHERE b.up_to_students < coalesce(v_band_to, 2147483647);
    RETURN jsonb_build_array(jsonb_build_object(
             'kind', 'PACKAGE', 'active', NULL, 'students', p_active, 'unit', v_band_price,
             'sort', 0, 'nameBn', p_setting -> 'package' ->> 'nameBn',
             'nameEn', p_setting -> 'package' ->> 'nameEn', 'from', v_band_from,
             'to', v_band_to))
           || v_lines;
  END IF;
  SELECT coalesce(sum((l ->> 'unit')::bigint * p_active), 0) INTO v_month
  FROM jsonb_array_elements(v_lines) l;
  IF v_month < (p_setting ->> 'minimumPaisa')::bigint THEN
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'kind', 'MINIMUM', 'active', NULL,
      'unit', (p_setting ->> 'minimumPaisa')::bigint - v_month, 'sort', 900));
  END IF;
  RETURN v_lines;
END $$;

REVOKE ALL ON FUNCTION billing_setting_lines(jsonb, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_setting_lines(jsonb, bigint) TO jantrik_platform;

-- A setting's monthly total for `p_active` students: its lines' sum (NULL: no band for them).
CREATE FUNCTION billing_setting_month(p_setting jsonb, p_active bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT (SELECT coalesce(sum((x ->> 'unit')::bigint * coalesce((x ->> 'active')::bigint, 1)), 0)
          FROM jsonb_array_elements(l.v) x)
  FROM (SELECT public.billing_setting_lines(p_setting, p_active) AS v) l
  WHERE l.v IS NOT NULL
$$;

REVOKE ALL ON FUNCTION billing_setting_month(jsonb, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_setting_month(jsonb, bigint) TO jantrik_platform;

-- Records a self-serve institute's priced setting after a change (tenant_billing_settings): a new
-- row when the setting differs from the latest row's (an owner's choice that changes nothing
-- billed writes none; a platform admin's or the system's change writes one all the same, the
-- review of #215, round 3, SF1), at the moment it is written (clock_timestamp(), after the
-- institute's lock, so rows and invoices follow the order the lock gives them; at least a
-- microsecond after the latest row). `p_starts`
-- (a first subscription, an admin's activation) writes a row even when nothing changed, and marks
-- it: billing starts there (the first row always does). Nothing for a platform-made institute or
-- one without a plan. Called once, at its end, by each definer that changes a self-serve
-- institute's plan, modules or status (billing_apply_subscription, platform_set_plan,
-- platform_set_module, platform_set_institute_status; pinned in schema-safety.test.ts), never by
-- set_plan, so a choice that saves the plan and then switches modules records the result, never
-- the step between. trial_set_module does not call it: it acts only in a self-serve TRIAL with no
-- open exit, whose days are never billed, and every way out of that state into billing (a
-- subscription, an activation, a lapsed trial's choice) writes a starting row. `p_actor` says who
-- made the change (the review of #215, round 2, S1): OWNER from billing_apply_subscription only,
-- ADMIN from the platform's forms (pinned in schema-safety.test.ts); none is BILLING_BAD_ACTOR.
-- READ COMMITTED only (BILLING_READ_COMMITTED, N2), as the billing. An invoker, search_path
-- pinned, EXECUTE for jantrik_platform only.
CREATE FUNCTION billing_record_setting(p_tenant uuid, p_starts boolean,
                                       p_actor public.billing_setting_actor)
RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_setting jsonb;
  v_last jsonb;
  v_last_at timestamptz;
BEGIN
  -- It locks, then reads the latest row: at another level its snapshot could miss a row
  -- committed meanwhile (the review of #215, round 2, N2).
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'BILLING_READ_COMMITTED: a setting is recorded under READ COMMITTED only';
  END IF;
  IF p_actor IS NULL THEN
    RAISE EXCEPTION 'BILLING_BAD_ACTOR';
  END IF;
  PERFORM 1 FROM public.tenants t WHERE t.id = p_tenant FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM public.tenants t
                 WHERE t.id = p_tenant AND t.origin = 'SELF_SERVE') THEN
    RETURN;
  END IF;
  v_setting := public.billing_setting(p_tenant);
  IF v_setting IS NULL THEN
    RETURN;
  END IF;
  SELECT s.setting, s.effective_at INTO v_last, v_last_at
  FROM public.tenant_billing_settings s
  WHERE s.tenant_id = p_tenant
  ORDER BY s.effective_at DESC
  LIMIT 1;
  -- An owner's choice that bills nothing differently writes nothing; a platform admin's (or the
  -- system's) change is recorded even then (the review of #215, round 3, SF1): a price of a
  -- module that is off is in no setting, yet it is what switching that module back on costs, so
  -- the month's promise and restore end with any admin change (see billing_paid). An equal row
  -- changes no catch-up: every day it covers is priced as before.
  IF NOT coalesce(p_starts, false) AND p_actor = 'OWNER' AND v_last = v_setting THEN
    RETURN;
  END IF;
  INSERT INTO public.tenant_billing_settings (id, tenant_id, effective_at, setting, starts,
                                              actor)
  VALUES (gen_random_uuid(), p_tenant,
          greatest(clock_timestamp(), v_last_at + interval '1 microsecond'), v_setting,
          coalesce(p_starts, false) OR v_last IS NULL, p_actor);
END $$;

REVOKE ALL ON FUNCTION billing_record_setting(uuid, boolean, billing_setting_actor) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_record_setting(uuid, boolean, billing_setting_actor)
  TO jantrik_platform;

-- A past month's catch-up (SS-5a.14): the CATCH_UP lines for the days `p_from` to `p_to` (one
-- month's, as its invoice covered them) whose paid setting was `p_paid`. For each Asia/Dhaka day,
-- H is the monthly total of the dearest setting in force at any moment of it (several changes in
-- a day: charged once, at the dearest), among the rows since the latest starting row before the
-- day's end (none: nothing in force yet); P is the paid setting's. Both priced alike, by
-- billing_setting_month with the same `p_active` students (the caller's: the period's own count,
-- fixed at its settlement; the review of #215, round 2, MF1) and each setting's own prices, so an
-- unchanged setting, or a count that changed, never makes a line. A day above
-- P adds (H − P) ÷ the month's days; one line per run of days with the same dearest setting:
-- (H − P) × days ÷ the month's days, rounded to the paisa half up (round() of a positive numeric,
-- as SS-13); a line of ৳0 is left out. A lower setting never makes a line: no refund (the owner,
-- 29 Dec 2026). `students` is the count both were priced at; `sort` is the caller's. An invoker,
-- search_path pinned, EXECUTE for jantrik_platform only (generate_invoices).
CREATE FUNCTION billing_catch_up(p_tenant uuid, p_paid jsonb, p_from date, p_to date,
                                 p_active bigint)
RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_paid bigint := public.billing_setting_month(p_paid, p_active);
  v_month_days int;
  v_lines jsonb := '[]'::jsonb;
  d record;
  -- The run of days being gathered: its setting, its month and its days.
  v_set jsonb;
  v_set_month bigint;
  v_from date;
  v_to date;
BEGIN
  IF v_paid IS NULL OR p_from IS NULL OR p_to IS NULL OR p_to < p_from
     OR date_trunc('month', p_from) <> date_trunc('month', p_to) THEN
    RETURN v_lines;
  END IF;
  v_month_days := extract(day FROM date_trunc('month', p_from) + interval '1 month - 1 day')::int;
  FOR d IN
    WITH h AS (
      SELECT s.setting, s.effective_at, s.starts,
             lead(s.effective_at) OVER (ORDER BY s.effective_at) AS until
      FROM public.tenant_billing_settings s
      WHERE s.tenant_id = p_tenant
    )
    SELECT g.day, best.setting, best.month
    -- The days as dates (p_from + i), never stepped as timestamps in the session's time zone,
    -- where a midnight a clock change skips would lose the last day (N1, round 2).
    FROM (SELECT p_from + i AS day FROM generate_series(0, p_to - p_from) AS i) g
    LEFT JOIN LATERAL (
      SELECT h.setting, public.billing_setting_month(h.setting, p_active) AS month,
             h.effective_at
      FROM h
      WHERE h.effective_at < (g.day + 1)::timestamp AT TIME ZONE 'Asia/Dhaka'
        AND (h.until IS NULL OR h.until > g.day::timestamp AT TIME ZONE 'Asia/Dhaka')
        AND h.effective_at >= (SELECT max(b.effective_at) FROM h b
                               WHERE b.starts
                                 AND b.effective_at < (g.day + 1)::timestamp AT TIME ZONE 'Asia/Dhaka')
      ORDER BY 2 DESC NULLS LAST, 3 DESC
      LIMIT 1
    ) best ON true
    ORDER BY g.day
  LOOP
    IF d.month > v_paid AND v_set IS NOT NULL AND v_set = d.setting AND v_to = d.day - 1 THEN
      v_to := d.day;
      CONTINUE;
    END IF;
    IF v_set IS NOT NULL THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'kind', 'CATCH_UP', 'students', p_active, 'unit', v_set_month - v_paid,
        'amount', round((v_set_month - v_paid)::numeric * (v_to - v_from + 1)
                        / v_month_days)::bigint,
        'catchUpFrom', v_from, 'catchUpTo', v_to, 'catchUpSetting', v_set));
      v_set := NULL;
    END IF;
    IF d.month > v_paid THEN
      v_set := d.setting;
      v_set_month := d.month;
      v_from := d.day;
      v_to := d.day;
    END IF;
  END LOOP;
  IF v_set IS NOT NULL THEN
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'kind', 'CATCH_UP', 'students', p_active, 'unit', v_set_month - v_paid,
      'amount', round((v_set_month - v_paid)::numeric * (v_to - v_from + 1)
                      / v_month_days)::bigint,
      'catchUpFrom', v_from, 'catchUpTo', v_to, 'catchUpSetting', v_set));
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(l.v ORDER BY l.n), '[]'::jsonb)
          FROM jsonb_array_elements(v_lines) WITH ORDINALITY AS l (v, n)
          WHERE (l.v ->> 'amount')::bigint > 0);
END $$;

REVOKE ALL ON FUNCTION billing_catch_up(uuid, jsonb, date, date, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_catch_up(uuid, jsonb, date, date, bigint) TO jantrik_platform;

-- ─────────────────────────── The platform's plan form ───────────────────────────
-- Replaced in place by its owner: the signature, grants and settings are kept. The session check
-- is the same call as before (it raises without a live session); the plan is the helper's. A
-- self-serve institute's setting is recorded after it (SS-5a.14).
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
                          p_billing_starts_on, p_ip, v_admin, 'ADMIN', NULL, NULL, NULL);
  PERFORM public.billing_record_setting(p_tenant_id, false, 'ADMIN');
END $$;

RESET ROLE;

-- ─────────────────────────── The billing SQL, with the first invoices ───────────────────────────
-- As 20261228164400's (its comment holds for a month's run), and these changes:
--   * SYSTEM only (SS-5a.8): a run by the system bills self-serve institutes only; a platform-made
--     one is skipped as `platformMade` (unlocked), and a platform admin bills it with the button
--     (SS-15). The button (ADMIN) bills every institute, as before.
--   * The month's lines come from billing_setting_lines(billing_setting(the institute), the
--     active students): the same lines as before, from SQL a catch-up shares (SS-5a.14).
--   * `p_first` (SS-5a.6, SS-5a.7; SYSTEM only, with no month and no issue date): the first
--     invoices. A self-serve subscriber with a plan whose billing_starts_on is not after its own
--     today and not before the 1st of the month before it (else `notStarted`, `old`): an ACTIVE
--     one, or a lapsed trial that subscribed (an open TRIAL_LAPSED exit; ARCHIVED, or TRIAL until
--     the move; its owner chose after the lapse: subscribed_at, SF5), gets one invoice from its
--     billing start to the end of that month, issued today: cycle MONTHLY, one month on each line,
--     and each line (the MINIMUM line too) × the days ÷ the month's days, rounded to the paisa
--     (round() of a positive numeric: half up); the total is the sum. A yearly plan too, at the
--     monthly rate with no discount (the owner, 29 Dec 2026: no free part month); its year then
--     starts on the next 1st (the month's run). A yearly plan starting on a 1st gets its year at
--     once instead, as the month's run bills it (whichever comes first; the other finds it). The
--     lines are worked out as a month's run works them out (the active students counted now).
--     `exists` (a live invoice over those days; looked for before the lock too) and `voided`
--     (SS-3.3, word for word) hold as for a month's run; so does `free`: no ৳0 invoice. The run's
--     audit row (cause FIRST_INVOICE) is written only when it issued one (it runs daily).
--   * `p_tenant` (the review of #215, round 1, SF7; first invoices only): one institute's first
--     invoice, by the same SQL, in the owner's own choice (billing_apply_subscription); NULL:
--     every institute (the daily sweep). A void does not hold it (SF4): the choice came after it.
--   * Charging by days (SS-5a.14, the owner's decision of 29 Dec 2026), self-serve only: every
--     MONTHLY period settled (a month, or a part month by days; never a yearly plan's year) gets
--     its row in the billing ledger, tenant_billing_periods, under the institute's lock, with its
--     baseline: the paid setting (billing_setting() when settled) and the active students
--     counted; and its invoice, or at ৳0 (`free`: no invoice) the reason. A period at ৳0 is final.
--     A voided month billed again by the button keeps its row and its baseline: it is billed at
--     the row's stored setting, count and days, and the row only takes the new invoice (the
--     security review of #215, scans 4 and 5); a lapsed trial's voided first invoice chosen again
--     by its owner (SF4) is billed and settled anew at the new choice (its catch-up never billed). And each invoice written,
--     whatever its cycle, carries the catch-up of every period in the ledger that is over (by
--     Asia/Dhaka's today), not caught up (`caught_up_by` NULL) and billed (its invoice live, or at
--     ৳0), but none over its own days; a month whose invoice was voided and never billed again
--     gets none (SS-3.3). The periods' invoices are locked FOR UPDATE after the institute (a void
--     waits, or is seen); the ledger is written under the institute's lock only.
--     billing_catch_up prices a period's days, the dearer settings and the paid one alike, at the
--     period's own count only, fixed at its settlement (the review of #215, round 2, MF1: the
--     count now never enters a catch-up, so changing it before the run changes nothing); its
--     lines (CATCH_UP, sort 910 on, by period) come after the invoice's own and are not
--     discounted (the yearly discount is the year's). Once the invoice is written (never when it
--     is skipped: `exists`, `voided`, `suspended`, `free`… keep the periods waiting for the next
--     invoice written), each such period gets `caught_up_by` = this invoice, lines or not: billed
--     once, whatever reruns, voids, reissues or buttons follow. A ৳0 month with a catch-up above
--     ৳0 is a real invoice.
--   * A voided first part month (the review of #215, round 2, S3): a month's run whose month holds
--     the first part month a self-serve institute's ledger settled (v_held: a row in that month,
--     the billing start still later in it) is not `notStarted`: with a live invoice it `exists`,
--     a system run holds it (`voided`), and the admin's button bills it again by its row's days,
--     at the row's baseline (as any voided month billed again), so SS-3.3 ("billed again only by
--     the admin's button") holds for it too. It is billed as one month, a yearly plan's too (its
--     year starts on the next 1st), and by the row's days after an admin moved the billing start
--     within the month (the review of #215, round 3, N-a). v_held matches any ledger row in the
--     run's month, so it also covers a month the ledger settled in full whose billing start an
--     admin later moved into it: voided, it is billed again the same way, once, at its row's
--     baseline, as any voided month (the short check of round 3's fixes).
--   * `exists`, with the ledger (SS-5a.14, the security review of #215): a live invoice over these
--     days, or a ledger period over them that has a live invoice or is at ৳0; for a year, any
--     ledger period over them (a year never covers a month the ledger holds). A period at ৳0 is
--     recorded for an ACTIVE institute only (a lapsed trial's read-only lifts with a first
--     invoice it must still be able to get).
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
  m record;
  v_months int;
  -- A month's run over a self-serve institute's month the ledger settled already, its billing
  -- start later in the run's month (a first part month, or a full month whose start an admin
  -- moved into it): billed again as that month, by its row's days, a yearly plan's too (the
  -- review of #215, round 3, N-a).
  v_held boolean;
  -- The invoice's first day: the run's month (v_period), or a first invoice's billing start.
  v_start date;
  v_end date;
  -- A first invoice by days (SS-5a.6): the days it covers, of the days in its month.
  v_by_days boolean;
  v_days int;
  v_month_days int;
  v_active bigint;
  -- The setting billed (SS-5a.14), its lines, and the past periods' catch-up lines and the
  -- ledger rows (tenant_billing_periods) it settles, with their first days (for the audit row).
  v_setting jsonb;
  v_lines jsonb;
  v_catch jsonb;
  v_settled uuid[];
  v_settled_starts jsonb;
  -- The ledger's row of the month this invoice bills, if it has one already (a voided month
  -- billed again): its baseline, its first day, paid setting and count (SS-5a.14).
  v_row_start date;
  v_row_setting jsonb;
  v_row_count int;
  v_row_caught uuid;
  -- SF4's exception (below): a lapsed trial's voided first invoice, settled anew by its owner.
  v_resettle boolean;
  -- The active students the invoice's own lines bill: those counted now, or the row's.
  v_billed bigint;
  v_own bigint;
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
      -- end of that month (a start on the 1st: the whole month, or a yearly plan's year, the
      -- month's run's unless it ran before the subscription; whichever comes second finds the
      -- first's invoice).
      WHEN p_first THEN CASE
        WHEN r.plan_name IS NULL THEN 'noPlan'
        WHEN r.billing_starts_on IS NULL OR r.billing_starts_on > r.today THEN 'notStarted'
        WHEN r.billing_starts_on < (date_trunc('month', r.today) - interval '1 month')::date
          THEN 'old'
        WHEN r.lapsed AND r.status IN ('TRIAL', 'ARCHIVED') THEN NULL
        WHEN r.status = 'TRIAL' THEN 'trial'
        WHEN r.status <> 'ACTIVE' THEN 'suspended'
        -- Billed already (any live invoice over its days, or its month at ৳0): never locked
        -- again.
        WHEN EXISTS (SELECT 1 FROM public.platform_invoices i
                     WHERE i.tenant_id = r.id AND i.status <> 'VOID'
                       AND i.period_start <= CASE
                             WHEN r.cycle = 'YEARLY'
                                  AND r.billing_starts_on = date_trunc('month', r.billing_starts_on)::date
                               THEN (r.billing_starts_on + interval '12 months - 1 day')::date
                             ELSE (date_trunc('month', r.billing_starts_on)
                                   + interval '1 month - 1 day')::date END
                       AND i.period_end >= r.billing_starts_on)
             OR EXISTS (SELECT 1 FROM public.tenant_billing_periods b
                        WHERE b.tenant_id = r.id AND b.free_reason IS NOT NULL
                          AND b.period_end = (date_trunc('month', r.billing_starts_on)
                                              + interval '1 month - 1 day')::date) THEN 'exists'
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
             t.origin, (now() AT TIME ZONE t.timezone)::date AS today,
             p_first AND EXISTS (SELECT 1 FROM public.tenant_exits e
                                 WHERE e.institute_id = t.id AND e.cancelled_at IS NULL
                                   AND e.kind = 'TRIAL_LAPSED'
                                   AND s.subscribed_at >= e.created_at) AS lapsed
      INTO c
      FROM public.tenants t
      LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
      WHERE t.id = r.id;
      IF p_first AND c.cycle = 'YEARLY'
         AND c.billing_starts_on = date_trunc('month', c.billing_starts_on)::date THEN
        -- A yearly plan from a 1st: its year at once, as the month's run bills it (no part month).
        v_months := 12;
        v_held := false;
        v_by_days := false;
        v_start := c.billing_starts_on;
        v_end := (v_start + interval '12 months - 1 day')::date;
      ELSIF p_first THEN
        -- The rest of the month billing starts in, one month on each line, by days (SS-5a.6); a
        -- yearly plan's too, at the monthly rate (SS-5a.7, the owner, 29 Dec 2026).
        v_months := 1;
        v_held := false;
        v_by_days := true;
        v_start := c.billing_starts_on;
        v_end := (date_trunc('month', v_start) + interval '1 month - 1 day')::date;
      ELSE
        -- A month the ledger settled (its row in the run's month, as the row lookup below finds
        -- it: a first part month, or a full month whose billing start an admin later moved into
        -- it), its billing start still later in that month: one month, whatever the
        -- cycle (a yearly plan's year starts on the next 1st, SS-5a.7), and its row's days, even
        -- after an admin moved the billing start within the month (the review of #215, round 3,
        -- N-a).
        v_held := coalesce(c.origin = 'SELF_SERVE'
                           AND c.billing_starts_on > v_period
                           AND c.billing_starts_on <= (v_period + interval '1 month - 1 day')::date
                           AND EXISTS (SELECT 1 FROM public.tenant_billing_periods b
                                       WHERE b.tenant_id = c.id
                                         AND b.period_start
                                             <= (v_period + interval '1 month - 1 day')::date
                                         AND b.period_end >= v_period), false);
        v_months := CASE WHEN c.cycle = 'YEARLY' AND NOT v_held THEN 12 ELSE 1 END;
        v_by_days := false;
        v_start := v_period;
        v_end := (v_period + make_interval(months => v_months) - interval '1 day')::date;
      END IF;
      v_reason := CASE
        WHEN p_actor = 'SYSTEM' AND c.origin IS DISTINCT FROM 'SELF_SERVE' THEN 'platformMade'
        WHEN p_first THEN CASE
          WHEN c.plan_name IS NULL THEN 'noPlan'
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
        -- A billing start later in the run's month is not started, unless that first part month
        -- was settled already (v_held: the ledger holds that month): its invoice voided, it is
        -- billed again by its row's days, as the month's, at the row's baseline (the review of
        -- #215, round 2, S3: voided months are billed again by the button, SS-3.3; round 3, N-a:
        -- a yearly plan's too, and after a billing start moved within the month); a system run
        -- holds it as `voided` below.
        WHEN c.billing_starts_on IS NULL OR (c.billing_starts_on > v_period AND NOT v_held)
          THEN 'notStarted'
      END;
      -- Then the invoices over these days, for every run (v_start: the run's month, or the first
      -- invoice's billing start).
      v_reason := coalesce(v_reason, CASE
        WHEN EXISTS (SELECT 1 FROM public.platform_invoices i
                     WHERE i.tenant_id = c.id AND i.status <> 'VOID'
                       AND i.period_start <= v_end AND i.period_end >= v_start)
             -- A ledger period over these days at ৳0 is billed too, and final (SS-5a.14; the
             -- security review of #215, scan 5); a year never covers a month the ledger holds.
             OR EXISTS (SELECT 1 FROM public.tenant_billing_periods b
                        WHERE b.tenant_id = c.id AND (b.free_reason IS NOT NULL OR v_months = 12)
                          AND b.period_start <= v_end AND b.period_end >= v_start) THEN 'exists'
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
      -- The month's row in the ledger, if it was settled before (SS-5a.14): a voided month billed
      -- again (`exists` leaves no other). Its baseline is set once (the security review of #215,
      -- scans 4 and 5): it is billed at the row's stored setting, count and days. Else the
      -- setting in force now and the students counted now. One exception, an owner-confirmed
      -- decision (SF4, SS-5a.7: "an owner's new choice issues it again"): a lapsed trial whose
      -- first invoice an admin voided chooses again (p_tenant), and that choice is what its first
      -- invoice bills: the row is settled anew, only while its catch-up was never billed, so
      -- nothing was ever priced against the old baseline (a lapsed trial gets no other invoice).
      v_row_start := NULL;
      v_row_setting := NULL;
      v_row_count := NULL;
      v_row_caught := NULL;
      IF c.origin = 'SELF_SERVE' AND v_months = 1 THEN
        SELECT b.period_start, b.setting, b.active_students, b.caught_up_by
        INTO v_row_start, v_row_setting, v_row_count, v_row_caught
        FROM public.tenant_billing_periods b
        WHERE b.tenant_id = c.id AND b.period_start <= v_end AND b.period_end >= v_start;
      END IF;
      v_resettle := v_row_setting IS NOT NULL AND p_tenant IS NOT NULL AND v_row_caught IS NULL;
      IF v_row_setting IS NOT NULL AND NOT v_resettle THEN
        v_setting := v_row_setting;
        v_billed := v_row_count;
        IF v_row_start <> v_start THEN -- its billing start moved since: the row's days still
          v_start := v_row_start;
          v_by_days := v_start <> date_trunc('month', v_start)::date;
        END IF;
      ELSE
        -- The month's lines of the setting in force now (SS-5a.14: its paid setting).
        v_setting := public.billing_setting(c.id);
        v_billed := v_active;
      END IF;
      v_lines := public.billing_setting_lines(v_setting, v_billed);
      IF v_lines IS NULL THEN
        v_reason := 'noPackage'; -- not possible through the plan's functions
      ELSE
        -- A first invoice (SS-5a.6): each line × its days ÷ the month's days, rounded to the
        -- paisa, half up (round() of a positive numeric), the MINIMUM line too.
        IF v_by_days THEN
          v_days := v_end - v_start + 1;
          v_month_days := extract(day FROM v_end)::int;
          SELECT coalesce(jsonb_agg(l.v || jsonb_build_object(
                            'amount', round((l.v->>'unit')::numeric
                                            * coalesce((l.v->>'active')::numeric, 1)
                                            * v_days / v_month_days)::bigint)
                          ORDER BY l.n), '[]'::jsonb)
          INTO v_lines FROM jsonb_array_elements(v_lines) WITH ORDINALITY AS l (v, n);
        END IF;
        -- A line's amount: its own (a first invoice's), else unit × students × months.
        SELECT coalesce(sum(coalesce((l->>'amount')::bigint,
                                     (l->>'unit')::bigint * coalesce((l->>'active')::bigint, 1)
                                       * v_months)), 0)
        INTO v_own FROM jsonb_array_elements(v_lines) l;
        v_discount := CASE WHEN v_months = 12
                           THEN round(v_own * c.yearly_discount_percent / 100.0)::bigint
                           ELSE 0 END;
        -- The past periods' catch-up (SS-5a.14), from the ledger: each over, not caught up, and
        -- billed (its invoice live, or at ৳0), but none over this invoice's own days; oldest
        -- first.
        -- Their invoices are locked after the institute, as above (a void waits, or is seen);
        -- the ledger is written under the institute's lock only. Priced at the period's own count
        -- only (the review of #215, round 2, MF1).
        v_catch := '[]'::jsonb;
        v_settled := '{}'::uuid[];
        v_settled_starts := '[]'::jsonb;
        IF c.origin = 'SELF_SERVE' THEN
          PERFORM 1 FROM public.platform_invoices i
          JOIN public.tenant_billing_periods b ON b.tenant_id = i.tenant_id AND b.invoice_id = i.id
          WHERE b.tenant_id = c.id AND b.caught_up_by IS NULL
            AND b.period_end < (now() AT TIME ZONE 'Asia/Dhaka')::date
            AND NOT (b.period_start <= v_end AND b.period_end >= v_start)
          ORDER BY i.period_start, i.id
          FOR UPDATE OF i;
          FOR m IN
            SELECT b.id, b.period_start, b.period_end, b.setting, b.active_students
            FROM public.tenant_billing_periods b
            WHERE b.tenant_id = c.id AND b.caught_up_by IS NULL
              AND b.period_end < (now() AT TIME ZONE 'Asia/Dhaka')::date
              AND NOT (b.period_start <= v_end AND b.period_end >= v_start)
              AND (b.invoice_id IS NULL
                   OR EXISTS (SELECT 1 FROM public.platform_invoices i
                              WHERE i.tenant_id = c.id AND i.id = b.invoice_id
                                AND i.status <> 'VOID'))
            ORDER BY b.period_end
          LOOP
            v_catch := v_catch || public.billing_catch_up(c.id, m.setting, m.period_start,
                                                          m.period_end, m.active_students);
            v_settled := v_settled || m.id;
            v_settled_starts := v_settled_starts || to_jsonb(m.period_start);
          END LOOP;
          SELECT coalesce(jsonb_agg(l.v || jsonb_build_object('sort', 909 + l.n) ORDER BY l.n),
                          '[]'::jsonb)
          INTO v_catch FROM jsonb_array_elements(v_catch) WITH ORDINALITY AS l (v, n);
        END IF;
        v_subtotal := v_own + (SELECT coalesce(sum((l->>'amount')::bigint), 0)
                               FROM jsonb_array_elements(v_catch) l);
        v_total := v_subtotal - v_discount;
        IF v_total <= 0 THEN
          v_reason := 'free';
        ELSIF v_subtotal > 2147483647
              OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_catch) l
                         WHERE (l->>'unit')::bigint > 2147483647) THEN
          v_reason := 'tooLarge'; -- a mistyped price: skip it, the others still get theirs
        END IF;
      END IF;
    END IF;
    IF v_reason IS NOT NULL THEN
      -- A period at ৳0 (SS-5a.14): a self-serve ACTIVE institute's month at ৳0 is billed all the
      -- same, in the ledger, at its paid setting and count, for its catch-up, and is final (never
      -- a lapsed trial, never a year). Its row if it has none. A voided month billed again (by the
      -- button, at its baseline) that comes to ৳0 (its own setting at ৳0, invoiced before for an
      -- earlier month's catch-up, which its void left billed) becomes a ৳0 row: final, and its
      -- own catch-up is still billed (the review of #215, round 2, N3). The catch-up of past
      -- periods waits for the next invoice written. (`free` is decided after the lock, so `c` is
      -- this institute's; nested, as plpgsql reads every field an expression names, and `c` is
      -- unset until a first candidate.)
      IF v_reason = 'free' THEN
        IF c.origin = 'SELF_SERVE' AND c.status = 'ACTIVE' AND v_months = 1 THEN
          INSERT INTO public.tenant_billing_periods AS b (id, tenant_id, period_start, period_end,
                                                          setting, active_students, free_reason)
          VALUES (gen_random_uuid(), c.id, v_start, v_end, v_setting, v_billed,
                  CASE WHEN v_billed = 0
                            AND coalesce(public.billing_setting_month(v_setting, 1), 0) > 0
                       THEN 'NO_STUDENTS' ELSE 'SETTING_FREE' END::public.free_period_reason)
          ON CONFLICT (tenant_id, period_end) DO UPDATE
            SET invoice_id = NULL, free_reason = excluded.free_reason, updated_at = now()
            WHERE b.invoice_id IS NOT NULL
              AND EXISTS (SELECT 1 FROM public.platform_invoices i
                          WHERE i.tenant_id = b.tenant_id AND i.id = b.invoice_id
                            AND i.status = 'VOID');
        END IF;
      END IF;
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
            v_end, CASE WHEN v_months = 12 THEN 'YEARLY' ELSE 'MONTHLY' END::public.billing_cycle,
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
    -- The catch-up (SS-5a.14): one month each, the students both settings were priced at.
    INSERT INTO public.platform_invoice_lines (id, tenant_id, invoice_id, kind, active_students,
                                               unit_paisa, months, amount_paisa, sort_order,
                                               catch_up_from, catch_up_to, catch_up_setting)
    SELECT gen_random_uuid(), c.id, v_invoice, 'CATCH_UP', (l->>'students')::int,
           (l->>'unit')::int, 1, (l->>'amount')::int, (l->>'sort')::int,
           (l->>'catchUpFrom')::date, (l->>'catchUpTo')::date, l->'catchUpSetting'
    FROM jsonb_array_elements(v_catch) l;
    -- The ledger (SS-5a.14): a self-serve institute's month (or part month) billed by this
    -- invoice, with its baseline. Its row if it has none; else (a voided month billed again) the
    -- row takes this invoice only: its baseline and its catch-up mark stay (`exists` above
    -- leaves no other row to meet). A year gets no row.
    IF c.origin = 'SELF_SERVE' AND v_months = 1 THEN
      INSERT INTO public.tenant_billing_periods (id, tenant_id, period_start, period_end,
                                                 setting, active_students, invoice_id)
      VALUES (gen_random_uuid(), c.id, v_start, v_end, v_setting, v_billed, v_invoice)
      ON CONFLICT (tenant_id, period_end) DO UPDATE
        SET invoice_id = excluded.invoice_id, updated_at = now();
      -- SF4's exception (above): the lapsed trial's own new choice is its first invoice's
      -- baseline (its catch-up never billed).
      IF v_resettle THEN
        UPDATE public.tenant_billing_periods
        SET period_start = v_start, setting = v_setting, active_students = v_billed,
            updated_at = now()
        WHERE tenant_id = c.id AND period_end = v_end AND caught_up_by IS NULL;
      END IF;
    END IF;
    -- Every past period gathered is caught up now, lines or not: never again (SS-5a.14). Under
    -- the institute's lock and the periods' invoices' locks, taken above.
    UPDATE public.tenant_billing_periods SET caught_up_by = v_invoice, updated_at = now()
    WHERE tenant_id = c.id AND id = ANY (v_settled) AND caught_up_by IS NULL;
    INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                            entity_id, details, ip)
    VALUES (gen_random_uuid(), v_admin, p_actor, 'INVOICE_ISSUE', c.id, 'platform_invoice',
            v_invoice::text,
            jsonb_build_object('periodStart', v_start, 'totalPaisa', v_total,
                               'issuedOn', v_issued, 'activeStudents', v_billed) || v_cause
              -- A first invoice by days (SS-5a.6): its last day and the days it covers.
              || CASE WHEN v_by_days
                      THEN jsonb_build_object('periodEnd', v_end, 'days', v_days,
                                              'monthDays', v_month_days)
                      ELSE '{}'::jsonb END
              -- The past periods it caught up (SS-5a.14): their first days, and what their
              -- lines came to.
              || CASE WHEN cardinality(v_settled) > 0
                      THEN jsonb_build_object(
                             'caughtUp', v_settled_starts,
                             'catchUpPaisa', (SELECT coalesce(sum((l->>'amount')::bigint), 0)
                                              FROM jsonb_array_elements(v_catch) l))
                      ELSE '{}'::jsonb END,
            p_ip);
    INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                   new_values)
    VALUES (gen_random_uuid(), c.id, NULL, 'platform_invoice', v_invoice, 'CREATE',
            jsonb_build_object('periodStart', v_start, 'totalPaisa', v_total,
                               'issuedOn', v_issued)
              || CASE WHEN v_by_days THEN jsonb_build_object('periodEnd', v_end, 'days', v_days)
                      ELSE '{}'::jsonb END
              || CASE WHEN p_actor = 'SYSTEM' THEN jsonb_build_object('via', 'system')
                      ELSE jsonb_build_object('via', 'platform', 'platformAdminId', v_admin) END);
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

-- What this month paid for (SS-5a.14), the one source for GET /billing and the restore (the review
-- of #215, round 3, N-c): the billing ledger's row over the institute's own today, billed (its
-- invoice live, or at ৳0), as {"periodEnd", "setting" (its paid setting), "backFree"}; NULL
-- without one (a trial, billing not started, a yearly plan's year, a platform-made institute, or
-- this month not billed yet). `backFree`: every change to the priced setting since the month was
-- settled is the owner's own: no ADMIN or SYSTEM row in the history from a millisecond before the
-- ledger row was written (its created_at, the settling transaction's start rounded to the
-- millisecond, is never more than half of one after it), so no change after the paid setting was
-- read is missed; one counted from just before is already in the paid setting, and only withholds
-- the promise. While it holds, /billing promises that switching back costs nothing extra and the
-- owner's choice restores the paid package as it was paid (billing_apply_subscription). The
-- signed context's institute only. An invoker, read under the caller's RLS (never a definer with
-- an institute parameter), search_path pinned: jantrik_app runs it in GET /billing (its own rows)
-- and jantrik_platform inside billing_apply_subscription; owned like generate_invoices.
CREATE FUNCTION billing_paid() RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT jsonb_build_object(
           'periodEnd', b.period_end, 'setting', b.setting,
           'backFree', NOT EXISTS (SELECT 1 FROM public.tenant_billing_settings s
                                   WHERE s.tenant_id = b.tenant_id
                                     AND s.effective_at >= b.created_at - interval '1 millisecond'
                                     AND s.actor <> 'OWNER'))
  FROM public.tenants t
  JOIN public.tenant_billing_periods b
    ON b.tenant_id = t.id
   AND b.period_start <= (now() AT TIME ZONE t.timezone)::date
   AND b.period_end >= (now() AT TIME ZONE t.timezone)::date
  WHERE t.id = (SELECT public.app_current_tenant_id())
    AND (b.invoice_id IS NULL
         OR EXISTS (SELECT 1 FROM public.platform_invoices i
                    WHERE i.tenant_id = b.tenant_id AND i.id = b.invoice_id
                      AND i.status <> 'VOID'))
$$;

REVOKE ALL ON FUNCTION billing_paid() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_paid() TO jantrik_app, jantrik_platform;

-- The institute's own version (SS-5a.4): an md5 of its status, its plan row's last write (the
-- row version's transaction, `xmin`, and updated_at in UTC), the modules on, and the paid period
-- the page's notices speak of: this month's ledger row (billing_paid(): its last day and whether
-- back is free), or without one the institute's own month (the review of #215, round 3, N-b: a
-- page loaded before the month turned is stale after it). Every plan save (set_plan rewrites the
-- row, even within a millisecond of another), module switch, activation, lapse, settled month and
-- turned month changes it. The signed context's institute only. An invoker, search_path pinned:
-- jantrik_app runs it in GET /billing (it reads what the app may read of its own institute) and
-- jantrik_platform inside billing_apply_subscription; owned like generate_invoices.
CREATE FUNCTION billing_version() RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT md5(concat_ws('|', t.status::text, coalesce(s.xmin::text, '-'),
                       coalesce(to_char(s.updated_at AT TIME ZONE 'UTC',
                                        'YYYY-MM-DD"T"HH24:MI:SS.US'), '-'),
                       coalesce((SELECT string_agg(m.module_key::text, ',' ORDER BY m.module_key)
                                 FROM public.tenant_modules m
                                 WHERE m.tenant_id = t.id AND m.enabled), '-'),
                       coalesce((SELECT (p.v ->> 'periodEnd') || ':' || (p.v ->> 'backFree')
                                 FROM (SELECT public.billing_paid() AS v) p),
                                to_char((now() AT TIME ZONE t.timezone)::date, 'YYYY-MM'))))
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
--     institute's own current one, kept as it is, and the one this month's invoice paid for,
--     restored as it was paid while no admin changed the setting since); a model the billing
--     models do not allow;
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
-- its current package as it is. The package this month's invoice paid for (the billing ledger's
-- row over today, its invoice live or at ৳0), chosen again within the month by an ACTIVE
-- subscriber that left it, is restored as it was paid (its names, modules and bands, on sale or
-- not; the review of #215, round 2, S1): the notice's "Switching back to it within this month
-- costs nothing extra" holds. Only while every change since the month was settled is the
-- owner's own (the history's actor): after a platform admin's change it goes the list's way (on
-- sale, the list's bands), and the page promises nothing. Billing starts: a lapsed trial today; a trial the day after it
-- ends (today if that has passed); an ACTIVE institute where it started (today without one). The
-- modules: CORE, the package's and the ones chosen on, every other off; each switch audited on
-- both sides (the owner as the institute row's actor, the platform's row SYSTEM). A TRIAL (not
-- lapsed) becomes ACTIVE (INSTITUTE_ACTIVATE, both sides). The resulting setting is recorded
-- (billing_record_setting, SS-5a.14; a first subscription's row starts billing). A first
-- subscription whose billing has started gets its first invoice here, by generate_invoices for
-- this institute alone (SF7). Returns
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
         AND (c.pricing = 'FLAT' OR c.cycle = 'YEARLY')) THEN
    RAISE EXCEPTION 'BILLING_CLOSED';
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

-- ─────────────────────────── Recording the setting, and the catch-up lines (SS-5a.14) ───────────────────────────
-- Replaced in place by their owner (the signatures, grants and settings are kept):
--   * platform_set_module: word for word 20261228053631's, and a self-serve institute's setting
--     is recorded after a switch (billing_record_setting; nothing when nothing changed);
--   * platform_set_institute_status: word for word 20261023010000's, and ACTIVATE records a
--     self-serve institute's setting as starting billing;
--   * platform_get_invoice: word for word 20261228135700's, and a CATCH_UP line's `catchUp` (its
--     days, and the dearer setting's pricing and package names).
-- The platform's plan form records it too (platform_set_plan, above). The trial's own module
-- switch (trial_set_module) does not: see billing_record_setting.
SET ROLE jantrik_platform;

CREATE OR REPLACE FUNCTION platform_set_module(p_tenant_id uuid, p_module text, p_enabled boolean, p_ip text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_old boolean;
BEGIN
  IF p_module = 'CORE' THEN RAISE EXCEPTION 'PLATFORM_CORE_REQUIRED'; END IF;
  IF p_module IS NULL OR p_enabled IS NULL
     OR p_module NOT IN ('ATTENDANCE', 'FEES', 'EXAMS', 'HIFZ', 'DONATIONS', 'BOARDING',
                         'LESSON_EVAL', 'ACCOUNTS', 'PAYROLL', 'DIARY',
                         'ADMISSION_CRM', 'LIBRARY', 'TRANSPORT', 'ASSETS',
                         'ADMISSION', 'NOTICES', 'DOCUMENTS', 'ONLINE_PAYMENTS')
     OR NOT (p_module = ANY (enum_range(NULL::public.module_key)::text[])) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_MODULE';
  END IF;
  -- The institute's row first: one platform change at a time per institute.
  PERFORM 1 FROM public.tenants WHERE id = p_tenant_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  SELECT enabled INTO v_old FROM public.tenant_modules
  WHERE tenant_id = p_tenant_id AND module_key = p_module::public.module_key FOR UPDATE;
  IF coalesce(v_old, false) = p_enabled THEN RETURN false; END IF;
  INSERT INTO public.tenant_modules (id, tenant_id, module_key, enabled, enabled_at)
  VALUES (gen_random_uuid(), p_tenant_id, p_module::public.module_key, p_enabled,
          CASE WHEN p_enabled THEN now() END)
  ON CONFLICT (tenant_id, module_key) DO UPDATE
    SET enabled = excluded.enabled, enabled_at = excluded.enabled_at, updated_at = now();
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN',
          CASE WHEN p_enabled THEN 'INSTITUTE_MODULE_ON' ELSE 'INSTITUTE_MODULE_OFF' END,
          p_tenant_id, 'tenant_module', p_module, jsonb_build_object('module', p_module), p_ip);
  INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                 old_values, new_values)
  VALUES (gen_random_uuid(), p_tenant_id, NULL, 'tenant_module', p_tenant_id, 'UPDATE',
          jsonb_build_object('module', p_module, 'enabled', coalesce(v_old, false)),
          jsonb_build_object('module', p_module, 'enabled', p_enabled, 'via', 'platform',
                             'platformAdminId', v_admin));
  -- A self-serve institute's priced setting after the switch (SS-5a.14).
  PERFORM public.billing_record_setting(p_tenant_id, false, 'ADMIN');
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION platform_set_institute_status(p_tenant_id uuid, p_action text, p_reason text,
                                              p_ip text)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_old public.tenant_status;
  v_from public.tenant_status;
  v_new public.tenant_status;
  v_tz text;
  v_billing date;
BEGIN
  IF p_reason IS NULL OR char_length(btrim(p_reason)) < 3 OR char_length(p_reason) > 500 THEN
    RAISE EXCEPTION 'PLATFORM_REASON_REQUIRED';
  END IF;
  SELECT status, suspended_from, timezone INTO v_old, v_from, v_tz
  FROM public.tenants WHERE id = p_tenant_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  IF p_action = 'SUSPEND' THEN
    IF v_old NOT IN ('TRIAL', 'ACTIVE') THEN RAISE EXCEPTION 'PLATFORM_BAD_STATUS'; END IF;
    v_new := 'SUSPENDED';
    UPDATE public.tenants
    SET status = v_new, suspended_from = v_old, suspended_at = now(), updated_at = now()
    WHERE id = p_tenant_id;
  ELSIF p_action = 'REACTIVATE' THEN
    IF v_old <> 'SUSPENDED' THEN RAISE EXCEPTION 'PLATFORM_BAD_STATUS'; END IF;
    v_new := coalesce(v_from, 'ACTIVE');
    UPDATE public.tenants
    SET status = v_new, suspended_from = NULL, suspended_at = NULL, updated_at = now()
    WHERE id = p_tenant_id;
  ELSIF p_action = 'ACTIVATE' THEN
    -- The trial is over: invoices start with the next month (unless the plan says otherwise).
    IF v_old <> 'TRIAL' THEN RAISE EXCEPTION 'PLATFORM_BAD_STATUS'; END IF;
    v_new := 'ACTIVE';
    UPDATE public.tenants SET status = v_new, updated_at = now() WHERE id = p_tenant_id;
    v_billing := (date_trunc('month', now() AT TIME ZONE v_tz) + interval '1 month')::date;
    UPDATE public.tenant_subscriptions
    SET billing_starts_on = v_billing, updated_at = now()
    WHERE tenant_id = p_tenant_id AND billing_starts_on IS NULL;
    -- For the audit entries: the month billing starts (NULL without a plan row).
    SELECT billing_starts_on INTO v_billing FROM public.tenant_subscriptions
    WHERE tenant_id = p_tenant_id;
    -- A self-serve institute's billing starts from here (SS-5a.14): its setting is recorded as a
    -- starting row (no day before it is priced, its trial's included).
    PERFORM public.billing_record_setting(p_tenant_id, true, 'ADMIN');
  ELSE
    RAISE EXCEPTION 'PLATFORM_BAD_ACTION';
  END IF;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'INSTITUTE_' || p_action, p_tenant_id, 'tenant',
          p_tenant_id::text,
          jsonb_strip_nulls(jsonb_build_object('from', v_old, 'to', v_new, 'reason', p_reason,
                                               'billingStartsOn', v_billing)), p_ip);
  INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                 old_values, new_values)
  VALUES (gen_random_uuid(), p_tenant_id, NULL, 'tenant', p_tenant_id, 'UPDATE',
          jsonb_build_object('status', v_old),
          jsonb_build_object('status', v_new, 'reason', p_reason, 'billingStartsOn', v_billing,
                             'via', 'platform',
                             'platformAdminId', v_admin));
  RETURN v_new::text;
END $$;

CREATE OR REPLACE FUNCTION platform_get_invoice(p_invoice_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v jsonb;
  v_admin uuid := public.app_current_platform_admin_id();
BEGIN
  SELECT jsonb_build_object(
    'id', i.id, 'tenant', jsonb_build_object('id', t.id, 'name', t.name, 'slug', t.slug),
    'periodStart', i.period_start, 'periodEnd', i.period_end, 'cycle', i.cycle,
    'issuedOn', i.issued_on, 'dueOn', i.due_on, 'status', i.status,
    'totalPaisa', i.total_paisa, 'paidPaisa', i.paid_paisa,
    'overdue', (i.status = 'ISSUED' AND i.due_on < (now() AT TIME ZONE t.timezone)::date),
    'voidReason', i.void_reason, 'voidedAt', i.voided_at,
    'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                'kind', l.kind, 'module', l.module_key, 'activeStudents', l.active_students,
                'unitPaisa', l.unit_paisa, 'months', l.months, 'amountPaisa', l.amount_paisa,
                'package', CASE WHEN l.kind = 'PACKAGE' THEN jsonb_build_object(
                             'nameBn', l.package_name_bn, 'nameEn', l.package_name_en,
                             'fromStudents', l.band_from_students,
                             'toStudents', l.band_to_students) END,
                'catchUp', CASE WHEN l.kind = 'CATCH_UP' THEN jsonb_build_object(
                             'from', l.catch_up_from, 'to', l.catch_up_to,
                             'pricing', l.catch_up_setting ->> 'pricing',
                             'packageNameBn', l.catch_up_setting -> 'package' ->> 'nameBn',
                             'packageNameEn', l.catch_up_setting -> 'package' ->> 'nameEn') END)
                ORDER BY l.sort_order), '[]'::jsonb)
              FROM public.platform_invoice_lines l WHERE l.invoice_id = i.id),
    'payments', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                   'id', p.id, 'amountPaisa', p.amount_paisa, 'method', p.method,
                   'reference', p.reference, 'paidOn', p.paid_on, 'recordedBy', a.name,
                   'createdAt', p.created_at) ORDER BY p.created_at), '[]'::jsonb)
                 FROM public.platform_payments p
                 LEFT JOIN public.platform_admins a ON a.id = p.recorded_by_id
                 WHERE p.invoice_id = i.id))
  INTO v
  FROM public.platform_invoices i
  JOIN public.tenants t ON t.id = i.tenant_id
  WHERE i.id = p_invoice_id AND v_admin IS NOT NULL;
  IF v IS NULL THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  RETURN v;
END $$;

RESET ROLE;
