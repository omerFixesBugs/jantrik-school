import { randomUUID } from 'node:crypto';
import { zeroModulePrices } from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  findOrCreateUser,
  withContext,
  withPlatformSession,
  withTenant,
  type PrismaClient,
  type TenantTx,
} from '../src/index.js';
import {
  appClient,
  BILLING_RUN_TIMEOUT,
  createStudent,
  createTenant,
  newPlatformSession,
  ownerClient,
  platformClient,
  randomPhone,
  serializeBillingRuns,
  setSignedContext,
} from './helpers.js';

// Self-serve step 5b (docs/plans/self-serve-saas.md → "Part 4 as built: paying by bKash, checked
// by hand (5b)"): Jantrik's bKash number (SS-5b.1), the owner's claim (SS-5b.2 to SS-5b.6), the
// platform's approval and rejection (SS-5b.8 to SS-5b.10), the lift of a paid lapsed trial
// (SS-5b.11), the billing start it moves (SS-5b.12), the deletion a first invoice holds
// (SS-5b.13) and a ৳0 choice (SS-5b.14).
//
// CI runs this file beside the API's tests on one database that is never wiped, and the settings
// row (the bKash number, the list) is global. So, as billing-subscribe.test.ts, every institute
// is committed platform-made with no plan, and everything else (self-serve, the bKash number, the
// invoices, the claims, the exits, the runs) happens inside one owner transaction that is always
// rolled back. The exceptions are the races (two approvals, two payments with one reference), which
// need committed claims and invoices: their institutes stay ACTIVE with no plan (no run bills them,
// no lapse finds them), and the bKash number a claim needs is set and put back inside the
// transaction that inserts it, so no other file sees it change. One test cannot: the app login's
// own claim (SS-5a4.5), whose transaction may not set the number, so it must see it committed. It
// is set, the claim committed, and put back at once; every other test (here and in
// unpaid-grace.test.ts) sets the number inside its own transaction before a claim, so none reads
// it changed.

const DENIED = /permission denied/i;
const CHECK = /violates check constraint/i;
const UNIQUE = /duplicate key value violates unique constraint/i;
const ROLLBACK = new Error('rolled back on purpose');
/** Jantrik's bKash number in these tests only (never in code, seeds or fixtures). */
const BKASH = '+8801811000005';
const plus = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const monthStart = (date: string) => `${date.slice(0, 7)}-01`;
/** The last day of `date`'s month. */
const monthEnd = (date: string) => {
  const [y, m] = date.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
/** The last day of the month `k` months before `date`'s. */
const monthEndBefore = (date: string, k: number) => {
  const [y, m] = date.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - k, 0)).toISOString().slice(0, 10);
};
/** The 1st of the month `k` months before `date`'s. */
const monthAgo = (date: string, k: number) => monthStart(monthEndBefore(date, k));
/** A TrxID no other claim of any run holds (10 letters and digits). */
const trx = () => `T${randomUUID().replace(/-/g, '').slice(0, 9).toUpperCase()}`;

interface School {
  id: string;
  ownerId: string;
}
interface Claim {
  id: string;
  status: string;
  trx_id: string;
  amount_paisa: number;
  reject_reason: string | null;
  decided_by: string | null;
  decided_at: Date | null;
  payment_id: string | null;
}

describe('self-serve step 5b: paying by bKash, checked by hand', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let platform: PrismaClient;
  let session: { adminId: string; tokenHash: string };

  /** One owner transaction, always rolled back (billing runs serialized, as billing-subscribe). */
  const rolledBack = async <T>(fn: (tx: TenantTx) => Promise<T>) => {
    let result: { value: T } | undefined;
    await owner
      .$transaction(
        async (tx) => {
          await serializeBillingRuns(tx as unknown as TenantTx);
          result = { value: await fn(tx as unknown as TenantTx) };
          throw ROLLBACK;
        },
        { timeout: BILLING_RUN_TIMEOUT },
      )
      .catch((error: unknown) => {
        if (error !== ROLLBACK) throw error;
      });
    return result!.value;
  };
  /** What `fn` raised (its message), or null; either way the transaction goes on (a savepoint). */
  const attempt = async (tx: TenantTx, fn: () => Promise<unknown>) => {
    await tx.$executeRaw`SAVEPOINT attempt`;
    try {
      await fn();
      await tx.$executeRaw`RELEASE SAVEPOINT attempt`;
      return null;
    } catch (error) {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT attempt`;
      return (error as Error).message;
    }
  };
  const todayOf = async (tx: TenantTx) => {
    const [row] = await tx.$queryRaw<{ d: string }[]>`
      SELECT ((now() AT TIME ZONE 'Asia/Dhaka')::date)::text AS d`;
    return row!.d;
  };
  /** As jantrik_platform with the test admin's session (the platform's forms and lists). */
  const asPlatform = async (tx: TenantTx) => {
    await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
    await tx.$executeRaw`SELECT set_config('app.platform_session', ${session.tokenHash}, true)`;
  };
  /** As jantrik_platform with no session (the system functions). */
  const asSystem = async (tx: TenantTx) => {
    await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
    await tx.$executeRaw`SELECT set_config('app.platform_session', '', true)`;
  };
  /** The owner role in the institute's signed context. */
  const asOwnerRole = async (tx: TenantTx, tenantId: string) => {
    await tx.$executeRaw`SET LOCAL ROLE NONE`;
    await setSignedContext(tx, { tenantId });
  };
  /**
   * The owner role in a person's signed context: the claim's trigger and tenant_isolation act on
   * it as on the app login (FORCE RLS), so the rolled-back tests write claims this way; what is
   * the app login's alone (its grants, its restrictive policy) is tested on committed rows below.
   */
  const asClaimant = async (tx: TenantTx, tenantId: string, userId: string) => {
    await tx.$executeRaw`SET LOCAL ROLE NONE`;
    await setSignedContext(tx, { tenantId, userId });
  };
  /** Jantrik's bKash number (NULL: closed), by the platform's settings form. */
  const bkashIn = async (tx: TenantTx, number: string | null) => {
    await asPlatform(tx);
    await tx.$executeRaw`SELECT platform_set_bkash_number(${number}, '127.0.0.1')`;
  };
  /** Self-serve (as the sign-up marks it), with a trial that ended on `trialEndsOn`. */
  const selfServeIn = async (tx: TenantTx, tenantId: string, trialEndsOn: string | null = null) => {
    await asOwnerRole(tx, tenantId);
    await tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${tenantId}::uuid`;
    await tx.$executeRaw`
      INSERT INTO tenant_subscriptions (id, tenant_id, trial_ends_on)
      VALUES (gen_random_uuid(), ${tenantId}::uuid, ${trialEndsOn}::date)
      ON CONFLICT (tenant_id) DO UPDATE SET trial_ends_on = excluded.trial_ends_on`;
  };
  /** An open exit, as the lapse (TRIAL_LAPSED) or an admin (ADMIN) records it. */
  const exitIn = async (
    tx: TenantTx,
    tenantId: string,
    kind: 'TRIAL_LAPSED' | 'ADMIN',
    { archived = true, deleteAfter }: { archived?: boolean; deleteAfter?: string } = {},
  ) => {
    const today = await todayOf(tx);
    await asOwnerRole(tx, tenantId);
    const [t] = await tx.$queryRaw<{ status: string }[]>`
      SELECT status::text FROM tenants WHERE id = ${tenantId}::uuid`;
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO tenant_exits (id, institute_id, requested_by, kind, reason, access_ends_on,
                                export_until, delete_after, archived_at, previous_status)
      VALUES (gen_random_uuid(), ${tenantId}::uuid,
              ${kind === 'ADMIN' ? session.adminId : null}::uuid, ${kind}::exit_kind,
              'Closed by the test.', ${today}::date, ${plus(today, 30)}::date,
              ${deleteAfter ?? plus(today, 30)}::date, ${archived ? new Date() : null}::timestamptz,
              ${archived ? t!.status : null}::tenant_status)
      RETURNING id::text`;
    if (archived) {
      await tx.$executeRaw`UPDATE tenants SET status = 'ARCHIVED' WHERE id = ${tenantId}::uuid`;
    }
    return row!.id;
  };
  /** An invoice written as the billing writes one (the owner role: no plan needed). */
  const invoiceIn = async (
    tx: TenantTx,
    tenantId: string,
    i: { total?: number; start?: string; end?: string; issued?: string } = {},
  ) => {
    const today = await todayOf(tx);
    const start = i.start ?? monthStart(today);
    const issued = i.issued ?? today;
    await asOwnerRole(tx, tenantId);
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO platform_invoices (id, tenant_id, period_start, period_end, cycle, issued_on,
                                     due_on, total_paisa)
      VALUES (gen_random_uuid(), ${tenantId}::uuid, ${start}::date,
              ${i.end ?? monthEnd(start)}::date, 'MONTHLY', ${issued}::date,
              ${plus(issued, 10)}::date, ${i.total ?? 50_000})
      RETURNING id::text`;
    return row!.id;
  };
  /** An owner's claim, as POST /billing/claims inserts it (in the owner's context). */
  const claimIn = async (
    tx: TenantTx,
    t: School,
    c: { invoiceId: string; trxId?: string; sender?: string; amount?: number; userId?: string },
  ) => {
    await asClaimant(tx, t.id, c.userId ?? t.ownerId);
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO platform_payment_claims (id, tenant_id, invoice_id, trx_id, sender_number,
                                           amount_paisa, created_by)
      VALUES (gen_random_uuid(), ${t.id}::uuid, ${c.invoiceId}::uuid, ${c.trxId ?? trx()},
              ${c.sender ?? randomPhone()}, ${c.amount ?? 50_000}, ${c.userId ?? t.ownerId}::uuid)
      RETURNING id::text`;
    return row!.id;
  };
  const approveIn = async (tx: TenantTx, claimId: string, amount: number) => {
    await asPlatform(tx);
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      SELECT platform_approve_payment_claim(${claimId}::uuid, ${amount}::int, '127.0.0.1')::text
        AS id`;
    return row!.id;
  };
  const rejectIn = async (tx: TenantTx, claimId: string, reason: string | null) => {
    await asPlatform(tx);
    await tx.$executeRaw`SELECT platform_reject_payment_claim(${claimId}::uuid, ${reason},
      '127.0.0.1')`;
  };
  /** An admin's void (POST /platform/invoices/:id/void). */
  const voidIn = async (tx: TenantTx, invoiceId: string) => {
    await asPlatform(tx);
    await tx.$executeRaw`SELECT platform_void_invoice(${invoiceId}::uuid, 'issued by mistake',
      '127.0.0.1')`;
  };
  /** The platform's payment form (POST /platform/invoices/:id/payments). */
  const payIn = async (
    tx: TenantTx,
    invoiceId: string,
    amount: number,
    p: { method?: 'CASH' | 'BKASH' | 'BANK'; reference?: string | null; paidOn?: string } = {},
  ) => {
    const paidOn = p.paidOn ?? (await todayOf(tx));
    await asPlatform(tx);
    await tx.$executeRaw`SELECT platform_record_payment(${invoiceId}::uuid, ${amount}::int,
      ${p.method ?? 'BKASH'}, ${p.reference ?? null}, ${paidOn}::date, '127.0.0.1')`;
  };
  const liftIn = async (tx: TenantTx) => {
    await asSystem(tx);
    const [row] = await tx.$queryRaw<{ v: { lifted: string[] } }[]>`
      SELECT platform_system_lift() AS v`;
    return row!.v;
  };
  const claimOf = async (tx: TenantTx, claimId: string) => {
    await tx.$executeRaw`SET LOCAL ROLE NONE`;
    await tx.$executeRaw`SELECT set_config('app.context', '', true)`;
    await asSystem(tx);
    const [row] = await tx.$queryRaw<Claim[]>`
      SELECT id::text, status::text, trx_id, amount_paisa, reject_reason, decided_by::text,
             decided_at, payment_id::text
      FROM platform_payment_claims WHERE id = ${claimId}::uuid`;
    return row!;
  };
  const invoiceOf = async (tx: TenantTx, tenantId: string, invoiceId: string) => {
    await asOwnerRole(tx, tenantId);
    const [row] = await tx.$queryRaw<{ status: string; paid_paisa: number }[]>`
      SELECT status::text, paid_paisa FROM platform_invoices WHERE id = ${invoiceId}::uuid`;
    return row!;
  };
  const paymentsOf = async (tx: TenantTx, tenantId: string, invoiceId: string) => {
    await asOwnerRole(tx, tenantId);
    return tx.$queryRaw<
      {
        id: string;
        amount_paisa: number;
        method: string;
        reference: string | null;
        paid_on: string;
        recorded_by_id: string;
      }[]
    >`
      SELECT id::text, amount_paisa, method::text, reference, paid_on::text,
             recorded_by_id::text
      FROM platform_payments WHERE invoice_id = ${invoiceId}::uuid ORDER BY created_at, id`;
  };
  /** The institute's status, its open exit (if any) and its billing start. */
  const standingOf = async (tx: TenantTx, tenantId: string) => {
    await asOwnerRole(tx, tenantId);
    const [t] = await tx.$queryRaw<{ status: string; billing_starts_on: string | null }[]>`
      SELECT t.status::text, s.billing_starts_on::text
      FROM tenants t LEFT JOIN tenant_subscriptions s ON s.tenant_id = t.id
      WHERE t.id = ${tenantId}::uuid`;
    const exits = await tx.$queryRaw<
      {
        kind: string;
        cancelled_at: Date | null;
        cancelled_by: string | null;
        cancel_reason: string | null;
        delete_after: string;
      }[]
    >`
      SELECT kind::text, cancelled_at, cancelled_by::text, cancel_reason, delete_after::text
      FROM tenant_exits WHERE institute_id = ${tenantId}::uuid ORDER BY created_at`;
    return { status: t!.status, billingStartsOn: t!.billing_starts_on, exits };
  };
  /** The platform's audit rows of an institute written in this transaction, by action. */
  const platformAuditIn = async (tx: TenantTx, tenantId: string, action: string) => {
    await tx.$executeRaw`SET LOCAL ROLE NONE`;
    return tx.$queryRaw<
      {
        actor: string;
        admin_id: string | null;
        ip: string | null;
        details: Record<string, unknown>;
      }[]
    >`
      SELECT actor::text, admin_id::text, ip, details FROM platform_audit_logs
      WHERE target_tenant_id = ${tenantId}::uuid AND action = ${action}
        AND created_at = now()::timestamptz(3)
      ORDER BY created_at, id`;
  };
  /** The institute's own audit rows of one entity written in this transaction. */
  const ownAuditIn = async (tx: TenantTx, tenantId: string, entity: string) => {
    await asOwnerRole(tx, tenantId);
    return tx.$queryRaw<
      {
        action: string;
        actor_user_id: string | null;
        old_values: Record<string, unknown> | null;
        new_values: Record<string, unknown> | null;
      }[]
    >`
      SELECT action::text, actor_user_id::text, old_values, new_values FROM audit_logs
      WHERE tenant_id = ${tenantId}::uuid AND entity = ${entity}
        AND created_at = now()::timestamptz(3)
      ORDER BY created_at, id`;
  };

  /** A member of the institute (committed; harmless: the institute is platform-made, no plan). */
  const memberOf = (
    tenantId: string,
    role: 'OWNER' | 'ADMIN',
    status: 'ACTIVE' | 'DISABLED' = 'ACTIVE',
  ) =>
    withTenant(app, tenantId, async (tx) => {
      const userId = await findOrCreateUser(tx, randomPhone(), `A ${role}`);
      await tx.membership.create({ data: { tenantId, userId, role, status } });
      return userId;
    });
  /** An institute committed platform-made with no plan, its owner, and `students` students. */
  const school = async (
    opts: { status?: 'TRIAL' | 'ACTIVE'; students?: number } = {},
  ): Promise<School> => {
    const t = await createTenant(app, { status: opts.status ?? 'TRIAL' });
    for (let i = 0; i < (opts.students ?? 0); i++) await createStudent(app, t.id, `S-${i}`);
    return { id: t.id, ownerId: await memberOf(t.id, 'OWNER') };
  };
  /**
   * A committed claim (see the header): the institute self-serve, ACTIVE, no plan; an invoice of
   * `total`; the bKash number set and put back inside the same transaction.
   */
  const committedClaim = (t: School, total: number, trxId = trx()) =>
    owner.$transaction(
      async (raw) => {
        const tx = raw as unknown as TenantTx;
        await asPlatform(tx);
        const [before] = await tx.$queryRaw<{ v: { bkashNumber: string | null } }[]>`
          SELECT platform_get_settings() AS v`;
        await asOwnerRole(tx, t.id);
        await tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${t.id}::uuid`;
        const invoiceId = await invoiceIn(tx, t.id, { total });
        await bkashIn(tx, BKASH);
        const claimId = await claimIn(tx, t, { invoiceId, trxId, amount: total });
        await bkashIn(tx, before!.v.bkashNumber);
        return { claimId, invoiceId };
      },
      { timeout: BILLING_RUN_TIMEOUT },
    );
  /** A committed invoice of `total` (see the header): the institute self-serve, ACTIVE, no plan. */
  const committedInvoice = (t: School, total: number) =>
    owner.$transaction(
      async (raw) => {
        const tx = raw as unknown as TenantTx;
        await asOwnerRole(tx, t.id);
        await tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${t.id}::uuid`;
        return invoiceIn(tx, t.id, { total });
      },
      { timeout: BILLING_RUN_TIMEOUT },
    );
  /**
   * The owner's claim of `amount` on a committed invoice, committed (see the header: the bKash
   * number set and put back inside its transaction); `held`, once the claim is written, holds the
   * transaction open until it returns.
   */
  const submitClaim = (
    t: School,
    invoiceId: string,
    amount: number,
    held: (tx: TenantTx) => Promise<void> = async () => {},
  ) =>
    owner.$transaction(
      async (raw) => {
        const tx = raw as unknown as TenantTx;
        await asPlatform(tx);
        const [before] = await tx.$queryRaw<{ v: { bkashNumber: string | null } }[]>`
          SELECT platform_get_settings() AS v`;
        await bkashIn(tx, BKASH);
        const claimId = await claimIn(tx, t, { invoiceId, amount });
        await bkashIn(tx, before!.v.bkashNumber);
        await held(tx);
        return claimId;
      },
      { timeout: BILLING_RUN_TIMEOUT },
    );
  /**
   * `fn` with Jantrik's number committed, then put back (the one exception in the header): for the
   * app login's own claim, whose transaction cannot set it.
   */
  const withNumberCommitted = async <T>(fn: () => Promise<T>) => {
    const before = await owner.$transaction(async (raw) => {
      const tx = raw as unknown as TenantTx;
      await asPlatform(tx);
      const [row] = await tx.$queryRaw<{ v: { bkashNumber: string | null } }[]>`
        SELECT platform_get_settings() AS v`;
      await bkashIn(tx, BKASH);
      return row!.v.bkashNumber;
    });
    try {
      return await fn();
    } finally {
      await owner.$transaction((raw) => bkashIn(raw as unknown as TenantTx, before));
    }
  };
  /** This backend's pid, then `gate`: a transaction held open, its pid given to `pid`. */
  const holdOpen = async (tx: TenantTx, pid: (pid: number) => void, gate: Promise<void>) => {
    const [me] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    pid(me!.pid);
    await gate;
  };
  /** Waits until another backend waits for `pid` (a lock it holds). */
  const untilBlocking = async (pid: number) => {
    for (let i = 0; ; i++) {
      const [w] = await owner.$queryRaw<{ waiting: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM pg_stat_activity a
                        WHERE ${pid}::int = ANY (pg_blocking_pids(a.pid))) AS waiting`;
      if (w!.waiting) return;
      if (i > 200) throw new Error(`nothing ever waited for backend ${pid}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  /** A committed invoice's status, paid amount and its claims' statuses (oldest first). */
  const committedStateOf = (tenantId: string, invoiceId: string) =>
    withTenant(app, tenantId, async (tx) => {
      const [inv] = await tx.$queryRaw<{ status: string; paid_paisa: number }[]>`
        SELECT status::text, paid_paisa FROM platform_invoices WHERE id = ${invoiceId}::uuid`;
      const claims = await tx.$queryRaw<{ status: string }[]>`
        SELECT status::text FROM platform_payment_claims WHERE invoice_id = ${invoiceId}::uuid
        ORDER BY created_at, id`;
      return { ...inv!, claims: claims.map((c) => c.status) };
    });
  /** A self-serve institute with an open invoice and Jantrik's number set (inside `tx`). */
  const openInvoiceIn = async (tx: TenantTx, t: School, total = 50_000) => {
    await bkashIn(tx, BKASH);
    await selfServeIn(tx, t.id);
    return invoiceIn(tx, t.id, { total });
  };

  // The list and the owner's choice, for the lapsed trials (as billing-subscribe.test.ts).
  const listIn = async (tx: TenantTx, prices: Partial<Record<string, number>>) => {
    await asPlatform(tx);
    await tx.$executeRaw`SELECT platform_set_module_prices(
      ${JSON.stringify({ ...zeroModulePrices(), ...prices })}::jsonb, NULL)`;
    await tx.$executeRaw`SELECT platform_set_monthly_minimum(0, NULL)`;
    await tx.$executeRaw`SELECT platform_set_billing_models('BOTH', NULL)`;
  };
  const subscribeIn = async (tx: TenantTx, t: School, modules: string[]) => {
    for (let tries = 1; ; tries++) {
      await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
      await setSignedContext(tx, { tenantId: t.id });
      const [v] = await tx.$queryRaw<{ v: string }[]>`SELECT billing_version() AS v`;
      await asSystem(tx);
      const [o] = await tx.$queryRaw<{ v: { version: string } }[]>`
        SELECT platform_system_billing_offer() AS v`;
      await tx.$executeRaw`SAVEPOINT subscribe`;
      try {
        await tx.$executeRaw`SET LOCAL ROLE jantrik_auth`;
        await setSignedContext(tx, { tenantId: t.id, userId: t.ownerId });
        const [row] = await tx.$queryRaw<{ v: { firstInvoiceIssued: boolean } }[]>`
          SELECT billing_subscribe(NULL::text, ${modules}::text[], ${v!.v}, ${o!.v.version}) AS v`;
        await tx.$executeRaw`RELEASE SAVEPOINT subscribe`;
        return row!.v;
      } catch (error) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT subscribe`;
        if (!/BILLING_CHANGED/.test((error as Error).message) || tries >= 5) throw error;
      }
    }
  };
  const firstInvoicesIn = async (tx: TenantTx) => {
    await asSystem(tx);
    await tx.$queryRaw`SELECT platform_system_first_invoices()`;
  };
  const invoicesIn = async (tx: TenantTx, tenantId: string) => {
    await asOwnerRole(tx, tenantId);
    return tx.$queryRaw<
      {
        id: string;
        period_start: string;
        period_end: string;
        due_on: string;
        status: string;
        total_paisa: number;
      }[]
    >`
      SELECT id::text, period_start::text, period_end::text, due_on::text, status::text,
             total_paisa
      FROM platform_invoices WHERE tenant_id = ${tenantId}::uuid ORDER BY period_start, created_at`;
  };
  /**
   * A lapsed trial (read-only) that chose a plan: its first invoice, as the choice issues it
   * (today to the end of the month, by days). With `monthsBack`, that invoice is moved to the
   * last day of the month `monthsBack` months ago (with its billing start and its ledger row), as
   * if it had subscribed then (a subscription on 31 January, read-only since).
   */
  const lapsedWithInvoiceIn = async (tx: TenantTx, t: School, monthsBack = 0) => {
    const today = await todayOf(tx);
    await listIn(tx, { CORE: 2000 });
    await selfServeIn(tx, t.id, plus(today, -3));
    const exitId = await exitIn(tx, t.id, 'TRIAL_LAPSED');
    await subscribeIn(tx, t, []);
    const [invoice] = await invoicesIn(tx, t.id);
    if (monthsBack > 0) {
      const day = monthEndBefore(today, monthsBack);
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`UPDATE platform_invoices SET period_start = ${day}::date,
        period_end = ${day}::date, issued_on = ${day}::date, due_on = ${plus(day, 10)}::date
        WHERE id = ${invoice!.id}::uuid`;
      await tx.$executeRaw`UPDATE tenant_billing_periods SET period_start = ${day}::date,
        period_end = ${day}::date WHERE tenant_id = ${t.id}::uuid`;
      await tx.$executeRaw`UPDATE tenant_subscriptions SET billing_starts_on = ${day}::date
        WHERE tenant_id = ${t.id}::uuid`;
    }
    const [moved] = await invoicesIn(tx, t.id);
    return { today, exitId, invoice: moved! };
  };

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    platform = platformClient();
    session = await newPlatformSession(owner);
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect(), platform.$disconnect()]);
  });

  // ─────────────────────────── Jantrik's bKash number (SS-5b.1) ───────────────────────────

  it('the bKash number: NULL until an admin sets it, a mobile number by CHECK, set and cleared by the form (audited), read by the app login', async () => {
    const [column] = await owner.$queryRaw<{ nullable: string; value: string | null }[]>`
      SELECT is_nullable AS nullable, column_default AS value FROM information_schema.columns
      WHERE table_name = 'platform_settings' AND column_name = 'bkash_number'`;
    expect(column).toEqual({ nullable: 'YES', value: null });
    const seen = await rolledBack(async (tx) => {
      await bkashIn(tx, null);
      await bkashIn(tx, '  +8801811000005 ');
      const [got] = await tx.$queryRaw<{ v: { bkashNumber: string | null } }[]>`
        SELECT platform_get_settings() AS v`;
      await bkashIn(tx, '+8801811000005'); // the same: nothing written
      const bad: Record<string, string | null> = {};
      for (const n of ['01811000005', '+8801211000005', '+880181100000', '+88018110000050']) {
        bad[n] = await attempt(tx, () => bkashIn(tx, n));
      }
      await tx.$executeRaw`SET LOCAL ROLE NONE`;
      const audit = await tx.$queryRaw<{ actor: string; admin_id: string; details: unknown }[]>`
        SELECT actor::text, admin_id::text, details FROM platform_audit_logs
        WHERE action = 'SETTINGS_BKASH_NUMBER' AND admin_id = ${session.adminId}::uuid
          AND created_at = now()::timestamptz(3) AND details ->> 'to' = '+8801811000005'`;
      const checked = await attempt(
        tx,
        () => tx.$executeRaw`UPDATE platform_settings SET bkash_number = '01811000005'`,
      );
      // Cleared again: claims close.
      await bkashIn(tx, '');
      const [cleared] = await tx.$queryRaw<{ v: { bkashNumber: string | null } }[]>`
        SELECT platform_get_settings() AS v`;
      return { got: got!.v.bkashNumber, bad, audit, checked, cleared: cleared!.v.bkashNumber };
    });
    expect(seen.got).toBe('+8801811000005');
    expect(Object.values(seen.bad).every((m) => /PLATFORM_BAD_BKASH_NUMBER/.test(m ?? ''))).toBe(
      true,
    );
    expect(seen.audit).toHaveLength(1);
    expect(seen.audit[0]).toMatchObject({
      actor: 'ADMIN',
      admin_id: session.adminId,
      details: { to: '+8801811000005' },
    });
    expect(seen.checked).toMatch(CHECK);
    expect(seen.cleared).toBeNull();
    // The app login reads the number (the owner's page), nothing else new; never writes it.
    await expect(app.$queryRaw`SELECT bkash_number FROM platform_settings`).resolves.toBeDefined();
    await expect(app.$executeRaw`UPDATE platform_settings SET bkash_number = NULL`).rejects.toThrow(
      DENIED,
    );
    // An admin's session only.
    await expect(
      platform.$executeRaw`SELECT platform_set_bkash_number(${BKASH}, NULL)`,
    ).rejects.toThrow(/platform session required/);
  });

  // ─────────────────────────── The claim (SS-5b.2 to SS-5b.6) ───────────────────────────

  it('a claim: the owner’s, PENDING, its TrxID trimmed and upper-cased', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const invoiceId = await openInvoiceIn(tx, t);
      const id = await claimIn(tx, t, { invoiceId, trxId: '  ab12cd34ef ', amount: 20_000 });
      // The institute reads its own claim.
      await asClaimant(tx, t.id, t.ownerId);
      const own = await tx.$queryRaw<{ id: string; created_by: string }[]>`
        SELECT id::text, created_by::text FROM platform_payment_claims`;
      return { claim: await claimOf(tx, id), own, id };
    });
    expect(seen.claim).toMatchObject({
      status: 'PENDING',
      trx_id: 'AB12CD34EF',
      amount_paisa: 20_000,
      reject_reason: null,
      decided_by: null,
      decided_at: null,
      payment_id: null,
    });
    expect(seen.own).toEqual([{ id: seen.id, created_by: t.ownerId }]);
  });

  it('a claim is refused: no bKash number, platform-made, not an active owner, an invoice not open, an amount above what is due', async () => {
    const t = await school();
    const platformMade = await school();
    const admin = await memberOf(t.id, 'ADMIN');
    const disabled = await memberOf(t.id, 'OWNER', 'DISABLED');
    const seen = await rolledBack(async (tx) => {
      const out: Record<string, string | null> = {};
      await selfServeIn(tx, t.id);
      const invoiceId = await invoiceIn(tx, t.id, { total: 50_000 });
      await bkashIn(tx, null);
      out['notOpen'] = await attempt(tx, () => claimIn(tx, t, { invoiceId }));
      await bkashIn(tx, BKASH);
      const otherInvoice = await invoiceIn(tx, platformMade.id);
      out['platformMade'] = await attempt(tx, () =>
        claimIn(tx, platformMade, { invoiceId: otherInvoice }),
      );
      out['admin'] = await attempt(tx, () => claimIn(tx, t, { invoiceId, userId: admin }));
      out['disabled'] = await attempt(tx, () => claimIn(tx, t, { invoiceId, userId: disabled }));
      // Another person named as the claimant than the one in the context.
      out['notMe'] = await attempt(tx, async () => {
        await asClaimant(tx, t.id, admin);
        await tx.$executeRaw`
          INSERT INTO platform_payment_claims (id, tenant_id, invoice_id, trx_id, sender_number,
                                               amount_paisa, created_by)
          VALUES (gen_random_uuid(), ${t.id}::uuid, ${invoiceId}::uuid, ${trx()},
                  ${randomPhone()}, 100, ${t.ownerId}::uuid)`;
      });
      out['aboveDue'] = await attempt(tx, () => claimIn(tx, t, { invoiceId, amount: 50_001 }));
      out['zero'] = await attempt(tx, () => claimIn(tx, t, { invoiceId, amount: 0 }));
      const paid = await invoiceIn(tx, t.id, {
        total: 1000,
        start: monthAgo(await todayOf(tx), 1),
      });
      await payIn(tx, paid, 1000, { method: 'CASH' });
      out['paid'] = await attempt(tx, () => claimIn(tx, t, { invoiceId: paid, amount: 1000 }));
      return out;
    });
    expect(seen['notOpen']).toMatch(/CLAIM_NOT_OPEN/);
    expect(seen['platformMade']).toMatch(/CLAIM_CLOSED/);
    expect(seen['admin']).toMatch(/CLAIM_NOT_OWNER/);
    expect(seen['disabled']).toMatch(/CLAIM_NOT_OWNER/);
    expect(seen['notMe']).toMatch(/CLAIM_NOT_OWNER/);
    expect(seen['aboveDue']).toMatch(/CLAIM_BAD_AMOUNT/);
    expect(seen['zero']).toMatch(/CLAIM_BAD_AMOUNT/);
    expect(seen['paid']).toMatch(/CLAIM_INVOICE_CLOSED/);
  });

  it('the claim’s CHECKs: the TrxID, the sender, the amount, and each status with its own fields', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const invoiceId = await openInvoiceIn(tx, t);
      const out: Record<string, string | null> = {};
      for (const [name, c] of [
        ['short', { trxId: 'ABC1234' }],
        ['long', { trxId: 'ABCDE1234567X' }],
        ['sign', { trxId: 'ABC-12345' }],
        ['sender', { sender: '01811000005' }],
      ] as const) {
        out[name] = await attempt(tx, () => claimIn(tx, t, { invoiceId, ...c }));
      }
      const id = await claimIn(tx, t, { invoiceId });
      await asOwnerRole(tx, t.id);
      for (const [name, set] of [
        ['pendingDecided', `decided_by = '${session.adminId}', decided_at = now()`],
        ['pendingReason', `reject_reason = 'no such payment'`],
        [
          'approvedNoPayment',
          `status = 'APPROVED', decided_by = '${session.adminId}', decided_at = now()`,
        ],
        [
          'rejectedNoReason',
          `status = 'REJECTED', decided_by = '${session.adminId}', decided_at = now()`,
        ],
        [
          'rejectedShort',
          `status = 'REJECTED', decided_by = '${session.adminId}', decided_at = now(), reject_reason = ' x '`,
        ],
        [
          'rejectedNoAdmin',
          `status = 'REJECTED', decided_at = now(), reject_reason = 'no such payment'`,
        ],
      ] as const) {
        out[name] = await attempt(tx, () =>
          tx.$executeRawUnsafe(`UPDATE platform_payment_claims SET ${set} WHERE id = '${id}'`),
        );
      }
      out['rejectedOk'] = await attempt(tx, () =>
        tx.$executeRawUnsafe(
          `UPDATE platform_payment_claims SET status = 'REJECTED', decided_by = '${session.adminId}',
             decided_at = now(), reject_reason = 'no such payment' WHERE id = '${id}'`,
        ),
      );
      return out;
    });
    for (const name of [
      'short',
      'long',
      'sign',
      'sender',
      'pendingDecided',
      'pendingReason',
      'approvedNoPayment',
      'rejectedNoReason',
      'rejectedShort',
      'rejectedNoAdmin',
    ]) {
      expect(seen[name], name).toMatch(CHECK);
    }
    expect(seen['rejectedOk']).toBeNull();
  });

  it('a TrxID once over waiting and approved claims, in any institute; free again when rejected; one waiting claim per invoice', async () => {
    const a = await school();
    const b = await school();
    const seen = await rolledBack(async (tx) => {
      const out: Record<string, string | null> = {};
      const invoiceA = await openInvoiceIn(tx, a);
      await selfServeIn(tx, b.id);
      const invoiceB = await invoiceIn(tx, b.id);
      const taken = trx();
      const first = await claimIn(tx, a, { invoiceId: invoiceA, trxId: taken, amount: 1000 });
      // The same TrxID, another institute's claim (lower case too): the same answer.
      out['otherInstitute'] = await attempt(tx, () =>
        claimIn(tx, b, { invoiceId: invoiceB, trxId: taken.toLowerCase() }),
      );
      // A second waiting claim on the same invoice.
      out['waiting'] = await attempt(tx, () => claimIn(tx, a, { invoiceId: invoiceA }));
      // Approved: still taken.
      await approveIn(tx, first, 1000);
      out['approved'] = await attempt(tx, () =>
        claimIn(tx, b, { invoiceId: invoiceB, trxId: taken }),
      );
      // A rejected claim frees its TrxID, and its invoice for another claim.
      const other = trx();
      const second = await claimIn(tx, a, { invoiceId: invoiceA, trxId: other, amount: 1000 });
      await rejectIn(tx, second, 'Not on the bKash statement.');
      out['sameAgain'] = await attempt(tx, () =>
        claimIn(tx, a, { invoiceId: invoiceA, trxId: other, amount: 1000 }),
      );
      out['otherAfterReject'] = await attempt(tx, () =>
        claimIn(tx, b, { invoiceId: invoiceB, trxId: trx() }),
      );
      return out;
    });
    expect(seen['otherInstitute']).toMatch(UNIQUE);
    expect(seen['otherInstitute']).toMatch(/platform_payment_claims_trx_once/);
    expect(seen['waiting']).toMatch(/platform_payment_claims_one_waiting/);
    expect(seen['approved']).toMatch(/platform_payment_claims_trx_once/);
    expect(seen['sameAgain']).toBeNull();
    expect(seen['otherAfterReject']).toBeNull();
  });

  it('row-level security: an institute neither reads another’s claims nor claims for another’s invoice', async () => {
    const a = await school();
    const b = await school();
    const seen = await rolledBack(async (tx) => {
      const out: Record<string, unknown> = {};
      const invoiceA = await openInvoiceIn(tx, a);
      await selfServeIn(tx, b.id);
      const claimA = await claimIn(tx, a, { invoiceId: invoiceA });
      await asClaimant(tx, b.id, b.ownerId);
      out['read'] = await tx.$queryRaw`SELECT id FROM platform_payment_claims`;
      // B names A's institute: the policy.
      out['asA'] = await attempt(tx, async () => {
        await asClaimant(tx, b.id, b.ownerId);
        await tx.$executeRaw`
          INSERT INTO platform_payment_claims (id, tenant_id, invoice_id, trx_id, sender_number,
                                               amount_paisa, created_by)
          VALUES (gen_random_uuid(), ${a.id}::uuid, ${invoiceA}::uuid, ${trx()},
                  ${randomPhone()}, 100, ${b.ownerId}::uuid)`;
      });
      // B's institute with A's invoice: the composite foreign key (and the trigger's read).
      out['pointAtA'] = await attempt(tx, () => claimIn(tx, b, { invoiceId: invoiceA }));
      await asClaimant(tx, a.id, a.ownerId);
      out['own'] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text FROM platform_payment_claims`;
      out['claimA'] = claimA;
      return out;
    });
    expect(seen['read']).toEqual([]);
    // The trigger reads under the context's RLS, so it refuses first (A's owner is no member it
    // can see); tenant_isolation's WITH CHECK stands behind it.
    expect(seen['asA']).toMatch(/CLAIM_NOT_OWNER|row-level security/);
    expect(seen['pointAtA']).toMatch(/CLAIM_NOT_FOUND|foreign key/);
    expect(seen['own']).toEqual([{ id: seen['claimA'] }]);
  });

  it('the app login reads its own claims and inserts only the owner’s columns, as itself; it never updates, deletes or decides a claim', async () => {
    const a = await school({ status: 'ACTIVE' });
    const b = await school({ status: 'ACTIVE' });
    const { claimId, invoiceId } = await committedClaim(a, 3000);
    await committedClaim(b, 3000);
    const asA = <T>(fn: (tx: TenantTx) => Promise<T>) =>
      withContext(app, { tenantId: a.id, userId: a.ownerId }, fn);
    const own = await asA(
      (tx) => tx.$queryRaw<{ id: string }[]>`SELECT id::text FROM platform_payment_claims`,
    );
    expect(own).toEqual([{ id: claimId }]);
    const insert = (column: string, value: string) =>
      asA((tx) =>
        tx.$executeRawUnsafe(`
          INSERT INTO platform_payment_claims (id, tenant_id, invoice_id, trx_id, sender_number,
                                               amount_paisa, created_by, ${column})
          VALUES (gen_random_uuid(), '${a.id}', '${invoiceId}', '${trx()}', '${randomPhone()}',
                  100, '${a.ownerId}', ${value})`),
      );
    await expect(insert('status', "'APPROVED'")).rejects.toThrow(DENIED);
    await expect(insert('decided_at', 'now()')).rejects.toThrow(DENIED);
    await expect(insert('created_at', 'now()')).rejects.toThrow(DENIED);
    // Another person named as the claimant: the trigger (and behind it the restrictive policy).
    await expect(
      asA(
        (tx) => tx.$executeRaw`
          INSERT INTO platform_payment_claims (id, tenant_id, invoice_id, trx_id, sender_number,
                                               amount_paisa, created_by)
          VALUES (gen_random_uuid(), ${a.id}::uuid, ${invoiceId}::uuid, ${trx()},
                  ${randomPhone()}, 100, ${b.ownerId}::uuid)`,
      ),
    ).rejects.toThrow(/CLAIM_NOT_OWNER/);
    for (const sql of [
      `UPDATE platform_payment_claims SET amount_paisa = 1 WHERE id = '${claimId}'`,
      `UPDATE platform_payment_claims SET status = 'REJECTED' WHERE id = '${claimId}'`,
      `DELETE FROM platform_payment_claims WHERE id = '${claimId}'`,
      `SELECT platform_approve_payment_claim('${claimId}', 100, NULL)`,
      `SELECT platform_reject_payment_claim('${claimId}', 'no payment', NULL)`,
      `SELECT platform_list_payment_claims(NULL, 0, 10)`,
    ]) {
      await expect(
        asA((tx) => tx.$executeRawUnsafe(sql)),
        sql,
      ).rejects.toThrow(DENIED);
    }
    // B's owner sees B's claim only.
    const bOwn = await withContext(
      app,
      { tenantId: b.id, userId: b.ownerId },
      (tx) =>
        tx.$queryRaw<{ tenant_id: string }[]>`SELECT tenant_id::text FROM platform_payment_claims`,
    );
    expect(bOwn).toEqual([{ tenant_id: b.id }]);
  });

  // ─────────────────────────── Approving and rejecting (SS-5b.8 to SS-5b.10) ───────────────────────────

  it('approve: a payment by bKash with the TrxID as its reference, on the day claimed, by the admin; in full the invoice is PAID, in part it stays open; audited', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const invoiceId = await openInvoiceIn(tx, t, 50_000);
      const trxId = trx();
      const part = await claimIn(tx, t, { invoiceId, trxId, amount: 30_000 });
      // The admin confirms less than claimed (the statement showed 20,000).
      const paymentId = await approveIn(tx, part, 20_000);
      const afterPart = await invoiceOf(tx, t.id, invoiceId);
      const rest = await claimIn(tx, t, { invoiceId, amount: 30_000 });
      await approveIn(tx, rest, 30_000);
      return {
        today,
        trxId,
        paymentId,
        afterPart,
        afterAll: await invoiceOf(tx, t.id, invoiceId),
        claim: await claimOf(tx, part),
        payments: await paymentsOf(tx, t.id, invoiceId),
        platform: await platformAuditIn(tx, t.id, 'PAYMENT_CLAIM_APPROVE'),
        recorded: await platformAuditIn(tx, t.id, 'PAYMENT_RECORD'),
        own: await ownAuditIn(tx, t.id, 'platform_payment_claim'),
      };
    });
    expect(seen.afterPart).toEqual({ status: 'ISSUED', paid_paisa: 20_000 });
    expect(seen.afterAll).toEqual({ status: 'PAID', paid_paisa: 50_000 });
    expect(seen.claim).toMatchObject({
      status: 'APPROVED',
      decided_by: session.adminId,
      payment_id: seen.paymentId,
      reject_reason: null,
    });
    // One transaction: both payments share created_at, so find the first by its id.
    expect(seen.payments.find((p) => p.id === seen.paymentId)).toEqual({
      id: seen.paymentId,
      amount_paisa: 20_000,
      method: 'BKASH',
      reference: seen.trxId,
      paid_on: seen.today,
      recorded_by_id: session.adminId,
    });
    expect(seen.payments).toHaveLength(2);
    expect(seen.platform).toHaveLength(2);
    expect(seen.platform.find((r) => r.details['paymentId'] === seen.paymentId)).toMatchObject({
      actor: 'ADMIN',
      admin_id: session.adminId,
      ip: '127.0.0.1',
      details: { paymentId: seen.paymentId, amountPaisa: 20_000, claimedPaisa: 30_000 },
    });
    expect(seen.recorded).toHaveLength(2);
    expect(seen.own.map((r) => [r.action, r.actor_user_id, r.new_values?.['via']])).toEqual([
      ['UPDATE', null, 'platform'],
      ['UPDATE', null, 'platform'],
    ]);
  });

  it('approve refuses: a claim decided already, a void or paid invoice, an amount below ৳0.01 or above what is due', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const out: Record<string, string | null> = {};
      const invoiceId = await openInvoiceIn(tx, t, 50_000);
      const claim = await claimIn(tx, t, { invoiceId, amount: 50_000 });
      out['zero'] = await attempt(tx, () => approveIn(tx, claim, 0));
      out['above'] = await attempt(tx, () => approveIn(tx, claim, 50_001));
      const rejected = await claimIn(tx, t, {
        invoiceId: await invoiceIn(tx, t.id, { start: monthAgo(await todayOf(tx), 1) }),
      });
      await rejectIn(tx, rejected, 'Not on the bKash statement.');
      out['rejected'] = await attempt(tx, () => approveIn(tx, rejected, 100));
      await approveIn(tx, claim, 50_000);
      out['twice'] = await attempt(tx, () => approveIn(tx, claim, 50_000));
      // A claim whose invoice was paid by the form meanwhile.
      const other = await invoiceIn(tx, t.id, {
        start: monthAgo(await todayOf(tx), 2),
        total: 1000,
      });
      const late = await claimIn(tx, t, { invoiceId: other, amount: 1000 });
      await payIn(tx, other, 1000, { method: 'CASH' });
      out['paid'] = await attempt(tx, () => approveIn(tx, late, 1000));
      // A claim whose invoice was voided meanwhile. Since SS-5a4.5 an admin's void waits for the
      // claim (refused); an invoice voided before that change (written as the void wrote it, as
      // the owner role) still refuses its claim's approval.
      const voided = await invoiceIn(tx, t.id, {
        start: monthAgo(await todayOf(tx), 3),
        total: 1000,
      });
      const gone = await claimIn(tx, t, { invoiceId: voided, amount: 1000 });
      out['voidWaits'] = await attempt(tx, () => voidIn(tx, voided));
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`
        UPDATE platform_invoices
        SET status = 'VOID', void_reason = 'issued in error', voided_at = now(), updated_at = now()
        WHERE id = ${voided}::uuid`;
      out['void'] = await attempt(tx, () => approveIn(tx, gone, 1000));
      out['missing'] = await attempt(tx, () => approveIn(tx, randomUUID(), 1000));
      return out;
    });
    expect(seen['zero']).toMatch(/PLATFORM_BAD_AMOUNT/);
    expect(seen['above']).toMatch(/PLATFORM_BAD_AMOUNT/);
    expect(seen['rejected']).toMatch(/PLATFORM_CLAIM_DECIDED/);
    expect(seen['twice']).toMatch(/PLATFORM_CLAIM_DECIDED/);
    expect(seen['paid']).toMatch(/PLATFORM_INVOICE_CLOSED/);
    expect(seen['voidWaits']).toMatch(/PLATFORM_INVOICE_HAS_PENDING_CLAIM/);
    expect(seen['void']).toMatch(/PLATFORM_INVOICE_CLOSED/);
    expect(seen['missing']).toMatch(/PLATFORM_NOT_FOUND/);
  });

  // The review of #218, round 1 (M1): the rule binds self-serve institutes only, compares the
  // reference's letters and digits (any case, spaces or punctuation), only when they look like a
  // TrxID, and lets one Send Money cover two invoices of the same institute (SS-5b.9).
  // SS-5b.9 for a self-serve institute (the review of #218, round 1, M1; the security reviews of
  // b32a06a1 and of its follow-up): the reference is the TrxID alone, trimmed and upper-cased,
  // checked before anything is dropped (`Tx ABC1234567` must not pass as `TXABC1234567`), stored
  // so; refused on the same invoice and in another institute, by either path; the form may split
  // one Send Money over two of the institute's own invoices.
  it('a bKash reference of a self-serve institute: the TrxID alone, stored upper-cased; refused on the same invoice and in another institute by either path; split over two of its own invoices by the form; cash not checked', async () => {
    const t = await school();
    const other = await school();
    const seen = await rolledBack(async (tx) => {
      const out: Record<string, unknown> = {};
      const today = await todayOf(tx);
      const invoiceId = await openInvoiceIn(tx, t, 50_000);
      const second = await invoiceIn(tx, t.id, { start: monthAgo(today, 1) });
      await selfServeIn(tx, other.id);
      const otherInvoice = await invoiceIn(tx, other.id);
      const used = trx();
      // Anything but the TrxID alone: words, a label, a placeholder, a space or a dash inside.
      for (const [name, reference] of [
        ['tx', `Tx ${used}`],
        ['label', `ID: ${used}`],
        ['pending', 'N/A pending'],
        ['spaced', `${used.slice(0, 3)} ${used.slice(3)}`],
        ['dashed', `${used.slice(0, 3)}-${used.slice(3)}`],
        ['wordy', `TRX ${used} PAID`],
        ['dash', '-'],
        ['na', 'N/A'],
        ['short', 'AB12345'],
        ['long', 'ABCDEF1234567'],
        ['blank', '  '],
      ] as const) {
        out[name] = await attempt(tx, () => payIn(tx, invoiceId, 100, { reference }));
      }
      out['noReference'] = await attempt(tx, () => payIn(tx, invoiceId, 100));
      // The TrxID alone, any case, spaces around it: accepted, stored upper-cased.
      await payIn(tx, invoiceId, 1000, { reference: ` ${used.toLowerCase()} ` });
      out['stored'] = (await paymentsOf(tx, t.id, invoiceId)).map((p) => p.reference);
      // The same invoice again; another institute; one Send Money over its own two invoices.
      out['sameInvoice'] = await attempt(tx, () => payIn(tx, invoiceId, 1000, { reference: used }));
      out['otherForm'] = await attempt(tx, () =>
        payIn(tx, otherInvoice, 1000, { reference: used }),
      );
      out['split'] = await attempt(tx, () => payIn(tx, second, 1000, { reference: used }));
      // By a claim: on the same invoice, then in another institute (each rejected after).
      const own = await claimIn(tx, t, { invoiceId, trxId: used, amount: 1000 });
      out['claimSameInvoice'] = await attempt(tx, () => approveIn(tx, own, 1000));
      await rejectIn(tx, own, 'The TrxID was recorded already.');
      const theirs = await claimIn(tx, other, {
        invoiceId: otherInvoice,
        trxId: used,
        amount: 1000,
      });
      out['claimOther'] = await attempt(tx, () => approveIn(tx, theirs, 1000));
      await rejectIn(tx, theirs, 'The TrxID belongs to another payment.');
      // A claim approved first, then the form: its other invoice yes, another institute no.
      const fresh = trx();
      const approved = await claimIn(tx, t, { invoiceId, trxId: fresh, amount: 1000 });
      await approveIn(tx, approved, 1000);
      out['formAfterClaimSame'] = await attempt(tx, () =>
        payIn(tx, invoiceId, 1000, { reference: fresh.toLowerCase() }),
      );
      out['formAfterClaimSplit'] = await attempt(tx, () =>
        payIn(tx, second, 1000, { reference: fresh }),
      );
      out['formAfterClaimOther'] = await attempt(tx, () =>
        payIn(tx, otherInvoice, 1000, { reference: fresh }),
      );
      // Not bKash: no such rule (a bank's reference may repeat).
      out['cash'] = await attempt(tx, () =>
        payIn(tx, invoiceId, 1000, { method: 'CASH', reference: used }),
      );
      out['used'] = used;
      return out;
    });
    expect(seen['stored']).toEqual([seen['used']]);
    for (const name of [
      'tx',
      'label',
      'pending',
      'spaced',
      'dashed',
      'wordy',
      'dash',
      'na',
      'short',
      'long',
      'blank',
      'noReference',
    ]) {
      expect(seen[name], name).toMatch(/PLATFORM_BKASH_REFERENCE_SHAPE/);
    }
    for (const name of [
      'sameInvoice',
      'otherForm',
      'claimSameInvoice',
      'claimOther',
      'formAfterClaimSame',
      'formAfterClaimOther',
    ]) {
      expect(seen[name], name).toMatch(/PLATFORM_BKASH_REFERENCE_USED/);
    }
    for (const name of ['split', 'formAfterClaimSplit', 'cash']) {
      expect(seen[name], name).toBeNull();
    }
  });

  // An older payment may hold a reference with spaces or dashes: it is compared by its letters and
  // digits, upper-cased.
  it('an older bKash payment’s reference with spaces or dashes still holds its TrxID', async () => {
    const t = await school();
    const other = await school();
    const seen = await rolledBack(async (tx) => {
      const invoiceId = await openInvoiceIn(tx, t);
      await selfServeIn(tx, other.id);
      const otherInvoice = await invoiceIn(tx, other.id);
      const old = trx();
      await payIn(tx, otherInvoice, 1000, { reference: old });
      // As a payment recorded before this step stored it.
      await asOwnerRole(tx, other.id);
      await tx.$executeRaw`UPDATE platform_payments
        SET reference = ${`${old.slice(0, 3).toLowerCase()}-${old.slice(3, 6)} ${old.slice(6)}`}
        WHERE invoice_id = ${otherInvoice}::uuid`;
      return { form: await attempt(tx, () => payIn(tx, invoiceId, 1000, { reference: old })) };
    });
    expect(seen.form).toMatch(/PLATFORM_BKASH_REFERENCE_USED/);
  });

  // The review of #218, round 2 (N1): a stored reference holds a TrxID it carries as a whole word
  // (`TrxID: ABC1234567`, `Trx abc1234567`), typed so on a platform-made institute or recorded
  // before #218; one with a letter or digit joined to it (`ABC12345677`) is another reference.
  it('a stored bKash reference holds a TrxID it carries as a whole word, for the form and the approval', async () => {
    const made = await school();
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const [x, y, z] = [trx(), trx(), trx()];
      // On a platform-made institute, as typed.
      const madeInvoice = await invoiceIn(tx, made.id);
      await payIn(tx, madeInvoice, 100, { reference: `TrxID: ${x}` });
      await payIn(tx, madeInvoice, 100, { reference: `${z}7` });
      const first = await openInvoiceIn(tx, t);
      const second = await invoiceIn(tx, t.id, { start: monthAgo(today, 1) });
      // On the institute's own first invoice, as a payment recorded before #218 stored it. The
      // form lets another invoice of the institute hold it, so on the second invoice only the
      // approval's own check refuses it.
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`INSERT INTO platform_payments (id, tenant_id, invoice_id, amount_paisa,
                                                          method, reference, paid_on,
                                                          recorded_by_id)
        VALUES (gen_random_uuid(), ${t.id}::uuid, ${first}::uuid, 100, 'BKASH',
                ${`Trx ${y.toLowerCase()}`}, ${today}::date, ${session.adminId}::uuid)`;
      const out: Record<string, unknown> = {
        formX: await attempt(tx, () => payIn(tx, first, 100, { reference: x })),
        formY: await attempt(tx, () => payIn(tx, first, 100, { reference: y })),
      };
      const claimX = await claimIn(tx, t, { invoiceId: first, trxId: x, amount: 100 });
      const claimY = await claimIn(tx, t, { invoiceId: second, trxId: y, amount: 100 });
      out['approveX'] = await attempt(tx, () => approveIn(tx, claimX, 100));
      out['approveY'] = await attempt(tx, () => approveIn(tx, claimY, 100));
      out['first'] = (await paymentsOf(tx, t.id, first)).map((p) => p.reference);
      out['second'] = await paymentsOf(tx, t.id, second);
      out['formZ'] = await attempt(tx, () => payIn(tx, second, 100, { reference: z }));
      out['y'] = y;
      return out;
    });
    for (const name of ['formX', 'formY', 'approveX', 'approveY']) {
      expect(seen[name], name).toMatch(/PLATFORM_BKASH_REFERENCE_USED/);
    }
    expect(seen['first']).toEqual([`Trx ${(seen['y'] as string).toLowerCase()}`]);
    expect(seen['second']).toEqual([]);
    expect(seen['formZ']).toBeNull();
  });

  it('a platform-made institute keeps the payment form as before #218: one bKash reference on two invoices or twice on one, words around it, placeholders or none, stored as typed; a self-serve institute may not reuse it', async () => {
    const made = await school();
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const out: Record<string, unknown> = {};
      const today = await todayOf(tx);
      const first = await invoiceIn(tx, made.id);
      const second = await invoiceIn(tx, made.id, { start: monthAgo(today, 1) });
      const ref = trx();
      await payIn(tx, first, 1000, { reference: ref });
      out['twoInvoices'] = await attempt(tx, () => payIn(tx, second, 1000, { reference: ref }));
      out['sameInvoice'] = await attempt(tx, () =>
        payIn(tx, first, 1000, { reference: ` ${ref.toLowerCase()} ` }),
      );
      await payIn(tx, first, 100, { reference: '-' });
      out['dash'] = await attempt(tx, () => payIn(tx, second, 100, { reference: '-' }));
      // What a self-serve institute may not use: words around a TrxID, a placeholder, none.
      out['wordy'] = await attempt(tx, () =>
        payIn(tx, second, 100, { reference: `TRX ${ref} PAID` }),
      );
      out['na'] = await attempt(tx, () => payIn(tx, second, 100, { reference: 'N/A' }));
      out['none'] = await attempt(tx, () => payIn(tx, second, 100));
      // One transaction: one created_at, so sorted.
      out['stored'] = (await paymentsOf(tx, made.id, first)).map((p) => p.reference).sort();
      // A self-serve institute's payment with the same reference: another institute holds it.
      const invoiceId = await openInvoiceIn(tx, t);
      out['selfServe'] = await attempt(tx, () => payIn(tx, invoiceId, 1000, { reference: ref }));
      out['ref'] = ref;
      return out;
    });
    for (const name of ['twoInvoices', 'sameInvoice', 'dash', 'wordy', 'na', 'none']) {
      expect(seen[name], name).toBeNull();
    }
    const ref = seen['ref'] as string;
    expect(seen['stored']).toEqual(['-', ref, ref.toLowerCase()].sort());
    expect(seen['selfServe']).toMatch(/PLATFORM_BKASH_REFERENCE_USED/);
  });

  // The security review of b32a06a1 (a): the claim's guard cannot see payments, so an owner may
  // claim on invoice 2 a TrxID the form recorded on invoice 1. The approval refuses a TrxID any
  // bKash payment holds, whatever its institute or invoice: only the form splits one Send Money.
  it('an approval refuses a TrxID any bKash payment holds, even on another invoice of the same institute; nothing is written', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const first = await openInvoiceIn(tx, t);
      const second = await invoiceIn(tx, t.id, { start: monthAgo(today, 1) });
      const x = trx();
      await payIn(tx, first, 1000, { reference: x });
      const claim = await claimIn(tx, t, { invoiceId: second, trxId: x, amount: 1000 });
      return {
        approve: await attempt(tx, () => approveIn(tx, claim, 1000)),
        claim: await claimOf(tx, claim),
        payments: await paymentsOf(tx, t.id, second),
        invoice: await invoiceOf(tx, t.id, second),
      };
    });
    expect(seen.approve).toMatch(/PLATFORM_BKASH_REFERENCE_USED/);
    expect(seen.claim).toMatchObject({ status: 'PENDING', payment_id: null });
    expect(seen.payments).toEqual([]);
    expect(seen.invoice).toEqual({ status: 'ISSUED', paid_paisa: 0 });
  });

  // The review of #218, round 2 (S2): the approval compares an older payment's reference by its
  // letters and digits too (`abc-123 4567` holds ABC1234567), not as stored.
  it('an approval refuses a TrxID an older bKash payment holds with dashes and spaces, on another invoice of the same institute; nothing is written', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const first = await openInvoiceIn(tx, t);
      const second = await invoiceIn(tx, t.id, { start: monthAgo(today, 1) });
      const x = trx();
      // As a payment recorded before #218 stored it: inserted directly, past the form's rule.
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`INSERT INTO platform_payments (id, tenant_id, invoice_id, amount_paisa,
                                                          method, reference, paid_on,
                                                          recorded_by_id)
        VALUES (gen_random_uuid(), ${t.id}::uuid, ${first}::uuid, 1000, 'BKASH',
                ${`${x.slice(0, 3).toLowerCase()}-${x.slice(3, 6)} ${x.slice(6)}`}, ${today}::date,
                ${session.adminId}::uuid)`;
      const claim = await claimIn(tx, t, { invoiceId: second, trxId: x, amount: 1000 });
      return {
        approve: await attempt(tx, () => approveIn(tx, claim, 1000)),
        claim: await claimOf(tx, claim),
        payments: await paymentsOf(tx, t.id, second),
        invoice: await invoiceOf(tx, t.id, second),
      };
    });
    expect(seen.approve).toMatch(/PLATFORM_BKASH_REFERENCE_USED/);
    expect(seen.claim).toMatchObject({ status: 'PENDING', payment_id: null });
    expect(seen.payments).toEqual([]);
    expect(seen.invoice).toEqual({ status: 'ISSUED', paid_paisa: 0 });
  });

  it('two approvals of one claim at once: one payment, the other refused', async () => {
    const t = await school({ status: 'ACTIVE' });
    const trxId = trx();
    // Committed (see the header): self-serve, ACTIVE, no plan; the bKash number put back.
    const { claimId, invoiceId } = await committedClaim(t, 7000, trxId);
    const approve = () =>
      withPlatformSession(platform, session.tokenHash, async (tx) => {
        const [row] = await tx.$queryRaw<{ id: string }[]>`
          SELECT platform_approve_payment_claim(${claimId}::uuid, 7000, NULL)::text AS id`;
        await tx.$executeRaw`SELECT pg_sleep(0.2)`;
        return row!.id;
      });
    const results = await Promise.allSettled([approve(), approve()]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(String(refused.reason)).toMatch(/PLATFORM_CLAIM_DECIDED|PLATFORM_INVOICE_CLOSED/);
    const payments = await withTenant(
      app,
      t.id,
      (tx) =>
        tx.$queryRaw<{ reference: string }[]>`
        SELECT reference FROM platform_payments WHERE invoice_id = ${invoiceId}::uuid`,
    );
    expect(payments).toEqual([{ reference: trxId }]);
  });

  // The review of #218, round 1 (S2): in part, the invoice stays open, so only the claim's own
  // lock and its read after it stop a second payment (without them the loser is refused by the
  // reference rule, not as a decided claim).
  it('two approvals of one claim in part at once: one payment, the other PLATFORM_CLAIM_DECIDED', async () => {
    const t = await school({ status: 'ACTIVE' });
    const trxId = trx();
    const { claimId, invoiceId } = await committedClaim(t, 7000, trxId);
    const approve = () =>
      withPlatformSession(platform, session.tokenHash, async (tx) => {
        const [row] = await tx.$queryRaw<{ id: string }[]>`
          SELECT platform_approve_payment_claim(${claimId}::uuid, 3000, NULL)::text AS id`;
        await tx.$executeRaw`SELECT pg_sleep(0.3)`;
        return row!.id;
      });
    const results = await Promise.allSettled([approve(), approve()]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(String(refused.reason)).toMatch(/PLATFORM_CLAIM_DECIDED/);
    const [invoice] = await withTenant(
      app,
      t.id,
      (tx) =>
        tx.$queryRaw<{ status: string; paid_paisa: number; payments: number }[]>`
        SELECT i.status::text, i.paid_paisa,
               (SELECT count(*)::int FROM platform_payments p WHERE p.invoice_id = i.id) AS payments
        FROM platform_invoices i WHERE i.id = ${invoiceId}::uuid`,
    );
    expect(invoice).toEqual({ status: 'ISSUED', paid_paisa: 3000, payments: 1 });
  });

  // The review of #218, round 1 (S2): two institutes' payments do not lock each other's rows, so
  // only the advisory lock on the reference stops both from passing the check.
  it('two self-serve institutes’ form payments with one bKash reference at once: one payment, the other refused', async () => {
    const a = await school({ status: 'ACTIVE' });
    const b = await school({ status: 'ACTIVE' });
    const ref = trx();
    const invoices = [await committedInvoice(a, 7000), await committedInvoice(b, 7000)];
    const pay = (invoiceId: string) =>
      withPlatformSession(platform, session.tokenHash, async (tx) => {
        await tx.$executeRaw`SELECT platform_record_payment(${invoiceId}::uuid, 1000, 'BKASH',
          ${ref}, (now() AT TIME ZONE 'Asia/Dhaka')::date, NULL)`;
        await tx.$executeRaw`SELECT pg_sleep(0.3)`;
      });
    const results = await Promise.allSettled(invoices.map(pay));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(String(refused.reason)).toMatch(/PLATFORM_BKASH_REFERENCE_USED/);
    const count = async (tenantId: string, invoiceId: string) =>
      (
        await withTenant(
          app,
          tenantId,
          (tx) =>
            tx.$queryRaw<{ n: number }[]>`
            SELECT count(*)::int AS n FROM platform_payments WHERE invoice_id = ${invoiceId}::uuid`,
        )
      )[0]!.n;
    expect((await count(a.id, invoices[0]!)) + (await count(b.id, invoices[1]!))).toBe(1);
  });

  // The review of #218, round 1 (N10): every function of this step that decides or pays runs
  // under READ COMMITTED only (lock, then read). Since SS-5a4.5 the void too: its read of the
  // claims after the invoice's lock must see a claim committed while it waited.
  it('the claim’s decisions, the payment, the void and the lift run under READ COMMITTED only', async () => {
    for (const level of ['RepeatableRead', 'Serializable'] as const) {
      const run = (fn: (tx: TenantTx) => Promise<unknown>) =>
        owner.$transaction((tx) => fn(tx as unknown as TenantTx), { isolationLevel: level });
      await expect(
        run(async (tx) => {
          await asPlatform(tx);
          await tx.$queryRaw`SELECT platform_approve_payment_claim(${randomUUID()}::uuid, 1000,
            NULL)::text`;
        }),
        `approve ${level}`,
      ).rejects.toThrow(/PLATFORM_READ_COMMITTED/);
      await expect(
        run(async (tx) => {
          await asPlatform(tx);
          await tx.$executeRaw`SELECT platform_reject_payment_claim(${randomUUID()}::uuid,
            'Not on the statement.', NULL)`;
        }),
        `reject ${level}`,
      ).rejects.toThrow(/PLATFORM_READ_COMMITTED/);
      await expect(
        run(async (tx) => {
          await asPlatform(tx);
          await tx.$executeRaw`SELECT platform_record_payment(${randomUUID()}::uuid, 1000, 'BKASH',
            NULL, (now() AT TIME ZONE 'Asia/Dhaka')::date, NULL)`;
        }),
        `payment ${level}`,
      ).rejects.toThrow(/PLATFORM_READ_COMMITTED/);
      await expect(
        run(async (tx) => {
          await asPlatform(tx);
          await tx.$executeRaw`SELECT platform_void_invoice(${randomUUID()}::uuid,
            'issued by mistake', NULL)`;
        }),
        `void ${level}`,
      ).rejects.toThrow(/PLATFORM_READ_COMMITTED/);
      await expect(
        run(async (tx) => {
          await asSystem(tx);
          await tx.$queryRaw`SELECT platform_system_lift()`;
        }),
        `lift ${level}`,
      ).rejects.toThrow(/PLATFORM_READ_COMMITTED/);
    }
  });

  it('reject: a reason of 3 to 500 characters, kept for the owner, audited; the claim stays', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const out: Record<string, unknown> = {};
      const invoiceId = await openInvoiceIn(tx, t);
      const claim = await claimIn(tx, t, { invoiceId });
      out['none'] = await attempt(tx, () => rejectIn(tx, claim, null));
      out['short'] = await attempt(tx, () => rejectIn(tx, claim, '  no '));
      out['long'] = await attempt(tx, () => rejectIn(tx, claim, 'x'.repeat(501)));
      await rejectIn(tx, claim, '  The TrxID is not on the bKash statement. ');
      out['twice'] = await attempt(tx, () => rejectIn(tx, claim, 'Again, not found.'));
      out['claim'] = await claimOf(tx, claim);
      // The owner sees the reason.
      await asClaimant(tx, t.id, t.ownerId);
      out['own'] = await tx.$queryRaw`
        SELECT status::text, reject_reason FROM platform_payment_claims`;
      out['platform'] = await platformAuditIn(tx, t.id, 'PAYMENT_CLAIM_REJECT');
      out['audit'] = await ownAuditIn(tx, t.id, 'platform_payment_claim');
      out['invoice'] = await invoiceOf(tx, t.id, invoiceId);
      return out;
    });
    for (const name of ['none', 'short', 'long']) {
      expect(seen[name], name).toMatch(/PLATFORM_REASON_REQUIRED/);
    }
    expect(seen['twice']).toMatch(/PLATFORM_CLAIM_DECIDED/);
    expect(seen['claim']).toMatchObject({
      status: 'REJECTED',
      reject_reason: 'The TrxID is not on the bKash statement.',
      decided_by: session.adminId,
      payment_id: null,
    });
    expect(seen['own']).toEqual([
      { status: 'REJECTED', reject_reason: 'The TrxID is not on the bKash statement.' },
    ]);
    expect(seen['platform']).toEqual([
      expect.objectContaining({
        actor: 'ADMIN',
        admin_id: session.adminId,
        details: expect.objectContaining({ reason: 'The TrxID is not on the bKash statement.' }),
      }),
    ]);
    expect(seen['audit']).toHaveLength(1);
    expect(seen['invoice']).toEqual({ status: 'ISSUED', paid_paisa: 0 });
  });

  // ─────────────────────── A void waits for the invoice's claim (SS-5a4.5) ───────────────────────
  // The review of #221, round 2 (S2; default, owner to confirm, 31 Dec 2026): an admin could void
  // an invoice whose owner's bKash claim was still waiting; the claim's approval was then refused
  // (PLATFORM_INVOICE_CLOSED), the claim stayed PENDING, and the month was billed again (with its
  // catch-up, since SS-5a4.2): an owner who had paid by bKash was billed twice. Now the void is
  // refused while a claim on the invoice waits (the admin rejects it to void the invoice; an
  // approval is a payment, and the void stays refused), and a claim is never written on an
  // invoice a void is closing: it locks the institute, then the invoice, and reads the invoice
  // after the lock.

  it('a void is refused while the owner’s bKash claim on the invoice waits: the invoice stays ISSUED, the claim PENDING, nothing audited; another invoice is voided as before (SS-5a4.5)', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const invoiceId = await openInvoiceIn(tx, t, 50_000);
      const claim = await claimIn(tx, t, { invoiceId, amount: 50_000 });
      const other = await invoiceIn(tx, t.id, { start: monthAgo(today, 1) });
      const refused = await attempt(tx, () => voidIn(tx, invoiceId));
      await voidIn(tx, other);
      return {
        today,
        refused,
        invoice: await invoiceOf(tx, t.id, invoiceId),
        claim: await claimOf(tx, claim),
        other: await invoiceOf(tx, t.id, other),
        platform: await platformAuditIn(tx, t.id, 'INVOICE_VOID'),
        audit: await ownAuditIn(tx, t.id, 'platform_invoice'),
      };
    });
    expect(seen.refused).toMatch(/PLATFORM_INVOICE_HAS_PENDING_CLAIM/);
    expect(seen.invoice).toEqual({ status: 'ISSUED', paid_paisa: 0 });
    expect(seen.claim).toMatchObject({
      status: 'PENDING',
      decided_by: null,
      decided_at: null,
      payment_id: null,
    });
    expect(seen.other).toEqual({ status: 'VOID', paid_paisa: 0 });
    // Only the other invoice's void is audited, on either side.
    expect(seen.platform.map((r) => r.details['periodStart'])).toEqual([monthAgo(seen.today, 1)]);
    expect(seen.audit).toEqual([
      expect.objectContaining({
        action: 'UPDATE',
        new_values: expect.objectContaining({ status: 'VOID' }),
      }),
    ]);
  });

  it('the void once the claim is decided: rejected, voided; approved in full, PAID and refused as before; in part, PLATFORM_INVOICE_HAS_PAYMENTS as before, a second claim waiting or not; a claim on the voided invoice refused (SS-5a4.5)', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const out: Record<string, unknown> = {};
      const rejected = await openInvoiceIn(tx, t, 50_000);
      const first = await claimIn(tx, t, { invoiceId: rejected, amount: 50_000 });
      await rejectIn(tx, first, 'Not on the bKash statement.');
      out['rejected'] = await attempt(tx, () => voidIn(tx, rejected));
      out['rejectedInvoice'] = await invoiceOf(tx, t.id, rejected);
      out['rejectedClaim'] = (await claimOf(tx, first)).status;
      const full = await invoiceIn(tx, t.id, { start: monthAgo(today, 1), total: 30_000 });
      await approveIn(tx, await claimIn(tx, t, { invoiceId: full, amount: 30_000 }), 30_000);
      out['fullInvoice'] = await invoiceOf(tx, t.id, full);
      out['full'] = await attempt(tx, () => voidIn(tx, full));
      const part = await invoiceIn(tx, t.id, { start: monthAgo(today, 2), total: 30_000 });
      await approveIn(tx, await claimIn(tx, t, { invoiceId: part, amount: 10_000 }), 10_000);
      out['part'] = await attempt(tx, () => voidIn(tx, part));
      // A second claim, for the rest, waiting: the payments' refusal still comes first.
      await claimIn(tx, t, { invoiceId: part, amount: 20_000 });
      out['partWaiting'] = await attempt(tx, () => voidIn(tx, part));
      out['partInvoice'] = await invoiceOf(tx, t.id, part);
      out['claimOnVoid'] = await attempt(tx, () =>
        claimIn(tx, t, { invoiceId: rejected, amount: 100 }),
      );
      return out;
    });
    expect(seen['rejected']).toBeNull();
    expect(seen['rejectedInvoice']).toEqual({ status: 'VOID', paid_paisa: 0 });
    expect(seen['rejectedClaim']).toBe('REJECTED');
    expect(seen['fullInvoice']).toEqual({ status: 'PAID', paid_paisa: 30_000 });
    expect(seen['full']).toMatch(/PLATFORM_INVOICE_CLOSED/);
    expect(seen['part']).toMatch(/PLATFORM_INVOICE_HAS_PAYMENTS/);
    expect(seen['partWaiting']).toMatch(/PLATFORM_INVOICE_HAS_PAYMENTS/);
    expect(seen['partInvoice']).toEqual({ status: 'ISSUED', paid_paisa: 10_000 });
    expect(seen['claimOnVoid']).toMatch(/CLAIM_INVOICE_CLOSED/);
  });

  // The race, on two connections (committed, see the header). The claim first: the void waits for
  // the claim's transaction (its locks on the invoice), then reads the claim, committed, and is
  // refused. A void that read the claims before its lock would miss it and void the invoice.
  it('a claim submitted first, a void while it is open: the void waits, then is refused; the claim stays PENDING on an ISSUED invoice (SS-5a4.5)', async () => {
    const t = await school({ status: 'ACTIVE' });
    const invoiceId = await committedInvoice(t, 7000);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: (pid: number) => void;
    const claimPid = new Promise<number>((r) => (held = r));
    const submission = submitClaim(t, invoiceId, 7000, (tx) => holdOpen(tx, held, gate));
    const pid = await claimPid;
    const voiding = withPlatformSession(
      platform,
      session.tokenHash,
      (tx) => tx.$executeRaw`SELECT platform_void_invoice(${invoiceId}::uuid, 'issued by mistake',
        NULL)`,
      { timeout: BILLING_RUN_TIMEOUT },
    );
    const refused = expect(voiding).rejects.toThrow(/PLATFORM_INVOICE_HAS_PENDING_CLAIM/);
    try {
      await untilBlocking(pid);
    } finally {
      release();
    }
    await submission;
    await refused;
    expect(await committedStateOf(t.id, invoiceId)).toEqual({
      status: 'ISSUED',
      paid_paisa: 0,
      claims: ['PENDING'],
    });
  });

  // The void first: the claim waits for the void's transaction (the invoice's lock), then reads
  // the invoice, VOID, and is refused. Before, the claim's trigger read the invoice unlocked, as
  // ISSUED, and its foreign key's lock only waited: the claim was written PENDING on a VOID
  // invoice.
  it('a void first, a claim submitted while it is open: the claim waits, then is refused CLAIM_INVOICE_CLOSED; never a PENDING claim on a VOID invoice (SS-5a4.5)', async () => {
    const t = await school({ status: 'ACTIVE' });
    const invoiceId = await committedInvoice(t, 7000);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: (pid: number) => void;
    const voidPid = new Promise<number>((r) => (held = r));
    const voiding = withPlatformSession(
      platform,
      session.tokenHash,
      async (tx) => {
        await tx.$executeRaw`SELECT platform_void_invoice(${invoiceId}::uuid, 'issued by mistake',
          NULL)`;
        await holdOpen(tx, held, gate);
      },
      { timeout: BILLING_RUN_TIMEOUT },
    );
    const pid = await voidPid;
    const submission = submitClaim(t, invoiceId, 7000);
    const refused = expect(submission).rejects.toThrow(/CLAIM_INVOICE_CLOSED/);
    try {
      await untilBlocking(pid);
    } finally {
      release();
    }
    await voiding;
    await refused;
    expect(await committedStateOf(t.id, invoiceId)).toEqual({
      status: 'VOID',
      paid_paisa: 0,
      claims: [],
    });
  });

  // The same lock, the other writer: a payment in progress (the form) holds the invoice, so a
  // claim waits for it and reads what is left after it. Before, the claim read the invoice
  // unlocked and could be written PENDING on an invoice the payment made PAID (#218, round 1, N5).
  it('a payment first, a claim submitted while it is open: the claim waits, then is refused on what the payment left (SS-5a4.5)', async () => {
    for (const [paid, refusal] of [
      [7000, /CLAIM_INVOICE_CLOSED/],
      [3000, /CLAIM_BAD_AMOUNT/],
    ] as const) {
      const t = await school({ status: 'ACTIVE' });
      const invoiceId = await committedInvoice(t, 7000);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let held!: (pid: number) => void;
      const payPid = new Promise<number>((r) => (held = r));
      const paying = withPlatformSession(
        platform,
        session.tokenHash,
        async (tx) => {
          await tx.$executeRaw`SELECT platform_record_payment(${invoiceId}::uuid, ${paid}::int,
            'CASH', NULL, (now() AT TIME ZONE 'Asia/Dhaka')::date, NULL)`;
          await holdOpen(tx, held, gate);
        },
        { timeout: BILLING_RUN_TIMEOUT },
      );
      const pid = await payPid;
      const submission = submitClaim(t, invoiceId, 7000);
      const refused = expect(submission).rejects.toThrow(refusal);
      try {
        await untilBlocking(pid);
      } finally {
        release();
      }
      await paying;
      await refused;
      expect((await committedStateOf(t.id, invoiceId)).claims).toEqual([]);
    }
  });

  // The invoice's lock is FOR SHARE, so a claim waits for any writer of the invoice, also one
  // that changes no key (FOR NO KEY UPDATE, the lock of a plain UPDATE of it). FOR KEY SHARE, the
  // lock the claim's foreign key takes anyway, would not wait for it: the claim would read the
  // invoice while it is being written.
  it('the invoice held FOR NO KEY UPDATE: a claim submitted meanwhile waits for it, then is written PENDING (SS-5a4.5)', async () => {
    const t = await school({ status: 'ACTIVE' });
    const invoiceId = await committedInvoice(t, 7000);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: (pid: number) => void;
    const holderPid = new Promise<number>((r) => (held = r));
    const holding = owner.$transaction(
      async (raw) => {
        const tx = raw as unknown as TenantTx;
        await asOwnerRole(tx, t.id);
        await tx.$queryRaw`SELECT 1 FROM platform_invoices WHERE id = ${invoiceId}::uuid
          FOR NO KEY UPDATE`;
        await holdOpen(tx, held, gate);
      },
      { timeout: BILLING_RUN_TIMEOUT },
    );
    const pid = await holderPid;
    const submission = submitClaim(t, invoiceId, 7000);
    try {
      await untilBlocking(pid);
    } finally {
      release();
    }
    await holding;
    await submission;
    expect(await committedStateOf(t.id, invoiceId)).toEqual({
      status: 'ISSUED',
      paid_paisa: 0,
      claims: ['PENDING'],
    });
  });

  // The real path, committed: POST /billing/claims reads, then inserts, as the app login in the
  // owner's signed context. The guard runs as the caller; the lock as jantrik_platform, its
  // definer, since the app login may lock neither the institute nor the invoice itself (no UPDATE
  // on either). The other tests write claims as the owner role, which may; this one is refused
  // (42501) if the lock runs as its caller.
  it('a claim committed by the app login, as POST /billing/claims makes it: PENDING, the invoice still ISSUED (SS-5a4.5)', async () => {
    const t = await school({ status: 'ACTIVE' });
    const invoiceId = await committedInvoice(t, 7000);
    const claim = await withNumberCommitted(() =>
      withContext(app, { tenantId: t.id, userId: t.ownerId }, async (tx) => {
        const [read] = await tx.$queryRaw<{ bkash: string | null; invoice: string | null }[]>`
          SELECT (SELECT s.bkash_number FROM public.platform_settings s) AS bkash,
                 i.status::text AS invoice
          FROM public.tenants t
          LEFT JOIN public.platform_invoices i ON i.tenant_id = t.id AND i.id = ${invoiceId}::uuid`;
        const [row] = await tx.$queryRaw<{ status: string; created_by: string }[]>`
          INSERT INTO public.platform_payment_claims
            (id, tenant_id, invoice_id, trx_id, sender_number, amount_paisa, created_by)
          VALUES (gen_random_uuid(), ${t.id}::uuid, ${invoiceId}::uuid, ${trx()}, ${randomPhone()},
                  7000, ${t.ownerId}::uuid)
          RETURNING status::text, created_by::text`;
        return { read, row };
      }),
    );
    expect(claim.read).toEqual({ bkash: BKASH, invoice: 'ISSUED' });
    expect(claim.row).toEqual({ status: 'PENDING', created_by: t.ownerId });
    expect(await committedStateOf(t.id, invoiceId)).toEqual({
      status: 'ISSUED',
      paid_paisa: 0,
      claims: ['PENDING'],
    });
  });

  // The claim's two BEFORE INSERT triggers fire in their names' order: the guard (the caller's
  // checks, under its RLS) first, then the lock (a definer of jantrik_platform), which so only
  // ever locks the caller's own institute and invoice.
  it('the claim’s triggers: the guard, then the lock (SS-5a4.5)', async () => {
    const rows = await owner.$queryRaw<{ name: string; fn: string }[]>`
      SELECT t.tgname::text AS name, p.proname::text AS fn
      FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE t.tgrelid = 'public.platform_payment_claims'::regclass AND NOT t.tgisinternal
      ORDER BY t.tgname`;
    expect(rows).toEqual([
      { name: 'platform_payment_claims_guard', fn: 'payment_claim_guard' },
      { name: 'platform_payment_claims_lock', fn: 'payment_claim_lock' },
    ]);
  });

  // ─────────────────────────── The lift (SS-5b.11, SS-5b.14) ───────────────────────────

  it('the lift: paying a lapsed trial’s first invoice in full cancels its exit and makes it ACTIVE, in the payment’s transaction, as SYSTEM', async () => {
    const t = await school({ students: 1 });
    const seen = await rolledBack(async (tx) => {
      const { invoice } = await lapsedWithInvoiceIn(tx, t);
      const before = await standingOf(tx, t.id);
      // In part: nothing lifts.
      await payIn(tx, invoice.id, 1, { method: 'CASH' });
      const part = await standingOf(tx, t.id);
      // A payment that fails lifts nothing either.
      const failed = await attempt(tx, () => payIn(tx, invoice.id, invoice.total_paisa));
      // The rest, by an approved claim: the same transaction lifts it.
      await bkashIn(tx, BKASH);
      const claim = await claimIn(tx, t, {
        invoiceId: invoice.id,
        amount: invoice.total_paisa - 1,
      });
      await approveIn(tx, claim, invoice.total_paisa - 1);
      const after = await standingOf(tx, t.id);
      const platform = await platformAuditIn(tx, t.id, 'INSTITUTE_EXIT_CANCELLED');
      // The exit's rows of this transaction: the deletion held (SS-5b.13), then the lift.
      const own = (await ownAuditIn(tx, t.id, 'tenant_exit')).filter(
        (r) => r.new_values?.['cancelled'] === true,
      );
      // Idempotent: the system's run finds nothing more.
      const again = await liftIn(tx);
      return { before, part, failed, after, platform, own, again };
    });
    expect(seen.before.status).toBe('ARCHIVED');
    expect(seen.part.status).toBe('ARCHIVED');
    expect(seen.part.exits[0]!.cancelled_at).toBeNull();
    expect(seen.failed).toMatch(/PLATFORM_BAD_AMOUNT/);
    expect(seen.after.status).toBe('ACTIVE');
    expect(seen.after.exits).toEqual([
      expect.objectContaining({
        kind: 'TRIAL_LAPSED',
        cancelled_by: null,
        cancel_reason: 'The first invoice was paid.',
      }),
    ]);
    expect(seen.after.exits[0]!.cancelled_at).not.toBeNull();
    expect(seen.platform).toEqual([
      {
        actor: 'SYSTEM',
        admin_id: null,
        ip: null,
        details: expect.objectContaining({
          cause: 'INVOICE_PAID',
          from: 'ARCHIVED',
          to: 'ACTIVE',
          reason: 'The first invoice was paid.',
        }),
      },
    ]);
    expect(seen.own).toEqual([
      expect.objectContaining({
        action: 'UPDATE',
        actor_user_id: null,
        new_values: expect.objectContaining({ cancelled: true, status: 'ACTIVE', via: 'system' }),
      }),
    ]);
    expect(seen.again.lifted).not.toContain(t.id);
  });

  it('the lift: a TRIAL the API had not moved yet becomes ACTIVE; only a self-serve institute’s TRIAL_LAPSED exit lifts; never an admin’s exit', async () => {
    const notMoved = await school({ students: 1 });
    const adminExit = await school();
    const platformMade = await school();
    const seen = await rolledBack(async (tx) => {
      const { invoice } = await lapsedWithInvoiceIn(tx, notMoved);
      await asOwnerRole(tx, notMoved.id);
      // As if the API had not archived it yet.
      await tx.$executeRaw`UPDATE tenant_exits SET archived_at = NULL, previous_status = NULL
        WHERE institute_id = ${notMoved.id}::uuid`;
      await tx.$executeRaw`UPDATE tenants SET status = 'TRIAL' WHERE id = ${notMoved.id}::uuid`;
      await payIn(tx, invoice.id, invoice.total_paisa, { method: 'CASH' });
      // An admin's exit on a self-serve institute: its paid invoice changes nothing.
      await selfServeIn(tx, adminExit.id);
      await exitIn(tx, adminExit.id, 'ADMIN');
      const adminInvoice = await invoiceIn(tx, adminExit.id, { total: 1000 });
      await payIn(tx, adminInvoice, 1000, { method: 'CASH' });
      // A platform-made one with a lapse-like exit (as no run would write it).
      await exitIn(tx, platformMade.id, 'TRIAL_LAPSED');
      const pmInvoice = await invoiceIn(tx, platformMade.id, { total: 1000 });
      await payIn(tx, pmInvoice, 1000, { method: 'CASH' });
      return {
        notMoved: await standingOf(tx, notMoved.id),
        adminExit: await standingOf(tx, adminExit.id),
        platformMade: await standingOf(tx, platformMade.id),
      };
    });
    expect(seen.notMoved.status).toBe('ACTIVE');
    expect(seen.notMoved.exits[0]!.cancelled_at).not.toBeNull();
    expect(seen.adminExit.status).toBe('ARCHIVED');
    expect(seen.adminExit.exits[0]!.cancelled_at).toBeNull();
    expect(seen.platformMade.status).toBe('ARCHIVED');
    expect(seen.platformMade.exits[0]!.cancelled_at).toBeNull();
  });

  it('platform_system_lift: lifts a lapsed trial whose paid first invoice the payment did not lift (the deploy), and nothing else; again, nothing', async () => {
    const missed = await school({ students: 1 });
    const unpaid = await school({ students: 1 });
    const seen = await rolledBack(async (tx) => {
      const { invoice } = await lapsedWithInvoiceIn(tx, missed);
      await lapsedWithInvoiceIn(tx, unpaid);
      // Paid as the previous release paid it: no lift.
      await asOwnerRole(tx, missed.id);
      await tx.$executeRaw`UPDATE platform_invoices SET status = 'PAID', paid_paisa = total_paisa
        WHERE id = ${invoice.id}::uuid`;
      const first = await liftIn(tx);
      const second = await liftIn(tx);
      return {
        first,
        second,
        missed: await standingOf(tx, missed.id),
        unpaid: await standingOf(tx, unpaid.id),
        audit: await platformAuditIn(tx, missed.id, 'INSTITUTE_EXIT_CANCELLED'),
      };
    });
    expect(seen.first.lifted).toContain(missed.id);
    expect(seen.first.lifted).not.toContain(unpaid.id);
    expect(seen.second.lifted).not.toContain(missed.id);
    expect(seen.missed.status).toBe('ACTIVE');
    expect(seen.unpaid.status).toBe('ARCHIVED');
    expect(seen.audit).toHaveLength(1);
    expect(seen.audit[0]!.details).toMatchObject({ cause: 'INVOICE_PAID' });
  });

  it('a ৳0 choice does not lift: no invoice, still read-only, and the system’s run lifts nothing (SS-5b.14)', async () => {
    const t = await school(); // no student: ৳0 with no minimum
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await listIn(tx, { CORE: 2000 });
      await selfServeIn(tx, t.id, plus(today, -3));
      await exitIn(tx, t.id, 'TRIAL_LAPSED');
      const chosen = await subscribeIn(tx, t, []);
      const lift = await liftIn(tx);
      return { chosen, lift, standing: await standingOf(tx, t.id) };
    });
    expect(seen.chosen.firstInvoiceIssued).toBe(false);
    expect(seen.lift.lifted).not.toContain(t.id);
    expect(seen.standing.status).toBe('ARCHIVED');
    expect(seen.standing.exits[0]!.cancelled_at).toBeNull();
  });

  // The review of #218, round 1 (S4): the admin's way out for a ৳0 choice. "Cancel the exit"
  // alone puts the TRIAL back with its end past, so the next lapse records it again; "Cancel the
  // exit", then "Activate", leaves it ACTIVE, and the lapse leaves it alone.
  it('a ৳0 lapsed trial’s way out is the admin’s: Cancel the exit, then Activate; cancelling alone lapses again (SS-5b.14)', async () => {
    const t = await school(); // no student: ৳0 with no minimum
    const seen = await rolledBack(async (tx) => {
      const out: Record<string, unknown> = {};
      const today = await todayOf(tx);
      await listIn(tx, { CORE: 2000 });
      await selfServeIn(tx, t.id, plus(today, -3));
      await exitIn(tx, t.id, 'TRIAL_LAPSED');
      await subscribeIn(tx, t, []);
      const lapse = async () => {
        await asSystem(tx);
        const [row] = await tx.$queryRaw<{ v: { lapsed: { tenantId: string }[] } }[]>`
          SELECT platform_system_lapse() AS v`;
        return row!.v.lapsed.some((l) => l.tenantId === t.id);
      };
      await asPlatform(tx);
      await tx.$executeRaw`SELECT platform_cancel_exit(${t.id}::uuid,
        'The owner chose a plan that costs nothing.', '127.0.0.1')`;
      out['cancelled'] = (await standingOf(tx, t.id)).status;
      await tx.$executeRaw`SAVEPOINT alone`;
      out['lapsedAgain'] = await lapse();
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT alone`;
      await asPlatform(tx);
      await tx.$executeRaw`SELECT platform_set_institute_status(${t.id}::uuid, 'ACTIVATE',
        'Activated after the trial ended.', '127.0.0.1')`;
      out['lapsedAfterActivate'] = await lapse();
      out['standing'] = await standingOf(tx, t.id);
      return out;
    });
    expect(seen['cancelled']).toBe('TRIAL');
    expect(seen['lapsedAgain']).toBe(true);
    expect(seen['lapsedAfterActivate']).toBe(false);
    const standing = seen['standing'] as Awaited<ReturnType<typeof standingOf>>;
    expect(standing.status).toBe('ACTIVE');
    expect(standing.exits).toHaveLength(1);
    expect(standing.exits[0]!.cancelled_at).not.toBeNull();
  });

  // ─────────────────────────── The billing start moved (SS-5b.12) ───────────────────────────

  it('a lapse paid in a later month moves the billing start to the lift’s day, and the sweep bills the rest of that month by days (31 Jan → 5 Feb)', async () => {
    const t = await school({ students: 1 });
    const seen = await rolledBack(async (tx) => {
      const { today, invoice } = await lapsedWithInvoiceIn(tx, t, 1);
      await payIn(tx, invoice.id, invoice.total_paisa, { method: 'CASH' });
      const standing = await standingOf(tx, t.id);
      await firstInvoicesIn(tx);
      return { today, invoice, standing, invoices: await invoicesIn(tx, t.id) };
    });
    expect(seen.invoice.period_end).toBe(monthEndBefore(seen.today, 1));
    expect(seen.standing).toMatchObject({ status: 'ACTIVE', billingStartsOn: seen.today });
    expect(seen.invoices.map((i) => [i.period_start, i.period_end, i.status])).toEqual([
      [seen.invoice.period_start, seen.invoice.period_end, 'PAID'],
      [seen.today, monthEnd(seen.today), 'ISSUED'],
    ]);
  });

  it('a lapse paid in the month of its invoice moves nothing; one paid two months later bills only from its own day', async () => {
    const same = await school({ students: 1 });
    const later = await school({ students: 1 });
    const seen = await rolledBack(async (tx) => {
      const a = await lapsedWithInvoiceIn(tx, same);
      await payIn(tx, a.invoice.id, a.invoice.total_paisa, { method: 'CASH' });
      const b = await lapsedWithInvoiceIn(tx, later, 2);
      await payIn(tx, b.invoice.id, b.invoice.total_paisa, { method: 'CASH' });
      await firstInvoicesIn(tx);
      const lifted = await platformAuditIn(tx, later.id, 'INSTITUTE_EXIT_CANCELLED');
      return {
        today: a.today,
        same: { standing: await standingOf(tx, same.id), invoices: await invoicesIn(tx, same.id) },
        later: {
          invoice: b.invoice,
          standing: await standingOf(tx, later.id),
          invoices: await invoicesIn(tx, later.id),
          lifted,
        },
      };
    });
    expect(seen.same.standing).toMatchObject({ status: 'ACTIVE', billingStartsOn: seen.today });
    expect(seen.same.invoices).toHaveLength(1);
    expect(seen.later.standing).toMatchObject({ status: 'ACTIVE', billingStartsOn: seen.today });
    // The month between was read-only: never billed.
    expect(seen.later.invoices.map((i) => [i.period_start, i.period_end])).toEqual([
      [seen.later.invoice.period_start, monthEndBefore(seen.today, 2)],
      [seen.today, monthEnd(seen.today)],
    ]);
    expect(seen.later.lifted[0]!.details).toMatchObject({
      billingStartsOn: { from: seen.later.invoice.period_start, to: seen.today },
    });
  });

  // ─────────────────────────── The deletion held (SS-5b.13) ───────────────────────────

  it('a lapsed trial’s first invoice holds its deletion to the due date + 30 days at least, as SYSTEM; a void does not move it back; the lift cancels the exit', async () => {
    const t = await school({ students: 1 });
    const late = await school({ students: 1 });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const { invoice } = await lapsedWithInvoiceIn(tx, t);
      const held = await standingOf(tx, t.id);
      const platform = await platformAuditIn(tx, t.id, 'INSTITUTE_EXIT_DELETE_HELD');
      const own = await ownAuditIn(tx, t.id, 'tenant_exit');
      await asPlatform(tx);
      await tx.$executeRaw`SELECT platform_void_invoice(${invoice.id}::uuid, 'wrong modules',
        NULL)`;
      const afterVoid = await standingOf(tx, t.id);
      // An exit whose deletion is later already: unchanged, nothing audited.
      await listIn(tx, { CORE: 2000 });
      await selfServeIn(tx, late.id, plus(today, -3));
      await exitIn(tx, late.id, 'TRIAL_LAPSED', { deleteAfter: plus(today, 200) });
      await subscribeIn(tx, late, []);
      return {
        today,
        invoice,
        held,
        platform,
        own,
        afterVoid,
        late: await standingOf(tx, late.id),
        lateAudit: await platformAuditIn(tx, late.id, 'INSTITUTE_EXIT_DELETE_HELD'),
      };
    });
    const due = seen.invoice.due_on;
    expect(seen.held.exits[0]!.delete_after).toBe(plus(due, 30));
    expect(seen.platform).toEqual([
      {
        actor: 'SYSTEM',
        admin_id: null,
        ip: null,
        details: expect.objectContaining({
          cause: 'FIRST_INVOICE',
          invoiceId: seen.invoice.id,
          from: plus(seen.today, 30),
          to: plus(due, 30),
        }),
      },
    ]);
    expect(seen.own).toEqual([
      expect.objectContaining({
        action: 'UPDATE',
        actor_user_id: null,
        new_values: expect.objectContaining({ deleteAfter: plus(due, 30), via: 'system' }),
      }),
    ]);
    expect(seen.afterVoid.exits[0]!.delete_after).toBe(plus(due, 30));
    expect(seen.late.exits[0]!.delete_after).toBe(plus(seen.today, 200));
    expect(seen.lateAudit).toEqual([]);
  });

  it('an admin’s exit is still cancelled by an admin only; a system exit may be cancelled with none (the CHECK)', async () => {
    const t = await school();
    const u = await school();
    const seen = await rolledBack(async (tx) => {
      const adminExit = await exitIn(tx, t.id, 'ADMIN');
      const systemExit = await exitIn(tx, u.id, 'TRIAL_LAPSED');
      await tx.$executeRaw`SET LOCAL ROLE NONE`;
      const admin = await attempt(
        tx,
        () =>
          tx.$executeRaw`UPDATE tenant_exits SET cancelled_at = now(), cancel_reason = 'Paid.'
          WHERE id = ${adminExit}::uuid`,
      );
      const system = await attempt(
        tx,
        () =>
          tx.$executeRaw`UPDATE tenant_exits SET cancelled_at = now(), cancel_reason = 'Paid.'
          WHERE id = ${systemExit}::uuid`,
      );
      return { admin, system };
    });
    expect(seen.admin).toMatch(/tenant_exits_cancelled/);
    expect(seen.system).toBeNull();
  });
});
