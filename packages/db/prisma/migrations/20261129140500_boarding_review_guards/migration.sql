-- Madrasa pack 2b, money review round 1 of #55: the boarding triggers again (CREATE OR REPLACE, same
-- names and signatures; still plain invoker plpgsql with a pinned search_path, RLS applies inside).
--
-- - Item 2: the paid-due guards test the audience day (the due date, never past the last day of
--   the due's month: packages/shared fees.ts `audienceDay`), as the planner and the fees service.
-- - Item 3: under REPEATABLE READ (or SERIALIZABLE) a row lock does not make a later read see what
--   the other transaction committed. A new seat therefore writes its room's row (UPDATE … SET
--   updated_at = updated_at), so a concurrent seat, closing or capacity cut of that room fails with
--   a serialization error instead of passing unseen; a new membership writes its plan's row
--   likewise. The per-student rules (one seat, one plan at a time) cannot be made safe that way, so
--   they run only under READ COMMITTED and refuse otherwise with SQLSTATE 40001 (retry), as 2a's
--   TrxId check. The API always runs READ COMMITTED.
-- - Item 4: a meal plan closes only when nobody is on it from today (the institute's timezone) on.
-- - Item 6: the paid-due guards take the student's fee lock (the key of fee-locks.ts
--   lockStudentFees) and lock the dues they look at FOR SHARE, so a payment in flight is waited for.
-- - Item 7: the advisory lock keys name the institute, as fees' do.
-- - Item 8: an end is made once: ending an ended seat or membership again on the same day is refused.

-- ───────────────────────────── New seats ─────────────────────────────
CREATE OR REPLACE FUNCTION boarding_allotments_insert_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_capacity int;
  v_active boolean;
  v_peak bigint;
BEGIN
  IF NEW.to_date IS NOT NULL OR NEW.end_reason IS NOT NULL OR NEW.ended_by_id IS NOT NULL
     OR NEW.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'BOARDING_CREATED_OPEN: a seat is created open, then ended'
      USING ERRCODE = 'check_violation';
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'BOARDING_READ_COMMITTED: a seat is given under READ COMMITTED only; retry'
      USING ERRCODE = 'serialization_failure';
  END IF;
  -- The student first, then the room: every writer takes them in this order.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'boarding-student:' || NEW.tenant_id::text || ':' || NEW.student_id::text, 0));
  UPDATE public.boarding_rooms SET updated_at = updated_at WHERE id = NEW.room_id
  RETURNING capacity, is_active INTO v_capacity, v_active;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF NOT v_active THEN
    RAISE EXCEPTION 'BOARDING_ROOM_INACTIVE: this room is closed' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.boarding_allotments a
             WHERE a.student_id = NEW.student_id
               AND (a.to_date IS NULL OR (a.to_date >= a.from_date AND a.to_date >= NEW.from_date))) THEN
    RAISE EXCEPTION 'BOARDING_SEAT_OVERLAP: the student already holds a seat then'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.seat_label IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.boarding_allotments a
       WHERE a.room_id = NEW.room_id AND a.seat_label = NEW.seat_label
         AND (a.to_date IS NULL OR (a.to_date >= a.from_date AND a.to_date >= NEW.from_date))) THEN
    RAISE EXCEPTION 'BOARDING_SEAT_TAKEN: another student holds this seat then'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(max(held), 0) INTO v_peak FROM (
    SELECT (SELECT count(*) FROM public.boarding_allotments a
            WHERE a.room_id = NEW.room_id AND a.from_date <= p.day
              AND (a.to_date IS NULL OR a.to_date >= p.day)) AS held
    FROM (SELECT NEW.from_date AS day
          UNION SELECT a.from_date FROM public.boarding_allotments a
                WHERE a.room_id = NEW.room_id AND a.from_date > NEW.from_date) p) x;
  IF v_peak >= v_capacity THEN
    RAISE EXCEPTION 'BOARDING_ROOM_FULL: the room would hold more than its capacity'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

-- ───────────────────────────── New memberships ─────────────────────────────
CREATE OR REPLACE FUNCTION meal_plan_members_insert_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_active boolean;
BEGIN
  IF NEW.to_date IS NOT NULL OR NEW.end_reason IS NOT NULL OR NEW.ended_by_id IS NOT NULL
     OR NEW.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'BOARDING_CREATED_OPEN: a membership is created open, then ended'
      USING ERRCODE = 'check_violation';
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'BOARDING_READ_COMMITTED: a membership is made under READ COMMITTED only; retry'
      USING ERRCODE = 'serialization_failure';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'meal-member:' || NEW.tenant_id::text || ':' || NEW.student_id::text, 0));
  -- The plan's row is written, so a concurrent closing of the plan waits for this (and sees it).
  UPDATE public.meal_plans SET updated_at = updated_at WHERE id = NEW.meal_plan_id
  RETURNING is_active INTO v_active;
  IF FOUND AND NOT v_active THEN
    RAISE EXCEPTION 'MEAL_PLAN_INACTIVE: this meal plan is closed' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.meal_plan_members m
             WHERE m.student_id = NEW.student_id
               AND (m.to_date IS NULL OR (m.to_date >= m.from_date AND m.to_date >= NEW.from_date))) THEN
    RAISE EXCEPTION 'MEAL_PLAN_OVERLAP: the student is already on a meal plan then'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

-- ───────────────────────────── Ends ─────────────────────────────
-- Only the end changes, only earlier, and once per day: ending an ended row again on the same day
-- (another reason, another person) is refused, so the record of who ended it and why stays.
CREATE OR REPLACE FUNCTION boarding_ranges_end_only() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_end_columns text[] := ARRAY['to_date', 'end_reason', 'ended_by_id', 'ended_at', 'updated_at'];
BEGIN
  IF (to_jsonb(NEW) - v_end_columns) IS DISTINCT FROM (to_jsonb(OLD) - v_end_columns) THEN
    RAISE EXCEPTION 'BOARDING_FIXED: only the end of a seat or a membership changes'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.to_date IS NOT NULL AND (NEW.to_date IS NULL OR NEW.to_date > OLD.to_date) THEN
    RAISE EXCEPTION 'BOARDING_END_EARLIER_ONLY: an end only moves earlier'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.to_date IS NOT NULL AND NEW.to_date = OLD.to_date
     AND (NEW.end_reason IS DISTINCT FROM OLD.end_reason
          OR NEW.ended_by_id IS DISTINCT FROM OLD.ended_by_id
          OR NEW.ended_at IS DISTINCT FROM OLD.ended_at) THEN
    RAISE EXCEPTION 'BOARDING_ALREADY_ENDED: this already ends on that day'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

-- ───────────────────────────── Meal plans ─────────────────────────────
CREATE OR REPLACE FUNCTION meal_plans_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_today date;
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id THEN
    RAISE EXCEPTION 'MEAL_PLAN_FIXED: a meal plan stays in its institute'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.is_active AND NOT NEW.is_active THEN
    SELECT (now() AT TIME ZONE t.timezone)::date INTO v_today FROM public.tenants t
    WHERE t.id = NEW.tenant_id;
    v_today := coalesce(v_today, current_date);
    IF EXISTS (SELECT 1 FROM public.meal_plan_members m
               WHERE m.meal_plan_id = NEW.id
                 AND (m.to_date IS NULL OR (m.to_date >= m.from_date AND m.to_date >= v_today))) THEN
      RAISE EXCEPTION 'MEAL_PLAN_IN_USE: students are on this meal plan'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- ───────────────────────────── The paid-due guards ─────────────────────────────
-- At commit (deferred): an end may not leave an open due with money on it, whose audience day is
-- after the new end, without a seat (a membership of its plan) on that day. The student's fee lock
-- first (a payment through the API holds it), then the candidate dues FOR SHARE (a payment written
-- in another transaction is waited for; under REPEATABLE READ a concurrent one fails this one).
CREATE OR REPLACE FUNCTION boarding_allotments_paid_dues_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.to_date IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'fees:' || NEW.tenant_id::text || ':' || NEW.student_id::text, 0));
  PERFORM 1 FROM public.fee_dues d JOIN public.fee_heads h ON h.id = d.fee_head_id
  WHERE d.student_id = NEW.student_id AND h.audience = 'BOARDERS' AND d.status = 'OPEN'
    AND LEAST(d.due_date, (date_trunc('month', d.period_start) + interval '1 month - 1 day')::date)
        > NEW.to_date
  FOR SHARE OF d;
  IF EXISTS (
    SELECT 1 FROM public.fee_dues d JOIN public.fee_heads h ON h.id = d.fee_head_id
    CROSS JOIN LATERAL (SELECT LEAST(d.due_date,
      (date_trunc('month', d.period_start) + interval '1 month - 1 day')::date) AS day) a
    WHERE d.student_id = NEW.student_id AND h.audience = 'BOARDERS' AND d.status = 'OPEN'
      AND (d.paid_principal_paisa > 0 OR d.paid_fine_paisa > 0)
      AND a.day > NEW.to_date
      AND NOT EXISTS (SELECT 1 FROM public.boarding_allotments s
                      WHERE s.student_id = d.student_id AND s.from_date <= a.day
                        AND (s.to_date IS NULL OR s.to_date >= a.day))) THEN
    RAISE EXCEPTION 'BOARDING_PAID_DUE: a paid boarding due would have no seat on its due date'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION meal_plan_members_paid_dues_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.to_date IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'fees:' || NEW.tenant_id::text || ':' || NEW.student_id::text, 0));
  PERFORM 1 FROM public.fee_dues d JOIN public.fee_heads h ON h.id = d.fee_head_id
  WHERE d.student_id = NEW.student_id AND h.audience = 'MEAL_PLAN'
    AND h.meal_plan_id = NEW.meal_plan_id AND d.status = 'OPEN'
    AND LEAST(d.due_date, (date_trunc('month', d.period_start) + interval '1 month - 1 day')::date)
        > NEW.to_date
  FOR SHARE OF d;
  IF EXISTS (
    SELECT 1 FROM public.fee_dues d JOIN public.fee_heads h ON h.id = d.fee_head_id
    CROSS JOIN LATERAL (SELECT LEAST(d.due_date,
      (date_trunc('month', d.period_start) + interval '1 month - 1 day')::date) AS day) a
    WHERE d.student_id = NEW.student_id AND h.audience = 'MEAL_PLAN'
      AND h.meal_plan_id = NEW.meal_plan_id AND d.status = 'OPEN'
      AND (d.paid_principal_paisa > 0 OR d.paid_fine_paisa > 0)
      AND a.day > NEW.to_date
      AND NOT EXISTS (SELECT 1 FROM public.meal_plan_members m
                      WHERE m.student_id = d.student_id AND m.meal_plan_id = h.meal_plan_id
                        AND m.from_date <= a.day
                        AND (m.to_date IS NULL OR m.to_date >= a.day))) THEN
    RAISE EXCEPTION 'MEAL_PLAN_PAID_DUE: a paid meal due would have no membership on its due date'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
