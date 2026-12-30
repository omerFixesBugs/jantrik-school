-- Self-serve step 5a-3 (docs/plans/self-serve-saas.md → "Part 4 as built: a yearly plan's monthly
-- top-up (5a-3)", SS-5a3.1; Tier C): invoice_line_kind + YEAR_TOP_UP, an ended month of a yearly
-- plan's year whose own average daily count rose above the count its yearly invoice billed, the
-- difference at the yearly rate of one month (with the yearly discount), on the next invoice. The
-- owner's decision of 30 Dec 2026. Here, apart: a new enum value cannot be used in the transaction
-- that adds it (20261231130000_billing_yearly_topup does, as 20261230115900 did for
-- CATCH_UP_STUDENTS).
ALTER TYPE "invoice_line_kind" ADD VALUE 'YEAR_TOP_UP';
