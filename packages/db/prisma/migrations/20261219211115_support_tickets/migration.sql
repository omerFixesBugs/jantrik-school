-- Phase 2 item 7b, support tickets (docs/plans/phase2.md → Item 7b, decisions P2-7b.1 to P2-7b.8;
-- Tier C: the owner merges). An institute asks, Jantrik answers.
--
-- Two new tenant tables (the institute's own record: forced RLS, its export) with a platform read
-- path (P2-7b.1): support_tickets and support_ticket_messages, and the enums
-- support_ticket_category, support_ticket_status and support_message_author. The platform reads and
-- writes them only through new platform_* SECURITY DEFINER functions owned by jantrik_platform
-- (P2-7b.2), as every platform function: pinned search_path, a live platform session first
-- ((SELECT app_current_platform_admin_id())), EXECUTE for jantrik_platform_app only.
--
-- The one existing table that changes is module_trial_requests (P2-7b.8, the inbox P2-1.7 left to
-- this item): jantrik_platform gains SELECT of its columns, UPDATE (status, updated_at) and the
-- platform_read and platform_update policies (closing only). No other existing table gains a
-- grant or a policy, and no existing function changes.

-- CreateEnum
CREATE TYPE "support_ticket_category" AS ENUM ('QUESTION', 'PROBLEM', 'DATA_FIX', 'BILLING', 'IDEA', 'OTHER');

-- CreateEnum
CREATE TYPE "support_ticket_status" AS ENUM ('OPEN', 'WAITING', 'RESOLVED', 'CLOSED');

-- CreateEnum
CREATE TYPE "support_message_author" AS ENUM ('INSTITUTE', 'PLATFORM');

-- CreateTable
CREATE TABLE "support_tickets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "subject" TEXT NOT NULL,
    "category" "support_ticket_category" NOT NULL,
    "status" "support_ticket_status" NOT NULL DEFAULT 'OPEN',
    "opened_by_id" UUID NOT NULL,
    "last_message_at" TIMESTAMPTZ(3) NOT NULL,
    "last_message_by" "support_message_author" NOT NULL,
    "institute_seen_at" TIMESTAMPTZ(3),
    "closed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_ticket_messages" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "author" "support_message_author" NOT NULL,
    "author_user_id" UUID,
    "platform_admin_id" UUID,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_ticket_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "support_tickets_tenant_id_status_last_message_at_idx" ON "support_tickets"("tenant_id", "status", "last_message_at");

-- CreateIndex
CREATE INDEX "support_tickets_status_last_message_at_id_idx" ON "support_tickets"("status", "last_message_at", "id");

-- CreateIndex
CREATE INDEX "support_tickets_opened_by_id_idx" ON "support_tickets"("opened_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "support_tickets_tenant_id_id_key" ON "support_tickets"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "support_tickets_tenant_id_number_key" ON "support_tickets"("tenant_id", "number");

-- CreateIndex
CREATE INDEX "support_ticket_messages_tenant_id_ticket_id_created_at_idx" ON "support_ticket_messages"("tenant_id", "ticket_id", "created_at");

-- CreateIndex
CREATE INDEX "support_ticket_messages_author_user_id_idx" ON "support_ticket_messages"("author_user_id");

-- CreateIndex
CREATE INDEX "support_ticket_messages_platform_admin_id_idx" ON "support_ticket_messages"("platform_admin_id");

-- CreateIndex
CREATE UNIQUE INDEX "support_ticket_messages_tenant_id_id_key" ON "support_ticket_messages"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_opened_by_id_fkey" FOREIGN KEY ("opened_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "support_ticket_messages" ADD CONSTRAINT "support_ticket_messages_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "support_ticket_messages" ADD CONSTRAINT "support_ticket_messages_tenant_id_ticket_id_fkey" FOREIGN KEY ("tenant_id", "ticket_id") REFERENCES "support_tickets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "support_ticket_messages" ADD CONSTRAINT "support_ticket_messages_author_user_id_fkey" FOREIGN KEY ("author_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "support_ticket_messages" ADD CONSTRAINT "support_ticket_messages_platform_admin_id_fkey" FOREIGN KEY ("platform_admin_id") REFERENCES "platform_admins"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ─────────────────────────── RLS ───────────────────────────
-- Forced, with the wrapped tenant_isolation policy, like every tenant table.
ALTER TABLE support_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_tickets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON support_tickets
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE support_ticket_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_ticket_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON support_ticket_messages
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ─────────────────────────── The institute (jantrik_app) ───────────────────────────
-- A ticket is opened, read, replied to and closed; never deleted. UPDATE of the status and the
-- last-message, seen and closed columns only (never the number, subject, category or opener).
GRANT SELECT, INSERT ON support_tickets TO jantrik_app;
GRANT UPDATE (status, last_message_at, last_message_by, institute_seen_at, closed_at, updated_at)
  ON support_tickets TO jantrik_app;
-- Messages are append-only: SELECT and INSERT, no UPDATE or DELETE (for anyone). Every column but
-- platform_admin_id: which admin wrote a reply is Jantrik's ("Jantrik support" to the institute,
-- P2-7b.5), so the institute's role cannot read it (a later column is not readable until granted).
GRANT SELECT (id, tenant_id, ticket_id, author, author_user_id, body, created_at)
  ON support_ticket_messages TO jantrik_app;
GRANT INSERT ON support_ticket_messages TO jantrik_app;

-- The institute opens a ticket as its signed person, and writes INSTITUTE messages only, as its
-- signed person (restrictive: no other policy can widen them).
CREATE POLICY institute_opener ON support_tickets AS RESTRICTIVE FOR INSERT TO jantrik_app
  WITH CHECK (opened_by_id = (SELECT app_current_user_id()));
CREATE POLICY institute_author ON support_ticket_messages AS RESTRICTIVE FOR INSERT TO jantrik_app
  WITH CHECK (author = 'INSTITUTE' AND platform_admin_id IS NULL
              AND author_user_id = (SELECT app_current_user_id()));

-- ─────────────────────────── The platform (jantrik_platform) ───────────────────────────
-- What the platform may read now (P2-7b.3): a ticket's metadata and subject, and its messages,
-- which the institute wrote to Jantrik on purpose. Column grants, so a function body cannot read
-- more (a later column is not readable until granted).
GRANT SELECT (id, tenant_id, number, subject, category, status, opened_by_id, last_message_at,
              last_message_by, institute_seen_at, closed_at, created_at, updated_at)
  ON support_tickets TO jantrik_platform;
GRANT UPDATE (status, last_message_at, last_message_by, closed_at, updated_at)
  ON support_tickets TO jantrik_platform;
CREATE POLICY platform_read ON support_tickets FOR SELECT TO jantrik_platform USING (true);
CREATE POLICY platform_update ON support_tickets FOR UPDATE TO jantrik_platform
  USING (true) WITH CHECK (true);

GRANT SELECT (id, tenant_id, ticket_id, author, author_user_id, platform_admin_id, body,
              created_at)
  ON support_ticket_messages TO jantrik_platform;
GRANT INSERT ON support_ticket_messages TO jantrik_platform;
CREATE POLICY platform_read ON support_ticket_messages FOR SELECT TO jantrik_platform USING (true);
CREATE POLICY platform_insert ON support_ticket_messages FOR INSERT TO jantrik_platform
  WITH CHECK (true);
-- Jantrik writes PLATFORM messages only, as an admin (restrictive, as the institute's).
CREATE POLICY platform_author ON support_ticket_messages AS RESTRICTIVE FOR INSERT
  TO jantrik_platform
  WITH CHECK (author = 'PLATFORM' AND author_user_id IS NULL AND platform_admin_id IS NOT NULL);

-- The trial-request inbox (P2-7b.8): read every column, close a request (status, updated_at only;
-- the policy lets an update only close it). Who closed it and the note are in both audit logs.
GRANT SELECT (id, tenant_id, module_key, status, module_off_since, requested_by_id, created_at,
              updated_at)
  ON module_trial_requests TO jantrik_platform;
GRANT UPDATE (status, updated_at) ON module_trial_requests TO jantrik_platform;
CREATE POLICY platform_read ON module_trial_requests FOR SELECT TO jantrik_platform USING (true);
CREATE POLICY platform_update ON module_trial_requests FOR UPDATE TO jantrik_platform
  USING (true) WITH CHECK (status = 'CLOSED');

-- ─────────────────────────── CHECKs ───────────────────────────
-- Bounds as the API's (packages/shared/src/support-schema.ts): plain text, trimmed; a subject on
-- one line (3–150), a message with line breaks (1–5000); CLOSED exactly when closed_at is set;
-- exactly one author column, matching the author.
ALTER TABLE support_tickets
  ADD CONSTRAINT support_tickets_number CHECK (number >= 1),
  ADD CONSTRAINT support_tickets_subject
    CHECK (char_length(subject) BETWEEN 3 AND 150 AND subject = btrim(subject) AND subject ~ '\S'
      AND subject !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'),
  ADD CONSTRAINT support_tickets_closed CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL));

ALTER TABLE support_ticket_messages
  ADD CONSTRAINT support_ticket_messages_body
    CHECK (char_length(body) BETWEEN 1 AND 5000 AND body = btrim(body, E' \t\n') AND body ~ '\S'
      AND body !~ '[\u0001-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'),
  ADD CONSTRAINT support_ticket_messages_author CHECK (
    (author = 'INSTITUTE' AND author_user_id IS NOT NULL AND platform_admin_id IS NULL)
    OR (author = 'PLATFORM' AND platform_admin_id IS NOT NULL AND author_user_id IS NULL));

-- A CLOSED ticket is final (P2-7b.4), in the database too and for every role: once CLOSED, an
-- UPDATE may change only institute_seen_at (reading marks Jantrik's last reply seen) and
-- updated_at. The API and the platform functions refuse first (TICKET_CLOSED); this is the floor.
-- Plain plpgsql with a pinned search_path, as staff_leave_applications_update_guard.
CREATE FUNCTION support_tickets_closed_final() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD.status = 'CLOSED'
     AND (to_jsonb(NEW) - ARRAY['institute_seen_at', 'updated_at'])
         IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['institute_seen_at', 'updated_at']) THEN
    RAISE EXCEPTION 'SUPPORT_TICKET_CLOSED: a closed ticket is final'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION support_tickets_closed_final() FROM PUBLIC;
CREATE TRIGGER support_tickets_closed_final BEFORE UPDATE ON support_tickets
  FOR EACH ROW EXECUTE FUNCTION support_tickets_closed_final();

-- ─────────────────────────── Platform functions ───────────────────────────
-- Created by the owner role; REVOKE/GRANT, then OWNER TO jantrik_platform (the loop at the end),
-- as 20261022000000_platform_institutes. Each needs a live platform session first.

-- Every institute's tickets (P2-7b, /platform/support): filters status, category and institute;
-- waiting longest first (the oldest last message first), keyset paging on (last_message_at, id).
CREATE FUNCTION platform_list_support_tickets(p_status text, p_category text, p_tenant_id uuid,
                                              p_after_at timestamptz, p_after_id uuid, p_limit int)
RETURNS TABLE (id uuid, tenant_id uuid, institute_name text, institute_slug text, number int,
               subject text, category text, status text, last_message_at timestamptz,
               last_message_by text, created_at timestamptz, closed_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := (SELECT public.app_current_platform_admin_id());
BEGIN
  PERFORM v_admin;
  RETURN QUERY
    SELECT s.id, s.tenant_id, t.name, t.slug, s.number, s.subject, s.category::text,
           s.status::text, s.last_message_at, s.last_message_by::text, s.created_at, s.closed_at
    FROM public.support_tickets s
    JOIN public.tenants t ON t.id = s.tenant_id
    WHERE (p_status IS NULL OR s.status::text = p_status)
      AND (p_category IS NULL OR s.category::text = p_category)
      AND (p_tenant_id IS NULL OR s.tenant_id = p_tenant_id)
      AND (p_after_at IS NULL
           OR (s.last_message_at, s.id)
              > (p_after_at, coalesce(p_after_id, '00000000-0000-0000-0000-000000000000'::uuid)))
    ORDER BY s.last_message_at, s.id
    LIMIT least(greatest(coalesce(p_limit, 50), 1), 100);
END $$;

-- How many tickets are OPEN (Jantrik's turn): the platform nav's count (P2-7b.6).
CREATE FUNCTION platform_support_open_count() RETURNS int
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := (SELECT public.app_current_platform_admin_id());
BEGIN
  PERFORM v_admin;
  RETURN (SELECT count(*)::int FROM public.support_tickets s WHERE s.status = 'OPEN');
END $$;

-- One ticket with its institute (name, link name, status: the columns the platform already reads)
-- and its thread, the newest 300 messages (`messagesCut` when there are more). An institute
-- writer's name comes from the staff profile the platform already reads; a Jantrik writer's from
-- platform_admins. Raises PLATFORM_NOT_FOUND.
CREATE FUNCTION platform_get_support_ticket(p_id uuid) RETURNS jsonb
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
                   'authorName', x.author_name, 'authorNameBn', x.author_name_bn)
                   ORDER BY x.created_at, x.id), '[]'::jsonb)
                 FROM (SELECT m.id, m.author, m.body, m.created_at,
                              coalesce(sp.name, a.name) AS author_name,
                              sp.name_bn AS author_name_bn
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

-- Jantrik replies (P2-7b.4): the ticket becomes WAITING (the institute's turn) unless the admin
-- chooses RESOLVED. The body as support_ticket_messages_body takes it (PLATFORM_BODY_REQUIRED,
-- never a raw CHECK failure). A CLOSED ticket is final (PLATFORM_TICKET_CLOSED). Every reply only
-- on the ticket as the admin's page showed it: p_seen_updated_at must be its updated_at under the
-- row lock, else PLATFORM_STALE. An institute message since is never resolved unseen, nor taken
-- off Jantrik's queue (OPEN) by a WAITING reply written before it. Audited in both logs: the
-- platform's names the admin; the institute's says only "via platform" (the institute sees
-- "Jantrik support", never an admin, P2-7b.5). Returns the message's id.
CREATE FUNCTION platform_reply_support_ticket(p_id uuid, p_body text, p_status text,
                                              p_seen_updated_at timestamptz, p_ip text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := (SELECT public.app_current_platform_admin_id());
  v_status text := coalesce(p_status, 'WAITING');
  v_ticket record;
  v_id uuid := gen_random_uuid();
BEGIN
  IF p_body IS NULL OR char_length(p_body) NOT BETWEEN 1 AND 5000
     OR p_body <> btrim(p_body, E' \t\n') OR p_body !~ '\S'
     OR p_body ~ '[\u0001-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]' THEN
    RAISE EXCEPTION 'PLATFORM_BODY_REQUIRED';
  END IF;
  IF v_status NOT IN ('WAITING', 'RESOLVED') THEN
    RAISE EXCEPTION 'PLATFORM_BAD_TICKET_STATUS';
  END IF;
  SELECT id, tenant_id, number, status, updated_at INTO v_ticket
  FROM public.support_tickets WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  IF v_ticket.status = 'CLOSED' THEN RAISE EXCEPTION 'PLATFORM_TICKET_CLOSED'; END IF;
  IF p_seen_updated_at IS DISTINCT FROM v_ticket.updated_at THEN
    RAISE EXCEPTION 'PLATFORM_STALE';
  END IF;
  INSERT INTO public.support_ticket_messages (id, tenant_id, ticket_id, author, platform_admin_id,
                                              body, created_at)
  VALUES (v_id, v_ticket.tenant_id, v_ticket.id, 'PLATFORM', v_admin, p_body, now());
  UPDATE public.support_tickets
  SET status = v_status::public.support_ticket_status, last_message_at = now(),
      last_message_by = 'PLATFORM', updated_at = now()
  WHERE id = v_ticket.id;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'SUPPORT_REPLY', v_ticket.tenant_id,
          'support_message', v_id::text,
          jsonb_build_object('ticketId', v_ticket.id, 'number', v_ticket.number,
                             'from', v_ticket.status, 'to', v_status), p_ip);
  INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                 old_values, new_values)
  VALUES (gen_random_uuid(), v_ticket.tenant_id, NULL, 'support_message', v_id, 'CREATE',
          NULL,
          jsonb_build_object('ticketId', v_ticket.id, 'number', v_ticket.number,
                             'status', v_status, 'via', 'platform'));
  RETURN v_id;
END $$;

-- Jantrik sets a ticket's status (OPEN, WAITING, RESOLVED or CLOSED). A CLOSED ticket is final,
-- CLOSED again too (PLATFORM_TICKET_CLOSED). Only on the ticket as the admin's page showed it:
-- p_seen_updated_at must be its updated_at under the row lock, else PLATFORM_STALE (an institute
-- reply since is never closed unseen). The same status then changes nothing (false, no audit
-- entry). Audited in both logs, as the reply.
CREATE FUNCTION platform_set_support_ticket_status(p_id uuid, p_status text,
                                                   p_seen_updated_at timestamptz, p_ip text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := (SELECT public.app_current_platform_admin_id());
  v_ticket record;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('OPEN', 'WAITING', 'RESOLVED', 'CLOSED') THEN
    RAISE EXCEPTION 'PLATFORM_BAD_TICKET_STATUS';
  END IF;
  SELECT id, tenant_id, number, status, updated_at INTO v_ticket
  FROM public.support_tickets WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  IF v_ticket.status = 'CLOSED' THEN RAISE EXCEPTION 'PLATFORM_TICKET_CLOSED'; END IF;
  IF p_seen_updated_at IS DISTINCT FROM v_ticket.updated_at THEN
    RAISE EXCEPTION 'PLATFORM_STALE';
  END IF;
  IF v_ticket.status::text = p_status THEN RETURN false; END IF;
  UPDATE public.support_tickets
  SET status = p_status::public.support_ticket_status,
      closed_at = CASE WHEN p_status = 'CLOSED' THEN now() END,
      updated_at = now()
  WHERE id = v_ticket.id;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'SUPPORT_STATUS', v_ticket.tenant_id,
          'support_ticket', v_ticket.id::text,
          jsonb_build_object('number', v_ticket.number, 'from', v_ticket.status, 'to', p_status),
          p_ip);
  INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                 old_values, new_values)
  VALUES (gen_random_uuid(), v_ticket.tenant_id, NULL, 'support_ticket', v_ticket.id, 'UPDATE',
          jsonb_build_object('status', v_ticket.status),
          jsonb_build_object('status', p_status, 'via', 'platform'));
  RETURN true;
END $$;

-- The trial-request inbox (P2-7b.8): requests with the institute, the module, who asked (the staff
-- profile's name) and when, whether the module is on now, and whether it was switched since the
-- request (its off-period ended: module_off_since no longer matches, P2-1.7). OPEN by default;
-- oldest first, keyset paging on (created_at, id).
CREATE FUNCTION platform_list_trial_requests(p_status text, p_after_at timestamptz,
                                             p_after_id uuid, p_limit int)
RETURNS TABLE (id uuid, tenant_id uuid, institute_name text, institute_slug text,
               institute_status text, module_key text, status text, requested_by_name text,
               requested_by_name_bn text, requested_at timestamptz, updated_at timestamptz,
               module_on boolean, switched_since boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := (SELECT public.app_current_platform_admin_id());
BEGIN
  PERFORM v_admin;
  RETURN QUERY
    SELECT r.id, r.tenant_id, t.name, t.slug, t.status::text, r.module_key::text, r.status::text,
           sp.name, sp.name_bn, r.created_at, r.updated_at,
           coalesce(m.enabled, false),
           CASE WHEN m.id IS NULL THEN r.module_off_since <> t.created_at
                ELSE m.enabled OR m.updated_at <> r.module_off_since END
    FROM public.module_trial_requests r
    JOIN public.tenants t ON t.id = r.tenant_id
    LEFT JOIN public.tenant_modules m ON m.tenant_id = r.tenant_id AND m.module_key = r.module_key
    LEFT JOIN public.staff_profiles sp ON sp.tenant_id = r.tenant_id AND sp.user_id = r.requested_by_id
    WHERE r.status::text = coalesce(p_status, 'OPEN')
      AND (p_after_at IS NULL
           OR (r.created_at, r.id)
              > (p_after_at, coalesce(p_after_id, '00000000-0000-0000-0000-000000000000'::uuid)))
    ORDER BY r.created_at, r.id
    LIMIT least(greatest(coalesce(p_limit, 50), 1), 100);
END $$;

-- Closes an OPEN trial request with a note (3–500 characters): it never switches the module (the
-- institute page's switch stays the way). A closed request frees its module for a new one (the
-- one-open index). Audited in both logs, with the admin and the note (P2-7b.8).
CREATE FUNCTION platform_close_trial_request(p_id uuid, p_note text, p_ip text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := (SELECT public.app_current_platform_admin_id());
  v_request record;
BEGIN
  IF p_note IS NULL OR char_length(btrim(p_note)) < 3 OR char_length(btrim(p_note)) > 500 THEN
    RAISE EXCEPTION 'PLATFORM_NOTE_REQUIRED';
  END IF;
  SELECT id, tenant_id, module_key, status INTO v_request
  FROM public.module_trial_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  IF v_request.status <> 'OPEN' THEN RAISE EXCEPTION 'PLATFORM_TRIAL_REQUEST_CLOSED'; END IF;
  UPDATE public.module_trial_requests SET status = 'CLOSED', updated_at = now()
  WHERE id = v_request.id;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'TRIAL_REQUEST_CLOSED', v_request.tenant_id,
          'module_trial_request', v_request.id::text,
          jsonb_build_object('module', v_request.module_key, 'note', btrim(p_note)), p_ip);
  INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                 old_values, new_values)
  VALUES (gen_random_uuid(), v_request.tenant_id, NULL, 'module_trial_request', v_request.id,
          'UPDATE', jsonb_build_object('status', 'OPEN'),
          jsonb_build_object('status', 'CLOSED', 'module', v_request.module_key,
                             'note', btrim(p_note), 'via', 'platform',
                             'platformAdminId', v_admin));
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'platform_list_support_tickets(text, text, uuid, timestamptz, uuid, integer)',
    'platform_support_open_count()',
    'platform_get_support_ticket(uuid)',
    'platform_reply_support_ticket(uuid, text, text, timestamptz, text)',
    'platform_set_support_ticket_status(uuid, text, timestamptz, text)',
    'platform_list_trial_requests(text, timestamptz, uuid, integer)',
    'platform_close_trial_request(uuid, text, text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO jantrik_platform_app', f);
    EXECUTE format('ALTER FUNCTION %s OWNER TO jantrik_platform', f);
  END LOOP;
END $$;
