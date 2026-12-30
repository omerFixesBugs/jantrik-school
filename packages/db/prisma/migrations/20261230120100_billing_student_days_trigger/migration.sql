-- Self-serve step 5a-2 (docs/plans/self-serve-saas.md → "Part 4 as built: the student count, a
-- daily average (5a-2)", SS-5a2.10): each change of a self-serve institute's active students
-- records today's count in tenant_student_days as it happens. The fourth security scan of 30 Dec
-- 2026 (default, owner to confirm): any sample can be planned around (a fixed time, or a random
-- one an owner sees has run), so an owner could switch students off around it every day; a
-- change itself cannot be hidden from the row it records.
--
-- What each statement on students records, for each institute its rows belong to: the larger of
-- its active students (ACTIVE and not deleted, billing_active_students: the one count every bill
-- uses) just before and just after the statement, as a CHANGE row of the institute's Asia/Dhaka
-- day when it raises the day (billing_add_student_day, shared with the daily job; a row is never
-- updated, so no student write waits on another's: the review of #217, round 1, S1). After = the
-- live count; before = after − the rows that became active + the rows that stopped being active.
-- So students switched off and on within a day leave the day at its full count, and the day after
-- a graduation is recorded by the daily job at the new level.
--   * One AFTER … FOR EACH STATEMENT trigger per event, INSERT, UPDATE and DELETE: PostgreSQL
--     allows transition tables with one event and no column list only. Every UPDATE of students
--     carries its old and new rows to the function, which acts only when a row entered or left
--     "ACTIVE and not deleted" (a change of a name, a status between two inactive ones, writes
--     nothing, and counts nothing); then it counts each institute's students once.
--   * The DELETE trigger (the review of #217, round 1, N6): students are not deleted in use (a
--     student is deactivated, or soft-deleted with deleted_at), but jantrik_app may delete them,
--     and "no code path does" is no rule the database keeps. A delete of rows that were ACTIVE
--     and not deleted records the count before it (after + those rows). The exit's purge (X2b)
--     deletes them when the institute is no longer covered: billing_student_days_covered refuses
--     one whose leaving has started (an admin's exit from the day it is recorded, or any exit the
--     purge has begun, deleted_at), so neither the trigger nor the job writes a day, or re-creates
--     one, while the purge removes rows. The days are kept with the ledger after it
--     (JANTRIK_ACCOUNTS), so no tenants delete meets them.
--   * The function is a definer owned by jantrik_platform, the role that writes the days (as the
--     job's platform_system_record_student_days), search_path pinned, EXECUTE revoked from PUBLIC
--     and granted to no login (a trigger function cannot be called directly anyway). It takes each
--     institute from the statement's rows, which RLS checked as they were written (or a trusted
--     definer did), and never reads the context: a seed or a job may write students too, and
--     jantrik_platform reads every institute's students (platform_read).
--   * The day is the transaction's Asia/Dhaka date (now()).
-- Cost: a statement whose rows change no one's activity reads only its own transition rows; one
-- that does adds, per institute, the cover check (the tenants row, its exits), one count of its
-- students (students_tenant_id_status_idx: it grows with the institute), one look at the day's
-- largest count (the days' index), and a row only when the day's count rises (student-days.test.ts
-- times 1,000 one-row inserts, the plan gives the numbers).

CREATE FUNCTION billing_students_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_day date := (now() AT TIME ZONE 'Asia/Dhaka')::date;
  r record;
  v_after integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Rows inserted active only raise the count: before = after − entered, so the peak is after.
    FOR r IN SELECT n.tenant_id, count(*)::int AS entered, 0 AS left_n
             FROM new_rows n
             WHERE n.status = 'ACTIVE' AND n.deleted_at IS NULL
             GROUP BY n.tenant_id
             ORDER BY n.tenant_id
    LOOP
      IF public.billing_student_days_covered(r.tenant_id) THEN
        v_after := public.billing_active_students(r.tenant_id);
        PERFORM public.billing_add_student_day(r.tenant_id, v_day, 'CHANGE',
                                               greatest(v_after, v_after - r.entered + r.left_n));
      END IF;
    END LOOP;
  ELSIF TG_OP = 'DELETE' THEN
    -- Rows deleted while active only lower the count: before = after + left, the peak.
    FOR r IN SELECT o.tenant_id, 0 AS entered, count(*)::int AS left_n
             FROM old_rows o
             WHERE o.status = 'ACTIVE' AND o.deleted_at IS NULL
             GROUP BY o.tenant_id
             ORDER BY o.tenant_id
    LOOP
      IF public.billing_student_days_covered(r.tenant_id) THEN
        v_after := public.billing_active_students(r.tenant_id);
        PERFORM public.billing_add_student_day(r.tenant_id, v_day, 'CHANGE',
                                               greatest(v_after, v_after - r.entered + r.left_n));
      END IF;
    END LOOP;
  ELSE
    -- Each row that entered "ACTIVE and not deleted" counts for its new institute, each that left
    -- it for its old one (a student's institute never changes; counted apart all the same).
    FOR r IN SELECT x.tenant_id, sum(x.entered)::int AS entered, sum(x.left_n)::int AS left_n
             FROM (SELECT n.tenant_id, 1 AS entered, 0 AS left_n
                   FROM new_rows n JOIN old_rows o ON o.id = n.id
                   WHERE n.status = 'ACTIVE' AND n.deleted_at IS NULL
                     AND NOT (o.status = 'ACTIVE' AND o.deleted_at IS NULL
                              AND o.tenant_id = n.tenant_id)
                   UNION ALL
                   SELECT o.tenant_id, 0, 1
                   FROM old_rows o JOIN new_rows n ON n.id = o.id
                   WHERE o.status = 'ACTIVE' AND o.deleted_at IS NULL
                     AND NOT (n.status = 'ACTIVE' AND n.deleted_at IS NULL
                              AND n.tenant_id = o.tenant_id)) x
             GROUP BY x.tenant_id
             ORDER BY x.tenant_id
    LOOP
      IF public.billing_student_days_covered(r.tenant_id) THEN
        v_after := public.billing_active_students(r.tenant_id);
        PERFORM public.billing_add_student_day(r.tenant_id, v_day, 'CHANGE',
                                               greatest(v_after, v_after - r.entered + r.left_n));
      END IF;
    END LOOP;
  END IF;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION billing_students_changed() FROM PUBLIC;

-- The triggers are made while the migration's role still owns the function (CREATE TRIGGER needs
-- EXECUTE on it, which nobody but its owner keeps); a trigger runs its function without asking
-- for EXECUTE again, so it may then pass to jantrik_platform.
CREATE TRIGGER students_student_days_insert
  AFTER INSERT ON students
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION billing_students_changed();

CREATE TRIGGER students_student_days_update
  AFTER UPDATE ON students
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION billing_students_changed();

CREATE TRIGGER students_student_days_delete
  AFTER DELETE ON students
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION billing_students_changed();

ALTER FUNCTION billing_students_changed() OWNER TO jantrik_platform;
