-- Sprint 1 P9a (docs/plans/sprint-1-p9-documents-register.md → Database, docs/documents.md → The
-- register): every issued ID card, transfer certificate, testimonial and marksheet, with a gap-free
-- serial per institute, kind and year, the exact template version it prints with, a snapshot of
-- what it printed and the SHA-256 of its verification code (the code itself is never stored).

-- CreateEnum
CREATE TYPE "document_revoke_reason" AS ENUM ('LOST', 'DAMAGED', 'WRONG_DATA', 'REPLACED', 'CANCELLED', 'OTHER');

-- CreateTable
CREATE TABLE "issued_documents" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" "document_kind" NOT NULL,
    "student_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "template_version" INTEGER NOT NULL,
    "serial_year" SMALLINT NOT NULL,
    "serial_no" INTEGER NOT NULL,
    "verify_code_hash" BYTEA NOT NULL,
    "code_key_fp" CHAR(8) NOT NULL,
    "exam_id" UUID,
    "data" JSONB NOT NULL,
    "student_name_bn" TEXT,
    "student_name_en" TEXT,
    "class_label_bn" TEXT,
    "class_label_en" TEXT,
    "issued_on" DATE NOT NULL,
    "issued_by_id" UUID,
    "print_count" INTEGER NOT NULL DEFAULT 1,
    "last_printed_at" TIMESTAMPTZ(3),
    "last_printed_by_id" UUID,
    "revoked_at" TIMESTAMPTZ(3),
    "revoke_reason" "document_revoke_reason",
    "revoke_note" TEXT,
    "revoked_by_id" UUID,
    "reissue_of_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "issued_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_serial_counters" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" "document_kind" NOT NULL,
    "year" SMALLINT NOT NULL,
    "next_value" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_serial_counters_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "issued_documents_verify_code_hash_key" ON "issued_documents"("verify_code_hash");

-- CreateIndex
CREATE INDEX "issued_documents_tenant_id_student_id_kind_idx" ON "issued_documents"("tenant_id", "student_id", "kind");

-- CreateIndex
CREATE INDEX "issued_documents_tenant_id_issued_on_idx" ON "issued_documents"("tenant_id", "issued_on" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "issued_documents_tenant_id_id_key" ON "issued_documents"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "issued_documents_tenant_id_kind_serial_year_serial_no_key" ON "issued_documents"("tenant_id", "kind", "serial_year", "serial_no");

-- CreateIndex
CREATE UNIQUE INDEX "issued_documents_tenant_id_reissue_of_id_key" ON "issued_documents"("tenant_id", "reissue_of_id");

-- CreateIndex
CREATE UNIQUE INDEX "issued_documents_one_live_per_student" ON "issued_documents"("tenant_id", "student_id", "kind") WHERE ((kind = ANY (ARRAY['ID_CARD'::document_kind, 'TC'::document_kind])) AND (revoked_at IS NULL));

-- CreateIndex
CREATE UNIQUE INDEX "issued_documents_one_live_marksheet" ON "issued_documents"("tenant_id", "student_id", "exam_id") WHERE ((kind = 'MARKSHEET'::document_kind) AND (revoked_at IS NULL));

-- CreateIndex
CREATE UNIQUE INDEX "document_serial_counters_tenant_id_id_key" ON "document_serial_counters"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "document_serial_counters_tenant_id_kind_year_key" ON "document_serial_counters"("tenant_id", "kind", "year");

-- AddForeignKey
ALTER TABLE "issued_documents" ADD CONSTRAINT "issued_documents_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "issued_documents" ADD CONSTRAINT "issued_documents_tenant_id_student_id_fkey" FOREIGN KEY ("tenant_id", "student_id") REFERENCES "students"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "issued_documents" ADD CONSTRAINT "issued_documents_tenant_id_template_id_template_version_fkey" FOREIGN KEY ("tenant_id", "template_id", "template_version") REFERENCES "document_template_versions"("tenant_id", "template_id", "version") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "issued_documents" ADD CONSTRAINT "issued_documents_tenant_id_exam_id_fkey" FOREIGN KEY ("tenant_id", "exam_id") REFERENCES "exams"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "issued_documents" ADD CONSTRAINT "issued_documents_issued_by_id_fkey" FOREIGN KEY ("issued_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "issued_documents" ADD CONSTRAINT "issued_documents_last_printed_by_id_fkey" FOREIGN KEY ("last_printed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "issued_documents" ADD CONSTRAINT "issued_documents_revoked_by_id_fkey" FOREIGN KEY ("revoked_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "issued_documents" ADD CONSTRAINT "issued_documents_tenant_id_reissue_of_id_fkey" FOREIGN KEY ("tenant_id", "reissue_of_id") REFERENCES "issued_documents"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "document_serial_counters" ADD CONSTRAINT "document_serial_counters_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───────────────────────────── RLS ─────────────────────────────
ALTER TABLE issued_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE issued_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON issued_documents
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
-- A revoked document never changes again (P5's pattern for applied rows): an UPDATE sees only live
-- rows, so the revocation itself can still be written and nothing after it (zero rows updated).
CREATE POLICY issued_documents_frozen_when_revoked ON issued_documents AS RESTRICTIVE FOR UPDATE
  USING (revoked_at IS NULL)
  WITH CHECK (true);

ALTER TABLE document_serial_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_serial_counters FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON document_serial_counters
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- History: no DELETE. What was issued (kind, student, template version, serial, code hash, the
-- snapshot, the public fields, the date, the reissue link) never changes; only the printing
-- counters and the one-way revocation do.
GRANT SELECT, INSERT ON issued_documents TO jantrik_app;
GRANT UPDATE (print_count, last_printed_at, last_printed_by_id, revoked_at, revoke_reason,
              revoke_note, revoked_by_id, updated_at)
  ON issued_documents TO jantrik_app;
-- The counter row's next value only (INSERT … ON CONFLICT DO UPDATE in the issuing transaction).
GRANT SELECT, INSERT ON document_serial_counters TO jantrik_app;
GRANT UPDATE (next_value, updated_at) ON document_serial_counters TO jantrik_app;

-- ───────────────────────────── Checks ─────────────────────────────
-- Null-safe: each CHECK is written so a NULL cannot slip through as "unknown".
ALTER TABLE issued_documents
  ADD CONSTRAINT issued_documents_kind CHECK (kind <> 'ADMIT_CARD'),
  ADD CONSTRAINT issued_documents_serial_year CHECK (serial_year BETWEEN 2000 AND 2100),
  ADD CONSTRAINT issued_documents_serial_no CHECK (serial_no BETWEEN 1 AND 99999999),
  ADD CONSTRAINT issued_documents_issued_year CHECK (extract(year FROM issued_on) = serial_year),
  ADD CONSTRAINT issued_documents_code_hash CHECK (octet_length(verify_code_hash) = 32),
  ADD CONSTRAINT issued_documents_code_key_fp CHECK (code_key_fp ~ '^[0-9a-f]{8}$'),
  ADD CONSTRAINT issued_documents_exam CHECK ((kind = 'MARKSHEET') = (exam_id IS NOT NULL)),
  ADD CONSTRAINT issued_documents_data CHECK (
    jsonb_typeof(data) = 'object' AND octet_length(data::text) <= 131072),
  ADD CONSTRAINT issued_documents_student_name CHECK (
    (student_name_bn IS NOT NULL OR student_name_en IS NOT NULL)
    AND (student_name_bn IS NULL OR char_length(student_name_bn) BETWEEN 1 AND 200)
    AND (student_name_en IS NULL OR char_length(student_name_en) BETWEEN 1 AND 200)),
  ADD CONSTRAINT issued_documents_class_label CHECK (
    (class_label_bn IS NULL OR char_length(class_label_bn) BETWEEN 1 AND 120)
    AND (class_label_en IS NULL OR char_length(class_label_en) BETWEEN 1 AND 120)),
  ADD CONSTRAINT issued_documents_print_count CHECK (print_count >= 1),
  ADD CONSTRAINT issued_documents_printed CHECK (
    last_printed_by_id IS NULL OR last_printed_at IS NOT NULL),
  ADD CONSTRAINT issued_documents_revoked CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL)),
  ADD CONSTRAINT issued_documents_revoke_note CHECK (
    revoke_note IS NULL OR (revoked_at IS NOT NULL AND char_length(revoke_note) <= 500)),
  ADD CONSTRAINT issued_documents_revoked_by CHECK (revoked_by_id IS NULL OR revoked_at IS NOT NULL),
  ADD CONSTRAINT issued_documents_reissue_of CHECK (reissue_of_id IS NULL OR reissue_of_id <> id);

ALTER TABLE document_serial_counters
  ADD CONSTRAINT document_serial_counters_kind CHECK (kind <> 'ADMIT_CARD'),
  ADD CONSTRAINT document_serial_counters_year CHECK (year BETWEEN 2000 AND 2100),
  ADD CONSTRAINT document_serial_counters_next_value CHECK (next_value BETWEEN 2 AND 100000000);
