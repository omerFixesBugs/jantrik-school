-- Madrasa pack 2b, money review round 2 of #55 (item 2): cancelled_unheld (a due a seat's or a
-- meal plan membership's end cancelled, whose period may be made again) belongs to the dues of
-- BOARDERS and MEAL_PLAN heads only. An ALL head's due is cancelled by an admin, never as
-- unheld, so its period stays taken (fees' own rule). Fires only when the column is set (UPDATE
-- OF), so no other fee write pays for it. Plain invoker plpgsql, pinned search_path; RLS applies.
CREATE FUNCTION fee_dues_unheld_audience() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.cancelled_unheld AND NOT OLD.cancelled_unheld AND NOT EXISTS (
       SELECT 1 FROM public.fee_heads h
       WHERE h.id = NEW.fee_head_id AND h.audience <> 'ALL') THEN
    RAISE EXCEPTION 'FEE_DUE_UNHELD_AUDIENCE: only a boarding or meal due is cancelled as unheld'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION fee_dues_unheld_audience() FROM PUBLIC;
CREATE TRIGGER fee_dues_unheld_audience
  BEFORE UPDATE OF cancelled_unheld ON fee_dues
  FOR EACH ROW EXECUTE FUNCTION fee_dues_unheld_audience();
