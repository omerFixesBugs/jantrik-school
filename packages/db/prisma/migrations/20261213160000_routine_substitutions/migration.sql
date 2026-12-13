-- Workload item 8: substitute teachers (docs/plans/workload-items.md, SB-1 to SB-4).

-- CreateTable
CREATE TABLE "routine_substitutions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "entry_id" UUID NOT NULL,
    "section_id" UUID NOT NULL,
    "start_time" TIME(0) NOT NULL,
    "end_time" TIME(0) NOT NULL,
    "absent_teacher_id" UUID NOT NULL,
    "substitute_id" UUID NOT NULL,
    "note" TEXT,
    "assigned_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "routine_substitutions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "routine_substitutions_tenant_id_substitute_id_date_idx" ON "routine_substitutions"("tenant_id", "substitute_id", "date");

-- CreateIndex
CREATE INDEX "routine_substitutions_tenant_id_absent_teacher_id_date_idx" ON "routine_substitutions"("tenant_id", "absent_teacher_id", "date");

-- CreateIndex
CREATE INDEX "routine_substitutions_tenant_id_section_id_idx" ON "routine_substitutions"("tenant_id", "section_id");

-- CreateIndex
CREATE UNIQUE INDEX "routine_substitutions_tenant_id_id_key" ON "routine_substitutions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "routine_substitutions_tenant_id_date_entry_id_key" ON "routine_substitutions"("tenant_id", "date", "entry_id");

-- CreateIndex
CREATE UNIQUE INDEX "routine_substitutions_tenant_id_date_substitute_id_start_ti_key" ON "routine_substitutions"("tenant_id", "date", "substitute_id", "start_time");

-- AddForeignKey
ALTER TABLE "routine_substitutions" ADD CONSTRAINT "routine_substitutions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "routine_substitutions" ADD CONSTRAINT "routine_substitutions_tenant_id_section_id_fkey" FOREIGN KEY ("tenant_id", "section_id") REFERENCES "sections"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "routine_substitutions" ADD CONSTRAINT "routine_substitutions_absent_teacher_id_fkey" FOREIGN KEY ("absent_teacher_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "routine_substitutions" ADD CONSTRAINT "routine_substitutions_substitute_id_fkey" FOREIGN KEY ("substitute_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "routine_substitutions" ADD CONSTRAINT "routine_substitutions_assigned_by_id_fkey" FOREIGN KEY ("assigned_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE RESTRICT;


-- A substitute is never the absent teacher; the period's times are a real span; a short note in
-- plain text (no control, bidi or separator character, as the routine's other notes).
ALTER TABLE routine_substitutions
  ADD CONSTRAINT routine_substitutions_not_self CHECK (substitute_id <> absent_teacher_id),
  ADD CONSTRAINT routine_substitutions_times CHECK (end_time > start_time),
  ADD CONSTRAINT routine_substitutions_note
    CHECK (note IS NULL OR (char_length(btrim(note)) BETWEEN 1 AND 200 AND note !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]'));

ALTER TABLE routine_substitutions ENABLE ROW LEVEL SECURITY;
ALTER TABLE routine_substitutions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON routine_substitutions
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- The office assigns, changes the substitute or the note, and removes (SB-3). The cell, the date,
-- the section, the times and the absent teacher never change.
GRANT SELECT, INSERT, DELETE ON routine_substitutions TO jantrik_app;
GRANT UPDATE (substitute_id, note, assigned_by_id, updated_at) ON routine_substitutions TO jantrik_app;
