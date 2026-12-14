-- CreateEnum
CREATE TYPE "diary_digest_outcome" AS ENUM ('SENT', 'NOTHING_TO_SEND', 'FAILED_OVER_CAP', 'EXPIRED');

-- CreateTable
CREATE TABLE "diary_digest_runs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "run_date" DATE NOT NULL,
    "outcome" "diary_digest_outcome" NOT NULL,
    "phones" INTEGER NOT NULL DEFAULT 0,
    "queued" INTEGER NOT NULL DEFAULT 0,
    "needed" INTEGER,
    "cap_left" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "diary_digest_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "diary_digest_runs_tenant_id_run_date_key" ON "diary_digest_runs"("tenant_id", "run_date");

-- CreateIndex
CREATE UNIQUE INDEX "diary_digest_runs_tenant_id_id_key" ON "diary_digest_runs"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "diary_digest_runs" ADD CONSTRAINT "diary_digest_runs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ───── Hand-written (diary item 11, DI-3b, docs/plans/diary-item-11.md) ─────
-- One evening SMS run per institute and day, written in the transaction that queues its SMS: a
-- retried or doubled job finds it and sends nothing again. Never changed or deleted by the app.
ALTER TABLE diary_digest_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE diary_digest_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON diary_digest_runs
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
GRANT SELECT, INSERT ON diary_digest_runs TO jantrik_app;

ALTER TABLE diary_digest_runs
  ADD CONSTRAINT diary_digest_runs_counts CHECK (phones >= 0 AND queued >= 0 AND queued <= phones),
  -- The cap's numbers belong to FAILED_OVER_CAP alone, and it always has them.
  ADD CONSTRAINT diary_digest_runs_over_cap CHECK (
    (outcome = 'FAILED_OVER_CAP') = (needed IS NOT NULL AND cap_left IS NOT NULL)
    AND (needed IS NULL OR needed > cap_left)
    AND (cap_left IS NULL OR cap_left >= 0)
  ),
  -- Nothing is queued unless it was SENT.
  ADD CONSTRAINT diary_digest_runs_queued CHECK (outcome = 'SENT' OR queued = 0);
