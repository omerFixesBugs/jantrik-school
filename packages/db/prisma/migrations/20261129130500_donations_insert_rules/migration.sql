-- Madrasa pack 2a, money review round 1 of #54 (nit 5): rules the database keeps for any caller.
--
-- * A closed fund (is_active = false, MD-18) takes no donation, payment out or transfer, in or
--   out. Voids of its old entries still work (they add no new entry).
-- * A donation's receipt number comes only from its counter: the counter row of its fund and year
--   must have been written in this same transaction, and the number must be the one it just gave
--   out (next_value − 1). A made-up number, or one another transaction took, is refused, so the
--   gap-free series cannot be broken from SQL either.
--
-- Not enforced here, by design (docs/donations.md → What only the service checks): that an entry
-- is dated today (MD-10; the end-to-end suite runs on a fixed day only the API knows) and when a
-- void happened.
--
-- Locks: a payment out writes its fund's row (the lock of 20261129130300); a transfer writes both
-- funds' rows in ascending id order (so two transfers in opposite directions never deadlock); a
-- donation takes its fund's row FOR SHARE (donations do not wait on each other, a concurrent
-- closing of the fund does).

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
    -- The counter row's version was written by this very transaction (xmin, 32 bits, against the
    -- current transaction id), and the number is the one it just gave out.
    SELECT c.next_value,
           c.xmin::text = (pg_catalog.pg_current_xact_id()::text::bigint % 4294967296)::text
      INTO v_next, v_written
    FROM public.donation_receipt_counters c
    WHERE c.tenant_id = NEW.tenant_id AND c.fund_id = NEW.fund_id AND c.year = NEW.receipt_year;
    IF v_next IS NULL OR NOT v_written OR NEW.receipt_no <> v_next - 1 THEN
      RAISE EXCEPTION 'DONATION_RECEIPT_NOT_FROM_COUNTER: a receipt number comes from its counter, in the same transaction'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
