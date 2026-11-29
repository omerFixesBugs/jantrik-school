-- Madrasa pack 1b (docs/hifz.md): the Hifz tracker. A halaqa is a section of a class with
-- tracks_hifz (MP-15); its teachers are the section's teachers. Two tenant tables, both under
-- forced RLS with the wrapped tenant_isolation policy, explicit grants and no DELETE: lessons are
-- voided (MP-19), para states are set back by hand (NOT_STARTED), never deleted. Every write is
-- audited by the API (entities hifz_lesson, hifz_para_status).
-- Review round 1 of #53 (still unmerged, so edited in place): a para keeps the state set by hand
-- apart from the one shown (hand_state, hand_memorized_on), and names only its own student's
-- sabaq (the composite key includes student_id).
-- CreateEnum
CREATE TYPE "hifz_lesson_kind" AS ENUM ('SABAQ', 'SABQI', 'AMUKHTA');

-- CreateEnum
CREATE TYPE "hifz_quality" AS ENUM ('GOOD', 'FAIR', 'WEAK', 'REPEAT');

-- CreateEnum
CREATE TYPE "hifz_para_state" AS ENUM ('NOT_STARTED', 'IN_PROGRESS', 'MEMORIZED');

-- CreateEnum
CREATE TYPE "hifz_lesson_status" AS ENUM ('ACTIVE', 'VOID');

-- AlterTable
ALTER TABLE "class_levels" ADD COLUMN     "tracks_hifz" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "template_class_levels" ADD COLUMN     "tracks_hifz" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "hifz_lessons" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "section_id" UUID NOT NULL,
    "lesson_date" DATE NOT NULL,
    "kind" "hifz_lesson_kind" NOT NULL,
    "para_from" SMALLINT NOT NULL,
    "page_from" SMALLINT,
    "para_to" SMALLINT NOT NULL,
    "page_to" SMALLINT,
    "lines" SMALLINT,
    "quality" "hifz_quality" NOT NULL,
    "mistakes" SMALLINT NOT NULL DEFAULT 0,
    "stumbles" SMALLINT NOT NULL DEFAULT 0,
    "note" TEXT,
    "completes_para" BOOLEAN NOT NULL DEFAULT false,
    "heard_by_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "last_submission_id" UUID NOT NULL,
    "status" "hifz_lesson_status" NOT NULL DEFAULT 'ACTIVE',
    "voided_at" TIMESTAMPTZ(3),
    "voided_by_id" UUID,
    "void_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hifz_lessons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hifz_para_status" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "para" SMALLINT NOT NULL,
    "state" "hifz_para_state" NOT NULL,
    "memorized_on" DATE,
    "weak" BOOLEAN NOT NULL DEFAULT false,
    "hand_state" "hifz_para_state",
    "hand_memorized_on" DATE,
    "completed_by_lesson_id" UUID,
    "updated_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hifz_para_status_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "hifz_lessons_tenant_id_section_id_lesson_date_idx" ON "hifz_lessons"("tenant_id", "section_id", "lesson_date");

-- CreateIndex
CREATE INDEX "hifz_lessons_tenant_id_student_id_lesson_date_idx" ON "hifz_lessons"("tenant_id", "student_id", "lesson_date" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "hifz_lessons_tenant_id_id_key" ON "hifz_lessons"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "hifz_lessons_tenant_id_student_id_id_key" ON "hifz_lessons"("tenant_id", "student_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "hifz_lessons_one_active" ON "hifz_lessons"("tenant_id", "student_id", "lesson_date", "kind") WHERE (status = 'ACTIVE'::hifz_lesson_status);

-- CreateIndex
CREATE INDEX "hifz_para_status_tenant_id_completed_by_lesson_id_idx" ON "hifz_para_status"("tenant_id", "completed_by_lesson_id");

-- CreateIndex
CREATE UNIQUE INDEX "hifz_para_status_tenant_id_id_key" ON "hifz_para_status"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "hifz_para_status_tenant_id_student_id_para_key" ON "hifz_para_status"("tenant_id", "student_id", "para");

-- AddForeignKey
ALTER TABLE "hifz_lessons" ADD CONSTRAINT "hifz_lessons_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hifz_lessons" ADD CONSTRAINT "hifz_lessons_tenant_id_student_id_fkey" FOREIGN KEY ("tenant_id", "student_id") REFERENCES "students"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hifz_lessons" ADD CONSTRAINT "hifz_lessons_tenant_id_section_id_fkey" FOREIGN KEY ("tenant_id", "section_id") REFERENCES "sections"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hifz_lessons" ADD CONSTRAINT "hifz_lessons_heard_by_id_fkey" FOREIGN KEY ("heard_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hifz_lessons" ADD CONSTRAINT "hifz_lessons_voided_by_id_fkey" FOREIGN KEY ("voided_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hifz_para_status" ADD CONSTRAINT "hifz_para_status_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hifz_para_status" ADD CONSTRAINT "hifz_para_status_tenant_id_student_id_fkey" FOREIGN KEY ("tenant_id", "student_id") REFERENCES "students"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hifz_para_status" ADD CONSTRAINT "hifz_para_status_tenant_id_student_id_completed_by_lesson__fkey" FOREIGN KEY ("tenant_id", "student_id", "completed_by_lesson_id") REFERENCES "hifz_lessons"("tenant_id", "student_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hifz_para_status" ADD CONSTRAINT "hifz_para_status_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───────────────────────────── RLS ─────────────────────────────
ALTER TABLE hifz_lessons ENABLE ROW LEVEL SECURITY;
ALTER TABLE hifz_lessons FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON hifz_lessons
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE hifz_para_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE hifz_para_status FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON hifz_para_status
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- No DELETE on either table. A lesson's student, halaqa, day and kind never change (a wrong one
-- is voided and heard again); a para state's student and para never change.
GRANT SELECT, INSERT ON hifz_lessons TO jantrik_app;
GRANT UPDATE (para_from, page_from, para_to, page_to, lines, quality, mistakes, stumbles, note,
  completes_para, heard_by_id, version, last_submission_id, status, voided_at, voided_by_id,
  void_reason, updated_at) ON hifz_lessons TO jantrik_app;
GRANT SELECT, INSERT ON hifz_para_status TO jantrik_app;
GRANT UPDATE (state, memorized_on, weak, hand_state, hand_memorized_on, completed_by_lesson_id,
  updated_by_id, updated_at) ON hifz_para_status TO jantrik_app;

-- ───────────────────────────── Checks ─────────────────────────────
-- Positions (MP-17): para 1–30, page 1–30 on the 15-line mushaf (verify with a Hafizia); a NULL
-- page is the start of the para (from) or its end (to), so the order compares (para, page).
ALTER TABLE hifz_lessons
  ADD CONSTRAINT hifz_lessons_paras CHECK (para_from BETWEEN 1 AND 30 AND para_to BETWEEN 1 AND 30),
  ADD CONSTRAINT hifz_lessons_pages CHECK (
    (page_from IS NULL OR page_from BETWEEN 1 AND 30) AND (page_to IS NULL OR page_to BETWEEN 1 AND 30)),
  ADD CONSTRAINT hifz_lessons_order CHECK (
    (para_from, coalesce(page_from, 0)) <= (para_to, coalesce(page_to, 99))),
  ADD CONSTRAINT hifz_lessons_lines CHECK (lines IS NULL OR lines BETWEEN 1 AND 600),
  ADD CONSTRAINT hifz_lessons_counts CHECK (mistakes BETWEEN 0 AND 99 AND stumbles BETWEEN 0 AND 99),
  ADD CONSTRAINT hifz_lessons_note_length CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 300),
  -- A sabaq crosses at most one para end and names both pages.
  ADD CONSTRAINT hifz_lessons_sabaq_span CHECK (
    kind <> 'SABAQ' OR (para_to - para_from <= 1 AND page_from IS NOT NULL AND page_to IS NOT NULL)),
  ADD CONSTRAINT hifz_lessons_completes_sabaq CHECK (NOT completes_para OR kind = 'SABAQ'),
  ADD CONSTRAINT hifz_lessons_version CHECK (version >= 1),
  -- The void fields are set exactly when the lesson is VOID.
  ADD CONSTRAINT hifz_lessons_void CHECK (
    (status = 'ACTIVE' AND voided_at IS NULL AND voided_by_id IS NULL AND void_reason IS NULL)
    OR (status = 'VOID' AND voided_at IS NOT NULL AND voided_by_id IS NOT NULL
        AND void_reason IS NOT NULL AND char_length(btrim(void_reason)) BETWEEN 3 AND 300));

ALTER TABLE hifz_para_status
  ADD CONSTRAINT hifz_para_status_para CHECK (para BETWEEN 1 AND 30),
  -- memorized_on is set exactly when MEMORIZED; only a MEMORIZED para names its sabaq.
  ADD CONSTRAINT hifz_para_status_memorized_on CHECK ((state = 'MEMORIZED') = (memorized_on IS NOT NULL)),
  ADD CONSTRAINT hifz_para_status_completed_by CHECK (
    completed_by_lesson_id IS NULL OR state = 'MEMORIZED'),
  -- The state set by hand: its date exactly when it is MEMORIZED; a para memorised by hand names
  -- no sabaq (the hand date is the one shown).
  ADD CONSTRAINT hifz_para_status_hand_memorized_on CHECK (
    (hand_state IS NOT DISTINCT FROM 'MEMORIZED') = (hand_memorized_on IS NOT NULL)),
  ADD CONSTRAINT hifz_para_status_hand_or_sabaq CHECK (
    completed_by_lesson_id IS NULL OR hand_state IS DISTINCT FROM 'MEMORIZED');
