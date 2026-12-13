-- CreateEnum
CREATE TYPE "document_request_kind" AS ENUM ('TC', 'TESTIMONIAL');

-- CreateEnum
CREATE TYPE "document_request_status" AS ENUM ('REQUESTED', 'APPROVED', 'ISSUED', 'REJECTED', 'CANCELLED');

-- CreateTable
CREATE TABLE "document_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "kind" "document_request_kind" NOT NULL,
    "status" "document_request_status" NOT NULL DEFAULT 'REQUESTED',
    "details" JSONB NOT NULL,
    "reject_reason" TEXT,
    "requested_by_id" UUID,
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "issued_document_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "document_requests_tenant_id_status_created_at_idx" ON "document_requests"("tenant_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "document_requests_tenant_id_student_id_idx" ON "document_requests"("tenant_id", "student_id");

-- CreateIndex
CREATE INDEX "document_requests_tenant_id_issued_document_id_idx" ON "document_requests"("tenant_id", "issued_document_id");

-- CreateIndex
CREATE UNIQUE INDEX "document_requests_tenant_id_id_key" ON "document_requests"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "document_requests_one_open" ON "document_requests"("tenant_id", "student_id", "kind") WHERE (status = ANY (ARRAY['REQUESTED'::document_request_status, 'APPROVED'::document_request_status]));

-- AddForeignKey
ALTER TABLE "document_requests" ADD CONSTRAINT "document_requests_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "document_requests" ADD CONSTRAINT "document_requests_tenant_id_student_id_fkey" FOREIGN KEY ("tenant_id", "student_id") REFERENCES "students"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "document_requests" ADD CONSTRAINT "document_requests_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "document_requests" ADD CONSTRAINT "document_requests_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "document_requests" ADD CONSTRAINT "document_requests_tenant_id_issued_document_id_fkey" FOREIGN KEY ("tenant_id", "issued_document_id") REFERENCES "issued_documents"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- The request's shape (docs/documents.md → Requests): the details a JSON object of at most 4 KB; a
-- reason only and always on a rejection; a paper only and always once issued; a decision once it
-- leaves REQUESTED (approved, rejected, cancelled or issued).
ALTER TABLE "document_requests"
  ADD CONSTRAINT document_requests_details_object CHECK (jsonb_typeof(details) = 'object'),
  ADD CONSTRAINT document_requests_details_size CHECK (octet_length(details::text) <= 4096),
  ADD CONSTRAINT document_requests_reject_reason CHECK (
    (status = 'REJECTED') = (reject_reason IS NOT NULL)
    AND (reject_reason IS NULL OR (btrim(reject_reason) <> '' AND char_length(reject_reason) <= 300))
  ),
  ADD CONSTRAINT document_requests_issued CHECK ((status = 'ISSUED') = (issued_document_id IS NOT NULL)),
  ADD CONSTRAINT document_requests_decided CHECK ((status = 'REQUESTED') = (decided_at IS NULL));

-- Row-level security: the new-table checklist (docs/database.md).
ALTER TABLE document_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON document_requests
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- Never deleted: a request is closed by its status. Only the decision's columns change.
GRANT SELECT, INSERT ON document_requests TO jantrik_app;
GRANT UPDATE (status, reject_reason, decided_by_id, decided_at, issued_document_id, updated_at)
  ON document_requests TO jantrik_app;
