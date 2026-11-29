-- AlterTable
ALTER TABLE "institute_exports" ADD COLUMN     "key_id" CHAR(16),
ADD COLUMN     "last_downloaded_by_id" UUID;

-- AddForeignKey
ALTER TABLE "institute_exports" ADD CONSTRAINT "institute_exports_last_downloaded_by_id_fkey" FOREIGN KEY ("last_downloaded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ─────────────────────────── Review round 1 of #58 (docs/exit.md) ───────────────────────────
-- The key's fingerprint on a ready export (should-fix 8), who downloaded last (should-fix 6), a
-- ready export that fails when its file no longer opens (KEY_ROTATED, FILE_LOST), a finished
-- export's start frozen and its last download only forward (nit 12), and the platform's request
-- failing lost exports as STALE (should-fix 5) and trying at most three times a day (nit 11).

GRANT UPDATE (key_id, last_downloaded_by_id) ON institute_exports TO jantrik_app;

ALTER TABLE institute_exports
  DROP CONSTRAINT IF EXISTS institute_exports_ready,
  DROP CONSTRAINT IF EXISTS institute_exports_downloads,
  ADD CONSTRAINT institute_exports_ready CHECK (
    status NOT IN ('READY', 'EXPIRED') OR (finished_at IS NOT NULL AND expires_at IS NOT NULL
      AND expires_at > finished_at AND size_bytes IS NOT NULL AND size_bytes > 0
      AND sha256 IS NOT NULL AND file_count IS NOT NULL AND row_count IS NOT NULL
      AND key_id IS NOT NULL)),
  ADD CONSTRAINT institute_exports_key_id CHECK (key_id IS NULL OR key_id ~ '^[0-9a-f]{16}$'),
  -- A download has its time and its person, and only a finished file is downloaded.
  ADD CONSTRAINT institute_exports_downloads CHECK (
    (download_count = 0) = (last_downloaded_at IS NULL)
    AND (last_downloaded_at IS NULL) = (last_downloaded_by_id IS NULL)
    AND (download_count = 0 OR finished_at IS NOT NULL));

-- The state machine of the first migration, plus: READY → FAILED only when its file no longer
-- opens (KEY_ROTATED: written with another EXPORT_FILES_KEY; FILE_LOST: gone from the volume);
-- once finished, the start never changes; a key fingerprint never changes once set; the last
-- download only moves forward.
CREATE OR REPLACE FUNCTION institute_exports_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'QUEUED' OR NEW.started_at IS NOT NULL OR NEW.finished_at IS NOT NULL
       OR NEW.download_count <> 0 OR NEW.key_id IS NOT NULL THEN
      RAISE EXCEPTION 'an export is created QUEUED' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT (
    (OLD.status = NEW.status AND OLD.status IN ('RUNNING', 'READY', 'EXPIRED'))
    OR (OLD.status = 'QUEUED' AND NEW.status IN ('RUNNING', 'FAILED'))
    OR (OLD.status = 'RUNNING' AND NEW.status IN ('READY', 'FAILED'))
    OR (OLD.status = 'READY' AND NEW.status = 'EXPIRED')
    OR (OLD.status = 'READY' AND NEW.status = 'FAILED'
        AND NEW.failure IN ('KEY_ROTATED', 'FILE_LOST'))
  ) THEN
    RAISE EXCEPTION 'an export cannot go from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  -- What a finished export is never changes; only its downloads are counted (and only up).
  IF OLD.status IN ('READY', 'EXPIRED') AND (
       NEW.size_bytes IS DISTINCT FROM OLD.size_bytes OR NEW.sha256 IS DISTINCT FROM OLD.sha256
       OR NEW.finished_at IS DISTINCT FROM OLD.finished_at
       OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
       OR NEW.file_count IS DISTINCT FROM OLD.file_count
       OR NEW.row_count IS DISTINCT FROM OLD.row_count
       OR NEW.started_at IS DISTINCT FROM OLD.started_at
       OR NEW.download_count < OLD.download_count) THEN
    RAISE EXCEPTION 'a finished export does not change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.key_id IS NOT NULL AND NEW.key_id IS DISTINCT FROM OLD.key_id THEN
    RAISE EXCEPTION 'a finished export does not change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.last_downloaded_at IS NOT NULL
     AND (NEW.last_downloaded_at IS NULL OR NEW.last_downloaded_at < OLD.last_downloaded_at) THEN
    RAISE EXCEPTION 'the last download only moves forward' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.download_count = OLD.download_count
     AND (NEW.last_downloaded_at IS DISTINCT FROM OLD.last_downloaded_at
          OR NEW.last_downloaded_by_id IS DISTINCT FROM OLD.last_downloaded_by_id) THEN
    RAISE EXCEPTION 'the last download only moves forward, with a download'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'EXPIRED' AND NEW.download_count <> OLD.download_count THEN
    RAISE EXCEPTION 'an expired export cannot be downloaded' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- The platform may fail a lost export as STALE (and nothing else), so a new request can start.
GRANT UPDATE (status, failure, finished_at, updated_at) ON institute_exports TO jantrik_platform;
CREATE POLICY platform_fail_stale ON institute_exports FOR UPDATE TO jantrik_platform
  USING (status IN ('QUEUED', 'RUNNING'))
  WITH CHECK (status = 'FAILED' AND failure = 'STALE');

SET ROLE jantrik_platform;

-- As before, and: first a lost export (QUEUED for 6 hours, or RUNNING for 35 minutes: the job's
-- 30-minute transaction plus 5) fails as STALE (audited in the institute's log); at most three
-- tries a day, those lost or unreadable (STALE, KEY_ROTATED, FILE_LOST) not counted.
CREATE OR REPLACE FUNCTION platform_request_institute_export(p_tenant_id uuid, p_reason text, p_ip text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_tz text;
  v_on date;
  v_id uuid := gen_random_uuid();
  v_stale record;
BEGIN
  IF p_reason IS NULL OR char_length(btrim(p_reason)) < 3 OR char_length(p_reason) > 500 THEN
    RAISE EXCEPTION 'PLATFORM_REASON_REQUIRED';
  END IF;
  SELECT timezone INTO v_tz FROM public.tenants WHERE id = p_tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  v_on := (now() AT TIME ZONE v_tz)::date;
  FOR v_stale IN
    SELECT e.id, e.status FROM public.institute_exports e
    WHERE e.tenant_id = p_tenant_id
      AND ((e.status = 'QUEUED' AND e.requested_at < now() - interval '6 hours')
        OR (e.status = 'RUNNING' AND e.started_at < now() - interval '35 minutes'))
    FOR UPDATE
  LOOP
    UPDATE public.institute_exports
    SET status = 'FAILED', failure = 'STALE', finished_at = now(), updated_at = now()
    WHERE id = v_stale.id;
    INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                   old_values, new_values)
    VALUES (gen_random_uuid(), p_tenant_id, NULL, 'institute_export', v_stale.id, 'UPDATE',
            jsonb_build_object('status', v_stale.status),
            jsonb_build_object('status', 'FAILED', 'failure', 'STALE', 'via', 'platform',
                               'platformAdminId', v_admin));
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.institute_exports
             WHERE tenant_id = p_tenant_id AND status IN ('QUEUED', 'RUNNING')) THEN
    RAISE EXCEPTION 'PLATFORM_EXPORT_IN_PROGRESS';
  END IF;
  IF EXISTS (SELECT 1 FROM public.institute_exports
             WHERE tenant_id = p_tenant_id AND requested_on = v_on AND status <> 'FAILED')
     OR (SELECT count(*) FROM public.institute_exports
         WHERE tenant_id = p_tenant_id AND requested_on = v_on
           AND (failure IS NULL OR failure NOT IN ('STALE', 'KEY_ROTATED', 'FILE_LOST'))) >= 3 THEN
    RAISE EXCEPTION 'PLATFORM_EXPORT_DAILY_LIMIT';
  END IF;
  BEGIN
    INSERT INTO public.institute_exports (id, tenant_id, status, requested_on, requested_at,
                                          requested_by_platform_admin_id, request_reason,
                                          created_at, updated_at)
    VALUES (v_id, p_tenant_id, 'QUEUED', v_on, now(), v_admin, btrim(p_reason), now(), now());
  EXCEPTION WHEN unique_violation THEN
    -- Another request won the race (one in progress, or one today).
    RAISE EXCEPTION 'PLATFORM_EXPORT_IN_PROGRESS';
  END;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'INSTITUTE_EXPORT_REQUESTED', p_tenant_id,
          'institute_export', v_id::text, jsonb_build_object('reason', btrim(p_reason)), p_ip);
  INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                 old_values, new_values)
  VALUES (gen_random_uuid(), p_tenant_id, NULL, 'institute_export', v_id, 'CREATE', NULL,
          jsonb_build_object('status', 'QUEUED', 'via', 'platform', 'platformAdminId', v_admin,
                             'reason', btrim(p_reason)));
  RETURN v_id;
END $$;

RESET ROLE;
