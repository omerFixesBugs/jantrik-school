-- The in-advance invoice bills today's count (self-serve step 5a-4, docs/plans/self-serve-saas.md →
-- "Part 4 as built: today's count (5a-4)", SS-5a2.4; Tier C). After 20261231140000_billing_unpaid_grace.
-- The owner's decision of 31 Dec 2026: "SS-5a2.4: change it. The advance invoice bills today's
-- count. The end-of-month upward correction stays and closes the dodge."
--   * billing_advance_students(institute, start): made again in place (CREATE OR REPLACE: the
--     signature, its two OUT columns, the owner, the grants and the settings kept), its body only:
--     the students active now (billing_active_students), with the rule INVOICE_DAY, for every
--     in-advance invoice of a self-serve institute (the month's run, a first invoice, a year, and
--     the button's reissue of a month never settled). The window's average over the month before
--     the invoice's first day is dropped, and with it the larger of the two; `p_start` is kept for
--     the signature and is unused. A month billed again keeps its ledger baseline (its first
--     settlement's count and rule), as before: generate_invoices reads the row, not this.
--     Diff against 20261230120000's:
--       diff <(sed -n '/^CREATE FUNCTION billing_advance_students(/,/^\$\$;/p' \
--                20261230120000_billing_student_days/migration.sql) \
--            <(sed -n '/^CREATE OR REPLACE FUNCTION billing_advance_students(/,/^\$\$;/p' \
--                20270101100000_billing_advance_today_count/migration.sql)
-- What closes the dodges the window closed, unchanged here: the count true-up (SS-5a2.9,
-- billing_catch_up): an ended month whose own average rose above its billed count adds the
-- difference at its paid setting to the next invoice, a ৳0 month too (NO_STUDENTS included: the
-- catch-up's ledger rows are those billed by a live invoice or at ৳0, invoice_id NULL), never a
-- credit; and a yearly month's top-up (SS-5a3.1, billing_year_top_ups), a ৳0 year's month too.
-- Not made again: generate_invoices (its call reads this function's two columns into v_active
-- and v_rule, as before; the comment there still names the window, and is to be corrected when
-- generate_invoices is next made again: this function is the rule), billing_catch_up,
-- billing_year_top_ups, and billing_average_students (SS-5a2.3: no caller left in the database;
-- kept as it is, a read-only invoker, so that this migration replaces one body and nothing else).
-- The app login keeps EXECUTE on this function: the previous release's GET /billing runs it during
-- the deploy; the new release's reads billing_active_students, the same count.
-- platform_invoices.students_rule keeps its type and both values: a new self-serve invoice is
-- INVOICE_DAY; DAILY_AVERAGE stays on an invoice billed between 5a-2 and this migration (none in
-- production: no institute is self-serve before step 6) and on a month billed again from it.
-- Deploy: `migrate` needs no API stop: the signature and grants are kept, and the previous
-- release's GET /billing reads the same function. No new role, no new queue.

-- The students an in-advance invoice of a self-serve institute bills (SS-5a2.4; the owner, 31 Dec
-- 2026): the students active now, today's count, with the rule INVOICE_DAY. A shrinking school
-- pays its count now; a month whose own average comes out above it is trued up on the next
-- invoice (billing_catch_up, SS-5a2.9; a year's month: billing_year_top_ups, SS-5a3.1), never
-- credited. `p_start` (the invoice's first day) is unused: kept so the signature, its caller
-- (generate_invoices) and its grants stay as they are.
CREATE OR REPLACE FUNCTION billing_advance_students(p_tenant uuid, p_start date,
                                         OUT students integer,
                                         OUT rule public.invoice_students_rule)
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT public.billing_active_students(p_tenant), 'INVOICE_DAY'::public.invoice_students_rule
$$;
