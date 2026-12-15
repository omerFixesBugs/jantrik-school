-- Undoing a whole promotion run (workload item e): the status a run has only inside the undo's
-- transaction. A separate migration because a value added with ALTER TYPE cannot be used in the
-- same transaction (the next migration's policy uses it).
ALTER TYPE "promotion_run_status" ADD VALUE 'UNDOING';
