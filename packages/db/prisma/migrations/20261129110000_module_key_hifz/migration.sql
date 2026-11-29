-- Madrasa pack 1b (docs/hifz.md): the Hifz tracker's module key, alone (a new enum value cannot
-- be used in the transaction that adds it). No backfill: an institute without a HIFZ row has the
-- module off, and platform_set_module (20261129110200) upserts the row when it is switched on.
-- Free until the S3 billing change (MP-14): no price column and no invoice line kind yet.
ALTER TYPE "module_key" ADD VALUE 'HIFZ';
