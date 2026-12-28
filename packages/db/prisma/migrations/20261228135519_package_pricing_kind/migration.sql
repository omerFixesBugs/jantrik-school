-- Packages (self-serve step 2c, docs/plans/self-serve-saas.md → "4a as built: packages (2c)",
-- SS-2c.4, SS-2c.6; the backlog's S3 item, Tier C). The two enum values alone: a new enum value
-- cannot be used in the transaction that adds it, so the CHECKs that name them
-- (20261228135600_packages) and the billing SQL (20261228135700_platform_packages) come after.
--
-- invoice_line_kind PACKAGE: a package's band price for the month, naming the package and the band.
-- plan_pricing PACKAGE: an institute on a package copied from the list (beside PER_STUDENT and FLAT).
-- AlterEnum
ALTER TYPE "invoice_line_kind" ADD VALUE 'PACKAGE';

-- AlterEnum
ALTER TYPE "plan_pricing" ADD VALUE 'PACKAGE';
