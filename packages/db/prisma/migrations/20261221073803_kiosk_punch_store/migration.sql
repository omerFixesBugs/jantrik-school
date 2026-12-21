-- CreateEnum
CREATE TYPE "device_kind" AS ENUM ('TERMINAL', 'KIOSK');

-- AlterTable
ALTER TABLE "attendance_devices" ADD COLUMN     "kind" "device_kind" NOT NULL DEFAULT 'TERMINAL';


-- ───── Card-punch kiosk, 9a: the way in (docs/plans/phase2.md → Item 9, Tier C; hand-written) ─────
-- A kiosk (a full-screen page with a USB card reader) is an attendance device of kind KIOSK; each
-- tap is a row in device_punches, processed by the existing process-punches job like a received
-- punch (P2-9.1). jantrik_app still has no INSERT on device_punches: it runs kiosk_store_punches,
-- owned by jantrik_ingest (the role that already stores the receiver's and the log import's
-- punches), and nothing gains a privilege on punches or on any table.
--
-- * attendance_devices.kind: set at INSERT only. jantrik_app's column UPDATE grant on the table
--   (name, gate, direction, is_active, serial_no, updated_at, updated_by_id) is not widened, so a
--   kiosk never becomes a terminal or back. A kiosk has no serial number (CHECK below), so the
--   receiver, which finds devices by serial number only, can never reach one.
-- * import_store_punches refuses a kiosk (a log file is a terminal's): redefined below as its
--   owner, with its signature, grants and search_path unchanged.

ALTER TABLE attendance_devices
  ADD CONSTRAINT attendance_devices_kiosk_no_serial CHECK (kind <> 'KIOSK' OR serial_no IS NULL);

-- kiosk_store_punches: up to 50 taps of one kiosk, as punches that count as received live.
-- * The institute and the person come only from the verified request context; without both it
--   raises 42501 KIOSK_NO_CONTEXT. No tenant or user id is a parameter.
-- * p_device_id must be an active KIOSK device of the context's institute, locked as the receiver
--   and the import lock a device (FOR NO KEY UPDATE), so one kiosk's calls run one at a time and the
--   minute counts below are exact. Anything else, another institute's device included, is
--   P0002 KIOSK_DEVICE_NOT_FOUND.
-- * p_now is the API's clock (tests move it), as for the other device functions; given, finite
--   and never more than a minute ahead of the database's clock (22023 KIOSK_BAD_NOW). It is
--   received_at.
-- * p_rows: [{u, t, d}] = the device ID (3–9 digits, the device_people format), the tap's
--   wall-clock time in the institute's zone and the direction (IN | OUT). Every element must be an
--   object of three strings: an ID in that format, a time written exactly "YYYY-MM-DD hh:mm:ss"
--   (no zone, offset, "T" or fraction: a cast would read those differently or round them) that is
--   a real date and lies from p_now − 12 hours to p_now + 1 minute, and IN or OUT. Any other
--   element refuses the whole call (22023 KIOSK_BAD_ROW) before anything is cast or written. At
--   most 50 rows (22023 KIOSK_TOO_MANY_ROWS); not an array: 22023 KIOSK_BAD_ROWS.
--   That the ID is held in device_people is the API's check (it resolves a card to a person and
--   their ID): jantrik_ingest has no grant on device_people (devices-rls.test.ts pins that), as
--   for the import; an ID nobody holds is processed as UNMAPPED.
-- * Each punch: verify_type 4 (card), state 0 (IN) or 1 (OUT), received_at = p_now, punched_at and
--   local_date from t in the institute's zone, import_id NULL (live: entry and exit SMS as for a
--   received punch), OUTSIDE_HOURS from the settings' device hours (05:00–20:00 without a settings
--   row), and the per-minute cap as ingest_store_punches applies it: with N the institute's cap
--   (60 without a row) and c the kiosk's punches already stored in the row's minute (this call's
--   earlier rows included), c >= 5N drops the row and N <= c < 5N stores it with BURST (held).
--   ON CONFLICT on the dedupe key (tenant, device, ID, time) does nothing: a tap of the same second
--   is stored once, and a later copy in the same call is a duplicate of the first.
-- * The kiosk's last_seen_at becomes p_now, last_punch_at the latest punch stored, and
--   last_flood_at/last_flood_dropped record a drop, as the receiver records them.
-- * Returns one row per input row, in order: u, t, stored (this call stored it), flags (the
--   stored punch's: this call's, or an earlier one's for a duplicate; NULL when the row was
--   dropped over the cap).
CREATE FUNCTION kiosk_store_punches(p_device_id uuid, p_now timestamptz, p_rows jsonb)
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
  IF v_tenant IS NULL OR v_user IS NULL THEN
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

-- kiosk_seen: the kiosk page's heartbeat. Sets last_seen_at of an active KIOSK device of the
-- context's institute to p_now (the API's clock, at most a minute ahead of the database's), so the
-- cutoff's "a device seen recently" counts an open kiosk. The same refusals as above:
-- 42501 KIOSK_NO_CONTEXT, 22023 KIOSK_BAD_NOW, P0002 KIOSK_DEVICE_NOT_FOUND (anything but such a
-- device, another institute's included). The row lock of the UPDATE orders it with a store.
CREATE FUNCTION kiosk_seen(p_device_id uuid, p_now timestamptz)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_tenant uuid := (SELECT public.app_current_tenant_id());
  v_user uuid := (SELECT public.app_current_user_id());
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION 'KIOSK_NO_CONTEXT' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_now IS NULL OR NOT isfinite(p_now) OR p_now > now() + interval '1 minute' THEN
    RAISE EXCEPTION 'KIOSK_BAD_NOW' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE public.attendance_devices d
  SET last_seen_at = p_now
  WHERE d.tenant_id = v_tenant AND d.id = p_device_id AND d.is_active AND d.kind = 'KIOSK';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'KIOSK_DEVICE_NOT_FOUND' USING ERRCODE = 'no_data_found';
  END IF;
END $$;

-- Before OWNER TO: only a function's owner can change its privileges. jantrik_app runs them (the
-- kiosk's API, 9b-2); the receiver's login does not.
REVOKE ALL ON FUNCTION kiosk_store_punches(uuid, timestamptz, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kiosk_store_punches(uuid, timestamptz, jsonb) TO jantrik_app;
ALTER FUNCTION kiosk_store_punches(uuid, timestamptz, jsonb) OWNER TO jantrik_ingest;
REVOKE ALL ON FUNCTION kiosk_seen(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kiosk_seen(uuid, timestamptz) TO jantrik_app;
ALTER FUNCTION kiosk_seen(uuid, timestamptz) OWNER TO jantrik_ingest;

-- import_store_punches refuses a kiosk (IMPORT_DEVICE_NOT_FOUND, as for any device it may not
-- take). It belongs to jantrik_ingest: replaced as that role, as the ingest_* functions were
-- (20261029000200_devices_ingest_trust), so its owner, grants (EXECUTE for jantrik_app only) and
-- pinned search_path stay as they are. The body is 20261212000100's but for `d.kind <> 'KIOSK'`.
SET ROLE jantrik_ingest;

CREATE OR REPLACE FUNCTION import_store_punches(p_device_id uuid, p_file_name text,
                                                p_file_sha256 text, p_now timestamptz,
                                                p_rows jsonb, p_rows_total int, p_skipped int)
RETURNS TABLE (import_id uuid, stored int, duplicates int)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := (SELECT public.app_current_tenant_id());
  v_user uuid := (SELECT public.app_current_user_id());
  v_zone text;
  v_from date;
  v_rows int;
  v_bad int;
  v_new int;
  v_dup int;
  v_first date;
  v_last date;
  v_import uuid;
  v_inserted int;
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION 'IMPORT_NO_CONTEXT' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_now IS NULL OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'IMPORT_BAD_ROWS' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_now > now() + interval '1 minute' THEN
    RAISE EXCEPTION 'IMPORT_BAD_NOW' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_rows := jsonb_array_length(p_rows);
  IF v_rows > 30000 THEN
    RAISE EXCEPTION 'IMPORT_TOO_MANY_ROWS' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_skipped IS NULL OR p_skipped < 0 OR p_rows_total IS DISTINCT FROM v_rows + p_skipped THEN
    RAISE EXCEPTION 'IMPORT_BAD_COUNTS' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- A kiosk's punches are its taps (kiosk_store_punches), never a log file's.
  SELECT t.timezone INTO v_zone
  FROM public.attendance_devices d
  JOIN public.tenants t ON t.id = d.tenant_id
  WHERE d.tenant_id = v_tenant AND d.id = p_device_id AND d.is_active AND d.kind <> 'KIOSK'
  FOR NO KEY UPDATE OF d;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'IMPORT_DEVICE_NOT_FOUND' USING ERRCODE = 'no_data_found';
  END IF;
  v_from := (p_now AT TIME ZONE v_zone)::date - 29;

  SELECT count(*) FILTER (
           WHERE x.u IS NULL OR x.u !~ '^[1-9][0-9]{2,8}$' OR x.t IS NULL OR x.d IS NULL
              OR x.t::date < v_from OR (x.t AT TIME ZONE v_zone) > p_now + interval '5 minutes'
              OR NOT (coalesce(x.f, '{}') <@ ARRAY['OUTSIDE_HOURS']::text[])),
         count(*) - count(DISTINCT (x.u, x.t))
    INTO v_bad, v_dup
  FROM jsonb_to_recordset(p_rows) AS x(u text, t timestamp(0), s smallint, v smallint,
                                       d punch_direction, f text[]);
  IF v_bad > 0 OR v_dup > 0 THEN
    RAISE EXCEPTION 'IMPORT_BAD_ROW' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Which rows the device has already (the dedupe key), under the device lock.
  SELECT count(*) FILTER (WHERE p.device_time IS NULL),
         count(*) FILTER (WHERE p.device_time IS NOT NULL),
         min(x.t::date) FILTER (WHERE p.device_time IS NULL),
         max(x.t::date) FILTER (WHERE p.device_time IS NULL)
    INTO v_new, v_dup, v_first, v_last
  FROM jsonb_to_recordset(p_rows) AS x(u text, t timestamp(0))
  LEFT JOIN public.device_punches p
    ON p.tenant_id = v_tenant AND p.device_id = p_device_id
   AND p.device_user_id = x.u AND p.device_time = x.t;

  v_import := public.ingest_uuid7(p_now);
  INSERT INTO public.device_log_imports (id, tenant_id, device_id, created_by_id, file_name,
                                         file_sha256, rows_total, stored, duplicates, skipped,
                                         first_date, last_date, created_at, updated_at)
  VALUES (v_import, v_tenant, p_device_id, v_user, p_file_name, p_file_sha256, p_rows_total,
          v_new, v_dup, p_skipped, v_first, v_last, p_now, p_now);

  INSERT INTO public.device_punches (id, tenant_id, device_id, device_user_id, device_time,
                                     punched_at, local_date, received_at, verify_type, state,
                                     direction, flags, import_id)
  SELECT public.ingest_uuid7(p_now), v_tenant, p_device_id, x.u, x.t, x.t AT TIME ZONE v_zone,
         x.t::date, p_now, x.v, x.s, x.d, coalesce(x.f, '{}'), v_import
  FROM jsonb_to_recordset(p_rows) AS x(u text, t timestamp(0), s smallint, v smallint,
                                       d punch_direction, f text[])
  ORDER BY x.t, x.u
  ON CONFLICT (tenant_id, device_id, device_user_id, device_time) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  -- The device lock keeps the receiver and other imports of this device out, so this holds; a
  -- guard all the same (device-log-import.test.ts races both).
  IF v_inserted <> v_new THEN
    RAISE EXCEPTION 'IMPORT_CHANGED' USING ERRCODE = 'serialization_failure';
  END IF;

  RETURN QUERY SELECT v_import, v_new, v_dup;
END $$;

RESET ROLE;
