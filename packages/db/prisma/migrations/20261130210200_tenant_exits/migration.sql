-- Institute exit X2.1 (docs/exit.md → The exit lifecycle; plan institute-exit-export-delete.md,
-- decisions X-A, X-L, X-M): tenant_exits, one row per exit of an institute, recorded by a platform
-- admin with the link name typed and a reason. A platform table (Jantrik's, not a tenant table:
-- no tenant_id, no RLS, grants only), kept with the tombstone after the purge (X2b). Nothing here
-- deletes or blocks anything: read-only (ARCHIVED) from access_ends_on is the next migration.

-- CreateTable
CREATE TABLE "tenant_exits" (
    "id" UUID NOT NULL,
    "institute_id" UUID NOT NULL,
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requested_by" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "access_ends_on" DATE NOT NULL,
    "export_until" DATE NOT NULL,
    "delete_after" DATE NOT NULL,
    "archived_at" TIMESTAMPTZ(3),
    "previous_status" "tenant_status",
    "previous_suspended_from" "tenant_status",
    "previous_suspended_at" TIMESTAMPTZ(3),
    "cancelled_at" TIMESTAMPTZ(3),
    "cancelled_by" UUID,
    "cancel_reason" TEXT,
    "deleted_at" TIMESTAMPTZ(3),
    "deleted_by" UUID,
    "certificate" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_exits_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "tenant_exits_institute_id_requested_at_idx" ON "tenant_exits"("institute_id", "requested_at" DESC);

-- CreateIndex
CREATE INDEX "tenant_exits_requested_by_idx" ON "tenant_exits"("requested_by");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_exits_one_open" ON "tenant_exits"("institute_id") WHERE (cancelled_at IS NULL);

-- AddForeignKey
ALTER TABLE "tenant_exits" ADD CONSTRAINT "tenant_exits_institute_id_fkey" FOREIGN KEY ("institute_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_exits" ADD CONSTRAINT "tenant_exits_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "platform_admins"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_exits" ADD CONSTRAINT "tenant_exits_cancelled_by_fkey" FOREIGN KEY ("cancelled_by") REFERENCES "platform_admins"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_exits" ADD CONSTRAINT "tenant_exits_deleted_by_fkey" FOREIGN KEY ("deleted_by") REFERENCES "platform_admins"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─────────────────────────── Constraints ───────────────────────────
-- Null-safe: every nullable column is tested with IS [NOT] NULL first (a NULL CHECK passes).
ALTER TABLE "tenant_exits"
  ADD CONSTRAINT tenant_exits_reason
    CHECK (char_length(btrim(reason)) BETWEEN 3 AND 500),
  -- X-L: the owners may export for at least 30 days after access ends; the purge only after that.
  ADD CONSTRAINT tenant_exits_export_window
    CHECK (export_until >= access_ends_on + 30),
  ADD CONSTRAINT tenant_exits_delete_after
    CHECK (delete_after >= export_until),
  -- Read-only (ARCHIVED) started: when, and what the institute was before (restored on cancel).
  ADD CONSTRAINT tenant_exits_archived CHECK (
    (archived_at IS NULL AND previous_status IS NULL AND previous_suspended_from IS NULL
      AND previous_suspended_at IS NULL)
    OR (archived_at IS NOT NULL AND previous_status IS NOT NULL
      AND previous_status IN ('TRIAL', 'ACTIVE', 'SUSPENDED')
      AND (previous_suspended_from IS NULL
        OR (previous_status = 'SUSPENDED' AND previous_suspended_from IN ('TRIAL', 'ACTIVE')))
      AND (previous_suspended_at IS NULL OR previous_status = 'SUSPENDED'))),
  ADD CONSTRAINT tenant_exits_cancelled CHECK (
    (cancelled_at IS NULL) = (cancelled_by IS NULL)
    AND (cancelled_at IS NULL) = (cancel_reason IS NULL)
    AND (cancel_reason IS NULL OR char_length(btrim(cancel_reason)) BETWEEN 3 AND 500)),
  -- The purge (X2b): who and when together, only after read-only, never on a cancelled exit; the
  -- certificate only once it ran.
  ADD CONSTRAINT tenant_exits_deleted CHECK (
    (deleted_at IS NULL) = (deleted_by IS NULL)
    AND (deleted_at IS NULL OR (archived_at IS NOT NULL AND cancelled_at IS NULL))
    AND (certificate IS NULL OR deleted_at IS NOT NULL));

-- ─────────────────────────── Grants ───────────────────────────
-- A platform table (docs/database.md → Global tables of the platform): no RLS, grants only.
-- jantrik_app has none. jantrik_platform (the platform functions) records, reads and cancels.
GRANT SELECT, INSERT ON tenant_exits TO jantrik_platform;
GRANT UPDATE (cancelled_at, cancelled_by, cancel_reason, updated_at) ON tenant_exits TO jantrik_platform;
-- jantrik_auth reads the institute's own open exit for its owners' notice
-- (auth_my_institute_exit, below): the dates, never the reason or who recorded it.
GRANT SELECT (institute_id, access_ends_on, export_until, delete_after, archived_at,
              cancelled_at, deleted_at)
  ON tenant_exits TO jantrik_auth;

-- ─────────────────────────── The owners' notice ───────────────────────────
-- The current institute's open exit (not cancelled, not purged): its dates and whether read-only
-- started. Scoped by the verified context; the API's route is OWNER only.
CREATE FUNCTION auth_my_institute_exit()
  RETURNS TABLE (access_ends_on date, export_until date, delete_after date,
                 archived_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
    SELECT e.access_ends_on, e.export_until, e.delete_after, e.archived_at
    FROM public.tenant_exits e
    WHERE e.institute_id = (SELECT public.app_current_tenant_id())
      AND e.cancelled_at IS NULL AND e.deleted_at IS NULL
  $$;
REVOKE ALL ON FUNCTION auth_my_institute_exit() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_my_institute_exit() TO jantrik_app;
ALTER FUNCTION auth_my_institute_exit() OWNER TO jantrik_auth;

-- ─────────────────────────── Platform functions ───────────────────────────
-- Owned by jantrik_platform, EXECUTE for jantrik_platform_app only, a live platform session
-- required (app_current_platform_admin_id()), as every platform function (docs/platform.md).
SET ROLE jantrik_platform;

-- Records an institute's exit (docs/exit.md → The exit lifecycle). p_slug: the institute's link
-- name, typed by the admin to confirm which institute. p_today: the institute's date by the
-- API's clock. The dates (X-L): access ends today or later; the owners may export for at least
-- 30 days after (p_export_until NULL: exactly 30); the purge only after that window
-- (p_delete_after NULL: its last day). Each at most a year after the one before (typing
-- mistakes). One exit per institute that is not cancelled. Nothing is blocked yet: the institute
-- keeps its status until access ends. Audited in both logs. Returns the exit's id.
CREATE FUNCTION platform_record_exit(p_tenant_id uuid, p_slug text, p_reason text, p_today date,
                                     p_access_ends_on date, p_export_until date,
                                     p_delete_after date, p_ip text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_slug text;
  v_status public.tenant_status;
  v_export date;
  v_delete date;
  v_id uuid := gen_random_uuid();
BEGIN
  IF p_reason IS NULL OR char_length(btrim(p_reason)) < 3 OR char_length(btrim(p_reason)) > 500 THEN
    RAISE EXCEPTION 'PLATFORM_REASON_REQUIRED';
  END IF;
  -- The institute's row lock, as its status changes take: one change of it at a time.
  SELECT slug, status INTO v_slug, v_status
  FROM public.tenants WHERE id = p_tenant_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  IF p_slug IS NULL OR p_slug <> v_slug THEN RAISE EXCEPTION 'PLATFORM_SLUG_MISMATCH'; END IF;
  IF v_status NOT IN ('TRIAL', 'ACTIVE', 'SUSPENDED') THEN
    RAISE EXCEPTION 'PLATFORM_BAD_STATUS';
  END IF;
  IF EXISTS (SELECT 1 FROM public.tenant_exits
             WHERE institute_id = p_tenant_id AND cancelled_at IS NULL) THEN
    RAISE EXCEPTION 'PLATFORM_EXIT_OPEN';
  END IF;
  IF p_today IS NULL OR p_access_ends_on IS NULL OR p_access_ends_on < p_today
     OR p_access_ends_on > p_today + 366 THEN
    RAISE EXCEPTION 'PLATFORM_EXIT_ACCESS_DATE';
  END IF;
  v_export := coalesce(p_export_until, p_access_ends_on + 30);
  IF v_export < p_access_ends_on + 30 OR v_export > p_access_ends_on + 366 THEN
    RAISE EXCEPTION 'PLATFORM_EXIT_EXPORT_DATE';
  END IF;
  v_delete := coalesce(p_delete_after, v_export);
  IF v_delete < v_export OR v_delete > v_export + 366 THEN
    RAISE EXCEPTION 'PLATFORM_EXIT_DELETE_DATE';
  END IF;
  BEGIN
    INSERT INTO public.tenant_exits (id, institute_id, requested_at, requested_by, reason,
                                     access_ends_on, export_until, delete_after, created_at,
                                     updated_at)
    VALUES (v_id, p_tenant_id, now(), v_admin, btrim(p_reason), p_access_ends_on, v_export,
            v_delete, now(), now());
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'PLATFORM_EXIT_OPEN';
  END;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'INSTITUTE_EXIT_RECORDED', p_tenant_id,
          'tenant_exit', v_id::text,
          jsonb_build_object('reason', btrim(p_reason), 'status', v_status,
                             'accessEndsOn', p_access_ends_on, 'exportUntil', v_export,
                             'deleteAfter', v_delete), p_ip);
  INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                 old_values, new_values)
  VALUES (gen_random_uuid(), p_tenant_id, NULL, 'tenant_exit', v_id, 'CREATE', NULL,
          jsonb_build_object('accessEndsOn', p_access_ends_on, 'exportUntil', v_export,
                             'deleteAfter', v_delete, 'reason', btrim(p_reason),
                             'via', 'platform', 'platformAdminId', v_admin));
  RETURN v_id;
END $$;

-- Cancels the institute's open exit (X-M: until the purge starts). An institute already
-- read-only returns to the status it had (and a suspension's details); one not yet read-only
-- keeps its status. Devices and the payment gateway stay off (the institute switches them on
-- again). Audited in both logs. Returns the institute's status after.
CREATE FUNCTION platform_cancel_exit(p_tenant_id uuid, p_reason text, p_ip text)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_status public.tenant_status;
  v_new public.tenant_status;
  v_exit public.tenant_exits%ROWTYPE;
BEGIN
  IF p_reason IS NULL OR char_length(btrim(p_reason)) < 3 OR char_length(btrim(p_reason)) > 500 THEN
    RAISE EXCEPTION 'PLATFORM_REASON_REQUIRED';
  END IF;
  SELECT status INTO v_status FROM public.tenants WHERE id = p_tenant_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  SELECT * INTO v_exit FROM public.tenant_exits
  WHERE institute_id = p_tenant_id AND cancelled_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NO_OPEN_EXIT'; END IF;
  -- The purge (X2b) is final.
  IF v_exit.deleted_at IS NOT NULL OR v_status = 'DELETED' THEN
    RAISE EXCEPTION 'PLATFORM_EXIT_PURGED';
  END IF;
  v_new := v_status;
  IF v_exit.archived_at IS NOT NULL AND v_status = 'ARCHIVED' THEN
    v_new := v_exit.previous_status;
    UPDATE public.tenants
    SET status = v_new,
        suspended_from = CASE WHEN v_new = 'SUSPENDED' THEN v_exit.previous_suspended_from END,
        suspended_at = CASE WHEN v_new = 'SUSPENDED' THEN v_exit.previous_suspended_at END,
        updated_at = now()
    WHERE id = p_tenant_id;
  END IF;
  UPDATE public.tenant_exits
  SET cancelled_at = now(), cancelled_by = v_admin, cancel_reason = btrim(p_reason),
      updated_at = now()
  WHERE id = v_exit.id;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'INSTITUTE_EXIT_CANCELLED', p_tenant_id,
          'tenant_exit', v_exit.id::text,
          jsonb_build_object('reason', btrim(p_reason), 'from', v_status, 'to', v_new), p_ip);
  INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                 old_values, new_values)
  VALUES (gen_random_uuid(), p_tenant_id, NULL, 'tenant_exit', v_exit.id, 'UPDATE',
          jsonb_build_object('status', v_status),
          jsonb_build_object('cancelled', true, 'status', v_new, 'reason', btrim(p_reason),
                             'via', 'platform', 'platformAdminId', v_admin));
  RETURN v_new::text;
END $$;

-- The institute's exits, newest first (at most 10): dates, state, who and why.
CREATE FUNCTION platform_institute_exits(p_tenant_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
BEGIN
  PERFORM v_admin;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'id', e.id, 'requestedAt', e.requested_at, 'requestedBy', e.requested_by_name,
             'reason', e.reason, 'accessEndsOn', e.access_ends_on,
             'exportUntil', e.export_until, 'deleteAfter', e.delete_after,
             'archivedAt', e.archived_at, 'previousStatus', e.previous_status,
             'cancelledAt', e.cancelled_at, 'cancelledBy', e.cancelled_by_name,
             'cancelReason', e.cancel_reason, 'deletedAt', e.deleted_at)
           ORDER BY e.requested_at DESC)
    FROM (SELECT x.*, r.name AS requested_by_name, c.name AS cancelled_by_name
          FROM public.tenant_exits x
          JOIN public.platform_admins r ON r.id = x.requested_by
          LEFT JOIN public.platform_admins c ON c.id = x.cancelled_by
          WHERE x.institute_id = p_tenant_id
          ORDER BY x.requested_at DESC LIMIT 10) e), '[]'::jsonb);
END $$;

REVOKE ALL ON FUNCTION platform_record_exit(uuid, text, text, date, date, date, date, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION platform_cancel_exit(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION platform_institute_exits(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_record_exit(uuid, text, text, date, date, date, date, text)
  TO jantrik_platform_app;
GRANT EXECUTE ON FUNCTION platform_cancel_exit(uuid, text, text) TO jantrik_platform_app;
GRANT EXECUTE ON FUNCTION platform_institute_exits(uuid) TO jantrik_platform_app;

RESET ROLE;
