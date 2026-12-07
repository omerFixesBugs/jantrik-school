-- Build program item 9 (docs/plans/class-routine.md): the class routine with conflict checks.
-- Four new tenant tables, one enum and one constraint trigger on a new table; foreign keys to
-- existing tables only, and no grant, policy, column or function on an existing table changes. No
-- backfill (FORCE RLS hides tenant rows from this owner session anyway).

-- CreateEnum
CREATE TYPE "routine_period_kind" AS ENUM ('CLASS', 'BREAK');

-- CreateTable
CREATE TABLE "class_rooms" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "capacity" INTEGER,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "class_rooms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "routine_versions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "valid_from" DATE NOT NULL,
    "note" TEXT,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "routine_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "routine_periods" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "kind" "routine_period_kind" NOT NULL,
    "label" TEXT,
    "shift_id" UUID,
    "start_time" TIME(0) NOT NULL,
    "end_time" TIME(0) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "routine_periods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "routine_entries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "period_id" UUID NOT NULL,
    "section_id" UUID NOT NULL,
    "class_level_id" UUID NOT NULL,
    "weekday" SMALLINT NOT NULL,
    "subject_id" UUID,
    "teacher_id" UUID,
    "room_id" UUID,
    "note" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "routine_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "class_rooms_tenant_id_id_key" ON "class_rooms"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "class_rooms_tenant_id_name_key" ON "class_rooms"("tenant_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "routine_versions_tenant_id_id_key" ON "routine_versions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "routine_versions_tenant_id_academic_year_id_valid_from_key" ON "routine_versions"("tenant_id", "academic_year_id", "valid_from");

-- CreateIndex
CREATE INDEX "routine_periods_tenant_id_version_id_start_time_idx" ON "routine_periods"("tenant_id", "version_id", "start_time");

-- CreateIndex
CREATE INDEX "routine_periods_tenant_id_shift_id_idx" ON "routine_periods"("tenant_id", "shift_id");

-- CreateIndex
CREATE UNIQUE INDEX "routine_periods_tenant_id_id_key" ON "routine_periods"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "routine_periods_tenant_id_version_id_id_key" ON "routine_periods"("tenant_id", "version_id", "id");

-- CreateIndex
CREATE INDEX "routine_entries_tenant_id_version_id_section_id_idx" ON "routine_entries"("tenant_id", "version_id", "section_id");

-- CreateIndex
CREATE INDEX "routine_entries_tenant_id_section_id_idx" ON "routine_entries"("tenant_id", "section_id");

-- CreateIndex
CREATE INDEX "routine_entries_tenant_id_teacher_id_idx" ON "routine_entries"("tenant_id", "teacher_id");

-- CreateIndex
CREATE INDEX "routine_entries_tenant_id_room_id_idx" ON "routine_entries"("tenant_id", "room_id");

-- CreateIndex
CREATE INDEX "routine_entries_tenant_id_subject_id_idx" ON "routine_entries"("tenant_id", "subject_id");

-- CreateIndex
CREATE UNIQUE INDEX "routine_entries_tenant_id_id_key" ON "routine_entries"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "routine_entries_section_slot" ON "routine_entries"("tenant_id", "period_id", "weekday", "section_id");

-- CreateIndex
CREATE UNIQUE INDEX "routine_entries_teacher_slot" ON "routine_entries"("tenant_id", "period_id", "weekday", "teacher_id");

-- CreateIndex
CREATE UNIQUE INDEX "routine_entries_room_slot" ON "routine_entries"("tenant_id", "period_id", "weekday", "room_id");

-- AddForeignKey
ALTER TABLE "class_rooms" ADD CONSTRAINT "class_rooms_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "routine_versions" ADD CONSTRAINT "routine_versions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "routine_versions" ADD CONSTRAINT "routine_versions_tenant_id_academic_year_id_fkey" FOREIGN KEY ("tenant_id", "academic_year_id") REFERENCES "academic_years"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "routine_versions" ADD CONSTRAINT "routine_versions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "routine_periods" ADD CONSTRAINT "routine_periods_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "routine_periods" ADD CONSTRAINT "routine_periods_tenant_id_version_id_fkey" FOREIGN KEY ("tenant_id", "version_id") REFERENCES "routine_versions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "routine_periods" ADD CONSTRAINT "routine_periods_tenant_id_shift_id_fkey" FOREIGN KEY ("tenant_id", "shift_id") REFERENCES "shifts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "routine_entries" ADD CONSTRAINT "routine_entries_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "routine_entries" ADD CONSTRAINT "routine_entries_tenant_id_version_id_fkey" FOREIGN KEY ("tenant_id", "version_id") REFERENCES "routine_versions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "routine_entries" ADD CONSTRAINT "routine_entries_tenant_id_version_id_period_id_fkey" FOREIGN KEY ("tenant_id", "version_id", "period_id") REFERENCES "routine_periods"("tenant_id", "version_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "routine_entries" ADD CONSTRAINT "routine_entries_tenant_id_section_id_class_level_id_fkey" FOREIGN KEY ("tenant_id", "section_id", "class_level_id") REFERENCES "sections"("tenant_id", "id", "class_level_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "routine_entries" ADD CONSTRAINT "routine_entries_tenant_id_subject_id_class_level_id_fkey" FOREIGN KEY ("tenant_id", "subject_id", "class_level_id") REFERENCES "subjects"("tenant_id", "id", "class_level_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "routine_entries" ADD CONSTRAINT "routine_entries_teacher_id_fkey" FOREIGN KEY ("teacher_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "routine_entries" ADD CONSTRAINT "routine_entries_tenant_id_room_id_fkey" FOREIGN KEY ("tenant_id", "room_id") REFERENCES "class_rooms"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───── Hand-written (build program item 9, docs/plans/class-routine.md) ─────

-- ───────────────────────────── CHECKs ─────────────────────────────
-- Text: trimmed lengths and no hidden character (control, bidi, separator, byte order mark), the
-- shared rule (ROUTINE_TEXT_HIDDEN in packages/shared/src/routine.ts).
ALTER TABLE class_rooms
  ADD CONSTRAINT class_rooms_name CHECK (char_length(btrim(name)) BETWEEN 1 AND 60 AND name !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]'),
  ADD CONSTRAINT class_rooms_capacity CHECK (capacity IS NULL OR capacity BETWEEN 1 AND 999),
  ADD CONSTRAINT class_rooms_sort_order CHECK (sort_order BETWEEN 0 AND 9999);

ALTER TABLE routine_versions
  ADD CONSTRAINT routine_versions_note CHECK (note IS NULL OR (char_length(btrim(note)) BETWEEN 1 AND 100 AND note !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]'));

-- A period runs forward within one day, in whole minutes (RT-3).
ALTER TABLE routine_periods
  ADD CONSTRAINT routine_periods_times CHECK (start_time < end_time),
  ADD CONSTRAINT routine_periods_whole_minutes CHECK (
    extract(second FROM start_time) = 0 AND extract(second FROM end_time) = 0),
  ADD CONSTRAINT routine_periods_label CHECK (label IS NULL OR (char_length(btrim(label)) BETWEEN 1 AND 40 AND label !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]'));

-- A cell is on a day of the week and says something: a subject or a note (RT-5).
ALTER TABLE routine_entries
  ADD CONSTRAINT routine_entries_weekday CHECK (weekday BETWEEN 1 AND 7),
  ADD CONSTRAINT routine_entries_something CHECK (subject_id IS NOT NULL OR note IS NOT NULL),
  ADD CONSTRAINT routine_entries_note CHECK (note IS NULL OR (char_length(btrim(note)) BETWEEN 1 AND 60 AND note !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]'));

-- ───────────────────────────── No two periods of a version overlap (RT-3) ─────────────────────────────
-- So one time is one period across the whole institute, and the cells' unique keys
-- (routine_entries_teacher_slot, routine_entries_room_slot) catch a teacher or a room in two shifts
-- at once as well. Invoker plpgsql with a pinned search_path: RLS applies inside it, and it calls no
-- context function. It first locks the version's row, so two writers of one version's bell take
-- turns (the second re-reads after the first commits: READ COMMITTED, a fresh snapshot per
-- statement). A constraint trigger, DEFERRABLE INITIALLY IMMEDIATE: checked at the end of each
-- statement, or at the end of a bell's save that defers it (SET CONSTRAINTS … DEFERRED), so a bell
-- moved by ten minutes row by row is checked as a whole. A version the caller cannot see (RLS) is
-- skipped: its composite key refuses the row first.
CREATE FUNCTION routine_periods_no_overlap() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_start time;
  v_end time;
  v_other uuid;
BEGIN
  PERFORM 1 FROM public.routine_versions WHERE id = NEW.version_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  -- The row as it is now (a later statement of a deferred save may have moved or removed it).
  SELECT start_time, end_time INTO v_start, v_end FROM public.routine_periods WHERE id = NEW.id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT p.id INTO v_other FROM public.routine_periods p
   WHERE p.version_id = NEW.version_id AND p.id <> NEW.id
     AND p.start_time < v_end AND v_start < p.end_time
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'ROUTINE_PERIOD_OVERLAP: two periods of a routine version overlap'
      USING ERRCODE = 'exclusion_violation', CONSTRAINT = 'routine_periods_no_overlap';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION routine_periods_no_overlap() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER routine_periods_no_overlap
  AFTER INSERT OR UPDATE OF start_time, end_time ON routine_periods
  DEFERRABLE INITIALLY IMMEDIATE
  FOR EACH ROW EXECUTE FUNCTION routine_periods_no_overlap();

-- ───────────────────────────── RLS ─────────────────────────────
ALTER TABLE class_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE class_rooms FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON class_rooms
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE routine_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE routine_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON routine_versions
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE routine_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE routine_periods FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON routine_periods
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE routine_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE routine_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON routine_entries
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- UPDATE by column: a row's institute and parent never change; a version's year and date, a
-- period's version and kind, and a cell's slot (version, period, day, section, class) are fixed (a
-- moved cell is a delete and an insert). DELETE where the API allows it: an unused room, a version
-- not yet in force (its cells and periods first), a period with no cell, a cleared cell.
GRANT SELECT, INSERT, DELETE ON class_rooms TO jantrik_app;
GRANT UPDATE (name, capacity, sort_order, is_active, updated_at) ON class_rooms TO jantrik_app;
GRANT SELECT, INSERT, DELETE ON routine_versions TO jantrik_app;
GRANT UPDATE (note, updated_at) ON routine_versions TO jantrik_app;
GRANT SELECT, INSERT, DELETE ON routine_periods TO jantrik_app;
GRANT UPDATE (label, shift_id, start_time, end_time, updated_at) ON routine_periods TO jantrik_app;
GRANT SELECT, INSERT, DELETE ON routine_entries TO jantrik_app;
GRANT UPDATE (subject_id, teacher_id, room_id, note, updated_at) ON routine_entries TO jantrik_app;
