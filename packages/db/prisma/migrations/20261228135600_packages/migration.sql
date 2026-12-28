-- Packages (self-serve step 2c, docs/plans/self-serve-saas.md → "4a as built: packages (2c)",
-- SS-2c; the backlog's S3 item, Tier C). The tables and columns; the platform functions that use
-- them are 20261228135700_platform_packages. No package is written in code (the owner, 28 Dec
-- 2026): the list starts empty, nothing on sale.
--   * platform_packages and platform_package_bands (SS-2c.1): the list. Global platform tables, as
--     platform_module_prices: Jantrik's price list, which belongs to no institute, so no tenant_id
--     and no RLS; grants protect them, and only jantrik_platform (the owner of the platform
--     functions) has any. A package's modules are a module_key[] (never CORE, always included): read,
--     copied and audited whole, never one by one. A package is never deleted (no DELETE); its bands
--     are replaced whole when it is edited (DELETE and INSERT; the audit keeps the old ones).
--   * tenant_subscriptions.package_id, package_name_bn, package_name_en, package_modules (SS-2c.4):
--     the institute's copy of a package's names and modules, on its plan's one row (which it
--     already reads under RLS, and whose audit already shows the whole row).
--   * tenant_package_bands (SS-2c.4): the institute's copy of the bands. A tenant table: forced RLS,
--     the institute reads its own (as tenant_module_prices), only the platform functions write; a
--     new copy replaces the old one whole (DELETE for jantrik_platform only, never the app).
--   * platform_invoice_lines.package_name_bn, package_name_en, band_from_students,
--     band_to_students (SS-2c.6): a PACKAGE line's package and band, set exactly on such a line.
--   * platform_settings.billing_models (SS-2c.7): which models an owner may choose on /billing
--     (step 4b reads it; nothing does yet). jantrik_app's column grant on platform_settings stays
--     the SMS rate only.

-- CreateEnum
CREATE TYPE "billing_models" AS ENUM ('MODULES', 'PACKAGES', 'BOTH');

-- AlterTable
ALTER TABLE "platform_invoice_lines" ADD COLUMN     "band_from_students" INTEGER,
ADD COLUMN     "band_to_students" INTEGER,
ADD COLUMN     "package_name_bn" TEXT,
ADD COLUMN     "package_name_en" TEXT;

-- AlterTable
ALTER TABLE "platform_settings" ADD COLUMN     "billing_models" "billing_models" NOT NULL DEFAULT 'BOTH';

-- AlterTable
ALTER TABLE "tenant_subscriptions" ADD COLUMN     "package_id" UUID,
ADD COLUMN     "package_modules" "module_key"[] DEFAULT ARRAY[]::"module_key"[],
ADD COLUMN     "package_name_bn" TEXT,
ADD COLUMN     "package_name_en" TEXT;

-- CreateTable
CREATE TABLE "tenant_package_bands" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "up_to_students" INTEGER,
    "price_paisa" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_package_bands_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_packages" (
    "id" UUID NOT NULL,
    "name_bn" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "modules" "module_key"[] DEFAULT ARRAY[]::"module_key"[],
    "on_sale" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by_id" UUID,

    CONSTRAINT "platform_packages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_package_bands" (
    "id" UUID NOT NULL,
    "package_id" UUID NOT NULL,
    "up_to_students" INTEGER,
    "price_paisa" INTEGER NOT NULL,

    CONSTRAINT "platform_package_bands_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tenant_package_bands_tenant_id_up_to_students_key" ON "tenant_package_bands"("tenant_id", "up_to_students");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_package_bands_one_open" ON "tenant_package_bands"("tenant_id") WHERE (up_to_students IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "platform_package_bands_package_id_up_to_students_key" ON "platform_package_bands"("package_id", "up_to_students");

-- CreateIndex
CREATE UNIQUE INDEX "platform_package_bands_one_open" ON "platform_package_bands"("package_id") WHERE (up_to_students IS NULL);

-- CreateIndex
CREATE INDEX "tenant_subscriptions_package_id_idx" ON "tenant_subscriptions"("package_id");

-- AddForeignKey
ALTER TABLE "tenant_subscriptions" ADD CONSTRAINT "tenant_subscriptions_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "platform_packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_package_bands" ADD CONSTRAINT "tenant_package_bands_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_packages" ADD CONSTRAINT "platform_packages_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "platform_admins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_package_bands" ADD CONSTRAINT "platform_package_bands_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "platform_packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─────────────────────────── Constraints ───────────────────────────
-- Names as the plan's: trimmed, 1 to 60 characters. Modules: never CORE (always included), never
-- NULL. Counts and prices as the plan's limits: a band from 1 to 1,000,000 active students (the
-- student limit's range), whole paisa from ৳0 to ৳10,00,000.
ALTER TABLE "platform_packages"
  ADD CONSTRAINT platform_packages_names
    CHECK (char_length(name_bn) BETWEEN 1 AND 60 AND name_bn = btrim(name_bn)
       AND char_length(name_en) BETWEEN 1 AND 60 AND name_en = btrim(name_en)),
  ADD CONSTRAINT platform_packages_modules
    CHECK (modules IS NOT NULL AND NOT ('CORE' = ANY (modules))),
  ADD CONSTRAINT platform_packages_sort CHECK (sort_order >= 0);
ALTER TABLE "platform_package_bands"
  ADD CONSTRAINT platform_package_bands_up_to
    CHECK (up_to_students IS NULL OR up_to_students BETWEEN 1 AND 1000000),
  ADD CONSTRAINT platform_package_bands_price CHECK (price_paisa BETWEEN 0 AND 100000000);
ALTER TABLE "tenant_package_bands"
  ADD CONSTRAINT tenant_package_bands_up_to
    CHECK (up_to_students IS NULL OR up_to_students BETWEEN 1 AND 1000000),
  ADD CONSTRAINT tenant_package_bands_price CHECK (price_paisa BETWEEN 0 AND 100000000);
-- The copy: a package (its id) has both names; never CORE among its modules.
ALTER TABLE "tenant_subscriptions"
  ADD CONSTRAINT tenant_subscriptions_package
    CHECK ((package_id IS NULL) = (package_name_bn IS NULL)
       AND (package_id IS NULL) = (package_name_en IS NULL)
       AND (package_name_bn IS NULL OR char_length(package_name_bn) BETWEEN 1 AND 60)
       AND (package_name_en IS NULL OR char_length(package_name_en) BETWEEN 1 AND 60)
       AND package_modules IS NOT NULL AND NOT ('CORE' = ANY (package_modules))),
  -- On PACKAGE pricing the institute has a package.
  ADD CONSTRAINT tenant_subscriptions_package_pricing
    CHECK (pricing <> 'PACKAGE' OR package_id IS NOT NULL);
-- A PACKAGE line names its package and band; no other line does.
ALTER TABLE "platform_invoice_lines"
  ADD CONSTRAINT platform_invoice_lines_package
    CHECK (CASE WHEN kind = 'PACKAGE'
                THEN package_name_bn IS NOT NULL AND package_name_en IS NOT NULL
                     AND band_from_students >= 0
                     AND (band_to_students IS NULL OR band_to_students >= band_from_students)
                ELSE package_name_bn IS NULL AND package_name_en IS NULL
                     AND band_from_students IS NULL AND band_to_students IS NULL END);

-- ─────────────────────────── The list: grants ───────────────────────────
REVOKE ALL ON platform_packages, platform_package_bands FROM PUBLIC;
-- Only the platform functions read and write them (platform_list_packages, platform_create_package,
-- platform_update_package, platform_order_packages; the plan's functions copy from them). A package
-- is never deleted; a package's bands are replaced whole.
GRANT SELECT, INSERT, UPDATE ON platform_packages TO jantrik_platform;
GRANT SELECT, INSERT, DELETE ON platform_package_bands TO jantrik_platform;

-- ─────────────────────────── tenant_package_bands: RLS and grants ───────────────────────────
ALTER TABLE tenant_package_bands ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_package_bands FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenant_package_bands
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
-- The institute reads its own bands (step 5's /billing); it never writes them.
GRANT SELECT ON tenant_package_bands TO jantrik_app;
-- The platform functions (owned by jantrik_platform) read and write every institute's, as they do
-- tenant_module_prices; a new copy replaces the old one whole (DELETE), never an UPDATE.
GRANT SELECT, INSERT, DELETE ON tenant_package_bands TO jantrik_platform;
CREATE POLICY platform_read ON tenant_package_bands FOR SELECT TO jantrik_platform USING (true);
CREATE POLICY platform_insert ON tenant_package_bands FOR INSERT TO jantrik_platform
  WITH CHECK (true);
CREATE POLICY platform_delete ON tenant_package_bands FOR DELETE TO jantrik_platform USING (true);
