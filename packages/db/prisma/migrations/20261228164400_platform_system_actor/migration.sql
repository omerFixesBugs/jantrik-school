-- The system actor (self-serve step 3, docs/plans/self-serve-saas.md → "Shared as built: the
-- system actor (3)", SS-3.1 to SS-3.4; Tier C). The SYSTEM value itself is
-- 20261228164317_platform_actor_system (a new enum value cannot be used in the transaction that
-- adds it).
--   * platform_audit_logs_system_actor (SS-3.1): a SYSTEM row has no admin, no ip, and a cause
--     (`details.cause`, a fixed key such as MONTHLY_INVOICES).
--   * generate_invoices(...) (SS-3.2): the billing SQL, moved out of platform_generate_invoices
--     so the admin's button and the system run share it. An invoker helper (not a definer, so it
--     acts only with the rights of the definer function that calls it), search_path pinned,
--     EXECUTE for jantrik_platform only, owned like package_snapshot and module_needs(). Its name
--     does not start with platform_: it needs no session itself (its callers decide who acts).
--     It runs only under READ COMMITTED (review round 2).
--   * platform_generate_invoices(p_month, p_issued_on, p_ip): same signature, grants and session
--     check (replaced in place by its owner); it calls the helper as ADMIN.
--   * platform_system_generate_invoices() (SS-3.3): new. No parameters and no session: this month
--     in Asia/Dhaka, issued today, as SYSTEM with cause MONTHLY_INVOICES. A definer owned by
--     jantrik_platform, EXECUTE for jantrik_platform_app only, granted before OWNER TO
--     (docs/database.md → definer rules, docs/platform.md). A VOID invoice holds it off that
--     institute, for the periods the void covered, until an admin bills the institute again: a
--     live invoice issued by an admin (the button) after the void (skipped as `voided`, and
--     named in the run's audit row; SS-3.3, review round 2). Only the invoice's own ADMIN
--     INVOICE_ISSUE row counts, the one with its created_at: a later one written through
--     platform_audit does not (review round 3).
--
-- The billing is word for word 20261228135700's: the month and date checks, the locks, the skips,
-- idempotency, PER_STUDENT, FLAT and PACKAGE. Only the actor, the audit lines, a READ COMMITTED
-- check and one skip for SYSTEM alone (`voided`) change. To check, from
-- packages/db/prisma/migrations:
--   diff <(sed -n '/^CREATE OR REPLACE FUNCTION platform_generate_invoices/,/^END \$\$;/p' \
--          20261228135700_platform_packages/migration.sql) \
--        <(sed -n '/^CREATE FUNCTION generate_invoices/,/^END \$\$;/p' \
--          20261228164400_platform_system_actor/migration.sql)
-- shows only:
--   * the name, the three new parameters and no SECURITY DEFINER;
--   * v_admin from p_admin (it was the session's admin), v_cause and v_voided;
--   * at the top, the actor check and the isolation check (READ COMMITTED only, review round 2);
--   * the `voided` skip, a WHEN after `exists` that holds only when p_actor is SYSTEM, and the
--     IF after the skip count that lists those institutes (only for the reason `voided`, which
--     only SYSTEM gives);
--   * the three audit INSERTs: the actor, `|| v_cause`, the institute row's `via`, and in the
--     run's row `voidedTenants`, only when p_actor is SYSTEM.
-- So an admin's run at READ COMMITTED (the only level the API opens) bills, skips and audits
-- exactly as 135700's.

-- ─────────────────────────── A SYSTEM row (SS-3.1) ───────────────────────────
-- No admin, no ip, and a cause: a fixed key (capitals, digits and underscores). NULL never
-- passes: a missing cause is false, not unknown.
ALTER TABLE "platform_audit_logs"
  ADD CONSTRAINT platform_audit_logs_system_actor CHECK (
    actor <> 'SYSTEM'
    OR (admin_id IS NULL AND ip IS NULL
        AND coalesce((details ->> 'cause') ~ '^[A-Z][A-Z0-9_]{0,63}$', false)));

-- ─────────────────────────── The billing SQL (SS-3.2) ───────────────────────────
-- Invoices for one month (`p_month`: any day of it, at most next month) for every institute that
-- is ACTIVE, has a plan, started billing by then, and has no live invoice overlapping the new
-- invoice's whole range (a month, or 12 on a yearly plan): those months are invoiced already.
-- A yearly invoice can start in any month that is not covered, so a skipped month (no students
-- yet, suspended) only moves the year, and a change of cycle never bills a month twice.
-- Idempotent. Only institutes that may be invoiced are locked, and re-read under the lock.
-- For SYSTEM only (SS-3.3): an institute with a VOID invoice overlapping the new invoice's range
-- (as for `exists`), and no live one, is skipped as `voided`, until an admin bills it again: a
-- void no longer counts once a live invoice issued by an admin (the button) after its voided_at
-- exists. An invoice a system run issued never lifts it. So the admin who voided decides when
-- it is billed again, and one button run (any month) puts it back on the system run (review
-- round 2). The run's audit row names those institutes (`voidedTenants`). For ADMIN that skip
-- never applies, and its audit rows are as before.
-- Per student (self-serve 2b): one MODULE line per enabled module (CORE always) whose price is
-- above 0, in module_key's order, but none for a module whose required module is off
-- (`module_needs()`, SS-2b.10); below the institute's monthly minimum, a MINIMUM line adds the
-- difference (each month of a year, before the discount). Flat: the flat price, no minimum.
-- Package (self-serve 2c, SS-2c.6): one PACKAGE line, the price of the band the active students
-- fall in (the first whose upper count reaches them, else the open band; ৳0 is written too), plus
-- a MODULE line for each module on outside the package as per student (CORE is always included;
-- SS-2b.10 holds); no minimum. An institute on PACKAGE without a band is skipped (noPackage).
-- Who acts: `p_actor` ADMIN with the session's admin (`p_admin`) and the request's ip, no cause;
-- or SYSTEM with no admin and no ip, and `p_cause`, which the platform audit rows carry in
-- `details.cause`. The institute's own audit row says `via: platform` with the admin's id, or
-- `via: system` with none. Anything else is PLATFORM_BAD_ACTOR, before anything is read. A
-- transaction that is not READ COMMITTED is refused too (PLATFORM_READ_COMMITTED, review round 2).
-- Run only inside platform_generate_invoices and platform_system_generate_invoices.
CREATE FUNCTION generate_invoices(p_month date, p_issued_on date, p_ip text, p_admin uuid,
                                  p_actor public.platform_actor, p_cause text)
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
  v_end date;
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
BEGIN
  -- The actor fits (SS-3.2): ADMIN for an admin, with no cause; SYSTEM for no admin and no ip,
  -- with a cause. Checked before anything is read or written.
  IF NOT coalesce((p_actor = 'ADMIN' AND p_admin IS NOT NULL AND p_cause IS NULL)
                  OR (p_actor = 'SYSTEM' AND p_admin IS NULL AND p_ip IS NULL
                      AND p_cause IS NOT NULL), false) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_ACTOR';
  END IF;
  -- READ COMMITTED only (SS-3.2, review round 2): each institute is locked, then read, which sees
  -- a change committed meanwhile only at that level (MD-31; as 20261129140500's seat guards). The
  -- API's transactions are READ COMMITTED and check it first. Not mapped by platformDbError: a
  -- server fault, a logged 500, never a 4xx (and not 40001: a retry cannot fix it).
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: invoices are generated under READ COMMITTED only';
  END IF;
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
      -- which the next statements read (the review of 2c). For a package, the old package's names
      -- and modules with the new copy's bands.
      PERFORM 1 FROM public.tenants t WHERE t.id = r.id FOR NO KEY UPDATE;
      SELECT t.id, t.status, t.timezone, s.plan_name, s.pricing, s.minimum_paisa, s.flat_paisa,
             s.cycle, s.yearly_discount_percent, s.due_days, s.billing_starts_on,
             s.package_name_bn, s.package_name_en, s.package_modules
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
        -- SYSTEM only (SS-3.3): a VOID invoice over these months holds the institute until an
        -- admin bills it again: until a live invoice of it is created after the void by an
        -- admin's run (its INVOICE_ISSUE row, written with it, says ADMIN), never by a system
        -- run. That row is written in the invoice's own transaction, so it has the invoice's
        -- created_at (both now()), and names the institute, so the audit log's
        -- (target_tenant_id, created_at) index finds it. An ADMIN row with another created_at,
        -- such as one an admin's session writes through platform_audit naming a system-issued
        -- invoice, does not count (review round 3).
        WHEN p_actor = 'SYSTEM'
             AND EXISTS (SELECT 1 FROM public.platform_invoices i
                         WHERE i.tenant_id = c.id AND i.status = 'VOID'
                           AND i.period_start <= v_end AND i.period_end >= v_period
                           AND NOT EXISTS (
                             SELECT 1 FROM public.platform_invoices l
                             JOIN public.platform_audit_logs a
                               ON a.target_tenant_id = c.id AND a.created_at > i.voided_at
                              AND a.created_at = l.created_at
                              AND a.action = 'INVOICE_ISSUE' AND a.entity = 'platform_invoice'
                              AND a.entity_id = l.id::text AND a.actor = 'ADMIN'
                             WHERE l.tenant_id = c.id AND l.status <> 'VOID'
                               AND l.created_at > i.voided_at)) THEN 'voided'
      END;
    END IF;
    IF v_reason IS NULL THEN
      SELECT count(*) INTO v_active FROM public.students st
      WHERE st.tenant_id = c.id AND st.status = 'ACTIVE' AND st.deleted_at IS NULL;
      IF c.pricing = 'FLAT' THEN
        v_lines := jsonb_build_array(
          jsonb_build_object('kind', 'FLAT', 'active', NULL, 'unit', c.flat_paisa, 'sort', 0));
      ELSIF c.pricing = 'PACKAGE' THEN
        -- The band of the active students counted now (as the MODULE lines'): the first whose
        -- upper count reaches them, else the open band (NULL, the last).
        SELECT b.up_to_students, b.price_paisa INTO v_band_to, v_band_price
        FROM public.tenant_package_bands b
        WHERE b.tenant_id = c.id AND (b.up_to_students IS NULL OR b.up_to_students >= v_active)
        ORDER BY b.up_to_students NULLS LAST
        LIMIT 1;
        IF NOT FOUND THEN
          v_reason := 'noPackage'; -- not possible through the plan's functions
          v_lines := '[]'::jsonb;
        ELSE
          -- Its lowest count: the band below's upper count + 1, or 0 for the first band.
          SELECT coalesce(max(b.up_to_students) + 1, 0) INTO v_band_from
          FROM public.tenant_package_bands b
          WHERE b.tenant_id = c.id AND b.up_to_students < coalesce(v_band_to, 2147483647);
          -- One PACKAGE line, the band's price a month (৳0 is written too: it names the plan).
          -- `active` stays NULL (the amount is the price, not per student); `students` is the
          -- count that picked the band. Sort 0: CORE, always included, is never a line beside it.
          v_lines := jsonb_build_array(jsonb_build_object(
            'kind', 'PACKAGE', 'active', NULL, 'students', v_active, 'unit', v_band_price,
            'sort', 0, 'nameBn', c.package_name_bn, 'nameEn', c.package_name_en,
            'from', v_band_from, 'to', v_band_to));
          -- The modules on outside the package, per student as in 2b (CORE never: it is always
          -- included). A module whose required module is off is not billed (SS-2b.10); a
          -- required module inside the package counts as on only if it is on in tenant_modules.
          SELECT v_lines || coalesce(jsonb_agg(jsonb_build_object(
                                       'kind', 'MODULE', 'module', p.module_key,
                                       'active', v_active, 'unit', p.unit_paisa,
                                       'sort', array_position(enum_range(NULL::public.module_key),
                                                              p.module_key) - 1)
                                     ORDER BY p.module_key), '[]'::jsonb)
          INTO v_lines
          FROM public.tenant_module_prices p
          WHERE p.tenant_id = c.id AND p.unit_paisa > 0 AND p.module_key <> 'CORE'
            AND p.module_key <> ALL (c.package_modules)
            AND EXISTS (SELECT 1 FROM public.tenant_modules tm
                        WHERE tm.tenant_id = c.id AND tm.module_key = p.module_key AND tm.enabled)
            AND NOT EXISTS (SELECT 1 FROM public.module_needs() n
                            WHERE n.module_key = p.module_key
                              AND NOT EXISTS (SELECT 1 FROM public.tenant_modules tm
                                              WHERE tm.tenant_id = c.id
                                                AND tm.module_key = n.needs AND tm.enabled));
        END IF;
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
    -- A PACKAGE line keeps the count that picked its band (`students`) and names its package and
    -- band; every other line as in 2b.
    INSERT INTO public.platform_invoice_lines (id, tenant_id, invoice_id, kind, module_key,
                                               active_students, unit_paisa, months, amount_paisa,
                                               sort_order, package_name_bn, package_name_en,
                                               band_from_students, band_to_students)
    SELECT gen_random_uuid(), c.id, v_invoice, (l->>'kind')::public.invoice_line_kind,
           (l->>'module')::public.module_key,
           coalesce((l->>'active')::int, (l->>'students')::int), (l->>'unit')::int, v_months,
           ((l->>'unit')::bigint * coalesce((l->>'active')::bigint, 1) * v_months)::int,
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
            jsonb_build_object('periodStart', v_period, 'totalPaisa', v_total,
                               'issuedOn', v_issued, 'activeStudents', v_active) || v_cause,
            p_ip);
    INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                   new_values)
    VALUES (gen_random_uuid(), c.id, NULL, 'platform_invoice', v_invoice, 'CREATE',
            jsonb_build_object('periodStart', v_period, 'totalPaisa', v_total,
                               'issuedOn', v_issued)
              || CASE WHEN p_actor = 'SYSTEM' THEN jsonb_build_object('via', 'system')
                      ELSE jsonb_build_object('via', 'platform', 'platformAdminId', v_admin) END);
    v_created := v_created + 1;
  END LOOP;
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

REVOKE ALL ON FUNCTION generate_invoices(date, date, text, uuid, platform_actor, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION generate_invoices(date, date, text, uuid, platform_actor, text)
  TO jantrik_platform;

-- ─────────────────────────── The system run (SS-3.3) ───────────────────────────
-- This month in Asia/Dhaka (as the button's month), issued today (no date given, as the button
-- without one: today in each institute's timezone), as SYSTEM with cause MONTHLY_INVOICES. It takes
-- nothing from the caller: no month, price, status or module list. Idempotent like the button (a
-- second run, or the button after it, creates nothing), and a VOID invoice holds an institute
-- off it until an admin's button bills that institute again (`voided`), so a retry or a
-- catch-up run is safe. No session: step 5's monthly job (4c) calls it through
-- PlatformSystemService.
CREATE FUNCTION platform_system_generate_invoices() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RETURN public.generate_invoices(date_trunc('month', now() AT TIME ZONE 'Asia/Dhaka')::date,
                                  NULL, NULL, NULL, 'SYSTEM', 'MONTHLY_INVOICES');
END $$;

REVOKE ALL ON FUNCTION platform_system_generate_invoices() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_system_generate_invoices() TO jantrik_platform_app;
ALTER FUNCTION platform_system_generate_invoices() OWNER TO jantrik_platform;

-- ─────────────────────────── The admin's button ───────────────────────────
-- Replaced in place by its owner: the signature, grants and settings are kept. The session check
-- is the same call as before (it raises without a live session); the billing is the helper's.
SET ROLE jantrik_platform;

CREATE OR REPLACE FUNCTION platform_generate_invoices(p_month date, p_issued_on date, p_ip text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
BEGIN
  RETURN public.generate_invoices(p_month, p_issued_on, p_ip, v_admin, 'ADMIN', NULL);
END $$;

RESET ROLE;
