-- Phase 2 item 5, transport (docs/plans/phase2.md → P2-5, docs/transport.md): the institute's
-- vehicles with their drivers' contacts, routes of ordered stops, and which student rides from
-- which stop. Four new tenant tables; no policy, grant, column or function of an existing table
-- changes. Nothing is deleted: no DELETE grant on any of them.

-- CreateEnum
CREATE TYPE "transport_vehicle_kind" AS ENUM ('BUS', 'MINIBUS', 'MICROBUS', 'VAN', 'CNG', 'OTHER');

-- CreateEnum
CREATE TYPE "transport_assignment_end" AS ENUM ('MOVED', 'REMOVED');

-- CreateTable
CREATE TABLE "transport_vehicles" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "registration_no" TEXT NOT NULL,
    "registration_key" TEXT NOT NULL,
    "kind" "transport_vehicle_kind" NOT NULL DEFAULT 'BUS',
    "seats" SMALLINT NOT NULL,
    "driver_name" TEXT NOT NULL,
    "driver_phone" TEXT NOT NULL,
    "helper_name" TEXT,
    "helper_phone" TEXT,
    "note" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transport_vehicles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_routes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT,
    "vehicle_id" UUID,
    "note" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transport_routes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_stops" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "route_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "landmark" TEXT,
    "pickup_time" TEXT,
    "drop_time" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transport_stops_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_assignments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "route_id" UUID NOT NULL,
    "stop_id" UUID NOT NULL,
    "from_date" DATE NOT NULL,
    "started_by_id" UUID NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "to_date" DATE,
    "ended_at" TIMESTAMPTZ(3),
    "ended_by_id" UUID,
    "end_reason" "transport_assignment_end",
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transport_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "transport_vehicles_created_by_id_idx" ON "transport_vehicles"("created_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "transport_vehicles_tenant_id_id_key" ON "transport_vehicles"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "transport_vehicles_tenant_id_registration_key_key" ON "transport_vehicles"("tenant_id", "registration_key");

-- CreateIndex
CREATE INDEX "transport_routes_tenant_id_vehicle_id_idx" ON "transport_routes"("tenant_id", "vehicle_id");

-- CreateIndex
CREATE INDEX "transport_routes_created_by_id_idx" ON "transport_routes"("created_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "transport_routes_tenant_id_id_key" ON "transport_routes"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "transport_routes_active_name" ON "transport_routes"("tenant_id", "name") WHERE (is_active);

-- CreateIndex
CREATE INDEX "transport_stops_tenant_id_route_id_sort_order_idx" ON "transport_stops"("tenant_id", "route_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "transport_stops_tenant_id_id_key" ON "transport_stops"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "transport_stops_tenant_id_id_route_id_key" ON "transport_stops"("tenant_id", "id", "route_id");

-- CreateIndex
CREATE INDEX "transport_assignments_open_route_idx" ON "transport_assignments"("tenant_id", "route_id") WHERE (ended_at IS NULL);

-- CreateIndex
CREATE INDEX "transport_assignments_tenant_id_student_id_from_date_idx" ON "transport_assignments"("tenant_id", "student_id", "from_date");

-- CreateIndex
CREATE INDEX "transport_assignments_tenant_id_stop_id_route_id_idx" ON "transport_assignments"("tenant_id", "stop_id", "route_id");

-- CreateIndex
CREATE INDEX "transport_assignments_started_by_id_idx" ON "transport_assignments"("started_by_id");

-- CreateIndex
CREATE INDEX "transport_assignments_ended_by_id_idx" ON "transport_assignments"("ended_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "transport_assignments_tenant_id_id_key" ON "transport_assignments"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "transport_assignments_open_student" ON "transport_assignments"("tenant_id", "student_id") WHERE (ended_at IS NULL);

-- AddForeignKey
ALTER TABLE "transport_vehicles" ADD CONSTRAINT "transport_vehicles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "transport_vehicles" ADD CONSTRAINT "transport_vehicles_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "transport_routes" ADD CONSTRAINT "transport_routes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "transport_routes" ADD CONSTRAINT "transport_routes_tenant_id_vehicle_id_fkey" FOREIGN KEY ("tenant_id", "vehicle_id") REFERENCES "transport_vehicles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "transport_routes" ADD CONSTRAINT "transport_routes_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "transport_stops" ADD CONSTRAINT "transport_stops_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "transport_stops" ADD CONSTRAINT "transport_stops_tenant_id_route_id_fkey" FOREIGN KEY ("tenant_id", "route_id") REFERENCES "transport_routes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "transport_assignments" ADD CONSTRAINT "transport_assignments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "transport_assignments" ADD CONSTRAINT "transport_assignments_tenant_id_student_id_fkey" FOREIGN KEY ("tenant_id", "student_id") REFERENCES "students"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "transport_assignments" ADD CONSTRAINT "transport_assignments_tenant_id_route_id_fkey" FOREIGN KEY ("tenant_id", "route_id") REFERENCES "transport_routes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "transport_assignments" ADD CONSTRAINT "transport_assignments_tenant_id_stop_id_route_id_fkey" FOREIGN KEY ("tenant_id", "stop_id", "route_id") REFERENCES "transport_stops"("tenant_id", "id", "route_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "transport_assignments" ADD CONSTRAINT "transport_assignments_started_by_id_fkey" FOREIGN KEY ("started_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "transport_assignments" ADD CONSTRAINT "transport_assignments_ended_by_id_fkey" FOREIGN KEY ("ended_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───────────────────────────── Row-Level Security ─────────────────────────────
-- Forced RLS with the wrapped tenant_isolation policy, like every tenant table.
ALTER TABLE transport_vehicles ENABLE ROW LEVEL SECURITY;
ALTER TABLE transport_vehicles FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transport_vehicles
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE transport_routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE transport_routes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transport_routes
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE transport_stops ENABLE ROW LEVEL SECURITY;
ALTER TABLE transport_stops FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transport_stops
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE transport_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE transport_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transport_assignments
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- A vehicle is turned off, never deleted; its creator never changes (P2-5.3).
GRANT SELECT, INSERT ON transport_vehicles TO jantrik_app;
GRANT UPDATE (registration_no, registration_key, kind, seats, driver_name, driver_phone,
  helper_name, helper_phone, note, is_active, updated_at) ON transport_vehicles TO jantrik_app;

-- A route is turned off, never deleted (P2-5.4).
GRANT SELECT, INSERT ON transport_routes TO jantrik_app;
GRANT UPDATE (name, code, vehicle_id, note, is_active, updated_at) ON transport_routes
  TO jantrik_app;

-- A stop keeps its route (its assignments name both); it is turned off, never deleted (P2-5.4).
GRANT SELECT, INSERT ON transport_stops TO jantrik_app;
GRANT UPDATE (name, landmark, pickup_time, drop_time, sort_order, is_active, updated_at)
  ON transport_stops TO jantrik_app;

-- Assignments are history: who rode from which stop from when never changes; only the closing
-- columns are written later (P2-5.5).
GRANT SELECT, INSERT ON transport_assignments TO jantrik_app;
GRANT UPDATE (to_date, ended_at, ended_by_id, end_reason, updated_at) ON transport_assignments
  TO jantrik_app;

-- ───────────────────────────── CHECKs ─────────────────────────────
-- Names are one line of plain text; notes may break lines; no other control or direction-override
-- character, trimmed, something besides spaces (the API's zod schemas say the same). Phones are
-- Bangladeshi mobiles in E.164, as everywhere else.
ALTER TABLE transport_vehicles
  ADD CONSTRAINT transport_vehicles_registration_no
    CHECK (char_length(registration_no) BETWEEN 1 AND 40
      AND registration_no = btrim(registration_no) AND registration_no ~ '\S'
      AND registration_no !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'),
  -- The duplicate check's form: no lower-case ASCII, no spaces, dots or hyphens, ASCII digits.
  ADD CONSTRAINT transport_vehicles_registration_key
    CHECK (char_length(registration_key) BETWEEN 1 AND 40
      AND registration_key !~ '[a-z\s.০-৯-]'
      AND registration_key !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'),
  ADD CONSTRAINT transport_vehicles_seats CHECK (seats BETWEEN 1 AND 100),
  ADD CONSTRAINT transport_vehicles_driver_name
    CHECK (char_length(driver_name) BETWEEN 1 AND 100 AND driver_name = btrim(driver_name)
      AND driver_name ~ '\S'
      AND driver_name !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'),
  ADD CONSTRAINT transport_vehicles_driver_phone CHECK (driver_phone ~ '^\+8801[3-9][0-9]{8}$'),
  ADD CONSTRAINT transport_vehicles_helper_name
    CHECK (helper_name IS NULL OR (char_length(helper_name) BETWEEN 1 AND 100
      AND helper_name = btrim(helper_name) AND helper_name ~ '\S'
      AND helper_name !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')),
  ADD CONSTRAINT transport_vehicles_helper_phone
    CHECK (helper_phone IS NULL OR helper_phone ~ '^\+8801[3-9][0-9]{8}$'),
  ADD CONSTRAINT transport_vehicles_note
    CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 500
      AND note = btrim(note, E' \t\n') AND note ~ '\S'
      AND note !~ '[\u0001-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'));

ALTER TABLE transport_routes
  ADD CONSTRAINT transport_routes_name
    CHECK (char_length(name) BETWEEN 1 AND 100 AND name = btrim(name) AND name ~ '\S'
      AND name !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'),
  ADD CONSTRAINT transport_routes_code
    CHECK (code IS NULL OR (char_length(code) BETWEEN 1 AND 20 AND code = btrim(code)
      AND code ~ '\S' AND code !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')),
  ADD CONSTRAINT transport_routes_note
    CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 500
      AND note = btrim(note, E' \t\n') AND note ~ '\S'
      AND note !~ '[\u0001-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'));

-- Times are "HH:MM" on the institute's clock (as exam_subjects.start_time).
ALTER TABLE transport_stops
  ADD CONSTRAINT transport_stops_name
    CHECK (char_length(name) BETWEEN 1 AND 100 AND name = btrim(name) AND name ~ '\S'
      AND name !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'),
  ADD CONSTRAINT transport_stops_landmark
    CHECK (landmark IS NULL OR (char_length(landmark) BETWEEN 1 AND 200
      AND landmark = btrim(landmark) AND landmark ~ '\S'
      AND landmark !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')),
  ADD CONSTRAINT transport_stops_pickup_time
    CHECK (pickup_time IS NULL OR pickup_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  ADD CONSTRAINT transport_stops_drop_time
    CHECK (drop_time IS NULL OR drop_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  ADD CONSTRAINT transport_stops_sort_order CHECK (sort_order >= 0);

-- Closed with all of its columns or none of them; the last day is at least the day before the
-- first (a closing on its own first day removes a mistake) (P2-5.5).
ALTER TABLE transport_assignments
  ADD CONSTRAINT transport_assignments_closed
    CHECK ((to_date IS NULL) = (ended_at IS NULL)
      AND (ended_at IS NULL) = (ended_by_id IS NULL)
      AND (ended_at IS NULL) = (end_reason IS NULL)
      AND (to_date IS NULL OR to_date >= from_date - 1));
