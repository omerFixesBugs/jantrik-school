-- Madrasa pack 2a, money review round 1 of #54 (should-fix 1): the fund lock is a write.
--
-- Under REPEATABLE READ (a session left at SET SESSION CHARACTERISTICS, or a role whose
-- default_transaction_isolation is repeatable read) a transaction that waited on
-- SELECT … FOR UPDATE got the lock and then read the balance of its own, older snapshot: two
-- disbursements of 60 from 100 both committed (−20). Locking a row does not change it, so
-- REPEATABLE READ saw no conflict.
--
-- The lock step now updates the fund's row (`updated_at = updated_at`: nothing visible changes).
-- Under READ COMMITTED it waits as before and the balance is read afterwards in a new statement.
-- Under REPEATABLE READ and SERIALIZABLE a second writer of a row another transaction changed
-- and committed after its snapshot fails with 40001 (could not serialize), which the API answers
-- 409 BUSY: nothing was written, the client tries again. The service takes the same write lock
-- (DonationsService.lockFunds) before it checks.

-- The fund's row is written first (the lock), then its balance must be at or above zero.
CREATE OR REPLACE FUNCTION donation_fund_require_balance(p_fund uuid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE public.donation_funds SET updated_at = updated_at WHERE id = p_fund;
  IF public.donation_fund_balance(p_fund) < 0 THEN
    RAISE EXCEPTION 'DONATION_FUND_BALANCE_LOW: this would take the fund below zero'
      USING ERRCODE = 'check_violation';
  END IF;
END
$$;

-- As in 20261129130100, with the fund's row written (not only locked) before it is read.
CREATE OR REPLACE FUNCTION donation_entries_insert_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_restricted boolean;
BEGIN
  IF NEW.status IS DISTINCT FROM 'ACTIVE' OR NEW.voided_at IS NOT NULL
     OR NEW.voided_by_id IS NOT NULL OR NEW.void_reason IS NOT NULL THEN
    RAISE EXCEPTION 'DONATION_ENTRY_CREATED_LIVE: an entry is created live, never void'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_TABLE_NAME = 'fund_transfers' THEN
    UPDATE public.donation_funds SET updated_at = updated_at
    WHERE id = NEW.from_fund_id RETURNING restricted INTO v_restricted;
    IF v_restricted THEN
      RAISE EXCEPTION 'DONATION_FUND_RESTRICTED: nothing is ever transferred out of a restricted fund'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF TG_TABLE_NAME = 'fund_disbursements' THEN
    UPDATE public.donation_funds SET updated_at = updated_at
    WHERE id = NEW.fund_id RETURNING restricted INTO v_restricted;
    IF v_restricted AND NEW.student_id IS NULL AND NEW.beneficiary_name IS NULL THEN
      RAISE EXCEPTION 'DONATION_BENEFICIARY_REQUIRED: a restricted fund pays a named beneficiary'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
