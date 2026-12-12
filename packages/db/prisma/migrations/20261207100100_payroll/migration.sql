-- CreateEnum
CREATE TYPE "payroll_component_kind" AS ENUM ('EARNING', 'DEDUCTION', 'EMPLOYER');

-- CreateEnum
CREATE TYPE "payroll_calc" AS ENUM ('FIXED', 'PERCENT_OF_BASIC');

-- CreateEnum
CREATE TYPE "payroll_payout_method" AS ENUM ('CASH', 'BANK', 'BKASH', 'NAGAD', 'CHEQUE');

-- CreateEnum
CREATE TYPE "payroll_employee_status" AS ENUM ('ACTIVE', 'LEFT');

-- CreateEnum
CREATE TYPE "payroll_run_kind" AS ENUM ('MONTHLY', 'BONUS', 'SUPPLEMENTARY');

-- CreateEnum
CREATE TYPE "payroll_run_status" AS ENUM ('DRAFT', 'APPROVED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "payroll_payslip_status" AS ENUM ('DRAFT', 'EXCLUDED', 'ISSUED', 'VOID');

-- CreateEnum
CREATE TYPE "payroll_line_source" AS ENUM ('STRUCTURE', 'MANUAL', 'ARREARS', 'ADVANCE_RECOVERY');

-- CreateTable
CREATE TABLE "payroll_settings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admins_approve" BOOLEAN NOT NULL DEFAULT false,
    "rounding" TEXT NOT NULL DEFAULT 'TAKA',
    "payslip_note" TEXT,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payroll_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payroll_components" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name_bn" TEXT NOT NULL,
    "name_en" TEXT,
    "kind" "payroll_component_kind" NOT NULL,
    "calc" "payroll_calc" NOT NULL,
    "default_amount_paisa" INTEGER,
    "default_basis_points" INTEGER,
    "system_key" TEXT,
    "taxable" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payroll_components_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payroll_employees" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "employee_code" TEXT NOT NULL,
    "designation_bn" TEXT NOT NULL,
    "designation_en" TEXT,
    "joined_on" DATE NOT NULL,
    "left_on" DATE,
    "status" "payroll_employee_status" NOT NULL DEFAULT 'ACTIVE',
    "payout_method" "payroll_payout_method" NOT NULL DEFAULT 'CASH',
    "bank_name" TEXT,
    "bank_branch" TEXT,
    "bank_account_no" TEXT,
    "bank_routing_no" TEXT,
    "wallet_no" TEXT,
    "tin" TEXT,
    "account_changed_at" TIMESTAMPTZ(3),
    "account_changed_by_id" UUID,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payroll_employees_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payroll_structures" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "effective_from" DATE NOT NULL,
    "note" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_xact" xid8,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payroll_structures_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payroll_structure_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "structure_id" UUID NOT NULL,
    "component_id" UUID NOT NULL,
    "amount_paisa" INTEGER,
    "basis_points" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payroll_structure_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payroll_runs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" "payroll_run_kind" NOT NULL,
    "period" DATE NOT NULL,
    "title" TEXT,
    "status" "payroll_run_status" NOT NULL DEFAULT 'DRAFT',
    "created_by_id" UUID NOT NULL,
    "computed_at" TIMESTAMPTZ(3),
    "approved_by_id" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "cancelled_by_id" UUID,
    "cancelled_at" TIMESTAMPTZ(3),
    "cancel_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payroll_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payroll_payslips" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "period" DATE NOT NULL,
    "status" "payroll_payslip_status" NOT NULL DEFAULT 'DRAFT',
    "year" INTEGER,
    "number" INTEGER,
    "gross_paisa" INTEGER NOT NULL DEFAULT 0,
    "deductions_paisa" INTEGER NOT NULL DEFAULT 0,
    "employer_paisa" INTEGER NOT NULL DEFAULT 0,
    "net_paisa" INTEGER NOT NULL DEFAULT 0,
    "shortfall_paisa" INTEGER NOT NULL DEFAULT 0,
    "days_in_month" INTEGER NOT NULL,
    "days_paid" INTEGER NOT NULL,
    "structure_id" UUID,
    "employee_code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_bn" TEXT,
    "designation_bn" TEXT NOT NULL,
    "designation_en" TEXT,
    "payout_method" "payroll_payout_method" NOT NULL,
    "payout_masked" TEXT,
    "exclude_reason" TEXT,
    "issued_at" TIMESTAMPTZ(3),
    "voided_at" TIMESTAMPTZ(3),
    "voided_by_id" UUID,
    "void_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payroll_payslips_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payroll_payslip_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "payslip_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "kind" "payroll_component_kind" NOT NULL,
    "source" "payroll_line_source" NOT NULL,
    "component_id" UUID,
    "label_bn" TEXT NOT NULL,
    "label_en" TEXT,
    "amount_paisa" INTEGER NOT NULL,
    "wanted_paisa" INTEGER NOT NULL,
    "basis_points" INTEGER,
    "reason" TEXT,
    "arrears_period" DATE,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payroll_payslip_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payroll_number_counters" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "series" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "next_value" INTEGER NOT NULL,
    "issued_xact" xid8,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payroll_number_counters_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payroll_settings_tenant_id_id_key" ON "payroll_settings"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_settings_tenant_id_key" ON "payroll_settings"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_components_tenant_id_id_key" ON "payroll_components"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_components_tenant_id_name_bn_key" ON "payroll_components"("tenant_id", "name_bn");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_components_system_key" ON "payroll_components"("tenant_id", "system_key") WHERE (system_key IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "payroll_employees_tenant_id_id_key" ON "payroll_employees"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_employees_tenant_id_user_id_key" ON "payroll_employees"("tenant_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_employees_tenant_id_employee_code_key" ON "payroll_employees"("tenant_id", "employee_code");

-- CreateIndex
CREATE INDEX "payroll_structures_tenant_id_employee_id_effective_from_idx" ON "payroll_structures"("tenant_id", "employee_id", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_structures_tenant_id_id_key" ON "payroll_structures"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "payroll_structure_lines_tenant_id_component_id_idx" ON "payroll_structure_lines"("tenant_id", "component_id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_structure_lines_tenant_id_id_key" ON "payroll_structure_lines"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_structure_lines_tenant_id_structure_id_component_id_key" ON "payroll_structure_lines"("tenant_id", "structure_id", "component_id");

-- CreateIndex
CREATE INDEX "payroll_runs_tenant_id_period_idx" ON "payroll_runs"("tenant_id", "period");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_runs_tenant_id_id_key" ON "payroll_runs"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_runs_one_monthly" ON "payroll_runs"("tenant_id", "period") WHERE ((kind = 'MONTHLY'::payroll_run_kind) AND (status = ANY (ARRAY['DRAFT'::payroll_run_status, 'APPROVED'::payroll_run_status])));

-- CreateIndex
CREATE INDEX "payroll_payslips_tenant_id_employee_id_period_idx" ON "payroll_payslips"("tenant_id", "employee_id", "period");

-- CreateIndex
CREATE INDEX "payroll_payslips_tenant_id_structure_id_idx" ON "payroll_payslips"("tenant_id", "structure_id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_payslips_tenant_id_id_key" ON "payroll_payslips"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_payslips_tenant_id_run_id_employee_id_key" ON "payroll_payslips"("tenant_id", "run_id", "employee_id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_payslips_tenant_id_year_number_key" ON "payroll_payslips"("tenant_id", "year", "number");

-- CreateIndex
CREATE INDEX "payroll_payslip_lines_tenant_id_component_id_idx" ON "payroll_payslip_lines"("tenant_id", "component_id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_payslip_lines_tenant_id_id_key" ON "payroll_payslip_lines"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_payslip_lines_tenant_id_payslip_id_line_no_key" ON "payroll_payslip_lines"("tenant_id", "payslip_id", "line_no");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_number_counters_tenant_id_id_key" ON "payroll_number_counters"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_number_counters_tenant_id_series_year_key" ON "payroll_number_counters"("tenant_id", "series", "year");

-- AddForeignKey
ALTER TABLE "payroll_settings" ADD CONSTRAINT "payroll_settings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_components" ADD CONSTRAINT "payroll_components_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_employees" ADD CONSTRAINT "payroll_employees_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_employees" ADD CONSTRAINT "payroll_employees_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "staff_profiles"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_structures" ADD CONSTRAINT "payroll_structures_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_structures" ADD CONSTRAINT "payroll_structures_tenant_id_employee_id_fkey" FOREIGN KEY ("tenant_id", "employee_id") REFERENCES "payroll_employees"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_structure_lines" ADD CONSTRAINT "payroll_structure_lines_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_structure_lines" ADD CONSTRAINT "payroll_structure_lines_tenant_id_structure_id_fkey" FOREIGN KEY ("tenant_id", "structure_id") REFERENCES "payroll_structures"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_structure_lines" ADD CONSTRAINT "payroll_structure_lines_tenant_id_component_id_fkey" FOREIGN KEY ("tenant_id", "component_id") REFERENCES "payroll_components"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_payslips" ADD CONSTRAINT "payroll_payslips_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_payslips" ADD CONSTRAINT "payroll_payslips_tenant_id_run_id_fkey" FOREIGN KEY ("tenant_id", "run_id") REFERENCES "payroll_runs"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_payslips" ADD CONSTRAINT "payroll_payslips_tenant_id_employee_id_fkey" FOREIGN KEY ("tenant_id", "employee_id") REFERENCES "payroll_employees"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_payslips" ADD CONSTRAINT "payroll_payslips_tenant_id_structure_id_fkey" FOREIGN KEY ("tenant_id", "structure_id") REFERENCES "payroll_structures"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_payslip_lines" ADD CONSTRAINT "payroll_payslip_lines_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_payslip_lines" ADD CONSTRAINT "payroll_payslip_lines_tenant_id_payslip_id_fkey" FOREIGN KEY ("tenant_id", "payslip_id") REFERENCES "payroll_payslips"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_payslip_lines" ADD CONSTRAINT "payroll_payslip_lines_tenant_id_component_id_fkey" FOREIGN KEY ("tenant_id", "component_id") REFERENCES "payroll_components"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payroll_number_counters" ADD CONSTRAINT "payroll_number_counters_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───────────────────────────── Build program item 4a (docs/payroll.md, Tier C) ─────────────────────────────
-- Payroll's tables: settings, components, employees, salary structures (immutable versions),
-- runs, payslips and their lines, and the gap-free number counters. Forced RLS with the wrapped
-- policy on all nine; minimal grants (no DELETE of anything but a draft's payslips and lines; no
-- UPDATE of structures or lines); the rules below hold for every role. No backfill.

ALTER TABLE payroll_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payroll_settings
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
ALTER TABLE payroll_components ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_components FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payroll_components
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
ALTER TABLE payroll_employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_employees FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payroll_employees
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
ALTER TABLE payroll_structures ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_structures FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payroll_structures
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
ALTER TABLE payroll_structure_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_structure_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payroll_structure_lines
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
ALTER TABLE payroll_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payroll_runs
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
ALTER TABLE payroll_payslips ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_payslips FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payroll_payslips
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
ALTER TABLE payroll_payslip_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_payslip_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payroll_payslip_lines
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
ALTER TABLE payroll_number_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_number_counters FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payroll_number_counters
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ── Grants ──
GRANT SELECT, INSERT ON payroll_settings TO jantrik_app;
GRANT UPDATE (admins_approve, rounding, payslip_note, updated_by_id, updated_at) ON payroll_settings TO jantrik_app;
GRANT SELECT, INSERT ON payroll_components TO jantrik_app;
GRANT UPDATE (name_bn, name_en, calc, default_amount_paisa, default_basis_points, taxable, sort_order,
              is_active, updated_at) ON payroll_components TO jantrik_app;
GRANT SELECT, INSERT ON payroll_employees TO jantrik_app;
GRANT UPDATE (employee_code, designation_bn, designation_en, joined_on, left_on, status, payout_method,
              bank_name, bank_branch, bank_account_no, bank_routing_no, wallet_no, tin,
              account_changed_at, account_changed_by_id, updated_at) ON payroll_employees TO jantrik_app;
GRANT SELECT, INSERT ON payroll_structures TO jantrik_app;
GRANT SELECT, INSERT ON payroll_structure_lines TO jantrik_app;
GRANT SELECT, INSERT ON payroll_runs TO jantrik_app;
GRANT UPDATE (title, status, computed_at, approved_by_id, approved_at, cancelled_by_id, cancelled_at,
              cancel_reason, updated_at) ON payroll_runs TO jantrik_app;
GRANT SELECT, INSERT, DELETE ON payroll_payslips TO jantrik_app;
GRANT UPDATE (status, year, number, gross_paisa, deductions_paisa, employer_paisa, net_paisa,
              shortfall_paisa, days_in_month, days_paid, structure_id, employee_code, name, name_bn,
              designation_bn, designation_en, payout_method, payout_masked, exclude_reason, issued_at,
              voided_at, voided_by_id, void_reason, updated_at) ON payroll_payslips TO jantrik_app;
GRANT SELECT, INSERT, DELETE ON payroll_payslip_lines TO jantrik_app;
GRANT SELECT, INSERT ON payroll_number_counters TO jantrik_app;
GRANT UPDATE (next_value, updated_at) ON payroll_number_counters TO jantrik_app;

-- ── CHECKs ──
ALTER TABLE payroll_settings
  ADD CONSTRAINT payroll_settings_rounding CHECK (rounding IN ('TAKA', 'PAISA')),
  ADD CONSTRAINT payroll_settings_note CHECK (payslip_note IS NULL OR length(btrim(payslip_note)) BETWEEN 1 AND 300);

ALTER TABLE payroll_components
  ADD CONSTRAINT payroll_components_name_bn CHECK (length(btrim(name_bn)) BETWEEN 1 AND 60),
  ADD CONSTRAINT payroll_components_name_en CHECK (name_en IS NULL OR length(btrim(name_en)) BETWEEN 1 AND 60),
  ADD CONSTRAINT payroll_components_amount CHECK (default_amount_paisa IS NULL OR default_amount_paisa BETWEEN 0 AND 1000000000),
  ADD CONSTRAINT payroll_components_basis_points CHECK (default_basis_points IS NULL OR default_basis_points BETWEEN 0 AND 10000),
  ADD CONSTRAINT payroll_components_calc CHECK (
    (calc = 'FIXED' AND default_basis_points IS NULL)
    OR (calc = 'PERCENT_OF_BASIC' AND default_amount_paisa IS NULL)),
  ADD CONSTRAINT payroll_components_system_key CHECK (system_key IS NULL OR system_key IN (
    'BASIC', 'ABSENCE', 'LATE', 'ADVANCE_RECOVERY', 'ARREARS', 'PF_EMPLOYEE', 'PF_EMPLOYER', 'TDS',
    'FESTIVAL_BONUS')),
  -- The engine's components keep their meaning: basic is a fixed earning, arrears and a bonus
  -- earnings, a recovery and the like deductions, the employer's PF an employer line.
  ADD CONSTRAINT payroll_components_system_kind CHECK (
    (system_key IS DISTINCT FROM 'BASIC' OR (kind = 'EARNING' AND calc = 'FIXED'))
    AND (system_key IS NULL OR system_key NOT IN ('ARREARS', 'FESTIVAL_BONUS') OR kind = 'EARNING')
    AND (system_key IS NULL OR system_key NOT IN ('ADVANCE_RECOVERY', 'ABSENCE', 'LATE', 'PF_EMPLOYEE', 'TDS') OR kind = 'DEDUCTION')
    AND (system_key IS DISTINCT FROM 'PF_EMPLOYER' OR kind = 'EMPLOYER')),
  ADD CONSTRAINT payroll_components_sort_order CHECK (sort_order BETWEEN 0 AND 9999);

ALTER TABLE payroll_employees
  ADD CONSTRAINT payroll_employees_code CHECK (employee_code ~ '^[A-Z0-9][A-Z0-9-]{0,19}$'),
  ADD CONSTRAINT payroll_employees_designation_bn CHECK (length(btrim(designation_bn)) BETWEEN 1 AND 80),
  ADD CONSTRAINT payroll_employees_designation_en CHECK (designation_en IS NULL OR length(btrim(designation_en)) BETWEEN 1 AND 80),
  ADD CONSTRAINT payroll_employees_dates CHECK (left_on IS NULL OR left_on >= joined_on),
  ADD CONSTRAINT payroll_employees_status CHECK ((status = 'LEFT') = (left_on IS NOT NULL)),
  ADD CONSTRAINT payroll_employees_bank_name CHECK (bank_name IS NULL OR length(btrim(bank_name)) BETWEEN 1 AND 80),
  ADD CONSTRAINT payroll_employees_bank_branch CHECK (bank_branch IS NULL OR length(btrim(bank_branch)) BETWEEN 1 AND 80),
  ADD CONSTRAINT payroll_employees_account_no CHECK (bank_account_no IS NULL OR bank_account_no ~ '^[0-9A-Z-]{4,24}$'),
  ADD CONSTRAINT payroll_employees_routing_no CHECK (bank_routing_no IS NULL OR bank_routing_no ~ '^[0-9]{9}$'),
  ADD CONSTRAINT payroll_employees_wallet_no CHECK (wallet_no IS NULL OR wallet_no ~ '^\+8801[3-9][0-9]{8}$'),
  ADD CONSTRAINT payroll_employees_tin CHECK (tin IS NULL OR tin ~ '^[0-9]{12}$'),
  ADD CONSTRAINT payroll_employees_payout_shape CHECK (
    (payout_method <> 'BANK' OR (bank_name IS NOT NULL AND bank_account_no IS NOT NULL))
    AND (payout_method NOT IN ('BKASH', 'NAGAD') OR wallet_no IS NOT NULL));

ALTER TABLE payroll_structures
  ADD CONSTRAINT payroll_structures_month CHECK (extract(day FROM effective_from) = 1),
  ADD CONSTRAINT payroll_structures_note CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 300);

ALTER TABLE payroll_structure_lines
  ADD CONSTRAINT payroll_structure_lines_one CHECK ((amount_paisa IS NULL) <> (basis_points IS NULL)),
  ADD CONSTRAINT payroll_structure_lines_amount CHECK (amount_paisa IS NULL OR amount_paisa BETWEEN 0 AND 1000000000),
  ADD CONSTRAINT payroll_structure_lines_basis_points CHECK (basis_points IS NULL OR basis_points BETWEEN 0 AND 10000);

ALTER TABLE payroll_runs
  ADD CONSTRAINT payroll_runs_month CHECK (extract(day FROM period) = 1),
  ADD CONSTRAINT payroll_runs_title CHECK (title IS NULL OR length(btrim(title)) BETWEEN 1 AND 100),
  ADD CONSTRAINT payroll_runs_approved CHECK ((status = 'APPROVED') = (approved_by_id IS NOT NULL AND approved_at IS NOT NULL)),
  ADD CONSTRAINT payroll_runs_cancelled CHECK (
    (status = 'CANCELLED') = (cancelled_by_id IS NOT NULL AND cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL)),
  ADD CONSTRAINT payroll_runs_cancel_reason CHECK (cancel_reason IS NULL OR length(btrim(cancel_reason)) BETWEEN 1 AND 300);

ALTER TABLE payroll_payslips
  ADD CONSTRAINT payroll_payslips_month CHECK (extract(day FROM period) = 1),
  ADD CONSTRAINT payroll_payslips_amounts CHECK (
    gross_paisa >= 0 AND deductions_paisa >= 0 AND employer_paisa >= 0 AND net_paisa >= 0 AND shortfall_paisa >= 0
    AND gross_paisa <= 2000000000),
  ADD CONSTRAINT payroll_payslips_net CHECK (net_paisa = gross_paisa - deductions_paisa),
  ADD CONSTRAINT payroll_payslips_days CHECK (days_in_month BETWEEN 28 AND 31 AND days_paid BETWEEN 0 AND days_in_month),
  ADD CONSTRAINT payroll_payslips_numbered CHECK (
    (status IN ('ISSUED', 'VOID')) = (number IS NOT NULL AND year IS NOT NULL AND issued_at IS NOT NULL)
    AND (number IS NULL) = (year IS NULL)),
  ADD CONSTRAINT payroll_payslips_number_range CHECK (number IS NULL OR (number >= 1 AND year BETWEEN 2000 AND 2200)),
  ADD CONSTRAINT payroll_payslips_excluded CHECK ((status = 'EXCLUDED') = (exclude_reason IS NOT NULL)),
  ADD CONSTRAINT payroll_payslips_exclude_reason CHECK (exclude_reason IS NULL OR length(btrim(exclude_reason)) BETWEEN 1 AND 300),
  ADD CONSTRAINT payroll_payslips_void CHECK (
    (status = 'VOID') = (voided_at IS NOT NULL AND voided_by_id IS NOT NULL AND void_reason IS NOT NULL)),
  ADD CONSTRAINT payroll_payslips_void_reason CHECK (void_reason IS NULL OR length(btrim(void_reason)) BETWEEN 1 AND 300),
  ADD CONSTRAINT payroll_payslips_masked CHECK (payout_masked IS NULL OR length(payout_masked) BETWEEN 1 AND 4);

ALTER TABLE payroll_payslip_lines
  ADD CONSTRAINT payroll_payslip_lines_line_no CHECK (line_no BETWEEN 1 AND 200),
  ADD CONSTRAINT payroll_payslip_lines_amount CHECK (amount_paisa BETWEEN 0 AND 1000000000 AND wanted_paisa BETWEEN amount_paisa AND 1000000000),
  ADD CONSTRAINT payroll_payslip_lines_basis_points CHECK (basis_points IS NULL OR basis_points BETWEEN 0 AND 10000),
  ADD CONSTRAINT payroll_payslip_lines_label CHECK (length(btrim(label_bn)) BETWEEN 1 AND 80 AND (label_en IS NULL OR length(btrim(label_en)) BETWEEN 1 AND 80)),
  ADD CONSTRAINT payroll_payslip_lines_reason CHECK (
    (source = 'MANUAL') = (reason IS NOT NULL)
    AND (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 300)),
  ADD CONSTRAINT payroll_payslip_lines_manual CHECK (
    source <> 'MANUAL' OR (created_by_id IS NOT NULL AND kind IN ('EARNING', 'DEDUCTION'))),
  ADD CONSTRAINT payroll_payslip_lines_arrears CHECK (
    (source = 'ARREARS') = (arrears_period IS NOT NULL)
    AND (source <> 'ARREARS' OR (kind = 'EARNING' AND extract(day FROM arrears_period) = 1))),
  ADD CONSTRAINT payroll_payslip_lines_recovery CHECK (source <> 'ADVANCE_RECOVERY' OR kind = 'DEDUCTION');

ALTER TABLE payroll_number_counters
  ADD CONSTRAINT payroll_number_counters_series CHECK (series IN ('PAYSLIP', 'ADVANCE')),
  ADD CONSTRAINT payroll_number_counters_year CHECK (year BETWEEN 2000 AND 2200),
  ADD CONSTRAINT payroll_number_counters_next CHECK (next_value >= 1);

-- ── Nobody changes their own pay (PY-5) ──
-- The signed request context's person (P1-J8) may not write their own employee record,
-- structure, manual line, advance or payout, unless they are an ACTIVE OWNER of the institute
-- (the PY-5 exception, flagged by the API). A context without a person (a job) passes.
CREATE FUNCTION payroll_own_pay_check(p_user uuid) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_me uuid := (SELECT public.app_current_user_id());
BEGIN
  IF v_me IS NOT NULL AND p_user = v_me AND NOT EXISTS (
       SELECT 1 FROM public.memberships m
       WHERE m.tenant_id = (SELECT public.app_current_tenant_id()) AND m.user_id = v_me
         AND m.role = 'OWNER' AND m.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'OWN_PAY: nobody changes their own pay' USING ERRCODE = 'check_violation';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION payroll_own_pay_check(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION payroll_own_pay_check(uuid) TO jantrik_app;

CREATE FUNCTION payroll_employees_own_pay() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  PERFORM public.payroll_own_pay_check(NEW.user_id);
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION payroll_employees_own_pay() FROM PUBLIC;
CREATE TRIGGER payroll_employees_own_pay
  BEFORE INSERT OR UPDATE ON payroll_employees
  FOR EACH ROW EXECUTE FUNCTION payroll_employees_own_pay();

-- A structure version: stamped with its transaction (its lines are written only in it), and never
-- the writer's own.
CREATE FUNCTION payroll_structures_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid;
BEGIN
  SELECT e.user_id INTO v_user FROM public.payroll_employees e
  WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.employee_id;
  PERFORM public.payroll_own_pay_check(v_user);
  NEW.created_xact := pg_catalog.pg_current_xact_id();
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION payroll_structures_guard() FROM PUBLIC;
CREATE TRIGGER payroll_structures_guard
  BEFORE INSERT ON payroll_structures
  FOR EACH ROW EXECUTE FUNCTION payroll_structures_guard();

CREATE FUNCTION payroll_structure_lines_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_same boolean;
  v_key text;
BEGIN
  SELECT s.created_xact = pg_catalog.pg_current_xact_id() INTO v_same FROM public.payroll_structures s
  WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.structure_id;
  IF v_same IS NOT TRUE THEN
    RAISE EXCEPTION 'PAYROLL_STRUCTURE_FROZEN: a structure version never changes; write a new one'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT c.system_key INTO v_key FROM public.payroll_components c
  WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.component_id;
  IF v_key = 'BASIC' AND NEW.amount_paisa IS NULL THEN
    RAISE EXCEPTION 'PAYROLL_BASIC_AMOUNT: the basic is an amount, never a percent of itself'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION payroll_structure_lines_guard() FROM PUBLIC;
CREATE TRIGGER payroll_structure_lines_guard
  BEFORE INSERT ON payroll_structure_lines
  FOR EACH ROW EXECUTE FUNCTION payroll_structure_lines_guard();

-- ── Runs: DRAFT → APPROVED or CANCELLED, once ──
CREATE FUNCTION payroll_runs_guard() RETURNS trigger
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
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION payroll_runs_guard() FROM PUBLIC;
CREATE TRIGGER payroll_runs_guard
  BEFORE UPDATE ON payroll_runs
  FOR EACH ROW EXECUTE FUNCTION payroll_runs_guard();

-- At commit: an approved run has no draft payslip left and at least one issued.
CREATE FUNCTION payroll_runs_approved_check() RETURNS trigger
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
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION payroll_runs_approved_check() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER payroll_runs_approved_check
  AFTER UPDATE OF status ON payroll_runs
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION payroll_runs_approved_check();

-- ── Payslips: written and replaced only in a draft run; numbered from the counter in the
-- approving transaction; an issued payslip changes only by its void, once ──
CREATE FUNCTION payroll_payslips_guard() RETURNS trigger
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
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'PAYROLL_PAYSLIP_FROZEN: an issued payslip changes only by its void, once'
    USING ERRCODE = 'check_violation';
END
$$;
REVOKE ALL ON FUNCTION payroll_payslips_guard() FROM PUBLIC;
CREATE TRIGGER payroll_payslips_guard
  BEFORE INSERT OR UPDATE OR DELETE ON payroll_payslips
  FOR EACH ROW EXECUTE FUNCTION payroll_payslips_guard();

-- ── Lines: written and removed only on a draft payslip of a draft run; a manual line never on
-- the writer's own payslip (nor a manual deduction removed from it) ──
CREATE FUNCTION payroll_payslip_lines_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_row public.payroll_payslip_lines%ROWTYPE;
  v_status public.payroll_payslip_status;
  v_run public.payroll_run_status;
  v_user uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN v_row := OLD; ELSE v_row := NEW; END IF;
  SELECT p.status, r.status, e.user_id INTO v_status, v_run, v_user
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
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION payroll_payslip_lines_guard() FROM PUBLIC;
CREATE TRIGGER payroll_payslip_lines_guard
  BEFORE INSERT OR DELETE ON payroll_payslip_lines
  FOR EACH ROW EXECUTE FUNCTION payroll_payslip_lines_guard();

-- ── Gap-free numbers (as voucher_counters): a counter starts by issuing 1, moves one at a time,
-- and at commit every number up to its last belongs to a row of its series ──
CREATE FUNCTION payroll_number_counters_step() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.next_value IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'PAYROLL_COUNTER_STEP: a counter starts by issuing number 1'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.next_value IS DISTINCT FROM OLD.next_value + 1
        OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id
        OR NEW.series IS DISTINCT FROM OLD.series OR NEW.year IS DISTINCT FROM OLD.year THEN
    RAISE EXCEPTION 'PAYROLL_COUNTER_STEP: a counter moves one number at a time'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.issued_xact := pg_catalog.pg_current_xact_id();
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION payroll_number_counters_step() FROM PUBLIC;
CREATE TRIGGER payroll_number_counters_step
  BEFORE INSERT OR UPDATE ON payroll_number_counters
  FOR EACH ROW EXECUTE FUNCTION payroll_number_counters_step();

-- The numbers 1 … last of the series and year are each held by exactly one row (unique, and as
-- many as the last): a move without its row (twice, or alone) is refused at commit.
CREATE FUNCTION payroll_number_counters_used() RETURNS trigger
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
    v_count := 0;
    v_max := NULL;
  END IF;
  IF v_count IS DISTINCT FROM v_last::bigint OR coalesce(v_max, 0) IS DISTINCT FROM v_last THEN
    RAISE EXCEPTION 'PAYROLL_COUNTER_GAP: the % counter of % issued % numbers, % are used', NEW.series, NEW.year, v_last, v_count
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION payroll_number_counters_used() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER payroll_number_counters_used
  AFTER INSERT OR UPDATE ON payroll_number_counters
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION payroll_number_counters_used();
