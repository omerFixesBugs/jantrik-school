-- CreateEnum
CREATE TYPE "donation_fund_kind" AS ENUM ('ZAKAT', 'LILLAH', 'SADAQAH', 'GENERAL', 'CONSTRUCTION', 'HIDES', 'OTHER');

-- CreateEnum
CREATE TYPE "donation_method" AS ENUM ('CASH', 'BKASH', 'NAGAD', 'BANK', 'OTHER');

-- CreateEnum
CREATE TYPE "donation_entry_status" AS ENUM ('ACTIVE', 'VOID');

-- CreateTable
CREATE TABLE "donation_funds" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" "donation_fund_kind" NOT NULL,
    "name_bn" TEXT NOT NULL,
    "name_en" TEXT,
    "receipt_prefix" TEXT NOT NULL,
    "restricted" BOOLEAN NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "donation_funds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "donors" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "address" TEXT,
    "note" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "donors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "donation_receipt_counters" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "fund_id" UUID NOT NULL,
    "year" INTEGER NOT NULL,
    "next_value" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "donation_receipt_counters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "donations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "fund_id" UUID NOT NULL,
    "donor_id" UUID,
    "amount_paisa" INTEGER NOT NULL,
    "method" "donation_method" NOT NULL,
    "reference" TEXT,
    "received_on" DATE NOT NULL,
    "receipt_year" INTEGER NOT NULL,
    "receipt_no" INTEGER NOT NULL,
    "note" TEXT,
    "collected_by_id" UUID NOT NULL,
    "client_request_id" UUID NOT NULL,
    "status" "donation_entry_status" NOT NULL DEFAULT 'ACTIVE',
    "voided_at" TIMESTAMPTZ(3),
    "voided_by_id" UUID,
    "void_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "donations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fund_disbursements" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "fund_id" UUID NOT NULL,
    "amount_paisa" INTEGER NOT NULL,
    "paid_on" DATE NOT NULL,
    "purpose" TEXT NOT NULL,
    "student_id" UUID,
    "beneficiary_name" TEXT,
    "note" TEXT,
    "recorded_by_id" UUID NOT NULL,
    "client_request_id" UUID NOT NULL,
    "status" "donation_entry_status" NOT NULL DEFAULT 'ACTIVE',
    "voided_at" TIMESTAMPTZ(3),
    "voided_by_id" UUID,
    "void_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fund_disbursements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fund_transfers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "from_fund_id" UUID NOT NULL,
    "to_fund_id" UUID NOT NULL,
    "amount_paisa" INTEGER NOT NULL,
    "transferred_on" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "recorded_by_id" UUID NOT NULL,
    "client_request_id" UUID NOT NULL,
    "status" "donation_entry_status" NOT NULL DEFAULT 'ACTIVE',
    "voided_at" TIMESTAMPTZ(3),
    "voided_by_id" UUID,
    "void_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fund_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "donation_funds_tenant_id_id_key" ON "donation_funds"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "donation_funds_tenant_id_receipt_prefix_key" ON "donation_funds"("tenant_id", "receipt_prefix");

-- CreateIndex
CREATE UNIQUE INDEX "donation_funds_active_name" ON "donation_funds"("tenant_id", "name_bn") WHERE (is_active);

-- CreateIndex
CREATE INDEX "donors_tenant_id_phone_idx" ON "donors"("tenant_id", "phone");

-- CreateIndex
CREATE UNIQUE INDEX "donors_tenant_id_id_key" ON "donors"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "donation_receipt_counters_tenant_id_id_key" ON "donation_receipt_counters"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "donation_receipt_counters_tenant_id_fund_id_year_key" ON "donation_receipt_counters"("tenant_id", "fund_id", "year");

-- CreateIndex
CREATE INDEX "donations_tenant_id_received_on_idx" ON "donations"("tenant_id", "received_on");

-- CreateIndex
CREATE INDEX "donations_tenant_id_fund_id_status_idx" ON "donations"("tenant_id", "fund_id", "status");

-- CreateIndex
CREATE INDEX "donations_tenant_id_donor_id_idx" ON "donations"("tenant_id", "donor_id");

-- CreateIndex
CREATE UNIQUE INDEX "donations_tenant_id_id_key" ON "donations"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "donations_tenant_id_fund_id_receipt_year_receipt_no_key" ON "donations"("tenant_id", "fund_id", "receipt_year", "receipt_no");

-- CreateIndex
CREATE UNIQUE INDEX "donations_tenant_id_client_request_id_key" ON "donations"("tenant_id", "client_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "donations_live_trx" ON "donations"("tenant_id", "method", "reference") WHERE ((status = 'ACTIVE'::donation_entry_status) AND (method = ANY (ARRAY['BKASH'::donation_method, 'NAGAD'::donation_method])));

-- CreateIndex
CREATE INDEX "fund_disbursements_tenant_id_fund_id_status_idx" ON "fund_disbursements"("tenant_id", "fund_id", "status");

-- CreateIndex
CREATE INDEX "fund_disbursements_tenant_id_paid_on_idx" ON "fund_disbursements"("tenant_id", "paid_on");

-- CreateIndex
CREATE INDEX "fund_disbursements_tenant_id_student_id_idx" ON "fund_disbursements"("tenant_id", "student_id");

-- CreateIndex
CREATE UNIQUE INDEX "fund_disbursements_tenant_id_id_key" ON "fund_disbursements"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fund_disbursements_tenant_id_client_request_id_key" ON "fund_disbursements"("tenant_id", "client_request_id");

-- CreateIndex
CREATE INDEX "fund_transfers_tenant_id_from_fund_id_status_idx" ON "fund_transfers"("tenant_id", "from_fund_id", "status");

-- CreateIndex
CREATE INDEX "fund_transfers_tenant_id_to_fund_id_status_idx" ON "fund_transfers"("tenant_id", "to_fund_id", "status");

-- CreateIndex
CREATE INDEX "fund_transfers_tenant_id_transferred_on_idx" ON "fund_transfers"("tenant_id", "transferred_on");

-- CreateIndex
CREATE UNIQUE INDEX "fund_transfers_tenant_id_id_key" ON "fund_transfers"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fund_transfers_tenant_id_client_request_id_key" ON "fund_transfers"("tenant_id", "client_request_id");

-- AddForeignKey
ALTER TABLE "donation_funds" ADD CONSTRAINT "donation_funds_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_funds" ADD CONSTRAINT "donation_funds_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donors" ADD CONSTRAINT "donors_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donors" ADD CONSTRAINT "donors_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_receipt_counters" ADD CONSTRAINT "donation_receipt_counters_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_receipt_counters" ADD CONSTRAINT "donation_receipt_counters_tenant_id_fund_id_fkey" FOREIGN KEY ("tenant_id", "fund_id") REFERENCES "donation_funds"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donations" ADD CONSTRAINT "donations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donations" ADD CONSTRAINT "donations_tenant_id_fund_id_fkey" FOREIGN KEY ("tenant_id", "fund_id") REFERENCES "donation_funds"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donations" ADD CONSTRAINT "donations_tenant_id_donor_id_fkey" FOREIGN KEY ("tenant_id", "donor_id") REFERENCES "donors"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donations" ADD CONSTRAINT "donations_collected_by_id_fkey" FOREIGN KEY ("collected_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donations" ADD CONSTRAINT "donations_voided_by_id_fkey" FOREIGN KEY ("voided_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fund_disbursements" ADD CONSTRAINT "fund_disbursements_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fund_disbursements" ADD CONSTRAINT "fund_disbursements_tenant_id_fund_id_fkey" FOREIGN KEY ("tenant_id", "fund_id") REFERENCES "donation_funds"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fund_disbursements" ADD CONSTRAINT "fund_disbursements_tenant_id_student_id_fkey" FOREIGN KEY ("tenant_id", "student_id") REFERENCES "students"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fund_disbursements" ADD CONSTRAINT "fund_disbursements_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fund_disbursements" ADD CONSTRAINT "fund_disbursements_voided_by_id_fkey" FOREIGN KEY ("voided_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_tenant_id_from_fund_id_fkey" FOREIGN KEY ("tenant_id", "from_fund_id") REFERENCES "donation_funds"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_tenant_id_to_fund_id_fkey" FOREIGN KEY ("tenant_id", "to_fund_id") REFERENCES "donation_funds"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_voided_by_id_fkey" FOREIGN KEY ("voided_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ───────────── Hand-written: RLS, grants, CHECKs and fund separation (docs/donations.md) ─────────────
-- Money rules as fees (docs/fees.md): integer paisa, gap-free receipts, void instead of delete.
-- Fund separation is the database's own (review focus 1): the triggers below refuse a transfer out
-- of a restricted fund, a restricted disbursement without a beneficiary, lifting a restriction or
-- changing a fund's kind or prefix, and any entry or void that would take a fund below zero. Every
-- CHECK tests nullable columns with IS [NOT] NULL first (a NULL CHECK passes).

-- ───────────────────────────── RLS ─────────────────────────────
ALTER TABLE donation_funds ENABLE ROW LEVEL SECURITY;
ALTER TABLE donation_funds FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON donation_funds
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE donors ENABLE ROW LEVEL SECURITY;
ALTER TABLE donors FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON donors
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE donation_receipt_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE donation_receipt_counters FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON donation_receipt_counters
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE donations ENABLE ROW LEVEL SECURITY;
ALTER TABLE donations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON donations
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE fund_disbursements ENABLE ROW LEVEL SECURITY;
ALTER TABLE fund_disbursements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fund_disbursements
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE fund_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE fund_transfers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fund_transfers
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- No DELETE anywhere: funds and donors carry history, counters would reuse receipt numbers, and
-- money is voided, never deleted. A fund's kind and prefix and a donor's institute never change.
GRANT SELECT, INSERT ON donation_funds TO jantrik_app;
GRANT UPDATE (name_bn, name_en, restricted, is_active, sort_order, updated_at)
  ON donation_funds TO jantrik_app;
GRANT SELECT, INSERT ON donors TO jantrik_app;
GRANT UPDATE (name, phone, address, note, updated_at) ON donors TO jantrik_app;
GRANT SELECT, INSERT ON donation_receipt_counters TO jantrik_app;
GRANT UPDATE (next_value, updated_at) ON donation_receipt_counters TO jantrik_app;
-- Money rows: the only change is a void (these columns, once: trigger).
GRANT SELECT, INSERT ON donations, fund_disbursements, fund_transfers TO jantrik_app;
GRANT UPDATE (status, voided_at, voided_by_id, void_reason, updated_at) ON donations TO jantrik_app;
GRANT UPDATE (status, voided_at, voided_by_id, void_reason, updated_at)
  ON fund_disbursements TO jantrik_app;
GRANT UPDATE (status, voided_at, voided_by_id, void_reason, updated_at)
  ON fund_transfers TO jantrik_app;

-- ───────────────────────────── CHECKs ─────────────────────────────
-- Hidden characters (controls, separators, bidi marks, the byte order mark) are refused in names,
-- purposes and notes; Bangla's zero-width joiners are allowed (as the band names, 1a).
ALTER TABLE donation_funds
  ADD CONSTRAINT donation_funds_names CHECK (
    char_length(name_bn) BETWEEN 1 AND 80
    AND name_bn !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]'
    AND (name_en IS NULL OR (char_length(name_en) BETWEEN 1 AND 80
      AND name_en !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]'))),
  ADD CONSTRAINT donation_funds_receipt_prefix CHECK (receipt_prefix ~ '^[A-Z]{1,4}$'),
  -- MD-4: zakat and lillah are always restricted.
  ADD CONSTRAINT donation_funds_restricted_kinds CHECK (restricted OR kind NOT IN ('ZAKAT', 'LILLAH')),
  ADD CONSTRAINT donation_funds_sort_order CHECK (sort_order BETWEEN 0 AND 9999);

ALTER TABLE donors
  ADD CONSTRAINT donors_name CHECK (
    char_length(name) BETWEEN 1 AND 120
    AND name !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]'),
  ADD CONSTRAINT donors_phone CHECK (phone IS NULL OR phone ~ '^\+8801[3-9][0-9]{8}$'),
  ADD CONSTRAINT donors_address CHECK (address IS NULL OR (char_length(address) BETWEEN 1 AND 200
    AND address !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]')),
  ADD CONSTRAINT donors_note CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 300
    AND note !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]'));

ALTER TABLE donation_receipt_counters
  ADD CONSTRAINT donation_receipt_counters_year_range CHECK (year BETWEEN 2000 AND 2200),
  ADD CONSTRAINT donation_receipt_counters_next_positive CHECK (next_value >= 1);

ALTER TABLE donations
  -- ৳1 crore at most in one donation (as a fee payment).
  ADD CONSTRAINT donations_amount CHECK (amount_paisa BETWEEN 1 AND 1000000000),
  ADD CONSTRAINT donations_receipt_no CHECK (receipt_no >= 1),
  ADD CONSTRAINT donations_receipt_year CHECK (receipt_year = EXTRACT(YEAR FROM received_on)::int),
  -- Cash has no reference; bKash and Nagad name their TrxID (MD-17).
  ADD CONSTRAINT donations_reference CHECK (
    (reference IS NULL OR reference ~ '^[A-Z0-9-]{3,30}$')
    AND (method <> 'CASH' OR reference IS NULL)
    AND (method NOT IN ('BKASH', 'NAGAD') OR reference IS NOT NULL)),
  ADD CONSTRAINT donations_note CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 300
    AND note !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]')),
  ADD CONSTRAINT donations_void CHECK (
    (status = 'ACTIVE' AND voided_at IS NULL AND voided_by_id IS NULL AND void_reason IS NULL)
    OR (status = 'VOID' AND voided_at IS NOT NULL AND voided_by_id IS NOT NULL
        AND void_reason IS NOT NULL AND char_length(btrim(void_reason)) BETWEEN 3 AND 500
        AND void_reason !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]'));

ALTER TABLE fund_disbursements
  ADD CONSTRAINT fund_disbursements_amount CHECK (amount_paisa BETWEEN 1 AND 1000000000),
  ADD CONSTRAINT fund_disbursements_purpose CHECK (
    char_length(purpose) BETWEEN 1 AND 200
    AND purpose !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]'),
  ADD CONSTRAINT fund_disbursements_beneficiary_name CHECK (
    beneficiary_name IS NULL OR (char_length(beneficiary_name) BETWEEN 1 AND 120
    AND beneficiary_name !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]')),
  -- A student or a typed name, never both.
  ADD CONSTRAINT fund_disbursements_one_beneficiary CHECK (student_id IS NULL OR beneficiary_name IS NULL),
  ADD CONSTRAINT fund_disbursements_note CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 300
    AND note !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]')),
  ADD CONSTRAINT fund_disbursements_void CHECK (
    (status = 'ACTIVE' AND voided_at IS NULL AND voided_by_id IS NULL AND void_reason IS NULL)
    OR (status = 'VOID' AND voided_at IS NOT NULL AND voided_by_id IS NOT NULL
        AND void_reason IS NOT NULL AND char_length(btrim(void_reason)) BETWEEN 3 AND 500
        AND void_reason !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]'));

ALTER TABLE fund_transfers
  ADD CONSTRAINT fund_transfers_amount CHECK (amount_paisa BETWEEN 1 AND 1000000000),
  ADD CONSTRAINT fund_transfers_two_funds CHECK (from_fund_id <> to_fund_id),
  ADD CONSTRAINT fund_transfers_reason CHECK (
    char_length(btrim(reason)) BETWEEN 3 AND 500
    AND reason !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]'),
  ADD CONSTRAINT fund_transfers_void CHECK (
    (status = 'ACTIVE' AND voided_at IS NULL AND voided_by_id IS NULL AND void_reason IS NULL)
    OR (status = 'VOID' AND voided_at IS NOT NULL AND voided_by_id IS NOT NULL
        AND void_reason IS NOT NULL AND char_length(btrim(void_reason)) BETWEEN 3 AND 500
        AND void_reason !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]'));

-- ───────────────────────────── Balances ─────────────────────────────
-- The one definition of a fund's balance (MD-22): live donations − live disbursements + live
-- transfers in − live transfers out. Invoker: RLS applies, so another institute's fund is 0. The
-- API's figures and the triggers below all call it.
CREATE FUNCTION donation_fund_balance(p_fund uuid) RETURNS bigint
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce((SELECT sum(amount_paisa) FROM public.donations
                   WHERE fund_id = p_fund AND status = 'ACTIVE'), 0)
       - coalesce((SELECT sum(amount_paisa) FROM public.fund_disbursements
                   WHERE fund_id = p_fund AND status = 'ACTIVE'), 0)
       + coalesce((SELECT sum(amount_paisa) FROM public.fund_transfers
                   WHERE to_fund_id = p_fund AND status = 'ACTIVE'), 0)
       - coalesce((SELECT sum(amount_paisa) FROM public.fund_transfers
                   WHERE from_fund_id = p_fund AND status = 'ACTIVE'), 0)
$$;
REVOKE ALL ON FUNCTION donation_fund_balance(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION donation_fund_balance(uuid) TO jantrik_app;

-- MD-13: a fund never goes below zero. The fund's row is locked first, so two debits of one fund
-- queue here; the balance is then read in a new statement (READ COMMITTED), which sees what the
-- other transaction committed. The service takes the same lock earlier and checks first, so this
-- is the safety net, not the usual path.
CREATE FUNCTION donation_fund_require_balance(p_fund uuid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM public.donation_funds WHERE id = p_fund FOR UPDATE;
  IF public.donation_fund_balance(p_fund) < 0 THEN
    RAISE EXCEPTION 'DONATION_FUND_BALANCE_LOW: this would take the fund below zero'
      USING ERRCODE = 'check_violation';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION donation_fund_require_balance(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION donation_fund_require_balance(uuid) TO jantrik_app;

-- ───────────────────────────── Triggers ─────────────────────────────
-- Plain (invoker) plpgsql with a pinned search_path: RLS applies inside them. No context call, so
-- no per-row signature check.

-- A fund's kind, prefix, institute and creator never change; a restriction is never lifted (MD-4),
-- for every role, the owner's too.
CREATE FUNCTION donation_funds_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.receipt_prefix IS DISTINCT FROM OLD.receipt_prefix
     OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id THEN
    RAISE EXCEPTION 'DONATION_FUND_FIXED: a fund''s kind and receipt prefix never change'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.restricted AND NOT NEW.restricted THEN
    RAISE EXCEPTION 'DONATION_FUND_RESTRICTION_PERMANENT: a restricted fund stays restricted'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION donation_funds_guard() FROM PUBLIC;
CREATE TRIGGER donation_funds_guard
  BEFORE UPDATE ON donation_funds
  FOR EACH ROW EXECUTE FUNCTION donation_funds_guard();

-- Every money row is created live. A transfer never leaves a restricted fund (review focus 1);
-- a restricted fund's disbursement names its beneficiary (MD-12). The fund's row is locked FOR
-- UPDATE (the same lock as the balance check after the insert, so two writers never deadlock on a
-- share lock), which also orders this against a concurrent "make restricted".
CREATE FUNCTION donation_entries_insert_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_restricted boolean;
BEGIN
  IF NEW.status IS DISTINCT FROM 'ACTIVE' OR NEW.voided_at IS NOT NULL
     OR NEW.voided_by_id IS NOT NULL OR NEW.void_reason IS NOT NULL THEN
    RAISE EXCEPTION 'DONATION_ENTRY_CREATED_LIVE: an entry is created live, never void'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_TABLE_NAME = 'fund_transfers' THEN
    SELECT restricted INTO v_restricted FROM public.donation_funds
    WHERE id = NEW.from_fund_id FOR UPDATE;
    IF v_restricted THEN
      RAISE EXCEPTION 'DONATION_FUND_RESTRICTED: nothing is ever transferred out of a restricted fund'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF TG_TABLE_NAME = 'fund_disbursements' THEN
    SELECT restricted INTO v_restricted FROM public.donation_funds
    WHERE id = NEW.fund_id FOR UPDATE;
    IF v_restricted AND NEW.student_id IS NULL AND NEW.beneficiary_name IS NULL THEN
      RAISE EXCEPTION 'DONATION_BENEFICIARY_REQUIRED: a restricted fund pays a named beneficiary'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION donation_entries_insert_guard() FROM PUBLIC;
CREATE TRIGGER donations_insert_guard
  BEFORE INSERT ON donations
  FOR EACH ROW EXECUTE FUNCTION donation_entries_insert_guard();
CREATE TRIGGER fund_disbursements_insert_guard
  BEFORE INSERT ON fund_disbursements
  FOR EACH ROW EXECUTE FUNCTION donation_entries_insert_guard();
CREATE TRIGGER fund_transfers_insert_guard
  BEFORE INSERT ON fund_transfers
  FOR EACH ROW EXECUTE FUNCTION donation_entries_insert_guard();

-- A void is final: ACTIVE → VOID once, and nothing but the void columns changes (not the money,
-- not the reason afterwards), for every role.
CREATE FUNCTION donation_entries_void_only() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_void_columns text[] := ARRAY['status', 'voided_at', 'voided_by_id', 'void_reason', 'updated_at'];
BEGIN
  IF OLD.status = 'ACTIVE' AND NEW.status = 'VOID'
     AND (to_jsonb(NEW) - v_void_columns) = (to_jsonb(OLD) - v_void_columns) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'DONATION_ENTRY_VOID_ONLY: an entry can only be voided, once'
    USING ERRCODE = 'check_violation';
END
$$;
REVOKE ALL ON FUNCTION donation_entries_void_only() FROM PUBLIC;
CREATE TRIGGER donations_void_only
  BEFORE UPDATE ON donations
  FOR EACH ROW EXECUTE FUNCTION donation_entries_void_only();
CREATE TRIGGER fund_disbursements_void_only
  BEFORE UPDATE ON fund_disbursements
  FOR EACH ROW EXECUTE FUNCTION donation_entries_void_only();
CREATE TRIGGER fund_transfers_void_only
  BEFORE UPDATE ON fund_transfers
  FOR EACH ROW EXECUTE FUNCTION donation_entries_void_only();

-- MD-13 and MD-14: what lowers a fund is checked after the row is written. A disbursement and a
-- transfer lower their source; the void of a donation lowers its fund, the void of a transfer its
-- destination. (A donation, and the void of a disbursement, only add.)
CREATE FUNCTION donation_entries_require_balance() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'fund_disbursements' THEN
    PERFORM public.donation_fund_require_balance(NEW.fund_id);
  ELSIF TG_TABLE_NAME = 'fund_transfers' THEN
    IF TG_OP = 'INSERT' THEN
      PERFORM public.donation_fund_require_balance(NEW.from_fund_id);
    ELSE
      PERFORM public.donation_fund_require_balance(NEW.to_fund_id);
    END IF;
  ELSIF TG_TABLE_NAME = 'donations' THEN
    PERFORM public.donation_fund_require_balance(NEW.fund_id);
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION donation_entries_require_balance() FROM PUBLIC;
CREATE TRIGGER fund_disbursements_balance
  AFTER INSERT ON fund_disbursements
  FOR EACH ROW EXECUTE FUNCTION donation_entries_require_balance();
CREATE TRIGGER fund_transfers_balance
  AFTER INSERT OR UPDATE ON fund_transfers
  FOR EACH ROW EXECUTE FUNCTION donation_entries_require_balance();
CREATE TRIGGER donations_balance
  AFTER UPDATE ON donations
  FOR EACH ROW EXECUTE FUNCTION donation_entries_require_balance();
