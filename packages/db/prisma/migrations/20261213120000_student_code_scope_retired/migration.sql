-- DropIndex
DROP INDEX "student_code_counters_tenant_id_year_key";

-- AlterTable
ALTER TABLE "student_code_counters" ADD COLUMN     "scope" TEXT NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE "retired_student_codes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "student_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "retired_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "retired_student_codes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "retired_student_codes_tenant_id_student_id_idx" ON "retired_student_codes"("tenant_id", "student_id");

-- CreateIndex
CREATE UNIQUE INDEX "retired_student_codes_tenant_id_id_key" ON "retired_student_codes"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "retired_student_codes_tenant_id_code_key" ON "retired_student_codes"("tenant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "student_code_counters_tenant_id_year_scope_key" ON "student_code_counters"("tenant_id", "year", "scope");

-- AddForeignKey
ALTER TABLE "retired_student_codes" ADD CONSTRAINT "retired_student_codes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retired_student_codes" ADD CONSTRAINT "retired_student_codes_tenant_id_student_id_fkey" FOREIGN KEY ("tenant_id", "student_id") REFERENCES "students"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "retired_student_codes" ADD CONSTRAINT "retired_student_codes_retired_by_id_fkey" FOREIGN KEY ("retired_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- SID-1: the class token ('' when the pattern has no {CLASS}).
ALTER TABLE student_code_counters
  ADD CONSTRAINT student_code_counters_scope_shape CHECK (scope ~ '^[A-Z0-9]{0,8}$');

-- SID-2: a code given up, with why.
ALTER TABLE retired_student_codes
  ADD CONSTRAINT retired_student_codes_code_present
  CHECK (btrim(code) <> '' AND char_length(code) <= 64);
ALTER TABLE retired_student_codes
  ADD CONSTRAINT retired_student_codes_reason_present
  CHECK (char_length(btrim(reason)) BETWEEN 3 AND 300);

-- Row-level security, as every tenant table.
ALTER TABLE retired_student_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE retired_student_codes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON retired_student_codes
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
-- Written once, never changed or removed.
GRANT SELECT, INSERT ON retired_student_codes TO jantrik_app;
