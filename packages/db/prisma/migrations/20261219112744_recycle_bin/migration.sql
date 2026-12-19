-- Phase 2 item 7a, the recycle bin (docs/plans/phase2.md → Item 7a, docs/recycle-bin.md): a deleted
-- question, draft question paper or routine version not yet in force is kept here for 30 days as a
-- snapshot of its rows, so OWNER/ADMIN can restore it; the daily log retention job purges it after.
-- One new tenant table and its enum; no policy, grant, column or function of an existing table
-- changes. Tier C (deleting data): the restrictive policy recycle_bin_purge_only decides when a row
-- may go, for every role, the owner's purge of an institute (X2b) included.

-- CreateEnum
CREATE TYPE "recycle_bin_kind" AS ENUM ('QUESTION', 'QUESTION_PAPER', 'ROUTINE_VERSION');

-- CreateTable
CREATE TABLE "recycle_bin_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" "recycle_bin_kind" NOT NULL,
    "entity_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "summary" JSONB NOT NULL,
    "snapshot" JSONB NOT NULL,
    "held_file_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    "deleted_by_id" UUID NOT NULL,
    "deleted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT transaction_timestamp(),
    "purge_after" TIMESTAMPTZ(3) NOT NULL DEFAULT (now() + '30 days'::interval),
    "restored_at" TIMESTAMPTZ(3),
    "restored_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recycle_bin_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "recycle_bin_items_tenant_id_purge_after_idx" ON "recycle_bin_items"("tenant_id", "purge_after");

-- CreateIndex
CREATE INDEX "recycle_bin_items_deleted_by_id_idx" ON "recycle_bin_items"("deleted_by_id");

-- CreateIndex
CREATE INDEX "recycle_bin_items_restored_by_id_idx" ON "recycle_bin_items"("restored_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "recycle_bin_items_tenant_id_id_key" ON "recycle_bin_items"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "recycle_bin_items_one_live" ON "recycle_bin_items"("tenant_id", "kind", "entity_id") WHERE (restored_at IS NULL);

-- AddForeignKey
ALTER TABLE "recycle_bin_items" ADD CONSTRAINT "recycle_bin_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "recycle_bin_items" ADD CONSTRAINT "recycle_bin_items_deleted_by_id_fkey" FOREIGN KEY ("deleted_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "recycle_bin_items" ADD CONSTRAINT "recycle_bin_items_restored_by_id_fkey" FOREIGN KEY ("restored_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───────────────────────────── Row-Level Security ─────────────────────────────
-- Forced RLS with the wrapped tenant_isolation policy, like every tenant table.
ALTER TABLE recycle_bin_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE recycle_bin_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON recycle_bin_items
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- P2-7a.4: no item goes before its 30 days, whoever asks (no TO clause: every role, the owner
-- too). The one exception is an institute already DELETED (the exit's purge, X2b, deletes its rows
-- by class). Restrictive, so it holds together with tenant_isolation; it reads the institute's own
-- tenants row (not its own table, so no recursion).
CREATE POLICY recycle_bin_purge_only ON recycle_bin_items
  AS RESTRICTIVE FOR DELETE
  USING (
    purge_after <= now()
    OR EXISTS (
      SELECT 1 FROM public.tenants t
      WHERE t.id = recycle_bin_items.tenant_id AND t.status = 'DELETED'
    )
  );

-- P2-7a.3: a restore is for good (review round 1 of #168, N3). Whatever the app updates, the item
-- is restored after it: so its one update is the restore, and no request or bug clears a restore
-- (the item would look restorable again over the rows it brought back). USING stays true: a row
-- lock (the purge's and the restore's SELECT … FOR UPDATE) must still reach a restored item. For
-- the app only: the owner role's maintenance and tests are not bound.
CREATE POLICY recycle_bin_restore_once ON recycle_bin_items
  AS RESTRICTIVE FOR UPDATE TO jantrik_app
  USING (true)
  WITH CHECK (restored_at IS NOT NULL);

-- ───────────────────────────── Grants ─────────────────────────────
-- An item is written once by a module's delete: never its times or its restore (the database's
-- time of the delete, and the 30 days from it, are the defaults), so no request can make an item
-- that is already due. Restored once (the two columns, and updated_at); deleted only by the policy.
GRANT SELECT, DELETE ON recycle_bin_items TO jantrik_app;
GRANT INSERT (id, tenant_id, kind, entity_id, label, summary, snapshot, held_file_ids,
  deleted_by_id, created_at, updated_at) ON recycle_bin_items TO jantrik_app;
GRANT UPDATE (restored_at, restored_by_id, updated_at) ON recycle_bin_items TO jantrik_app;

-- ───────────────────────────── CHECKs ─────────────────────────────
ALTER TABLE recycle_bin_items
  -- P2-7a.4: the 30 days are the database's, from the time of the delete.
  ADD CONSTRAINT recycle_bin_items_purge_after
    CHECK (purge_after = deleted_at + interval '30 days'),
  -- Restored: the time and the person together, never before the delete.
  ADD CONSTRAINT recycle_bin_items_restored
    CHECK ((restored_at IS NULL) = (restored_by_id IS NULL)
      AND (restored_at IS NULL OR restored_at >= deleted_at)),
  -- The list's one line: plain text, trimmed, no control or direction-override character.
  ADD CONSTRAINT recycle_bin_items_label
    CHECK (char_length(label) BETWEEN 1 AND 200 AND label = btrim(label) AND label ~ '\S'
      AND label !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'),
  ADD CONSTRAINT recycle_bin_items_summary CHECK (jsonb_typeof(summary) = 'object'),
  -- Each table's rows, parents first: { "tables": [ { "table", "columns", "rows" } ] }.
  ADD CONSTRAINT recycle_bin_items_snapshot
    CHECK (COALESCE(jsonb_typeof(snapshot -> 'tables') = 'array', false)),
  ADD CONSTRAINT recycle_bin_items_held_file_ids
    CHECK (cardinality(held_file_ids) <= 10 AND array_position(held_file_ids, NULL) IS NULL);
