-- The in-advance invoice bills today's count (self-serve step 5a-4, docs/plans/self-serve-saas.md →
-- "Part 4 as built: today's count (5a-4)", SS-5a2.4, SS-5a4.1, SS-5a4.2; Tier C). After
-- 20270101095900_invoice_students_rule_period_average (its enum value) and
-- 20261231140000_billing_unpaid_grace.
-- The owner's decision of 31 Dec 2026: "SS-5a2.4: change it. The advance invoice bills today's
-- count. The end-of-month upward correction stays and closes the dodge."
--   * billing_advance_students(institute, start): made again in place (CREATE OR REPLACE: the
--     signature, its two OUT columns, the owner, the grants and the settings kept), its body only:
--     the students active now (billing_active_students), with the rule INVOICE_DAY, for every
--     in-advance invoice of a self-serve institute (the month's run, a first invoice, a year, and
--     the button's reissue of a month never settled). The window's average over the month before
--     the invoice's first day is dropped, and with it the larger of the two; `p_start` is kept for
--     the signature and is unused. A month billed again keeps its ledger baseline (its first
--     settlement's count and rule), as before: generate_invoices reads the row, not this.
--     Diff against 20261230120000's:
--       diff <(sed -n '/^CREATE FUNCTION billing_advance_students(/,/^\$\$;/p' \
--                20261230120000_billing_student_days/migration.sql) \
--            <(sed -n '/^CREATE OR REPLACE FUNCTION billing_advance_students(/,/^\$\$;/p' \
--                20270101100000_billing_advance_today_count/migration.sql)
--   * generate_invoices: made again in place (CREATE OR REPLACE: the signature, the owner, the
--     grants and the settings kept), 20261231140000's but three changes (the reviews of #221,
--     rounds 1 and 2; each a default, owner to confirm):
--       - SS-5a4.1 (S1, round 2's SF1): a self-serve month already over by the institute's today
--         when it is billed (the admin's button on a month never billed, or a first part month
--         from last month) bills its own average daily active students
--         (billing_average_students, the true-up's measure, so its true-up adds nothing; a ৳0
--         NO_STUDENTS month at 0, the minimum as always), with the rule PERIOD_AVERAGE. A year
--         with one or more months over when it is billed (late, by the button or the sweep) bills
--         the lower of today's count and the lowest own average among its ended months, with the
--         rule PERIOD_AVERAGE when that average is the lower (else INVOICE_DAY); each ended month
--         is then topped up to its own average, once (5a-3), so none is paid above it; a whole
--         year over is the lowest of its twelve. A year with every month to come, and a month not
--         over, bill today's count. The two branches are exclusive (a month never takes the
--         year's). A month billed again keeps its first count and rule (the ledger row wins); a
--         year billed again after a void (from the same 1st) keeps its first count and rule too,
--         read from its months (tenant_billing_year_months.active_students, set from the year's
--         invoice and never changed while it is live; the voided invoice's students_rule), with
--         the setting and discount in force now and its months decided anew (SS-5a3.5). Before,
--         such a period billed today's count: 50 students who joined in December raised a
--         never-billed November from 100 to 150 (a month, or a year's first month), a voided year
--         billed again repriced its ended months at today's count, and no true-up or top-up gave
--         it back.
--       - SS-5a4.2 (S2): a past period whose catch-up was carried by an invoice now VOID is
--         gathered again (its `caught_up_by` points at the new invoice), under the institute's
--         lock and the lock of that ISSUED carrying invoice (a void of it waits, then is seen).
--         Before, `caught_up_by` was set once and never cleared, so a void lost the catch-up (a
--         ৳0 NO_STUDENTS November's true-up carried by a voided December). A PAID or ISSUED
--         carrier keeps it; nothing else reads `caught_up_by`. A yearly month's voided top-up is
--         still waived (5a-3, SS-5a3.5: tenant_billing_year_months, not changed).
--       - The comment at the count's call (the window it named is gone).
--     Diff against 20261231140000's:
--       diff <(sed -n '/^CREATE OR REPLACE FUNCTION generate_invoices(/,/^END \$\$;/p' \
--                20261231140000_billing_unpaid_grace/migration.sql) \
--            <(sed -n '/^CREATE OR REPLACE FUNCTION generate_invoices(/,/^END \$\$;/p' \
--                20270101100000_billing_advance_today_count/migration.sql)
-- What closes the dodges the window closed, unchanged here: the count true-up (SS-5a2.9,
-- billing_catch_up): an ended month whose own average rose above its billed count adds the
-- difference at its paid setting to the next invoice, a ৳0 month too (NO_STUDENTS included: the
-- catch-up's ledger rows are those billed by a live invoice or at ৳0, invoice_id NULL), never a
-- credit; and a yearly month's top-up (SS-5a3.1, billing_year_top_ups), a ৳0 year's month too.
-- Not made again: billing_catch_up, billing_year_top_ups and billing_average_students (SS-5a2.3;
-- its caller is generate_invoices again, for a period billed after it ended).
-- The app login keeps EXECUTE on billing_advance_students: the previous release's GET /billing
-- runs it during the deploy; the new release's reads billing_active_students, the same count.
-- platform_invoices.students_rule: a new self-serve invoice is INVOICE_DAY, or PERIOD_AVERAGE for
-- a period billed after it ended; DAILY_AVERAGE stays on an invoice billed between 5a-2 and this
-- migration (none in production: no institute is self-serve before step 6) and on a month billed
-- again from it.
-- Deploy: `migrate` needs no API stop: the signatures and grants are kept, the previous release's
-- GET /billing reads the same function, and its invoice dialog shows a rule it does not know as
-- "students counted". No new role, no new queue.

-- The students an in-advance invoice of a self-serve institute bills (SS-5a2.4; the owner, 31 Dec
-- 2026): the students active now, today's count, with the rule INVOICE_DAY. A shrinking school
-- pays its count now; a month whose own average comes out above it is trued up on the next
-- invoice (billing_catch_up, SS-5a2.9; a year's month: billing_year_top_ups, SS-5a3.1), never
-- credited. `p_start` (the invoice's first day) is unused: kept so the signature, its caller
-- (generate_invoices) and its grants stay as they are.
CREATE OR REPLACE FUNCTION billing_advance_students(p_tenant uuid, p_start date,
                                         OUT students integer,
                                         OUT rule public.invoice_students_rule)
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT public.billing_active_students(p_tenant), 'INVOICE_DAY'::public.invoice_students_rule
$$;

-- The invoices (SS-5a.14, SS-5a2, SS-5a3, SS-5c; since 5a-4 SS-5a4.1 and SS-5a4.2, above).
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
  -- A year's lowest own average among its ended months (SS-5a4.1), and a voided year's first
  -- count and rule (the review of #221, round 2, SF1).
  v_floor bigint;
  v_year_count int;
  v_year_rule public.invoice_students_rule;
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
           -- Self-serve step 5c (SS-5c.7): an open UNPAID exit.
           EXISTS (SELECT 1 FROM public.tenant_exits e
                   WHERE e.institute_id = t.id AND e.cancelled_at IS NULL
                     AND e.kind = 'UNPAID') AS unpaid,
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
      -- Self-serve step 5c (SS-5c.7): an open UNPAID exit (read-only, or from tomorrow): no run
      -- bills it, a first invoice or a top-up neither, until the lift (which moves its billing
      -- start to its own day when that is in a later month than the last period billed).
      WHEN r.unpaid THEN 'unpaid'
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
             EXISTS (SELECT 1 FROM public.tenant_exits e
                     WHERE e.institute_id = t.id AND e.cancelled_at IS NULL
                       AND e.kind = 'UNPAID') AS unpaid,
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
        WHEN c.unpaid THEN 'unpaid'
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
      -- The students an invoice bills. A self-serve institute's: since self-serve step 5a-4 its
      -- students active now, INVOICE_DAY (billing_advance_students; SS-5a2.4, the owner, 31 Dec
      -- 2026: "The advance invoice bills today's count"). But a month already over by its own
      -- today, billed late (the button, or a first part month from last month; SS-5a4.1, default,
      -- owner to confirm: the reviews of #221, rounds 1 and 2): its own average daily count
      -- (billing_average_students: the true-up's measure, so its true-up adds nothing),
      -- PERIOD_AVERAGE. A year with one or more months over: the lower of today's count and the
      -- lowest own average among its ended months (PERIOD_AVERAGE when that average is the
      -- lower), so no ended month is paid above its own average, and the next invoice tops each
      -- one up to its own, once (5a-3); a whole year over is the lowest of its twelve. A year with
      -- every month to come keeps today's count. A month or a year billed again after a void
      -- keeps its first count and rule (below). A platform-made institute's: its students active
      -- now, as before (SS-5a2.6). One count (billing_active_students), the job's too.
      IF c.origin = 'SELF_SERVE' THEN
        SELECT a.students, a.rule INTO v_active, v_rule
        FROM public.billing_advance_students(c.id, v_start) a;
        IF v_months = 1 AND v_end < c.today THEN
          v_active := public.billing_average_students(c.id, v_start, v_end);
          v_rule := 'PERIOD_AVERAGE';
        ELSIF v_months = 12 THEN -- a year starts on a 1st
          SELECT min(public.billing_average_students(c.id, g.m, g.e)) INTO v_floor
          FROM (SELECT (v_start + make_interval(months => k))::date AS m,
                       (v_start + make_interval(months => k + 1) - interval '1 day')::date AS e
                FROM generate_series(0, 11) AS k) g
          WHERE g.e < c.today;
          IF v_floor < v_active THEN
            v_active := v_floor;
            v_rule := 'PERIOD_AVERAGE';
          END IF;
        END IF;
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
      -- A year billed again after a void (the review of #221, round 2, SF1): the voided year's
      -- first count and rule, kept with its months (tenant_billing_year_months, set from the
      -- year's invoice and never changed while it is not VOID), as a voided month keeps its
      -- row's: a void and the button never reprice a period. The same year only (from the same
      -- 1st): a year from a later month of it is a new year, at the count above. Its setting and
      -- discount are those in force now, as 5a-3 decided (SS-5a3.5), and its months are decided
      -- anew against it.
      v_year_count := NULL;
      v_year_rule := NULL;
      IF c.origin = 'SELF_SERVE' AND v_months = 12 THEN
        SELECT y.active_students, i.students_rule INTO v_year_count, v_year_rule
        FROM public.tenant_billing_year_months y
        JOIN public.platform_invoices i ON i.tenant_id = y.tenant_id AND i.id = y.invoice_id
        WHERE y.tenant_id = c.id AND y.month_start = v_start AND i.status = 'VOID'
          AND i.period_start = v_start;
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
        IF v_year_count IS NOT NULL THEN
          v_billed := v_year_count;
          v_rule := v_year_rule;
        END IF;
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
        -- first. Not caught up: no invoice carried it yet, or since self-serve step 5a-4 the one
        -- that did is VOID (SS-5a4.2, default, owner to confirm: the review of #221, round 1, S2):
        -- a void no longer loses a month's catch-up; it goes on this invoice, once. A PAID or
        -- ISSUED one keeps it.
        -- Their invoices are locked after the institute, as above (a void waits, or is seen): each
        -- period's own, and the ISSUED invoice that carried its catch-up (a void of it waits, then
        -- is seen, so the catch-up comes here at once); the ledger is written under the
        -- institute's lock only, so the button, the sweep and the run take a period's catch-up
        -- one at a time. Priced at the period's own count only (the review of #215, round 2, MF1).
        v_catch := '[]'::jsonb;
        v_settled := '{}'::uuid[];
        v_settled_starts := '[]'::jsonb;
        IF c.origin = 'SELF_SERVE' THEN
          PERFORM 1 FROM public.platform_invoices i
          WHERE i.tenant_id = c.id
            AND i.id IN (
              SELECT x.id
              FROM public.tenant_billing_periods b
              LEFT JOIN public.platform_invoices k
                ON k.tenant_id = b.tenant_id AND k.id = b.caught_up_by
              CROSS JOIN LATERAL (VALUES (b.invoice_id),
                                         (CASE WHEN k.status = 'ISSUED' THEN k.id END)) AS x (id)
              WHERE b.tenant_id = c.id
                AND (b.caught_up_by IS NULL OR k.status <> 'PAID')
                AND b.period_end < (now() AT TIME ZONE 'Asia/Dhaka')::date
                AND NOT (b.period_start <= v_end AND b.period_end >= v_start))
          ORDER BY i.period_start, i.id
          FOR UPDATE OF i;
          FOR m IN
            SELECT b.id, b.period_start, b.period_end, b.setting, b.active_students
            FROM public.tenant_billing_periods b
            WHERE b.tenant_id = c.id
              AND (b.caught_up_by IS NULL
                   OR EXISTS (SELECT 1 FROM public.platform_invoices k
                              WHERE k.tenant_id = c.id AND k.id = b.caught_up_by
                                AND k.status = 'VOID'))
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
    -- Every past period gathered is caught up now, lines or not: never again while this invoice
    -- is not VOID (SS-5a.14; since 5a-4, SS-5a4.2, a VOID one's are gathered again, above). Under
    -- the institute's lock and the periods' invoices' locks, taken above.
    UPDATE public.tenant_billing_periods b SET caught_up_by = v_invoice, updated_at = now()
    WHERE b.tenant_id = c.id AND b.id = ANY (v_settled)
      AND (b.caught_up_by IS NULL
           OR EXISTS (SELECT 1 FROM public.platform_invoices k
                      WHERE k.tenant_id = b.tenant_id AND k.id = b.caught_up_by
                        AND k.status = 'VOID'));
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
