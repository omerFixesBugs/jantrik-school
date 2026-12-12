-- Build program item 10b (docs/diary.md, plan docs/plans/homework-diary-hw1.md): the class diary,
-- one new tenant table. No policy, grant, column or function on an existing table changes.

-- CreateEnum
CREATE TYPE "diary_entry_kind" AS ENUM ('HOMEWORK', 'CLASSWORK');

-- CreateEnum
CREATE TYPE "diary_entry_status" AS ENUM ('LIVE', 'WITHDRAWN');

-- CreateTable
CREATE TABLE "diary_entries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "section_id" UUID NOT NULL,
    "class_level_id" UUID NOT NULL,
    "subject_id" UUID,
    "entry_date" DATE NOT NULL,
    "kind" "diary_entry_kind" NOT NULL,
    "body" TEXT NOT NULL,
    "due_on" DATE,
    "status" "diary_entry_status" NOT NULL DEFAULT 'LIVE',
    "withdrawn_at" TIMESTAMPTZ(3),
    "withdrawn_by_id" UUID,
    "withdrawn_reason" TEXT,
    "created_by_id" UUID NOT NULL,
    "updated_by_id" UUID NOT NULL,
    "edited_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "last_submission_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "diary_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "diary_entries_tenant_id_section_id_entry_date_idx" ON "diary_entries"("tenant_id", "section_id", "entry_date");

-- CreateIndex
CREATE UNIQUE INDEX "diary_entries_tenant_id_id_key" ON "diary_entries"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "diary_entries_one_live_subject" ON "diary_entries"("tenant_id", "section_id", "subject_id", "entry_date", "kind") WHERE (status = 'LIVE'::diary_entry_status AND subject_id IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "diary_entries_one_live_general" ON "diary_entries"("tenant_id", "section_id", "entry_date", "kind") WHERE (status = 'LIVE'::diary_entry_status AND subject_id IS NULL);

-- AddForeignKey
ALTER TABLE "diary_entries" ADD CONSTRAINT "diary_entries_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "diary_entries" ADD CONSTRAINT "diary_entries_tenant_id_section_id_class_level_id_fkey" FOREIGN KEY ("tenant_id", "section_id", "class_level_id") REFERENCES "sections"("tenant_id", "id", "class_level_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "diary_entries" ADD CONSTRAINT "diary_entries_tenant_id_subject_id_class_level_id_fkey" FOREIGN KEY ("tenant_id", "subject_id", "class_level_id") REFERENCES "subjects"("tenant_id", "id", "class_level_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "diary_entries" ADD CONSTRAINT "diary_entries_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "diary_entries" ADD CONSTRAINT "diary_entries_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "diary_entries" ADD CONSTRAINT "diary_entries_withdrawn_by_id_fkey" FOREIGN KEY ("withdrawn_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───── Hand-written (build program item 10b, docs/plans/homework-diary-hw1.md) ─────
-- A section's diary: one entry per section, subject (or a general note), day and kind while live
-- (the two partial unique indexes above: two instead of NULLS NOT DISTINCT, which the Prisma schema
-- cannot state). An entry is withdrawn with a reason, never deleted. No backfill (FORCE RLS hides
-- tenant rows from this owner session anyway).
--
-- Index: (tenant_id, section_id, entry_date) serves the day, the week, the guardian's page and the
-- overview (each reads a section's days), and the section's foreign key. No (tenant_id, subject_id)
-- index: the subject's foreign key check on a subject delete (only an unused one is deleted)
-- reads the table's tenant rows, rare and small (a few entries a section a day).

-- ───────────────────────────── RLS ─────────────────────────────
ALTER TABLE diary_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE diary_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON diary_entries
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- No DELETE: an entry is withdrawn, never deleted. Its section, class, subject, day, kind, author
-- and creation time never change (not granted; the update guard below holds them for every role).
GRANT SELECT, INSERT ON diary_entries TO jantrik_app;
GRANT UPDATE (body, due_on, status, withdrawn_at, withdrawn_by_id, withdrawn_reason, updated_by_id,
              edited_at, version, last_submission_id, updated_at)
  ON diary_entries TO jantrik_app;

-- ───────────────────────────── Checks ─────────────────────────────
ALTER TABLE diary_entries
  -- Plain text as typed, 1–2000 characters, not only spaces (HW-7).
  ADD CONSTRAINT diary_entries_body CHECK (char_length(body) BETWEEN 1 AND 2000 AND body ~ '\S'),
  -- A due day only on homework: the day after the entry's day to 30 days after (HW-24).
  ADD CONSTRAINT diary_entries_due CHECK (
    due_on IS NULL OR (kind = 'HOMEWORK' AND due_on > entry_date AND due_on <= entry_date + 30)),
  -- Withdrawn exactly when, by whom and why (a reason of 3–300 characters) are set (HW-28).
  ADD CONSTRAINT diary_entries_withdrawn CHECK (
    (status = 'LIVE' AND withdrawn_at IS NULL AND withdrawn_by_id IS NULL
       AND withdrawn_reason IS NULL)
    OR (status = 'WITHDRAWN' AND withdrawn_at IS NOT NULL AND withdrawn_by_id IS NOT NULL
       AND withdrawn_reason IS NOT NULL
       AND char_length(btrim(withdrawn_reason)) BETWEEN 3 AND 300)),
  ADD CONSTRAINT diary_entries_version CHECK (version >= 1);

-- ───────────────────────────── Triggers (HW-33) ─────────────────────────────
-- An entry is created live at version 1, never edited or withdrawn at birth, and never dated after
-- the institute's today (its timezone, the database's clock at the insert: the API checks the
-- day against its own today first, HW-5; a test day before the real one passes).
CREATE FUNCTION diary_entries_insert_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_timezone text;
  v_today date;
BEGIN
  IF NEW.status IS DISTINCT FROM 'LIVE' OR NEW.withdrawn_at IS NOT NULL
     OR NEW.withdrawn_by_id IS NOT NULL OR NEW.withdrawn_reason IS NOT NULL
     OR NEW.version IS DISTINCT FROM 1 OR NEW.edited_at IS NOT NULL THEN
    RAISE EXCEPTION 'DIARY_ENTRY_CREATED_LIVE: an entry is created live, at version 1'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT timezone INTO v_timezone FROM public.tenants WHERE id = NEW.tenant_id;
  -- clock_timestamp(), not now(): a request's transaction may have begun before midnight.
  v_today := (clock_timestamp() AT TIME ZONE coalesce(v_timezone, 'Asia/Dhaka'))::date;
  IF NEW.entry_date > v_today THEN
    RAISE EXCEPTION 'DIARY_ENTRY_FUTURE_DATE: an entry is never dated after the institute''s today'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION diary_entries_insert_guard() FROM PUBLIC;
CREATE TRIGGER diary_entries_insert_guard
  BEFORE INSERT ON diary_entries
  FOR EACH ROW EXECUTE FUNCTION diary_entries_insert_guard();

-- A withdrawn entry is final (nothing changes any more, HW-28), and an entry's section, class,
-- subject, day, kind, author and creation time never change, for every role (the app's grants
-- already leave them out; this holds the owner and raw SQL too).
CREATE FUNCTION diary_entries_update_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF OLD.status = 'WITHDRAWN' THEN
    RAISE EXCEPTION 'DIARY_ENTRY_WITHDRAWN: a withdrawn entry never changes'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.section_id IS DISTINCT FROM OLD.section_id
     OR NEW.class_level_id IS DISTINCT FROM OLD.class_level_id
     OR NEW.subject_id IS DISTINCT FROM OLD.subject_id
     OR NEW.entry_date IS DISTINCT FROM OLD.entry_date OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'DIARY_ENTRY_FIXED: an entry''s section, subject, day, kind and author never change'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION diary_entries_update_guard() FROM PUBLIC;
CREATE TRIGGER diary_entries_update_guard
  BEFORE UPDATE ON diary_entries
  FOR EACH ROW EXECUTE FUNCTION diary_entries_update_guard();
