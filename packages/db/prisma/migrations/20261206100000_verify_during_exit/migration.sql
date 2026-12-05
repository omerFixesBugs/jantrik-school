-- Issued papers during and after an exit (docs/documents.md → Public verification, docs/exit.md;
-- decision X2a-s answered and P9-H changed by the owner on 6 Dec 2026): "Issued papers must keep
-- verifying while an institute is read-only (a student's TC must not show as revoked because the
-- school is leaving). After the institute is fully gone, the public page should say neutrally that
-- the institute no longer uses Jantrik and to contact it, never 'revoked'."
--
-- 1. exit_document_codes: the SHA-256 of each issued paper's code and its institute, nothing else.
--    The purge (X2b, not built) copies them here first (keepExitDocumentCodes in packages/db),
--    before it deletes issued_documents. A platform table, Jantrik's record like tenant_exits (no
--    tenant_id, no RLS, grants only), kept with the tombstone.
-- 2. document_verify replaced (same signature, owner, search_path and grants; the S32 fields
--    unchanged): ARCHIVED answers as TRIAL, ACTIVE and SUSPENDED; DELETED answers only
--    {instituteName, status: 'INSTITUTE_LEFT'}, from the register's row or a kept hash.

-- CreateTable
CREATE TABLE "exit_document_codes" (
    "code_hash" BYTEA NOT NULL,
    "institute_id" UUID NOT NULL,

    CONSTRAINT "exit_document_codes_pkey" PRIMARY KEY ("code_hash")
);

-- CreateIndex
CREATE INDEX "exit_document_codes_institute_id_idx" ON "exit_document_codes"("institute_id");

-- AddForeignKey
ALTER TABLE "exit_document_codes" ADD CONSTRAINT "exit_document_codes_institute_id_fkey" FOREIGN KEY ("institute_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A SHA-256, as issued_documents.verify_code_hash (issued_documents_code_hash).
ALTER TABLE "exit_document_codes"
  ADD CONSTRAINT exit_document_codes_code_hash CHECK (octet_length(code_hash) = 32);

-- ─────────────────────────── Grants ───────────────────────────
-- A platform table (docs/database.md → Global tables of the platform): no RLS, grants only.
-- jantrik_verify reads the two columns for document_verify; jantrik_app, the platform, the
-- receiver, the logins and every other function owner get nothing. Only the owner login (the
-- migrations, and the purge, X-F) writes it.
GRANT SELECT (code_hash, institute_id) ON exit_document_codes TO jantrik_verify;

-- ─────────────────────────── document_verify ───────────────────────────
-- Only the owner, jantrik_verify, can replace the function, and P9a revoked its CREATE on the
-- schema; jantrik_owner holds the role WITH INHERIT FALSE, SET TRUE. So, as for admission_lookup
-- (20261117300200_admission_lookup_results): CREATE granted back for the replacement only. CREATE
-- OR REPLACE as the owner keeps the owner and the grants (EXECUTE for jantrik_app only).
GRANT CREATE ON SCHEMA public TO jantrik_verify;
SET ROLE jantrik_verify;

-- NULL unless the input is 32 bytes. Then, in this order:
--   (a) a register row with that hash: its institute TRIAL, ACTIVE, SUSPENDED or read-only
--       (ARCHIVED: a student's papers stay valid while the school leaves) → exactly the S32 fields,
--       VALID or REVOKED by document_validity, as before; DELETED → only that it left;
--   (b) no such row, but a hash the purge kept (exit_document_codes) whose institute is DELETED, or
--       ARCHIVED (a purge under way: its rows partly deleted) → only that it left; any other status
--       → NULL (not found);
--   anything else → NULL.
-- "Only that it left" is exactly {instituteName (tenants.name, the registered name, P9-G), status:
-- 'INSTITUTE_LEFT'}: no kind, serial, student, class or date, since Jantrik can no longer check the
-- paper. Never the snapshot, a photo, a date of birth, a phone, the revocation's reason, an id.
CREATE OR REPLACE FUNCTION public.document_verify(p_code_hash bytea)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  r record;
  k record;
BEGIN
  IF p_code_hash IS NULL OR octet_length(p_code_hash) <> 32 THEN
    RETURN NULL;
  END IF;
  -- (a) The register's row, while the institute still has it.
  SELECT t.name AS institute_name, t.status AS institute_status, d.kind, d.serial_year,
         d.serial_no, d.student_name_bn, d.student_name_en, d.class_label_bn, d.class_label_en,
         d.issued_on,
         public.document_validity(d.kind, d.revoked_at IS NOT NULL, s.status,
                                  s.deleted_at IS NOT NULL) AS validity
    INTO r
    FROM public.issued_documents d
    JOIN public.tenants t ON t.id = d.tenant_id
    JOIN public.students s ON s.tenant_id = d.tenant_id AND s.id = d.student_id
   WHERE d.verify_code_hash = p_code_hash;
  IF FOUND THEN
    IF r.institute_status = 'DELETED' THEN
      RETURN jsonb_build_object('instituteName', r.institute_name, 'status', 'INSTITUTE_LEFT');
    END IF;
    IF r.institute_status NOT IN ('TRIAL', 'ACTIVE', 'SUSPENDED', 'ARCHIVED') THEN
      RETURN NULL;
    END IF;
    RETURN jsonb_build_object(
      'instituteName', r.institute_name,
      'kind', r.kind,
      'serialYear', r.serial_year,
      'serialNo', r.serial_no,
      'studentNameBn', r.student_name_bn,
      'studentNameEn', r.student_name_en,
      'classLabelBn', r.class_label_bn,
      'classLabelEn', r.class_label_en,
      'issuedOn', to_char(r.issued_on, 'YYYY-MM-DD'),
      'status', CASE WHEN r.validity = 'VALID' THEN 'VALID' ELSE 'REVOKED' END
    );
  END IF;
  -- (b) A hash the purge kept after the register's row went (X2b).
  SELECT t.name AS institute_name, t.status AS institute_status
    INTO k
    FROM public.exit_document_codes c
    JOIN public.tenants t ON t.id = c.institute_id
   WHERE c.code_hash = p_code_hash;
  IF FOUND AND k.institute_status IN ('DELETED', 'ARCHIVED') THEN
    RETURN jsonb_build_object('instituteName', k.institute_name, 'status', 'INSTITUTE_LEFT');
  END IF;
  RETURN NULL;
END $$;

RESET ROLE;
-- The owner needed CREATE on the schema only to replace the function.
REVOKE CREATE ON SCHEMA public FROM jantrik_verify;
