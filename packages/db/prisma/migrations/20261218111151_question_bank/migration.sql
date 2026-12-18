-- Phase 2 item 2a (docs/plans/phase2.md → Item 2; docs/plans/exam-tools.md part 1): the question
-- bank's chapters and questions. No policy, grant, column or function of an existing table changes;
-- stored_files' kind CHECKs gain QUESTION_IMAGE (every other kind's rule word for word).
-- CreateEnum
CREATE TYPE "question_kind" AS ENUM ('MCQ', 'CQ');

-- CreateEnum
CREATE TYPE "question_difficulty" AS ENUM ('EASY', 'MEDIUM', 'HARD');

-- CreateTable
CREATE TABLE "question_chapters" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "question_chapters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "questions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,
    "chapter_id" UUID,
    "kind" "question_kind" NOT NULL,
    "language" TEXT NOT NULL,
    "stem" TEXT NOT NULL,
    "statements" JSONB,
    "options" JSONB,
    "answer" SMALLINT,
    "explanation" TEXT,
    "cq_template" TEXT,
    "parts" JSONB,
    "picture_file_id" UUID,
    "picture_file_kind" "stored_file_kind" NOT NULL DEFAULT 'QUESTION_IMAGE',
    "difficulty" "question_difficulty" NOT NULL DEFAULT 'MEDIUM',
    "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "created_by_id" UUID NOT NULL,
    "updated_by_id" UUID NOT NULL,
    "archived_at" TIMESTAMPTZ(3),
    "archived_by_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "questions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "question_chapters_tenant_id_id_key" ON "question_chapters"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "question_chapters_tenant_id_id_subject_id_key" ON "question_chapters"("tenant_id", "id", "subject_id");

-- CreateIndex
CREATE UNIQUE INDEX "question_chapters_tenant_id_subject_id_name_key" ON "question_chapters"("tenant_id", "subject_id", "name");

-- CreateIndex
CREATE INDEX "questions_tenant_id_subject_id_chapter_id_idx" ON "questions"("tenant_id", "subject_id", "chapter_id");

-- CreateIndex
CREATE UNIQUE INDEX "questions_tenant_id_id_key" ON "questions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "questions_tenant_id_picture_file_id_picture_file_kind_key" ON "questions"("tenant_id", "picture_file_id", "picture_file_kind");

-- AddForeignKey
ALTER TABLE "question_chapters" ADD CONSTRAINT "question_chapters_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "question_chapters" ADD CONSTRAINT "question_chapters_tenant_id_subject_id_fkey" FOREIGN KEY ("tenant_id", "subject_id") REFERENCES "subjects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "questions" ADD CONSTRAINT "questions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "questions" ADD CONSTRAINT "questions_tenant_id_subject_id_fkey" FOREIGN KEY ("tenant_id", "subject_id") REFERENCES "subjects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "questions" ADD CONSTRAINT "questions_tenant_id_chapter_id_subject_id_fkey" FOREIGN KEY ("tenant_id", "chapter_id", "subject_id") REFERENCES "question_chapters"("tenant_id", "id", "subject_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "questions" ADD CONSTRAINT "questions_tenant_id_picture_file_id_picture_file_kind_fkey" FOREIGN KEY ("tenant_id", "picture_file_id", "picture_file_kind") REFERENCES "stored_files"("tenant_id", "id", "kind") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "questions" ADD CONSTRAINT "questions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "questions" ADD CONSTRAINT "questions_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "questions" ADD CONSTRAINT "questions_archived_by_id_fkey" FOREIGN KEY ("archived_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ───── Hand-written (phase 2 item 2a, docs/plans/phase2.md → Item 2) ─────
-- Prisma does not run a migration in one transaction, so the stored_files CHECKs at the end are
-- added NOT VALID (a brief lock, no scan) and then validated, as 20261213190100 does.

-- ───────────────────────────── RLS ─────────────────────────────
ALTER TABLE question_chapters ENABLE ROW LEVEL SECURITY;
ALTER TABLE question_chapters FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON question_chapters
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE questions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON questions
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- A chapter is renamed, moved and removed (only while no question is in it: RESTRICT); its
-- subject never changes.
GRANT SELECT, INSERT, DELETE ON question_chapters TO jantrik_app;
GRANT UPDATE (name, sort_order, updated_at) ON question_chapters TO jantrik_app;
-- A question's text, chapter, picture, tags and archive state change; its subject, kind and creator
-- never do. Deleted only while no paper uses it (2b's items refer to it with RESTRICT).
GRANT SELECT, INSERT, DELETE ON questions TO jantrik_app;
GRANT UPDATE (chapter_id, language, stem, statements, options, answer, explanation, cq_template,
  parts, picture_file_id, difficulty, tags, updated_by_id, archived_at, archived_by_id, version,
  updated_at) ON questions TO jantrik_app;

-- ───────────────────────────── CHECKs ─────────────────────────────
-- Plain text (P2-2.3), as packages/shared's isPlainText: no control character (a line break and a
-- tab only where the text has lines) and no direction override; trimmed; something besides spaces.
ALTER TABLE question_chapters
  ADD CONSTRAINT question_chapters_name
    CHECK (char_length(name) BETWEEN 1 AND 100 AND name = btrim(name) AND name ~ '\S'
      AND name !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'),
  ADD CONSTRAINT question_chapters_sort_order CHECK (sort_order >= 0);

ALTER TABLE questions
  ADD CONSTRAINT questions_language CHECK (language IN ('bn', 'en', 'ar')),
  ADD CONSTRAINT questions_stem
    CHECK (char_length(stem) BETWEEN 1 AND 4000 AND stem = btrim(stem, E' \t\n') AND stem ~ '\S'
      AND stem !~ '[\u0001-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'),
  ADD CONSTRAINT questions_explanation
    CHECK (explanation IS NULL OR (char_length(explanation) BETWEEN 1 AND 2000
      AND explanation = btrim(explanation, E' \t\n') AND explanation ~ '\S'
      AND explanation !~ '[\u0001-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')),
  -- Each kind's shape (P2-2.4, P2-2.5): an MCQ has four string options, its answer 0-3 and 2-5
  -- string statements or none; a CQ has a template and 1-10 parts of { text, marks 1-20 }, FOUR_LEVELS
  -- (NCTB's) exactly four of 1, 2, 3 and 4 marks. The texts' own rules are the API's (zod).
  -- COALESCE: a NULL inside (an MCQ without an answer) must fail, not pass as unknown; the array
  -- lengths are taken only of arrays (CASE), so a scalar fails instead of raising.
  ADD CONSTRAINT questions_shape CHECK (COALESCE(
    (kind = 'MCQ'
      AND CASE WHEN jsonb_typeof(options) = 'array' THEN jsonb_array_length(options) = 4 END
      AND NOT jsonb_path_exists(options, '$[*] ? (@.type() != "string")')
      AND answer BETWEEN 0 AND 3
      AND (statements IS NULL
        OR CASE WHEN jsonb_typeof(statements) = 'array'
          THEN jsonb_array_length(statements) BETWEEN 2 AND 5
            AND NOT jsonb_path_exists(statements, '$[*] ? (@.type() != "string")') END)
      AND cq_template IS NULL AND parts IS NULL)
    OR (kind = 'CQ'
      AND options IS NULL AND answer IS NULL AND statements IS NULL
      AND cq_template IN ('FOUR_LEVELS', 'FREE')
      AND CASE WHEN jsonb_typeof(parts) = 'array'
        THEN jsonb_array_length(parts) BETWEEN 1 AND 10 END
      AND NOT jsonb_path_exists(parts, '$[*] ? (!exists(@.text) || !exists(@.marks) || @.text.type() != "string" || @.marks.type() != "number" || @.marks < 1 || @.marks > 20 || @.marks.floor() != @.marks)')
      AND (cq_template = 'FREE'
        OR jsonb_path_query_array(parts, '$[*].marks') = '[1, 2, 3, 4]'::jsonb)),
    false)),
  -- Free tags (P2-2.9): at most 10, none empty or NULL (each tag's length is the API's).
  ADD CONSTRAINT questions_tags
    CHECK (cardinality(tags) <= 10 AND array_position(tags, NULL) IS NULL AND NOT ('' = ANY (tags))),
  ADD CONSTRAINT questions_archived CHECK ((archived_at IS NULL) = (archived_by_id IS NULL)),
  ADD CONSTRAINT questions_picture_file_kind CHECK (picture_file_kind = 'QUESTION_IMAGE'),
  ADD CONSTRAINT questions_version CHECK (version >= 1);

-- The stored files' formats and caps per kind (docs/files.md, FILE_LIMITS in
-- packages/shared/src/files.ts) gain QUESTION_IMAGE: a PNG or a JPEG of at most 250 KB (P2-2.3).
-- Every other kind's rule is the same as in 20261213190100_diary_entry_images, word for word.
-- Dropped and added in one statement (never a moment without them), NOT VALID (every row already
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
    OR (kind = 'DIARY_IMAGE' AND mime = 'image/jpeg')
    OR (kind = 'QUESTION_IMAGE' AND mime IN ('image/png', 'image/jpeg'))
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
      ELSE 102400
    END
  ) NOT VALID;
ALTER TABLE stored_files VALIDATE CONSTRAINT stored_files_mime;
ALTER TABLE stored_files VALIDATE CONSTRAINT stored_files_size;
