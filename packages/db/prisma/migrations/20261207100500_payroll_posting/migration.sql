-- ───────────────────────────── Build program item 4c (docs/accounts.md → Posting, Tier C) ─────────────────────────────
-- Which fund pays it: a person's paying fund, a payslip's fund (chosen on a draft, frozen once
-- issued), an advance's fund (the person's then); a restricted fund pays salaries only when its
-- `pays_salaries` is on; payroll's posting maps (an earning component's expense account, and the
-- payable, staff advances and deductions accounts). Payroll's money posts into the books through
-- 3b's machinery (accounts_postings, once per source key). No backfill: books started before 4c
-- create or pick 2002 and 4302 on the maps screen.

-- AlterTable
ALTER TABLE "account_funds" ADD COLUMN     "pays_salaries" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "accounts_posting_maps" ADD COLUMN     "payroll_component_id" UUID;

-- AlterTable
ALTER TABLE "payroll_advances" ADD COLUMN     "fund_id" UUID;

-- AlterTable
ALTER TABLE "payroll_employees" ADD COLUMN     "paying_fund_id" UUID;

-- AlterTable
ALTER TABLE "payroll_payslips" ADD COLUMN     "fund_chosen" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "fund_id" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "accounts_posting_maps_payroll_component" ON "accounts_posting_maps"("tenant_id", "payroll_component_id") WHERE (kind = 'PAYROLL_COMPONENT'::posting_map_kind);

-- CreateIndex
CREATE UNIQUE INDEX "accounts_posting_maps_payroll_account" ON "accounts_posting_maps"("tenant_id", "kind") WHERE (kind = ANY (ARRAY['PAYROLL_PAYABLE'::posting_map_kind, 'PAYROLL_ADVANCES'::posting_map_kind, 'PAYROLL_DEDUCTIONS'::posting_map_kind]));

-- CreateIndex
CREATE INDEX "payroll_advances_tenant_id_fund_id_idx" ON "payroll_advances"("tenant_id", "fund_id");

-- CreateIndex
CREATE INDEX "payroll_employees_tenant_id_paying_fund_id_idx" ON "payroll_employees"("tenant_id", "paying_fund_id");

-- CreateIndex
CREATE INDEX "payroll_payslips_tenant_id_fund_id_idx" ON "payroll_payslips"("tenant_id", "fund_id");

-- AddForeignKey
ALTER TABLE "accounts_posting_maps" ADD CONSTRAINT "accounts_posting_maps_tenant_id_payroll_component_id_fkey" FOREIGN KEY ("tenant_id", "payroll_component_id") REFERENCES "payroll_components"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_employees" ADD CONSTRAINT "payroll_employees_tenant_id_paying_fund_id_fkey" FOREIGN KEY ("tenant_id", "paying_fund_id") REFERENCES "account_funds"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_payslips" ADD CONSTRAINT "payroll_payslips_tenant_id_fund_id_fkey" FOREIGN KEY ("tenant_id", "fund_id") REFERENCES "account_funds"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_advances" ADD CONSTRAINT "payroll_advances_tenant_id_fund_id_fkey" FOREIGN KEY ("tenant_id", "fund_id") REFERENCES "account_funds"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ── Grants (column level: the new columns only) ──
GRANT UPDATE (pays_salaries) ON account_funds TO jantrik_app;
GRANT UPDATE (paying_fund_id) ON payroll_employees TO jantrik_app;
GRANT UPDATE (fund_id, fund_chosen) ON payroll_payslips TO jantrik_app;

-- ── CHECKs ──
ALTER TABLE payroll_payslips
  ADD CONSTRAINT payroll_payslips_fund_chosen CHECK (NOT fund_chosen OR fund_id IS NOT NULL);

-- 3b's map shapes, with payroll's: a component's expense (the component, nothing else) and one
-- account each for the payable, staff advances and deductions.
ALTER TABLE accounts_posting_maps DROP CONSTRAINT accounts_posting_maps_shape;
ALTER TABLE accounts_posting_maps
  ADD CONSTRAINT accounts_posting_maps_shape CHECK (
    (kind = 'FEE_HEAD' AND fee_head_id IS NOT NULL AND donation_fund_id IS NULL AND method IS NULL
       AND fund_id IS NOT NULL AND payout_account_id IS NULL AND payroll_component_id IS NULL)
    OR (kind = 'FEE_FINES' AND fee_head_id IS NULL AND donation_fund_id IS NULL AND method IS NULL
       AND fund_id IS NOT NULL AND payout_account_id IS NULL AND payroll_component_id IS NULL)
    OR (kind = 'METHOD' AND fee_head_id IS NULL AND donation_fund_id IS NULL AND method IS NOT NULL
       AND fund_id IS NULL AND payout_account_id IS NULL AND payroll_component_id IS NULL)
    OR (kind = 'DONATION_FUND' AND fee_head_id IS NULL AND donation_fund_id IS NOT NULL
       AND method IS NULL AND fund_id IS NOT NULL AND payout_account_id IS NOT NULL
       AND payroll_component_id IS NULL)
    OR (kind = 'PAYROLL_COMPONENT' AND payroll_component_id IS NOT NULL AND fee_head_id IS NULL
       AND donation_fund_id IS NULL AND method IS NULL AND fund_id IS NULL
       AND payout_account_id IS NULL)
    OR (kind IN ('PAYROLL_PAYABLE', 'PAYROLL_ADVANCES', 'PAYROLL_DEDUCTIONS')
       AND payroll_component_id IS NULL AND fee_head_id IS NULL AND donation_fund_id IS NULL
       AND method IS NULL AND fund_id IS NULL AND payout_account_id IS NULL));

-- ── 3b's map guard, with the component fixed too ──
CREATE OR REPLACE FUNCTION accounts_posting_maps_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.fee_head_id IS DISTINCT FROM OLD.fee_head_id
     OR NEW.donation_fund_id IS DISTINCT FROM OLD.donation_fund_id
     OR NEW.method IS DISTINCT FROM OLD.method
     OR NEW.payroll_component_id IS DISTINCT FROM OLD.payroll_component_id
     OR (OLD.kind = 'DONATION_FUND' AND NEW.fund_id IS DISTINCT FROM OLD.fund_id) THEN
    RAISE EXCEPTION 'POSTING_MAP_FIXED: a map''s source, and a donation fund''s fund, never change'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION accounts_posting_maps_guard() FROM PUBLIC;

-- ── A fund chosen to pay salaries: open, and unrestricted or saying it pays salaries ──
-- (Checked when a person's fund is set or a payslip's is chosen; a fund restricted or closed
-- later holds the posting instead: RESTRICTED or MAPPING.)
CREATE FUNCTION payroll_fund_check(p_tenant uuid, p_fund uuid) RETURNS void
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
  IF v_restricted AND NOT v_pays THEN
    RAISE EXCEPTION 'PAYROLL_FUND_RESTRICTED: a restricted fund pays salaries only when it says so'
      USING ERRCODE = 'check_violation';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION payroll_fund_check(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION payroll_fund_check(uuid, uuid) TO jantrik_app;

CREATE FUNCTION payroll_employees_fund() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.paying_fund_id IS DISTINCT FROM OLD.paying_fund_id THEN
    PERFORM public.payroll_fund_check(NEW.tenant_id, NEW.paying_fund_id);
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION payroll_employees_fund() FROM PUBLIC;
CREATE TRIGGER payroll_employees_fund
  BEFORE INSERT OR UPDATE OF paying_fund_id ON payroll_employees
  FOR EACH ROW EXECUTE FUNCTION payroll_employees_fund();

CREATE FUNCTION payroll_payslips_fund() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.fund_chosen AND (TG_OP = 'INSERT' OR NEW.fund_id IS DISTINCT FROM OLD.fund_id
                          OR NOT OLD.fund_chosen) THEN
    PERFORM public.payroll_fund_check(NEW.tenant_id, NEW.fund_id);
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION payroll_payslips_fund() FROM PUBLIC;
CREATE TRIGGER payroll_payslips_fund
  BEFORE INSERT OR UPDATE OF fund_id, fund_chosen ON payroll_payslips
  FOR EACH ROW EXECUTE FUNCTION payroll_payslips_fund();
