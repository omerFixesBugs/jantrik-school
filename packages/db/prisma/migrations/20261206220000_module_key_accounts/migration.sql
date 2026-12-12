-- Build program item 3 (docs/accounts.md): the accounts module's key, alone (a new enum value
-- cannot be used in the transaction that adds it). No backfill: an institute without an ACCOUNTS
-- row has the module off; provisionTenant() writes a row for every key, and platform_set_module
-- (20261206220200) upserts the row when the platform switches it on. Free until the S3 billing
-- change (AC-2): no price and no invoice line kind.
ALTER TYPE "module_key" ADD VALUE 'ACCOUNTS';
