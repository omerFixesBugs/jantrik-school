-- CreateEnum
CREATE TYPE "diary_check_status" AS ENUM ('DONE', 'PARTLY', 'NOT_DONE', 'EXCUSED');

-- CreateTable
CREATE TABLE "diary_check_sheets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "entry_id" UUID NOT NULL,
    "entry_kind" "diary_entry_kind" NOT NULL DEFAULT 'HOMEWORK',
    "version" INTEGER NOT NULL DEFAULT 1,
    "last_submission_id" UUID NOT NULL,
    "checked_by_id" UUID NOT NULL,
    "checked_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "diary_check_sheets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "diary_checks" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "sheet_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "status" "diary_check_status" NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "diary_checks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "diary_check_sheets_tenant_id_id_key" ON "diary_check_sheets"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "diary_check_sheets_tenant_id_entry_id_key" ON "diary_check_sheets"("tenant_id", "entry_id");

-- CreateIndex
CREATE INDEX "diary_checks_tenant_id_student_id_idx" ON "diary_checks"("tenant_id", "student_id");

-- CreateIndex
CREATE UNIQUE INDEX "diary_checks_tenant_id_id_key" ON "diary_checks"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "diary_checks_tenant_id_sheet_id_student_id_key" ON "diary_checks"("tenant_id", "sheet_id", "student_id");

-- CreateIndex
CREATE UNIQUE INDEX "diary_entries_tenant_id_id_kind_key" ON "diary_entries"("tenant_id", "id", "kind");

-- AddForeignKey
ALTER TABLE "diary_check_sheets" ADD CONSTRAINT "diary_check_sheets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "diary_check_sheets" ADD CONSTRAINT "diary_check_sheets_tenant_id_entry_id_entry_kind_fkey" FOREIGN KEY ("tenant_id", "entry_id", "entry_kind") REFERENCES "diary_entries"("tenant_id", "id", "kind") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "diary_check_sheets" ADD CONSTRAINT "diary_check_sheets_checked_by_id_fkey" FOREIGN KEY ("checked_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "diary_checks" ADD CONSTRAINT "diary_checks_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "diary_checks" ADD CONSTRAINT "diary_checks_tenant_id_sheet_id_fkey" FOREIGN KEY ("tenant_id", "sheet_id") REFERENCES "diary_check_sheets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "diary_checks" ADD CONSTRAINT "diary_checks_tenant_id_student_id_fkey" FOREIGN KEY ("tenant_id", "student_id") REFERENCES "students"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ───── Hand-written (diary item 11, DI-2, docs/plans/diary-item-11.md) ─────
-- A homework entry's check sheet: one per entry (the kind-bound foreign key keeps it on homework),
-- one row per student of the roster. Saving changes the sheet's version and the rows that changed;
-- a student who left the roster loses their row, so rows are deleted, never the sheet.
--

-- ───────────────────────────── RLS ─────────────────────────────
ALTER TABLE diary_check_sheets ENABLE ROW LEVEL SECURITY;
ALTER TABLE diary_check_sheets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON diary_check_sheets
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE diary_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE diary_checks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON diary_checks
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
GRANT SELECT, INSERT ON diary_check_sheets TO jantrik_app;
GRANT UPDATE (version, last_submission_id, checked_by_id, checked_at, updated_at)
  ON diary_check_sheets TO jantrik_app;
GRANT SELECT, INSERT, DELETE ON diary_checks TO jantrik_app;
GRANT UPDATE (status, note, updated_at) ON diary_checks TO jantrik_app;

-- ───────────────────────────── CHECKs ─────────────────────────────
ALTER TABLE diary_check_sheets
  ADD CONSTRAINT diary_check_sheets_entry_kind CHECK (entry_kind = 'HOMEWORK'),
  ADD CONSTRAINT diary_check_sheets_version CHECK (version >= 1);

-- The note as the API leaves it (packages/shared diaryChecksSchema): none, or 1 to 200 characters,
-- trimmed, without the hidden characters routine text refuses (ROUTINE_TEXT_HIDDEN).
ALTER TABLE diary_checks
  ADD CONSTRAINT diary_checks_note CHECK (
    note IS NULL
    OR (
      char_length(note) BETWEEN 1 AND 200
      AND note = btrim(note)
      AND note !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]'
    )
  );
