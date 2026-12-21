-- Phase 2 item 7b, support tickets (Tier C: the owner merges). The owner's decision of 20 Dec 2026
-- (docs/plans/phase2.md → The owner's decisions of 20 Dec 2026 → 7b): up to 3 screenshots a
-- ticket, images only, 5 MB each (the upload; stored re-encoded, at most 1 MB), private storage.
--
-- One new tenant table, support_ticket_screenshots (the institute's own record: forced RLS,
-- append-only, its export), binds a SUPPORT_SCREENSHOT stored file to an INSTITUTE message of a
-- ticket, at positions 1–3 of the ticket (the limit holds in the database too). support_ticket_
-- messages gains a unique key (tenant_id, ticket_id, id) for the composite foreign key (a message
-- of that ticket).
--
-- The platform reads a screenshot only through the new platform_get_support_screenshot (owned by
-- jantrik_platform, pinned search_path, a live platform session first, EXECUTE for
-- jantrik_platform_app only), which answers only for a file attached to a message of the ticket it
-- names and writes each view to platform_audit_logs. For it, jantrik_platform gains SELECT of
-- support_ticket_screenshots and of five columns of stored_files (id, tenant_id, kind, mime,
-- bytes) with one policy there: a SUPPORT_SCREENSHOT file attached to a ticket, nothing else.
-- platform_get_support_ticket is redefined (as its owner) to list each message's screenshot ids;
-- nothing else of it changes. stored_files' kind CHECKs gain SUPPORT_SCREENSHOT (every other
-- kind's rule word for word). No other existing table, grant, policy or function changes.

-- CreateTable
CREATE TABLE "support_ticket_screenshots" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "message_id" UUID NOT NULL,
    "position" SMALLINT NOT NULL,
    "file_id" UUID NOT NULL,
    "file_kind" "stored_file_kind" NOT NULL DEFAULT 'SUPPORT_SCREENSHOT',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_ticket_screenshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "support_ticket_screenshots_tenant_id_message_id_idx" ON "support_ticket_screenshots"("tenant_id", "message_id");

-- CreateIndex
CREATE UNIQUE INDEX "support_ticket_screenshots_tenant_id_id_key" ON "support_ticket_screenshots"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "support_ticket_screenshots_tenant_id_ticket_id_position_key" ON "support_ticket_screenshots"("tenant_id", "ticket_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "support_ticket_screenshots_tenant_id_file_id_file_kind_key" ON "support_ticket_screenshots"("tenant_id", "file_id", "file_kind");

-- CreateIndex
CREATE UNIQUE INDEX "support_ticket_messages_tenant_id_ticket_id_id_key" ON "support_ticket_messages"("tenant_id", "ticket_id", "id");

-- AddForeignKey
ALTER TABLE "support_ticket_screenshots" ADD CONSTRAINT "support_ticket_screenshots_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "support_ticket_screenshots" ADD CONSTRAINT "support_ticket_screenshots_tenant_id_ticket_id_fkey" FOREIGN KEY ("tenant_id", "ticket_id") REFERENCES "support_tickets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "support_ticket_screenshots" ADD CONSTRAINT "support_ticket_screenshots_tenant_id_ticket_id_message_id_fkey" FOREIGN KEY ("tenant_id", "ticket_id", "message_id") REFERENCES "support_ticket_messages"("tenant_id", "ticket_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "support_ticket_screenshots" ADD CONSTRAINT "support_ticket_screenshots_tenant_id_file_id_file_kind_fkey" FOREIGN KEY ("tenant_id", "file_id", "file_kind") REFERENCES "stored_files"("tenant_id", "id", "kind") ON DELETE RESTRICT ON UPDATE RESTRICT;



-- ───── Hand-written (the owner's decision of 20 Dec 2026, 7b screenshots) ─────
-- Prisma does not run a migration in one transaction, so the stored_files CHECKs below are added
-- NOT VALID (a brief lock, no scan) and then validated, as 20261218111151_question_bank does.

-- ───────────────────────────── RLS ─────────────────────────────
ALTER TABLE support_ticket_screenshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_ticket_screenshots FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON support_ticket_screenshots
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ─────────────────────────── The institute (jantrik_app) ───────────────────────────
-- Append-only: a screenshot is attached with its message and stays (nothing deletes a ticket; if
-- one is ever removed, its screenshots and their files go with it).
GRANT SELECT, INSERT ON support_ticket_screenshots TO jantrik_app;
-- Only on the signed person's own INSTITUTE message of that ticket (never Jantrik's, never a
-- colleague's), as institute_author does for the message itself.
CREATE POLICY institute_attacher ON support_ticket_screenshots AS RESTRICTIVE FOR INSERT
  TO jantrik_app
  WITH CHECK (EXISTS (SELECT 1 FROM public.support_ticket_messages m
                      WHERE m.tenant_id = support_ticket_screenshots.tenant_id
                        AND m.ticket_id = support_ticket_screenshots.ticket_id
                        AND m.id = support_ticket_screenshots.message_id
                        AND m.author = 'INSTITUTE'
                        AND m.author_user_id = (SELECT app_current_user_id())));

-- ─────────────────────────── The platform (jantrik_platform) ───────────────────────────
-- Read only, and only inside its functions (jantrik_platform is NOLOGIN; jantrik_platform_app has
-- no table right). Which file is attached to which message of which ticket.
GRANT SELECT ON support_ticket_screenshots TO jantrik_platform;
CREATE POLICY platform_read ON support_ticket_screenshots FOR SELECT TO jantrik_platform
  USING (true);
-- The bytes of an attached screenshot, for platform_get_support_screenshot: five columns (never the
-- hash, the size, the dimensions or who stored it), and one policy: a SUPPORT_SCREENSHOT file with
-- a support_ticket_screenshots row. Any other stored file of any institute stays out of reach.
GRANT SELECT (id, tenant_id, kind, mime, bytes) ON stored_files TO jantrik_platform;
CREATE POLICY platform_support_screenshot ON stored_files FOR SELECT TO jantrik_platform
  USING (kind = 'SUPPORT_SCREENSHOT'
         AND EXISTS (SELECT 1 FROM public.support_ticket_screenshots s
                     WHERE s.tenant_id = stored_files.tenant_id
                       AND s.file_id = stored_files.id
                       AND s.file_kind = stored_files.kind));

-- ─────────────────────────── CHECKs ───────────────────────────
ALTER TABLE support_ticket_screenshots
  ADD CONSTRAINT support_ticket_screenshots_file_kind CHECK (file_kind = 'SUPPORT_SCREENSHOT'),
  -- At most 3 a ticket (SUPPORT_LIMITS.screenshots), across its messages: with the unique
  -- (tenant_id, ticket_id, position), a 4th has no place.
  ADD CONSTRAINT support_ticket_screenshots_position CHECK (position BETWEEN 1 AND 3);

-- The stored files' formats and caps per kind (docs/files.md, FILE_LIMITS in
-- packages/shared/src/files.ts) gain SUPPORT_SCREENSHOT: a PNG or a JPEG of at most 1 MB (the
-- upload of up to 5 MB is re-encoded). Every other kind's rule is the same as in
-- 20261218111151_question_bank, word for word. Dropped and added in one statement (never a moment
-- without them), NOT VALID (every row already meets the old rules, which the new ones contain),
-- then validated.
ALTER TABLE stored_files
  DROP CONSTRAINT stored_files_mime,
  DROP CONSTRAINT stored_files_size,
  ADD CONSTRAINT stored_files_mime CHECK (
    (kind IN ('STUDENT_PHOTO', 'APPLICANT_PHOTO') AND mime = 'image/jpeg')
    OR (kind IN ('LOGO', 'SEAL') AND mime IN ('image/png', 'image/webp'))
    OR (kind = 'SIGNATURE' AND mime = 'image/png')
    OR (kind = 'DOCUMENT_ASSET' AND mime IN ('image/jpeg', 'image/png', 'image/webp'))
    OR (kind = 'BAZAR_MEMO' AND mime = 'image/jpeg')
    OR (kind = 'DIARY_IMAGE' AND mime = 'image/jpeg')
    OR (kind = 'QUESTION_IMAGE' AND mime IN ('image/png', 'image/jpeg'))
    OR (kind = 'SUPPORT_SCREENSHOT' AND mime IN ('image/png', 'image/jpeg'))
  ) NOT VALID,
  ADD CONSTRAINT stored_files_size CHECK (
    size_bytes = octet_length(bytes)
    AND size_bytes > 0
    AND size_bytes <= CASE kind
      WHEN 'STUDENT_PHOTO' THEN 204800
      WHEN 'APPLICANT_PHOTO' THEN 204800
      WHEN 'DOCUMENT_ASSET' THEN 262144
      WHEN 'BAZAR_MEMO' THEN 262144
      WHEN 'DIARY_IMAGE' THEN 256000
      WHEN 'QUESTION_IMAGE' THEN 256000
      WHEN 'SUPPORT_SCREENSHOT' THEN 1048576
      ELSE 102400
    END
  ) NOT VALID;
ALTER TABLE stored_files VALIDATE CONSTRAINT stored_files_mime;
ALTER TABLE stored_files VALIDATE CONSTRAINT stored_files_size;

-- ─────────────────────────── Platform functions ───────────────────────────
-- platform_get_support_ticket, redefined as its owner (CREATE OR REPLACE as jantrik_platform keeps
-- its grants: EXECUTE for jantrik_platform_app only), as 20261206210200_platform_module_lesson_eval
-- does. Each message now carries `screenshots`: the ids of its files in position order, nothing of
-- the files themselves (the platform opens one through platform_get_support_screenshot). Every
-- other part of its body is that of 20261219211115_support_tickets, word for word.
SET ROLE jantrik_platform;

CREATE OR REPLACE FUNCTION platform_get_support_ticket(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := (SELECT public.app_current_platform_admin_id());
  v jsonb;
BEGIN
  PERFORM v_admin;
  SELECT jsonb_build_object(
    'id', s.id, 'number', s.number, 'subject', s.subject, 'category', s.category,
    'status', s.status, 'createdAt', s.created_at, 'lastMessageAt', s.last_message_at,
    'lastMessageBy', s.last_message_by, 'closedAt', s.closed_at, 'updatedAt', s.updated_at,
    'institute', jsonb_build_object('id', t.id, 'name', t.name, 'slug', t.slug,
                                    'status', t.status),
    'openedBy', (SELECT jsonb_build_object('name', sp.name, 'nameBn', sp.name_bn)
                 FROM public.staff_profiles sp
                 WHERE sp.tenant_id = s.tenant_id AND sp.user_id = s.opened_by_id),
    'messageCount', (SELECT count(*) FROM public.support_ticket_messages m
                     WHERE m.tenant_id = s.tenant_id AND m.ticket_id = s.id),
    'messages', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                   'id', x.id, 'author', x.author, 'body', x.body, 'createdAt', x.created_at,
                   'authorName', x.author_name, 'authorNameBn', x.author_name_bn,
                   'screenshots', x.screenshots)
                   ORDER BY x.created_at, x.id), '[]'::jsonb)
                 FROM (SELECT m.id, m.author, m.body, m.created_at,
                              coalesce(sp.name, a.name) AS author_name,
                              sp.name_bn AS author_name_bn,
                              (SELECT coalesce(jsonb_agg(jsonb_build_object('id', ss.file_id)
                                                         ORDER BY ss.position), '[]'::jsonb)
                               FROM public.support_ticket_screenshots ss
                               WHERE ss.tenant_id = m.tenant_id AND ss.ticket_id = m.ticket_id
                                 AND ss.message_id = m.id) AS screenshots
                       FROM public.support_ticket_messages m
                       LEFT JOIN public.staff_profiles sp
                         ON sp.tenant_id = m.tenant_id AND sp.user_id = m.author_user_id
                       LEFT JOIN public.platform_admins a ON a.id = m.platform_admin_id
                       WHERE m.tenant_id = s.tenant_id AND m.ticket_id = s.id
                       ORDER BY m.created_at DESC, m.id DESC
                       LIMIT 300) x))
  INTO v
  FROM public.support_tickets s
  JOIN public.tenants t ON t.id = s.tenant_id
  WHERE s.id = p_id;
  IF v IS NULL THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  RETURN v;
END $$;

RESET ROLE;

-- One screenshot of a ticket, for the platform's support page (the owner's decision of 20 Dec
-- 2026): its format and bytes, only when the file is attached to a message of the ticket named
-- (any other file id, of that institute or another, of any kind, attached or not: PLATFORM_NOT_
-- FOUND, and nothing is written). Each view is written to the platform's audit log, with the
-- ticket. Created by the owner role; REVOKE/GRANT, then OWNER TO jantrik_platform, as
-- 20261219211115_support_tickets.
CREATE FUNCTION platform_get_support_screenshot(p_ticket_id uuid, p_file_id uuid, p_ip text)
RETURNS TABLE (mime text, bytes bytea)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := (SELECT public.app_current_platform_admin_id());
  v_ticket record;
  v_file record;
BEGIN
  -- The ticket first (its primary key), then the file within its institute, so every lookup is by
  -- the (tenant_id, ...) keys and none scans all institutes' screenshots (review round 3).
  SELECT t.tenant_id, t.number INTO v_ticket
  FROM public.support_tickets t
  WHERE t.id = p_ticket_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  SELECT f.mime AS file_mime, f.bytes AS file_bytes INTO v_file
  FROM public.support_ticket_screenshots s
  JOIN public.stored_files f
    ON f.tenant_id = s.tenant_id AND f.id = s.file_id AND f.kind = s.file_kind
  WHERE s.tenant_id = v_ticket.tenant_id AND s.file_id = p_file_id
    AND s.file_kind = 'SUPPORT_SCREENSHOT' AND s.ticket_id = p_ticket_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'SUPPORT_SCREENSHOT_VIEW', v_ticket.tenant_id,
          'support_screenshot', p_file_id::text,
          jsonb_build_object('ticketId', p_ticket_id, 'number', v_ticket.number), p_ip);
  RETURN QUERY SELECT v_file.file_mime, v_file.file_bytes;
END $$;

REVOKE ALL ON FUNCTION platform_get_support_screenshot(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_get_support_screenshot(uuid, uuid, text) TO jantrik_platform_app;
ALTER FUNCTION platform_get_support_screenshot(uuid, uuid, text) OWNER TO jantrik_platform;
