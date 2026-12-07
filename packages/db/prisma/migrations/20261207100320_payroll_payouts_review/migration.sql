-- ───────────────────────────── Build program item 4b after review round 1 of #82 (docs/payroll.md, Tier C) ─────────────────────────────
-- An advance's giving request id (a retry, opening balance or not, returns the advance given); an
-- opening balance the owner's or an admin's before the institute's first approved monthly run,
-- the owner's after it; a bKash or Nagad TrxID on one live repayment of its method, and in the
-- wallet form on payouts and repayments alike; nobody voids their own payout, repayment or
-- advance (PY-5, service and trigger); a recovery line only on a monthly payslip; an advance
-- given in Jantrik paid out in full with it, its payout voided only with it. No backfill: the
-- request id of a row written before this (none outside test databases) is a fresh one.

-- AlterTable
ALTER TABLE "payroll_advances" ADD COLUMN "client_request_id" UUID NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE "payroll_advances" ALTER COLUMN "client_request_id" DROP DEFAULT;

-- CreateIndex
CREATE UNIQUE INDEX "payroll_advances_tenant_id_client_request_id_key" ON "payroll_advances"("tenant_id", "client_request_id");

-- A bKash or Nagad TrxID belongs to one live repayment of its method (free again after a void),
-- as on payouts.
CREATE UNIQUE INDEX "payroll_advance_repayments_trxid" ON "payroll_advance_repayments"("tenant_id", "method", "reference") WHERE ((status = 'ACTIVE'::payroll_record_status) AND (method = ANY (ARRAY['BKASH'::payroll_payout_method, 'NAGAD'::payroll_payout_method])));

-- A wallet's TrxID as normalizePayoutReference stores it: 8 to 20 upper-case letters and digits.
ALTER TABLE payroll_payouts
  ADD CONSTRAINT payroll_payouts_wallet_trxid CHECK (
    method NOT IN ('BKASH', 'NAGAD') OR reference ~ '^[A-Z0-9]{8,20}$');
ALTER TABLE payroll_advance_repayments
  ADD CONSTRAINT payroll_advance_repayments_wallet_trxid CHECK (
    method NOT IN ('BKASH', 'NAGAD') OR reference ~ '^[A-Z0-9]{8,20}$');

-- ── 4b's advance check, with one rule more: an advance given in Jantrik (not an opening balance)
-- is paid out in full while it is not void, so its payout is voided only with it ──
CREATE OR REPLACE FUNCTION payroll_advance_check(p_tenant uuid, p_advance uuid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_a public.payroll_advances%ROWTYPE;
  v_lines bigint;
  v_repaid bigint;
  v_paid bigint;
  v_recovered bigint;
BEGIN
  SELECT * INTO v_a FROM public.payroll_advances a
  WHERE a.tenant_id = p_tenant AND a.id = p_advance FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(sum(l.amount_paisa), 0) INTO v_lines
  FROM public.payroll_payslip_lines l
  JOIN public.payroll_payslips p ON p.tenant_id = l.tenant_id AND p.id = l.payslip_id
  WHERE l.tenant_id = p_tenant AND l.advance_id = p_advance AND p.status = 'ISSUED';
  SELECT coalesce(sum(r.amount_paisa), 0) INTO v_repaid
  FROM public.payroll_advance_repayments r
  WHERE r.tenant_id = p_tenant AND r.advance_id = p_advance AND r.status = 'ACTIVE';
  SELECT coalesce(sum(o.amount_paisa), 0) INTO v_paid
  FROM public.payroll_payouts o
  WHERE o.tenant_id = p_tenant AND o.advance_id = p_advance AND o.status = 'ACTIVE';
  v_recovered := v_a.opening_recovered_paisa + v_lines + v_repaid;
  IF v_recovered > v_a.amount_paisa THEN
    RAISE EXCEPTION 'PAYROLL_ADVANCE_OVER: advance % would be recovered past its amount', v_a.number
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_paid > v_a.amount_paisa OR (v_a.opening AND v_paid > 0) THEN
    RAISE EXCEPTION 'PAYROLL_OVERPAID: an advance is paid out at most its amount (an opening one never)'
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_a.status = 'VOID' THEN
    IF v_lines + v_repaid > 0 OR v_paid > 0 THEN
      RAISE EXCEPTION 'PAYROLL_ADVANCE_RECOVERED: a void advance has nothing recovered or paid out'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    IF NOT v_a.opening AND v_paid < v_a.amount_paisa THEN
      RAISE EXCEPTION 'PAYROLL_ADVANCE_UNPAID: advance % is given with its payout in full, voided only with the advance', v_a.number
        USING ERRCODE = 'check_violation';
    END IF;
    IF (v_a.status = 'SETTLED') IS DISTINCT FROM (v_recovered = v_a.amount_paisa) THEN
      RAISE EXCEPTION 'PAYROLL_ADVANCE_STATUS: an advance is settled exactly when it is recovered'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
END
$$;

-- ── 4b's advances guard, with two rules more: an opening balance is written by the owner or an
-- admin before the institute's first approved monthly run and by the owner after it (the signed
-- request's person; a context without one, a job or the seed, passes as with own pay); and the
-- void of an advance is never the employee's own (PY-5). Settling and reopening are derived from
-- the money and stay anyone's who moved it. ──
CREATE OR REPLACE FUNCTION payroll_advances_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid;
  v_next integer;
  v_xact xid8;
  v_me uuid := (SELECT public.app_current_user_id());
  v_live boolean;
BEGIN
  SELECT e.user_id INTO v_user FROM public.payroll_employees e
  WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.employee_id;
  IF TG_OP = 'INSERT' THEN
    PERFORM public.payroll_own_pay_check(v_user);
    IF NEW.status IS DISTINCT FROM 'ACTIVE' THEN
      RAISE EXCEPTION 'PAYROLL_ADVANCE_STATUS: an advance starts ACTIVE' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.opening AND v_me IS NOT NULL THEN
      v_live := EXISTS (
        SELECT 1 FROM public.payroll_runs r
        WHERE r.tenant_id = NEW.tenant_id AND r.kind = 'MONTHLY' AND r.status = 'APPROVED');
      IF NOT EXISTS (
           SELECT 1 FROM public.memberships m
           WHERE m.tenant_id = NEW.tenant_id AND m.user_id = v_me AND m.status = 'ACTIVE'
             AND (m.role = 'OWNER' OR (m.role = 'ADMIN' AND NOT v_live))) THEN
        RAISE EXCEPTION 'PAYROLL_OPENING_WHO: an opening balance is the owner''s or an admin''s before the first approved monthly run, the owner''s after it'
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    SELECT c.next_value, c.issued_xact INTO v_next, v_xact FROM public.payroll_number_counters c
    WHERE c.tenant_id = NEW.tenant_id AND c.series = 'ADVANCE' AND c.year = NEW.year;
    IF v_next IS NULL OR v_xact IS DISTINCT FROM pg_catalog.pg_current_xact_id() OR NEW.number >= v_next THEN
      RAISE EXCEPTION 'PAYROLL_NUMBER_NOT_FROM_COUNTER: an advance''s number is issued by its counter in the same transaction'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'VOID'
     OR NOT ((OLD.status = 'ACTIVE' AND NEW.status IN ('SETTLED', 'VOID'))
             OR (OLD.status = 'SETTLED' AND NEW.status = 'ACTIVE')) THEN
    RAISE EXCEPTION 'PAYROLL_ADVANCE_STATUS: an advance moves ACTIVE to SETTLED and back, or ACTIVE to VOID once'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'VOID' THEN
    PERFORM public.payroll_own_pay_check(v_user);
  END IF;
  RETURN NEW;
END
$$;

-- ── 4b's payouts guard, with one rule more: a payout's void is never the payee's own (PY-5) ──
CREATE OR REPLACE FUNCTION payroll_payouts_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_employee uuid;
  v_status text;
  v_opening boolean;
  v_user uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IS DISTINCT FROM 'ACTIVE' OR NEW.status IS DISTINCT FROM 'VOID' THEN
      RAISE EXCEPTION 'PAYROLL_PAYOUT_FINAL: a payout changes only by its void, once'
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT e.user_id INTO v_user FROM public.payroll_employees e
    WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.employee_id;
    PERFORM public.payroll_own_pay_check(v_user);
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'PAYROLL_PAYOUT_FINAL: a payout starts ACTIVE' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.payslip_id IS NOT NULL THEN
    SELECT p.employee_id, p.status::text INTO v_employee, v_status FROM public.payroll_payslips p
    WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.payslip_id;
    IF v_status IS DISTINCT FROM 'ISSUED' THEN
      RAISE EXCEPTION 'PAYROLL_PAYSLIP_NOT_ISSUED: only an issued payslip is paid'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    SELECT a.employee_id, a.status::text, a.opening INTO v_employee, v_status, v_opening
    FROM public.payroll_advances a WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.advance_id;
    IF v_status IS DISTINCT FROM 'ACTIVE' OR v_opening THEN
      RAISE EXCEPTION 'PAYROLL_ADVANCE_NOT_PAYABLE: only a live advance given in Jantrik is paid out'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF v_employee IS DISTINCT FROM NEW.employee_id THEN
    RAISE EXCEPTION 'PAYROLL_PAYOUT_EMPLOYEE: a payout is to the payslip''s or advance''s employee'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT e.user_id INTO v_user FROM public.payroll_employees e
  WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.employee_id;
  PERFORM public.payroll_own_pay_check(v_user);
  RETURN NEW;
END
$$;

-- ── 4b's repayments guard, with one rule more: a repayment's void is never the employee's own
-- (PY-5) ──
CREATE OR REPLACE FUNCTION payroll_advance_repayments_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_employee uuid;
  v_status public.payroll_advance_status;
  v_user uuid;
BEGIN
  SELECT e.user_id INTO v_user FROM public.payroll_employees e
  WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.employee_id;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IS DISTINCT FROM 'ACTIVE' OR NEW.status IS DISTINCT FROM 'VOID' THEN
      RAISE EXCEPTION 'PAYROLL_REPAYMENT_FINAL: a repayment changes only by its void, once'
        USING ERRCODE = 'check_violation';
    END IF;
    PERFORM public.payroll_own_pay_check(v_user);
    RETURN NEW;
  END IF;
  SELECT a.employee_id, a.status INTO v_employee, v_status FROM public.payroll_advances a
  WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.advance_id;
  IF NEW.status IS DISTINCT FROM 'ACTIVE' OR v_status IS DISTINCT FROM 'ACTIVE'
     OR v_employee IS DISTINCT FROM NEW.employee_id THEN
    RAISE EXCEPTION 'PAYROLL_ADVANCE_NOT_PAYABLE: a repayment is on a live, unsettled advance of its employee'
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.payroll_own_pay_check(v_user);
  RETURN NEW;
END
$$;

-- ── The lines guard (20261207100310), with one rule more: a recovery line is on a monthly
-- payslip only (PY-20; a supplementary or bonus run pays, it never recovers) ──
CREATE OR REPLACE FUNCTION payroll_payslip_lines_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_row public.payroll_payslip_lines%ROWTYPE;
  v_status public.payroll_payslip_status;
  v_run public.payroll_run_status;
  v_kind public.payroll_run_kind;
  v_user uuid;
  v_employee uuid;
  v_gone boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN v_row := OLD; ELSE v_row := NEW; END IF;
  SELECT p.status, r.status, r.kind, e.user_id, e.id,
         e.joined_on > ((p.period + interval '1 month')::date - 1)
           OR (e.left_on IS NOT NULL AND e.left_on < p.period)
  INTO v_status, v_run, v_kind, v_user, v_employee, v_gone
  FROM public.payroll_payslips p
  JOIN public.payroll_runs r ON r.tenant_id = p.tenant_id AND r.id = p.run_id
  JOIN public.payroll_employees e ON e.tenant_id = p.tenant_id AND e.id = p.employee_id
  WHERE p.tenant_id = v_row.tenant_id AND p.id = v_row.payslip_id
  FOR SHARE OF p;
  IF v_status NOT IN ('DRAFT', 'EXCLUDED') OR v_run IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'PAYROLL_PAYSLIP_FROZEN: an issued payslip''s lines never change'
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_row.source = 'MANUAL'
     AND (TG_OP = 'INSERT' OR (v_row.kind = 'DEDUCTION' AND v_gone IS NOT TRUE)) THEN
    PERFORM public.payroll_own_pay_check(v_user);
  END IF;
  IF TG_OP = 'INSERT' AND NEW.advance_id IS NOT NULL THEN
    IF v_kind IS DISTINCT FROM 'MONTHLY' THEN
      RAISE EXCEPTION 'PAYROLL_RECOVERY_MONTHLY: an advance is recovered only on a monthly payslip'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
         SELECT 1 FROM public.payroll_advances a
         WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.advance_id
           AND a.employee_id = v_employee AND a.status = 'ACTIVE') THEN
      RAISE EXCEPTION 'PAYROLL_RECOVERY_ADVANCE: a recovery is of the employee''s own live advance'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;
