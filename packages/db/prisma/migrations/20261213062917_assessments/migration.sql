-- CreateTable
CREATE TABLE "assessments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "class_level_id" UUID NOT NULL,
    "section_id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,
    "scheme_id" UUID NOT NULL,
    "term_key" TEXT NOT NULL,
    "component_key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "held_on" DATE NOT NULL,
    "full_marks" INTEGER NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "last_submission_id" UUID,
    "created_by_id" UUID,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assessments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assessment_marks" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "assessment_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "score_h" INTEGER,
    "absent" BOOLEAN NOT NULL DEFAULT false,
    "made_up_h" INTEGER,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assessment_marks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "assessments_tenant_id_section_id_subject_id_idx" ON "assessments"("tenant_id", "section_id", "subject_id");

-- CreateIndex
CREATE INDEX "assessments_tenant_id_scheme_id_idx" ON "assessments"("tenant_id", "scheme_id");

-- CreateIndex
CREATE UNIQUE INDEX "assessments_tenant_id_id_key" ON "assessments"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "assessment_marks_tenant_id_student_id_idx" ON "assessment_marks"("tenant_id", "student_id");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_marks_tenant_id_id_key" ON "assessment_marks"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_marks_tenant_id_assessment_id_student_id_key" ON "assessment_marks"("tenant_id", "assessment_id", "student_id");

-- AddForeignKey
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_tenant_id_section_id_academic_year_id_class_le_fkey" FOREIGN KEY ("tenant_id", "section_id", "academic_year_id", "class_level_id") REFERENCES "sections"("tenant_id", "id", "academic_year_id", "class_level_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_tenant_id_subject_id_class_level_id_fkey" FOREIGN KEY ("tenant_id", "subject_id", "class_level_id") REFERENCES "subjects"("tenant_id", "id", "class_level_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_tenant_id_scheme_id_fkey" FOREIGN KEY ("tenant_id", "scheme_id") REFERENCES "assessment_schemes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_marks" ADD CONSTRAINT "assessment_marks_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_marks" ADD CONSTRAINT "assessment_marks_tenant_id_assessment_id_fkey" FOREIGN KEY ("tenant_id", "assessment_id") REFERENCES "assessments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assessment_marks" ADD CONSTRAINT "assessment_marks_tenant_id_student_id_fkey" FOREIGN KEY ("tenant_id", "student_id") REFERENCES "students"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assessment_marks" ADD CONSTRAINT "assessment_marks_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Row-level security (docs/database.md): each institute sees only its own rows.
ALTER TABLE assessments ENABLE ROW LEVEL SECURITY;
ALTER TABLE assessments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON assessments
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE assessment_marks ENABLE ROW LEVEL SECURITY;
ALTER TABLE assessment_marks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON assessment_marks
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- An assessment is deleted only while it has no mark rows (the foreign key); its section,
-- subject, scheme and keys never move. Marks, as exam marks: never deleted, only their values
-- change.
GRANT SELECT, INSERT, DELETE ON assessments TO jantrik_app;
GRANT UPDATE (title, held_on, full_marks, version, last_submission_id, updated_by_id, updated_at)
  ON assessments TO jantrik_app;
GRANT SELECT, INSERT ON assessment_marks TO jantrik_app;
GRANT UPDATE (score_h, absent, made_up_h, updated_by_id, updated_at)
  ON assessment_marks TO jantrik_app;

ALTER TABLE assessments
  ADD CONSTRAINT assessments_full_marks_range CHECK (full_marks BETWEEN 1 AND 1000),
  ADD CONSTRAINT assessments_version_nonnegative CHECK (version >= 0),
  ADD CONSTRAINT assessments_title_present CHECK (btrim(title) <> '' AND char_length(title) <= 80),
  ADD CONSTRAINT assessments_keys_shape CHECK (
    term_key ~ '^[a-z0-9][a-z0-9-]{0,39}$' AND component_key ~ '^[a-z0-9][a-z0-9-]{0,39}$'
  );

-- A mark is hundredths from 0 (the full marks are the API's check); absent has no score; a
-- make-up mark only for an absence.
ALTER TABLE assessment_marks
  ADD CONSTRAINT assessment_marks_score_nonnegative CHECK (score_h IS NULL OR score_h >= 0),
  ADD CONSTRAINT assessment_marks_made_up_nonnegative CHECK (made_up_h IS NULL OR made_up_h >= 0),
  ADD CONSTRAINT assessment_marks_absent_no_score CHECK (NOT (absent AND score_h IS NOT NULL)),
  ADD CONSTRAINT assessment_marks_made_up_when_absent CHECK (made_up_h IS NULL OR absent);
