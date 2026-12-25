-- CreateEnum
CREATE TYPE "website_template" AS ENUM ('CLASSIC', 'MODERN');

-- CreateEnum
CREATE TYPE "website_page_kind" AS ENUM ('HOME', 'ABOUT', 'ADMISSION', 'NOTICES', 'GALLERY', 'CONTACT');

-- CreateTable
CREATE TABLE "website_settings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "template" "website_template" NOT NULL DEFAULT 'CLASSIC',
    "theme_preset" "theme_preset",
    "contact_address_bn" TEXT,
    "contact_address_en" TEXT,
    "contact_phone" TEXT,
    "contact_email" TEXT,
    "map_url" TEXT,
    "social_links" JSONB NOT NULL DEFAULT '[]',
    "search_description_bn" TEXT,
    "search_description_en" TEXT,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "website_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "website_pages" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" "website_page_kind" NOT NULL,
    "title_bn" TEXT NOT NULL,
    "title_en" TEXT,
    "blocks" JSONB NOT NULL DEFAULT '[]',
    "sort_order" SMALLINT NOT NULL DEFAULT 0,
    "in_menu" BOOLEAN NOT NULL DEFAULT true,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "website_pages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "website_posts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "title_bn" TEXT NOT NULL,
    "title_en" TEXT,
    "body_bn" TEXT NOT NULL,
    "body_en" TEXT,
    "posted_on" DATE NOT NULL,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "notice_id" UUID,
    "created_by_id" UUID NOT NULL,
    "updated_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "website_posts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "website_gallery_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "album_bn" TEXT NOT NULL,
    "album_en" TEXT,
    "image_file_id" UUID NOT NULL,
    "image_file_kind" "stored_file_kind" NOT NULL DEFAULT 'WEBSITE_IMAGE',
    "caption_bn" TEXT,
    "caption_en" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" UUID NOT NULL,
    "updated_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "website_gallery_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "website_settings_tenant_id_key" ON "website_settings"("tenant_id");

-- CreateIndex
CREATE INDEX "website_settings_updated_by_id_idx" ON "website_settings"("updated_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "website_settings_tenant_id_id_key" ON "website_settings"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "website_pages_updated_by_id_idx" ON "website_pages"("updated_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "website_pages_tenant_id_id_key" ON "website_pages"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "website_pages_tenant_id_kind_key" ON "website_pages"("tenant_id", "kind");

-- CreateIndex
CREATE INDEX "website_posts_tenant_id_pinned_posted_on_idx" ON "website_posts"("tenant_id", "pinned", "posted_on" DESC);

-- CreateIndex
CREATE INDEX "website_posts_created_by_id_idx" ON "website_posts"("created_by_id");

-- CreateIndex
CREATE INDEX "website_posts_updated_by_id_idx" ON "website_posts"("updated_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "website_posts_tenant_id_id_key" ON "website_posts"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "website_posts_tenant_id_notice_id_key" ON "website_posts"("tenant_id", "notice_id");

-- CreateIndex
CREATE INDEX "website_gallery_items_tenant_id_album_bn_sort_order_idx" ON "website_gallery_items"("tenant_id", "album_bn", "sort_order");

-- CreateIndex
CREATE INDEX "website_gallery_items_created_by_id_idx" ON "website_gallery_items"("created_by_id");

-- CreateIndex
CREATE INDEX "website_gallery_items_updated_by_id_idx" ON "website_gallery_items"("updated_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "website_gallery_items_tenant_id_id_key" ON "website_gallery_items"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "website_gallery_items_tenant_id_image_file_id_image_file_ki_key" ON "website_gallery_items"("tenant_id", "image_file_id", "image_file_kind");

-- AddForeignKey
ALTER TABLE "website_settings" ADD CONSTRAINT "website_settings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_settings" ADD CONSTRAINT "website_settings_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_pages" ADD CONSTRAINT "website_pages_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_pages" ADD CONSTRAINT "website_pages_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_posts" ADD CONSTRAINT "website_posts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_posts" ADD CONSTRAINT "website_posts_tenant_id_notice_id_fkey" FOREIGN KEY ("tenant_id", "notice_id") REFERENCES "notices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_posts" ADD CONSTRAINT "website_posts_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_posts" ADD CONSTRAINT "website_posts_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_gallery_items" ADD CONSTRAINT "website_gallery_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_gallery_items" ADD CONSTRAINT "website_gallery_items_tenant_id_image_file_id_image_file_k_fkey" FOREIGN KEY ("tenant_id", "image_file_id", "image_file_kind") REFERENCES "stored_files"("tenant_id", "id", "kind") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_gallery_items" ADD CONSTRAINT "website_gallery_items_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_gallery_items" ADD CONSTRAINT "website_gallery_items_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───────────────────────────── Item 8c: the institute website, phase 1 ─────────────────────────────
-- docs/plans/website-builder.md. The editor and an in-app preview (OWNER/ADMIN, module CORE);
-- nothing is public. No policy, grant, column or function of an existing table changes; the
-- stored_files kind CHECKs gain WEBSITE_IMAGE (below).

-- Forced RLS with the wrapped tenant_isolation policy, like every tenant table.
ALTER TABLE website_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE website_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON website_settings
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE website_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE website_pages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON website_pages
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE website_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE website_posts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON website_posts
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE website_gallery_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE website_gallery_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON website_gallery_items
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- One settings row per institute, changed, never deleted.
GRANT SELECT, INSERT ON website_settings TO jantrik_app;
GRANT UPDATE (template, theme_preset, contact_address_bn, contact_address_en, contact_phone,
  contact_email, map_url, social_links, search_description_bn, search_description_en,
  updated_by_id, updated_at) ON website_settings TO jantrik_app;

-- The fixed pages are never deleted; a page's kind never changes.
GRANT SELECT, INSERT ON website_pages TO jantrik_app;
GRANT UPDATE (title_bn, title_en, blocks, sort_order, in_menu, updated_by_id, updated_at)
  ON website_pages TO jantrik_app;

-- A post is the institute's own text: deleted when it wants; the notice it came from and its
-- writer never change (P2-8c.17).
GRANT SELECT, INSERT, DELETE ON website_posts TO jantrik_app;
GRANT UPDATE (title_bn, title_en, body_bn, body_en, posted_on, pinned, updated_by_id, updated_at)
  ON website_posts TO jantrik_app;

-- A picture is deleted with its file; a new picture is a new row (the file never changes).
GRANT SELECT, INSERT, DELETE ON website_gallery_items TO jantrik_app;
GRANT UPDATE (album_bn, album_en, caption_bn, caption_en, sort_order, updated_by_id, updated_at)
  ON website_gallery_items TO jantrik_app;

-- ───────────────────────────── CHECKs ─────────────────────────────
-- Names and titles are one line of plain text; bodies and addresses may break lines; no other
-- control or direction-override character, trimmed, something besides spaces (the shared zod
-- schemas in website-schema.ts say the same, with the same limits: WEBSITE_LIMITS).
ALTER TABLE website_settings
  ADD CONSTRAINT website_settings_contact_address
    CHECK ((contact_address_bn IS NULL OR (char_length(contact_address_bn) BETWEEN 1 AND 300
        AND contact_address_bn = btrim(contact_address_bn, E' \t\n') AND contact_address_bn ~ '\S'
        AND contact_address_bn !~ '[\u0001-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'))
      AND (contact_address_en IS NULL OR (char_length(contact_address_en) BETWEEN 1 AND 300
        AND contact_address_en = btrim(contact_address_en, E' \t\n') AND contact_address_en ~ '\S'
        AND contact_address_en !~ '[\u0001-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'))),
  ADD CONSTRAINT website_settings_contact_phone
    CHECK (contact_phone IS NULL OR contact_phone ~ '^\+?[0-9]{5,15}$'),
  ADD CONSTRAINT website_settings_contact_email
    CHECK (contact_email IS NULL OR (char_length(contact_email) <= 254
      AND contact_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')),
  -- A map is a link, http(s) only (P2-8c.4); the API keeps it as the URL parser wrote it.
  ADD CONSTRAINT website_settings_map_url
    CHECK (map_url IS NULL OR (char_length(map_url) <= 500 AND map_url ~ '^https?://[^[:space:]]+$')),
  ADD CONSTRAINT website_settings_social_links
    CHECK (jsonb_typeof(social_links) = 'array' AND jsonb_array_length(social_links) <= 5),
  ADD CONSTRAINT website_settings_search_description
    CHECK ((search_description_bn IS NULL OR (char_length(search_description_bn) BETWEEN 1 AND 300
        AND search_description_bn = btrim(search_description_bn) AND search_description_bn ~ '\S'
        AND search_description_bn !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'))
      AND (search_description_en IS NULL OR (char_length(search_description_en) BETWEEN 1 AND 300
        AND search_description_en = btrim(search_description_en) AND search_description_en ~ '\S'
        AND search_description_en !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')));

-- The blocks are an array of at most 30 (each block's shape is the shared schema's; P2-8c.19).
ALTER TABLE website_pages
  ADD CONSTRAINT website_pages_title_bn
    CHECK (char_length(title_bn) BETWEEN 1 AND 60 AND title_bn = btrim(title_bn) AND title_bn ~ '\S'
      AND title_bn !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'),
  ADD CONSTRAINT website_pages_title_en
    CHECK (title_en IS NULL OR (char_length(title_en) BETWEEN 1 AND 60 AND title_en = btrim(title_en)
      AND title_en ~ '\S' AND title_en !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')),
  ADD CONSTRAINT website_pages_blocks
    CHECK (jsonb_typeof(blocks) = 'array' AND jsonb_array_length(blocks) <= 30
      AND octet_length(blocks::text) <= 400000),
  ADD CONSTRAINT website_pages_sort_order CHECK (sort_order BETWEEN 0 AND 20),
  -- The home page is first and always in the menu (P2-8c.14).
  ADD CONSTRAINT website_pages_home CHECK (kind <> 'HOME' OR (sort_order = 0 AND in_menu));

ALTER TABLE website_posts
  ADD CONSTRAINT website_posts_title
    CHECK (char_length(title_bn) BETWEEN 1 AND 150 AND title_bn = btrim(title_bn) AND title_bn ~ '\S'
      AND title_bn !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'
      AND (title_en IS NULL OR (char_length(title_en) BETWEEN 1 AND 150 AND title_en = btrim(title_en)
        AND title_en ~ '\S' AND title_en !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'))),
  ADD CONSTRAINT website_posts_body
    CHECK (char_length(body_bn) BETWEEN 1 AND 5000 AND body_bn = btrim(body_bn, E' \t\n')
      AND body_bn ~ '\S'
      AND body_bn !~ '[\u0001-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'
      AND (body_en IS NULL OR (char_length(body_en) BETWEEN 1 AND 5000
        AND body_en = btrim(body_en, E' \t\n') AND body_en ~ '\S'
        AND body_en !~ '[\u0001-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'))),
  ADD CONSTRAINT website_posts_posted_on
    CHECK (posted_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31');

ALTER TABLE website_gallery_items
  ADD CONSTRAINT website_gallery_items_album
    CHECK (char_length(album_bn) BETWEEN 1 AND 60 AND album_bn = btrim(album_bn) AND album_bn ~ '\S'
      AND album_bn !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'
      AND (album_en IS NULL OR (char_length(album_en) BETWEEN 1 AND 60 AND album_en = btrim(album_en)
        AND album_en ~ '\S' AND album_en !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'))),
  ADD CONSTRAINT website_gallery_items_caption
    CHECK ((caption_bn IS NULL OR (char_length(caption_bn) BETWEEN 1 AND 200
        AND caption_bn = btrim(caption_bn) AND caption_bn ~ '\S'
        AND caption_bn !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'))
      AND (caption_en IS NULL OR (char_length(caption_en) BETWEEN 1 AND 200
        AND caption_en = btrim(caption_en) AND caption_en ~ '\S'
        AND caption_en !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'))),
  ADD CONSTRAINT website_gallery_items_image_file_kind CHECK (image_file_kind = 'WEBSITE_IMAGE'),
  ADD CONSTRAINT website_gallery_items_sort_order CHECK (sort_order BETWEEN 0 AND 10000);

-- The stored files' formats and caps per kind (docs/files.md, FILE_LIMITS in
-- packages/shared/src/files.ts) gain WEBSITE_IMAGE: a WebP or a JPEG of at most 250 KB
-- (P2-8c.12). Every other kind's rule is the same as in 20261220230000_support_screenshots (the
-- last to re-make them, SUPPORT_SCREENSHOT included), word for word. Dropped and added in one
-- statement (never a moment without them), NOT VALID (every row already meets the old rules,
-- which the new ones contain), then validated.
ALTER TABLE stored_files
  DROP CONSTRAINT stored_files_mime,
  DROP CONSTRAINT stored_files_size,
  ADD CONSTRAINT stored_files_mime CHECK (
    (kind IN ('STUDENT_PHOTO', 'APPLICANT_PHOTO') AND mime = 'image/jpeg')
    OR (kind IN ('LOGO', 'SEAL') AND mime IN ('image/png', 'image/webp'))
    OR (kind = 'SIGNATURE' AND mime = 'image/png')
    OR (kind = 'DOCUMENT_ASSET' AND mime IN ('image/jpeg', 'image/png', 'image/webp'))
    OR (kind = 'BAZAR_MEMO' AND mime = 'image/jpeg')
    OR (kind = 'DIARY_IMAGE' AND mime = 'image/jpeg')
    OR (kind = 'QUESTION_IMAGE' AND mime IN ('image/png', 'image/jpeg'))
    OR (kind = 'SUPPORT_SCREENSHOT' AND mime IN ('image/png', 'image/jpeg'))
    OR (kind = 'WEBSITE_IMAGE' AND mime IN ('image/webp', 'image/jpeg'))
  ) NOT VALID,
  ADD CONSTRAINT stored_files_size CHECK (
    size_bytes = octet_length(bytes)
    AND size_bytes > 0
    AND size_bytes <= CASE kind
      WHEN 'STUDENT_PHOTO' THEN 204800
      WHEN 'APPLICANT_PHOTO' THEN 204800
      WHEN 'DOCUMENT_ASSET' THEN 262144
      WHEN 'BAZAR_MEMO' THEN 262144
      WHEN 'DIARY_IMAGE' THEN 256000
      WHEN 'QUESTION_IMAGE' THEN 256000
      WHEN 'SUPPORT_SCREENSHOT' THEN 1048576
      WHEN 'WEBSITE_IMAGE' THEN 256000
      ELSE 102400
    END
  ) NOT VALID;
ALTER TABLE stored_files VALIDATE CONSTRAINT stored_files_mime;
ALTER TABLE stored_files VALIDATE CONSTRAINT stored_files_size;
