import { randomUUID } from 'node:crypto';
import { invoiceReference, zeroModulePrices } from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findOrCreateUser, withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import {
  appClient,
  BILLING_RUN_TIMEOUT,
  createTenant,
  newPlatformSession,
  ownerClient,
  platformClient,
  randomPhone,
  serializeBillingRuns,
  setSignedContext,
} from './helpers.js';

// Self-serve step 5c (docs/plans/self-serve-saas.md → "Part 4 as built: the unpaid grace and the
// invoice SMS (5c)", SS-5c.1 to SS-5c.12). The owner's SS-16: "Grace after the due date: 15 days
// with reminders, then read-only (a bKash claim waiting adds 3 days)." SS-9: read-only after a
// lapse is automatic, by the system actor; never deleted automatically; paying lifts it at once.
// SS-10: the export window after a paying customer's lapse is 60 days. 4c: an SMS on the issue
// day, the due day and 7 days after it.
//
// As payment-claims.test.ts and yearly-top-up.test.ts (whose ways this file shares): CI runs it
// beside the API's tests on one database that is never wiped, so every institute here is
// committed platform-made with no plan, and everything else (self-serve, the invoices, the claims,
// the exits, the runs) happens inside one owner transaction that is always rolled back, behind the
// db tests' billing lock (serializeBillingRuns). The lapse and the reminders are run through their
// helpers (billing_unpaid_lapse, billing_invoice_reminders) at a moment of the test's choosing and
// for one institute, as their system functions run them at now() for all. One test commits (two
// lapses at once, on two connections), holding the billing lock for its whole window, and leaves
// its institute platform-made, its exit cancelled and its invoice void.

const ROLLBACK = new Error('rolled back on purpose');
const DENIED = /permission denied/i;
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
/** The 1st of the month `k` months after `first`'s (before it when `k` is negative). */
const addMonths = (first: string, k: number) => {
  const [y, m] = first.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + k, 1)).toISOString().slice(0, 10);
};
/** A moment of an Asia/Dhaka day, as timestamptz text. */
const at = (day: string, time = '09:00') => `${day} ${time}:00+06`;
/** The days from `from` to `to`, each with `count`. */
const range = (from: string, to: string, count: number) => {
  const out: [string, number][] = [];
  for (let d = from; d <= to; d = plus(d, 1)) out.push([d, count]);
  return out;
};
/** A TrxID no other claim of any run holds (10 letters and digits). */
const trx = () => `T${randomUUID().replace(/-/g, '').slice(0, 9).toUpperCase()}`;
const reasonOf = (invoiceId: string, due: string) =>
  `Invoice ${invoiceReference(invoiceId)}, due on ${due}, was not paid in time.`;

interface School {
  id: string;
  slug: string;
  ownerId: string;
  phone: string;
}
interface Lapse {
  lapsed: { tenantId: string; accessEndsOn: string }[];
  pending: { tenantId: string; accessEndsOn: string }[];
}
interface Reminder {
  tenantId: string;
  invoiceId: string;
  kind: 'ISSUE' | 'DUE' | 'OVERDUE';
  name: string;
  locale: string;
  duePaisa: number;
  dueOn: string;
  readOnlyOn: string;
  phones: string[];
}
interface Run {
  created: number;
  skipped: Record<string, number>;
}
interface Exit {
  id: string;
  kind: string;
  requested_by: string | null;
  reason: string;
  access_ends_on: string;
  export_until: string;
  delete_after: string;
  archived_at: Date | null;
  cancelled_at: Date | null;
  cancelled_by: string | null;
  cancel_reason: string | null;
}

describe('self-serve step 5c: the unpaid grace and the invoice SMS', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let platform: PrismaClient;
  let session: { adminId: string; tokenHash: string };

  /** One owner transaction behind the billing lock, always rolled back; returns what `fn` did. */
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
  const todayOf = async (tx: TenantTx | PrismaClient) => {
    const [row] = await tx.$queryRaw<{ d: string }[]>`
      SELECT ((now() AT TIME ZONE 'Asia/Dhaka')::date)::text AS d`;
    return row!.d;
  };
  /** As jantrik_platform with the test admin's session (the platform's forms and lists). */
  const asPlatform = async (tx: TenantTx) => {
    await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
    await tx.$executeRaw`SELECT set_config('app.platform_session', ${session.tokenHash}, true)`;
  };
  /** As jantrik_platform with no session (the system functions and their helpers). */
  const asSystem = async (tx: TenantTx) => {
    await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
    await tx.$executeRaw`SELECT set_config('app.platform_session', '', true)`;
  };
  /** The owner role in the institute's signed context, as withTenant opens it. */
  const asOwnerRole = async (tx: TenantTx, tenantId: string) => {
    await tx.$executeRaw`SET LOCAL ROLE NONE`;
    await setSignedContext(tx, { tenantId });
  };
  /** The owner role in a person's signed context (the claim's trigger reads the person). */
  const asClaimant = async (tx: TenantTx, tenantId: string, userId: string) => {
    await tx.$executeRaw`SET LOCAL ROLE NONE`;
    await setSignedContext(tx, { tenantId, userId });
  };

  /** Self-serve (as the sign-up marks it), out of its trial; ACTIVE (as committed). */
  const selfServeIn = async (tx: TenantTx, tenantId: string) => {
    await asOwnerRole(tx, tenantId);
    await tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${tenantId}::uuid`;
    await tx.$executeRaw`
      INSERT INTO tenant_subscriptions (id, tenant_id, trial_ends_on)
      VALUES (gen_random_uuid(), ${tenantId}::uuid, NULL)
      ON CONFLICT (tenant_id) DO UPDATE SET trial_ends_on = NULL`;
  };
  /**
   * An invoice written as the billing writes one (the owner role: no plan needed), on its issue
   * day (its created_at that day, or now if that is later): its grace and SMS count from its own
   * dates. `written: 'now'` writes it now whatever its dates (a back-dated invoice, the review of
   * #220, round 1, S2).
   */
  const invoiceIn = async (
    tx: TenantTx,
    tenantId: string,
    i: {
      issued: string;
      due: string;
      total?: number;
      start?: string;
      end?: string;
      cycle?: 'MONTHLY' | 'YEARLY';
      topUp?: boolean;
      written?: 'issued' | 'now';
    },
  ) => {
    const start = i.start ?? monthStart(i.issued);
    const end = i.end ?? (i.cycle === 'YEARLY' ? plus(addMonths(start, 12), -1) : monthEnd(start));
    const written = i.written === 'now' ? null : at(i.issued);
    await asOwnerRole(tx, tenantId);
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO platform_invoices (id, tenant_id, period_start, period_end, cycle, issued_on,
                                     due_on, total_paisa, top_up, created_at)
      VALUES (gen_random_uuid(), ${tenantId}::uuid, ${start}::date, ${end}::date,
              ${i.cycle ?? 'MONTHLY'}::billing_cycle, ${i.issued}::date, ${i.due}::date,
              ${i.total ?? 50_000}, ${i.topUp ?? false},
              least(coalesce(${written}::timestamptz, now()), now()))
      RETURNING id::text`;
    return row!.id;
  };
  /** An open exit, as an admin (ADMIN) or the trial lapse (TRIAL_LAPSED) records it. */
  const exitIn = async (
    tx: TenantTx,
    tenantId: string,
    kind: 'TRIAL_LAPSED' | 'ADMIN',
    { archived = true }: { archived?: boolean } = {},
  ) => {
    const today = await todayOf(tx);
    await asOwnerRole(tx, tenantId);
    const [t] = await tx.$queryRaw<{ status: string }[]>`
      SELECT status::text FROM tenants WHERE id = ${tenantId}::uuid`;
    await tx.$executeRaw`
      INSERT INTO tenant_exits (id, institute_id, requested_by, kind, reason, access_ends_on,
                                export_until, delete_after, archived_at, previous_status)
      VALUES (gen_random_uuid(), ${tenantId}::uuid,
              ${kind === 'ADMIN' ? session.adminId : null}::uuid, ${kind}::exit_kind,
              'Closed by the test.', ${today}::date, ${plus(today, 30)}::date,
              ${plus(today, 30)}::date, ${archived ? new Date() : null}::timestamptz,
              ${archived ? t!.status : null}::tenant_status)`;
    if (archived) {
      await tx.$executeRaw`UPDATE tenants SET status = 'ARCHIVED' WHERE id = ${tenantId}::uuid`;
    }
  };
  /** Jantrik's bKash number (NULL: closed), by the platform's settings form. */
  const bkashIn = async (tx: TenantTx, number: string | null) => {
    await asPlatform(tx);
    await tx.$executeRaw`SELECT platform_set_bkash_number(${number}, '127.0.0.1')`;
  };
  /** An owner's claim, as POST /billing/claims inserts it (now, in the owner's context). */
  const claimIn = async (tx: TenantTx, t: School, invoiceId: string, amount = 50_000) => {
    await asClaimant(tx, t.id, t.ownerId);
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO platform_payment_claims (id, tenant_id, invoice_id, trx_id, sender_number,
                                           amount_paisa, created_by)
      VALUES (gen_random_uuid(), ${t.id}::uuid, ${invoiceId}::uuid, ${trx()}, ${randomPhone()},
              ${amount}, ${t.ownerId}::uuid)
      RETURNING id::text`;
    return row!.id;
  };
  const approveIn = async (tx: TenantTx, claimId: string, amount: number) => {
    await asPlatform(tx);
    await tx.$queryRaw`
      SELECT platform_approve_payment_claim(${claimId}::uuid, ${amount}::int, '127.0.0.1')::text`;
  };
  const rejectIn = async (tx: TenantTx, claimId: string) => {
    await asPlatform(tx);
    await tx.$executeRaw`SELECT platform_reject_payment_claim(${claimId}::uuid,
      'No such transfer.', '127.0.0.1')`;
  };
  /** The platform's payment form, today, in cash, by the test admin. */
  const payIn = async (tx: TenantTx, invoiceId: string, amount: number) => {
    const today = await todayOf(tx);
    await asPlatform(tx);
    await tx.$executeRaw`SELECT platform_record_payment(${invoiceId}::uuid, ${amount}::int,
      'CASH', NULL, ${today}::date, '127.0.0.1')`;
  };
  const voidIn = async (tx: TenantTx, invoiceId: string) => {
    await asPlatform(tx);
    await tx.$executeRaw`
      SELECT platform_void_invoice(${invoiceId}::uuid, 'issued by mistake', NULL)`;
  };

  /** The lapse at `moment` (now when null), for one institute, as the system's run makes it. */
  const lapseAt = async (tx: TenantTx, moment: string | null, tenantId: string) => {
    await asSystem(tx);
    const [row] = await tx.$queryRaw<{ v: Lapse }[]>`
      SELECT billing_unpaid_lapse(coalesce(${moment}::timestamptz, now()), ${tenantId}::uuid)
        AS v`;
    return row!.v;
  };
  /** The day an invoice's lapse comes (its due date + 15, or + 18 with a claim waiting). */
  const lapseDayOf = async (tx: TenantTx, invoiceId: string) => {
    await asSystem(tx);
    const [row] = await tx.$queryRaw<{ d: string }[]>`
      SELECT billing_unpaid_lapse_day(${invoiceId}::uuid)::text AS d`;
    return row!.d;
  };
  /** The day's invoice SMS at `moment`, for one institute, as the system's run claims them. */
  const remindersAt = async (tx: TenantTx, moment: string, tenantId: string) => {
    await asSystem(tx);
    const [row] = await tx.$queryRaw<{ v: { reminders: Reminder[] } }[]>`
      SELECT billing_invoice_reminders(${moment}::timestamptz, ${tenantId}::uuid) AS v`;
    return row!.v.reminders;
  };
  const kindsAt = async (tx: TenantTx, moment: string, tenantId: string) =>
    (await remindersAt(tx, moment, tenantId)).map((r) => r.kind);
  /** The move to read-only, as the API's makes it (auth_archive_due_exit on `day`). */
  const moveIn = async (tx: TenantTx, tenantId: string, day: string) => {
    await asOwnerRole(tx, tenantId);
    await tx.$executeRaw`SET LOCAL ROLE jantrik_auth`;
    const [row] = await tx.$queryRaw<{ archived: boolean }[]>`
      SELECT archived FROM auth_archive_due_exit(${day}::date)`;
    await tx.$executeRaw`SET LOCAL ROLE NONE`;
    return row!.archived;
  };
  const liftIn = async (tx: TenantTx) => {
    await asSystem(tx);
    const [row] = await tx.$queryRaw<{ v: { lifted: string[] } }[]>`
      SELECT platform_system_lift() AS v`;
    return row!.v;
  };
  /** The institute's status, its exits (oldest first) and its billing start. */
  const standingOf = async (tx: TenantTx, tenantId: string) => {
    await asOwnerRole(tx, tenantId);
    const [t] = await tx.$queryRaw<{ status: string; billing_starts_on: string | null }[]>`
      SELECT t.status::text, s.billing_starts_on::text
      FROM tenants t LEFT JOIN tenant_subscriptions s ON s.tenant_id = t.id
      WHERE t.id = ${tenantId}::uuid`;
    const exits = await tx.$queryRaw<Exit[]>`
      SELECT id::text, kind::text, requested_by::text, reason, access_ends_on::text,
             export_until::text, delete_after::text, archived_at, cancelled_at,
             cancelled_by::text, cancel_reason
      FROM tenant_exits WHERE institute_id = ${tenantId}::uuid ORDER BY created_at, kind`;
    return { status: t!.status, billingStartsOn: t!.billing_starts_on, exits };
  };
  /** The platform's audit rows of an institute written in this transaction, by action. */
  const platformAuditIn = async (tx: TenantTx, tenantId: string, action: string) => {
    await tx.$executeRaw`SET LOCAL ROLE NONE`;
    return tx.$queryRaw<
      { actor: string; admin_id: string | null; ip: string | null; details: object }[]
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
      { action: string; actor_user_id: string | null; new_values: object | null }[]
    >`
      SELECT action::text, actor_user_id::text, new_values FROM audit_logs
      WHERE tenant_id = ${tenantId}::uuid AND entity = ${entity}
        AND created_at = now()::timestamptz(3)
      ORDER BY created_at, id`;
  };

  // The plan and the billing (as yearly-top-up.test.ts).
  const listIn = async (tx: TenantTx, prices: Partial<Record<string, number>>) => {
    await asPlatform(tx);
    await tx.$executeRaw`SELECT platform_set_module_prices(
      ${JSON.stringify({ ...zeroModulePrices(), ...prices })}::jsonb, NULL)`;
    await tx.$executeRaw`SELECT platform_set_monthly_minimum(0, NULL)`;
    await tx.$executeRaw`SELECT platform_set_billing_models('BOTH', NULL)`;
  };
  /** `fn`'s student changes out of the student-days trigger's sight. */
  const unseen = async (tx: TenantTx, t: School, fn: () => Promise<unknown>) => {
    await asOwnerRole(tx, t.id);
    await tx.$executeRaw`UPDATE tenants SET origin = 'PLATFORM' WHERE id = ${t.id}::uuid`;
    await fn();
    await asOwnerRole(tx, t.id);
    await tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${t.id}::uuid`;
  };
  /** A self-serve ACTIVE subscriber on a plan billed from `start` (a 1st), `students` active. */
  const subscriberIn = async (
    tx: TenantTx,
    t: School,
    p: { start: string; students: number; cycle: 'MONTHLY' | 'YEARLY' },
  ) => {
    await selfServeIn(tx, t.id);
    await unseen(tx, t, async () => {
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`
        INSERT INTO students (id, tenant_id, student_code, name_en)
        SELECT gen_random_uuid(), ${t.id}::uuid, 'N-' || n, 'Student ' || n
        FROM generate_series(1, ${p.students}::int) AS n`;
    });
    await asPlatform(tx);
    await tx.$executeRaw`SELECT platform_set_plan(${t.id}::uuid, 'Standard', 'PER_STUDENT',
      ${JSON.stringify({ ...zeroModulePrices(), CORE: 1000 })}::jsonb, 0::int, 10000::int,
      NULL::uuid, NULL::timestamptz, ${p.cycle}, ${p.cycle === 'YEARLY' ? 10 : 0}::int, 10::int, NULL::date,
      ${p.start}::date, '127.0.0.1')`;
    await asOwnerRole(tx, t.id);
    await tx.$executeRaw`
      UPDATE tenant_billing_settings SET effective_at = ${at(plus(p.start, -1), '12:00')}::timestamptz
      WHERE tenant_id = ${t.id}::uuid
        AND effective_at = (SELECT max(effective_at) FROM tenant_billing_settings
                            WHERE tenant_id = ${t.id}::uuid)`;
    const days = range(addMonths(p.start, -1), plus(p.start, -1), p.students);
    await tx.$executeRaw`
      INSERT INTO tenant_student_days (id, tenant_id, day, kind, active_students)
      SELECT gen_random_uuid(), ${t.id}::uuid, r.day, 'CHANGE', r.n
      FROM jsonb_to_recordset(${JSON.stringify(days.map(([day, n]) => ({ day, n })))}::jsonb)
        AS r (day date, n int)`;
  };
  /** A month's run as the system's monthly run bills it. */
  const runFor = async (tx: TenantTx, month: string) => {
    await asSystem(tx);
    const [row] = await tx.$queryRaw<{ v: Run }[]>`
      SELECT generate_invoices(${month}::date, NULL, NULL, NULL, 'SYSTEM', 'MONTHLY_INVOICES',
                               false, NULL) AS v`;
    return row!.v;
  };
  /** The first invoices' daily sweep, as SYSTEM. */
  const sweepIn = async (tx: TenantTx) => {
    await asSystem(tx);
    const [row] = await tx.$queryRaw<{ v: Run }[]>`SELECT platform_system_first_invoices() AS v`;
    return row!.v;
  };
  /** The admin's button for `month`. */
  const buttonIn = async (tx: TenantTx, month: string) => {
    await asPlatform(tx);
    const [row] = await tx.$queryRaw<{ v: Run }[]>`
      SELECT platform_generate_invoices(${month}::date, NULL, '127.0.0.1') AS v`;
    return row!.v;
  };
  /** The institute's live invoices, by first day. */
  const invoicesIn = async (tx: TenantTx, tenantId: string) => {
    await asOwnerRole(tx, tenantId);
    return tx.$queryRaw<
      {
        id: string;
        start: string;
        end: string;
        cycle: string;
        topUp: boolean;
        status: string;
        total: number;
      }[]
    >`
      SELECT id::text, period_start::text AS start, period_end::text AS "end", cycle::text,
             top_up AS "topUp", status::text, total_paisa AS total
      FROM platform_invoices WHERE tenant_id = ${tenantId}::uuid AND status <> 'VOID'
      ORDER BY period_start, top_up, created_at`;
  };
  /** Days recorded as the trigger would leave them, one CHANGE row each (the owner role). */
  const daysIn = async (tx: TenantTx, tenantId: string, rows: [string, number][]) => {
    await asOwnerRole(tx, tenantId);
    await tx.$executeRaw`
      INSERT INTO tenant_student_days (id, tenant_id, day, kind, active_students)
      SELECT gen_random_uuid(), ${tenantId}::uuid, r.day, 'CHANGE', r.n
      FROM jsonb_to_recordset(${JSON.stringify(rows.map(([day, n]) => ({ day, n })))}::jsonb)
        AS r (day date, n int)`;
  };
  /** The institute's yearly months: whether each is decided, and whether a line tops it up. */
  const yearMonthsIn = async (tx: TenantTx, tenantId: string) => {
    await asOwnerRole(tx, tenantId);
    return tx.$queryRaw<{ month: string; decided: boolean; toppedUp: boolean }[]>`
      SELECT month_start::text AS month, decided_at IS NOT NULL AS decided,
             topped_up_by IS NOT NULL AS "toppedUp"
      FROM tenant_billing_year_months WHERE tenant_id = ${tenantId}::uuid ORDER BY month_start`;
  };
  /** The top-up lines on the institute's live invoices: each month's, with its amount. */
  const topUpLinesIn = async (tx: TenantTx, tenantId: string) => {
    await asOwnerRole(tx, tenantId);
    const rows = await tx.$queryRaw<{ month: string; amount: number }[]>`
      SELECT l.catch_up_from::text AS month, l.amount_paisa AS amount
      FROM platform_invoice_lines l
      JOIN platform_invoices i ON i.id = l.invoice_id
      WHERE l.tenant_id = ${tenantId}::uuid AND l.kind = 'YEAR_TOP_UP' AND i.status <> 'VOID'
      ORDER BY l.catch_up_from, i.created_at`;
    return rows.map((r) => [r.month, r.amount] as const);
  };
  /**
   * An exit of the past, as it stands once over: read-only from `from` (its access_ends_on),
   * recorded the day before, cancelled at `liftedAt` (10:00 by default, Asia/Dhaka) on `liftedOn`
   * (the lift, or an admin's cancel by hand). Its dates are set by hand: the database's clock
   * cannot be moved, a cancel always carries the present time and an access date is never in the
   * past.
   */
  const pastExitIn = async (
    tx: TenantTx,
    tenantId: string,
    kind: 'UNPAID' | 'ADMIN',
    from: string,
    liftedOn: string,
    liftedAt = '10:00',
  ) => {
    await asOwnerRole(tx, tenantId);
    const admin = kind === 'ADMIN' ? session.adminId : null;
    await tx.$executeRaw`
      INSERT INTO tenant_exits (id, institute_id, requested_at, requested_by, kind, reason,
                                access_ends_on, export_until, delete_after, cancelled_at,
                                cancelled_by, cancel_reason, created_at, updated_at)
      VALUES (gen_random_uuid(), ${tenantId}::uuid, ${at(plus(from, -1))}::timestamptz,
              ${admin}::uuid, ${kind}::exit_kind, 'Closed by the test.', ${from}::date,
              ${plus(from, 60)}::date, ${plus(from, 60)}::date,
              ${at(liftedOn, liftedAt)}::timestamptz, ${admin}::uuid, 'Lifted by the test.',
              ${at(plus(from, -1))}::timestamptz, ${at(liftedOn, liftedAt)}::timestamptz)`;
  };
  /** Moves an invoice's issue and due dates, as if written on that issue day (the run issues it today). */
  const datedIn = async (
    tx: TenantTx,
    tenantId: string,
    invoiceId: string,
    issued: string,
    due: string,
  ) => {
    await asOwnerRole(tx, tenantId);
    await tx.$executeRaw`UPDATE platform_invoices SET issued_on = ${issued}::date,
      due_on = ${due}::date, created_at = least(${at(issued)}::timestamptz, now())
      WHERE id = ${invoiceId}::uuid`;
  };
  /** An invoice's grace as the database counts it (billing_invoice_grace). */
  const graceOf = async (tx: TenantTx, invoiceId: string) => {
    await asSystem(tx);
    const [row] = await tx.$queryRaw<
      { issueOn: string; dueOn: string; lapseOn: string; delayed: boolean }[]
    >`
      SELECT issue_on::text AS "issueOn", due_on::text AS "dueOn", lapse_on::text AS "lapseOn",
             delayed
      FROM billing_invoice_grace(${invoiceId}::uuid)`;
    return row!;
  };

  /**
   * The due days the grace counts from, as the platform's invoice pages read them
   * (platform_invoice_grace_due: only where not the printed one; the review of #220, round 2, N-b),
   * with the test admin's session or as the system (no session: refused).
   */
  const graceDueIn = async (tx: TenantTx, ids: string[], as: 'platform' | 'system') => {
    await (as === 'platform' ? asPlatform(tx) : asSystem(tx));
    return tx.$queryRaw<{ id: string; dueOn: string }[]>`
      SELECT id::text, due_on::text AS "dueOn"
      FROM platform_invoice_grace_due(${ids}::uuid[]) ORDER BY 1`;
  };

  /** A member (committed; harmless: the institute is platform-made, no plan), with a phone. */
  const memberOf = (
    tenantId: string,
    role: 'OWNER' | 'ADMIN',
    status: 'ACTIVE' | 'DISABLED' = 'ACTIVE',
  ) =>
    withTenant(app, tenantId, async (tx) => {
      const phone = randomPhone();
      const userId = await findOrCreateUser(tx, randomPhone(), `A ${role}`);
      await tx.membership.create({ data: { tenantId, userId, role, status } });
      await tx.staffProfile.create({ data: { tenantId, userId, name: `A ${role}`, phone } });
      return { userId, phone };
    });
  /** An institute committed ACTIVE, platform-made with no plan, and its owner (with a phone). */
  const school = async (): Promise<School> => {
    const t = await createTenant(app, { status: 'ACTIVE' });
    const o = await memberOf(t.id, 'OWNER');
    return { id: t.id, slug: t.slug, ownerId: o.userId, phone: o.phone };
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

  // ─────────────────────────── The lapse (SS-5c.1, SS-5c.4, SS-5c.5) ───────────────────────────

  it('the lapse: unpaid on its due date + 15 by the institute’s own day (Asia/Dhaka), not on + 14; access ends the next day, the export 60 days after, delete_after its last day; audited both sides as SYSTEM', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const due = plus(today, -20);
      await selfServeIn(tx, t.id);
      const invoiceId = await invoiceIn(tx, t.id, { issued: plus(due, -10), due });
      const lapseDay = await lapseDayOf(tx, invoiceId);
      const before = await lapseAt(tx, at(plus(due, 14), '23:59'), t.id);
      const first = await lapseAt(tx, at(plus(due, 15), '00:00'), t.id);
      const again = await lapseAt(tx, at(plus(due, 15), '23:00'), t.id);
      const nextDay = await lapseAt(tx, at(plus(due, 16)), t.id);
      const moved = await moveIn(tx, t.id, plus(due, 16));
      const afterMove = await lapseAt(tx, at(plus(due, 17)), t.id);
      return {
        due,
        invoiceId,
        lapseDay,
        before,
        first,
        again,
        nextDay,
        moved,
        afterMove,
        standing: await standingOf(tx, t.id),
        platform: await platformAuditIn(tx, t.id, 'INSTITUTE_EXIT_RECORDED'),
        own: await ownAuditIn(tx, t.id, 'tenant_exit'),
      };
    });
    const { due } = seen;
    expect(seen.lapseDay).toBe(plus(due, 15));
    expect(seen.before).toEqual({ lapsed: [], pending: [] });
    expect(seen.first).toEqual({
      lapsed: [{ tenantId: t.id, accessEndsOn: plus(due, 16) }],
      pending: [],
    });
    expect(seen.again).toEqual({ lapsed: [], pending: [] });
    // A move the API did not make is listed again by the next morning's run.
    expect(seen.nextDay).toEqual({
      lapsed: [],
      pending: [{ tenantId: t.id, accessEndsOn: plus(due, 16) }],
    });
    expect(seen.moved).toBe(true);
    expect(seen.afterMove).toEqual({ lapsed: [], pending: [] });
    expect(seen.standing.status).toBe('ARCHIVED');
    const reason = reasonOf(seen.invoiceId, due);
    expect(seen.standing.exits).toEqual([
      expect.objectContaining({
        kind: 'UNPAID',
        requested_by: null,
        reason,
        access_ends_on: plus(due, 16),
        export_until: plus(due, 76),
        delete_after: plus(due, 76),
        cancelled_at: null,
      }),
    ]);
    expect(seen.platform).toEqual([
      {
        actor: 'SYSTEM',
        admin_id: null,
        ip: null,
        details: {
          cause: 'INVOICE_UNPAID',
          kind: 'UNPAID',
          reason,
          status: 'ACTIVE',
          invoiceId: seen.invoiceId,
          dueOn: due,
          lapseOn: plus(due, 15),
          accessEndsOn: plus(due, 16),
          exportUntil: plus(due, 76),
          deleteAfter: plus(due, 76),
        },
      },
    ]);
    expect(seen.own).toEqual([
      expect.objectContaining({
        action: 'CREATE',
        actor_user_id: null,
        new_values: {
          kind: 'UNPAID',
          invoiceId: seen.invoiceId,
          dueOn: due,
          accessEndsOn: plus(due, 16),
          exportUntil: plus(due, 76),
          deleteAfter: plus(due, 76),
          reason,
          via: 'system',
        },
      }),
    ]);
  });

  it('a claim waiting since before the lapse day moves it to the due date + 18; one made on or after it adds nothing; rejected, or approved in part, the next run lapses it; approved in full, nothing lapses', async () => {
    const [early, late, rejected, full, part] = await Promise.all([
      school(),
      school(),
      school(),
      school(),
      school(),
    ]);
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await bkashIn(tx, BKASH);
      const open = async (t: School, due: string) => {
        await selfServeIn(tx, t.id);
        return invoiceIn(tx, t.id, { issued: plus(due, -10), due });
      };
      // Claimed today, its due date + 14: the lapse waits until + 18.
      const dueEarly = plus(today, -14);
      const earlyInvoice = await open(early, dueEarly);
      await claimIn(tx, early, earlyInvoice);
      const earlyDay = await lapseDayOf(tx, earlyInvoice);
      const earlyBefore = await lapseAt(tx, at(plus(dueEarly, 17), '23:59'), early.id);
      const earlyAt = await lapseAt(tx, at(plus(dueEarly, 18), '00:00'), early.id);
      // Claimed today, its due date + 15: too late to delay it.
      const dueLate = plus(today, -15);
      const lateInvoice = await open(late, dueLate);
      await claimIn(tx, late, lateInvoice);
      const lateDay = await lapseDayOf(tx, lateInvoice);
      const lateAt = await lapseAt(tx, at(today, '00:00'), late.id);
      // Claimed on + 14, then rejected: the lapse is back on + 15.
      const dueRejected = plus(today, -14);
      const rejectedInvoice = await open(rejected, dueRejected);
      await rejectIn(tx, await claimIn(tx, rejected, rejectedInvoice));
      const rejectedDay = await lapseDayOf(tx, rejectedInvoice);
      const rejectedAt = await lapseAt(tx, at(plus(dueRejected, 15), '00:00'), rejected.id);
      // Approved in full: paid, nothing to lapse.
      const dueFull = plus(today, -14);
      const fullInvoice = await open(full, dueFull);
      await approveIn(tx, await claimIn(tx, full, fullInvoice), 50_000);
      const fullAt = await lapseAt(tx, at(plus(dueFull, 18)), full.id);
      // Approved in part: the invoice stays open, and the claim no longer waits.
      const duePart = plus(today, -14);
      const partInvoice = await open(part, duePart);
      await approveIn(tx, await claimIn(tx, part, partInvoice, 20_000), 20_000);
      const partDay = await lapseDayOf(tx, partInvoice);
      const partAt = await lapseAt(tx, at(plus(duePart, 15), '00:00'), part.id);
      return {
        today,
        earlyDay,
        earlyBefore,
        earlyAt,
        lateDay,
        lateAt,
        rejectedDay,
        rejectedAt,
        fullAt,
        partDay,
        partAt,
      };
    });
    const { today } = seen;
    expect(seen.earlyDay).toBe(plus(today, 4));
    expect(seen.earlyBefore.lapsed).toEqual([]);
    expect(seen.earlyAt.lapsed).toEqual([{ tenantId: early.id, accessEndsOn: plus(today, 5) }]);
    expect(seen.lateDay).toBe(today);
    expect(seen.lateAt.lapsed).toEqual([{ tenantId: late.id, accessEndsOn: plus(today, 1) }]);
    expect(seen.rejectedDay).toBe(plus(today, 1));
    expect(seen.rejectedAt.lapsed).toEqual([
      { tenantId: rejected.id, accessEndsOn: plus(today, 2) },
    ]);
    expect(seen.fullAt.lapsed).toEqual([]);
    expect(seen.partDay).toBe(plus(today, 1));
    expect(seen.partAt.lapsed).toEqual([{ tenantId: part.id, accessEndsOn: plus(today, 2) }]);
  });

  it('none over an open exit (an admin’s, a lapsed trial’s), none for a platform-made, SUSPENDED or TRIAL institute; a cancelled exit holds nothing', async () => {
    const [admin, trial, made, suspended, inTrial, cancelled] = await Promise.all([
      school(),
      school(),
      school(),
      school(),
      school(),
      school(),
    ]);
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const due = plus(today, -15);
      const open = (t: School) => invoiceIn(tx, t.id, { issued: plus(due, -10), due });
      for (const t of [admin, trial, suspended, inTrial, cancelled]) await selfServeIn(tx, t.id);
      for (const t of [admin, trial, made, suspended, inTrial, cancelled]) await open(t);
      await exitIn(tx, admin.id, 'ADMIN');
      await exitIn(tx, trial.id, 'TRIAL_LAPSED');
      await asPlatform(tx);
      await tx.$executeRaw`SELECT platform_set_institute_status(${suspended.id}::uuid, 'SUSPEND',
        'Suspended by the test.', '127.0.0.1')`;
      await asOwnerRole(tx, inTrial.id);
      await tx.$executeRaw`UPDATE tenants SET status = 'TRIAL' WHERE id = ${inTrial.id}::uuid`;
      await exitIn(tx, cancelled.id, 'ADMIN', { archived: false });
      await asPlatform(tx);
      await tx.$executeRaw`SELECT platform_cancel_exit(${cancelled.id}::uuid,
        'The owner stays after all.', '127.0.0.1')`;
      const out: Record<string, { lapsed: number; exits: string[] }> = {};
      for (const [name, t] of Object.entries({
        admin,
        trial,
        made,
        suspended,
        inTrial,
        cancelled,
      })) {
        const run = await lapseAt(tx, at(today), t.id);
        out[name] = {
          lapsed: run.lapsed.length,
          exits: (await standingOf(tx, t.id)).exits.map((e) => e.kind),
        };
      }
      return out;
    });
    expect(seen).toEqual({
      admin: { lapsed: 0, exits: ['ADMIN'] },
      trial: { lapsed: 0, exits: ['TRIAL_LAPSED'] },
      made: { lapsed: 0, exits: [] },
      suspended: { lapsed: 0, exits: [] },
      inTrial: { lapsed: 0, exits: [] },
      cancelled: { lapsed: 1, exits: ['ADMIN', 'UNPAID'] },
    });
  });

  it('every invoice counts: a month, a year, a top-up invoice, a partly paid one; the exit names the invoice whose lapse day came first', async () => {
    const [month, year, topUp, part, two] = await Promise.all([
      school(),
      school(),
      school(),
      school(),
      school(),
    ]);
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const due = plus(today, -15);
      const issued = plus(due, -10);
      for (const t of [month, year, topUp, part, two]) await selfServeIn(tx, t.id);
      await invoiceIn(tx, month.id, { issued, due });
      await invoiceIn(tx, year.id, { issued, due, cycle: 'YEARLY' });
      await invoiceIn(tx, topUp.id, { issued, due, topUp: true });
      const partInvoice = await invoiceIn(tx, part.id, { issued, due });
      await payIn(tx, partInvoice, 10_000);
      const older = await invoiceIn(tx, two.id, {
        issued: plus(due, -11),
        due: plus(due, -1),
        start: addMonths(monthStart(issued), -1),
      });
      await invoiceIn(tx, two.id, { issued, due });
      const out: Record<string, number> = {};
      for (const [name, t] of Object.entries({ month, year, topUp, part, two })) {
        out[name] = (await lapseAt(tx, at(today), t.id)).lapsed.length;
      }
      return { out, due, older, reason: (await standingOf(tx, two.id)).exits[0]?.reason };
    });
    expect(seen.out).toEqual({ month: 1, year: 1, topUp: 1, part: 1, two: 1 });
    expect(seen.reason).toBe(reasonOf(seen.older, plus(seen.due, -1)));
  });

  it('the platform’s list: the Unpaid filter, and Past deletion for an UNPAID exit too', async () => {
    const [recent, old] = await Promise.all([school(), school()]);
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      for (const t of [recent, old]) {
        await selfServeIn(tx, t.id);
        await invoiceIn(tx, t.id, { issued: plus(today, -100), due: plus(today, -90) });
      }
      await lapseAt(tx, at(today), recent.id);
      // Lapsed 70 days ago: its 60 days of export are over.
      await lapseAt(tx, at(plus(today, -70)), old.id);
      await asPlatform(tx);
      const list = async (filter: string, t: School) =>
        (
          await tx.$queryRaw<{ id: string; exit_kind: string | null }[]>`
            SELECT id::text, exit_kind FROM platform_list_institutes(${t.slug}, NULL, NULL, NULL,
              false, false, 0, 25, ${filter})`
        ).map((r) => r.exit_kind);
      return {
        unpaid: [await list('UNPAID', recent), await list('UNPAID', old)],
        lapsed: [await list('LAPSED', recent), await list('LAPSED', old)],
        pastDelete: [await list('PAST_DELETE', recent), await list('PAST_DELETE', old)],
      };
    });
    expect(seen).toEqual({
      unpaid: [['UNPAID'], ['UNPAID']],
      lapsed: [[], []],
      pastDelete: [[], ['UNPAID']],
    });
  });

  // Two lapses at once (the job on two instances, or a retry) on two connections: the first
  // holds the institute until the second waits for it, then commits; the second reads its exit
  // and records nothing. The db tests' billing lock is held (on a third connection) for the
  // whole window. The institute ends platform-made, its exit cancelled, its invoice void.
  it('two lapses at once record one exit: the second waits for the first, then finds it', async () => {
    const t = await school();
    const first = ownerClient();
    const second = ownerClient();
    let release!: () => void;
    const done = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const holding = new Promise<void>((r) => (locked = r));
    const gate = owner.$transaction(
      async (tx) => {
        await serializeBillingRuns(tx as unknown as TenantTx);
        locked();
        await done;
      },
      { timeout: BILLING_RUN_TIMEOUT + 120_000 },
    );
    await holding;
    let invoiceId = '';
    const lapseOf = (tx: TenantTx) =>
      tx.$queryRaw<{ v: Lapse }[]>`SELECT billing_unpaid_lapse(now(), ${t.id}::uuid) AS v`;
    try {
      await first.$transaction(
        async (raw) => {
          const tx = raw as unknown as TenantTx;
          const today = await todayOf(tx);
          await selfServeIn(tx, t.id);
          invoiceId = await invoiceIn(tx, t.id, {
            issued: plus(today, -25),
            due: plus(today, -15),
          });
        },
        { timeout: 60_000 },
      );
      let firstHolds!: (pid: number) => void;
      const firstPid = new Promise<number>((r) => (firstHolds = r));
      let commit!: () => void;
      const committing = new Promise<void>((r) => (commit = r));
      const a = first.$transaction(
        async (raw) => {
          const tx = raw as unknown as TenantTx;
          await asSystem(tx);
          const [me] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
          const [row] = await lapseOf(tx);
          firstHolds(me!.pid);
          await committing;
          return row!.v;
        },
        { timeout: 60_000 },
      );
      const aPid = await firstPid;
      let secondStarts!: (pid: number) => void;
      const secondPid = new Promise<number>((r) => (secondStarts = r));
      const b = second.$transaction(
        async (raw) => {
          const tx = raw as unknown as TenantTx;
          await asSystem(tx);
          const [me] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
          secondStarts(me!.pid);
          const [row] = await lapseOf(tx);
          return row!.v;
        },
        { timeout: 60_000 },
      );
      const bPid = await secondPid;
      for (let i = 0; ; i++) {
        const [w] = await owner.$queryRaw<{ waiting: boolean }[]>`
          SELECT ${aPid}::int = ANY (pg_blocking_pids(${bPid}::int)) AS waiting`;
        if (w!.waiting) break;
        if (i > 400) {
          commit();
          throw new Error('the second lapse never waited for the first');
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      commit();
      const [aRun, bRun] = await Promise.all([a, b]);
      const exits = await withTenant(
        owner,
        t.id,
        (tx) =>
          tx.$queryRaw<{ kind: string }[]>`
          SELECT kind::text FROM tenant_exits WHERE institute_id = ${t.id}::uuid`,
      );
      expect(aRun.lapsed.map((l) => l.tenantId)).toEqual([t.id]);
      expect(bRun.lapsed).toEqual([]);
      expect(exits).toEqual([{ kind: 'UNPAID' }]);
    } finally {
      try {
        // Inert again for every other file: its exit cancelled, its invoice void, platform-made.
        await owner.$transaction(async (raw) => {
          const tx = raw as unknown as TenantTx;
          await asPlatform(tx);
          await attempt(
            tx,
            () => tx.$executeRaw`SELECT platform_cancel_exit(${t.id}::uuid,
              'Cleaned up by the test.', '127.0.0.1')`,
          );
          if (invoiceId) await voidIn(tx, invoiceId);
          await asOwnerRole(tx, t.id);
          await tx.$executeRaw`UPDATE tenants SET origin = 'PLATFORM' WHERE id = ${t.id}::uuid`;
        });
      } finally {
        release();
        await gate;
        await Promise.all([first.$disconnect(), second.$disconnect()]);
      }
    }
  }, 300_000);

  // ─────────────────────────── The lift (SS-5c.6) ───────────────────────────

  it('paying lifts it at once, by the form and by an approved claim, in the payment’s own transaction, as SYSTEM: the exit cancelled, the status back', async () => {
    const [form, claimed] = await Promise.all([school(), school()]);
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const due = plus(today, -20);
      await bkashIn(tx, BKASH);
      const lapsed = async (t: School) => {
        await selfServeIn(tx, t.id);
        const id = await invoiceIn(tx, t.id, { issued: plus(due, -10), due });
        await lapseAt(tx, at(today, '00:00'), t.id);
        await moveIn(tx, t.id, plus(today, 1));
        return id;
      };
      const formInvoice = await lapsed(form);
      const before = await standingOf(tx, form.id);
      await payIn(tx, formInvoice, 50_000);
      const claimedInvoice = await lapsed(claimed);
      await approveIn(tx, await claimIn(tx, claimed, claimedInvoice), 50_000);
      return {
        before,
        form: await standingOf(tx, form.id),
        claimed: await standingOf(tx, claimed.id),
        platform: await platformAuditIn(tx, form.id, 'INSTITUTE_EXIT_CANCELLED'),
        own: (await ownAuditIn(tx, form.id, 'tenant_exit')).filter(
          (r) => (r.new_values as Record<string, unknown> | null)?.['cancelled'] === true,
        ),
        formInvoice,
        again: await liftIn(tx),
      };
    });
    expect(seen.before.status).toBe('ARCHIVED');
    for (const s of [seen.form, seen.claimed]) {
      expect(s.status).toBe('ACTIVE');
      expect(s.exits).toEqual([
        expect.objectContaining({
          kind: 'UNPAID',
          cancelled_by: null,
          cancel_reason: 'The unpaid invoices were paid.',
        }),
      ]);
      expect(s.exits[0]!.cancelled_at).not.toBeNull();
    }
    expect(seen.platform).toEqual([
      {
        actor: 'SYSTEM',
        admin_id: null,
        ip: null,
        details: expect.objectContaining({
          cause: 'INVOICE_PAID',
          kind: 'UNPAID',
          from: 'ARCHIVED',
          to: 'ACTIVE',
          reason: 'The unpaid invoices were paid.',
          invoiceId: seen.formInvoice,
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
    expect(seen.again.lifted).not.toContain(form.id);
  });

  // The review of #220, round 1 (M1, S1): an UNPAID exit lifts once no ISSUED invoice is past its
  // lapse day, whatever closed it (default, owner to confirm: before, a void never lifted). A
  // payment lifts in its own transaction; a void at the next run (the void locks only the
  // invoice, SS-5c.6); a part payment leaves its invoice ISSUED, so neither lifts.
  it('what lifts and what does not: a part payment does not, nor the run after it; of two past their day, one paid does not, both do; a void lifts at the next run, as one paid and the other voided; an open invoice not yet past its day does not hold it', async () => {
    const [part, partTwo, two, notDue, voided, voidLast] = await Promise.all([
      school(),
      school(),
      school(),
      school(),
      school(),
      school(),
    ]);
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const lapsedWith = async (t: School, dues: [string, string][]) => {
        await selfServeIn(tx, t.id);
        const ids: string[] = [];
        for (const [start, due] of dues) {
          ids.push(await invoiceIn(tx, t.id, { issued: plus(due, -10), due, start }));
        }
        await lapseAt(tx, at(today, '00:00'), t.id);
        return ids;
      };
      const open = async (t: string) => (await standingOf(tx, t)).exits[0]!.cancelled_at === null;
      const lifts = async (t: string) => (await liftIn(tx)).lifted.includes(t);
      const out: Record<string, boolean[]> = {};
      // In part: still open, and the system's run after it lifts nothing.
      const [p] = await lapsedWith(part, [[addMonths(thisMonth, -1), plus(today, -20)]]);
      await payIn(tx, p!, 10_000);
      out['part'] = [await open(part.id), await lifts(part.id), await open(part.id)];
      // Two past their day, one paid in part, the other in full: the full payment's own lift
      // finds the first still open.
      const [q1, q2] = await lapsedWith(partTwo, [
        [addMonths(thisMonth, -2), plus(today, -20)],
        [addMonths(thisMonth, -1), plus(today, -18)],
      ]);
      await payIn(tx, q1!, 10_000);
      await payIn(tx, q2!, 50_000);
      out['partTwo'] = [await open(partTwo.id), await lifts(partTwo.id), await open(partTwo.id)];
      // Two past their day: the first paid lifts nothing; the second does.
      const [t1, t2] = await lapsedWith(two, [
        [addMonths(thisMonth, -2), plus(today, -20)],
        [addMonths(thisMonth, -1), plus(today, -18)],
      ]);
      await payIn(tx, t1!, 50_000);
      out['two'] = [await open(two.id)];
      await payIn(tx, t2!, 50_000);
      out['two']!.push(await open(two.id));
      // A newer invoice, not past its day: paying the old one lifts.
      const [n1] = await lapsedWith(notDue, [[addMonths(thisMonth, -1), plus(today, -20)]]);
      await invoiceIn(tx, notDue.id, { issued: today, due: plus(today, 10), start: thisMonth });
      await payIn(tx, n1!, 50_000);
      out['notDue'] = [await open(notDue.id)];
      // The only one past its day voided: the void itself lifts nothing, the system's run does.
      const [v1] = await lapsedWith(voided, [[addMonths(thisMonth, -1), plus(today, -20)]]);
      await voidIn(tx, v1!);
      out['voided'] = [await open(voided.id), await lifts(voided.id), await open(voided.id)];
      // One paid, the other voided: the system's run lifts it.
      const [l1, l2] = await lapsedWith(voidLast, [
        [addMonths(thisMonth, -2), plus(today, -20)],
        [addMonths(thisMonth, -1), plus(today, -18)],
      ]);
      await payIn(tx, l1!, 50_000);
      await voidIn(tx, l2!);
      out['voidLast'] = [
        await open(voidLast.id),
        await lifts(voidLast.id),
        await open(voidLast.id),
      ];
      return {
        out,
        voidedInvoice: v1!,
        voidLastInvoice: l2!,
        voided: (await standingOf(tx, voided.id)).exits,
        voidedAudit: await platformAuditIn(tx, voided.id, 'INSTITUTE_EXIT_CANCELLED'),
        voidLastAudit: await platformAuditIn(tx, voidLast.id, 'INSTITUTE_EXIT_CANCELLED'),
      };
    });
    expect(seen.out).toEqual({
      part: [true, false, true],
      partTwo: [true, false, true],
      two: [true, false],
      notDue: [false],
      voided: [true, true, false],
      voidLast: [true, true, false],
    });
    expect(seen.voided).toEqual([
      expect.objectContaining({
        kind: 'UNPAID',
        cancelled_by: null,
        cancel_reason: 'The unpaid invoice was voided.',
      }),
    ]);
    // What closed it last, in the audit: the void.
    for (const [audit, invoiceId] of [
      [seen.voidedAudit, seen.voidedInvoice],
      [seen.voidLastAudit, seen.voidLastInvoice],
    ] as const) {
      expect(audit).toEqual([
        expect.objectContaining({
          actor: 'SYSTEM',
          details: expect.objectContaining({
            cause: 'INVOICE_VOIDED',
            kind: 'UNPAID',
            reason: 'The unpaid invoice was voided.',
            invoiceId,
          }),
        }),
      ]);
    }
  });

  // The review of #220, round 1, M1: a payment and the 09:00 lapse at once, on two connections,
  // committed (as "two lapses at once": the billing lock held for the whole window; the institute
  // ends platform-made, its exit cancelled, its invoice paid). The payment's transaction starts
  // first but takes the institute's lock after the lapse recorded the exit: its own lift must
  // still cancel it (no rule compares the two transactions' start times). The other way round, the
  // lapse waits for the payment and then finds nothing to lapse.
  const race = async (locksFirst: 'lapse' | 'payment') => {
    const t = await school();
    const pay = ownerClient();
    const lapse = ownerClient();
    let release!: () => void;
    const done = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const holding = new Promise<void>((r) => (locked = r));
    const gate = owner.$transaction(
      async (tx) => {
        await serializeBillingRuns(tx as unknown as TenantTx);
        locked();
        await done;
      },
      { timeout: BILLING_RUN_TIMEOUT + 120_000 },
    );
    await holding;
    let invoiceId = '';
    const signal = <T>() => {
      let set!: (v: T) => void;
      const p = new Promise<T>((r) => (set = r));
      return { p, set };
    };
    try {
      await pay.$transaction(
        async (raw) => {
          const tx = raw as unknown as TenantTx;
          const today = await todayOf(tx);
          await selfServeIn(tx, t.id);
          invoiceId = await invoiceIn(tx, t.id, {
            issued: plus(today, -25),
            due: plus(today, -15),
          });
        },
        { timeout: 60_000 },
      );
      const payStarted = signal<number>();
      const lapseHolds = signal<number>();
      const payHolds = signal<number>();
      const lapseStarted = signal<number>();
      const commitLapse = signal<void>();
      const commitPay = signal<void>();
      const pid = async (tx: TenantTx) =>
        (await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]!.pid;
      const payment = pay.$transaction(
        async (raw) => {
          const tx = raw as unknown as TenantTx;
          // Its transaction (and its now()) starts here: before the lapse's when the lapse locks first.
          await tx.$queryRaw`SELECT now()`;
          const me = await pid(tx);
          if (locksFirst === 'lapse') {
            payStarted.set(me);
            await lapseHolds.p;
            await payIn(tx, invoiceId, 50_000); // waits for the lapse's lock
          } else {
            await payIn(tx, invoiceId, 50_000);
            payHolds.set(me);
            await commitPay.p;
          }
        },
        { timeout: 60_000 },
      );
      if (locksFirst === 'lapse') await payStarted.p;
      const lapsing = lapse.$transaction(
        async (raw) => {
          const tx = raw as unknown as TenantTx;
          if (locksFirst === 'payment') await payHolds.p;
          await asSystem(tx);
          const me = await pid(tx);
          lapseStarted.set(me);
          const [row] = await tx.$queryRaw<{ v: Lapse }[]>`
            SELECT billing_unpaid_lapse(now(), ${t.id}::uuid) AS v`; // waits for the payment's
          if (locksFirst === 'lapse') {
            lapseHolds.set(me);
            await commitLapse.p;
          }
          return row!.v;
        },
        { timeout: 60_000 },
      );
      const [waiter, holder] =
        locksFirst === 'lapse'
          ? [await payStarted.p, await lapseStarted.p]
          : [await lapseStarted.p, await payHolds.p];
      for (let i = 0; ; i++) {
        const [w] = await owner.$queryRaw<{ waiting: boolean }[]>`
          SELECT ${holder}::int = ANY (pg_blocking_pids(${waiter}::int)) AS waiting`;
        if (w!.waiting) break;
        if (i > 400) {
          commitLapse.set();
          commitPay.set();
          throw new Error(`the ${locksFirst === 'lapse' ? 'payment' : 'lapse'} never waited`);
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      commitLapse.set();
      commitPay.set();
      const [, run] = await Promise.all([payment, lapsing]);
      const after = await withTenant(owner, t.id, async (tx) => ({
        status: (
          await tx.$queryRaw<{ status: string }[]>`
            SELECT status::text FROM tenants WHERE id = ${t.id}::uuid`
        )[0]!.status,
        invoice: (
          await tx.$queryRaw<{ status: string }[]>`
            SELECT status::text FROM platform_invoices WHERE id = ${invoiceId}::uuid`
        )[0]!.status,
        exits: await tx.$queryRaw<
          { kind: string; cancelled: boolean; cancelled_by: string | null; cancel_reason: string }[]
        >`
          SELECT kind::text, cancelled_at IS NOT NULL AS cancelled, cancelled_by::text,
                 cancel_reason
          FROM tenant_exits WHERE institute_id = ${t.id}::uuid`,
        audit: await tx.$queryRaw<{ actor: string; details: object }[]>`
          SELECT actor::text, details FROM platform_audit_logs
          WHERE target_tenant_id = ${t.id}::uuid AND action = 'INSTITUTE_EXIT_CANCELLED'`,
      }));
      return { run, invoiceId, ...after };
    } finally {
      try {
        // Inert again for every other file: any exit cancelled, platform-made.
        await owner.$transaction(async (raw) => {
          const tx = raw as unknown as TenantTx;
          await asPlatform(tx);
          await attempt(
            tx,
            () => tx.$executeRaw`SELECT platform_cancel_exit(${t.id}::uuid,
              'Cleaned up by the test.', '127.0.0.1')`,
          );
          await asOwnerRole(tx, t.id);
          await tx.$executeRaw`UPDATE tenants SET origin = 'PLATFORM' WHERE id = ${t.id}::uuid`;
        });
      } finally {
        release();
        await gate;
        await Promise.all([pay.$disconnect(), lapse.$disconnect()]);
      }
    }
  };

  it('a payment that started before the 09:00 lapse but locked after it still lifts it: the exit cancelled by the system, the institute ACTIVE (M1)', async () => {
    const seen = await race('lapse');
    expect(seen.run.lapsed).toHaveLength(1);
    expect(seen.invoice).toBe('PAID');
    expect(seen.status).toBe('ACTIVE');
    expect(seen.exits).toEqual([
      {
        kind: 'UNPAID',
        cancelled: true,
        cancelled_by: null,
        cancel_reason: 'The unpaid invoices were paid.',
      },
    ]);
    expect(seen.audit).toEqual([
      {
        actor: 'SYSTEM',
        details: expect.objectContaining({
          cause: 'INVOICE_PAID',
          kind: 'UNPAID',
          invoiceId: seen.invoiceId,
        }),
      },
    ]);
  }, 300_000);

  it('a payment that locked first: the lapse waits for it, then records nothing (M1)', async () => {
    const seen = await race('payment');
    expect(seen.run).toEqual({ lapsed: [], pending: [] });
    expect(seen.invoice).toBe('PAID');
    expect(seen.status).toBe('ACTIVE');
    expect(seen.exits).toEqual([]);
    expect(seen.audit).toEqual([]);
  }, 300_000);

  it('platform_system_lift lifts an UNPAID exit a payment did not (the deploy), not one still unpaid; again, nothing', async () => {
    const [missed, unpaid] = await Promise.all([school(), school()]);
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const due = plus(today, -20);
      const ids: Record<string, string> = {};
      for (const [name, t] of Object.entries({ missed, unpaid })) {
        await selfServeIn(tx, t.id);
        ids[name] = await invoiceIn(tx, t.id, { issued: plus(due, -10), due });
        await lapseAt(tx, at(today, '00:00'), t.id);
      }
      // Paid as the previous release recorded it: the payment, with no lift.
      await asOwnerRole(tx, missed.id);
      await tx.$executeRaw`
        INSERT INTO platform_payments (id, tenant_id, invoice_id, amount_paisa, method, paid_on,
                                       recorded_by_id)
        VALUES (gen_random_uuid(), ${missed.id}::uuid, ${ids['missed']}::uuid, 50000, 'CASH',
                ${today}::date, ${session.adminId}::uuid)`;
      await tx.$executeRaw`UPDATE platform_invoices SET status = 'PAID', paid_paisa = total_paisa
        WHERE id = ${ids['missed']}::uuid`;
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
    expect(seen.missed.exits[0]!.cancelled_at).not.toBeNull();
    expect(seen.unpaid.exits[0]!.cancelled_at).toBeNull();
    expect(seen.audit).toHaveLength(1);
    expect(seen.audit[0]!.details).toMatchObject({ cause: 'INVOICE_PAID', kind: 'UNPAID' });
  });

  // ─────────────────────────── Billing while UNPAID (SS-5c.7) ───────────────────────────

  it('while UNPAID the run, the sweep and the button skip it (`unpaid`); lifted in a later month, the sweep bills from the lift’s day by days, and the months between are never billed', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const m2 = addMonths(thisMonth, -2);
      const m1 = addMonths(thisMonth, -1);
      await listIn(tx, { CORE: 1000 });
      await subscriberIn(tx, t, { start: m2, students: 10, cycle: 'MONTHLY' });
      await runFor(tx, m2);
      const [old] = await invoicesIn(tx, t.id);
      await datedIn(tx, t.id, old!.id, m2, plus(m2, 10));
      const lapse = await lapseAt(tx, null, t.id);
      const run = await runFor(tx, m1);
      const button = await buttonIn(tx, m1);
      const sweep = await sweepIn(tx);
      const during = await invoicesIn(tx, t.id);
      await payIn(tx, old!.id, old!.total);
      const lifted = await standingOf(tx, t.id);
      await sweepIn(tx);
      await runFor(tx, m1);
      await runFor(tx, thisMonth);
      await sweepIn(tx);
      return {
        today,
        m2,
        lapse,
        run,
        button,
        sweep,
        during,
        lifted,
        after: await invoicesIn(tx, t.id),
        audit: await platformAuditIn(tx, t.id, 'INSTITUTE_EXIT_CANCELLED'),
      };
    });
    expect(seen.lapse.lapsed.map((l) => l.tenantId)).toEqual([t.id]);
    expect(seen.run.skipped['unpaid']).toBeGreaterThanOrEqual(1);
    expect(seen.button.skipped['unpaid']).toBeGreaterThanOrEqual(1);
    expect(seen.sweep.skipped['unpaid']).toBeGreaterThanOrEqual(1);
    expect(seen.during).toHaveLength(1);
    expect(seen.lifted).toMatchObject({ status: 'ACTIVE', billingStartsOn: seen.today });
    expect(seen.audit[0]!.details).toMatchObject({
      billingStartsOn: { from: seen.m2, to: seen.today },
    });
    expect(seen.after.map((i) => [i.start, i.end, i.status])).toEqual([
      [seen.m2, monthEnd(seen.m2), 'PAID'],
      [seen.today, monthEnd(seen.today), 'ISSUED'],
    ]);
  });

  // A yearly plan's months spent read-only were paid in its year (no refund, no credit). Their
  // top-ups wait while UNPAID and are decided once after the lift; since the owner's decision of
  // 31 Dec 2026, a month spent wholly read-only gets none ("A month spent wholly read-only gets no
  // extra-student top-up"), one partly read-only is topped up as before. Here the year's invoice
  // lapsed on its lapse day, two months back (the 26th of the year's first month: read-only from
  // the 27th), and is paid today: its first month is partly read-only, the month before this one
  // wholly. Both had 15 students a day against the year's 10.
  it('lifted in the month its invoice billed, nothing moves; a yearly plan’s year billed: nothing moves, its months’ top-ups wait while UNPAID and are decided once after, a month spent wholly read-only with none (the owner, 31 Dec 2026)', async () => {
    const [same, yearly] = await Promise.all([school(), school()]);
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const m2 = addMonths(thisMonth, -2);
      const m1 = addMonths(thisMonth, -1);
      await listIn(tx, { CORE: 1000 });
      // The month's own invoice, its due date moved back so it lapses this month.
      await subscriberIn(tx, same, { start: thisMonth, students: 10, cycle: 'MONTHLY' });
      await runFor(tx, thisMonth);
      const [mine] = await invoicesIn(tx, same.id);
      await datedIn(tx, same.id, mine!.id, plus(today, -25), plus(today, -15));
      await lapseAt(tx, null, same.id);
      await payIn(tx, mine!.id, mine!.total);
      // A year from two months back.
      await subscriberIn(tx, yearly, { start: m2, students: 10, cycle: 'YEARLY' });
      await runFor(tx, m2);
      await daysIn(tx, yearly.id, range(m2, monthEnd(m1), 15));
      const [year] = await invoicesIn(tx, yearly.id);
      await datedIn(tx, yearly.id, year!.id, m2, plus(m2, 10));
      const lapse = await lapseAt(tx, at(plus(m2, 25)), yearly.id);
      const run = await runFor(tx, thisMonth);
      await asOwnerRole(tx, yearly.id);
      const decidedDuring = await tx.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM tenant_billing_year_months
        WHERE tenant_id = ${yearly.id}::uuid AND decided_at IS NOT NULL`;
      await payIn(tx, year!.id, year!.total);
      const yearlyLifted = await standingOf(tx, yearly.id);
      await runFor(tx, thisMonth);
      await asOwnerRole(tx, yearly.id);
      const decided = await tx.$queryRaw<{ month: string }[]>`
        SELECT month_start::text AS month FROM tenant_billing_year_months
        WHERE tenant_id = ${yearly.id}::uuid AND decided_at IS NOT NULL ORDER BY 1`;
      return {
        thisMonth,
        m2,
        m1,
        same: await standingOf(tx, same.id),
        sameInvoices: await invoicesIn(tx, same.id),
        lapse,
        run,
        decidedDuring: decidedDuring[0]!.n,
        yearlyLifted,
        decided: decided.map((d) => d.month),
        months: (await yearMonthsIn(tx, yearly.id)).filter((m) => m.decided),
        lines: await topUpLinesIn(tx, yearly.id),
        yearlyInvoices: (await invoicesIn(tx, yearly.id)).filter((i) => !i.topUp),
      };
    });
    expect(seen.same).toMatchObject({ status: 'ACTIVE', billingStartsOn: seen.thisMonth });
    expect(seen.same.exits[0]!.cancelled_at).not.toBeNull();
    expect(seen.sameInvoices).toHaveLength(1);
    expect(seen.lapse.lapsed).toEqual([{ tenantId: yearly.id, accessEndsOn: plus(seen.m2, 26) }]);
    expect(seen.run.skipped['unpaid']).toBeGreaterThanOrEqual(1);
    expect(seen.decidedDuring).toBe(0);
    expect(seen.yearlyLifted).toMatchObject({ status: 'ACTIVE', billingStartsOn: seen.m2 });
    expect(seen.decided).toEqual([seen.m2, seen.m1]);
    // Each decided once: the first month (read-only from the 27th) topped up from 10 to 15 at the
    // yearly rate less 10% (13,500 − 9,000), the month spent wholly read-only with no line.
    expect(seen.months).toEqual([
      { month: seen.m2, decided: true, toppedUp: true },
      { month: seen.m1, decided: true, toppedUp: false },
    ]);
    expect(seen.lines).toEqual([[seen.m2, 4500]]);
    expect(seen.yearlyInvoices.map((i) => [i.start, i.cycle, i.status])).toEqual([
      [seen.m2, 'YEARLY', 'PAID'],
    ]);
  });

  // The owner, 31 Dec 2026 (decision 3): "Yearly plans: change it. A month spent wholly read-only
  // gets no extra-student top-up." Wholly read-only: read-only on every day of the month, the
  // institute's day, under an exit of any kind (UNPAID, ADMIN, …) whose access ended on or before
  // that day and that was not cancelled, or cancelled on a later day; the lift's own day is the
  // owner's again. Day by day, so two exits back to back count. Such a month is still checked once
  // (decided, with no line), so no later invoice tops it up; one partly read-only is topped up as
  // before. The lift's day is the institute's (Asia/Dhaka), not UTC's: lifted at 00:30 on the 1st
  // of the next month, still the month's last day in UTC, the month was wholly read-only (the
  // review of #220, round 3, S1). Each institute's year is from three months back, billed at 10,
  // with 15 students a day in its three ended months: a month topped up is 13,500 − 9,000 at the
  // yearly rate less 10%.
  it('a yearly month spent wholly read-only gets no top-up, under an UNPAID exit, an ADMIN exit or two back to back, lifted at 00:30 on the next 1st too, and no later invoice adds it; lifted on its last day, or read-only from its 2nd, it is topped up (the owner, 31 Dec 2026)', async () => {
    const [whole, lastDay, fromSecond, admin, backToBack, earlyNext] = await Promise.all([
      school(),
      school(),
      school(),
      school(),
      school(),
      school(),
    ]);
    const all = { whole, lastDay, fromSecond, admin, backToBack, earlyNext };
    type Name = keyof typeof all;
    const seen = await rolledBack(async (tx) => {
      const thisMonth = monthStart(await todayOf(tx));
      const a = addMonths(thisMonth, -3);
      const b = addMonths(thisMonth, -2);
      const c = addMonths(thisMonth, -1);
      await listIn(tx, { CORE: 1000 });
      for (const t of Object.values(all)) {
        await subscriberIn(tx, t, { start: a, students: 10, cycle: 'YEARLY' });
      }
      await runFor(tx, a);
      for (const t of Object.values(all)) await daysIn(tx, t.id, range(a, monthEnd(c), 15));
      // Read-only from b's 1st, lifted on c's 1st (its payment).
      await pastExitIn(tx, whole.id, 'UNPAID', b, c);
      // Lifted on b's last day: that day the institute was its owner's again.
      await pastExitIn(tx, lastDay.id, 'UNPAID', b, monthEnd(b));
      // Read-only from b's 2nd.
      await pastExitIn(tx, fromSecond.id, 'UNPAID', plus(b, 1), c);
      // An admin's exit, read-only from a's 20th, cancelled on c's 1st.
      await pastExitIn(tx, admin.id, 'ADMIN', plus(a, 19), c);
      // An UNPAID exit lifted on b's 10th, and an admin's exit read-only from that same day.
      await pastExitIn(tx, backToBack.id, 'UNPAID', plus(a, 19), plus(b, 9));
      await pastExitIn(tx, backToBack.id, 'ADMIN', plus(b, 9), c);
      // Lifted at 00:30 on c's 1st, the institute's day: b's last day in UTC (18:30).
      await pastExitIn(tx, earlyNext.id, 'UNPAID', b, c, '00:30');
      const linesOf = async () => {
        const out = {} as Record<Name, (readonly [string, number])[]>;
        for (const [name, t] of Object.entries(all)) {
          out[name as Name] = await topUpLinesIn(tx, t.id);
        }
        return out;
      };
      await runFor(tx, thisMonth);
      const months = {} as Record<Name, { month: string; decided: boolean; toppedUp: boolean }[]>;
      for (const [name, t] of Object.entries(all)) {
        months[name as Name] = (await yearMonthsIn(tx, t.id)).filter((m) => m.month < thisMonth);
      }
      const first = await linesOf();
      // Every later path: the run again, the sweep and the admin's button add nothing.
      await runFor(tx, thisMonth);
      await sweepIn(tx);
      await buttonIn(tx, thisMonth);
      return { a, b, c, months, first, again: await linesOf() };
    });
    const { a, b, c } = seen;
    const topped = (...months: string[]) => months.map((m) => [m, 4500] as const);
    expect(seen.first).toEqual({
      whole: topped(a, c),
      lastDay: topped(a, b, c),
      fromSecond: topped(a, b, c),
      admin: topped(a, c),
      backToBack: topped(a, c),
      earlyNext: topped(a, c),
    });
    expect(seen.again).toEqual(seen.first);
    for (const [name, months] of Object.entries(seen.months)) {
      const lines = seen.first[name as Name].map(([m]) => m);
      expect(months, name).toEqual(
        [a, b, c].map((month) => ({ month, decided: true, toppedUp: lines.includes(month) })),
      );
    }
  });

  // The review of #220, round 2, M-A (default, owner to confirm): an UNPAID lift leaves the billing
  // start where it is while a voided month (not a top-up invoice's) has no live invoice over it, as
  // an admin's cancel by hand does: the system's run is held off by the void (SS-3.3) and the
  // admin's button bills that month again, and any month since. The start moved to the lift's day
  // would make every month before it `notStarted` for good. Every overdue invoice paid, it still
  // moves (SS-5c.7). A top-up invoice bills no month of its own, so its void holds nothing.
  it('a void the lift follows leaves the billing start: the button bills the voided month again, also with one paid and one voided in either order or the older voided; all paid, the start moves; a voided top-up invoice holds nothing (M-A)', async () => {
    const [voidOnly, payThenVoid, voidThenPay, olderVoided, allPaid, topUp] = await Promise.all([
      school(),
      school(),
      school(),
      school(),
      school(),
      school(),
    ]);
    const all = { voidOnly, payThenVoid, voidThenPay, olderVoided, allPaid, topUp };
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const m2 = addMonths(thisMonth, -2);
      const m1 = addMonths(thisMonth, -1);
      await listIn(tx, { CORE: 1000 });
      // Monthly from two months back: both months billed, each invoice past its lapse day.
      for (const t of Object.values(all)) {
        await subscriberIn(tx, t, { start: m2, students: 10, cycle: 'MONTHLY' });
      }
      await runFor(tx, m2);
      await runFor(tx, m1);
      const ids: Record<string, Record<string, string>> = {};
      const totals: Record<string, number> = {};
      for (const [name, t] of Object.entries(all)) {
        const own = await invoicesIn(tx, t.id);
        ids[name] = {};
        for (const m of [m2, m1]) {
          const inv = own.find((i) => i.start === m && !i.topUp)!;
          await datedIn(tx, t.id, inv.id, m, plus(m, 10));
          ids[name]![m] = inv.id;
          totals[inv.id] = inv.total;
        }
      }
      const pay = (name: string, m: string) => payIn(tx, ids[name]![m]!, totals[ids[name]![m]!]!);
      const lapse = async (t: School) => (await lapseAt(tx, null, t.id)).lapsed.length;
      const lapsed: Record<string, number> = {};
      // The older paid before the lapse; the newer lapses and is voided; the next run lifts.
      await pay('voidOnly', m2);
      lapsed['voidOnly'] = await lapse(voidOnly);
      await voidIn(tx, ids['voidOnly']![m1]!);
      // Both lapse: the older paid, then the newer voided (the next run lifts).
      lapsed['payThenVoid'] = await lapse(payThenVoid);
      await pay('payThenVoid', m2);
      await voidIn(tx, ids['payThenVoid']![m1]!);
      // Both lapse: the newer voided, then the older paid (the payment lifts).
      lapsed['voidThenPay'] = await lapse(voidThenPay);
      await voidIn(tx, ids['voidThenPay']![m1]!);
      await pay('voidThenPay', m2);
      // Both lapse: the older voided, the newer paid (the payment lifts).
      lapsed['olderVoided'] = await lapse(olderVoided);
      await voidIn(tx, ids['olderVoided']![m2]!);
      await pay('olderVoided', m1);
      // Both lapse, both paid (the second payment lifts).
      lapsed['allPaid'] = await lapse(allPaid);
      await pay('allPaid', m2);
      await pay('allPaid', m1);
      // Both paid; a top-up invoice over this month (no month of its own) voided; the older
      // lapses first and is paid (the payment lifts).
      await pay('topUp', m1);
      const extra = await invoiceIn(tx, topUp.id, {
        issued: today,
        due: plus(today, 10),
        start: thisMonth,
        topUp: true,
      });
      lapsed['topUp'] = await lapse(topUp);
      await voidIn(tx, extra);
      await pay('topUp', m2);
      const lifted = await liftIn(tx);
      const standing: Record<string, string | null> = {};
      const open: Record<string, boolean> = {};
      for (const [name, t] of Object.entries(all)) {
        const s = await standingOf(tx, t.id);
        standing[name] = s.billingStartsOn;
        open[name] = s.exits.some((e) => e.cancelled_at === null);
      }
      // The admin's button, month by month: the voided months billed again, then this month.
      await buttonIn(tx, m2);
      await buttonIn(tx, m1);
      await buttonIn(tx, thisMonth);
      const after: Record<string, [string, string, string][]> = {};
      for (const [name, t] of Object.entries(all)) {
        after[name] = (await invoicesIn(tx, t.id))
          .filter((i) => !i.topUp)
          .map((i) => [i.start, i.end, i.status]);
      }
      return { today, thisMonth, m2, m1, lapsed, lifted, standing, open, after };
    });
    const { today, thisMonth, m2, m1 } = seen;
    expect(seen.lapsed).toEqual({
      voidOnly: 1,
      payThenVoid: 1,
      voidThenPay: 1,
      olderVoided: 1,
      allPaid: 1,
      topUp: 1,
    });
    // Each exit is lifted (the voids' by the system's run, the rest by their payment).
    expect(seen.open).toEqual({
      voidOnly: false,
      payThenVoid: false,
      voidThenPay: false,
      olderVoided: false,
      allPaid: false,
      topUp: false,
    });
    expect(seen.lifted.lifted).toEqual(expect.arrayContaining([voidOnly.id, payThenVoid.id]));
    // A voided month with no live invoice over it holds the start; none does not.
    expect(seen.standing).toEqual({
      voidOnly: m2,
      payThenVoid: m2,
      voidThenPay: m2,
      olderVoided: m2,
      allPaid: today,
      topUp: today,
    });
    const paid = (m: string): [string, string, string] => [m, monthEnd(m), 'PAID'];
    const billed = (m: string): [string, string, string] => [m, monthEnd(m), 'ISSUED'];
    for (const name of ['voidOnly', 'payThenVoid', 'voidThenPay'] as const) {
      expect(seen.after[name], name).toEqual([paid(m2), billed(m1), billed(thisMonth)]);
    }
    expect(seen.after['olderVoided']).toEqual([billed(m2), paid(m1), billed(thisMonth)]);
    // The start moved to today: the button bills nothing before it (the daily sweep bills the
    // rest of this month by days, as before), this month only when today is its 1st.
    for (const name of ['allPaid', 'topUp'] as const) {
      expect(seen.after[name], name).toEqual(
        today === thisMonth ? [paid(m2), paid(m1), billed(thisMonth)] : [paid(m2), paid(m1)],
      );
    }
  });

  // ─────────────────────────── The invoice SMS (SS-5c.9) ───────────────────────────

  it('the SMS: the issue day, the due day, 7 days after it; each once, a missed day the next morning but never on or after the next kind’s day, none from the lapse day', async () => {
    const [a, b, c, d] = await Promise.all([school(), school(), school(), school()]);
    const seen = await rolledBack(async (tx) => {
      const issued = await todayOf(tx);
      const due = plus(issued, 10);
      const ids: Record<string, string> = {};
      for (const [name, t] of Object.entries({ a, b, c, d })) {
        await selfServeIn(tx, t.id);
        ids[name] = await invoiceIn(tx, t.id, { issued, due });
      }
      const issueDay = await remindersAt(tx, at(issued), a.id);
      const aKinds = [
        issueDay.map((r) => r.kind),
        await kindsAt(tx, at(issued, '18:00'), a.id),
        await kindsAt(tx, at(plus(issued, 1)), a.id),
        await kindsAt(tx, at(plus(due, -1)), a.id),
        await kindsAt(tx, at(due), a.id),
        await kindsAt(tx, at(plus(due, 6)), a.id),
      ];
      const overdue = await remindersAt(tx, at(plus(due, 7)), a.id);
      aKinds.push(
        overdue.map((r) => r.kind),
        await kindsAt(tx, at(plus(due, 14)), a.id),
      );
      await asSystem(tx);
      // In the kind's order (this transaction wrote all three at one time).
      const claims = await tx.$queryRaw<{ k: string }[]>`
        SELECT kind::text AS k FROM platform_invoice_reminders
        WHERE invoice_id = ${ids['a']}::uuid ORDER BY created_at, kind`;
      return {
        issued,
        due,
        ids,
        issueDay,
        overdue,
        aKinds,
        claims: claims.map((r) => r.k),
        // Issued after the day's run: the next morning.
        b: await kindsAt(tx, at(plus(issued, 1)), b.id),
        // First run on the due day + 2: the issue day's is not caught up.
        c: [await kindsAt(tx, at(plus(due, 2)), c.id), await kindsAt(tx, at(plus(due, 9)), c.id)],
        // First run on the lapse day: none.
        d: await kindsAt(tx, at(plus(due, 15)), d.id),
      };
    });
    expect(seen.aKinds).toEqual([['ISSUE'], [], [], [], ['DUE'], [], ['OVERDUE'], []]);
    expect(seen.claims).toEqual(['ISSUE', 'DUE', 'OVERDUE']);
    expect(seen.issueDay).toEqual([
      {
        tenantId: a.id,
        invoiceId: seen.ids['a'],
        kind: 'ISSUE',
        name: 'Test Institute',
        locale: 'bn',
        duePaisa: 50_000,
        dueOn: seen.due,
        readOnlyOn: plus(seen.due, 16),
        phones: [a.phone],
      },
    ]);
    expect(seen.overdue[0]).toMatchObject({ kind: 'OVERDUE', readOnlyOn: plus(seen.due, 16) });
    expect(seen.b).toEqual(['ISSUE']);
    expect(seen.c).toEqual([['DUE'], ['OVERDUE']]);
    expect(seen.d).toEqual([]);
  });

  it('no SMS for a paid or void invoice, while a claim waits, under any exit, for a platform-made or SUSPENDED institute; what is left of a part payment; the ACTIVE owners’ phones only', async () => {
    const [paid, voided, claimed, exited, made, suspended, part, owners] = await Promise.all([
      school(),
      school(),
      school(),
      school(),
      school(),
      school(),
      school(),
      school(),
    ]);
    const extra = {
      disabled: await memberOf(owners.id, 'OWNER', 'DISABLED'),
      admin: await memberOf(owners.id, 'ADMIN'),
      second: await memberOf(owners.id, 'OWNER'),
    };
    const seen = await rolledBack(async (tx) => {
      const issued = await todayOf(tx);
      const due = plus(issued, 10);
      await bkashIn(tx, BKASH);
      const ids: Record<string, string> = {};
      const all = { paid, voided, claimed, exited, made, suspended, part, owners };
      for (const [name, t] of Object.entries(all)) {
        if (name !== 'made') await selfServeIn(tx, t.id);
        ids[name] = await invoiceIn(tx, t.id, { issued, due });
      }
      await payIn(tx, ids['paid']!, 50_000);
      await voidIn(tx, ids['voided']!);
      const claim = await claimIn(tx, claimed, ids['claimed']!);
      await exitIn(tx, exited.id, 'ADMIN', { archived: false });
      await asPlatform(tx);
      await tx.$executeRaw`SELECT platform_set_institute_status(${suspended.id}::uuid, 'SUSPEND',
        'Suspended by the test.', '127.0.0.1')`;
      await payIn(tx, ids['part']!, 20_000);
      const out: Record<string, Reminder[]> = {};
      for (const [name, t] of Object.entries(all)) {
        out[name] = await remindersAt(tx, at(issued), t.id);
      }
      // The claim rejected: the next morning's run sends the issue day's.
      await rejectIn(tx, claim);
      out['rejected'] = await remindersAt(tx, at(plus(issued, 1)), claimed.id);
      return out;
    });
    for (const name of ['paid', 'voided', 'claimed', 'exited', 'made', 'suspended']) {
      expect(seen[name], name).toEqual([]);
    }
    expect(seen['part']!.map((r) => [r.kind, r.duePaisa])).toEqual([['ISSUE', 30_000]]);
    expect(seen['rejected']!.map((r) => r.kind)).toEqual(['ISSUE']);
    expect(seen['owners']![0]!.phones).toEqual([owners.phone, extra.second.phone].sort());
  });

  // The review of #220, round 1, S2 (default, owner to confirm): the grace and the SMS count from
  // when the invoice reached the owner. An invoice written after its issue day (the button allows
  // an issue day up to 400 days back) is due as many days after the day it was written as its own
  // dates give (its effective due day: the later of its due date and the day written + the days to
  // pay), and issued on the later of its issue day and the day written. billing_invoice_grace is
  // the one place that counts it; the lapse, the lift, the SMS and /billing read it.
  it('a back-dated invoice: its grace and SMS count from the day it was written (the issue SMS the next morning, the lapse at that due day + 15; a claim waits by that due day); the platform reads that day beside the printed one; an ordinary invoice’s days are its own', async () => {
    const [late, plain, claimed, made] = await Promise.all([
      school(),
      school(),
      school(),
      school(),
    ]);
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await selfServeIn(tx, late.id);
      const lateInvoice = await invoiceIn(tx, late.id, {
        issued: plus(today, -40),
        due: plus(today, -30),
        written: 'now',
      });
      await selfServeIn(tx, plain.id);
      const plainInvoice = await invoiceIn(tx, plain.id, {
        issued: plus(today, -25),
        due: plus(today, -15),
      });
      // The review of #220, round 2, N-a: a claim made today, 15 days and more after the printed
      // due day but before the due day the grace counts from + 15, waits (+ 3 days).
      await bkashIn(tx, BKASH);
      await selfServeIn(tx, claimed.id);
      const claimedInvoice = await invoiceIn(tx, claimed.id, {
        issued: plus(today, -40),
        due: plus(today, -30),
        written: 'now',
      });
      await claimIn(tx, claimed, claimedInvoice);
      // A platform-made institute's back-dated invoice: its printed days are its owner's (5c is
      // for self-serve institutes only, SS-15).
      const madeInvoice = await invoiceIn(tx, made.id, {
        issued: plus(today, -40),
        due: plus(today, -30),
        written: 'now',
      });
      return {
        today,
        claimed: await graceOf(tx, claimedInvoice),
        // N-b: the platform's read of the due day the grace counts from, where it is not the
        // printed one.
        platformDue: await graceDueIn(tx, [lateInvoice, plainInvoice, madeInvoice], 'platform'),
        late: await graceOf(tx, lateInvoice),
        lateDay: await lapseDayOf(tx, lateInvoice),
        plain: await graceOf(tx, plainInvoice),
        // Nothing lapses today, nor on the day before its own lapse day.
        lateToday: await lapseAt(tx, at(today), late.id),
        nextMorning: await remindersAt(tx, at(plus(today, 1)), late.id),
        dueDay: await kindsAt(tx, at(plus(today, 10)), late.id),
        overdue: await kindsAt(tx, at(plus(today, 17)), late.id),
        dayBefore: await lapseAt(tx, at(plus(today, 24), '23:59'), late.id),
        lapseDay: await lapseAt(tx, at(plus(today, 25), '00:00'), late.id),
        plainToday: await lapseAt(tx, at(today), plain.id),
        lateExits: (await standingOf(tx, late.id)).exits,
        lateInvoice,
      };
    });
    const { today } = seen;
    expect(seen.late).toEqual({
      issueOn: today,
      dueOn: plus(today, 10),
      lapseOn: plus(today, 25),
      delayed: false,
    });
    expect(seen.lateDay).toBe(plus(today, 25));
    expect(seen.claimed).toEqual({
      issueOn: today,
      dueOn: plus(today, 10),
      lapseOn: plus(today, 28),
      delayed: true,
    });
    expect(seen.platformDue).toEqual([{ id: seen.lateInvoice, dueOn: plus(today, 10) }]);
    // With no admin session: refused, as every platform read.
    await expect(
      rolledBack(async (tx) => {
        await selfServeIn(tx, late.id);
        const id = await invoiceIn(tx, late.id, {
          issued: plus(today, -40),
          due: plus(today, -30),
          written: 'now',
        });
        return graceDueIn(tx, [id], 'system');
      }),
    ).rejects.toThrow(/platform session required/);
    expect(seen.plain).toEqual({
      issueOn: plus(today, -25),
      dueOn: plus(today, -15),
      lapseOn: today,
      delayed: false,
    });
    expect(seen.lateToday).toEqual({ lapsed: [], pending: [] });
    expect(seen.nextMorning).toEqual([
      expect.objectContaining({
        kind: 'ISSUE',
        dueOn: plus(today, 10),
        readOnlyOn: plus(today, 26),
      }),
    ]);
    expect(seen.dueDay).toEqual(['DUE']);
    expect(seen.overdue).toEqual(['OVERDUE']);
    expect(seen.dayBefore).toEqual({ lapsed: [], pending: [] });
    expect(seen.lapseDay.lapsed).toEqual([{ tenantId: late.id, accessEndsOn: plus(today, 26) }]);
    // The exit's reason names the due day the grace counted from.
    expect(seen.lateExits[0]!.reason).toBe(reasonOf(seen.lateInvoice, plus(today, 10)));
    expect(seen.plainToday.lapsed).toEqual([{ tenantId: plain.id, accessEndsOn: plus(today, 1) }]);
  });

  // The review of #220, round 1, N1: the read-only day an SMS gives is the institute's, the earliest
  // lapse day of its open invoices + 1, not the invoice's own when an older one lapses first.
  it('the read-only day in the SMS is the institute’s: the earliest lapse day of its open invoices, + 1', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      await selfServeIn(tx, t.id);
      // The older due today, the newer in 3 days: on the newer's 7th day after its due date, both
      // are OVERDUE; the older lapses first.
      const older = await invoiceIn(tx, t.id, {
        issued: plus(today, -10),
        due: today,
        start: addMonths(thisMonth, -1),
      });
      const newer = await invoiceIn(tx, t.id, {
        issued: plus(today, -7),
        due: plus(today, 3),
        start: thisMonth,
      });
      return {
        today,
        older,
        newer,
        sms: await remindersAt(tx, at(plus(today, 10)), t.id),
      };
    });
    expect(seen.sms.map((r) => [r.invoiceId, r.kind, r.dueOn, r.readOnlyOn])).toEqual([
      [seen.older, 'OVERDUE', seen.today, plus(seen.today, 16)],
      [seen.newer, 'OVERDUE', plus(seen.today, 3), plus(seen.today, 16)],
    ]);
  });

  // ─────────────────────────── Who may run what ───────────────────────────

  it('the system functions need no session, only the platform login may run them, and only under READ COMMITTED; the claims are read and inserted by jantrik_platform alone', async () => {
    for (const fn of ['platform_system_unpaid_lapse', 'platform_system_invoice_reminders']) {
      // Rolled back: a real run over the shared database writes nothing another file sees.
      let res: object | undefined;
      await platform
        .$transaction(async (tx) => {
          const [row] = await tx.$queryRawUnsafe<{ v: object }[]>(`SELECT ${fn}() AS v`);
          res = row!.v;
          throw ROLLBACK;
        })
        .catch((error: unknown) => {
          if (error !== ROLLBACK) throw error;
        });
      expect(res, fn).toEqual(
        fn === 'platform_system_unpaid_lapse'
          ? { lapsed: expect.any(Array), pending: expect.any(Array) }
          : { reminders: expect.any(Array) },
      );
      await expect(app.$queryRawUnsafe(`SELECT ${fn}()`), fn).rejects.toThrow(DENIED);
      for (const isolationLevel of ['RepeatableRead', 'Serializable'] as const) {
        await expect(
          platform.$transaction((tx) => tx.$queryRawUnsafe(`SELECT ${fn}()`), { isolationLevel }),
          `${fn} ${isolationLevel}`,
        ).rejects.toThrow(/PLATFORM_READ_COMMITTED/);
      }
    }
    const table = await owner.$queryRaw<{ grantee: string; privilege_type: string }[]>`
      SELECT grantee, privilege_type FROM information_schema.table_privileges
      WHERE table_name = 'platform_invoice_reminders' AND grantee <> 'jantrik_owner'
      ORDER BY 1, 2`;
    expect(table).toEqual([
      { grantee: 'jantrik_platform', privilege_type: 'INSERT' },
      { grantee: 'jantrik_platform', privilege_type: 'SELECT' },
    ]);
    await expect(app.$queryRaw`SELECT 1 FROM platform_invoice_reminders`).rejects.toThrow(DENIED);
    await expect(platform.$queryRaw`SELECT 1 FROM platform_invoice_reminders`).rejects.toThrow(
      DENIED,
    );
  });
});
