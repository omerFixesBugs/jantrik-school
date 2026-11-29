-- Madrasa pack 2b, money review round 1 of #55 (item 1, MB-18 changed): a due the boarding module's
-- end cancelled (the seat or the meal plan no longer held its month) no longer keeps its period, so
-- a seat that holds the month again makes it again on the next ledger open or run. An admin's cancel
-- (fees' own) still keeps it: such a due is never made again. A cancelled due still never changes
-- (fee_dues_cancel_final), so the flag is set with the cancel and stays.
--
-- Safe for existing dues: the column is added false for every row (no row rewritten: a constant
-- default), and the new partial unique index covers exactly the rows the old index covered (all of
-- them, as none is cancelled_unheld yet), so the build cannot fail on duplicates. The generator's
-- INSERT ... ON CONFLICT DO NOTHING (no conflict target) keeps working on the partial index.

-- DropIndex
DROP INDEX "fee_dues_tenant_id_student_id_fee_head_id_academic_year_id__key";

-- AlterTable
ALTER TABLE "fee_dues" ADD COLUMN     "cancelled_unheld" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE UNIQUE INDEX "fee_dues_live_period" ON "fee_dues"("tenant_id", "student_id", "fee_head_id", "academic_year_id", "period_key") WHERE (NOT cancelled_unheld);

-- ───────────── Hand-written: the flag only on a cancelled due; the app may set it ─────────────
ALTER TABLE fee_dues
  ADD CONSTRAINT fee_dues_cancelled_unheld CHECK (NOT cancelled_unheld OR status = 'CANCELLED');

GRANT UPDATE (cancelled_unheld) ON fee_dues TO jantrik_app;
