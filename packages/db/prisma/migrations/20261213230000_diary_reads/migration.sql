-- CreateTable
CREATE TABLE "diary_reads" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "entry_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "read_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "diary_reads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "diary_reads_tenant_id_user_id_idx" ON "diary_reads"("tenant_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "diary_reads_tenant_id_id_key" ON "diary_reads"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "diary_reads_tenant_id_entry_id_user_id_key" ON "diary_reads"("tenant_id", "entry_id", "user_id");

-- AddForeignKey
ALTER TABLE "diary_reads" ADD CONSTRAINT "diary_reads_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "diary_reads" ADD CONSTRAINT "diary_reads_tenant_id_entry_id_fkey" FOREIGN KEY ("tenant_id", "entry_id") REFERENCES "diary_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "diary_reads" ADD CONSTRAINT "diary_reads_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ───── Hand-written (diary item 11, DI-3c, docs/plans/diary-item-11.md) ─────
-- Which diary entries a person has seen (the guardian's unread count), as notice_reads: history,
-- never changed or deleted; each person marks only their own.
ALTER TABLE diary_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE diary_reads FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON diary_reads
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
-- Nobody marks an entry read for someone else.
CREATE POLICY diary_reads_own_insert ON diary_reads AS RESTRICTIVE FOR INSERT
  WITH CHECK (user_id = (SELECT app_current_user_id()));
GRANT SELECT, INSERT ON diary_reads TO jantrik_app;
