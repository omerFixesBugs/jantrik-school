-- Sprint 1 P9a (docs/documents.md → Public verification, decisions P9-G, P9-H, P9-I, S32): the only
-- way the public verification route reaches the database. One SECURITY DEFINER function owned by
-- jantrik_verify, run by jantrik_app with no request context: it finds one register row by the
-- SHA-256 of its unguessable code and answers exactly the S32 fields, VALID or REVOKED.

-- The validity rule (P9-I), the same as documentState() in @jantrik/shared (state.ts; a test
-- checks they agree): a revoked document is REVOKED; a deactivated student's is DEACTIVATED; a
-- live ID card is valid only while its student is ACTIVE (else LEFT), a live TC only once the
-- student has left (else RETURNED); testimonials and marksheets stay valid. STRICT: an unknown
-- input is NULL, never VALID. Invoker rights; only jantrik_verify (and the owner) may run it.
CREATE FUNCTION document_validity(
  p_kind document_kind,
  p_revoked boolean,
  p_status student_status,
  p_deactivated boolean
)
RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT CASE
    WHEN p_revoked THEN 'REVOKED'
    WHEN p_deactivated THEN 'DEACTIVATED'
    WHEN p_kind = 'ID_CARD' AND p_status <> 'ACTIVE' THEN 'LEFT'
    WHEN p_kind = 'TC' AND p_status = 'ACTIVE' THEN 'RETURNED'
    ELSE 'VALID'
  END
$$;
REVOKE ALL ON FUNCTION document_validity(document_kind, boolean, student_status, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION document_validity(document_kind, boolean, student_status, boolean)
  TO jantrik_verify;

-- NULL unless the input is 32 bytes, a register row has that hash and its institute is TRIAL,
-- ACTIVE or SUSPENDED (a student's papers stay valid when the institute stops paying; ARCHIVED
-- answers "not found", P9-H). Otherwise the S32 fields and nothing else: the registered name
-- (tenants.name, never the profile's, P9-G), the kind, the serial's parts (the API formats it),
-- the student's names and class at issue (copied into the row at issue), the issue date and the
-- status. Never the snapshot, a photo, a date of birth, a phone, the revocation's reason, an id.
CREATE FUNCTION document_verify(p_code_hash bytea)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  r record;
BEGIN
  IF p_code_hash IS NULL OR octet_length(p_code_hash) <> 32 THEN
    RETURN NULL;
  END IF;
  SELECT t.name AS institute_name, d.kind, d.serial_year, d.serial_no, d.student_name_bn,
         d.student_name_en, d.class_label_bn, d.class_label_en, d.issued_on,
         public.document_validity(d.kind, d.revoked_at IS NOT NULL, s.status,
                                  s.deleted_at IS NOT NULL) AS validity
    INTO r
    FROM public.issued_documents d
    JOIN public.tenants t ON t.id = d.tenant_id
    JOIN public.students s ON s.tenant_id = d.tenant_id AND s.id = d.student_id
   WHERE d.verify_code_hash = p_code_hash
     AND t.status IN ('TRIAL', 'ACTIVE', 'SUSPENDED');
  IF NOT FOUND THEN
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
END $$;

-- ─────────────────────────── Privileges ───────────────────────────
-- Before OWNER TO: only a function's owner can change its privileges. jantrik_app (the API's
-- public route) runs it; nobody else (not PUBLIC, not the platform, receiver or login logins).
REVOKE ALL ON FUNCTION document_verify(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION document_verify(bytea) TO jantrik_app;
ALTER FUNCTION document_verify(bytea) OWNER TO jantrik_verify;

-- The new owner needed CREATE on the schema only to take the function over.
REVOKE CREATE ON SCHEMA public FROM jantrik_verify;
