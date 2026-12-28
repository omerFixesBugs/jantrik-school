-- Module keys for admission, notices, documents and online payments (self-serve step 2a,
-- docs/plans/self-serve-saas.md → 4a as built, SS-2a.2, Tier C): nothing changes for an
-- institute that exists when this runs. Until now admission, notices and documents were part of
-- CORE and online payments part of FEES, so every institute had them; this keeps it so. A copy of
-- 20261222064700_module_keys_on_for_existing (the phase 2 keys) with the four new keys.
-- It runs once, at deploy, so "existing" means every institute that exists then: each one whose
-- status is not DELETED (a tombstone; an ARCHIVED one keeps read access to what it had) gets
-- ADMISSION, NOTICES, DOCUMENTS and ONLINE_PAYMENTS on. ONLINE_PAYMENTS is switched on even where
-- FEES is off, as it was part of FEES: its routes require both (SS-2a.5), so it does nothing
-- there. New institutes are untouched: the platform's new-institute form ticks the four by
-- default (SS-2a.3), and provisionTenant() writes an off row for each key not chosen.
--
-- Only a missing row is written (ON CONFLICT (tenant_id, module_key) DO NOTHING): a row that is
-- already there, on or off, is never changed, so running this again changes nothing. Each row it
-- inserts is audited as platform_set_module audits a switch, and only those rows: one
-- platform_audit_logs row (actor CLI, no admin: the schema's "NULL for CLI actions"; details.via
-- 'migration') and one row in the institute's audit_logs (no actor; enabled false → true, via
-- 'migration').
--
-- As jantrik_platform (SET ROLE, as 20261228053631_platform_module_keys_self_serve does; the
-- migration role is a member). Under forced RLS the migration role alone sees no institute's
-- rows; jantrik_platform already holds every right this needs, the ones platform_set_module (which
-- it owns) writes with, so no grant, policy, role or function is added: SELECT on tenants
-- (platform_read), SELECT and INSERT on tenant_modules (platform_read, platform_insert), INSERT
-- on platform_audit_logs (no RLS), INSERT on audit_logs for a row with no actor (platform_insert);
-- from 20261021000000_platform_foundation and 20261022000000_platform_institutes. No lock on the
-- institute rows: the API still running during the migration (the previous release) cannot
-- switch the four, which it does not know.
--
-- A fresh database (CI, e2e, a new install) has no institute when this runs, so it does nothing
-- there; the seeds turn the four on for the demo institutes.
--
-- The API caches an institute's enabled modules in Redis (TenantAccessService), under a version
-- that the platform's switch bumps after commit and with each entry expiring after 300 s
-- (CACHE_TTL_SEC). A migration cannot bump the version and the deploy keeps Redis, so the same
-- release bumps ACCESS_CACHE_GENERATION to 4 (apps/api/src/tenancy/tenant-access.service.ts): the
-- new API never reads a list cached before this ran, without the four.

SET ROLE jantrik_platform;

WITH added AS (
  INSERT INTO public.tenant_modules (id, tenant_id, module_key, enabled, enabled_at)
  SELECT gen_random_uuid(), t.id, k.module_key, true, now()
  FROM public.tenants t
  CROSS JOIN unnest(ARRAY['ADMISSION', 'NOTICES', 'DOCUMENTS', 'ONLINE_PAYMENTS']::public.module_key[])
    AS k (module_key)
  WHERE t.status <> 'DELETED'
  ON CONFLICT (tenant_id, module_key) DO NOTHING
  RETURNING tenant_id, module_key::text AS module
), platform_log AS (
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  SELECT gen_random_uuid(), NULL, 'CLI', 'INSTITUTE_MODULE_ON', a.tenant_id, 'tenant_module',
         a.module, jsonb_build_object('module', a.module, 'via', 'migration'), NULL
  FROM added a
)
INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                               old_values, new_values)
SELECT gen_random_uuid(), a.tenant_id, NULL, 'tenant_module', a.tenant_id, 'UPDATE',
       jsonb_build_object('module', a.module, 'enabled', false),
       jsonb_build_object('module', a.module, 'enabled', true, 'via', 'migration')
FROM added a;

RESET ROLE;
