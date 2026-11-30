-- CreateEnum
CREATE TYPE "fee_head_audience" AS ENUM ('ALL', 'BOARDERS', 'MEAL_PLAN');

-- AlterTable
ALTER TABLE "fee_heads" ADD COLUMN     "audience" "fee_head_audience" NOT NULL DEFAULT 'ALL',
ADD COLUMN     "meal_plan_id" UUID;

-- AddForeignKey
ALTER TABLE "fee_heads" ADD CONSTRAINT "fee_heads_tenant_id_meal_plan_id_fkey" FOREIGN KEY ("tenant_id", "meal_plan_id") REFERENCES "meal_plans"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───────────── Hand-written: the audience rules and the paid-due guard (docs/boarding.md) ─────────────
-- Every existing head gets audience ALL (the column's default; no backfill, so no row is
-- rewritten and no existing due changes): ALL is today's behaviour exactly. The two CHECKs hold
-- for every existing row (ALL, no meal plan). fee_heads keeps its table-level grants; the audience
-- and the plan are fixed by a trigger instead of column grants (MB-12), so no existing grant of
-- fee_heads changes.

-- MB-14: boarding and meal heads are monthly; a meal head names its plan and only a meal head does.
ALTER TABLE fee_heads
  ADD CONSTRAINT fee_heads_audience_monthly CHECK (audience = 'ALL' OR frequency = 'MONTHLY'),
  ADD CONSTRAINT fee_heads_audience_meal_plan CHECK ((audience = 'MEAL_PLAN') = (meal_plan_id IS NOT NULL));

-- MB-12: a head's audience and plan never change once created (a wrong one is deactivated and a
-- new head made), for every role, the owner's too.
CREATE FUNCTION fee_heads_audience_fixed() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.audience IS DISTINCT FROM OLD.audience OR NEW.meal_plan_id IS DISTINCT FROM OLD.meal_plan_id THEN
    RAISE EXCEPTION 'FEE_HEAD_AUDIENCE_FIXED: who a fee head charges never changes'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION fee_heads_audience_fixed() FROM PUBLIC;
CREATE TRIGGER fee_heads_audience_fixed
  BEFORE UPDATE ON fee_heads
  FOR EACH ROW EXECUTE FUNCTION fee_heads_audience_fixed();

-- MB-7, the safety net: when a seat (a membership) ends, no boarding (meal) due of that student
-- with money paid on it may be left without a seat (a membership) on its due date. Checked at
-- commit (a deferred constraint trigger), so a room change (end on the 14th, the next seat from
-- the 15th, one transaction) passes. The service refuses first (409 PAID_BOARDING_DUE) under the
-- student's fee lock and cancels the unpaid ones; this only refuses what it let through. Money is
-- never silently orphaned: the office voids the payment first, consciously.
CREATE FUNCTION boarding_allotments_paid_dues_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.to_date IS NULL THEN
    RETURN NULL;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.fee_dues d JOIN public.fee_heads h ON h.id = d.fee_head_id
    WHERE d.student_id = NEW.student_id AND h.audience = 'BOARDERS' AND d.status = 'OPEN'
      AND (d.paid_principal_paisa > 0 OR d.paid_fine_paisa > 0)
      AND d.due_date > NEW.to_date
      AND NOT EXISTS (SELECT 1 FROM public.boarding_allotments a
                      WHERE a.student_id = d.student_id AND a.from_date <= d.due_date
                        AND (a.to_date IS NULL OR a.to_date >= d.due_date))) THEN
    RAISE EXCEPTION 'BOARDING_PAID_DUE: a paid boarding due would have no seat on its due date'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION boarding_allotments_paid_dues_guard() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER boarding_allotments_paid_dues_guard
  AFTER UPDATE ON boarding_allotments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION boarding_allotments_paid_dues_guard();

CREATE FUNCTION meal_plan_members_paid_dues_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.to_date IS NULL THEN
    RETURN NULL;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.fee_dues d JOIN public.fee_heads h ON h.id = d.fee_head_id
    WHERE d.student_id = NEW.student_id AND h.audience = 'MEAL_PLAN'
      AND h.meal_plan_id = NEW.meal_plan_id AND d.status = 'OPEN'
      AND (d.paid_principal_paisa > 0 OR d.paid_fine_paisa > 0)
      AND d.due_date > NEW.to_date
      AND NOT EXISTS (SELECT 1 FROM public.meal_plan_members m
                      WHERE m.student_id = d.student_id AND m.meal_plan_id = h.meal_plan_id
                        AND m.from_date <= d.due_date
                        AND (m.to_date IS NULL OR m.to_date >= d.due_date))) THEN
    RAISE EXCEPTION 'MEAL_PLAN_PAID_DUE: a paid meal due would have no membership on its due date'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION meal_plan_members_paid_dues_guard() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER meal_plan_members_paid_dues_guard
  AFTER UPDATE ON meal_plan_members
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION meal_plan_members_paid_dues_guard();
