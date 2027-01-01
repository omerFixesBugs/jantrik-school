-- The student count recorded at commit (self-serve step 5a-5, docs/plans/self-serve-saas.md →
-- "Part 4 as built: the student count, a daily average (5a-2)", SS-5a2.10, "Fixed in 5a-5"; Tier
-- C). After 20270101100000_billing_advance_today_count, which it does not change.
-- The owner's decision of 31 Dec 2026, word for word: "Two student changes at the same instant:
-- yes, fix it in its own small PR." (the review of #217, round 1, M1).
--
-- Before: each statement on students recorded, for each institute it touched, the larger of the
-- count just before and just after it, as its own transaction saw it: without another
-- transaction's uncommitted rows. One switching 100 off while another added 100, both from N,
-- recorded N and N + 100, though the committed levels were N, N − 100 and N; two adding 100 each
-- recorded N + 100 twice while the level became N + 200. Now every count recorded is a level the
-- institute had once committed, and the day still keeps the level it started at and every level
-- it reached:
--   * billing_student_tallies (new): a transaction's net change of each self-serve institute's
--     active students (rows that entered "ACTIVE and not deleted" less those that left it), keyed
--     by (the transaction, the institute), and whether the transaction changed the institute's
--     origin (`origin_changed`, the review of #222, round 1, S1: below). Jantrik's working rows: no row is ever committed (the
--     commit removes its own; a rollback, of the transaction or a savepoint, removes them with
--     it). No login has a grant (jantrik_platform's definers alone read and write it), so no SQL
--     in a transaction can forge its change: a setting (set_config) could be set by any, as the
--     request context could before P1-J8. No RLS (a platform table, as
--     platform_invoice_reminders), no foreign key (its check would lock the institute's row at
--     each student statement). Exit class JANTRIK (never exported).
--   * billing_students_changed() (made again in place by its owner, jantrik_platform: CREATE OR
--     REPLACE keeps the owner, the empty grants and the three statement triggers on students): the
--     same rows entering or leaving "ACTIVE and not deleted" per institute, but no count and no
--     row of the days: it adds the statement's change to the transaction's tally, for a
--     self-serve institute only (`origin`; the rest is the commit's cover test). A transaction of
--     1,000 one-row statements counts its students once, at its commit.
--     Diff against 20261230120100's:
--       diff <(sed -n '/^CREATE FUNCTION billing_students_changed(/,/^END \$\$;/p' \
--                20261230120100_billing_student_days_trigger/migration.sql) \
--            <(sed -n '/^CREATE OR REPLACE FUNCTION billing_students_changed(/,/^END \$\$;/p' \
--                20270101110000_billing_student_days_at_commit/migration.sql)
--     shows "OR REPLACE", the declarations, and each branch's loop of the cover test, the count
--     and billing_add_student_day turned into one INSERT … ON CONFLICT of the tally (the same
--     grouping of the transition rows, `delta` for entered and left).
--   * billing_tenants_origin_changed() (new; the review of #222, round 1, S1) on
--     tenants_student_days_origin (new), a row trigger AFTER UPDATE OF origin ON tenants, WHEN
--     the origin changes: it marks the institute in the transaction's tally (origin_changed, a
--     row of net 0 if it had none). The statements check the origin as each runs, so changes made
--     while the institute was platform-made are in no tally: an institute made self-serve after
--     such a change had a "before" (the count less the tally's change) it never had (300
--     committed, 100 on while platform-made, the flip, 50 off: 400 recorded, for levels of 300
--     and then 350). For a marked institute the commit records only the level it makes: its
--     levels before were a platform-made institute's (or, made platform-made and self-serve
--     again, counted only in part), and a level it makes is one it has. Made platform-made, it is
--     not covered at the commit, so nothing is recorded. The trigger takes no lock but its own
--     row of the tally (the update holds the institute's row already). No path changes an origin
--     today; step 6's sign-up is the first.
--   * billing_student_days_commit() (new) on billing_student_tallies_commit (new): a constraint
--     trigger, AFTER INSERT on the tally, FOR EACH ROW, DEFERRABLE INITIALLY DEFERRED, so it fires
--     at the commit (or earlier, at a SET CONSTRAINTS … IMMEDIATE: then each statement records as
--     it ends; nothing is lost either way). The transaction's first row of each institute queues
--     one event; the first event takes the whole tally (DELETE … RETURNING), the rest find it gone
--     and return. Then:
--       1. READ COMMITTED only (BILLING_READ_COMMITTED otherwise, as the daily job's
--          PLATFORM_READ_COMMITTED): the count below must see every commit before the lock.
--          Checked before any lock (the review of #222, round 1, N3), so such a commit fails at
--          once and never waits behind another;
--       2. pg_advisory_xact_lock for every institute in the tally, in one order (its key,
--          hashtextextended('student-days:' || institute, 0), the app's naming of advisory keys),
--          so two transactions never wait on each other's institute locks in a cycle;
--       3. the day: the commit's Asia/Dhaka date (clock_timestamp() under the locks: the level it
--          records is reached when it commits, not when its transaction began; a commit whose
--          trigger runs just before midnight and ends just after is dated the day before, by
--          milliseconds; the review of #222, round 1, N5);
--       4. for each covered institute (billing_student_days_covered, under the lock), its
--          students counted in a new statement (billing_active_students: every transaction that
--          committed before the lock, and its own changes), and one CHANGE row
--          (billing_add_student_day, when it raises the day) at the larger of that count (the
--          level its commit makes) and that count less its own change (the level just before);
--          for an institute whose origin the transaction changed, that count alone.
--     Why that is exact: the lock is held to the end of the transaction, and a commit is visible
--     before its locks are released, so no other commit of the institute's students comes
--     between the "before" and the "after": every student-changing commit of a self-serve
--     institute takes its lock.
--     Its locks (the review's insert-only design kept: none is on the days): the institute's
--     advisory lock is the last lock its transaction takes, at its commit; what it then needs is
--     the other institutes' advisory locks (in the one order), the insert of its day's row (no
--     unique index a CHANGE row meets but its random id) and that row's foreign key, KEY SHARE on
--     the institute's tenants row, which only FOR UPDATE (or a key update or delete) blocks, and
--     no transaction that writes students takes one (platform_set_institute_status takes FOR NO
--     KEY UPDATE since 20261022010000; the platform cannot write students). So a transaction
--     waiting for the lock holds nothing its holder needs. A transaction that changed an
--     institute's origin holds its row FOR NO KEY UPDATE (the update) when it waits, which a
--     holder's KEY SHARE does not conflict with. Two edges, neither on an app path: a
--     transaction that also wrote a table whose deferred check takes locks at its commit
--     (payments, boarding and meal-plan dues, payroll) could fire that check after this one; no
--     service that writes students writes those tables in its transaction. And a SET CONSTRAINTS
--     … IMMEDIATE holds the institute's lock from then to the transaction's end, so more writes
--     after it, against another writer committing, can end in 40P01 (probe C2; the API answers
--     409 BUSY). Either could only end in a deadlock error, never a hang. SET CONSTRAINTS …
--     IMMEDIATE also makes each statement a commit point: changes undone later in the transaction
--     (10 on, IMMEDIATE, 10 off) leave a row of a level never committed (310 for a level that
--     stayed 300); no app code runs it.
--     A definer owned by jantrik_platform (the role that writes the days and the tally), search
--     path pinned, EXECUTE revoked from PUBLIC and granted to no login; it takes each institute
--     from the tally's rows, which only billing_students_changed (from students' rows) and
--     billing_tenants_origin_changed (from tenants' rows) wrote, and never reads the context. The trigger is made while the migration's role still owns it
--     (CREATE TRIGGER needs EXECUTE on it), as 20261230120100's.
-- The 23:00 sample, the days' table, billing_add_student_day and every billing reading are
-- unchanged. Deploy: the triggers change with the migration; the previous release writes students
-- as before and is unaffected. No new role, no queue, no Docker or deploy change.

-- ─────────────────────────── The tally ───────────────────────────

-- CreateTable
CREATE TABLE "billing_student_tallies" (
    "xact_id" BIGINT NOT NULL,
    "institute_id" UUID NOT NULL,
    "net" INTEGER NOT NULL,
    "origin_changed" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "billing_student_tallies_pkey" PRIMARY KEY ("xact_id","institute_id")
);

REVOKE ALL ON "billing_student_tallies" FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON "billing_student_tallies" TO jantrik_platform;

-- ─────────────────────────── The commit's recording ───────────────────────────

CREATE FUNCTION billing_student_days_commit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_institutes uuid[];
  v_nets integer[];
  v_marked boolean[];
  v_day date;
  v_after integer;
  i integer;
BEGIN
  -- This transaction's whole tally, taken by its first event; a later one finds nothing.
  WITH taken AS (
    DELETE FROM public.billing_student_tallies t
    WHERE t.xact_id = NEW.xact_id
    RETURNING t.institute_id, t.net, t.origin_changed)
  SELECT array_agg(k.institute_id ORDER BY k.lock_key, k.institute_id),
         array_agg(k.net ORDER BY k.lock_key, k.institute_id),
         array_agg(k.origin_changed ORDER BY k.lock_key, k.institute_id)
  INTO v_institutes, v_nets, v_marked
  FROM (SELECT taken.institute_id, taken.net, taken.origin_changed,
               hashtextextended('student-days:' || taken.institute_id::text, 0) AS lock_key
        FROM taken) k;
  IF v_institutes IS NULL THEN
    RETURN NULL;
  END IF;
  -- Before any lock: under another level it fails at once, never waiting behind a commit.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'BILLING_READ_COMMITTED: a change of a self-serve institute''s students commits under READ COMMITTED only';
  END IF;
  -- Every institute's lock before any count, in the one order (the keys').
  FOR i IN 1 .. cardinality(v_institutes) LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('student-days:' || v_institutes[i]::text, 0));
  END LOOP;
  v_day := (clock_timestamp() AT TIME ZONE 'Asia/Dhaka')::date;
  FOR i IN 1 .. cardinality(v_institutes) LOOP
    IF public.billing_student_days_covered(v_institutes[i]) THEN
      -- A new statement after the locks: every commit before them, and this transaction's own.
      v_after := public.billing_active_students(v_institutes[i]);
      -- Its origin changed in this transaction: the level it makes alone (its levels before were
      -- not a self-serve institute's, or not all in the tally).
      PERFORM public.billing_add_student_day(v_institutes[i], v_day, 'CHANGE',
                                             CASE WHEN v_marked[i] THEN v_after
                                                  ELSE greatest(v_after, v_after - v_nets[i]) END);
    END IF;
  END LOOP;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION billing_student_days_commit() FROM PUBLIC;

CREATE CONSTRAINT TRIGGER billing_student_tallies_commit
  AFTER INSERT ON billing_student_tallies
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION billing_student_days_commit();

ALTER FUNCTION billing_student_days_commit() OWNER TO jantrik_platform;

-- ─────────────────────────── The origin's mark ───────────────────────────

CREATE FUNCTION billing_tenants_origin_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  -- The institute marked in this transaction's tally: its commit records the level it makes.
  INSERT INTO public.billing_student_tallies AS t (xact_id, institute_id, net, origin_changed)
  VALUES (pg_current_xact_id()::text::bigint, NEW.id, 0, true)
  ON CONFLICT (xact_id, institute_id) DO UPDATE SET origin_changed = true;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION billing_tenants_origin_changed() FROM PUBLIC;

CREATE TRIGGER tenants_student_days_origin
  AFTER UPDATE OF origin ON tenants
  FOR EACH ROW WHEN (OLD.origin IS DISTINCT FROM NEW.origin)
  EXECUTE FUNCTION billing_tenants_origin_changed();

ALTER FUNCTION billing_tenants_origin_changed() OWNER TO jantrik_platform;

-- ─────────────────────────── The statements' tally ───────────────────────────
-- Made again in place by its owner (the owner, its empty grants, its settings and its three
-- triggers are kept).
SET ROLE jantrik_platform;

CREATE OR REPLACE FUNCTION billing_students_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Rows inserted active only raise the count.
    INSERT INTO public.billing_student_tallies AS t (xact_id, institute_id, net)
    SELECT pg_current_xact_id()::text::bigint, m.tenant_id, m.net
    FROM (SELECT n.tenant_id, count(*)::int AS net
          FROM new_rows n
          WHERE n.status = 'ACTIVE' AND n.deleted_at IS NULL
          GROUP BY n.tenant_id) m
    WHERE EXISTS (SELECT 1 FROM public.tenants s
                  WHERE s.id = m.tenant_id AND s.origin = 'SELF_SERVE')
    ORDER BY m.tenant_id
    ON CONFLICT (xact_id, institute_id) DO UPDATE SET net = t.net + excluded.net;
  ELSIF TG_OP = 'DELETE' THEN
    -- Rows deleted while active only lower it.
    INSERT INTO public.billing_student_tallies AS t (xact_id, institute_id, net)
    SELECT pg_current_xact_id()::text::bigint, m.tenant_id, m.net
    FROM (SELECT o.tenant_id, -count(*)::int AS net
          FROM old_rows o
          WHERE o.status = 'ACTIVE' AND o.deleted_at IS NULL
          GROUP BY o.tenant_id) m
    WHERE EXISTS (SELECT 1 FROM public.tenants s
                  WHERE s.id = m.tenant_id AND s.origin = 'SELF_SERVE')
    ORDER BY m.tenant_id
    ON CONFLICT (xact_id, institute_id) DO UPDATE SET net = t.net + excluded.net;
  ELSE
    -- Each row that entered "ACTIVE and not deleted" counts for its new institute, each that left
    -- it for its old one (a student's institute never changes; counted apart all the same). An
    -- institute with rows in and out is in the tally even at 0: its commit records its level.
    INSERT INTO public.billing_student_tallies AS t (xact_id, institute_id, net)
    SELECT pg_current_xact_id()::text::bigint, m.tenant_id, m.net
    FROM (SELECT x.tenant_id, sum(x.delta)::int AS net
          FROM (SELECT n.tenant_id, 1 AS delta
                FROM new_rows n JOIN old_rows o ON o.id = n.id
                WHERE n.status = 'ACTIVE' AND n.deleted_at IS NULL
                  AND NOT (o.status = 'ACTIVE' AND o.deleted_at IS NULL
                           AND o.tenant_id = n.tenant_id)
                UNION ALL
                SELECT o.tenant_id, -1
                FROM old_rows o JOIN new_rows n ON n.id = o.id
                WHERE o.status = 'ACTIVE' AND o.deleted_at IS NULL
                  AND NOT (n.status = 'ACTIVE' AND n.deleted_at IS NULL
                           AND n.tenant_id = o.tenant_id)) x
          GROUP BY x.tenant_id) m
    WHERE EXISTS (SELECT 1 FROM public.tenants s
                  WHERE s.id = m.tenant_id AND s.origin = 'SELF_SERVE')
    ORDER BY m.tenant_id
    ON CONFLICT (xact_id, institute_id) DO UPDATE SET net = t.net + excluded.net;
  END IF;
  RETURN NULL;
END $$;

RESET ROLE;
