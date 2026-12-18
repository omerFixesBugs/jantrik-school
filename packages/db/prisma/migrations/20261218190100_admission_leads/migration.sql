-- Phase 2 item 3, the admission CRM (docs/plans/phase2.md → P2-3, docs/admission.md → Leads):
-- enquiries before an application, their sources and their append-only timeline. Three new tenant
-- tables; no policy, grant, column or function of an existing table changes (the link to an
-- application is the lead's own column).

-- CreateEnum
CREATE TYPE "admission_lead_stage" AS ENUM ('NEW', 'CONTACTED', 'VISITED', 'APPLIED', 'LOST');

-- CreateEnum
CREATE TYPE "admission_lead_activity_kind" AS ENUM ('CALL', 'VISIT', 'MESSAGE', 'OTHER', 'CHANGE', 'CONVERTED');

-- CreateTable
CREATE TABLE "admission_lead_sources" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name_bn" TEXT NOT NULL,
    "name_en" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admission_lead_sources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admission_leads" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "child_name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "guardian_name" TEXT,
    "phone" TEXT NOT NULL,
    "class_level_id" UUID NOT NULL,
    "cycle_id" UUID,
    "source_id" UUID NOT NULL,
    "stage" "admission_lead_stage" NOT NULL DEFAULT 'NEW',
    "lost_reason" TEXT,
    "next_follow_up_on" DATE,
    "counselor_user_id" UUID,
    "note" TEXT,
    "application_id" UUID,
    "applied_at" TIMESTAMPTZ(3),
    "last_contact_at" TIMESTAMPTZ(3),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admission_leads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admission_lead_activities" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "kind" "admission_lead_activity_kind" NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL,
    "by_user_id" UUID NOT NULL,
    "note" TEXT,
    "stage_before" "admission_lead_stage" NOT NULL,
    "stage_after" "admission_lead_stage" NOT NULL,
    "next_follow_up_on" DATE,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admission_lead_activities_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "admission_lead_sources_tenant_id_id_key" ON "admission_lead_sources"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "admission_lead_sources_tenant_id_name_bn_key" ON "admission_lead_sources"("tenant_id", "name_bn");

-- CreateIndex
CREATE INDEX "admission_leads_tenant_id_stage_next_follow_up_on_idx" ON "admission_leads"("tenant_id", "stage", "next_follow_up_on");

-- CreateIndex
CREATE INDEX "admission_leads_tenant_id_counselor_user_id_next_follow_up__idx" ON "admission_leads"("tenant_id", "counselor_user_id", "next_follow_up_on");

-- CreateIndex
CREATE INDEX "admission_leads_tenant_id_phone_idx" ON "admission_leads"("tenant_id", "phone");

-- CreateIndex
CREATE INDEX "admission_leads_tenant_id_source_id_created_at_idx" ON "admission_leads"("tenant_id", "source_id", "created_at");

-- CreateIndex
CREATE INDEX "admission_leads_tenant_id_created_at_idx" ON "admission_leads"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "admission_leads_created_by_id_idx" ON "admission_leads"("created_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "admission_leads_tenant_id_id_key" ON "admission_leads"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "admission_leads_tenant_id_application_id_key" ON "admission_leads"("tenant_id", "application_id");

-- CreateIndex
CREATE UNIQUE INDEX "admission_leads_live_key" ON "admission_leads"("tenant_id", "phone", "name_key") WHERE (stage <> 'APPLIED' AND stage <> 'LOST');

-- CreateIndex
CREATE INDEX "admission_lead_activities_tenant_id_lead_id_at_idx" ON "admission_lead_activities"("tenant_id", "lead_id", "at");

-- CreateIndex
CREATE INDEX "admission_lead_activities_by_user_id_idx" ON "admission_lead_activities"("by_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "admission_lead_activities_tenant_id_id_key" ON "admission_lead_activities"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "admission_lead_sources" ADD CONSTRAINT "admission_lead_sources_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "admission_leads" ADD CONSTRAINT "admission_leads_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "admission_leads" ADD CONSTRAINT "admission_leads_tenant_id_class_level_id_fkey" FOREIGN KEY ("tenant_id", "class_level_id") REFERENCES "class_levels"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "admission_leads" ADD CONSTRAINT "admission_leads_tenant_id_cycle_id_fkey" FOREIGN KEY ("tenant_id", "cycle_id") REFERENCES "admission_cycles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "admission_leads" ADD CONSTRAINT "admission_leads_tenant_id_source_id_fkey" FOREIGN KEY ("tenant_id", "source_id") REFERENCES "admission_lead_sources"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "admission_leads" ADD CONSTRAINT "admission_leads_tenant_id_counselor_user_id_fkey" FOREIGN KEY ("tenant_id", "counselor_user_id") REFERENCES "staff_profiles"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "admission_leads" ADD CONSTRAINT "admission_leads_tenant_id_application_id_fkey" FOREIGN KEY ("tenant_id", "application_id") REFERENCES "admission_applications"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "admission_leads" ADD CONSTRAINT "admission_leads_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "admission_lead_activities" ADD CONSTRAINT "admission_lead_activities_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "admission_lead_activities" ADD CONSTRAINT "admission_lead_activities_tenant_id_lead_id_fkey" FOREIGN KEY ("tenant_id", "lead_id") REFERENCES "admission_leads"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "admission_lead_activities" ADD CONSTRAINT "admission_lead_activities_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───────────────────────────── Row-Level Security ─────────────────────────────
-- Forced RLS with the wrapped tenant_isolation policy, like every tenant table.
ALTER TABLE admission_lead_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE admission_lead_sources FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON admission_lead_sources
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE admission_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE admission_leads FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON admission_leads
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE admission_lead_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE admission_lead_activities FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON admission_lead_activities
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- A source is turned off, never deleted: its leads keep it (P2-3.2).
GRANT SELECT, INSERT ON admission_lead_sources TO jantrik_app;
GRANT UPDATE (name_bn, name_en, sort_order, is_active, updated_at) ON admission_lead_sources TO jantrik_app;

-- A lead is never deleted (LOST instead, P2-3.11); its creator and creation time never change.
GRANT SELECT, INSERT ON admission_leads TO jantrik_app;
GRANT UPDATE (child_name, name_key, guardian_name, phone, class_level_id, cycle_id, source_id,
  stage, lost_reason, next_follow_up_on, counselor_user_id, note, application_id, applied_at,
  last_contact_at, updated_at) ON admission_leads TO jantrik_app;

-- The timeline is append-only (P2-3.4).
GRANT SELECT, INSERT ON admission_lead_activities TO jantrik_app;

-- ───────────────────────────── CHECKs ─────────────────────────────
-- Names are one line of plain text; notes may break lines; no other control or direction-override
-- character, trimmed, something besides spaces (the API's zod schemas say the same).
ALTER TABLE admission_lead_sources
  ADD CONSTRAINT admission_lead_sources_name_bn
    CHECK (char_length(name_bn) BETWEEN 1 AND 60 AND name_bn = btrim(name_bn) AND name_bn ~ '\S'
      AND name_bn !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'),
  ADD CONSTRAINT admission_lead_sources_name_en
    CHECK (name_en IS NULL OR (char_length(name_en) BETWEEN 1 AND 60 AND name_en = btrim(name_en)
      AND name_en ~ '\S' AND name_en !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')),
  ADD CONSTRAINT admission_lead_sources_sort_order CHECK (sort_order >= 0);

ALTER TABLE admission_leads
  ADD CONSTRAINT admission_leads_child_name
    CHECK (char_length(child_name) BETWEEN 1 AND 120 AND child_name = btrim(child_name)
      AND child_name ~ '\S'
      AND child_name !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'),
  ADD CONSTRAINT admission_leads_name_key CHECK (char_length(name_key) BETWEEN 1 AND 120),
  ADD CONSTRAINT admission_leads_guardian_name
    CHECK (guardian_name IS NULL OR (char_length(guardian_name) BETWEEN 1 AND 120
      AND guardian_name = btrim(guardian_name) AND guardian_name ~ '\S'
      AND guardian_name !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')),
  ADD CONSTRAINT admission_leads_phone_bd_format CHECK (phone ~ '^\+8801[3-9][0-9]{8}$'),
  ADD CONSTRAINT admission_leads_note
    CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 2000
      AND note = btrim(note, E' \t\n') AND note ~ '\S'
      AND note !~ '[\u0001-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')),
  ADD CONSTRAINT admission_leads_lost_reason
    CHECK (lost_reason IS NULL OR (char_length(lost_reason) BETWEEN 1 AND 500
      AND lost_reason = btrim(lost_reason, E' \t\n') AND lost_reason ~ '\S'
      AND lost_reason !~ '[\u0001-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')),
  -- APPLIED exactly with its application and the time it was made (P2-3.7); a reason exactly when
  -- LOST (P2-3.3); no follow-up once a lead is closed (P2-3.5).
  ADD CONSTRAINT admission_leads_applied
    CHECK ((stage = 'APPLIED') = (application_id IS NOT NULL)
      AND (application_id IS NULL) = (applied_at IS NULL)),
  ADD CONSTRAINT admission_leads_lost CHECK ((stage = 'LOST') = (lost_reason IS NOT NULL)),
  ADD CONSTRAINT admission_leads_follow_up
    CHECK (next_follow_up_on IS NULL OR stage NOT IN ('APPLIED', 'LOST'));

ALTER TABLE admission_lead_activities
  ADD CONSTRAINT admission_lead_activities_note
    CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 1000
      AND note = btrim(note, E' \t\n') AND note ~ '\S'
      AND note !~ '[\u0001-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')),
  -- A contact says what came of it; only the conversion makes a lead APPLIED, and nothing follows
  -- it (an APPLIED lead is closed).
  ADD CONSTRAINT admission_lead_activities_contact_note
    CHECK (kind NOT IN ('CALL', 'VISIT', 'MESSAGE', 'OTHER') OR note IS NOT NULL),
  ADD CONSTRAINT admission_lead_activities_converted
    CHECK ((kind = 'CONVERTED') = (stage_after = 'APPLIED') AND stage_before <> 'APPLIED'),
  ADD CONSTRAINT admission_lead_activities_follow_up
    CHECK (next_follow_up_on IS NULL OR stage_after NOT IN ('APPLIED', 'LOST'));
