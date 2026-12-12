-- CreateEnum
CREATE TYPE "payroll_advance_kind" AS ENUM ('ADVANCE', 'LOAN');

-- CreateEnum
CREATE TYPE "payroll_advance_status" AS ENUM ('ACTIVE', 'SETTLED', 'VOID');

-- CreateEnum
CREATE TYPE "payroll_record_status" AS ENUM ('ACTIVE', 'VOID');

-- AlterTable
ALTER TABLE "payroll_payslip_lines" ADD COLUMN     "advance_id" UUID;

-- CreateTable
CREATE TABLE "payroll_advances" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "kind" "payroll_advance_kind" NOT NULL,
    "year" INTEGER NOT NULL,
    "number" INTEGER NOT NULL,
    "amount_paisa" INTEGER NOT NULL,
    "instalment_paisa" INTEGER NOT NULL,
    "first_period" DATE NOT NULL,
    "given_on" DATE NOT NULL,
    "opening" BOOLEAN NOT NULL DEFAULT false,
    "opening_recovered_paisa" INTEGER NOT NULL DEFAULT 0,
    "reason" TEXT NOT NULL,
    "status" "payroll_advance_status" NOT NULL DEFAULT 'ACTIVE',
    "settled_at" TIMESTAMPTZ(3),
    "voided_at" TIMESTAMPTZ(3),
    "voided_by_id" UUID,
    "void_reason" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payroll_advances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payroll_payouts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "payslip_id" UUID,
    "advance_id" UUID,
    "amount_paisa" INTEGER NOT NULL,
    "method" "payroll_payout_method" NOT NULL,
    "reference" TEXT,
    "paid_on" DATE NOT NULL,
    "account_masked" TEXT,
    "client_request_id" UUID NOT NULL,
    "batch_id" UUID,
    "recorded_by_id" UUID NOT NULL,
    "status" "payroll_record_status" NOT NULL DEFAULT 'ACTIVE',
    "voided_at" TIMESTAMPTZ(3),
    "voided_by_id" UUID,
    "void_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payroll_payouts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payroll_advance_repayments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "advance_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "amount_paisa" INTEGER NOT NULL,
    "method" "payroll_payout_method" NOT NULL,
    "reference" TEXT,
    "paid_on" DATE NOT NULL,
    "client_request_id" UUID NOT NULL,
    "recorded_by_id" UUID NOT NULL,
    "status" "payroll_record_status" NOT NULL DEFAULT 'ACTIVE',
    "voided_at" TIMESTAMPTZ(3),
    "voided_by_id" UUID,
    "void_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payroll_advance_repayments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "payroll_advances_tenant_id_employee_id_idx" ON "payroll_advances"("tenant_id", "employee_id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_advances_tenant_id_id_key" ON "payroll_advances"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_advances_tenant_id_year_number_key" ON "payroll_advances"("tenant_id", "year", "number");

-- CreateIndex
CREATE INDEX "payroll_payouts_tenant_id_payslip_id_idx" ON "payroll_payouts"("tenant_id", "payslip_id");

-- CreateIndex
CREATE INDEX "payroll_payouts_tenant_id_advance_id_idx" ON "payroll_payouts"("tenant_id", "advance_id");

-- CreateIndex
CREATE INDEX "payroll_payouts_tenant_id_employee_id_idx" ON "payroll_payouts"("tenant_id", "employee_id");

-- CreateIndex
CREATE INDEX "payroll_payouts_tenant_id_paid_on_idx" ON "payroll_payouts"("tenant_id", "paid_on");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_payouts_tenant_id_id_key" ON "payroll_payouts"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_payouts_tenant_id_client_request_id_key" ON "payroll_payouts"("tenant_id", "client_request_id");

-- CreateIndex
CREATE INDEX "payroll_advance_repayments_tenant_id_advance_id_idx" ON "payroll_advance_repayments"("tenant_id", "advance_id");

-- CreateIndex
CREATE INDEX "payroll_advance_repayments_tenant_id_employee_id_idx" ON "payroll_advance_repayments"("tenant_id", "employee_id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_advance_repayments_tenant_id_id_key" ON "payroll_advance_repayments"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_advance_repayments_tenant_id_client_request_id_key" ON "payroll_advance_repayments"("tenant_id", "client_request_id");

-- CreateIndex
CREATE INDEX "payroll_payslip_lines_tenant_id_advance_id_idx" ON "payroll_payslip_lines"("tenant_id", "advance_id");

-- AddForeignKey
ALTER TABLE "payroll_payslip_lines" ADD CONSTRAINT "payroll_payslip_lines_tenant_id_advance_id_fkey" FOREIGN KEY ("tenant_id", "advance_id") REFERENCES "payroll_advances"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_advances" ADD CONSTRAINT "payroll_advances_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_advances" ADD CONSTRAINT "payroll_advances_tenant_id_employee_id_fkey" FOREIGN KEY ("tenant_id", "employee_id") REFERENCES "payroll_employees"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_payouts" ADD CONSTRAINT "payroll_payouts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_payouts" ADD CONSTRAINT "payroll_payouts_tenant_id_employee_id_fkey" FOREIGN KEY ("tenant_id", "employee_id") REFERENCES "payroll_employees"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_payouts" ADD CONSTRAINT "payroll_payouts_tenant_id_payslip_id_fkey" FOREIGN KEY ("tenant_id", "payslip_id") REFERENCES "payroll_payslips"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_payouts" ADD CONSTRAINT "payroll_payouts_tenant_id_advance_id_fkey" FOREIGN KEY ("tenant_id", "advance_id") REFERENCES "payroll_advances"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_advance_repayments" ADD CONSTRAINT "payroll_advance_repayments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_advance_repayments" ADD CONSTRAINT "payroll_advance_repayments_tenant_id_advance_id_fkey" FOREIGN KEY ("tenant_id", "advance_id") REFERENCES "payroll_advances"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_advance_repayments" ADD CONSTRAINT "payroll_advance_repayments_tenant_id_employee_id_fkey" FOREIGN KEY ("tenant_id", "employee_id") REFERENCES "payroll_employees"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───────────────────────────── Build program item 4b (docs/payroll.md, Tier C) ─────────────────────────────
-- Payouts (recorded only: nothing is sent anywhere), advances and interest-free loans with their
-- recovery on payslips and cash repayments. Forced RLS with the wrapped policy on the three new
-- tables; void only, never delete; the rules below hold for every role. No backfill.

-- A bKash or Nagad TrxID belongs to one live payout of its method (free again after a void).
CREATE UNIQUE INDEX "payroll_payouts_trxid" ON "payroll_payouts"("tenant_id", "method", "reference") WHERE ((status = 'ACTIVE'::payroll_record_status) AND (method = ANY (ARRAY['BKASH'::payroll_payout_method, 'NAGAD'::payroll_payout_method])));

ALTER TABLE payroll_advances ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_advances FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payroll_advances
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
ALTER TABLE payroll_payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_payouts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payroll_payouts
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
ALTER TABLE payroll_advance_repayments ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_advance_repayments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payroll_advance_repayments
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ── Grants: insert, read, and the status and void columns only ──
GRANT SELECT, INSERT ON payroll_advances TO jantrik_app;
GRANT UPDATE (status, settled_at, voided_at, voided_by_id, void_reason, updated_at) ON payroll_advances TO jantrik_app;
GRANT SELECT, INSERT ON payroll_payouts TO jantrik_app;
GRANT UPDATE (status, voided_at, voided_by_id, void_reason, updated_at) ON payroll_payouts TO jantrik_app;
GRANT SELECT, INSERT ON payroll_advance_repayments TO jantrik_app;
GRANT UPDATE (status, voided_at, voided_by_id, void_reason, updated_at) ON payroll_advance_repayments TO jantrik_app;

-- ── CHECKs ──
ALTER TABLE payroll_advances
  ADD CONSTRAINT payroll_advances_amount CHECK (amount_paisa BETWEEN 1 AND 1000000000),
  ADD CONSTRAINT payroll_advances_instalment CHECK (
    instalment_paisa BETWEEN 1 AND amount_paisa AND (kind = 'LOAN' OR instalment_paisa = amount_paisa)),
  ADD CONSTRAINT payroll_advances_first_period CHECK (extract(day FROM first_period) = 1),
  ADD CONSTRAINT payroll_advances_opening CHECK (
    opening_recovered_paisa BETWEEN 0 AND amount_paisa - 1 AND (opening OR opening_recovered_paisa = 0)),
  ADD CONSTRAINT payroll_advances_number CHECK (number >= 1 AND year BETWEEN 2000 AND 2200),
  ADD CONSTRAINT payroll_advances_reason CHECK (length(btrim(reason)) BETWEEN 1 AND 300),
  ADD CONSTRAINT payroll_advances_settled CHECK ((status = 'SETTLED') = (settled_at IS NOT NULL)),
  ADD CONSTRAINT payroll_advances_void CHECK (
    (status = 'VOID') = (voided_at IS NOT NULL AND voided_by_id IS NOT NULL AND void_reason IS NOT NULL)),
  ADD CONSTRAINT payroll_advances_void_reason CHECK (void_reason IS NULL OR length(btrim(void_reason)) BETWEEN 1 AND 300);

ALTER TABLE payroll_payouts
  ADD CONSTRAINT payroll_payouts_target CHECK ((payslip_id IS NULL) <> (advance_id IS NULL)),
  ADD CONSTRAINT payroll_payouts_amount CHECK (amount_paisa BETWEEN 1 AND 1000000000),
  ADD CONSTRAINT payroll_payouts_reference CHECK (
    (reference IS NULL OR reference ~ '^[A-Z0-9][A-Z0-9/-]{3,39}$')
    AND (method = 'CASH' OR reference IS NOT NULL)),
  ADD CONSTRAINT payroll_payouts_masked CHECK (account_masked IS NULL OR length(account_masked) BETWEEN 1 AND 4),
  ADD CONSTRAINT payroll_payouts_void CHECK (
    (status = 'VOID') = (voided_at IS NOT NULL AND voided_by_id IS NOT NULL AND void_reason IS NOT NULL)),
  ADD CONSTRAINT payroll_payouts_void_reason CHECK (void_reason IS NULL OR length(btrim(void_reason)) BETWEEN 1 AND 300);

ALTER TABLE payroll_advance_repayments
  ADD CONSTRAINT payroll_advance_repayments_amount CHECK (amount_paisa BETWEEN 1 AND 1000000000),
  ADD CONSTRAINT payroll_advance_repayments_method CHECK (method IN ('CASH', 'BANK', 'BKASH', 'NAGAD')),
  ADD CONSTRAINT payroll_advance_repayments_reference CHECK (
    (reference IS NULL OR reference ~ '^[A-Z0-9][A-Z0-9/-]{3,39}$')
    AND (method NOT IN ('BKASH', 'NAGAD') OR reference IS NOT NULL)),
  ADD CONSTRAINT payroll_advance_repayments_void CHECK (
    (status = 'VOID') = (voided_at IS NOT NULL AND voided_by_id IS NOT NULL AND void_reason IS NOT NULL)),
  ADD CONSTRAINT payroll_advance_repayments_void_reason CHECK (void_reason IS NULL OR length(btrim(void_reason)) BETWEEN 1 AND 300);

ALTER TABLE payroll_payslip_lines
  ADD CONSTRAINT payroll_payslip_lines_advance CHECK ((source = 'ADVANCE_RECOVERY') = (advance_id IS NOT NULL));

-- ── An advance's recovered total (opening + recovery lines of issued payslips + live
-- repayments) never passes its amount; SETTLED exactly when it is reached; a void one has
-- nothing recovered in Jantrik and no live payout; its payouts never pass its amount (none for an
-- opening one). The advance's row is locked first (FOR NO KEY UPDATE: the writers' foreign keys
-- hold FOR KEY SHARE, which it does not wait for), so concurrent writers queue, never deadlock. ──
CREATE FUNCTION payroll_advance_check(p_tenant uuid, p_advance uuid) RETURNS void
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
  ELSIF (v_a.status = 'SETTLED') IS DISTINCT FROM (v_recovered = v_a.amount_paisa) THEN
    RAISE EXCEPTION 'PAYROLL_ADVANCE_STATUS: an advance is settled exactly when it is recovered'
      USING ERRCODE = 'check_violation';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION payroll_advance_check(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION payroll_advance_check(uuid, uuid) TO jantrik_app;

-- ── Advances: own pay; a number from the ADVANCE counter in the same transaction; status moves
-- ACTIVE ↔ SETTLED or ACTIVE → VOID, and a void is final ──
CREATE FUNCTION payroll_advances_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid;
  v_next integer;
  v_xact xid8;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT e.user_id INTO v_user FROM public.payroll_employees e
    WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.employee_id;
    PERFORM public.payroll_own_pay_check(v_user);
    IF NEW.status IS DISTINCT FROM 'ACTIVE' THEN
      RAISE EXCEPTION 'PAYROLL_ADVANCE_STATUS: an advance starts ACTIVE' USING ERRCODE = 'check_violation';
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
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION payroll_advances_guard() FROM PUBLIC;
CREATE TRIGGER payroll_advances_guard
  BEFORE INSERT OR UPDATE ON payroll_advances
  FOR EACH ROW EXECUTE FUNCTION payroll_advances_guard();

CREATE FUNCTION payroll_advances_checked() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  PERFORM public.payroll_advance_check(NEW.tenant_id, NEW.id);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION payroll_advances_checked() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER payroll_advances_checked
  AFTER INSERT OR UPDATE ON payroll_advances
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION payroll_advances_checked();

-- A payslip issued or voided changes what its advances have recovered.
CREATE FUNCTION payroll_payslips_recovery_checked() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_advance uuid;
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    FOR v_advance IN
      SELECT DISTINCT l.advance_id FROM public.payroll_payslip_lines l
      WHERE l.tenant_id = NEW.tenant_id AND l.payslip_id = NEW.id AND l.advance_id IS NOT NULL
      ORDER BY l.advance_id
    LOOP
      PERFORM public.payroll_advance_check(NEW.tenant_id, v_advance);
    END LOOP;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION payroll_payslips_recovery_checked() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER payroll_payslips_recovery_checked
  AFTER UPDATE ON payroll_payslips
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION payroll_payslips_recovery_checked();

-- ── Payouts: to an issued payslip or a payable advance of the same employee; never to oneself
-- (PY-5); a payout changes only by its void, once ──
CREATE FUNCTION payroll_payouts_guard() RETURNS trigger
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
REVOKE ALL ON FUNCTION payroll_payouts_guard() FROM PUBLIC;
CREATE TRIGGER payroll_payouts_guard
  BEFORE INSERT OR UPDATE ON payroll_payouts
  FOR EACH ROW EXECUTE FUNCTION payroll_payouts_guard();

-- At commit: a payslip's live payouts never pass its net (its row locked FOR NO KEY UPDATE first, so two payouts
-- at once queue and the second sees the first), and only an issued payslip has live payouts.
CREATE FUNCTION payroll_payouts_checked() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_status public.payroll_payslip_status;
  v_net integer;
  v_paid bigint;
BEGIN
  IF NEW.payslip_id IS NULL THEN
    PERFORM public.payroll_advance_check(NEW.tenant_id, NEW.advance_id);
    RETURN NULL;
  END IF;
  SELECT p.status, p.net_paisa INTO v_status, v_net FROM public.payroll_payslips p
  WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.payslip_id FOR NO KEY UPDATE;
  SELECT coalesce(sum(o.amount_paisa), 0) INTO v_paid FROM public.payroll_payouts o
  WHERE o.tenant_id = NEW.tenant_id AND o.payslip_id = NEW.payslip_id AND o.status = 'ACTIVE';
  IF v_paid > 0 AND v_status IS DISTINCT FROM 'ISSUED' THEN
    RAISE EXCEPTION 'PAYROLL_PAYSLIP_NOT_ISSUED: only an issued payslip is paid'
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_paid > v_net THEN
    RAISE EXCEPTION 'PAYROLL_OVERPAID: a payslip is paid at most its net'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION payroll_payouts_checked() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER payroll_payouts_checked
  AFTER INSERT OR UPDATE ON payroll_payouts
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION payroll_payouts_checked();

-- ── Repayments: on a live, unsettled advance of the same employee; never by the employee
-- themselves (PY-5); void only, once ──
CREATE FUNCTION payroll_advance_repayments_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_employee uuid;
  v_status public.payroll_advance_status;
  v_user uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IS DISTINCT FROM 'ACTIVE' OR NEW.status IS DISTINCT FROM 'VOID' THEN
      RAISE EXCEPTION 'PAYROLL_REPAYMENT_FINAL: a repayment changes only by its void, once'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  SELECT a.employee_id, a.status INTO v_employee, v_status FROM public.payroll_advances a
  WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.advance_id;
  IF NEW.status IS DISTINCT FROM 'ACTIVE' OR v_status IS DISTINCT FROM 'ACTIVE'
     OR v_employee IS DISTINCT FROM NEW.employee_id THEN
    RAISE EXCEPTION 'PAYROLL_ADVANCE_NOT_PAYABLE: a repayment is on a live, unsettled advance of its employee'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT e.user_id INTO v_user FROM public.payroll_employees e
  WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.employee_id;
  PERFORM public.payroll_own_pay_check(v_user);
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION payroll_advance_repayments_guard() FROM PUBLIC;
CREATE TRIGGER payroll_advance_repayments_guard
  BEFORE INSERT OR UPDATE ON payroll_advance_repayments
  FOR EACH ROW EXECUTE FUNCTION payroll_advance_repayments_guard();

CREATE FUNCTION payroll_advance_repayments_checked() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  PERFORM public.payroll_advance_check(NEW.tenant_id, NEW.advance_id);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION payroll_advance_repayments_checked() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER payroll_advance_repayments_checked
  AFTER INSERT OR UPDATE ON payroll_advance_repayments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION payroll_advance_repayments_checked();

-- ── 4a's payslip guard, with one rule more: a payslip with a live payout is not voided
-- (PAYROLL_PAYSLIP_PAID) ──
CREATE OR REPLACE FUNCTION payroll_payslips_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_row public.payroll_payslips%ROWTYPE;
  v_run public.payroll_run_status;
  v_period date;
  v_next integer;
  v_xact xid8;
  c_void text[] := ARRAY['status', 'voided_at', 'voided_by_id', 'void_reason', 'updated_at'];
BEGIN
  IF TG_OP = 'DELETE' THEN v_row := OLD; ELSE v_row := NEW; END IF;
  -- The run's row FOR SHARE: an approval (which locks it first) and this write never cross.
  SELECT r.status, r.period INTO v_run, v_period FROM public.payroll_runs r
  WHERE r.tenant_id = v_row.tenant_id AND r.id = v_row.run_id FOR SHARE;
  IF TG_OP = 'INSERT' THEN
    IF v_run IS DISTINCT FROM 'DRAFT' OR NEW.status NOT IN ('DRAFT', 'EXCLUDED') THEN
      RAISE EXCEPTION 'PAYROLL_PAYSLIP_FROZEN: payslips are written only in a draft run'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.period IS DISTINCT FROM v_period THEN
      RAISE EXCEPTION 'PAYROLL_PAYSLIP_PERIOD: a payslip is for its run''s month'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status NOT IN ('DRAFT', 'EXCLUDED') OR v_run IS DISTINCT FROM 'DRAFT' THEN
      RAISE EXCEPTION 'PAYROLL_PAYSLIP_FROZEN: only a draft run''s payslips are removed'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status IN ('DRAFT', 'EXCLUDED') THEN
    IF v_run IS DISTINCT FROM 'DRAFT' OR NEW.status = 'VOID'
       OR (OLD.status = 'EXCLUDED' AND NEW.status = 'ISSUED') THEN
      RAISE EXCEPTION 'PAYROLL_PAYSLIP_FROZEN: a draft payslip changes only while its run is a draft'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'ISSUED' THEN
      SELECT c.next_value, c.issued_xact INTO v_next, v_xact FROM public.payroll_number_counters c
      WHERE c.tenant_id = NEW.tenant_id AND c.series = 'PAYSLIP' AND c.year = NEW.year;
      IF v_next IS NULL OR v_xact IS DISTINCT FROM pg_catalog.pg_current_xact_id()
         OR NEW.number IS NULL OR NEW.number >= v_next THEN
        RAISE EXCEPTION 'PAYROLL_NUMBER_NOT_FROM_COUNTER: a payslip''s number is issued by its counter in the same transaction'
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'ISSUED' AND NEW.status = 'VOID'
     AND (pg_catalog.to_jsonb(NEW) - c_void) = (pg_catalog.to_jsonb(OLD) - c_void) THEN
    IF EXISTS (SELECT 1 FROM public.payroll_payouts o
               WHERE o.tenant_id = NEW.tenant_id AND o.payslip_id = NEW.id AND o.status = 'ACTIVE') THEN
      RAISE EXCEPTION 'PAYROLL_PAYSLIP_PAID: a paid payslip is voided only after its payouts'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'PAYROLL_PAYSLIP_FROZEN: an issued payslip changes only by its void, once'
    USING ERRCODE = 'check_violation';
END
$$;

-- ── 4a's lines guard, with one rule more: a recovery line is of the payslip's employee's live
-- advance ──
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
BEGIN
  IF TG_OP = 'DELETE' THEN v_row := OLD; ELSE v_row := NEW; END IF;
  SELECT p.status, r.status, e.user_id, e.id INTO v_status, v_run, v_user, v_employee
  FROM public.payroll_payslips p
  JOIN public.payroll_runs r ON r.tenant_id = p.tenant_id AND r.id = p.run_id
  JOIN public.payroll_employees e ON e.tenant_id = p.tenant_id AND e.id = p.employee_id
  WHERE p.tenant_id = v_row.tenant_id AND p.id = v_row.payslip_id
  FOR SHARE OF p;
  IF v_status NOT IN ('DRAFT', 'EXCLUDED') OR v_run IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'PAYROLL_PAYSLIP_FROZEN: an issued payslip''s lines never change'
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_row.source = 'MANUAL' AND (TG_OP = 'INSERT' OR v_row.kind = 'DEDUCTION') THEN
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

-- ── 4a's counter check, now for advances too (ADV-YYYY-NNNN) ──
CREATE OR REPLACE FUNCTION payroll_number_counters_used() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_last integer;
  v_count bigint;
  v_max integer;
BEGIN
  SELECT c.next_value - 1 INTO v_last FROM public.payroll_number_counters c WHERE c.id = NEW.id;
  IF NEW.series = 'PAYSLIP' THEN
    SELECT count(*), max(p.number) INTO v_count, v_max FROM public.payroll_payslips p
    WHERE p.tenant_id = NEW.tenant_id AND p.year = NEW.year AND p.number IS NOT NULL;
  ELSE
    SELECT count(*), max(a.number) INTO v_count, v_max FROM public.payroll_advances a
    WHERE a.tenant_id = NEW.tenant_id AND a.year = NEW.year;
  END IF;
  IF v_count IS DISTINCT FROM v_last::bigint OR coalesce(v_max, 0) IS DISTINCT FROM v_last THEN
    RAISE EXCEPTION 'PAYROLL_COUNTER_GAP: the % counter of % issued % numbers, % are used', NEW.series, NEW.year, v_last, v_count
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
