-- Device log import (docs/plans/device-log-import.md, Tier C): the one way an admin's log file
-- reaches device_punches. jantrik_app still has no INSERT on device_punches and no write on
-- device_log_imports; it runs this function, owned by jantrik_ingest (the role that already
-- inserts punches for the receiver; no login), and nothing else gains a privilege on punches.
--
-- * The institute and the person come only from the verified request context; without both it
--   raises 42501. No tenant or user id is a parameter.
-- * p_device_id names a device, checked here: an active device of the context's institute,
--   locked as the receiver locks it (FOR NO KEY UPDATE), so imports and uploads of one device run
--   one at a time and the counts below are exact (IMPORT_CHANGED below is only a guard).
--   Another institute's device is refused like a missing one (P0002 IMPORT_DEVICE_NOT_FOUND).
-- * p_rows: [{u, t, s, v, d, f}] = device ID (3–9 digits: only IDs mapped to a person are
--   imported), the device's wall-clock time, state, verify code, direction (IN | OUT) and flags
--   (OUTSIDE_HOURS at most). punched_at and local_date are computed here from t and the
--   institute's time zone. Every row must lie in the import window, the last 30 days (p_now's
--   day and the 29 before it, inside the shortest punch retention) to 5 minutes after p_now, and
--   no (u, t) may repeat; any other row refuses the whole call (22023 IMPORT_BAD_ROW). At most
--   30 000 rows.
-- * The batch row is written first, with the counts computed here (stored = rows the device did
--   not have, duplicates = rows it had: the dedupe key of received punches), then the punches,
--   each with import_id = the batch, ON CONFLICT on that same key.
-- * p_rows_total and p_skipped are the caller's: the file's data rows and those it did not pass
--   (unknown ID, outside the window, bad); p_rows_total must equal the rows passed + p_skipped.
-- * Times come from the caller (p_now, the API's clock, which tests move), as for the ingest
--   functions; but never ahead of the database's clock by more than a minute (22023
--   IMPORT_BAD_NOW), so a caller cannot move the window or the batch into the future.
CREATE FUNCTION import_store_punches(p_device_id uuid, p_file_name text, p_file_sha256 text,
                                     p_now timestamptz, p_rows jsonb, p_rows_total int,
                                     p_skipped int)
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

  SELECT t.timezone INTO v_zone
  FROM public.attendance_devices d
  JOIN public.tenants t ON t.id = d.tenant_id
  WHERE d.tenant_id = v_tenant AND d.id = p_device_id AND d.is_active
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

-- Before OWNER TO: only a function's owner can change its privileges. jantrik_app runs it; the
-- receiver's login does not.
REVOKE ALL ON FUNCTION import_store_punches(uuid, text, text, timestamptz, jsonb, integer, integer)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  import_store_punches(uuid, text, text, timestamptz, jsonb, integer, integer) TO jantrik_app;
ALTER FUNCTION import_store_punches(uuid, text, text, timestamptz, jsonb, integer, integer)
  OWNER TO jantrik_ingest;
