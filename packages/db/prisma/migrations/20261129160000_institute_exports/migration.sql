-- CreateEnum
CREATE TYPE "institute_export_status" AS ENUM ('QUEUED', 'RUNNING', 'READY', 'FAILED', 'EXPIRED');

-- CreateTable
CREATE TABLE "institute_exports" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "status" "institute_export_status" NOT NULL DEFAULT 'QUEUED',
    "requested_on" DATE NOT NULL,
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requested_by_id" UUID,
    "requested_by_platform_admin_id" UUID,
    "request_reason" TEXT,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3),
    "size_bytes" BIGINT,
    "sha256" CHAR(64),
    "file_count" INTEGER,
    "row_count" BIGINT,
    "failure" TEXT,
    "key_id" CHAR(16),
    "download_count" INTEGER NOT NULL DEFAULT 0,
    "last_downloaded_at" TIMESTAMPTZ(3),
    "last_downloaded_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "institute_exports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "institute_exports_tenant_id_requested_at_idx" ON "institute_exports"("tenant_id", "requested_at");

-- CreateIndex
CREATE UNIQUE INDEX "institute_exports_tenant_id_id_key" ON "institute_exports"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "institute_exports_one_in_progress" ON "institute_exports"("tenant_id") WHERE (status = ANY (ARRAY['QUEUED'::institute_export_status, 'RUNNING'::institute_export_status]));

-- CreateIndex
CREATE UNIQUE INDEX "institute_exports_one_a_day" ON "institute_exports"("tenant_id", "requested_on") WHERE (status <> 'FAILED'::institute_export_status);

-- CreateIndex
CREATE UNIQUE INDEX "institute_exports_one_ready" ON "institute_exports"("tenant_id") WHERE (status = 'READY'::institute_export_status);

-- AddForeignKey
ALTER TABLE "institute_exports" ADD CONSTRAINT "institute_exports_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "institute_exports" ADD CONSTRAINT "institute_exports_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "institute_exports" ADD CONSTRAINT "institute_exports_requested_by_platform_admin_id_fkey" FOREIGN KEY ("requested_by_platform_admin_id") REFERENCES "platform_admins"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "institute_exports" ADD CONSTRAINT "institute_exports_last_downloaded_by_id_fkey" FOREIGN KEY ("last_downloaded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ─────────────────────────── Institute exit X1: the full export (docs/exit.md) ───────────────────────────
-- A tenant table like every other: forced RLS, the wrapped policy. The export job (jantrik_app,
-- in the institute's signed context) moves an export along; nobody deletes one (history), and
-- only the columns a step changes are updatable. The requester and the request never change.
-- (Review rounds 1 and 2 of #58 are folded in here: neither migration had been deployed.)

ALTER TABLE institute_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE institute_exports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON institute_exports
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

GRANT SELECT, INSERT ON institute_exports TO jantrik_app;
GRANT UPDATE (status, started_at, finished_at, expires_at, size_bytes, sha256, file_count,
              row_count, failure, key_id, download_count, last_downloaded_at,
              last_downloaded_by_id, updated_at)
  ON institute_exports TO jantrik_app;

-- CHECKs (null-safe: IS [NOT] NULL first).
ALTER TABLE institute_exports
  -- Exactly one requester: the owner, or a platform admin with the written request's reference.
  ADD CONSTRAINT institute_exports_requester CHECK (
    (requested_by_id IS NOT NULL AND requested_by_platform_admin_id IS NULL
       AND request_reason IS NULL)
    OR (requested_by_id IS NULL AND requested_by_platform_admin_id IS NOT NULL
       AND request_reason IS NOT NULL AND char_length(btrim(request_reason)) BETWEEN 3 AND 500)),
  -- Started once it ran (a QUEUED export that failed, e.g. lost, may never have started).
  ADD CONSTRAINT institute_exports_started CHECK (
    status IN ('QUEUED', 'FAILED') OR started_at IS NOT NULL),
  -- A finished file: when, until when, its size, hash, counts and key's fingerprint.
  ADD CONSTRAINT institute_exports_ready CHECK (
    status NOT IN ('READY', 'EXPIRED') OR (finished_at IS NOT NULL AND expires_at IS NOT NULL
      AND expires_at > finished_at AND size_bytes IS NOT NULL AND size_bytes > 0
      AND sha256 IS NOT NULL AND file_count IS NOT NULL AND row_count IS NOT NULL
      AND key_id IS NOT NULL)),
  ADD CONSTRAINT institute_exports_failed CHECK ((status = 'FAILED') = (failure IS NOT NULL)),
  ADD CONSTRAINT institute_exports_failure_code CHECK (
    failure IS NULL OR failure ~ '^[A-Z_]{1,40}$'),
  ADD CONSTRAINT institute_exports_finished CHECK (
    status IN ('QUEUED', 'RUNNING') OR finished_at IS NOT NULL),
  ADD CONSTRAINT institute_exports_sha256 CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT institute_exports_key_id CHECK (key_id IS NULL OR key_id ~ '^[0-9a-f]{16}$'),
  ADD CONSTRAINT institute_exports_counts CHECK (
    download_count >= 0 AND (file_count IS NULL OR file_count >= 0)
    AND (row_count IS NULL OR row_count >= 0)),
  -- A download has its time and its person, and only a finished file is downloaded.
  ADD CONSTRAINT institute_exports_downloads CHECK (
    (download_count = 0) = (last_downloaded_at IS NULL)
    AND (last_downloaded_at IS NULL) = (last_downloaded_by_id IS NULL)
    AND (download_count = 0 OR finished_at IS NOT NULL));

-- An export never goes back: QUEUED -> RUNNING -> READY -> EXPIRED, or FAILED from QUEUED or
-- RUNNING; READY -> FAILED only when its file no longer opens (KEY_ROTATED: written with another
-- EXPORT_FILES_KEY; FILE_LOST: gone from the volume or damaged); a RUNNING export may start again
-- (the job retried after a crash). Created QUEUED. Once finished, its facts (its start and key
-- included) never change; downloads only go up, only while READY, each with its time and the
-- signed-in person who downloaded (review round 2, nit 6), the last one only moving forward.
CREATE FUNCTION institute_exports_guard() RETURNS trigger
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
  IF NEW.download_count <> OLD.download_count
     AND NEW.last_downloaded_by_id IS DISTINCT FROM (SELECT public.app_current_user_id()) THEN
    RAISE EXCEPTION 'a download is recorded for the signed-in person'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'EXPIRED' AND NEW.download_count <> OLD.download_count THEN
    RAISE EXCEPTION 'an expired export cannot be downloaded' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER institute_exports_guard BEFORE INSERT OR UPDATE ON institute_exports
  FOR EACH ROW EXECUTE FUNCTION institute_exports_guard();

-- ─────────────────────────── A platform admin's request (decision X-C) ───────────────────────────
-- On the owner's written request a platform admin starts an export; the file still goes to the
-- institute's owners only (the platform never downloads it). jantrik_platform sees the exports'
-- metadata (never a file or a row of the institute), inserts the request, and may fail a lost
-- export as STALE, now, and nothing else (review round 2, should-fix 1): QUEUED for 6 hours, or
-- RUNNING for 35 minutes (the job's 30-minute transaction plus 5).
GRANT SELECT (id, tenant_id, status, requested_on, requested_at, requested_by_id,
              requested_by_platform_admin_id, request_reason, started_at, finished_at, expires_at,
              size_bytes, failure, download_count, created_at)
  ON institute_exports TO jantrik_platform;
GRANT INSERT (id, tenant_id, status, requested_on, requested_at, requested_by_platform_admin_id,
              request_reason, created_at, updated_at)
  ON institute_exports TO jantrik_platform;
GRANT UPDATE (status, failure, finished_at, updated_at) ON institute_exports TO jantrik_platform;
CREATE POLICY platform_read ON institute_exports FOR SELECT TO jantrik_platform USING (true);
CREATE POLICY platform_insert ON institute_exports FOR INSERT TO jantrik_platform
  WITH CHECK (requested_by_id IS NULL AND requested_by_platform_admin_id IS NOT NULL);
CREATE POLICY platform_fail_stale ON institute_exports FOR UPDATE TO jantrik_platform
  USING ((status = 'QUEUED' AND requested_at < now() - interval '6 hours')
      OR (status = 'RUNNING' AND started_at < now() - interval '35 minutes'))
  WITH CHECK (status = 'FAILED' AND failure = 'STALE'
      AND finished_at BETWEEN now() - interval '1 minute' AND now() + interval '1 minute');

SET ROLE jantrik_platform;

-- Starts an export of an institute on its owner's written request (p_reason: the request's
-- reference, 3-500 characters). First a lost export fails as STALE (audited in the institute's
-- log). Refused while one is in progress, or when one that did not fail was asked for on the
-- institute's own date today, or after three tries today (those lost or unreadable not counted:
-- STALE, KEY_ROTATED, FILE_LOST): the owner's rules. Returns the export's id; the API queues the
-- job after commit. Audited in both logs.
CREATE FUNCTION platform_request_institute_export(p_tenant_id uuid, p_reason text, p_ip text)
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

-- The institute's last 10 exports, metadata only (no file, no hash, no row of the institute).
CREATE FUNCTION platform_institute_exports(p_tenant_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
BEGIN
  PERFORM v_admin;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'id', e.id, 'status', e.status, 'requestedAt', e.requested_at,
             'requestedOn', e.requested_on,
             'byPlatform', e.requested_by_platform_admin_id IS NOT NULL,
             'requestReason', e.request_reason, 'finishedAt', e.finished_at,
             'expiresAt', e.expires_at, 'sizeBytes', e.size_bytes, 'failure', e.failure,
             'downloadCount', e.download_count) ORDER BY e.requested_at DESC)
    FROM (SELECT x.id, x.status, x.requested_at, x.requested_on,
                 x.requested_by_platform_admin_id, x.request_reason, x.finished_at,
                 x.expires_at, x.size_bytes, x.failure, x.download_count
          FROM public.institute_exports x WHERE x.tenant_id = p_tenant_id
          ORDER BY x.requested_at DESC LIMIT 10) e), '[]'::jsonb);
END $$;

REVOKE ALL ON FUNCTION platform_request_institute_export(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION platform_institute_exports(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_request_institute_export(uuid, text, text) TO jantrik_platform_app;
GRANT EXECUTE ON FUNCTION platform_institute_exports(uuid) TO jantrik_platform_app;

RESET ROLE;
