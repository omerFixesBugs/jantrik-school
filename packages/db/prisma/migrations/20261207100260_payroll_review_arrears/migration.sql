-- ───────────────────────────── Build program item 4a, review round 2 of #81 (docs/payroll.md, Tier C) ─────────────────────────────
-- A month whose arrears were issued (on a later payslip) is paid from a structure again only once
-- that payslip is voided: else a month voided and paid again at the new structure would pay its
-- arrears twice. The API refuses the void first (409 ARREARS_PAID_LATER); this is the last guard.
-- No table, column or backfill.

-- ── At commit, for each payslip issued: its run is approved; a month's pay from a structure is
-- issued once a person, and never while that month's arrears stand issued on another payslip; a
-- month's arrears once a person (a void frees them). The person's row is locked first, so two
-- approvals at once queue and the second reads the first's payslips ──
CREATE OR REPLACE FUNCTION payroll_payslips_issued_check() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_status public.payroll_payslip_status;
  v_structure uuid;
  v_employee uuid;
  v_period date;
  v_run public.payroll_run_status;
  v_month date;
BEGIN
  IF NEW.status <> 'ISSUED' OR OLD.status = 'ISSUED' THEN
    RETURN NULL;
  END IF;
  SELECT p.status, p.structure_id, p.employee_id, p.period
  INTO v_status, v_structure, v_employee, v_period
  FROM public.payroll_payslips p WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.id;
  IF v_status IS DISTINCT FROM 'ISSUED' THEN
    RETURN NULL;
  END IF;
  SELECT r.status INTO v_run FROM public.payroll_runs r
  WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.run_id;
  IF v_run IS DISTINCT FROM 'APPROVED' THEN
    RAISE EXCEPTION 'PAYROLL_PAYSLIP_UNAPPROVED: a payslip is issued only by its run''s approval'
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM 1 FROM public.payroll_employees e
  WHERE e.tenant_id = NEW.tenant_id AND e.id = v_employee FOR NO KEY UPDATE;
  IF v_structure IS NOT NULL AND (
       SELECT count(*) FROM public.payroll_payslips p
       WHERE p.tenant_id = NEW.tenant_id AND p.employee_id = v_employee AND p.period = v_period
         AND p.status = 'ISSUED' AND p.structure_id IS NOT NULL) > 1 THEN
    RAISE EXCEPTION 'PAYROLL_PAID_TWICE: a month''s pay from a structure is issued once a person (void the other payslip first)'
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_structure IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.payroll_payslip_lines l
       JOIN public.payroll_payslips p ON p.tenant_id = l.tenant_id AND p.id = l.payslip_id
       WHERE l.tenant_id = NEW.tenant_id AND l.source = 'ARREARS' AND l.arrears_period = v_period
         AND p.employee_id = v_employee AND p.status = 'ISSUED' AND p.id <> NEW.id) THEN
    RAISE EXCEPTION 'PAYROLL_ARREARS_PAID: a month whose arrears were issued is paid from a structure again only once that payslip is voided'
      USING ERRCODE = 'check_violation';
  END IF;
  FOR v_month IN
    SELECT DISTINCT l.arrears_period FROM public.payroll_payslip_lines l
    WHERE l.tenant_id = NEW.tenant_id AND l.payslip_id = NEW.id AND l.source = 'ARREARS'
    ORDER BY l.arrears_period
  LOOP
    IF (SELECT count(*) FROM public.payroll_payslip_lines l
        JOIN public.payroll_payslips p ON p.tenant_id = l.tenant_id AND p.id = l.payslip_id
        WHERE l.tenant_id = NEW.tenant_id AND l.source = 'ARREARS' AND l.arrears_period = v_month
          AND p.employee_id = v_employee AND p.status = 'ISSUED') > 1 THEN
      RAISE EXCEPTION 'PAYROLL_ARREARS_TWICE: a month''s arrears are issued once a person (void the other payslip first)'
        USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION payroll_payslips_issued_check() FROM PUBLIC;
