-- ───────────────────────────── Build program item 4b after review round 1 of #81 (docs/payroll.md, Tier C) ─────────────────────────────
-- 4a's review (20261207100250) and 4b (20261207100300) each redefined the lines guard; 4b's, applied
-- later, left out the review's exemption. This is the guard with both: a recovery line is of the
-- payslip's employee's live advance (4b), and a draft payslip of a person not employed in its
-- month goes with its manual lines, whoever computes the draft (4a's review). No table, column or
-- backfill.
CREATE OR REPLACE FUNCTION payroll_payslip_lines_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_row public.payroll_payslip_lines%ROWTYPE;
  v_status public.payroll_payslip_status;
  v_run public.payroll_run_status;
  v_user uuid;
  v_employee uuid;
  v_gone boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN v_row := OLD; ELSE v_row := NEW; END IF;
  SELECT p.status, r.status, e.user_id, e.id,
         e.joined_on > ((p.period + interval '1 month')::date - 1)
           OR (e.left_on IS NOT NULL AND e.left_on < p.period)
  INTO v_status, v_run, v_user, v_employee, v_gone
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
  IF TG_OP = 'INSERT' AND NEW.advance_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.payroll_advances a
       WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.advance_id
         AND a.employee_id = v_employee AND a.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'PAYROLL_RECOVERY_ADVANCE: a recovery is of the employee''s own live advance'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;
