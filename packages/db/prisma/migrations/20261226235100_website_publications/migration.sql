-- CreateEnum
CREATE TYPE "website_publication_action" AS ENUM ('PUBLISH', 'OFFLINE');

-- CreateTable
CREATE TABLE "website_publications" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "action" "website_publication_action" NOT NULL,
    "snapshot" JSONB,
    "snapshot_hash" TEXT,
    "snapshot_bytes" INTEGER,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "website_publications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "website_publications_created_by_id_idx" ON "website_publications"("created_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "website_publications_tenant_id_id_key" ON "website_publications"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "website_publications_tenant_id_seq_key" ON "website_publications"("tenant_id", "seq" DESC);

-- AddForeignKey
ALTER TABLE "website_publications" ADD CONSTRAINT "website_publications_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_publications" ADD CONSTRAINT "website_publications_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───────────────────────────── Forced RLS ─────────────────────────────
-- Item 8c phase 2b (docs/plans/website-builder.md, P2-8c.28): the website's publish history.
-- Forced RLS with the wrapped tenant_isolation policy, like every tenant table. No policy for any
-- other role: nothing here is readable without a login (the public read is phase 3, Tier C).
ALTER TABLE website_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE website_publications FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON website_publications
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- Append-only: a publication or a "take offline" is history, never changed or deleted (P2-8c.2:
-- past publications are kept). The state is the latest row by seq.
GRANT SELECT, INSERT ON website_publications TO jantrik_app;

-- ───────────────────────────── CHECKs ─────────────────────────────
-- A PUBLISH holds the snapshot, its hash and its size; an OFFLINE none of them. The hash is the
-- SHA-256 of the snapshot's canonical JSON in lower-case hex; the size at most
-- WEBSITE_LIMITS.publicationBytes (4 000 000 bytes of that JSON, P2-8c.29).
ALTER TABLE website_publications
  ADD CONSTRAINT website_publications_seq CHECK (seq >= 1),
  ADD CONSTRAINT website_publications_snapshot
    CHECK ((action = 'PUBLISH') = (snapshot IS NOT NULL)
      AND (action = 'PUBLISH') = (snapshot_hash IS NOT NULL)
      AND (action = 'PUBLISH') = (snapshot_bytes IS NOT NULL)
      AND (snapshot IS NULL OR jsonb_typeof(snapshot) = 'object')),
  ADD CONSTRAINT website_publications_snapshot_hash CHECK (snapshot_hash ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT website_publications_snapshot_bytes
    CHECK (snapshot_bytes BETWEEN 2 AND 4000000);
