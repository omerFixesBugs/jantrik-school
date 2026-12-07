-- Build program item 5 (docs/hifz.md → The register; plan docs/plans/hifz-register.md): lokma
-- per lesson, the daily tilawat and remark, the weekly shabina and the Hifz settings. Four new
-- tenant tables; no grant, policy or function on an existing table changes. Lokma has a table of
-- its own because hifz_lessons grants UPDATE by column (HR-2).

-- CreateTable
CREATE TABLE "hifz_lesson_prompts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "lesson_id" UUID NOT NULL,
    "lokma" SMALLINT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hifz_lesson_prompts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hifz_tilawat_records" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "section_id" UUID NOT NULL,
    "record_date" DATE NOT NULL,
    "para_from" SMALLINT,
    "page_from" SMALLINT,
    "para_to" SMALLINT,
    "page_to" SMALLINT,
    "remark" TEXT,
    "recorded_by_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "last_submission_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hifz_tilawat_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hifz_shabina_weeks" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "section_id" UUID NOT NULL,
    "week_start" DATE NOT NULL,
    "paras_set" SMALLINT NOT NULL,
    "paras_recited" SMALLINT NOT NULL,
    "lokma" SMALLINT NOT NULL DEFAULT 0,
    "mistakes" SMALLINT NOT NULL DEFAULT 0,
    "remark" TEXT,
    "recorded_by_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "last_submission_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hifz_shabina_weeks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hifz_settings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "guardian_view" BOOLEAN NOT NULL DEFAULT true,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hifz_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "hifz_lesson_prompts_tenant_id_id_key" ON "hifz_lesson_prompts"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "hifz_lesson_prompts_tenant_id_lesson_id_key" ON "hifz_lesson_prompts"("tenant_id", "lesson_id");

-- CreateIndex
CREATE INDEX "hifz_tilawat_records_tenant_id_section_id_record_date_idx" ON "hifz_tilawat_records"("tenant_id", "section_id", "record_date");

-- CreateIndex
CREATE UNIQUE INDEX "hifz_tilawat_records_tenant_id_id_key" ON "hifz_tilawat_records"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "hifz_tilawat_records_tenant_id_student_id_record_date_key" ON "hifz_tilawat_records"("tenant_id", "student_id", "record_date");

-- CreateIndex
CREATE INDEX "hifz_shabina_weeks_tenant_id_section_id_week_start_idx" ON "hifz_shabina_weeks"("tenant_id", "section_id", "week_start");

-- CreateIndex
CREATE UNIQUE INDEX "hifz_shabina_weeks_tenant_id_id_key" ON "hifz_shabina_weeks"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "hifz_shabina_weeks_tenant_id_student_id_week_start_key" ON "hifz_shabina_weeks"("tenant_id", "student_id", "week_start");

-- CreateIndex
CREATE UNIQUE INDEX "hifz_settings_tenant_id_key" ON "hifz_settings"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "hifz_settings_tenant_id_id_key" ON "hifz_settings"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "hifz_lesson_prompts" ADD CONSTRAINT "hifz_lesson_prompts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hifz_lesson_prompts" ADD CONSTRAINT "hifz_lesson_prompts_tenant_id_lesson_id_fkey" FOREIGN KEY ("tenant_id", "lesson_id") REFERENCES "hifz_lessons"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hifz_tilawat_records" ADD CONSTRAINT "hifz_tilawat_records_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hifz_tilawat_records" ADD CONSTRAINT "hifz_tilawat_records_tenant_id_student_id_fkey" FOREIGN KEY ("tenant_id", "student_id") REFERENCES "students"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hifz_tilawat_records" ADD CONSTRAINT "hifz_tilawat_records_tenant_id_section_id_fkey" FOREIGN KEY ("tenant_id", "section_id") REFERENCES "sections"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hifz_tilawat_records" ADD CONSTRAINT "hifz_tilawat_records_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hifz_shabina_weeks" ADD CONSTRAINT "hifz_shabina_weeks_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hifz_shabina_weeks" ADD CONSTRAINT "hifz_shabina_weeks_tenant_id_student_id_fkey" FOREIGN KEY ("tenant_id", "student_id") REFERENCES "students"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hifz_shabina_weeks" ADD CONSTRAINT "hifz_shabina_weeks_tenant_id_section_id_fkey" FOREIGN KEY ("tenant_id", "section_id") REFERENCES "sections"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hifz_shabina_weeks" ADD CONSTRAINT "hifz_shabina_weeks_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hifz_settings" ADD CONSTRAINT "hifz_settings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hifz_settings" ADD CONSTRAINT "hifz_settings_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE RESTRICT;

-- ───────────────────────────── RLS ─────────────────────────────
ALTER TABLE hifz_lesson_prompts ENABLE ROW LEVEL SECURITY;
ALTER TABLE hifz_lesson_prompts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON hifz_lesson_prompts
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE hifz_tilawat_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE hifz_tilawat_records FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON hifz_tilawat_records
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE hifz_shabina_weeks ENABLE ROW LEVEL SECURITY;
ALTER TABLE hifz_shabina_weeks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON hifz_shabina_weeks
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE hifz_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE hifz_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON hifz_settings
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- No DELETE on any of them. A lokma row's lesson, a tilawat's student, halaqa and day, a
-- shabina's student, halaqa and week never change; a cleared tilawat keeps its row with
-- everything NULL and a week without a shabina has paras_set 0, so their versions go on.
GRANT SELECT, INSERT ON hifz_lesson_prompts TO jantrik_app;
GRANT UPDATE (lokma, updated_at) ON hifz_lesson_prompts TO jantrik_app;
GRANT SELECT, INSERT ON hifz_tilawat_records TO jantrik_app;
GRANT UPDATE (para_from, page_from, para_to, page_to, remark, recorded_by_id, version,
  last_submission_id, updated_at) ON hifz_tilawat_records TO jantrik_app;
GRANT SELECT, INSERT ON hifz_shabina_weeks TO jantrik_app;
GRANT UPDATE (paras_set, paras_recited, lokma, mistakes, remark, recorded_by_id, version,
  last_submission_id, updated_at) ON hifz_shabina_weeks TO jantrik_app;
GRANT SELECT, INSERT ON hifz_settings TO jantrik_app;
GRANT UPDATE (guardian_view, updated_by_id, updated_at) ON hifz_settings TO jantrik_app;

-- ───────────────────────────── Checks ─────────────────────────────
-- Lokma 0–99 a lesson, as its mistakes and stumbles (HR-1).
ALTER TABLE hifz_lesson_prompts
  ADD CONSTRAINT hifz_lesson_prompts_lokma CHECK (lokma BETWEEN 0 AND 99);

-- A tilawat names a span (both paras 1–30, pages 1–30 or NULL, in order: the lessons' rule) or
-- nothing at all (HR-4); a remark is 1–300 characters. The IS NOT NULLs keep one para without the
-- other from passing as NULL (a CHECK accepts NULL).
ALTER TABLE hifz_tilawat_records
  ADD CONSTRAINT hifz_tilawat_records_span CHECK (
    (para_from IS NULL AND para_to IS NULL AND page_from IS NULL AND page_to IS NULL)
    OR (para_from IS NOT NULL AND para_to IS NOT NULL
        AND para_from BETWEEN 1 AND 30 AND para_to BETWEEN 1 AND 30
        AND (page_from IS NULL OR page_from BETWEEN 1 AND 30)
        AND (page_to IS NULL OR page_to BETWEEN 1 AND 30)
        AND (para_from, coalesce(page_from, 0)) <= (para_to, coalesce(page_to, 99)))),
  ADD CONSTRAINT hifz_tilawat_records_remark CHECK (
    remark IS NULL OR char_length(remark) BETWEEN 1 AND 300),
  ADD CONSTRAINT hifz_tilawat_records_version CHECK (version >= 1);

-- The week starts on a Saturday (ISO 6) (HR-5). Whole paras: set 0–30 (0: no shabina that week),
-- recited at most what was set; lokma and mistakes 0–999 (a sitting of several paras).
ALTER TABLE hifz_shabina_weeks
  ADD CONSTRAINT hifz_shabina_weeks_saturday CHECK (extract(isodow FROM week_start) = 6),
  ADD CONSTRAINT hifz_shabina_weeks_paras CHECK (
    paras_set BETWEEN 0 AND 30 AND paras_recited BETWEEN 0 AND paras_set),
  ADD CONSTRAINT hifz_shabina_weeks_counts CHECK (
    lokma BETWEEN 0 AND 999 AND mistakes BETWEEN 0 AND 999),
  ADD CONSTRAINT hifz_shabina_weeks_remark CHECK (
    remark IS NULL OR char_length(remark) BETWEEN 1 AND 300),
  ADD CONSTRAINT hifz_shabina_weeks_version CHECK (version >= 1);
