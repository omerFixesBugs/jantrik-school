-- AlterTable
ALTER TABLE "document_requests" ADD COLUMN     "fee_due_id" UUID,
ADD COLUMN     "fee_override_reason" TEXT;

-- CreateTable
CREATE TABLE "document_request_fees" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" "document_request_kind" NOT NULL,
    "fee_head_id" UUID NOT NULL,
    "amount_paisa" INTEGER NOT NULL,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_request_fees_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "document_request_fees_tenant_id_fee_head_id_idx" ON "document_request_fees"("tenant_id", "fee_head_id");

-- CreateIndex
CREATE UNIQUE INDEX "document_request_fees_tenant_id_kind_key" ON "document_request_fees"("tenant_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "document_requests_tenant_id_fee_due_id_key" ON "document_requests"("tenant_id", "fee_due_id");

-- AddForeignKey
-- The due is the request's own student's (review of #124: the key fee_dues keeps for that).
ALTER TABLE "document_requests" ADD CONSTRAINT "document_requests_tenant_id_fee_due_id_student_id_fkey" FOREIGN KEY ("tenant_id", "fee_due_id", "student_id") REFERENCES "fee_dues"("tenant_id", "id", "student_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "document_request_fees" ADD CONSTRAINT "document_request_fees_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "document_request_fees" ADD CONSTRAINT "document_request_fees_tenant_id_fee_head_id_fkey" FOREIGN KEY ("tenant_id", "fee_head_id") REFERENCES "fee_heads"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "document_request_fees" ADD CONSTRAINT "document_request_fees_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE RESTRICT;


-- A one-off charge's period (DR-B; docs/fees.md → One-off charges): `DOC:<request id>` beside the
-- planned ones. Tier C: a CHECK on fee_dues, an existing money table.
ALTER TABLE "fee_dues" DROP CONSTRAINT fee_dues_period_key;
ALTER TABLE "fee_dues"
  ADD CONSTRAINT fee_dues_period_key CHECK (
    period_key ~ '^(ONCE|Y|[0-9]{4}-(0[1-9]|1[0-2])|(T|DOC):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$');

-- A request's fee: only once approved (never while REQUESTED); its period names the request. The
-- override reason only on an issued request.
ALTER TABLE "document_requests"
  ADD CONSTRAINT document_requests_fee_decided CHECK (fee_due_id IS NULL OR status <> 'REQUESTED'),
  ADD CONSTRAINT document_requests_fee_override CHECK (
    fee_override_reason IS NULL
    OR (status = 'ISSUED' AND char_length(btrim(fee_override_reason)) BETWEEN 10 AND 500)
  );
GRANT UPDATE (fee_due_id, fee_override_reason) ON document_requests TO jantrik_app;

ALTER TABLE "document_request_fees"
  ADD CONSTRAINT document_request_fees_amount CHECK (amount_paisa BETWEEN 1 AND 10000000);

-- Row-level security: the new-table checklist (docs/database.md).
ALTER TABLE document_request_fees ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_request_fees FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON document_request_fees
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
GRANT SELECT, INSERT, DELETE ON document_request_fees TO jantrik_app;
GRANT UPDATE (fee_head_id, amount_paisa, updated_by_id, updated_at) ON document_request_fees TO jantrik_app;
