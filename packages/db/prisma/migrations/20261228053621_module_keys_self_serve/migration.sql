-- Module keys for admission, notices, documents and online payments (self-serve step 2a,
-- docs/plans/self-serve-saas.md → 4a as built, SS-2a; the backlog's S3 item, Tier C). The four
-- values alone: a new enum value cannot be used in the transaction that adds it, so the
-- platform's switch for them (20261228053631_platform_module_keys_self_serve), their backfill
-- (20261228053641_module_keys_self_serve_on_for_existing) and the public form's check
-- (20261228053651_admission_public_form_module) are applied after this one. Postgres 12 and later
-- add several values in one migration.
--
-- Free until step 2b prices them (UNPRICED_MODULES): no price and no invoice line kind.
ALTER TYPE "module_key" ADD VALUE 'ADMISSION';
ALTER TYPE "module_key" ADD VALUE 'NOTICES';
ALTER TYPE "module_key" ADD VALUE 'DOCUMENTS';
ALTER TYPE "module_key" ADD VALUE 'ONLINE_PAYMENTS';
