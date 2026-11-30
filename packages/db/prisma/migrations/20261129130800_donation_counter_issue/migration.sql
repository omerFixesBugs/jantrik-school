-- Madrasa pack 2a, money review round 2 of #54 (nit 4): the receipt counter, kept honest.
--
-- * `issued_xact`: the top-level transaction that last moved the counter (set by the trigger
--   below from pg_current_xact_id(), which is the top-level id even inside a savepoint). The
--   donations insert guard compares it with the current one, instead of the row's xmin, which is
--   a subtransaction's id after a released SAVEPOINT (round 1's check refused those).
-- * A counter only moves one step: inserted with the first number (next_value 2: receipt 1 is
--   issued), then next_value + 1 each time; its institute, fund and year never change. So raw SQL
--   cannot skip or reuse numbers either (with the insert guard: a donation takes exactly the number
--   its counter just issued in the same transaction).

ALTER TABLE donation_receipt_counters ADD COLUMN issued_xact xid8;

CREATE FUNCTION donation_receipt_counters_step() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.next_value IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'DONATION_COUNTER_STEP: a counter starts by issuing receipt 1'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.next_value IS DISTINCT FROM OLD.next_value + 1
        OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id
        OR NEW.fund_id IS DISTINCT FROM OLD.fund_id OR NEW.year IS DISTINCT FROM OLD.year THEN
    RAISE EXCEPTION 'DONATION_COUNTER_STEP: a counter moves one receipt at a time'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.issued_xact := pg_catalog.pg_current_xact_id();
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION donation_receipt_counters_step() FROM PUBLIC;
CREATE TRIGGER donation_receipt_counters_step
  BEFORE INSERT OR UPDATE ON donation_receipt_counters
  FOR EACH ROW EXECUTE FUNCTION donation_receipt_counters_step();

-- As in 20261129130500, with the counter compared by issued_xact.
CREATE OR REPLACE FUNCTION donation_entries_insert_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_restricted boolean;
  v_active boolean;
  v_to_active boolean;
  v_next integer;
  v_written boolean;
BEGIN
  IF NEW.status IS DISTINCT FROM 'ACTIVE' OR NEW.voided_at IS NOT NULL
     OR NEW.voided_by_id IS NOT NULL OR NEW.void_reason IS NOT NULL THEN
    RAISE EXCEPTION 'DONATION_ENTRY_CREATED_LIVE: an entry is created live, never void'
      USING ERRCODE = 'check_violation';
  END IF;

  IF TG_TABLE_NAME = 'fund_transfers' THEN
    UPDATE public.donation_funds SET updated_at = updated_at
    WHERE id = least(NEW.from_fund_id, NEW.to_fund_id);
    UPDATE public.donation_funds SET updated_at = updated_at
    WHERE id = greatest(NEW.from_fund_id, NEW.to_fund_id);
    SELECT restricted, is_active INTO v_restricted, v_active
    FROM public.donation_funds WHERE id = NEW.from_fund_id;
    SELECT is_active INTO v_to_active FROM public.donation_funds WHERE id = NEW.to_fund_id;
    IF NOT v_active OR NOT v_to_active THEN
      RAISE EXCEPTION 'DONATION_FUND_INACTIVE: a closed fund takes no new entry'
        USING ERRCODE = 'check_violation';
    END IF;
    IF v_restricted THEN
      RAISE EXCEPTION 'DONATION_FUND_RESTRICTED: nothing is ever transferred out of a restricted fund'
        USING ERRCODE = 'check_violation';
    END IF;

  ELSIF TG_TABLE_NAME = 'fund_disbursements' THEN
    UPDATE public.donation_funds SET updated_at = updated_at
    WHERE id = NEW.fund_id RETURNING restricted, is_active INTO v_restricted, v_active;
    IF NOT v_active THEN
      RAISE EXCEPTION 'DONATION_FUND_INACTIVE: a closed fund takes no new entry'
        USING ERRCODE = 'check_violation';
    END IF;
    IF v_restricted AND NEW.student_id IS NULL AND NEW.beneficiary_name IS NULL THEN
      RAISE EXCEPTION 'DONATION_BENEFICIARY_REQUIRED: a restricted fund pays a named beneficiary'
        USING ERRCODE = 'check_violation';
    END IF;

  ELSIF TG_TABLE_NAME = 'donations' THEN
    SELECT is_active INTO v_active FROM public.donation_funds WHERE id = NEW.fund_id FOR SHARE;
    IF NOT v_active THEN
      RAISE EXCEPTION 'DONATION_FUND_INACTIVE: a closed fund takes no new entry'
        USING ERRCODE = 'check_violation';
    END IF;
    -- The counter was moved by this very transaction (issued_xact, the top-level transaction id
    -- even inside a savepoint), and the number is the one it just gave out.
    SELECT c.next_value, c.issued_xact = pg_catalog.pg_current_xact_id()
      INTO v_next, v_written
    FROM public.donation_receipt_counters c
    WHERE c.tenant_id = NEW.tenant_id AND c.fund_id = NEW.fund_id AND c.year = NEW.receipt_year;
    IF v_next IS NULL OR v_written IS NOT TRUE OR NEW.receipt_no <> v_next - 1 THEN
      RAISE EXCEPTION 'DONATION_RECEIPT_NOT_FROM_COUNTER: a receipt number comes from its counter, in the same transaction'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
