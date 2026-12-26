-- ───── Kiosk logins: unused for 30 days, a login stops working (phase 2 item 9c, Tier C; the
-- owner's answer of 23 Dec 2026; docs/plans/phase2.md → P2-9.18; hand-written) ─────
-- A login whose last use (last_used_at, or created_at when it was never used) is more than 30 days
-- ago is refused as a revoked one is: the tablet gets 401 and asks to pair again. The state is
-- computed, never written (no job marks it). A tablet in use writes its use at most every 5
-- minutes (KioskTransaction), so it never expires.
-- * kiosk_credential_active(revoked_at, last_used_at, created_at): the one rule, wherever the
--   database or the API asks whether a login is active. KIOSK_LOGIN_IDLE_DAYS in @jantrik/shared
--   says the same number (kiosk-login-idle.test.ts ties them). Plain SQL, inlined where called.
-- * kiosk_store_punches and kiosk_seen: the login they read under the kiosk's lock must be active
--   by it (it was: not revoked); the rest of their bodies is unchanged. Their owner, jantrik_ingest,
--   reads the two dates the rule needs (never the token's hash).
-- * kiosk_credentials_guard: an ended login (revoked or expired) records no use, not even its own
--   or a job's, so nothing brings it back (42501 KIOSK_LOGIN_ENDED). Revoking one still works.

-- ───────────────────────────── kiosk_credential_active ─────────────────────────────
CREATE OR REPLACE FUNCTION kiosk_credential_active(p_revoked_at timestamptz,
                                                   p_last_used_at timestamptz,
                                                   p_created_at timestamptz) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$
    SELECT p_revoked_at IS NULL
       AND coalesce(p_last_used_at, p_created_at, '-infinity') >= now() - interval '30 days'
  $$;
REVOKE ALL ON FUNCTION kiosk_credential_active(timestamptz, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kiosk_credential_active(timestamptz, timestamptz, timestamptz)
  TO jantrik_app, jantrik_ingest;

GRANT SELECT (created_at, last_used_at) ON kiosk_credentials TO jantrik_ingest;

-- ───────────────────────────── kiosk_credentials: the guard ─────────────────────────────
CREATE OR REPLACE FUNCTION kiosk_credentials_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_me uuid := (SELECT public.app_current_user_id());
  v_job boolean := false;
  v_login uuid;
BEGIN
  IF v_me IS NULL THEN
    v_job := (SELECT public.app_current_is_job());
    v_login := (SELECT public.app_current_kiosk_credential_id());
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF v_me IS NULL OR NEW.created_by_id IS DISTINCT FROM v_me OR NOT EXISTS (
         SELECT 1 FROM public.memberships m
         WHERE m.tenant_id = NEW.tenant_id AND m.user_id = v_me AND m.status = 'ACTIVE'
           AND m.role IN ('OWNER', 'ADMIN')) THEN
      RAISE EXCEPTION 'KIOSK_LOGIN_MAKER: a tablet is paired by an active owner or admin, in their own request, as themself'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.revoked_at IS NOT NULL OR NEW.revoked_by_id IS NOT NULL
       OR NEW.last_used_at IS NOT NULL OR NEW.last_ip IS NOT NULL THEN
      RAISE EXCEPTION 'KIOSK_LOGIN_FRESH: a login starts active and unused'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.revoked_at IS NOT NULL THEN
    IF NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
       OR NEW.revoked_by_id IS DISTINCT FROM OLD.revoked_by_id THEN
      RAISE EXCEPTION 'KIOSK_LOGIN_STAYS_REVOKED: a revoked login stays revoked, as it was'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.revoked_at IS NOT NULL OR NEW.revoked_by_id IS NOT NULL THEN
    IF NOT ((v_me IS NOT NULL AND NEW.revoked_by_id IS NOT DISTINCT FROM v_me AND EXISTS (
               SELECT 1 FROM public.memberships m
               WHERE m.tenant_id = OLD.tenant_id AND m.user_id = v_me AND m.status = 'ACTIVE'
                 AND m.role IN ('OWNER', 'ADMIN')))
            OR (NEW.revoked_by_id IS NULL AND (v_job OR v_login IS NOT DISTINCT FROM OLD.id))) THEN
      RAISE EXCEPTION 'KIOSK_LOGIN_REVOKER: a login is revoked by an active owner or admin as themself, by a job or by itself (naming no one)'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF (NEW.last_used_at IS DISTINCT FROM OLD.last_used_at OR NEW.last_ip IS DISTINCT FROM OLD.last_ip)
     AND NOT (v_job OR v_login IS NOT DISTINCT FROM OLD.id) THEN
    RAISE EXCEPTION 'KIOSK_LOGIN_USE: a use is recorded by the login itself or a job'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- An ended login (revoked, or unused for 30 days) records no use, not even its own or a job's:
  -- nothing brings an expired login back. Revoking it is as above.
  IF (NEW.last_used_at IS DISTINCT FROM OLD.last_used_at OR NEW.last_ip IS DISTINCT FROM OLD.last_ip)
     AND NOT public.kiosk_credential_active(OLD.revoked_at, OLD.last_used_at, OLD.created_at) THEN
    RAISE EXCEPTION 'KIOSK_LOGIN_ENDED: a revoked or expired login records no use'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;

-- ───────────────────────────── kiosk_store_punches, kiosk_seen ─────────────────────────────
-- Replaced as their owner, jantrik_ingest: the same signatures, so their grants (EXECUTE for
-- jantrik_app only) and pinned search_path stand.
SET ROLE jantrik_ingest;

CREATE OR REPLACE FUNCTION kiosk_store_punches(p_device_id uuid, p_now timestamptz, p_rows jsonb)
RETURNS TABLE (u text, t timestamp, stored boolean, flags text[])
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := (SELECT public.app_current_tenant_id());
  v_user uuid := (SELECT public.app_current_user_id());
  v_login uuid := (SELECT public.app_current_kiosk_credential_id());
  v_zone text;
  v_start time;
  v_end time;
  v_cap int;
  v_bad int;
  v_result jsonb;
  v_last timestamptz;
  v_dropped int;
BEGIN
  -- A person's request (9b-2), or a kiosk login's (9c: its institute and login signed, no
  -- person). Anything else (no institute, a job's context) is refused.
  IF v_tenant IS NULL OR (v_user IS NULL) = (v_login IS NULL) THEN
    RAISE EXCEPTION 'KIOSK_NO_CONTEXT' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'KIOSK_BAD_ROWS' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_now IS NULL OR NOT isfinite(p_now) OR p_now > now() + interval '1 minute' THEN
    RAISE EXCEPTION 'KIOSK_BAD_NOW' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF jsonb_array_length(p_rows) > 50 THEN
    RAISE EXCEPTION 'KIOSK_TOO_MANY_ROWS' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Each element's shape, from the JSON itself, before any cast: a check that is not true (NULL
  -- included) makes the element bad. Then its time must be a real date (2026-13-01 is not).
  SELECT count(*) FILTER (
           WHERE (jsonb_typeof(e.value) = 'object'
                  AND jsonb_typeof(e.value -> 'u') = 'string'
                  AND (e.value ->> 'u') ~ '^[1-9][0-9]{2,8}$'
                  AND jsonb_typeof(e.value -> 't') = 'string'
                  AND (e.value ->> 't')
                        ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2} ([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]$'
                  AND jsonb_typeof(e.value -> 'd') = 'string'
                  AND (e.value ->> 'd') IN ('IN', 'OUT')) IS NOT TRUE)
    INTO v_bad
  FROM jsonb_array_elements(p_rows) AS e(value);
  IF v_bad = 0 THEN
    BEGIN
      PERFORM (e.value ->> 't')::timestamp FROM jsonb_array_elements(p_rows) AS e(value);
    EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
      v_bad := 1;
    END;
  END IF;
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'KIOSK_BAD_ROW' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- The institute's status and its ATTENDANCE module are the request's checks, as for the import:
  -- every request transaction (request-transaction.service.ts) and @RequireModule('ATTENDANCE').
  SELECT tn.timezone, coalesce(s.device_hours_start, '05:00'), coalesce(s.device_hours_end, '20:00'),
         coalesce(s.device_max_punches_per_minute, 60)
    INTO v_zone, v_start, v_end, v_cap
  FROM public.attendance_devices d
  JOIN public.tenants tn ON tn.id = d.tenant_id
  LEFT JOIN public.attendance_settings s ON s.tenant_id = d.tenant_id
  WHERE d.tenant_id = v_tenant AND d.id = p_device_id AND d.is_active AND d.kind = 'KIOSK'
  FOR NO KEY UPDATE OF d;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'KIOSK_DEVICE_NOT_FOUND' USING ERRCODE = 'no_data_found';
  END IF;
  -- A kiosk login's request: its login must be an active one of this kiosk, not revoked and used
  -- within 30 days (kiosk_credential_active), read under the kiosk's lock, which switching the
  -- kiosk off or revoking a login waits for.
  IF v_login IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.kiosk_credentials c
       WHERE c.tenant_id = v_tenant AND c.id = v_login AND c.device_id = p_device_id
         AND public.kiosk_credential_active(c.revoked_at, c.last_used_at, c.created_at)) THEN
    RAISE EXCEPTION 'KIOSK_LOGIN_REFUSED' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- The window, in the institute's zone (the shapes above make every cast below exact).
  SELECT count(*) FILTER (
           WHERE (x.t AT TIME ZONE v_zone) < p_now - interval '12 hours'
              OR (x.t AT TIME ZONE v_zone) > p_now + interval '1 minute')
    INTO v_bad
  FROM jsonb_to_recordset(p_rows) AS x(t timestamp(0));
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'KIOSK_BAD_ROW' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Each row's fate in one statement, as ingest_store_punches decides an upload's:
  --   * a punch of that ID and second already stored: a duplicate;
  --   * the first copy in this call: c = the kiosk's punches stored in its minute + the first
  --     copies before it in that minute; c >= 5N drops it, N <= c < 5N stores it with BURST;
  --   * a later copy in this call: a duplicate of the first, or dropped with it.
  WITH r AS (
    SELECT e.ord, x.u, x.t, x.d::public.punch_direction AS d,
           date_trunc('minute', x.t) AS minute,
           CASE WHEN x.t::time < v_start OR x.t::time > v_end
                THEN ARRAY['OUTSIDE_HOURS'] ELSE '{}'::text[] END AS f
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e(value, ord)
    CROSS JOIN LATERAL jsonb_to_record(e.value) AS x(u text, t timestamp(0), d text)
  ), per_minute AS (
    SELECT date_trunc('minute', p.device_time) AS minute, count(*) AS n
    FROM public.device_punches p
    WHERE p.tenant_id = v_tenant AND p.device_id = p_device_id
      AND p.device_time >= (SELECT min(r.minute) FROM r)
      AND p.device_time < (SELECT max(r.minute) FROM r) + interval '1 minute'
    GROUP BY 1
  ), seen AS (
    SELECT r.*, coalesce(pm.n, 0) AS n, p.flags AS stored_flags,
           p.device_time IS NOT NULL AS stored_before,
           row_number() OVER (PARTITION BY r.u, r.t ORDER BY r.ord) AS copy
    FROM r
    LEFT JOIN per_minute pm ON pm.minute = r.minute
    LEFT JOIN public.device_punches p
      ON p.tenant_id = v_tenant AND p.device_id = p_device_id
     AND p.device_user_id = r.u AND p.device_time = r.t
  ), counted AS (
    SELECT s.*,
           CASE WHEN NOT s.stored_before AND s.copy = 1
                THEN s.n - 1 + count(*) FILTER (WHERE NOT s.stored_before AND s.copy = 1)
                                 OVER (PARTITION BY s.minute ORDER BY s.ord) END AS in_minute
    FROM seen s
  ), fate AS (
    SELECT k.*,
           CASE WHEN k.stored_before THEN 'DUPLICATE'
                WHEN max(k.in_minute) OVER (PARTITION BY k.u, k.t) >= 5 * v_cap THEN 'DROPPED'
                WHEN k.copy > 1 THEN 'DUPLICATE'
                ELSE 'STORE' END AS fate
    FROM counted k
  ), ins AS (
    INSERT INTO public.device_punches (id, tenant_id, device_id, device_user_id, device_time,
                                       punched_at, local_date, received_at, verify_type, state,
                                       direction, flags)
    SELECT public.ingest_uuid7(p_now), v_tenant, p_device_id, o.u, o.t, o.t AT TIME ZONE v_zone,
           o.t::date, p_now, 4, CASE WHEN o.d = 'IN' THEN 0 ELSE 1 END, o.d,
           o.f || CASE WHEN o.in_minute >= v_cap THEN ARRAY['BURST'] ELSE '{}'::text[] END
    FROM fate o
    WHERE o.fate = 'STORE'
    ORDER BY o.ord
    ON CONFLICT (tenant_id, device_id, device_user_id, device_time) DO NOTHING
    RETURNING device_user_id, device_time, flags
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
             'u', o.u, 't', o.t,
             'stored', o.fate = 'STORE' AND i.device_time IS NOT NULL,
             'flags', CASE WHEN i.device_time IS NOT NULL THEN to_jsonb(i.flags)
                           WHEN o.stored_before THEN to_jsonb(o.stored_flags) END)
           ORDER BY o.ord), '[]'::jsonb),
         max(o.t AT TIME ZONE v_zone) FILTER (WHERE o.fate = 'STORE' AND i.device_time IS NOT NULL),
         count(*) FILTER (WHERE o.fate = 'DROPPED')
    INTO v_result, v_last, v_dropped
  FROM fate o
  LEFT JOIN ins i ON i.device_user_id = o.u AND i.device_time = o.t;

  UPDATE public.attendance_devices d
  SET last_seen_at = p_now,
      last_punch_at = greatest(d.last_punch_at, v_last),
      last_flood_at = CASE WHEN v_dropped > 0 THEN p_now ELSE d.last_flood_at END,
      last_flood_dropped = CASE WHEN v_dropped > 0 THEN v_dropped ELSE d.last_flood_dropped END
  WHERE d.tenant_id = v_tenant AND d.id = p_device_id;

  RETURN QUERY
  SELECT x.u, x.t, x.stored, x.flags
  FROM jsonb_array_elements(v_result) WITH ORDINALITY AS e(value, ord)
  CROSS JOIN LATERAL jsonb_to_record(e.value) AS x(u text, t timestamp, stored boolean, flags text[])
  ORDER BY e.ord;
END $$;

CREATE OR REPLACE FUNCTION kiosk_seen(p_device_id uuid, p_now timestamptz)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_tenant uuid := (SELECT public.app_current_tenant_id());
  v_user uuid := (SELECT public.app_current_user_id());
  v_login uuid := (SELECT public.app_current_kiosk_credential_id());
BEGIN
  -- A person's request (9b-2), or a kiosk login's (9c: its institute and login signed, no
  -- person). Anything else (no institute, a job's context) is refused.
  IF v_tenant IS NULL OR (v_user IS NULL) = (v_login IS NULL) THEN
    RAISE EXCEPTION 'KIOSK_NO_CONTEXT' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_now IS NULL OR NOT isfinite(p_now) OR p_now > now() + interval '1 minute' THEN
    RAISE EXCEPTION 'KIOSK_BAD_NOW' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- A kiosk login's request: its login must be an active one of this kiosk (not revoked, used
  -- within 30 days: kiosk_credential_active).
  IF v_login IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.kiosk_credentials c
       WHERE c.tenant_id = v_tenant AND c.id = v_login AND c.device_id = p_device_id
         AND public.kiosk_credential_active(c.revoked_at, c.last_used_at, c.created_at)) THEN
    RAISE EXCEPTION 'KIOSK_LOGIN_REFUSED' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE public.attendance_devices d
  SET last_seen_at = p_now
  WHERE d.tenant_id = v_tenant AND d.id = p_device_id AND d.is_active AND d.kind = 'KIOSK';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'KIOSK_DEVICE_NOT_FOUND' USING ERRCODE = 'no_data_found';
  END IF;
END $$;

RESET ROLE;
