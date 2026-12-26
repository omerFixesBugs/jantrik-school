-- Item 8c, the website builder, phase 2a (docs/plans/website-builder.md, P2-8c.21 to .27): the
-- people page and the institute's own pages, in two new tables. No grant, policy or column grant
-- of an existing table changes (phase 1's four website tables included); the PEOPLE page kind came
-- alone in 20261226214902_website_page_kind_people.

-- CreateEnum
CREATE TYPE "website_person_group" AS ENUM ('TEACHER', 'STAFF', 'COMMITTEE');

-- CreateTable
CREATE TABLE "website_people" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "group" "website_person_group" NOT NULL,
    "name_bn" TEXT NOT NULL,
    "name_en" TEXT,
    "designation_bn" TEXT,
    "designation_en" TEXT,
    "photo_item_id" UUID,
    "staff_profile_id" UUID,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" UUID NOT NULL,
    "updated_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "website_people_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "website_own_pages" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "path" TEXT NOT NULL,
    "title_bn" TEXT NOT NULL,
    "title_en" TEXT,
    "blocks" JSONB NOT NULL DEFAULT '[]',
    "sort_order" SMALLINT NOT NULL DEFAULT 1,
    "in_menu" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" UUID NOT NULL,
    "updated_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "website_own_pages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "website_people_tenant_id_group_sort_order_idx" ON "website_people"("tenant_id", "group", "sort_order");

-- CreateIndex
CREATE INDEX "website_people_tenant_id_photo_item_id_idx" ON "website_people"("tenant_id", "photo_item_id");

-- CreateIndex
CREATE INDEX "website_people_created_by_id_idx" ON "website_people"("created_by_id");

-- CreateIndex
CREATE INDEX "website_people_updated_by_id_idx" ON "website_people"("updated_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "website_people_tenant_id_id_key" ON "website_people"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "website_people_tenant_id_staff_profile_id_key" ON "website_people"("tenant_id", "staff_profile_id");

-- CreateIndex
CREATE INDEX "website_own_pages_created_by_id_idx" ON "website_own_pages"("created_by_id");

-- CreateIndex
CREATE INDEX "website_own_pages_updated_by_id_idx" ON "website_own_pages"("updated_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "website_own_pages_tenant_id_id_key" ON "website_own_pages"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "website_own_pages_tenant_id_path_key" ON "website_own_pages"("tenant_id", "path");

-- AddForeignKey
ALTER TABLE "website_people" ADD CONSTRAINT "website_people_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_people" ADD CONSTRAINT "website_people_tenant_id_photo_item_id_fkey" FOREIGN KEY ("tenant_id", "photo_item_id") REFERENCES "website_gallery_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_people" ADD CONSTRAINT "website_people_tenant_id_staff_profile_id_fkey" FOREIGN KEY ("tenant_id", "staff_profile_id") REFERENCES "staff_profiles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_people" ADD CONSTRAINT "website_people_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_people" ADD CONSTRAINT "website_people_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_own_pages" ADD CONSTRAINT "website_own_pages_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_own_pages" ADD CONSTRAINT "website_own_pages_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_own_pages" ADD CONSTRAINT "website_own_pages_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───────────────────────────── Forced RLS ─────────────────────────────
ALTER TABLE website_people ENABLE ROW LEVEL SECURITY;
ALTER TABLE website_people FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON website_people
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE website_own_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE website_own_pages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON website_own_pages
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- A person is the institute's own text: deleted when it wants; the staff profile it was copied
-- from and who added it never change (P2-8c.22). No phone or e-mail column exists (P2-8c.3).
GRANT SELECT, INSERT, DELETE ON website_people TO jantrik_app;
GRANT UPDATE ("group", name_bn, name_en, designation_bn, designation_en, photo_item_id, sort_order,
  updated_by_id, updated_at) ON website_people TO jantrik_app;

-- An own page is deleted when the institute wants (a fixed page never is: website_pages has no
-- DELETE, P2-8c.21).
GRANT SELECT, INSERT, DELETE ON website_own_pages TO jantrik_app;
GRANT UPDATE (path, title_bn, title_en, blocks, sort_order, in_menu, updated_by_id, updated_at)
  ON website_own_pages TO jantrik_app;

-- ───────────────────────────── CHECKs ─────────────────────────────
-- One line of plain text each: trimmed, something besides spaces, no control or direction-override
-- character (the shared schemas in website-schema.ts say the same, with the same limits:
-- WEBSITE_LIMITS.personName, .designation, .pageTitle, .ownPagePath).
ALTER TABLE website_people
  ADD CONSTRAINT website_people_name
    CHECK (char_length(name_bn) BETWEEN 1 AND 100 AND name_bn = btrim(name_bn) AND name_bn ~ '\S'
      AND name_bn !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'
      AND (name_en IS NULL OR (char_length(name_en) BETWEEN 1 AND 100 AND name_en = btrim(name_en)
        AND name_en ~ '\S' AND name_en !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'))),
  ADD CONSTRAINT website_people_designation
    CHECK ((designation_bn IS NULL OR (char_length(designation_bn) BETWEEN 1 AND 100
        AND designation_bn = btrim(designation_bn) AND designation_bn ~ '\S'
        AND designation_bn !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'))
      AND (designation_en IS NULL OR (char_length(designation_en) BETWEEN 1 AND 100
        AND designation_en = btrim(designation_en) AND designation_en ~ '\S'
        AND designation_en !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'))),
  ADD CONSTRAINT website_people_sort_order CHECK (sort_order BETWEEN 0 AND 10000);

-- A path is ASCII: lower-case letters, digits and single hyphens, 1–40, starting and ending with a
-- letter or digit (P2-8c.26); the site opens it at /p/<path>. The blocks as website_pages' own
-- (at most 30, at most 100 000 bytes as jsonb's text; the schema allows 90 000 bytes of JSON).
ALTER TABLE website_own_pages
  ADD CONSTRAINT website_own_pages_path
    CHECK (char_length(path) BETWEEN 1 AND 40 AND path ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  ADD CONSTRAINT website_own_pages_title
    CHECK (char_length(title_bn) BETWEEN 1 AND 60 AND title_bn = btrim(title_bn) AND title_bn ~ '\S'
      AND title_bn !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'
      AND (title_en IS NULL OR (char_length(title_en) BETWEEN 1 AND 60 AND title_en = btrim(title_en)
        AND title_en ~ '\S' AND title_en !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'))),
  ADD CONSTRAINT website_own_pages_blocks
    CHECK (jsonb_typeof(blocks) = 'array' AND jsonb_array_length(blocks) <= 30
      AND octet_length(blocks::text) <= 100000),
  -- After home (0): the menu's places 1 to 16, with room for gaps (P2-8c.25).
  ADD CONSTRAINT website_own_pages_sort_order CHECK (sort_order BETWEEN 1 AND 100);
