-- Madrasa pack 1c: Hijri dates (docs/calendar.md, docs/plans/sprint-2-madrasa-phase-1.md).
-- institute_types.show_hijri is the type's default (template data; QAWMI on). calendar_settings is
-- a tenant table with at most one row per institute, written on an admin's first save; until then
-- the API answers with the type's default and no adjustment (no backfill: FORCE RLS hides tenant
-- rows from the owner). Forced RLS, the wrapped policy, column grants and no DELETE. Every stored
-- date stays Gregorian; the Hijri date is computed for display only.
-- AlterTable
ALTER TABLE "institute_types" ADD COLUMN     "show_hijri" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "calendar_settings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "show_hijri" BOOLEAN NOT NULL,
    "hijri_adjust_days" SMALLINT NOT NULL DEFAULT 0,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "calendar_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "calendar_settings_tenant_id_key" ON "calendar_settings"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "calendar_settings_tenant_id_id_key" ON "calendar_settings"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "calendar_settings" ADD CONSTRAINT "calendar_settings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "calendar_settings" ADD CONSTRAINT "calendar_settings_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE RESTRICT;

-- Row-Level Security (docs/database.md → Checklist).
ALTER TABLE calendar_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON calendar_settings
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- Inserted on the first save, then only the settings change; never deleted (the audit log keeps
-- the history). institute_types: the table-level SELECT grants cover the new column.
GRANT SELECT, INSERT ON calendar_settings TO jantrik_app;
GRANT UPDATE (show_hijri, hijri_adjust_days, updated_by_id, updated_at) ON calendar_settings TO jantrik_app;

-- A day earlier, none, or a day later than the Bangladesh base (MP-25).
ALTER TABLE calendar_settings
  ADD CONSTRAINT calendar_settings_hijri_adjust_days CHECK (hijri_adjust_days BETWEEN -1 AND 1);
