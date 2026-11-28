-- Documents (sprint 1 P8a, docs/documents.md): presets (global, read-only for the app),
-- institute templates (archived, never deleted), their immutable versions (P8-B) and their
-- artwork (P8-C, a kind-bound foreign key to a DOCUMENT_ASSET file). Forced RLS on the three
-- tenant tables; the policies call the context function wrapped in (SELECT …). No backfill.
-- CreateEnum
CREATE TYPE "document_kind" AS ENUM ('ID_CARD', 'ADMIT_CARD', 'TC', 'TESTIMONIAL', 'MARKSHEET');

-- CreateEnum
CREATE TYPE "document_page" AS ENUM ('CR80', 'A5', 'A4');

-- CreateEnum
CREATE TYPE "document_orientation" AS ENUM ('PORTRAIT', 'LANDSCAPE');

-- CreateTable
CREATE TABLE "document_template_presets" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "institute_type_key" TEXT,
    "kind" "document_kind" NOT NULL,
    "name_bn" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "locale" "locale" NOT NULL,
    "page" "document_page" NOT NULL,
    "orientation" "document_orientation" NOT NULL,
    "sheet" JSONB,
    "front" JSONB NOT NULL,
    "back" JSONB,
    "schema_version" SMALLINT NOT NULL DEFAULT 1,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_template_presets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_templates" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" "document_kind" NOT NULL,
    "name" TEXT NOT NULL,
    "locale" "locale" NOT NULL,
    "page" "document_page" NOT NULL,
    "orientation" "document_orientation" NOT NULL,
    "sheet" JSONB,
    "front" JSONB NOT NULL,
    "back" JSONB,
    "schema_version" SMALLINT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "source_preset_key" TEXT,
    "archived_at" TIMESTAMPTZ(3),
    "created_by_id" UUID,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_template_versions" (
    "tenant_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "locale" "locale" NOT NULL,
    "page" "document_page" NOT NULL,
    "orientation" "document_orientation" NOT NULL,
    "sheet" JSONB,
    "front" JSONB NOT NULL,
    "back" JSONB,
    "schema_version" SMALLINT NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_template_versions_pkey" PRIMARY KEY ("tenant_id","template_id","version")
);

-- CreateTable
CREATE TABLE "document_template_assets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "file_kind" "stored_file_kind" NOT NULL DEFAULT 'DOCUMENT_ASSET',
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_template_assets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "document_template_presets_key_key" ON "document_template_presets"("key");

-- CreateIndex
CREATE INDEX "document_template_presets_institute_type_key_kind_idx" ON "document_template_presets"("institute_type_key", "kind");

-- CreateIndex
CREATE INDEX "document_templates_tenant_id_kind_archived_at_idx" ON "document_templates"("tenant_id", "kind", "archived_at");

-- CreateIndex
CREATE UNIQUE INDEX "document_templates_tenant_id_id_key" ON "document_templates"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "document_templates_one_default_per_kind" ON "document_templates"("tenant_id", "kind") WHERE (is_default AND (archived_at IS NULL));

-- CreateIndex
CREATE INDEX "document_template_assets_tenant_id_template_id_idx" ON "document_template_assets"("tenant_id", "template_id");

-- CreateIndex
CREATE UNIQUE INDEX "document_template_assets_tenant_id_id_key" ON "document_template_assets"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "document_template_assets_tenant_id_file_id_file_kind_key" ON "document_template_assets"("tenant_id", "file_id", "file_kind");

-- AddForeignKey
ALTER TABLE "document_template_presets" ADD CONSTRAINT "document_template_presets_institute_type_key_fkey" FOREIGN KEY ("institute_type_key") REFERENCES "institute_types"("key") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "document_templates" ADD CONSTRAINT "document_templates_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "document_templates" ADD CONSTRAINT "document_templates_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "document_templates" ADD CONSTRAINT "document_templates_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "document_template_versions" ADD CONSTRAINT "document_template_versions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "document_template_versions" ADD CONSTRAINT "document_template_versions_tenant_id_template_id_fkey" FOREIGN KEY ("tenant_id", "template_id") REFERENCES "document_templates"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "document_template_versions" ADD CONSTRAINT "document_template_versions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "document_template_assets" ADD CONSTRAINT "document_template_assets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "document_template_assets" ADD CONSTRAINT "document_template_assets_tenant_id_template_id_fkey" FOREIGN KEY ("tenant_id", "template_id") REFERENCES "document_templates"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "document_template_assets" ADD CONSTRAINT "document_template_assets_tenant_id_file_id_file_kind_fkey" FOREIGN KEY ("tenant_id", "file_id", "file_kind") REFERENCES "stored_files"("tenant_id", "id", "kind") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "document_template_assets" ADD CONSTRAINT "document_template_assets_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE RESTRICT;

-- ───────────────────────────── RLS ─────────────────────────────
-- The presets are global like template_*: the same for every institute, changed only by
-- Jantrik's seed (seedTemplates, as the owner). No tenant_id, no RLS, SELECT only.
ALTER TABLE document_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON document_templates
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE document_template_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_template_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON document_template_versions
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE document_template_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_template_assets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON document_template_assets
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- Templates: archived, never deleted (no DELETE); kind, source_preset_key, the creator and the
-- tenant never change (no UPDATE on them). Versions and assets are insert-only: a version never
-- changes, an asset lives as long as its template, so every version can always be printed.
GRANT SELECT ON document_template_presets TO jantrik_app;
GRANT SELECT, INSERT ON document_templates TO jantrik_app;
GRANT UPDATE (name, locale, page, orientation, sheet, front, back, schema_version, version,
  is_default, archived_at, updated_by_id, updated_at) ON document_templates TO jantrik_app;
GRANT SELECT, INSERT ON document_template_versions TO jantrik_app;
GRANT SELECT, INSERT ON document_template_assets TO jantrik_app;

-- ───────────────────────────── Checks ─────────────────────────────
-- A layout side is a JSON object of at most 64 KB as stored, a sheet one of at most 2 KB and only
-- for a page smaller than A4. The shapes inside are layoutSchema's (@jantrik/shared), checked by
-- the API on every save and by document-presets.test.ts for the presets.
ALTER TABLE document_template_presets
  ADD CONSTRAINT document_template_presets_key CHECK (key ~ '^[a-z0-9-]{3,60}$'),
  ADD CONSTRAINT document_template_presets_names CHECK (
    char_length(btrim(name_bn)) BETWEEN 1 AND 80 AND char_length(btrim(name_en)) BETWEEN 1 AND 80),
  ADD CONSTRAINT document_template_presets_sheet CHECK (sheet IS NULL OR (
    page <> 'A4' AND jsonb_typeof(sheet) = 'object' AND octet_length(sheet::text) <= 2048)),
  ADD CONSTRAINT document_template_presets_front CHECK (
    jsonb_typeof(front) = 'object' AND octet_length(front::text) <= 65536),
  ADD CONSTRAINT document_template_presets_back CHECK (back IS NULL OR (
    jsonb_typeof(back) = 'object' AND octet_length(back::text) <= 65536)),
  ADD CONSTRAINT document_template_presets_schema_version CHECK (schema_version BETWEEN 1 AND 100);

ALTER TABLE document_templates
  ADD CONSTRAINT document_templates_name CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  ADD CONSTRAINT document_templates_sheet CHECK (sheet IS NULL OR (
    page <> 'A4' AND jsonb_typeof(sheet) = 'object' AND octet_length(sheet::text) <= 2048)),
  ADD CONSTRAINT document_templates_front CHECK (
    jsonb_typeof(front) = 'object' AND octet_length(front::text) <= 65536),
  ADD CONSTRAINT document_templates_back CHECK (back IS NULL OR (
    jsonb_typeof(back) = 'object' AND octet_length(back::text) <= 65536)),
  ADD CONSTRAINT document_templates_schema_version CHECK (schema_version BETWEEN 1 AND 100),
  ADD CONSTRAINT document_templates_version CHECK (version >= 1),
  ADD CONSTRAINT document_templates_default_live CHECK (NOT (is_default AND archived_at IS NOT NULL)),
  ADD CONSTRAINT document_templates_source_preset_key CHECK (
    source_preset_key IS NULL OR source_preset_key ~ '^[a-z0-9-]{3,60}$');

ALTER TABLE document_template_versions
  ADD CONSTRAINT document_template_versions_version CHECK (version >= 1),
  ADD CONSTRAINT document_template_versions_sheet CHECK (sheet IS NULL OR (
    page <> 'A4' AND jsonb_typeof(sheet) = 'object' AND octet_length(sheet::text) <= 2048)),
  ADD CONSTRAINT document_template_versions_front CHECK (
    jsonb_typeof(front) = 'object' AND octet_length(front::text) <= 65536),
  ADD CONSTRAINT document_template_versions_back CHECK (back IS NULL OR (
    jsonb_typeof(back) = 'object' AND octet_length(back::text) <= 65536)),
  ADD CONSTRAINT document_template_versions_schema_version CHECK (schema_version BETWEEN 1 AND 100);

ALTER TABLE document_template_assets
  ADD CONSTRAINT document_template_assets_file_kind CHECK (file_kind = 'DOCUMENT_ASSET');
