-- Module prices as rows and the monthly minimum (self-serve step 2b, docs/plans/self-serve-saas.md
-- → "4a as built: prices and the minimum (2b)", SS-2b; the backlog's S3 item, Tier C): the
-- platform functions. Every one is owned by jantrik_platform, pins search_path with pg_temp last,
-- names its tables with `public.` and needs a live platform session; EXECUTE for
-- jantrik_platform_app only (docs/database.md → definer rules, docs/platform.md).
--   * platform_set_plan and platform_register_institute (SS-2b.3): a price for every module (a
--     jsonb object keyed by module_key, CORE included) and the monthly minimum, in place of the
--     four price columns. New signatures: the old overloads are dropped first, by their owner.
--     Both write every module's tenant_module_prices row; the plan's audit shows the prices and
--     the minimum, never the old columns (unread and unwritten from now on).
--   * platform_set_module_prices (SS-2b.1) and platform_set_monthly_minimum (SS-2b.2): the list,
--     audited as SETTINGS_MODULE_PRICES and SETTINGS_MONTHLY_MINIMUM.
--   * platform_get_settings, platform_get_institute and platform_get_invoice: the list and the
--     minimum, the institute's prices and minimum, and a line's module.
--   * platform_generate_invoices (SS-2b.6) from its latest definition
--     (20261023020000_platform_billing_coverage). Only the per-student lines and the minimum
--     change: one MODULE line per enabled module (CORE always) whose institute price is above 0,
--     in module_key's order (CORE first); a MINIMUM line when the month's modules come to less
--     than the institute's minimum (12 of them on a yearly plan, before the discount); the
--     DISCOUNT line's sort_order 901 (it was 9, which the eleventh module would pass). A module
--     on while the module it needs is off (`module_needs()`, MODULE_NEEDS in @jantrik/shared) is
--     not billed and does not count towards the minimum (the owner, 28 Dec 2026, SS-2b.10). FLAT,
--     the skips, the locks, idempotency and the audit are word for word.

-- ─────────────────────────── The plan: new signatures ───────────────────────────
-- Dropped by their owner (only the owner may), so neither old overload nor its grant lingers.
SET ROLE jantrik_platform;
DROP FUNCTION platform_set_plan(uuid, text, text, integer, integer, integer, integer, integer,
                                text, integer, integer, date, date, text);
DROP FUNCTION platform_register_institute(uuid, text, text, integer, integer, integer, integer,
                                          integer, text, integer, integer, date, integer, integer,
                                          jsonb, text);
RESET ROLE;

-- The plan: pricing (a price for every module, CORE included, and the monthly minimum; or a flat
-- price), cycle, days to pay, trial end and the first month invoiced (the limits are separate).
-- `p_module_prices`: {"CORE": 1000, "ATTENDANCE": 500, …}, every module_key, each whole paisa
-- from 0 to ৳10,00,000 (0: free). An institute without a plan row gets one; every module's price
-- row is written (a row changes only when its price does). Audited on both sides.
CREATE FUNCTION platform_set_plan(
  p_tenant_id uuid, p_plan_name text, p_pricing text, p_module_prices jsonb, p_minimum_paisa int,
  p_flat_paisa int, p_cycle text, p_yearly_discount_percent int, p_due_days int,
  p_trial_ends_on date, p_billing_starts_on date, p_ip text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_old jsonb;
  v_new jsonb;
BEGIN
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
  PERFORM 1 FROM public.tenants WHERE id = p_tenant_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  SELECT to_jsonb(s) - 'id' - 'tenant_id' - 'created_at' - 'updated_at' - 'student_limit'
         - 'sms_daily_cap' - 'core_paisa' - 'attendance_paisa' - 'fees_paisa' - 'exams_paisa'
  INTO v_old FROM public.tenant_subscriptions s WHERE s.tenant_id = p_tenant_id FOR UPDATE;
  IF v_old IS NOT NULL THEN
    SELECT v_old || jsonb_build_object('module_prices',
                                       coalesce(jsonb_object_agg(p.module_key, p.unit_paisa),
                                                '{}'::jsonb))
    INTO v_old FROM public.tenant_module_prices p WHERE p.tenant_id = p_tenant_id;
  END IF;
  INSERT INTO public.tenant_subscriptions (
    id, tenant_id, plan_name, pricing, minimum_paisa, flat_paisa, cycle, yearly_discount_percent,
    due_days, trial_ends_on, billing_starts_on)
  VALUES (
    gen_random_uuid(), p_tenant_id, p_plan_name, p_pricing::public.plan_pricing, p_minimum_paisa,
    p_flat_paisa, p_cycle::public.billing_cycle, p_yearly_discount_percent, p_due_days,
    p_trial_ends_on, p_billing_starts_on)
  ON CONFLICT (tenant_id) DO UPDATE SET
    plan_name = excluded.plan_name, pricing = excluded.pricing,
    minimum_paisa = excluded.minimum_paisa, flat_paisa = excluded.flat_paisa,
    cycle = excluded.cycle, yearly_discount_percent = excluded.yearly_discount_percent,
    due_days = excluded.due_days, trial_ends_on = excluded.trial_ends_on,
    billing_starts_on = excluded.billing_starts_on, updated_at = now();
  INSERT INTO public.tenant_module_prices AS p (id, tenant_id, module_key, unit_paisa)
  SELECT gen_random_uuid(), p_tenant_id, e.key::public.module_key, e.value::int
  FROM jsonb_each(p_module_prices) e
  ON CONFLICT (tenant_id, module_key) DO UPDATE
    SET unit_paisa = excluded.unit_paisa, updated_at = now()
    WHERE p.unit_paisa <> excluded.unit_paisa;
  SELECT (to_jsonb(s) - 'id' - 'tenant_id' - 'created_at' - 'updated_at' - 'student_limit'
          - 'sms_daily_cap' - 'core_paisa' - 'attendance_paisa' - 'fees_paisa' - 'exams_paisa')
         || jsonb_build_object('module_prices',
                               (SELECT jsonb_object_agg(p.module_key, p.unit_paisa)
                                FROM public.tenant_module_prices p
                                WHERE p.tenant_id = p_tenant_id))
  INTO v_new FROM public.tenant_subscriptions s WHERE s.tenant_id = p_tenant_id;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'INSTITUTE_PLAN', p_tenant_id,
          'tenant_subscription', p_tenant_id::text,
          jsonb_build_object('before', v_old, 'after', v_new), p_ip);
  INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                 old_values, new_values)
  VALUES (gen_random_uuid(), p_tenant_id, NULL, 'tenant_subscription', p_tenant_id, 'UPDATE',
          v_old, v_new || jsonb_build_object('via', 'platform', 'platformAdminId', v_admin));
END $$;

-- The plan and limits of an institute just provisioned (part 2): the same prices as
-- platform_set_plan (every module, and the minimum), plus the limits; the platform audit entry
-- carries what the admin typed (`p_details`). Once per institute.
CREATE FUNCTION platform_register_institute(
  p_tenant_id uuid, p_plan_name text, p_pricing text, p_module_prices jsonb, p_minimum_paisa int,
  p_flat_paisa int, p_cycle text, p_yearly_discount_percent int, p_due_days int,
  p_trial_ends_on date, p_student_limit int, p_sms_daily_cap int, p_details jsonb, p_ip text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_admin uuid := public.app_current_platform_admin_id();
BEGIN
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
  -- The institute's row first: one platform change at a time per institute.
  PERFORM 1 FROM public.tenants WHERE id = p_tenant_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  IF EXISTS (SELECT 1 FROM public.tenant_subscriptions WHERE tenant_id = p_tenant_id) THEN
    RAISE EXCEPTION 'PLATFORM_ALREADY_REGISTERED';
  END IF;
  INSERT INTO public.tenant_subscriptions (
    id, tenant_id, plan_name, pricing, minimum_paisa, flat_paisa, cycle, yearly_discount_percent,
    due_days, trial_ends_on, student_limit, sms_daily_cap)
  VALUES (
    gen_random_uuid(), p_tenant_id, p_plan_name, p_pricing::public.plan_pricing, p_minimum_paisa,
    p_flat_paisa, p_cycle::public.billing_cycle, p_yearly_discount_percent, p_due_days,
    p_trial_ends_on, p_student_limit, p_sms_daily_cap);
  INSERT INTO public.tenant_module_prices AS p (id, tenant_id, module_key, unit_paisa)
  SELECT gen_random_uuid(), p_tenant_id, e.key::public.module_key, e.value::int
  FROM jsonb_each(p_module_prices) e
  ON CONFLICT (tenant_id, module_key) DO UPDATE
    SET unit_paisa = excluded.unit_paisa, updated_at = now()
    WHERE p.unit_paisa <> excluded.unit_paisa;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'INSTITUTE_CREATE', p_tenant_id, 'tenant',
          p_tenant_id::text, p_details, p_ip);
END $$;

-- ─────────────────────────── The list ───────────────────────────

-- List prices (SS-2b.1): any modules at once (`p_prices`: {"FEES": 300, …}), each whole paisa
-- from 0 to ৳10,00,000. Only a price that changes is written (who and when, on its row) and
-- audited with its old and new value; nothing changed, nothing written. A missing row counts as
-- 0 and is written when its price changes.
CREATE FUNCTION platform_set_module_prices(p_prices jsonb, p_ip text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_from jsonb;
  v_to jsonb;
BEGIN
  IF p_prices IS NULL OR jsonb_typeof(p_prices) <> 'object' OR p_prices = '{}'::jsonb
     OR EXISTS (SELECT 1 FROM jsonb_each(p_prices) e
                WHERE e.key <> ALL (enum_range(NULL::public.module_key)::text[])
                   OR CASE WHEN jsonb_typeof(e.value) = 'number'
                           THEN e.value::numeric NOT BETWEEN 0 AND 100000000
                                OR e.value::numeric <> trunc(e.value::numeric)
                           ELSE true END) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_PRICES';
  END IF;
  -- The rows named, locked in key order: two admins' changes apply one after the other.
  PERFORM 1 FROM public.platform_module_prices l
  WHERE l.module_key::text IN (SELECT jsonb_object_keys(p_prices))
  ORDER BY l.module_key FOR UPDATE;
  SELECT jsonb_object_agg(e.key, coalesce(l.unit_paisa, 0)), jsonb_object_agg(e.key, e.value::int)
  INTO v_from, v_to
  FROM jsonb_each(p_prices) e
  LEFT JOIN public.platform_module_prices l ON l.module_key::text = e.key
  WHERE coalesce(l.unit_paisa, 0) <> e.value::int;
  IF v_to IS NULL THEN RETURN; END IF;
  INSERT INTO public.platform_module_prices AS l (module_key, unit_paisa, updated_at,
                                                  updated_by_id)
  SELECT e.key::public.module_key, e.value::int, now(), v_admin FROM jsonb_each(v_to) e
  ON CONFLICT (module_key) DO UPDATE
    SET unit_paisa = excluded.unit_paisa, updated_at = now(), updated_by_id = v_admin;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, entity, details, ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'SETTINGS_MODULE_PRICES', 'platform_module_prices',
          jsonb_build_object('from', v_from, 'to', v_to), p_ip);
END $$;

-- The list's monthly minimum (SS-2b.2), ৳0 to ৳10,00,000. Audited, as the SMS rate is.
CREATE FUNCTION platform_set_monthly_minimum(p_paisa int, p_ip text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_old int;
BEGIN
  IF p_paisa IS NULL OR p_paisa < 0 OR p_paisa > 100000000 THEN
    RAISE EXCEPTION 'PLATFORM_BAD_PRICES';
  END IF;
  SELECT monthly_minimum_paisa INTO v_old FROM public.platform_settings WHERE id = 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_SETTINGS_MISSING'; END IF;
  UPDATE public.platform_settings
  SET monthly_minimum_paisa = p_paisa, updated_at = now(), updated_by_id = v_admin
  WHERE id = 1;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, entity, entity_id, details,
                                          ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'SETTINGS_MONTHLY_MINIMUM', 'platform_settings',
          '1', jsonb_build_object('from', v_old, 'to', p_paisa), p_ip);
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'platform_set_plan(uuid, text, text, jsonb, integer, integer, text, integer, integer, date, date, text)',
    'platform_register_institute(uuid, text, text, jsonb, integer, integer, text, integer, integer, date, integer, integer, jsonb, text)',
    'platform_set_module_prices(jsonb, text)',
    'platform_set_monthly_minimum(integer, text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO jantrik_platform_app', f);
    EXECUTE format('ALTER FUNCTION %s OWNER TO jantrik_platform', f);
  END LOOP;
END $$;

-- ─────────────────────────── Which module needs which ───────────────────────────
-- A module that does nothing without another (SS-2a.5, SS-2a.6): the same pairs as MODULE_NEEDS in
-- @jantrik/shared (platform-billing.test.ts pins that the two agree). On while the one it needs is
-- off, it is not billed (the owner, 28 Dec 2026, SS-2b.10). Invoker rights, no table read; only
-- jantrik_platform (the generator's owner) and the owner may run it.
CREATE FUNCTION module_needs()
RETURNS TABLE (module_key public.module_key, needs public.module_key)
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog, public, pg_temp
AS $$
  VALUES ('ONLINE_PAYMENTS'::public.module_key, 'FEES'::public.module_key),
         ('ADMISSION_CRM'::public.module_key, 'ADMISSION'::public.module_key)
$$;
REVOKE ALL ON FUNCTION module_needs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION module_needs() TO jantrik_platform;

-- ─────────────────────────── Replaced in place by their owner ───────────────────────────
-- (grants and settings are kept)
SET ROLE jantrik_platform;

-- The settings: the SMS rate, the list's monthly minimum, who changed the row last and when, and
-- the list price of every module in module_key's order (CORE first; a missing row: 0, never
-- changed). A price no admin has changed has no time either (the migration's own is not one).
CREATE OR REPLACE FUNCTION platform_get_settings() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT jsonb_build_object(
    'smsCostPerSegmentPaisa', s.sms_cost_per_segment_paisa,
    'monthlyMinimumPaisa', s.monthly_minimum_paisa,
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

-- One institute: metadata, modules, plan and limits, billing, owners, counts. Raises
-- PLATFORM_NOT_FOUND. (Part 3: billing start, open and overdue invoices; part 4: SMS cost;
-- self-serve 2b: the price of every module and the minimum, in place of the four columns.)
CREATE OR REPLACE FUNCTION platform_get_institute(p_tenant_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v jsonb;
  v_admin uuid := public.app_current_platform_admin_id();
BEGIN
  SELECT jsonb_build_object(
    'id', t.id, 'name', t.name, 'slug', t.slug, 'status', t.status,
    'suspendedFrom', t.suspended_from, 'suspendedAt', t.suspended_at,
    'timezone', t.timezone, 'defaultLocale', t.default_locale, 'createdAt', t.created_at,
    'type', jsonb_build_object('key', it.key, 'nameBn', it.name_bn, 'nameEn', it.name_en),
    'modules', (SELECT coalesce(jsonb_agg(jsonb_build_object('key', m.module_key,
                                                           'enabled', m.enabled,
                                                           'enabledAt', m.enabled_at)
                                          ORDER BY m.module_key), '[]'::jsonb)
                FROM public.tenant_modules m WHERE m.tenant_id = t.id),
    'subscription', (SELECT jsonb_build_object(
                       'planName', s.plan_name, 'pricing', s.pricing,
                       'modulePrices', (SELECT jsonb_object_agg(k.key, coalesce(p.unit_paisa, 0))
                                        FROM unnest(enum_range(NULL::public.module_key)) AS k (key)
                                        LEFT JOIN public.tenant_module_prices p
                                          ON p.tenant_id = t.id AND p.module_key = k.key),
                       'minimumPaisa', s.minimum_paisa, 'flatPaisa', s.flat_paisa,
                       'cycle', s.cycle,
                       'yearlyDiscountPercent', s.yearly_discount_percent, 'dueDays', s.due_days,
                       'trialEndsOn', s.trial_ends_on, 'studentLimit', s.student_limit,
                       'smsDailyCap', s.sms_daily_cap,
                       'billingStartsOn', s.billing_starts_on)
                     FROM public.tenant_subscriptions s WHERE s.tenant_id = t.id),
    'owners', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                       'userId', m.user_id, 'name', sp.name, 'nameBn', sp.name_bn,
                       'phone', sp.phone, 'status', m.status, 'invitedAt', m.invited_at)
                     ORDER BY (m.status = 'ACTIVE') DESC, m.invited_at DESC NULLS LAST,
                              m.created_at), '[]'::jsonb)
               FROM public.memberships m
               LEFT JOIN public.staff_profiles sp
                 ON sp.tenant_id = m.tenant_id AND sp.user_id = m.user_id
               WHERE m.tenant_id = t.id AND m.role = 'OWNER'),
    'billing', (SELECT jsonb_build_object(
                  'openCount', count(*),
                  'openPaisa', coalesce(sum(i.total_paisa - i.paid_paisa), 0),
                  'overdueCount', count(*) FILTER (WHERE i.due_on < (now() AT TIME ZONE t.timezone)::date),
                  'overduePaisa', coalesce(sum(i.total_paisa - i.paid_paisa)
                                    FILTER (WHERE i.due_on < (now() AT TIME ZONE t.timezone)::date), 0))
                FROM public.platform_invoices i
                WHERE i.tenant_id = t.id AND i.status = 'ISSUED'),
    'counts', jsonb_build_object(
      'activeStudents', (SELECT count(*) FROM public.students st
                         WHERE st.tenant_id = t.id AND st.status = 'ACTIVE'
                           AND st.deleted_at IS NULL),
      'activeStaff', (SELECT count(DISTINCT m.user_id) FROM public.memberships m
                      WHERE m.tenant_id = t.id AND m.status = 'ACTIVE'
                        AND m.role NOT IN ('GUARDIAN', 'STUDENT')),
      'smsThisMonth', (SELECT count(*) FROM public.sms_logs l
                       WHERE l.tenant_id = t.id AND l.status IN ('QUEUED', 'SENT')
                         AND l.local_date >= date_trunc('month', now() AT TIME ZONE t.timezone)::date),
      'smsSegmentsThisMonth', (SELECT coalesce(sum(l.segments), 0) FROM public.sms_logs l
                               WHERE l.tenant_id = t.id AND l.status IN ('QUEUED', 'SENT')
                                 AND l.local_date >= date_trunc('month', now() AT TIME ZONE t.timezone)::date),
      'smsCostThisMonth', (SELECT coalesce(sum(l.cost_paisa), 0) FROM public.sms_logs l
                           WHERE l.tenant_id = t.id AND l.status = 'SENT'
                             AND l.local_date >= date_trunc('month', now() AT TIME ZONE t.timezone)::date),
      'importsThisMonth', (SELECT count(*) FROM public.student_imports i
                           WHERE i.tenant_id = t.id
                             AND i.created_at >= date_trunc('month', now() AT TIME ZONE t.timezone)
                                                   AT TIME ZONE t.timezone),
      'importsTotal', (SELECT count(*) FROM public.student_imports i WHERE i.tenant_id = t.id),
      'lastActivityAt', greatest(
        (SELECT max(a.created_at) FROM public.audit_logs a WHERE a.tenant_id = t.id),
        (SELECT max(s.updated_at) FROM public.attendance_sessions s WHERE s.tenant_id = t.id),
        (SELECT max(l.created_at) FROM public.sms_logs l WHERE l.tenant_id = t.id),
        (SELECT max(i.created_at) FROM public.student_imports i WHERE i.tenant_id = t.id))))
  INTO v
  FROM public.tenants t
  JOIN public.institute_types it ON it.id = t.institute_type_id
  WHERE t.id = p_tenant_id AND v_admin IS NOT NULL;
  IF v IS NULL THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  RETURN v;
END $$;

-- One invoice with its lines (a MODULE line with its module) and payments. Raises
-- PLATFORM_NOT_FOUND.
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
                'unitPaisa', l.unit_paisa, 'months', l.months, 'amountPaisa', l.amount_paisa)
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

-- Invoices for one month (`p_month`: any day of it, at most next month) for every institute that
-- is ACTIVE, has a plan, started billing by then, and has no live invoice overlapping the new
-- invoice's whole range (a month, or 12 on a yearly plan): those months are invoiced already.
-- A yearly invoice can start in any month that is not covered, so a skipped month (no students
-- yet, suspended) only moves the year, and a change of cycle never bills a month twice.
-- Idempotent. Only institutes that may be invoiced are locked, and re-read under the lock.
-- Per student (self-serve 2b): one MODULE line per enabled module (CORE always) whose price is
-- above 0, in module_key's order, but none for a module whose required module is off
-- (`module_needs()`, SS-2b.10); below the institute's monthly minimum, a MINIMUM line adds the
-- difference (each month of a year, before the discount). Flat: the flat price, no minimum.
CREATE OR REPLACE FUNCTION platform_generate_invoices(p_month date, p_issued_on date, p_ip text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_period date := date_trunc('month', p_month)::date;
  r record;
  c record;
  v_months int;
  v_end date;
  v_active bigint;
  v_lines jsonb;
  v_month_paisa bigint;
  v_subtotal bigint;
  v_discount bigint;
  v_total bigint;
  v_issued date;
  v_invoice uuid;
  v_reason text;
  v_created int := 0;
  v_skipped jsonb := '{}'::jsonb;
BEGIN
  IF p_month IS NULL
     OR v_period > (date_trunc('month', now() AT TIME ZONE 'Asia/Dhaka') + interval '1 month')::date THEN
    RAISE EXCEPTION 'PLATFORM_BAD_MONTH';
  END IF;
  IF p_issued_on IS NOT NULL
     AND (p_issued_on > (now() AT TIME ZONE 'Asia/Dhaka')::date
          OR p_issued_on < (now() AT TIME ZONE 'Asia/Dhaka')::date - 400) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_DATE';
  END IF;
  FOR r IN
    SELECT t.id, t.status, t.timezone, s.plan_name, s.pricing, s.minimum_paisa, s.flat_paisa,
           s.cycle, s.yearly_discount_percent, s.due_days, s.billing_starts_on
    FROM public.tenants t
    LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
    ORDER BY t.created_at, t.id
  LOOP
    -- A quick look first (no lock): trial, suspended or without a plan is skipped at once.
    v_reason := CASE
      WHEN r.status = 'TRIAL' THEN 'trial'
      WHEN r.status <> 'ACTIVE' THEN 'suspended'
      WHEN r.plan_name IS NULL THEN 'noPlan'
    END;
    IF v_reason IS NULL THEN
      -- A candidate: lock it, then decide on its current state (a change committed meanwhile
      -- counts). The lock and the read are two statements: a plan save holds the institute's row
      -- without updating it, so a read in the locking statement would keep the snapshot taken
      -- before the wait and bill the old plan's pricing and minimum with the new module prices,
      -- which the next statements read (the review of 2c).
      PERFORM 1 FROM public.tenants t WHERE t.id = r.id FOR NO KEY UPDATE;
      SELECT t.id, t.status, t.timezone, s.plan_name, s.pricing, s.minimum_paisa, s.flat_paisa,
             s.cycle, s.yearly_discount_percent, s.due_days, s.billing_starts_on
      INTO c
      FROM public.tenants t
      LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
      WHERE t.id = r.id;
      v_months := CASE WHEN c.cycle = 'YEARLY' THEN 12 ELSE 1 END;
      v_end := (v_period + make_interval(months => v_months) - interval '1 day')::date;
      v_reason := CASE
        WHEN c.status = 'TRIAL' THEN 'trial'
        WHEN c.status <> 'ACTIVE' THEN 'suspended'
        WHEN c.plan_name IS NULL THEN 'noPlan'
        WHEN c.billing_starts_on IS NULL OR c.billing_starts_on > v_period THEN 'notStarted'
        WHEN EXISTS (SELECT 1 FROM public.platform_invoices i
                     WHERE i.tenant_id = c.id AND i.status <> 'VOID'
                       AND i.period_start <= v_end AND i.period_end >= v_period) THEN 'exists'
      END;
    END IF;
    IF v_reason IS NULL THEN
      SELECT count(*) INTO v_active FROM public.students st
      WHERE st.tenant_id = c.id AND st.status = 'ACTIVE' AND st.deleted_at IS NULL;
      IF c.pricing = 'FLAT' THEN
        v_lines := jsonb_build_array(
          jsonb_build_object('kind', 'FLAT', 'active', NULL, 'unit', c.flat_paisa, 'sort', 0));
      ELSE
        -- CORE always; the other modules while enabled. A price of 0 (or no row) is free: no line.
        -- A module whose required module is off does nothing and is not billed (the owner, 28 Dec
        -- 2026, SS-2b.10), so the minimum below is compared without it.
        -- In module_key's order (CORE first, then PLATFORM_MODULES'), sorted by the key's place.
        SELECT coalesce(jsonb_agg(jsonb_build_object(
                          'kind', 'MODULE', 'module', p.module_key, 'active', v_active,
                          'unit', p.unit_paisa,
                          'sort', array_position(enum_range(NULL::public.module_key), p.module_key) - 1)
                        ORDER BY p.module_key), '[]'::jsonb)
        INTO v_lines
        FROM public.tenant_module_prices p
        WHERE p.tenant_id = c.id AND p.unit_paisa > 0
          AND (p.module_key = 'CORE'
               OR EXISTS (SELECT 1 FROM public.tenant_modules tm
                          WHERE tm.tenant_id = c.id AND tm.module_key = p.module_key
                            AND tm.enabled))
          AND NOT EXISTS (SELECT 1 FROM public.module_needs() n
                          WHERE n.module_key = p.module_key
                            AND NOT EXISTS (SELECT 1 FROM public.tenant_modules tm
                                            WHERE tm.tenant_id = c.id AND tm.module_key = n.needs
                                              AND tm.enabled));
        -- Below the monthly minimum, a MINIMUM line adds the difference (for each month).
        SELECT coalesce(sum((l->>'unit')::bigint * (l->>'active')::bigint), 0)
        INTO v_month_paisa FROM jsonb_array_elements(v_lines) l;
        IF v_month_paisa < c.minimum_paisa THEN
          v_lines := v_lines || jsonb_build_array(jsonb_build_object(
            'kind', 'MINIMUM', 'active', NULL, 'unit', c.minimum_paisa - v_month_paisa,
            'sort', 900));
        END IF;
      END IF;
      SELECT coalesce(sum((l->>'unit')::bigint * coalesce((l->>'active')::bigint, 1) * v_months), 0)
      INTO v_subtotal FROM jsonb_array_elements(v_lines) l;
      v_discount := CASE WHEN v_months = 12
                         THEN round(v_subtotal * c.yearly_discount_percent / 100.0)::bigint
                         ELSE 0 END;
      v_total := v_subtotal - v_discount;
      IF v_total <= 0 THEN
        v_reason := 'free';
      ELSIF v_subtotal > 2147483647 THEN
        v_reason := 'tooLarge'; -- a mistyped price: skip it, the others still get theirs
      END IF;
    END IF;
    IF v_reason IS NOT NULL THEN
      v_skipped := jsonb_set(v_skipped, ARRAY[v_reason],
                             to_jsonb(coalesce((v_skipped->>v_reason)::int, 0) + 1));
      CONTINUE;
    END IF;

    v_issued := coalesce(p_issued_on, (now() AT TIME ZONE c.timezone)::date);
    v_invoice := NULL;
    INSERT INTO public.platform_invoices (id, tenant_id, period_start, period_end, cycle,
                                          issued_on, due_on, total_paisa)
    VALUES (gen_random_uuid(), c.id, v_period,
            v_end, c.cycle,
            v_issued, v_issued + c.due_days, v_total)
    ON CONFLICT (tenant_id, period_start) WHERE status <> 'VOID' DO NOTHING
    RETURNING id INTO v_invoice;
    IF v_invoice IS NULL THEN -- issued meanwhile by another admin
      v_skipped := jsonb_set(v_skipped, ARRAY['exists'],
                             to_jsonb(coalesce((v_skipped->>'exists')::int, 0) + 1));
      CONTINUE;
    END IF;
    INSERT INTO public.platform_invoice_lines (id, tenant_id, invoice_id, kind, module_key,
                                               active_students, unit_paisa, months, amount_paisa,
                                               sort_order)
    SELECT gen_random_uuid(), c.id, v_invoice, (l->>'kind')::public.invoice_line_kind,
           (l->>'module')::public.module_key,
           (l->>'active')::int, (l->>'unit')::int, v_months,
           ((l->>'unit')::bigint * coalesce((l->>'active')::bigint, 1) * v_months)::int,
           (l->>'sort')::int
    FROM jsonb_array_elements(v_lines) l;
    IF v_discount > 0 THEN
      INSERT INTO public.platform_invoice_lines (id, tenant_id, invoice_id, kind, active_students,
                                                 unit_paisa, months, amount_paisa, sort_order)
      VALUES (gen_random_uuid(), c.id, v_invoice, 'DISCOUNT', NULL, 0, 12, -v_discount, 901);
    END IF;
    INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                            entity_id, details, ip)
    VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'INVOICE_ISSUE', c.id, 'platform_invoice',
            v_invoice::text,
            jsonb_build_object('periodStart', v_period, 'totalPaisa', v_total,
                               'issuedOn', v_issued, 'activeStudents', v_active), p_ip);
    INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                   new_values)
    VALUES (gen_random_uuid(), c.id, NULL, 'platform_invoice', v_invoice, 'CREATE',
            jsonb_build_object('periodStart', v_period, 'totalPaisa', v_total,
                               'issuedOn', v_issued, 'via', 'platform',
                               'platformAdminId', v_admin));
    v_created := v_created + 1;
  END LOOP;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, entity, details, ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'INVOICES_GENERATE', 'platform_invoice',
          jsonb_build_object('month', v_period, 'issuedOn', p_issued_on, 'created', v_created,
                             'skipped', v_skipped), p_ip);
  RETURN jsonb_build_object('created', v_created, 'skipped', v_skipped);
END $$;

RESET ROLE;
