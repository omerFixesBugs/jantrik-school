-- A void waits for the invoice's bKash claim (docs/plans/self-serve-saas.md → "Part 4 as built:
-- today's count (5a-4)", SS-5a4.5; the review of #221, round 2, S2; built as the default, owner to
-- confirm, 31 Dec 2026; Tier C). After 20270101110000_billing_student_days_at_commit, which it does
-- not change.
--
-- Before: platform_void_invoice (20261023000000_platform_billing, never made again) locked the
-- invoice and checked that it was ISSUED with nothing paid, but not the owners' bKash claims
-- (platform_payment_claims, 20261231120000_billing_bkash_claims). An admin could void an invoice
-- whose claim was PENDING; the claim's approval was then refused (PLATFORM_INVOICE_CLOSED), the
-- claim stayed PENDING, and the month was billed again (since SS-5a4.2 with its catch-up): an
-- owner who had paid by bKash was billed twice, with no record of the transfer. The owner's
-- condition (31 Dec 2026): no honest owner pays for what they did not have, and nothing is charged
-- twice. Now:
--   * platform_void_invoice (made again in place by its owner, jantrik_platform: CREATE OR REPLACE
--     keeps its owner and grants; the same signature, SECURITY DEFINER, VOLATILE and search_path):
--     READ COMMITTED only (PLATFORM_READ_COMMITTED, before anything else, as the payment and the
--     claim's decisions), then its checks as before (PLATFORM_REASON_REQUIRED, the invoice locked
--     FOR UPDATE, PLATFORM_NOT_FOUND, PLATFORM_INVOICE_CLOSED, PLATFORM_INVOICE_HAS_PAYMENTS, in
--     that order), then PLATFORM_INVOICE_HAS_PENDING_CLAIM while a claim on the invoice is PENDING:
--     the admin rejects it to void the invoice (an approval is a payment, and an invoice with a
--     payment is never voided). Lock, then read: a claim committed while the void waited for the
--     invoice is seen by the read after the lock (a new statement under READ COMMITTED; under
--     REPEATABLE READ it would read the snapshot from before the wait, hence the level). Its update
--     and audit rows as before. Diff against 20261023000000's:
--       diff <(sed -n '/^CREATE FUNCTION platform_void_invoice(/,/^END \$\$;/p' \
--                20261023000000_platform_billing/migration.sql) \
--            <(sed -n '/^CREATE OR REPLACE FUNCTION platform_void_invoice(/,/^END \$\$;/p' \
--                20270101113000_billing_void_pending_claim/migration.sql)
--     shows "OR REPLACE", the isolation check and the claim's check.
--   * payment_claim_lock() (new) on platform_payment_claims_lock (new), BEFORE INSERT FOR EACH ROW
--     on platform_payment_claims, after the claim's guard (triggers of one kind fire in their
--     names' order: _guard, then _lock). The guard (payment_claim_guard, unchanged: the caller's
--     checks, under its RLS) reads the invoice without a lock (the review of #218, round 1, N5),
--     and the app login has no right to lock it; the claim's foreign key locks it only after the
--     row is written, and lets the claim through once a void commits (the key is unchanged). So a
--     claim whose guard read the invoice ISSUED while a void was committing was written PENDING
--     on a VOID invoice. The lock: the institute FOR KEY SHARE, then the invoice FOR SHARE, each a
--     statement of its own, the invoice read by its locking statement (its latest version once a
--     writer it waited for commits): CLAIM_INVOICE_CLOSED (not ISSUED) and CLAIM_BAD_AMOUNT (above
--     what is due now), the guard's own refusals.
--     The invoice's FOR SHARE is what closes the race. It waits for any writer of the invoice: the
--     FOR UPDATE of a void, a payment or an approval in progress, and the FOR NO KEY UPDATE of an
--     update that changes no key (which KEY SHARE, the foreign key's lock, would not wait for). So
--     the claim reads what that writer left; a void that comes after the claim waits for the
--     claim's commit and then sees it.
--     The institute's FOR KEY SHARE is for lock order only and changes no outcome: the claim's
--     foreign key takes the same lock on the institute anyway, and no path takes tenants FOR
--     UPDATE or changes its key. Taken first, it puts the institute before the invoice, the order
--     the payment, the claim's approval and the billing take.
--     No new deadlock: the void locks the invoice alone (then its audit rows' foreign keys take
--     KEY SHARE on the institute, which the claim's KEY SHARE never blocks); the payment and the
--     approval take the institute FOR NO KEY UPDATE, which KEY SHARE does not block either, then
--     the invoice FOR UPDATE. So none of them waits for the claim while holding a lock the claim
--     needs next. Two claims on one invoice share the lock; the one waiting claim per invoice (its
--     unique index) still refuses the second.
--     A definer owned by jantrik_platform (the role whose definers lock institutes and invoices;
--     it reads and updates both under RLS), search path pinned, EXECUTE revoked from PUBLIC and
--     granted to no login (a trigger function cannot be called anyway); it takes the institute and
--     the invoice from the row, which the guard checked first under the caller's RLS (another
--     institute's invoice: CLAIM_NOT_FOUND), and never reads the context. The trigger is made
--     while the migration's role still owns the function (CREATE TRIGGER needs EXECUTE on it), as
--     20270101110000's.
-- No data change: no institute is self-serve before step 6, so no claim exists in production. No
-- table, no new role, no queue, no Docker or deploy change. Deploy: the previous release calls the
-- same function; until the API is updated, the new refusal reaches its admin as a 500.

-- ─────────────────────────── The void ───────────────────────────
-- Made again in place by its owner (its owner and grants are kept).
SET ROLE jantrik_platform;

-- Void an invoice nobody has paid anything on and no bKash claim waits on (a reason is required).
-- The period can then be invoiced again. READ COMMITTED only.
CREATE OR REPLACE FUNCTION platform_void_invoice(p_invoice_id uuid, p_reason text, p_ip text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_inv public.platform_invoices%ROWTYPE;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: invoices are voided under READ COMMITTED only';
  END IF;
  IF p_reason IS NULL OR char_length(btrim(p_reason)) < 3 OR char_length(p_reason) > 500 THEN
    RAISE EXCEPTION 'PLATFORM_REASON_REQUIRED';
  END IF;
  SELECT * INTO v_inv FROM public.platform_invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  IF v_inv.status <> 'ISSUED' THEN RAISE EXCEPTION 'PLATFORM_INVOICE_CLOSED'; END IF;
  IF v_inv.paid_paisa > 0 THEN RAISE EXCEPTION 'PLATFORM_INVOICE_HAS_PAYMENTS'; END IF;
  -- After the lock (SS-5a4.5): the owner's bKash claim waiting on it is decided first.
  IF EXISTS (SELECT 1 FROM public.platform_payment_claims c
             WHERE c.tenant_id = v_inv.tenant_id AND c.invoice_id = v_inv.id
               AND c.status = 'PENDING') THEN
    RAISE EXCEPTION 'PLATFORM_INVOICE_HAS_PENDING_CLAIM';
  END IF;
  UPDATE public.platform_invoices
  SET status = 'VOID', void_reason = btrim(p_reason), voided_at = now(), updated_at = now()
  WHERE id = v_inv.id;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'INVOICE_VOID', v_inv.tenant_id,
          'platform_invoice', v_inv.id::text,
          jsonb_build_object('reason', btrim(p_reason), 'totalPaisa', v_inv.total_paisa,
                             'periodStart', v_inv.period_start), p_ip);
  INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                 old_values, new_values)
  VALUES (gen_random_uuid(), v_inv.tenant_id, NULL, 'platform_invoice', v_inv.id, 'UPDATE',
          jsonb_build_object('status', v_inv.status),
          jsonb_build_object('status', 'VOID', 'reason', btrim(p_reason), 'via', 'platform',
                             'platformAdminId', v_admin));
END $$;

RESET ROLE;

-- ─────────────────────────── The claim's lock ───────────────────────────

-- Before a claim is written, after its guard: its institute, then its invoice, locked; the invoice
-- read by its locking statement and the guard's two invoice checks made again on what it reads.
CREATE FUNCTION payment_claim_lock() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_status public.invoice_status;
  v_due bigint;
BEGIN
  PERFORM 1 FROM public.tenants t WHERE t.id = NEW.tenant_id FOR KEY SHARE;
  SELECT i.status, i.total_paisa - i.paid_paisa INTO v_status, v_due
  FROM public.platform_invoices i
  WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.invoice_id
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM_NOT_FOUND'; END IF;
  IF v_status <> 'ISSUED' THEN RAISE EXCEPTION 'CLAIM_INVOICE_CLOSED'; END IF;
  IF NEW.amount_paisa IS NULL OR NEW.amount_paisa < 1 OR NEW.amount_paisa > v_due THEN
    RAISE EXCEPTION 'CLAIM_BAD_AMOUNT';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION payment_claim_lock() FROM PUBLIC;

CREATE TRIGGER platform_payment_claims_lock BEFORE INSERT ON platform_payment_claims
  FOR EACH ROW EXECUTE FUNCTION payment_claim_lock();

ALTER FUNCTION payment_claim_lock() OWNER TO jantrik_platform;
