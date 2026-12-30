-- Self-serve step 5a (docs/plans/self-serve-saas.md → "Part 4 as built: subscribing and the
-- monthly invoices (5a)", SS-5a.6; Tier C): a self-serve subscriber's billing may start on any
-- day, and its first invoice covers the rest of that month, by days (SS-13).
--   * tenant_subscriptions_billing_start_month (a billing start on the 1st of a month) is dropped.
--     set_plan (20261229120100) refuses a start that is not the 1st for a platform-made
--     institute, so nothing changes for those.
--   * platform_invoices_period: a period that starts on the 1st, as before, or a part month: one
--     that starts later in its month and ends on that month's last day (a first invoice).
--   * invoice_line_kind + CATCH_UP (SS-5a.14, the owner's decision of 29 Dec 2026: charging by
--     days): a past month's days on which a dearer setting was in force, on the next invoice. Here,
--     apart: a new enum value cannot be used in the transaction that adds it (20261229120100
--     does).
ALTER TABLE "tenant_subscriptions" DROP CONSTRAINT tenant_subscriptions_billing_start_month;

ALTER TABLE "platform_invoices"
  DROP CONSTRAINT platform_invoices_period,
  ADD CONSTRAINT platform_invoices_period CHECK (
    period_end >= period_start
    AND (period_start = date_trunc('month', period_start)::date
         OR period_end = (date_trunc('month', period_start) + interval '1 month - 1 day')::date));

ALTER TYPE "invoice_line_kind" ADD VALUE 'CATCH_UP';
