-- CreateTable
CREATE TABLE "kiosk_credentials" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMPTZ(3),
    "last_ip" INET,
    "revoked_at" TIMESTAMPTZ(3),
    "revoked_by_id" UUID,

    CONSTRAINT "kiosk_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "kiosk_credentials_token_hash_key" ON "kiosk_credentials"("token_hash");

-- CreateIndex
CREATE INDEX "kiosk_credentials_tenant_id_device_id_idx" ON "kiosk_credentials"("tenant_id", "device_id");

-- CreateIndex
CREATE INDEX "kiosk_credentials_created_by_id_idx" ON "kiosk_credentials"("created_by_id");

-- CreateIndex
CREATE INDEX "kiosk_credentials_revoked_by_id_idx" ON "kiosk_credentials"("revoked_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "kiosk_credentials_tenant_id_id_key" ON "kiosk_credentials"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "kiosk_credentials" ADD CONSTRAINT "kiosk_credentials_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "kiosk_credentials" ADD CONSTRAINT "kiosk_credentials_tenant_id_device_id_fkey" FOREIGN KEY ("tenant_id", "device_id") REFERENCES "attendance_devices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "kiosk_credentials" ADD CONSTRAINT "kiosk_credentials_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "kiosk_credentials" ADD CONSTRAINT "kiosk_credentials_revoked_by_id_fkey" FOREIGN KEY ("revoked_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ───── Kiosk logins, 9c: a kiosk login without a person (docs/plans/phase2.md → Item 9, P2-9.12 and
-- P2-9.18, Tier C; hand-written) ─────
-- A tablet paired with one card kiosk (a device of kind KIOSK) runs the kiosk with no person signed
-- in: its cookie holds `<institute id>.<token>`, and only the token's SHA-256 is kept here. The API
-- finds the login through RLS in that institute's signed context (no new definer function reads a
-- token before any context exists), and runs the login's requests in a signed context with the
-- institute and no person. kiosk_store_punches and kiosk_seen take the login (below), so the
-- database itself refuses a revoked one.

-- ───────────────────────────── kiosk_credentials: Row-Level Security ─────────────────────────────
-- Forced RLS with the wrapped tenant_isolation policy, like every tenant table. The policy is for
-- every role, so jantrik_ingest (the kiosk functions' owner) sees the context's institute only.
ALTER TABLE kiosk_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE kiosk_credentials FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON kiosk_credentials
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── kiosk_credentials: grants ─────────────────────────────
-- jantrik_app pairs a tablet (INSERT), lists the logins and finds one by its token's hash (SELECT:
-- a SHA-256 of 256 random bits, which opens nothing without the token), records its use, and
-- revokes it. Nothing else changes after pairing, and no row is deleted (who paired which tablet
-- when stays answerable). jantrik_ingest reads the four columns the kiosk functions check.
GRANT SELECT, INSERT ON kiosk_credentials TO jantrik_app;
GRANT UPDATE (last_used_at, last_ip, revoked_at, revoked_by_id, updated_at)
  ON kiosk_credentials TO jantrik_app;
GRANT SELECT (id, tenant_id, device_id, revoked_at) ON kiosk_credentials TO jantrik_ingest;

-- ───────────────────────────── kiosk_credentials: CHECKs ─────────────────────────────
-- The hash as the API writes it (lower-case hex SHA-256); the name one plain line (the API's zod
-- schema says the same); revoked: both columns or neither.
ALTER TABLE kiosk_credentials
  ADD CONSTRAINT kiosk_credentials_token_hash CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT kiosk_credentials_name
    CHECK (char_length(name) BETWEEN 1 AND 60 AND name = btrim(name) AND name ~ '\S'
      AND name !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'),
  ADD CONSTRAINT kiosk_credentials_revoked CHECK ((revoked_at IS NULL) = (revoked_by_id IS NULL));

-- ───────────────────────────── kiosk_store_punches, kiosk_seen ─────────────────────────────
-- 9a's functions take the login: p_credential_id (default NULL, so 9b-2's calls stand unchanged).
-- * A person's request (the institute and the person signed, 9b-2): no login, as before.
-- * A kiosk login's request (the institute signed, no person): the login, which must be an active
--   one (not revoked) of p_device_id in the context's institute; otherwise 42501
--   KIOSK_LOGIN_REFUSED. A login is a parameter, not part of the signed context: inside its
--   institute any request could already run these functions as its person (9a), so naming a login
--   gives nothing more; it lets the database refuse a revoked login, and a context with neither a
--   person nor a login (a job's) is refused as before (42501 KIOSK_NO_CONTEXT), as is one with both.
-- Everything else is 9a's body unchanged. They belong to jantrik_ingest: dropped (the parameters
-- change, so the old overloads must not linger with their grants) and created as that role, so it
-- owns them and its own REVOKE and GRANT hold: EXECUTE for jantrik_app only, search_path pinned.
SET ROLE jantrik_ingest;

DROP FUNCTION kiosk_store_punches(uuid, timestamptz, jsonb);
DROP FUNCTION kiosk_seen(uuid, timestamptz);

CREATE FUNCTION kiosk_store_punches(p_device_id uuid, p_now timestamptz, p_rows jsonb,
                                    p_credential_id uuid DEFAULT NULL)
RETURNS TABLE (u text, t timestamp, stored boolean, flags text[])
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := (SELECT public.app_current_tenant_id());
  v_user uuid := (SELECT public.app_current_user_id());
  v_zone text;
  v_start time;
  v_end time;
  v_cap int;
  v_bad int;
  v_result jsonb;
  v_last timestamptz;
  v_dropped int;
BEGIN
  -- A person's request (9b-2) names no login; a kiosk login's request (9c) has no person and
  -- names its login. Anything else (no institute, a job's context, both) is refused.
  IF v_tenant IS NULL OR (v_user IS NULL) = (p_credential_id IS NULL) THEN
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
  -- A kiosk login's request: its login must be an active one of this kiosk (read under the
  -- kiosk's lock, which switching the kiosk off, and so revoking its logins, waits for).
  IF p_credential_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.kiosk_credentials c
       WHERE c.tenant_id = v_tenant AND c.id = p_credential_id AND c.device_id = p_device_id
         AND c.revoked_at IS NULL) THEN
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

CREATE FUNCTION kiosk_seen(p_device_id uuid, p_now timestamptz, p_credential_id uuid DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_tenant uuid := (SELECT public.app_current_tenant_id());
  v_user uuid := (SELECT public.app_current_user_id());
BEGIN
  -- A person's request (9b-2) names no login; a kiosk login's request (9c) has no person and
  -- names its login. Anything else (no institute, a job's context, both) is refused.
  IF v_tenant IS NULL OR (v_user IS NULL) = (p_credential_id IS NULL) THEN
    RAISE EXCEPTION 'KIOSK_NO_CONTEXT' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_now IS NULL OR NOT isfinite(p_now) OR p_now > now() + interval '1 minute' THEN
    RAISE EXCEPTION 'KIOSK_BAD_NOW' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- A kiosk login's request: its login must be an active one of this kiosk.
  IF p_credential_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.kiosk_credentials c
       WHERE c.tenant_id = v_tenant AND c.id = p_credential_id AND c.device_id = p_device_id
         AND c.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'KIOSK_LOGIN_REFUSED' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE public.attendance_devices d
  SET last_seen_at = p_now
  WHERE d.tenant_id = v_tenant AND d.id = p_device_id AND d.is_active AND d.kind = 'KIOSK';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'KIOSK_DEVICE_NOT_FOUND' USING ERRCODE = 'no_data_found';
  END IF;
END $$;

REVOKE ALL ON FUNCTION kiosk_store_punches(uuid, timestamptz, jsonb, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kiosk_store_punches(uuid, timestamptz, jsonb, uuid) TO jantrik_app;
REVOKE ALL ON FUNCTION kiosk_seen(uuid, timestamptz, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kiosk_seen(uuid, timestamptz, uuid) TO jantrik_app;

RESET ROLE;
