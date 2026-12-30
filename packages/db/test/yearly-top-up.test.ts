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
      return {
        today,
        y0,
        thisMonth,
        yearOnly,
        run,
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

  it('an honest shrinking school pays the yearly count and nothing more: 500 to 400 on the 20th of the month before, the year bills its average, and no month is topped up or credited', async () => {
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
    const billed = Math.ceil((500 * 20 + 400 * (n - 20)) / n);
    if (n === 31) expect(billed).toBe(465); // December's: the owner's example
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

  it('a ৳0 top-up makes no invoice; a year at ৳0 is recorded and final, and topped up month by month; with no recorded day a month counts the year’s count', async () => {
    const empty = await school();
    const free = await school();
    const unrecorded = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const y0 = addMonths(thisMonth, -2);
      await listIn(tx, { CORE: 1000 });
      // empty: no students at all, so its year is ৳0 (NO_STUDENTS); 30 from its 1st.
      await subscriberIn(tx, empty, { start: y0, students: 0 });
      // free: a plan at ৳0 (SETTING_FREE); 30, then 50.
      await subscriberIn(tx, free, { start: y0, students: 30, prices: { CORE: 0 } });
      // unrecorded: 5, no day ever recorded; 50 later, still none recorded.
      await studentsIn(tx, unrecorded, 5);
      await selfServeIn(tx, unrecorded.id);
      await changeAt(tx, unrecorded.id, at(plus(y0, -1)), () =>
        planIn(tx, unrecorded.id, { prices: { CORE: 1000 }, billingStartsOn: y0 }),
      );
      // The year's run on its 1st; its months' days written after it (each ended since).
      await runFor(tx, y0);
      await studentsIn(tx, empty, 30);
      await daysIn(
        tx,
        empty,
        range(y0, plus(thisMonth, -1), () => 30),
      );
      await daysIn(
        tx,
        free,
        range(y0, plus(thisMonth, -1), () => 50),
      );
      await studentsIn(tx, unrecorded, 45, 'M');
      await runFor(tx, thisMonth);
      await runFor(tx, thisMonth);
      await runFor(tx, y0);
      return {
        y0,
        empty: { invoices: await invoicesIn(tx, empty), months: await monthsIn(tx, empty) },
        free: { invoices: await invoicesIn(tx, free), months: await monthsIn(tx, free) },
        unrecorded: {
          invoices: await invoicesIn(tx, unrecorded),
          months: await monthsIn(tx, unrecorded),
        },
      };
    });
    const { y0 } = seen;
    // The empty year: no invoice, its twelve months at 0 students for NO_STUDENTS.
    expect(seen.empty.months.map((m) => [m.month, m.invoice, m.free, m.year])).toEqual(
      Array.from({ length: 12 }, (_, k) => [addMonths(y0, k), null, 'NO_STUDENTS', 0]),
    );
    // Its ended months: 30 students at the yearly rate each, on an invoice of their own; never a
    // yearly invoice (the year is final).
    const unit = yearMonth(1000, 30, 10);
    expect(seen.empty.invoices).toEqual([
      expect.objectContaining({
        start: y0,
        cycle: 'MONTHLY',
        topUp: true,
        total: 2 * unit,
        lines: [topUp(y0, 30, 0, unit), topUp(addMonths(y0, 1), 30, 0, unit)],
      }),
    ]);
    expect(seen.empty.months.filter((m) => m.decided).map((m) => [m.month, m.average])).toEqual([
      [y0, 30],
      [addMonths(y0, 1), 30],
    ]);
    // The free plan: its year at ৳0 (SETTING_FREE), its months decided at ৳0: no invoice at all.
    expect(seen.free.invoices).toEqual([]);
    expect(seen.free.months.map((m) => m.free)).toEqual(Array(12).fill('SETTING_FREE'));
    expect(
      seen.free.months.filter((m) => m.decided).map((m) => [m.month, m.average, m.by]),
    ).toEqual([
      [y0, 50, null],
      [addMonths(y0, 1), 50, null],
    ]);
    // No day recorded: each day counts the year's 5, never the 50 active now: ৳0, no invoice.
    expect(seen.unrecorded.invoices.map((i) => [i.cycle, i.topUp])).toEqual([['YEARLY', false]]);
    expect(
      seen.unrecorded.months.filter((m) => m.decided).map((m) => [m.month, m.average, m.by]),
    ).toEqual([
      [y0, 5, null],
      [addMonths(y0, 1), 5, null],
    ]);
  }, 120_000);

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
    // The button bills this month on: a new year (at last month's 20), without the voided year's
    // months; the button again and the sweep find none.
    const renewed = await voidedYear(async (tx, _y0, thisMonth) => {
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

  it('a voided top-up invoice is billed again once, by the admin’s button only: never lost, never twice', async () => {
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
      await runFor(tx, thisMonth);
      const [, first] = await invoicesIn(tx, t);
      await voidIn(tx, first!.id);
      const topUps = async () => (await invoicesIn(tx, t)).filter((i) => i.topUp);
      const counts: number[] = [];
      await runFor(tx, thisMonth);
      counts.push((await topUps()).length);
      await sweepIn(tx);
      counts.push((await topUps()).length);
      await buttonIn(tx, thisMonth);
      counts.push((await topUps()).length);
      await buttonIn(tx, thisMonth);
      await runFor(tx, thisMonth);
      await sweepIn(tx);
      counts.push((await topUps()).length);
      return { first: first!, counts, again: await topUps(), months: await monthsIn(tx, t) };
    });
    // The system's run and the sweep leave it (a voided top-up holds nothing: SS-3.3 holds a
    // period's void only); the button bills it again, once.
    expect(seen.first.topUp).toBe(true);
    expect(seen.counts).toEqual([0, 0, 1, 1]);
    expect(seen.again).toHaveLength(1);
    expect(seen.again[0]!.id).not.toBe(seen.first.id);
    expect(seen.again[0]!.lines).toEqual(seen.first.lines);
    expect(seen.again[0]!.total).toBe(seen.first.total);
    expect(seen.months.filter((m) => m.by !== null).map((m) => m.by)).toEqual([
      seen.again[0]!.id,
      seen.again[0]!.id,
    ]);
  }, 120_000);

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
      // monthly: billed last month at 10, 20 every day of it.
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
    expect(seen.monthly.invoices[1]!.lines.map((l) => [l[0], l[2], l[6]])).toEqual([
      ['MODULE', 20, null],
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
      >`SELECT billing_year_top_ups(${t.id}::uuid, false) AS v`;
      return row!.v.map((l) => [l.catchUpFrom, l.catchUpTo, l.students, l.yearStudents, l.unit]);
    });
    expect(seen).toHaveLength(12);
    expect(seen[1]).toEqual(['2024-02-01', '2024-02-29', 101, 100, 1000]);
    expect(seen.filter((l) => l[4] !== 0)).toEqual([seen[1]]);
  }, 120_000);
});
