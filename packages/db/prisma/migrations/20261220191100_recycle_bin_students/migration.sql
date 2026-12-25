-- The owner's decisions of 20 Dec 2026 on the recycle bin (docs/plans/phase2.md → "The owner's
-- decisions of 20 Dec 2026" → 7a, replacing P2-7a.8; docs/recycle-bin.md → Students): a deactivated
-- student joins the bin. "Deactivate" (POST /students/:id/deactivate) keeps an item of this kind
-- holding what it changed (the status before, the released rolls), never the student's rows: the
-- row stays, so the item's snapshot has no tables, and its purge removes only the item.
-- One enum value; no table, column, policy, grant or function changes (the restrictive policy
-- recycle_bin_purge_only and the update guard hold every kind alike). The value is not used here:
-- PostgreSQL lets a new enum value be used only after the transaction that added it commits.

-- AlterEnum
ALTER TYPE "recycle_bin_kind" ADD VALUE 'STUDENT';
