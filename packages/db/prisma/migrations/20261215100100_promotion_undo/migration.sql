-- Undoing a whole promotion run (workload item e, docs/promotion.md): who undid it and when, and
-- the one exception to "an applied row never changes": while its run is UNDOING.

-- AlterTable
ALTER TABLE "promotion_runs" ADD COLUMN "undone_at" TIMESTAMPTZ(3),
ADD COLUMN "undone_by_id" UUID;

-- AddForeignKey
ALTER TABLE "promotion_runs" ADD CONSTRAINT "promotion_runs_undone_by_id_fkey" FOREIGN KEY ("undone_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Both or neither.
ALTER TABLE promotion_runs
  ADD CONSTRAINT promotion_runs_undone CHECK ((undone_at IS NULL) = (undone_by_id IS NULL));

GRANT UPDATE (undone_at, undone_by_id) ON promotion_runs TO jantrik_app;

-- Applied rows stay as they are, except while their run is being undone: the undo sets the run
-- UNDOING, puts its rows back to pending and sets it DRAFT again, all in one transaction (so no
-- other transaction ever sees UNDOING). Still restrictive, so it holds with tenant_isolation; the
-- sub-select reads promotion_runs under its own tenant policy (another table: no recursion).
DROP POLICY promotion_rows_update_pending ON promotion_run_students;
CREATE POLICY promotion_rows_update_pending ON promotion_run_students
  AS RESTRICTIVE FOR UPDATE
  USING (
    applied_at IS NULL
    OR EXISTS (
      SELECT 1 FROM promotion_runs r
      WHERE r.tenant_id = promotion_run_students.tenant_id
        AND r.id = promotion_run_students.run_id
        AND r.status = 'UNDOING'
    )
  )
  WITH CHECK (true);
