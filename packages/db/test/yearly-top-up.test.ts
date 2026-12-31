import { zeroModulePrices } from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findOrCreateUser, withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import {
  appClient,
  BILLING_RUN_TIMEOUT,
  createTenant,
  newPlatformSession,
  ownerClient,
  randomPhone,
  serializeBillingRuns,
  setSignedContext,
} from './helpers.js';

// Self-serve step 5a-3 (docs/plans/self-serve-saas.md → "Part 4 as built: a yearly plan's monthly
// top-up (5a-3)", SS-5a3.1 to SS-5a3.9). The owner's decision of 30 Dec 2026: "Yearly plans: change
// it to a monthly top-up. When a month's daily average is above the count the yearly invoice
// billed, the extra students for that month are added to the next invoice at the yearly per-month
// rate (with the yearly discount). No credit when the count falls. Tests: the December-drop dodge
// is closed; an honest shrinking school pays the yearly count and nothing more; no month is topped
// up twice." And the owner's of the same day: its own small invoice on the 1st when no other
// invoice goes out that day; the year's last month on the next year's invoice; no ৳0 invoice; each
// month checked once.
//
// As student-days.test.ts (whose ways this file shares): CI runs it beside the API's tests on one
// database that is never wiped, so every institute here is committed platform-made with no plan,
// and everything else (self-serve, the plan, the days, the students, the runs) happens inside one
// owner transaction that is always rolled back, behind the db tests' billing lock
// (serializeBillingRuns). The days are written as the owner role in the institute's signed
// context; the students are changed out of the student-days trigger's sight (`unseen`), as the
// trigger records the real today. The clock cannot move, so a year starts some months back and the
// monthly run bills it as on that month's 1st (runFor); the months since have ended. One test
// commits (two runs at once, on two connections), holding the billing lock for its whole window,
// and leaves its institute platform-made with no plan and its invoices void.

const ROLLBACK = new Error('rolled back on purpose');
const plus = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const monthStart = (date: string) => `${date.slice(0, 7)}-01`;
/** The last day of `date`'s month. */
const monthEnd = (date: string) => {
  const [y, m] = date.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
const daysOf = (date: string) => Number(monthEnd(date).slice(8));
/** The 1st of the month `k` months after `first`'s (before it when `k` is negative). */
const addMonths = (first: string, k: number) => {
  const [y, m] = first.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + k, 1)).toISOString().slice(0, 10);
};
/** A moment of an Asia/Dhaka day, as timestamptz text. */
const at = (day: string, time = '12:00') => `${day} ${time}:00+06`;
/** The days from `from` to `to`, each with `count(day)`. */
const range = (from: string, to: string, count: (day: string) => number) => {
  const out: [string, number][] = [];
  for (let d = from; d <= to; d = plus(d, 1)) out.push([d, count(d)]);
  return out;
};
/** round(x) of a positive amount, half up (as the SQL's round() of a positive numeric). */
const halfUp = (x: number) => Math.floor(x + 0.5);
/** One month of a year at `students`, per student at `unit` with `percent` off (SS-5a3.2). */
const yearMonth = (unit: number, students: number, percent: number) =>
  unit * students - halfUp((unit * students * percent) / 100);

interface Run {
  created: number;
  skipped: Record<string, number>;
}
interface School {
  id: string;
  ownerId: string;
}
/** A line: [kind, module, students, the year's count, unit, amount, the month it tops up]. */
type Line = [string, string | null, number | null, number | null, number, number, string | null];
interface Invoice {
  id: string;
  start: string;
  end: string;
  cycle: string;
  topUp: boolean;
  total: number;
  issued: string;
  due: string;
  lines: Line[];
}
interface YearMonth {
  month: string;
  invoice: string | null;
  free: string | null;
  year: number;
  decided: boolean;
  average: number | null;
  by: string | null;
}

describe('self-serve step 5a-3: a yearly plan’s monthly top-up', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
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
  const todayOf = async (tx: TenantTx) => {
    const [row] = await tx.$queryRaw<{ d: string }[]>`
      SELECT ((now() AT TIME ZONE 'Asia/Dhaka')::date)::text AS d`;
    return row!.d;
  };
  /** As jantrik_platform with the test admin's session (the platform's forms and the button). */
  const asPlatform = async (tx: TenantTx) => {
    await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
    await tx.$executeRaw`SELECT set_config('app.platform_session', ${session.tokenHash}, true)`;
  };
  /** As jantrik_platform with no session (the system functions, as PlatformSystemService runs). */
  const asSystem = async (tx: TenantTx) => {
    await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
    await tx.$executeRaw`SELECT set_config('app.platform_session', '', true)`;
  };
  /** The owner role in the institute's signed context, as withTenant opens it. */
  const asOwnerRole = async (tx: TenantTx, tenantId: string) => {
    await tx.$executeRaw`SET LOCAL ROLE NONE`;
    await setSignedContext(tx, { tenantId });
  };

  /** `fn`'s student changes out of the trigger's sight: the institute platform-made meanwhile. */
  const unseen = async (tx: TenantTx, t: School, fn: () => Promise<unknown>) => {
    await asOwnerRole(tx, t.id);
    const [row] = await tx.$queryRaw<{ origin: string }[]>`
      SELECT origin::text AS origin FROM tenants WHERE id = ${t.id}::uuid`;
    const selfServe = row!.origin === 'SELF_SERVE';
    if (selfServe) {
      await tx.$executeRaw`UPDATE tenants SET origin = 'PLATFORM' WHERE id = ${t.id}::uuid`;
    }
    await fn();
    if (selfServe) {
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${t.id}::uuid`;
    }
  };
  /** `count` students more, ACTIVE, their codes `prefix-1`…; unseen by the trigger. */
  const studentsIn = (tx: TenantTx, t: School, count: number, prefix = 'N') =>
    unseen(tx, t, async () => {
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`
        INSERT INTO students (id, tenant_id, student_code, name_en)
        SELECT gen_random_uuid(), ${t.id}::uuid, ${prefix} || '-' || n, 'Student ' || n
        FROM generate_series(1, ${count}::int) AS n`;
    });
  /** The students `prefix-from`…`prefix-to` leave or come back; unseen by the trigger. */
  const statusOf = (
    tx: TenantTx,
    t: School,
    status: 'ACTIVE' | 'INACTIVE',
    from: number,
    to: number,
    prefix = 'N',
  ) =>
    unseen(tx, t, async () => {
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`
        UPDATE students SET status = ${status}::student_status
        WHERE tenant_id = ${t.id}::uuid AND student_code IN (
          SELECT ${prefix} || '-' || n FROM generate_series(${from}::int, ${to}::int) AS n)`;
    });
  /** Days recorded as the trigger would leave them, one CHANGE row each (the owner role). */
  const daysIn = async (tx: TenantTx, t: School, rows: [string, number][]) => {
    await asOwnerRole(tx, t.id);
    await tx.$executeRaw`
      INSERT INTO tenant_student_days (id, tenant_id, day, kind, active_students)
      SELECT gen_random_uuid(), ${t.id}::uuid, r.day, 'CHANGE', r.n
      FROM jsonb_to_recordset(${JSON.stringify(rows.map(([day, n]) => ({ day, n })))}::jsonb)
        AS r (day date, n int)`;
  };

  /** The list: every module's price (the rest 0), no minimum, either model. */
  const listIn = async (tx: TenantTx, prices: Partial<Record<string, number>>) => {
    await asPlatform(tx);
    await tx.$executeRaw`SELECT platform_set_module_prices(
      ${JSON.stringify({ ...zeroModulePrices(), ...prices })}::jsonb, NULL)`;
    await tx.$executeRaw`SELECT platform_set_monthly_minimum(0, NULL)`;
    await tx.$executeRaw`SELECT platform_set_billing_models('BOTH', NULL)`;
  };
  /** The platform's plan form, per student: yearly with 10% off unless said. */
  const planIn = async (
    tx: TenantTx,
    tenantId: string,
    p: {
      prices: Partial<Record<string, number>>;
      billingStartsOn: string | null;
      cycle?: 'MONTHLY' | 'YEARLY';
      discount?: number;
    },
  ) => {
    await asPlatform(tx);
    await tx.$executeRaw`SELECT platform_set_plan(${tenantId}::uuid, 'Standard', 'PER_STUDENT',
      ${JSON.stringify({ ...zeroModulePrices(), ...p.prices })}::jsonb, 0::int, 10000::int,
      NULL::uuid, NULL::timestamptz, ${p.cycle ?? 'YEARLY'}, ${p.discount ?? 10}::int, 10::int,
      NULL::date, ${p.billingStartsOn}::date, '127.0.0.1')`;
  };
  /** Self-serve (as step 6's sign-up will mark it), out of its trial. */
  const selfServeIn = async (tx: TenantTx, tenantId: string) => {
    await asOwnerRole(tx, tenantId);
    await tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${tenantId}::uuid`;
    await tx.$executeRaw`
      INSERT INTO tenant_subscriptions (id, tenant_id, trial_ends_on)
      VALUES (gen_random_uuid(), ${tenantId}::uuid, NULL)
      ON CONFLICT (tenant_id) DO UPDATE SET trial_ends_on = NULL`;
  };
  /** A change made as if at `moment`: the setting row `fn` recorded is moved to it. */
  const changeAt = async (
    tx: TenantTx,
    tenantId: string,
    moment: string,
    fn: () => Promise<unknown>,
  ) => {
    await fn();
    await asOwnerRole(tx, tenantId);
    await tx.$executeRaw`
      UPDATE tenant_billing_settings SET effective_at = ${moment}::timestamptz
      WHERE tenant_id = ${tenantId}::uuid
        AND effective_at = (SELECT max(effective_at) FROM tenant_billing_settings
                            WHERE tenant_id = ${tenantId}::uuid)`;
  };
  /**
   * A self-serve ACTIVE subscriber on a plan billed from `start` (yearly with 10% off unless said),
   * saved the day before; `students` active, and each day from the 1st of the day before's month
   * to that day recorded at `before` (default: the same count).
   */
  const subscriberIn = async (
    tx: TenantTx,
    t: School,
    p: {
      start: string;
      students: number;
      before?: (day: string) => number;
      prices?: Partial<Record<string, number>>;
      cycle?: 'MONTHLY' | 'YEARLY';
      discount?: number;
    },
  ) => {
    if (p.students > 0) await studentsIn(tx, t, p.students);
    await selfServeIn(tx, t.id);
    await changeAt(tx, t.id, at(plus(p.start, -1)), () =>
      planIn(tx, t.id, {
        prices: p.prices ?? { CORE: 1000 },
        billingStartsOn: p.start,
        cycle: p.cycle,
        discount: p.discount,
      }),
    );
    const eve = plus(p.start, -1);
    await daysIn(tx, t, range(monthStart(eve), eve, p.before ?? (() => p.students)));
  };

  /** A month's run as the system's monthly run bills it (any month, at most next month). */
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
  const voidIn = async (tx: TenantTx, invoiceId: string) => {
    await asPlatform(tx);
    await tx.$executeRaw`
      SELECT platform_void_invoice(${invoiceId}::uuid, 'issued by mistake', NULL)`;
  };
  /** A payment of `amount` on `invoiceId` today, in cash, by the test admin. */
  const payIn = async (tx: TenantTx, invoiceId: string, amount: number) => {
    const today = await todayOf(tx);
    await asPlatform(tx);
    await tx.$executeRaw`SELECT platform_record_payment(${invoiceId}::uuid, ${amount}::int,
      'CASH', NULL, ${today}::date, '127.0.0.1')`;
  };

  /** The institute's live invoices, by first day, a top-up invoice after; with their lines. */
  const invoicesIn = async (tx: TenantTx, t: School) => {
    await asOwnerRole(tx, t.id);
    return tx.$queryRaw<Invoice[]>`
      SELECT i.id::text AS id, i.period_start::text AS start, i.period_end::text AS "end",
             i.cycle::text AS cycle, i.top_up AS "topUp", i.total_paisa AS total,
             i.issued_on::text AS issued, i.due_on::text AS due,
             (SELECT coalesce(jsonb_agg(jsonb_build_array(l.kind, l.module_key, l.active_students,
                                                          l.year_students, l.unit_paisa,
                                                          l.amount_paisa, l.catch_up_from)
                                        ORDER BY l.sort_order), '[]'::jsonb)
              FROM platform_invoice_lines l WHERE l.invoice_id = i.id) AS lines
      FROM platform_invoices i
      WHERE i.tenant_id = ${t.id}::uuid AND i.status <> 'VOID'
      ORDER BY i.period_start, i.top_up, i.created_at`;
  };
  /** The institute's yearly months (tenant_billing_year_months), oldest first. */
  const monthsIn = async (tx: TenantTx, t: School) => {
    await asOwnerRole(tx, t.id);
    return tx.$queryRaw<YearMonth[]>`
      SELECT y.month_start::text AS month, y.invoice_id::text AS invoice,
             y.free_reason::text AS free, y.active_students AS year,
             y.decided_at IS NOT NULL AS decided, y.average_students AS average,
             y.topped_up_by::text AS by
      FROM tenant_billing_year_months y
      WHERE y.tenant_id = ${t.id}::uuid ORDER BY y.month_start`;
  };
  /** Each live invoice's [first day, top-up invoice, students_rule] (SS-5a2.7, SS-5a4.1). */
  const rulesIn = async (tx: TenantTx, t: School) => {
    await asOwnerRole(tx, t.id);
    const rows = await tx.$queryRaw<{ v: [string, boolean, string | null] }[]>`
      SELECT jsonb_build_array(i.period_start::text, i.top_up, i.students_rule::text) AS v
      FROM platform_invoices i
      WHERE i.tenant_id = ${t.id}::uuid AND i.status <> 'VOID'
      ORDER BY i.period_start, i.top_up, i.created_at`;
    return rows.map((r) => r.v);
  };
  /** A top-up line as the tests expect it. */
  const topUp = (month: string, students: number, year: number, unit: number): Line => [
    'YEAR_TOP_UP',
    null,
    students,
    year,
    unit,
    unit,
    month,
  ];

  /** A member of the institute (committed; harmless: the institute is platform-made, no plan). */
  const ownerOf = (tenantId: string) =>
    withTenant(app, tenantId, async (tx) => {
      const userId = await findOrCreateUser(tx, randomPhone(), 'An OWNER');
      await tx.membership.create({ data: { tenantId, userId, role: 'OWNER', status: 'ACTIVE' } });
      return userId;
    });
  /** An institute committed platform-made with no plan, and its owner. */
  const school = async (): Promise<School> => {
    const t = await createTenant(app, { status: 'ACTIVE' });
    return { id: t.id, ownerId: await ownerOf(t.id) };
  };

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    session = await newPlatformSession(owner);
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect()]);
  });

  // ─────────────────────────── The owner's three tests ───────────────────────────

  it('the December-drop dodge is closed: all but 10 inactive through the month before the year, back at 06:01 on its 1st; each ended month is topped up to the 500 at the yearly per-month rate, on an invoice of its own', async () => {
    const dodge = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const y0 = addMonths(thisMonth, -3);
      await listIn(tx, { CORE: 1000 });
      // 500 students, 490 of them inactive through "December" (the month before the year).
      await subscriberIn(tx, dodge, { start: y0, students: 500, before: () => 10 });
      await statusOf(tx, dodge, 'INACTIVE', 11, 500);
      // The year's run on its 1st, at 06:00: 10 active, 10 on average.
      await runFor(tx, y0);
      const yearOnly = await invoicesIn(tx, dodge);
      // 06:01: all 500 back, every day since.
      await statusOf(tx, dodge, 'ACTIVE', 11, 500);
      await daysIn(
        tx,
        dodge,
        range(y0, plus(thisMonth, -1), () => 500),
      );
      // This month's run: the year is billed (`exists`), so the ended months go on an invoice of
      // their own.
      const run = await runFor(tx, thisMonth);
      // The platform's invoice list marks the top-up invoice (the review of #219, round 1, SF2).
      await asPlatform(tx);
      const listed = await tx.$queryRaw<{ id: string; top_up: boolean }[]>`
        SELECT id::text AS id, top_up FROM platform_list_invoices(${dodge.id}::uuid, NULL, NULL,
                                                                    NULL, 0, 10)`;
      return {
        today,
        y0,
        thisMonth,
        yearOnly,
        run,
        listed,
        invoices: await invoicesIn(tx, dodge),
        months: await monthsIn(tx, dodge),
      };
    });
    const { y0, thisMonth } = seen;
    // The year: 10 students × ৳10 × 12, 10% off.
    expect(seen.yearOnly).toEqual([
      expect.objectContaining({
        start: y0,
        cycle: 'YEARLY',
        topUp: false,
        total: 120_000 - 12_000,
        lines: [
          ['MODULE', 'CORE', 10, null, 1000, 120_000, null],
          ['DISCOUNT', null, null, null, 0, -12_000, null],
        ],
      }),
    ]);
    // Each ended month: (500 − 10) students at the yearly per-month rate (৳10 less 10%).
    const unit = yearMonth(1000, 500, 10) - yearMonth(1000, 10, 10);
    expect(unit).toBe(441_000);
    const ended = [y0, addMonths(y0, 1), addMonths(y0, 2)];
    expect(seen.invoices).toHaveLength(2);
    expect(seen.invoices[1]).toEqual({
      id: expect.any(String),
      start: y0,
      end: plus(thisMonth, -1),
      cycle: 'MONTHLY',
      topUp: true,
      total: 3 * unit,
      issued: seen.today,
      due: plus(seen.today, 10),
      lines: ended.map((m) => topUp(m, 500, 10, unit)),
    });
    expect(seen.run.created).toBeGreaterThanOrEqual(1);
    // Every ended month decided, with its average, its line on that invoice; the rest wait.
    const yearId = seen.invoices[0]!.id;
    const topUpId = seen.invoices[1]!.id;
    expect([...seen.listed].sort((a, b) => Number(a.top_up) - Number(b.top_up))).toEqual([
      { id: yearId, top_up: false },
      { id: topUpId, top_up: true },
    ]);
    expect(seen.months).toEqual(
      Array.from({ length: 12 }, (_, k) => ({
        month: addMonths(y0, k),
        invoice: yearId,
        free: null,
        year: 10,
        decided: k < 3,
        average: k < 3 ? 500 : null,
        by: k < 3 ? topUpId : null,
      })),
    );
  }, 120_000);

  // Since 5a-4 (SS-5a2.4; the owner, 31 Dec 2026: "The advance invoice bills today's count"), the
  // year bills the 400 active at its run, no longer the month before's average (465 in the owner's
  // December example).
  it('an honest shrinking school pays the yearly count and nothing more: 500 to 400 on the 20th of the month before, the year bills the 400 active at its run (5a-4), and no month is topped up or credited', async () => {
    const honest = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const y0 = addMonths(thisMonth, -3);
      const before = addMonths(y0, -1);
      await listIn(tx, { CORE: 1000 });
      // 500 through the 20th of the month before (that day counts its largest, 500), 400 after.
      await subscriberIn(tx, honest, {
        start: y0,
        students: 500,
        before: (d) => (d <= plus(before, 19) ? 500 : 400),
      });
      await statusOf(tx, honest, 'INACTIVE', 401, 500);
      await runFor(tx, y0);
      await daysIn(
        tx,
        honest,
        range(y0, plus(thisMonth, -1), () => 400),
      );
      await runFor(tx, thisMonth);
      return {
        y0,
        before,
        invoices: await invoicesIn(tx, honest),
        months: await monthsIn(tx, honest),
      };
    });
    const n = daysOf(seen.before);
    // The month before's average (465 for December, the owner's example) no longer counts.
    if (n === 31) expect(Math.ceil((500 * 20 + 400 * (n - 20)) / n)).toBe(465);
    const billed = 400;
    // The year alone, at its count; nothing more.
    expect(seen.invoices).toHaveLength(1);
    expect(seen.invoices[0]).toMatchObject({
      start: seen.y0,
      cycle: 'YEARLY',
      topUp: false,
      total: billed * 12_000 - halfUp((billed * 12_000 * 10) / 100),
    });
    expect(seen.invoices[0]!.lines[0]).toEqual([
      'MODULE',
      'CORE',
      billed,
      null,
      1000,
      billed * 12_000,
      null,
    ]);
    // Each ended month decided once at 400, no line (no credit); the rest wait.
    expect(seen.months.map((m) => [m.month, m.year, m.decided, m.average, m.by])).toEqual(
      Array.from({ length: 12 }, (_, k) => [
        addMonths(seen.y0, k),
        billed,
        k < 3,
        k < 3 ? 400 : null,
        null,
      ]),
    );
  }, 120_000);

  it('no month is topped up twice: the run twice, then the sweep, then the button; the sweep first; the button first', async () => {
    const t = await school();
    /** The year, its ended months at 20, then each path: the top-up invoices after each. */
    const order = (paths: ('run' | 'sweep' | 'button')[]) =>
      rolledBack(async (tx) => {
        const today = await todayOf(tx);
        const thisMonth = monthStart(today);
        const y0 = addMonths(thisMonth, -2);
        await listIn(tx, { CORE: 1000 });
        await subscriberIn(tx, t, { start: y0, students: 10 });
        await runFor(tx, y0);
        await daysIn(
          tx,
          t,
          range(y0, plus(thisMonth, -1), () => 20),
        );
        const after: number[] = [];
        for (const path of paths) {
          if (path === 'run') await runFor(tx, thisMonth);
          else if (path === 'sweep') await sweepIn(tx);
          else await buttonIn(tx, thisMonth);
          after.push((await invoicesIn(tx, t)).filter((i) => i.topUp).length);
        }
        const invoices = await invoicesIn(tx, t);
        return {
          y0,
          after,
          topUps: invoices.filter((i) => i.topUp).map((i) => i.lines),
          months: await monthsIn(tx, t),
        };
      });
    const unit = yearMonth(1000, 20, 10) - yearMonth(1000, 10, 10);
    for (const paths of [
      ['run', 'run', 'sweep', 'button', 'run'],
      ['sweep', 'run', 'sweep', 'button'],
      ['button', 'button', 'run', 'sweep'],
    ] as ('run' | 'sweep' | 'button')[][]) {
      const seen = await order(paths);
      // One top-up invoice from the first path on; never a second.
      expect(seen.after, paths.join()).toEqual(paths.map(() => 1));
      expect(seen.topUps).toEqual([
        [topUp(seen.y0, 20, 10, unit), topUp(addMonths(seen.y0, 1), 20, 10, unit)],
      ]);
      expect(seen.months.filter((m) => m.decided).map((m) => m.month)).toEqual([
        seen.y0,
        addMonths(seen.y0, 1),
      ]);
    }
  }, 300_000);

  // Two runs at once (SS-5a3.4): the institute locked, then read, under READ COMMITTED. Committed:
  // an institute with a yearly plan from last month's 1st, billed at 5 students, last month's days
  // at 20; then the first invoices' run for it on two connections. The first holds the institute
  // until the second waits for it, then commits; the second reads the month decided and writes
  // nothing. The db tests' billing lock is held (on a third connection) for the whole window, so no
  // other file's run meets the institute meanwhile; it ends platform-made with no plan, its
  // invoices void.
  it('two runs at once top a month up once: the second waits for the first, then finds it decided', async () => {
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
    let y0 = '';
    const firstInvoiceOf = (tx: TenantTx) =>
      tx.$queryRaw<{ v: Run }[]>`
        SELECT generate_invoices(NULL, NULL, NULL, NULL, 'SYSTEM', 'FIRST_INVOICE', true,
                                 ${t.id}::uuid) AS v`;
    try {
      await first.$transaction(
        async (raw) => {
          const tx = raw as unknown as TenantTx;
          y0 = addMonths(monthStart(await todayOf(tx)), -1);
          // 20 students, 15 of them inactive: 5 active when the year is billed.
          await studentsIn(tx, t, 20);
          await statusOf(tx, t, 'INACTIVE', 6, 20);
          await selfServeIn(tx, t.id);
          await planIn(tx, t.id, { prices: { CORE: 1000 }, billingStartsOn: y0, discount: 0 });
          await daysIn(
            tx,
            t,
            range(addMonths(y0, -1), plus(y0, -1), () => 5),
          );
          await daysIn(
            tx,
            t,
            range(y0, monthEnd(y0), () => 20),
          );
          await asSystem(tx);
          await firstInvoiceOf(tx);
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
          const [row] = await firstInvoiceOf(tx);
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
          const [row] = await firstInvoiceOf(tx);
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
          throw new Error('the second run never waited for the first');
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      commit();
      const [aRun, bRun] = await Promise.all([a, b]);
      const seen = await withTenant(owner, t.id, async (tx) => ({
        invoices: await invoicesIn(tx, t),
        months: await monthsIn(tx, t),
      }));
      expect(aRun).toMatchObject({ created: 1 });
      expect(bRun).toMatchObject({ created: 0, skipped: { exists: 1 } });
      expect(seen.invoices.map((i) => [i.cycle, i.topUp, i.lines])).toEqual([
        ['YEARLY', false, [['MODULE', 'CORE', 5, null, 1000, 60_000, null]]],
        ['MONTHLY', true, [topUp(y0, 20, 5, 15_000)]],
      ]);
      expect(seen.months[0]).toMatchObject({
        month: y0,
        decided: true,
        average: 20,
        by: seen.invoices[1]!.id,
      });
      expect(seen.months.filter((m) => m.decided)).toHaveLength(1);
    } finally {
      try {
        // Inert again for every other file: platform-made, its invoices void, no plan.
        await owner.$transaction(async (raw) => {
          const tx = raw as unknown as TenantTx;
          await asOwnerRole(tx, t.id);
          await tx.$executeRaw`UPDATE tenants SET origin = 'PLATFORM' WHERE id = ${t.id}::uuid`;
          const live = await tx.$queryRaw<{ id: string }[]>`
            SELECT id::text AS id FROM platform_invoices
            WHERE tenant_id = ${t.id}::uuid AND status <> 'VOID'`;
          for (const { id } of live) await voidIn(tx, id);
          await asPlatform(tx);
          await tx.$executeRaw`SELECT platform_set_plan(${t.id}::uuid, NULL, 'PER_STUDENT',
            ${JSON.stringify(zeroModulePrices())}::jsonb, 0::int, 0::int, NULL::uuid,
            NULL::timestamptz, 'MONTHLY', 0::int, 10::int, NULL::date, NULL::date, NULL)`;
        });
      } finally {
        release();
        await gate;
        await Promise.all([first.$disconnect(), second.$disconnect()]);
      }
    }
  }, 300_000);

  // ─────────────────────────── The price (SS-5a3.2) ───────────────────────────

  it('a month’s top-up is the yearly per-month price at its average less at the year’s count, its discount rounded half up, as the yearly invoice prices its own months', async () => {
    const one = await school();
    const two = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const y0 = addMonths(thisMonth, -1);
      await listIn(tx, { CORE: 1005 });
      await subscriberIn(tx, one, { start: y0, students: 1, prices: { CORE: 1005 } });
      await subscriberIn(tx, two, { start: y0, students: 2, prices: { CORE: 1005 } });
      await runFor(tx, y0);
      // Both had 2 students every day of last month: `one`'s year billed 1, `two`'s 2.
      await daysIn(
        tx,
        one,
        range(y0, monthEnd(y0), () => 2),
      );
      await daysIn(
        tx,
        two,
        range(y0, monthEnd(y0), () => 2),
      );
      await runFor(tx, thisMonth);
      await asSystem(tx);
      const [price] = await tx.$queryRaw<{ one: number; two: number }[]>`
        SELECT billing_year_month_price(y.setting, 1, 10)::int AS one,
               billing_year_month_price(y.setting, 2, 10)::int AS two
        FROM tenant_billing_year_months y
        WHERE y.tenant_id = ${one.id}::uuid AND y.month_start = ${y0}::date`;
      return {
        y0,
        one: await invoicesIn(tx, one),
        two: await invoicesIn(tx, two),
        price: price!,
      };
    });
    // A year at 2: ৳10.05 × 2 × 12 = 24120, 10% off (2412): 21708, 1809 a month.
    expect(seen.two.map((i) => [i.cycle, i.total])).toEqual([['YEARLY', 21_708]]);
    // A year at 1: 12060 less 1206: 10854. One month at 1: 1005 less 100.5, rounded half up to
    // 101: 904 (half to even would make it 905, and the top-up 904).
    expect(seen.price).toEqual({ one: 904, two: 1809 });
    expect(21_708 / 12).toBe(seen.price.two);
    expect(seen.one.map((i) => [i.cycle, i.topUp, i.total, i.lines])).toEqual([
      [
        'YEARLY',
        false,
        10_854,
        [
          ['MODULE', 'CORE', 1, null, 1005, 12_060, null],
          ['DISCOUNT', null, null, null, 0, -1206, null],
        ],
      ],
      ['MONTHLY', true, 905, [topUp(seen.y0, 2, 1, 905)]],
    ]);
  }, 120_000);

  // ─────────────────────────── At ৳0 (SS-5a3.6) ───────────────────────────

  it('a ৳0 top-up makes no invoice; with no recorded day a month counts the year’s count', async () => {
    const unrecorded = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const y0 = addMonths(thisMonth, -2);
      await listIn(tx, { CORE: 1000 });
      // unrecorded: 5, no day ever recorded; 50 later, still none recorded.
      await studentsIn(tx, unrecorded, 5);
      await selfServeIn(tx, unrecorded.id);
      await changeAt(tx, unrecorded.id, at(plus(y0, -1)), () =>
        planIn(tx, unrecorded.id, { prices: { CORE: 1000 }, billingStartsOn: y0 }),
      );
      await runFor(tx, y0);
      await studentsIn(tx, unrecorded, 45, 'M');
      await runFor(tx, thisMonth);
      await runFor(tx, thisMonth);
      await runFor(tx, y0);
      return {
        y0,
        unrecorded: {
          invoices: await invoicesIn(tx, unrecorded),
          months: await monthsIn(tx, unrecorded),
        },
      };
    });
    const { y0 } = seen;
    // No day recorded: each day counts the year's 5, never the 50 active now: ৳0, no invoice.
    expect(seen.unrecorded.invoices.map((i) => [i.cycle, i.topUp])).toEqual([['YEARLY', false]]);
    expect(
      seen.unrecorded.months.filter((m) => m.decided).map((m) => [m.month, m.average, m.by]),
    ).toEqual([
      [y0, 5, null],
      [addMonths(y0, 1), 5, null],
    ]);
  }, 120_000);

  // The review of #219, round 1, M2: a year at ৳0 is a ৳0 month (SS-5a3.6). Only its first month
  // is recorded (final, no invoice, the reason, its count), and the year is tried again from the
  // next 1st, by the run, the sweep and the button, at that day's price and count.
  it('a year at ৳0 for a free setting is a ৳0 month: its first month recorded, final; the price set meanwhile bills a year from the next 1st, by the run, the sweep or the button; no month twice', async () => {
    const t = await school();
    const order = (path: 'run' | 'sweep' | 'button') =>
      rolledBack(async (tx) => {
        const today = await todayOf(tx);
        const thisMonth = monthStart(today);
        const y0 = addMonths(thisMonth, -1);
        await listIn(tx, { CORE: 1000 });
        await subscriberIn(tx, t, { start: y0, students: 30, prices: { CORE: 0 } });
        const first = await runFor(tx, y0);
        const afterFree = await monthsIn(tx, t);
        // Final: the run and the button for its month find it billed.
        const again = await runFor(tx, y0);
        const button = await buttonIn(tx, y0);
        // The admin sets the price on its 3rd; 30 students every day of it.
        await changeAt(tx, t.id, at(plus(y0, 2)), () =>
          planIn(tx, t.id, { prices: { CORE: 1000 }, billingStartsOn: y0 }),
        );
        await daysIn(
          tx,
          t,
          range(y0, monthEnd(y0), () => 30),
        );
        if (path === 'run') await runFor(tx, thisMonth);
        else if (path === 'sweep') await sweepIn(tx);
        else await buttonIn(tx, thisMonth);
        await runFor(tx, thisMonth);
        await sweepIn(tx);
        await buttonIn(tx, thisMonth);
        return {
          y0,
          thisMonth,
          first,
          again,
          button,
          afterFree,
          invoices: await invoicesIn(tx, t),
          months: await monthsIn(tx, t),
        };
      });
    for (const path of ['run', 'sweep', 'button'] as const) {
      const seen = await order(path);
      expect(seen.first.skipped.free, path).toBeGreaterThanOrEqual(1);
      expect(seen.again.skipped.exists, path).toBeGreaterThanOrEqual(1);
      expect(seen.button.skipped.exists, path).toBeGreaterThanOrEqual(1);
      // One month recorded at ৳0, at the 30 it was priced at; not twelve.
      expect(seen.afterFree.map((m) => [m.month, m.invoice, m.free, m.year, m.decided])).toEqual([
        [seen.y0, null, 'SETTING_FREE', 30, false],
      ]);
      // The next 1st: a year at the new price (30 × ৳10 × 12, 10% off); the ৳0 month's top-up at
      // its own free setting is ৳0: no line.
      expect(seen.invoices, path).toEqual([
        expect.objectContaining({
          start: seen.thisMonth,
          cycle: 'YEARLY',
          topUp: false,
          total: 360_000 - 36_000,
          lines: [
            ['MODULE', 'CORE', 30, null, 1000, 360_000, null],
            ['DISCOUNT', null, null, null, 0, -36_000, null],
          ],
        }),
      ]);
      const yearId = seen.invoices[0]!.id;
      expect(seen.months, path).toEqual([
        {
          month: seen.y0,
          invoice: null,
          free: 'SETTING_FREE',
          year: 30,
          decided: true,
          average: 30,
          by: null,
        },
        ...Array.from({ length: 12 }, (_, k) => ({
          month: addMonths(seen.thisMonth, k),
          invoice: yearId,
          free: null,
          year: 30,
          decided: false,
          average: null,
          by: null,
        })),
      ]);
    }
  }, 300_000);

  it('a year at ৳0 for no students is a ৳0 month: its top-up goes on the next invoice, the year tried again from the next 1st; no month twice', async () => {
    const empty = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const y0 = addMonths(thisMonth, -2);
      const y1 = addMonths(y0, 1);
      await listIn(tx, { CORE: 1000 });
      // No students at all: its year is ৳0 (NO_STUDENTS); 30 from its 1st.
      await subscriberIn(tx, empty, { start: y0, students: 0 });
      await runFor(tx, y0);
      const afterFree = await monthsIn(tx, empty);
      await studentsIn(tx, empty, 30);
      await daysIn(
        tx,
        empty,
        range(y0, plus(thisMonth, -1), () => 30),
      );
      // The next 1st's run: a year from it, at 30, carrying the ৳0 month's top-up.
      const next = await runFor(tx, y1);
      await runFor(tx, thisMonth);
      await sweepIn(tx);
      await buttonIn(tx, thisMonth);
      await runFor(tx, y1);
      await buttonIn(tx, y0);
      return {
        y0,
        y1,
        next,
        afterFree,
        invoices: await invoicesIn(tx, empty),
        months: await monthsIn(tx, empty),
      };
    });
    const { y0, y1 } = seen;
    expect(seen.afterFree.map((m) => [m.month, m.invoice, m.free, m.year])).toEqual([
      [y0, null, 'NO_STUDENTS', 0],
    ]);
    const unit = yearMonth(1000, 30, 10);
    expect(unit).toBe(27_000);
    expect(seen.invoices).toEqual([
      expect.objectContaining({
        start: y1,
        cycle: 'YEARLY',
        topUp: false,
        total: 360_000 - 36_000 + unit,
        lines: [
          ['MODULE', 'CORE', 30, null, 1000, 360_000, null],
          ['DISCOUNT', null, null, null, 0, -36_000, null],
          topUp(y0, 30, 0, unit),
        ],
      }),
    ]);
    const yearId = seen.invoices[0]!.id;
    // The ৳0 month topped up once (on the year's invoice); the year's ended month decided at its
    // count (none due); the rest wait.
    expect(seen.months.map((m) => [m.month, m.invoice, m.free, m.year, m.average, m.by])).toEqual([
      [y0, null, 'NO_STUDENTS', 0, 30, yearId],
      [y1, yearId, null, 30, 30, null],
      ...Array.from({ length: 11 }, (_, k) => [addMonths(y1, k + 1), yearId, null, 30, null, null]),
    ]);
  }, 120_000);

  // Since 5a-4 (SS-5a2.4; the owner, 31 Dec 2026: "The advance invoice bills today's count"):
  // every student switched off for a year's run (the month before recorded at 30, as the trigger
  // leaves it) makes a year at ৳0 (NO_STUDENTS). That is a ৳0 month, as 5a-3 decided (SS-5a3.6):
  // its first month alone recorded, final, topped up to its own average on the next invoice, and
  // the year tried again from the next 1st, at the students active then.
  // The review of #221, round 1, S1 (default, owner to confirm, 31 Dec 2026): a period already over
  // when it is billed bills its own average. A whole year over (the admin's button on a year never
  // billed) bills the lowest of its twelve months' own averages (PERIOD_AVERAGE); the next invoice
  // tops up every month above it (5a-3), once: each month paid at its own average, none above it,
  // none twice. (A year still running bills today's count, as 5a-3 decided.)
  it('a whole year already over bills the lowest of its months’ own averages; the next invoice tops each month up to its own, once (5a-4, SS-5a4.1)', async () => {
    const t = await school();
    const count = (k: number) => (k === 3 ? 12 : 20 + k);
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const y0 = addMonths(thisMonth, -13); // its last month ended a month ago
      await listIn(tx, { CORE: 1000 });
      // 40 active now; month k of the year at 20 + k every day, its fourth at 12.
      await subscriberIn(tx, t, {
        start: y0,
        students: 40,
        cycle: 'YEARLY',
        discount: 10,
        before: () => 20,
      });
      for (let k = 0; k < 12; k++) {
        const m = addMonths(y0, k);
        await daysIn(
          tx,
          t,
          range(m, monthEnd(m), () => count(k)),
        );
      }
      await buttonIn(tx, y0);
      const year = await invoicesIn(tx, t);
      await asOwnerRole(tx, t.id);
      const [rule] = await tx.$queryRaw<{ rule: string }[]>`
        SELECT students_rule::text AS rule FROM platform_invoices
        WHERE tenant_id = ${t.id}::uuid AND status <> 'VOID' AND NOT top_up`;
      await sweepIn(tx); // the ended months' top-ups, on an invoice of their own
      await sweepIn(tx);
      const twice = await buttonIn(tx, y0);
      return {
        y0,
        year,
        rule: rule!.rule,
        twice,
        invoices: await invoicesIn(tx, t),
        months: await monthsIn(tx, t),
      };
    });
    const { y0 } = seen;
    expect(seen.rule).toBe('PERIOD_AVERAGE');
    expect(seen.year).toEqual([
      expect.objectContaining({
        start: y0,
        cycle: 'YEARLY',
        topUp: false,
        total: 144_000 - 14_400,
        lines: [
          ['MODULE', 'CORE', 12, null, 1000, 144_000, null],
          ['DISCOUNT', null, null, null, 0, -14_400, null],
        ],
      }),
    ]);
    const months = Array.from({ length: 12 }, (_, k) => addMonths(y0, k));
    const unit = (k: number) => yearMonth(1000, count(k), 10) - yearMonth(1000, 12, 10);
    const above = months.filter((_, k) => count(k) > 12);
    expect(above).toHaveLength(11);
    expect(seen.twice.skipped['exists']).toBeGreaterThanOrEqual(1);
    expect(seen.invoices).toHaveLength(2);
    expect(seen.invoices[1]).toMatchObject({
      start: y0,
      cycle: 'MONTHLY',
      topUp: true,
      total: months.reduce((sum, _, k) => sum + unit(k), 0),
      lines: months.flatMap((m, k) => (count(k) > 12 ? [topUp(m, count(k), 12, unit(k))] : [])),
    });
    // Each month: the year's 12 and its top-up come to its own average at the yearly rate.
    const [yearId, topUpId] = seen.invoices.map((i) => i.id);
    expect(seen.months).toEqual(
      months.map((month, k) => ({
        month,
        invoice: yearId,
        free: null,
        year: 12,
        decided: true,
        average: count(k),
        by: count(k) > 12 ? topUpId : null,
      })),
    );
  }, 120_000);

  // The review of #221, round 2, SF1 (SS-5a4.1, default, owner to confirm): a year still running,
  // billed late, billed today's count for its ended months too, so a month below it was paid
  // above its own average and never credited (the reviewer's Y1). It bills the lower of today's
  // count and the lowest own average among its ended months (PERIOD_AVERAGE when the average is
  // the lower); each ended month is topped up to its own, once (5a-3).
  it('a year still running, billed late, bills the lower of today’s count and its ended months’ lowest own average: 100 every day of its first month, 150 since; the button or the sweep bills 100 (PERIOD_AVERAGE), the month gets no line; the run, the sweep and the button again add nothing', async () => {
    const t = await school();
    const order = (path: 'button' | 'sweep') =>
      rolledBack(async (tx) => {
        const today = await todayOf(tx);
        const thisMonth = monthStart(today);
        const m1 = addMonths(thisMonth, -1);
        await listIn(tx, { CORE: 1000 });
        // A year from last month's 1st, never billed; 100 every day of it, 150 since.
        await subscriberIn(tx, t, { start: m1, students: 150, before: () => 100 });
        await daysIn(tx, t, [
          ...range(m1, monthEnd(m1), () => 100),
          ...range(thisMonth, today, () => 150),
        ]);
        const billed = path === 'button' ? await buttonIn(tx, m1) : await sweepIn(tx);
        await runFor(tx, thisMonth);
        await sweepIn(tx);
        await buttonIn(tx, m1);
        await buttonIn(tx, thisMonth);
        return {
          m1,
          billed,
          invoices: await invoicesIn(tx, t),
          rules: await rulesIn(tx, t),
          months: await monthsIn(tx, t),
        };
      });
    for (const path of ['button', 'sweep'] as const) {
      const seen = await order(path);
      const { m1 } = seen;
      expect(seen.billed.created, path).toBeGreaterThanOrEqual(1);
      // 100 × ৳10 × 12, 10% off: not 150 (its ended month would pay ৳500 too much).
      expect(seen.invoices, path).toEqual([
        expect.objectContaining({
          start: m1,
          cycle: 'YEARLY',
          topUp: false,
          total: 1_200_000 - 120_000,
          lines: [
            ['MODULE', 'CORE', 100, null, 1000, 1_200_000, null],
            ['DISCOUNT', null, null, null, 0, -120_000, null],
          ],
        }),
      ]);
      expect(seen.rules, path).toEqual([[m1, false, 'PERIOD_AVERAGE']]);
      // Its ended month decided at its own 100: no line; the rest wait.
      const yearId = seen.invoices[0]!.id;
      expect(
        seen.months.map((m) => [m.month, m.invoice, m.year, m.decided, m.average, m.by]),
        path,
      ).toEqual(
        Array.from({ length: 12 }, (_, k) => [
          addMonths(m1, k),
          yearId,
          100,
          k < 1,
          k < 1 ? 100 : null,
          null,
        ]),
      );
    }
  }, 240_000);

  // The same review (SF1): a year billed on time at 100, 150 since, voided (a typo) and billed
  // again by the button repriced its ended months at today's 150 (the reviewer's Y4). It keeps
  // its first count and rule, as a voided month does; the next invoice tops each ended month up
  // to its own average, once.
  it('a year billed on time at 100, voided and billed again with 150 active, keeps its first 100 and rule; its ended months are topped up to their own (100, 100, 150), once; the run, the sweep and the button again add nothing', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const y0 = addMonths(thisMonth, -3);
      await listIn(tx, { CORE: 1000 });
      await subscriberIn(tx, t, { start: y0, students: 100 });
      await runFor(tx, y0); // on its 1st: 100 active
      const first = await invoicesIn(tx, t);
      // 100 every day of its first two months, 150 from its third.
      await studentsIn(tx, t, 50, 'J');
      await daysIn(tx, t, [
        ...range(y0, plus(addMonths(y0, 2), -1), () => 100),
        ...range(addMonths(y0, 2), today, () => 150),
      ]);
      await voidIn(tx, first[0]!.id);
      const again = await buttonIn(tx, y0);
      await buttonIn(tx, thisMonth);
      await runFor(tx, thisMonth);
      await sweepIn(tx);
      await buttonIn(tx, y0);
      return {
        y0,
        first,
        again,
        invoices: await invoicesIn(tx, t),
        rules: await rulesIn(tx, t),
        months: await monthsIn(tx, t),
      };
    });
    const { y0 } = seen;
    const year = {
      start: y0,
      cycle: 'YEARLY',
      topUp: false,
      total: 1_200_000 - 120_000,
      lines: [
        ['MODULE', 'CORE', 100, null, 1000, 1_200_000, null],
        ['DISCOUNT', null, null, null, 0, -120_000, null],
      ],
    };
    expect(seen.first).toEqual([expect.objectContaining(year)]);
    expect(seen.again.created).toBeGreaterThanOrEqual(1);
    const unit = yearMonth(1000, 150, 10) - yearMonth(1000, 100, 10);
    const y2 = addMonths(y0, 2);
    expect(seen.invoices).toEqual([
      expect.objectContaining(year),
      expect.objectContaining({
        start: y2,
        cycle: 'MONTHLY',
        topUp: true,
        total: unit,
        lines: [topUp(y2, 150, 100, unit)],
      }),
    ]);
    expect(seen.rules[0]).toEqual([y0, false, 'INVOICE_DAY']);
    const [yearId, topUpId] = seen.invoices.map((i) => i.id);
    expect(seen.months.map((m) => [m.month, m.year, m.decided, m.average, m.by])).toEqual(
      Array.from({ length: 12 }, (_, k) => [
        addMonths(y0, k),
        100,
        k < 3,
        k < 3 ? (k < 2 ? 100 : 150) : null,
        k === 2 ? topUpId : null,
      ]),
    );
    expect(seen.months.every((m) => m.invoice === yearId)).toBe(true);
  }, 120_000);

  // The same review (SF1): a year with every month still to come bills today's count, whatever
  // days of this month were recorded; and today's count below every ended month's average bills
  // today's count, each ended month then topped up to its own, once.
  it('a year with every month to come bills today’s 40 (10 recorded earlier this month); a year whose ended months average 50 and 60 with 30 active now bills 30, its months topped up to 50 and 60, once', async () => {
    const coming = await school();
    const below = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const y0 = addMonths(thisMonth, -2);
      await listIn(tx, { CORE: 1000 });
      // coming: a year from this month's 1st, 40 active now, 10 recorded on each day of it so far.
      await subscriberIn(tx, coming, { start: thisMonth, students: 40, before: () => 20 });
      await daysIn(
        tx,
        coming,
        range(thisMonth, today, () => 10),
      );
      // below: a year from two months back, never billed; 50 and 60 every day of its ended
      // months, 30 active now.
      await subscriberIn(tx, below, { start: y0, students: 30 });
      await daysIn(tx, below, [
        ...range(y0, plus(addMonths(y0, 1), -1), () => 50),
        ...range(addMonths(y0, 1), plus(thisMonth, -1), () => 60),
      ]);
      // below's year by the button (coming's starts later: not started); then this month's run
      // (coming's year; below's ended months topped up); then every path again.
      await buttonIn(tx, y0);
      await runFor(tx, thisMonth);
      await buttonIn(tx, thisMonth);
      await runFor(tx, thisMonth);
      await sweepIn(tx);
      await buttonIn(tx, y0);
      return {
        y0,
        thisMonth,
        coming: { invoices: await invoicesIn(tx, coming), rules: await rulesIn(tx, coming) },
        below: {
          invoices: await invoicesIn(tx, below),
          rules: await rulesIn(tx, below),
          months: await monthsIn(tx, below),
        },
      };
    });
    const { y0, thisMonth } = seen;
    expect(seen.coming.invoices).toEqual([
      expect.objectContaining({
        start: thisMonth,
        cycle: 'YEARLY',
        topUp: false,
        total: 480_000 - 48_000,
        lines: [
          ['MODULE', 'CORE', 40, null, 1000, 480_000, null],
          ['DISCOUNT', null, null, null, 0, -48_000, null],
        ],
      }),
    ]);
    expect(seen.coming.rules).toEqual([[thisMonth, false, 'INVOICE_DAY']]);
    const y1 = addMonths(y0, 1);
    const u0 = yearMonth(1000, 50, 10) - yearMonth(1000, 30, 10);
    const u1 = yearMonth(1000, 60, 10) - yearMonth(1000, 30, 10);
    expect(seen.below.invoices).toEqual([
      expect.objectContaining({
        start: y0,
        cycle: 'YEARLY',
        topUp: false,
        total: 360_000 - 36_000,
        lines: [
          ['MODULE', 'CORE', 30, null, 1000, 360_000, null],
          ['DISCOUNT', null, null, null, 0, -36_000, null],
        ],
      }),
      expect.objectContaining({
        start: y0,
        cycle: 'MONTHLY',
        topUp: true,
        total: u0 + u1,
        lines: [topUp(y0, 50, 30, u0), topUp(y1, 60, 30, u1)],
      }),
    ]);
    expect(seen.below.rules[0]).toEqual([y0, false, 'INVOICE_DAY']);
    const topUpId = seen.below.invoices[1]!.id;
    expect(seen.below.months.map((m) => [m.month, m.year, m.average, m.by])).toEqual(
      Array.from({ length: 12 }, (_, k) => [
        addMonths(y0, k),
        30,
        k < 2 ? [50, 60][k] : null,
        k < 2 ? topUpId : null,
      ]),
    );
  }, 120_000);

  it('every student off for a year’s run (5a-4): the year at ৳0 is a ৳0 month as 5a-3 decided; the next 1st bills a year at the students back, carrying that month’s top-up; no month twice', async () => {
    const dodge = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const y0 = addMonths(thisMonth, -2);
      const y1 = addMonths(y0, 1);
      await listIn(tx, { CORE: 1000 });
      // 30 students, 30 every day of the month before; every one off at 05:59 on the year's 1st.
      await subscriberIn(tx, dodge, { start: y0, students: 30 });
      await statusOf(tx, dodge, 'INACTIVE', 1, 30);
      await runFor(tx, y0);
      const afterFree = {
        invoices: await invoicesIn(tx, dodge),
        months: await monthsIn(tx, dodge),
      };
      // 06:01: all back; 30 every day since.
      await statusOf(tx, dodge, 'ACTIVE', 1, 30);
      await daysIn(
        tx,
        dodge,
        range(y0, plus(thisMonth, -1), () => 30),
      );
      // The next 1st's run, then this month's, the sweep and the button: each month once.
      await runFor(tx, y1);
      await runFor(tx, thisMonth);
      await sweepIn(tx);
      await buttonIn(tx, thisMonth);
      await buttonIn(tx, y0);
      return {
        y0,
        y1,
        afterFree,
        invoices: await invoicesIn(tx, dodge),
        months: await monthsIn(tx, dodge),
      };
    });
    const { y0, y1 } = seen;
    expect(seen.afterFree.invoices).toEqual([]);
    expect(seen.afterFree.months.map((m) => [m.month, m.invoice, m.free, m.year])).toEqual([
      [y0, null, 'NO_STUDENTS', 0],
    ]);
    const unit = yearMonth(1000, 30, 10);
    expect(seen.invoices).toEqual([
      expect.objectContaining({
        start: y1,
        cycle: 'YEARLY',
        topUp: false,
        total: 360_000 - 36_000 + unit,
        lines: [
          ['MODULE', 'CORE', 30, null, 1000, 360_000, null],
          ['DISCOUNT', null, null, null, 0, -36_000, null],
          topUp(y0, 30, 0, unit),
        ],
      }),
    ]);
    const yearId = seen.invoices[0]!.id;
    expect(seen.months.map((m) => [m.month, m.invoice, m.free, m.year, m.average, m.by])).toEqual([
      [y0, null, 'NO_STUDENTS', 0, 30, yearId],
      [y1, yearId, null, 30, 30, null],
      ...Array.from({ length: 11 }, (_, k) => [addMonths(y1, k + 1), yearId, null, 30, null, null]),
    ]);
  }, 120_000);

  // The review of #219, round 2, M-1: a year is at ৳0 by its own lines (less its discount), whatever
  // top-ups it gathers; those go on an invoice of their own, and the year is tried again from the
  // next 1st. Before, the year was billed for its top-up alone, at ৳0 for twelve months.
  it('a year whose own lines are ৳0 is a ৳0 month though its ended months have top-ups: they go on an invoice of their own, once; the year is tried again from the next 1st', async () => {
    const t = await school();
    const variant = (why: 'free' | 'noStudents') =>
      rolledBack(async (tx) => {
        const today = await todayOf(tx);
        const thisMonth = monthStart(today);
        const y0 = addMonths(thisMonth, -12);
        const last = addMonths(thisMonth, -1);
        // A month at 50 against the year's 40: its last (free), or the one before (no students:
        // every student gone in the last month, and no run or sweep since the year's first).
        const topped = why === 'free' ? last : addMonths(thisMonth, -2);
        await listIn(tx, { CORE: 1000 });
        await subscriberIn(tx, t, { start: y0, students: 40 });
        await runFor(tx, y0);
        await daysIn(
          tx,
          t,
          range(y0, plus(topped, -1), () => 40),
        );
        await daysIn(
          tx,
          t,
          range(topped, monthEnd(topped), () => 50),
        );
        if (why === 'free') {
          // The platform makes the plan free from the year's last day.
          await changeAt(tx, t.id, at(plus(thisMonth, -1)), () =>
            planIn(tx, t.id, { prices: { CORE: 0 }, billingStartsOn: y0 }),
          );
        } else {
          await daysIn(
            tx,
            t,
            range(last, monthEnd(last), () => 0),
          );
          await statusOf(tx, t, 'INACTIVE', 1, 40);
        }
        const run = await runFor(tx, thisMonth);
        const afterRun = { invoices: await invoicesIn(tx, t), months: await monthsIn(tx, t) };
        // Final, and no top-up twice: the run, the sweep and the button again.
        await runFor(tx, thisMonth);
        await sweepIn(tx);
        await buttonIn(tx, thisMonth);
        // A price again (free), or 30 students back (no students): the next 1st bills a year.
        if (why === 'free') await planIn(tx, t.id, { prices: { CORE: 1000 }, billingStartsOn: y0 });
        else await studentsIn(tx, t, 30, 'B');
        const next = addMonths(thisMonth, 1);
        await runFor(tx, next);
        const button = await buttonIn(tx, next);
        return {
          y0,
          thisMonth,
          topped,
          next,
          run,
          button,
          afterRun,
          invoices: await invoicesIn(tx, t),
          months: await monthsIn(tx, t),
        };
      });
    const unit = yearMonth(1000, 50, 10) - yearMonth(1000, 40, 10);
    expect(unit).toBe(9_000);
    for (const why of ['free', 'noStudents'] as const) {
      const seen = await variant(why);
      const { y0, thisMonth, topped, next } = seen;
      // The ৳0 month's count: the 40 active at the run when free (since 5a-4; last month's average,
      // 50, before); none when no students.
      const zero = why === 'free' ? 40 : 0;
      expect(seen.run.created, why).toBeGreaterThanOrEqual(1);
      // The old year, and the top-up on an invoice of its own: the year at ৳0 bills nothing.
      const [oldYear, topUps] = seen.afterRun.invoices;
      expect(seen.afterRun.invoices, why).toEqual([
        expect.objectContaining({ start: y0, cycle: 'YEARLY', topUp: false }),
        expect.objectContaining({
          start: topped,
          end: monthEnd(topped),
          cycle: 'MONTHLY',
          topUp: true,
          total: unit,
          lines: [topUp(topped, 50, 40, unit)],
        }),
      ]);
      const oldMonths = Array.from({ length: 12 }, (_, k) => {
        const month = addMonths(y0, k);
        const average = month === topped ? 50 : why === 'noStudents' && k === 11 ? 0 : 40;
        return {
          month,
          invoice: oldYear!.id,
          free: null,
          year: 40,
          decided: true,
          average,
          by: month === topped ? topUps!.id : null,
        };
      });
      const zeroMonth = {
        month: thisMonth,
        invoice: null,
        free: why === 'free' ? 'SETTING_FREE' : 'NO_STUDENTS',
        year: zero,
        decided: false,
        average: null,
        by: null,
      };
      expect(seen.afterRun.months, why).toEqual([...oldMonths, zeroMonth]);
      // The next 1st: a year at its price and the students active then (free: the 40; no
      // students: the 30 back), without the top-up again.
      const count = why === 'free' ? 40 : 30;
      expect(seen.button.skipped.exists, why).toBeGreaterThanOrEqual(1);
      expect(seen.invoices, why).toEqual([
        ...seen.afterRun.invoices,
        expect.objectContaining({
          start: next,
          cycle: 'YEARLY',
          topUp: false,
          total: count * 1000 * 12 - (count * 1000 * 12) / 10,
          lines: [
            ['MODULE', 'CORE', count, null, 1000, count * 1000 * 12, null],
            ['DISCOUNT', null, null, null, 0, -(count * 1000 * 12) / 10, null],
          ],
        }),
      ]);
      const yearId = seen.invoices[2]!.id;
      expect(seen.months, why).toEqual([
        ...oldMonths,
        zeroMonth,
        ...Array.from({ length: 12 }, (_, k) => ({
          month: addMonths(next, k),
          invoice: yearId,
          free: null,
          year: count,
          decided: false,
          average: null,
          by: null,
        })),
      ]);
    }
  }, 300_000);

  // The review of #219, round 2, nit (M4): a ৳0 month taking a voided year's month clears its
  // decision, as a year billed again does. Since the review of #221, round 2 (SF1), a voided year
  // billed again keeps its first count (30 here), so every student gone no longer makes it ৳0;
  // a price at ৳0 still does, and its ৳0 month takes the voided year's first month.
  it('a voided year billed again keeps its first count: every student gone, it bills its 30 again; a ৳0 price makes it a ৳0 month that takes the voided year’s first month, decided anew, its top-up at that ৳0 price none', async () => {
    const t = await school();
    const order = (path: 'students' | 'price') =>
      rolledBack(async (tx) => {
        const today = await todayOf(tx);
        const thisMonth = monthStart(today);
        const y0 = addMonths(thisMonth, -2);
        await listIn(tx, { CORE: 1000 });
        // A year at the 30 active (none recorded before it), its ended months at 30: decided, none
        // due, by the next month's run. Their days are recorded before the year's run, which
        // sees them over (the clock cannot move; since the review of #221, round 2, SF1, a year
        // billed with months over bills no more than their lowest own average).
        await subscriberIn(tx, t, { start: y0, students: 30, before: () => 0 });
        await daysIn(
          tx,
          t,
          range(y0, plus(thisMonth, -1), () => 30),
        );
        await runFor(tx, y0);
        await runFor(tx, addMonths(y0, 1));
        const decided = await monthsIn(tx, t);
        const [year] = await invoicesIn(tx, t);
        // The year voided; every student gone, or the price set at ৳0; the button bills its first
        // month again.
        await voidIn(tx, year!.id);
        if (path === 'students') await statusOf(tx, t, 'INACTIVE', 1, 30);
        else {
          await planIn(tx, t.id, { prices: { CORE: 0 }, billingStartsOn: y0 });
        }
        const button = await buttonIn(tx, y0);
        const afterButton = await monthsIn(tx, t);
        // 30 back, the price back; this month's button twice and the sweep.
        if (path === 'students') await statusOf(tx, t, 'ACTIVE', 1, 30);
        else await planIn(tx, t.id, { prices: { CORE: 1000 }, billingStartsOn: y0 });
        await buttonIn(tx, thisMonth);
        await buttonIn(tx, thisMonth);
        await sweepIn(tx);
        return {
          y0,
          thisMonth,
          year: year!,
          decided,
          button,
          afterButton,
          invoices: await invoicesIn(tx, t),
          rules: await rulesIn(tx, t),
          months: await monthsIn(tx, t),
        };
      });
    const students = await order('students');
    const price = await order('price');
    for (const seen of [students, price]) {
      const y1 = addMonths(seen.y0, 1);
      expect(
        seen.decided.slice(0, 2).map((m) => [m.month, m.invoice, m.decided, m.average, m.by]),
      ).toEqual([
        [seen.y0, seen.year.id, true, 30, null],
        [y1, seen.year.id, true, 30, null],
      ]);
    }
    // Every student gone: billed again at its first count, 30, and its rule; its ended months
    // decided anew against it, none due (30 each); this month's button and the sweep add nothing.
    const { y0 } = students;
    expect(students.button.created).toBeGreaterThanOrEqual(1);
    expect(students.invoices).toEqual([
      expect.objectContaining({
        start: y0,
        cycle: 'YEARLY',
        topUp: false,
        total: 360_000 - 36_000,
        lines: [
          ['MODULE', 'CORE', 30, null, 1000, 360_000, null],
          ['DISCOUNT', null, null, null, 0, -36_000, null],
        ],
      }),
    ]);
    expect(students.rules).toEqual([[y0, false, 'INVOICE_DAY']]);
    const again = students.invoices[0]!.id;
    expect(students.months.map((m) => [m.month, m.invoice, m.year, m.decided, m.average])).toEqual(
      Array.from({ length: 12 }, (_, k) => [addMonths(y0, k), again, 30, k < 2, k < 2 ? 30 : null]),
    );
    // A ৳0 price: a ৳0 year, its first month taken from the voided year (at its first count, 30),
    // its mark cleared to be decided anew; then decided at ৳0 (its price), no line.
    expect(price.button.skipped.free).toBeGreaterThanOrEqual(1);
    expect(price.afterButton.slice(0, 2)).toEqual([
      {
        month: price.y0,
        invoice: null,
        free: 'SETTING_FREE',
        year: 30,
        decided: false,
        average: null,
        by: null,
      },
      {
        month: addMonths(price.y0, 1),
        invoice: price.year.id,
        free: null,
        year: 30,
        decided: true,
        average: 30,
        by: null,
      },
    ]);
    const yearId = price.invoices[0]!.id;
    expect(price.invoices).toEqual([
      expect.objectContaining({
        start: price.thisMonth,
        cycle: 'YEARLY',
        topUp: false,
        total: 360_000 - 36_000,
        lines: [
          ['MODULE', 'CORE', 30, null, 1000, 360_000, null],
          ['DISCOUNT', null, null, null, 0, -36_000, null],
        ],
      }),
    ]);
    expect(price.months.map((m) => [m.month, m.invoice, m.free, m.year, m.average, m.by])).toEqual([
      [price.y0, null, 'SETTING_FREE', 30, 30, null],
      [addMonths(price.y0, 1), price.year.id, null, 30, 30, null],
      ...Array.from({ length: 12 }, (_, k) => [
        addMonths(price.thisMonth, k),
        yearId,
        null,
        30,
        null,
        null,
      ]),
    ]);
  }, 240_000);

  // ─────────────────────────── Which invoice carries it (SS-5a3.3) ───────────────────────────

  it('the year’s last month goes on the next year’s invoice, after its discount; or on the monthly invoice when the plan turned monthly', async () => {
    const yearly = await school();
    const monthly = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const y0 = addMonths(thisMonth, -12);
      const last = addMonths(thisMonth, -1);
      await listIn(tx, { CORE: 1000 });
      for (const t of [yearly, monthly]) {
        await subscriberIn(tx, t, { start: y0, students: 40 });
      }
      await runFor(tx, y0);
      for (const t of [yearly, monthly]) {
        // 40 every month of the year but its last, 50 in that one, and 50 active now.
        await daysIn(
          tx,
          t,
          range(y0, plus(last, -1), () => 40),
        );
        await daysIn(
          tx,
          t,
          range(last, monthEnd(last), () => 50),
        );
        await studentsIn(tx, t, 10, 'M');
      }
      await changeAt(tx, monthly.id, at(plus(thisMonth, -1)), () =>
        planIn(tx, monthly.id, { prices: { CORE: 1000 }, billingStartsOn: y0, cycle: 'MONTHLY' }),
      );
      await runFor(tx, thisMonth);
      return {
        thisMonth,
        last,
        y0,
        yearly: { invoices: await invoicesIn(tx, yearly), months: await monthsIn(tx, yearly) },
        monthly: await invoicesIn(tx, monthly),
      };
    });
    const unit = yearMonth(1000, 50, 10) - yearMonth(1000, 40, 10);
    expect(unit).toBe(9000);
    // The next year: 50 × ৳10 × 12, 10% off its own lines, and the last month's top-up.
    expect(seen.yearly.invoices.map((i) => [i.start, i.cycle, i.topUp])).toEqual([
      [seen.y0, 'YEARLY', false],
      [seen.thisMonth, 'YEARLY', false],
    ]);
    expect(seen.yearly.invoices[1]).toMatchObject({
      total: 600_000 - 60_000 + unit,
      lines: [
        ['MODULE', 'CORE', 50, null, 1000, 600_000, null],
        ['DISCOUNT', null, null, null, 0, -60_000, null],
        topUp(seen.last, 50, 40, unit),
      ],
    });
    // The year's months decided once, the last on that invoice; the new year's twelve wait.
    const nextYear = seen.yearly.invoices[1]!.id;
    expect(seen.yearly.months).toHaveLength(24);
    expect(seen.yearly.months.slice(0, 12).map((m) => [m.decided, m.average, m.by])).toEqual([
      ...Array.from({ length: 11 }, () => [true, 40, null]),
      [true, 50, nextYear],
    ]);
    expect(seen.yearly.months.slice(12).every((m) => !m.decided && m.invoice === nextYear)).toBe(
      true,
    );
    // Turned monthly: this month's invoice carries it.
    expect(seen.monthly.map((i) => [i.start, i.cycle, i.topUp])).toEqual([
      [seen.y0, 'YEARLY', false],
      [seen.thisMonth, 'MONTHLY', false],
    ]);
    expect(seen.monthly[1]).toMatchObject({
      total: 50_000 + unit,
      lines: [['MODULE', 'CORE', 50, null, 1000, 50_000, null], topUp(seen.last, 50, 40, unit)],
    });
  }, 120_000);

  // The review of #219, round 1, M3: each month's mark (decided_at) is what keeps a second path
  // from billing it again when that path issues an invoice of another period (a top-up invoice
  // again would meet the live unique on its first day instead).
  it('no month is topped up twice when the second path issues another invoice: the plan turned monthly with every month pending, this month’s run, then next month’s run and the button', async () => {
    const t = await school();
    const order = (paths: ('run' | 'button' | 'runNext' | 'buttonNext')[]) =>
      rolledBack(async (tx) => {
        const today = await todayOf(tx);
        const thisMonth = monthStart(today);
        const y0 = addMonths(thisMonth, -12);
        const next = addMonths(thisMonth, 1);
        await listIn(tx, { CORE: 1000 });
        await subscriberIn(tx, t, { start: y0, students: 40 });
        await runFor(tx, y0);
        // 50 every day of the year: each of its twelve months pending a top-up.
        await daysIn(
          tx,
          t,
          range(y0, plus(thisMonth, -1), () => 50),
        );
        await changeAt(tx, t.id, at(plus(thisMonth, -1)), () =>
          planIn(tx, t.id, { prices: { CORE: 1000 }, billingStartsOn: y0, cycle: 'MONTHLY' }),
        );
        for (const path of paths) {
          if (path === 'run') await runFor(tx, thisMonth);
          else if (path === 'button') await buttonIn(tx, thisMonth);
          else if (path === 'runNext') await runFor(tx, next);
          else await buttonIn(tx, next);
        }
        await sweepIn(tx);
        return { y0, thisMonth, next, invoices: await invoicesIn(tx, t) };
      });
    const unit = yearMonth(1000, 50, 10) - yearMonth(1000, 40, 10);
    for (const paths of [
      ['run', 'runNext', 'buttonNext', 'run'],
      ['button', 'buttonNext', 'runNext', 'button'],
    ] as ('run' | 'button' | 'runNext' | 'buttonNext')[][]) {
      const seen = await order(paths);
      expect(
        seen.invoices.map((i) => [i.start, i.cycle, i.topUp]),
        paths.join(),
      ).toEqual([
        [seen.y0, 'YEARLY', false],
        [seen.thisMonth, 'MONTHLY', false],
        [seen.next, 'MONTHLY', false],
      ]);
      // Every month of the year once, all on this month's invoice; none on next month's.
      const tops = seen.invoices.flatMap((i) => i.lines.filter((l) => l[0] === 'YEAR_TOP_UP'));
      expect(tops, paths.join()).toEqual(
        Array.from({ length: 12 }, (_, k) => topUp(addMonths(seen.y0, k), 50, 40, unit)),
      );
      expect(seen.invoices[1]!.lines.filter((l) => l[0] === 'YEAR_TOP_UP')).toHaveLength(12);
      expect(seen.invoices[2]!.lines.map((l) => l[0])).toEqual(['MODULE']);
    }
  }, 300_000);

  // A missed 06:00 run (SS-5a3.3): the sweep comes first, and finds the year's last month ended
  // with the year's own invoice covering nothing new: its top-up goes on an invoice of its own,
  // not on the next year's. The money is the same.
  it('the year’s last month, the sweep first: its own top-up invoice; then the year-end run bills the next year without it, and the run again adds nothing: its line once', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const y0 = addMonths(thisMonth, -12);
      const last = addMonths(thisMonth, -1);
      await listIn(tx, { CORE: 1000 });
      await subscriberIn(tx, t, { start: y0, students: 40 });
      await runFor(tx, y0);
      await daysIn(
        tx,
        t,
        range(y0, plus(last, -1), () => 40),
      );
      await daysIn(
        tx,
        t,
        range(last, monthEnd(last), () => 50),
      );
      await studentsIn(tx, t, 10, 'M');
      const sweep = await sweepIn(tx);
      const afterSweep = await invoicesIn(tx, t);
      await runFor(tx, thisMonth);
      await runFor(tx, thisMonth);
      await sweepIn(tx);
      await buttonIn(tx, thisMonth);
      return { y0, last, thisMonth, sweep, afterSweep, invoices: await invoicesIn(tx, t) };
    });
    const unit = yearMonth(1000, 50, 10) - yearMonth(1000, 40, 10);
    expect(seen.sweep.created).toBeGreaterThanOrEqual(1);
    expect(seen.afterSweep.map((i) => [i.start, i.cycle, i.topUp])).toEqual([
      [seen.y0, 'YEARLY', false],
      [seen.last, 'MONTHLY', true],
    ]);
    expect(seen.invoices.map((i) => [i.start, i.end, i.cycle, i.topUp])).toEqual([
      [seen.y0, plus(seen.thisMonth, -1), 'YEARLY', false],
      [seen.last, plus(seen.thisMonth, -1), 'MONTHLY', true],
      [seen.thisMonth, plus(addMonths(seen.thisMonth, 12), -1), 'YEARLY', false],
    ]);
    expect(seen.invoices[1]!.lines).toEqual([topUp(seen.last, 50, 40, unit)]);
    expect(seen.invoices[2]!.lines).toEqual([
      ['MODULE', 'CORE', 50, null, 1000, 600_000, null],
      ['DISCOUNT', null, null, null, 0, -60_000, null],
    ]);
  }, 120_000);

  // ─────────────────────────── Voids (SS-5a3.5) ───────────────────────────

  it('a voided year gets no top-ups while void: the system holds it, the sweep finds none, the button bills a new year without them; a year billed again gets them', async () => {
    const t = await school();
    /** A year from two months back at 10, its ended months at 20, voided; then `after`. */
    const voidedYear = (after: (tx: TenantTx, y0: string, thisMonth: string) => Promise<void>) =>
      rolledBack(async (tx) => {
        const today = await todayOf(tx);
        const thisMonth = monthStart(today);
        const y0 = addMonths(thisMonth, -2);
        await listIn(tx, { CORE: 1000 });
        await subscriberIn(tx, t, { start: y0, students: 10 });
        await runFor(tx, y0);
        await daysIn(
          tx,
          t,
          range(y0, plus(thisMonth, -1), () => 20),
        );
        await voidIn(tx, (await invoicesIn(tx, t))[0]!.id);
        await runFor(tx, thisMonth);
        await sweepIn(tx);
        const held = await invoicesIn(tx, t);
        await after(tx, y0, thisMonth);
        return {
          y0,
          thisMonth,
          held,
          invoices: await invoicesIn(tx, t),
          months: await monthsIn(tx, t),
        };
      });
    // The button bills this month on: a new year (at the 20 active now: 10 more since; before
    // 5a-4, last month's average), without the voided year's months; the button again and the
    // sweep find none.
    const renewed = await voidedYear(async (tx, _y0, thisMonth) => {
      await studentsIn(tx, t, 10, 'R');
      await buttonIn(tx, thisMonth);
      await buttonIn(tx, thisMonth);
      await sweepIn(tx);
    });
    // The button bills the voided year again (at 10), then this month's button tops it up.
    const rebilled = await voidedYear(async (tx, y0, thisMonth) => {
      await buttonIn(tx, y0);
      await buttonIn(tx, thisMonth);
    });
    expect(renewed.held).toEqual([]);
    expect(rebilled.held).toEqual([]);
    expect(renewed.invoices.map((i) => [i.start, i.cycle, i.topUp])).toEqual([
      [renewed.thisMonth, 'YEARLY', false],
    ]);
    expect(renewed.invoices[0]!.lines.map((l) => [l[0], l[2]])).toEqual([
      ['MODULE', 20],
      ['DISCOUNT', null],
    ]);
    // The voided year's ended months stay with it, undecided; the rest moved to the new year.
    const newYear = renewed.invoices[0]!.id;
    expect(renewed.months).toHaveLength(14);
    expect(
      renewed.months.slice(0, 2).map((m) => [m.month, m.decided, m.invoice === newYear]),
    ).toEqual([
      [renewed.y0, false, false],
      [addMonths(renewed.y0, 1), false, false],
    ]);
    expect(renewed.months.slice(2).every((m) => m.invoice === newYear && m.year === 20)).toBe(true);
    // Billed again: its year (10 students), then its two ended months topped up once.
    const unit = yearMonth(1000, 20, 10) - yearMonth(1000, 10, 10);
    expect(rebilled.invoices.map((i) => [i.start, i.cycle, i.topUp])).toEqual([
      [rebilled.y0, 'YEARLY', false],
      [rebilled.y0, 'MONTHLY', true],
    ]);
    expect(rebilled.invoices[1]!.lines).toEqual([
      topUp(rebilled.y0, 20, 10, unit),
      topUp(addMonths(rebilled.y0, 1), 20, 10, unit),
    ]);
    expect(rebilled.months).toHaveLength(12);
    expect(rebilled.months.every((m) => m.invoice === rebilled.invoices[0]!.id)).toBe(true);
  }, 240_000);

  // The review of #219, round 1, M1: a year is never billed over a month whose top-up line is on a
  // live invoice (`toppedUp`): the admin voids that invoice first. Billed again, its months are
  // decided anew against it.
  it('a year voided after its months were topped up is not billed again while their top-up invoice is live (toppedUp); that voided too, the button bills it at its first count, its months decided anew and topped up again, once; none billed twice', async () => {
    const dodge = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const y0 = addMonths(thisMonth, -3);
      await listIn(tx, { CORE: 1000 });
      // The dodge: the year at 10, its three ended months topped up to 500 (as the first test).
      await subscriberIn(tx, dodge, { start: y0, students: 500, before: () => 10 });
      await statusOf(tx, dodge, 'INACTIVE', 11, 500);
      await runFor(tx, y0);
      await statusOf(tx, dodge, 'ACTIVE', 11, 500);
      await daysIn(
        tx,
        dodge,
        range(y0, plus(thisMonth, -1), () => 500),
      );
      await runFor(tx, thisMonth);
      const [year, topUps] = await invoicesIn(tx, dodge);
      // The admin voids the year and bills its first month again: refused, by every path.
      await voidIn(tx, year!.id);
      const button = await buttonIn(tx, y0);
      const run = await runFor(tx, y0);
      await sweepIn(tx);
      const whileLive = await invoicesIn(tx, dodge);
      // The top-up invoice voided too: the button bills the year again, at its first count (10;
      // since the review of #221, round 2, SF1: before, the 500 active now), and the next
      // invoice tops its ended months up again.
      await voidIn(tx, topUps!.id);
      const billed = await buttonIn(tx, y0);
      await buttonIn(tx, thisMonth);
      await runFor(tx, thisMonth);
      await sweepIn(tx);
      return {
        y0,
        topUps: topUps!,
        button,
        run,
        billed,
        whileLive,
        invoices: await invoicesIn(tx, dodge),
        months: await monthsIn(tx, dodge),
      };
    });
    const { y0 } = seen;
    expect(seen.topUps.topUp).toBe(true);
    expect(seen.button.skipped.toppedUp).toBeGreaterThanOrEqual(1);
    expect(seen.run.skipped.toppedUp).toBeGreaterThanOrEqual(1);
    expect(seen.whileLive.map((i) => i.id)).toEqual([seen.topUps.id]);
    expect(seen.billed.created).toBeGreaterThanOrEqual(1);
    // The year at its first 10, then one top-up invoice for its three ended months (500 − 10
    // each): what the voided pair billed, once. The voided top-up lines are not billed again.
    const unit = yearMonth(1000, 500, 10) - yearMonth(1000, 10, 10);
    expect(seen.invoices).toEqual([
      expect.objectContaining({
        start: y0,
        cycle: 'YEARLY',
        topUp: false,
        total: 120_000 - 12_000,
        lines: [
          ['MODULE', 'CORE', 10, null, 1000, 120_000, null],
          ['DISCOUNT', null, null, null, 0, -12_000, null],
        ],
      }),
      expect.objectContaining({
        start: y0,
        cycle: 'MONTHLY',
        topUp: true,
        total: 3 * unit,
        lines: [0, 1, 2].map((k) => topUp(addMonths(y0, k), 500, 10, unit)),
      }),
    ]);
    const [yearId, topUpId] = seen.invoices.map((i) => i.id);
    // Decided anew against the year's 10: each ended month topped up to its 500, once.
    expect(seen.months).toEqual(
      Array.from({ length: 12 }, (_, k) => ({
        month: addMonths(y0, k),
        invoice: yearId,
        free: null,
        year: 10,
        decided: k < 3,
        average: k < 3 ? 500 : null,
        by: k < 3 ? topUpId : null,
      })),
    );
  }, 120_000);

  // The review of #219, round 2, S-1: `toppedUp` holds a month too, not a year only.
  it('a month topped up on a live invoice is not billed again by a month either: the year voided, the plan turned monthly, the button for a topped-up month is refused (toppedUp) and bills nothing', async () => {
    const dodge = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const y0 = addMonths(thisMonth, -3);
      await listIn(tx, { CORE: 1000 });
      // The dodge: the year at 10, its three ended months topped up to 500 (as the first test).
      await subscriberIn(tx, dodge, { start: y0, students: 500, before: () => 10 });
      await statusOf(tx, dodge, 'INACTIVE', 11, 500);
      await runFor(tx, y0);
      await statusOf(tx, dodge, 'ACTIVE', 11, 500);
      await daysIn(
        tx,
        dodge,
        range(y0, plus(thisMonth, -1), () => 500),
      );
      await runFor(tx, thisMonth);
      const [year, topUps] = await invoicesIn(tx, dodge);
      // The year voided, the plan turned monthly; then the button for the second topped-up month.
      await voidIn(tx, year!.id);
      await changeAt(tx, dodge.id, at(plus(thisMonth, -2)), () =>
        planIn(tx, dodge.id, { prices: { CORE: 1000 }, billingStartsOn: y0, cycle: 'MONTHLY' }),
      );
      const month = addMonths(y0, 1);
      const button = await buttonIn(tx, month);
      const run = await runFor(tx, month);
      return { topUps: topUps!, button, run, invoices: await invoicesIn(tx, dodge) };
    });
    expect(seen.topUps.topUp).toBe(true);
    expect(seen.topUps.lines).toHaveLength(3);
    expect(seen.button.skipped.toppedUp).toBeGreaterThanOrEqual(1);
    expect(seen.run.skipped.toppedUp).toBeGreaterThanOrEqual(1);
    // Nothing billed for the month: its top-up invoice alone is live.
    expect(seen.invoices.map((i) => i.id)).toEqual([seen.topUps.id]);
  }, 120_000);

  // The review of #219, round 2, S-2: a top-up on an invoice with a payment cannot be voided, so
  // its months are never billed again (default, owner to confirm); the admin bills from the month
  // after them, and those months stay at the year's old count plus their top-ups.
  it('a top-up on a paid invoice blocks its months for good: its void refused, the button for the year’s first month is refused (toppedUp); the month after the topped-up ones is billed, a year from it', async () => {
    const dodge = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const y0 = addMonths(thisMonth, -3);
      await listIn(tx, { CORE: 1000 });
      await subscriberIn(tx, dodge, { start: y0, students: 500, before: () => 10 });
      await statusOf(tx, dodge, 'INACTIVE', 11, 500);
      await runFor(tx, y0);
      await statusOf(tx, dodge, 'ACTIVE', 11, 500);
      await daysIn(
        tx,
        dodge,
        range(y0, plus(thisMonth, -1), () => 500),
      );
      await runFor(tx, thisMonth);
      const [year, topUps] = await invoicesIn(tx, dodge);
      await payIn(tx, topUps!.id, topUps!.total);
      await voidIn(tx, year!.id);
      const refused = await attempt(tx, () => voidIn(tx, topUps!.id));
      const button = await buttonIn(tx, y0);
      const billed = await buttonIn(tx, thisMonth);
      return {
        y0,
        thisMonth,
        year: year!,
        topUps: topUps!,
        refused,
        button,
        billed,
        invoices: await invoicesIn(tx, dodge),
        months: await monthsIn(tx, dodge),
      };
    });
    const { y0, thisMonth } = seen;
    expect(seen.refused).toContain('PLATFORM_INVOICE_CLOSED');
    expect(seen.button.skipped.toppedUp).toBeGreaterThanOrEqual(1);
    expect(seen.billed.created).toBeGreaterThanOrEqual(1);
    // The paid top-ups, and a year from the month after them at the 500 active now.
    expect(seen.invoices).toEqual([
      expect.objectContaining({ id: seen.topUps.id, start: y0, topUp: true }),
      expect.objectContaining({
        start: thisMonth,
        cycle: 'YEARLY',
        topUp: false,
        total: 6_000_000 - 600_000,
        lines: [
          ['MODULE', 'CORE', 500, null, 1000, 6_000_000, null],
          ['DISCOUNT', null, null, null, 0, -600_000, null],
        ],
      }),
    ]);
    const yearId = seen.invoices[1]!.id;
    // The topped-up months stay with the voided year at its 10, decided, their lines paid.
    expect(seen.months).toEqual([
      ...Array.from({ length: 3 }, (_, k) => ({
        month: addMonths(y0, k),
        invoice: seen.year.id,
        free: null,
        year: 10,
        decided: true,
        average: 500,
        by: seen.topUps.id,
      })),
      ...Array.from({ length: 12 }, (_, k) => ({
        month: addMonths(thisMonth, k),
        invoice: yearId,
        free: null,
        year: 500,
        decided: false,
        average: null,
        by: null,
      })),
    ]);
  }, 120_000);

  it('a year billed again after a void keeps its first count, as a voided month does, and is decided anew against it: 15 active now, it bills its 30 again; its months at 25 get no line (the review of #221, round 2, SF1)', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const y0 = addMonths(thisMonth, -2);
      await listIn(tx, { CORE: 1000 });
      // The year at the 30 active then (the month before at 30 too: the run sees its months over,
      // the clock cannot move, and none recorded yet counts the latest day's 30); 25 every day
      // since.
      await subscriberIn(tx, t, { start: y0, students: 30, before: () => 30 });
      await runFor(tx, y0);
      await daysIn(
        tx,
        t,
        range(y0, plus(thisMonth, -1), () => 25),
      );
      await runFor(tx, thisMonth);
      const before = await monthsIn(tx, t);
      // 15 active now; the year voided and billed again by the button: at its first 30 (before
      // the review of #221, round 2, SF1: at 15, its ended months then topped up to 25).
      await statusOf(tx, t, 'INACTIVE', 16, 30);
      await voidIn(tx, (await invoicesIn(tx, t))[0]!.id);
      await buttonIn(tx, y0);
      await buttonIn(tx, thisMonth);
      await runFor(tx, thisMonth);
      await sweepIn(tx);
      await buttonIn(tx, thisMonth);
      return {
        y0,
        thisMonth,
        before,
        invoices: await invoicesIn(tx, t),
        rules: await rulesIn(tx, t),
        months: await monthsIn(tx, t),
      };
    });
    const { y0 } = seen;
    // At 30: 25 is below it, no line.
    expect(seen.before.filter((m) => m.decided).map((m) => [m.month, m.average, m.by])).toEqual([
      [y0, 25, null],
      [addMonths(y0, 1), 25, null],
    ]);
    expect(seen.invoices.map((i) => [i.start, i.cycle, i.topUp, i.total])).toEqual([
      [y0, 'YEARLY', false, 360_000 - 36_000],
    ]);
    expect(seen.rules).toEqual([[y0, false, 'INVOICE_DAY']]);
    const [yearId] = seen.invoices.map((i) => i.id);
    // Decided anew against its 30: 25 is below it, no line.
    expect(seen.months.map((m) => [m.invoice, m.year, m.decided, m.average, m.by])).toEqual(
      Array.from({ length: 12 }, (_, k) => [yearId, 30, k < 2, k < 2 ? 25 : null, null]),
    );
  }, 120_000);

  // Should-fix 1 of the same review: a void waives a top-up line, as it waives a catch-up line
  // (SS-5a.7, 5a's "once"): the month stays decided. Only a year billed again decides it anew.
  it('a voided top-up line is not billed again: a voided top-up invoice, by the button, the run or the sweep; the next year’s invoice voided and billed again by the button, without it', async () => {
    const one = await school();
    const two = await school();
    const topUpVoided = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const y0 = addMonths(thisMonth, -2);
      await listIn(tx, { CORE: 1000 });
      await subscriberIn(tx, one, { start: y0, students: 10 });
      await runFor(tx, y0);
      await daysIn(
        tx,
        one,
        range(y0, plus(thisMonth, -1), () => 20),
      );
      await runFor(tx, thisMonth);
      const [, first] = await invoicesIn(tx, one);
      await voidIn(tx, first!.id);
      await buttonIn(tx, thisMonth);
      await runFor(tx, thisMonth);
      await sweepIn(tx);
      await buttonIn(tx, y0);
      return {
        y0,
        first: first!,
        invoices: await invoicesIn(tx, one),
        months: await monthsIn(tx, one),
      };
    });
    expect(topUpVoided.first.topUp).toBe(true);
    expect(topUpVoided.invoices.map((i) => [i.cycle, i.topUp])).toEqual([['YEARLY', false]]);
    expect(
      topUpVoided.months.filter((m) => m.decided).map((m) => [m.month, m.average, m.by]),
    ).toEqual([
      [topUpVoided.y0, 20, topUpVoided.first.id],
      [addMonths(topUpVoided.y0, 1), 20, topUpVoided.first.id],
    ]);
    const nextVoided = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const y0 = addMonths(thisMonth, -12);
      const last = addMonths(thisMonth, -1);
      await listIn(tx, { CORE: 1000 });
      await subscriberIn(tx, two, { start: y0, students: 40 });
      await runFor(tx, y0);
      await daysIn(
        tx,
        two,
        range(y0, plus(last, -1), () => 40),
      );
      await daysIn(
        tx,
        two,
        range(last, monthEnd(last), () => 50),
      );
      await studentsIn(tx, two, 10, 'M');
      await runFor(tx, thisMonth);
      const [, next] = await invoicesIn(tx, two);
      await voidIn(tx, next!.id);
      await buttonIn(tx, thisMonth);
      await runFor(tx, thisMonth);
      await sweepIn(tx);
      return {
        thisMonth,
        last,
        next: next!,
        invoices: await invoicesIn(tx, two),
        months: await monthsIn(tx, two),
      };
    });
    // The voided next year carried the last month's line; billed again, it does not.
    expect(nextVoided.next.lines.map((l) => l[0])).toEqual(['MODULE', 'DISCOUNT', 'YEAR_TOP_UP']);
    expect(nextVoided.invoices.map((i) => [i.start, i.cycle, i.topUp])).toEqual([
      [addMonths(nextVoided.thisMonth, -12), 'YEARLY', false],
      [nextVoided.thisMonth, 'YEARLY', false],
    ]);
    expect(nextVoided.invoices[1]!.id).not.toBe(nextVoided.next.id);
    expect(nextVoided.invoices[1]!.lines.map((l) => l[0])).toEqual(['MODULE', 'DISCOUNT']);
    expect(nextVoided.months.find((m) => m.month === nextVoided.last)).toMatchObject({
      decided: true,
      average: 50,
      by: nextVoided.next.id,
    });
    expect(nextVoided.months.slice(12).every((m) => m.invoice === nextVoided.invoices[1]!.id)).toBe(
      true,
    );
  }, 240_000);

  // ─────────────────────────── The nits of the same review ───────────────────────────

  it('a month its year’s setting cannot price (a count beyond every band) waits undecided, with no line; priced again, it is topped up once', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const y0 = addMonths(thisMonth, -2);
      await listIn(tx, { CORE: 1000 });
      await subscriberIn(tx, t, { start: y0, students: 10 });
      await runFor(tx, y0);
      await daysIn(
        tx,
        t,
        range(y0, plus(thisMonth, -1), () => 20),
      );
      // Not possible through the functions: the owner role gives the first month's stored setting
      // a package whose only band ends at 15 (no band for its average of 20).
      await asOwnerRole(tx, t.id);
      const bounded = {
        pricing: 'PACKAGE',
        package: {
          id: null,
          nameBn: 'প্যাকেজ',
          nameEn: 'Package',
          modules: [],
          bands: [{ up_to_students: 15, price_paisa: 50_000 }],
        },
        modules: {},
      };
      await tx.$executeRaw`
        UPDATE tenant_billing_year_months SET setting = ${JSON.stringify(bounded)}::jsonb
        WHERE tenant_id = ${t.id}::uuid AND month_start = ${y0}::date`;
      await runFor(tx, thisMonth);
      await runFor(tx, thisMonth);
      const middle = { invoices: await invoicesIn(tx, t), months: await monthsIn(tx, t) };
      // Its own setting again (the next month's): priced, then topped up.
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`
        UPDATE tenant_billing_year_months y SET setting = n.setting
        FROM tenant_billing_year_months n
        WHERE y.tenant_id = ${t.id}::uuid AND y.month_start = ${y0}::date
          AND n.tenant_id = y.tenant_id AND n.month_start = ${addMonths(y0, 1)}::date`;
      await runFor(tx, thisMonth);
      await buttonIn(tx, thisMonth);
      return { y0, middle, invoices: await invoicesIn(tx, t), months: await monthsIn(tx, t) };
    });
    const { y0 } = seen;
    const unit = yearMonth(1000, 20, 10) - yearMonth(1000, 10, 10);
    const y1 = addMonths(y0, 1);
    expect(seen.middle.invoices.map((i) => [i.start, i.topUp, i.lines])).toEqual([
      [y0, false, expect.any(Array)],
      [y1, true, [topUp(y1, 20, 10, unit)]],
    ]);
    expect(seen.middle.months.slice(0, 2).map((m) => [m.decided, m.average])).toEqual([
      [false, null],
      [true, 20],
    ]);
    expect(seen.invoices.map((i) => [i.start, i.topUp, i.lines])).toEqual([
      [y0, false, expect.any(Array)],
      [y0, true, [topUp(y0, 20, 10, unit)]],
      [y1, true, [topUp(y1, 20, 10, unit)]],
    ]);
    expect(seen.months.slice(0, 2).map((m) => [m.decided, m.average, m.by])).toEqual([
      [true, 20, seen.invoices[1]!.id],
      [true, 20, seen.invoices[2]!.id],
    ]);
  }, 120_000);

  it('the top-up invoice’s helper checks its actor and issue date, as generate_invoices does', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await asSystem(tx);
      const call = (
        issued: string | null,
        ip: string | null,
        admin: string | null,
        actor: string,
        cause: string | null,
      ) =>
        attempt(
          tx,
          () => tx.$queryRaw`
          SELECT billing_top_up_invoice(${t.id}::uuid, ${issued}::date, ${ip}, ${admin}::uuid,
                                        ${actor}::platform_actor, ${cause})`,
        );
      return [
        await call(null, null, null, 'SYSTEM', null),
        await call(null, '127.0.0.1', null, 'SYSTEM', 'MONTHLY_INVOICES'),
        await call(null, null, session.adminId, 'SYSTEM', 'MONTHLY_INVOICES'),
        await call(null, null, null, 'ADMIN', null),
        await call(null, '127.0.0.1', session.adminId, 'ADMIN', 'MONTHLY_INVOICES'),
        await call(plus(today, 1), null, null, 'SYSTEM', 'MONTHLY_INVOICES'),
        await call(plus(today, -401), '127.0.0.1', session.adminId, 'ADMIN', null),
        await call(null, null, null, 'SYSTEM', 'MONTHLY_INVOICES'),
        await call(today, '127.0.0.1', session.adminId, 'ADMIN', null),
      ];
    });
    expect(seen.map((m) => m?.match(/PLATFORM_[A-Z_]+/)?.[0] ?? m)).toEqual([
      'PLATFORM_BAD_ACTOR',
      'PLATFORM_BAD_ACTOR',
      'PLATFORM_BAD_ACTOR',
      'PLATFORM_BAD_ACTOR',
      'PLATFORM_BAD_ACTOR',
      'PLATFORM_BAD_DATE',
      'PLATFORM_BAD_DATE',
      null,
      null,
    ]);
  }, 60_000);

  // ─────────────────────────── Unchanged (SS-5a3.8) ───────────────────────────

  it('unchanged: a platform-made yearly plan (no months, no top-up); a monthly plan (its true-up, SS-5a2.9); a yearly plan from after the 1st (its part month’s true-up on the year’s invoice)', async () => {
    const made = await school();
    const monthly = await school();
    const later = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const last = addMonths(thisMonth, -1);
      const y0 = addMonths(thisMonth, -2);
      const start = plus(last, 14);
      await listIn(tx, { CORE: 1000 });
      // made: platform-made, a yearly plan from y0, billed by the button; 10 more students since.
      await studentsIn(tx, made, 10);
      await planIn(tx, made.id, { prices: { CORE: 1000 }, billingStartsOn: y0 });
      await buttonIn(tx, y0);
      await studentsIn(tx, made, 10, 'M');
      // monthly: billed last month at 10, 20 every day of it; 10 active at this month's run.
      await subscriberIn(tx, monthly, { start: last, students: 10, cycle: 'MONTHLY' });
      await runFor(tx, last);
      await daysIn(
        tx,
        monthly,
        range(last, monthEnd(last), () => 20),
      );
      // later: yearly from the 15th of last month: its part month by days (the sweep), at 10.
      await subscriberIn(tx, later, { start, students: 10 });
      await sweepIn(tx);
      await daysIn(
        tx,
        later,
        range(start, monthEnd(last), () => 20),
      );
      await runFor(tx, thisMonth);
      await sweepIn(tx);
      await buttonIn(tx, thisMonth);
      return {
        thisMonth,
        last,
        made: { invoices: await invoicesIn(tx, made), months: await monthsIn(tx, made) },
        monthly: { invoices: await invoicesIn(tx, monthly), months: await monthsIn(tx, monthly) },
        later: { invoices: await invoicesIn(tx, later), months: await monthsIn(tx, later) },
      };
    });
    expect(seen.made.invoices.map((i) => [i.cycle, i.topUp])).toEqual([['YEARLY', false]]);
    expect(seen.made.months).toEqual([]);
    expect(seen.monthly.months).toEqual([]);
    expect(seen.monthly.invoices.map((i) => [i.start, i.cycle, i.topUp])).toEqual([
      [seen.last, 'MONTHLY', false],
      [seen.thisMonth, 'MONTHLY', false],
    ]);
    // This month at the 10 active at its run (since 5a-4), and last month's true-up to its 20.
    expect(seen.monthly.invoices[1]!.lines.map((l) => [l[0], l[2], l[6]])).toEqual([
      ['MODULE', 10, null],
      ['CATCH_UP_STUDENTS', 20, seen.last],
    ]);
    // later: the part month (MONTHLY, by days), then the year with its true-up and no top-up; its
    // year's months from this month only.
    expect(seen.later.invoices.map((i) => [i.cycle, i.topUp])).toEqual([
      ['MONTHLY', false],
      ['YEARLY', false],
    ]);
    expect(seen.later.invoices[1]!.lines.map((l) => l[0])).toEqual([
      'MODULE',
      'DISCOUNT',
      'CATCH_UP_STUDENTS',
    ]);
    expect(seen.later.months.map((m) => m.month)).toEqual(
      Array.from({ length: 12 }, (_, k) => addMonths(seen.thisMonth, k)),
    );
    expect(seen.later.months.some((m) => m.decided)).toBe(false);
  }, 120_000);

  it('February of a leap year is its 29 days: 100 a day and 129 on the 29th is an average of 101', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      await listIn(tx, { CORE: 1000 });
      await subscriberIn(tx, t, { start: '2024-01-01', students: 100, discount: 0 });
      await runFor(tx, '2024-01-01');
      await daysIn(
        tx,
        t,
        range('2024-01-01', '2024-12-31', (d) => (d === '2024-02-29' ? 129 : 100)),
      );
      await asSystem(tx);
      const [row] = await tx.$queryRaw<
        {
          v: {
            students: number;
            yearStudents: number;
            unit: number;
            catchUpFrom: string;
            catchUpTo: string;
          }[];
        }[]
      >`SELECT billing_year_top_ups(${t.id}::uuid) AS v`;
      return row!.v.map((l) => [l.catchUpFrom, l.catchUpTo, l.students, l.yearStudents, l.unit]);
    });
    expect(seen).toHaveLength(12);
    expect(seen[1]).toEqual(['2024-02-01', '2024-02-29', 101, 100, 1000]);
    expect(seen.filter((l) => l[4] !== 0)).toEqual([seen[1]]);
  }, 120_000);
});
