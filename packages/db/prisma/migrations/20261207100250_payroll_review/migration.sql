-- ───────────────────────────── Build program item 4a, review round 1 of #81 (docs/payroll.md, Tier C) ─────────────────────────────
-- A month's pay and a month's arrears issued once a person; only the owner lets admins approve;
-- who approves; an issued payslip only in an approved run; own pay on leaving a payslip out; a
-- line's amount moved in place by the cap; a leaver's draft payslip removed with its lines. No
-- new table or column, no backfill. (4a's counter check knows only PAYSLIP numbers; 4b's
-- 20261207100300 redefines it for ADVANCE numbers.)

-- ── Only the owner lets admins approve (PY-4) ──
-- Turning "admins approve" on or off is the owner's, by the signed request context's person
-- (P1-J8). A context without a person (a job, the seed) passes, as with own pay.
CREATE FUNCTION payroll_settings_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_me uuid := (SELECT public.app_current_user_id());
  v_turns boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- An upsert's insert half also runs when the row exists: it turns the switch on only when
    -- it is not on already.
    v_turns := NEW.admins_approve AND NOT EXISTS (
      SELECT 1 FROM public.payroll_settings s
      WHERE s.tenant_id = NEW.tenant_id AND s.admins_approve);
  ELSE
    v_turns := NEW.admins_approve IS DISTINCT FROM OLD.admins_approve;
  END IF;
  IF v_turns AND v_me IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.memberships m
       WHERE m.tenant_id = NEW.tenant_id AND m.user_id = v_me
         AND m.role = 'OWNER' AND m.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'PAYROLL_OWNER_ONLY: only the owner lets admins approve pay runs'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION payroll_settings_guard() FROM PUBLIC;
CREATE TRIGGER payroll_settings_guard
  BEFORE INSERT OR UPDATE ON payroll_settings
  FOR EACH ROW EXECUTE FUNCTION payroll_settings_guard();

-- ── Runs: 4a's guard, with who approves (PY-4): an ACTIVE OWNER, or an ACTIVE ADMIN when the
-- owner lets admins approve; the person named, whoever writes it ──
CREATE OR REPLACE FUNCTION payroll_runs_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_me uuid := (SELECT public.app_current_user_id());
BEGIN
  IF OLD.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'PAYROLL_RUN_FINAL: an approved or cancelled run never changes'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'APPROVED' THEN
    IF v_me IS NOT NULL AND NEW.approved_by_id IS DISTINCT FROM v_me THEN
      RAISE EXCEPTION 'PAYROLL_APPROVER: a run is approved by the person approving it'
        USING ERRCODE = 'check_violation';
    END IF;
    -- PY-4: never a run that holds the approver's own payslip, unless an ACTIVE OWNER.
    IF EXISTS (SELECT 1 FROM public.payroll_payslips p
               JOIN public.payroll_employees e ON e.tenant_id = p.tenant_id AND e.id = p.employee_id
               WHERE p.tenant_id = NEW.tenant_id AND p.run_id = NEW.id AND p.status <> 'EXCLUDED'
                 AND e.user_id = NEW.approved_by_id)
       AND NOT EXISTS (SELECT 1 FROM public.memberships m
                       WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.approved_by_id
                         AND m.role = 'OWNER' AND m.status = 'ACTIVE') THEN
      RAISE EXCEPTION 'OWN_PAY: nobody approves a run that holds their own payslip'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
         SELECT 1 FROM public.memberships m
         WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.approved_by_id AND m.status = 'ACTIVE'
           AND (m.role = 'OWNER'
                OR (m.role = 'ADMIN' AND EXISTS (
                      SELECT 1 FROM public.payroll_settings s
                      WHERE s.tenant_id = NEW.tenant_id AND s.admins_approve))))
    THEN
      RAISE EXCEPTION 'PAYROLL_APPROVER: the owner approves a run (an admin when the owner allows it)'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- ── At commit: an approved run issues every payslip it holds; a cancelled run holds no issued
-- or void payslip ──
CREATE OR REPLACE FUNCTION payroll_runs_approved_check() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.status = 'APPROVED' AND (
       EXISTS (SELECT 1 FROM public.payroll_payslips p
               WHERE p.tenant_id = NEW.tenant_id AND p.run_id = NEW.id AND p.status = 'DRAFT')
       OR NOT EXISTS (SELECT 1 FROM public.payroll_payslips p
                      WHERE p.tenant_id = NEW.tenant_id AND p.run_id = NEW.id AND p.status = 'ISSUED')) THEN
    RAISE EXCEPTION 'PAYROLL_RUN_NOT_ISSUED: an approved run issues every payslip it holds'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'CANCELLED' AND EXISTS (
       SELECT 1 FROM public.payroll_payslips p
       WHERE p.tenant_id = NEW.tenant_id AND p.run_id = NEW.id AND p.status IN ('ISSUED', 'VOID')) THEN
    RAISE EXCEPTION 'PAYROLL_PAYSLIP_UNAPPROVED: a cancelled run never holds an issued payslip'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;

-- ── At commit, for each payslip issued: its run is approved; a month's pay from a structure is
-- issued once a person, and a month's arrears once a person (a void frees them). The person's row
-- is locked first, so two approvals at once queue and the second reads the first's payslips ──
CREATE FUNCTION payroll_payslips_issued_check() RETURNS trigger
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
CREATE CONSTRAINT TRIGGER payroll_payslips_issued_check
  AFTER UPDATE OF status ON payroll_payslips
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION payroll_payslips_issued_check();

-- ── Own pay on leaving out (PY-5): a payslip left out for a person's reason, or brought back
-- from one, is never the writer's own (an ACTIVE OWNER may). The engine's own reasons
-- (NO_STRUCTURE, PAID_ALREADY, NOTHING_TO_PAY) move as the draft is computed ──
CREATE FUNCTION payroll_payslips_own_pay() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  c_engine text[] := ARRAY['NO_STRUCTURE', 'PAID_ALREADY', 'NOTHING_TO_PAY'];
  v_user uuid;
BEGIN
  IF (NEW.status IS DISTINCT FROM OLD.status OR NEW.exclude_reason IS DISTINCT FROM OLD.exclude_reason)
     AND ((OLD.exclude_reason IS NOT NULL AND NOT (OLD.exclude_reason = ANY (c_engine)))
          OR (NEW.exclude_reason IS NOT NULL AND NOT (NEW.exclude_reason = ANY (c_engine)))) THEN
    SELECT e.user_id INTO v_user FROM public.payroll_employees e
    WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.employee_id;
    PERFORM public.payroll_own_pay_check(v_user);
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION payroll_payslips_own_pay() FROM PUBLIC;
CREATE TRIGGER payroll_payslips_own_pay
  BEFORE UPDATE OF status, exclude_reason ON payroll_payslips
  FOR EACH ROW EXECUTE FUNCTION payroll_payslips_own_pay();

-- ── A line's amount moves in place when the cap moves (computing the draft again): nothing
-- else of a line changes, only on a draft payslip of a draft run; and at commit a line cut
-- below what was wanted sits on a payslip that pays nothing more (net 0), the only reason the
-- engine cuts one ──
GRANT UPDATE (amount_paisa, updated_at) ON payroll_payslip_lines TO jantrik_app;

CREATE FUNCTION payroll_payslip_lines_amount() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  c_moves text[] := ARRAY['amount_paisa', 'updated_at'];
  v_status public.payroll_payslip_status;
  v_run public.payroll_run_status;
BEGIN
  IF (pg_catalog.to_jsonb(NEW) - c_moves) IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - c_moves) THEN
    RAISE EXCEPTION 'PAYROLL_LINE_FIXED: only a line''s amount moves; write a new line'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT p.status, r.status INTO v_status, v_run
  FROM public.payroll_payslips p
  JOIN public.payroll_runs r ON r.tenant_id = p.tenant_id AND r.id = p.run_id
  WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.payslip_id
  FOR SHARE OF p;
  IF v_status NOT IN ('DRAFT', 'EXCLUDED') OR v_run IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'PAYROLL_PAYSLIP_FROZEN: an issued payslip''s lines never change'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION payroll_payslip_lines_amount() FROM PUBLIC;
CREATE TRIGGER payroll_payslip_lines_amount
  BEFORE UPDATE ON payroll_payslip_lines
  FOR EACH ROW EXECUTE FUNCTION payroll_payslip_lines_amount();

CREATE FUNCTION payroll_payslip_lines_cut() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_amount integer;
  v_wanted integer;
  v_net integer;
BEGIN
  SELECT l.amount_paisa, l.wanted_paisa, p.net_paisa INTO v_amount, v_wanted, v_net
  FROM public.payroll_payslip_lines l
  JOIN public.payroll_payslips p ON p.tenant_id = l.tenant_id AND p.id = l.payslip_id
  WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.id;
  IF FOUND AND v_amount < v_wanted AND v_net <> 0 THEN
    RAISE EXCEPTION 'PAYROLL_LINE_CUT: a line is cut below what was wanted only when nothing is left to pay'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION payroll_payslip_lines_cut() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER payroll_payslip_lines_cut
  AFTER UPDATE OF amount_paisa ON payroll_payslip_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION payroll_payslip_lines_cut();

-- ── Lines: 4a's guard, with one exemption: a draft payslip of a person not employed in its
-- month (joined after it, or left before it) goes with its manual lines, whoever computes the
-- draft (the person's dates are not theirs to change: payroll_employees_own_pay) ──
CREATE OR REPLACE FUNCTION payroll_payslip_lines_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_row public.payroll_payslip_lines%ROWTYPE;
  v_status public.payroll_payslip_status;
  v_run public.payroll_run_status;
  v_user uuid;
  v_gone boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN v_row := OLD; ELSE v_row := NEW; END IF;
  SELECT p.status, r.status, e.user_id,
         e.joined_on > ((p.period + interval '1 month')::date - 1)
           OR (e.left_on IS NOT NULL AND e.left_on < p.period)
  INTO v_status, v_run, v_user, v_gone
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
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;
