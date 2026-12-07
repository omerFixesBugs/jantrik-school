-- Build program item 7 (docs/plans/board-registration.md): Befaq and other boards' registration.
-- Five new tenant tables; foreign keys to existing tables only, and no grant, policy, column or
-- function on an existing table changes. No backfill (FORCE RLS hides tenant rows from this owner
-- session anyway): a list is created on its first markaz/fee save or registration.

-- CreateTable
CREATE TABLE "exam_boards" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name_bn" TEXT NOT NULL,
    "name_en" TEXT,
    "name_ar" TEXT,
    "short_name" TEXT,
    "address_bn" TEXT,
    "address_en" TEXT,
    "address_ar" TEXT,
    "ilhaq_no" TEXT,
    "logo_file_id" UUID,
    "logo_file_kind" "stored_file_kind" NOT NULL DEFAULT 'LOGO',
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "exam_boards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exam_board_marhalas" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "board_id" UUID NOT NULL,
    "name_bn" TEXT NOT NULL,
    "name_en" TEXT,
    "name_ar" TEXT,
    "class_level_id" UUID,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "exam_board_marhalas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "board_exam_years" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "board_id" UUID NOT NULL,
    "hijri_year" SMALLINT NOT NULL,
    "gregorian_year" SMALLINT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "board_exam_years_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "board_registration_lists" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "board_id" UUID NOT NULL,
    "exam_year_id" UUID NOT NULL,
    "marhala_id" UUID NOT NULL,
    "markaz_name_bn" TEXT,
    "markaz_name_ar" TEXT,
    "markaz_code" TEXT,
    "registration_fee_paisa" INTEGER NOT NULL DEFAULT 0,
    "exam_fee_paisa" INTEGER NOT NULL DEFAULT 0,
    "finalized_at" TIMESTAMPTZ(3),
    "finalized_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "board_registration_lists_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "board_candidates" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "exam_year_id" UUID NOT NULL,
    "list_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "serial_no" INTEGER NOT NULL,
    "name_bn" TEXT,
    "name_en" TEXT,
    "name_ar" TEXT,
    "father_name_bn" TEXT,
    "father_name_en" TEXT,
    "father_name_ar" TEXT,
    "mother_name_bn" TEXT,
    "mother_name_en" TEXT,
    "mother_name_ar" TEXT,
    "date_of_birth" DATE,
    "registration_no" TEXT,
    "class_name_bn" TEXT,
    "class_name_en" TEXT,
    "section_name" TEXT,
    "roll" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "board_candidates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "exam_boards_tenant_id_id_key" ON "exam_boards"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_boards_tenant_id_logo_file_id_logo_file_kind_key" ON "exam_boards"("tenant_id", "logo_file_id", "logo_file_kind");

-- CreateIndex
CREATE UNIQUE INDEX "exam_boards_tenant_id_name_bn_key" ON "exam_boards"("tenant_id", "name_bn");

-- CreateIndex
CREATE INDEX "exam_board_marhalas_tenant_id_class_level_id_idx" ON "exam_board_marhalas"("tenant_id", "class_level_id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_board_marhalas_tenant_id_id_key" ON "exam_board_marhalas"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_board_marhalas_tenant_id_board_id_id_key" ON "exam_board_marhalas"("tenant_id", "board_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_board_marhalas_tenant_id_board_id_name_bn_key" ON "exam_board_marhalas"("tenant_id", "board_id", "name_bn");

-- CreateIndex
CREATE UNIQUE INDEX "board_exam_years_tenant_id_id_key" ON "board_exam_years"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "board_exam_years_tenant_id_board_id_id_key" ON "board_exam_years"("tenant_id", "board_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "board_exam_years_tenant_id_board_id_hijri_year_key" ON "board_exam_years"("tenant_id", "board_id", "hijri_year");

-- CreateIndex
CREATE INDEX "board_registration_lists_tenant_id_board_id_marhala_id_idx" ON "board_registration_lists"("tenant_id", "board_id", "marhala_id");

-- CreateIndex
CREATE UNIQUE INDEX "board_registration_lists_tenant_id_id_key" ON "board_registration_lists"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "board_registration_lists_tenant_id_exam_year_id_id_key" ON "board_registration_lists"("tenant_id", "exam_year_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "board_registration_lists_tenant_id_exam_year_id_marhala_id_key" ON "board_registration_lists"("tenant_id", "exam_year_id", "marhala_id");

-- CreateIndex
CREATE INDEX "board_candidates_tenant_id_student_id_created_at_idx" ON "board_candidates"("tenant_id", "student_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "board_candidates_tenant_id_id_key" ON "board_candidates"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "board_candidates_tenant_id_exam_year_id_student_id_key" ON "board_candidates"("tenant_id", "exam_year_id", "student_id");

-- CreateIndex
CREATE UNIQUE INDEX "board_candidates_one_registration_no" ON "board_candidates"("tenant_id", "exam_year_id", "registration_no") WHERE (registration_no IS NOT NULL);

-- AddForeignKey
ALTER TABLE "exam_boards" ADD CONSTRAINT "exam_boards_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "exam_boards" ADD CONSTRAINT "exam_boards_tenant_id_logo_file_id_logo_file_kind_fkey" FOREIGN KEY ("tenant_id", "logo_file_id", "logo_file_kind") REFERENCES "stored_files"("tenant_id", "id", "kind") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "exam_board_marhalas" ADD CONSTRAINT "exam_board_marhalas_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "exam_board_marhalas" ADD CONSTRAINT "exam_board_marhalas_tenant_id_board_id_fkey" FOREIGN KEY ("tenant_id", "board_id") REFERENCES "exam_boards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "exam_board_marhalas" ADD CONSTRAINT "exam_board_marhalas_tenant_id_class_level_id_fkey" FOREIGN KEY ("tenant_id", "class_level_id") REFERENCES "class_levels"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "board_exam_years" ADD CONSTRAINT "board_exam_years_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "board_exam_years" ADD CONSTRAINT "board_exam_years_tenant_id_board_id_fkey" FOREIGN KEY ("tenant_id", "board_id") REFERENCES "exam_boards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "board_registration_lists" ADD CONSTRAINT "board_registration_lists_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "board_registration_lists" ADD CONSTRAINT "board_registration_lists_tenant_id_board_id_exam_year_id_fkey" FOREIGN KEY ("tenant_id", "board_id", "exam_year_id") REFERENCES "board_exam_years"("tenant_id", "board_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "board_registration_lists" ADD CONSTRAINT "board_registration_lists_tenant_id_board_id_marhala_id_fkey" FOREIGN KEY ("tenant_id", "board_id", "marhala_id") REFERENCES "exam_board_marhalas"("tenant_id", "board_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "board_registration_lists" ADD CONSTRAINT "board_registration_lists_finalized_by_id_fkey" FOREIGN KEY ("finalized_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "board_candidates" ADD CONSTRAINT "board_candidates_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "board_candidates" ADD CONSTRAINT "board_candidates_tenant_id_exam_year_id_list_id_fkey" FOREIGN KEY ("tenant_id", "exam_year_id", "list_id") REFERENCES "board_registration_lists"("tenant_id", "exam_year_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "board_candidates" ADD CONSTRAINT "board_candidates_tenant_id_student_id_fkey" FOREIGN KEY ("tenant_id", "student_id") REFERENCES "students"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───── Hand-written (build program item 7, docs/plans/board-registration.md) ─────

-- One candidate per serial in a list, checked at the end of each statement (DEFERRABLE INITIALLY
-- IMMEDIATE, the SQL standard's timing): closing a gap or reordering is one UPDATE that moves
-- serials through each other's values. Two transactions still never commit the same serial (the
-- second waits for the first and fails). Prisma knows it as the unique of the same name.
ALTER TABLE board_candidates
  ADD CONSTRAINT board_candidates_tenant_id_list_id_serial_no_key
  UNIQUE (tenant_id, list_id, serial_no) DEFERRABLE INITIALLY IMMEDIATE;

-- ───────────────────────────── RLS ─────────────────────────────
ALTER TABLE exam_boards ENABLE ROW LEVEL SECURITY;
ALTER TABLE exam_boards FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON exam_boards
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE exam_board_marhalas ENABLE ROW LEVEL SECURITY;
ALTER TABLE exam_board_marhalas FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON exam_board_marhalas
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE board_exam_years ENABLE ROW LEVEL SECURITY;
ALTER TABLE board_exam_years FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON board_exam_years
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE board_registration_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE board_registration_lists FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON board_registration_lists
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE board_candidates ENABLE ROW LEVEL SECURITY;
ALTER TABLE board_candidates FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON board_candidates
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- UPDATE by column: a row's institute, parent (board, year, list, student) and the logo's kind
-- never change. DELETE only where the API allows it (BR-14): a board with no exam year, a marhala
-- with no list, an exam year with no candidate (and its empty lists), a candidate of a draft list.
GRANT SELECT, INSERT, DELETE ON exam_boards TO jantrik_app;
GRANT UPDATE (name_bn, name_en, name_ar, short_name, address_bn, address_en, address_ar, ilhaq_no,
  logo_file_id, sort_order, is_active, updated_at) ON exam_boards TO jantrik_app;
GRANT SELECT, INSERT, DELETE ON exam_board_marhalas TO jantrik_app;
GRANT UPDATE (name_bn, name_en, name_ar, class_level_id, sort_order, is_active, updated_at)
  ON exam_board_marhalas TO jantrik_app;
GRANT SELECT, INSERT, DELETE ON board_exam_years TO jantrik_app;
GRANT UPDATE (hijri_year, gregorian_year, updated_at) ON board_exam_years TO jantrik_app;
GRANT SELECT, INSERT, DELETE ON board_registration_lists TO jantrik_app;
GRANT UPDATE (markaz_name_bn, markaz_name_ar, markaz_code, registration_fee_paisa, exam_fee_paisa,
  finalized_at, finalized_by_id, updated_at) ON board_registration_lists TO jantrik_app;
GRANT SELECT, INSERT, DELETE ON board_candidates TO jantrik_app;
GRANT UPDATE (serial_no, name_bn, name_en, name_ar, father_name_bn, father_name_en, father_name_ar,
  mother_name_bn, mother_name_en, mother_name_ar, date_of_birth, registration_no, updated_at)
  ON board_candidates TO jantrik_app;

-- ───────────────────────────── Checks ─────────────────────────────
-- Bangla and English text: 1–n characters after trimming and no control, bidi-control,
-- separator or byte-order character (the grade bands' rule). Arabic: the class levels' rule (an
-- Arabic letter; no control, format or separator character). Identifiers (the Ilhaq number, the
-- markaz code, the board's registration number): ASCII capitals, digits, - and /, 1–30.
ALTER TABLE exam_boards
  ADD CONSTRAINT exam_boards_name_bn CHECK (char_length(btrim(name_bn)) BETWEEN 1 AND 120 AND name_bn !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]'),
  ADD CONSTRAINT exam_boards_name_en CHECK (name_en IS NULL OR (char_length(btrim(name_en)) BETWEEN 1 AND 120 AND name_en !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]')),
  ADD CONSTRAINT exam_boards_name_ar CHECK (
    name_ar IS NULL OR (
      char_length(name_ar) BETWEEN 1 AND 120
      AND name_ar ~ '[ؠ-ؿف-يٮٯٱ-ۓەۮۯۺ-ۼۿݐ-ݿࢠ-ࣈﭐ-ﮱﯓ-ﴽﵐ-ﶏﶒ-ﷇﷰ-ﷻﹰ-ﹴﹶ-ﻼ]'
      AND name_ar !~ '[\u0001-\u001F\u007F-\u009F­؀-؅؜۝܏࢐࢑࣢᠎​-‏‪-‮  ⁠-⁤⁦-⁯﻿￹-￻]'
    )
  ),
  ADD CONSTRAINT exam_boards_short_name CHECK (short_name IS NULL OR (char_length(btrim(short_name)) BETWEEN 1 AND 30 AND short_name !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]')),
  ADD CONSTRAINT exam_boards_address_bn CHECK (address_bn IS NULL OR (char_length(btrim(address_bn)) BETWEEN 1 AND 300 AND address_bn !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]')),
  ADD CONSTRAINT exam_boards_address_en CHECK (address_en IS NULL OR (char_length(btrim(address_en)) BETWEEN 1 AND 300 AND address_en !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]')),
  ADD CONSTRAINT exam_boards_address_ar CHECK (
    address_ar IS NULL OR (
      char_length(address_ar) BETWEEN 1 AND 300
      AND address_ar ~ '[ؠ-ؿف-يٮٯٱ-ۓەۮۯۺ-ۼۿݐ-ݿࢠ-ࣈﭐ-ﮱﯓ-ﴽﵐ-ﶏﶒ-ﷇﷰ-ﷻﹰ-ﹴﹶ-ﻼ]'
      AND address_ar !~ '[\u0001-\u001F\u007F-\u009F­؀-؅؜۝܏࢐࢑࣢᠎​-‏‪-‮  ⁠-⁤⁦-⁯﻿￹-￻]'
    )
  ),
  ADD CONSTRAINT exam_boards_ilhaq_no CHECK (ilhaq_no IS NULL OR ilhaq_no ~ '^[A-Z0-9/-]{1,30}$'),
  ADD CONSTRAINT exam_boards_logo_file_kind CHECK (logo_file_kind = 'LOGO'),
  ADD CONSTRAINT exam_boards_sort_order CHECK (sort_order BETWEEN 0 AND 9999);

ALTER TABLE exam_board_marhalas
  ADD CONSTRAINT exam_board_marhalas_name_bn CHECK (char_length(btrim(name_bn)) BETWEEN 1 AND 120 AND name_bn !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]'),
  ADD CONSTRAINT exam_board_marhalas_name_en CHECK (name_en IS NULL OR (char_length(btrim(name_en)) BETWEEN 1 AND 120 AND name_en !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]')),
  ADD CONSTRAINT exam_board_marhalas_name_ar CHECK (
    name_ar IS NULL OR (
      char_length(name_ar) BETWEEN 1 AND 120
      AND name_ar ~ '[ؠ-ؿف-يٮٯٱ-ۓەۮۯۺ-ۼۿݐ-ݿࢠ-ࣈﭐ-ﮱﯓ-ﴽﵐ-ﶏﶒ-ﷇﷰ-ﷻﹰ-ﹴﹶ-ﻼ]'
      AND name_ar !~ '[\u0001-\u001F\u007F-\u009F­؀-؅؜۝܏࢐࢑࣢᠎​-‏‪-‮  ⁠-⁤⁦-⁯﻿￹-￻]'
    )
  ),
  ADD CONSTRAINT exam_board_marhalas_sort_order CHECK (sort_order BETWEEN 0 AND 9999);

ALTER TABLE board_exam_years
  ADD CONSTRAINT board_exam_years_hijri_year CHECK (hijri_year BETWEEN 1400 AND 1600),
  ADD CONSTRAINT board_exam_years_gregorian_year CHECK (gregorian_year BETWEEN 2000 AND 2100);

ALTER TABLE board_registration_lists
  ADD CONSTRAINT board_registration_lists_markaz_name_bn CHECK (markaz_name_bn IS NULL OR (char_length(btrim(markaz_name_bn)) BETWEEN 1 AND 120 AND markaz_name_bn !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]')),
  ADD CONSTRAINT board_registration_lists_markaz_name_ar CHECK (
    markaz_name_ar IS NULL OR (
      char_length(markaz_name_ar) BETWEEN 1 AND 120
      AND markaz_name_ar ~ '[ؠ-ؿف-يٮٯٱ-ۓەۮۯۺ-ۼۿݐ-ݿࢠ-ࣈﭐ-ﮱﯓ-ﴽﵐ-ﶏﶒ-ﷇﷰ-ﷻﹰ-ﹴﹶ-ﻼ]'
      AND markaz_name_ar !~ '[\u0001-\u001F\u007F-\u009F­؀-؅؜۝܏࢐࢑࣢᠎​-‏‪-‮  ⁠-⁤⁦-⁯﻿￹-￻]'
    )
  ),
  ADD CONSTRAINT board_registration_lists_markaz_code CHECK (
    markaz_code IS NULL OR markaz_code ~ '^[A-Z0-9/-]{1,30}$'),
  -- Integer paisa, at most ৳10 lakh each (MAX_FEE_PAISA): information only, never a due (BR-5).
  ADD CONSTRAINT board_registration_lists_fees CHECK (
    registration_fee_paisa BETWEEN 0 AND 100000000 AND exam_fee_paisa BETWEEN 0 AND 100000000),
  -- Who finalized it only on a final list (the person may be deleted later: SET NULL).
  ADD CONSTRAINT board_registration_lists_finalized CHECK (
    finalized_at IS NOT NULL OR finalized_by_id IS NULL);

ALTER TABLE board_candidates
  ADD CONSTRAINT board_candidates_serial_no CHECK (serial_no BETWEEN 1 AND 9999),
  ADD CONSTRAINT board_candidates_name_bn CHECK (name_bn IS NULL OR (char_length(btrim(name_bn)) BETWEEN 1 AND 120 AND name_bn !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]')),
  ADD CONSTRAINT board_candidates_name_en CHECK (name_en IS NULL OR (char_length(btrim(name_en)) BETWEEN 1 AND 120 AND name_en !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]')),
  ADD CONSTRAINT board_candidates_name_ar CHECK (
    name_ar IS NULL OR (
      char_length(name_ar) BETWEEN 1 AND 120
      AND name_ar ~ '[ؠ-ؿف-يٮٯٱ-ۓەۮۯۺ-ۼۿݐ-ݿࢠ-ࣈﭐ-ﮱﯓ-ﴽﵐ-ﶏﶒ-ﷇﷰ-ﷻﹰ-ﹴﹶ-ﻼ]'
      AND name_ar !~ '[\u0001-\u001F\u007F-\u009F­؀-؅؜۝܏࢐࢑࣢᠎​-‏‪-‮  ⁠-⁤⁦-⁯﻿￹-￻]'
    )
  ),
  ADD CONSTRAINT board_candidates_father_name_bn CHECK (father_name_bn IS NULL OR (char_length(btrim(father_name_bn)) BETWEEN 1 AND 120 AND father_name_bn !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]')),
  ADD CONSTRAINT board_candidates_father_name_en CHECK (father_name_en IS NULL OR (char_length(btrim(father_name_en)) BETWEEN 1 AND 120 AND father_name_en !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]')),
  ADD CONSTRAINT board_candidates_father_name_ar CHECK (
    father_name_ar IS NULL OR (
      char_length(father_name_ar) BETWEEN 1 AND 120
      AND father_name_ar ~ '[ؠ-ؿف-يٮٯٱ-ۓەۮۯۺ-ۼۿݐ-ݿࢠ-ࣈﭐ-ﮱﯓ-ﴽﵐ-ﶏﶒ-ﷇﷰ-ﷻﹰ-ﹴﹶ-ﻼ]'
      AND father_name_ar !~ '[\u0001-\u001F\u007F-\u009F­؀-؅؜۝܏࢐࢑࣢᠎​-‏‪-‮  ⁠-⁤⁦-⁯﻿￹-￻]'
    )
  ),
  ADD CONSTRAINT board_candidates_mother_name_bn CHECK (mother_name_bn IS NULL OR (char_length(btrim(mother_name_bn)) BETWEEN 1 AND 120 AND mother_name_bn !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]')),
  ADD CONSTRAINT board_candidates_mother_name_en CHECK (mother_name_en IS NULL OR (char_length(btrim(mother_name_en)) BETWEEN 1 AND 120 AND mother_name_en !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]')),
  ADD CONSTRAINT board_candidates_mother_name_ar CHECK (
    mother_name_ar IS NULL OR (
      char_length(mother_name_ar) BETWEEN 1 AND 120
      AND mother_name_ar ~ '[ؠ-ؿف-يٮٯٱ-ۓەۮۯۺ-ۼۿݐ-ݿࢠ-ࣈﭐ-ﮱﯓ-ﴽﵐ-ﶏﶒ-ﷇﷰ-ﷻﹰ-ﹴﹶ-ﻼ]'
      AND mother_name_ar !~ '[\u0001-\u001F\u007F-\u009F­؀-؅؜۝܏࢐࢑࣢᠎​-‏‪-‮  ⁠-⁤⁦-⁯﻿￹-￻]'
    )
  ),
  ADD CONSTRAINT board_candidates_registration_no CHECK (
    registration_no IS NULL OR registration_no ~ '^[A-Z0-9/-]{1,30}$'),
  -- The class, section and roll at registration, copied once from the enrolment then (BR-21):
  -- none (not enrolled then), or the class in both scripts with an optional section and roll.
  ADD CONSTRAINT board_candidates_registered_from CHECK (
    (class_name_bn IS NULL AND class_name_en IS NULL AND section_name IS NULL AND roll IS NULL)
    OR (
      class_name_bn IS NOT NULL AND class_name_en IS NOT NULL
      AND char_length(btrim(class_name_bn)) BETWEEN 1 AND 200
      AND char_length(btrim(class_name_en)) BETWEEN 1 AND 200
      AND (section_name IS NULL OR char_length(btrim(section_name)) BETWEEN 1 AND 200)
      AND (roll IS NULL OR roll > 0)
    )
  );
