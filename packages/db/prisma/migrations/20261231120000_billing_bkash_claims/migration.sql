-- Paying by bKash, checked by hand (self-serve step 5b, docs/plans/self-serve-saas.md → "Part 4
-- as built: paying by bKash, checked by hand (5b)", SS-5b.1 to SS-5b.15; Tier C). After
-- 20261230120100_billing_student_days_trigger, which it does not change. The owner's decisions of
-- 29 Dec 2026: "Jantrik's bKash number goes in platform settings; nothing hard-coded. Payment
-- claims checked by hand by a platform admin. No real bKash. No prices in code." Every rule is
-- for self-serve institutes only (tenants.origin = SELF_SERVE).
--   * platform_settings.bkash_number (SS-5b.1): Jantrik's number, a mobile number (CHECK), NULL
--     until a platform admin sets it (no claim then); the app login reads it.
--     platform_set_bkash_number(number, ip): set or cleared, audited SETTINGS_BKASH_NUMBER.
--     platform_get_settings (made again by its owner): + bkashNumber.
--   * platform_payment_claims (SS-5b.2 to SS-5b.6): an owner's claim. A tenant table: forced RLS,
--     tenant_isolation; jantrik_app reads its own and inserts the owner's columns (a restrictive
--     policy: PENDING, by the person in the context; the trigger payment_claim_guard() checks
--     the rest first, under the app's RLS); jantrik_platform reads all and updates the decision's
--     columns (platform_read, platform_update), inside the definers only; nobody deletes. CHECKs:
--     the TrxID, the sender, the amount, each status with its fields. Partial uniques: a TrxID
--     once over waiting and approved claims (any institute), one waiting claim per invoice.
--     platform_payments gains a unique (tenant_id, id) for the claim's composite foreign key.
--   * billing_record_payment(invoice, amount, method, reference, paid on, ip, admin): the payment
--     form's SQL (20261023010000's platform_record_payment), now shared with the approval, and
--     (SS-5b.9) for a self-serve institute only, a bKash reference must be a TrxID as typed
--     (trimmed and upper-cased, 8 to 12 capitals and digits, stored so) and is refused when a
--     bKash payment of another institute, or of the same invoice, holds it already (under an
--     advisory lock on it; one Send Money may cover two of its own invoices by the form; a
--     platform-made institute keeps the form as before), and (SS-5b.11) the lift when the
--     invoice becomes PAID. It now locks the institute first, then the invoice (as the
--     billing does). An invoker, pinned, EXECUTE for jantrik_platform only; its callers pinned in
--     schema-safety.test.ts. platform_record_payment (made again by its owner: same signature,
--     grants and refusals) calls it with the session's admin.
--   * platform_list_payment_claims, platform_approve_payment_claim, platform_reject_payment_claim
--     (SS-5b.7, SS-5b.8, SS-5b.10): session definers of jantrik_platform, audited both sides.
--   * billing_lift(institute) (SS-5b.11, SS-5b.12): a self-serve institute with an open
--     TRIAL_LAPSED exit, chosen after the lapse, and a paid invoice issued after it: the exit
--     cancelled by SYSTEM (no admin), the institute's access back (the status it had before the
--     exit, ACTIVE for a TRIAL; an admin's suspension stays), the billing start moved to the lift's
--     day when that is in a later month than the paid invoice's period; audited SYSTEM with the
--     cause INVOICE_PAID both sides; idempotent. An invoker, pinned, EXECUTE for jantrik_platform
--     only; run by billing_record_payment and platform_system_lift() (a SYSTEM definer, no
--     session: the daily trial job's safety net). Step 5c extends it with the UNPAID exit.
--   * tenant_exits: the CHECK tenant_exits_cancelled lets a system exit be cancelled with no
--     admin (an admin's exit still needs one); jantrik_platform may update delete_after.
--   * generate_invoices (made again: CREATE OR REPLACE, same signature, owner and grants): word
--     for word 20261230120000's but the deletion a lapsed trial's first invoice holds (SS-5b.13).
--     To check, from packages/db/prisma/migrations:
--       diff <(sed -n '/^CREATE OR REPLACE FUNCTION generate_invoices(/,/^END \$\$;/p' \
--              20261230120000_billing_student_days/migration.sql) \
--            <(sed -n '/^CREATE OR REPLACE FUNCTION generate_invoices(/,/^END \$\$;/p' \
--              20261231120000_billing_bkash_claims/migration.sql)
--     shows only the two declarations (v_exit, v_delete) and the hold's block after the invoice's
--     insert.
-- Every definer pins search_path with pg_temp last, names its tables with `public.`, and is
-- granted before OWNER TO (docs/database.md → definer rules). No new role, no new queue, no
-- network call (no bKash API in this step).

-- CreateEnum
CREATE TYPE "payment_claim_status" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterTable
ALTER TABLE "platform_settings" ADD COLUMN     "bkash_number" TEXT;

-- CreateTable
CREATE TABLE "platform_payment_claims" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "trx_id" TEXT NOT NULL,
    "sender_number" TEXT NOT NULL,
    "amount_paisa" INTEGER NOT NULL,
    "status" "payment_claim_status" NOT NULL DEFAULT 'PENDING',
    "reject_reason" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "payment_id" UUID,

    CONSTRAINT "platform_payment_claims_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "platform_payment_claims_tenant_id_invoice_id_created_at_idx" ON "platform_payment_claims"("tenant_id", "invoice_id", "created_at");

-- CreateIndex
CREATE INDEX "platform_payment_claims_status_created_at_idx" ON "platform_payment_claims"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "platform_payment_claims_trx_once" ON "platform_payment_claims"("trx_id") WHERE (status <> 'REJECTED'::payment_claim_status);

-- CreateIndex
CREATE UNIQUE INDEX "platform_payment_claims_one_waiting" ON "platform_payment_claims"("tenant_id", "invoice_id") WHERE (status = 'PENDING'::payment_claim_status);

-- CreateIndex
CREATE UNIQUE INDEX "platform_payments_tenant_id_id_key" ON "platform_payments"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "platform_payment_claims" ADD CONSTRAINT "platform_payment_claims_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_payment_claims" ADD CONSTRAINT "platform_payment_claims_tenant_id_invoice_id_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "platform_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_payment_claims" ADD CONSTRAINT "platform_payment_claims_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_payment_claims" ADD CONSTRAINT "platform_payment_claims_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "platform_admins"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_payment_claims" ADD CONSTRAINT "platform_payment_claims_tenant_id_payment_id_fkey" FOREIGN KEY ("tenant_id", "payment_id") REFERENCES "platform_payments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ─────────────────────────── Jantrik's bKash number (SS-5b.1) ───────────────────────────
ALTER TABLE platform_settings
  ADD CONSTRAINT platform_settings_bkash_number CHECK (bkash_number ~ '^\+8801[3-9][0-9]{8}$');
-- The owner's page shows it, and the claim's trigger checks it is set (as the app login).
GRANT SELECT (bkash_number) ON platform_settings TO jantrik_app;

-- Set (a mobile number, trimmed) or cleared (NULL or blank: claims close again), audited with
-- the number before and after. Only a change is written. The settings row's "last changed" stays
-- the SMS rate's and the minimum's (the audit log has this one's), as for the trial settings.
CREATE FUNCTION platform_set_bkash_number(p_number text, p_ip text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_new text := nullif(btrim(p_number), '');
  v_old text;
BEGIN
  IF v_new IS NOT NULL AND v_new !~ '^\+8801[3-9][0-9]{8}$' THEN
    RAISE EXCEPTION 'PLATFORM_BAD_BKASH_NUMBER';
  END IF;
  SELECT bkash_number INTO v_old FROM public.platform_settings WHERE id = 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_SETTINGS_MISSING'; END IF;
  IF v_old IS NOT DISTINCT FROM v_new THEN
    RETURN;
  END IF;
  UPDATE public.platform_settings SET bkash_number = v_new WHERE id = 1;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, entity, entity_id, details,
                                          ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'SETTINGS_BKASH_NUMBER', 'platform_settings', '1',
          jsonb_build_object('from', v_old, 'to', v_new), p_ip);
END $$;

REVOKE ALL ON FUNCTION platform_set_bkash_number(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_set_bkash_number(text, text) TO jantrik_platform_app;
ALTER FUNCTION platform_set_bkash_number(text, text) OWNER TO jantrik_platform;

-- platform_get_settings, word for word 20261228222100's but bkashNumber; made again by its owner.
SET ROLE jantrik_platform;
CREATE OR REPLACE FUNCTION platform_get_settings() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT jsonb_build_object(
    'smsCostPerSegmentPaisa', s.sms_cost_per_segment_paisa,
    'monthlyMinimumPaisa', s.monthly_minimum_paisa,
    'billingModels', s.billing_models,
    'trialDays', s.trial_days,
    'trialSmsDailyCap', s.trial_sms_daily_cap,
    'bkashNumber', s.bkash_number,
    'updatedAt', s.updated_at, 'updatedBy', a.name,
    'modulePrices', (SELECT jsonb_agg(jsonb_build_object('module', k.key,
                                                         'unitPaisa', coalesce(p.unit_paisa, 0),
                                                         'updatedAt',
                                                           CASE WHEN p.updated_by_id IS NULL
                                                                THEN NULL ELSE p.updated_at END,
                                                         'updatedBy', pa.name)
                                      ORDER BY k.key)
                     FROM unnest(enum_range(NULL::public.module_key)) AS k (key)
                     LEFT JOIN public.platform_module_prices p ON p.module_key = k.key
                     LEFT JOIN public.platform_admins pa ON pa.id = p.updated_by_id))
  FROM public.platform_settings s
  LEFT JOIN public.platform_admins a ON a.id = s.updated_by_id
  WHERE s.id = 1 AND public.app_current_platform_admin_id() IS NOT NULL
$$;
RESET ROLE;

-- ─────────────────────────── The claim (SS-5b.2 to SS-5b.6) ───────────────────────────
ALTER TABLE platform_payment_claims
  -- bKash's TrxID, trimmed and upper-cased by the trigger: 8 to 12 capitals and digits (bKash's
  -- are 10 today; default, owner to confirm).
  ADD CONSTRAINT platform_payment_claims_trx_id CHECK (trx_id ~ '^[A-Z0-9]{8,12}$'),
  ADD CONSTRAINT platform_payment_claims_sender_number
    CHECK (sender_number ~ '^\+8801[3-9][0-9]{8}$'),
  ADD CONSTRAINT platform_payment_claims_amount CHECK (amount_paisa > 0),
  -- Each status with its own fields: waiting, no decision; approved, its admin, time and payment;
  -- rejected, its admin, time and a reason of 3 to 500 characters.
  ADD CONSTRAINT platform_payment_claims_decision CHECK (
    (status = 'PENDING' AND decided_by IS NULL AND decided_at IS NULL AND payment_id IS NULL
     AND reject_reason IS NULL)
    OR (status = 'APPROVED' AND decided_by IS NOT NULL AND decided_at IS NOT NULL
        AND payment_id IS NOT NULL AND reject_reason IS NULL)
    OR (status = 'REJECTED' AND decided_by IS NOT NULL AND decided_at IS NOT NULL
        AND payment_id IS NULL AND reject_reason IS NOT NULL
        AND char_length(btrim(reject_reason)) BETWEEN 3 AND 500));

ALTER TABLE platform_payment_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_payment_claims FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON platform_payment_claims
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));
-- The app login inserts a waiting claim, by the person in its context only.
CREATE POLICY app_claim_insert ON platform_payment_claims AS RESTRICTIVE FOR INSERT
  TO jantrik_app
  WITH CHECK (status = 'PENDING' AND created_by = (SELECT app_current_user_id()));
-- The platform's list and decisions (its definers).
CREATE POLICY platform_read ON platform_payment_claims FOR SELECT TO jantrik_platform
  USING (true);
CREATE POLICY platform_update ON platform_payment_claims FOR UPDATE TO jantrik_platform
  USING (true) WITH CHECK (true);
GRANT SELECT ON platform_payment_claims TO jantrik_app;
GRANT INSERT (id, tenant_id, invoice_id, trx_id, sender_number, amount_paisa, created_by)
  ON platform_payment_claims TO jantrik_app;
GRANT SELECT ON platform_payment_claims TO jantrik_platform;
GRANT UPDATE (status, reject_reason, decided_by, decided_at, payment_id)
  ON platform_payment_claims TO jantrik_platform;

-- Before each claim is written, as the caller (the app login, under its RLS): the TrxID trimmed
-- and upper-cased, the sender's number trimmed; then, in order, refused with
--   * CLAIM_NOT_OWNER: the claimant is not the person in the context (the restrictive policy
--     checks it too), or not an ACTIVE OWNER of the institute;
--   * CLAIM_NOT_OPEN: Jantrik's bKash number is not set;
--   * CLAIM_CLOSED: the institute is not self-serve (platform-made: the payment form only);
--   * CLAIM_NOT_FOUND: no such invoice of the institute (the foreign key would refuse it too);
--   * CLAIM_INVOICE_CLOSED: the invoice is not open (PAID or VOID);
--   * CLAIM_BAD_AMOUNT: below ৳0.01 or above what is due on it now (SS-5b.2, default).
-- Then the policies and the CHECKs. The invoice is read, not locked (the review of #218, round 1,
-- N5): a claim may be written PENDING on an invoice a payment made PAID meanwhile; the platform's
-- list shows the invoice paid and offers only Reject. A TrxID already recorded by the payment
-- form is not looked for here (N6): the app login reads its own institute's payments only, and
-- no right is added for it. The approval refuses it (PLATFORM_BKASH_REFERENCE_USED) whatever
-- institute or invoice holds it, the claim's own institute's other invoices included.
CREATE FUNCTION payment_claim_guard() RETURNS trigger
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_status public.invoice_status;
  v_due bigint;
BEGIN
  NEW.trx_id := upper(btrim(NEW.trx_id));
  NEW.sender_number := btrim(NEW.sender_number);
  IF NEW.created_by IS DISTINCT FROM (SELECT public.app_current_user_id())
     OR NOT EXISTS (SELECT 1 FROM public.memberships m
                    WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.created_by
                      AND m.role = 'OWNER' AND m.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'CLAIM_NOT_OWNER';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.platform_settings s WHERE s.bkash_number IS NOT NULL) THEN
    RAISE EXCEPTION 'CLAIM_NOT_OPEN';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tenants t
                 WHERE t.id = NEW.tenant_id AND t.origin = 'SELF_SERVE') THEN
    RAISE EXCEPTION 'CLAIM_CLOSED';
  END IF;
  SELECT i.status, i.total_paisa - i.paid_paisa INTO v_status, v_due
  FROM public.platform_invoices i
  WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.invoice_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM_NOT_FOUND'; END IF;
  IF v_status <> 'ISSUED' THEN RAISE EXCEPTION 'CLAIM_INVOICE_CLOSED'; END IF;
  IF NEW.amount_paisa IS NULL OR NEW.amount_paisa < 1 OR NEW.amount_paisa > v_due THEN
    RAISE EXCEPTION 'CLAIM_BAD_AMOUNT';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION payment_claim_guard() FROM PUBLIC;
CREATE TRIGGER platform_payment_claims_guard BEFORE INSERT ON platform_payment_claims
  FOR EACH ROW EXECUTE FUNCTION payment_claim_guard();

-- ─────────────────────────── The exits (SS-5b.11, SS-5b.13) ───────────────────────────
-- A system exit (TRIAL_LAPSED, step 5c's UNPAID) may be cancelled by the system, naming no
-- admin; an admin's exit is still cancelled by an admin (platform_cancel_exit).
ALTER TABLE tenant_exits DROP CONSTRAINT tenant_exits_cancelled;
ALTER TABLE tenant_exits ADD CONSTRAINT tenant_exits_cancelled CHECK (
  (cancelled_at IS NULL) = (cancel_reason IS NULL)
  AND (cancelled_by IS NULL OR cancelled_at IS NOT NULL)
  AND (cancelled_at IS NULL OR cancelled_by IS NOT NULL OR kind <> 'ADMIN')
  AND (cancel_reason IS NULL OR char_length(btrim(cancel_reason)) BETWEEN 3 AND 500));
-- The deletion a lapsed trial's first invoice holds (generate_invoices, as jantrik_platform).
GRANT UPDATE (delete_after) ON tenant_exits TO jantrik_platform;

-- ─────────────────────────── The lift (SS-5b.11, SS-5b.12) ───────────────────────────
-- Lift a lapsed trial whose first invoice is paid: the institute locked, then read. Nothing (false)
-- unless it is self-serve (not deleted), its open exit is TRIAL_LAPSED (not purged), its owner
-- chose after the lapse (subscribed_at, SS-5a.3) and an invoice issued since the lapse is PAID.
-- Then, as SYSTEM (no admin, no ip): the exit cancelled ("The first invoice was paid.", no
-- cancelled_by); the institute's access back: from read-only, the status it had, but ACTIVE for a
-- TRIAL (a TRIAL would lapse again); a TRIAL the API had not moved yet, ACTIVE; any other status
-- kept (an admin's suspension stays). The billing start (SS-5b.12): moved to the lift's day (the
-- institute's own) when that day is in a later month than the paid invoice's period, so the daily
-- sweep bills the rest of that month by days; the months between were read-only and are not
-- billed. No setting history row (billing_record_setting): nothing priced changed. Audited
-- INSTITUTE_EXIT_CANCELLED with the cause INVOICE_PAID, both sides. Idempotent: a second call
-- finds no open exit. READ COMMITTED only. Step 5c adds the UNPAID exit here.
CREATE FUNCTION billing_lift(p_tenant uuid) RETURNS boolean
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
  IF NOT FOUND OR v_exit.kind IS DISTINCT FROM 'TRIAL_LAPSED' OR v_exit.deleted_at IS NOT NULL
     OR c.subscribed_at IS NULL OR c.subscribed_at < v_exit.created_at THEN
    RETURN false;
  END IF;
  SELECT i.id, i.period_end INTO v_invoice, v_paid_end
  FROM public.platform_invoices i
  WHERE i.tenant_id = p_tenant AND i.status = 'PAID' AND i.created_at >= v_exit.created_at
  ORDER BY i.period_end DESC, i.created_at DESC
  LIMIT 1;
  IF v_invoice IS NULL THEN
    RETURN false;
  END IF;
  v_today := (now() AT TIME ZONE c.timezone)::date;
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
  IF date_trunc('month', v_today) > date_trunc('month', v_paid_end) THEN
    UPDATE public.tenant_subscriptions SET billing_starts_on = v_today, updated_at = now()
    WHERE tenant_id = p_tenant;
    v_moved := jsonb_build_object('billingStartsOn',
                                  jsonb_build_object('from', c.billing_starts_on, 'to', v_today));
  END IF;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), NULL, 'SYSTEM', 'INSTITUTE_EXIT_CANCELLED', p_tenant, 'tenant_exit',
          v_exit.id::text,
          jsonb_build_object('cause', 'INVOICE_PAID', 'reason', v_reason, 'from', c.status,
                             'to', v_new, 'invoiceId', v_invoice) || v_moved, NULL);
  INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                 old_values, new_values)
  VALUES (gen_random_uuid(), p_tenant, NULL, 'tenant_exit', v_exit.id, 'UPDATE',
          jsonb_build_object('status', c.status),
          jsonb_build_object('cancelled', true, 'status', v_new, 'reason', v_reason,
                             'invoiceId', v_invoice, 'via', 'system') || v_moved);
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION billing_lift(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_lift(uuid) TO jantrik_platform;

-- The safety net (SS-5b.11): every self-serve institute the lift fits, for the daily trial job (a
-- payment recorded while the previous release ran, during the deploy, was not lifted). A quick
-- look with no lock; billing_lift locks each and checks it all again. No parameters and no
-- session. Returns {"lifted": [tenant ids]}.
CREATE FUNCTION platform_system_lift() RETURNS jsonb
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
                              AND e.kind = 'TRIAL_LAPSED' AND e.deleted_at IS NULL
    WHERE t.origin = 'SELF_SERVE'
      AND EXISTS (SELECT 1 FROM public.platform_invoices i
                  WHERE i.tenant_id = t.id AND i.status = 'PAID'
                    AND i.created_at >= e.created_at)
    ORDER BY t.created_at, t.id
  LOOP
    IF public.billing_lift(r.id) THEN
      v_lifted := v_lifted || to_jsonb(r.id::text);
    END IF;
  END LOOP;
  RETURN jsonb_build_object('lifted', v_lifted);
END $$;

REVOKE ALL ON FUNCTION platform_system_lift() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_system_lift() TO jantrik_platform_app;
ALTER FUNCTION platform_system_lift() OWNER TO jantrik_platform;

-- ─────────────────────────── The payment (SS-5b.8, SS-5b.9) ───────────────────────────
-- A payment (part or all of what is left), by the payment form or an approved claim: the SQL of
-- 20261023010000's platform_record_payment, by `p_admin`. Lock, then read: the institute FOR NO
-- KEY UPDATE first (as the billing and the lift take it), then the invoice FOR UPDATE. The same
-- refusals: PLATFORM_NOT_FOUND, PLATFORM_INVOICE_CLOSED (not ISSUED), PLATFORM_BAD_AMOUNT (below
-- 1 paisa or above what is left), PLATFORM_BAD_DATE (after the institute's today or more than
-- 366 days before the issue). The reference is stored as typed, trimmed (as before), but for a
-- self-serve institute's bKash payment (SS-5b.9; default, owner to confirm; the review of #218,
-- round 1, M1, and the security reviews of b32a06a1 and of its follow-up):
--   * it must be a TrxID as it stands, trimmed and upper-cased: 8 to 12 capitals and digits, the
--     claim's own CHECK, with nothing around or inside it (PLATFORM_BKASH_REFERENCE_SHAPE): every
--     bKash transfer has one, and words, spaces or dashes would let one TrxID pass as another;
--     it is stored that way, so the stored reference is its own key;
--   * it is refused (PLATFORM_BKASH_REFERENCE_USED) when a bKash payment with the same key is on
--     another institute's invoice or on this invoice; another invoice of the same institute may
--     hold it (one Send Money over two invoices, by the form; an approval refuses any holder,
--     below). A stored reference holds the key when its letters and digits, upper-cased, are the
--     key (an older payment may hold spaces or dashes), or when the key is a whole word in it
--     (`TrxID: ABC1234567`, typed on a platform-made institute or before this step); the key is
--     8 to 12 letters and digits, so it is safe in the pattern.
-- Checked under a transaction advisory lock on the key, taken last, so two payments with it at
-- once are one and a refusal: a function's check, not a unique index, since older payments may
-- hold a reference twice. A platform-made institute's payment is not checked (every rule of this
-- step is for self-serve institutes only). Audited PAYMENT_RECORD both sides, as before. Once the
-- invoice is PAID, the lift (billing_lift) in the same transaction. Returns the
-- payment's id. READ COMMITTED only.
CREATE FUNCTION billing_record_payment(p_invoice_id uuid, p_amount_paisa int, p_method text,
                                       p_reference text, p_paid_on date, p_ip text, p_admin uuid)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_tenant uuid;
  v_inv public.platform_invoices%ROWTYPE;
  v_tz text;
  v_origin public.tenant_origin;
  v_reference text := nullif(btrim(p_reference), '');
  v_key text;
  v_payment uuid := gen_random_uuid();
  v_paid int;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: payments are recorded under READ COMMITTED only';
  END IF;
  IF p_admin IS NULL THEN
    RAISE EXCEPTION 'PLATFORM_BAD_ACTOR';
  END IF;
  SELECT i.tenant_id INTO v_tenant FROM public.platform_invoices i WHERE i.id = p_invoice_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  PERFORM 1 FROM public.tenants t WHERE t.id = v_tenant FOR NO KEY UPDATE;
  SELECT * INTO v_inv FROM public.platform_invoices WHERE id = p_invoice_id FOR UPDATE;
  IF v_inv.status <> 'ISSUED' THEN RAISE EXCEPTION 'PLATFORM_INVOICE_CLOSED'; END IF;
  IF p_amount_paisa IS NULL OR p_amount_paisa < 1
     OR p_amount_paisa > v_inv.total_paisa - v_inv.paid_paisa THEN
    RAISE EXCEPTION 'PLATFORM_BAD_AMOUNT';
  END IF;
  SELECT timezone, origin INTO v_tz, v_origin FROM public.tenants WHERE id = v_inv.tenant_id;
  IF p_paid_on IS NULL OR p_paid_on > (now() AT TIME ZONE v_tz)::date
     OR p_paid_on < v_inv.issued_on - 366 THEN
    RAISE EXCEPTION 'PLATFORM_BAD_DATE';
  END IF;
  IF p_method = 'BKASH' AND v_origin = 'SELF_SERVE' THEN
    v_key := upper(coalesce(v_reference, ''));
    IF v_key !~ '^[A-Z0-9]{8,12}$' THEN
      RAISE EXCEPTION 'PLATFORM_BKASH_REFERENCE_SHAPE';
    END IF;
    v_reference := v_key;
    PERFORM pg_advisory_xact_lock(hashtextextended('platform_payments.bkash:' || v_key, 0));
    IF EXISTS (SELECT 1 FROM public.platform_payments p
               WHERE p.method = 'BKASH'
                 AND (upper(regexp_replace(coalesce(p.reference, ''), '[^A-Za-z0-9]', '', 'g'))
                        = v_key
                      OR p.reference ~* ('(^|[^A-Za-z0-9])' || v_key || '([^A-Za-z0-9]|$)'))
                 AND (p.tenant_id <> v_inv.tenant_id OR p.invoice_id = v_inv.id)) THEN
      RAISE EXCEPTION 'PLATFORM_BKASH_REFERENCE_USED';
    END IF;
  END IF;
  INSERT INTO public.platform_payments (id, tenant_id, invoice_id, amount_paisa, method,
                                        reference, paid_on, recorded_by_id)
  VALUES (v_payment, v_inv.tenant_id, v_inv.id, p_amount_paisa, p_method::public.payment_method,
          v_reference, p_paid_on, p_admin);
  v_paid := v_inv.paid_paisa + p_amount_paisa;
  UPDATE public.platform_invoices
  SET paid_paisa = v_paid,
      status = CASE WHEN v_paid = total_paisa THEN 'PAID'::public.invoice_status ELSE status END,
      updated_at = now()
  WHERE id = v_inv.id;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), p_admin, 'ADMIN', 'PAYMENT_RECORD', v_inv.tenant_id,
          'platform_invoice', v_inv.id::text,
          jsonb_build_object('paymentId', v_payment, 'amountPaisa', p_amount_paisa,
                             'method', p_method, 'paidOn', p_paid_on,
                             'paidPaisa', v_paid, 'totalPaisa', v_inv.total_paisa), p_ip);
  INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                 old_values, new_values)
  VALUES (gen_random_uuid(), v_inv.tenant_id, NULL, 'platform_invoice', v_inv.id, 'UPDATE',
          jsonb_build_object('paidPaisa', v_inv.paid_paisa, 'status', v_inv.status),
          jsonb_build_object('paidPaisa', v_paid, 'payment', p_amount_paisa,
                             'method', p_method, 'paidOn', p_paid_on, 'via', 'platform',
                             'platformAdminId', p_admin));
  IF v_paid = v_inv.total_paisa THEN
    PERFORM public.billing_lift(v_inv.tenant_id);
  END IF;
  RETURN v_payment;
END $$;

REVOKE ALL ON FUNCTION billing_record_payment(uuid, int, text, text, date, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_record_payment(uuid, int, text, text, date, text, uuid)
  TO jantrik_platform;

-- The payment form (POST /platform/invoices/:id/payments): the same signature, grants and
-- refusals, by the session's admin; made again by its owner.
SET ROLE jantrik_platform;
CREATE OR REPLACE FUNCTION platform_record_payment(p_invoice_id uuid, p_amount_paisa int,
                                                   p_method text, p_reference text,
                                                   p_paid_on date, p_ip text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
BEGIN
  PERFORM public.billing_record_payment(p_invoice_id, p_amount_paisa, p_method, p_reference,
                                        p_paid_on, p_ip, v_admin);
END $$;
RESET ROLE;

-- ─────────────────────────── The platform's check (SS-5b.7, SS-5b.8, SS-5b.10) ───────────────────────────
-- "Payments to check": one page of claims, `p_status` one status or NULL for all; waiting claims
-- first, oldest first, then the decided ones, newest decision first. Each with its institute, its
-- invoice (period, status, total, paid so far), who claimed (their staff profile) and who
-- decided. `total` is the count before paging.
CREATE FUNCTION platform_list_payment_claims(p_status text, p_offset int, p_limit int)
RETURNS TABLE (id uuid, tenant_id uuid, tenant_name text, tenant_slug text, invoice_id uuid,
               period_start date, period_end date, invoice_status text, total_paisa int,
               paid_paisa int, amount_paisa int, trx_id text, sender_number text, status text,
               reject_reason text, created_at timestamptz, claimed_by_name text,
               claimed_by_name_bn text, claimed_by_phone text, decided_at timestamptz,
               decided_by_name text, payment_id uuid, total bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT c.id, c.tenant_id, t.name, t.slug, c.invoice_id, i.period_start, i.period_end,
         i.status::text, i.total_paisa, i.paid_paisa, c.amount_paisa, c.trx_id, c.sender_number,
         c.status::text, c.reject_reason, c.created_at, sp.name, sp.name_bn, sp.phone,
         c.decided_at, a.name, c.payment_id, count(*) OVER ()
  FROM public.platform_payment_claims c
  JOIN public.tenants t ON t.id = c.tenant_id
  JOIN public.platform_invoices i ON i.tenant_id = c.tenant_id AND i.id = c.invoice_id
  LEFT JOIN public.staff_profiles sp ON sp.tenant_id = c.tenant_id AND sp.user_id = c.created_by
  LEFT JOIN public.platform_admins a ON a.id = c.decided_by
  WHERE public.app_current_platform_admin_id() IS NOT NULL
    AND (p_status IS NULL OR c.status::text = p_status)
  ORDER BY (c.status = 'PENDING') DESC,
           CASE WHEN c.status = 'PENDING' THEN c.created_at END ASC,
           c.decided_at DESC NULLS LAST, c.created_at DESC, c.id
  OFFSET greatest(coalesce(p_offset, 0), 0)
  LIMIT least(greatest(coalesce(p_limit, 25), 1), 100)
$$;

REVOKE ALL ON FUNCTION platform_list_payment_claims(text, int, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_list_payment_claims(text, int, int) TO jantrik_platform_app;
ALTER FUNCTION platform_list_payment_claims(text, int, int) OWNER TO jantrik_platform;

-- Approve a claim with the amount the admin confirms (prefilled with the claim's, editable). Lock,
-- then read: the institute, the invoice, the claim, in that order (as the payment), each a
-- statement of its own, then the claim read again. Refuses PLATFORM_NOT_FOUND (no such claim),
-- PLATFORM_CLAIM_DECIDED (not PENDING: two approvals at once are one payment and this), then
-- PLATFORM_BKASH_REFERENCE_USED when any bKash payment holds the TrxID (by its letters and digits
-- or as a whole word, as billing_record_payment reads a stored reference), of any institute or
-- invoice, its own institute's other invoices included (under the payment's advisory lock on the
-- TrxID, taken after the claim's; the security review of b32a06a1: the claim's guard cannot see
-- payments, and only the payment form splits one Send Money over two invoices), then the
-- payment's own refusals (billing_record_payment: the invoice not open, the amount). The
-- payment: bKash, the TrxID as its reference, paid on the day the owner claimed (the institute's
-- own day; default, owner to confirm), recorded by the admin. The claim APPROVED with its
-- payment, admin and time. Audited PAYMENT_CLAIM_APPROVE both sides (with the payment's
-- PAYMENT_RECORD). Returns the payment's id.
CREATE FUNCTION platform_approve_payment_claim(p_claim_id uuid, p_amount_paisa int, p_ip text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_claim public.platform_payment_claims%ROWTYPE;
  v_tz text;
  v_payment uuid;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: claims are decided under READ COMMITTED only';
  END IF;
  SELECT * INTO v_claim FROM public.platform_payment_claims WHERE id = p_claim_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  PERFORM 1 FROM public.tenants t WHERE t.id = v_claim.tenant_id FOR NO KEY UPDATE;
  PERFORM 1 FROM public.platform_invoices i
  WHERE i.tenant_id = v_claim.tenant_id AND i.id = v_claim.invoice_id FOR UPDATE;
  PERFORM 1 FROM public.platform_payment_claims WHERE id = p_claim_id FOR UPDATE;
  SELECT * INTO v_claim FROM public.platform_payment_claims WHERE id = p_claim_id;
  IF v_claim.status <> 'PENDING' THEN RAISE EXCEPTION 'PLATFORM_CLAIM_DECIDED'; END IF;
  -- The TrxID is its own key (the CHECK: 8 to 12 capitals and digits), the payment's lock.
  PERFORM pg_advisory_xact_lock(hashtextextended('platform_payments.bkash:' || v_claim.trx_id, 0));
  IF EXISTS (SELECT 1 FROM public.platform_payments p
             WHERE p.method = 'BKASH'
               AND (upper(regexp_replace(coalesce(p.reference, ''), '[^A-Za-z0-9]', '', 'g'))
                      = v_claim.trx_id
                    OR p.reference ~* ('(^|[^A-Za-z0-9])' || v_claim.trx_id
                                       || '([^A-Za-z0-9]|$)'))) THEN
    RAISE EXCEPTION 'PLATFORM_BKASH_REFERENCE_USED';
  END IF;
  SELECT timezone INTO v_tz FROM public.tenants WHERE id = v_claim.tenant_id;
  v_payment := public.billing_record_payment(v_claim.invoice_id, p_amount_paisa, 'BKASH',
                                             v_claim.trx_id,
                                             (v_claim.created_at AT TIME ZONE v_tz)::date, p_ip,
                                             v_admin);
  UPDATE public.platform_payment_claims
  SET status = 'APPROVED', decided_by = v_admin, decided_at = now(), payment_id = v_payment
  WHERE id = p_claim_id;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'PAYMENT_CLAIM_APPROVE', v_claim.tenant_id,
          'platform_payment_claim', p_claim_id::text,
          jsonb_build_object('invoiceId', v_claim.invoice_id, 'paymentId', v_payment,
                             'amountPaisa', p_amount_paisa, 'claimedPaisa', v_claim.amount_paisa,
                             'trxId', v_claim.trx_id), p_ip);
  INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                 old_values, new_values)
  VALUES (gen_random_uuid(), v_claim.tenant_id, NULL, 'platform_payment_claim', p_claim_id,
          'UPDATE', jsonb_build_object('status', 'PENDING'),
          jsonb_build_object('status', 'APPROVED', 'paymentId', v_payment,
                             'amountPaisa', p_amount_paisa, 'via', 'platform',
                             'platformAdminId', v_admin));
  RETURN v_payment;
END $$;

REVOKE ALL ON FUNCTION platform_approve_payment_claim(uuid, int, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_approve_payment_claim(uuid, int, text) TO jantrik_platform_app;
ALTER FUNCTION platform_approve_payment_claim(uuid, int, text) OWNER TO jantrik_platform;

-- Reject a claim with a reason of 3 to 500 characters (PLATFORM_REASON_REQUIRED), which the owner
-- sees. The claim locked, then read: PLATFORM_NOT_FOUND, PLATFORM_CLAIM_DECIDED. The row stays,
-- REJECTED; its TrxID is free again. Audited PAYMENT_CLAIM_REJECT both sides. READ COMMITTED only
-- (lock, then read; the review of #218, round 1, N10).
CREATE FUNCTION platform_reject_payment_claim(p_claim_id uuid, p_reason text, p_ip text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_claim public.platform_payment_claims%ROWTYPE;
  v_reason text := btrim(p_reason);
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: claims are decided under READ COMMITTED only';
  END IF;
  IF v_reason IS NULL OR char_length(v_reason) < 3 OR char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'PLATFORM_REASON_REQUIRED';
  END IF;
  PERFORM 1 FROM public.platform_payment_claims WHERE id = p_claim_id FOR UPDATE;
  SELECT * INTO v_claim FROM public.platform_payment_claims WHERE id = p_claim_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  IF v_claim.status <> 'PENDING' THEN RAISE EXCEPTION 'PLATFORM_CLAIM_DECIDED'; END IF;
  UPDATE public.platform_payment_claims
  SET status = 'REJECTED', reject_reason = v_reason, decided_by = v_admin, decided_at = now()
  WHERE id = p_claim_id;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'PAYMENT_CLAIM_REJECT', v_claim.tenant_id,
          'platform_payment_claim', p_claim_id::text,
          jsonb_build_object('invoiceId', v_claim.invoice_id, 'amountPaisa', v_claim.amount_paisa,
                             'trxId', v_claim.trx_id, 'reason', v_reason), p_ip);
  INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                 old_values, new_values)
  VALUES (gen_random_uuid(), v_claim.tenant_id, NULL, 'platform_payment_claim', p_claim_id,
          'UPDATE', jsonb_build_object('status', 'PENDING'),
          jsonb_build_object('status', 'REJECTED', 'reason', v_reason, 'via', 'platform',
                             'platformAdminId', v_admin));
END $$;

REVOKE ALL ON FUNCTION platform_reject_payment_claim(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_reject_payment_claim(uuid, text, text) TO jantrik_platform_app;
ALTER FUNCTION platform_reject_payment_claim(uuid, text, text) OWNER TO jantrik_platform;

-- ─────────────────────────── The deletion held (SS-5b.13) ───────────────────────────
-- generate_invoices, word for word 20261230120000's but the hold (the header gives the diff): a
-- lapsed trial's first invoice moves its exit's delete_after to no earlier than the invoice's due
-- date + 30 days, with the run's actor and cause (SYSTEM, FIRST_INVOICE), both sides. A void
-- does not move it back (nothing runs then); the lift cancels the exit anyway. Made again by its
-- owner, the migration's role: owner, grants and settings kept.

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
                                 AND s.subscribed_at >= e.created_at) AS lapsed
    FROM public.tenants t
    LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
    WHERE p_tenant IS NULL OR t.id = p_tenant
    ORDER BY t.created_at, t.id
  LOOP
    -- A quick look first (no lock): trial, suspended or without a plan is skipped at once.
    v_reason := CASE
      -- SYSTEM only (SS-5a.8): the system's runs bill self-serve institutes only; a platform-made
      -- one is billed by an admin's button, as before (SS-15). Never locked by them.
      WHEN p_actor = 'SYSTEM' AND r.origin IS DISTINCT FROM 'SELF_SERVE' THEN 'platformMade'
      -- A first invoice (SS-5a.7): a subscriber with a plan whose billing has started by its own
      -- today, at most since the 1st of the month before (nothing older is billed by itself): a
      -- lapsed trial that subscribed (read-only), or an ACTIVE one, from its billing start to the
      -- end of that month (a start on the 1st: the whole month, or a yearly plan's year, the
      -- month's run's unless it ran before the subscription; whichever comes second finds the
      -- first's invoice).
      WHEN p_first THEN CASE
        WHEN r.plan_name IS NULL THEN 'noPlan'
        WHEN r.billing_starts_on IS NULL OR r.billing_starts_on > r.today THEN 'notStarted'
        WHEN r.billing_starts_on < (date_trunc('month', r.today) - interval '1 month')::date
          THEN 'old'
        WHEN r.lapsed AND r.status IN ('TRIAL', 'ARCHIVED') THEN NULL
        WHEN r.status = 'TRIAL' THEN 'trial'
        WHEN r.status <> 'ACTIVE' THEN 'suspended'
        -- Billed already (any live invoice over its days, or its month at ৳0): never locked
        -- again.
        WHEN EXISTS (SELECT 1 FROM public.platform_invoices i
                     WHERE i.tenant_id = r.id AND i.status <> 'VOID'
                       AND i.period_start <= CASE
                             WHEN r.cycle = 'YEARLY'
                                  AND r.billing_starts_on = date_trunc('month', r.billing_starts_on)::date
                               THEN (r.billing_starts_on + interval '12 months - 1 day')::date
                             ELSE (date_trunc('month', r.billing_starts_on)
                                   + interval '1 month - 1 day')::date END
                       AND i.period_end >= r.billing_starts_on)
             OR EXISTS (SELECT 1 FROM public.tenant_billing_periods b
                        WHERE b.tenant_id = r.id AND b.free_reason IS NOT NULL
                          AND b.period_end = (date_trunc('month', r.billing_starts_on)
                                              + interval '1 month - 1 day')::date) THEN 'exists'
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
                                   AND s.subscribed_at >= e.created_at) AS lapsed
      INTO c
      FROM public.tenants t
      LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
      WHERE t.id = r.id;
      IF p_first AND c.cycle = 'YEARLY'
         AND c.billing_starts_on = date_trunc('month', c.billing_starts_on)::date THEN
        -- A yearly plan from a 1st: its year at once, as the month's run bills it (no part month).
        v_months := 12;
        v_held := false;
        v_by_days := false;
        v_start := c.billing_starts_on;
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
        WHEN p_first THEN CASE
          WHEN c.plan_name IS NULL THEN 'noPlan'
          WHEN c.billing_starts_on IS NULL OR c.billing_starts_on > c.today THEN 'notStarted'
          WHEN c.billing_starts_on < (date_trunc('month', c.today) - interval '1 month')::date
            THEN 'old'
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
                     WHERE i.tenant_id = c.id AND i.status <> 'VOID'
                       AND i.period_start <= v_end AND i.period_end >= v_start)
             -- A ledger period over these days at ৳0 is billed too, and final (SS-5a.14; the
             -- security review of #215, scan 5); a year never covers a month the ledger holds.
             OR EXISTS (SELECT 1 FROM public.tenant_billing_periods b
                        WHERE b.tenant_id = c.id AND (b.free_reason IS NOT NULL OR v_months = 12)
                          AND b.period_start <= v_end AND b.period_end >= v_start) THEN 'exists'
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
                         WHERE i.tenant_id = c.id AND i.status = 'VOID'
                           AND i.period_start <= v_end AND i.period_end >= v_start
                           AND NOT EXISTS (
                             SELECT 1 FROM public.platform_invoices l
                             JOIN public.platform_audit_logs a
                               ON a.target_tenant_id = c.id AND a.created_at > i.voided_at
                              AND a.created_at = l.created_at
                              AND a.action = 'INVOICE_ISSUE' AND a.entity = 'platform_invoice'
                              AND a.entity_id = l.id::text AND a.actor = 'ADMIN'
                             WHERE l.tenant_id = c.id AND l.status <> 'VOID'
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
        v_discount := CASE WHEN v_months = 12
                           THEN round(v_own * c.yearly_discount_percent / 100.0)::bigint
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
        END IF;
        v_subtotal := v_own + (SELECT coalesce(sum((l->>'amount')::bigint), 0)
                               FROM jsonb_array_elements(v_catch) l);
        v_total := v_subtotal - v_discount;
        IF v_total <= 0 THEN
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
    ON CONFLICT (tenant_id, period_start) WHERE status <> 'VOID' DO NOTHING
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
    INSERT INTO public.platform_invoice_lines (id, tenant_id, invoice_id, kind, active_students,
                                               unit_paisa, months, amount_paisa, sort_order,
                                               catch_up_from, catch_up_to, catch_up_setting)
    SELECT gen_random_uuid(), c.id, v_invoice, (l->>'kind')::public.invoice_line_kind,
           (l->>'students')::int,
           (l->>'unit')::int, 1, (l->>'amount')::int, (l->>'sort')::int,
           (l->>'catchUpFrom')::date, (l->>'catchUpTo')::date, l->'catchUpSetting'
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
                                              FROM jsonb_array_elements(v_catch) l))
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
