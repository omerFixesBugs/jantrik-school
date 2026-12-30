-- The student count, a daily average (self-serve step 5a-2, docs/plans/self-serve-saas.md →
-- "Part 4 as built: the student count, a daily average (5a-2)", SS-5a2.1 to SS-5a2.8; Tier C).
-- After 20261229120100_billing_subscribe, which it does not change. The owner's decision of 30 Dec
-- 2026: "bill PER_STUDENT on the average daily active student count over the billed period,
-- rounded up. A daily system job records each institute's active count once a day (idempotent,
-- SYSTEM actor, its own table with RLS as usual); a missing day uses the previous day's count.
-- Catch-up lines use the same average for their days."
--   * tenant_student_days (SS-5a2.1): a self-serve institute's active students on Asia/Dhaka
--     days, one row per observation, never updated (the review of #217, round 1, S1): a CHANGE
--     row from the trigger on students at each change that raises its day, a SAMPLE row from the
--     daily job (one per institute and day). A day's count is the largest of its rows. A tenant
--     table: forced RLS and tenant_isolation; jantrik_app reads its own past days' counts by column
--     (GET /billing's count, the export); jantrik_platform reads and inserts (platform_read,
--     platform_insert); nobody updates or deletes. CHECKs: the count is not negative, the id is
--     random (version 4).
--   * billing_active_students(tenant): the students ACTIVE and not deleted, the one count every
--     bill and the job use (it was generate_invoices' own query).
--   * billing_student_days(tenant, from, to): each day's count (the largest of its rows), a
--     missing day the latest earlier day's (the owner), NULL before the institute's first row;
--     billing_average_students(tenant,
--     from, to): their average, rounded up (the owner), or with no row on or before `to` the
--     students active now (SS-5a2.3, default); billing_advance_students(tenant, start): what an
--     in-advance invoice bills, the larger of the average over the month before `start` (SS-5a2.4,
--     default; one small function, so the owner's alternative is a local change) and the students
--     active now (the security scan of 30 Dec 2026, default, owner to confirm).
--   * billing_student_days_covered(institute) and billing_add_student_day(institute, day, kind,
--     count) (SS-5a2.2, SS-5a2.10): which institutes the days cover, and the one write of the
--     table (a row: a change's only when it raises its day, the job's sample once a day), shared
--     by the daily job and the trigger on students (20261230120100_billing_student_days_trigger).
--   * billing_record_student_days(at) and platform_system_record_student_days() (SS-5a2.2): the
--     daily job, as SYSTEM with cause STUDENT_DAYS, at 23:00 Dhaka: the level of a day with no
--     change (each change records its day as it happens, the trigger; the fourth security scan of
--     30 Dec 2026).
--   * generate_invoices (made again: CREATE OR REPLACE, same signature, owner and grants): word
--     for word 20261229120100's but the count, a self-serve institute's from
--     billing_advance_students(institute, the invoice's first day), a platform-made one's from
--     billing_active_students (as before). To check, from packages/db/prisma/migrations:
--       diff <(sed -n '/^CREATE FUNCTION generate_invoices(/,/^END \$\$;/p' \
--              20261229120100_billing_subscribe/migration.sql) \
--            <(sed -n '/^CREATE OR REPLACE FUNCTION generate_invoices(/,/^END \$\$;/p' \
--              20261230120000_billing_student_days/migration.sql)
--     shows only "OR REPLACE", the count, one comment's "counted above", the catch-up lines'
--     kind, now each line's own (CATCH_UP or CATCH_UP_STUDENTS), and the rule that set the count
--     (v_rule, v_row_rule), kept with the invoice (students_rule; the review of #217, round 1, N5).
--   * billing_catch_up (made again, same signature): each line at the average of its own days
--     (SS-5a2.5); p_active (the period's own count) now counts only the days with no row (before
--     the institute's first). And the
--     count's true-up (SS-5a2.9; the second security scan of 30 Dec 2026, default, owner to
--     confirm): the period's own average above the count it billed, at its paid setting, by its
--     days, one CATCH_UP_STUDENTS line (the enum value: 20261230115900_invoice_line_students);
--     platform_invoice_lines_catch_up now allows either kind.
--   * platform_invoices.students_rule (enum invoice_students_rule; the review of #217, round 1, N5):
--     which rule set a self-serve invoice's count, the daily average or the students active on its
--     day; NULL for a platform-made institute's and every earlier invoice.
--   * platform_get_invoice (made again by its owner, jantrik_platform): `studentsRule`, and a
--     true-up line's days and setting as a catch-up's (`catchUp`).
-- Every definer pins search_path with pg_temp last, names its tables with `public.`, and is
-- granted before OWNER TO (docs/database.md → definer rules). No new role, no new queue.

-- ─────────────────────────── The table (SS-5a2.1) ───────────────────────────
-- One row per observation of an institute's active students on a day (the review of #217, round
-- 1, S1, default, owner to confirm): a day was one row, which each change updated and held to its
-- commit, so two student writes in one institute waited for each other, and an import's row and a
-- recycle-bin restore, each also locking a section, deadlocked. Now each write inserts its own
-- row and never waits on another's: no unique (institute, day) but the job's one SAMPLE a day.
-- A day's count is the largest of its rows (billing_student_days). Rows: one per statement that
-- raises its day (a 2,000-student import, one row at a time, is up to 2,000 rows that day; a
-- statement that switches students off adds none once its day already shows the count before it,
-- and the day's first record when it does not: that "before" is what defeats the dodge), and one
-- sample per institute a day.

-- CreateEnum
CREATE TYPE "student_day_kind" AS ENUM ('CHANGE', 'SAMPLE');

-- CreateTable
CREATE TABLE "tenant_student_days" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "kind" "student_day_kind" NOT NULL,
    "active_students" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_student_days_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "tenant_student_days_tenant_id_day_active_students_idx" ON "tenant_student_days"("tenant_id", "day", "active_students");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_student_days_one_sample" ON "tenant_student_days"("tenant_id", "day") WHERE (kind = 'SAMPLE'::student_day_kind);

-- AddForeignKey
ALTER TABLE "tenant_student_days" ADD CONSTRAINT "tenant_student_days_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE tenant_student_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_student_days FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenant_student_days
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
-- The institute reads its own past days' counts (GET /billing's estimate through
-- billing_advance_students, and the export, as the ledger); it writes nothing. Never when a count
-- was taken (created_at: no column grant, and the export leaves it out), nor whether a change or
-- the job's sample took it (kind, the same), nor today's rows, which still move (a restrictive
-- policy): the fourth security scan of 30 Dec 2026, so an owner cannot watch the counts being
-- taken (default, owner to confirm). Its ids are random (version 4, the CHECK below): the export
-- orders by them, and a time-ordered id would tell when a row was written (the review of #217,
-- round 1, S1). The billing reads every day as jantrik_platform.
GRANT SELECT (id, tenant_id, day, active_students) ON tenant_student_days TO jantrik_app;
CREATE POLICY app_past_days ON tenant_student_days AS RESTRICTIVE FOR SELECT TO jantrik_app
  USING (day < (SELECT (now() AT TIME ZONE 'Asia/Dhaka')::date));
-- The days' one write (billing_add_student_day: the daily job, inside
-- platform_system_record_student_days, and the trigger on students, a definer of
-- jantrik_platform) inserts a row; the billing definers read them. Never an update or a delete.
GRANT SELECT, INSERT ON tenant_student_days TO jantrik_platform;
CREATE POLICY platform_read ON tenant_student_days FOR SELECT TO jantrik_platform USING (true);
CREATE POLICY platform_insert ON tenant_student_days FOR INSERT TO jantrik_platform
  WITH CHECK (true);
ALTER TABLE tenant_student_days
  ADD CONSTRAINT tenant_student_days_students CHECK (active_students >= 0),
  ADD CONSTRAINT tenant_student_days_random_id CHECK (substr(id::text, 15, 1) = '4');

-- A catch-up line (CATCH_UP: a dearer setting's days; CATCH_UP_STUDENTS: the count's true-up,
-- SS-5a2.9) names its days, in one month, and its setting (the dearer, or the paid); no other
-- line does. As 20261229120100's, with the second kind.
ALTER TABLE platform_invoice_lines
  DROP CONSTRAINT platform_invoice_lines_catch_up,
  ADD CONSTRAINT platform_invoice_lines_catch_up
    CHECK ((kind IN ('CATCH_UP', 'CATCH_UP_STUDENTS')) = (catch_up_from IS NOT NULL)
       AND (kind IN ('CATCH_UP', 'CATCH_UP_STUDENTS')) = (catch_up_to IS NOT NULL)
       AND (kind IN ('CATCH_UP', 'CATCH_UP_STUDENTS')) = (catch_up_setting IS NOT NULL)
       AND (catch_up_from IS NULL
            OR (catch_up_to >= catch_up_from
                AND date_trunc('month', catch_up_from) = date_trunc('month', catch_up_to))));

-- Which rule set a self-serve invoice's count (the review of #217, round 1, N5): DAILY_AVERAGE,
-- the average over the month before it; INVOICE_DAY, the students active on the day it was
-- issued (more than the average, or no day recorded). Set by generate_invoices, kept with the
-- invoice (a month billed again at its ledger baseline keeps its first settlement's); NULL for a
-- platform-made institute's invoice and for every invoice before 5a-2 (the students counted at the
-- run). The platform's dialog names the count by it (SS-5a2.7). Nullable, no default: the
-- invoices' grants (the app reads every column, the export too) are unchanged.

-- CreateEnum
CREATE TYPE "invoice_students_rule" AS ENUM ('DAILY_AVERAGE', 'INVOICE_DAY');

-- AlterTable
ALTER TABLE "platform_invoices" ADD COLUMN "students_rule" "invoice_students_rule";

-- ─────────────────────────── The count (SS-5a2.2, SS-5a2.3)───────────────────────────
-- Invokers owned by the migration's role (as generate_invoices), search_path pinned, read under
-- the caller's RLS: jantrik_platform runs them inside the billing definers and the job (it reads
-- students by column, and every institute's days); jantrik_app runs them in GET /billing, where
-- RLS shows it its own institute only (another institute's id finds no row and no student).

-- The students an institute bills: ACTIVE and not deleted. The one count of every bill (a
-- platform-made institute's at the run, a self-serve one's when no day is recorded) and of the
-- student-days job (generate_invoices counted them with this very query before 5a-2).
CREATE FUNCTION billing_active_students(p_tenant uuid) RETURNS integer
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT count(*)::int FROM public.students st
  WHERE st.tenant_id = p_tenant AND st.status = 'ACTIVE' AND st.deleted_at IS NULL
$$;

REVOKE ALL ON FUNCTION billing_active_students(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_active_students(uuid) TO jantrik_platform, jantrik_app;

-- Each day from `p_from` to `p_to` (as dates, p_from + i: never stepped as timestamps, #215's
-- N1), with its count: the largest of the day's rows, or for a missing day the latest earlier
-- day's (the owner: "a missing day uses the previous day's count"); NULL for a day before the
-- institute's first row (nothing recorded yet). In order; none when `p_to` is before `p_from`.
-- One backward step of the (institute, day, count) index per day.
CREATE FUNCTION billing_student_days(p_tenant uuid, p_from date, p_to date)
RETURNS TABLE (day date, students integer)
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT g.d,
         (SELECT r.active_students FROM public.tenant_student_days r
          WHERE r.tenant_id = p_tenant AND r.day <= g.d
          ORDER BY r.day DESC, r.active_students DESC
          LIMIT 1)
  FROM (SELECT p_from + i AS d FROM generate_series(0, p_to - p_from) AS i) g
  ORDER BY g.d
$$;

REVOKE ALL ON FUNCTION billing_student_days(uuid, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_student_days(uuid, date, date) TO jantrik_platform, jantrik_app;

-- The average daily active students from `p_from` to `p_to`, rounded up (the owner): the sum of
-- the days' counts ÷ the days, in numeric, then ceil. The days before the institute's first row
-- are not counted: the window starts at its first recorded day (an institute created inside it;
-- SS-5a2.3, default). With no row on or before `p_to`, the students active now (default: every
-- institute until the job first runs after the deploy).
CREATE FUNCTION billing_average_students(p_tenant uuid, p_from date, p_to date) RETURNS integer
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT coalesce(
    (SELECT ceil(sum(s.students)::numeric / count(s.students))::int
     FROM public.billing_student_days(p_tenant, p_from, p_to) s
     HAVING count(s.students) > 0),
    public.billing_active_students(p_tenant))
$$;

REVOKE ALL ON FUNCTION billing_average_students(uuid, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_average_students(uuid, date, date) TO jantrik_platform, jantrik_app;

-- The students an in-advance invoice starting on `p_start` bills: the larger of
--   * the average over the month-length window that ends the day before its period starts,
--     [p_start - 1 month, p_start - 1]: 1 to 31 January for a run on 1 February, 15 January to
--     14 February (a trial's days) for a first part month from 15 February (SS-5a2.4, default,
--     owner to confirm), and
--   * the students active now (the security scan of 30 Dec 2026, default, owner to confirm): with
--     the window alone, a trial that recorded few or none and imports its students after
--     subscribing got a cheap (or a ৳0 and final) first month, and a yearly plan its 12 months at
--     that average. So an institute that grows pays its count now, one that shrinks (or drops
--     its students just before the run) its average; a NO_STUDENTS period at ৳0 needs both at 0.
-- Every in-advance invoice: the month's, a first part month, a year, and the button's reissue of
-- a month never settled (a settled one keeps its ledger baseline). The window is here alone; an
-- ended month whose own average came out higher is trued up on the next invoice
-- (billing_catch_up, SS-5a2.9).
-- And which of the two set it (`rule`, the review of #217, round 1, N5): DAILY_AVERAGE when a day
-- is recorded on or before the window's last day and the average is not below the count now;
-- else INVOICE_DAY (more now, or nothing recorded: the average falls back to the count now).
CREATE FUNCTION billing_advance_students(p_tenant uuid, p_start date,
                                         OUT students integer,
                                         OUT rule public.invoice_students_rule)
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT greatest(a.average, a.live),
         CASE WHEN a.recorded AND a.average >= a.live THEN 'DAILY_AVERAGE'
              ELSE 'INVOICE_DAY' END::public.invoice_students_rule
  FROM (SELECT public.billing_average_students(p_tenant, (p_start - interval '1 month')::date,
                                               p_start - 1) AS average,
               public.billing_active_students(p_tenant) AS live,
               EXISTS (SELECT 1 FROM public.tenant_student_days r
                       WHERE r.tenant_id = p_tenant AND r.day <= p_start - 1) AS recorded) a
$$;

REVOKE ALL ON FUNCTION billing_advance_students(uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_advance_students(uuid, date) TO jantrik_platform, jantrik_app;

-- ─────────────────────────── The job (SS-5a2.2) ───────────────────────────
-- The institutes the days cover (default, owner to confirm), for the job and the trigger alike:
-- self-serve ones in every state the billing reads (TRIAL: a first invoice's window is the trial;
-- ACTIVE; SUSPENDED; read-only under a TRIAL_LAPSED or UNPAID exit). Not a DELETED one, nor one
-- whose leaving has started: an open exit of any other kind (an admin's, from the day it is
-- recorded), or one the purge has begun (deleted_at): so neither the job nor the trigger writes a
-- day once a purge may be removing the institute's rows. An invoker, search_path pinned, EXECUTE
-- for jantrik_platform only.
CREATE FUNCTION billing_student_days_covered(p_tenant uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tenants t
    WHERE t.id = p_tenant
      AND t.origin = 'SELF_SERVE'
      AND t.status IN ('TRIAL', 'ACTIVE', 'SUSPENDED', 'ARCHIVED')
      AND NOT EXISTS (SELECT 1 FROM public.tenant_exits e
                      WHERE e.institute_id = t.id AND e.cancelled_at IS NULL
                        AND (e.kind NOT IN ('TRIAL_LAPSED', 'UNPAID')
                             OR e.deleted_at IS NOT NULL))
      -- Read-only only under the billing's own exits (above): never an admin's.
      AND (t.status <> 'ARCHIVED'
           OR EXISTS (SELECT 1 FROM public.tenant_exits e
                      WHERE e.institute_id = t.id AND e.cancelled_at IS NULL)))
$$;

REVOKE ALL ON FUNCTION billing_student_days_covered(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_student_days_covered(uuid) TO jantrik_platform;

-- One observation of an institute's active students on a day (SS-5a2.2, SS-5a2.10; the review of
-- #217, round 1, S1): the one write of tenant_student_days, insert only. A SAMPLE (the daily job)
-- once per institute and day, a rerun's none (ON CONFLICT … DO NOTHING on the one-sample index); a
-- CHANGE (the trigger) only when it raises the day, a count no larger than one the day already
-- shows being left out before the write (a read, no lock). Returns whether it inserted. So a day's
-- count, the largest of its rows, is the highest seen at any moment of it (each change's peak; the
-- day's level), as a day's setting is its dearest at any moment (SS-5a.14). Not always a count that
-- was ever committed (the review of #217, round 1, M1): two transactions at once each count
-- "after" without the other's uncommitted rows, so one switching 100 off and one adding 100, from
-- N, record N and N + 100, though the committed states were N, N − 100, N; and two adding 100
-- each, from N, both record N + 100 while the level becomes N + 200, which the next change's
-- "before" or the 23:00 sample then records (lost only when they overlap after the sample and
-- nothing changes before midnight). A small error either way, for that one day, and only while
-- two such changes overlap (owner to confirm, the plan's open list). It never waits on another's row: a CHANGE row meets no unique index but its random
-- id, and the foreign key takes the institute KEY SHARE, which another write's KEY SHARE and the
-- billing's FOR NO KEY UPDATE (the month's run, a plan, module, status or exit change) never wait
-- on. Only two samples of one day at once wait (two runs of the job). Pinned in
-- schema-safety.test.ts, with its two callers. An invoker, search_path pinned, EXECUTE for
-- jantrik_platform only.
CREATE FUNCTION billing_add_student_day(p_tenant uuid, p_day date, p_kind public.student_day_kind,
                                        p_students integer)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF p_kind = 'SAMPLE' THEN
    INSERT INTO public.tenant_student_days (id, tenant_id, day, kind, active_students)
    VALUES (gen_random_uuid(), p_tenant, p_day, 'SAMPLE', p_students)
    ON CONFLICT (tenant_id, day) WHERE kind = 'SAMPLE' DO NOTHING;
    RETURN FOUND;
  END IF;
  IF EXISTS (SELECT 1 FROM public.tenant_student_days d
             WHERE d.tenant_id = p_tenant AND d.day = p_day AND d.active_students >= p_students) THEN
    RETURN false;
  END IF;
  INSERT INTO public.tenant_student_days (id, tenant_id, day, kind, active_students)
  VALUES (gen_random_uuid(), p_tenant, p_day, p_kind, p_students);
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION billing_add_student_day(uuid, date, public.student_day_kind, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_add_student_day(uuid, date, public.student_day_kind, integer) TO jantrik_platform;

-- The day's counts, for the Asia/Dhaka day of `p_at` (the job passes now(), at 23:00 Dhaka; a
-- test, a moment at the day's edge): each institute covered, its students counted by
-- billing_active_students, its day's SAMPLE (billing_add_student_day), once: a rerun or a retry
-- that day adds none. It records the level of a day with no change (the trigger recorded every
-- change as it happened), and a missed run leaves the day to the previous day's count. In one
-- order (the institute's creation, then its id). READ COMMITTED only (PLATFORM_READ_COMMITTED): a
-- rerun at the same time waits for the first's samples, then adds none. Returns {day, institutes
-- (covered), written (samples inserted)}. An invoker, search_path pinned, EXECUTE for
-- jantrik_platform only; its one caller is platform_system_record_student_days (pinned in
-- schema-safety.test.ts).
CREATE FUNCTION billing_record_student_days(p_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_day date := (p_at AT TIME ZONE 'Asia/Dhaka')::date;
  v_institutes int := 0;
  v_written int := 0;
  r record;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: the student days are recorded under READ COMMITTED only';
  END IF;
  IF v_day IS NULL THEN
    RAISE EXCEPTION 'PLATFORM_BAD_DATE';
  END IF;
  FOR r IN SELECT t.id FROM public.tenants t
           WHERE t.origin = 'SELF_SERVE' AND public.billing_student_days_covered(t.id)
           ORDER BY t.created_at, t.id
  LOOP
    v_institutes := v_institutes + 1;
    IF public.billing_add_student_day(r.id, v_day, 'SAMPLE',
                                      public.billing_active_students(r.id)) THEN
      v_written := v_written + 1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('day', v_day, 'institutes', v_institutes, 'written', v_written);
END $$;

REVOKE ALL ON FUNCTION billing_record_student_days(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_record_student_days(timestamptz) TO jantrik_platform;

-- The job (SS-5a2.2): today's counts in Asia/Dhaka, as SYSTEM with cause STUDENT_DAYS, at 23:00
-- Dhaka (the API's scheduler). No parameters and no session; it takes nothing from its caller.
-- Idempotent (one sample per institute and day; a rerun adds none). Its audit row
-- (STUDENT_DAYS_RECORD: the day and the counts) only when it inserted a sample (default). READ
-- COMMITTED only. A definer owned by
-- jantrik_platform, EXECUTE for jantrik_platform_app only (PlatformSystemService).
CREATE FUNCTION platform_system_record_student_days() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v jsonb;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: the student days are recorded under READ COMMITTED only';
  END IF;
  v := public.billing_record_student_days(now());
  IF (v ->> 'written')::int > 0 THEN
    INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, entity, details, ip)
    VALUES (gen_random_uuid(), NULL, 'SYSTEM', 'STUDENT_DAYS_RECORD', 'tenant_student_days',
            v || jsonb_build_object('cause', 'STUDENT_DAYS'), NULL);
  END IF;
  RETURN v;
END $$;

REVOKE ALL ON FUNCTION platform_system_record_student_days() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_system_record_student_days() TO jantrik_platform_app;
ALTER FUNCTION platform_system_record_student_days() OWNER TO jantrik_platform;

-- ─────────────────────────── The billing (SS-5a2.4) ───────────────────────────
-- generate_invoices, word for word 20261229120100's but the count (the header gives the diff): a
-- self-serve institute's invoice, in advance, bills billing_advance_students(institute, its first
-- day), the larger of the average over the month before it and the students active now; set
-- once as the ledger row's baseline, so a voided month billed again keeps its first settlement's. A platform-made one's, the students active
-- now, as before. Made again by its owner, the migration's role: owner, grants and settings kept.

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
                                          issued_on, due_on, total_paisa, students_rule)
    VALUES (gen_random_uuid(), c.id, v_start,
            v_end, CASE WHEN v_months = 12 THEN 'YEARLY' ELSE 'MONTHLY' END::public.billing_cycle,
            v_issued, v_issued + c.due_days, v_total, v_rule)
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
    -- The catch-up (SS-5a.14): one month each, the students both settings were priced at; and
    -- since 5a-2 the count's true-up (SS-5a2.9), each line of its own kind.
    INSERT INTO public.platform_invoice_lines (id, tenant_id, invoice_id, kind, active_students,
                                               unit_paisa, months, amount_paisa, sort_order,
                                               catch_up_from, catch_up_to, catch_up_setting)
    SELECT gen_random_uuid(), c.id, v_invoice, (l->>'kind')::public.invoice_line_kind,
           (l->>'students')::int,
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

-- ─────────────────────────── The catch-up (SS-5a2.5) ───────────────────────────
-- As 20261229120100's (its comment holds), but the count (the owner's decision of 30 Dec 2026:
-- "Catch-up lines use the same average for their days"). For each Asia/Dhaka day of the period,
-- n is its count (billing_student_days: its row, or a missing day the latest earlier row's; a day
-- before the institute's first row takes `p_active`, the period's own count, the ledger's
-- baseline: default, owner to confirm, so a count changed before the run moves nothing). H is the
-- dearest setting in force at any moment of the day, priced at n, and the day is dearer when H
-- prices above the paid setting at n. One line per run of dearer days with the same H, as before,
-- priced at A, the average of its own days' n rounded up (a day before the first row at
-- `p_active`, as the plan says: the review of #217, round 1, N3): (H's month at A − the paid month
-- at A) × days ÷ the month's days, rounded to the paisa half up; a line at ৳0 or less is left out
-- (no refund). `students` is A. Still fixed by history: no change before a run can lower it.
-- Then the count's true-up (SS-5a2.9; the second security scan of 30 Dec 2026, default, owner to
-- confirm): an in-advance invoice's count is fixed when it is issued, so students who came after
-- were never billed for that month. A_M, the period's own average (each of its days' n, as
-- above: a day before the first row counts as the billed `p_active`, so nothing recorded is
-- nothing owed), rounded up; if the paid setting at A_M prices above it at `p_active`, one
-- CATCH_UP_STUDENTS line: that difference × the period's days ÷ the month's (a first part month
-- by its own days), half up, `students` A_M, its setting the paid one. Never a credit (A_M below
-- the count: none). The setting lines price both settings at their own days' A; this one prices
-- the paid setting at the count's difference: they never bill the same thing. A ৳0 period's too
-- (NO_STUDENTS included: the month stays final, this is a line on the next invoice). Made again
-- by its owner, the migration's role (signature, grants and settings kept); generate_invoices
-- passes the period's count as before.
CREATE OR REPLACE FUNCTION billing_catch_up(p_tenant uuid, p_paid jsonb, p_from date, p_to date,
                                            p_active bigint)
RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_month_days int;
  v_lines jsonb := '[]'::jsonb;
  d record;
  -- The run of dearer days being gathered: its setting, its days, and the sum of their counts.
  v_set jsonb;
  v_from date;
  v_to date;
  v_sum bigint;
  v_avg bigint;
  v_unit bigint;
  -- Every day's count, for the period's own average (the true-up).
  v_all_sum bigint := 0;
  v_all_days int := 0;
BEGIN
  IF p_paid IS NULL OR p_active IS NULL OR p_from IS NULL OR p_to IS NULL OR p_to < p_from
     OR date_trunc('month', p_from) <> date_trunc('month', p_to) THEN
    RETURN v_lines;
  END IF;
  v_month_days := extract(day FROM date_trunc('month', p_from) + interval '1 month - 1 day')::int;
  -- One more pass than the days (the day after `p_to`, never dearer) closes the last run.
  FOR d IN
    WITH h AS (
      SELECT s.setting, s.effective_at, s.starts,
             lead(s.effective_at) OVER (ORDER BY s.effective_at) AS until
      FROM public.tenant_billing_settings s
      WHERE s.tenant_id = p_tenant
    ), n AS (
      SELECT x.day, coalesce(x.students, p_active) AS students
      FROM public.billing_student_days(p_tenant, p_from, p_to) x
    )
    SELECT n.day, n.students, best.setting,
           coalesce(best.month > public.billing_setting_month(p_paid, n.students), false)
             AS dearer
    FROM n
    LEFT JOIN LATERAL (
      SELECT h.setting, public.billing_setting_month(h.setting, n.students) AS month,
             h.effective_at
      FROM h
      WHERE h.effective_at < (n.day + 1)::timestamp AT TIME ZONE 'Asia/Dhaka'
        AND (h.until IS NULL OR h.until > n.day::timestamp AT TIME ZONE 'Asia/Dhaka')
        AND h.effective_at >= (SELECT max(b.effective_at) FROM h b
                               WHERE b.starts
                                 AND b.effective_at < (n.day + 1)::timestamp AT TIME ZONE 'Asia/Dhaka')
      ORDER BY 2 DESC NULLS LAST, 3 DESC
      LIMIT 1
    ) best ON true
    UNION ALL
    SELECT p_to + 1, NULL, NULL, false
    ORDER BY 1
  LOOP
    IF d.day <= p_to THEN
      v_all_sum := v_all_sum + d.students;
      v_all_days := v_all_days + 1;
    END IF;
    IF d.dearer AND v_set IS NOT NULL AND v_set = d.setting AND v_to = d.day - 1 THEN
      v_to := d.day;
      v_sum := v_sum + d.students;
      CONTINUE;
    END IF;
    IF v_set IS NOT NULL THEN
      -- The run's line, at the average of its own days (A), both settings alike.
      v_avg := ceil(v_sum::numeric / (v_to - v_from + 1))::bigint;
      v_unit := public.billing_setting_month(v_set, v_avg)
                - public.billing_setting_month(p_paid, v_avg);
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'kind', 'CATCH_UP', 'students', v_avg, 'unit', v_unit,
        'amount', round(v_unit::numeric * (v_to - v_from + 1) / v_month_days)::bigint,
        'catchUpFrom', v_from, 'catchUpTo', v_to, 'catchUpSetting', v_set));
      v_set := NULL;
    END IF;
    IF d.dearer THEN
      v_set := d.setting;
      v_from := d.day;
      v_to := d.day;
      v_sum := d.students;
    END IF;
  END LOOP;
  -- The count's true-up (SS-5a2.9): the period's own average above the count it billed, at the
  -- paid setting, by its days.
  v_avg := ceil(v_all_sum::numeric / v_all_days)::bigint;
  v_unit := public.billing_setting_month(p_paid, v_avg)
            - public.billing_setting_month(p_paid, p_active);
  IF v_unit > 0 THEN
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'kind', 'CATCH_UP_STUDENTS', 'students', v_avg, 'unit', v_unit,
      'amount', round(v_unit::numeric * (p_to - p_from + 1) / v_month_days)::bigint,
      'catchUpFrom', p_from, 'catchUpTo', p_to, 'catchUpSetting', p_paid));
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(l.v ORDER BY l.n), '[]'::jsonb)
          FROM jsonb_array_elements(v_lines) WITH ORDINALITY AS l (v, n)
          WHERE (l.v ->> 'amount')::bigint > 0);
END $$;

-- ─────────────────────────── The platform's invoice (SS-5a2.7) ───────────────────────────
-- platform_get_invoice: word for word 20261229120100's but `studentsRule` (which rule set the
-- count its own lines bill: the invoice's students_rule, N5) and a true-up
-- line's `catchUp` (its month's days and paid setting, SS-5a2.9). Replaced in place by its owner:
-- the signature, grants and settings are kept.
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
    'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                'kind', l.kind, 'module', l.module_key, 'activeStudents', l.active_students,
                'unitPaisa', l.unit_paisa, 'months', l.months, 'amountPaisa', l.amount_paisa,
                'package', CASE WHEN l.kind = 'PACKAGE' THEN jsonb_build_object(
                             'nameBn', l.package_name_bn, 'nameEn', l.package_name_en,
                             'fromStudents', l.band_from_students,
                             'toStudents', l.band_to_students) END,
                -- And a true-up's (5a-2, SS-5a2.9): its month's days and its paid setting.
                'catchUp', CASE WHEN l.kind IN ('CATCH_UP', 'CATCH_UP_STUDENTS')
                                THEN jsonb_build_object(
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
