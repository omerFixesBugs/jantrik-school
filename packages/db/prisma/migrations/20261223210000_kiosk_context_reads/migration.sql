-- ──── Kiosk logins, 9c, review round 2 of #185 (Tier C; hand-written): the context read once ────
-- docs/database.md → The request context; docs/plans/phase2.md → P2-9.18.
--
-- 20261223120000_kiosk_context_kind made each check below ask the signed context two questions
-- (who is the person? is it a job's?), each a full check of its signature (about 55 µs). Per row,
-- 5,000 broadcast targets took about 300 ms longer than before 9c. Now each check reads the person
-- as it did before 9c, and asks whether the context is a job's only when it has no person: a
-- person's context never is one (app_verified_context() refuses any other shape). So a person's
-- request checks the context once a row, as before 9c; a job's or a kiosk login's twice. Each
-- check is exactly as strict as in 20261223120000 ("no person" passes as a job only).
-- payment_intents_resolution_guard still reads it only in its one branch that checks.
--
-- kiosk_credentials_guard reads the same way (the job and the login only without a person) and
-- (nit 2) a person revokes a login only as an active OWNER or ADMIN of its institute, as making
-- one needs (every route that revokes is OWNER/ADMIN only already).
--
-- CREATE OR REPLACE throughout: owners (jantrik_owner) and grants kept; each statement can run
-- again (Prisma does not run a migration in one transaction).

-- student_imports (P1-J8k): an import is created by the signed person; a job is not checked.
CREATE OR REPLACE FUNCTION app_student_import_creator() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    v_user uuid := (SELECT public.app_current_user_id());
    v_job boolean := false;
  BEGIN
    IF v_user IS NULL THEN
      v_job := (SELECT public.app_current_is_job());
    END IF;
    IF NOT v_job
       AND (v_user IS NULL OR NEW.created_by_id IS DISTINCT FROM v_user) THEN
      RAISE EXCEPTION 'an import is created by the signed-in person only'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END
  $$;

-- sms_broadcasts (P6-b21): scheduled by the signed person; a job is not checked.
CREATE OR REPLACE FUNCTION app_sms_broadcast_scheduler() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    v_user uuid := (SELECT public.app_current_user_id());
    v_job boolean := false;
  BEGIN
    IF v_user IS NULL THEN
      v_job := (SELECT public.app_current_is_job());
    END IF;
    IF NOT v_job
       AND (v_user IS NULL OR NEW.scheduled_by_id IS DISTINCT FROM v_user)
       AND (NEW.status = 'SCHEDULED'
            OR (NEW.scheduled_by_id IS NOT NULL
                AND (TG_OP = 'INSERT' OR NEW.scheduled_by_id IS DISTINCT FROM OLD.scheduled_by_id))) THEN
      RAISE EXCEPTION 'a broadcast is scheduled by the signed-in person only'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END
  $$;

-- sms_broadcast_targets (P6-b21): a scheduled broadcast's targets change only by its scheduler; a job is not checked.
CREATE OR REPLACE FUNCTION app_sms_broadcast_target_scheduler() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    v_user uuid := (SELECT public.app_current_user_id());
    v_broadcast uuid;
    v_status public.broadcast_status;
    v_by uuid;
    v_job boolean := false;
  BEGIN
    IF v_user IS NULL THEN
      v_job := (SELECT public.app_current_is_job());
    END IF;
    IF v_job THEN
      IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
      RETURN NEW;
    END IF;
    IF TG_OP = 'DELETE' THEN v_broadcast := OLD.broadcast_id; ELSE v_broadcast := NEW.broadcast_id; END IF;
    SELECT b.status, b.scheduled_by_id INTO v_status, v_by
      FROM public.sms_broadcasts b
      WHERE b.id = v_broadcast
      FOR SHARE;
    IF v_status = 'SCHEDULED' AND (v_user IS NULL OR v_by IS DISTINCT FROM v_user) THEN
      RAISE EXCEPTION 'a broadcast is scheduled by the signed-in person only'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END
  $$;

-- payment_signal_reviews (P7b): a money item is decided by the signed person; a job is not checked.
CREATE OR REPLACE FUNCTION app_payment_signal_review_decider() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_user uuid := (SELECT public.app_current_user_id());
  v_job boolean := false;
BEGIN
  IF v_user IS NULL THEN
    v_job := (SELECT public.app_current_is_job());
  END IF;
  IF NOT v_job
     AND (v_user IS NULL OR NEW.resolved_by_id IS DISTINCT FROM v_user) THEN
    RAISE EXCEPTION 'a payment is decided by the signed-in person only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;

-- payment_intents (P7b): a decision out of review names the signed person; a job is not checked.
CREATE OR REPLACE FUNCTION payment_intents_resolution_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_user uuid;
  v_job boolean := false;
BEGIN
  IF OLD.status = 'NEEDS_REVIEW' AND NEW.status IS DISTINCT FROM 'NEEDS_REVIEW' THEN
    IF NEW.resolved_at IS NULL OR NEW.resolved_by_id IS NULL THEN
      RAISE EXCEPTION 'only a person''s decision moves a payment intent out of review'
        USING ERRCODE = 'check_violation';
    END IF;
    -- The decider is the signed person (review round 1, hardening a; as P1-J8k and P6-b21): a
    -- request cannot write someone else's decision. A job's context is not checked; a kiosk
    -- login's has no person and is refused (9c, review of #185).
    v_user := (SELECT public.app_current_user_id());
    IF v_user IS NULL THEN
      v_job := (SELECT public.app_current_is_job());
    END IF;
    IF NOT v_job
       AND (v_user IS NULL OR NEW.resolved_by_id IS DISTINCT FROM v_user) THEN
      RAISE EXCEPTION 'a payment is decided by the signed-in person only'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status = 'PAID' AND NEW.fee_payment_id IS NULL THEN
      RAISE EXCEPTION 'an intent applied from review holds its new payment'
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.refunded_outside_paisa IS NOT NULL
       AND (NEW.refunded_outside_paisa IS NULL
            OR NEW.refunded_outside_paisa < OLD.refunded_outside_paisa
            OR (OLD.refund_reference IS NOT NULL AND NEW.refund_reference IS NULL)) THEN
      RAISE EXCEPTION 'money refunded outside the app stays refunded, with its reference (P7b-N)'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = 'NEEDS_REVIEW' AND OLD.status IS DISTINCT FROM 'NEEDS_REVIEW' THEN
    IF OLD.status = 'PAID' AND NEW.fee_payment_id IS NOT NULL THEN
      RAISE EXCEPTION 'an intent back in review holds no payment: void it first'
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.resolved_by_id := NULL;
    NEW.resolved_at := NULL;
    NEW.resolution_note := NULL;
    NEW.applied_paisa := NULL;
    -- Kept: what was given back outside the app (an applied intent's refunded part).
    NEW.refunded_outside_paisa := OLD.refunded_outside_paisa;
    NEW.refund_reference := OLD.refund_reference;
    RETURN NEW;
  END IF;
  IF ROW(NEW.resolved_by_id, NEW.resolved_at, NEW.resolution_note, NEW.applied_paisa,
         NEW.refunded_outside_paisa, NEW.refund_reference)
     IS DISTINCT FROM
     ROW(OLD.resolved_by_id, OLD.resolved_at, OLD.resolution_note, OLD.applied_paisa,
         OLD.refunded_outside_paisa, OLD.refund_reference) THEN
    RAISE EXCEPTION 'a payment intent''s decision is written only as it leaves review'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

-- payroll's own pay (PY-4, every payroll guard calls it): nobody changes their own pay; a job is not checked.
CREATE OR REPLACE FUNCTION payroll_own_pay_check(p_user uuid) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_me uuid := (SELECT public.app_current_user_id());
  v_job boolean := false;
BEGIN
  IF v_me IS NULL THEN
    v_job := (SELECT public.app_current_is_job());
  END IF;
  IF NOT v_job AND (v_me IS NULL OR (p_user = v_me AND NOT EXISTS (
       SELECT 1 FROM public.memberships m
       WHERE m.tenant_id = (SELECT public.app_current_tenant_id()) AND m.user_id = v_me
         AND m.role = 'OWNER' AND m.status = 'ACTIVE'))) THEN
    RAISE EXCEPTION 'OWN_PAY: nobody changes their own pay' USING ERRCODE = 'check_violation';
  END IF;
END
$$;

-- payroll_runs: a run is approved by the person approving it; a job is not checked.
CREATE OR REPLACE FUNCTION payroll_runs_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_me uuid := (SELECT public.app_current_user_id());
  v_job boolean := false;
BEGIN
  IF OLD.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'PAYROLL_RUN_FINAL: an approved or cancelled run never changes'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'APPROVED' THEN
    IF v_me IS NULL THEN
      v_job := (SELECT public.app_current_is_job());
    END IF;
    IF NOT v_job AND (v_me IS NULL OR NEW.approved_by_id IS DISTINCT FROM v_me) THEN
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

-- payroll_settings: only the owner lets admins approve; a job is not checked.
CREATE OR REPLACE FUNCTION payroll_settings_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_me uuid := (SELECT public.app_current_user_id());
  v_turns boolean;
  v_job boolean := false;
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
  IF v_turns AND v_me IS NULL THEN
    v_job := (SELECT public.app_current_is_job());
  END IF;
  IF v_turns AND NOT v_job AND (v_me IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.memberships m
       WHERE m.tenant_id = NEW.tenant_id AND m.user_id = v_me
         AND m.role = 'OWNER' AND m.status = 'ACTIVE')) THEN
    RAISE EXCEPTION 'PAYROLL_OWNER_ONLY: only the owner lets admins approve pay runs'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;


-- ───────────── kiosk_credentials: the guard's reads; the revoker's role (nit 2) ─────────────
CREATE OR REPLACE FUNCTION kiosk_credentials_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_me uuid := (SELECT public.app_current_user_id());
  v_job boolean := false;
  v_login uuid;
BEGIN
  IF v_me IS NULL THEN
    v_job := (SELECT public.app_current_is_job());
    v_login := (SELECT public.app_current_kiosk_credential_id());
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF v_me IS NULL OR NEW.created_by_id IS DISTINCT FROM v_me OR NOT EXISTS (
         SELECT 1 FROM public.memberships m
         WHERE m.tenant_id = NEW.tenant_id AND m.user_id = v_me AND m.status = 'ACTIVE'
           AND m.role IN ('OWNER', 'ADMIN')) THEN
      RAISE EXCEPTION 'KIOSK_LOGIN_MAKER: a tablet is paired by an active owner or admin, in their own request, as themself'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.revoked_at IS NOT NULL OR NEW.revoked_by_id IS NOT NULL
       OR NEW.last_used_at IS NOT NULL OR NEW.last_ip IS NOT NULL THEN
      RAISE EXCEPTION 'KIOSK_LOGIN_FRESH: a login starts active and unused'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.revoked_at IS NOT NULL THEN
    IF NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
       OR NEW.revoked_by_id IS DISTINCT FROM OLD.revoked_by_id THEN
      RAISE EXCEPTION 'KIOSK_LOGIN_STAYS_REVOKED: a revoked login stays revoked, as it was'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.revoked_at IS NOT NULL OR NEW.revoked_by_id IS NOT NULL THEN
    IF NOT ((v_me IS NOT NULL AND NEW.revoked_by_id IS NOT DISTINCT FROM v_me AND EXISTS (
               SELECT 1 FROM public.memberships m
               WHERE m.tenant_id = OLD.tenant_id AND m.user_id = v_me AND m.status = 'ACTIVE'
                 AND m.role IN ('OWNER', 'ADMIN')))
            OR (NEW.revoked_by_id IS NULL AND (v_job OR v_login IS NOT DISTINCT FROM OLD.id))) THEN
      RAISE EXCEPTION 'KIOSK_LOGIN_REVOKER: a login is revoked by an active owner or admin as themself, by a job or by itself (naming no one)'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF (NEW.last_used_at IS DISTINCT FROM OLD.last_used_at OR NEW.last_ip IS DISTINCT FROM OLD.last_ip)
     AND NOT (v_job OR v_login IS NOT DISTINCT FROM OLD.id) THEN
    RAISE EXCEPTION 'KIOSK_LOGIN_USE: a use is recorded by the login itself or a job'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
