-- CreateEnum
CREATE TYPE "meal_kind" AS ENUM ('BREAKFAST', 'LUNCH', 'DINNER', 'SEHRI', 'IFTAR');

-- CreateTable
CREATE TABLE "boarding_rooms" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "building" TEXT,
    "floor" TEXT,
    "capacity" SMALLINT NOT NULL,
    "note" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "boarding_rooms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "boarding_allotments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "seat_label" TEXT,
    "from_date" DATE NOT NULL,
    "to_date" DATE,
    "end_reason" TEXT,
    "ended_by_id" UUID,
    "ended_at" TIMESTAMPTZ(3),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "boarding_allotments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meal_plans" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name_bn" TEXT NOT NULL,
    "name_en" TEXT,
    "meals" "meal_kind"[],
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meal_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meal_plan_members" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "meal_plan_id" UUID NOT NULL,
    "from_date" DATE NOT NULL,
    "to_date" DATE,
    "end_reason" TEXT,
    "ended_by_id" UUID,
    "ended_at" TIMESTAMPTZ(3),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meal_plan_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meal_absences" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "on_date" DATE NOT NULL,
    "meal" "meal_kind" NOT NULL,
    "reason" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meal_absences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "boarding_rooms_tenant_id_is_active_idx" ON "boarding_rooms"("tenant_id", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "boarding_rooms_tenant_id_id_key" ON "boarding_rooms"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "boarding_rooms_active_name" ON "boarding_rooms"("tenant_id", "name") WHERE (is_active);

-- CreateIndex
CREATE INDEX "boarding_allotments_tenant_id_student_id_from_date_idx" ON "boarding_allotments"("tenant_id", "student_id", "from_date");

-- CreateIndex
CREATE INDEX "boarding_allotments_tenant_id_room_id_from_date_idx" ON "boarding_allotments"("tenant_id", "room_id", "from_date");

-- CreateIndex
CREATE UNIQUE INDEX "boarding_allotments_tenant_id_id_key" ON "boarding_allotments"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "meal_plans_tenant_id_id_key" ON "meal_plans"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "meal_plans_active_name" ON "meal_plans"("tenant_id", "name_bn") WHERE (is_active);

-- CreateIndex
CREATE INDEX "meal_plan_members_tenant_id_student_id_from_date_idx" ON "meal_plan_members"("tenant_id", "student_id", "from_date");

-- CreateIndex
CREATE INDEX "meal_plan_members_tenant_id_meal_plan_id_from_date_idx" ON "meal_plan_members"("tenant_id", "meal_plan_id", "from_date");

-- CreateIndex
CREATE UNIQUE INDEX "meal_plan_members_tenant_id_id_key" ON "meal_plan_members"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "meal_absences_tenant_id_on_date_idx" ON "meal_absences"("tenant_id", "on_date");

-- CreateIndex
CREATE UNIQUE INDEX "meal_absences_tenant_id_id_key" ON "meal_absences"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "meal_absences_tenant_id_student_id_on_date_meal_key" ON "meal_absences"("tenant_id", "student_id", "on_date", "meal");

-- AddForeignKey
ALTER TABLE "boarding_rooms" ADD CONSTRAINT "boarding_rooms_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "boarding_rooms" ADD CONSTRAINT "boarding_rooms_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "boarding_allotments" ADD CONSTRAINT "boarding_allotments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "boarding_allotments" ADD CONSTRAINT "boarding_allotments_tenant_id_student_id_fkey" FOREIGN KEY ("tenant_id", "student_id") REFERENCES "students"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "boarding_allotments" ADD CONSTRAINT "boarding_allotments_tenant_id_room_id_fkey" FOREIGN KEY ("tenant_id", "room_id") REFERENCES "boarding_rooms"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "boarding_allotments" ADD CONSTRAINT "boarding_allotments_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "boarding_allotments" ADD CONSTRAINT "boarding_allotments_ended_by_id_fkey" FOREIGN KEY ("ended_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "meal_plans" ADD CONSTRAINT "meal_plans_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "meal_plans" ADD CONSTRAINT "meal_plans_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "meal_plan_members" ADD CONSTRAINT "meal_plan_members_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "meal_plan_members" ADD CONSTRAINT "meal_plan_members_tenant_id_student_id_fkey" FOREIGN KEY ("tenant_id", "student_id") REFERENCES "students"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "meal_plan_members" ADD CONSTRAINT "meal_plan_members_tenant_id_meal_plan_id_fkey" FOREIGN KEY ("tenant_id", "meal_plan_id") REFERENCES "meal_plans"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "meal_plan_members" ADD CONSTRAINT "meal_plan_members_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "meal_plan_members" ADD CONSTRAINT "meal_plan_members_ended_by_id_fkey" FOREIGN KEY ("ended_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "meal_absences" ADD CONSTRAINT "meal_absences_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "meal_absences" ADD CONSTRAINT "meal_absences_tenant_id_student_id_fkey" FOREIGN KEY ("tenant_id", "student_id") REFERENCES "students"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "meal_absences" ADD CONSTRAINT "meal_absences_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───────────── Hand-written: RLS, grants, CHECKs and the seat rules (docs/boarding.md) ─────────────
-- One seat per student at a time, one student per seat label on any day, never more seats held in
-- a room than its capacity on any day (review focus 5), one meal plan per student at a time. The
-- triggers below enforce them under the student's lock (an advisory transaction lock) and the
-- room's row lock, so two allotments at once queue; the service checks first, under the same
-- locks, so these are the safety net. Every CHECK tests nullable columns with IS [NOT] NULL first
-- (a NULL CHECK passes).

-- ───────────────────────────── RLS ─────────────────────────────
ALTER TABLE boarding_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE boarding_rooms FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON boarding_rooms
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE boarding_allotments ENABLE ROW LEVEL SECURITY;
ALTER TABLE boarding_allotments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON boarding_allotments
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE meal_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE meal_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON meal_plans
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE meal_plan_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE meal_plan_members FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON meal_plan_members
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE meal_absences ENABLE ROW LEVEL SECURITY;
ALTER TABLE meal_absences FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON meal_absences
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- Rooms and plans are deactivated, seats and memberships ended: kept as history (they decide which
-- months were charged), never deleted. A seat's student, room, label and start, and a membership's
-- student, plan and start, never change. A meal absence moves no money: a mistaken one is deleted
-- (MB-10).
GRANT SELECT, INSERT ON boarding_rooms TO jantrik_app;
GRANT UPDATE (name, building, floor, capacity, note, is_active, updated_at)
  ON boarding_rooms TO jantrik_app;
GRANT SELECT, INSERT ON boarding_allotments TO jantrik_app;
GRANT UPDATE (to_date, end_reason, ended_by_id, ended_at, updated_at)
  ON boarding_allotments TO jantrik_app;
GRANT SELECT, INSERT ON meal_plans TO jantrik_app;
GRANT UPDATE (name_bn, name_en, meals, is_active, updated_at) ON meal_plans TO jantrik_app;
GRANT SELECT, INSERT ON meal_plan_members TO jantrik_app;
GRANT UPDATE (to_date, end_reason, ended_by_id, ended_at, updated_at)
  ON meal_plan_members TO jantrik_app;
GRANT SELECT, INSERT, DELETE ON meal_absences TO jantrik_app;

-- ───────────────────────────── CHECKs ─────────────────────────────
-- Hidden characters (controls, separators, bidi marks, the byte order mark) are refused in names,
-- notes and reasons, as donations (2a); Bangla's zero-width joiners are allowed.
ALTER TABLE boarding_rooms
  ADD CONSTRAINT boarding_rooms_name CHECK (
    char_length(name) BETWEEN 1 AND 40
    AND name !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]'),
  ADD CONSTRAINT boarding_rooms_building CHECK (building IS NULL OR (char_length(building) BETWEEN 1 AND 40
    AND building !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]')),
  ADD CONSTRAINT boarding_rooms_floor CHECK (floor IS NULL OR (char_length(floor) BETWEEN 1 AND 20
    AND floor !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]')),
  ADD CONSTRAINT boarding_rooms_capacity CHECK (capacity BETWEEN 1 AND 100),
  ADD CONSTRAINT boarding_rooms_note CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 200
    AND note !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]'));

-- A seat label is an identifier (ASCII). The end is the last day held; the day before the start
-- removes an allotment made by mistake (never held). An end names who, when and why.
ALTER TABLE boarding_allotments
  ADD CONSTRAINT boarding_allotments_seat_label CHECK (seat_label IS NULL OR seat_label ~ '^[A-Z0-9-]{1,10}$'),
  ADD CONSTRAINT boarding_allotments_range CHECK (to_date IS NULL OR to_date >= from_date - 1),
  ADD CONSTRAINT boarding_allotments_end CHECK (
    (to_date IS NULL AND end_reason IS NULL AND ended_by_id IS NULL AND ended_at IS NULL)
    OR (to_date IS NOT NULL AND end_reason IS NOT NULL AND ended_by_id IS NOT NULL
        AND ended_at IS NOT NULL AND char_length(btrim(end_reason)) BETWEEN 3 AND 200
        AND end_reason !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]'));

ALTER TABLE meal_plans
  ADD CONSTRAINT meal_plans_names CHECK (
    char_length(name_bn) BETWEEN 1 AND 80
    AND name_bn !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]'
    AND (name_en IS NULL OR (char_length(name_en) BETWEEN 1 AND 80
      AND name_en !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]'))),
  ADD CONSTRAINT meal_plans_meals CHECK (meals IS NOT NULL AND cardinality(meals) BETWEEN 1 AND 5);

ALTER TABLE meal_plan_members
  ADD CONSTRAINT meal_plan_members_range CHECK (to_date IS NULL OR to_date >= from_date - 1),
  ADD CONSTRAINT meal_plan_members_end CHECK (
    (to_date IS NULL AND end_reason IS NULL AND ended_by_id IS NULL AND ended_at IS NULL)
    OR (to_date IS NOT NULL AND end_reason IS NOT NULL AND ended_by_id IS NOT NULL
        AND ended_at IS NOT NULL AND char_length(btrim(end_reason)) BETWEEN 3 AND 200
        AND end_reason !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]'));

ALTER TABLE meal_absences
  ADD CONSTRAINT meal_absences_reason CHECK (reason IS NULL OR (char_length(reason) BETWEEN 1 AND 200
    AND reason !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]'));

-- ───────────────────────────── Triggers ─────────────────────────────
-- Plain (invoker) plpgsql with a pinned search_path: RLS applies inside them. No context call, so
-- no per-row signature check. A row another institute owns is invisible here; its composite
-- foreign key refuses it.

-- MB-4 (no btree_gist): a new seat is created open. Under the student's lock, it overlaps no other
-- seat of theirs (any room); under the room's row lock, the room is active, no one else holds its
-- label from that day on, and the room never holds more than its capacity on any day from then on.
-- The busiest day of a range is its first day or a day another seat starts on.
CREATE FUNCTION boarding_allotments_insert_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_capacity int;
  v_active boolean;
  v_peak bigint;
BEGIN
  IF NEW.to_date IS NOT NULL OR NEW.end_reason IS NOT NULL OR NEW.ended_by_id IS NOT NULL
     OR NEW.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'BOARDING_CREATED_OPEN: a seat is created open, then ended'
      USING ERRCODE = 'check_violation';
  END IF;
  -- The student first, then the room: every writer takes them in this order.
  PERFORM pg_advisory_xact_lock(hashtextextended('boarding-student:' || NEW.student_id::text, 0));
  SELECT capacity, is_active INTO v_capacity, v_active FROM public.boarding_rooms
  WHERE id = NEW.room_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF NOT v_active THEN
    RAISE EXCEPTION 'BOARDING_ROOM_INACTIVE: this room is closed' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.boarding_allotments a
             WHERE a.student_id = NEW.student_id
               AND (a.to_date IS NULL OR (a.to_date >= a.from_date AND a.to_date >= NEW.from_date))) THEN
    RAISE EXCEPTION 'BOARDING_SEAT_OVERLAP: the student already holds a seat then'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.seat_label IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.boarding_allotments a
       WHERE a.room_id = NEW.room_id AND a.seat_label = NEW.seat_label
         AND (a.to_date IS NULL OR (a.to_date >= a.from_date AND a.to_date >= NEW.from_date))) THEN
    RAISE EXCEPTION 'BOARDING_SEAT_TAKEN: another student holds this seat then'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(max(held), 0) INTO v_peak FROM (
    SELECT (SELECT count(*) FROM public.boarding_allotments a
            WHERE a.room_id = NEW.room_id AND a.from_date <= p.day
              AND (a.to_date IS NULL OR a.to_date >= p.day)) AS held
    FROM (SELECT NEW.from_date AS day
          UNION SELECT a.from_date FROM public.boarding_allotments a
                WHERE a.room_id = NEW.room_id AND a.from_date > NEW.from_date) p) x;
  IF v_peak >= v_capacity THEN
    RAISE EXCEPTION 'BOARDING_ROOM_FULL: the room would hold more than its capacity'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION boarding_allotments_insert_guard() FROM PUBLIC;
CREATE TRIGGER boarding_allotments_insert_guard
  BEFORE INSERT ON boarding_allotments
  FOR EACH ROW EXECUTE FUNCTION boarding_allotments_insert_guard();

-- MB-5: one meal plan per student at a time (any plan), under the student's lock; a deactivated
-- plan takes no member. Created open, as a seat.
CREATE FUNCTION meal_plan_members_insert_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_active boolean;
BEGIN
  IF NEW.to_date IS NOT NULL OR NEW.end_reason IS NOT NULL OR NEW.ended_by_id IS NOT NULL
     OR NEW.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'BOARDING_CREATED_OPEN: a membership is created open, then ended'
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('meal-member:' || NEW.student_id::text, 0));
  SELECT is_active INTO v_active FROM public.meal_plans WHERE id = NEW.meal_plan_id FOR SHARE;
  IF FOUND AND NOT v_active THEN
    RAISE EXCEPTION 'MEAL_PLAN_INACTIVE: this meal plan is closed' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.meal_plan_members m
             WHERE m.student_id = NEW.student_id
               AND (m.to_date IS NULL OR (m.to_date >= m.from_date AND m.to_date >= NEW.from_date))) THEN
    RAISE EXCEPTION 'MEAL_PLAN_OVERLAP: the student is already on a meal plan then'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION meal_plan_members_insert_guard() FROM PUBLIC;
CREATE TRIGGER meal_plan_members_insert_guard
  BEFORE INSERT ON meal_plan_members
  FOR EACH ROW EXECUTE FUNCTION meal_plan_members_insert_guard();

-- A seat or a membership changes only its end, and the end only moves earlier (never reopens, never
-- later): a later end could bring back a month whose due was cancelled when it ended (MB-7, MB-18).
-- For every role, the owner's too. Shrinking a range never overfills a room or overlaps a seat.
CREATE FUNCTION boarding_ranges_end_only() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_end_columns text[] := ARRAY['to_date', 'end_reason', 'ended_by_id', 'ended_at', 'updated_at'];
BEGIN
  IF (to_jsonb(NEW) - v_end_columns) IS DISTINCT FROM (to_jsonb(OLD) - v_end_columns) THEN
    RAISE EXCEPTION 'BOARDING_FIXED: only the end of a seat or a membership changes'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.to_date IS NOT NULL AND (NEW.to_date IS NULL OR NEW.to_date > OLD.to_date) THEN
    RAISE EXCEPTION 'BOARDING_END_EARLIER_ONLY: an end only moves earlier'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION boarding_ranges_end_only() FROM PUBLIC;
CREATE TRIGGER boarding_allotments_end_only
  BEFORE UPDATE ON boarding_allotments
  FOR EACH ROW EXECUTE FUNCTION boarding_ranges_end_only();
CREATE TRIGGER meal_plan_members_end_only
  BEFORE UPDATE ON meal_plan_members
  FOR EACH ROW EXECUTE FUNCTION boarding_ranges_end_only();

-- A room's institute and creator never change; its capacity never drops below the seats it holds
-- on any day from today (the institute's timezone) on, and it closes only when nobody holds a seat
-- in it from today on. The update holds the room's row lock, which every new seat takes too.
CREATE FUNCTION boarding_rooms_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_today date;
  v_peak bigint;
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id THEN
    RAISE EXCEPTION 'BOARDING_ROOM_FIXED: a room stays in its institute'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.capacity >= OLD.capacity AND (NEW.is_active OR NOT OLD.is_active) THEN
    RETURN NEW;
  END IF;
  SELECT (now() AT TIME ZONE t.timezone)::date INTO v_today FROM public.tenants t
  WHERE t.id = NEW.tenant_id;
  v_today := coalesce(v_today, current_date);
  SELECT coalesce(max(held), 0) INTO v_peak FROM (
    SELECT (SELECT count(*) FROM public.boarding_allotments a
            WHERE a.room_id = NEW.id AND a.from_date <= p.day
              AND (a.to_date IS NULL OR a.to_date >= p.day)) AS held
    FROM (SELECT v_today AS day
          UNION SELECT a.from_date FROM public.boarding_allotments a
                WHERE a.room_id = NEW.id AND a.from_date > v_today) p) x;
  IF OLD.is_active AND NOT NEW.is_active AND v_peak > 0 THEN
    RAISE EXCEPTION 'BOARDING_ROOM_IN_USE: students hold seats in this room'
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_peak > NEW.capacity THEN
    RAISE EXCEPTION 'BOARDING_ROOM_FULL: the room holds more seats than that'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION boarding_rooms_guard() FROM PUBLIC;
CREATE TRIGGER boarding_rooms_guard
  BEFORE UPDATE ON boarding_rooms
  FOR EACH ROW EXECUTE FUNCTION boarding_rooms_guard();

-- A meal plan's institute and creator never change.
CREATE FUNCTION meal_plans_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id THEN
    RAISE EXCEPTION 'MEAL_PLAN_FIXED: a meal plan stays in its institute'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION meal_plans_guard() FROM PUBLIC;
CREATE TRIGGER meal_plans_guard
  BEFORE UPDATE ON meal_plans
  FOR EACH ROW EXECUTE FUNCTION meal_plans_guard();
