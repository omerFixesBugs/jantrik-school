-- Question papers (phase 2 item 2b, P2-2.16 and P2-2.18): the seed of a paper's MCQ sets is kept
-- on the paper, with what its MCQs were, so a re-lock of the same MCQs after an unlock makes the
-- same sets (and the copies already printed keep their key). Not a secret: the sets it makes are
-- in question_paper_sets, which the same staff read.

-- AlterTable
ALTER TABLE "question_papers" ADD COLUMN     "seed_mcqs" TEXT,
ADD COLUMN     "set_seed" TEXT;

-- ───────────────────────────── Grants ─────────────────────────────
-- The lock writes both; an unlock keeps them.
GRANT UPDATE (set_seed, seed_mcqs) ON question_papers TO jantrik_app;

-- ───────────────────────────── CHECKs ─────────────────────────────
-- Both or neither; never empty, never long.
ALTER TABLE question_papers
  ADD CONSTRAINT question_papers_seed
    CHECK ((set_seed IS NULL) = (seed_mcqs IS NULL)
      AND (set_seed IS NULL OR char_length(set_seed) BETWEEN 1 AND 200)
      AND (seed_mcqs IS NULL OR char_length(seed_mcqs) BETWEEN 1 AND 200));
