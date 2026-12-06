-- Build program item 4 (docs/payroll.md): the payroll module's key, alone (a new enum value
-- cannot be used in the transaction that adds it). No backfill: an institute without a PAYROLL
-- row has the module off; provisionTenant() writes a row for every key, and platform_set_module
-- (20261207100200) upserts the row when the platform switches it on. Free until the S3 billing
-- change (PY-1): no price and no invoice line kind.
ALTER TYPE "module_key" ADD VALUE 'PAYROLL';
