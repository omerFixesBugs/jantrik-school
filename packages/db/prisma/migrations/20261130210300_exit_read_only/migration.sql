-- Institute exit X2.2 (docs/exit.md → Read-only; decisions X-B, X-N, X-O, X-P): from its exit's
-- access_ends_on an institute is read-only (ARCHIVED). The move runs in the institute's own
-- signed context (the daily sweep's job, or a sign-in or refresh on the day, or the platform's
-- record of an exit ending today), through auth_archive_due_exit below: the status it had is kept
-- on the exit (a cancel returns to it), and everyone but the institute's owners is signed out of
-- it. Devices, the payment gateway, SMS and queued jobs are the API's part, in the same
-- transaction or after it. Nothing is deleted.
--
-- jantrik_auth (owner of the auth definer functions, already reading users, memberships, tenants
-- and sessions) gets just what the move needs: tenants only INTO read-only and sessions only
-- revoked as INSTITUTE_ARCHIVED, each held by a RESTRICTIVE policy so no other policy can widen
-- it; and UPDATE of the exit's read-only columns (tenant_exits has no RLS: only these column
-- grants, the function's body and the table's CHECK limit what it writes there).

-- ─────────────────────────── Grants and policies ───────────────────────────
GRANT SELECT (id, previous_status, previous_suspended_from, previous_suspended_at)
  ON tenant_exits TO jantrik_auth;
GRANT UPDATE (archived_at, previous_status, previous_suspended_from, previous_suspended_at,
              updated_at)
  ON tenant_exits TO jantrik_auth;

-- The context's own institute (tenant_isolation, permissive for every role) and only into
-- read-only, from an open status, with no suspension left on the row (its CHECK).
GRANT UPDATE (status, suspended_from, suspended_at, updated_at) ON tenants TO jantrik_auth;
CREATE POLICY auth_archive_only ON tenants AS RESTRICTIVE FOR UPDATE TO jantrik_auth
  USING (status IN ('TRIAL', 'ACTIVE', 'SUSPENDED'))
  WITH CHECK (status = 'ARCHIVED' AND suspended_from IS NULL AND suspended_at IS NULL);

-- Sessions whose selected institute is the context's, not yet revoked, revoked as
-- INSTITUTE_ARCHIVED and nothing else.
GRANT UPDATE (revoked_at, revoke_reason) ON sessions TO jantrik_auth;
CREATE POLICY auth_archive ON sessions FOR UPDATE TO jantrik_auth
  USING (revoked_at IS NULL AND active_tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (active_tenant_id = (SELECT app_current_tenant_id()));
CREATE POLICY auth_archive_only ON sessions AS RESTRICTIVE FOR UPDATE TO jantrik_auth
  USING (revoked_at IS NULL)
  WITH CHECK (revoked_at IS NOT NULL AND revoke_reason = 'INSTITUTE_ARCHIVED');

-- ─────────────────────────── The move ───────────────────────────
-- The context's institute becomes read-only when its open exit's access has ended by p_today
-- (the institute's date by the API's clock, as the receiver's p_now: an SQL injection could at
-- most start its own institute's recorded exit early, which a cancel undoes). Only from TRIAL,
-- ACTIVE or SUSPENDED, once (the exit row's lock; archived_at set). The exit keeps the status
-- and the suspension to return to; the sessions of everyone but the institute's active owners
-- that have it selected are revoked (INSTITUTE_ARCHIVED). Returns whether it moved now and the
-- revoked sessions (the API puts them on the revocation list after commit).
CREATE FUNCTION auth_archive_due_exit(p_today date)
  RETURNS TABLE (archived boolean, revoked_session_ids uuid[])
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := (SELECT public.app_current_tenant_id());
  v_status public.tenant_status;
  v_from public.tenant_status;
  v_at timestamptz;
  v_exit uuid;
  v_ends date;
  v_archived timestamptz;
  v_revoked uuid[];
BEGIN
  IF v_tenant IS NULL OR p_today IS NULL THEN
    RETURN QUERY SELECT false, '{}'::uuid[];
    RETURN;
  END IF;
  -- The institute's row lock first (as the platform's changes take it), then the exit's.
  SELECT t.status, t.suspended_from, t.suspended_at INTO v_status, v_from, v_at
  FROM public.tenants t WHERE t.id = v_tenant FOR NO KEY UPDATE;
  IF NOT FOUND OR v_status NOT IN ('TRIAL', 'ACTIVE', 'SUSPENDED') THEN
    RETURN QUERY SELECT false, '{}'::uuid[];
    RETURN;
  END IF;
  SELECT e.id, e.access_ends_on, e.archived_at INTO v_exit, v_ends, v_archived
  FROM public.tenant_exits e
  WHERE e.institute_id = v_tenant AND e.cancelled_at IS NULL AND e.deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND OR v_archived IS NOT NULL OR v_ends > p_today THEN
    RETURN QUERY SELECT false, '{}'::uuid[];
    RETURN;
  END IF;
  UPDATE public.tenant_exits
  SET archived_at = now(), previous_status = v_status, previous_suspended_from = v_from,
      previous_suspended_at = v_at, updated_at = now()
  WHERE id = v_exit;
  UPDATE public.tenants
  SET status = 'ARCHIVED', suspended_from = NULL, suspended_at = NULL, updated_at = now()
  WHERE id = v_tenant;
  WITH revoked AS (
    UPDATE public.sessions s
    SET revoked_at = now(), revoke_reason = 'INSTITUTE_ARCHIVED'
    WHERE s.active_tenant_id = v_tenant AND s.revoked_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.memberships m
                      WHERE m.tenant_id = v_tenant AND m.user_id = s.user_id
                        AND m.status = 'ACTIVE' AND m.role = 'OWNER')
    RETURNING s.id
  )
  SELECT coalesce(array_agg(r.id ORDER BY r.id), '{}'::uuid[]) INTO v_revoked FROM revoked r;
  RETURN QUERY SELECT true, v_revoked;
END $$;
REVOKE ALL ON FUNCTION auth_archive_due_exit(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_archive_due_exit(date) TO jantrik_app;
ALTER FUNCTION auth_archive_due_exit(date) OWNER TO jantrik_auth;

-- The verified person's institutes (an active membership) whose open exit is not read-only yet:
-- the day access ends and the institute's time zone. A sign-in and a refresh make those whose
-- day has come read-only first, so the move is never later than anyone's next use.
CREATE FUNCTION auth_my_pending_exits()
  RETURNS TABLE (tenant_id uuid, access_ends_on date, timezone text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
    SELECT DISTINCT t.id, e.access_ends_on, t.timezone
    FROM public.memberships m
    JOIN public.tenants t ON t.id = m.tenant_id
    JOIN public.tenant_exits e ON e.institute_id = t.id
    WHERE m.user_id = (SELECT public.app_current_user_id()) AND m.status = 'ACTIVE'
      AND t.status IN ('TRIAL', 'ACTIVE', 'SUSPENDED')
      AND e.cancelled_at IS NULL AND e.deleted_at IS NULL AND e.archived_at IS NULL
  $$;
REVOKE ALL ON FUNCTION auth_my_pending_exits() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_my_pending_exits() TO jantrik_app;
ALTER FUNCTION auth_my_pending_exits() OWNER TO jantrik_auth;
