-- Self-serve step 5a-2 (docs/plans/self-serve-saas.md → "Part 4 as built: the student count, a
-- daily average (5a-2)", SS-5a2.9; Tier C): invoice_line_kind + CATCH_UP_STUDENTS, the count's
-- true-up (the second security scan of 30 Dec 2026, default, owner to confirm): an ended month
-- whose own average daily count rose above the count its invoice billed, the difference at its
-- paid setting, by its days, on the next invoice. Here, apart: a new enum value cannot be used in
-- the transaction that adds it (20261230120000_billing_student_days does, as 20261229120000 did
-- for CATCH_UP).
ALTER TYPE "invoice_line_kind" ADD VALUE 'CATCH_UP_STUDENTS';
