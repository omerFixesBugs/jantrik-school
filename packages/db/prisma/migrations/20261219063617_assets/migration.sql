-- Phase 2 item 6, the asset register (docs/plans/phase2.md → P2-6, docs/assets.md): the tag prefix
-- and its counter, categories, locations, the assets (each tag code is printed as a QR label) and
-- their log of notes, problems, service and changes. Five new tenant tables; no policy, grant,
-- column or function of an existing table changes. Nothing is deleted: no DELETE grant on any of
-- them. No money: no price, cost or value column.

-- CreateEnum
CREATE TYPE "asset_condition" AS ENUM ('GOOD', 'FAIR', 'POOR', 'BROKEN');

-- CreateEnum
CREATE TYPE "asset_status" AS ENUM ('IN_USE', 'IN_STORE', 'IN_REPAIR', 'LOST', 'DISPOSED');

-- CreateEnum
CREATE TYPE "asset_log_kind" AS ENUM ('NOTE', 'PROBLEM', 'INSPECTION', 'SERVICE', 'REPAIR', 'CHANGE', 'RESOLVED');

-- CreateTable
CREATE TABLE "asset_settings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "tag_prefix" TEXT NOT NULL DEFAULT 'A',
    "last_tag_no" INTEGER NOT NULL DEFAULT 0,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "asset_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "asset_categories" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name_bn" TEXT NOT NULL,
    "name_en" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "asset_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "asset_locations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name_bn" TEXT NOT NULL,
    "name_en" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "asset_locations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "tag_code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category_id" UUID,
    "location_id" UUID,
    "brand_model" TEXT,
    "serial_no" TEXT,
    "acquired_on" DATE,
    "custodian_user_id" UUID,
    "note" TEXT,
    "condition" "asset_condition" NOT NULL DEFAULT 'GOOD',
    "status" "asset_status" NOT NULL DEFAULT 'IN_USE',
    "next_service_on" DATE,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "asset_log_entries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "kind" "asset_log_kind" NOT NULL,
    "happened_on" DATE NOT NULL,
    "by_user_id" UUID NOT NULL,
    "note" TEXT,
    "changes" JSONB,
    "problem_id" UUID,
    "closed_at" TIMESTAMPTZ(3),
    "closed_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "asset_log_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "asset_settings_tenant_id_key" ON "asset_settings"("tenant_id");

-- CreateIndex
CREATE INDEX "asset_settings_updated_by_id_idx" ON "asset_settings"("updated_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "asset_settings_tenant_id_id_key" ON "asset_settings"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "asset_categories_tenant_id_id_key" ON "asset_categories"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "asset_categories_tenant_id_name_bn_key" ON "asset_categories"("tenant_id", "name_bn");

-- CreateIndex
CREATE UNIQUE INDEX "asset_locations_tenant_id_id_key" ON "asset_locations"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "asset_locations_tenant_id_name_bn_key" ON "asset_locations"("tenant_id", "name_bn");

-- CreateIndex
CREATE INDEX "assets_tenant_id_name_idx" ON "assets"("tenant_id", "name");

-- CreateIndex
CREATE INDEX "assets_tenant_id_category_id_idx" ON "assets"("tenant_id", "category_id");

-- CreateIndex
CREATE INDEX "assets_tenant_id_location_id_idx" ON "assets"("tenant_id", "location_id");

-- CreateIndex
CREATE INDEX "assets_tenant_id_custodian_user_id_idx" ON "assets"("tenant_id", "custodian_user_id");

-- CreateIndex
CREATE INDEX "assets_tenant_id_status_idx" ON "assets"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "assets_tenant_id_next_service_on_idx" ON "assets"("tenant_id", "next_service_on");

-- CreateIndex
CREATE INDEX "assets_created_by_id_idx" ON "assets"("created_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "assets_tenant_id_id_key" ON "assets"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "assets_tenant_id_tag_code_key" ON "assets"("tenant_id", "tag_code");

-- CreateIndex
CREATE INDEX "asset_log_entries_tenant_id_asset_id_created_at_idx" ON "asset_log_entries"("tenant_id", "asset_id", "created_at");

-- CreateIndex
CREATE INDEX "asset_log_entries_open_problems_idx" ON "asset_log_entries"("tenant_id", "created_at") WHERE (kind = 'PROBLEM' AND closed_at IS NULL);

-- CreateIndex
CREATE INDEX "asset_log_entries_by_user_id_idx" ON "asset_log_entries"("by_user_id");

-- CreateIndex
CREATE INDEX "asset_log_entries_closed_by_id_idx" ON "asset_log_entries"("closed_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "asset_log_entries_tenant_id_id_key" ON "asset_log_entries"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "asset_log_entries_tenant_id_asset_id_id_key" ON "asset_log_entries"("tenant_id", "asset_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "asset_log_entries_one_resolution" ON "asset_log_entries"("tenant_id", "problem_id") WHERE (problem_id IS NOT NULL);

-- AddForeignKey
ALTER TABLE "asset_settings" ADD CONSTRAINT "asset_settings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "asset_settings" ADD CONSTRAINT "asset_settings_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "asset_categories" ADD CONSTRAINT "asset_categories_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "asset_locations" ADD CONSTRAINT "asset_locations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_tenant_id_category_id_fkey" FOREIGN KEY ("tenant_id", "category_id") REFERENCES "asset_categories"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_tenant_id_location_id_fkey" FOREIGN KEY ("tenant_id", "location_id") REFERENCES "asset_locations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_tenant_id_custodian_user_id_fkey" FOREIGN KEY ("tenant_id", "custodian_user_id") REFERENCES "staff_profiles"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "asset_log_entries" ADD CONSTRAINT "asset_log_entries_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "asset_log_entries" ADD CONSTRAINT "asset_log_entries_tenant_id_asset_id_fkey" FOREIGN KEY ("tenant_id", "asset_id") REFERENCES "assets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "asset_log_entries" ADD CONSTRAINT "asset_log_entries_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "asset_log_entries" ADD CONSTRAINT "asset_log_entries_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "asset_log_entries" ADD CONSTRAINT "asset_log_entries_tenant_id_asset_id_problem_id_fkey" FOREIGN KEY ("tenant_id", "asset_id", "problem_id") REFERENCES "asset_log_entries"("tenant_id", "asset_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───────────────────────────── Row-Level Security ─────────────────────────────
-- Forced RLS with the wrapped tenant_isolation policy, like every tenant table.
ALTER TABLE asset_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE asset_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON asset_settings
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE asset_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE asset_categories FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON asset_categories
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE asset_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE asset_locations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON asset_locations
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE assets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON assets
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE asset_log_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE asset_log_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON asset_log_entries
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- The tag prefix and its counter (P2-6.4).
GRANT SELECT, INSERT ON asset_settings TO jantrik_app;
GRANT UPDATE (tag_prefix, last_tag_no, updated_by_id, updated_at) ON asset_settings TO jantrik_app;

-- A category or location is turned off, never deleted: its assets keep it (P2-6.3).
GRANT SELECT, INSERT ON asset_categories TO jantrik_app;
GRANT UPDATE (name_bn, name_en, sort_order, is_active, updated_at) ON asset_categories TO jantrik_app;
GRANT SELECT, INSERT ON asset_locations TO jantrik_app;
GRANT UPDATE (name_bn, name_en, sort_order, is_active, updated_at) ON asset_locations TO jantrik_app;

-- An asset's details change; its tag (the printed label) and its creator never do. LOST and
-- DISPOSED are statuses: never deleted (P2-6.3, P2-6.4).
GRANT SELECT, INSERT ON assets TO jantrik_app;
GRANT UPDATE (name, category_id, location_id, brand_model, serial_no, acquired_on,
  custodian_user_id, note, condition, status, next_service_on, updated_at) ON assets TO jantrik_app;

-- The log is history: append-only, except a problem's own closing columns (P2-6.6).
GRANT SELECT, INSERT ON asset_log_entries TO jantrik_app;
GRANT UPDATE (closed_at, closed_by_id, updated_at) ON asset_log_entries TO jantrik_app;

-- ───────────────────────────── CHECKs ─────────────────────────────
-- Names are one line of plain text; notes may break lines; no other control or direction-override
-- character, trimmed, something besides spaces (the API's zod schemas say the same).
ALTER TABLE asset_settings
  ADD CONSTRAINT asset_settings_tag_prefix CHECK (tag_prefix ~ '^[A-Z0-9]{0,8}$'),
  ADD CONSTRAINT asset_settings_last_tag_no CHECK (last_tag_no >= 0);

ALTER TABLE asset_categories
  ADD CONSTRAINT asset_categories_name_bn
    CHECK (char_length(name_bn) BETWEEN 1 AND 60 AND name_bn = btrim(name_bn) AND name_bn ~ '\S'
      AND name_bn !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'),
  ADD CONSTRAINT asset_categories_name_en
    CHECK (name_en IS NULL OR (char_length(name_en) BETWEEN 1 AND 60 AND name_en = btrim(name_en)
      AND name_en ~ '\S' AND name_en !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')),
  ADD CONSTRAINT asset_categories_sort_order CHECK (sort_order >= 0);

ALTER TABLE asset_locations
  ADD CONSTRAINT asset_locations_name_bn
    CHECK (char_length(name_bn) BETWEEN 1 AND 60 AND name_bn = btrim(name_bn) AND name_bn ~ '\S'
      AND name_bn !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'),
  ADD CONSTRAINT asset_locations_name_en
    CHECK (name_en IS NULL OR (char_length(name_en) BETWEEN 1 AND 60 AND name_en = btrim(name_en)
      AND name_en ~ '\S' AND name_en !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')),
  ADD CONSTRAINT asset_locations_sort_order CHECK (sort_order >= 0);

-- The tag is the label: upper-case ASCII letters, digits, '-' and '.', at most 18, no '/' (it sits
-- in the QR's path, P2-6.4). The serial number is printable ASCII as typed, trimmed.
ALTER TABLE assets
  ADD CONSTRAINT assets_tag_code CHECK (tag_code ~ '^[A-Z0-9][A-Z0-9.-]{0,17}$'),
  ADD CONSTRAINT assets_name
    CHECK (char_length(name) BETWEEN 1 AND 120 AND name = btrim(name) AND name ~ '\S'
      AND name !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'),
  ADD CONSTRAINT assets_brand_model
    CHECK (brand_model IS NULL OR (char_length(brand_model) BETWEEN 1 AND 120
      AND brand_model = btrim(brand_model) AND brand_model ~ '\S'
      AND brand_model !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')),
  ADD CONSTRAINT assets_serial_no
    CHECK (serial_no IS NULL OR serial_no ~ '^[!-~]([ -~]{0,58}[!-~])?$'),
  ADD CONSTRAINT assets_acquired_on CHECK (acquired_on IS NULL OR acquired_on >= DATE '1900-01-01'),
  ADD CONSTRAINT assets_next_service_on
    CHECK (next_service_on IS NULL OR next_service_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  ADD CONSTRAINT assets_note
    CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 1000
      AND note = btrim(note, E' \t\n') AND note ~ '\S'
      AND note !~ '[\u0001-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'));

-- A note on every entry a person writes (a CHANGE's is optional); `changes` exactly on a CHANGE;
-- a problem exactly on a RESOLVED; only a PROBLEM is closed, with who closed it (P2-6.6).
ALTER TABLE asset_log_entries
  ADD CONSTRAINT asset_log_entries_note
    CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 1000
      AND note = btrim(note, E' \t\n') AND note ~ '\S'
      AND note !~ '[\u0001-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')),
  ADD CONSTRAINT asset_log_entries_note_needed CHECK (kind = 'CHANGE' OR note IS NOT NULL),
  ADD CONSTRAINT asset_log_entries_changes
    CHECK ((kind = 'CHANGE') = (changes IS NOT NULL)
      AND (changes IS NULL OR jsonb_typeof(changes) = 'object')),
  ADD CONSTRAINT asset_log_entries_problem
    CHECK ((kind = 'RESOLVED') = (problem_id IS NOT NULL) AND (problem_id IS NULL OR problem_id <> id)),
  ADD CONSTRAINT asset_log_entries_closed
    CHECK ((closed_at IS NULL) = (closed_by_id IS NULL) AND (closed_at IS NULL OR kind = 'PROBLEM'));
