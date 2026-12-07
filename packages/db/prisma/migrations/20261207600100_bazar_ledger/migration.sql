-- Build program item 8 (docs/plans/bazar-ledger.md): the boarding bazar ledger. Two tenant
-- tables, bazar_entries and bazar_entry_photos (forced RLS, composite keys, no DELETE), and the
-- new stored file kind's rule in the two kind CHECKs of stored_files (no other change to it).

-- CreateEnum
CREATE TYPE "bazar_category" AS ENUM ('BAZAR', 'FUEL', 'STAFF', 'UTENSILS', 'OTHER');

-- CreateEnum
CREATE TYPE "bazar_payment_method" AS ENUM ('CASH', 'BKASH', 'NAGAD', 'BANK', 'OTHER');

-- CreateEnum
CREATE TYPE "bazar_entry_status" AS ENUM ('ACTIVE', 'VOID');

-- CreateTable
CREATE TABLE "bazar_entries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "spent_on" DATE NOT NULL,
    "category" "bazar_category" NOT NULL,
    "items" TEXT NOT NULL,
    "amount_paisa" INTEGER NOT NULL,
    "method" "bazar_payment_method" NOT NULL,
    "reference" TEXT,
    "buyer_user_id" UUID,
    "buyer_name" TEXT,
    "shop_name" TEXT,
    "note" TEXT,
    "recorded_by_id" UUID NOT NULL,
    "recorded_on" DATE NOT NULL,
    "client_request_id" UUID NOT NULL,
    "status" "bazar_entry_status" NOT NULL DEFAULT 'ACTIVE',
    "voided_at" TIMESTAMPTZ(3),
    "voided_by_id" UUID,
    "void_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bazar_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bazar_entry_photos" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "entry_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "file_kind" "stored_file_kind" NOT NULL DEFAULT 'BAZAR_MEMO',
    "position" SMALLINT NOT NULL,
    "added_by_id" UUID NOT NULL,
    "client_request_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bazar_entry_photos_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "bazar_entries_tenant_id_spent_on_idx" ON "bazar_entries"("tenant_id", "spent_on");

-- CreateIndex
CREATE UNIQUE INDEX "bazar_entries_tenant_id_id_key" ON "bazar_entries"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "bazar_entries_tenant_id_client_request_id_key" ON "bazar_entries"("tenant_id", "client_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "bazar_entry_photos_tenant_id_id_key" ON "bazar_entry_photos"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "bazar_entry_photos_tenant_id_file_id_file_kind_key" ON "bazar_entry_photos"("tenant_id", "file_id", "file_kind");

-- CreateIndex
CREATE UNIQUE INDEX "bazar_entry_photos_tenant_id_entry_id_position_key" ON "bazar_entry_photos"("tenant_id", "entry_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "bazar_entry_photos_tenant_id_client_request_id_key" ON "bazar_entry_photos"("tenant_id", "client_request_id");

-- AddForeignKey
ALTER TABLE "bazar_entries" ADD CONSTRAINT "bazar_entries_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bazar_entries" ADD CONSTRAINT "bazar_entries_buyer_user_id_fkey" FOREIGN KEY ("buyer_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bazar_entries" ADD CONSTRAINT "bazar_entries_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bazar_entries" ADD CONSTRAINT "bazar_entries_voided_by_id_fkey" FOREIGN KEY ("voided_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bazar_entry_photos" ADD CONSTRAINT "bazar_entry_photos_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bazar_entry_photos" ADD CONSTRAINT "bazar_entry_photos_tenant_id_entry_id_fkey" FOREIGN KEY ("tenant_id", "entry_id") REFERENCES "bazar_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bazar_entry_photos" ADD CONSTRAINT "bazar_entry_photos_tenant_id_file_id_file_kind_fkey" FOREIGN KEY ("tenant_id", "file_id", "file_kind") REFERENCES "stored_files"("tenant_id", "id", "kind") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bazar_entry_photos" ADD CONSTRAINT "bazar_entry_photos_added_by_id_fkey" FOREIGN KEY ("added_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───── Hand-written (build program item 8, docs/plans/bazar-ledger.md) ─────
-- The boarding kitchen's own ledger: money spent, never edited or deleted, voided once with a
-- reason (BZ-9), memo photos never changed or removed (BZ-10). Not posted into the books (BZ-1).
-- Every CHECK tests nullable columns with IS [NOT] NULL first (a NULL CHECK passes).
--
-- Prisma does not run a migration in one transaction (a statement that fails leaves the ones
-- before it applied), so the stored_files CHECKs below are added NOT VALID (a brief lock, no
-- scan) and then validated (a scan that lets reads and writes go on), as
-- 20261113000000_devices_hardening does.

-- ───────────────────────────── RLS ─────────────────────────────
ALTER TABLE bazar_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE bazar_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON bazar_entries
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE bazar_entry_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE bazar_entry_photos FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON bazar_entry_photos
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- No DELETE: money is voided, never deleted. An entry's only change is its void (these columns,
-- once: trigger). A memo photo is never changed or removed, so its file cannot be deleted either.
GRANT SELECT, INSERT ON bazar_entries TO jantrik_app;
GRANT UPDATE (status, voided_at, voided_by_id, void_reason, updated_at) ON bazar_entries TO jantrik_app;
GRANT SELECT, INSERT ON bazar_entry_photos TO jantrik_app;

-- ───────────────────────────── CHECKs ─────────────────────────────
-- Text: 1–n characters after trimming and no control, bidi-control, separator or byte-order
-- character (the donations' rule; the API refuses every format character first). A reference:
-- the donations' form, never for cash (BZ-7). Amounts: 1 paisa to ৳10 lakh (BZ-6). The day it
-- was recorded is the API's today then (BZ-16: the accountant's same-day rule reads it, not
-- created_at, which is the database's clock); the day spent lies in that day's window (BZ-3: the
-- 1st of the month before, to that day). Plain timestamp arithmetic: immutable.
ALTER TABLE bazar_entries
  ADD CONSTRAINT bazar_entries_spent_on CHECK (spent_on >= DATE '2000-01-01'),
  ADD CONSTRAINT bazar_entries_recorded_on CHECK (
    spent_on <= recorded_on
    AND spent_on >= (date_trunc('month', recorded_on::timestamp) - interval '1 month')::date),
  ADD CONSTRAINT bazar_entries_amount CHECK (amount_paisa BETWEEN 1 AND 100000000),
  ADD CONSTRAINT bazar_entries_items CHECK (
    char_length(btrim(items)) BETWEEN 1 AND 500
    AND items !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]'),
  ADD CONSTRAINT bazar_entries_reference CHECK (
    (reference IS NULL OR reference ~ '^[A-Z0-9-]{3,30}$')
    AND (method <> 'CASH' OR reference IS NULL)),
  -- The buyer: a staff member or a typed name, exactly one (BZ-8).
  ADD CONSTRAINT bazar_entries_one_buyer CHECK (num_nonnulls(buyer_user_id, buyer_name) = 1),
  ADD CONSTRAINT bazar_entries_buyer_name CHECK (
    buyer_name IS NULL OR (char_length(btrim(buyer_name)) BETWEEN 1 AND 100
    AND buyer_name !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]')),
  ADD CONSTRAINT bazar_entries_shop_name CHECK (
    shop_name IS NULL OR (char_length(btrim(shop_name)) BETWEEN 1 AND 100
    AND shop_name !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]')),
  ADD CONSTRAINT bazar_entries_note CHECK (
    note IS NULL OR (char_length(btrim(note)) BETWEEN 1 AND 300
    AND note !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]')),
  ADD CONSTRAINT bazar_entries_void CHECK (
    (status = 'ACTIVE' AND voided_at IS NULL AND voided_by_id IS NULL AND void_reason IS NULL)
    OR (status = 'VOID' AND voided_at IS NOT NULL AND voided_by_id IS NOT NULL
        AND void_reason IS NOT NULL AND char_length(btrim(void_reason)) BETWEEN 3 AND 500
        AND void_reason !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]'));

-- A memo photo's file is always a memo photo (part of the key, docs/files.md), and an entry has
-- at most four (positions 1–4, once each).
ALTER TABLE bazar_entry_photos
  ADD CONSTRAINT bazar_entry_photos_file_kind CHECK (file_kind = 'BAZAR_MEMO'),
  ADD CONSTRAINT bazar_entry_photos_position CHECK (position BETWEEN 1 AND 4);

-- The stored files' formats and caps per kind (docs/files.md, FILE_LIMITS in
-- packages/shared/src/files.ts) gain BAZAR_MEMO: a JPEG of at most 256 KB. Every other kind's
-- rule is the same as in 20261116100000, word for word. Dropped and added in one statement (never
-- a moment without them), NOT VALID (the table's lock only briefly, no scan: every row already
-- meets the old rules, which the new ones contain), then validated.
ALTER TABLE stored_files
  DROP CONSTRAINT stored_files_mime,
  DROP CONSTRAINT stored_files_size,
  ADD CONSTRAINT stored_files_mime CHECK (
    (kind IN ('STUDENT_PHOTO', 'APPLICANT_PHOTO') AND mime = 'image/jpeg')
    OR (kind IN ('LOGO', 'SEAL') AND mime IN ('image/png', 'image/webp'))
    OR (kind = 'SIGNATURE' AND mime = 'image/png')
    OR (kind = 'DOCUMENT_ASSET' AND mime IN ('image/jpeg', 'image/png', 'image/webp'))
    OR (kind = 'BAZAR_MEMO' AND mime = 'image/jpeg')
  ) NOT VALID,
  ADD CONSTRAINT stored_files_size CHECK (
    size_bytes = octet_length(bytes)
    AND size_bytes > 0
    AND size_bytes <= CASE kind
      WHEN 'STUDENT_PHOTO' THEN 204800
      WHEN 'APPLICANT_PHOTO' THEN 204800
      WHEN 'DOCUMENT_ASSET' THEN 262144
      WHEN 'BAZAR_MEMO' THEN 262144
      ELSE 102400
    END
  ) NOT VALID;
ALTER TABLE stored_files VALIDATE CONSTRAINT stored_files_mime;
ALTER TABLE stored_files VALIDATE CONSTRAINT stored_files_size;

-- ───────────────────────────── Triggers ─────────────────────────────
-- Plain (invoker) plpgsql with a pinned search_path: RLS applies inside them. No context call, so
-- no per-row signature check.

-- An entry is created live, never dated or recorded after the institute's today (its timezone,
-- the database's clock at the insert: the API checks the window against its own today first,
-- BZ-3; a test day before the real one passes, BZ-16).
CREATE FUNCTION bazar_entries_insert_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_timezone text;
  v_today date;
BEGIN
  IF NEW.status IS DISTINCT FROM 'ACTIVE' OR NEW.voided_at IS NOT NULL
     OR NEW.voided_by_id IS NOT NULL OR NEW.void_reason IS NOT NULL THEN
    RAISE EXCEPTION 'BAZAR_ENTRY_CREATED_LIVE: an entry is created live, never void'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT timezone INTO v_timezone FROM public.tenants WHERE id = NEW.tenant_id;
  -- clock_timestamp(), not now(): a request's transaction may have begun before midnight.
  v_today := (clock_timestamp() AT TIME ZONE coalesce(v_timezone, 'Asia/Dhaka'))::date;
  IF NEW.spent_on > v_today THEN
    RAISE EXCEPTION 'BAZAR_ENTRY_FUTURE_DATE: an entry is never dated after the institute''s today'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.recorded_on > v_today THEN
    RAISE EXCEPTION 'BAZAR_ENTRY_RECORDED_FUTURE: an entry is never recorded after the institute''s today'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION bazar_entries_insert_guard() FROM PUBLIC;
CREATE TRIGGER bazar_entries_insert_guard
  BEFORE INSERT ON bazar_entries
  FOR EACH ROW EXECUTE FUNCTION bazar_entries_insert_guard();

-- A void is final: ACTIVE → VOID once, and nothing but the void columns changes (not the money,
-- not the reason afterwards), for every role (BZ-9).
CREATE FUNCTION bazar_entries_void_only() RETURNS trigger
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
  RAISE EXCEPTION 'BAZAR_ENTRY_VOID_ONLY: an entry can only be voided, once'
    USING ERRCODE = 'check_violation';
END
$$;
REVOKE ALL ON FUNCTION bazar_entries_void_only() FROM PUBLIC;
CREATE TRIGGER bazar_entries_void_only
  BEFORE UPDATE ON bazar_entries
  FOR EACH ROW EXECUTE FUNCTION bazar_entries_void_only();

-- A memo photo only on a live entry (BZ-10). The entry's row is locked FOR SHARE (the foreign
-- key's own KEY SHARE lets a void through), so a void and a photo of one entry never cross: the
-- later one waits and then sees the other.
CREATE FUNCTION bazar_entry_photos_insert_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_status text;
BEGIN
  SELECT status::text INTO v_status FROM public.bazar_entries
  WHERE tenant_id = NEW.tenant_id AND id = NEW.entry_id FOR SHARE;
  IF v_status IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'BAZAR_PHOTO_ENTRY_VOID: a memo photo is added to a live entry only'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION bazar_entry_photos_insert_guard() FROM PUBLIC;
CREATE TRIGGER bazar_entry_photos_insert_guard
  BEFORE INSERT ON bazar_entry_photos
  FOR EACH ROW EXECUTE FUNCTION bazar_entry_photos_insert_guard();
