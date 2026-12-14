-- Workload item 10a: the report card comment bank (docs/plans/workload-items.md, CB-1, CB-2).

-- CreateTable
CREATE TABLE "exam_remark_snippets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "language" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "exam_remark_snippets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "exam_remark_snippets_tenant_id_id_key" ON "exam_remark_snippets"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_remark_snippets_tenant_id_language_text_key" ON "exam_remark_snippets"("tenant_id", "language", "text");

-- AddForeignKey
ALTER TABLE "exam_remark_snippets" ADD CONSTRAINT "exam_remark_snippets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- The text trimmed (1-200 characters, no space at either end, with the routine's hidden-character
-- rule); a language the UI has; an order that is never negative.
ALTER TABLE exam_remark_snippets
  ADD CONSTRAINT exam_remark_snippets_text
    CHECK (char_length(text) BETWEEN 1 AND 200 AND text = btrim(text) AND text !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]'),
  ADD CONSTRAINT exam_remark_snippets_language CHECK (language IN ('bn', 'en')),
  ADD CONSTRAINT exam_remark_snippets_sort_order CHECK (sort_order >= 0);

ALTER TABLE exam_remark_snippets ENABLE ROW LEVEL SECURITY;
ALTER TABLE exam_remark_snippets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON exam_remark_snippets
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- The office adds, edits, reorders and turns comments off; a comment is never deleted (the
-- defaults are added once, when the bank has no row at all).
GRANT SELECT, INSERT ON exam_remark_snippets TO jantrik_app;
GRANT UPDATE (text, sort_order, is_active, updated_at) ON exam_remark_snippets TO jantrik_app;
