-- CreateTable
CREATE TABLE "diary_settings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "evening_sms" BOOLEAN NOT NULL DEFAULT false,
    "evening_time" TEXT NOT NULL DEFAULT '17:00',
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "diary_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "diary_settings_tenant_id_key" ON "diary_settings"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "diary_settings_tenant_id_id_key" ON "diary_settings"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "diary_settings" ADD CONSTRAINT "diary_settings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "diary_settings" ADD CONSTRAINT "diary_settings_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE RESTRICT;


-- ───── Hand-written (diary item 11, DI-3a, docs/plans/diary-item-11.md) ─────
-- The class diary's settings: at most one row per institute (no row: the defaults, the evening SMS
-- off at 17:00). Only the switch, the time, the version and who changed it ever change; the row is
-- never deleted (it leaves with the institute).

-- ───────────────────────────── RLS ─────────────────────────────
ALTER TABLE diary_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE diary_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON diary_settings
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
GRANT SELECT, INSERT ON diary_settings TO jantrik_app;
GRANT UPDATE (evening_sms, evening_time, version, updated_by_id, updated_at)
  ON diary_settings TO jantrik_app;

-- ───────────────────────────── CHECKs ─────────────────────────────
-- The time as the API leaves it (packages/shared diarySettingsSchema): "HH:MM", outside the
-- broadcasts' quiet hours (21:00 to 08:00, QUIET_HOURS) with an hour to spare for the run (every
-- 5 minutes) and the SMS queue before 21:00: 08:00 to 20:00.
ALTER TABLE diary_settings
  ADD CONSTRAINT diary_settings_evening_time CHECK (
    evening_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    AND evening_time >= '08:00'
    AND evening_time <= '20:00'
  ),
  ADD CONSTRAINT diary_settings_version CHECK (version >= 1);
