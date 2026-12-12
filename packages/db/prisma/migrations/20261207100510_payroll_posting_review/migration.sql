-- ───────────── Build program item 4c, review round 1 of #84 (docs/accounts.md → Posting from payroll) ─────────────
-- A fund holding a donation fund's money (a DONATION_FUND map points at it) pays salaries only
-- when its `pays_salaries` is on, as a restricted fund (PB-68); an advance's fund (the person's
-- on the day it is given) is checked when it is given, as a person's and a payslip's (PB-72).
-- No table changes.

CREATE OR REPLACE FUNCTION payroll_fund_check(p_tenant uuid, p_fund uuid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_active boolean;
  v_restricted boolean;
  v_pays boolean;
BEGIN
  IF p_fund IS NULL THEN RETURN; END IF;
  SELECT f.is_active, f.restricted, f.pays_salaries INTO v_active, v_restricted, v_pays
  FROM public.account_funds f WHERE f.tenant_id = p_tenant AND f.id = p_fund;
  IF NOT FOUND OR NOT v_active THEN
    RAISE EXCEPTION 'PAYROLL_FUND_CLOSED: salaries come from an open fund'
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_pays THEN RETURN; END IF;
  IF v_restricted THEN
    RAISE EXCEPTION 'PAYROLL_FUND_RESTRICTED: a restricted fund pays salaries only when it says so'
      USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.accounts_posting_maps m
             WHERE m.tenant_id = p_tenant AND m.kind = 'DONATION_FUND' AND m.fund_id = p_fund) THEN
    RAISE EXCEPTION 'PAYROLL_FUND_DONATION: a donation fund''s fund pays salaries only when it says so'
      USING ERRCODE = 'check_violation';
  END IF;
END
$$;

CREATE FUNCTION payroll_advances_fund() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  PERFORM public.payroll_fund_check(NEW.tenant_id, NEW.fund_id);
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION payroll_advances_fund() FROM PUBLIC;
CREATE TRIGGER payroll_advances_fund
  BEFORE INSERT ON payroll_advances
  FOR EACH ROW EXECUTE FUNCTION payroll_advances_fund();
