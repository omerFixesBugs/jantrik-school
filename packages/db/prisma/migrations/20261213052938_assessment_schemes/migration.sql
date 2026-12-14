-- CreateTable
CREATE TABLE "assessment_schemes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name_bn" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "preset_key" TEXT,
    "spec" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "retired_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assessment_schemes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assessment_scheme_assignments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "class_level_id" UUID NOT NULL,
    "subject_id" UUID,
    "scheme_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assessment_scheme_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "assessment_schemes_tenant_id_retired_at_idx" ON "assessment_schemes"("tenant_id", "retired_at");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_schemes_tenant_id_id_key" ON "assessment_schemes"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "assessment_scheme_assignments_tenant_id_scheme_id_idx" ON "assessment_scheme_assignments"("tenant_id", "scheme_id");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_scheme_assignments_tenant_id_academic_year_id_cl_key" ON "assessment_scheme_assignments"("tenant_id", "academic_year_id", "class_level_id", "subject_id");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_scheme_assignments_one_class_default" ON "assessment_scheme_assignments"("tenant_id", "academic_year_id", "class_level_id") WHERE (subject_id IS NULL);

-- AddForeignKey
ALTER TABLE "assessment_schemes" ADD CONSTRAINT "assessment_schemes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_scheme_assignments" ADD CONSTRAINT "assessment_scheme_assignments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_scheme_assignments" ADD CONSTRAINT "assessment_scheme_assignments_tenant_id_academic_year_id_fkey" FOREIGN KEY ("tenant_id", "academic_year_id") REFERENCES "academic_years"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_scheme_assignments" ADD CONSTRAINT "assessment_scheme_assignments_tenant_id_class_level_id_fkey" FOREIGN KEY ("tenant_id", "class_level_id") REFERENCES "class_levels"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_scheme_assignments" ADD CONSTRAINT "assessment_scheme_assignments_tenant_id_subject_id_class_l_fkey" FOREIGN KEY ("tenant_id", "subject_id", "class_level_id") REFERENCES "subjects"("tenant_id", "id", "class_level_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_scheme_assignments" ADD CONSTRAINT "assessment_scheme_assignments_tenant_id_scheme_id_fkey" FOREIGN KEY ("tenant_id", "scheme_id") REFERENCES "assessment_schemes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Row-level security (docs/database.md → Checklist: adding a tenant-owned table).
ALTER TABLE assessment_schemes ENABLE ROW LEVEL SECURITY;
ALTER TABLE assessment_schemes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON assessment_schemes
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON assessment_schemes TO jantrik_app;

ALTER TABLE assessment_scheme_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE assessment_scheme_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON assessment_scheme_assignments
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON assessment_scheme_assignments TO jantrik_app;

-- The content is checked by the API (assessmentSchemeProblems); the database keeps its shape.
ALTER TABLE assessment_schemes
  ADD CONSTRAINT assessment_schemes_version_positive CHECK (version >= 1),
  ADD CONSTRAINT assessment_schemes_spec_object CHECK (jsonb_typeof(spec) = 'object'),
  ADD CONSTRAINT assessment_schemes_names_present CHECK (btrim(name_bn) <> '' AND btrim(name_en) <> '');
