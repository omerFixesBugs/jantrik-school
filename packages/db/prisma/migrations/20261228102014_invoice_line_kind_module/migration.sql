-- Module prices as rows and the monthly minimum (self-serve step 2b, docs/plans/self-serve-saas.md
-- → "4a as built: prices and the minimum (2b)", SS-2b.5; the backlog's S3 item, Tier C). The two
-- invoice line kinds alone: a new enum value cannot be used in the transaction that adds it, so
-- the tables and the CHECK that names MODULE (20261228102206_module_prices) and the billing SQL
-- (20261228102300_platform_module_prices) are applied after this one. Postgres 12 and later add
-- several values in one migration.
--
-- MODULE: one module per active student (`platform_invoice_lines.module_key` names it). MINIMUM:
-- what the modules came to below the institute's monthly minimum. CORE, ATTENDANCE, FEES and
-- EXAMS stay for the invoices issued before.
ALTER TYPE "invoice_line_kind" ADD VALUE 'MODULE';
ALTER TYPE "invoice_line_kind" ADD VALUE 'MINIMUM';
