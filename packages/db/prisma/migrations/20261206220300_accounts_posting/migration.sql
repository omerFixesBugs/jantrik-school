-- Build program item 3b (docs/accounts.md → Posting, Tier C): the fees' and the donations' money
-- posted into the books. Two tenant tables (what became of each money event; where the money
-- goes) and the posting's cursor on accounts_settings. The reversal rule (a source's void posts the
-- exact mirror of its live posted voucher, once) is 3a's (vouchers_check, AC-31).
--
-- Edited in place before merge (review round 2 of #80): the held reasons CASH_LOW → BOOK_LOW
-- (every cash or bank account, 3a's AC-27) and RESTRICTED added. A database that applied an
-- earlier version of this migration must be recreated (never applied outside a branch's
-- scratch databases).

-- CreateEnum
CREATE TYPE "posting_status" AS ENUM ('POSTED', 'SKIPPED', 'HELD');

-- CreateEnum
CREATE TYPE "posting_map_kind" AS ENUM ('FEE_HEAD', 'FEE_FINES', 'METHOD', 'DONATION_FUND');

-- AlterTable
ALTER TABLE "accounts_settings" ADD COLUMN     "posting_cursor" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "accounts_postings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "source_key" TEXT NOT NULL,
    "event_day" DATE NOT NULL,
    "amount_paisa" INTEGER NOT NULL,
    "status" "posting_status" NOT NULL,
    "voucher_id" UUID,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounts_postings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounts_posting_maps" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" "posting_map_kind" NOT NULL,
    "fee_head_id" UUID,
    "donation_fund_id" UUID,
    "method" TEXT,
    "account_id" UUID NOT NULL,
    "fund_id" UUID,
    "payout_account_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounts_posting_maps_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "accounts_postings_tenant_id_status_idx" ON "accounts_postings"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_postings_tenant_id_id_key" ON "accounts_postings"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_postings_tenant_id_source_key_key" ON "accounts_postings"("tenant_id", "source_key");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_postings_tenant_id_voucher_id_key" ON "accounts_postings"("tenant_id", "voucher_id");

-- CreateIndex
CREATE INDEX "accounts_posting_maps_tenant_id_account_id_idx" ON "accounts_posting_maps"("tenant_id", "account_id");

-- CreateIndex
CREATE INDEX "accounts_posting_maps_tenant_id_payout_account_id_idx" ON "accounts_posting_maps"("tenant_id", "payout_account_id");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_posting_maps_tenant_id_id_key" ON "accounts_posting_maps"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_posting_maps_fee_head" ON "accounts_posting_maps"("tenant_id", "fee_head_id") WHERE (kind = 'FEE_HEAD'::posting_map_kind);

-- CreateIndex
CREATE UNIQUE INDEX "accounts_posting_maps_fines" ON "accounts_posting_maps"("tenant_id") WHERE (kind = 'FEE_FINES'::posting_map_kind);

-- CreateIndex
CREATE UNIQUE INDEX "accounts_posting_maps_method" ON "accounts_posting_maps"("tenant_id", "method") WHERE (kind = 'METHOD'::posting_map_kind);

-- CreateIndex
CREATE UNIQUE INDEX "accounts_posting_maps_donation_fund" ON "accounts_posting_maps"("tenant_id", "donation_fund_id") WHERE (kind = 'DONATION_FUND'::posting_map_kind);

-- CreateIndex
CREATE UNIQUE INDEX "accounts_posting_maps_fund_link" ON "accounts_posting_maps"("tenant_id", "fund_id") WHERE (kind = 'DONATION_FUND'::posting_map_kind);

-- AddForeignKey
ALTER TABLE "accounts_postings" ADD CONSTRAINT "accounts_postings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounts_postings" ADD CONSTRAINT "accounts_postings_tenant_id_voucher_id_fkey" FOREIGN KEY ("tenant_id", "voucher_id") REFERENCES "vouchers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounts_posting_maps" ADD CONSTRAINT "accounts_posting_maps_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounts_posting_maps" ADD CONSTRAINT "accounts_posting_maps_tenant_id_fee_head_id_fkey" FOREIGN KEY ("tenant_id", "fee_head_id") REFERENCES "fee_heads"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounts_posting_maps" ADD CONSTRAINT "accounts_posting_maps_tenant_id_donation_fund_id_fkey" FOREIGN KEY ("tenant_id", "donation_fund_id") REFERENCES "donation_funds"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounts_posting_maps" ADD CONSTRAINT "accounts_posting_maps_tenant_id_account_id_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounts_posting_maps" ADD CONSTRAINT "accounts_posting_maps_tenant_id_fund_id_fkey" FOREIGN KEY ("tenant_id", "fund_id") REFERENCES "account_funds"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounts_posting_maps" ADD CONSTRAINT "accounts_posting_maps_tenant_id_payout_account_id_fkey" FOREIGN KEY ("tenant_id", "payout_account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───────────────────────────── Checks ─────────────────────────────
ALTER TABLE accounts_postings
  ADD CONSTRAINT accounts_postings_source_key CHECK (
    source_key ~ '^[a-z][a-z-]{1,39}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  ADD CONSTRAINT accounts_postings_amount CHECK (amount_paisa > 0),
  ADD CONSTRAINT accounts_postings_voucher CHECK ((status = 'POSTED') = (voucher_id IS NOT NULL)),
  ADD CONSTRAINT accounts_postings_reason CHECK (
    (status = 'POSTED' AND reason IS NULL)
    OR (status = 'SKIPPED' AND reason IS NOT NULL AND reason IN ('VOIDED', 'BEFORE_START'))
    OR (status = 'HELD' AND reason IS NOT NULL
        AND reason IN ('LOCKED', 'FUND_BALANCE_LOW', 'BOOK_LOW', 'RESTRICTED', 'MAPPING', 'ERROR')));

ALTER TABLE accounts_posting_maps
  ADD CONSTRAINT accounts_posting_maps_method_name CHECK (
    method IS NULL
    OR method IN ('CASH', 'BKASH', 'NAGAD', 'ROCKET', 'CARD', 'OTHER_ONLINE', 'BANK', 'OTHER', 'GATEWAY')),
  ADD CONSTRAINT accounts_posting_maps_shape CHECK (
    (kind = 'FEE_HEAD' AND fee_head_id IS NOT NULL AND donation_fund_id IS NULL AND method IS NULL
       AND fund_id IS NOT NULL AND payout_account_id IS NULL)
    OR (kind = 'FEE_FINES' AND fee_head_id IS NULL AND donation_fund_id IS NULL AND method IS NULL
       AND fund_id IS NOT NULL AND payout_account_id IS NULL)
    OR (kind = 'METHOD' AND fee_head_id IS NULL AND donation_fund_id IS NULL AND method IS NOT NULL
       AND fund_id IS NULL AND payout_account_id IS NULL)
    OR (kind = 'DONATION_FUND' AND fee_head_id IS NULL AND donation_fund_id IS NOT NULL
       AND method IS NULL AND fund_id IS NOT NULL AND payout_account_id IS NOT NULL));

-- ───────────────────────────── RLS ─────────────────────────────
ALTER TABLE accounts_postings ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts_postings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON accounts_postings
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE accounts_posting_maps ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts_posting_maps FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON accounts_posting_maps
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- No DELETE on either (history; a donation fund's link to its fund in the books is permanent).
-- A posting row changes only while HELD (trigger); a map's kind and source never change.
GRANT SELECT, INSERT ON accounts_postings TO jantrik_app;
GRANT UPDATE (status, voucher_id, reason, updated_at) ON accounts_postings TO jantrik_app;
GRANT SELECT, INSERT ON accounts_posting_maps TO jantrik_app;
GRANT UPDATE (account_id, fund_id, payout_account_id, updated_at) ON accounts_posting_maps TO jantrik_app;
GRANT UPDATE (posting_cursor) ON accounts_settings TO jantrik_app;

-- ───────────────────────────── Triggers ─────────────────────────────
-- A posting row is final once POSTED or SKIPPED; a HELD one becomes POSTED, SKIPPED or HELD again
-- (another reason). A POSTED row names the voucher written for its own source key.
CREATE FUNCTION accounts_postings_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status <> 'HELD' THEN
      RAISE EXCEPTION 'POSTING_FINAL: a posted or skipped money event never changes'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id
       OR NEW.source_key IS DISTINCT FROM OLD.source_key OR NEW.event_day IS DISTINCT FROM OLD.event_day
       OR NEW.amount_paisa IS DISTINCT FROM OLD.amount_paisa THEN
      RAISE EXCEPTION 'POSTING_FIXED: a posting''s source, day and amount never change'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.voucher_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.vouchers v
       WHERE v.tenant_id = NEW.tenant_id AND v.id = NEW.voucher_id AND v.source_key = NEW.source_key) THEN
    RAISE EXCEPTION 'POSTING_VOUCHER: a posting names the voucher of its own source key'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION accounts_postings_guard() FROM PUBLIC;
CREATE TRIGGER accounts_postings_guard
  BEFORE INSERT OR UPDATE ON accounts_postings
  FOR EACH ROW EXECUTE FUNCTION accounts_postings_guard();

-- A map's kind and source never change; a donation fund's fund in the books never changes.
CREATE FUNCTION accounts_posting_maps_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.fee_head_id IS DISTINCT FROM OLD.fee_head_id
     OR NEW.donation_fund_id IS DISTINCT FROM OLD.donation_fund_id
     OR NEW.method IS DISTINCT FROM OLD.method
     OR (OLD.kind = 'DONATION_FUND' AND NEW.fund_id IS DISTINCT FROM OLD.fund_id) THEN
    RAISE EXCEPTION 'POSTING_MAP_FIXED: a map''s source, and a donation fund''s fund, never change'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION accounts_posting_maps_guard() FROM PUBLIC;
CREATE TRIGGER accounts_posting_maps_guard
  BEFORE UPDATE ON accounts_posting_maps
  FOR EACH ROW EXECUTE FUNCTION accounts_posting_maps_guard();

-- The books' start moves only while no live voucher exists (as in 3a); when it moves, the posting
-- looks at every money event again (its cursor is cleared).
CREATE OR REPLACE FUNCTION accounts_settings_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'ACCOUNTS_SETTINGS_FIXED: the settings'' institute never changes'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.books_start_date IS DISTINCT FROM OLD.books_start_date THEN
    IF EXISTS (SELECT 1 FROM public.vouchers v
               WHERE v.tenant_id = OLD.tenant_id AND v.status = 'ACTIVE') THEN
      RAISE EXCEPTION 'ACCOUNTS_START_FIXED: the books'' start moves only while no voucher is live'
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.posting_cursor := NULL;
  END IF;
  RETURN NEW;
END
$$;
