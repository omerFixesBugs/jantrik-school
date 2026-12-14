-- CreateEnum
CREATE TYPE "assessment_override_status" AS ENUM ('PROPOSED', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "assessment_scheme_overrides" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "class_level_id" UUID NOT NULL,
    "section_id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,
    "base_scheme_id" UUID NOT NULL,
    "scheme_id" UUID NOT NULL,
    "status" "assessment_override_status" NOT NULL DEFAULT 'PROPOSED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "note" TEXT,
    "decision_note" TEXT,
    "proposed_by_id" UUID,
    "proposed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assessment_scheme_overrides_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "assessment_scheme_overrides_tenant_id_academic_year_id_clas_idx" ON "assessment_scheme_overrides"("tenant_id", "academic_year_id", "class_level_id");

-- CreateIndex
CREATE INDEX "assessment_scheme_overrides_tenant_id_base_scheme_id_idx" ON "assessment_scheme_overrides"("tenant_id", "base_scheme_id");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_scheme_overrides_tenant_id_id_key" ON "assessment_scheme_overrides"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_scheme_overrides_tenant_id_scheme_id_key" ON "assessment_scheme_overrides"("tenant_id", "scheme_id");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_scheme_overrides_tenant_id_academic_year_id_sect_key" ON "assessment_scheme_overrides"("tenant_id", "academic_year_id", "section_id", "subject_id");

-- AddForeignKey
ALTER TABLE "assessment_scheme_overrides" ADD CONSTRAINT "assessment_scheme_overrides_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_scheme_overrides" ADD CONSTRAINT "assessment_scheme_overrides_tenant_id_academic_year_id_fkey" FOREIGN KEY ("tenant_id", "academic_year_id") REFERENCES "academic_years"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assessment_scheme_overrides" ADD CONSTRAINT "assessment_scheme_overrides_tenant_id_class_level_id_fkey" FOREIGN KEY ("tenant_id", "class_level_id") REFERENCES "class_levels"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assessment_scheme_overrides" ADD CONSTRAINT "assessment_scheme_overrides_tenant_id_section_id_academic__fkey" FOREIGN KEY ("tenant_id", "section_id", "academic_year_id", "class_level_id") REFERENCES "sections"("tenant_id", "id", "academic_year_id", "class_level_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assessment_scheme_overrides" ADD CONSTRAINT "assessment_scheme_overrides_tenant_id_subject_id_class_lev_fkey" FOREIGN KEY ("tenant_id", "subject_id", "class_level_id") REFERENCES "subjects"("tenant_id", "id", "class_level_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assessment_scheme_overrides" ADD CONSTRAINT "assessment_scheme_overrides_tenant_id_base_scheme_id_fkey" FOREIGN KEY ("tenant_id", "base_scheme_id") REFERENCES "assessment_schemes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assessment_scheme_overrides" ADD CONSTRAINT "assessment_scheme_overrides_tenant_id_scheme_id_fkey" FOREIGN KEY ("tenant_id", "scheme_id") REFERENCES "assessment_schemes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assessment_scheme_overrides" ADD CONSTRAINT "assessment_scheme_overrides_proposed_by_id_fkey" FOREIGN KEY ("proposed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_scheme_overrides" ADD CONSTRAINT "assessment_scheme_overrides_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A copy is never its own base; notes stay short.
ALTER TABLE assessment_scheme_overrides
  ADD CONSTRAINT assessment_scheme_overrides_copy_not_base CHECK (scheme_id <> base_scheme_id);
ALTER TABLE assessment_scheme_overrides
  ADD CONSTRAINT assessment_scheme_overrides_note_length
  CHECK (note IS NULL OR char_length(note) <= 500);
ALTER TABLE assessment_scheme_overrides
  ADD CONSTRAINT assessment_scheme_overrides_decision_note_length
  CHECK (decision_note IS NULL OR char_length(decision_note) <= 500);
-- Decided exactly when approved or rejected; a rejection says why.
ALTER TABLE assessment_scheme_overrides
  ADD CONSTRAINT assessment_scheme_overrides_decided
  CHECK ((status = 'PROPOSED') = (decided_at IS NULL));
ALTER TABLE assessment_scheme_overrides
  ADD CONSTRAINT assessment_scheme_overrides_rejection_note
  CHECK (status <> 'REJECTED' OR decision_note IS NOT NULL);

-- Row-level security, as every tenant table.
ALTER TABLE assessment_scheme_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE assessment_scheme_overrides FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON assessment_scheme_overrides
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON assessment_scheme_overrides TO jantrik_app;
-- A decision note, when given, says something.
ALTER TABLE assessment_scheme_overrides
  ADD CONSTRAINT assessment_scheme_overrides_decision_note_present
  CHECK (decision_note IS NULL OR btrim(decision_note) <> '');
