-- Workload item 9: the exam invigilation roster (docs/plans/workload-items.md, IV-1 to IV-3).

-- CreateEnum
CREATE TYPE "invigilation_role" AS ENUM ('CHIEF', 'ASSISTANT');

-- CreateTable
CREATE TABLE "exam_invigilations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "exam_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "start_time" TEXT NOT NULL,
    "room_id" UUID NOT NULL,
    "teacher_id" UUID NOT NULL,
    "role" "invigilation_role" NOT NULL,
    "by_hand" BOOLEAN NOT NULL DEFAULT false,
    "assigned_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "exam_invigilations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "exam_invigilations_tenant_id_teacher_id_date_idx" ON "exam_invigilations"("tenant_id", "teacher_id", "date");

-- CreateIndex
CREATE INDEX "exam_invigilations_tenant_id_room_id_idx" ON "exam_invigilations"("tenant_id", "room_id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_invigilations_tenant_id_id_key" ON "exam_invigilations"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_invigilations_tenant_id_exam_id_date_start_time_teache_key" ON "exam_invigilations"("tenant_id", "exam_id", "date", "start_time", "teacher_id");

-- CreateIndex
CREATE UNIQUE INDEX "exam_invigilations_one_chief" ON "exam_invigilations"("tenant_id", "exam_id", "date", "start_time", "room_id") WHERE (role = 'CHIEF'::invigilation_role);

-- AddForeignKey
ALTER TABLE "exam_invigilations" ADD CONSTRAINT "exam_invigilations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "exam_invigilations" ADD CONSTRAINT "exam_invigilations_tenant_id_exam_id_fkey" FOREIGN KEY ("tenant_id", "exam_id") REFERENCES "exams"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "exam_invigilations" ADD CONSTRAINT "exam_invigilations_tenant_id_room_id_fkey" FOREIGN KEY ("tenant_id", "room_id") REFERENCES "exam_rooms"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "exam_invigilations" ADD CONSTRAINT "exam_invigilations_teacher_id_fkey" FOREIGN KEY ("teacher_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "exam_invigilations" ADD CONSTRAINT "exam_invigilations_assigned_by_id_fkey" FOREIGN KEY ("assigned_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE RESTRICT;


-- A sitting's start time as exam_subjects keeps it ("HH:MM").
ALTER TABLE exam_invigilations
  ADD CONSTRAINT exam_invigilations_start_time
    CHECK (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

ALTER TABLE exam_invigilations ENABLE ROW LEVEL SECURITY;
ALTER TABLE exam_invigilations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON exam_invigilations
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- The office generates (replacing the generated duties), changes the teacher or the role, and
-- removes. The exam, the sitting and the room of a duty never change.
GRANT SELECT, INSERT, DELETE ON exam_invigilations TO jantrik_app;
GRANT UPDATE (teacher_id, role, by_hand, assigned_by_id, updated_at)
  ON exam_invigilations TO jantrik_app;
