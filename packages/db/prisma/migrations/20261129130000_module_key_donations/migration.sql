-- Madrasa pack 2a (docs/donations.md): the donations module's key, alone (a new enum value cannot
-- be used in the transaction that adds it). No backfill: an institute without a DONATIONS row has
-- the module off, and platform_set_module (20261129130200) upserts the row when it is switched on.
-- Free until the S3 billing change (MD-2): no price column and no invoice line kind yet.
ALTER TYPE "module_key" ADD VALUE 'DONATIONS';
