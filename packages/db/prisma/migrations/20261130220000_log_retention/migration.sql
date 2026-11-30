-- Institute exit X3: retention of the SMS log and the audit log (docs/exit.md → Retention;
-- decisions X-J and X-K, approved by the owner on 30 Nov 2026; the audit periods to be confirmed
-- by the lawyer). The owner's rule: nothing is removed before its period ends.
--
--   * An SMS's text becomes '[text removed after 90 days]' 90 days after its row was made, unless
--     it is still waiting to be sent (QUEUED, HELD_OVER_LIMIT: it would be sent as the marker).
--   * An SMS row is deleted 13 months after it was made (billing and disputes).
--   * An audit entry is deleted 7 years after it was made when its entity is money or marks, 2
--     years after for the entities audit_two_year_entities() lists; an entity not listed is kept
--     7 years (packages/db/src/exit/retention.ts classifies every entity; a test compares).
--
-- Ages are the row's own created_at against the database's now(). A period never ends early on
-- the institute's calendar (Asia/Dhaka) or on UTC's: the cut-off is the earlier of the two
-- calendars' (retention_cut), so at a month's end a row can go a day or so late, never early. The
-- limits are fixed in the functions below and in jantrik_auth's restrictive policies: no caller can
-- pass a shorter period. Each function works for the signed institute only (RLS, and its own
-- tenant_id condition) and not at all for a deleted one, at most p_max rows per call; the API's
-- daily job calls it again, each call its own transaction, until a call does less than p_max
-- (resumable, idempotent).
--
-- jantrik_app gains no DELETE on either log, and loses UPDATE of an SMS's text and times (it keeps
-- UPDATE of the sending columns): a backdated created_at would otherwise let it have a row removed
-- early. The functions are jantrik_auth's (decision X2a-c: no new role, no owner login in the
-- worker); jantrik_app runs them, as the API and the worker share that login.

-- CreateIndex
CREATE INDEX "audit_logs_tenant_id_entity_created_at_idx" ON "audit_logs"("tenant_id", "entity", "created_at");

-- CreateIndex: the SMS texts not yet removed (the daily redaction and its check read only these,
-- never the removed ones between 90 days and 13 months old). The marker is the functions'.
CREATE INDEX "sms_logs_text_kept" ON "sms_logs"("tenant_id", "created_at") WHERE (body <> '[text removed after 90 days]');

-- ─── 1. The audit entities kept two years (X-K: "everything else") ───
-- Sorted; must equal AUDIT_TWO_YEAR_ENTITIES (log-retention.test.ts). Replacing the list is a new
-- migration (CREATE OR REPLACE as the owner). Not here, so 7 years: money and marks, and what the
-- app reads back (device_person, device_people_batch: who a device still holds under an ID).
CREATE FUNCTION audit_two_year_entities() RETURNS text[]
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT ARRAY[
    'academic_year', 'admission_application', 'admission_cycle', 'admission_cycle_class',
    'admission_test_rolls', 'appearance_settings', 'attendance_device', 'attendance_session',
    'attendance_settings', 'boarding_room', 'calendar_settings', 'class_level', 'device_command',
    'device_punch', 'device_source_ip', 'document_template', 'enrolment', 'exam_candidates',
    'exam_rooms', 'holiday',
    'institute_export', 'institute_export_password', 'institute_profile', 'meal_absence',
    'meal_plan', 'membership', 'notice', 'onboarding_progress', 'section',
    'section_subject_teachers', 'section_teachers', 'shift', 'sms_broadcast', 'sms_logs',
    'staff_attendance_day', 'staff_profile', 'student', 'student_guardian', 'student_import',
    'student_settings', 'study_group', 'subject', 'tenant_exit', 'tenant_labels', 'user_password'
  ]::text[]
$$;

-- ─── 1b. The cut-off: a row made at or before it is past the period ───
-- now - period on the UTC calendar and on Asia/Dhaka's, whichever is earlier. Months and years
-- are calendar ones; on one calendar alone a row could go early on the other, by up to 3 days at a
-- month's end (an SMS of 1 Mar 01:00 Dhaka, 28 Feb 19:00 UTC, would go on 29 Mar 13 months later,
-- not 1 Apr). Every institute's timezone is Asia/Dhaka (tenants.timezone's default; nothing
-- changes it); another zone would need this function changed. Pure (no table read), so it is
-- tested with fixed times; the functions, the policies and the API's check all call it.
CREATE FUNCTION retention_cut(p_now timestamptz, p_period interval) RETURNS timestamptz
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT LEAST(((p_now AT TIME ZONE 'UTC') - p_period) AT TIME ZONE 'UTC',
               ((p_now AT TIME ZONE 'Asia/Dhaka') - p_period) AT TIME ZONE 'Asia/Dhaka')
$$;

-- ─── 2. jantrik_app: UPDATE of the sending columns only ───
-- Everything the API updates (status, send_after, sent_at, cost_paisa, error; Prisma's updated_at).
-- No longer: the text, the number, the times it was made, the key, the purpose.
REVOKE UPDATE ON sms_logs FROM jantrik_app;
GRANT UPDATE (status, send_after, sent_at, cost_paisa, error, updated_at) ON sms_logs TO jantrik_app;

-- ─── 3. jantrik_auth: what the functions need, each held by a RESTRICTIVE policy ───
-- tenant_isolation (every role) limits jantrik_auth to the signed institute; these limit it, in any
-- of its functions, to rows past their period. A restrictive policy narrows, so no permissive one
-- can widen it.
GRANT SELECT (id, tenant_id, status, body, created_at), UPDATE (body, updated_at), DELETE
  ON sms_logs TO jantrik_auth;
GRANT SELECT (id, tenant_id, entity, created_at), DELETE ON audit_logs TO jantrik_auth;

CREATE POLICY retention_redact_only ON sms_logs AS RESTRICTIVE FOR UPDATE TO jantrik_auth
  USING (status NOT IN ('QUEUED', 'HELD_OVER_LIMIT')
         AND created_at <= public.retention_cut(now(), interval '90 days'))
  WITH CHECK (body = '[text removed after 90 days]');

CREATE POLICY retention_delete_only ON sms_logs AS RESTRICTIVE FOR DELETE TO jantrik_auth
  USING (created_at <= public.retention_cut(now(), interval '13 months'));

CREATE POLICY retention_delete_only ON audit_logs AS RESTRICTIVE FOR DELETE TO jantrik_auth
  USING (created_at <= public.retention_cut(
                         now(), CASE WHEN entity = ANY (public.audit_two_year_entities())
                                     THEN interval '2 years' ELSE interval '7 years' END));

-- ─── 4. The functions (jantrik_auth, run by jantrik_app) ───
-- Privileges are set before the owner changes (docs/database.md: only the owner may change them).

-- At most p_max SMS texts of the signed institute, 90 days old or more and not waiting to be
-- sent, become the marker; oldest first. Returns how many.
CREATE FUNCTION retention_sms_redact(p_max integer) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := (SELECT public.app_current_tenant_id());
  v_cut timestamptz := public.retention_cut(now(), interval '90 days');
  v_done integer;
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'retention: no institute context' USING ERRCODE = '42501';
  END IF;
  IF p_max IS NULL OR p_max < 1 OR p_max > 10000 THEN
    RAISE EXCEPTION 'retention: p_max must be 1 to 10000' USING ERRCODE = '22023';
  END IF;
  -- Nothing for a deleted institute (its tombstone), whatever the caller: the purge (X2b) owns
  -- its rows, and a run in the middle of one would change the counts its certificate records.
  IF EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = v_tenant AND t.status = 'DELETED') THEN
    RETURN 0;
  END IF;
  UPDATE public.sms_logs s
  SET body = '[text removed after 90 days]', updated_at = now()
  WHERE s.tenant_id = v_tenant
    AND s.id IN (SELECT d.id FROM public.sms_logs d
                 WHERE d.tenant_id = v_tenant AND d.created_at <= v_cut
                   AND d.status NOT IN ('QUEUED', 'HELD_OVER_LIMIT')
                   AND d.body <> '[text removed after 90 days]'
                 ORDER BY d.created_at, d.id
                 LIMIT p_max);
  GET DIAGNOSTICS v_done = ROW_COUNT;
  RETURN v_done;
END
$$;
REVOKE ALL ON FUNCTION retention_sms_redact(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION retention_sms_redact(integer) TO jantrik_app;
ALTER FUNCTION retention_sms_redact(integer) OWNER TO jantrik_auth;

-- At most p_max SMS rows of the signed institute, 13 months old or more, deleted; oldest first.
CREATE FUNCTION retention_sms_delete(p_max integer) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := (SELECT public.app_current_tenant_id());
  v_cut timestamptz := public.retention_cut(now(), interval '13 months');
  v_done integer;
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'retention: no institute context' USING ERRCODE = '42501';
  END IF;
  IF p_max IS NULL OR p_max < 1 OR p_max > 10000 THEN
    RAISE EXCEPTION 'retention: p_max must be 1 to 10000' USING ERRCODE = '22023';
  END IF;
  -- Nothing for a deleted institute (its tombstone), whatever the caller: the purge (X2b) owns
  -- its rows, and a run in the middle of one would change the counts its certificate records.
  IF EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = v_tenant AND t.status = 'DELETED') THEN
    RETURN 0;
  END IF;
  DELETE FROM public.sms_logs s
  WHERE s.tenant_id = v_tenant
    AND s.id IN (SELECT d.id FROM public.sms_logs d
                 WHERE d.tenant_id = v_tenant AND d.created_at <= v_cut
                 ORDER BY d.created_at, d.id
                 LIMIT p_max);
  GET DIAGNOSTICS v_done = ROW_COUNT;
  RETURN v_done;
END
$$;
REVOKE ALL ON FUNCTION retention_sms_delete(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION retention_sms_delete(integer) TO jantrik_app;
ALTER FUNCTION retention_sms_delete(integer) OWNER TO jantrik_auth;

-- At most p_max audit entries of the signed institute past their period, deleted: first those 7
-- years old or more (every entity), then the two-year entities' 2 years old or more. Each step
-- reads only what it deletes (the (tenant_id, created_at) and (tenant_id, entity, created_at)
-- indexes), never the money and marks entries it keeps.
CREATE FUNCTION retention_audit_delete(p_max integer) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := (SELECT public.app_current_tenant_id());
  v_long timestamptz := public.retention_cut(now(), interval '7 years');
  v_short timestamptz := public.retention_cut(now(), interval '2 years');
  v_done integer;
  v_more integer := 0;
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'retention: no institute context' USING ERRCODE = '42501';
  END IF;
  IF p_max IS NULL OR p_max < 1 OR p_max > 10000 THEN
    RAISE EXCEPTION 'retention: p_max must be 1 to 10000' USING ERRCODE = '22023';
  END IF;
  -- Nothing for a deleted institute (its tombstone), whatever the caller: the purge (X2b) owns
  -- its rows, and a run in the middle of one would change the counts its certificate records.
  IF EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = v_tenant AND t.status = 'DELETED') THEN
    RETURN 0;
  END IF;
  DELETE FROM public.audit_logs a
  WHERE a.tenant_id = v_tenant
    AND a.id IN (SELECT d.id FROM public.audit_logs d
                 WHERE d.tenant_id = v_tenant AND d.created_at <= v_long
                 ORDER BY d.created_at, d.id
                 LIMIT p_max);
  GET DIAGNOSTICS v_done = ROW_COUNT;
  IF v_done < p_max THEN
    DELETE FROM public.audit_logs a
    WHERE a.tenant_id = v_tenant
      AND a.id IN (SELECT d.id FROM public.audit_logs d
                   WHERE d.tenant_id = v_tenant
                     AND d.entity = ANY (public.audit_two_year_entities())
                     AND d.created_at <= v_short
                   ORDER BY d.created_at, d.id
                   LIMIT p_max - v_done);
    GET DIAGNOSTICS v_more = ROW_COUNT;
  END IF;
  RETURN v_done + v_more;
END
$$;
REVOKE ALL ON FUNCTION retention_audit_delete(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION retention_audit_delete(integer) TO jantrik_app;
ALTER FUNCTION retention_audit_delete(integer) OWNER TO jantrik_auth;

-- The institutes the daily job visits: every institute's id but the deleted ones, nothing else
-- (jantrik_auth already sees the tenants rows, auth_lookup). Only outside any context; the job
-- lists them first, then signs each in turn. Not a barrier against a request: SQL in a request may set its own context
-- to the empty one first, so an SQL injection in any request could list the ids. Accepted: ids
-- only (auth_resolve_tenant already turns any slug into its id).
CREATE FUNCTION retention_institutes() RETURNS TABLE (institute_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF (SELECT public.app_current_tenant_id()) IS NOT NULL
     OR (SELECT public.app_current_user_id()) IS NOT NULL THEN
    RAISE EXCEPTION 'retention_institutes: runs outside any context' USING ERRCODE = '42501';
  END IF;
  -- Not a deleted institute (its tombstone): the purge (X2b) owns its rows, and a retention run
  -- in the middle of one would change the counts its certificate records.
  RETURN QUERY SELECT t.id FROM public.tenants t WHERE t.status <> 'DELETED' ORDER BY t.id;
END
$$;
REVOKE ALL ON FUNCTION retention_institutes() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION retention_institutes() TO jantrik_app;
ALTER FUNCTION retention_institutes() OWNER TO jantrik_auth;
