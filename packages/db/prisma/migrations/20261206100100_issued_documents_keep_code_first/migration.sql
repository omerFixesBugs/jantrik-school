-- Issued papers after an exit, review round 1 of #73 (SF2; decided alone, decisions-pending.md →
-- Issued papers during and after an exit, VX-i): the purge's first step (X2b) cannot be skipped
-- silently. A register row may be deleted only once its code's hash is kept in
-- exit_document_codes for its own institute (keepExitDocumentCodes in packages/db), so the public
-- page never falls back to "not found" for a paper of an institute that left.
--
-- Papers are revoked, never deleted: jantrik_app has no DELETE on issued_documents, so only the
-- purge (the schema owner's login, X-F) and tests ever delete one. Every foreign key to the table
-- is RESTRICT; nothing cascades into it. A TRUNCATE skips row triggers (not a purge's way: the
-- purge deletes one institute's rows under its signed context).
--
-- A plain trigger function (SECURITY INVOKER: it reads exit_document_codes with the deleting
-- role's rights, the owner's in the purge), a pinned search_path and schema-qualified names, as
-- the repo's other trigger functions; EXECUTE revoked from PUBLIC like them (a trigger fires
-- without it).
CREATE FUNCTION issued_documents_keep_code_first() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.exit_document_codes c
     WHERE c.code_hash = OLD.verify_code_hash AND c.institute_id = OLD.tenant_id
  ) THEN
    RAISE EXCEPTION 'ISSUED_DOCUMENT_CODE_NOT_KEPT: keep the verification code first: keepExitDocumentCodes (docs/exit.md)'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END
$$;
REVOKE ALL ON FUNCTION issued_documents_keep_code_first() FROM PUBLIC;
CREATE TRIGGER issued_documents_keep_code_first
  BEFORE DELETE ON issued_documents
  FOR EACH ROW EXECUTE FUNCTION issued_documents_keep_code_first();
