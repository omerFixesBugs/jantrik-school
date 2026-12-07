-- Build program item 6 (docs/donations.md → Monthly chanda; plan docs/plans/donor-chanda.md):
-- regular donors' pledges (মাসিক চাঁদা) and their versions by month, which months of which pledge a
-- chanda donation pays, field collectors, and paper receipt books with their issues and leaves.
-- Eight tenant tables; no existing table, policy or grant changes. Module DONATIONS (no
-- platform_set_module change). Every rule below is the database's own, for jantrik_app and raw
-- SQL alike; the API checks the same first, under the same locks, with clear codes.

-- CreateEnum
CREATE TYPE "donation_leaf_status" AS ENUM ('USED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "donation_chanda_request_kind" AS ENUM ('PLEDGE_END', 'BOOK_ISSUE', 'BOOK_RETURN');

-- CreateTable
CREATE TABLE "donation_collectors" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID,
    "name" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "donation_collectors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "donor_pledges" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "donor_id" UUID NOT NULL,
    "fund_id" UUID NOT NULL,
    "collector_id" UUID,
    "first_month" DATE NOT NULL,
    "last_month" DATE,
    "note" TEXT,
    "client_request_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "donor_pledges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "donor_pledge_terms" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "pledge_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "from_month" DATE NOT NULL,
    "amount_paisa" INTEGER,
    "client_request_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "donor_pledge_terms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "donor_pledge_allocations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "donation_id" UUID NOT NULL,
    "pledge_id" UUID NOT NULL,
    "month" DATE NOT NULL,
    "amount_paisa" INTEGER NOT NULL,
    "collector_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "donor_pledge_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "donation_receipt_books" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "book_no" TEXT NOT NULL,
    "first_leaf" INTEGER NOT NULL,
    "last_leaf" INTEGER NOT NULL,
    "fund_id" UUID,
    "note" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "donation_receipt_books_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "donation_book_issues" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "book_id" UUID NOT NULL,
    "collector_id" UUID NOT NULL,
    "issued_on" DATE NOT NULL,
    "issued_by_id" UUID NOT NULL,
    "returned_on" DATE,
    "returned_by_id" UUID,
    "return_note" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "donation_book_issues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "donation_book_leaves" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "book_id" UUID NOT NULL,
    "leaf_no" INTEGER NOT NULL,
    "status" "donation_leaf_status" NOT NULL,
    "donation_id" UUID,
    "reason" TEXT,
    "paper_date" DATE,
    "collector_id" UUID,
    "recorded_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "donation_book_leaves_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "donation_chanda_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "client_request_id" UUID NOT NULL,
    "kind" "donation_chanda_request_kind" NOT NULL,
    "pledge_id" UUID,
    "last_month" DATE,
    "book_id" UUID,
    "collector_id" UUID,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "donation_chanda_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "donation_collectors_tenant_id_id_key" ON "donation_collectors"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "donation_collectors_one_per_user" ON "donation_collectors"("tenant_id", "user_id") WHERE (user_id IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "donation_collectors_active_name" ON "donation_collectors"("tenant_id", "name") WHERE (is_active AND (name IS NOT NULL));

-- CreateIndex
CREATE INDEX "donor_pledges_tenant_id_donor_id_idx" ON "donor_pledges"("tenant_id", "donor_id");

-- CreateIndex
CREATE INDEX "donor_pledges_tenant_id_collector_id_idx" ON "donor_pledges"("tenant_id", "collector_id");

-- CreateIndex
CREATE INDEX "donor_pledges_tenant_id_fund_id_idx" ON "donor_pledges"("tenant_id", "fund_id");

-- CreateIndex
CREATE UNIQUE INDEX "donor_pledges_tenant_id_id_key" ON "donor_pledges"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "donor_pledges_tenant_id_client_request_id_key" ON "donor_pledges"("tenant_id", "client_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "donor_pledge_terms_tenant_id_id_key" ON "donor_pledge_terms"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "donor_pledge_terms_tenant_id_pledge_id_version_key" ON "donor_pledge_terms"("tenant_id", "pledge_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "donor_pledge_terms_tenant_id_client_request_id_key" ON "donor_pledge_terms"("tenant_id", "client_request_id");

-- CreateIndex
CREATE INDEX "donor_pledge_allocations_tenant_id_pledge_id_month_idx" ON "donor_pledge_allocations"("tenant_id", "pledge_id", "month");

-- CreateIndex
CREATE UNIQUE INDEX "donor_pledge_allocations_tenant_id_id_key" ON "donor_pledge_allocations"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "donor_pledge_allocations_tenant_id_donation_id_month_key" ON "donor_pledge_allocations"("tenant_id", "donation_id", "month");

-- CreateIndex
CREATE INDEX "donor_pledge_allocations_tenant_id_collector_id_idx" ON "donor_pledge_allocations"("tenant_id", "collector_id");

-- CreateIndex
CREATE UNIQUE INDEX "donation_receipt_books_tenant_id_id_key" ON "donation_receipt_books"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "donation_receipt_books_tenant_id_book_no_key" ON "donation_receipt_books"("tenant_id", "book_no");

-- CreateIndex
CREATE INDEX "donation_book_issues_tenant_id_book_id_idx" ON "donation_book_issues"("tenant_id", "book_id");

-- CreateIndex
CREATE INDEX "donation_book_issues_tenant_id_collector_id_idx" ON "donation_book_issues"("tenant_id", "collector_id");

-- CreateIndex
CREATE UNIQUE INDEX "donation_book_issues_tenant_id_id_key" ON "donation_book_issues"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "donation_book_issues_one_open" ON "donation_book_issues"("tenant_id", "book_id") WHERE (returned_on IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "donation_book_leaves_tenant_id_id_key" ON "donation_book_leaves"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "donation_book_leaves_tenant_id_book_id_leaf_no_key" ON "donation_book_leaves"("tenant_id", "book_id", "leaf_no");

-- CreateIndex
CREATE UNIQUE INDEX "donation_book_leaves_tenant_id_donation_id_key" ON "donation_book_leaves"("tenant_id", "donation_id");

-- CreateIndex
CREATE INDEX "donation_book_leaves_tenant_id_collector_id_idx" ON "donation_book_leaves"("tenant_id", "collector_id");

-- CreateIndex
CREATE INDEX "donation_chanda_requests_tenant_id_pledge_id_idx" ON "donation_chanda_requests"("tenant_id", "pledge_id");

-- CreateIndex
CREATE INDEX "donation_chanda_requests_tenant_id_book_id_idx" ON "donation_chanda_requests"("tenant_id", "book_id");

-- CreateIndex
CREATE INDEX "donation_chanda_requests_tenant_id_collector_id_idx" ON "donation_chanda_requests"("tenant_id", "collector_id");

-- CreateIndex
CREATE UNIQUE INDEX "donation_chanda_requests_tenant_id_id_key" ON "donation_chanda_requests"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "donation_chanda_requests_tenant_id_client_request_id_key" ON "donation_chanda_requests"("tenant_id", "client_request_id");

-- AddForeignKey
ALTER TABLE "donation_collectors" ADD CONSTRAINT "donation_collectors_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_collectors" ADD CONSTRAINT "donation_collectors_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "staff_profiles"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_collectors" ADD CONSTRAINT "donation_collectors_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donor_pledges" ADD CONSTRAINT "donor_pledges_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donor_pledges" ADD CONSTRAINT "donor_pledges_tenant_id_donor_id_fkey" FOREIGN KEY ("tenant_id", "donor_id") REFERENCES "donors"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donor_pledges" ADD CONSTRAINT "donor_pledges_tenant_id_fund_id_fkey" FOREIGN KEY ("tenant_id", "fund_id") REFERENCES "donation_funds"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donor_pledges" ADD CONSTRAINT "donor_pledges_tenant_id_collector_id_fkey" FOREIGN KEY ("tenant_id", "collector_id") REFERENCES "donation_collectors"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donor_pledges" ADD CONSTRAINT "donor_pledges_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donor_pledge_terms" ADD CONSTRAINT "donor_pledge_terms_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donor_pledge_terms" ADD CONSTRAINT "donor_pledge_terms_tenant_id_pledge_id_fkey" FOREIGN KEY ("tenant_id", "pledge_id") REFERENCES "donor_pledges"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donor_pledge_terms" ADD CONSTRAINT "donor_pledge_terms_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donor_pledge_allocations" ADD CONSTRAINT "donor_pledge_allocations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donor_pledge_allocations" ADD CONSTRAINT "donor_pledge_allocations_tenant_id_donation_id_fkey" FOREIGN KEY ("tenant_id", "donation_id") REFERENCES "donations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donor_pledge_allocations" ADD CONSTRAINT "donor_pledge_allocations_tenant_id_pledge_id_fkey" FOREIGN KEY ("tenant_id", "pledge_id") REFERENCES "donor_pledges"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donor_pledge_allocations" ADD CONSTRAINT "donor_pledge_allocations_tenant_id_collector_id_fkey" FOREIGN KEY ("tenant_id", "collector_id") REFERENCES "donation_collectors"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_receipt_books" ADD CONSTRAINT "donation_receipt_books_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_receipt_books" ADD CONSTRAINT "donation_receipt_books_tenant_id_fund_id_fkey" FOREIGN KEY ("tenant_id", "fund_id") REFERENCES "donation_funds"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_receipt_books" ADD CONSTRAINT "donation_receipt_books_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_book_issues" ADD CONSTRAINT "donation_book_issues_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_book_issues" ADD CONSTRAINT "donation_book_issues_tenant_id_book_id_fkey" FOREIGN KEY ("tenant_id", "book_id") REFERENCES "donation_receipt_books"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_book_issues" ADD CONSTRAINT "donation_book_issues_tenant_id_collector_id_fkey" FOREIGN KEY ("tenant_id", "collector_id") REFERENCES "donation_collectors"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_book_issues" ADD CONSTRAINT "donation_book_issues_issued_by_id_fkey" FOREIGN KEY ("issued_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_book_issues" ADD CONSTRAINT "donation_book_issues_returned_by_id_fkey" FOREIGN KEY ("returned_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_book_leaves" ADD CONSTRAINT "donation_book_leaves_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_book_leaves" ADD CONSTRAINT "donation_book_leaves_tenant_id_book_id_fkey" FOREIGN KEY ("tenant_id", "book_id") REFERENCES "donation_receipt_books"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_book_leaves" ADD CONSTRAINT "donation_book_leaves_tenant_id_donation_id_fkey" FOREIGN KEY ("tenant_id", "donation_id") REFERENCES "donations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_book_leaves" ADD CONSTRAINT "donation_book_leaves_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_book_leaves" ADD CONSTRAINT "donation_book_leaves_tenant_id_collector_id_fkey" FOREIGN KEY ("tenant_id", "collector_id") REFERENCES "donation_collectors"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_chanda_requests" ADD CONSTRAINT "donation_chanda_requests_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_chanda_requests" ADD CONSTRAINT "donation_chanda_requests_tenant_id_pledge_id_fkey" FOREIGN KEY ("tenant_id", "pledge_id") REFERENCES "donor_pledges"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_chanda_requests" ADD CONSTRAINT "donation_chanda_requests_tenant_id_book_id_fkey" FOREIGN KEY ("tenant_id", "book_id") REFERENCES "donation_receipt_books"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_chanda_requests" ADD CONSTRAINT "donation_chanda_requests_tenant_id_collector_id_fkey" FOREIGN KEY ("tenant_id", "collector_id") REFERENCES "donation_collectors"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "donation_chanda_requests" ADD CONSTRAINT "donation_chanda_requests_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───────────────────────── Row-Level Security: the standard policy ─────────────────────────

ALTER TABLE donation_collectors ENABLE ROW LEVEL SECURITY;
ALTER TABLE donation_collectors FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON donation_collectors
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE donor_pledges ENABLE ROW LEVEL SECURITY;
ALTER TABLE donor_pledges FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON donor_pledges
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE donor_pledge_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE donor_pledge_terms FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON donor_pledge_terms
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE donor_pledge_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE donor_pledge_allocations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON donor_pledge_allocations
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE donation_receipt_books ENABLE ROW LEVEL SECURITY;
ALTER TABLE donation_receipt_books FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON donation_receipt_books
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE donation_book_issues ENABLE ROW LEVEL SECURITY;
ALTER TABLE donation_book_issues FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON donation_book_issues
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE donation_book_leaves ENABLE ROW LEVEL SECURITY;
ALTER TABLE donation_book_leaves FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON donation_book_leaves
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE donation_chanda_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE donation_chanda_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON donation_chanda_requests
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────── Grants: no DELETE anywhere; history never changes ─────────────────────────

GRANT SELECT, INSERT ON donation_collectors TO jantrik_app;
GRANT UPDATE (name, is_active, updated_at) ON donation_collectors TO jantrik_app;
GRANT SELECT, INSERT ON donor_pledges TO jantrik_app;
GRANT UPDATE (collector_id, last_month, note, updated_at) ON donor_pledges TO jantrik_app;
GRANT SELECT, INSERT ON donor_pledge_terms TO jantrik_app;
GRANT SELECT, INSERT ON donor_pledge_allocations TO jantrik_app;
GRANT SELECT, INSERT ON donation_receipt_books TO jantrik_app;
GRANT UPDATE (updated_at) ON donation_receipt_books TO jantrik_app;
GRANT SELECT, INSERT ON donation_book_issues TO jantrik_app;
GRANT UPDATE (returned_on, returned_by_id, return_note, updated_at) ON donation_book_issues TO jantrik_app;
GRANT SELECT, INSERT ON donation_book_leaves TO jantrik_app;
GRANT SELECT, INSERT ON donation_chanda_requests TO jantrik_app;

-- ───────────────────────── CHECKs ─────────────────────────

ALTER TABLE donation_collectors
  ADD CONSTRAINT donation_collectors_who CHECK ((user_id IS NULL) <> (name IS NULL)),
  ADD CONSTRAINT donation_collectors_name CHECK (name IS NULL OR donation_name_ok(name, 120));

-- Months are the 1st. The last month at most one before the first: no months (a mistake, DC-8).
ALTER TABLE donor_pledges
  ADD CONSTRAINT donor_pledges_months CHECK (
    extract(day FROM first_month) = 1
    AND (last_month IS NULL
         OR (extract(day FROM last_month) = 1
             AND last_month >= (first_month - interval '1 month')::date))),
  ADD CONSTRAINT donor_pledges_note CHECK (note IS NULL OR donation_text_ok(note, 1, 300));

ALTER TABLE donor_pledge_terms
  ADD CONSTRAINT donor_pledge_terms_version CHECK (version >= 1),
  ADD CONSTRAINT donor_pledge_terms_month CHECK (extract(day FROM from_month) = 1),
  ADD CONSTRAINT donor_pledge_terms_amount CHECK (
    amount_paisa IS NULL OR amount_paisa BETWEEN 1 AND 1000000000);

ALTER TABLE donor_pledge_allocations
  ADD CONSTRAINT donor_pledge_allocations_month CHECK (extract(day FROM month) = 1),
  ADD CONSTRAINT donor_pledge_allocations_amount CHECK (amount_paisa BETWEEN 1 AND 1000000000);

ALTER TABLE donation_receipt_books
  ADD CONSTRAINT donation_receipt_books_no CHECK (book_no ~ '^[A-Z0-9][A-Z0-9-]{0,19}$'),
  ADD CONSTRAINT donation_receipt_books_leaves CHECK (
    first_leaf BETWEEN 1 AND 9999999 AND last_leaf BETWEEN first_leaf AND 9999999
    AND last_leaf - first_leaf < 1000),
  ADD CONSTRAINT donation_receipt_books_note CHECK (note IS NULL OR donation_text_ok(note, 1, 300));

ALTER TABLE donation_book_issues
  ADD CONSTRAINT donation_book_issues_return CHECK (
    (returned_on IS NULL AND returned_by_id IS NULL AND return_note IS NULL)
    OR (returned_on IS NOT NULL AND returned_by_id IS NOT NULL AND returned_on >= issued_on)),
  ADD CONSTRAINT donation_book_issues_note CHECK (
    return_note IS NULL OR donation_text_ok(return_note, 1, 300));

ALTER TABLE donation_book_leaves
  ADD CONSTRAINT donation_book_leaves_no CHECK (leaf_no BETWEEN 1 AND 9999999),
  ADD CONSTRAINT donation_book_leaves_shape CHECK (
    (status = 'USED' AND donation_id IS NOT NULL AND reason IS NULL)
    OR (status = 'CANCELLED' AND donation_id IS NULL AND paper_date IS NULL
        AND reason IS NOT NULL AND donation_text_ok(reason, 3, 500))),
  -- Set by the guard from the book's last issue (DC-25); every leaf's book was issued.
  ADD CONSTRAINT donation_book_leaves_collector CHECK (collector_id IS NOT NULL);

-- A request id's record (DC-23): an end names its pledge and the last month it left (or none),
-- an issue its book and collector, a return its book.
ALTER TABLE donation_chanda_requests
  ADD CONSTRAINT donation_chanda_requests_shape CHECK (
    (kind = 'PLEDGE_END' AND pledge_id IS NOT NULL AND book_id IS NULL AND collector_id IS NULL
     AND (last_month IS NULL OR extract(day FROM last_month) = 1))
    OR (kind = 'BOOK_ISSUE' AND book_id IS NOT NULL AND collector_id IS NOT NULL
        AND pledge_id IS NULL AND last_month IS NULL)
    OR (kind = 'BOOK_RETURN' AND book_id IS NOT NULL AND collector_id IS NULL
        AND pledge_id IS NULL AND last_month IS NULL));

-- ───────────────────────── A month's amount and what was paid towards it ─────────────────────────

-- What a pledge's month asks (DC-7): the latest version whose from_month is not after it; 0 when
-- paused (a NULL amount), before the first month, after the last, or for a pledge not visible.
-- The shared monthAmount() is the same rule. Invoker: RLS applies.
CREATE FUNCTION donor_pledge_month_amount(p_pledge uuid, p_month date) RETURNS integer
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce((
    SELECT CASE
      WHEN p.first_month <= p_month AND (p.last_month IS NULL OR p_month <= p.last_month)
      THEN (SELECT t.amount_paisa FROM public.donor_pledge_terms t
            WHERE t.tenant_id = p.tenant_id AND t.pledge_id = p.id AND t.from_month <= p_month
            ORDER BY t.version DESC LIMIT 1)
    END
    FROM public.donor_pledges p WHERE p.id = p_pledge), 0)
$$;

-- What live donations paid towards a pledge's month (a void donation's months never count: its
-- void frees them, DC-11).
CREATE FUNCTION donor_pledge_month_paid(p_pledge uuid, p_month date) RETURNS bigint
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce(sum(a.amount_paisa), 0)
  FROM public.donor_pledge_allocations a
  JOIN public.donations d ON d.tenant_id = a.tenant_id AND d.id = a.donation_id
  WHERE a.pledge_id = p_pledge AND a.month = p_month AND d.status = 'ACTIVE'
$$;

REVOKE ALL ON FUNCTION donor_pledge_month_amount(uuid, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION donor_pledge_month_paid(uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION donor_pledge_month_amount(uuid, date) TO jantrik_app;
GRANT EXECUTE ON FUNCTION donor_pledge_month_paid(uuid, date) TO jantrik_app;

-- ───────────────────────── Collectors ─────────────────────────

-- Who a collector is never changes.
CREATE FUNCTION donation_collectors_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'DONATION_COLLECTOR_FIXED: who a collector is never changes'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION donation_collectors_guard() FROM PUBLIC;
CREATE TRIGGER donation_collectors_guard BEFORE UPDATE ON donation_collectors
  FOR EACH ROW EXECUTE FUNCTION donation_collectors_guard();

-- The collector's row FOR SHARE (a deactivation waits, or is seen), then whether it is active.
CREATE FUNCTION donation_collector_require_active(p_collector uuid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_active boolean;
BEGIN
  SELECT is_active INTO v_active FROM public.donation_collectors WHERE id = p_collector FOR SHARE;
  IF v_active IS NOT TRUE THEN
    RAISE EXCEPTION 'DONATION_COLLECTOR_INACTIVE: an inactive collector takes no pledge or book'
      USING ERRCODE = 'check_violation';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION donation_collector_require_active(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION donation_collector_require_active(uuid) TO jantrik_app;

-- ───────────────────────── Pledges ─────────────────────────

-- A new pledge needs an open fund; its donor, fund, first month and creator never change; its last
-- month is never before a month live donations paid for (DC-8); a collector given to it is active.
CREATE FUNCTION donor_pledges_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_active boolean;
  v_month date;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT is_active INTO v_active FROM public.donation_funds WHERE id = NEW.fund_id FOR SHARE;
    IF v_active IS NOT TRUE THEN
      RAISE EXCEPTION 'DONATION_FUND_INACTIVE: a closed fund takes no new pledge'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
       OR NEW.donor_id IS DISTINCT FROM OLD.donor_id OR NEW.fund_id IS DISTINCT FROM OLD.fund_id
       OR NEW.first_month IS DISTINCT FROM OLD.first_month
       OR NEW.client_request_id IS DISTINCT FROM OLD.client_request_id
       OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'DONATION_PLEDGE_FIXED: a pledge''s donor, fund and first month never change'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.last_month IS NOT NULL AND NEW.last_month IS DISTINCT FROM OLD.last_month THEN
      SELECT a.month INTO v_month
      FROM public.donor_pledge_allocations a
      JOIN public.donations d ON d.tenant_id = a.tenant_id AND d.id = a.donation_id
      WHERE a.tenant_id = NEW.tenant_id AND a.pledge_id = NEW.id AND a.month > NEW.last_month
        AND d.status = 'ACTIVE'
      ORDER BY a.month DESC LIMIT 1;
      IF v_month IS NOT NULL THEN
        RAISE EXCEPTION 'DONATION_PLEDGE_MONTH_PAID: % is paid, after the last month', v_month
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  IF NEW.collector_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.collector_id IS DISTINCT FROM OLD.collector_id) THEN
    PERFORM public.donation_collector_require_active(NEW.collector_id);
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION donor_pledges_guard() FROM PUBLIC;
CREATE TRIGGER donor_pledges_guard BEFORE INSERT OR UPDATE ON donor_pledges
  FOR EACH ROW EXECUTE FUNCTION donor_pledges_guard();

-- At commit, a new pledge has its first version (its amount from its first month).
CREATE FUNCTION donor_pledges_has_term() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.donor_pledge_terms t
                 WHERE t.tenant_id = NEW.tenant_id AND t.pledge_id = NEW.id AND t.version = 1) THEN
    RAISE EXCEPTION 'DONATION_PLEDGE_NO_TERM: a pledge has its amount from its first month'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION donor_pledges_has_term() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER donor_pledges_has_term AFTER INSERT ON donor_pledges
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION donor_pledges_has_term();

-- ───────────────────────── Pledge versions ─────────────────────────

-- Under the pledge's lock (a write of its row): versions 1, 2, … without a gap; version 1 is the
-- first month with an amount; a later one not before the first month nor after the last. A
-- version never changes.
CREATE FUNCTION donor_pledge_terms_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_first date;
  v_last date;
  v_next integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'DONATION_PLEDGE_TERM_FINAL: a pledge''s version never changes'
      USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.donor_pledges SET updated_at = updated_at
  WHERE id = NEW.pledge_id RETURNING first_month, last_month INTO v_first, v_last;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DONATION_PLEDGE_MISSING: no such pledge' USING ERRCODE = 'foreign_key_violation';
  END IF;
  SELECT coalesce(max(t.version), 0) + 1 INTO v_next FROM public.donor_pledge_terms t
  WHERE t.tenant_id = NEW.tenant_id AND t.pledge_id = NEW.pledge_id;
  IF NEW.version IS DISTINCT FROM v_next THEN
    RAISE EXCEPTION 'DONATION_PLEDGE_TERM_VERSION: the next version is %', v_next
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.version = 1 THEN
    IF NEW.from_month IS DISTINCT FROM v_first OR NEW.amount_paisa IS NULL THEN
      RAISE EXCEPTION 'DONATION_PLEDGE_TERM_FIRST: the first version is the first month''s amount'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.from_month < v_first OR (v_last IS NOT NULL AND NEW.from_month > v_last) THEN
    RAISE EXCEPTION 'DONATION_PLEDGE_TERM_MONTH: a version is for a month of the pledge'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION donor_pledge_terms_guard() FROM PUBLIC;
CREATE TRIGGER donor_pledge_terms_guard BEFORE INSERT OR UPDATE ON donor_pledge_terms
  FOR EACH ROW EXECUTE FUNCTION donor_pledge_terms_guard();

-- After a version: no month from its first on is paid beyond its new amount (an advance paid for
-- a month now paused or lowered is refused: void it first, or change from a later month, DC-7).
CREATE FUNCTION donor_pledge_terms_paid_check() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_month date;
BEGIN
  SELECT a.month INTO v_month
  FROM public.donor_pledge_allocations a
  JOIN public.donations d ON d.tenant_id = a.tenant_id AND d.id = a.donation_id
  WHERE a.tenant_id = NEW.tenant_id AND a.pledge_id = NEW.pledge_id
    AND a.month >= NEW.from_month AND d.status = 'ACTIVE'
  GROUP BY a.month
  HAVING sum(a.amount_paisa) > public.donor_pledge_month_amount(NEW.pledge_id, a.month)
  ORDER BY a.month LIMIT 1;
  IF v_month IS NOT NULL THEN
    RAISE EXCEPTION 'DONATION_PLEDGE_MONTH_PAID: % is paid beyond its new amount', v_month
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION donor_pledge_terms_paid_check() FROM PUBLIC;
CREATE TRIGGER donor_pledge_terms_paid_check AFTER INSERT ON donor_pledge_terms
  FOR EACH ROW EXECUTE FUNCTION donor_pledge_terms_paid_check();

-- ───────────────────────── Which months a chanda donation pays ─────────────────────────

-- Under the pledge's lock (a write of its row, so two payments of one month wait for each other
-- and the second sees the first): a live donation of the pledge's donor and fund, recorded in this
-- very transaction (its fund's counter issued its number now, 2a's check), for a month the pledge
-- asks something, never beyond what that month asks, at most 12 months after the donation's month
-- (DC-9, DC-24). The pledge's collector at that moment is recorded with it (DC-25). Which months
-- never change.
CREATE FUNCTION donor_pledge_allocations_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_donor uuid;
  v_fund uuid;
  v_status text;
  v_d_fund uuid;
  v_d_donor uuid;
  v_year integer;
  v_no integer;
  v_next integer;
  v_written boolean;
  v_amount integer;
  v_day date;
  v_collector uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'DONATION_CHANDA_FINAL: which months a donation paid never changes'
      USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.donor_pledges SET updated_at = updated_at
  WHERE id = NEW.pledge_id RETURNING donor_id, fund_id, collector_id
    INTO v_donor, v_fund, v_collector;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DONATION_PLEDGE_MISSING: no such pledge' USING ERRCODE = 'foreign_key_violation';
  END IF;
  NEW.collector_id := v_collector;
  SELECT d.status::text, d.fund_id, d.donor_id, d.receipt_year, d.receipt_no, d.received_on
    INTO v_status, v_d_fund, v_d_donor, v_year, v_no, v_day
  FROM public.donations d WHERE d.id = NEW.donation_id;
  IF v_status IS DISTINCT FROM 'ACTIVE' OR v_d_fund IS DISTINCT FROM v_fund
     OR v_d_donor IS DISTINCT FROM v_donor THEN
    RAISE EXCEPTION 'DONATION_CHANDA_PLEDGE: chanda is a live donation of the pledge''s donor and fund'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT c.next_value, c.issued_xact = pg_catalog.pg_current_xact_id() INTO v_next, v_written
  FROM public.donation_receipt_counters c
  WHERE c.tenant_id = NEW.tenant_id AND c.fund_id = v_d_fund AND c.year = v_year;
  IF v_next IS NULL OR v_written IS NOT TRUE OR v_no <> v_next - 1 THEN
    RAISE EXCEPTION 'DONATION_CHANDA_LATE: the months are recorded with their donation'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.month > (date_trunc('month', v_day) + interval '12 months')::date THEN
    RAISE EXCEPTION 'DONATION_CHANDA_AHEAD: % is more than 12 months after the donation''s month',
      NEW.month USING ERRCODE = 'check_violation';
  END IF;
  v_amount := public.donor_pledge_month_amount(NEW.pledge_id, NEW.month);
  IF v_amount = 0 THEN
    RAISE EXCEPTION 'DONATION_CHANDA_MONTH: % asks nothing (paused, or not a month of the pledge)',
      NEW.month USING ERRCODE = 'check_violation';
  END IF;
  IF public.donor_pledge_month_paid(NEW.pledge_id, NEW.month) + NEW.amount_paisa > v_amount THEN
    RAISE EXCEPTION 'DONATION_CHANDA_OVERPAID: % would be paid beyond its amount', NEW.month
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION donor_pledge_allocations_guard() FROM PUBLIC;
CREATE TRIGGER donor_pledge_allocations_guard BEFORE INSERT OR UPDATE ON donor_pledge_allocations
  FOR EACH ROW EXECUTE FUNCTION donor_pledge_allocations_guard();

-- At commit: a chanda donation's months are of one pledge and add up to its amount exactly.
CREATE FUNCTION donor_pledge_allocations_sum() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_amount integer;
  v_sum bigint;
  v_pledges integer;
BEGIN
  SELECT d.amount_paisa INTO v_amount FROM public.donations d WHERE d.id = NEW.donation_id;
  SELECT coalesce(sum(a.amount_paisa), 0), count(DISTINCT a.pledge_id) INTO v_sum, v_pledges
  FROM public.donor_pledge_allocations a
  WHERE a.tenant_id = NEW.tenant_id AND a.donation_id = NEW.donation_id;
  IF v_sum IS DISTINCT FROM v_amount::bigint OR v_pledges <> 1 THEN
    RAISE EXCEPTION 'DONATION_CHANDA_AMOUNT: a chanda donation''s months add up to its amount, of one pledge'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION donor_pledge_allocations_sum() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER donor_pledge_allocations_sum AFTER INSERT ON donor_pledge_allocations
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION donor_pledge_allocations_sum();

-- ───────────────────────── Paper receipt books ─────────────────────────

-- A book's series (DC-26): its number without the trailing number and hyphens (A-1, A-2 → A); a
-- number of digits only has none. The shared bookSeries() is the same rule.
CREATE FUNCTION donation_book_series(p_book_no text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT rtrim(regexp_replace(p_book_no, '[0-9]+$', ''), '-')
$$;
REVOKE ALL ON FUNCTION donation_book_series(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION donation_book_series(text) TO jantrik_app;

-- A new book needs an open fund (when it has one) and shares no leaf number with another book of
-- its series (under the series' advisory lock, the API's too: DC-26); its number, leaves, fund and
-- creator never change.
CREATE FUNCTION donation_receipt_books_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_active boolean;
  v_series text;
  v_other text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_series := public.donation_book_series(NEW.book_no);
    IF v_series <> '' THEN
      PERFORM pg_advisory_xact_lock(hashtextextended(
        'donations-book-series:' || NEW.tenant_id::text || ':' || v_series, 0));
      SELECT b.book_no INTO v_other FROM public.donation_receipt_books b
      WHERE b.tenant_id = NEW.tenant_id AND public.donation_book_series(b.book_no) = v_series
        AND b.first_leaf <= NEW.last_leaf AND NEW.first_leaf <= b.last_leaf
      LIMIT 1;
      IF v_other IS NOT NULL THEN
        RAISE EXCEPTION 'DONATION_BOOK_OVERLAP: book % of this series has these leaf numbers', v_other
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    IF NEW.fund_id IS NOT NULL THEN
      SELECT is_active INTO v_active FROM public.donation_funds WHERE id = NEW.fund_id FOR SHARE;
      IF v_active IS NOT TRUE THEN
        RAISE EXCEPTION 'DONATION_FUND_INACTIVE: a closed fund takes no new book'
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  ELSIF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.book_no IS DISTINCT FROM OLD.book_no OR NEW.first_leaf IS DISTINCT FROM OLD.first_leaf
     OR NEW.last_leaf IS DISTINCT FROM OLD.last_leaf OR NEW.fund_id IS DISTINCT FROM OLD.fund_id
     OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'DONATION_BOOK_FIXED: a book''s number, leaves and fund never change'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION donation_receipt_books_guard() FROM PUBLIC;
CREATE TRIGGER donation_receipt_books_guard BEFORE INSERT OR UPDATE ON donation_receipt_books
  FOR EACH ROW EXECUTE FUNCTION donation_receipt_books_guard();

-- Under the book's lock (a write of its row): an issue is created open, to an active collector, not
-- before the book's last return; it is returned once and then never changes (DC-13).
CREATE FUNCTION donation_book_issues_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_last date;
BEGIN
  UPDATE public.donation_receipt_books SET updated_at = updated_at WHERE id = NEW.book_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DONATION_BOOK_MISSING: no such book' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.returned_on IS NOT NULL OR NEW.returned_by_id IS NOT NULL OR NEW.return_note IS NOT NULL THEN
      RAISE EXCEPTION 'DONATION_BOOK_ISSUE_OPEN: an issue is created open'
        USING ERRCODE = 'check_violation';
    END IF;
    PERFORM public.donation_collector_require_active(NEW.collector_id);
    SELECT max(i.returned_on) INTO v_last FROM public.donation_book_issues i
    WHERE i.tenant_id = NEW.tenant_id AND i.book_id = NEW.book_id;
    IF v_last IS NOT NULL AND NEW.issued_on < v_last THEN
      RAISE EXCEPTION 'DONATION_BOOK_ISSUE_ORDER: a book is issued again on or after its return'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    IF OLD.returned_on IS NOT NULL THEN
      RAISE EXCEPTION 'DONATION_BOOK_RETURNED: a returned issue never changes'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
       OR NEW.book_id IS DISTINCT FROM OLD.book_id OR NEW.collector_id IS DISTINCT FROM OLD.collector_id
       OR NEW.issued_on IS DISTINCT FROM OLD.issued_on OR NEW.issued_by_id IS DISTINCT FROM OLD.issued_by_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'DONATION_BOOK_ISSUE_FIXED: an issue''s book, collector and day never change'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION donation_book_issues_guard() FROM PUBLIC;
CREATE TRIGGER donation_book_issues_guard BEFORE INSERT OR UPDATE ON donation_book_issues
  FOR EACH ROW EXECUTE FUNCTION donation_book_issues_guard();

-- Under the book's lock (a write of its row): a leaf of the book's range, of a book issued at least
-- once; the collector holding the book (or its last holder) is recorded with it (DC-25); a used
-- leaf names a live donation recorded in this very transaction (2a's counter check), of the book's
-- fund when it has one, its paper date not after the donation's day nor more than 365 days before
-- it (DC-4, DC-24). Each leaf once (the unique index); a leaf never changes (DC-14).
CREATE FUNCTION donation_book_leaves_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_first integer;
  v_last integer;
  v_book_fund uuid;
  v_status text;
  v_fund uuid;
  v_year integer;
  v_no integer;
  v_day date;
  v_next integer;
  v_written boolean;
  v_collector uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'DONATION_LEAF_FINAL: a recorded leaf never changes'
      USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.donation_receipt_books SET updated_at = updated_at
  WHERE id = NEW.book_id RETURNING first_leaf, last_leaf, fund_id INTO v_first, v_last, v_book_fund;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DONATION_BOOK_MISSING: no such book' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NEW.leaf_no < v_first OR NEW.leaf_no > v_last THEN
    RAISE EXCEPTION 'DONATION_LEAF_RANGE: leaf % is not in this book', NEW.leaf_no
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT i.collector_id INTO v_collector FROM public.donation_book_issues i
  WHERE i.tenant_id = NEW.tenant_id AND i.book_id = NEW.book_id
  ORDER BY i.returned_on IS NULL DESC, i.issued_on DESC, i.returned_on DESC, i.created_at DESC, i.id DESC
  LIMIT 1;
  IF v_collector IS NULL THEN
    RAISE EXCEPTION 'DONATION_BOOK_NOT_ISSUED: a book never issued has no written leaf'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.collector_id := v_collector;
  IF NEW.status = 'USED' THEN
    SELECT d.status::text, d.fund_id, d.receipt_year, d.receipt_no, d.received_on
      INTO v_status, v_fund, v_year, v_no, v_day
    FROM public.donations d WHERE d.id = NEW.donation_id;
    IF v_status IS DISTINCT FROM 'ACTIVE' THEN
      RAISE EXCEPTION 'DONATION_LEAF_DONATION: a used leaf names a live donation'
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT c.next_value, c.issued_xact = pg_catalog.pg_current_xact_id() INTO v_next, v_written
    FROM public.donation_receipt_counters c
    WHERE c.tenant_id = NEW.tenant_id AND c.fund_id = v_fund AND c.year = v_year;
    IF v_next IS NULL OR v_written IS NOT TRUE OR v_no <> v_next - 1 THEN
      RAISE EXCEPTION 'DONATION_LEAF_LATE: a leaf is recorded with its donation'
        USING ERRCODE = 'check_violation';
    END IF;
    IF v_book_fund IS NOT NULL AND v_book_fund IS DISTINCT FROM v_fund THEN
      RAISE EXCEPTION 'DONATION_BOOK_FUND: this book is for another fund'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.paper_date IS NOT NULL AND (NEW.paper_date > v_day OR NEW.paper_date < v_day - 365) THEN
      RAISE EXCEPTION 'DONATION_LEAF_DATE: a leaf is dated on its donation''s day or up to 365 days before'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION donation_book_leaves_guard() FROM PUBLIC;
CREATE TRIGGER donation_book_leaves_guard BEFORE INSERT OR UPDATE ON donation_book_leaves
  FOR EACH ROW EXECUTE FUNCTION donation_book_leaves_guard();

-- ───────────────────────── Request ids of ends, issues and returns ─────────────────────────

-- Under the pledge's or book's lock (a write of its row), after the change: an end's record names
-- the last month the pledge now has (or none); an issue's, the collector now holding the book; a
-- return's, a book now held by nobody. A record never changes (DC-23).
CREATE FUNCTION donation_chanda_requests_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_last date;
  v_open uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'DONATION_REQUEST_FINAL: a request''s record never changes'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.kind = 'PLEDGE_END' THEN
    UPDATE public.donor_pledges SET updated_at = updated_at
    WHERE id = NEW.pledge_id RETURNING last_month INTO v_last;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'DONATION_PLEDGE_MISSING: no such pledge' USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF NEW.last_month IS DISTINCT FROM v_last THEN
      RAISE EXCEPTION 'DONATION_REQUEST_STATE: an end''s record names the pledge''s last month'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    UPDATE public.donation_receipt_books SET updated_at = updated_at WHERE id = NEW.book_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'DONATION_BOOK_MISSING: no such book' USING ERRCODE = 'foreign_key_violation';
    END IF;
    SELECT i.collector_id INTO v_open FROM public.donation_book_issues i
    WHERE i.tenant_id = NEW.tenant_id AND i.book_id = NEW.book_id AND i.returned_on IS NULL;
    IF (NEW.kind = 'BOOK_ISSUE' AND v_open IS DISTINCT FROM NEW.collector_id)
       OR (NEW.kind = 'BOOK_RETURN' AND v_open IS NOT NULL) THEN
      RAISE EXCEPTION 'DONATION_REQUEST_STATE: an issue''s record names the holder, a return''s none'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION donation_chanda_requests_guard() FROM PUBLIC;
CREATE TRIGGER donation_chanda_requests_guard BEFORE INSERT OR UPDATE ON donation_chanda_requests
  FOR EACH ROW EXECUTE FUNCTION donation_chanda_requests_guard();
