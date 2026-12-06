-- CreateEnum
CREATE TYPE "academic_year_calendar" AS ENUM ('GREGORIAN', 'HIJRI');

-- AlterTable
ALTER TABLE "class_levels" ADD COLUMN     "department_id" UUID;

-- AlterTable
ALTER TABLE "institute_types" ADD COLUMN     "academic_year_calendar" "academic_year_calendar" NOT NULL DEFAULT 'GREGORIAN';

-- AlterTable
ALTER TABLE "template_class_levels" ADD COLUMN     "template_department_id" UUID;

-- CreateTable
CREATE TABLE "template_departments" (
    "id" UUID NOT NULL,
    "institute_type_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name_bn" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "name_ar" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "template_departments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "departments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name_bn" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "name_ar" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "source_template_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "departments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "academic_year_settings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "calendar" "academic_year_calendar" NOT NULL,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "academic_year_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "template_departments_institute_type_id_id_key" ON "template_departments"("institute_type_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "template_departments_institute_type_id_code_key" ON "template_departments"("institute_type_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "departments_tenant_id_id_key" ON "departments"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "departments_tenant_id_code_key" ON "departments"("tenant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "academic_year_settings_tenant_id_key" ON "academic_year_settings"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "academic_year_settings_tenant_id_id_key" ON "academic_year_settings"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "class_levels_tenant_id_department_id_idx" ON "class_levels"("tenant_id", "department_id");

-- CreateIndex
CREATE INDEX "template_class_levels_institute_type_id_template_department_idx" ON "template_class_levels"("institute_type_id", "template_department_id");

-- AddForeignKey
ALTER TABLE "template_class_levels" ADD CONSTRAINT "template_class_levels_institute_type_id_template_departmen_fkey" FOREIGN KEY ("institute_type_id", "template_department_id") REFERENCES "template_departments"("institute_type_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "template_departments" ADD CONSTRAINT "template_departments_institute_type_id_fkey" FOREIGN KEY ("institute_type_id") REFERENCES "institute_types"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "class_levels" ADD CONSTRAINT "class_levels_tenant_id_department_id_fkey" FOREIGN KEY ("tenant_id", "department_id") REFERENCES "departments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_source_template_id_fkey" FOREIGN KEY ("source_template_id") REFERENCES "template_departments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "academic_year_settings" ADD CONSTRAINT "academic_year_settings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "academic_year_settings" ADD CONSTRAINT "academic_year_settings_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE RESTRICT;

-- ───── Hand-written (build program item 1, docs/plans/qawmi-structure.md) ─────
-- Departments (বিভাগ) group class levels: a Qawmi madrasa's Nurani/Maktab, Nazera, Hifz and
-- Kitab, or any institute's own. The QAWMI template's data is in templates.ts. Existing
-- institutes get none (no backfill: FORCE RLS hides tenant rows from this owner session anyway).

-- Global template rows: read-only for the app, like the other template_* tables.
GRANT SELECT ON template_departments TO jantrik_app;

-- An Arabic name follows the rule of class_levels.name_ar (migration 20261129100000): NULL, or
-- 1–120 characters with an Arabic letter and no control, format or separator character.
ALTER TABLE template_departments ADD CONSTRAINT template_departments_name_ar CHECK (
  name_ar IS NULL OR (
    char_length(name_ar) BETWEEN 1 AND 120
    AND name_ar ~ '[\u0620-\u063F\u0641-\u064A\u066E\u066F\u0671-\u06D3\u06D5\u06EE\u06EF\u06FA-\u06FC\u06FF\u0750-\u077F\u08A0-\u08C8\uFB50-\uFBB1\uFBD3-\uFD3D\uFD50-\uFD8F\uFD92-\uFDC7\uFDF0-\uFDFB\uFE70-\uFE74\uFE76-\uFEFC]'
    AND name_ar !~ '[\u0001-\u001F\u007F-\u009F\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890\u0891\u08E2\u180E\u200B-\u200F\u202A-\u202E\u2028\u2029\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB]'
  )
);
ALTER TABLE departments ADD CONSTRAINT departments_name_ar CHECK (
  name_ar IS NULL OR (
    char_length(name_ar) BETWEEN 1 AND 120
    AND name_ar ~ '[\u0620-\u063F\u0641-\u064A\u066E\u066F\u0671-\u06D3\u06D5\u06EE\u06EF\u06FA-\u06FC\u06FF\u0750-\u077F\u08A0-\u08C8\uFB50-\uFBB1\uFBD3-\uFD3D\uFD50-\uFD8F\uFD92-\uFDC7\uFDF0-\uFDFB\uFE70-\uFE74\uFE76-\uFEFC]'
    AND name_ar !~ '[\u0001-\u001F\u007F-\u009F\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890\u0891\u08E2\u180E\u200B-\u200F\u202A-\u202E\u2028\u2029\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB]'
  )
);

-- departments: the institute's own rows. Deleted only while no class is in it (the API answers
-- 409 IN_USE, and class_levels' key RESTRICTs), so the app has DELETE as on study_groups.
ALTER TABLE departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE departments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON departments
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON departments TO jantrik_app;

-- class_levels.department_id: the table's grants cover the new column; jantrik_admission's
-- column grants on class_levels do not include it (unchanged), so the public form never reads it.

-- academic_year_settings: at most one row (UNIQUE tenant_id), written on an admin's first save.
-- Until then the type's institute_types.academic_year_calendar (defaults in code). No DELETE
-- (changes are audited as academic_year_settings); UPDATE of the setting and its editor only.
ALTER TABLE academic_year_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_year_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON academic_year_settings
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
GRANT SELECT, INSERT ON academic_year_settings TO jantrik_app;
GRANT UPDATE (calendar, updated_by_id, updated_at) ON academic_year_settings TO jantrik_app;

-- institute_types.academic_year_calendar: global, set as data in templates.ts (QAWMI HIJRI). The
-- app's table-level SELECT covers it; it cannot write it.
