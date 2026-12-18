-- Phase 2 item 4, the library (docs/plans/phase2.md → P2-4, docs/library.md): the lending rules,
-- categories, keepers, titles, their copies (each accession number is its barcode) and the loans.
-- Six new tenant tables; no policy, grant, column or function of an existing table changes.
-- Nothing in the library is deleted: no DELETE grant on any of them.

-- CreateEnum
CREATE TYPE "library_copy_state" AS ENUM ('AVAILABLE', 'ON_LOAN', 'LOST', 'DAMAGED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "library_loan_end" AS ENUM ('RETURNED', 'LOST');

-- CreateTable
CREATE TABLE "library_settings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "student_loan_days" SMALLINT NOT NULL DEFAULT 14,
    "staff_loan_days" SMALLINT NOT NULL DEFAULT 30,
    "student_max_loans" SMALLINT NOT NULL DEFAULT 2,
    "staff_max_loans" SMALLINT NOT NULL DEFAULT 5,
    "max_renewals" SMALLINT NOT NULL DEFAULT 2,
    "accession_prefix" TEXT NOT NULL DEFAULT 'L',
    "last_accession_no" INTEGER NOT NULL DEFAULT 0,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "library_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "library_categories" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name_bn" TEXT NOT NULL,
    "name_en" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "library_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "library_keepers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "added_by_id" UUID NOT NULL,
    "added_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMPTZ(3),
    "removed_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "library_keepers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "library_titles" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "authors" TEXT,
    "publisher" TEXT,
    "edition" TEXT,
    "published_year" SMALLINT,
    "isbn" TEXT,
    "category_id" UUID,
    "language" TEXT NOT NULL DEFAULT 'bn',
    "shelf" TEXT,
    "note" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "library_titles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "library_copies" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "title_id" UUID NOT NULL,
    "accession_no" TEXT NOT NULL,
    "state" "library_copy_state" NOT NULL DEFAULT 'AVAILABLE',
    "state_note" TEXT,
    "state_changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "library_copies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "library_loans" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "copy_id" UUID NOT NULL,
    "title_id" UUID NOT NULL,
    "student_id" UUID,
    "staff_user_id" UUID,
    "issued_on" DATE NOT NULL,
    "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "issued_by_id" UUID NOT NULL,
    "due_on" DATE NOT NULL,
    "renewals" SMALLINT NOT NULL DEFAULT 0,
    "last_renewed_at" TIMESTAMPTZ(3),
    "closed_at" TIMESTAMPTZ(3),
    "closed_on" DATE,
    "closed_by_id" UUID,
    "closed_as" "library_loan_end",
    "close_note" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "library_loans_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "library_settings_tenant_id_key" ON "library_settings"("tenant_id");

-- CreateIndex
CREATE INDEX "library_settings_updated_by_id_idx" ON "library_settings"("updated_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "library_settings_tenant_id_id_key" ON "library_settings"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "library_categories_tenant_id_id_key" ON "library_categories"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "library_categories_tenant_id_name_bn_key" ON "library_categories"("tenant_id", "name_bn");

-- CreateIndex
CREATE INDEX "library_keepers_added_by_id_idx" ON "library_keepers"("added_by_id");

-- CreateIndex
CREATE INDEX "library_keepers_removed_by_id_idx" ON "library_keepers"("removed_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "library_keepers_tenant_id_id_key" ON "library_keepers"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "library_keepers_tenant_id_user_id_key" ON "library_keepers"("tenant_id", "user_id");

-- CreateIndex
CREATE INDEX "library_titles_tenant_id_title_idx" ON "library_titles"("tenant_id", "title");

-- CreateIndex
CREATE INDEX "library_titles_tenant_id_category_id_idx" ON "library_titles"("tenant_id", "category_id");

-- CreateIndex
CREATE INDEX "library_titles_tenant_id_isbn_idx" ON "library_titles"("tenant_id", "isbn");

-- CreateIndex
CREATE INDEX "library_titles_created_by_id_idx" ON "library_titles"("created_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "library_titles_tenant_id_id_key" ON "library_titles"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "library_copies_tenant_id_title_id_idx" ON "library_copies"("tenant_id", "title_id");

-- CreateIndex
CREATE INDEX "library_copies_tenant_id_state_idx" ON "library_copies"("tenant_id", "state");

-- CreateIndex
CREATE INDEX "library_copies_created_by_id_idx" ON "library_copies"("created_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "library_copies_tenant_id_id_key" ON "library_copies"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "library_copies_tenant_id_id_title_id_key" ON "library_copies"("tenant_id", "id", "title_id");

-- CreateIndex
CREATE UNIQUE INDEX "library_copies_tenant_id_accession_no_key" ON "library_copies"("tenant_id", "accession_no");

-- CreateIndex
CREATE INDEX "library_loans_open_due_idx" ON "library_loans"("tenant_id", "due_on") WHERE (closed_at IS NULL);

-- CreateIndex
CREATE INDEX "library_loans_tenant_id_copy_id_issued_at_idx" ON "library_loans"("tenant_id", "copy_id", "issued_at");

-- CreateIndex
CREATE INDEX "library_loans_tenant_id_student_id_issued_at_idx" ON "library_loans"("tenant_id", "student_id", "issued_at");

-- CreateIndex
CREATE INDEX "library_loans_tenant_id_staff_user_id_issued_at_idx" ON "library_loans"("tenant_id", "staff_user_id", "issued_at");

-- CreateIndex
CREATE INDEX "library_loans_tenant_id_title_id_issued_on_idx" ON "library_loans"("tenant_id", "title_id", "issued_on");

-- CreateIndex
CREATE INDEX "library_loans_tenant_id_issued_at_idx" ON "library_loans"("tenant_id", "issued_at");

-- CreateIndex
CREATE INDEX "library_loans_tenant_id_closed_at_idx" ON "library_loans"("tenant_id", "closed_at");

-- CreateIndex
CREATE INDEX "library_loans_issued_by_id_idx" ON "library_loans"("issued_by_id");

-- CreateIndex
CREATE INDEX "library_loans_closed_by_id_idx" ON "library_loans"("closed_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "library_loans_tenant_id_id_key" ON "library_loans"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "library_loans_open_copy" ON "library_loans"("tenant_id", "copy_id") WHERE (closed_at IS NULL);

-- AddForeignKey
ALTER TABLE "library_settings" ADD CONSTRAINT "library_settings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "library_settings" ADD CONSTRAINT "library_settings_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "library_categories" ADD CONSTRAINT "library_categories_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "library_keepers" ADD CONSTRAINT "library_keepers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "library_keepers" ADD CONSTRAINT "library_keepers_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "staff_profiles"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "library_keepers" ADD CONSTRAINT "library_keepers_added_by_id_fkey" FOREIGN KEY ("added_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "library_keepers" ADD CONSTRAINT "library_keepers_removed_by_id_fkey" FOREIGN KEY ("removed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "library_titles" ADD CONSTRAINT "library_titles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "library_titles" ADD CONSTRAINT "library_titles_tenant_id_category_id_fkey" FOREIGN KEY ("tenant_id", "category_id") REFERENCES "library_categories"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "library_titles" ADD CONSTRAINT "library_titles_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "library_copies" ADD CONSTRAINT "library_copies_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "library_copies" ADD CONSTRAINT "library_copies_tenant_id_title_id_fkey" FOREIGN KEY ("tenant_id", "title_id") REFERENCES "library_titles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "library_copies" ADD CONSTRAINT "library_copies_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "library_loans" ADD CONSTRAINT "library_loans_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "library_loans" ADD CONSTRAINT "library_loans_tenant_id_copy_id_title_id_fkey" FOREIGN KEY ("tenant_id", "copy_id", "title_id") REFERENCES "library_copies"("tenant_id", "id", "title_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "library_loans" ADD CONSTRAINT "library_loans_tenant_id_student_id_fkey" FOREIGN KEY ("tenant_id", "student_id") REFERENCES "students"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "library_loans" ADD CONSTRAINT "library_loans_tenant_id_staff_user_id_fkey" FOREIGN KEY ("tenant_id", "staff_user_id") REFERENCES "staff_profiles"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "library_loans" ADD CONSTRAINT "library_loans_issued_by_id_fkey" FOREIGN KEY ("issued_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "library_loans" ADD CONSTRAINT "library_loans_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───────────────────────────── Row-Level Security ─────────────────────────────
-- Forced RLS with the wrapped tenant_isolation policy, like every tenant table.
ALTER TABLE library_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE library_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON library_settings
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE library_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE library_categories FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON library_categories
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE library_keepers ENABLE ROW LEVEL SECURITY;
ALTER TABLE library_keepers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON library_keepers
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE library_titles ENABLE ROW LEVEL SECURITY;
ALTER TABLE library_titles FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON library_titles
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE library_copies ENABLE ROW LEVEL SECURITY;
ALTER TABLE library_copies FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON library_copies
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE library_loans ENABLE ROW LEVEL SECURITY;
ALTER TABLE library_loans FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON library_loans
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- The rules and the accession counter (P2-4.4, P2-4.7).
GRANT SELECT, INSERT ON library_settings TO jantrik_app;
GRANT UPDATE (student_loan_days, staff_loan_days, student_max_loans, staff_max_loans, max_renewals,
  accession_prefix, last_accession_no, updated_by_id, updated_at) ON library_settings TO jantrik_app;

-- A category is turned off, never deleted: its titles keep it (P2-4.3).
GRANT SELECT, INSERT ON library_categories TO jantrik_app;
GRANT UPDATE (name_bn, name_en, sort_order, is_active, updated_at) ON library_categories TO jantrik_app;

-- A keeper is removed (and may be added again) by the columns, never deleted (P2-4.2).
GRANT SELECT, INSERT ON library_keepers TO jantrik_app;
GRANT UPDATE (added_by_id, added_at, removed_at, removed_by_id, updated_at) ON library_keepers
  TO jantrik_app;

-- A title's details change; its creator never does.
GRANT SELECT, INSERT ON library_titles TO jantrik_app;
GRANT UPDATE (title, authors, publisher, edition, published_year, isbn, category_id, language, shelf,
  note, updated_at) ON library_titles TO jantrik_app;

-- A copy keeps its title and its accession number (the printed label); only its state moves
-- (P2-4.5). Withdrawn, never deleted.
GRANT SELECT, INSERT ON library_copies TO jantrik_app;
GRANT UPDATE (state, state_note, state_changed_at, updated_at) ON library_copies TO jantrik_app;

-- Loans are history: who borrowed what and when never changes; only a renewal and the closing
-- columns are written later (P2-4.8).
GRANT SELECT, INSERT ON library_loans TO jantrik_app;
GRANT UPDATE (due_on, renewals, last_renewed_at, closed_at, closed_on, closed_by_id, closed_as,
  close_note, updated_at) ON library_loans TO jantrik_app;

-- ───────────────────────────── CHECKs ─────────────────────────────
-- Names are one line of plain text; notes may break lines; no other control or direction-override
-- character, trimmed, something besides spaces (the API's zod schemas say the same).
ALTER TABLE library_settings
  ADD CONSTRAINT library_settings_loan_days
    CHECK (student_loan_days BETWEEN 1 AND 365 AND staff_loan_days BETWEEN 1 AND 365),
  ADD CONSTRAINT library_settings_max_loans
    CHECK (student_max_loans BETWEEN 1 AND 50 AND staff_max_loans BETWEEN 1 AND 50),
  ADD CONSTRAINT library_settings_max_renewals CHECK (max_renewals BETWEEN 0 AND 10),
  ADD CONSTRAINT library_settings_accession_prefix CHECK (accession_prefix ~ '^[A-Z0-9]{0,8}$'),
  ADD CONSTRAINT library_settings_last_accession_no CHECK (last_accession_no >= 0);

ALTER TABLE library_categories
  ADD CONSTRAINT library_categories_name_bn
    CHECK (char_length(name_bn) BETWEEN 1 AND 60 AND name_bn = btrim(name_bn) AND name_bn ~ '\S'
      AND name_bn !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'),
  ADD CONSTRAINT library_categories_name_en
    CHECK (name_en IS NULL OR (char_length(name_en) BETWEEN 1 AND 60 AND name_en = btrim(name_en)
      AND name_en ~ '\S' AND name_en !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')),
  ADD CONSTRAINT library_categories_sort_order CHECK (sort_order >= 0);

-- Removed exactly with who removed them.
ALTER TABLE library_keepers
  ADD CONSTRAINT library_keepers_removed CHECK ((removed_at IS NULL) = (removed_by_id IS NULL));

ALTER TABLE library_titles
  ADD CONSTRAINT library_titles_title
    CHECK (char_length(title) BETWEEN 1 AND 300 AND title = btrim(title) AND title ~ '\S'
      AND title !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'),
  ADD CONSTRAINT library_titles_authors
    CHECK (authors IS NULL OR (char_length(authors) BETWEEN 1 AND 300 AND authors = btrim(authors)
      AND authors ~ '\S' AND authors !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')),
  ADD CONSTRAINT library_titles_publisher
    CHECK (publisher IS NULL OR (char_length(publisher) BETWEEN 1 AND 200
      AND publisher = btrim(publisher) AND publisher ~ '\S'
      AND publisher !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')),
  ADD CONSTRAINT library_titles_edition
    CHECK (edition IS NULL OR (char_length(edition) BETWEEN 1 AND 60 AND edition = btrim(edition)
      AND edition ~ '\S' AND edition !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')),
  ADD CONSTRAINT library_titles_published_year
    CHECK (published_year IS NULL OR published_year BETWEEN 1000 AND 2100),
  -- ISBN-10 (its check digit may be X) or ISBN-13, ASCII digits; the API checks the checksum.
  ADD CONSTRAINT library_titles_isbn
    CHECK (isbn IS NULL OR isbn ~ '^([0-9]{9}[0-9X]|97[89][0-9]{10})$'),
  ADD CONSTRAINT library_titles_language CHECK (language IN ('bn', 'en', 'ar', 'other')),
  ADD CONSTRAINT library_titles_shelf
    CHECK (shelf IS NULL OR (char_length(shelf) BETWEEN 1 AND 60 AND shelf = btrim(shelf)
      AND shelf ~ '\S' AND shelf !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')),
  ADD CONSTRAINT library_titles_note
    CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 1000
      AND note = btrim(note, E' \t\n') AND note ~ '\S'
      AND note !~ '[\u0001-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'));

-- The accession number is the barcode: upper-case ASCII letters, digits, '-', '.', '/' (P2-4.4).
ALTER TABLE library_copies
  ADD CONSTRAINT library_copies_accession_no
    CHECK (accession_no ~ '^[A-Z0-9][A-Z0-9./-]{0,29}$'),
  ADD CONSTRAINT library_copies_state_note
    CHECK (state_note IS NULL OR (char_length(state_note) BETWEEN 1 AND 500
      AND state_note = btrim(state_note, E' \t\n') AND state_note ~ '\S'
      AND state_note !~ '[\u0001-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'));

-- Exactly one borrower; due on or after the day it went out; closed with all of its columns or
-- none of them, on or after the day it went out (P2-4.6, P2-4.8).
ALTER TABLE library_loans
  ADD CONSTRAINT library_loans_one_member
    CHECK ((student_id IS NULL) <> (staff_user_id IS NULL)),
  ADD CONSTRAINT library_loans_due CHECK (due_on >= issued_on),
  ADD CONSTRAINT library_loans_renewals CHECK (renewals BETWEEN 0 AND 50),
  ADD CONSTRAINT library_loans_renewed
    CHECK ((renewals = 0) = (last_renewed_at IS NULL)),
  ADD CONSTRAINT library_loans_closed
    CHECK ((closed_at IS NULL) = (closed_on IS NULL)
      AND (closed_at IS NULL) = (closed_by_id IS NULL)
      AND (closed_at IS NULL) = (closed_as IS NULL)
      AND (close_note IS NULL OR closed_at IS NOT NULL)
      AND (closed_on IS NULL OR closed_on >= issued_on)),
  ADD CONSTRAINT library_loans_close_note
    CHECK (close_note IS NULL OR (char_length(close_note) BETWEEN 1 AND 500
      AND close_note = btrim(close_note, E' \t\n') AND close_note ~ '\S'
      AND close_note !~ '[\u0001-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'));
