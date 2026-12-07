-- Build program item 10a (docs/plans/staff-leave.md): staff leave. Two tenant tables,
-- staff_leave_types and staff_leave_applications (forced RLS, composite keys, no DELETE), and their
-- CHECKs and triggers. No policy, grant, column or function of an existing table changes.
-- CreateEnum
CREATE TYPE "staff_leave_status" AS ENUM ('PENDING', 'APPROVED', 'REFUSED', 'CANCELLED', 'WITHDRAWN');

-- CreateTable
CREATE TABLE "staff_leave_types" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name_bn" TEXT NOT NULL,
    "name_en" TEXT,
    "yearly_days" SMALLINT,
    "paid" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" SMALLINT NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_leave_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_leave_applications" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "leave_type_id" UUID NOT NULL,
    "from_date" DATE NOT NULL,
    "to_date" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "applied_by_id" UUID NOT NULL,
    "client_request_id" UUID NOT NULL,
    "status" "staff_leave_status" NOT NULL DEFAULT 'PENDING',
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,
    "cancel_requested_at" TIMESTAMPTZ(3),
    "cancel_request_reason" TEXT,
    "cancel_declined_at" TIMESTAMPTZ(3),
    "cancel_declined_by_id" UUID,
    "cancel_decline_note" TEXT,
    "closed_by_id" UUID,
    "closed_at" TIMESTAMPTZ(3),
    "close_reason" TEXT,
    "decision_seen_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_leave_applications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "staff_leave_types_tenant_id_id_key" ON "staff_leave_types"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_leave_types_tenant_id_name_bn_key" ON "staff_leave_types"("tenant_id", "name_bn");

-- CreateIndex
CREATE INDEX "staff_leave_applications_tenant_id_user_id_from_date_idx" ON "staff_leave_applications"("tenant_id", "user_id", "from_date");

-- CreateIndex
CREATE INDEX "staff_leave_applications_tenant_id_from_date_idx" ON "staff_leave_applications"("tenant_id", "from_date");

-- CreateIndex
CREATE INDEX "staff_leave_applications_tenant_id_status_idx" ON "staff_leave_applications"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "staff_leave_applications_tenant_id_id_key" ON "staff_leave_applications"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_leave_applications_tenant_id_client_request_id_key" ON "staff_leave_applications"("tenant_id", "client_request_id");

-- AddForeignKey
ALTER TABLE "staff_leave_types" ADD CONSTRAINT "staff_leave_types_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_leave_applications" ADD CONSTRAINT "staff_leave_applications_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_leave_applications" ADD CONSTRAINT "staff_leave_applications_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "staff_profiles"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_leave_applications" ADD CONSTRAINT "staff_leave_applications_tenant_id_leave_type_id_fkey" FOREIGN KEY ("tenant_id", "leave_type_id") REFERENCES "staff_leave_types"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_leave_applications" ADD CONSTRAINT "staff_leave_applications_applied_by_id_fkey" FOREIGN KEY ("applied_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_leave_applications" ADD CONSTRAINT "staff_leave_applications_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_leave_applications" ADD CONSTRAINT "staff_leave_applications_cancel_declined_by_id_fkey" FOREIGN KEY ("cancel_declined_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_leave_applications" ADD CONSTRAINT "staff_leave_applications_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ───── Hand-written (build program item 10a, docs/plans/staff-leave.md) ─────
-- Staff leave: types with a yearly allowance (retired, never deleted, SL-4) and applications whose
-- person, type, dates and reason never change; the status moves only along its paths and each
-- step is written once; nobody decides their own (SL-9); two approved leaves of one person never
-- overlap (SL-7). Every CHECK tests nullable columns with IS [NOT] NULL first (a NULL CHECK
-- passes). No policy, grant, column or function of an existing table changes: the composite key
-- to staff_profiles (tenant_id, user_id) is this table's own.

-- ───────────────────────────── RLS ─────────────────────────────
ALTER TABLE staff_leave_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_leave_types FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staff_leave_types
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

ALTER TABLE staff_leave_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_leave_applications FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staff_leave_applications
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── Grants ─────────────────────────────
-- No DELETE on either: a type is retired, an application cancelled, refused or withdrawn, and
-- both stay as the record. An application's person, type, dates, reason, who entered it and its
-- request id are never updated.
GRANT SELECT, INSERT ON staff_leave_types TO jantrik_app;
GRANT UPDATE (name_bn, name_en, yearly_days, paid, sort_order, is_active, updated_at)
  ON staff_leave_types TO jantrik_app;
GRANT SELECT, INSERT ON staff_leave_applications TO jantrik_app;
GRANT UPDATE (status, decided_by_id, decided_at, decision_note, cancel_requested_at,
  cancel_request_reason, cancel_declined_at, cancel_declined_by_id, cancel_decline_note,
  closed_by_id, closed_at, close_reason, decision_seen_at, updated_at)
  ON staff_leave_applications TO jantrik_app;

-- ───────────────────────────── CHECKs ─────────────────────────────
-- Text: n–m characters after trimming and no control, bidi-control, separator or byte-order
-- character (the donations' rule; the API refuses every format character first).
ALTER TABLE staff_leave_types
  ADD CONSTRAINT staff_leave_types_name_bn CHECK (
    char_length(btrim(name_bn)) BETWEEN 1 AND 40 AND name_bn !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]'),
  ADD CONSTRAINT staff_leave_types_name_en CHECK (
    name_en IS NULL OR (char_length(btrim(name_en)) BETWEEN 1 AND 40
    AND name_en !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]')),
  ADD CONSTRAINT staff_leave_types_yearly_days CHECK (
    yearly_days IS NULL OR yearly_days BETWEEN 0 AND 366),
  ADD CONSTRAINT staff_leave_types_sort_order CHECK (sort_order BETWEEN 0 AND 999);

ALTER TABLE staff_leave_applications
  -- Whole days, in order, at most 366 of them (SL-6).
  ADD CONSTRAINT staff_leave_applications_dates CHECK (
    from_date >= DATE '2000-01-01' AND from_date <= to_date AND to_date - from_date <= 365),
  ADD CONSTRAINT staff_leave_applications_reason CHECK (
    char_length(btrim(reason)) BETWEEN 3 AND 500 AND reason !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]'),
  ADD CONSTRAINT staff_leave_applications_decision_note CHECK (
    decision_note IS NULL OR (char_length(btrim(decision_note)) BETWEEN 1 AND 500
    AND decision_note !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]')),
  ADD CONSTRAINT staff_leave_applications_cancel_request_reason CHECK (
    cancel_request_reason IS NULL OR (char_length(btrim(cancel_request_reason)) BETWEEN 1 AND 500
    AND cancel_request_reason !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]')),
  ADD CONSTRAINT staff_leave_applications_cancel_decline_note CHECK (
    cancel_decline_note IS NULL OR (char_length(btrim(cancel_decline_note)) BETWEEN 3 AND 500
    AND cancel_decline_note !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]')),
  ADD CONSTRAINT staff_leave_applications_close_reason CHECK (
    close_reason IS NULL OR (char_length(btrim(close_reason)) BETWEEN 3 AND 500
    AND close_reason !~ '[\u0001-\u001F\u007F-\u009F؜‎‏‪-‮  ⁦-⁩﻿]')),
  -- A decision names who and when together, and a note only with them; the same for the end.
  ADD CONSTRAINT staff_leave_applications_decision CHECK (
    (decided_by_id IS NULL) = (decided_at IS NULL)
    AND (decision_note IS NULL OR decided_at IS NOT NULL)),
  ADD CONSTRAINT staff_leave_applications_closed CHECK (
    (closed_by_id IS NULL) = (closed_at IS NULL)
    AND (close_reason IS NULL OR closed_at IS NOT NULL)),
  -- A cancel request only once decided (approved); its decline after it, who, when and the note
  -- together (SL-11).
  ADD CONSTRAINT staff_leave_applications_cancel_request CHECK (
    (cancel_requested_at IS NULL OR decided_at IS NOT NULL)
    AND (cancel_request_reason IS NULL OR cancel_requested_at IS NOT NULL)
    AND (cancel_declined_at IS NULL) = (cancel_declined_by_id IS NULL)
    AND (cancel_declined_at IS NULL) = (cancel_decline_note IS NULL)
    AND (cancel_declined_at IS NULL OR cancel_requested_at IS NOT NULL)),
  -- Each status's columns.
  ADD CONSTRAINT staff_leave_applications_status CHECK (
    CASE status
      WHEN 'PENDING' THEN decided_at IS NULL AND closed_at IS NULL AND cancel_requested_at IS NULL
      WHEN 'APPROVED' THEN decided_at IS NOT NULL AND closed_at IS NULL
      WHEN 'REFUSED' THEN decided_at IS NOT NULL AND decision_note IS NOT NULL
        AND closed_at IS NULL AND cancel_requested_at IS NULL
      WHEN 'CANCELLED' THEN closed_at IS NOT NULL
      WHEN 'WITHDRAWN' THEN decided_at IS NOT NULL AND closed_at IS NOT NULL
        AND close_reason IS NOT NULL
    END),
  -- Nobody decides their own (SL-9): not the approval or refusal, not the answer to a cancel
  -- request, and not an end after a decision (a withdrawal, or a cancel request accepted). Only a
  -- pending application is ended by its applicant (or whoever entered it).
  ADD CONSTRAINT staff_leave_applications_not_own CHECK (
    (decided_by_id IS NULL OR decided_by_id <> user_id)
    AND (cancel_declined_by_id IS NULL OR cancel_declined_by_id <> user_id)
    AND (closed_by_id IS NULL OR decided_at IS NULL OR closed_by_id <> user_id));

-- ───────────────────────────── Triggers ─────────────────────────────
-- Plain (invoker) plpgsql with a pinned search_path: RLS applies inside them. No context call, so
-- no per-row signature check. Another institute's rows are invisible here.

-- An application is created pending, with nothing decided, asked, answered, ended or seen.
CREATE FUNCTION staff_leave_applications_insert_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM 'PENDING'
     OR num_nonnulls(NEW.decided_by_id, NEW.decided_at, NEW.decision_note,
                     NEW.cancel_requested_at, NEW.cancel_request_reason, NEW.cancel_declined_at,
                     NEW.cancel_declined_by_id, NEW.cancel_decline_note, NEW.closed_by_id,
                     NEW.closed_at, NEW.close_reason, NEW.decision_seen_at) > 0 THEN
    RAISE EXCEPTION 'STAFF_LEAVE_CREATED_PENDING: an application is created pending'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION staff_leave_applications_insert_guard() FROM PUBLIC;
CREATE TRIGGER staff_leave_applications_insert_guard
  BEFORE INSERT ON staff_leave_applications
  FOR EACH ROW EXECUTE FUNCTION staff_leave_applications_insert_guard();

-- For every role: what was applied for never changes; the status moves only PENDING → APPROVED,
-- REFUSED or CANCELLED and APPROVED → WITHDRAWN or CANCELLED; a decision and an end are written
-- once; a refused, cancelled or withdrawn application changes no more (but when its applicant
-- last opened it). On approval, under the person's advisory lock (the API takes the same one
-- first), no other approved leave of theirs may overlap (SL-7; MB-4: no btree_gist). The lock
-- makes a second approval wait for the first to commit; its check then sees it.
CREATE FUNCTION staff_leave_applications_update_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF (NEW.id, NEW.tenant_id, NEW.user_id, NEW.leave_type_id, NEW.from_date, NEW.to_date,
      NEW.reason, NEW.applied_by_id, NEW.client_request_id, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.user_id, OLD.leave_type_id, OLD.from_date, OLD.to_date,
      OLD.reason, OLD.applied_by_id, OLD.client_request_id, OLD.created_at) THEN
    RAISE EXCEPTION 'STAFF_LEAVE_FIXED: what was applied for never changes'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('REFUSED', 'CANCELLED', 'WITHDRAWN')
     AND (to_jsonb(NEW) - ARRAY['decision_seen_at', 'updated_at'])
         IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['decision_seen_at', 'updated_at']) THEN
    RAISE EXCEPTION 'STAFF_LEAVE_FINAL: a refused, cancelled or withdrawn application is final'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'PENDING' AND NEW.status IN ('APPROVED', 'REFUSED', 'CANCELLED'))
       OR (OLD.status = 'APPROVED' AND NEW.status IN ('WITHDRAWN', 'CANCELLED'))) THEN
    RAISE EXCEPTION 'STAFF_LEAVE_STATUS: this status cannot follow that one'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.decided_at IS NOT NULL
     AND (NEW.decided_by_id, NEW.decided_at, NEW.decision_note)
         IS DISTINCT FROM (OLD.decided_by_id, OLD.decided_at, OLD.decision_note) THEN
    RAISE EXCEPTION 'STAFF_LEAVE_DECIDED_ONCE: a decision is written once'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'APPROVED' AND OLD.status = 'PENDING' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(
      'staff-leave:' || NEW.tenant_id::text || ':' || NEW.user_id::text, 0));
    IF EXISTS (SELECT 1 FROM public.staff_leave_applications a
               WHERE a.tenant_id = NEW.tenant_id AND a.user_id = NEW.user_id AND a.id <> NEW.id
                 AND a.status = 'APPROVED'
                 AND a.from_date <= NEW.to_date AND a.to_date >= NEW.from_date) THEN
      RAISE EXCEPTION 'STAFF_LEAVE_OVERLAP: another approved leave of this person overlaps'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION staff_leave_applications_update_guard() FROM PUBLIC;
CREATE TRIGGER staff_leave_applications_update_guard
  BEFORE UPDATE ON staff_leave_applications
  FOR EACH ROW EXECUTE FUNCTION staff_leave_applications_update_guard();
