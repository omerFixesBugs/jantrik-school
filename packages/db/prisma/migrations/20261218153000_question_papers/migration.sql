-- Phase 2 item 2b (docs/plans/phase2.md → Item 2 → 2b; docs/plans/exam-tools.md part 1): question
-- papers, their items and their MCQ sets. No policy, grant, column or function of an existing table
-- changes; exam_subjects and questions each gain one unique index (their ids are unique already),
-- which the new tables' composite keys point at.
-- CreateEnum
CREATE TYPE "question_paper_status" AS ENUM ('DRAFT', 'LOCKED');

-- CreateTable
CREATE TABLE "question_papers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "exam_id" UUID NOT NULL,
    "exam_subject_id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'bn',
    "mcq_minutes" INTEGER,
    "cq_minutes" INTEGER,
    "instructions" TEXT,
    "cq_answer_count" INTEGER,
    "covered_parts" TEXT[],
    "set_count" INTEGER NOT NULL DEFAULT 4,
    "status" "question_paper_status" NOT NULL DEFAULT 'DRAFT',
    "locked_at" TIMESTAMPTZ(3),
    "locked_by_id" UUID,
    "created_by_id" UUID NOT NULL,
    "updated_by_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "question_papers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "question_paper_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "paper_id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,
    "question_id" UUID NOT NULL,
    "section" "question_kind" NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "marks" INTEGER NOT NULL,
    "content" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "question_paper_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "question_paper_sets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "paper_id" UUID NOT NULL,
    "set_code" TEXT NOT NULL,
    "seed" TEXT,
    "item_order" JSONB NOT NULL,
    "option_orders" JSONB NOT NULL,
    "answers" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "question_paper_sets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "question_papers_tenant_id_exam_subject_id_idx" ON "question_papers"("tenant_id", "exam_subject_id");

-- CreateIndex
CREATE UNIQUE INDEX "question_papers_tenant_id_id_key" ON "question_papers"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "question_papers_tenant_id_id_subject_id_key" ON "question_papers"("tenant_id", "id", "subject_id");

-- CreateIndex
CREATE INDEX "question_paper_items_tenant_id_question_id_idx" ON "question_paper_items"("tenant_id", "question_id");

-- CreateIndex
CREATE UNIQUE INDEX "question_paper_items_tenant_id_id_key" ON "question_paper_items"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "question_paper_items_tenant_id_paper_id_question_id_key" ON "question_paper_items"("tenant_id", "paper_id", "question_id");

-- CreateIndex
CREATE UNIQUE INDEX "question_paper_sets_tenant_id_id_key" ON "question_paper_sets"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "question_paper_sets_tenant_id_paper_id_set_code_key" ON "question_paper_sets"("tenant_id", "paper_id", "set_code");

-- CreateIndex
CREATE UNIQUE INDEX "exam_subjects_tenant_id_id_exam_id_subject_id_key" ON "exam_subjects"("tenant_id", "id", "exam_id", "subject_id");

-- CreateIndex
CREATE UNIQUE INDEX "questions_tenant_id_id_subject_id_kind_key" ON "questions"("tenant_id", "id", "subject_id", "kind");

-- AddForeignKey
ALTER TABLE "question_papers" ADD CONSTRAINT "question_papers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "question_papers" ADD CONSTRAINT "question_papers_tenant_id_exam_subject_id_exam_id_subject__fkey" FOREIGN KEY ("tenant_id", "exam_subject_id", "exam_id", "subject_id") REFERENCES "exam_subjects"("tenant_id", "id", "exam_id", "subject_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "question_papers" ADD CONSTRAINT "question_papers_locked_by_id_fkey" FOREIGN KEY ("locked_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "question_papers" ADD CONSTRAINT "question_papers_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "question_papers" ADD CONSTRAINT "question_papers_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "question_paper_items" ADD CONSTRAINT "question_paper_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "question_paper_items" ADD CONSTRAINT "question_paper_items_tenant_id_paper_id_subject_id_fkey" FOREIGN KEY ("tenant_id", "paper_id", "subject_id") REFERENCES "question_papers"("tenant_id", "id", "subject_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "question_paper_items" ADD CONSTRAINT "question_paper_items_tenant_id_question_id_subject_id_sect_fkey" FOREIGN KEY ("tenant_id", "question_id", "subject_id", "section") REFERENCES "questions"("tenant_id", "id", "subject_id", "kind") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "question_paper_sets" ADD CONSTRAINT "question_paper_sets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "question_paper_sets" ADD CONSTRAINT "question_paper_sets_tenant_id_paper_id_fkey" FOREIGN KEY ("tenant_id", "paper_id") REFERENCES "question_papers"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- ───── Hand-written (phase 2 item 2b, docs/plans/phase2.md → Item 2 → 2b) ─────

-- ───────────────────────────── RLS ─────────────────────────────
ALTER TABLE question_papers ENABLE ROW LEVEL SECURITY;
ALTER TABLE question_papers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON question_papers
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE question_paper_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE question_paper_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON question_paper_items
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE question_paper_sets ENABLE ROW LEVEL SECURITY;
ALTER TABLE question_paper_sets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON question_paper_sets
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- A paper's details, status and lock change; its exam subject, subject and creator never do. A
-- draft may be deleted (P2-2.21; its items and sets go with it); the service refuses a locked one.
GRANT SELECT, INSERT, DELETE ON question_papers TO jantrik_app;
GRANT UPDATE (title, language, mcq_minutes, cq_minutes, instructions, cq_answer_count,
  covered_parts, set_count, status, locked_at, locked_by_id, updated_by_id, version, updated_at)
  ON question_papers TO jantrik_app;
-- A draft's list is saved whole (deleted and inserted); the lock writes each item's copy of its
-- question and its marks, an unlock clears the copy. The paper, question and section never change.
GRANT SELECT, INSERT, DELETE ON question_paper_items TO jantrik_app;
GRANT UPDATE (marks, content, updated_at) ON question_paper_items TO jantrik_app;
-- Sets are made by the lock and removed by an unlock, never changed.
GRANT SELECT, INSERT, DELETE ON question_paper_sets TO jantrik_app;

-- ───────────────────────────── CHECKs ─────────────────────────────
-- Plain text as the question bank's (P2-2.3): no control character (a line break and a tab only in
-- the instructions) and no direction override; trimmed; something besides spaces.
ALTER TABLE question_papers
  ADD CONSTRAINT question_papers_title
    CHECK (char_length(title) BETWEEN 1 AND 200 AND title = btrim(title) AND title ~ '\S'
      AND title !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'),
  ADD CONSTRAINT question_papers_instructions
    CHECK (instructions IS NULL OR (char_length(instructions) BETWEEN 1 AND 2000
      AND instructions = btrim(instructions, E' \t\n') AND instructions ~ '\S'
      AND instructions !~ '[\u0001-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')),
  ADD CONSTRAINT question_papers_language CHECK (language IN ('bn', 'en')),
  ADD CONSTRAINT question_papers_minutes
    CHECK ((mcq_minutes IS NULL OR mcq_minutes BETWEEN 1 AND 600)
      AND (cq_minutes IS NULL OR cq_minutes BETWEEN 1 AND 600)),
  ADD CONSTRAINT question_papers_cq_answer_count
    CHECK (cq_answer_count IS NULL OR cq_answer_count BETWEEN 1 AND 100),
  -- 1–20 part keys, none NULL or empty (whether each is the exam subject's is the API's check).
  ADD CONSTRAINT question_papers_covered_parts
    CHECK (COALESCE(cardinality(covered_parts), 0) BETWEEN 1 AND 20
      AND array_position(covered_parts, NULL) IS NULL AND NOT ('' = ANY (covered_parts))),
  ADD CONSTRAINT question_papers_set_count CHECK (set_count BETWEEN 1 AND 4),
  -- LOCKED exactly when it has a lock time, and a lock time exactly with who locked it.
  ADD CONSTRAINT question_papers_locked
    CHECK ((status = 'LOCKED') = (locked_at IS NOT NULL)
      AND (locked_at IS NULL) = (locked_by_id IS NULL)),
  ADD CONSTRAINT question_papers_version CHECK (version >= 1);

ALTER TABLE question_paper_items
  ADD CONSTRAINT question_paper_items_sort_order CHECK (sort_order BETWEEN 0 AND 199),
  ADD CONSTRAINT question_paper_items_marks CHECK (marks BETWEEN 1 AND 100),
  ADD CONSTRAINT question_paper_items_content
    CHECK (content IS NULL OR jsonb_typeof(content) = 'object');

-- A set: its code, the seed exactly when it is shuffled (every set but ক), and three arrays of one
-- length, the key's places 0–3 (the option orders' path is strict: lax mode would look inside each
-- one). COALESCE and CASE as the bank's shape CHECK: a NULL or a scalar fails instead of passing as
-- unknown or raising.
ALTER TABLE question_paper_sets
  ADD CONSTRAINT question_paper_sets_set_code CHECK (set_code IN ('ক', 'খ', 'গ', 'ঘ')),
  ADD CONSTRAINT question_paper_sets_seed
    CHECK ((set_code = 'ক') = (seed IS NULL) AND (seed IS NULL OR char_length(seed) BETWEEN 1 AND 200)),
  ADD CONSTRAINT question_paper_sets_shape CHECK (COALESCE(
    CASE WHEN jsonb_typeof(item_order) = 'array' AND jsonb_typeof(option_orders) = 'array'
        AND jsonb_typeof(answers) = 'array'
      THEN jsonb_array_length(item_order) = jsonb_array_length(option_orders)
        AND jsonb_array_length(item_order) = jsonb_array_length(answers)
        AND NOT jsonb_path_exists(item_order, '$[*] ? (@.type() != "string")')
        AND NOT jsonb_path_exists(option_orders, 'strict $[*] ? (@.type() != "array" || @.size() != 4)')
        AND NOT jsonb_path_exists(answers, '$[*] ? (@.type() != "number" || @ < 0 || @ > 3 || @.floor() != @)')
    END, false));
