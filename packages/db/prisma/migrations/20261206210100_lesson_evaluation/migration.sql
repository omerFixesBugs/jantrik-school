-- Build program item 2 (docs/lesson-evaluation.md): subject_books and lesson_evaluations.

-- CreateEnum
CREATE TYPE "lesson_mark" AS ENUM ('GOOD', 'AVERAGE', 'WEAK', 'ABSENT');

-- CreateTable
CREATE TABLE "subject_books" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,
    "name_bn" TEXT NOT NULL,
    "name_en" TEXT,
    "name_ar" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subject_books_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lesson_evaluations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "section_id" UUID NOT NULL,
    "class_level_id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,
    "book_id" UUID,
    "eval_date" DATE NOT NULL,
    "mark" "lesson_mark",
    "version" INTEGER NOT NULL DEFAULT 1,
    "last_submission_id" UUID NOT NULL,
    "updated_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lesson_evaluations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "subject_books_tenant_id_id_key" ON "subject_books"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "subject_books_tenant_id_subject_id_id_key" ON "subject_books"("tenant_id", "subject_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "subject_books_tenant_id_subject_id_name_bn_key" ON "subject_books"("tenant_id", "subject_id", "name_bn");

-- CreateIndex
CREATE INDEX "lesson_evaluations_tenant_id_section_id_subject_id_book_id__idx" ON "lesson_evaluations"("tenant_id", "section_id", "subject_id", "book_id", "eval_date");

-- CreateIndex
CREATE INDEX "lesson_evaluations_tenant_id_student_id_eval_date_idx" ON "lesson_evaluations"("tenant_id", "student_id", "eval_date");

-- CreateIndex
CREATE UNIQUE INDEX "lesson_evaluations_tenant_id_id_key" ON "lesson_evaluations"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "lesson_evaluations_one_per_subject" ON "lesson_evaluations"("tenant_id", "student_id", "subject_id", "eval_date") WHERE (book_id IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "lesson_evaluations_one_per_book" ON "lesson_evaluations"("tenant_id", "student_id", "book_id", "eval_date") WHERE (book_id IS NOT NULL);

-- AddForeignKey
ALTER TABLE "subject_books" ADD CONSTRAINT "subject_books_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "subject_books" ADD CONSTRAINT "subject_books_tenant_id_subject_id_fkey" FOREIGN KEY ("tenant_id", "subject_id") REFERENCES "subjects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "lesson_evaluations" ADD CONSTRAINT "lesson_evaluations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "lesson_evaluations" ADD CONSTRAINT "lesson_evaluations_tenant_id_student_id_fkey" FOREIGN KEY ("tenant_id", "student_id") REFERENCES "students"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "lesson_evaluations" ADD CONSTRAINT "lesson_evaluations_tenant_id_section_id_class_level_id_fkey" FOREIGN KEY ("tenant_id", "section_id", "class_level_id") REFERENCES "sections"("tenant_id", "id", "class_level_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "lesson_evaluations" ADD CONSTRAINT "lesson_evaluations_tenant_id_subject_id_class_level_id_fkey" FOREIGN KEY ("tenant_id", "subject_id", "class_level_id") REFERENCES "subjects"("tenant_id", "id", "class_level_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "lesson_evaluations" ADD CONSTRAINT "lesson_evaluations_tenant_id_subject_id_book_id_fkey" FOREIGN KEY ("tenant_id", "subject_id", "book_id") REFERENCES "subject_books"("tenant_id", "subject_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "lesson_evaluations" ADD CONSTRAINT "lesson_evaluations_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───── Hand-written (build program item 2, docs/plans/daily-lesson-evaluation.md) ─────
-- Daily lesson evaluation: books under a subject, and one mark per student, subject, book (or
-- none) and day. Two new tenant tables; no policy, grant or function on an existing table
-- changes. No backfill (FORCE RLS hides tenant rows from this owner session anyway).
--
-- Indexes (measured on a copy with a big madrasa's year, 1.8M marks): a sheet reads through
-- lesson_evaluations_one_per_subject / _one_per_book (student, subject or book, day: ~1 ms for a
-- month of 30 students). The section index carries book_id so the pickers' "no book (earlier)"
-- probe is an index-only lookup (0.7 ms for 60 section-subject pairs, 111 ms without book_id);
-- it also serves the section's foreign key. No (tenant_id, subject_id) index: the subject's
-- foreign key check on a subject delete uses this index's tenant prefix (~25 ms per such year),
-- and only an unused subject is deleted.

-- ───────────────────────────── RLS ─────────────────────────────
ALTER TABLE subject_books ENABLE ROW LEVEL SECURITY;
ALTER TABLE subject_books FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON subject_books
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE lesson_evaluations ENABLE ROW LEVEL SECURITY;
ALTER TABLE lesson_evaluations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON lesson_evaluations
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- No DELETE on either table. A book is deactivated, never deleted, and never moves to another
-- subject. A mark's student, section, class, subject, book and day never change; a clear sets
-- mark NULL (the row and its version stay, so a stale phone still gets its conflict).
GRANT SELECT, INSERT ON subject_books TO jantrik_app;
GRANT UPDATE (name_bn, name_en, name_ar, sort_order, is_active, updated_at)
  ON subject_books TO jantrik_app;
GRANT SELECT, INSERT ON lesson_evaluations TO jantrik_app;
GRANT UPDATE (mark, version, last_submission_id, updated_by_id, updated_at)
  ON lesson_evaluations TO jantrik_app;

-- ───────────────────────────── Checks ─────────────────────────────
ALTER TABLE subject_books
  ADD CONSTRAINT subject_books_name_bn CHECK (char_length(btrim(name_bn)) BETWEEN 1 AND 80),
  ADD CONSTRAINT subject_books_name_en CHECK (
    name_en IS NULL OR char_length(btrim(name_en)) BETWEEN 1 AND 80),
  ADD CONSTRAINT subject_books_sort_order CHECK (sort_order BETWEEN 0 AND 9999),
  -- An Arabic name follows the rule of class_levels.name_ar and departments.name_ar: NULL, or
  -- 1–120 characters with an Arabic letter and no control, format or separator character.
  ADD CONSTRAINT subject_books_name_ar CHECK (
    name_ar IS NULL OR (
      char_length(name_ar) BETWEEN 1 AND 120
      AND name_ar ~ '[ؠ-ؿف-يٮٯٱ-ۓەۮۯۺ-ۼۿݐ-ݿࢠ-ࣈﭐ-ﮱﯓ-ﴽﵐ-ﶏﶒ-ﷇﷰ-ﷻﹰ-ﹴﹶ-ﻼ]'
      AND name_ar !~ '[\u0001-\u001F\u007F-\u009F­؀-؅؜۝܏࢐࢑࣢᠎​-‏‪-‮  ⁠-⁤⁦-⁯﻿￹-￻]'
    )
  );

ALTER TABLE lesson_evaluations
  ADD CONSTRAINT lesson_evaluations_version CHECK (version >= 1);
