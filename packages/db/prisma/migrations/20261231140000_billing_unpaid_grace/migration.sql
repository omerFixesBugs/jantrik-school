-- The unpaid grace and the invoice SMS (self-serve step 5c, docs/plans/self-serve-saas.md →
-- "Part 4 as built: the unpaid grace and the invoice SMS (5c)", SS-5c.1 to SS-5c.12; Tier C). The
-- owner's SS-16: "Grace after the due date: 15 days with reminders, then read-only (a bKash claim
-- waiting adds 3 days)." SS-9: read-only after a lapse is automatic, by the system actor; never
-- deleted automatically; paying lifts it at once. SS-10: a paying customer's export window is 60
-- days. Every rule is for self-serve institutes only (SS-15). The SMS purpose INVOICE_REMINDER is
-- 20261231135900_invoice_reminder_sms_purpose, applied first.
--   * billing_invoice_grace(invoice) (SS-5c.1, SS-5c.2; the review of #220, round 1, S2): new. An
--     invoice's grace, counted in this one place: its effective issue day (the later of its issue
--     date and the day it was written, in the institute's time zone), its effective due day (the
--     later of its due date and the day written + its days to pay), its lapse day (that due day +
--     15, or + 18 with a PENDING claim on it made before that day: the claim's own day) and whether
--     a claim moved it. An invoker, read-only (STABLE), pinned; EXECUTE for jantrik_platform (the
--     helpers below, and platform_invoice_grace_due) and jantrik_app (the owner's /billing and
--     billing notice, under its row-level security: its own institute's invoices and claims only).
--   * billing_unpaid_lapse_day(invoice) (SS-5c.1): new. Its lapse day, as billing_invoice_grace
--     counts it, for the lapse and the lift. The same kind of function; EXECUTE for
--     jantrik_platform only.
--   * platform_invoice_grace_due(invoices) (the review of #220, round 2, N-b): new. For the
--     platform's invoice pages, the due day an owner's grace counts from, of the invoices asked
--     whose day is not their printed one (a self-serve institute's back-dated invoice). A definer
--     owned by
--     jantrik_platform, read-only (STABLE), pinned, EXECUTE for jantrik_platform_app only; an
--     admin's session needed (app_current_platform_admin_id), as for every platform read.
--   * billing_unpaid_lapse(at, institute) (SS-5c.1 to SS-5c.5): new. The lapse at a moment, for
--     every institute (NULL) or one. An invoker, pinned, EXECUTE for jantrik_platform only; its
--     only caller is platform_system_unpaid_lapse() (schema-safety.test.ts). The moment and the
--     institute are for the tests (unpaid-grace.test.ts), as billing_record_student_days(at).
--   * platform_system_unpaid_lapse() (SS-5c.1): new. No parameters and no session: the lapse now,
--     for every institute. A definer owned by jantrik_platform, EXECUTE for jantrik_platform_app
--     only, granted before OWNER TO, pinned; READ COMMITTED only; in SYSTEM_PLATFORM.
--   * billing_lift(institute) (SS-5c.6): made again in place (the signature, owner and grant are
--     kept): + the UNPAID exit (lifted once no ISSUED invoice is past its lapse day, whatever
--     closed it: no rule compares two transactions' times; the review of #220, round 1, M1), its
--     billing start kept while a voided month has no live invoice over it (round 2, M-A), and
--     the kind and cause in its audit rows; the TRIAL_LAPSED path as 20261231120000's.
--     platform_system_lift() (SS-5c.6): made again by its owner, + the UNPAID candidates. Diff
--     each against 20261231120000's:
--       diff <(sed -n '/^CREATE FUNCTION billing_lift(/,/^END \$\$;/p' \
--                20261231120000_billing_bkash_claims/migration.sql) \
--            <(sed -n '/^CREATE OR REPLACE FUNCTION billing_lift(/,/^END \$\$;/p' \
--                20261231140000_billing_unpaid_grace/migration.sql)
--     (and the same for platform_system_lift).
--   * generate_invoices (SS-5c.7): made again in place, word for word 20261231130000's but the
--     skip `unpaid` (an open UNPAID exit), in the quick look and in the locked read:
--       diff <(sed -n '/^CREATE OR REPLACE FUNCTION generate_invoices(/,/^END \$\$;/p' \
--                20261231130000_billing_yearly_topup/migration.sql) \
--            <(sed -n '/^CREATE OR REPLACE FUNCTION generate_invoices(/,/^END \$\$;/p' \
--                20261231140000_billing_unpaid_grace/migration.sql)
--   * billing_year_top_ups(institute) (SS-5c.7; the owner, 31 Dec 2026: "A month spent wholly
--     read-only gets no extra-student top-up."): made again in place (the signature, owner, grant
--     and settings kept), word for word 20261231130000's but one lateral: a month read-only on
--     every day of it (an exit of any kind) has its line at ৳0, so its callers (generate_invoices,
--     billing_top_up_invoice) decide it with none due:
--       diff <(sed -n '/^CREATE FUNCTION billing_year_top_ups(/,/^\$\$;/p' \
--                20261231130000_billing_yearly_topup/migration.sql) \
--            <(sed -n '/^CREATE OR REPLACE FUNCTION billing_year_top_ups(/,/^\$\$;/p' \
--                20261231140000_billing_unpaid_grace/migration.sql)
--   * billing_apply_subscription(…) (SS-5c.6; the owner, 31 Dec 2026: "fix the plan chosen at the
--     09:00 lapse instant"): made again in place by its owner (the signature, owner, grant,
--     definer and settings kept), word for word 20261229120100's but one check: BILLING_CHANGED
--     when the open TRIAL_LAPSED exit was written after the choice's transaction began:
--       diff <(sed -n '/^CREATE FUNCTION billing_apply_subscription(/,/^END \$\$;/p' \
--                20261229120100_billing_subscribe/migration.sql) \
--            <(sed -n '/^CREATE OR REPLACE FUNCTION billing_apply_subscription(/,/^END \$\$;/p' \
--                20261231140000_billing_unpaid_grace/migration.sql)
--   * platform_invoice_reminders (SS-5c.9): new. One claim row per invoice and kind (ISSUE, DUE,
--     OVERDUE), written before the SMS go, so a second run, a retry or a second instance sends
--     nothing. A platform table, Jantrik's own record (institute_id, like platform_trial_reminders;
--     no RLS; grants only: jantrik_platform SELECT and INSERT; nobody updates or deletes a row). No
--     foreign key: its check would lock the invoice's and the institute's rows while the claims are
--     made. Exit class JANTRIK.
--   * billing_invoice_reminders(at, institute) and platform_system_invoice_reminders() (SS-5c.9):
--     new, as the lapse's pair: the helper claims the day's SMS at a moment, for every institute
--     or one; the system function at now(), for all.
--   * platform_list_institutes (SS-5c.11): made again in place by its owner (the signature, its
--     default, the grant and the owner kept): + the UNPAID filter, and PAST_DELETE for an UNPAID
--     exit too; otherwise word for word 20261228222100's:
--       diff <(sed -n '/^CREATE FUNCTION platform_list_institutes(/,/^\$\$;/p' \
--                20261228222100_platform_system_lapse/migration.sql) \
--            <(sed -n '/^CREATE OR REPLACE FUNCTION platform_list_institutes(/,/^\$\$;/p' \
--                20261231140000_billing_unpaid_grace/migration.sql)
-- Deploy (SS-5c.12): every changed function keeps its signature, so `migrate` needs no API stop;
-- the previous release runs none of the new functions.

-- ─────────────────────────── The SMS claims (SS-5c.9) ───────────────────────────
-- CreateEnum
CREATE TYPE "invoice_reminder_kind" AS ENUM ('ISSUE', 'DUE', 'OVERDUE');

-- CreateTable
CREATE TABLE "platform_invoice_reminders" (
    "id" UUID NOT NULL,
    "institute_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "kind" "invoice_reminder_kind" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_invoice_reminders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "platform_invoice_reminders_once" ON "platform_invoice_reminders"("invoice_id", "kind");

REVOKE ALL ON "platform_invoice_reminders" FROM PUBLIC;
GRANT SELECT, INSERT ON "platform_invoice_reminders" TO jantrik_platform;

-- ─────────────────────────── The grace (SS-5c.1, SS-5c.2) ───────────────────────────
-- An invoice's grace, whatever its state (the callers read only open invoices), counted here only
-- (the review of #220, round 1, S2; default, owner to confirm): from when the invoice reached its
-- owner. The day it was written is its created_at in the institute's time zone; an invoice
-- written after its issue date (the button allows an issue date up to 400 days back) is
--   issue_on  the later of its issue date and the day written;
--   due_on    the later of its due date and the day written + (due date - issue date): as many
--             days to pay as its own dates give, no new constant;
--   lapse_on  due_on + 15 (the owner's SS-16); + 18 while a PENDING claim on it, made before that
--             day (the claim's own day in the institute's time zone), waits (the owner's "a bKash
--             claim waiting adds 3 days"; the rest default, owner to confirm). A claim made on or
--             after it adds nothing; a rejected or approved one no longer waits;
--   delayed   whether such a claim moved it.
-- An invoice written on its issue date (every run, the sweep, an owner's first invoice) keeps its
-- own dates. One row always (a function of one row, not a set): for an invoice the caller cannot
-- read (jantrik_app: another institute's, under its row-level security) or none, a row of NULLs
-- (the review of #220, round 2, N-d). Every caller joins it to an invoice row it read itself.
CREATE FUNCTION billing_invoice_grace(p_invoice uuid, OUT issue_on date, OUT due_on date,
                                      OUT lapse_on date, OUT delayed boolean)
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT d.issue_on, d.due_on, d.due_on + CASE WHEN w.waiting THEN 18 ELSE 15 END, w.waiting
  FROM public.platform_invoices i
  JOIN public.tenants t ON t.id = i.tenant_id
  CROSS JOIN LATERAL (SELECT (i.created_at AT TIME ZONE t.timezone)::date AS written) m
  CROSS JOIN LATERAL (SELECT greatest(i.issued_on, m.written) AS issue_on,
                             greatest(i.due_on, m.written + (i.due_on - i.issued_on)) AS due_on) d
  CROSS JOIN LATERAL (SELECT EXISTS (
                        SELECT 1 FROM public.platform_payment_claims pc
                        WHERE pc.tenant_id = i.tenant_id AND pc.invoice_id = i.id
                          AND pc.status = 'PENDING'
                          AND (pc.created_at AT TIME ZONE t.timezone)::date < d.due_on + 15)
                        AS waiting) w
  WHERE i.id = p_invoice
$$;

REVOKE ALL ON FUNCTION billing_invoice_grace(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_invoice_grace(uuid) TO jantrik_platform, jantrik_app;

-- The day an invoice's lapse comes, as billing_invoice_grace counts it (NULL for an invoice the
-- caller cannot read, or none): for the lapse and the lift.
CREATE FUNCTION billing_unpaid_lapse_day(p_invoice uuid) RETURNS date
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT g.lapse_on FROM public.billing_invoice_grace(p_invoice) g
$$;

REVOKE ALL ON FUNCTION billing_unpaid_lapse_day(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_unpaid_lapse_day(uuid) TO jantrik_platform;

-- The platform's invoice pages (the review of #220, round 2, N-b; default, owner to confirm): the
-- printed due date stays the invoice's; beside it, the due day the owner's grace counts from
-- (billing_invoice_grace), which the owner's /billing, notice and SMS show, where the two differ
-- (a back-dated invoice). A self-serve institute's only: a platform-made one's owner sees the
-- printed days (5c is for self-serve institutes, SS-15). Of the invoices asked (a page's, at most
-- 100), those only; refused without an admin's session. Read-only.
CREATE FUNCTION platform_invoice_grace_due(p_invoices uuid[])
RETURNS TABLE (id uuid, due_on date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT i.id, g.due_on
  FROM public.platform_invoices i
  JOIN public.tenants t ON t.id = i.tenant_id
  CROSS JOIN LATERAL public.billing_invoice_grace(i.id) g
  WHERE public.app_current_platform_admin_id() IS NOT NULL
    AND i.id = ANY (p_invoices)
    AND t.origin = 'SELF_SERVE'
    AND g.due_on <> i.due_on
$$;

REVOKE ALL ON FUNCTION platform_invoice_grace_due(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_invoice_grace_due(uuid[]) TO jantrik_platform_app;
ALTER FUNCTION platform_invoice_grace_due(uuid[]) OWNER TO jantrik_platform;

-- ─────────────────────────── The lapse (SS-5c.1 to SS-5c.5) ───────────────────────────
-- At `p_at`, for every institute (p_tenant NULL) or one. As platform_system_lapse: a quick look
-- first, with no lock: only a self-serve ACTIVE institute with no open exit and an invoice open
-- (ISSUED: not PAID, not VOID; any kind, a part payment's too) whose lapse day
-- (billing_invoice_grace) has come by its own day of `p_at` is a candidate, so no other institute
-- is ever locked (a platform-made one, a TRIAL, SUSPENDED or read-only one, one with an exit of
-- any kind: an admin's, a lapsed trial's, an earlier UNPAID). Each candidate's row is locked as
-- the payment, the lift and the billing lock it, then read again in a separate statement (at READ
-- COMMITTED that read sees what was committed while it waited: a payment, an exit, a status
-- change). The invoice named is the one whose lapse day came first (then the oldest due day),
-- with the due day its grace counted from (its effective due day: its own due date unless it was
-- written later). The exit: kind UNPAID, no requester; access ends the day after the run's day
-- (read-only from the next day, as the plan says: SS-5c.4), never in the past; export 60 days
-- after access (SS-10; tenant_exits_export_window); delete_after that last export day
-- (tenant_exits_delete_after; nothing deletes by itself, SS-9). Audited as an admin's exit is,
-- with the actor SYSTEM and the cause INVOICE_UNPAID, in the platform log and in the institute's
-- own. Idempotent: the exit is open, so a second run (or a second at once, after the lock) lapses
-- nothing new.
-- Then every open UNPAID exit whose move to read-only has not happened and whose access has ended
-- by the institute's day of `p_at` (as platform_system_lapse lists its own, SF1): the move is the
-- API's, after this commits, and a later run lists it again until it is made.
-- Returns {"lapsed": [{"tenantId", "accessEndsOn"}], "pending": [{"tenantId", "accessEndsOn"}]}.
CREATE FUNCTION billing_unpaid_lapse(p_at timestamptz, p_tenant uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r record;
  c record;
  v record;
  v_today date;
  v_access date;
  v_export date;
  v_reason text;
  v_id uuid;
  v_lapsed jsonb := '[]'::jsonb;
  v_pending jsonb;
BEGIN
  -- READ COMMITTED only, as the system functions that lock (SS-3.2): it locks, then reads.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: unpaid invoices are lapsed under READ COMMITTED only';
  END IF;
  IF p_at IS NULL THEN
    RAISE EXCEPTION 'PLATFORM_BAD_DATE';
  END IF;
  FOR r IN
    SELECT t.id
    FROM public.tenants t
    WHERE t.origin = 'SELF_SERVE' AND t.status = 'ACTIVE'
      AND (p_tenant IS NULL OR t.id = p_tenant)
      AND NOT EXISTS (SELECT 1 FROM public.tenant_exits e
                      WHERE e.institute_id = t.id AND e.cancelled_at IS NULL)
      AND EXISTS (SELECT 1 FROM public.platform_invoices i
                  WHERE i.tenant_id = t.id AND i.status = 'ISSUED'
                    AND i.due_on + 15 <= (p_at AT TIME ZONE t.timezone)::date
                    AND public.billing_unpaid_lapse_day(i.id)
                        <= (p_at AT TIME ZONE t.timezone)::date)
    ORDER BY t.created_at, t.id
  LOOP
    PERFORM 1 FROM public.tenants t WHERE t.id = r.id FOR NO KEY UPDATE;
    SELECT t.id, t.origin, t.status, t.timezone INTO c FROM public.tenants t WHERE t.id = r.id;
    v_today := (p_at AT TIME ZONE c.timezone)::date;
    IF c.origin IS DISTINCT FROM 'SELF_SERVE' OR c.status IS DISTINCT FROM 'ACTIVE'
       OR EXISTS (SELECT 1 FROM public.tenant_exits e
                  WHERE e.institute_id = c.id AND e.cancelled_at IS NULL) THEN
      CONTINUE; -- changed while it waited for the lock
    END IF;
    SELECT i.id, g.due_on, g.lapse_on
    INTO v
    FROM public.platform_invoices i
    CROSS JOIN LATERAL public.billing_invoice_grace(i.id) g
    WHERE i.tenant_id = c.id AND i.status = 'ISSUED' AND g.lapse_on <= v_today
    ORDER BY g.lapse_on, g.due_on, i.created_at, i.id
    LIMIT 1;
    IF NOT FOUND THEN
      CONTINUE; -- paid, voided or claimed while it waited
    END IF;
    v_access := v_today + 1;
    v_export := v_access + 60;
    v_reason := format('Invoice %s, due on %s, was not paid in time.',
                       'J' || upper(right(replace(v.id::text, '-', ''), 8)),
                       to_char(v.due_on, 'YYYY-MM-DD'));
    v_id := gen_random_uuid();
    INSERT INTO public.tenant_exits (id, institute_id, requested_at, requested_by, kind, reason,
                                     access_ends_on, export_until, delete_after, created_at,
                                     updated_at)
    VALUES (v_id, c.id, now(), NULL, 'UNPAID', v_reason, v_access, v_export, v_export, now(),
            now());
    INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                            entity_id, details, ip)
    VALUES (gen_random_uuid(), NULL, 'SYSTEM', 'INSTITUTE_EXIT_RECORDED', c.id, 'tenant_exit',
            v_id::text,
            jsonb_build_object('cause', 'INVOICE_UNPAID', 'kind', 'UNPAID', 'reason', v_reason,
                               'status', c.status, 'invoiceId', v.id, 'dueOn', v.due_on,
                               'lapseOn', v.lapse_on, 'accessEndsOn', v_access,
                               'exportUntil', v_export, 'deleteAfter', v_export), NULL);
    INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                   old_values, new_values)
    VALUES (gen_random_uuid(), c.id, NULL, 'tenant_exit', v_id, 'CREATE', NULL,
            jsonb_build_object('kind', 'UNPAID', 'invoiceId', v.id, 'dueOn', v.due_on,
                               'accessEndsOn', v_access, 'exportUntil', v_export,
                               'deleteAfter', v_export, 'reason', v_reason, 'via', 'system'));
    v_lapsed := v_lapsed || jsonb_build_array(jsonb_build_object('tenantId', c.id,
                                                                 'accessEndsOn', v_access));
  END LOOP;
  SELECT coalesce(jsonb_agg(jsonb_build_object('tenantId', t.id, 'accessEndsOn', e.access_ends_on)
                            ORDER BY t.created_at, t.id), '[]'::jsonb)
  INTO v_pending
  FROM public.tenant_exits e
  JOIN public.tenants t ON t.id = e.institute_id
  WHERE e.kind = 'UNPAID' AND e.cancelled_at IS NULL AND e.deleted_at IS NULL
    AND e.archived_at IS NULL AND t.status IN ('TRIAL', 'ACTIVE', 'SUSPENDED')
    AND (p_tenant IS NULL OR t.id = p_tenant)
    AND e.access_ends_on <= (p_at AT TIME ZONE t.timezone)::date;
  RETURN jsonb_build_object('lapsed', v_lapsed, 'pending', v_pending);
END $$;

REVOKE ALL ON FUNCTION billing_unpaid_lapse(timestamptz, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_unpaid_lapse(timestamptz, uuid) TO jantrik_platform;

-- No parameters and no session: the lapse now, for every institute, for the daily trial job
-- (09:00 Dhaka, after the trial lapse and before the lift's safety net).
CREATE FUNCTION platform_system_unpaid_lapse() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: unpaid invoices are lapsed under READ COMMITTED only';
  END IF;
  RETURN public.billing_unpaid_lapse(now(), NULL);
END $$;

REVOKE ALL ON FUNCTION platform_system_unpaid_lapse() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_system_unpaid_lapse() TO jantrik_platform_app;
ALTER FUNCTION platform_system_unpaid_lapse() OWNER TO jantrik_platform;

-- ─────────────────────────── The lift (SS-5c.6, SS-5c.7) ───────────────────────────
-- billing_lift: 20261231120000's, + the UNPAID exit (default, owner to confirm). Lift a self-serve
-- institute whose open exit is
--   * TRIAL_LAPSED: as before (its owner chose after the lapse and an invoice issued since the
--     lapse is PAID; the billing start moved past the paid invoice's month); or
--   * UNPAID: no ISSUED invoice is past its lapse day (billing_unpaid_lapse_day: with a waiting
--     claim's 3 days), whatever closed the last one: the exact negation of the lapse's rule, with
--     no time compared (the review of #220, round 1, M1: a payment whose transaction started
--     before the lapse's but locked after it found "no payment since the exit" and left a paid
--     institute read-only for good). A payment lifts in its own transaction (billing_record_payment
--     calls this once its invoice is PAID); a void at the next run's safety net (default, owner to
--     confirm; before, a void never lifted: platform_void_invoice locks only the invoice, and
--     taking the institute's lock after it would reverse the payment's order); a part payment
--     leaves its invoice ISSUED, and a claim made on or after the lapse day moves nothing
--     (SS-5c.2), so neither lifts. Reason and cause by what closed an invoice past its lapse day
--     last (the audit only: no rule reads it): "The unpaid invoices were paid." (INVOICE_PAID)
--     or "The unpaid invoice was voided." (INVOICE_VOIDED), with that invoice; none found (a
--     lapse day moved, a fault), "No invoice is left unpaid past its day." (INVOICE_PAID, no
--     invoice). The billing start
--     (SS-5c.7, by SS-5b.12's rule): moved to the lift's day when that day is in a later month
--     than the last period billed (a live invoice that is not a top-up invoice, a ৳0 ledger month,
--     a ৳0 yearly month) and later than the billing start, so the daily sweep bills the rest of
--     that month by days; the months between were read-only and are not billed. A year already
--     billed moves nothing. Kept, for an UNPAID exit, while a month of a VOID invoice that is not
--     a top-up invoice, on or after the billing start, has no live invoice (not a top-up invoice),
--     ৳0 ledger month or ৳0 yearly month over it (the review of #220, round 2, M-A; default, owner
--     to confirm): the start moved past it would make that month `notStarted` for the button for
--     good, though the institute used it. Kept, the lift is an admin's cancel by hand: the void
--     holds the system's run off its month (SS-3.3), the admin's button bills that month again and
--     any month since, the months spent read-only too (the owner's call).
-- The rest as before, for both: the institute locked, then read; as SYSTEM (no admin, no ip); the
-- exit cancelled with no cancelled_by; the status back (from read-only, the status it had, ACTIVE
-- for a TRIAL; a TRIAL not moved yet, ACTIVE; any other kept); audited INSTITUTE_EXIT_CANCELLED
-- with its cause (INVOICE_PAID; INVOICE_VOIDED for an UNPAID exit a void closed) and now the
-- kind, both sides. Idempotent. READ COMMITTED only.
CREATE OR REPLACE FUNCTION billing_lift(p_tenant uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c record;
  v_exit public.tenant_exits%ROWTYPE;
  v_paid_end date;
  v_invoice uuid;
  v_today date;
  v_new public.tenant_status;
  v_moved jsonb := '{}'::jsonb;
  v_reason text := 'The first invoice was paid.';
  v_cause text := 'INVOICE_PAID';
  v_closed public.invoice_status;
  v_hold boolean := false;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'BILLING_READ_COMMITTED: a lift is made under READ COMMITTED only';
  END IF;
  PERFORM 1 FROM public.tenants t WHERE t.id = p_tenant FOR NO KEY UPDATE;
  SELECT t.id, t.origin, t.status, t.timezone, s.subscribed_at, s.billing_starts_on
  INTO c
  FROM public.tenants t
  LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
  WHERE t.id = p_tenant;
  IF NOT FOUND OR c.origin IS DISTINCT FROM 'SELF_SERVE' OR c.status = 'DELETED' THEN
    RETURN false;
  END IF;
  PERFORM 1 FROM public.tenant_exits e
  WHERE e.institute_id = p_tenant AND e.cancelled_at IS NULL
  FOR UPDATE;
  SELECT * INTO v_exit FROM public.tenant_exits e
  WHERE e.institute_id = p_tenant AND e.cancelled_at IS NULL;
  IF NOT FOUND OR v_exit.kind NOT IN ('TRIAL_LAPSED', 'UNPAID') OR v_exit.deleted_at IS NOT NULL
     OR (v_exit.kind = 'TRIAL_LAPSED'
         AND (c.subscribed_at IS NULL OR c.subscribed_at < v_exit.created_at)) THEN
    RETURN false;
  END IF;
  v_today := (now() AT TIME ZONE c.timezone)::date;
  IF v_exit.kind = 'TRIAL_LAPSED' THEN
    SELECT i.id, i.period_end INTO v_invoice, v_paid_end
    FROM public.platform_invoices i
    WHERE i.tenant_id = p_tenant AND i.status = 'PAID' AND i.created_at >= v_exit.created_at
    ORDER BY i.period_end DESC, i.created_at DESC
    LIMIT 1;
  ELSE
    -- Self-serve step 5c (SS-5c.6): no ISSUED invoice past its lapse day (the review of #220,
    -- round 1, M1: whatever closed it, no time compared).
    IF EXISTS (SELECT 1 FROM public.platform_invoices i
               WHERE i.tenant_id = p_tenant AND i.status = 'ISSUED'
                 AND public.billing_unpaid_lapse_day(i.id) <= v_today) THEN
      RETURN false;
    END IF;
    -- What closed one past its lapse day last, for the audit only: its last payment's time, or
    -- its void's (a void first at the same moment).
    SELECT i.id, i.status INTO v_invoice, v_closed
    FROM public.platform_invoices i
    CROSS JOIN LATERAL (SELECT CASE WHEN i.status = 'VOID' THEN i.voided_at
                                    ELSE (SELECT max(p.created_at) FROM public.platform_payments p
                                          WHERE p.tenant_id = i.tenant_id
                                            AND p.invoice_id = i.id) END AS at) x
    WHERE i.tenant_id = p_tenant AND i.status IN ('PAID', 'VOID')
      AND public.billing_unpaid_lapse_day(i.id) <= v_today
    ORDER BY x.at DESC NULLS LAST, i.status = 'VOID' DESC, i.id
    LIMIT 1;
    -- The last period billed (SS-5c.7): a live invoice that is not a top-up invoice, a ৳0 ledger
    -- month, a ৳0 yearly month.
    SELECT max(x.period_end) INTO v_paid_end
    FROM (SELECT i.period_end FROM public.platform_invoices i
          WHERE i.tenant_id = p_tenant AND i.status <> 'VOID' AND NOT i.top_up
          UNION ALL
          SELECT b.period_end FROM public.tenant_billing_periods b
          WHERE b.tenant_id = p_tenant AND b.free_reason IS NOT NULL
          UNION ALL
          SELECT (y.month_start + interval '1 month - 1 day')::date
          FROM public.tenant_billing_year_months y
          WHERE y.tenant_id = p_tenant AND y.free_reason IS NOT NULL) AS x;
    -- A voided month to bill again holds the billing start (the review of #220, round 2, M-A): a
    -- month of a VOID invoice (not a top-up invoice: it bills no month of its own), on or after
    -- the billing start, that no live invoice (not a top-up invoice), ৳0 ledger month or ৳0
    -- yearly month covers, as the button's own `exists` looks.
    v_hold := EXISTS (
      SELECT 1
      FROM public.platform_invoices v
      CROSS JOIN LATERAL generate_series(date_trunc('month', v.period_start::timestamp),
                                         v.period_end::timestamp, interval '1 month') AS m (at)
      CROSS JOIN LATERAL (SELECT greatest(v.period_start, m.at::date) AS s,
                                 least(v.period_end,
                                       (m.at + interval '1 month - 1 day')::date) AS e) d
      WHERE v.tenant_id = p_tenant AND v.status = 'VOID' AND NOT v.top_up
        AND d.e >= c.billing_starts_on
        AND NOT EXISTS (SELECT 1 FROM public.platform_invoices i
                        WHERE i.tenant_id = p_tenant AND i.status <> 'VOID' AND NOT i.top_up
                          AND i.period_start <= d.e AND i.period_end >= d.s)
        AND NOT EXISTS (SELECT 1 FROM public.tenant_billing_periods b
                        WHERE b.tenant_id = p_tenant AND b.free_reason IS NOT NULL
                          AND b.period_start <= d.e AND b.period_end >= d.s)
        AND NOT EXISTS (SELECT 1 FROM public.tenant_billing_year_months y
                        WHERE y.tenant_id = p_tenant AND y.free_reason IS NOT NULL
                          AND y.month_start <= d.e
                          AND (y.month_start + interval '1 month - 1 day')::date >= d.s));
    v_reason := CASE v_closed WHEN 'PAID' THEN 'The unpaid invoices were paid.'
                              WHEN 'VOID' THEN 'The unpaid invoice was voided.'
                              ELSE 'No invoice is left unpaid past its day.' END;
    v_cause := CASE WHEN v_closed = 'VOID' THEN 'INVOICE_VOIDED' ELSE 'INVOICE_PAID' END;
  END IF;
  IF v_invoice IS NULL AND v_exit.kind = 'TRIAL_LAPSED' THEN
    RETURN false;
  END IF;
  v_new := c.status;
  IF v_exit.archived_at IS NOT NULL AND c.status = 'ARCHIVED' THEN
    v_new := CASE WHEN v_exit.previous_status IS NULL OR v_exit.previous_status = 'TRIAL'
                  THEN 'ACTIVE' ELSE v_exit.previous_status END;
    UPDATE public.tenants
    SET status = v_new,
        suspended_from = CASE WHEN v_new = 'SUSPENDED' THEN v_exit.previous_suspended_from END,
        suspended_at = CASE WHEN v_new = 'SUSPENDED' THEN v_exit.previous_suspended_at END,
        updated_at = now()
    WHERE id = p_tenant;
  ELSIF c.status = 'TRIAL' THEN
    v_new := 'ACTIVE';
    UPDATE public.tenants SET status = v_new, updated_at = now() WHERE id = p_tenant;
  END IF;
  UPDATE public.tenant_exits
  SET cancelled_at = now(), cancelled_by = NULL, cancel_reason = v_reason, updated_at = now()
  WHERE id = v_exit.id;
  IF date_trunc('month', v_today) > date_trunc('month', v_paid_end)
     AND (v_exit.kind = 'TRIAL_LAPSED'
          OR (c.billing_starts_on IS NOT NULL AND c.billing_starts_on < v_today AND NOT v_hold)) THEN
    UPDATE public.tenant_subscriptions SET billing_starts_on = v_today, updated_at = now()
    WHERE tenant_id = p_tenant;
    v_moved := jsonb_build_object('billingStartsOn',
                                  jsonb_build_object('from', c.billing_starts_on, 'to', v_today));
  END IF;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), NULL, 'SYSTEM', 'INSTITUTE_EXIT_CANCELLED', p_tenant, 'tenant_exit',
          v_exit.id::text,
          jsonb_build_object('cause', v_cause, 'kind', v_exit.kind, 'reason', v_reason,
                             'from', c.status, 'to', v_new, 'invoiceId', v_invoice) || v_moved,
          NULL);
  INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                 old_values, new_values)
  VALUES (gen_random_uuid(), p_tenant, NULL, 'tenant_exit', v_exit.id, 'UPDATE',
          jsonb_build_object('status', c.status),
          jsonb_build_object('cancelled', true, 'kind', v_exit.kind, 'status', v_new,
                             'reason', v_reason, 'invoiceId', v_invoice, 'via', 'system')
            || v_moved);
  RETURN true;
END $$;

-- The safety net (SS-5b.11, SS-5c.6): 20261231120000's, + an UNPAID exit with no ISSUED invoice
-- past its lapse day (a payment while the previous release ran, during the deploy; a void, which
-- does not lift by itself; the review of #220, round 1, M1). A quick look with no lock;
-- billing_lift locks each and checks it all again. Made again by its owner: the grant and the
-- owner are kept.
SET ROLE jantrik_platform;
CREATE OR REPLACE FUNCTION platform_system_lift() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r record;
  v_lifted jsonb := '[]'::jsonb;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: a lift is made under READ COMMITTED only';
  END IF;
  FOR r IN
    SELECT t.id
    FROM public.tenants t
    JOIN public.tenant_exits e ON e.institute_id = t.id AND e.cancelled_at IS NULL
                              AND e.kind IN ('TRIAL_LAPSED', 'UNPAID') AND e.deleted_at IS NULL
    WHERE t.origin = 'SELF_SERVE'
      AND ((e.kind = 'TRIAL_LAPSED'
            AND EXISTS (SELECT 1 FROM public.platform_invoices i
                        WHERE i.tenant_id = t.id AND i.status = 'PAID'
                          AND i.created_at >= e.created_at))
           OR (e.kind = 'UNPAID'
               AND NOT EXISTS (SELECT 1 FROM public.platform_invoices i
                               WHERE i.tenant_id = t.id AND i.status = 'ISSUED'
                                 AND public.billing_unpaid_lapse_day(i.id)
                                     <= (now() AT TIME ZONE t.timezone)::date)))
    ORDER BY t.created_at, t.id
  LOOP
    IF public.billing_lift(r.id) THEN
      v_lifted := v_lifted || to_jsonb(r.id::text);
    END IF;
  END LOOP;
  RETURN jsonb_build_object('lifted', v_lifted);
END $$;
RESET ROLE;

-- ─────────────────────────── The choice at the lapse's instant (SS-5c.6) ───────────────────────────
-- billing_apply_subscription: 20261229120100's, word for word but one check (the owner, 31 Dec
-- 2026: "SS-5c.6: yes, fix the plan chosen at the 09:00 lapse instant"). An owner's choice (PUT
-- /billing/subscription) whose transaction began before the 09:00 trial lapse's, and that took
-- the institute's lock after the lapse committed, saw the lapse's exit (READ COMMITTED) and saved
-- the plan with a subscribed_at (its transaction's start) before the exit's created_at; the
-- billing counts a choice after the lapse only when subscribed_at >= created_at, so it skipped the
-- institute as `trial`: no invoice, and the choice silently did nothing (the review of #220, round
-- 2, S-A). Now it is refused with BILLING_CHANGED (409 "The plan or the prices changed: reload the
-- page"): nothing is saved, /billing reads itself again (lapsed, the choice offered) and the
-- owner chooses again, in a transaction that began after the lapse, which counts. Compared at the
-- millisecond both columns keep (timestamptz(3)), as the billing compares them: refused exactly
-- when this choice's subscribed_at would come before the exit's created_at. Its refusals, before
-- writing anything, as 20261229120100's with the new one:
--   * BILLING_READ_COMMITTED: a transaction not READ COMMITTED (it locks, then reads);
--   * BILLING_NOT_OWNER: no person in the context, or one who is not an ACTIVE OWNER;
--   * BILLING_BAD_CHOICE: a module list that is NULL, holds a NULL, CORE, an unknown key or a
--     duplicate; a package id that is not a uuid, not in the list, or off sale (but the
--     institute's own current one, kept as it is, and the one this month's invoice paid for,
--     restored as it was paid while no admin changed the setting since); a model the billing
--     models do not allow;
--   * BILLING_CLOSED: not self-serve; an open exit but TRIAL_LAPSED; a status other than TRIAL or
--     ACTIVE (ARCHIVED or TRIAL with the lapse's exit); a lapsed trial whose first invoice is
--     issued (it waits for the payment; 5b lifts it); an ACTIVE plan that is FLAT or YEARLY (a
--     platform admin's deal); nothing on sale;
--   * BILLING_CHANGED: `p_version` is not billing_version() or `p_offer_version` not the offer's,
--     read under the locks (a lost update: the page reloads); since 5c also an open TRIAL_LAPSED
--     exit written after this choice's transaction began (its created_at later than now()), read
--     after the institute's lock (the lapse committed while the choice waited for it);
--   * BILLING_MODULE_MISSING: a module to switch on has no row (a fault).
-- Everything else as 20261229120100's header says. Made again by its owner (jantrik_platform):
-- the signature, the owner, the grant (EXECUTE for jantrik_auth only), SECURITY DEFINER and the
-- pinned search_path are kept.
SET ROLE jantrik_platform;
CREATE OR REPLACE FUNCTION billing_apply_subscription(p_package text, p_modules text[], p_version text,
                                           p_offer_version text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_tenant uuid := (SELECT public.app_current_tenant_id());
  v_user uuid := (SELECT public.app_current_user_id());
  v_package uuid;
  c record;
  v_today date;
  v_first boolean;
  v_keep boolean := false;
  v_offer jsonb;
  v_pkg record;
  -- The list package chosen is in the list and on sale.
  v_listed boolean := false;
  -- This month's paid setting (the ledger's row over today, while only the owner changed the
  -- setting since it was settled), and whether the package chosen is its package, restored as it
  -- was paid (S1).
  v_paid jsonb;
  v_restore boolean := false;
  v_pkg_modules public.module_key[] := '{}';
  v_on public.module_key[];
  v_extra int;
  v_name text;
  v_seen timestamptz;
  v_prices jsonb;
  v_minimum int;
  v_start date;
  v_key public.module_key;
  v_want boolean;
  v_was boolean;
  v_changed int := 0;
  -- The first invoice issued with the choice (SF7): the sweep's answer for this institute.
  v_run jsonb;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'BILLING_READ_COMMITTED: a plan is chosen under READ COMMITTED only';
  END IF;
  IF v_tenant IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION 'BILLING_NOT_OWNER';
  END IF;
  IF p_modules IS NULL OR array_position(p_modules, NULL) IS NOT NULL
     OR EXISTS (SELECT 1 FROM unnest(p_modules) AS m (key)
                WHERE m.key = 'CORE'
                   OR NOT (m.key = ANY (enum_range(NULL::public.module_key)::text[])))
     OR (SELECT count(*) <> count(DISTINCT m.key) FROM unnest(p_modules) AS m (key))
     OR (p_package IS NOT NULL
         AND p_package !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
    RAISE EXCEPTION 'BILLING_BAD_CHOICE';
  END IF;
  v_package := p_package::uuid;
  IF NOT EXISTS (SELECT 1 FROM public.memberships m
                 WHERE m.tenant_id = v_tenant AND m.user_id = v_user
                   AND m.role = 'OWNER' AND m.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'BILLING_NOT_OWNER';
  END IF;
  PERFORM 1 FROM public.tenants t WHERE t.id = v_tenant FOR NO KEY UPDATE;
  SELECT t.origin, t.status, t.timezone, s.plan_name, s.pricing, s.cycle, s.minimum_paisa,
         s.flat_paisa, s.yearly_discount_percent, s.due_days, s.trial_ends_on,
         s.billing_starts_on, s.package_id, s.package_name_en, s.package_modules,
         EXISTS (SELECT 1 FROM public.tenant_exits e
                 WHERE e.institute_id = t.id AND e.cancelled_at IS NULL
                   AND e.kind = 'TRIAL_LAPSED') AS lapsed,
         EXISTS (SELECT 1 FROM public.tenant_exits e
                 WHERE e.institute_id = t.id AND e.cancelled_at IS NULL
                   AND e.kind IS DISTINCT FROM 'TRIAL_LAPSED') AS other_exit
  INTO c
  FROM public.tenants t
  LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
  WHERE t.id = v_tenant;
  IF NOT FOUND OR c.origin IS DISTINCT FROM 'SELF_SERVE' OR c.other_exit
     OR c.status IS NULL
     OR (c.lapsed AND c.status NOT IN ('TRIAL', 'ARCHIVED'))
     OR (NOT c.lapsed AND c.status NOT IN ('TRIAL', 'ACTIVE'))
     -- A lapsed trial whose first invoice is issued waits for its payment (5b lifts it).
     OR (c.lapsed AND c.billing_starts_on IS NOT NULL
         AND EXISTS (SELECT 1 FROM public.platform_invoices i
                     WHERE i.tenant_id = v_tenant AND i.status <> 'VOID'
                       AND i.period_end >= c.billing_starts_on))
     -- An ACTIVE plan a platform admin made FLAT or YEARLY is theirs to change.
     OR (NOT c.lapsed AND c.status = 'ACTIVE' AND c.plan_name IS NOT NULL
         AND (c.pricing = 'FLAT' OR c.cycle = 'YEARLY')) THEN
    RAISE EXCEPTION 'BILLING_CLOSED';
  END IF;
  -- Self-serve step 5c (SS-5c.6; the owner, 31 Dec 2026): the trial lapse committed after this
  -- choice began (its exit written later than now(), at the millisecond both columns keep).
  IF EXISTS (SELECT 1 FROM public.tenant_exits e
             WHERE e.institute_id = v_tenant AND e.cancelled_at IS NULL
               AND e.kind = 'TRIAL_LAPSED' AND e.created_at > now()::timestamptz(3)) THEN
    RAISE EXCEPTION 'BILLING_CHANGED';
  END IF;
  IF p_version IS NULL OR p_version IS DISTINCT FROM public.billing_version() THEN
    RAISE EXCEPTION 'BILLING_CHANGED';
  END IF;
  v_today := (now() AT TIME ZONE c.timezone)::date;
  v_first := c.lapsed OR c.status = 'TRIAL' OR c.plan_name IS NULL;
  -- The package: the institute's own, kept as it is (an ACTIVE subscriber's current one); the one
  -- this month's invoice paid for, restored from the paid setting (S1: an ACTIVE subscriber that
  -- left it within the month); or the list's, held FOR SHARE until it is copied.
  IF v_package IS NOT NULL THEN
    v_keep := NOT v_first AND c.pricing = 'PACKAGE' AND v_package = c.package_id;
    IF NOT v_keep AND NOT v_first THEN
      -- Only while every change to the priced setting since the month was settled is the
      -- owner's own (the addendum to S1): a platform admin's change since (its history row,
      -- ADMIN) is never undone; the package then goes the list's way. billing_paid() decides it,
      -- the same function GET /billing reads (BillingPaid.backFree; the review of #215, round 3,
      -- N-c), under the institute's lock taken above.
      SELECT CASE WHEN (p.v ->> 'backFree')::boolean THEN p.v -> 'setting' END INTO v_paid
      FROM (SELECT public.billing_paid() AS v) p;
      v_restore := coalesce(v_paid ->> 'pricing' = 'PACKAGE'
                            AND v_paid -> 'package' ->> 'id' = v_package::text, false);
    END IF;
    IF v_keep THEN
      v_pkg_modules := c.package_modules;
      v_name := c.package_name_en;
    ELSIF v_restore THEN
      v_pkg_modules := ARRAY(SELECT m.key::public.module_key
                             FROM jsonb_array_elements_text(v_paid -> 'package' -> 'modules')
                                    WITH ORDINALITY AS m (key, n)
                             ORDER BY m.n);
      v_name := v_paid -> 'package' ->> 'nameEn';
    ELSE
      SELECT p.name_en, p.modules, p.on_sale, p.updated_at INTO v_pkg
      FROM public.platform_packages p WHERE p.id = v_package FOR SHARE;
      IF FOUND THEN
        v_listed := v_pkg.on_sale;
        v_pkg_modules := coalesce(v_pkg.modules, '{}');
        v_name := v_pkg.name_en;
        v_seen := v_pkg.updated_at;
      END IF;
    END IF;
  ELSE
    v_name := 'Build your own';
  END IF;
  v_offer := public.billing_offer();
  IF p_offer_version IS NULL OR p_offer_version IS DISTINCT FROM v_offer ->> 'version' THEN
    RAISE EXCEPTION 'BILLING_CHANGED';
  END IF;
  IF NOT coalesce((v_offer ->> 'onSale')::boolean, false) THEN
    RAISE EXCEPTION 'BILLING_CLOSED';
  END IF;
  -- The modules beside the package (or all of them, building one's own).
  SELECT count(*) INTO v_extra FROM unnest(p_modules) AS m (key)
  WHERE NOT (m.key::public.module_key = ANY (v_pkg_modules));
  IF (v_package IS NOT NULL AND NOT v_keep AND NOT v_restore
      AND (NOT v_listed OR v_offer ->> 'models' = 'MODULES'))
     OR (v_package IS NULL AND v_offer ->> 'models' = 'PACKAGES')
     OR (v_extra > 0 AND v_offer ->> 'models' = 'PACKAGES') THEN
    RAISE EXCEPTION 'BILLING_BAD_CHOICE';
  END IF;
  IF v_first THEN
    v_prices := v_offer -> 'modulePrices';
    v_minimum := (v_offer ->> 'minimumPaisa')::int;
  ELSE
    SELECT jsonb_object_agg(k.key, coalesce(p.unit_paisa, 0)) INTO v_prices
    FROM unnest(enum_range(NULL::public.module_key)) AS k (key)
    LEFT JOIN public.tenant_module_prices p ON p.tenant_id = v_tenant AND p.module_key = k.key;
    v_minimum := c.minimum_paisa;
  END IF;
  v_start := CASE
    WHEN c.lapsed THEN v_today
    WHEN c.status = 'TRIAL' THEN greatest(coalesce(c.trial_ends_on + 1, v_today), v_today)
    ELSE coalesce(c.billing_starts_on, v_today)
  END;
  PERFORM public.set_plan(
    v_tenant, v_name, CASE WHEN v_package IS NULL THEN 'PER_STUDENT' ELSE 'PACKAGE' END,
    v_prices, v_minimum, CASE WHEN v_first THEN 0 ELSE c.flat_paisa END,
    v_package, v_seen, 'MONTHLY', CASE WHEN v_first THEN 0 ELSE c.yearly_discount_percent END,
    CASE WHEN v_first THEN 10 ELSE c.due_days END, c.trial_ends_on, v_start,
    NULL, NULL, 'SYSTEM', 'BILLING_SUBSCRIBE', v_user,
    CASE WHEN v_restore THEN v_paid -> 'package' END);
  -- When the owner chose (SF5): what makes a lapsed trial's plan a subscription for the billing.
  UPDATE public.tenant_subscriptions SET subscribed_at = now() WHERE tenant_id = v_tenant;
  -- The modules: CORE (never switched here), the package's, and the ones chosen.
  v_on := ARRAY(SELECT DISTINCT k FROM unnest(v_pkg_modules || p_modules::public.module_key[]) AS k);
  FOR v_key IN SELECT k.key FROM unnest(enum_range(NULL::public.module_key)) AS k (key)
               WHERE k.key <> 'CORE' ORDER BY k.key
  LOOP
    v_want := v_key = ANY (v_on);
    SELECT m.enabled INTO v_was
    FROM public.tenant_modules m
    WHERE m.tenant_id = v_tenant AND m.module_key = v_key
    FOR UPDATE;
    IF NOT FOUND THEN
      IF v_want THEN RAISE EXCEPTION 'BILLING_MODULE_MISSING'; END IF;
      CONTINUE;
    END IF;
    CONTINUE WHEN v_was = v_want;
    UPDATE public.tenant_modules
    SET enabled = v_want, enabled_at = CASE WHEN v_want THEN now() END, updated_at = now()
    WHERE tenant_id = v_tenant AND module_key = v_key;
    INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                   old_values, new_values)
    VALUES (gen_random_uuid(), v_tenant, v_user, 'tenant_module', v_tenant, 'UPDATE',
            jsonb_build_object('module', v_key, 'enabled', v_was),
            jsonb_build_object('module', v_key, 'enabled', v_want, 'via', 'system',
                               'cause', 'BILLING_SUBSCRIBE'));
    INSERT INTO public.platform_audit_logs (id, actor, action, target_tenant_id, entity,
                                            entity_id, details)
    VALUES (gen_random_uuid(), 'SYSTEM',
            CASE WHEN v_want THEN 'INSTITUTE_MODULE_ON' ELSE 'INSTITUTE_MODULE_OFF' END,
            v_tenant, 'tenant_module', v_key::text,
            jsonb_build_object('module', v_key, 'cause', 'BILLING_SUBSCRIBE', 'userId', v_user));
    v_changed := v_changed + 1;
  END LOOP;
  -- A trial (not lapsed) becomes ACTIVE: the lapse and the reminders stop.
  IF NOT c.lapsed AND c.status = 'TRIAL' THEN
    UPDATE public.tenants SET status = 'ACTIVE', updated_at = now() WHERE id = v_tenant;
    INSERT INTO public.platform_audit_logs (id, actor, action, target_tenant_id, entity,
                                            entity_id, details)
    VALUES (gen_random_uuid(), 'SYSTEM', 'INSTITUTE_ACTIVATE', v_tenant, 'tenant', v_tenant::text,
            jsonb_build_object('from', 'TRIAL', 'to', 'ACTIVE', 'billingStartsOn', v_start,
                               'cause', 'BILLING_SUBSCRIBE', 'userId', v_user));
    INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                   old_values, new_values)
    VALUES (gen_random_uuid(), v_tenant, v_user, 'tenant', v_tenant, 'UPDATE',
            jsonb_build_object('status', 'TRIAL'),
            jsonb_build_object('status', 'ACTIVE', 'billingStartsOn', v_start, 'via', 'system',
                               'cause', 'BILLING_SUBSCRIBE'));
  END IF;
  -- The setting the choice leaves in force (SS-5a.14): recorded once, after the plan, the modules
  -- and the status, so no step between is ever in force. A first subscription's row starts
  -- billing: no day before it is priced (a trial's, or a read-only lapsed trial's earlier choice).
  -- Before the first invoice below, which bills it.
  PERFORM public.billing_record_setting(v_tenant, v_first, 'OWNER');
  -- A first subscription whose billing has started (a lapsed trial, a trial past its end, an
  -- ACTIVE institute without a plan) gets its first invoice now, in this transaction (the review
  -- of #215, round 1, SF7): the sweep's own SQL for this institute alone, SYSTEM with cause
  -- FIRST_INVOICE, with every check and hold the sweep has (`exists`, `voided`, `free`…); the
  -- 09:00 sweep stays the safety net. Under the institute's lock taken above.
  IF v_first AND v_start <= v_today THEN
    v_run := public.generate_invoices(NULL, NULL, NULL, NULL, 'SYSTEM', 'FIRST_INVOICE', true,
                                      v_tenant);
  END IF;
  RETURN jsonb_build_object(
    'status', CASE WHEN NOT c.lapsed AND c.status = 'TRIAL' THEN 'ACTIVE' ELSE c.status::text END,
    'billingStartsOn', v_start, 'modulesChanged', v_changed > 0,
    'firstInvoiceIssued', coalesce((v_run ->> 'created')::int, 0) > 0);
END $$;
RESET ROLE;


-- ─────────────────────────── A yearly month spent read-only (SS-5c.7) ───────────────────────────
-- billing_year_top_ups: 20261231130000's, + no top-up for a month spent wholly read-only (the
-- owner, 31 Dec 2026: "Yearly plans: change it. A month spent wholly read-only gets no
-- extra-student top-up."). Wholly read-only: on every day of the month, the institute's own day
-- (its time zone), an exit of any kind (UNPAID, ADMIN, TRIAL_LAPSED, …) had its access ended on or
-- before that day (access_ends_on) and was not cancelled, or was cancelled on a later day (its
-- cancelled_at's day in the institute's time zone). The day of a lift (or of an admin's cancel)
-- is not read-only: the owner had the institute back that day. Day by day, so two exits back to
-- back count. A suspension is not read-only, and is not counted (the owner said "read-only";
-- default, owner to confirm): a yearly institute suspended for a whole month, 15 students against
-- the year's 10, is topped up for that month when it is billed again, though it had no access. The
-- alternative, not built: treat a wholly suspended month like a wholly read-only one, which needs
-- a record of past suspensions by day (only the current status is stored). Such a month is returned as any other with its line at ৳0 (`unit` and `amount` 0), so its callers
-- decide it all the same (marked, none due) and no later invoice tops it up; a month read-only on
-- some of its days only is topped up as before. The answer for a month cannot change once it is
-- asked: a top-up is decided only for a month that has ended, a cancel always carries the present
-- time (now(), so a later day than any of an ended month's), and no exit is recorded with its
-- access in the past (an admin's today or later, a lapse's today or tomorrow); and each month is
-- decided once (SS-5a3.4). The other rules of 5a-3 stay: each month checked once, the year's last
-- month on the next year's invoice, no ৳0 invoice, a void waives a top-up.
CREATE OR REPLACE FUNCTION billing_year_top_ups(p_tenant uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'row', y.id, 'kind', 'YEAR_TOP_UP', 'students', a.students,
           'yearStudents', y.active_students, 'unit', l.amount,
           'amount', l.amount,
           'catchUpFrom', y.month_start, 'catchUpTo', e.month_end, 'catchUpSetting', y.setting)
         ORDER BY y.month_start), '[]'::jsonb)
  FROM public.tenant_billing_year_months y
  CROSS JOIN LATERAL (SELECT (y.month_start + interval '1 month - 1 day')::date AS month_end) e
  CROSS JOIN LATERAL (
    SELECT ceil(sum(coalesce(d.students, y.active_students))::numeric / count(*))::int AS students
    FROM public.billing_student_days(p_tenant, y.month_start, e.month_end) d) a
  CROSS JOIN LATERAL (
    SELECT public.billing_year_month_price(y.setting, a.students, y.discount_percent) AS above,
           public.billing_year_month_price(y.setting, y.active_students, y.discount_percent)
             AS billed) p
  -- Self-serve step 5c (SS-5c.7; the owner, 31 Dec 2026): read-only on every day of the month.
  CROSS JOIN LATERAL (
    SELECT CASE WHEN bool_and(EXISTS (
                       SELECT 1 FROM public.tenant_exits x
                       JOIN public.tenants t ON t.id = x.institute_id
                       WHERE x.institute_id = p_tenant AND x.access_ends_on <= g.day::date
                         AND (x.cancelled_at IS NULL
                              OR (x.cancelled_at AT TIME ZONE t.timezone)::date > g.day::date)))
                THEN 0 ELSE greatest(p.above - p.billed, 0) END AS amount
    FROM generate_series(y.month_start::timestamp, e.month_end::timestamp, interval '1 day')
      AS g (day)) l
  WHERE y.tenant_id = p_tenant
    AND e.month_end < (now() AT TIME ZONE 'Asia/Dhaka')::date
    AND (y.invoice_id IS NULL
         OR EXISTS (SELECT 1 FROM public.platform_invoices i
                    WHERE i.tenant_id = y.tenant_id AND i.id = y.invoice_id
                      AND i.status <> 'VOID'))
    AND y.decided_at IS NULL
    AND p.above IS NOT NULL AND p.billed IS NOT NULL
$$;

-- ─────────────────────────── The run (SS-5c.7) ───────────────────────────
-- generate_invoices, word for word 20261231130000's but the skip `unpaid` (the header gives the
-- diff): the month's run, the daily sweep and the admin's button skip an institute with an open
-- UNPAID exit, before anything else is decided for it (no first invoice, no top-up invoice, no ৳0
-- month recorded), in the quick look and again after the lock.
CREATE OR REPLACE FUNCTION generate_invoices(p_month date, p_issued_on date, p_ip text, p_admin uuid,
                                  p_actor public.platform_actor, p_cause text, p_first boolean,
                                  p_tenant uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := p_admin;
  -- A SYSTEM row's cause (SS-3.1), in its platform audit rows' details; none for ADMIN.
  v_cause jsonb := jsonb_strip_nulls(jsonb_build_object('cause', p_cause));
  v_period date := date_trunc('month', p_month)::date;
  r record;
  c record;
  m record;
  v_months int;
  -- A month's run over a self-serve institute's month the ledger settled already, its billing
  -- start later in the run's month (a first part month, or a full month whose start an admin
  -- moved into it): billed again as that month, by its row's days, a yearly plan's too (the
  -- review of #215, round 3, N-a).
  v_held boolean;
  -- The invoice's first day: the run's month (v_period), or a first invoice's billing start.
  v_start date;
  v_end date;
  -- A first invoice by days (SS-5a.6): the days it covers, of the days in its month.
  v_by_days boolean;
  v_days int;
  v_month_days int;
  v_active bigint;
  -- Which rule set v_active (the review of #217, round 1, N5): DAILY_AVERAGE or INVOICE_DAY for a
  -- self-serve institute (billing_advance_students), NULL for a platform-made one; kept with the
  -- invoice (students_rule).
  v_rule public.invoice_students_rule;
  -- The setting billed (SS-5a.14), its lines, and the past periods' catch-up lines and the
  -- ledger rows (tenant_billing_periods) it settles, with their first days (for the audit row).
  v_setting jsonb;
  v_lines jsonb;
  v_catch jsonb;
  v_settled uuid[];
  v_settled_starts jsonb;
  -- The ledger's row of the month this invoice bills, if it has one already (a voided month
  -- billed again): its baseline, its first day, paid setting and count (SS-5a.14).
  v_row_start date;
  v_row_setting jsonb;
  v_row_count int;
  v_row_caught uuid;
  -- The rule its first settlement's count came from (that invoice's students_rule; N5).
  v_row_rule public.invoice_students_rule;
  -- SF4's exception (below): a lapsed trial's voided first invoice, settled anew by its owner.
  v_resettle boolean;
  -- The active students the invoice's own lines bill: those counted now, or the row's.
  v_billed bigint;
  v_own bigint;
  v_subtotal bigint;
  v_discount bigint;
  v_total bigint;
  v_issued date;
  v_invoice uuid;
  v_reason text;
  v_created int := 0;
  v_skipped jsonb := '{}'::jsonb;
  -- The institutes a SYSTEM run skipped as `voided` (SS-3.3), in the run's order.
  v_voided jsonb := '[]'::jsonb;
  -- Self-serve step 5b (SS-5b.13): a lapsed trial's exit, and the deletion its first invoice
  -- holds.
  v_exit uuid;
  v_delete date;
  -- Self-serve step 5a-3 (SS-5a3.1): the ended months of the institute's years to top up now, with
  -- their lines (৳0 ones too: decided all the same), and a top-up invoice issued on its own.
  v_top jsonb;
  v_top_up uuid;
BEGIN
  -- The actor fits (SS-3.2): ADMIN for an admin, with no cause; SYSTEM for no admin and no ip,
  -- with a cause. Checked before anything is read or written.
  IF NOT coalesce((p_actor = 'ADMIN' AND p_admin IS NOT NULL AND p_cause IS NULL)
                  OR (p_actor = 'SYSTEM' AND p_admin IS NULL AND p_ip IS NULL
                      AND p_cause IS NOT NULL), false) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_ACTOR';
  END IF;
  -- The first invoices (SS-5a.7) are the system's alone, with no month and no issue date (each is
  -- issued today, from its own billing start); a month's run says which month, and bills every
  -- institute (one institute: first invoices only, SF7). Before anything is read.
  IF p_first IS NULL
     OR (p_first AND (p_actor IS DISTINCT FROM 'SYSTEM' OR p_month IS NOT NULL
                      OR p_issued_on IS NOT NULL))
     OR (NOT p_first AND p_tenant IS NOT NULL) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_ACTOR';
  END IF;
  -- READ COMMITTED only (SS-3.2, review round 2): each institute is locked, then read, which sees
  -- a change committed meanwhile only at that level (MD-31; as 20261129140500's seat guards). The
  -- API's transactions are READ COMMITTED and check it first. Not mapped by platformDbError: a
  -- server fault, a logged 500, never a 4xx (and not 40001: a retry cannot fix it).
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: invoices are generated under READ COMMITTED only';
  END IF;
  IF NOT p_first AND (p_month IS NULL
     OR v_period > (date_trunc('month', now() AT TIME ZONE 'Asia/Dhaka') + interval '1 month')::date) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_MONTH';
  END IF;
  IF p_issued_on IS NOT NULL
     AND (p_issued_on > (now() AT TIME ZONE 'Asia/Dhaka')::date
          OR p_issued_on < (now() AT TIME ZONE 'Asia/Dhaka')::date - 400) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_DATE';
  END IF;
  FOR r IN
    SELECT t.id, t.status, t.timezone, s.plan_name, s.pricing, s.minimum_paisa, s.flat_paisa,
           s.cycle, s.yearly_discount_percent, s.due_days, s.billing_starts_on,
           -- Self-serve step 5a: the marker, the institute's own today, and (first invoices only)
           -- an open TRIAL_LAPSED exit: a lapsed trial that subscribed (SS-5a.3), its owner's
           -- choice made after the lapse (subscribed_at; the review of #215, round 1, SF5): a
           -- plan a platform admin set on it is no subscription (`trial` or `suspended`).
           t.origin, (now() AT TIME ZONE t.timezone)::date AS today,
           p_first AND EXISTS (SELECT 1 FROM public.tenant_exits e
                               WHERE e.institute_id = t.id AND e.cancelled_at IS NULL
                                 AND e.kind = 'TRIAL_LAPSED'
                                 AND s.subscribed_at >= e.created_at) AS lapsed,
           -- Self-serve step 5c (SS-5c.7): an open UNPAID exit.
           EXISTS (SELECT 1 FROM public.tenant_exits e
                   WHERE e.institute_id = t.id AND e.cancelled_at IS NULL
                     AND e.kind = 'UNPAID') AS unpaid,
           -- Self-serve step 5a-3 (SS-5a3.6; the review of #219, round 1, M2): a first invoice's
           -- first day, its billing start; a yearly plan's from a 1st, past its ৳0 months (a year
           -- at ৳0 is a ৳0 month, and the year is tried again from the next 1st).
           CASE WHEN p_first AND s.cycle = 'YEARLY'
                     AND s.billing_starts_on = date_trunc('month', s.billing_starts_on)::date
                THEN public.billing_year_start(t.id, s.billing_starts_on)
                ELSE s.billing_starts_on END AS first_start
    FROM public.tenants t
    LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
    WHERE p_tenant IS NULL OR t.id = p_tenant
    ORDER BY t.created_at, t.id
  LOOP
    v_top := '[]'::jsonb;
    -- A quick look first (no lock): trial, suspended or without a plan is skipped at once.
    v_reason := CASE
      -- SYSTEM only (SS-5a.8): the system's runs bill self-serve institutes only; a platform-made
      -- one is billed by an admin's button, as before (SS-15). Never locked by them.
      WHEN p_actor = 'SYSTEM' AND r.origin IS DISTINCT FROM 'SELF_SERVE' THEN 'platformMade'
      -- Self-serve step 5c (SS-5c.7): an open UNPAID exit (read-only, or from tomorrow): no run
      -- bills it, a first invoice or a top-up neither, until the lift (which moves its billing
      -- start to its own day when that is in a later month than the last period billed).
      WHEN r.unpaid THEN 'unpaid'
      -- A first invoice (SS-5a.7): a subscriber with a plan whose billing has started by its own
      -- today, at most since the 1st of the month before (nothing older is billed by itself): a
      -- lapsed trial that subscribed (read-only), or an ACTIVE one, from its billing start to the
      -- end of that month (a start on the 1st: the whole month, or a yearly plan's year, the
      -- month's run's unless it ran before the subscription; whichever comes second finds the
      -- first's invoice).
      WHEN p_first THEN CASE
        WHEN r.plan_name IS NULL THEN 'noPlan'
        WHEN r.billing_starts_on IS NULL OR r.billing_starts_on > r.today THEN 'notStarted'
        WHEN r.first_start < (date_trunc('month', r.today) - interval '1 month')::date
          THEN 'old'
        WHEN r.lapsed AND r.status IN ('TRIAL', 'ARCHIVED') THEN NULL
        WHEN r.status = 'TRIAL' THEN 'trial'
        WHEN r.status <> 'ACTIVE' THEN 'suspended'
        -- Billed already (any live invoice over its days, or its month at ৳0): never locked
        -- again.
        WHEN EXISTS (SELECT 1 FROM public.platform_invoices i
                     WHERE i.tenant_id = r.id AND i.status <> 'VOID' AND NOT i.top_up
                       AND i.period_start <= CASE
                             WHEN r.cycle = 'YEARLY'
                                  AND r.billing_starts_on = date_trunc('month', r.billing_starts_on)::date
                               THEN (r.first_start + interval '12 months - 1 day')::date
                             ELSE (date_trunc('month', r.billing_starts_on)
                                   + interval '1 month - 1 day')::date END
                       AND i.period_end >= r.first_start)
             OR EXISTS (SELECT 1 FROM public.tenant_billing_periods b
                        WHERE b.tenant_id = r.id AND b.free_reason IS NOT NULL
                          AND b.period_end = (date_trunc('month', r.billing_starts_on)
                                              + interval '1 month - 1 day')::date)
             -- Self-serve step 5a-3 (SS-5a3.6): a yearly plan's months at ৳0 up to today's (its
             -- year at ৳0 this month; tried again from the next 1st).
             OR r.first_start > r.today
          THEN 'exists'
      END
      WHEN r.status = 'TRIAL' THEN 'trial'
      WHEN r.status <> 'ACTIVE' THEN 'suspended'
      WHEN r.plan_name IS NULL THEN 'noPlan'
    END;
    IF v_reason IS NULL THEN
      -- A candidate: lock it, then decide on its current state (a change committed meanwhile
      -- counts). The lock and the read are two statements: a plan save holds the institute's row
      -- without updating it, so a read in the locking statement would keep the snapshot taken
      -- before the wait and bill the old plan's pricing and minimum with the new module prices,
      -- which the next statements read (the review of 2c). For a package, the old package's names
      -- and modules with the new copy's bands.
      PERFORM 1 FROM public.tenants t WHERE t.id = r.id FOR NO KEY UPDATE;
      SELECT t.id, t.status, t.timezone, s.plan_name, s.pricing, s.minimum_paisa, s.flat_paisa,
             s.cycle, s.yearly_discount_percent, s.due_days, s.billing_starts_on,
             t.origin, (now() AT TIME ZONE t.timezone)::date AS today,
             p_first AND EXISTS (SELECT 1 FROM public.tenant_exits e
                                 WHERE e.institute_id = t.id AND e.cancelled_at IS NULL
                                   AND e.kind = 'TRIAL_LAPSED'
                                   AND s.subscribed_at >= e.created_at) AS lapsed,
             EXISTS (SELECT 1 FROM public.tenant_exits e
                     WHERE e.institute_id = t.id AND e.cancelled_at IS NULL
                       AND e.kind = 'UNPAID') AS unpaid,
             CASE WHEN p_first AND s.cycle = 'YEARLY'
                       AND s.billing_starts_on = date_trunc('month', s.billing_starts_on)::date
                  THEN public.billing_year_start(t.id, s.billing_starts_on)
                  ELSE s.billing_starts_on END AS first_start
      INTO c
      FROM public.tenants t
      LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
      WHERE t.id = r.id;
      IF p_first AND c.cycle = 'YEARLY'
         AND c.billing_starts_on = date_trunc('month', c.billing_starts_on)::date THEN
        -- A yearly plan from a 1st: its year at once, as the month's run bills it (no part month);
        -- since 5a-3 from the 1st after its ৳0 months (SS-5a3.6).
        v_months := 12;
        v_held := false;
        v_by_days := false;
        v_start := c.first_start;
        v_end := (v_start + interval '12 months - 1 day')::date;
      ELSIF p_first THEN
        -- The rest of the month billing starts in, one month on each line, by days (SS-5a.6); a
        -- yearly plan's too, at the monthly rate (SS-5a.7, the owner, 29 Dec 2026).
        v_months := 1;
        v_held := false;
        v_by_days := true;
        v_start := c.billing_starts_on;
        v_end := (date_trunc('month', v_start) + interval '1 month - 1 day')::date;
      ELSE
        -- A month the ledger settled (its row in the run's month, as the row lookup below finds
        -- it: a first part month, or a full month whose billing start an admin later moved into
        -- it), its billing start still later in that month: one month, whatever the
        -- cycle (a yearly plan's year starts on the next 1st, SS-5a.7), and its row's days, even
        -- after an admin moved the billing start within the month (the review of #215, round 3,
        -- N-a).
        v_held := coalesce(c.origin = 'SELF_SERVE'
                           AND c.billing_starts_on > v_period
                           AND c.billing_starts_on <= (v_period + interval '1 month - 1 day')::date
                           AND EXISTS (SELECT 1 FROM public.tenant_billing_periods b
                                       WHERE b.tenant_id = c.id
                                         AND b.period_start
                                             <= (v_period + interval '1 month - 1 day')::date
                                         AND b.period_end >= v_period), false);
        v_months := CASE WHEN c.cycle = 'YEARLY' AND NOT v_held THEN 12 ELSE 1 END;
        v_by_days := false;
        v_start := v_period;
        v_end := (v_period + make_interval(months => v_months) - interval '1 day')::date;
      END IF;
      v_reason := CASE
        WHEN p_actor = 'SYSTEM' AND c.origin IS DISTINCT FROM 'SELF_SERVE' THEN 'platformMade'
        WHEN c.unpaid THEN 'unpaid'
        WHEN p_first THEN CASE
          WHEN c.plan_name IS NULL THEN 'noPlan'
          WHEN c.billing_starts_on IS NULL OR c.billing_starts_on > c.today THEN 'notStarted'
          WHEN c.first_start < (date_trunc('month', c.today) - interval '1 month')::date
            THEN 'old'
          -- A yearly plan's months at ৳0 up to today's (SS-5a3.6): tried again from the next 1st.
          WHEN c.first_start > c.today THEN 'exists'
          WHEN c.lapsed AND c.status IN ('TRIAL', 'ARCHIVED') THEN NULL
          WHEN c.status = 'TRIAL' THEN 'trial'
          WHEN c.status <> 'ACTIVE' THEN 'suspended'
        END
        WHEN c.status = 'TRIAL' THEN 'trial'
        WHEN c.status <> 'ACTIVE' THEN 'suspended'
        WHEN c.plan_name IS NULL THEN 'noPlan'
        -- A billing start later in the run's month is not started, unless that first part month
        -- was settled already (v_held: the ledger holds that month): its invoice voided, it is
        -- billed again by its row's days, as the month's, at the row's baseline (the review of
        -- #215, round 2, S3: voided months are billed again by the button, SS-3.3; round 3, N-a:
        -- a yearly plan's too, and after a billing start moved within the month); a system run
        -- holds it as `voided` below.
        WHEN c.billing_starts_on IS NULL OR (c.billing_starts_on > v_period AND NOT v_held)
          THEN 'notStarted'
      END;
      -- Then the invoices over these days, for every run (v_start: the run's month, or the first
      -- invoice's billing start).
      v_reason := coalesce(v_reason, CASE
        WHEN EXISTS (SELECT 1 FROM public.platform_invoices i
                     WHERE i.tenant_id = c.id AND i.status <> 'VOID' AND NOT i.top_up
                       AND i.period_start <= v_end AND i.period_end >= v_start)
             -- A ledger period over these days at ৳0 is billed too, and final (SS-5a.14; the
             -- security review of #215, scan 5); a year never covers a month the ledger holds.
             OR EXISTS (SELECT 1 FROM public.tenant_billing_periods b
                        WHERE b.tenant_id = c.id AND (b.free_reason IS NOT NULL OR v_months = 12)
                          AND b.period_start <= v_end AND b.period_end >= v_start)
             -- Self-serve step 5a-3 (SS-5a3.6): so is a ৳0 month (a year at ৳0), and final. A
             -- top-up invoice (SS-5a3.7, above) bills no period of its own.
             OR EXISTS (SELECT 1 FROM public.tenant_billing_year_months y
                        WHERE y.tenant_id = c.id AND y.free_reason IS NOT NULL
                          AND y.month_start <= v_end
                          AND (y.month_start + interval '1 month - 1 day')::date >= v_start)
          THEN 'exists'
        -- Self-serve step 5a-3 (SS-5a3.5; the review of #219, round 1, M1): a month over these
        -- days whose top-up line is on a live invoice (its year voided since) is never billed
        -- again, by a year or a month: the admin voids that invoice first.
        WHEN EXISTS (SELECT 1 FROM public.tenant_billing_year_months y
                     JOIN public.platform_invoices i
                       ON i.tenant_id = y.tenant_id AND i.id = y.topped_up_by
                     WHERE y.tenant_id = c.id AND i.status <> 'VOID'
                       AND y.month_start <= v_end
                       AND (y.month_start + interval '1 month - 1 day')::date >= v_start)
          THEN 'toppedUp'
        -- SYSTEM only (SS-3.3): a VOID invoice over these months holds the institute until an
        -- admin bills it again: until a live invoice of it is created after the void by an
        -- admin's run (its INVOICE_ISSUE row, written with it, says ADMIN), never by a system
        -- run. That row is written in the invoice's own transaction, so it has the invoice's
        -- created_at (both now()), and names the institute, so the audit log's
        -- (target_tenant_id, created_at) index finds it. An ADMIN row with another created_at,
        -- such as one an admin's session writes through platform_audit naming a system-issued
        -- invoice, does not count (review round 3). Not for an owner's own choice (p_tenant; the
        -- review of #215, round 1, SF4): made now, it came after every void there is, and asks
        -- for the invoice again (a lapsed trial whose first invoice an admin voided may choose
        -- again, and stays read-only until it is issued); the daily sweep still holds.
        WHEN p_actor = 'SYSTEM' AND p_tenant IS NULL
             AND EXISTS (SELECT 1 FROM public.platform_invoices i
                         WHERE i.tenant_id = c.id AND i.status = 'VOID' AND NOT i.top_up
                           AND i.period_start <= v_end AND i.period_end >= v_start
                           AND NOT EXISTS (
                             SELECT 1 FROM public.platform_invoices l
                             JOIN public.platform_audit_logs a
                               ON a.target_tenant_id = c.id AND a.created_at > i.voided_at
                              AND a.created_at = l.created_at
                              AND a.action = 'INVOICE_ISSUE' AND a.entity = 'platform_invoice'
                              AND a.entity_id = l.id::text AND a.actor = 'ADMIN'
                             WHERE l.tenant_id = c.id AND l.status <> 'VOID' AND NOT l.top_up
                               AND l.created_at > i.voided_at)) THEN 'voided'
      END);
    END IF;
    IF v_reason IS NULL THEN
      -- The students an invoice bills (self-serve step 5a-2, the owner's decision of 30 Dec
      -- 2026): a self-serve institute's average daily active count over the month before the
      -- invoice's first day, or its students active now if more (billing_advance_students:
      -- SS-5a2.4 and the security scan of 30 Dec 2026); a platform-made one's students active
      -- now, as before (SS-5a2.6). One count for both (billing_active_students), the job's too.
      IF c.origin = 'SELF_SERVE' THEN
        SELECT a.students, a.rule INTO v_active, v_rule
        FROM public.billing_advance_students(c.id, v_start) a;
      ELSE
        v_active := public.billing_active_students(c.id);
        v_rule := NULL;
      END IF;
      -- The month's row in the ledger, if it was settled before (SS-5a.14): a voided month billed
      -- again (`exists` leaves no other). Its baseline is set once (the security review of #215,
      -- scans 4 and 5): it is billed at the row's stored setting, count and days. Else the
      -- setting in force now and the students counted above. One exception, an owner-confirmed
      -- decision (SF4, SS-5a.7: "an owner's new choice issues it again"): a lapsed trial whose
      -- first invoice an admin voided chooses again (p_tenant), and that choice is what its first
      -- invoice bills: the row is settled anew, only while its catch-up was never billed, so
      -- nothing was ever priced against the old baseline (a lapsed trial gets no other invoice).
      v_row_start := NULL;
      v_row_setting := NULL;
      v_row_count := NULL;
      v_row_caught := NULL;
      v_row_rule := NULL;
      IF c.origin = 'SELF_SERVE' AND v_months = 1 THEN
        SELECT b.period_start, b.setting, b.active_students, b.caught_up_by,
               (SELECT i.students_rule FROM public.platform_invoices i
                WHERE i.tenant_id = b.tenant_id AND i.id = b.invoice_id)
        INTO v_row_start, v_row_setting, v_row_count, v_row_caught, v_row_rule
        FROM public.tenant_billing_periods b
        WHERE b.tenant_id = c.id AND b.period_start <= v_end AND b.period_end >= v_start;
      END IF;
      v_resettle := v_row_setting IS NOT NULL AND p_tenant IS NOT NULL AND v_row_caught IS NULL;
      IF v_row_setting IS NOT NULL AND NOT v_resettle THEN
        v_setting := v_row_setting;
        v_billed := v_row_count;
        v_rule := v_row_rule;
        IF v_row_start <> v_start THEN -- its billing start moved since: the row's days still
          v_start := v_row_start;
          v_by_days := v_start <> date_trunc('month', v_start)::date;
        END IF;
      ELSE
        -- The month's lines of the setting in force now (SS-5a.14: its paid setting).
        v_setting := public.billing_setting(c.id);
        v_billed := v_active;
      END IF;
      v_lines := public.billing_setting_lines(v_setting, v_billed);
      IF v_lines IS NULL THEN
        v_reason := 'noPackage'; -- not possible through the plan's functions
      ELSE
        -- A first invoice (SS-5a.6): each line × its days ÷ the month's days, rounded to the
        -- paisa, half up (round() of a positive numeric), the MINIMUM line too.
        IF v_by_days THEN
          v_days := v_end - v_start + 1;
          v_month_days := extract(day FROM v_end)::int;
          SELECT coalesce(jsonb_agg(l.v || jsonb_build_object(
                            'amount', round((l.v->>'unit')::numeric
                                            * coalesce((l.v->>'active')::numeric, 1)
                                            * v_days / v_month_days)::bigint)
                          ORDER BY l.n), '[]'::jsonb)
          INTO v_lines FROM jsonb_array_elements(v_lines) WITH ORDINALITY AS l (v, n);
        END IF;
        -- A line's amount: its own (a first invoice's), else unit × students × months.
        SELECT coalesce(sum(coalesce((l->>'amount')::bigint,
                                     (l->>'unit')::bigint * coalesce((l->>'active')::bigint, 1)
                                       * v_months)), 0)
        INTO v_own FROM jsonb_array_elements(v_lines) l;
        -- The yearly discount (since self-serve step 5a-3 one helper, which prices a top-up's month
        -- too: SS-5a3.2).
        v_discount := CASE WHEN v_months = 12
                           THEN public.billing_yearly_discount(v_own, c.yearly_discount_percent)
                           ELSE 0 END;
        -- The past periods' catch-up (SS-5a.14), from the ledger: each over, not caught up, and
        -- billed (its invoice live, or at ৳0), but none over this invoice's own days; oldest
        -- first.
        -- Their invoices are locked after the institute, as above (a void waits, or is seen);
        -- the ledger is written under the institute's lock only. Priced at the period's own count
        -- only (the review of #215, round 2, MF1).
        v_catch := '[]'::jsonb;
        v_settled := '{}'::uuid[];
        v_settled_starts := '[]'::jsonb;
        IF c.origin = 'SELF_SERVE' THEN
          PERFORM 1 FROM public.platform_invoices i
          JOIN public.tenant_billing_periods b ON b.tenant_id = i.tenant_id AND b.invoice_id = i.id
          WHERE b.tenant_id = c.id AND b.caught_up_by IS NULL
            AND b.period_end < (now() AT TIME ZONE 'Asia/Dhaka')::date
            AND NOT (b.period_start <= v_end AND b.period_end >= v_start)
          ORDER BY i.period_start, i.id
          FOR UPDATE OF i;
          FOR m IN
            SELECT b.id, b.period_start, b.period_end, b.setting, b.active_students
            FROM public.tenant_billing_periods b
            WHERE b.tenant_id = c.id AND b.caught_up_by IS NULL
              AND b.period_end < (now() AT TIME ZONE 'Asia/Dhaka')::date
              AND NOT (b.period_start <= v_end AND b.period_end >= v_start)
              AND (b.invoice_id IS NULL
                   OR EXISTS (SELECT 1 FROM public.platform_invoices i
                              WHERE i.tenant_id = c.id AND i.id = b.invoice_id
                                AND i.status <> 'VOID'))
            ORDER BY b.period_end
          LOOP
            v_catch := v_catch || public.billing_catch_up(c.id, m.setting, m.period_start,
                                                          m.period_end, m.active_students);
            v_settled := v_settled || m.id;
            v_settled_starts := v_settled_starts || to_jsonb(m.period_start);
          END LOOP;
          SELECT coalesce(jsonb_agg(l.v || jsonb_build_object('sort', 909 + l.n) ORDER BY l.n),
                          '[]'::jsonb)
          INTO v_catch FROM jsonb_array_elements(v_catch) WITH ORDINALITY AS l (v, n);
          -- Self-serve step 5a-3 (SS-5a3.1, SS-5a3.3): the ended months of its years (a live
          -- yearly invoice's, or a ৳0 month) not decided yet, each at the yearly rate of one month;
          -- this invoice carries the lines above ৳0. Their years' invoices locked after the
          -- institute, as the periods' above (a void waits, or is seen).
          PERFORM 1 FROM public.platform_invoices i
          JOIN public.tenant_billing_year_months y
            ON y.tenant_id = i.tenant_id AND y.invoice_id = i.id
          WHERE y.tenant_id = c.id AND y.decided_at IS NULL
          ORDER BY i.period_start, i.id
          FOR UPDATE OF i;
          v_top := public.billing_year_top_ups(c.id);
          SELECT v_catch || coalesce(jsonb_agg(l.v || jsonb_build_object('sort', 1000 + l.n)
                                               ORDER BY l.n)
                                       FILTER (WHERE (l.v ->> 'amount')::bigint > 0),
                                     '[]'::jsonb)
          INTO v_catch FROM jsonb_array_elements(v_top) WITH ORDINALITY AS l (v, n);
        END IF;
        v_subtotal := v_own + (SELECT coalesce(sum((l->>'amount')::bigint), 0)
                               FROM jsonb_array_elements(v_catch) l);
        v_total := v_subtotal - v_discount;
        -- Self-serve step 5a-3 (SS-5a3.6; the review of #219, round 2, M-1): a year is at ৳0 by its
        -- own lines less its discount, whatever top-ups or catch-up it gathers: never billed for
        -- them alone, at ৳0 for twelve months. Its top-ups go on an invoice of their own (below);
        -- the catch-up waits for the next invoice written.
        IF v_total <= 0 OR (v_months = 12 AND v_own - v_discount <= 0) THEN
          v_reason := 'free';
        ELSIF v_subtotal > 2147483647
              OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_catch) l
                         WHERE (l->>'unit')::bigint > 2147483647) THEN
          v_reason := 'tooLarge'; -- a mistyped price: skip it, the others still get theirs
        END IF;
      END IF;
    END IF;
    IF v_reason IS NOT NULL THEN
      -- A period at ৳0 (SS-5a.14): a self-serve ACTIVE institute's month at ৳0 is billed all the
      -- same, in the ledger, at its paid setting and count, for its catch-up, and is final (never
      -- a lapsed trial, never a year). Its row if it has none. A voided month billed again (by the
      -- button, at its baseline) that comes to ৳0 (its own setting at ৳0, invoiced before for an
      -- earlier month's catch-up, which its void left billed) becomes a ৳0 row: final, and its
      -- own catch-up is still billed (the review of #215, round 2, N3). The catch-up of past
      -- periods waits for the next invoice written. (`free` is decided after the lock, so `c` is
      -- this institute's; nested, as plpgsql reads every field an expression names, and `c` is
      -- unset until a first candidate.)
      IF v_reason = 'free' THEN
        IF c.origin = 'SELF_SERVE' AND c.status = 'ACTIVE' AND v_months = 1 THEN
          INSERT INTO public.tenant_billing_periods AS b (id, tenant_id, period_start, period_end,
                                                          setting, active_students, free_reason)
          VALUES (gen_random_uuid(), c.id, v_start, v_end, v_setting, v_billed,
                  CASE WHEN v_billed = 0
                            AND coalesce(public.billing_setting_month(v_setting, 1), 0) > 0
                       THEN 'NO_STUDENTS' ELSE 'SETTING_FREE' END::public.free_period_reason)
          ON CONFLICT (tenant_id, period_end) DO UPDATE
            SET invoice_id = NULL, free_reason = excluded.free_reason, updated_at = now()
            WHERE b.invoice_id IS NOT NULL
              AND EXISTS (SELECT 1 FROM public.platform_invoices i
                          WHERE i.tenant_id = b.tenant_id AND i.id = b.invoice_id
                            AND i.status = 'VOID');
        END IF;
        -- Self-serve step 5a-3 (SS-5a3.3): the top-ups gathered, before a ৳0 month is recorded
        -- (below: it waits until it is over). All at ৳0: decided, none due. One above it (a year
        -- at ৳0 by its own lines, above; the review of #219, round 2, M-1): all on an invoice of
        -- their own (billing_top_up_invoice reads them again under its locks: the same months),
        -- counted as created.
        v_top_up := NULL;
        IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_top) AS t (v)
                   WHERE (t.v ->> 'amount')::bigint > 0) THEN
          v_top_up := public.billing_top_up_invoice(c.id, p_issued_on, p_ip, v_admin, p_actor,
                                                    p_cause);
        ELSE
          UPDATE public.tenant_billing_year_months y
          SET decided_at = now(), average_students = (t.v ->> 'students')::int,
              topped_up_by = NULL, updated_at = now()
          FROM jsonb_array_elements(v_top) AS t (v)
          WHERE y.tenant_id = c.id AND y.id = (t.v ->> 'row')::uuid;
        END IF;
        -- Self-serve step 5a-3 (SS-5a3.6; the review of #219, round 1, M2): a self-serve ACTIVE
        -- institute's year at ৳0 is a ৳0 month: its first month alone is recorded, with no
        -- invoice and the reason, at its setting and count: final, and topped up once it is over.
        -- The year is tried again from the next 1st, at that day's price and count. A month of a
        -- year voided before takes it, and is decided anew (its mark cleared; `toppedUp` above
        -- leaves none with a live line).
        IF c.origin = 'SELF_SERVE' AND c.status = 'ACTIVE' AND v_months = 12 THEN
          INSERT INTO public.tenant_billing_year_months AS y (id, tenant_id, month_start, setting,
                                                              active_students, discount_percent,
                                                              free_reason)
          VALUES (gen_random_uuid(), c.id, v_start, v_setting, v_billed,
                  c.yearly_discount_percent,
                  CASE WHEN v_billed = 0
                            AND coalesce(public.billing_setting_month(v_setting, 1), 0) > 0
                       THEN 'NO_STUDENTS' ELSE 'SETTING_FREE' END::public.free_period_reason)
          ON CONFLICT (tenant_id, month_start) DO UPDATE
            SET invoice_id = NULL, free_reason = excluded.free_reason, setting = excluded.setting,
                active_students = excluded.active_students,
                discount_percent = excluded.discount_percent, decided_at = NULL,
                average_students = NULL, topped_up_by = NULL, updated_at = now()
            WHERE y.invoice_id IS NOT NULL
              AND EXISTS (SELECT 1 FROM public.platform_invoices i
                          WHERE i.tenant_id = y.tenant_id AND i.id = y.invoice_id
                            AND i.status = 'VOID');
        END IF;
        IF v_top_up IS NOT NULL THEN
          v_created := v_created + 1;
          CONTINUE;
        END IF;
      END IF;
      -- Self-serve step 5a-3 (SS-5a3.3): an institute this run bills nothing for because its
      -- period is billed already (mid-year, its year's invoice covers it) or its first invoice is
      -- long past (the daily sweep) gets its ended yearly months' top-ups on an invoice of their
      -- own (billing_top_up_invoice locks the institute and checks it all again). A quick look
      -- first, with no lock. Counted as created.
      IF v_reason IN ('exists', 'old')
         AND EXISTS (SELECT 1 FROM public.tenant_billing_year_months y
                     WHERE y.tenant_id = r.id AND y.decided_at IS NULL
                       AND (y.month_start + interval '1 month - 1 day')::date
                           < (now() AT TIME ZONE 'Asia/Dhaka')::date) THEN
        v_top_up := public.billing_top_up_invoice(r.id, p_issued_on, p_ip, v_admin, p_actor,
                                                  p_cause);
        IF v_top_up IS NOT NULL THEN
          v_created := v_created + 1;
          CONTINUE;
        END IF;
      END IF;
      v_skipped := jsonb_set(v_skipped, ARRAY[v_reason],
                             to_jsonb(coalesce((v_skipped->>v_reason)::int, 0) + 1));
      IF v_reason = 'voided' THEN -- SYSTEM only (above)
        v_voided := v_voided || to_jsonb(c.id::text);
      END IF;
      CONTINUE;
    END IF;

    v_issued := coalesce(p_issued_on, (now() AT TIME ZONE c.timezone)::date);
    v_invoice := NULL;
    INSERT INTO public.platform_invoices (id, tenant_id, period_start, period_end, cycle,
                                          issued_on, due_on, total_paisa, students_rule)
    VALUES (gen_random_uuid(), c.id, v_start,
            v_end, CASE WHEN v_months = 12 THEN 'YEARLY' ELSE 'MONTHLY' END::public.billing_cycle,
            v_issued, v_issued + c.due_days, v_total, v_rule)
    ON CONFLICT (tenant_id, top_up, period_start) WHERE status <> 'VOID' DO NOTHING
    RETURNING id INTO v_invoice;
    IF v_invoice IS NULL THEN -- issued meanwhile by another admin
      v_skipped := jsonb_set(v_skipped, ARRAY['exists'],
                             to_jsonb(coalesce((v_skipped->>'exists')::int, 0) + 1));
      CONTINUE;
    END IF;
    -- Self-serve step 5b (SS-5b.13): a lapsed trial's first invoice holds its exit's deletion to
    -- no earlier than the invoice's due date + 30 days. Under the institute's lock, taken above;
    -- the exit locked, then read. A later date already is kept, and nothing is written.
    IF p_first AND c.lapsed THEN
      PERFORM 1 FROM public.tenant_exits e
      WHERE e.institute_id = c.id AND e.cancelled_at IS NULL AND e.kind = 'TRIAL_LAPSED'
        AND e.deleted_at IS NULL
      FOR UPDATE;
      SELECT e.id, e.delete_after INTO v_exit, v_delete
      FROM public.tenant_exits e
      WHERE e.institute_id = c.id AND e.cancelled_at IS NULL AND e.kind = 'TRIAL_LAPSED'
        AND e.deleted_at IS NULL;
      IF FOUND AND v_delete < v_issued + c.due_days + 30 THEN
        UPDATE public.tenant_exits
        SET delete_after = v_issued + c.due_days + 30, updated_at = now()
        WHERE id = v_exit;
        INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id,
                                                entity, entity_id, details, ip)
        VALUES (gen_random_uuid(), v_admin, p_actor, 'INSTITUTE_EXIT_DELETE_HELD', c.id,
                'tenant_exit', v_exit::text,
                jsonb_build_object('invoiceId', v_invoice, 'dueOn', v_issued + c.due_days,
                                   'from', v_delete, 'to', v_issued + c.due_days + 30) || v_cause,
                p_ip);
        INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                       old_values, new_values)
        VALUES (gen_random_uuid(), c.id, NULL, 'tenant_exit', v_exit, 'UPDATE',
                jsonb_build_object('deleteAfter', v_delete),
                jsonb_build_object('deleteAfter', v_issued + c.due_days + 30,
                                   'invoiceId', v_invoice)
                  || CASE WHEN p_actor = 'SYSTEM' THEN jsonb_build_object('via', 'system')
                          ELSE jsonb_build_object('via', 'platform', 'platformAdminId', v_admin)
                     END);
      END IF;
    END IF;
    -- A PACKAGE line keeps the count that picked its band (`students`) and names its package and
    -- band; every other line as in 2b.
    INSERT INTO public.platform_invoice_lines (id, tenant_id, invoice_id, kind, module_key,
                                               active_students, unit_paisa, months, amount_paisa,
                                               sort_order, package_name_bn, package_name_en,
                                               band_from_students, band_to_students)
    SELECT gen_random_uuid(), c.id, v_invoice, (l->>'kind')::public.invoice_line_kind,
           (l->>'module')::public.module_key,
           coalesce((l->>'active')::int, (l->>'students')::int), (l->>'unit')::int, v_months,
           coalesce((l->>'amount')::bigint,
                    (l->>'unit')::bigint * coalesce((l->>'active')::bigint, 1) * v_months)::int,
           (l->>'sort')::int, l->>'nameBn', l->>'nameEn', (l->>'from')::int, (l->>'to')::int
    FROM jsonb_array_elements(v_lines) l;
    IF v_discount > 0 THEN
      INSERT INTO public.platform_invoice_lines (id, tenant_id, invoice_id, kind, active_students,
                                                 unit_paisa, months, amount_paisa, sort_order)
      VALUES (gen_random_uuid(), c.id, v_invoice, 'DISCOUNT', NULL, 0, 12, -v_discount, 901);
    END IF;
    -- The catch-up (SS-5a.14): one month each, the students both settings were priced at; and
    -- since 5a-2 the count's true-up (SS-5a2.9), each line of its own kind.
    -- And since 5a-3 a yearly month's top-up (SS-5a3.1), with the count its year billed.
    INSERT INTO public.platform_invoice_lines (id, tenant_id, invoice_id, kind, active_students,
                                               unit_paisa, months, amount_paisa, sort_order,
                                               catch_up_from, catch_up_to, catch_up_setting,
                                               year_students)
    SELECT gen_random_uuid(), c.id, v_invoice, (l->>'kind')::public.invoice_line_kind,
           (l->>'students')::int,
           (l->>'unit')::int, 1, (l->>'amount')::int, (l->>'sort')::int,
           (l->>'catchUpFrom')::date, (l->>'catchUpTo')::date, l->'catchUpSetting',
           (l->>'yearStudents')::int
    FROM jsonb_array_elements(v_catch) l;
    -- The ledger (SS-5a.14): a self-serve institute's month (or part month) billed by this
    -- invoice, with its baseline. Its row if it has none; else (a voided month billed again) the
    -- row takes this invoice only: its baseline and its catch-up mark stay (`exists` above
    -- leaves no other row to meet). A year gets no row.
    IF c.origin = 'SELF_SERVE' AND v_months = 1 THEN
      INSERT INTO public.tenant_billing_periods (id, tenant_id, period_start, period_end,
                                                 setting, active_students, invoice_id)
      VALUES (gen_random_uuid(), c.id, v_start, v_end, v_setting, v_billed, v_invoice)
      ON CONFLICT (tenant_id, period_end) DO UPDATE
        SET invoice_id = excluded.invoice_id, updated_at = now();
      -- SF4's exception (above): the lapsed trial's own new choice is its first invoice's
      -- baseline (its catch-up never billed).
      IF v_resettle THEN
        UPDATE public.tenant_billing_periods
        SET period_start = v_start, setting = v_setting, active_students = v_billed,
            updated_at = now()
        WHERE tenant_id = c.id AND period_end = v_end AND caught_up_by IS NULL;
      END IF;
    END IF;
    -- Every past period gathered is caught up now, lines or not: never again (SS-5a.14). Under
    -- the institute's lock and the periods' invoices' locks, taken above.
    UPDATE public.tenant_billing_periods SET caught_up_by = v_invoice, updated_at = now()
    WHERE tenant_id = c.id AND id = ANY (v_settled) AND caught_up_by IS NULL;
    -- Self-serve step 5a-3 (SS-5a3.4): every yearly month gathered is decided now, its line on
    -- this invoice, or none due: never again (a void waives its line: SS-5a3.5). Under the
    -- institute's lock and its years' invoices' locks, taken above.
    UPDATE public.tenant_billing_year_months y
    SET decided_at = now(), average_students = (t.v ->> 'students')::int,
        topped_up_by = CASE WHEN (t.v ->> 'amount')::bigint > 0 THEN v_invoice END,
        updated_at = now()
    FROM jsonb_array_elements(v_top) AS t (v)
    WHERE y.tenant_id = c.id AND y.id = (t.v ->> 'row')::uuid;
    -- And a self-serve institute's year: its twelve months, at this invoice's baseline (its
    -- setting, count and discount), each topped up once it is over. A year voided before over them
    -- gives its months to this one, and they are decided anew against it (SS-5a3.5; the review of
    -- #219, round 1, M1): their marks cleared. None has a live line (`toppedUp` above), and none
    -- was gathered above (a voided year's months are not).
    IF c.origin = 'SELF_SERVE' AND v_months = 12 THEN
      INSERT INTO public.tenant_billing_year_months AS y (id, tenant_id, month_start, invoice_id,
                                                          setting, active_students,
                                                          discount_percent)
      SELECT gen_random_uuid(), c.id, (v_start + make_interval(months => k))::date, v_invoice,
             v_setting, v_billed, c.yearly_discount_percent
      FROM generate_series(0, 11) AS k
      ON CONFLICT (tenant_id, month_start) DO UPDATE
        SET invoice_id = excluded.invoice_id, free_reason = NULL, setting = excluded.setting,
            active_students = excluded.active_students,
            discount_percent = excluded.discount_percent, decided_at = NULL,
            average_students = NULL, topped_up_by = NULL, updated_at = now()
        WHERE y.invoice_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM public.platform_invoices i
                      WHERE i.tenant_id = y.tenant_id AND i.id = y.invoice_id
                        AND i.status = 'VOID');
    END IF;
    INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                            entity_id, details, ip)
    VALUES (gen_random_uuid(), v_admin, p_actor, 'INVOICE_ISSUE', c.id, 'platform_invoice',
            v_invoice::text,
            jsonb_build_object('periodStart', v_start, 'totalPaisa', v_total,
                               'issuedOn', v_issued, 'activeStudents', v_billed) || v_cause
              -- A first invoice by days (SS-5a.6): its last day and the days it covers.
              || CASE WHEN v_by_days
                      THEN jsonb_build_object('periodEnd', v_end, 'days', v_days,
                                              'monthDays', v_month_days)
                      ELSE '{}'::jsonb END
              -- The past periods it caught up (SS-5a.14): their first days, and what their
              -- lines came to.
              || CASE WHEN cardinality(v_settled) > 0
                      THEN jsonb_build_object(
                             'caughtUp', v_settled_starts,
                             'catchUpPaisa', (SELECT coalesce(sum((l->>'amount')::bigint), 0)
                                              FROM jsonb_array_elements(v_catch) l
                                              WHERE l->>'kind' <> 'YEAR_TOP_UP'))
                      ELSE '{}'::jsonb END
              -- The yearly months it topped up (5a-3, SS-5a3.3): their first days, and what their
              -- lines came to.
              || CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_catch) l
                                   WHERE l->>'kind' = 'YEAR_TOP_UP')
                      THEN jsonb_build_object(
                             'topUps', (SELECT jsonb_agg(l->'catchUpFrom' ORDER BY l->>'catchUpFrom')
                                        FROM jsonb_array_elements(v_catch) l
                                        WHERE l->>'kind' = 'YEAR_TOP_UP'),
                             'topUpPaisa', (SELECT sum((l->>'amount')::bigint)
                                            FROM jsonb_array_elements(v_catch) l
                                            WHERE l->>'kind' = 'YEAR_TOP_UP'))
                      ELSE '{}'::jsonb END,
            p_ip);
    INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                   new_values)
    VALUES (gen_random_uuid(), c.id, NULL, 'platform_invoice', v_invoice, 'CREATE',
            jsonb_build_object('periodStart', v_start, 'totalPaisa', v_total,
                               'issuedOn', v_issued)
              || CASE WHEN v_by_days THEN jsonb_build_object('periodEnd', v_end, 'days', v_days)
                      ELSE '{}'::jsonb END
              || CASE WHEN p_actor = 'SYSTEM' THEN jsonb_build_object('via', 'system')
                      ELSE jsonb_build_object('via', 'platform', 'platformAdminId', v_admin) END);
    v_created := v_created + 1;
  END LOOP;
  -- The run's row; the first invoices' (daily) only when they issued one.
  IF p_first AND v_created = 0 THEN
    RETURN jsonb_build_object('created', v_created, 'skipped', v_skipped);
  END IF;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, entity, details, ip)
  VALUES (gen_random_uuid(), v_admin, p_actor, 'INVOICES_GENERATE', 'platform_invoice',
          jsonb_build_object('month', v_period, 'issuedOn', p_issued_on, 'created', v_created,
                             'skipped', v_skipped) || v_cause
            -- SYSTEM only (SS-3.3): the ids of the institutes the run held, kept in its audit
            -- details (no page shows them yet: SS-3.7).
            || CASE WHEN p_actor = 'SYSTEM' THEN jsonb_build_object('voidedTenants', v_voided)
                    ELSE '{}'::jsonb END, p_ip);
  RETURN jsonb_build_object('created', v_created, 'skipped', v_skipped);
END $$;


-- ─────────────────────────── The invoice SMS (SS-5c.9) ───────────────────────────
-- At `p_at`, for every institute (p_tenant NULL) or one. Due: each open invoice (ISSUED: not PAID,
-- not VOID; what is left of a part payment) of a self-serve ACTIVE institute with no open exit,
-- with no PENDING claim on it, whose kind's days hold the institute's day of `p_at` (its time
-- zone), counted from its grace (billing_invoice_grace: from the day a back-dated invoice was
-- written, the review of #220, round 1, S2):
--   ISSUE    from the issue day to the day before the due day;
--   DUE      from the due day to the 6th day after it;
--   OVERDUE  from the 7th day after the due day to the day before the lapse day.
-- So each goes on its own day, or the next morning (an invoice issued after the day's run, a run
-- missed), but never on or after the next kind's day: a missed one is not caught up then. Each
-- due invoice's claim (invoice, kind) is inserted with ON CONFLICT DO NOTHING, and only the
-- claims inserted now are returned: a second run, a retry or a stalled job's re-run returns none.
-- A second instance's insert waits for the first's uncommitted claim and then does nothing; that
-- holds at READ COMMITTED only. The claims are inserted in one fixed order (the institute's
-- creation, its id, the invoice's creation, its id), so two runs at once wait, never deadlock. It
-- locks no institute and no invoice (a plain read, and no foreign key). No audit row: the claims
-- are the record; the job logs the counts. The phones: every ACTIVE OWNER's, as their staff
-- profile holds it, a Bangladeshi mobile only (as the trial reminders). The name and the language
-- are the institute's; the amount is what is left on the invoice; the due day is the one its grace
-- counts from; the read-only day is the institute's (the last SMS says it): the day after the
-- earliest lapse day of its ISSUED invoices, a waiting claim's among them (N1 of the same review:
-- an older invoice may lapse first).
-- Returns {"reminders": [{"tenantId", "invoiceId", "kind", "name", "locale", "duePaisa", "dueOn",
-- "readOnlyOn", "phones"}]}.
CREATE FUNCTION billing_invoice_reminders(p_at timestamptz, p_tenant uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v jsonb;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: invoice reminders are claimed under READ COMMITTED only';
  END IF;
  IF p_at IS NULL THEN
    RAISE EXCEPTION 'PLATFORM_BAD_DATE';
  END IF;
  WITH unpaid AS (
    SELECT t.id AS tenant_id, t.name, t.default_locale::text AS locale,
           t.created_at AS tenant_created, i.id AS invoice_id, i.created_at AS invoice_created,
           g.issue_on, g.due_on, g.lapse_on, i.total_paisa - i.paid_paisa AS due_paisa,
           min(g.lapse_on) OVER (PARTITION BY t.id) AS first_lapse_on,
           EXISTS (SELECT 1 FROM public.platform_payment_claims pc
                   WHERE pc.tenant_id = t.id AND pc.invoice_id = i.id
                     AND pc.status = 'PENDING') AS waiting,
           (p_at AT TIME ZONE t.timezone)::date AS today
    FROM public.tenants t
    JOIN public.platform_invoices i ON i.tenant_id = t.id AND i.status = 'ISSUED'
    CROSS JOIN LATERAL public.billing_invoice_grace(i.id) g
    WHERE t.origin = 'SELF_SERVE' AND t.status = 'ACTIVE'
      AND (p_tenant IS NULL OR t.id = p_tenant)
      AND NOT EXISTS (SELECT 1 FROM public.tenant_exits e
                      WHERE e.institute_id = t.id AND e.cancelled_at IS NULL)
  ), due AS (
    SELECT u.*,
           CASE WHEN u.today >= u.issue_on AND u.today < u.due_on THEN 'ISSUE'
                WHEN u.today >= u.due_on AND u.today < u.due_on + 7 THEN 'DUE'
                WHEN u.today >= u.due_on + 7 AND u.today < u.lapse_on THEN 'OVERDUE'
           END AS kind
    FROM unpaid u
    WHERE NOT u.waiting
  ), claimed AS (
    INSERT INTO public.platform_invoice_reminders (id, institute_id, invoice_id, kind)
    SELECT gen_random_uuid(), d.tenant_id, d.invoice_id, d.kind::public.invoice_reminder_kind
    FROM due d
    WHERE d.kind IS NOT NULL
    ORDER BY d.tenant_created, d.tenant_id, d.invoice_created, d.invoice_id
    ON CONFLICT (invoice_id, kind) DO NOTHING
    RETURNING invoice_id, kind
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'tenantId', d.tenant_id, 'invoiceId', d.invoice_id, 'kind', d.kind, 'name', d.name,
           'locale', d.locale, 'duePaisa', d.due_paisa, 'dueOn', d.due_on,
           'readOnlyOn', d.first_lapse_on + 1,
           'phones', (SELECT coalesce(jsonb_agg(DISTINCT sp.phone ORDER BY sp.phone), '[]'::jsonb)
                      FROM public.memberships m
                      JOIN public.staff_profiles sp
                        ON sp.tenant_id = m.tenant_id AND sp.user_id = m.user_id
                      WHERE m.tenant_id = d.tenant_id AND m.role = 'OWNER'
                        AND m.status = 'ACTIVE' AND sp.phone ~ '^\+8801[3-9][0-9]{8}$'))
         ORDER BY d.tenant_created, d.tenant_id, d.invoice_created, d.invoice_id), '[]'::jsonb)
  INTO v
  FROM claimed c
  JOIN due d ON d.invoice_id = c.invoice_id AND d.kind = c.kind::text;
  RETURN jsonb_build_object('reminders', v);
END $$;

REVOKE ALL ON FUNCTION billing_invoice_reminders(timestamptz, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_invoice_reminders(timestamptz, uuid) TO jantrik_platform;

-- No parameters and no session: the day's invoice SMS now, for every institute, for the daily
-- trial job (09:00 Dhaka, after the lapse and the lift).
CREATE FUNCTION platform_system_invoice_reminders() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: invoice reminders are claimed under READ COMMITTED only';
  END IF;
  RETURN public.billing_invoice_reminders(now(), NULL);
END $$;

REVOKE ALL ON FUNCTION platform_system_invoice_reminders() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_system_invoice_reminders() TO jantrik_platform_app;
ALTER FUNCTION platform_system_invoice_reminders() OWNER TO jantrik_platform;

-- ─────────────────────────── The institute list (SS-5c.11) ───────────────────────────
-- 20261228222100's, + `p_self_serve` UNPAID (those with an open UNPAID exit), and PAST_DELETE for
-- an UNPAID exit too (its delete_after before the institute's today: deletion stays an admin's,
-- SS-9, SS-10). Made again in place by its owner: the signature, its default, the grant and the
-- owner are kept.
SET ROLE jantrik_platform;
CREATE OR REPLACE FUNCTION platform_list_institutes(p_search text, p_type text, p_status text, p_plan text,
                                         p_trial_ended boolean, p_overdue boolean, p_offset int,
                                         p_limit int, p_self_serve text DEFAULT NULL)
RETURNS TABLE (id uuid, name text, slug text, type_key text, type_name_bn text, type_name_en text,
               status text, plan_name text, trial_ends_on date, created_at timestamptz,
               owner_name text, owner_name_bn text, owner_phone text, owner_status text,
               owner_invited_at timestamptz, active_students bigint, sms_this_month bigint,
               overdue_count bigint, overdue_paisa bigint, total bigint, origin text,
               exit_kind text, exit_delete_after date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  WITH q AS (
    SELECT CASE WHEN nullif(btrim(p_search), '') IS NULL THEN NULL
                ELSE '%' || replace(replace(replace(btrim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%'
           END AS pattern
  ), page AS (
    SELECT t.id, t.name, t.slug, it.key AS type_key, it.name_bn AS type_name_bn,
           it.name_en AS type_name_en, t.status::text AS status, s.plan_name, s.trial_ends_on,
           t.created_at, t.timezone, t.origin::text AS origin, x.kind::text AS exit_kind,
           x.delete_after AS exit_delete_after, count(*) OVER () AS total
    FROM public.tenants t
    JOIN public.institute_types it ON it.id = t.institute_type_id
    LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
    -- The open exit (at most one: tenant_exits_one_open), not purged.
    LEFT JOIN public.tenant_exits x
      ON x.institute_id = t.id AND x.cancelled_at IS NULL AND x.deleted_at IS NULL
    CROSS JOIN q
    WHERE public.app_current_platform_admin_id() IS NOT NULL
      AND (q.pattern IS NULL OR t.name ILIKE q.pattern OR t.slug ILIKE q.pattern)
      AND (p_type IS NULL OR it.key = p_type)
      AND (p_status IS NULL OR t.status::text = p_status)
      AND (p_plan IS NULL OR s.plan_name = p_plan)
      AND (NOT coalesce(p_trial_ended, false)
           OR (t.status = 'TRIAL' AND s.trial_ends_on < (now() AT TIME ZONE t.timezone)::date))
      AND (NOT coalesce(p_overdue, false)
           OR EXISTS (SELECT 1 FROM public.platform_invoices i
                      WHERE i.tenant_id = t.id AND i.status = 'ISSUED'
                        AND i.due_on < (now() AT TIME ZONE t.timezone)::date))
      AND (p_self_serve IS NULL
           OR (t.origin = 'SELF_SERVE'
               AND CASE p_self_serve
                     WHEN 'ALL' THEN true
                     WHEN 'TRIAL' THEN t.status = 'TRIAL'
                     WHEN 'LAPSED' THEN x.kind IS NOT DISTINCT FROM 'TRIAL_LAPSED'
                     WHEN 'UNPAID' THEN x.kind IS NOT DISTINCT FROM 'UNPAID'
                     WHEN 'PAST_DELETE' THEN coalesce(x.kind IN ('TRIAL_LAPSED', 'UNPAID'), false)
                       AND x.delete_after < (now() AT TIME ZONE t.timezone)::date
                     ELSE false
                   END))
    ORDER BY t.created_at DESC, t.id DESC
    OFFSET greatest(coalesce(p_offset, 0), 0)
    LIMIT least(greatest(coalesce(p_limit, 25), 1), 100)
  )
  SELECT p.id, p.name, p.slug, p.type_key, p.type_name_bn, p.type_name_en, p.status, p.plan_name,
         p.trial_ends_on, p.created_at, o.name, o.name_bn, o.phone, o.status, o.invited_at,
         (SELECT count(*) FROM public.students st
          WHERE st.tenant_id = p.id AND st.status = 'ACTIVE' AND st.deleted_at IS NULL),
         (SELECT count(*) FROM public.sms_logs l
          WHERE l.tenant_id = p.id AND l.status IN ('QUEUED', 'SENT')
            AND l.local_date >= date_trunc('month', now() AT TIME ZONE p.timezone)::date),
         b.overdue_count, b.overdue_paisa,
         p.total, p.origin, p.exit_kind, p.exit_delete_after
  FROM page p
  LEFT JOIN LATERAL (
    -- The owner shown: an active one first, else the latest invitation.
    SELECT sp.name, sp.name_bn, sp.phone, m.status::text AS status, m.invited_at
    FROM public.memberships m
    LEFT JOIN public.staff_profiles sp ON sp.tenant_id = m.tenant_id AND sp.user_id = m.user_id
    WHERE m.tenant_id = p.id AND m.role = 'OWNER'
    ORDER BY (m.status = 'ACTIVE') DESC, m.invited_at DESC NULLS LAST, m.created_at
    LIMIT 1
  ) o ON true
  CROSS JOIN LATERAL (
    SELECT count(*) AS overdue_count, coalesce(sum(i.total_paisa - i.paid_paisa), 0) AS overdue_paisa
    FROM public.platform_invoices i
    WHERE i.tenant_id = p.id AND i.status = 'ISSUED'
      AND i.due_on < (now() AT TIME ZONE p.timezone)::date
  ) b
  ORDER BY p.created_at DESC, p.id DESC
$$;
RESET ROLE;
