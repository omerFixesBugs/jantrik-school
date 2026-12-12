-- ───────────────────────────── Build program item 4b after review round 2 of #82 (docs/payroll.md, Tier C) ─────────────────────────────
-- An opening balance is a person's: never written without one (a job or the seed; before this a
-- context without a person passed as with own pay). And it waits for an approval in flight: the
-- guard takes the institute's approvals' lock in shared mode (the approval takes it exclusive,
-- payroll-runs.service.ts) before it reads whether a monthly run is approved, so an admin's
-- opening balance never slips in beside the first approval. Everything else in the guard is as in
-- 20261207100320.

-- ── 4b's advances guard (20261207100320), with the opening balance a person's and queued with
-- approvals ──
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
    IF NEW.opening THEN
      IF v_me IS NULL THEN
        RAISE EXCEPTION 'PAYROLL_OPENING_WHO: an opening balance is recorded by a person (the owner, or an admin before the first approved monthly run)'
          USING ERRCODE = 'check_violation';
      END IF;
      -- Queued with approvals (they take this lock exclusive): an approval in flight commits
      -- first, and the read below sees it.
      PERFORM pg_catalog.pg_advisory_xact_lock_shared(
        pg_catalog.hashtextextended('payroll-approve:' || NEW.tenant_id::text, 0));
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
