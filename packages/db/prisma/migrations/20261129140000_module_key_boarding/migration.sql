-- Madrasa pack 2b (docs/boarding.md): the boarding module's key, alone (a new enum value cannot be
-- used in the transaction that adds it). No backfill: an institute without a BOARDING row has the
-- module off, and platform_set_module (20261129140300) upserts the row when it is switched on.
-- Free until the S3 billing change (MB-2): no price column and no invoice line kind yet.
ALTER TYPE "module_key" ADD VALUE 'BOARDING';
