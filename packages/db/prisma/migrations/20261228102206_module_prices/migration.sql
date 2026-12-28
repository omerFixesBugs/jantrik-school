-- Module prices as rows and the monthly minimum (self-serve step 2b, docs/plans/self-serve-saas.md
-- → "4a as built: prices and the minimum (2b)", SS-2b; the backlog's S3 item, Tier C). The tables
-- and columns; the platform functions that use them are 20261228102300_platform_module_prices,
-- and the copy of the old prices 20261228102400_module_prices_copy_existing.
--   * platform_module_prices (SS-2b.1): the list price of every module (CORE included), paisa per
--     active student per month. A global platform table, as platform_settings: it belongs to no
--     institute (Jantrik's price list), so no tenant_id and no RLS; grants protect it, and only
--     jantrik_platform (the owner of the platform functions) has any. A row of 0 for every key: no
--     price is written in code (the owner, 28 Dec 2026); a missing row counts as 0.
--   * platform_settings.monthly_minimum_paisa (SS-2b.2): the list's monthly minimum, 0.
--   * tenant_module_prices (SS-2b.3): the institute's own price of each module, copied from the
--     list or set by a platform admin with the plan. A tenant table: forced RLS, the institute
--     reads its own (as tenant_subscriptions), only the platform functions write; no DELETE for
--     anyone (billing history: a price is changed, never removed).
--   * tenant_subscriptions.minimum_paisa (SS-2b.3): the institute's monthly minimum, 0.
--   * platform_invoice_lines.module_key (SS-2b.5): which module a MODULE line bills, set exactly
--     when the kind is MODULE.
-- The four old price columns of tenant_subscriptions stay, unread and unwritten, until they are
-- dropped one release later (docs/backlog.md).

-- AlterTable
ALTER TABLE "platform_invoice_lines" ADD COLUMN     "module_key" "module_key";

-- AlterTable
ALTER TABLE "platform_settings" ADD COLUMN     "monthly_minimum_paisa" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "tenant_subscriptions" ADD COLUMN     "minimum_paisa" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "tenant_module_prices" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "module_key" "module_key" NOT NULL,
    "unit_paisa" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_module_prices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_module_prices" (
    "module_key" "module_key" NOT NULL,
    "unit_paisa" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by_id" UUID,

    CONSTRAINT "platform_module_prices_pkey" PRIMARY KEY ("module_key")
);

-- CreateIndex
CREATE UNIQUE INDEX "tenant_module_prices_tenant_id_module_key_key" ON "tenant_module_prices"("tenant_id", "module_key");

-- AddForeignKey
ALTER TABLE "tenant_module_prices" ADD CONSTRAINT "tenant_module_prices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_module_prices" ADD CONSTRAINT "platform_module_prices_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "platform_admins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─────────────────────────── Constraints ───────────────────────────
-- Prices as the plan's have always been: whole paisa, ৳0 to ৳10,00,000.
ALTER TABLE "platform_module_prices"
  ADD CONSTRAINT platform_module_prices_unit CHECK (unit_paisa BETWEEN 0 AND 100000000);
ALTER TABLE "tenant_module_prices"
  ADD CONSTRAINT tenant_module_prices_unit CHECK (unit_paisa BETWEEN 0 AND 100000000);
ALTER TABLE "platform_settings"
  ADD CONSTRAINT platform_settings_monthly_minimum
    CHECK (monthly_minimum_paisa BETWEEN 0 AND 100000000);
ALTER TABLE "tenant_subscriptions"
  ADD CONSTRAINT tenant_subscriptions_minimum CHECK (minimum_paisa BETWEEN 0 AND 100000000);
ALTER TABLE "platform_invoice_lines"
  ADD CONSTRAINT platform_invoice_lines_module CHECK ((kind = 'MODULE') = (module_key IS NOT NULL));

-- ─────────────────────────── The list: grants and its rows ───────────────────────────
REVOKE ALL ON platform_module_prices FROM PUBLIC;
-- Only the platform functions read and set it (platform_get_settings, platform_set_module_prices).
GRANT SELECT, INSERT, UPDATE ON platform_module_prices TO jantrik_platform;
-- Every key at 0: free until a platform admin sets a price.
INSERT INTO platform_module_prices (module_key) SELECT unnest(enum_range(NULL::module_key));

-- ─────────────────────────── tenant_module_prices: RLS and grants ───────────────────────────
ALTER TABLE tenant_module_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_module_prices FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenant_module_prices
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
-- The institute reads its own prices (step 5's /billing); it never writes them.
GRANT SELECT ON tenant_module_prices TO jantrik_app;
-- The platform functions (owned by jantrik_platform) read and write every institute's, as they do
-- tenant_subscriptions; no DELETE.
GRANT SELECT, INSERT, UPDATE ON tenant_module_prices TO jantrik_platform;
CREATE POLICY platform_read ON tenant_module_prices FOR SELECT TO jantrik_platform USING (true);
CREATE POLICY platform_insert ON tenant_module_prices FOR INSERT TO jantrik_platform
  WITH CHECK (true);
CREATE POLICY platform_update ON tenant_module_prices FOR UPDATE TO jantrik_platform
  USING (true) WITH CHECK (true);
