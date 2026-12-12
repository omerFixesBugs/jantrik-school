-- AlterTable
ALTER TABLE "attendance_devices" ALTER COLUMN "serial_no" DROP NOT NULL;

-- AlterTable
ALTER TABLE "device_punches" ADD COLUMN     "import_id" UUID;

-- CreateTable
CREATE TABLE "device_log_imports" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "file_name" TEXT NOT NULL,
    "file_sha256" TEXT NOT NULL,
    "rows_total" INTEGER NOT NULL,
    "stored" INTEGER NOT NULL,
    "duplicates" INTEGER NOT NULL,
    "skipped" INTEGER NOT NULL,
    "first_date" DATE,
    "last_date" DATE,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "device_log_imports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "device_log_imports_tenant_id_created_at_idx" ON "device_log_imports"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "device_log_imports_tenant_id_id_key" ON "device_log_imports"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "device_punches" ADD CONSTRAINT "device_punches_tenant_id_import_id_fkey" FOREIGN KEY ("tenant_id", "import_id") REFERENCES "device_log_imports"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "device_log_imports" ADD CONSTRAINT "device_log_imports_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "device_log_imports" ADD CONSTRAINT "device_log_imports_tenant_id_device_id_fkey" FOREIGN KEY ("tenant_id", "device_id") REFERENCES "attendance_devices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "device_log_imports" ADD CONSTRAINT "device_log_imports_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ─────────────── Device log import (docs/plans/device-log-import.md, Tier C) ───────────────
-- A device without a serial number is a file-import device (no ADMS): the receiver looks devices
-- up by serial number only (ingest_find_device), so it can never reach one. The format CHECK
-- (attendance_devices_serial_format) passes NULL; the active-serial unique index ignores NULLs.

-- The batches: written only by import_store_punches (next migration), which takes the institute
-- and the person from the signed context and computes the counts; the app only reads them.
ALTER TABLE device_log_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE device_log_imports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON device_log_imports
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
GRANT SELECT ON device_log_imports TO jantrik_app;
-- The function's owner inserts them, inside the signed context (tenant_isolation applies to it
-- too: it has no policy of its own on this table, so it sees and writes the context's institute
-- only).
GRANT INSERT ON device_log_imports TO jantrik_ingest;

ALTER TABLE device_log_imports
  ADD CONSTRAINT device_log_imports_file_name_format
    CHECK (char_length(btrim(file_name)) BETWEEN 1 AND 200 AND file_name !~ '[[:cntrl:]]'),
  ADD CONSTRAINT device_log_imports_file_sha256_format CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT device_log_imports_counts
    CHECK (stored >= 0 AND duplicates >= 0 AND skipped >= 0
           AND rows_total = stored + duplicates + skipped),
  ADD CONSTRAINT device_log_imports_dates
    CHECK ((stored = 0 AND first_date IS NULL AND last_date IS NULL)
           OR (stored > 0 AND first_date IS NOT NULL AND last_date >= first_date));

-- device_punches.import_id: set only at insert (the function); the app's column UPDATE grant on
-- device_punches (processing and review columns) does not include it, so it never changes.
