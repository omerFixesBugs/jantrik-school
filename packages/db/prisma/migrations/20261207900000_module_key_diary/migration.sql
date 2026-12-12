-- Build program item 10b (docs/diary.md, plan docs/plans/homework-diary-hw1.md): the class diary's
-- module key, alone (a new enum value cannot be used in the transaction that adds it). No
-- backfill: an institute without a DIARY row has the module off; provisionTenant() writes a row
-- for every key, and platform_set_module (20261207900200) upserts the row when the platform
-- switches it on. Free until the S3 billing change (HW-1): no price and no invoice line kind.
ALTER TYPE "module_key" ADD VALUE 'DIARY';
