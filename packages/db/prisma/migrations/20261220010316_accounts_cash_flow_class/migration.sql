-- Phase 2 item 7c, the balance sheet and the cash flow statement (docs/plans/phase2.md → Item 7c,
-- docs/accounts.md → Balance sheet and cash flow). Both reports read the books as they are; only
-- the cash flow's classification needs a column: where an account's cash movements sit
-- (operating, investing or financing), set per account by the owner or an admin. NULL is the
-- default rule (P2-7c.4, in code). No new table; no policy, trigger, function or other grant
-- changes. Every existing row is NULL, so the CHECK holds for them.

-- CreateEnum
CREATE TYPE "cash_flow_class" AS ENUM ('OPERATING', 'INVESTING', 'FINANCING');

-- AlterTable
ALTER TABLE "accounts" ADD COLUMN     "cash_flow_class" "cash_flow_class";

-- A cash or bank account is the cash itself, never a flow; the opening balance account moves only
-- in the opening journal (folded into the opening cash) and the fund transfers account only
-- between funds (its own line in one fund's view): none of them is classified. The NULLs tested
-- first, as the table's other CHECKs do (a CHECK that comes out NULL passes).
ALTER TABLE accounts
  ADD CONSTRAINT accounts_cash_flow_class CHECK (
    cash_flow_class IS NULL
    OR (book IS NULL
        AND (system_key IS NULL OR system_key NOT IN ('OPENING_BALANCE', 'FUND_TRANSFERS'))));

-- The owner or an admin sets it (PATCH /accounts/chart/:id, audited as `account`).
GRANT UPDATE (cash_flow_class) ON accounts TO jantrik_app;
