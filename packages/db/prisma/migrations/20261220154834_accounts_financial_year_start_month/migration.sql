-- Phase 2 item 7c, the owner's decisions of 20 Dec 2026 (docs/plans/phase2.md → The owner's
-- decisions of 20 Dec 2026, docs/accounts.md → Balance sheet and cash flow): the balance sheet
-- splits the surplus by financial year, July–June by default. The year starts on the 1st of this
-- month (1–12); the split is computed in code (financialYearOf, @jantrik/shared). No new table; no
-- policy, trigger, function or other grant changes. The DEFAULT fills every existing row with 7,
-- so the CHECK holds for them.

-- AlterTable
ALTER TABLE "accounts_settings" ADD COLUMN     "financial_year_start_month" SMALLINT NOT NULL DEFAULT 7;

ALTER TABLE accounts_settings
  ADD CONSTRAINT accounts_settings_financial_year_start_month
  CHECK (financial_year_start_month BETWEEN 1 AND 12);

-- The owner or an admin sets it (PATCH /accounts/setup, with the settings' updatedAt; audited as
-- `accounts_settings`).
GRANT UPDATE (financial_year_start_month) ON accounts_settings TO jantrik_app;
