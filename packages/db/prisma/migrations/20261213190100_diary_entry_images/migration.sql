-- Diary item 11, DI-1 (docs/plans/diary-item-11.md): photos on diary entries, at most 3 each (HW-8).
-- CreateTable
CREATE TABLE "diary_entry_images" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "entry_id" UUID NOT NULL,
    "position" SMALLINT NOT NULL,
    "file_id" UUID NOT NULL,
    "file_kind" "stored_file_kind" NOT NULL DEFAULT 'DIARY_IMAGE',
    "added_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "diary_entry_images_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "diary_entry_images_tenant_id_id_key" ON "diary_entry_images"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "diary_entry_images_tenant_id_file_id_file_kind_key" ON "diary_entry_images"("tenant_id", "file_id", "file_kind");

-- CreateIndex
CREATE UNIQUE INDEX "diary_entry_images_tenant_id_entry_id_position_key" ON "diary_entry_images"("tenant_id", "entry_id", "position");

-- AddForeignKey
ALTER TABLE "diary_entry_images" ADD CONSTRAINT "diary_entry_images_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "diary_entry_images" ADD CONSTRAINT "diary_entry_images_tenant_id_entry_id_fkey" FOREIGN KEY ("tenant_id", "entry_id") REFERENCES "diary_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "diary_entry_images" ADD CONSTRAINT "diary_entry_images_tenant_id_file_id_file_kind_fkey" FOREIGN KEY ("tenant_id", "file_id", "file_kind") REFERENCES "stored_files"("tenant_id", "id", "kind") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "diary_entry_images" ADD CONSTRAINT "diary_entry_images_added_by_id_fkey" FOREIGN KEY ("added_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ───── Hand-written (diary item 11, DI-1, docs/plans/diary-item-11.md) ─────
-- A photo is a row here and a DIARY_IMAGE stored file (kind-bound key). Replacing or removing a
-- photo deletes its row and its file in one transaction (docs/files.md); nothing else changes a
-- row, so there is no UPDATE grant. A withdrawn entry keeps its photos until the retention job.
--
-- Prisma does not run a migration in one transaction, so the stored_files CHECKs below are added
-- NOT VALID (a brief lock, no scan) and then validated, as 20261207600100_bazar_ledger does.

-- ───────────────────────────── RLS ─────────────────────────────
ALTER TABLE diary_entry_images ENABLE ROW LEVEL SECURITY;
ALTER TABLE diary_entry_images FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON diary_entry_images
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
GRANT SELECT, INSERT, DELETE ON diary_entry_images TO jantrik_app;

-- ───────────────────────────── CHECKs ─────────────────────────────
ALTER TABLE diary_entry_images
  ADD CONSTRAINT diary_entry_images_file_kind CHECK (file_kind = 'DIARY_IMAGE'),
  ADD CONSTRAINT diary_entry_images_position CHECK (position BETWEEN 1 AND 3);

-- The stored files' formats and caps per kind (docs/files.md, FILE_LIMITS in
-- packages/shared/src/files.ts) gain DIARY_IMAGE: a JPEG of at most 250 KB (HW-8). Every other
-- kind's rule is the same as in 20261207600100_bazar_ledger, word for word. Dropped and added in
-- one statement (never a moment without them), NOT VALID (every row already meets the old rules,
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
      ELSE 102400
    END
  ) NOT VALID;
ALTER TABLE stored_files VALIDATE CONSTRAINT stored_files_mime;
ALTER TABLE stored_files VALIDATE CONSTRAINT stored_files_size;
