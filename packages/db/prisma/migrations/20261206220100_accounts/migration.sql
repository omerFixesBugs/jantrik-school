-- CreateEnum
CREATE TYPE "account_kind" AS ENUM ('ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE');

-- CreateEnum
CREATE TYPE "account_book" AS ENUM ('CASH', 'BANK');

-- CreateEnum
CREATE TYPE "voucher_type" AS ENUM ('RECEIPT', 'PAYMENT', 'CONTRA', 'JOURNAL');

-- CreateEnum
CREATE TYPE "voucher_purpose" AS ENUM ('ORDINARY', 'OPENING', 'FUND_TRANSFER');

-- CreateEnum
CREATE TYPE "voucher_side" AS ENUM ('DEBIT', 'CREDIT');

-- CreateEnum
CREATE TYPE "voucher_status" AS ENUM ('ACTIVE', 'VOID');

-- CreateTable
CREATE TABLE "accounts_settings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "books_start_date" DATE NOT NULL,
    "lock_date" DATE,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounts_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "account_groups" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name_bn" TEXT NOT NULL,
    "name_en" TEXT,
    "kind" "account_kind" NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "system_key" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "account_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name_bn" TEXT NOT NULL,
    "name_en" TEXT,
    "kind" "account_kind" NOT NULL,
    "group_id" UUID,
    "book" "account_book",
    "system_key" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "allow_overdraft" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "account_funds" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name_bn" TEXT NOT NULL,
    "name_en" TEXT,
    "is_general" BOOLEAN NOT NULL DEFAULT false,
    "restricted" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "account_funds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voucher_counters" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "type" "voucher_type" NOT NULL,
    "year" INTEGER NOT NULL,
    "next_value" INTEGER NOT NULL,
    "issued_xact" xid8,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "voucher_counters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vouchers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "type" "voucher_type" NOT NULL,
    "purpose" "voucher_purpose" NOT NULL DEFAULT 'ORDINARY',
    "year" INTEGER NOT NULL,
    "number" INTEGER NOT NULL,
    "voucher_date" DATE NOT NULL,
    "narration" TEXT NOT NULL,
    "client_request_id" UUID NOT NULL,
    "created_by_id" UUID,
    "created_xact" xid8,
    "source_key" TEXT,
    "reverses_id" UUID,
    "status" "voucher_status" NOT NULL DEFAULT 'ACTIVE',
    "voided_at" TIMESTAMPTZ(3),
    "voided_by_id" UUID,
    "void_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vouchers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voucher_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "voucher_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "account_id" UUID NOT NULL,
    "fund_id" UUID NOT NULL,
    "side" "voucher_side" NOT NULL,
    "amount_paisa" INTEGER NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "voucher_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "accounts_settings_tenant_id_key" ON "accounts_settings"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_settings_tenant_id_id_key" ON "accounts_settings"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "account_groups_tenant_id_sort_order_idx" ON "account_groups"("tenant_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "account_groups_tenant_id_id_key" ON "account_groups"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "account_groups_tenant_id_id_kind_key" ON "account_groups"("tenant_id", "id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "account_groups_tenant_id_system_key_key" ON "account_groups"("tenant_id", "system_key");

-- CreateIndex
CREATE INDEX "accounts_tenant_id_group_id_idx" ON "accounts"("tenant_id", "group_id");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_tenant_id_id_key" ON "accounts"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_tenant_id_code_key" ON "accounts"("tenant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_tenant_id_system_key_key" ON "accounts"("tenant_id", "system_key");

-- CreateIndex
CREATE UNIQUE INDEX "account_funds_tenant_id_id_key" ON "account_funds"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "account_funds_one_general" ON "account_funds"("tenant_id") WHERE (is_general);

-- CreateIndex
CREATE UNIQUE INDEX "account_funds_active_name" ON "account_funds"("tenant_id", "name_bn") WHERE (is_active);

-- CreateIndex
CREATE UNIQUE INDEX "voucher_counters_tenant_id_id_key" ON "voucher_counters"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "voucher_counters_tenant_id_type_year_key" ON "voucher_counters"("tenant_id", "type", "year");

-- CreateIndex
CREATE INDEX "vouchers_tenant_id_voucher_date_idx" ON "vouchers"("tenant_id", "voucher_date");

-- CreateIndex
CREATE UNIQUE INDEX "vouchers_tenant_id_id_key" ON "vouchers"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "vouchers_tenant_id_type_year_number_key" ON "vouchers"("tenant_id", "type", "year", "number");

-- CreateIndex
CREATE UNIQUE INDEX "vouchers_tenant_id_client_request_id_key" ON "vouchers"("tenant_id", "client_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "vouchers_tenant_id_source_key_key" ON "vouchers"("tenant_id", "source_key");

-- CreateIndex
CREATE UNIQUE INDEX "vouchers_tenant_id_reverses_id_key" ON "vouchers"("tenant_id", "reverses_id");

-- CreateIndex
CREATE UNIQUE INDEX "vouchers_one_live_opening" ON "vouchers"("tenant_id") WHERE (purpose = 'OPENING'::voucher_purpose AND status = 'ACTIVE'::voucher_status);

-- CreateIndex
CREATE INDEX "voucher_lines_tenant_id_account_id_idx" ON "voucher_lines"("tenant_id", "account_id");

-- CreateIndex
CREATE INDEX "voucher_lines_tenant_id_fund_id_idx" ON "voucher_lines"("tenant_id", "fund_id");

-- CreateIndex
CREATE UNIQUE INDEX "voucher_lines_tenant_id_id_key" ON "voucher_lines"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "voucher_lines_tenant_id_voucher_id_line_no_key" ON "voucher_lines"("tenant_id", "voucher_id", "line_no");

-- AddForeignKey
ALTER TABLE "accounts_settings" ADD CONSTRAINT "accounts_settings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounts_settings" ADD CONSTRAINT "accounts_settings_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "account_groups" ADD CONSTRAINT "account_groups_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_tenant_id_group_id_kind_fkey" FOREIGN KEY ("tenant_id", "group_id", "kind") REFERENCES "account_groups"("tenant_id", "id", "kind") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "account_funds" ADD CONSTRAINT "account_funds_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "voucher_counters" ADD CONSTRAINT "voucher_counters_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_voided_by_id_fkey" FOREIGN KEY ("voided_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_tenant_id_reverses_id_fkey" FOREIGN KEY ("tenant_id", "reverses_id") REFERENCES "vouchers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "voucher_lines" ADD CONSTRAINT "voucher_lines_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "voucher_lines" ADD CONSTRAINT "voucher_lines_tenant_id_voucher_id_fkey" FOREIGN KEY ("tenant_id", "voucher_id") REFERENCES "vouchers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "voucher_lines" ADD CONSTRAINT "voucher_lines_tenant_id_account_id_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "voucher_lines" ADD CONSTRAINT "voucher_lines_tenant_id_fund_id_fkey" FOREIGN KEY ("tenant_id", "fund_id") REFERENCES "account_funds"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ───────────── Hand-written: RLS, grants, CHECKs and the books' rules (docs/accounts.md) ─────────────
-- Money rules as fees and donations: integer paisa, gap-free numbers from a counter in the same
-- transaction, void instead of edit or delete, audit (the API). What the database enforces itself
-- (review focus): a voucher's debits equal its credits in every fund, the type's rule, no fund
-- and no cash or bank account below zero on any day (also by a void; a bank account may be allowed
-- an overdraft), the lock date and the books' start, lines only with their voucher, a void once and
-- never of a posted voucher. Edited in place in review rounds 1 and 2 of #78 and its verification (not on main yet): a
-- database that applied an earlier version is made again. Every CHECK tests nullable columns with IS [NOT] NULL
-- first (a NULL CHECK passes). Names and texts use the donations' text rules (donation_name_ok,
-- donation_text_ok: nothing hidden, something visible), which jantrik_app may already run.

-- ───────────────────────────── RLS ─────────────────────────────
ALTER TABLE accounts_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON accounts_settings
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE account_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_groups FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON account_groups
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON accounts
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE account_funds ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_funds FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON account_funds
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE voucher_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE voucher_counters FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON voucher_counters
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE vouchers ENABLE ROW LEVEL SECURITY;
ALTER TABLE vouchers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON vouchers
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE voucher_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE voucher_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON voucher_lines
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- Settings, funds, counters and money: no DELETE (history; a counter would reuse numbers). An
-- unused group or account may be deleted (the keys refuse a used one; a system account never:
-- trigger). An account's kind, book and system key, a group's kind and a fund's "general" never
-- change (no grant). Vouchers change only by a void; lines are append-only. Whether a bank account
-- may be overdrawn is the owner's or an admin's (the API; audited).
GRANT SELECT, INSERT ON accounts_settings TO jantrik_app;
GRANT UPDATE (books_start_date, lock_date, updated_by_id, updated_at) ON accounts_settings TO jantrik_app;
GRANT SELECT, INSERT, DELETE ON account_groups TO jantrik_app;
GRANT UPDATE (name_bn, name_en, sort_order, updated_at) ON account_groups TO jantrik_app;
GRANT SELECT, INSERT, DELETE ON accounts TO jantrik_app;
GRANT UPDATE (code, name_bn, name_en, group_id, is_active, allow_overdraft, updated_at) ON accounts TO jantrik_app;
GRANT SELECT, INSERT ON account_funds TO jantrik_app;
GRANT UPDATE (name_bn, name_en, restricted, is_active, sort_order, updated_at) ON account_funds TO jantrik_app;
GRANT SELECT, INSERT ON voucher_counters TO jantrik_app;
GRANT UPDATE (next_value, updated_at) ON voucher_counters TO jantrik_app;
GRANT SELECT, INSERT ON vouchers TO jantrik_app;
GRANT UPDATE (status, voided_at, voided_by_id, void_reason, updated_at) ON vouchers TO jantrik_app;
GRANT SELECT, INSERT ON voucher_lines TO jantrik_app;

-- ───────────────────────────── CHECKs ─────────────────────────────
ALTER TABLE accounts_settings
  ADD CONSTRAINT accounts_settings_lock_date CHECK (lock_date IS NULL OR lock_date >= books_start_date);

ALTER TABLE account_groups
  ADD CONSTRAINT account_groups_names CHECK (
    donation_name_ok(name_bn, 80) AND (name_en IS NULL OR donation_name_ok(name_en, 80))),
  ADD CONSTRAINT account_groups_sort_order CHECK (sort_order BETWEEN 0 AND 9999),
  ADD CONSTRAINT account_groups_system_key CHECK (system_key IS NULL OR system_key ~ '^[A-Z][A-Z_]{1,39}$');

ALTER TABLE accounts
  -- ASCII, as voucher numbers and IDs (people copy them): a letter or digit, then up to 11 more.
  ADD CONSTRAINT accounts_code CHECK (code ~ '^[0-9A-Z][0-9A-Z.-]{0,11}$'),
  ADD CONSTRAINT accounts_names CHECK (
    donation_name_ok(name_bn, 80) AND (name_en IS NULL OR donation_name_ok(name_en, 80))),
  -- Only an asset is a cash or bank account (its lines make the cash or the bank book).
  ADD CONSTRAINT accounts_book_asset CHECK (book IS NULL OR kind = 'ASSET'),
  -- Only a bank account may be allowed below zero (an overdraft): never cash in hand, the mobile
  -- money account (a bank book, but a bKash number at 0 cannot pay) or an account with no book
  -- (AC-27). The NULLs tested first: `book = 'BANK'` alone is NULL, which passes, for no book.
  ADD CONSTRAINT accounts_overdraft_bank CHECK (
    NOT allow_overdraft
    OR (book IS NOT NULL AND book = 'BANK' AND (system_key IS NULL OR system_key <> 'MOBILE'))),
  ADD CONSTRAINT accounts_system_key CHECK (system_key IS NULL OR system_key ~ '^[A-Z][A-Z_]{1,39}$');

ALTER TABLE account_funds
  ADD CONSTRAINT account_funds_names CHECK (
    donation_name_ok(name_bn, 80) AND (name_en IS NULL OR donation_name_ok(name_en, 80))),
  ADD CONSTRAINT account_funds_sort_order CHECK (sort_order BETWEEN 0 AND 9999),
  -- The General fund takes everything that names no other fund: never restricted, never closed.
  ADD CONSTRAINT account_funds_general_open CHECK (NOT is_general OR (is_active AND NOT restricted));

ALTER TABLE voucher_counters
  ADD CONSTRAINT voucher_counters_year_range CHECK (year BETWEEN 2000 AND 2200),
  ADD CONSTRAINT voucher_counters_next_positive CHECK (next_value >= 1);

ALTER TABLE vouchers
  ADD CONSTRAINT vouchers_number CHECK (number >= 1),
  ADD CONSTRAINT vouchers_year CHECK (year = EXTRACT(YEAR FROM voucher_date)::int),
  ADD CONSTRAINT vouchers_narration CHECK (donation_name_ok(narration, 500)),
  -- The opening journal and a fund transfer are journals.
  ADD CONSTRAINT vouchers_purpose_journal CHECK (purpose = 'ORDINARY' OR type = 'JOURNAL'),
  -- Entered by a person, or posted from its source (3b); only a posted voucher reverses another.
  ADD CONSTRAINT vouchers_origin CHECK (
    (created_by_id IS NOT NULL OR source_key IS NOT NULL)
    AND (reverses_id IS NULL OR source_key IS NOT NULL)),
  ADD CONSTRAINT vouchers_source_key CHECK (
    source_key IS NULL OR source_key ~ '^[a-z][a-z-]{1,39}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  ADD CONSTRAINT vouchers_void CHECK (
    (status = 'ACTIVE' AND voided_at IS NULL AND voided_by_id IS NULL AND void_reason IS NULL)
    OR (status = 'VOID' AND voided_at IS NOT NULL AND voided_by_id IS NOT NULL
        AND void_reason IS NOT NULL AND donation_text_ok(void_reason, 3, 500)));

ALTER TABLE voucher_lines
  -- ৳1 crore at most on one line (as a fee payment or a donation); a larger opening balance is
  -- entered on two lines (AC-6).
  ADD CONSTRAINT voucher_lines_amount CHECK (amount_paisa BETWEEN 1 AND 1000000000),
  ADD CONSTRAINT voucher_lines_line_no CHECK (line_no BETWEEN 1 AND 200),
  ADD CONSTRAINT voucher_lines_note CHECK (note IS NULL OR donation_text_ok(note, 1, 200));

-- ───────────────────────────── A fund's money ─────────────────────────────
-- The one definition (AC-3): the fund's lines on cash and bank accounts (book CASH or BANK) of live
-- vouchers, debits less credits. Invoker: RLS applies, so another institute's fund is 0. The
-- API's figures and the commit-time check below both call it.
CREATE FUNCTION account_fund_money(p_fund uuid) RETURNS bigint
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce(sum(CASE l.side WHEN 'DEBIT' THEN l.amount_paisa ELSE -l.amount_paisa END), 0)::bigint
  FROM public.voucher_lines l
  JOIN public.vouchers v ON v.tenant_id = l.tenant_id AND v.id = l.voucher_id
  JOIN public.accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
  WHERE l.fund_id = p_fund AND v.status = 'ACTIVE' AND a.book IS NOT NULL
$$;
REVOKE ALL ON FUNCTION account_fund_money(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION account_fund_money(uuid) TO jantrik_app;

-- A fund's lowest money at the end of any day from p_from on, and the first day it is that low
-- (review round 1: no fund below zero on ANY day, not only today, as donations MD-23). Days
-- before p_from fold into p_from, which always counts, so the result is never empty. The API's
-- check before a write adds the write's change to it (every day from the voucher's date moves by
-- the same amount).
CREATE FUNCTION account_fund_low(p_fund uuid, p_from date)
  RETURNS TABLE (low_day date, low_money bigint)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT d.day, d.money
  FROM (
    SELECT m.day, (sum(m.net) OVER (ORDER BY m.day))::bigint AS money
    FROM (
      SELECT x.day, sum(x.amount) AS net
      FROM (
        SELECT greatest(v.voucher_date, p_from) AS day,
               CASE l.side WHEN 'DEBIT' THEN l.amount_paisa::bigint ELSE -l.amount_paisa::bigint END AS amount
        FROM public.voucher_lines l
        JOIN public.vouchers v ON v.tenant_id = l.tenant_id AND v.id = l.voucher_id
        JOIN public.accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
        WHERE l.fund_id = p_fund AND v.status = 'ACTIVE' AND a.book IS NOT NULL
        UNION ALL
        SELECT p_from, 0::bigint
      ) x
      GROUP BY x.day
    ) m
  ) d
  ORDER BY d.money, d.day
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION account_fund_low(uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION account_fund_low(uuid, date) TO jantrik_app;

-- An account's balance (all funds, live vouchers, debits less credits): an asset, liability or
-- equity account closes only at 0.
CREATE FUNCTION account_balance(p_account uuid) RETURNS bigint
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce(sum(CASE l.side WHEN 'DEBIT' THEN l.amount_paisa ELSE -l.amount_paisa END), 0)::bigint
  FROM public.voucher_lines l
  JOIN public.vouchers v ON v.tenant_id = l.tenant_id AND v.id = l.voucher_id
  WHERE l.account_id = p_account AND v.status = 'ACTIVE'
$$;
REVOKE ALL ON FUNCTION account_balance(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION account_balance(uuid) TO jantrik_app;

-- A cash or bank account's lowest balance (all funds) at the end of any day from p_from on: no book
-- is below zero on any day (review rounds 1 and 2), unless it is a bank account allowed an
-- overdraft (AC-27).
CREATE FUNCTION account_book_low(p_account uuid, p_from date)
  RETURNS TABLE (low_day date, low_money bigint)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT d.day, d.money
  FROM (
    SELECT m.day, (sum(m.net) OVER (ORDER BY m.day))::bigint AS money
    FROM (
      SELECT x.day, sum(x.amount) AS net
      FROM (
        SELECT greatest(v.voucher_date, p_from) AS day,
               CASE l.side WHEN 'DEBIT' THEN l.amount_paisa::bigint ELSE -l.amount_paisa::bigint END AS amount
        FROM public.voucher_lines l
        JOIN public.vouchers v ON v.tenant_id = l.tenant_id AND v.id = l.voucher_id
        WHERE l.account_id = p_account AND v.status = 'ACTIVE'
        UNION ALL
        SELECT p_from, 0::bigint
      ) x
      GROUP BY x.day
    ) m
  ) d
  ORDER BY d.money, d.day
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION account_book_low(uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION account_book_low(uuid, date) TO jantrik_app;

-- ───────────────────────────── Triggers ─────────────────────────────
-- Plain (invoker) plpgsql with a pinned search_path: RLS applies inside them. No context call, so
-- no per-row signature check.

-- The counter moves one number at a time (as donation_receipt_counters): inserted having issued
-- number 1 (next_value 2), then next_value + 1; its institute, type and year never change. It
-- records the top-level transaction that moved it (pg_current_xact_id, also inside a savepoint).
CREATE FUNCTION voucher_counters_step() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.next_value IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'VOUCHER_COUNTER_STEP: a counter starts by issuing number 1'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.next_value IS DISTINCT FROM OLD.next_value + 1
        OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id
        OR NEW.type IS DISTINCT FROM OLD.type OR NEW.year IS DISTINCT FROM OLD.year THEN
    RAISE EXCEPTION 'VOUCHER_COUNTER_STEP: a counter moves one number at a time'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.issued_xact := pg_catalog.pg_current_xact_id();
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION voucher_counters_step() FROM PUBLIC;
CREATE TRIGGER voucher_counters_step
  BEFORE INSERT OR UPDATE ON voucher_counters
  FOR EACH ROW EXECUTE FUNCTION voucher_counters_step();

-- At commit, every number the counter issued (one per move) belongs to a voucher: a move without
-- its voucher (twice, or alone) would leave a gap (review round 1). The row as each move left it.
CREATE FUNCTION voucher_counters_used() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.vouchers v
                 WHERE v.tenant_id = NEW.tenant_id AND v.type = NEW.type AND v.year = NEW.year
                   AND v.number = NEW.next_value - 1) THEN
    RAISE EXCEPTION 'VOUCHER_COUNTER_GAP: number % of the % counter (%) belongs to no voucher', NEW.next_value - 1, NEW.type, NEW.year
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION voucher_counters_used() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER voucher_counters_used
  AFTER INSERT OR UPDATE ON voucher_counters
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION voucher_counters_used();

-- A voucher is created live, with the number its counter issued in this same transaction, dated
-- on or after the books' start and after the lock date. The settings row is read FOR SHARE, so a
-- lock date being moved waits for this voucher, or this voucher sees the new date.
CREATE FUNCTION vouchers_insert_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_next integer;
  v_written boolean;
  v_start date;
  v_lock date;
BEGIN
  IF NEW.status IS DISTINCT FROM 'ACTIVE' OR NEW.voided_at IS NOT NULL
     OR NEW.voided_by_id IS NOT NULL OR NEW.void_reason IS NOT NULL THEN
    RAISE EXCEPTION 'VOUCHER_CREATED_LIVE: a voucher is created live, never void'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT s.books_start_date, s.lock_date INTO v_start, v_lock
  FROM public.accounts_settings s WHERE s.tenant_id = NEW.tenant_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ACCOUNTS_NOT_STARTED: the books have not been started'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.voucher_date < v_start THEN
    RAISE EXCEPTION 'VOUCHER_BEFORE_START: a voucher is dated on or after the books'' start (%)', v_start
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_lock IS NOT NULL AND NEW.voucher_date <= v_lock THEN
    RAISE EXCEPTION 'VOUCHER_LOCKED: nothing is entered on or before the lock date (%)', v_lock
      USING ERRCODE = 'check_violation';
  END IF;
  -- The opening journal is dated the start (read under the same lock as the start's move).
  IF NEW.purpose = 'OPENING' AND NEW.voucher_date <> v_start THEN
    RAISE EXCEPTION 'VOUCHER_OPENING_DATE: the opening journal is dated the books'' start (%)', v_start
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT c.next_value, c.issued_xact = pg_catalog.pg_current_xact_id() INTO v_next, v_written
  FROM public.voucher_counters c
  WHERE c.tenant_id = NEW.tenant_id AND c.type = NEW.type AND c.year = NEW.year;
  IF v_next IS NULL OR v_written IS NOT TRUE OR NEW.number <> v_next - 1 THEN
    RAISE EXCEPTION 'VOUCHER_NUMBER_NOT_FROM_COUNTER: a voucher number comes from its counter, in the same transaction'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.created_xact := pg_catalog.pg_current_xact_id();
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION vouchers_insert_guard() FROM PUBLIC;
CREATE TRIGGER vouchers_insert_guard
  BEFORE INSERT ON vouchers
  FOR EACH ROW EXECUTE FUNCTION vouchers_insert_guard();

-- A void is final: ACTIVE → VOID once, nothing but the void columns changes; never a voucher
-- dated on or before the lock date; never a posted voucher (only its source reverses it, 3b).
CREATE FUNCTION vouchers_void_only() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_void_columns text[] := ARRAY['status', 'voided_at', 'voided_by_id', 'void_reason', 'updated_at'];
  v_lock date;
BEGIN
  IF NOT (OLD.status = 'ACTIVE' AND NEW.status = 'VOID'
          AND (to_jsonb(NEW) - v_void_columns) = (to_jsonb(OLD) - v_void_columns)) THEN
    RAISE EXCEPTION 'VOUCHER_VOID_ONLY: a voucher can only be voided, once'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.source_key IS NOT NULL THEN
    RAISE EXCEPTION 'VOUCHER_POSTED: a posted voucher is reversed by its source, never voided'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT s.lock_date INTO v_lock
  FROM public.accounts_settings s WHERE s.tenant_id = OLD.tenant_id FOR SHARE;
  IF v_lock IS NOT NULL AND OLD.voucher_date <= v_lock THEN
    RAISE EXCEPTION 'VOUCHER_LOCKED: nothing is voided on or before the lock date (%)', v_lock
      USING ERRCODE = 'check_violation';
  END IF;
  -- A void moves money in or out of each of its funds and accounts: none of them may be closed
  -- (a closed fund or account holds nothing new). Read FOR SHARE, funds then accounts in id
  -- order, so a close waits for this void, or this void sees it closed.
  PERFORM 1 FROM public.account_funds f
  WHERE f.tenant_id = OLD.tenant_id
    AND f.id IN (SELECT l.fund_id FROM public.voucher_lines l
                 WHERE l.tenant_id = OLD.tenant_id AND l.voucher_id = OLD.id)
  ORDER BY f.id FOR SHARE;
  PERFORM 1 FROM public.accounts a
  WHERE a.tenant_id = OLD.tenant_id
    AND a.id IN (SELECT l.account_id FROM public.voucher_lines l
                 WHERE l.tenant_id = OLD.tenant_id AND l.voucher_id = OLD.id)
  ORDER BY a.id FOR SHARE;
  IF EXISTS (SELECT 1 FROM public.voucher_lines l
             JOIN public.account_funds f ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
             JOIN public.accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
             WHERE l.tenant_id = OLD.tenant_id AND l.voucher_id = OLD.id
               AND (NOT f.is_active OR NOT a.is_active)) THEN
    RAISE EXCEPTION 'VOUCHER_VOID_CLOSED: a voucher on a closed fund or account is not voided (open it first)'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION vouchers_void_only() FROM PUBLIC;
CREATE TRIGGER vouchers_void_only
  BEFORE UPDATE ON vouchers
  FOR EACH ROW EXECUTE FUNCTION vouchers_void_only();

-- Lines are written only with their voucher: in the transaction that created it, while it is
-- live, on an open fund and account. Both are read FOR SHARE (the fund first, as the API's
-- locks): closing one waits for this voucher's commit and then sees its money (review round 1).
CREATE FUNCTION voucher_lines_insert_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_live boolean;
  v_same boolean;
  v_open boolean;
BEGIN
  SELECT v.status = 'ACTIVE', v.created_xact = pg_catalog.pg_current_xact_id() INTO v_live, v_same
  FROM public.vouchers v WHERE v.tenant_id = NEW.tenant_id AND v.id = NEW.voucher_id;
  IF v_live IS NOT TRUE OR v_same IS NOT TRUE THEN
    RAISE EXCEPTION 'VOUCHER_LINES_WITH_VOUCHER: lines are written only with their voucher'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT f.is_active INTO v_open FROM public.account_funds f
  WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.fund_id FOR SHARE;
  IF v_open IS NOT TRUE THEN
    RAISE EXCEPTION 'ACCOUNT_FUND_INACTIVE: a closed fund takes no new line'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT a.is_active INTO v_open FROM public.accounts a
  WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.account_id FOR SHARE;
  IF v_open IS NOT TRUE THEN
    RAISE EXCEPTION 'ACCOUNT_INACTIVE: a closed account takes no new line'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION voucher_lines_insert_guard() FROM PUBLIC;
CREATE TRIGGER voucher_lines_insert_guard
  BEFORE INSERT ON voucher_lines
  FOR EACH ROW EXECUTE FUNCTION voucher_lines_insert_guard();

-- At commit, for each voucher written (a new voucher, each of its lines, or a void): the voucher's
-- shape, then no fund and no cash or bank account below zero on any day. Deferred, so every line
-- is in; it also fires for every line (review round 1: a line added after `SET CONSTRAINTS ALL
-- IMMEDIATE` ran the check is checked again; lines are never updated or deleted).
-- The shape is checked for a new voucher and each line, not for a void; it includes lines numbered
-- 1, 2, … without a gap (line_no is unique per voucher and at least 1, so max = count means exactly
-- that), so a line added later is always the voucher's last.
-- The money (review round 2: each check reads a fund's or an account's whole history, so once per
-- voucher, not once per line) is checked by a void's fire and by the fire of the voucher's last
-- line, which runs after every line is in (a later line is the last again, and its own fire
-- checks again). Where this write lowers it (a new voucher that takes money out, a void of one
-- that brought money in): the fund rows, then the rows of the cash and bank accounts not allowed
-- an overdraft, written in id order (`updated_at = updated_at`: the API takes the same locks first,
-- so two vouchers of one fund queue here and the second reads the first's lines; a write, so
-- REPEATABLE READ fails to serialize instead of reading an old balance, as donations), then the
-- lowest balance on any day from the voucher's date on must be zero or more. An account's
-- overdraft flag cannot change meanwhile: its lines' guard and the void's hold its row FOR SHARE.
CREATE FUNCTION vouchers_check() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v public.vouchers%ROWTYPE;
  r public.vouchers%ROWTYPE;
  v_id uuid;
  v_shape boolean;
  v_money boolean;
  v_lines integer;
  v_last integer;
  v_book_debit boolean;
  v_book_credit boolean;
  v_other_debit boolean;
  v_other_credit boolean;
  v_bad_fund uuid;
  v_row record;
  v_low record;
BEGIN
  IF TG_TABLE_NAME = 'voucher_lines' THEN
    v_id := NEW.voucher_id;
    v_shape := true;
    v_money := NULL; -- the last line's fire only (below)
  ELSE
    v_id := NEW.id;
    v_shape := TG_OP = 'INSERT';
    v_money := TG_OP = 'UPDATE'; -- a void; a new voucher's money waits for its last line's fire
  END IF;
  SELECT * INTO v FROM public.vouchers WHERE tenant_id = NEW.tenant_id AND id = v_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VOUCHER_MISSING: voucher % is not readable here', v_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_shape THEN
    SELECT count(*), max(l.line_no),
           coalesce(bool_or(a.book IS NOT NULL AND l.side = 'DEBIT'), false),
           coalesce(bool_or(a.book IS NOT NULL AND l.side = 'CREDIT'), false),
           coalesce(bool_or(a.book IS NULL AND l.side = 'DEBIT'), false),
           coalesce(bool_or(a.book IS NULL AND l.side = 'CREDIT'), false)
      INTO v_lines, v_last, v_book_debit, v_book_credit, v_other_debit, v_other_credit
    FROM public.voucher_lines l
    JOIN public.accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
    WHERE l.tenant_id = v.tenant_id AND l.voucher_id = v.id;
    IF v_lines < 2 THEN
      RAISE EXCEPTION 'VOUCHER_LINES: a voucher has at least two lines'
        USING ERRCODE = 'check_violation';
    END IF;
    IF v_last <> v_lines THEN
      RAISE EXCEPTION 'VOUCHER_LINE_NUMBERS: a voucher''s lines are numbered 1, 2, … without a gap'
        USING ERRCODE = 'check_violation';
    END IF;
    IF v_money IS NULL THEN
      v_money := NEW.line_no = v_last;
    END IF;
    -- Every fund balances on its own (so the voucher does in total).
    SELECT l.fund_id INTO v_bad_fund
    FROM public.voucher_lines l
    WHERE l.tenant_id = v.tenant_id AND l.voucher_id = v.id
    GROUP BY l.fund_id
    HAVING sum(CASE l.side WHEN 'DEBIT' THEN l.amount_paisa::bigint ELSE -l.amount_paisa::bigint END) <> 0
    LIMIT 1;
    IF v_bad_fund IS NOT NULL THEN
      RAISE EXCEPTION 'VOUCHER_UNBALANCED: debits and credits differ in fund %', v_bad_fund
        USING ERRCODE = 'check_violation';
    END IF;
    -- The type's rule (cash and bank accounts are those with a book).
    IF (v.type = 'RECEIPT' AND (v_book_credit OR v_other_debit))
       OR (v.type = 'PAYMENT' AND (v_book_debit OR v_other_credit))
       OR (v.type = 'CONTRA' AND (v_other_debit OR v_other_credit))
       OR (v.type = 'JOURNAL' AND v.purpose = 'ORDINARY' AND (v_book_debit OR v_book_credit)) THEN
      RAISE EXCEPTION 'VOUCHER_TYPE_RULE: the lines do not fit a % voucher', v.type
        USING ERRCODE = 'check_violation';
    END IF;
    -- The opening balance account only in the opening journal, the fund transfers account only in
    -- a fund transfer.
    IF EXISTS (SELECT 1 FROM public.voucher_lines l
               JOIN public.accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
               WHERE l.tenant_id = v.tenant_id AND l.voucher_id = v.id
                 AND ((a.system_key = 'OPENING_BALANCE' AND v.purpose <> 'OPENING')
                   OR (a.system_key = 'FUND_TRANSFERS' AND v.purpose <> 'FUND_TRANSFER'))) THEN
      RAISE EXCEPTION 'VOUCHER_SYSTEM_ACCOUNT: the opening balance and fund transfer accounts are used only by their own vouchers'
        USING ERRCODE = 'check_violation';
    END IF;
    -- The opening journal holds balances only: assets, liabilities and equity.
    IF v.purpose = 'OPENING' AND EXISTS (
         SELECT 1 FROM public.voucher_lines l
         JOIN public.accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
         WHERE l.tenant_id = v.tenant_id AND l.voucher_id = v.id
           AND a.kind NOT IN ('ASSET', 'LIABILITY', 'EQUITY')) THEN
      RAISE EXCEPTION 'VOUCHER_OPENING_LINES: opening balances are of assets, liabilities and equity'
        USING ERRCODE = 'check_violation';
    END IF;
    -- A fund transfer only moves money between funds: cash and bank lines and the fund transfers
    -- account, in two funds at least, and the money in total stays the same.
    IF v.purpose = 'FUND_TRANSFER' AND (
         EXISTS (SELECT 1 FROM public.voucher_lines l
                 JOIN public.accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
                 WHERE l.tenant_id = v.tenant_id AND l.voucher_id = v.id
                   AND a.book IS NULL AND a.system_key IS DISTINCT FROM 'FUND_TRANSFERS')
         OR (SELECT count(DISTINCT l.fund_id) FROM public.voucher_lines l
             WHERE l.tenant_id = v.tenant_id AND l.voucher_id = v.id) < 2
         OR (SELECT coalesce(sum(CASE WHEN a.book IS NULL THEN 0
                                      WHEN l.side = 'DEBIT' THEN l.amount_paisa::bigint
                                      ELSE -l.amount_paisa::bigint END), 0)
             FROM public.voucher_lines l
             JOIN public.accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
             WHERE l.tenant_id = v.tenant_id AND l.voucher_id = v.id) <> 0) THEN
      RAISE EXCEPTION 'VOUCHER_TRANSFER_LINES: a fund transfer moves money between funds through the fund transfers account'
        USING ERRCODE = 'check_violation';
    END IF;
    -- A reversal (posted from a source's void, 3b) mirrors a live posted voucher that is not a
    -- reversal itself: the same purpose, the type turned round (a receipt's is a payment and back),
    -- and for every account and fund this voucher's lines and the reversed one's add up to zero.
    -- Once per voucher (a unique key).
    IF v.reverses_id IS NOT NULL THEN
      SELECT * INTO r FROM public.vouchers WHERE tenant_id = v.tenant_id AND id = v.reverses_id;
      IF NOT FOUND OR r.status <> 'ACTIVE' OR r.source_key IS NULL OR r.reverses_id IS NOT NULL
         OR r.purpose <> v.purpose
         OR v.type <> (CASE r.type WHEN 'RECEIPT' THEN 'PAYMENT'
                                   WHEN 'PAYMENT' THEN 'RECEIPT'
                                   ELSE r.type END)
         OR EXISTS (SELECT 1 FROM public.voucher_lines l
                    WHERE l.tenant_id = v.tenant_id AND l.voucher_id IN (v.id, r.id)
                    GROUP BY l.account_id, l.fund_id
                    HAVING sum(CASE l.side WHEN 'DEBIT' THEN l.amount_paisa::bigint
                                           ELSE -l.amount_paisa::bigint END) <> 0) THEN
        RAISE EXCEPTION 'VOUCHER_REVERSAL: a reversal mirrors a live posted voucher exactly'
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    -- Nothing is transferred out of a restricted fund, except by the reversal of a transfer into
    -- it (checked above to be its exact mirror).
    IF v.purpose = 'FUND_TRANSFER' AND v.reverses_id IS NULL AND EXISTS (
         SELECT 1 FROM public.voucher_lines l
         JOIN public.accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
         JOIN public.account_funds f ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
         WHERE l.tenant_id = v.tenant_id AND l.voucher_id = v.id AND f.restricted
         GROUP BY l.fund_id
         HAVING sum(CASE WHEN a.book IS NULL THEN 0
                         WHEN l.side = 'DEBIT' THEN l.amount_paisa::bigint
                         ELSE -l.amount_paisa::bigint END) < 0) THEN
      RAISE EXCEPTION 'ACCOUNT_FUND_RESTRICTED: nothing is transferred out of a restricted fund'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF NOT v_money THEN
    RETURN NULL;
  END IF;

  -- No fund below zero on any day from the voucher's date: the funds whose money this write
  -- lowers (a live voucher's net cash and bank movement below zero; a void's above zero).
  FOR v_row IN
    SELECT l.fund_id, f.name_bn
    FROM public.voucher_lines l
    JOIN public.accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
    JOIN public.account_funds f ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
    WHERE l.tenant_id = v.tenant_id AND l.voucher_id = v.id AND a.book IS NOT NULL
    GROUP BY l.fund_id, f.name_bn
    HAVING (CASE WHEN v.status = 'ACTIVE' THEN 1 ELSE -1 END)
           * sum(CASE l.side WHEN 'DEBIT' THEN l.amount_paisa::bigint ELSE -l.amount_paisa::bigint END) < 0
    ORDER BY l.fund_id
  LOOP
    UPDATE public.account_funds SET updated_at = updated_at
    WHERE tenant_id = v.tenant_id AND id = v_row.fund_id;
    SELECT * INTO v_low FROM public.account_fund_low(v_row.fund_id, v.voucher_date);
    IF v_low.low_money < 0 THEN
      RAISE EXCEPTION 'ACCOUNT_FUND_BALANCE_LOW: fund "%" (%) would be at % paisa on %', v_row.name_bn, v_row.fund_id, v_low.low_money, v_low.low_day
        USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;

  -- No cash or bank account below zero on any day from the voucher's date (all funds): the ones
  -- this write lowers, after the funds, except a bank account allowed an overdraft (AC-27).
  FOR v_row IN
    SELECT l.account_id, a.name_bn
    FROM public.voucher_lines l
    JOIN public.accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
    WHERE l.tenant_id = v.tenant_id AND l.voucher_id = v.id
      AND a.book IS NOT NULL AND NOT a.allow_overdraft
    GROUP BY l.account_id, a.name_bn
    HAVING (CASE WHEN v.status = 'ACTIVE' THEN 1 ELSE -1 END)
           * sum(CASE l.side WHEN 'DEBIT' THEN l.amount_paisa::bigint ELSE -l.amount_paisa::bigint END) < 0
    ORDER BY l.account_id
  LOOP
    UPDATE public.accounts SET updated_at = updated_at
    WHERE tenant_id = v.tenant_id AND id = v_row.account_id;
    SELECT * INTO v_low FROM public.account_book_low(v_row.account_id, v.voucher_date);
    IF v_low.low_money < 0 THEN
      RAISE EXCEPTION 'ACCOUNT_BOOK_BELOW_ZERO: account "%" (%) would be at % paisa on %', v_row.name_bn, v_row.account_id, v_low.low_money, v_low.low_day
        USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION vouchers_check() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER vouchers_check
  AFTER INSERT ON vouchers
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION vouchers_check();
CREATE CONSTRAINT TRIGGER vouchers_check_void
  AFTER UPDATE OF status ON vouchers
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION vouchers_check();
CREATE CONSTRAINT TRIGGER voucher_lines_check
  AFTER INSERT ON voucher_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION vouchers_check();

-- A fund's restriction is never lifted (as donation funds); its "general" never changes; it closes
-- only when its money is 0 (review round 1: a closed fund holds nothing; a voucher writing into it
-- holds its row FOR SHARE, so the close waits and then sees that voucher's money); for every role.
CREATE FUNCTION account_funds_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW.is_general IS DISTINCT FROM OLD.is_general THEN
    RAISE EXCEPTION 'ACCOUNT_FUND_FIXED: a fund''s institute and "general" never change'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.restricted AND NOT NEW.restricted THEN
    RAISE EXCEPTION 'ACCOUNT_FUND_RESTRICTION_PERMANENT: a restricted fund stays restricted'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.is_active AND NOT NEW.is_active AND public.account_fund_money(OLD.id) <> 0 THEN
    RAISE EXCEPTION 'ACCOUNT_FUND_NOT_EMPTY: a fund closes only when its money is 0'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION account_funds_guard() FROM PUBLIC;
CREATE TRIGGER account_funds_guard
  BEFORE UPDATE ON account_funds
  FOR EACH ROW EXECUTE FUNCTION account_funds_guard();

-- An account's kind, book and system key never change; a system account (the code needs it) is
-- never deleted; an asset, liability or equity account closes only at a balance of 0 (review
-- rounds 1 and 2: a closed account's vouchers are not voided and the overview lists open accounts
-- only, so a closed one with a balance would strand it; income and expense close with theirs);
-- an overdraft is taken back only while the account is at zero or more on every day; for every
-- role.
CREATE FUNCTION accounts_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.system_key IS NOT NULL THEN
      RAISE EXCEPTION 'ACCOUNT_SYSTEM: a system account is never deleted'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.book IS DISTINCT FROM OLD.book
     OR NEW.system_key IS DISTINCT FROM OLD.system_key THEN
    RAISE EXCEPTION 'ACCOUNT_FIXED: an account''s kind, book and system key never change'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.is_active AND NOT NEW.is_active AND OLD.kind IN ('ASSET', 'LIABILITY', 'EQUITY')
     AND public.account_balance(OLD.id) <> 0 THEN
    RAISE EXCEPTION 'ACCOUNT_NOT_EMPTY: an asset, liability or equity account closes only when its balance is 0'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.allow_overdraft AND NOT NEW.allow_overdraft
     AND (SELECT b.low_money FROM public.account_book_low(OLD.id, '-infinity'::date) b) < 0 THEN
    RAISE EXCEPTION 'ACCOUNT_OVERDRAWN: the overdraft is taken back only while the account is at zero or more on every day'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION accounts_guard() FROM PUBLIC;
CREATE TRIGGER accounts_guard
  BEFORE UPDATE OR DELETE ON accounts
  FOR EACH ROW EXECUTE FUNCTION accounts_guard();

-- The books' start moves only while no live voucher exists (the opening journal is dated on it).
CREATE FUNCTION accounts_settings_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'ACCOUNTS_SETTINGS_FIXED: the settings'' institute never changes'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.books_start_date IS DISTINCT FROM OLD.books_start_date
     AND EXISTS (SELECT 1 FROM public.vouchers v
                 WHERE v.tenant_id = OLD.tenant_id AND v.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'ACCOUNTS_START_FIXED: the books'' start moves only while no voucher is live'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION accounts_settings_guard() FROM PUBLIC;
CREATE TRIGGER accounts_settings_guard
  BEFORE UPDATE ON accounts_settings
  FOR EACH ROW EXECUTE FUNCTION accounts_settings_guard();
