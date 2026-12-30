-- A yearly plan's monthly top-up (self-serve step 5a-3, docs/plans/self-serve-saas.md → "Part 4
-- as built: a yearly plan's monthly top-up (5a-3)", SS-5a3.1 to SS-5a3.9; Tier C). After
-- 20261231125900_invoice_line_year_top_up. The owner's decision of 30 Dec 2026: "Yearly plans:
-- change it to a monthly top-up. When a month's daily average is above the count the yearly
-- invoice billed, the extra students for that month are added to the next invoice at the yearly
-- per-month rate (with the yearly discount). No credit when the count falls." And the owner's of
-- the same day: its own small invoice on the 1st when no other invoice goes out that day; the
-- year's last month on the next year's invoice; no ৳0 invoice; each month checked once. Every rule
-- is for self-serve institutes only (tenants.origin = SELF_SERVE).
--   * tenant_billing_year_months (SS-5a3.4): one row per self-serve institute and calendar month
--     of a year, written with the yearly invoice that billed it (or, for a year at ৳0, its first
--     month alone with no invoice and the reason: a ৳0 month, SS-5a3.6), at that invoice's
--     baseline: its setting, count and yearly discount. `decided_at` (with the month's own
--     average, `average_students`) marks the month's top-up decided, once; `topped_up_by` is the
--     invoice holding its line (NULL: none due). A tenant table: forced RLS, tenant_isolation;
--     jantrik_app reads its own (the export); jantrik_platform reads, inserts and updates the
--     baseline and the decision's columns (never the institute or the month), inside
--     generate_invoices and billing_top_up_invoice only; nobody deletes. One row per (institute,
--     month): unique.
--   * platform_invoices.top_up (SS-5a3.7): a top-up invoice, its lines the months' top-ups alone,
--     its period from the first month topped up to the last (cycle MONTHLY, no student rule:
--     CHECK). The live unique platform_invoices_tenant_period gains top_up, so a top-up invoice
--     may share its first day with the year's invoice, and has its own. It never makes a period
--     billed (`exists`), nor holds or lifts a void (SS-3.3).
--   * platform_invoice_lines.year_students: a YEAR_TOP_UP line's count its year billed (its
--     active_students is the month's own average); the line names its month (catch_up_from to
--     catch_up_to, whole) and the year's setting (catch_up_setting), one month (CHECK).
--   * billing_yearly_discount(own, percent): the yearly discount, round(own × percent ÷ 100) half
--     up, the yearly invoice's own SQL moved out (generate_invoices uses it), so a month at the
--     yearly rate is priced by it too: billing_year_month_price(setting, students, percent), the
--     setting's month for that count less its discount (SS-5a3.2).
--   * billing_year_top_ups(institute): the ended months (Asia/Dhaka) of its years (a live yearly
--     invoice's, or a ৳0 month) not decided yet (a decided month stays decided: a void waives its
--     line, SS-5a3.5), each with its own average daily count, as SS-5a2.5 (rounded up; a day
--     before any recorded day counts the year's count), and its line: the year's price of one
--     month at that average less at the year's count, never below 0; a month its setting cannot
--     price is left out (it waits undecided).
--   * billing_year_start(institute, start) (SS-5a3.6): a yearly plan's first year's 1st for the
--     daily sweep: its billing start, or the 1st after the ৳0 months that follow it.
--   * billing_top_up_invoice(institute, issued on, ip, admin, actor, cause) (SS-5a3.3): an invoice
--     holding the top-ups alone, for an institute the run issues no other invoice to (its period
--     billed already, its first invoice long past, or its year at ৳0); a ৳0 top-up makes none,
--     and its months are decided. Its actor and issue date checked as generate_invoices checks its own; it locks the
--     institute, then its years' invoices, and reads after the locks, as generate_invoices does;
--     audited INVOICE_ISSUE (topUp) both sides.
--   * generate_invoices (made again: CREATE OR REPLACE, same signature, owner and grants): word
--     for word 20261231120000's but the top-ups. To check, from packages/db/prisma/migrations:
--       diff <(sed -n '/^CREATE OR REPLACE FUNCTION generate_invoices(/,/^END \$\$;/p' \
--              20261231120000_billing_bkash_claims/migration.sql) \
--            <(sed -n '/^CREATE OR REPLACE FUNCTION generate_invoices(/,/^END \$\$;/p' \
--              20261231130000_billing_yearly_topup/migration.sql)
--     shows only: two declarations (v_top, v_top_up) and v_top's reset for each institute; a
--     first invoice's first day (`first_start`, both reads: a yearly plan's from a 1st past its
--     ৳0 months), used for `old`, for a yearly first invoice's period and for `exists`; a top-up
--     invoice left out of `exists` (both looks) and of the void's hold and its lift; a ৳0 month
--     counted in `exists` (both looks); a month topped up on a live invoice skipped as
--     `toppedUp`; the discount through billing_yearly_discount; the top-ups gathered beside the
--     catch-up (their years' invoices locked first) and added to its lines; a year at ৳0 by its
--     own lines less its discount (whatever top-ups or catch-up it gathers) recorded as its first
--     month, its gathered top-ups first decided (all at ৳0) or put on the top-up invoice; the
--     top-up invoice for an institute skipped as `exists` or `old`; the live unique's new column
--     in ON CONFLICT; a line's year_students; the months decided and the year's months written
--     after the invoice (a voided year's months given to it decided anew); and the audit row's
--     topUps (catchUpPaisa without them).
--   * platform_get_invoice (made again by its owner: same signature, grants and settings):
--     20261230120000's but `topUp` and, for a YEAR_TOP_UP line, `catchUp` and `yearStudents`.
--   * platform_list_invoices (dropped and made again: a new column; same arguments, settings,
--     owner and grants): 20261229120100's but `top_up`.
-- The new functions are invokers owned by the migration's role (as generate_invoices),
-- search_path pinned with pg_temp last, EXECUTE for jantrik_platform only; their callers pinned
-- in schema-safety.test.ts. No new role, no new queue, no network call.

-- AlterTable
ALTER TABLE "platform_invoice_lines" ADD COLUMN     "year_students" INTEGER;

-- AlterTable
ALTER TABLE "platform_invoices" ADD COLUMN     "top_up" BOOLEAN NOT NULL DEFAULT false;

-- One live invoice per institute and period, and one live top-up invoice per institute and first
-- day apart (SS-5a3.7).
DROP INDEX "platform_invoices_tenant_period";

CREATE UNIQUE INDEX "platform_invoices_tenant_period" ON "platform_invoices"("tenant_id", "top_up", "period_start") WHERE (status <> 'VOID');

-- CreateTable
CREATE TABLE "tenant_billing_year_months" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "month_start" DATE NOT NULL,
    "invoice_id" UUID,
    "free_reason" "free_period_reason",
    "setting" JSONB NOT NULL,
    "active_students" INTEGER NOT NULL,
    "discount_percent" INTEGER NOT NULL,
    "decided_at" TIMESTAMPTZ(3),
    "average_students" INTEGER,
    "topped_up_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_billing_year_months_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tenant_billing_year_months_tenant_id_month_start_key" ON "tenant_billing_year_months"("tenant_id", "month_start");

-- AddForeignKey
ALTER TABLE "tenant_billing_year_months" ADD CONSTRAINT "tenant_billing_year_months_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_billing_year_months" ADD CONSTRAINT "tenant_billing_year_months_tenant_id_invoice_id_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "platform_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_billing_year_months" ADD CONSTRAINT "tenant_billing_year_months_tenant_id_topped_up_by_fkey" FOREIGN KEY ("tenant_id", "topped_up_by") REFERENCES "platform_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─────────────────────────── RLS, grants and CHECKs (SS-5a3.4) ───────────────────────────
ALTER TABLE tenant_billing_year_months ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_billing_year_months FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenant_billing_year_months
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
GRANT SELECT ON tenant_billing_year_months TO jantrik_app;
GRANT SELECT, INSERT ON tenant_billing_year_months TO jantrik_platform;
GRANT UPDATE (invoice_id, free_reason, setting, active_students, discount_percent, decided_at,
              average_students, topped_up_by, updated_at)
  ON tenant_billing_year_months TO jantrik_platform;
CREATE POLICY platform_read ON tenant_billing_year_months FOR SELECT TO jantrik_platform
  USING (true);
CREATE POLICY platform_insert ON tenant_billing_year_months FOR INSERT TO jantrik_platform
  WITH CHECK (true);
CREATE POLICY platform_update ON tenant_billing_year_months FOR UPDATE TO jantrik_platform
  USING (true) WITH CHECK (true);
ALTER TABLE tenant_billing_year_months
  ADD CONSTRAINT tenant_billing_year_months_month
    CHECK (month_start = date_trunc('month', month_start)::date),
  ADD CONSTRAINT tenant_billing_year_months_setting
    CHECK (jsonb_typeof(setting) = 'object'
           AND setting ->> 'pricing' IN ('PER_STUDENT', 'PACKAGE', 'FLAT')),
  ADD CONSTRAINT tenant_billing_year_months_students
    CHECK (active_students >= 0 AND (average_students IS NULL OR average_students >= 0)),
  ADD CONSTRAINT tenant_billing_year_months_discount CHECK (discount_percent BETWEEN 0 AND 100),
  -- Billed by a yearly invoice, or at ৳0 for a reason: never both, never neither (as the ledger).
  ADD CONSTRAINT tenant_billing_year_months_billed
    CHECK ((invoice_id IS NULL) = (free_reason IS NOT NULL)),
  ADD CONSTRAINT tenant_billing_year_months_no_students
    CHECK (free_reason IS DISTINCT FROM 'NO_STUDENTS' OR active_students = 0),
  -- Decided with its average; its line only once decided.
  ADD CONSTRAINT tenant_billing_year_months_decided
    CHECK ((decided_at IS NULL) = (average_students IS NULL)
           AND (topped_up_by IS NULL OR decided_at IS NOT NULL)),
  -- A month's top-up is billed on a later invoice, never on its year's own.
  ADD CONSTRAINT tenant_billing_year_months_topped_up CHECK (topped_up_by <> invoice_id);

-- A top-up invoice: whole months, one month on each line (MONTHLY), no own count (SS-5a3.7).
ALTER TABLE platform_invoices
  ADD CONSTRAINT platform_invoices_top_up
    CHECK (NOT top_up
           OR (cycle = 'MONTHLY' AND students_rule IS NULL
               AND period_start = date_trunc('month', period_start)::date
               AND period_end = (date_trunc('month', period_end) + interval '1 month - 1 day')::date));

-- A catch-up line (CATCH_UP, CATCH_UP_STUDENTS) and since 5a-3 a yearly month's top-up
-- (YEAR_TOP_UP) name their days, in one month, and their setting; no other line does. As
-- 20261230120000's, with the third kind. A top-up's line is its whole month, one month, and
-- carries the count its year billed (year_students); no other line does.
ALTER TABLE platform_invoice_lines
  DROP CONSTRAINT platform_invoice_lines_catch_up,
  ADD CONSTRAINT platform_invoice_lines_catch_up
    CHECK ((kind IN ('CATCH_UP', 'CATCH_UP_STUDENTS', 'YEAR_TOP_UP')) = (catch_up_from IS NOT NULL)
       AND (kind IN ('CATCH_UP', 'CATCH_UP_STUDENTS', 'YEAR_TOP_UP')) = (catch_up_to IS NOT NULL)
       AND (kind IN ('CATCH_UP', 'CATCH_UP_STUDENTS', 'YEAR_TOP_UP'))
           = (catch_up_setting IS NOT NULL)
       AND (catch_up_from IS NULL
            OR (catch_up_to >= catch_up_from
                AND date_trunc('month', catch_up_from) = date_trunc('month', catch_up_to)))),
  ADD CONSTRAINT platform_invoice_lines_year_top_up
    CHECK ((kind = 'YEAR_TOP_UP') = (year_students IS NOT NULL)
       AND (kind <> 'YEAR_TOP_UP'
            OR (year_students >= 0 AND months = 1
                AND catch_up_from = date_trunc('month', catch_up_from)::date
                AND catch_up_to = (date_trunc('month', catch_up_from)
                                   + interval '1 month - 1 day')::date)));

-- ─────────────────────────── The price (SS-5a3.2) ───────────────────────────
-- The yearly discount on `p_own` paisa: `p_percent` of it, rounded to the paisa half up (round()
-- of a positive numeric). The yearly invoice's own SQL (generate_invoices, on its 12 months), and a
-- top-up's month's (billing_year_month_price): one formula.
CREATE FUNCTION billing_yearly_discount(p_own bigint, p_percent integer) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT round(p_own * p_percent / 100.0)::bigint
$$;

REVOKE ALL ON FUNCTION billing_yearly_discount(bigint, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_yearly_discount(bigint, integer) TO jantrik_platform;

-- One month of a year at `p_active` students: the setting's month for that count
-- (billing_setting_month, as the yearly invoice's lines price each of its months) less the yearly
-- discount on it. NULL: no band for the count (not possible through the plan's functions).
CREATE FUNCTION billing_year_month_price(p_setting jsonb, p_active bigint, p_percent integer)
RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT m.month - public.billing_yearly_discount(m.month, p_percent)
  FROM (SELECT public.billing_setting_month(p_setting, p_active) AS month) m
$$;

REVOKE ALL ON FUNCTION billing_year_month_price(jsonb, bigint, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_year_month_price(jsonb, bigint, integer) TO jantrik_platform;

-- ─────────────────────────── The top-ups (SS-5a3.1, SS-5a3.4, SS-5a3.5) ───────────────────────────
-- The months of an institute's years to top up now, oldest first: each over (its last day before
-- today, Asia/Dhaka), of a live yearly invoice or a ৳0 month (SS-5a3.6; a voided year's months get
-- none while it is void), and not decided yet. A month decided stays decided: a line on a voided
-- invoice is not billed again (the void waives it, as a catch-up line's: SS-5a3.5); only a year
-- billed again over the month decides it anew (generate_invoices clears its mark). Each as an
-- invoice line: YEAR_TOP_UP, the month's own average daily count (`students`: each day's count, a
-- day before any recorded day at the year's count, rounded up, as billing_catch_up's true-up), the
-- year's count (`yearStudents`), the month and the year's setting, and `unit` = `amount`: the
-- year's price of the month at the average less at its count, never below 0 (no credit). A month
-- its setting cannot price at either count (a package with no band for it: not possible through
-- the plan's functions) is left out, so it waits undecided until it can be priced (the review of
-- #219, round 1: fail closed). `row` names the month's row. Read under the caller's locks (the
-- institute, then its years' invoices).
CREATE FUNCTION billing_year_top_ups(p_tenant uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'row', y.id, 'kind', 'YEAR_TOP_UP', 'students', a.students,
           'yearStudents', y.active_students, 'unit', greatest(p.above - p.billed, 0),
           'amount', greatest(p.above - p.billed, 0),
           'catchUpFrom', y.month_start, 'catchUpTo', e.month_end, 'catchUpSetting', y.setting)
         ORDER BY y.month_start), '[]'::jsonb)
  FROM public.tenant_billing_year_months y
  CROSS JOIN LATERAL (SELECT (y.month_start + interval '1 month - 1 day')::date AS month_end) e
  CROSS JOIN LATERAL (
    SELECT ceil(sum(coalesce(d.students, y.active_students))::numeric / count(*))::int AS students
    FROM public.billing_student_days(p_tenant, y.month_start, e.month_end) d) a
  CROSS JOIN LATERAL (
    SELECT public.billing_year_month_price(y.setting, a.students, y.discount_percent) AS above,
           public.billing_year_month_price(y.setting, y.active_students, y.discount_percent)
             AS billed) p
  WHERE y.tenant_id = p_tenant
    AND e.month_end < (now() AT TIME ZONE 'Asia/Dhaka')::date
    AND (y.invoice_id IS NULL
         OR EXISTS (SELECT 1 FROM public.platform_invoices i
                    WHERE i.tenant_id = y.tenant_id AND i.id = y.invoice_id
                      AND i.status <> 'VOID'))
    AND y.decided_at IS NULL
    AND p.above IS NOT NULL AND p.billed IS NOT NULL
$$;

REVOKE ALL ON FUNCTION billing_year_top_ups(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_year_top_ups(uuid) TO jantrik_platform;

-- The 1st a self-serve yearly plan's first year is billed from (SS-5a3.6), for the first invoices'
-- run (the daily sweep): its billing start (a 1st), or past the ৳0 months that follow it one after
-- another, the 1st after the last. A year at ৳0 records its first month alone, and the year is tried
-- again from the next 1st, at that day's price and count: by the month's run and the button
-- (their month), and by the sweep from here. Read under the caller's lock (the institute).
CREATE FUNCTION billing_year_start(p_tenant uuid, p_start date) RETURNS date
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  WITH RECURSIVE f (m) AS (
    SELECT p_start
    UNION ALL
    SELECT (f.m + interval '1 month')::date FROM f
    WHERE EXISTS (SELECT 1 FROM public.tenant_billing_year_months y
                  WHERE y.tenant_id = p_tenant AND y.free_reason IS NOT NULL
                    AND y.month_start = f.m))
  SELECT max(f.m) FROM f
$$;

REVOKE ALL ON FUNCTION billing_year_start(uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_year_start(uuid, date) TO jantrik_platform;

-- A top-up invoice (SS-5a3.3): for an institute a run issues no other invoice to, its months'
-- top-ups alone (generate_invoices calls it for one skipped as `exists` or `old`, and for a year
-- at ৳0 with a top-up above ৳0, SS-5a3.6). Its actor and issue date checked first, as
-- generate_invoices checks its own (the review of #219, round 1): ADMIN with an admin and no
-- cause, SYSTEM with neither an admin nor an ip and with a cause, else
-- PLATFORM_BAD_ACTOR; an issue date after today or more than 400 days before it (Asia/Dhaka),
-- PLATFORM_BAD_DATE. The institute locked, then read: a self-serve ACTIVE institute with a plan,
-- else nothing; its years' invoices locked, then the top-ups read (billing_year_top_ups). At ৳0 in
-- all, no invoice (SS-5a.5): its months decided, none due. A total or line beyond an int
-- (`tooLarge`, a mistyped price): nothing, its months wait. Else one invoice, `top_up`, from the
-- first month with a line to the last one's last day, cycle MONTHLY, issued `p_issued_on` or the
-- institute's today, due after the plan's days to pay; a line each month above ৳0 (one month, the
-- month's average and the year's count); every month read decided, `topped_up_by` this invoice
-- for a line. Audited INVOICE_ISSUE both sides, as generate_invoices: the actor, cause and admin
-- it was given. Returns the invoice, or NULL.
CREATE FUNCTION billing_top_up_invoice(p_tenant uuid, p_issued_on date, p_ip text, p_admin uuid,
                                       p_actor public.platform_actor, p_cause text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c record;
  v_cause jsonb := jsonb_strip_nulls(jsonb_build_object('cause', p_cause));
  v_top jsonb;
  v_lines jsonb;
  v_total bigint;
  v_start date;
  v_end date;
  v_issued date;
  v_invoice uuid;
BEGIN
  IF NOT coalesce((p_actor = 'ADMIN' AND p_admin IS NOT NULL AND p_cause IS NULL)
                  OR (p_actor = 'SYSTEM' AND p_admin IS NULL AND p_ip IS NULL
                      AND p_cause IS NOT NULL), false) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_ACTOR';
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: invoices are generated under READ COMMITTED only';
  END IF;
  IF p_issued_on IS NOT NULL
     AND (p_issued_on > (now() AT TIME ZONE 'Asia/Dhaka')::date
          OR p_issued_on < (now() AT TIME ZONE 'Asia/Dhaka')::date - 400) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_DATE';
  END IF;
  PERFORM 1 FROM public.tenants t WHERE t.id = p_tenant FOR NO KEY UPDATE;
  SELECT t.id, t.status, t.origin, t.timezone, s.plan_name, s.due_days INTO c
  FROM public.tenants t
  LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
  WHERE t.id = p_tenant;
  IF NOT FOUND OR c.origin IS DISTINCT FROM 'SELF_SERVE' OR c.status <> 'ACTIVE'
     OR c.plan_name IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM 1 FROM public.platform_invoices i
  JOIN public.tenant_billing_year_months y ON y.tenant_id = i.tenant_id AND y.invoice_id = i.id
  WHERE y.tenant_id = p_tenant AND y.decided_at IS NULL
  ORDER BY i.period_start, i.id
  FOR UPDATE OF i;
  v_top := public.billing_year_top_ups(p_tenant);
  IF jsonb_array_length(v_top) = 0 THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(jsonb_agg(l.v || jsonb_build_object('sort', 1000 + l.n) ORDER BY l.n)
                    FILTER (WHERE (l.v ->> 'amount')::bigint > 0), '[]'::jsonb),
         coalesce(sum((l.v ->> 'amount')::bigint), 0),
         min((l.v ->> 'catchUpFrom')::date) FILTER (WHERE (l.v ->> 'amount')::bigint > 0),
         max((l.v ->> 'catchUpTo')::date) FILTER (WHERE (l.v ->> 'amount')::bigint > 0)
  INTO v_lines, v_total, v_start, v_end
  FROM jsonb_array_elements(v_top) WITH ORDINALITY AS l (v, n);
  IF v_total > 2147483647
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_lines) l
                WHERE (l ->> 'unit')::bigint > 2147483647) THEN
    RETURN NULL;
  END IF;
  IF v_total > 0 THEN
    v_issued := coalesce(p_issued_on, (now() AT TIME ZONE c.timezone)::date);
    INSERT INTO public.platform_invoices (id, tenant_id, period_start, period_end, cycle,
                                          issued_on, due_on, total_paisa, top_up)
    VALUES (gen_random_uuid(), p_tenant, v_start, v_end, 'MONTHLY', v_issued,
            v_issued + c.due_days, v_total, true)
    ON CONFLICT (tenant_id, top_up, period_start) WHERE status <> 'VOID' DO NOTHING
    RETURNING id INTO v_invoice;
    IF v_invoice IS NULL THEN -- not possible: a month's line is on one live invoice only
      RETURN NULL;
    END IF;
    INSERT INTO public.platform_invoice_lines (id, tenant_id, invoice_id, kind, active_students,
                                               unit_paisa, months, amount_paisa, sort_order,
                                               catch_up_from, catch_up_to, catch_up_setting,
                                               year_students)
    SELECT gen_random_uuid(), p_tenant, v_invoice, 'YEAR_TOP_UP', (l ->> 'students')::int,
           (l ->> 'unit')::int, 1, (l ->> 'amount')::int, (l ->> 'sort')::int,
           (l ->> 'catchUpFrom')::date, (l ->> 'catchUpTo')::date, l -> 'catchUpSetting',
           (l ->> 'yearStudents')::int
    FROM jsonb_array_elements(v_lines) l;
  END IF;
  -- Each month read is decided now: its line on this invoice, or none due (SS-5a3.4).
  UPDATE public.tenant_billing_year_months y
  SET decided_at = now(), average_students = (t.v ->> 'students')::int,
      topped_up_by = CASE WHEN (t.v ->> 'amount')::bigint > 0 THEN v_invoice END,
      updated_at = now()
  FROM jsonb_array_elements(v_top) AS t (v)
  WHERE y.tenant_id = p_tenant AND y.id = (t.v ->> 'row')::uuid;
  IF v_invoice IS NULL THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), p_admin, p_actor, 'INVOICE_ISSUE', p_tenant, 'platform_invoice',
          v_invoice::text,
          jsonb_build_object('periodStart', v_start, 'periodEnd', v_end, 'totalPaisa', v_total,
                             'issuedOn', v_issued, 'topUp', true,
                             'topUps', (SELECT jsonb_agg(l -> 'catchUpFrom'
                                                         ORDER BY l ->> 'catchUpFrom')
                                        FROM jsonb_array_elements(v_lines) l)) || v_cause,
          p_ip);
  INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                 new_values)
  VALUES (gen_random_uuid(), p_tenant, NULL, 'platform_invoice', v_invoice, 'CREATE',
          jsonb_build_object('periodStart', v_start, 'periodEnd', v_end, 'totalPaisa', v_total,
                             'issuedOn', v_issued, 'topUp', true)
            || CASE WHEN p_actor = 'SYSTEM' THEN jsonb_build_object('via', 'system')
                    ELSE jsonb_build_object('via', 'platform', 'platformAdminId', p_admin) END);
  RETURN v_invoice;
END $$;

REVOKE ALL ON FUNCTION billing_top_up_invoice(uuid, date, text, uuid, platform_actor, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_top_up_invoice(uuid, date, text, uuid, platform_actor, text)
  TO jantrik_platform;

-- ─────────────────────────── The run (SS-5a3.3 to SS-5a3.7) ───────────────────────────
-- generate_invoices, word for word 20261231120000's but the top-ups (the header gives the diff).
CREATE OR REPLACE FUNCTION generate_invoices(p_month date, p_issued_on date, p_ip text, p_admin uuid,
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
  -- Which rule set v_active (the review of #217, round 1, N5): DAILY_AVERAGE or INVOICE_DAY for a
  -- self-serve institute (billing_advance_students), NULL for a platform-made one; kept with the
  -- invoice (students_rule).
  v_rule public.invoice_students_rule;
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
  -- The rule its first settlement's count came from (that invoice's students_rule; N5).
  v_row_rule public.invoice_students_rule;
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
  -- Self-serve step 5b (SS-5b.13): a lapsed trial's exit, and the deletion its first invoice
  -- holds.
  v_exit uuid;
  v_delete date;
  -- Self-serve step 5a-3 (SS-5a3.1): the ended months of the institute's years to top up now, with
  -- their lines (৳0 ones too: decided all the same), and a top-up invoice issued on its own.
  v_top jsonb;
  v_top_up uuid;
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
                                 AND s.subscribed_at >= e.created_at) AS lapsed,
           -- Self-serve step 5a-3 (SS-5a3.6; the review of #219, round 1, M2): a first invoice's
           -- first day, its billing start; a yearly plan's from a 1st, past its ৳0 months (a year
           -- at ৳0 is a ৳0 month, and the year is tried again from the next 1st).
           CASE WHEN p_first AND s.cycle = 'YEARLY'
                     AND s.billing_starts_on = date_trunc('month', s.billing_starts_on)::date
                THEN public.billing_year_start(t.id, s.billing_starts_on)
                ELSE s.billing_starts_on END AS first_start
    FROM public.tenants t
    LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
    WHERE p_tenant IS NULL OR t.id = p_tenant
    ORDER BY t.created_at, t.id
  LOOP
    v_top := '[]'::jsonb;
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
        WHEN r.first_start < (date_trunc('month', r.today) - interval '1 month')::date
          THEN 'old'
        WHEN r.lapsed AND r.status IN ('TRIAL', 'ARCHIVED') THEN NULL
        WHEN r.status = 'TRIAL' THEN 'trial'
        WHEN r.status <> 'ACTIVE' THEN 'suspended'
        -- Billed already (any live invoice over its days, or its month at ৳0): never locked
        -- again.
        WHEN EXISTS (SELECT 1 FROM public.platform_invoices i
                     WHERE i.tenant_id = r.id AND i.status <> 'VOID' AND NOT i.top_up
                       AND i.period_start <= CASE
                             WHEN r.cycle = 'YEARLY'
                                  AND r.billing_starts_on = date_trunc('month', r.billing_starts_on)::date
                               THEN (r.first_start + interval '12 months - 1 day')::date
                             ELSE (date_trunc('month', r.billing_starts_on)
                                   + interval '1 month - 1 day')::date END
                       AND i.period_end >= r.first_start)
             OR EXISTS (SELECT 1 FROM public.tenant_billing_periods b
                        WHERE b.tenant_id = r.id AND b.free_reason IS NOT NULL
                          AND b.period_end = (date_trunc('month', r.billing_starts_on)
                                              + interval '1 month - 1 day')::date)
             -- Self-serve step 5a-3 (SS-5a3.6): a yearly plan's months at ৳0 up to today's (its
             -- year at ৳0 this month; tried again from the next 1st).
             OR r.first_start > r.today
          THEN 'exists'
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
                                   AND s.subscribed_at >= e.created_at) AS lapsed,
             CASE WHEN p_first AND s.cycle = 'YEARLY'
                       AND s.billing_starts_on = date_trunc('month', s.billing_starts_on)::date
                  THEN public.billing_year_start(t.id, s.billing_starts_on)
                  ELSE s.billing_starts_on END AS first_start
      INTO c
      FROM public.tenants t
      LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
      WHERE t.id = r.id;
      IF p_first AND c.cycle = 'YEARLY'
         AND c.billing_starts_on = date_trunc('month', c.billing_starts_on)::date THEN
        -- A yearly plan from a 1st: its year at once, as the month's run bills it (no part month);
        -- since 5a-3 from the 1st after its ৳0 months (SS-5a3.6).
        v_months := 12;
        v_held := false;
        v_by_days := false;
        v_start := c.first_start;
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
          WHEN c.first_start < (date_trunc('month', c.today) - interval '1 month')::date
            THEN 'old'
          -- A yearly plan's months at ৳0 up to today's (SS-5a3.6): tried again from the next 1st.
          WHEN c.first_start > c.today THEN 'exists'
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
                     WHERE i.tenant_id = c.id AND i.status <> 'VOID' AND NOT i.top_up
                       AND i.period_start <= v_end AND i.period_end >= v_start)
             -- A ledger period over these days at ৳0 is billed too, and final (SS-5a.14; the
             -- security review of #215, scan 5); a year never covers a month the ledger holds.
             OR EXISTS (SELECT 1 FROM public.tenant_billing_periods b
                        WHERE b.tenant_id = c.id AND (b.free_reason IS NOT NULL OR v_months = 12)
                          AND b.period_start <= v_end AND b.period_end >= v_start)
             -- Self-serve step 5a-3 (SS-5a3.6): so is a ৳0 month (a year at ৳0), and final. A
             -- top-up invoice (SS-5a3.7, above) bills no period of its own.
             OR EXISTS (SELECT 1 FROM public.tenant_billing_year_months y
                        WHERE y.tenant_id = c.id AND y.free_reason IS NOT NULL
                          AND y.month_start <= v_end
                          AND (y.month_start + interval '1 month - 1 day')::date >= v_start)
          THEN 'exists'
        -- Self-serve step 5a-3 (SS-5a3.5; the review of #219, round 1, M1): a month over these
        -- days whose top-up line is on a live invoice (its year voided since) is never billed
        -- again, by a year or a month: the admin voids that invoice first.
        WHEN EXISTS (SELECT 1 FROM public.tenant_billing_year_months y
                     JOIN public.platform_invoices i
                       ON i.tenant_id = y.tenant_id AND i.id = y.topped_up_by
                     WHERE y.tenant_id = c.id AND i.status <> 'VOID'
                       AND y.month_start <= v_end
                       AND (y.month_start + interval '1 month - 1 day')::date >= v_start)
          THEN 'toppedUp'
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
                         WHERE i.tenant_id = c.id AND i.status = 'VOID' AND NOT i.top_up
                           AND i.period_start <= v_end AND i.period_end >= v_start
                           AND NOT EXISTS (
                             SELECT 1 FROM public.platform_invoices l
                             JOIN public.platform_audit_logs a
                               ON a.target_tenant_id = c.id AND a.created_at > i.voided_at
                              AND a.created_at = l.created_at
                              AND a.action = 'INVOICE_ISSUE' AND a.entity = 'platform_invoice'
                              AND a.entity_id = l.id::text AND a.actor = 'ADMIN'
                             WHERE l.tenant_id = c.id AND l.status <> 'VOID' AND NOT l.top_up
                               AND l.created_at > i.voided_at)) THEN 'voided'
      END);
    END IF;
    IF v_reason IS NULL THEN
      -- The students an invoice bills (self-serve step 5a-2, the owner's decision of 30 Dec
      -- 2026): a self-serve institute's average daily active count over the month before the
      -- invoice's first day, or its students active now if more (billing_advance_students:
      -- SS-5a2.4 and the security scan of 30 Dec 2026); a platform-made one's students active
      -- now, as before (SS-5a2.6). One count for both (billing_active_students), the job's too.
      IF c.origin = 'SELF_SERVE' THEN
        SELECT a.students, a.rule INTO v_active, v_rule
        FROM public.billing_advance_students(c.id, v_start) a;
      ELSE
        v_active := public.billing_active_students(c.id);
        v_rule := NULL;
      END IF;
      -- The month's row in the ledger, if it was settled before (SS-5a.14): a voided month billed
      -- again (`exists` leaves no other). Its baseline is set once (the security review of #215,
      -- scans 4 and 5): it is billed at the row's stored setting, count and days. Else the
      -- setting in force now and the students counted above. One exception, an owner-confirmed
      -- decision (SF4, SS-5a.7: "an owner's new choice issues it again"): a lapsed trial whose
      -- first invoice an admin voided chooses again (p_tenant), and that choice is what its first
      -- invoice bills: the row is settled anew, only while its catch-up was never billed, so
      -- nothing was ever priced against the old baseline (a lapsed trial gets no other invoice).
      v_row_start := NULL;
      v_row_setting := NULL;
      v_row_count := NULL;
      v_row_caught := NULL;
      v_row_rule := NULL;
      IF c.origin = 'SELF_SERVE' AND v_months = 1 THEN
        SELECT b.period_start, b.setting, b.active_students, b.caught_up_by,
               (SELECT i.students_rule FROM public.platform_invoices i
                WHERE i.tenant_id = b.tenant_id AND i.id = b.invoice_id)
        INTO v_row_start, v_row_setting, v_row_count, v_row_caught, v_row_rule
        FROM public.tenant_billing_periods b
        WHERE b.tenant_id = c.id AND b.period_start <= v_end AND b.period_end >= v_start;
      END IF;
      v_resettle := v_row_setting IS NOT NULL AND p_tenant IS NOT NULL AND v_row_caught IS NULL;
      IF v_row_setting IS NOT NULL AND NOT v_resettle THEN
        v_setting := v_row_setting;
        v_billed := v_row_count;
        v_rule := v_row_rule;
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
        -- The yearly discount (since self-serve step 5a-3 one helper, which prices a top-up's month
        -- too: SS-5a3.2).
        v_discount := CASE WHEN v_months = 12
                           THEN public.billing_yearly_discount(v_own, c.yearly_discount_percent)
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
          -- Self-serve step 5a-3 (SS-5a3.1, SS-5a3.3): the ended months of its years (a live
          -- yearly invoice's, or a ৳0 month) not decided yet, each at the yearly rate of one month;
          -- this invoice carries the lines above ৳0. Their years' invoices locked after the
          -- institute, as the periods' above (a void waits, or is seen).
          PERFORM 1 FROM public.platform_invoices i
          JOIN public.tenant_billing_year_months y
            ON y.tenant_id = i.tenant_id AND y.invoice_id = i.id
          WHERE y.tenant_id = c.id AND y.decided_at IS NULL
          ORDER BY i.period_start, i.id
          FOR UPDATE OF i;
          v_top := public.billing_year_top_ups(c.id);
          SELECT v_catch || coalesce(jsonb_agg(l.v || jsonb_build_object('sort', 1000 + l.n)
                                               ORDER BY l.n)
                                       FILTER (WHERE (l.v ->> 'amount')::bigint > 0),
                                     '[]'::jsonb)
          INTO v_catch FROM jsonb_array_elements(v_top) WITH ORDINALITY AS l (v, n);
        END IF;
        v_subtotal := v_own + (SELECT coalesce(sum((l->>'amount')::bigint), 0)
                               FROM jsonb_array_elements(v_catch) l);
        v_total := v_subtotal - v_discount;
        -- Self-serve step 5a-3 (SS-5a3.6; the review of #219, round 2, M-1): a year is at ৳0 by its
        -- own lines less its discount, whatever top-ups or catch-up it gathers: never billed for
        -- them alone, at ৳0 for twelve months. Its top-ups go on an invoice of their own (below);
        -- the catch-up waits for the next invoice written.
        IF v_total <= 0 OR (v_months = 12 AND v_own - v_discount <= 0) THEN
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
        -- Self-serve step 5a-3 (SS-5a3.3): the top-ups gathered, before a ৳0 month is recorded
        -- (below: it waits until it is over). All at ৳0: decided, none due. One above it (a year
        -- at ৳0 by its own lines, above; the review of #219, round 2, M-1): all on an invoice of
        -- their own (billing_top_up_invoice reads them again under its locks: the same months),
        -- counted as created.
        v_top_up := NULL;
        IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_top) AS t (v)
                   WHERE (t.v ->> 'amount')::bigint > 0) THEN
          v_top_up := public.billing_top_up_invoice(c.id, p_issued_on, p_ip, v_admin, p_actor,
                                                    p_cause);
        ELSE
          UPDATE public.tenant_billing_year_months y
          SET decided_at = now(), average_students = (t.v ->> 'students')::int,
              topped_up_by = NULL, updated_at = now()
          FROM jsonb_array_elements(v_top) AS t (v)
          WHERE y.tenant_id = c.id AND y.id = (t.v ->> 'row')::uuid;
        END IF;
        -- Self-serve step 5a-3 (SS-5a3.6; the review of #219, round 1, M2): a self-serve ACTIVE
        -- institute's year at ৳0 is a ৳0 month: its first month alone is recorded, with no
        -- invoice and the reason, at its setting and count: final, and topped up once it is over.
        -- The year is tried again from the next 1st, at that day's price and count. A month of a
        -- year voided before takes it, and is decided anew (its mark cleared; `toppedUp` above
        -- leaves none with a live line).
        IF c.origin = 'SELF_SERVE' AND c.status = 'ACTIVE' AND v_months = 12 THEN
          INSERT INTO public.tenant_billing_year_months AS y (id, tenant_id, month_start, setting,
                                                              active_students, discount_percent,
                                                              free_reason)
          VALUES (gen_random_uuid(), c.id, v_start, v_setting, v_billed,
                  c.yearly_discount_percent,
                  CASE WHEN v_billed = 0
                            AND coalesce(public.billing_setting_month(v_setting, 1), 0) > 0
                       THEN 'NO_STUDENTS' ELSE 'SETTING_FREE' END::public.free_period_reason)
          ON CONFLICT (tenant_id, month_start) DO UPDATE
            SET invoice_id = NULL, free_reason = excluded.free_reason, setting = excluded.setting,
                active_students = excluded.active_students,
                discount_percent = excluded.discount_percent, decided_at = NULL,
                average_students = NULL, topped_up_by = NULL, updated_at = now()
            WHERE y.invoice_id IS NOT NULL
              AND EXISTS (SELECT 1 FROM public.platform_invoices i
                          WHERE i.tenant_id = y.tenant_id AND i.id = y.invoice_id
                            AND i.status = 'VOID');
        END IF;
        IF v_top_up IS NOT NULL THEN
          v_created := v_created + 1;
          CONTINUE;
        END IF;
      END IF;
      -- Self-serve step 5a-3 (SS-5a3.3): an institute this run bills nothing for because its
      -- period is billed already (mid-year, its year's invoice covers it) or its first invoice is
      -- long past (the daily sweep) gets its ended yearly months' top-ups on an invoice of their
      -- own (billing_top_up_invoice locks the institute and checks it all again). A quick look
      -- first, with no lock. Counted as created.
      IF v_reason IN ('exists', 'old')
         AND EXISTS (SELECT 1 FROM public.tenant_billing_year_months y
                     WHERE y.tenant_id = r.id AND y.decided_at IS NULL
                       AND (y.month_start + interval '1 month - 1 day')::date
                           < (now() AT TIME ZONE 'Asia/Dhaka')::date) THEN
        v_top_up := public.billing_top_up_invoice(r.id, p_issued_on, p_ip, v_admin, p_actor,
                                                  p_cause);
        IF v_top_up IS NOT NULL THEN
          v_created := v_created + 1;
          CONTINUE;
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
                                          issued_on, due_on, total_paisa, students_rule)
    VALUES (gen_random_uuid(), c.id, v_start,
            v_end, CASE WHEN v_months = 12 THEN 'YEARLY' ELSE 'MONTHLY' END::public.billing_cycle,
            v_issued, v_issued + c.due_days, v_total, v_rule)
    ON CONFLICT (tenant_id, top_up, period_start) WHERE status <> 'VOID' DO NOTHING
    RETURNING id INTO v_invoice;
    IF v_invoice IS NULL THEN -- issued meanwhile by another admin
      v_skipped := jsonb_set(v_skipped, ARRAY['exists'],
                             to_jsonb(coalesce((v_skipped->>'exists')::int, 0) + 1));
      CONTINUE;
    END IF;
    -- Self-serve step 5b (SS-5b.13): a lapsed trial's first invoice holds its exit's deletion to
    -- no earlier than the invoice's due date + 30 days. Under the institute's lock, taken above;
    -- the exit locked, then read. A later date already is kept, and nothing is written.
    IF p_first AND c.lapsed THEN
      PERFORM 1 FROM public.tenant_exits e
      WHERE e.institute_id = c.id AND e.cancelled_at IS NULL AND e.kind = 'TRIAL_LAPSED'
        AND e.deleted_at IS NULL
      FOR UPDATE;
      SELECT e.id, e.delete_after INTO v_exit, v_delete
      FROM public.tenant_exits e
      WHERE e.institute_id = c.id AND e.cancelled_at IS NULL AND e.kind = 'TRIAL_LAPSED'
        AND e.deleted_at IS NULL;
      IF FOUND AND v_delete < v_issued + c.due_days + 30 THEN
        UPDATE public.tenant_exits
        SET delete_after = v_issued + c.due_days + 30, updated_at = now()
        WHERE id = v_exit;
        INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id,
                                                entity, entity_id, details, ip)
        VALUES (gen_random_uuid(), v_admin, p_actor, 'INSTITUTE_EXIT_DELETE_HELD', c.id,
                'tenant_exit', v_exit::text,
                jsonb_build_object('invoiceId', v_invoice, 'dueOn', v_issued + c.due_days,
                                   'from', v_delete, 'to', v_issued + c.due_days + 30) || v_cause,
                p_ip);
        INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                       old_values, new_values)
        VALUES (gen_random_uuid(), c.id, NULL, 'tenant_exit', v_exit, 'UPDATE',
                jsonb_build_object('deleteAfter', v_delete),
                jsonb_build_object('deleteAfter', v_issued + c.due_days + 30,
                                   'invoiceId', v_invoice)
                  || CASE WHEN p_actor = 'SYSTEM' THEN jsonb_build_object('via', 'system')
                          ELSE jsonb_build_object('via', 'platform', 'platformAdminId', v_admin)
                     END);
      END IF;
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
    -- The catch-up (SS-5a.14): one month each, the students both settings were priced at; and
    -- since 5a-2 the count's true-up (SS-5a2.9), each line of its own kind.
    -- And since 5a-3 a yearly month's top-up (SS-5a3.1), with the count its year billed.
    INSERT INTO public.platform_invoice_lines (id, tenant_id, invoice_id, kind, active_students,
                                               unit_paisa, months, amount_paisa, sort_order,
                                               catch_up_from, catch_up_to, catch_up_setting,
                                               year_students)
    SELECT gen_random_uuid(), c.id, v_invoice, (l->>'kind')::public.invoice_line_kind,
           (l->>'students')::int,
           (l->>'unit')::int, 1, (l->>'amount')::int, (l->>'sort')::int,
           (l->>'catchUpFrom')::date, (l->>'catchUpTo')::date, l->'catchUpSetting',
           (l->>'yearStudents')::int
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
    -- Self-serve step 5a-3 (SS-5a3.4): every yearly month gathered is decided now, its line on
    -- this invoice, or none due: never again (a void waives its line: SS-5a3.5). Under the
    -- institute's lock and its years' invoices' locks, taken above.
    UPDATE public.tenant_billing_year_months y
    SET decided_at = now(), average_students = (t.v ->> 'students')::int,
        topped_up_by = CASE WHEN (t.v ->> 'amount')::bigint > 0 THEN v_invoice END,
        updated_at = now()
    FROM jsonb_array_elements(v_top) AS t (v)
    WHERE y.tenant_id = c.id AND y.id = (t.v ->> 'row')::uuid;
    -- And a self-serve institute's year: its twelve months, at this invoice's baseline (its
    -- setting, count and discount), each topped up once it is over. A year voided before over them
    -- gives its months to this one, and they are decided anew against it (SS-5a3.5; the review of
    -- #219, round 1, M1): their marks cleared. None has a live line (`toppedUp` above), and none
    -- was gathered above (a voided year's months are not).
    IF c.origin = 'SELF_SERVE' AND v_months = 12 THEN
      INSERT INTO public.tenant_billing_year_months AS y (id, tenant_id, month_start, invoice_id,
                                                          setting, active_students,
                                                          discount_percent)
      SELECT gen_random_uuid(), c.id, (v_start + make_interval(months => k))::date, v_invoice,
             v_setting, v_billed, c.yearly_discount_percent
      FROM generate_series(0, 11) AS k
      ON CONFLICT (tenant_id, month_start) DO UPDATE
        SET invoice_id = excluded.invoice_id, free_reason = NULL, setting = excluded.setting,
            active_students = excluded.active_students,
            discount_percent = excluded.discount_percent, decided_at = NULL,
            average_students = NULL, topped_up_by = NULL, updated_at = now()
        WHERE y.invoice_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM public.platform_invoices i
                      WHERE i.tenant_id = y.tenant_id AND i.id = y.invoice_id
                        AND i.status = 'VOID');
    END IF;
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
                                              FROM jsonb_array_elements(v_catch) l
                                              WHERE l->>'kind' <> 'YEAR_TOP_UP'))
                      ELSE '{}'::jsonb END
              -- The yearly months it topped up (5a-3, SS-5a3.3): their first days, and what their
              -- lines came to.
              || CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_catch) l
                                   WHERE l->>'kind' = 'YEAR_TOP_UP')
                      THEN jsonb_build_object(
                             'topUps', (SELECT jsonb_agg(l->'catchUpFrom' ORDER BY l->>'catchUpFrom')
                                        FROM jsonb_array_elements(v_catch) l
                                        WHERE l->>'kind' = 'YEAR_TOP_UP'),
                             'topUpPaisa', (SELECT sum((l->>'amount')::bigint)
                                            FROM jsonb_array_elements(v_catch) l
                                            WHERE l->>'kind' = 'YEAR_TOP_UP'))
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

-- ─────────────────────────── The platform's invoice (SS-5a3.7) ───────────────────────────
-- platform_get_invoice: word for word 20261230120000's but `topUp` and a top-up line's `catchUp` and
-- `yearStudents`. Replaced in place by its owner: the signature, grants and settings are kept.
SET ROLE jantrik_platform;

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
    -- Self-serve step 5a-2 (SS-5a2.7; the review of #217, round 1, N5): which rule set the
    -- count its own lines bill, kept with the invoice: DAILY_AVERAGE, INVOICE_DAY, or NULL (a
    -- platform-made institute's, or one before 5a-2: the students counted at the run).
    'studentsRule', i.students_rule,
    -- Self-serve step 5a-3 (SS-5a3.7): a yearly plan's top-up invoice (its lines the months'
    -- top-ups alone).
    'topUp', i.top_up,
    'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                'kind', l.kind, 'module', l.module_key, 'activeStudents', l.active_students,
                'unitPaisa', l.unit_paisa, 'months', l.months, 'amountPaisa', l.amount_paisa,
                'package', CASE WHEN l.kind = 'PACKAGE' THEN jsonb_build_object(
                             'nameBn', l.package_name_bn, 'nameEn', l.package_name_en,
                             'fromStudents', l.band_from_students,
                             'toStudents', l.band_to_students) END,
                -- And a true-up's (5a-2, SS-5a2.9): its month's days and its paid setting; a
                -- yearly month's top-up's (5a-3, SS-5a3.1): its month and the year's setting.
                'catchUp', CASE WHEN l.kind IN ('CATCH_UP', 'CATCH_UP_STUDENTS', 'YEAR_TOP_UP')
                                THEN jsonb_build_object(
                             'from', l.catch_up_from, 'to', l.catch_up_to,
                             'pricing', l.catch_up_setting ->> 'pricing',
                             'packageNameBn', l.catch_up_setting -> 'package' ->> 'nameBn',
                             'packageNameEn', l.catch_up_setting -> 'package' ->> 'nameEn') END,
                -- A top-up's count its year billed (5a-3; activeStudents: the month's average).
                'yearStudents', l.year_students)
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

-- ─────────────────────────── The platform's invoice list (SS-5a3.7) ───────────────────────────
-- platform_list_invoices: word for word 20261229120100's but `top_up`, last (the review of #219,
-- round 1, SF2: the list labels a top-up invoice). A new column changes its rows' type, which
-- CREATE OR REPLACE cannot, so it is dropped and made again with the same arguments, settings,
-- owner and grants (20261023000000's: no PUBLIC, the platform's app login, owned by
-- jantrik_platform); no view or function depends on it. To check, from
-- packages/db/prisma/migrations:
--   diff <(sed -n '/^CREATE OR REPLACE FUNCTION platform_list_invoices(/,/^\$\$;/p' \
--          20261229120100_billing_subscribe/migration.sql) \
--        <(sed -n '/^CREATE FUNCTION platform_list_invoices(/,/^\$\$;/p' \
--          20261231130000_billing_yearly_topup/migration.sql)
DROP FUNCTION platform_list_invoices(uuid, text, boolean, date, integer, integer);

CREATE FUNCTION platform_list_invoices(p_tenant_id uuid, p_status text, p_overdue boolean,
                                       p_period date, p_offset int, p_limit int)
RETURNS TABLE (id uuid, tenant_id uuid, tenant_name text, tenant_slug text, period_start date,
               period_end date, cycle text, issued_on date, due_on date, status text,
               total_paisa int, paid_paisa int, overdue boolean, total bigint, top_up boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT i.id, i.tenant_id, t.name, t.slug, i.period_start, i.period_end, i.cycle::text,
         i.issued_on, i.due_on, i.status::text, i.total_paisa, i.paid_paisa,
         (i.status = 'ISSUED' AND i.due_on < (now() AT TIME ZONE t.timezone)::date),
         count(*) OVER (), i.top_up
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

REVOKE ALL ON FUNCTION platform_list_invoices(uuid, text, boolean, date, integer, integer)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_list_invoices(uuid, text, boolean, date, integer, integer)
  TO jantrik_platform_app;
ALTER FUNCTION platform_list_invoices(uuid, text, boolean, date, integer, integer)
  OWNER TO jantrik_platform;
