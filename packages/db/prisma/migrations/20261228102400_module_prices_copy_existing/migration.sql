-- Module prices as rows (self-serve step 2b, docs/plans/self-serve-saas.md → "4a as built: prices
-- and the minimum (2b)", SS-2b.4, Tier C): an institute's plan keeps its prices. Until now the
-- plan kept CORE, ATTENDANCE, FEES and EXAMS's prices in four columns of tenant_subscriptions;
-- from this release the billing reads tenant_module_prices only. So every subscription that
-- exists when this runs gets a row for each of the four, with the amount its column holds (0
-- included: the plan form then shows what was there). Every other module has no row, which
-- counts as 0 (free), as it was. The next invoice comes to the same amount, with the same lines
-- now of kind MODULE; only a price of 0 gives no line any more, where the old SQL wrote a line of
-- ৳0 (it billed CORE always and the other three while on, whatever their price).
--
-- Only a missing row is written (ON CONFLICT (tenant_id, module_key) DO NOTHING): a price set
-- with the new plan functions between the deploy and this (none: the API is stopped) or a second
-- run changes nothing. Not audited: no amount changes, only where it is kept, and the old columns
-- keep their values to compare until they are dropped one release later (docs/backlog.md). The
-- minimum (tenant_subscriptions.minimum_paisa) stays 0, as no plan had one.
--
-- As jantrik_platform (SET ROLE, as 20261228053641_module_keys_self_serve_on_for_existing does;
-- the migration role is a member). Under forced RLS the migration role alone sees no institute's
-- rows; jantrik_platform already holds every right this needs, the ones the plan functions (which
-- it owns) write with: SELECT on tenant_subscriptions (platform_read) and SELECT and INSERT on
-- tenant_module_prices (platform_read, platform_insert, 20261228102206_module_prices). No grant,
-- policy, role or function is added.
--
-- A fresh database (CI, e2e, a new install) has no subscription when this runs, so it does
-- nothing there; the demo seed sets no plan prices (no price is written in code).

SET ROLE jantrik_platform;

INSERT INTO public.tenant_module_prices (id, tenant_id, module_key, unit_paisa)
SELECT gen_random_uuid(), s.tenant_id, m.module_key, m.unit_paisa
FROM public.tenant_subscriptions s
CROSS JOIN LATERAL (VALUES ('CORE'::public.module_key, s.core_paisa),
                           ('ATTENDANCE'::public.module_key, s.attendance_paisa),
                           ('FEES'::public.module_key, s.fees_paisa),
                           ('EXAMS'::public.module_key, s.exams_paisa)) AS m (module_key, unit_paisa)
ON CONFLICT (tenant_id, module_key) DO NOTHING;

RESET ROLE;
