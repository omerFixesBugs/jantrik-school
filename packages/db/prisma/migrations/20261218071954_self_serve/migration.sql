-- Phase 2 item 1, self-serve UX (docs/plans/phase2.md → P2-1): whether an owner hid the setup
-- checklist, and owners' requests for a trial of a module the institute does not have. Two new
-- tenant tables; no policy, grant, column or function of an existing table changes.

-- CreateEnum
CREATE TYPE "module_trial_request_status" AS ENUM ('OPEN', 'CLOSED');

-- CreateTable
CREATE TABLE "setup_checklist_states" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "hidden_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "setup_checklist_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "module_trial_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "module_key" "module_key" NOT NULL,
    "status" "module_trial_request_status" NOT NULL DEFAULT 'OPEN',
    "module_off_since" TIMESTAMPTZ(3) NOT NULL,
    "requested_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "module_trial_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "setup_checklist_states_tenant_id_key" ON "setup_checklist_states"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "setup_checklist_states_tenant_id_id_key" ON "setup_checklist_states"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "module_trial_requests_requested_by_id_idx" ON "module_trial_requests"("requested_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "module_trial_requests_tenant_id_id_key" ON "module_trial_requests"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "module_trial_requests_one_open" ON "module_trial_requests"("tenant_id", "module_key", "module_off_since") WHERE (status = 'OPEN');

-- AddForeignKey
ALTER TABLE "setup_checklist_states" ADD CONSTRAINT "setup_checklist_states_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "module_trial_requests" ADD CONSTRAINT "module_trial_requests_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "module_trial_requests" ADD CONSTRAINT "module_trial_requests_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Forced RLS with the wrapped tenant_isolation policy, like every tenant table.
ALTER TABLE setup_checklist_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE setup_checklist_states FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON setup_checklist_states
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE module_trial_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE module_trial_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON module_trial_requests
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- The checklist's row is made once and then only hidden or shown again: no DELETE, and UPDATE of
-- hidden_at only.
GRANT SELECT, INSERT ON setup_checklist_states TO jantrik_app;
GRANT UPDATE (hidden_at, updated_at) ON setup_checklist_states TO jantrik_app;

-- A request is written once by the institute and never changed or withdrawn by it: closing one is
-- the platform's (its inbox, queue item 7b, brings its own grant and policy).
GRANT SELECT, INSERT ON module_trial_requests TO jantrik_app;

-- One open request per module and off-period (module_off_since, P2-1.7): a request from before the
-- module was switched on and off again no longer blocks a new one. CORE is always on, so it is
-- never requested.
ALTER TABLE module_trial_requests
  ADD CONSTRAINT module_trial_requests_module CHECK (module_key <> 'CORE');
