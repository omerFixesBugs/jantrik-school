-- Build program item 4c (docs/accounts.md → Posting, docs/payroll.md): payroll's posting map kinds,
-- alone in their migration (a new enum value is usable only after its transaction commits; the
-- next migration's CHECK and partial indexes name them). No backfill.
ALTER TYPE "posting_map_kind" ADD VALUE 'PAYROLL_COMPONENT';
ALTER TYPE "posting_map_kind" ADD VALUE 'PAYROLL_PAYABLE';
ALTER TYPE "posting_map_kind" ADD VALUE 'PAYROLL_ADVANCES';
ALTER TYPE "posting_map_kind" ADD VALUE 'PAYROLL_DEDUCTIONS';
