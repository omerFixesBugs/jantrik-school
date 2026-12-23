-- CreateEnum
CREATE TYPE "omr_key_source" AS ENUM ('TYPED', 'PAPER');

-- CreateEnum
CREATE TYPE "omr_scan_source" AS ENUM ('TYPED', 'CSV', 'CAMERA');

-- CreateTable
CREATE TABLE "omr_keys" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "exam_subject_id" UUID NOT NULL,
    "part_key" TEXT NOT NULL,
    "set_code" TEXT NOT NULL,
    "question_count" SMALLINT NOT NULL,
    "answers" SMALLINT[],
    "source" "omr_key_source" NOT NULL DEFAULT 'TYPED',
    "updated_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "omr_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "omr_scans" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "exam_id" UUID NOT NULL,
    "exam_subject_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "part_key" TEXT NOT NULL,
    "set_code" TEXT NOT NULL,
    "answers" SMALLINT[],
    "source" "omr_scan_source" NOT NULL,
    "entered_by_id" UUID NOT NULL,
    "confirmed_at" TIMESTAMPTZ(3),
    "confirmed_by_id" UUID,
    "score_h" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "omr_scans_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "omr_keys_tenant_id_id_key" ON "omr_keys"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "omr_keys_tenant_id_exam_subject_id_part_key_set_code_key" ON "omr_keys"("tenant_id", "exam_subject_id", "part_key", "set_code");

-- CreateIndex
CREATE INDEX "omr_scans_tenant_id_exam_subject_id_part_key_idx" ON "omr_scans"("tenant_id", "exam_subject_id", "part_key");

-- CreateIndex
CREATE INDEX "omr_scans_tenant_id_exam_id_student_id_idx" ON "omr_scans"("tenant_id", "exam_id", "student_id");

-- CreateIndex
CREATE UNIQUE INDEX "omr_scans_tenant_id_id_key" ON "omr_scans"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "omr_scans_confirmed" ON "omr_scans"("tenant_id", "exam_subject_id", "part_key", "student_id") WHERE (confirmed_at IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "omr_scans_pending" ON "omr_scans"("tenant_id", "exam_subject_id", "part_key", "student_id") WHERE (confirmed_at IS NULL);

-- AddForeignKey
ALTER TABLE "omr_keys" ADD CONSTRAINT "omr_keys_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "omr_keys" ADD CONSTRAINT "omr_keys_tenant_id_exam_subject_id_fkey" FOREIGN KEY ("tenant_id", "exam_subject_id") REFERENCES "exam_subjects"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "omr_keys" ADD CONSTRAINT "omr_keys_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "omr_scans" ADD CONSTRAINT "omr_scans_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "omr_scans" ADD CONSTRAINT "omr_scans_tenant_id_exam_subject_id_exam_id_fkey" FOREIGN KEY ("tenant_id", "exam_subject_id", "exam_id") REFERENCES "exam_subjects"("tenant_id", "id", "exam_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "omr_scans" ADD CONSTRAINT "omr_scans_tenant_id_exam_id_student_id_fkey" FOREIGN KEY ("tenant_id", "exam_id", "student_id") REFERENCES "exam_candidates"("tenant_id", "exam_id", "student_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "omr_scans" ADD CONSTRAINT "omr_scans_entered_by_id_fkey" FOREIGN KEY ("entered_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "omr_scans" ADD CONSTRAINT "omr_scans_confirmed_by_id_fkey" FOREIGN KEY ("confirmed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───── Hand-written (exam tools part 3a, docs/plans/exam-tools.md → 2 → 3a) ─────

-- ───────────────────────────── RLS ─────────────────────────────
ALTER TABLE omr_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE omr_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON omr_keys
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE omr_scans ENABLE ROW LEVEL SECURITY;
ALTER TABLE omr_scans FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON omr_scans
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- A key is typed or copied and changed whole; its exam subject, part and set never change. No
-- DELETE: it goes only with its exam subject (the CASCADE runs as the table's owner).
GRANT SELECT, INSERT ON omr_keys TO jantrik_app;
GRANT UPDATE (question_count, answers, source, updated_by_id, updated_at) ON omr_keys TO jantrik_app;
-- A student's answers are replaced by a later confirm (ET-3a.4), their mark by a re-score
-- (ET-3a.11); the exam subject, the student and the part never change. No DELETE: like the marks
-- they were written into.
GRANT SELECT, INSERT ON omr_scans TO jantrik_app;
GRANT UPDATE (set_code, answers, source, entered_by_id, confirmed_at, confirmed_by_id, score_h,
  updated_at) ON omr_scans TO jantrik_app;

-- ───────────────────────────── CHECKs ─────────────────────────────
-- Sets A–D (ক–ঘ, ET-3a.1); a part's key as the exam subject's parts have it; arrays of one
-- dimension with no NULL, wrapped in COALESCE so a NULL or an empty array fails instead of passing
-- as unknown.
ALTER TABLE omr_keys
  ADD CONSTRAINT omr_keys_set_code CHECK (set_code IN ('A', 'B', 'C', 'D')),
  ADD CONSTRAINT omr_keys_part_key
    CHECK (char_length(part_key) BETWEEN 1 AND 40 AND part_key = btrim(part_key)),
  -- 1–100 questions (ET-3), one option 0–3 each.
  ADD CONSTRAINT omr_keys_answers CHECK (question_count BETWEEN 1 AND 100 AND COALESCE(
    array_ndims(answers) = 1 AND cardinality(answers) = question_count
      AND array_position(answers, NULL) IS NULL AND answers <@ '{0,1,2,3}'::smallint[], false));
ALTER TABLE omr_scans
  ADD CONSTRAINT omr_scans_set_code CHECK (set_code IN ('A', 'B', 'C', 'D')),
  ADD CONSTRAINT omr_scans_part_key
    CHECK (char_length(part_key) BETWEEN 1 AND 40 AND part_key = btrim(part_key)),
  -- 1–100 answers: an option 0–3, −1 blank, −2 more than one.
  ADD CONSTRAINT omr_scans_answers CHECK (COALESCE(
    array_ndims(answers) = 1 AND cardinality(answers) BETWEEN 1 AND 100
      AND array_position(answers, NULL) IS NULL AND answers <@ '{-2,-1,0,1,2,3}'::smallint[], false)),
  -- Confirmed exactly with who confirmed it.
  ADD CONSTRAINT omr_scans_confirmed_by CHECK ((confirmed_at IS NULL) = (confirmed_by_id IS NULL)),
  -- Confirmed exactly with the MCQ mark it wrote (hundredths, ET-3a.11); pending: none yet.
  ADD CONSTRAINT omr_scans_score
    CHECK ((confirmed_at IS NULL) = (score_h IS NULL) AND COALESCE(score_h >= 0, true));
