-- Sprint 1 P9a (docs/documents.md → Public verification, decision P9-G): what the NOLOGIN role
-- jantrik_verify, owner of the one public verification function document_verify, may read.
-- Grants by column and `TO jantrik_verify` policies, as jantrik_admission (P3b) and
-- jantrik_payments (P7a2): the function scopes every read to the one row it found by the hash of
-- an unguessable code. jantrik_app is NOT a member of it, so these policies never widen what the
-- API sees. Read only: it writes nothing.

-- The role is created outside migrations (jantrik_owner cannot create roles, decision P9-T):
-- docker/postgres/init/01-roles.sh for new volumes and CI, deploy/postgres/create-roles.sh in
-- production, and docs/database.md → Database roles for an existing volume. Checked first, so a
-- missing role stops here with nothing applied.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'jantrik_verify') THEN
    RAISE EXCEPTION 'The role jantrik_verify does not exist. Create it first (docs/database.md → Database roles): CREATE ROLE jantrik_verify NOLOGIN NOSUPERUSER NOBYPASSRLS; GRANT jantrik_verify TO jantrik_owner WITH INHERIT FALSE, SET TRUE;';
  END IF;
END $$;

-- CREATE: a function's new owner needs it (ALTER FUNCTION … OWNER TO), as for jantrik_payments;
-- the next migration takes it back once the function is handed over.
GRANT USAGE, CREATE ON SCHEMA public TO jantrik_verify;
-- Its queries also meet the tables' tenant_isolation policies; with no context set (the public
-- route never sets one) they read as "no institute", so only the policies below apply.

-- The register row: the public fields (S32, copied at issue), what the validity rule needs (the
-- kind, the student, the revocation's time) and the hash it is found by. Never `data` (the
-- snapshot), the revocation's reason or note, who issued or printed it.
GRANT SELECT (tenant_id, student_id, kind, serial_year, serial_no, verify_code_hash,
              student_name_bn, student_name_en, class_label_bn, class_label_en, issued_on,
              revoked_at)
  ON issued_documents TO jantrik_verify;
CREATE POLICY verify_read ON issued_documents FOR SELECT TO jantrik_verify USING (true);

-- The institute's registered name (which the institute cannot change, P9-G) and its status (an
-- ARCHIVED institute's documents answer "not found", P9-H). Never the slug or the profile.
GRANT SELECT (id, name, status) ON tenants TO jantrik_verify;
CREATE POLICY verify_read ON tenants FOR SELECT TO jantrik_verify USING (true);

-- The student's status and deactivation, for the validity rule (P9-I); never returned, and never
-- a name, a date of birth, a photo or a phone.
GRANT SELECT (tenant_id, id, status, deleted_at) ON students TO jantrik_verify;
CREATE POLICY verify_read ON students FOR SELECT TO jantrik_verify USING (true);
