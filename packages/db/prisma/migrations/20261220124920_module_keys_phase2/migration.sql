-- Module keys for the admission CRM, the library, transport and the asset register (the owner's
-- decision of 20 Dec 2026, docs/plans/phase2.md → Module keys, Tier C). The four values alone: a
-- new enum value cannot be used in the transaction that adds it, so the platform's switch for them
-- is 20261220124930_platform_module_keys_phase2, applied after this one. Postgres 12 and later add
-- several values in one migration.
--
-- No backfill: an institute without a row for a key has that module off (a migration cannot see
-- tenant rows under forced RLS anyway); provisionTenant() writes a row for every key, and
-- platform_set_module upserts the row when the platform switches the module on. Free until the S3
-- billing change (UNPRICED_MODULES): no price and no invoice line kind.
ALTER TYPE "module_key" ADD VALUE 'ADMISSION_CRM';
ALTER TYPE "module_key" ADD VALUE 'LIBRARY';
ALTER TYPE "module_key" ADD VALUE 'TRANSPORT';
ALTER TYPE "module_key" ADD VALUE 'ASSETS';
