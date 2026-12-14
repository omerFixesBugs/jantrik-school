-- AlterTable
ALTER TABLE "exam_classes" ADD COLUMN     "assessment_term_key" TEXT;

-- CreateTable
CREATE TABLE "assessment_scheme_uses" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "scheme_id" UUID NOT NULL,
    "exam_class_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "class_level_id" UUID NOT NULL,
    "term_keys" TEXT[],
    "subject_ids" UUID[],
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assessment_scheme_uses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "assessment_scheme_uses_tenant_id_exam_class_id_idx" ON "assessment_scheme_uses"("tenant_id", "exam_class_id");

-- CreateIndex
CREATE INDEX "assessment_scheme_uses_tenant_id_academic_year_id_class_lev_idx" ON "assessment_scheme_uses"("tenant_id", "academic_year_id", "class_level_id");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_scheme_uses_tenant_id_id_key" ON "assessment_scheme_uses"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_scheme_uses_tenant_id_scheme_id_exam_class_id_key" ON "assessment_scheme_uses"("tenant_id", "scheme_id", "exam_class_id");

-- AddForeignKey
ALTER TABLE "assessment_scheme_uses" ADD CONSTRAINT "assessment_scheme_uses_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_scheme_uses" ADD CONSTRAINT "assessment_scheme_uses_tenant_id_scheme_id_fkey" FOREIGN KEY ("tenant_id", "scheme_id") REFERENCES "assessment_schemes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assessment_scheme_uses" ADD CONSTRAINT "assessment_scheme_uses_tenant_id_exam_class_id_fkey" FOREIGN KEY ("tenant_id", "exam_class_id") REFERENCES "exam_classes"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assessment_scheme_uses" ADD CONSTRAINT "assessment_scheme_uses_tenant_id_academic_year_id_fkey" FOREIGN KEY ("tenant_id", "academic_year_id") REFERENCES "academic_years"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assessment_scheme_uses" ADD CONSTRAINT "assessment_scheme_uses_tenant_id_class_level_id_fkey" FOREIGN KEY ("tenant_id", "class_level_id") REFERENCES "class_levels"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- A term key has a scheme key's shape.
ALTER TABLE exam_classes
  ADD CONSTRAINT exam_classes_assessment_term_key_shape
  CHECK (assessment_term_key IS NULL OR assessment_term_key ~ '^[a-z0-9][a-z0-9-]{0,39}$');

-- At least one term and one subject (the subjects graded by the scheme in that class).
ALTER TABLE assessment_scheme_uses
  ADD CONSTRAINT assessment_scheme_uses_term_keys_present
  CHECK (term_keys IS NOT NULL AND cardinality(term_keys) >= 1);
ALTER TABLE assessment_scheme_uses
  ADD CONSTRAINT assessment_scheme_uses_subject_ids_present
  CHECK (subject_ids IS NOT NULL AND cardinality(subject_ids) >= 1);

-- Row-level security, as every tenant table.
ALTER TABLE assessment_scheme_uses ENABLE ROW LEVEL SECURITY;
ALTER TABLE assessment_scheme_uses FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON assessment_scheme_uses
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- Written at publish, removed on unpublish; never changed in place.
GRANT SELECT, INSERT, DELETE ON assessment_scheme_uses TO jantrik_app;
