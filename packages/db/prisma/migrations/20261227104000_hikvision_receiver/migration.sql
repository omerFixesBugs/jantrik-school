-- AlterTable
ALTER TABLE "attendance_devices" ADD COLUMN     "hik_digest_ha1" TEXT,
ADD COLUMN     "hik_dropped" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "hik_key_hash" TEXT,
ADD COLUMN     "hik_user" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "attendance_devices_hik_key_hash_key" ON "attendance_devices"("hik_key_hash");


-- ───── Hikvision terminals, 10a (docs/plans/phase2.md → Item 10, P2-10.2 to P2-10.23; Tier C;
-- hand-written) ─────
-- A Hikvision terminal posts its access events to the receiver at /hik/<key> (ISAPI HTTP
-- Listening) with digest authentication (MD5, qop auth). It is a device of brand HIKVISION with no
-- serial number. Its key (128 random bits) is kept only as its SHA-256, and the digest password
-- only as HA1 = MD5(user:realm:password); the app login writes both (adding the device, "new key")
-- and reads neither. Two new SECURITY DEFINER functions owned by jantrik_ingest, run by the
-- receiver's login only, find the device by the key's hash, check the digest inside the database
-- (so HA1 never leaves it), and do what ingest_resolve and ingest_store_punches do for a ZKTeco
-- device. Nothing else changes: punches land in device_punches and process-punches handles them.

-- ───────────────────────────── attendance_devices: CHECKs ─────────────────────────────
-- A Hikvision device is a terminal with no serial number, and has all three of its key's hash,
-- its user name and its HA1; no other device has any of them. The forms as the API writes them:
-- lower-case hex SHA-256 and MD5, a user name of lower-case letters and digits.
ALTER TABLE attendance_devices
  ADD CONSTRAINT attendance_devices_hik
    CHECK ((brand = 'HIKVISION') = (hik_key_hash IS NOT NULL)
       AND (hik_key_hash IS NULL) = (hik_user IS NULL)
       AND (hik_key_hash IS NULL) = (hik_digest_ha1 IS NULL)
       AND (brand <> 'HIKVISION' OR (serial_no IS NULL AND kind = 'TERMINAL'))),
  ADD CONSTRAINT attendance_devices_hik_forms
    CHECK (hik_key_hash ~ '^[0-9a-f]{64}$' AND hik_user ~ '^[a-z0-9]{4,32}$'
       AND hik_digest_ha1 ~ '^[0-9a-f]{32}$'),
  ADD CONSTRAINT attendance_devices_hik_dropped CHECK (jsonb_typeof(hik_dropped) = 'object');

-- ───────────────────────────── attendance_devices: grants ─────────────────────────────
-- jantrik_app: SELECT by column, every column but the key's hash and HA1 (a table-level SELECT
-- covers every column, so it goes and the columns are granted one by one, as on users; a new
-- column of this table needs its own GRANT). The Prisma clients omit the two (CLIENT_OMIT). It
-- writes them: INSERT (a new device) is table-level already; UPDATE for "new key".
REVOKE SELECT ON attendance_devices FROM jantrik_app;
GRANT SELECT (id, tenant_id, brand, kind, serial_no, name, gate, direction, is_active,
              last_seen_at, last_punch_at, last_ip, firmware, user_count, push_version,
              attlog_stamp, clock_offset_sec, clock_samples, last_flood_at, last_flood_dropped,
              hik_user, hik_dropped, created_by_id, updated_by_id, created_at, updated_at)
  ON attendance_devices TO jantrik_app;
GRANT UPDATE (hik_key_hash, hik_user, hik_digest_ha1) ON attendance_devices TO jantrik_app;
-- jantrik_ingest (the functions' owner) reads the whole table already; it writes the counts.
GRANT UPDATE (hik_dropped) ON attendance_devices TO jantrik_ingest;

-- ───────────────────────────── The functions ─────────────────────────────
-- Owned by jantrik_ingest (created as it, so its own REVOKE and GRANT hold), search_path pinned,
-- no tenant or device id among the parameters: each takes the key's hash and the digest's fields,
-- finds the device itself and scopes every query by its (tenant_id, id). Times come from the
-- receiver (`p_now`), never now().
SET ROLE jantrik_ingest;

-- The Hikvision device a key's hash names, locked until the call ends, if the digest is right; or
-- why not: UNKNOWN (no such key, or not a hash at all), DIGEST (the user name or the response is
-- wrong, or a field is not in its form), then for the right digest INACTIVE (switched off),
-- INSTITUTE_INACTIVE (not ACTIVE or TRIAL) and MODULE_OFF (ATTENDANCE missing or off). Always one
-- row; the ids are NULL when refused. An unknown key computes an MD5 all the same, so it costs
-- what a wrong password costs. The digest is checked before the lock (a wrong one never waits for
-- or holds the device's row); the lock then re-reads the row by its id and the same hash, so a
-- new key or a switch-off that commits meanwhile is seen.
--   response = MD5(HA1 ":" nonce ":" nc ":" cnonce ":auth:" HA2), HA2 = MD5(method ":" uri),
-- computed by the receiver (it holds nothing secret).
CREATE FUNCTION ingest_hik_find_device(p_key_hash text, p_user text, p_nonce text, p_nc text,
                                       p_cnonce text, p_ha2 text, p_response text)
RETURNS TABLE (refusal text, device_id uuid, tenant_id uuid)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_device uuid;
  v_tenant uuid;
  v_user text;
  v_ha1 text;
  v_active boolean;
  v_forms boolean;
BEGIN
  v_forms := coalesce(p_user ~ '^[a-z0-9]{4,32}$' AND p_nonce ~ '^[A-Za-z0-9_-]{22}$'
                      AND p_nc ~ '^[0-9a-f]{8}$' AND p_cnonce ~ '^[!#-~]{1,64}$'
                      AND p_ha2 ~ '^[0-9a-f]{32}$' AND p_response ~ '^[0-9a-f]{32}$', false);
  IF coalesce(p_key_hash ~ '^[0-9a-f]{64}$', false) THEN
    SELECT d.id, d.tenant_id, d.hik_user, d.hik_digest_ha1
      INTO v_device, v_tenant, v_user, v_ha1
    FROM public.attendance_devices d
    WHERE d.hik_key_hash = p_key_hash;
  END IF;
  IF v_device IS NULL THEN
    PERFORM md5(repeat('0', 32) || ':' || coalesce(p_nonce, '') || ':' || coalesce(p_nc, '')
                || ':' || coalesce(p_cnonce, '') || ':auth:' || coalesce(p_ha2, ''));
    refusal := 'UNKNOWN';
    RETURN NEXT;
    RETURN;
  END IF;
  IF NOT v_forms OR p_user IS DISTINCT FROM v_user
     OR md5(v_ha1 || ':' || p_nonce || ':' || p_nc || ':' || p_cnonce || ':auth:' || p_ha2)
        IS DISTINCT FROM p_response THEN
    refusal := 'DIGEST';
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT d.is_active INTO v_active
  FROM public.attendance_devices d
  WHERE d.tenant_id = v_tenant AND d.id = v_device AND d.hik_key_hash = p_key_hash
  FOR NO KEY UPDATE;
  IF v_active IS NULL THEN
    refusal := 'UNKNOWN';
  ELSIF NOT v_active THEN
    refusal := 'INACTIVE';
  ELSIF NOT EXISTS (SELECT 1 FROM public.tenants t
                    WHERE t.id = v_tenant AND t.status IN ('ACTIVE', 'TRIAL')) THEN
    refusal := 'INSTITUTE_INACTIVE';
  ELSIF NOT EXISTS (SELECT 1 FROM public.tenant_modules m
                    WHERE m.tenant_id = v_tenant AND m.module_key = 'ATTENDANCE' AND m.enabled) THEN
    refusal := 'MODULE_OFF';
  ELSE
    device_id := v_device;
    tenant_id := v_tenant;
  END IF;
  RETURN NEXT;
END $$;

-- ingest_hik_find_device, and the address the request came from, recorded against the device it
-- locked, exactly as ingest_find_device_at does for a serial number: a new address is trusted
-- only on the device's first contact, within 24 hours of its registration, while it has no
-- trusted address; at most 50 untrusted addresses (a new one evicts the least recently seen);
-- trusted rows are never deleted. Nothing is recorded for a refused call.
CREATE FUNCTION ingest_hik_find_device_at(p_key_hash text, p_user text, p_nonce text,
                                          p_nc text, p_cnonce text, p_ha2 text, p_response text,
                                          p_ip inet, p_now timestamptz)
RETURNS TABLE (refusal text, device_id uuid, tenant_id uuid, ip_trusted boolean)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  f record;
  v_trusted boolean;
BEGIN
  SELECT * INTO f FROM public.ingest_hik_find_device(p_key_hash, p_user, p_nonce, p_nc, p_cnonce,
                                                     p_ha2, p_response);
  refusal := f.refusal;
  IF f.refusal IS NOT NULL THEN
    RETURN NEXT;
    RETURN;
  END IF;
  device_id := f.device_id;
  tenant_id := f.tenant_id;
  ip_trusted := false;
  IF p_ip IS NULL THEN
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT i.trusted_at IS NOT NULL INTO v_trusted
  FROM public.device_source_ips i
  WHERE i.tenant_id = f.tenant_id AND i.device_id = f.device_id AND i.ip = p_ip;
  IF FOUND THEN
    UPDATE public.device_source_ips i
    SET last_seen_at = p_now
    WHERE i.tenant_id = f.tenant_id AND i.device_id = f.device_id AND i.ip = p_ip;
    ip_trusted := v_trusted;
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT d.last_seen_at IS NULL AND p_now - d.created_at <= interval '24 hours'
         AND NOT EXISTS (SELECT 1 FROM public.device_source_ips i
                         WHERE i.tenant_id = f.tenant_id AND i.device_id = f.device_id
                           AND i.trusted_at IS NOT NULL)
  INTO v_trusted
  FROM public.attendance_devices d
  WHERE d.tenant_id = f.tenant_id AND d.id = f.device_id;
  IF NOT v_trusted THEN
    -- Keep the 49 most recently seen untrusted addresses, so this one makes 50.
    DELETE FROM public.device_source_ips i
    WHERE i.tenant_id = f.tenant_id AND i.device_id = f.device_id AND i.trusted_at IS NULL
      AND i.id IN (SELECT j.id FROM public.device_source_ips j
                   WHERE j.tenant_id = f.tenant_id AND j.device_id = f.device_id
                     AND j.trusted_at IS NULL
                   ORDER BY j.last_seen_at DESC, j.id DESC
                   OFFSET 49);
  END IF;
  INSERT INTO public.device_source_ips (id, tenant_id, device_id, ip, first_seen_at,
                                        last_seen_at, punch_count, trusted_at)
  VALUES (public.ingest_uuid7(p_now), f.tenant_id, f.device_id, p_ip, p_now, p_now, 0,
          CASE WHEN v_trusted THEN p_now END);
  ip_trusted := v_trusted;
  RETURN NEXT;
END $$;

-- Every Hikvision request with a digest the receiver accepted the form of starts here. Always one
-- row: refused (`accepted` false, the code, the rest NULL, nothing written) or the device's
-- direction, clock, registration day, its institute's zone, device hours and per-minute cap (the
-- defaults without a settings row), when it was last seen before this call, and whether the
-- caller's address is one the device trusts. It then records the visit and the address. A
-- heartbeat, or an event that stores nothing, ends here.
CREATE FUNCTION ingest_hik_resolve(p_key_hash text, p_user text, p_nonce text, p_nc text,
                                   p_cnonce text, p_ha2 text, p_response text, p_ip inet,
                                   p_now timestamptz)
RETURNS TABLE (accepted boolean, refusal text, time_zone text, direction device_direction,
               clock_offset_sec int, clock_samples int[], registered_on date, hours_start time,
               hours_end time, max_per_minute int, previous_seen_at timestamptz,
               ip_trusted boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  f record;
BEGIN
  -- Locks the device; reads its last visit before this one's is written below.
  SELECT * INTO f FROM public.ingest_hik_find_device_at(p_key_hash, p_user, p_nonce, p_nc,
                                                        p_cnonce, p_ha2, p_response, p_ip, p_now);
  accepted := f.refusal IS NULL;
  refusal := f.refusal;
  IF accepted THEN
    SELECT t.timezone, d.direction, d.clock_offset_sec, d.clock_samples,
           (d.created_at AT TIME ZONE t.timezone)::date,
           coalesce(s.device_hours_start, '05:00'), coalesce(s.device_hours_end, '20:00'),
           coalesce(s.device_max_punches_per_minute, 60), d.last_seen_at
    INTO time_zone, direction, clock_offset_sec, clock_samples, registered_on, hours_start,
         hours_end, max_per_minute, previous_seen_at
    FROM public.attendance_devices d
    JOIN public.tenants t ON t.id = d.tenant_id
    LEFT JOIN public.attendance_settings s ON s.tenant_id = d.tenant_id
    WHERE d.tenant_id = f.tenant_id AND d.id = f.device_id;
    UPDATE public.attendance_devices d
    SET last_seen_at = p_now,
        last_ip = p_ip
    WHERE d.tenant_id = f.tenant_id AND d.id = f.device_id;
    ip_trusted := f.ip_trusted;
  END IF;
  RETURN NEXT;
END $$;

-- One request's events, after ingest_hik_resolve accepted the same digest. `p_rows` (at most 100)
-- carry what the receiver computed with the shared rules, as for ingest_store_punches (the
-- table's CHECKs validate them); `p_dropped` the events it dropped, per code (an object of at
-- most 16 codes `^[A-Za-z0-9/_:-]{1,40}$`, each a count of 1 to 100000), added to the device's
-- counts: at most 64 codes are kept, a new one past 48 is added under OTHER. The rest is
-- ingest_store_punches' body: the source address (NEW_IP), the per-minute cap (BURST, dropped
-- from 5 × the cap), duplicates by the dedupe key, the clock samples and offset, last_punch_at and
-- the last flood. Zero rows when refused.
CREATE FUNCTION ingest_hik_store_events(p_key_hash text, p_user text, p_nonce text, p_nc text,
                                        p_cnonce text, p_ha2 text, p_response text, p_ip inet,
                                        p_now timestamptz, p_rows jsonb, p_dropped jsonb,
                                        p_clock_samples int[], p_clock_offset int)
RETURNS TABLE (tenant_id uuid, inserted int, duplicates int, held int, dropped int)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  f record;
  v_cap int;
  v_new_ip boolean;
  v_inserted int;
  v_duplicates int;
  v_held int;
  v_dropped int;
  v_last timestamptz;
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'INGEST_BAD_ROWS';
  END IF;
  IF jsonb_array_length(p_rows) > 100 THEN
    RAISE EXCEPTION 'INGEST_TOO_MANY_ROWS';
  END IF;
  IF jsonb_typeof(p_dropped) IS DISTINCT FROM 'object'
     OR (SELECT count(*) FROM jsonb_object_keys(p_dropped)) > 16
     OR EXISTS (SELECT 1 FROM jsonb_each(p_dropped) e
                WHERE CASE WHEN e.key ~ '^[A-Za-z0-9/_:-]{1,40}$'
                                AND jsonb_typeof(e.value) = 'number'
                                AND (e.value #>> '{}') ~ '^[1-9][0-9]{0,5}$'
                           THEN (e.value #>> '{}')::int > 100000
                           ELSE true END) THEN
    RAISE EXCEPTION 'INGEST_BAD_DROPPED';
  END IF;
  -- Locks the device: one request per device at a time (the minute counts depend on it).
  SELECT * INTO f FROM public.ingest_hik_find_device_at(p_key_hash, p_user, p_nonce, p_nc,
                                                        p_cnonce, p_ha2, p_response, p_ip, p_now);
  IF f.refusal IS NOT NULL THEN
    RETURN;
  END IF;
  v_cap := coalesce((SELECT s.device_max_punches_per_minute FROM public.attendance_settings s
                     WHERE s.tenant_id = f.tenant_id), 60);
  v_new_ip := p_ip IS NOT NULL AND NOT f.ip_trusted;

  -- Each row's fate in one statement, as ingest_store_punches decides an upload's.
  WITH r AS (
    SELECT e.ord, x.device_user_id, x.device_time, x.punched_at, x.local_date, x.verify_type,
           x.state, x.direction, coalesce(x.flags, '{}') AS flags,
           date_trunc('minute', x.device_time) AS minute
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e(value, ord)
    CROSS JOIN LATERAL jsonb_to_record(e.value) AS x(
      device_user_id text, device_time timestamp(0), punched_at timestamptz, local_date date,
      verify_type smallint, state smallint, direction punch_direction, flags text[])
  ), per_minute AS (
    SELECT date_trunc('minute', p.device_time) AS minute, count(*) AS stored
    FROM public.device_punches p
    WHERE p.tenant_id = f.tenant_id AND p.device_id = f.device_id
      AND p.device_time >= (SELECT min(r.minute) FROM r)
      AND p.device_time < (SELECT max(r.minute) FROM r) + interval '1 minute'
    GROUP BY 1
  ), seen AS (
    SELECT r.*, coalesce(pm.stored, 0) AS stored,
           p.device_time IS NOT NULL AS stored_before,
           row_number() OVER (PARTITION BY r.device_user_id, r.device_time ORDER BY r.ord) AS copy
    FROM r
    LEFT JOIN per_minute pm ON pm.minute = r.minute
    LEFT JOIN public.device_punches p
      ON p.tenant_id = f.tenant_id AND p.device_id = f.device_id
     AND p.device_user_id = r.device_user_id AND p.device_time = r.device_time
  ), counted AS (
    SELECT s.*,
           CASE WHEN NOT s.stored_before AND s.copy = 1
                THEN s.stored - 1 + count(*) FILTER (WHERE NOT s.stored_before AND s.copy = 1)
                                      OVER (PARTITION BY s.minute ORDER BY s.ord) END AS in_minute
    FROM seen s
  ), fate AS (
    SELECT k.*,
           CASE WHEN k.stored_before THEN 'DUPLICATE'
                WHEN max(k.in_minute) OVER (PARTITION BY k.device_user_id, k.device_time)
                       >= 5 * v_cap THEN 'DROPPED'
                WHEN k.copy > 1 THEN 'DUPLICATE'
                ELSE 'STORE' END AS fate
    FROM counted k
  ), ins AS (
    INSERT INTO public.device_punches (id, tenant_id, device_id, device_user_id, device_time,
                                       punched_at, local_date, received_at, verify_type, state,
                                       direction, flags, source_ip)
    SELECT public.ingest_uuid7(p_now), f.tenant_id, f.device_id, o.device_user_id, o.device_time,
           o.punched_at, o.local_date, p_now, o.verify_type, o.state, o.direction,
           o.flags
             || CASE WHEN v_new_ip AND array_position(o.flags, 'NEW_IP') IS NULL
                     THEN ARRAY['NEW_IP'] ELSE '{}'::text[] END
             || CASE WHEN o.in_minute >= v_cap AND array_position(o.flags, 'BURST') IS NULL
                     THEN ARRAY['BURST'] ELSE '{}'::text[] END,
           CASE WHEN v_new_ip THEN p_ip END
    FROM fate o
    WHERE o.fate = 'STORE'
    ORDER BY o.ord
    ON CONFLICT (tenant_id, device_id, device_user_id, device_time) DO NOTHING
    RETURNING device_user_id, device_time
  )
  SELECT coalesce(count(*) FILTER (WHERE i.device_time IS NOT NULL), 0),
         coalesce(count(*) FILTER (WHERE i.device_time IS NOT NULL AND o.in_minute >= v_cap), 0),
         coalesce(count(*) FILTER (WHERE o.fate = 'DUPLICATE'
                                      OR (o.fate = 'STORE' AND i.device_time IS NULL)), 0),
         coalesce(count(*) FILTER (WHERE o.fate = 'DROPPED'), 0),
         max(o.punched_at) FILTER (WHERE i.device_time IS NOT NULL)
  INTO v_inserted, v_held, v_duplicates, v_dropped, v_last
  FROM fate o
  LEFT JOIN ins i
    ON o.fate = 'STORE' AND i.device_user_id = o.device_user_id AND i.device_time = o.device_time;

  IF v_inserted > 0 AND p_ip IS NOT NULL THEN
    UPDATE public.device_source_ips i
    SET punch_count = i.punch_count + v_inserted
    WHERE i.tenant_id = f.tenant_id AND i.device_id = f.device_id AND i.ip = p_ip;
  END IF;

  UPDATE public.attendance_devices d
  SET last_seen_at = p_now,
      last_ip = p_ip,
      last_punch_at = greatest(d.last_punch_at, v_last),
      clock_samples = p_clock_samples,
      clock_offset_sec = p_clock_offset,
      last_flood_at = CASE WHEN v_dropped > 0 THEN p_now ELSE d.last_flood_at END,
      last_flood_dropped = CASE WHEN v_dropped > 0 THEN v_dropped ELSE d.last_flood_dropped END,
      hik_dropped = CASE WHEN p_dropped = '{}'::jsonb THEN d.hik_dropped ELSE (
        SELECT coalesce(jsonb_object_agg(u.code, u.n), '{}'::jsonb)
        FROM (
          SELECT c.code, least(sum(c.n), 2147483647)::int AS n
          FROM (
            SELECT e.key AS code, (e.value #>> '{}')::bigint AS n
            FROM jsonb_each(d.hik_dropped) e
            UNION ALL
            SELECT CASE WHEN (d.hik_dropped -> e.key) IS NOT NULL
                          OR (SELECT count(*) FROM jsonb_object_keys(d.hik_dropped)) < 48
                        THEN e.key ELSE 'OTHER' END,
                   (e.value #>> '{}')::bigint
            FROM jsonb_each(p_dropped) e
          ) c
          GROUP BY c.code
        ) u) END
  WHERE d.tenant_id = f.tenant_id AND d.id = f.device_id;

  RETURN QUERY SELECT f.tenant_id, v_inserted, v_duplicates, v_held, v_dropped;
END $$;

-- The helpers run only inside the two entry points (as jantrik_ingest); the receiver's login runs
-- the entry points and nothing else.
REVOKE ALL ON FUNCTION ingest_hik_find_device(text, text, text, text, text, text, text)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION ingest_hik_find_device_at(text, text, text, text, text, text, text, inet,
                                                 timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION ingest_hik_resolve(text, text, text, text, text, text, text, inet,
                                          timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ingest_hik_resolve(text, text, text, text, text, text, text, inet,
                                             timestamptz) TO jantrik_ingest_app;
REVOKE ALL ON FUNCTION ingest_hik_store_events(text, text, text, text, text, text, text, inet,
                                               timestamptz, jsonb, jsonb, int[], int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ingest_hik_store_events(text, text, text, text, text, text, text, inet,
                                                  timestamptz, jsonb, jsonb, int[], int)
  TO jantrik_ingest_app;

RESET ROLE;
