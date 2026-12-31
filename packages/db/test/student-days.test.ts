import { randomUUID } from 'node:crypto';
import { zeroModulePrices } from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EXIT_TABLES,
  findOrCreateUser,
  withTenant,
  type PrismaClient,
  type TenantTx,
} from '../src/index.js';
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

// Self-serve step 5a-2 (docs/plans/self-serve-saas.md → "Part 4 as built: the student count, a
// daily average (5a-2)", SS-5a2.1 to SS-5a2.8). The owner's decision of 30 Dec 2026: "bill
// PER_STUDENT on the average daily active student count over the billed period, rounded up. A
// daily system job records each institute's active count once a day (idempotent, SYSTEM actor, its
// own table with RLS as usual); a missing day uses the previous day's count. Catch-up lines use
// the same average for their days. Tests: a one-day drop before the run barely changes the bill; a
// mid-month swap of leaving and joining students is not double-charged; a missed day."
//
// As billing-subscribe.test.ts (whose ways this file shares): CI runs it beside the API's tests on
// one database that is never wiped, so every institute here is committed platform-made with no
// plan, and everything else (self-serve, the plan, the list, the days, the students, the runs, the
// job) happens inside one owner transaction that is always rolled back, behind the db tests'
// billing lock (serializeBillingRuns). The days are written as the owner role in the institute's
// signed context (the job's own writes are tested apart), or by the job's SQL for a given moment.
// Since the fourth security scan of 30 Dec 2026 a trigger on students also records today's count
// at each change (SS-5a2.10); it records the real today, so the scenarios on fixed dates change
// their students out of its sight (`unseen`), and its own tests below change them in it (`live`).
// Since the review of #217 (round 1, S1) a day is one row per observation, never updated: each
// change that raises the day adds a CHANGE row, the job one SAMPLE row, and a day's count is the
// largest of its rows.
// Since 5a-4 (SS-5a2.4; the owner, 31 Dec 2026: "The advance invoice bills today's count. The
// end-of-month upward correction stays and closes the dodge."), every in-advance invoice bills the
// students active when it is written; the month before it no longer counts. The days decide each
// ended month's own average, which the next invoice trues up to (SS-5a2.9): the tests of the
// window became tests of that defence.
// Since 5a-5 (the owner, 31 Dec 2026: "Two student changes at the same instant: yes, fix it in its
// own small PR.") a change is recorded when its transaction commits, under the institute's lock, so
// every count recorded is a level the institute had once committed. A scenario here is one
// transaction that is rolled back, standing for a run of commits: `commitPoint` fires the commit's
// recording where a commit would be (each `live` change is one), and the tests of two transactions
// at once commit for real, on institutes made inert again after.

const DENIED = /permission denied/i;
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
/** A line's amount by days, rounded half up (as the SQL's round() of a positive numeric). */
const byDaysOf = (paisa: number, days: number, monthDays: number) =>
  Math.floor((2 * paisa * days + monthDays) / (2 * monthDays));
/** The days from `from` to `to`, each with `count(day)` (null: no row for that day). */
const range = (from: string, to: string, count: (day: string) => number | null) => {
  const out: [string, number][] = [];
  for (let d = from; d <= to; d = plus(d, 1)) {
    const n = count(d);
    if (n !== null) out.push([d, n]);
  }
  return out;
};

interface Run {
  created: number;
  skipped: Record<string, number>;
}
interface School {
  id: string;
  ownerId: string;
}

describe('self-serve step 5a-2: the student count, a daily average', () => {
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

  /**
   * A test's history, never the app's: as if this transaction's changes of `tenantId`'s students
   * and origin so far were committed before it began. Its rows of the tally are removed (as
   * jantrik_platform, which the owner role may become), so no commit point records them, and an
   * origin changed here is no mark (since 5a-5's review, round 1, S1, a commit records only the
   * level it makes for an institute whose origin its transaction changed). Only a row of net 0: a
   * change of students counted here is real, so it throws and the row stays (the review of #222,
   * round 2, N-a).
   */
  const forgetTally = async (tx: TenantTx, tenantId: string) => {
    await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
    const [row] = await tx.$queryRaw<{ net: number }[]>`
      SELECT net FROM billing_student_tallies
      WHERE xact_id = pg_current_xact_id()::text::bigint AND institute_id = ${tenantId}::uuid`;
    if (row && row.net !== 0) {
      throw new Error(
        `forgetTally: ${tenantId}'s students changed by ${row.net} in this transaction, a real change`,
      );
    }
    await tx.$executeRaw`
      DELETE FROM billing_student_tallies
      WHERE xact_id = pg_current_xact_id()::text::bigint AND institute_id = ${tenantId}::uuid`;
    await asOwnerRole(tx, tenantId);
  };
  /**
   * `fn`'s student changes out of the trigger's sight (SS-5a2.10): it adds a row on the real today,
   * which the scenarios' fixed dates must not see (a row on any day before their windows would
   * carry its count into them), so a self-serve institute is platform-made while `fn` runs, and
   * its flips leave no mark (`forgetTally`).
   */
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
      await forgetTally(tx, t.id);
    }
  };
  /**
   * What a commit records for this transaction's student changes so far (5a-5), now: the commit
   * trigger fired early (SET CONSTRAINTS … IMMEDIATE), then deferred again, as if the transaction
   * committed here and the next change began another.
   */
  const commitPoint = async (tx: TenantTx) => {
    await tx.$executeRaw`SET CONSTRAINTS public.billing_student_tallies_commit IMMEDIATE`;
    await tx.$executeRaw`SET CONSTRAINTS public.billing_student_tallies_commit DEFERRED`;
  };
  /**
   * `count` students more, ACTIVE, their codes `prefix-1`…; the owner role, one statement. Unseen
   * by the trigger unless `live`: then committed (a commit point).
   */
  const studentsIn = async (tx: TenantTx, t: School, count: number, prefix = 'N', live = false) => {
    const insert = async () => {
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`
        INSERT INTO students (id, tenant_id, student_code, name_en)
        SELECT gen_random_uuid(), ${t.id}::uuid, ${prefix} || '-' || n, 'Student ' || n
        FROM generate_series(1, ${count}::int) AS n`;
      if (live) await commitPoint(tx);
    };
    await (live ? insert() : unseen(tx, t, insert));
  };
  /**
   * The students `prefix-from`…`prefix-to` leave (INACTIVE, GRADUATED…) or come back (ACTIVE), one
   * statement. Unseen by the trigger unless `live`: then committed (a commit point).
   */
  const statusOf = async (
    tx: TenantTx,
    t: School,
    status: 'ACTIVE' | 'INACTIVE' | 'GRADUATED' | 'DROPPED_OUT',
    prefix: string,
    from: number,
    to: number,
    live = false,
  ) => {
    const update = async () => {
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`
        UPDATE students SET status = ${status}::student_status
        WHERE tenant_id = ${t.id}::uuid AND student_code IN (
          SELECT ${prefix} || '-' || n FROM generate_series(${from}::int, ${to}::int) AS n)`;
      if (live) await commitPoint(tx);
    };
    await (live ? update() : unseen(tx, t, update));
  };
  /**
   * Days recorded as the trigger and the job would leave them, one CHANGE row each (the owner
   * role, in the institute's context): never the job's own SAMPLE, so a job run in a test still
   * adds its sample.
   */
  const daysIn = async (tx: TenantTx, t: School, rows: [string, number][]) => {
    await asOwnerRole(tx, t.id);
    await tx.$executeRaw`
      INSERT INTO tenant_student_days (id, tenant_id, day, kind, active_students)
      SELECT gen_random_uuid(), ${t.id}::uuid, r.day, 'CHANGE', r.n
      FROM jsonb_to_recordset(${JSON.stringify(rows.map(([day, n]) => ({ day, n })))}::jsonb)
        AS r (day date, n int)`;
  };
  /**
   * The institute's recorded days, oldest first, each with its count: the largest of its rows
   * (the owner role, its context).
   */
  const recordedIn = async (tx: TenantTx, t: School) => {
    await asOwnerRole(tx, t.id);
    const rows = await tx.$queryRaw<{ day: string; n: number }[]>`
      SELECT day::text, max(active_students) AS n FROM tenant_student_days
      WHERE tenant_id = ${t.id}::uuid GROUP BY day ORDER BY day`;
    return rows.map((r) => [r.day, r.n]);
  };
  /** The institute's rows themselves, as [day, kind, count], in that order (the owner role). */
  const rowsIn = async (tx: TenantTx, t: School) => {
    await asOwnerRole(tx, t.id);
    const rows = await tx.$queryRaw<{ day: string; kind: string; n: number }[]>`
      SELECT day::text, kind::text, active_students AS n FROM tenant_student_days
      WHERE tenant_id = ${t.id}::uuid ORDER BY day, kind, active_students`;
    return rows.map((r) => [r.day, r.kind, r.n]);
  };
  /** The daily job's SQL for the Asia/Dhaka day of `moment` (as SYSTEM). */
  const recordAt = async (tx: TenantTx, moment: string) => {
    await asSystem(tx);
    const [row] = await tx.$queryRaw<{ v: { day: string; institutes: number; written: number } }[]>`
      SELECT billing_record_student_days(${moment}::timestamptz) AS v`;
    return row!.v;
  };
  /** billing_average_students as the billing reads it (jantrik_platform). */
  const averageIn = async (tx: TenantTx, t: School, from: string, to: string) => {
    await asSystem(tx);
    const [row] = await tx.$queryRaw<{ v: number }[]>`
      SELECT billing_average_students(${t.id}::uuid, ${from}::date, ${to}::date) AS v`;
    return row!.v;
  };
  const advanceIn = async (tx: TenantTx, t: School, start: string) => {
    await asSystem(tx);
    const [row] = await tx.$queryRaw<{ v: number }[]>`
      SELECT (billing_advance_students(${t.id}::uuid, ${start}::date)).students AS v`;
    return row!.v;
  };
  const studentDaysIn = async (tx: TenantTx, t: School, from: string, to: string) => {
    await asSystem(tx);
    const rows = await tx.$queryRaw<{ day: string; n: number | null }[]>`
      SELECT day::text, students AS n
      FROM billing_student_days(${t.id}::uuid, ${from}::date, ${to}::date)`;
    return rows.map((r) => [r.day, r.n]);
  };

  /** The list: every module's price (the rest 0), no minimum, either model. */
  const listIn = async (tx: TenantTx, prices: Partial<Record<string, number>>) => {
    await asPlatform(tx);
    await tx.$executeRaw`SELECT platform_set_module_prices(
      ${JSON.stringify({ ...zeroModulePrices(), ...prices })}::jsonb, NULL)`;
    await tx.$executeRaw`SELECT platform_set_monthly_minimum(0, NULL)`;
    await tx.$executeRaw`SELECT platform_set_billing_models('BOTH', NULL)`;
  };
  /** The platform's plan form, per student unless said. */
  const planIn = async (
    tx: TenantTx,
    tenantId: string,
    p: {
      prices: Partial<Record<string, number>>;
      billingStartsOn: string | null;
      cycle?: 'MONTHLY' | 'YEARLY';
      /** The monthly minimum, in paisa (none unless said). */
      minimum?: number;
    },
  ) => {
    await asPlatform(tx);
    await tx.$executeRaw`SELECT platform_set_plan(${tenantId}::uuid, 'Standard', 'PER_STUDENT',
      ${JSON.stringify({ ...zeroModulePrices(), ...p.prices })}::jsonb, ${p.minimum ?? 0}::int,
      10000::int,
      NULL::uuid, NULL::timestamptz, ${p.cycle ?? 'MONTHLY'}, 0::int, 10::int, NULL::date,
      ${p.billingStartsOn}::date, '127.0.0.1')`;
  };
  /**
   * Self-serve (as step 6's sign-up will mark it), in a trial that ends on `trialEndsOn`; as if
   * since before this transaction (`forgetTally`: the flip is no mark).
   */
  const selfServeIn = async (tx: TenantTx, tenantId: string, trialEndsOn: string | null = null) => {
    await asOwnerRole(tx, tenantId);
    await tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${tenantId}::uuid`;
    await tx.$executeRaw`
      INSERT INTO tenant_subscriptions (id, tenant_id, trial_ends_on)
      VALUES (gen_random_uuid(), ${tenantId}::uuid, ${trialEndsOn}::date)
      ON CONFLICT (tenant_id) DO UPDATE SET trial_ends_on = excluded.trial_ends_on`;
    await forgetTally(tx, tenantId);
  };
  const offerVersionIn = async (tx: TenantTx) => {
    await asSystem(tx);
    const [row] = await tx.$queryRaw<{ v: { version: string } }[]>`
      SELECT platform_system_billing_offer() AS v`;
    return row!.v.version;
  };
  /** An owner's choice on /billing, with the versions the page would have shown. */
  const subscribeIn = async (tx: TenantTx, t: School, modules: string[]) => {
    for (let tries = 1; ; tries++) {
      await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
      await setSignedContext(tx, { tenantId: t.id });
      const [v] = await tx.$queryRaw<{ v: string }[]>`SELECT billing_version() AS v`;
      const offerVersion = await offerVersionIn(tx);
      await tx.$executeRaw`SAVEPOINT subscribe`;
      try {
        await tx.$executeRaw`SET LOCAL ROLE jantrik_auth`;
        await setSignedContext(tx, { tenantId: t.id, userId: t.ownerId });
        await tx.$queryRaw`
          SELECT billing_subscribe(NULL::text, ${modules}::text[], ${v!.v}, ${offerVersion})::text`;
        await tx.$executeRaw`RELEASE SAVEPOINT subscribe`;
        return;
      } catch (error) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT subscribe`;
        // Another file changed the list meanwhile: the page reloads.
        if (!/BILLING_CHANGED/.test((error as Error).message) || tries >= 5) throw error;
      }
    }
  };
  /** The institute's setting history, how many rows (the owner role). */
  const historyCount = async (tx: TenantTx, tenantId: string) => {
    await asOwnerRole(tx, tenantId);
    const [row] = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM tenant_billing_settings WHERE tenant_id = ${tenantId}::uuid`;
    return row!.n;
  };
  /** A change made as if at `moment`: the setting row `fn` recorded is moved to it. */
  const changeAt = async (
    tx: TenantTx,
    tenantId: string,
    moment: string,
    fn: () => Promise<unknown>,
  ) => {
    const before = await historyCount(tx, tenantId);
    await fn();
    if ((await historyCount(tx, tenantId)) > before) {
      await asOwnerRole(tx, tenantId);
      await tx.$executeRaw`
        UPDATE tenant_billing_settings SET effective_at = ${moment}::timestamptz
        WHERE tenant_id = ${tenantId}::uuid
          AND effective_at = (SELECT max(effective_at) FROM tenant_billing_settings
                              WHERE tenant_id = ${tenantId}::uuid)`;
    }
  };
  /** A self-serve ACTIVE subscriber billed from `start`, its plan saved the day before. */
  const billedFromIn = async (
    tx: TenantTx,
    t: School,
    start: string,
    prices: Partial<Record<string, number>>,
    minimum = 0,
  ) => {
    await selfServeIn(tx, t.id);
    await changeAt(tx, t.id, at(plus(start, -1)), () =>
      planIn(tx, t.id, { prices, billingStartsOn: start, minimum }),
    );
  };
  /** The owner's change on /billing, as if made at `moment`. */
  const chooseAt = (tx: TenantTx, t: School, moment: string, modules: string[]) =>
    changeAt(tx, t.id, moment, () => subscribeIn(tx, t, modules));
  /** A month's run as the system's monthly run bills it (any month, at most next month). */
  const runFor = async (tx: TenantTx, month: string) => {
    await asSystem(tx);
    const [row] = await tx.$queryRaw<{ v: Run }[]>`
      SELECT generate_invoices(${month}::date, NULL, NULL, NULL, 'SYSTEM', 'MONTHLY_INVOICES',
                               false, NULL) AS v`;
    return row!.v;
  };
  /** The institute's live invoices: [month, total, its lines as [kind, module, students, amount]]. */
  const invoicesIn = async (tx: TenantTx, t: School) => {
    await asOwnerRole(tx, t.id);
    const rows = await tx.$queryRaw<
      {
        start: string;
        cycle: string;
        total: number;
        lines: [string, string | null, number | null, number][];
      }[]
    >`
      SELECT i.period_start::text AS start, i.cycle::text AS cycle, i.total_paisa AS total,
             (SELECT coalesce(jsonb_agg(jsonb_build_array(l.kind, l.module_key, l.active_students,
                                                          l.amount_paisa) ORDER BY l.sort_order),
                              '[]'::jsonb)
              FROM platform_invoice_lines l WHERE l.invoice_id = i.id) AS lines
      FROM platform_invoices i
      WHERE i.tenant_id = ${t.id}::uuid AND i.status <> 'VOID'
      ORDER BY i.period_start, i.created_at`;
    return rows;
  };
  /** The CATCH_UP lines as [the invoice's month, from, to, students, unit, amount]. */
  const catchUpsIn = async (tx: TenantTx, t: School) => {
    await asOwnerRole(tx, t.id);
    const rows = await tx.$queryRaw<
      { on: string; from: string; to: string; students: number; unit: number; amount: number }[]
    >`
      SELECT i.period_start::text AS "on", l.catch_up_from::text AS "from",
             l.catch_up_to::text AS "to", l.active_students AS students, l.unit_paisa AS unit,
             l.amount_paisa AS amount
      FROM platform_invoice_lines l
      JOIN platform_invoices i ON i.id = l.invoice_id
      WHERE l.tenant_id = ${t.id}::uuid AND l.kind = 'CATCH_UP' AND i.status <> 'VOID'
      ORDER BY i.period_start, l.sort_order`;
    return rows.map((r) => [r.on, r.from, r.to, r.students, r.unit, r.amount]);
  };
  /**
   * The count true-up lines (CATCH_UP_STUDENTS; the second security scan of 30 Dec 2026) as [the
   * invoice's month, from, to, students (the month's own average), unit, amount].
   */
  const trueUpsIn = async (tx: TenantTx, t: School) => {
    await asOwnerRole(tx, t.id);
    const rows = await tx.$queryRaw<
      { on: string; from: string; to: string; students: number; unit: number; amount: number }[]
    >`
      SELECT i.period_start::text AS "on", l.catch_up_from::text AS "from",
             l.catch_up_to::text AS "to", l.active_students AS students, l.unit_paisa AS unit,
             l.amount_paisa AS amount
      FROM platform_invoice_lines l
      JOIN platform_invoices i ON i.id = l.invoice_id
      WHERE l.tenant_id = ${t.id}::uuid AND l.kind::text = 'CATCH_UP_STUDENTS'
        AND i.status <> 'VOID'
      ORDER BY i.period_start, l.sort_order`;
    return rows.map((r) => [r.on, r.from, r.to, r.students, r.unit, r.amount]);
  };
  /** The first invoices' daily sweep, as SYSTEM. */
  const firstInvoicesIn = async (tx: TenantTx) => {
    await asSystem(tx);
    const [row] = await tx.$queryRaw<{ v: Run }[]>`SELECT platform_system_first_invoices() AS v`;
    return row!.v;
  };
  /** The ledger's periods: [first day, count, reason at ৳0 or null]. */
  const ledgerIn = async (tx: TenantTx, t: School) => {
    await asOwnerRole(tx, t.id);
    const rows = await tx.$queryRaw<{ start: string; n: number; free: string | null }[]>`
      SELECT period_start::text AS start, active_students AS n, free_reason::text AS free
      FROM tenant_billing_periods WHERE tenant_id = ${t.id}::uuid ORDER BY period_start`;
    return rows.map((r) => [r.start, r.n, r.free]);
  };

  /** A member of the institute (committed; harmless: the institute is platform-made, no plan). */
  const ownerOf = (tenantId: string) =>
    withTenant(app, tenantId, async (tx) => {
      const userId = await findOrCreateUser(tx, randomPhone(), 'An OWNER');
      await tx.membership.create({ data: { tenantId, userId, role: 'OWNER', status: 'ACTIVE' } });
      return userId;
    });
  /** An institute committed platform-made with no plan, and its owner. */
  const school = async (status: 'TRIAL' | 'ACTIVE' | 'SUSPENDED' = 'ACTIVE'): Promise<School> => {
    const t = await createTenant(app, { status });
    return { id: t.id, ownerId: await ownerOf(t.id) };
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

  // ─────────────────────────── The average (SS-5a2.3) ───────────────────────────

  it('the average: each day’s count, rounded up; a missed day is the day before’s; days before the first row do not count; with no row, the students active now', async () => {
    const t = await school();
    const filled = await school();
    const seen = await rolledBack(async (tx) => {
      await studentsIn(tx, t, 5);
      const none = await averageIn(tx, t, '2027-01-01', '2027-01-31');
      // 300.2 → 301 (rounded up); the institute's first row on the 10th.
      await daysIn(tx, t, [
        ['2027-01-10', 300],
        ['2027-01-11', 300],
        ['2027-01-12', 300],
        ['2027-01-13', 300],
        ['2027-01-14', 301],
        // the 15th missed
        ['2027-01-16', 400],
      ]);
      await daysIn(tx, filled, [
        ['2027-01-14', 301],
        ['2027-01-15', 301],
        ['2027-01-16', 400],
      ]);
      return {
        none,
        rounded: await averageIn(tx, t, '2027-01-10', '2027-01-14'),
        // The days before the first row (1st to 9th) are not counted: the same 301.
        joined: await averageIn(tx, t, '2027-01-01', '2027-01-14'),
        days: await studentDaysIn(tx, t, '2027-01-08', '2027-01-17'),
        missed: await averageIn(tx, t, '2027-01-14', '2027-01-16'),
        filled: await averageIn(tx, filled, '2027-01-14', '2027-01-16'),
        // After the last row, its count goes on.
        after: await averageIn(tx, t, '2027-01-16', '2027-01-20'),
        // A window wholly before the first row: none recorded on or before its end.
        before: await averageIn(tx, t, '2026-12-01', '2026-12-31'),
      };
    });
    expect(seen.none).toBe(5);
    expect(seen.rounded).toBe(301);
    expect(seen.joined).toBe(301);
    expect(seen.days).toEqual([
      ['2027-01-08', null],
      ['2027-01-09', null],
      ['2027-01-10', 300],
      ['2027-01-11', 300],
      ['2027-01-12', 300],
      ['2027-01-13', 300],
      ['2027-01-14', 301],
      ['2027-01-15', 301],
      ['2027-01-16', 400],
      ['2027-01-17', 400],
    ]);
    // The owner's missed day: as if that day had the day before's count.
    expect(seen.missed).toBe(Math.ceil((301 + 301 + 400) / 3));
    expect(seen.missed).toBe(seen.filled);
    expect(seen.after).toBe(400);
    expect(seen.before).toBe(5);
  });

  // Since 5a-4 (SS-5a2.4): the in-advance count is the students active now, whatever the days
  // say (before, the average over the month before the invoice's first day, or the students active
  // now if more). A month's own average still counts each of its days: February's 29 in a leap
  // year, 28 otherwise.
  it('an in-advance invoice counts the students active now, whatever the days recorded; a month’s average counts February’s 29 days in a leap year, 28 otherwise (5a-4)', async () => {
    const leap = await school();
    const common = await school();
    const seen = await rolledBack(async (tx) => {
      // 100 each day of February but its last (0), and 0 on the days either side of it.
      const february = (year: number, last: number) => [
        [`${year}-01-01`, 7] as [string, number],
        [`${year}-01-31`, 0] as [string, number],
        ...range(`${year}-02-01`, `${year}-02-${last - 1}`, () => 100),
        [`${year}-02-${last}`, 0] as [string, number],
        [`${year}-03-01`, 0] as [string, number],
      ];
      await daysIn(tx, leap, february(2028, 29));
      await daysIn(tx, common, february(2027, 28));
      await studentsIn(tx, leap, 3);
      return {
        leap: await averageIn(tx, leap, '2028-02-01', '2028-02-29'),
        common: await averageIn(tx, common, '2027-02-01', '2027-02-28'),
        leapDays: (await studentDaysIn(tx, leap, '2028-02-01', '2028-02-29')).length,
        // The in-advance count, for a month's run and for a first invoice from the 15th: the 3
        // active now (the window would have made 97, and 49 from the 15th); 0 with none active.
        advance: await advanceIn(tx, leap, '2028-03-01'),
        mid: await advanceIn(tx, leap, '2028-02-15'),
        none: await advanceIn(tx, common, '2027-03-01'),
      };
    });
    // 2800 ÷ 29 → 97 (28 days would make 100).
    expect(seen.leap).toBe(97);
    // 2700 ÷ 28 → 97.
    expect(seen.common).toBe(97);
    expect(seen.leapDays).toBe(29);
    expect(seen.advance).toBe(3);
    expect(seen.mid).toBe(3);
    expect(seen.none).toBe(0);
  });

  // ─────────────────────────── The owner's three tests ───────────────────────────

  // The owner's one-day drop (5a-2: "a one-day drop before the run barely changes the bill"). Since
  // 5a-4 (the owner, 31 Dec 2026: "The advance invoice bills today's count. The end-of-month upward
  // correction stays and closes the dodge."): every student INACTIVE for the run (05:59 on the 1st)
  // bills that month at ৳0 (NO_STUDENTS, final: never billed again), and the next month's invoice
  // adds the month's own average (SS-5a2.9). The drop moves when the month is paid, not what it
  // costs.
  it('the owner’s one-day drop: every student off for the run bills a ৳0 NO_STUDENTS month, and the next invoice adds that month’s own average; a drop and return between two daily records changes nothing (5a-4)', async () => {
    const dodge = await school();
    const back = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -2);
      const m1 = addMonths(m0, 1);
      const m2 = addMonths(m1, 1);
      const end = monthEnd(m0);
      await listIn(tx, { CORE: 1000 });
      for (const t of [dodge, back]) {
        await studentsIn(tx, t, 300);
        await billedFromIn(tx, t, m1, { CORE: 1000 });
      }
      // dodge: 300 every day of the month before.
      await daysIn(
        tx,
        dodge,
        range(m0, end, () => 300),
      );
      // back: the job records the day before the last (300); every student leaves and comes back
      // before its next record (300).
      await daysIn(
        tx,
        back,
        range(m0, plus(end, -2), () => 300),
      );
      await recordAt(tx, at(plus(end, -1), '23:00'));
      await statusOf(tx, back, 'INACTIVE', 'N', 1, 300);
      await statusOf(tx, back, 'ACTIVE', 'N', 1, 300);
      await recordAt(tx, at(end, '23:00'));
      // dodge: every student INACTIVE at 05:59 on the 1st; the run at 06:00 counts none. The clock
      // cannot move: m1 is over when this test bills it, so it bills its own days (SS-5a4.1), and
      // a row of 0 on its 1st, written before the run, stands for the count the run on the 1st
      // took (today's count, 0); the month's days come after it.
      await statusOf(tx, dodge, 'INACTIVE', 'N', 1, 300);
      await daysIn(tx, dodge, [[m1, 0]]);
      const run = await runFor(tx, m1);
      const afterRun = { invoices: await invoicesIn(tx, dodge), ledger: await ledgerIn(tx, dodge) };
      // 06:01: all back. The 1st records 300 (the trigger's count before the drop, and after the
      // return), and so does every day after it.
      await statusOf(tx, dodge, 'ACTIVE', 'N', 1, 300);
      await daysIn(
        tx,
        dodge,
        range(m1, monthEnd(m1), () => 300),
      );
      await runFor(tx, m2);
      return {
        m1,
        m2,
        end,
        run,
        afterRun,
        dodge: {
          invoices: await invoicesIn(tx, dodge),
          ledger: await ledgerIn(tx, dodge),
          trueUps: await trueUpsIn(tx, dodge),
        },
        back: {
          days: (await recordedIn(tx, back)).slice(-2),
          invoices: await invoicesIn(tx, back),
          trueUps: await trueUpsIn(tx, back),
        },
      };
    });
    const { m1, m2 } = seen;
    // The run: a ৳0 month, final, no invoice.
    expect(seen.run.skipped['free']).toBeGreaterThanOrEqual(1);
    expect(seen.afterRun).toEqual({ invoices: [], ledger: [[m1, 0, 'NO_STUDENTS']] });
    // The next month's invoice: its own 300, and the ৳0 month's true-up at its average, 300.
    expect(seen.dodge.trueUps).toEqual([[m2, m1, monthEnd(m1), 300, 300 * 1000, 300 * 1000]]);
    expect(seen.dodge.invoices).toEqual([
      {
        start: m2,
        cycle: 'MONTHLY',
        total: 300 * 1000 + 300 * 1000,
        lines: [
          ['MODULE', 'CORE', 300, 300 * 1000],
          ['CATCH_UP_STUDENTS', null, 300, 300 * 1000],
        ],
      },
    ]);
    // The ৳0 month stays as it was billed: never billed again, its true-up a line.
    expect(seen.dodge.ledger).toEqual([
      [m1, 0, 'NO_STUDENTS'],
      [m2, 300, null],
    ]);
    expect(seen.back.days).toEqual([
      [plus(seen.end, -1), 300],
      [seen.end, 300],
    ]);
    const month = (start: string) => ({
      start,
      cycle: 'MONTHLY',
      total: 300 * 1000,
      lines: [['MODULE', 'CORE', 300, 300 * 1000]],
    });
    expect(seen.back.invoices).toEqual([month(m1), month(m2)]);
    expect(seen.back.trueUps).toEqual([]);
  }, 60_000);

  // The owner's swap, made through the trigger (SS-5a2.10; the review of #217, round 1, M1): 20
  // leave and 20 join on one day, two statements, in either order, with the trigger on. The
  // trigger records the real today; its record is then moved to the 15th of a month two months
  // back (as changeAt moves a setting), so that month can be billed in advance, ended, and trued
  // up by the next month's run, all by the SQL the system runs.
  it('the owner’s mid-month swap through the trigger: leaving first records 300 and bills 300; joining first records the peak 320, and the month is never billed at 320: its own average 301 adds a one-student true-up', async () => {
    const leaveFirst = await school();
    const joinFirst = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -2);
      const m1 = addMonths(m0, 1);
      const end = monthEnd(m0);
      const swapDay = plus(m0, 14);
      await listIn(tx, { CORE: 1000 });
      const out: Record<string, unknown> = { m0, m1, end, swapDay };
      for (const [name, t] of [
        ['leaveFirst', leaveFirst],
        ['joinFirst', joinFirst],
      ] as const) {
        await studentsIn(tx, t, 300);
        await billedFromIn(tx, t, m0, { CORE: 1000, FEES: 5000 });
        await runFor(tx, m0); // 300 (no day recorded before it: the students active now)
        await chooseAt(tx, t, at(plus(m0, 9)), ['FEES']); // FEES from the 10th
        await daysIn(
          tx,
          t,
          range(m0, plus(m0, 13), () => 300),
        );
        // The swap, live: an admission clerk's 20 joiners and 20 transfer certificates, one
        // statement each, in this institute's order.
        const join = () => studentsIn(tx, t, 20, 'J', true);
        const leave = () => statusOf(tx, t, 'INACTIVE', 'N', 1, 20, true);
        if (name === 'leaveFirst') {
          await leave();
          await join();
        } else {
          await join();
          await leave();
        }
        const recorded = (await recordedIn(tx, t)).filter(([day]) => day === today);
        // The trigger's record of the day, moved to the 15th; the job's 300 after it.
        await asOwnerRole(tx, t.id);
        await tx.$executeRaw`
          UPDATE tenant_student_days SET day = ${swapDay}::date
          WHERE tenant_id = ${t.id}::uuid AND day = ${today}::date`;
        await daysIn(
          tx,
          t,
          range(plus(m0, 15), end, () => 300),
        );
        out[name] = { recorded, average: await averageIn(tx, t, m0, end) };
      }
      await runFor(tx, m1);
      for (const [name, t] of [
        ['leaveFirst', leaveFirst],
        ['joinFirst', joinFirst],
      ] as const) {
        out[name] = {
          ...(out[name] as object),
          today,
          invoices: await invoicesIn(tx, t),
          catchUps: await catchUpsIn(tx, t),
          trueUps: await trueUpsIn(tx, t),
        };
      }
      return out as {
        m0: string;
        m1: string;
        end: string;
        swapDay: string;
      } & Record<
        'leaveFirst' | 'joinFirst',
        {
          today: string;
          recorded: (string | number)[][];
          average: number;
          invoices: Awaited<ReturnType<typeof invoicesIn>>;
          catchUps: unknown[];
          trueUps: unknown[];
        }
      >;
    });
    const { m0, m1, end } = seen;
    const n = daysOf(m0);
    const fees = (count: number, days: number) => byDaysOf(count * 5000, days, n);
    const billedM0 = {
      start: m0,
      cycle: 'MONTHLY',
      total: 300 * 1000,
      lines: [['MODULE', 'CORE', 300, 300 * 1000]],
    };

    // Leaving first: the day never rose above 300, so the month bills 300 and needs no true-up;
    // its catch-up line (FEES from the 10th) counts one group.
    const l = seen.leaveFirst;
    expect(l.recorded).toEqual([[l.today, 300]]);
    expect(l.average).toBe(300);
    expect(l.trueUps).toEqual([]);
    expect(l.catchUps).toEqual([[m1, plus(m0, 9), end, 300, 300 * 5000, fees(300, n - 9)]]);
    expect(l.invoices).toEqual([
      billedM0,
      {
        start: m1,
        cycle: 'MONTHLY',
        total: 300 * 6000 + fees(300, n - 9),
        lines: [
          ['MODULE', 'CORE', 300, 300 * 1000],
          ['MODULE', 'FEES', 300, 300 * 5000],
          ['CATCH_UP', null, 300, fees(300, n - 9)],
        ],
      },
    ]);

    // Joining first: the day records its true peak, 320 (both groups at once, for a moment).
    // The month's own average is ceil((300 × (n − 1) + 320) ÷ n) = 301; it was billed 300 in
    // advance, so the next invoice adds a one-student true-up on the paid setting (CORE), and
    // bills its own month at the 300 active then (since 5a-4, today's count). The month is never
    // billed at 320 (the owner: not double-charged), and the FEES catch-up prices FEES only, at
    // its own days' average.
    const j = seen.joinFirst;
    expect(j.recorded).toEqual([[j.today, 320]]);
    const month = Math.ceil((300 * (n - 1) + 320) / n);
    expect(month).toBe(301);
    expect(j.average).toBe(month);
    const k = n - 9;
    const line = Math.ceil((300 * (k - 1) + 320) / k);
    expect(j.trueUps).toEqual([[m1, m0, end, 301, 1000, 1000]]);
    expect(j.catchUps).toEqual([[m1, plus(m0, 9), end, line, line * 5000, fees(line, k)]]);
    expect(j.invoices).toEqual([
      billedM0,
      {
        start: m1,
        cycle: 'MONTHLY',
        total: 300 * 6000 + fees(line, k) + 1000,
        lines: [
          ['MODULE', 'CORE', 300, 300 * 1000],
          ['MODULE', 'FEES', 300, 300 * 5000],
          ['CATCH_UP', null, line, fees(line, k)],
          ['CATCH_UP_STUDENTS', null, 301, 1000],
        ],
      },
    ]);
    // Never 320 on any line, nor 320 students' worth of the month.
    for (const i of j.invoices) {
      for (const [, , students] of i.lines) expect(students).not.toBe(320);
    }
  }, 120_000);

  // The owner's missed day; since 5a-4 a month's days decide its own average, which the next
  // invoice trues up to (the month itself billed in advance at the students active then).
  it('the owner’s missed day: a month’s own average counts it as the day before’s, so its true-up is as if it had been recorded (5a-4)', async () => {
    const missed = await school();
    const recorded = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -2);
      const m1 = addMonths(m0, 1);
      const count = (day: string) => (day <= plus(m0, 10) ? 250 : 180);
      await listIn(tx, { CORE: 1000 });
      for (const t of [missed, recorded]) {
        await studentsIn(tx, t, 180);
        await billedFromIn(tx, t, m0, { CORE: 1000 });
      }
      await runFor(tx, m0); // 180 each, active at the run
      // The 11th (250, the day before's) is missed for one, recorded for the other.
      await daysIn(
        tx,
        missed,
        range(m0, monthEnd(m0), (d) => (d === plus(m0, 10) ? null : count(d))),
      );
      await daysIn(tx, recorded, range(m0, monthEnd(m0), count));
      await runFor(tx, m1);
      return {
        m0,
        m1,
        missed: { invoices: await invoicesIn(tx, missed), trueUps: await trueUpsIn(tx, missed) },
        recorded: {
          invoices: await invoicesIn(tx, recorded),
          trueUps: await trueUpsIn(tx, recorded),
        },
      };
    });
    const { m0, m1 } = seen;
    const n = daysOf(m0);
    const average = Math.ceil((250 * 11 + 180 * (n - 11)) / n);
    const unit = (average - 180) * 1000;
    expect(seen.missed.trueUps).toEqual([[m1, m0, monthEnd(m0), average, unit, unit]]);
    expect(seen.missed.invoices).toEqual([
      {
        start: m0,
        cycle: 'MONTHLY',
        total: 180 * 1000,
        lines: [['MODULE', 'CORE', 180, 180 * 1000]],
      },
      {
        start: m1,
        cycle: 'MONTHLY',
        total: 180 * 1000 + unit,
        lines: [
          ['MODULE', 'CORE', 180, 180 * 1000],
          ['CATCH_UP_STUDENTS', null, average, unit],
        ],
      },
    ]);
    expect(seen.missed).toEqual(seen.recorded);
  }, 60_000);

  // ─────────────────────────── The invoices (SS-5a2.4, SS-5a2.5, SS-5a2.6) ───────────────────────────

  it('a first invoice after a trial bills the students active at the choice (10), not the trial days’ average (5a-4)', async () => {
    const t = await school('TRIAL');
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await studentsIn(tx, t, 10);
      await selfServeIn(tx, t.id, plus(today, -1));
      // 40 for most of the trial; 10 for its last five days (the live count at the choice).
      await daysIn(
        tx,
        t,
        range(plus(today, -40), plus(today, -6), () => 40),
      );
      await daysIn(
        tx,
        t,
        range(plus(today, -5), plus(today, -1), () => 10),
      );
      await listIn(tx, { CORE: 3000 });
      await subscribeIn(tx, t, []); // billing from today; its first invoice issued with the choice
      return { today, invoices: await invoicesIn(tx, t) };
    });
    const days = Number(monthEnd(seen.today).slice(8)) - Number(seen.today.slice(8)) + 1;
    const amount = byDaysOf(10 * 3000, days, daysOf(seen.today));
    expect(seen.invoices).toEqual([
      {
        start: seen.today,
        cycle: 'MONTHLY',
        total: amount,
        lines: [['MODULE', 'CORE', 10, amount]],
      },
    ]);
  }, 60_000);

  // Since 5a-4: a trial that records few students, subscribes, and imports the rest after its
  // first invoice pays the low count for that part month, and the next invoice adds the rest by the
  // part month's own days (SS-5a2.9). The clock cannot move, so the trial is made to have ended on
  // the 10th of last month (its billing from the 11th), and the sweep issues its first invoice.
  it('a trial that subscribes with 5 students and imports 45 after its first invoice pays 5 for its part month, and the next invoice adds the rest by the part month’s days (5a-4)', async () => {
    const t = await school('TRIAL');
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m1 = addMonths(monthStart(today), -1);
      const m2 = monthStart(today);
      const start = plus(m1, 10);
      await listIn(tx, { CORE: 1000 });
      // A trial of 5 students, every day of it recorded at 5; it subscribes before its end.
      await studentsIn(tx, t, 5);
      await selfServeIn(tx, t.id, plus(today, 5));
      await daysIn(
        tx,
        t,
        range(plus(start, -15), plus(start, -1), () => 5),
      );
      await subscribeIn(tx, t, []);
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`
        UPDATE tenant_subscriptions
        SET trial_ends_on = ${plus(start, -1)}::date, billing_starts_on = ${start}::date
        WHERE tenant_id = ${t.id}::uuid`;
      // Its billing start: the first invoice, at the 5 active then.
      const sweep = await firstInvoicesIn(tx);
      const first = await invoicesIn(tx, t);
      // 45 imported after it, recorded from the 16th: 50 every day to the month's end.
      await studentsIn(tx, t, 45, 'I');
      await daysIn(
        tx,
        t,
        range(start, monthEnd(m1), (d) => (d < plus(start, 5) ? 5 : 50)),
      );
      await runFor(tx, m2);
      return {
        m1,
        m2,
        start,
        sweep,
        first,
        invoices: await invoicesIn(tx, t),
        trueUps: await trueUpsIn(tx, t),
        ledger: await ledgerIn(tx, t),
      };
    });
    const { m1, m2, start } = seen;
    const k = daysOf(m1);
    const partDays = k - 10;
    const partAmount = byDaysOf(5 * 1000, partDays, k);
    expect(seen.sweep.created).toBeGreaterThanOrEqual(1);
    expect(seen.first).toEqual([
      {
        start,
        cycle: 'MONTHLY',
        total: partAmount,
        lines: [['MODULE', 'CORE', 5, partAmount]],
      },
    ]);
    // The part month's own average: 5 for five days, 50 for the rest.
    const average = Math.ceil((5 * 5 + 50 * (partDays - 5)) / partDays);
    const unit = (average - 5) * 1000;
    const trueUp = byDaysOf(unit, partDays, k);
    expect(seen.trueUps).toEqual([[m2, start, monthEnd(m1), average, unit, trueUp]]);
    expect(seen.invoices).toEqual([
      ...seen.first,
      {
        start: m2,
        cycle: 'MONTHLY',
        total: 50 * 1000 + trueUp,
        lines: [
          ['MODULE', 'CORE', 50, 50 * 1000],
          ['CATCH_UP_STUDENTS', null, average, trueUp],
        ],
      },
    ]);
    expect(seen.ledger).toEqual([
      [start, 5, null],
      [m2, 50, null],
    ]);
  }, 60_000);

  // Since 5a-4: a year bills the students active at its run × 12, as 5a-3 prices it; a month whose
  // own average is above that count is topped up (SS-5a3.1) on an invoice of its own mid-year.
  it('a yearly plan bills its year at the students active at its run, not the month before’s average; a month above it is topped up (5a-4)', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const y0 = addMonths(thisMonth, -2);
      const y1 = addMonths(y0, 1);
      const previous = addMonths(y0, -1);
      await studentsIn(tx, t, 3);
      await listIn(tx, { CORE: 1000 });
      await selfServeIn(tx, t.id);
      await planIn(tx, t.id, { prices: { CORE: 1000 }, cycle: 'YEARLY', billingStartsOn: y0 });
      await daysIn(
        tx,
        t,
        range(previous, monthEnd(previous), (d) => (d < plus(previous, 10) ? 100 : 130)),
      );
      await runFor(tx, y0);
      const year = await invoicesIn(tx, t);
      // Its first month: 3 to the 10th, 8 after; the next at 3 again.
      await daysIn(
        tx,
        t,
        range(y0, monthEnd(y0), (d) => (d < plus(y0, 10) ? 3 : 8)),
      );
      await daysIn(
        tx,
        t,
        range(y1, monthEnd(y1), () => 3),
      );
      await runFor(tx, thisMonth);
      return { y0, year, invoices: await invoicesIn(tx, t) };
    });
    const { y0 } = seen;
    // The year: 3 students × ৳10 × 12 (no discount in this plan); the window would have made 120
    // or more.
    expect(seen.year).toEqual([
      {
        start: y0,
        cycle: 'YEARLY',
        total: 3 * 1000 * 12,
        lines: [['MODULE', 'CORE', 3, 3 * 1000 * 12]],
      },
    ]);
    // Its first month above 3 is topped up; the second, at 3, is not. (Both invoices start on
    // the year's 1st: compared in either order.)
    const n = daysOf(y0);
    const average = Math.ceil((3 * 10 + 8 * (n - 10)) / n);
    expect(seen.invoices).toHaveLength(2);
    expect(seen.invoices).toEqual(
      expect.arrayContaining([
        ...seen.year,
        {
          start: y0,
          cycle: 'MONTHLY',
          total: (average - 3) * 1000,
          lines: [['YEAR_TOP_UP', null, average, (average - 3) * 1000]],
        },
      ]),
    );
  }, 60_000);

  // The security scan of 30 Dec 2026: with the trailing average alone, a trial that recorded few
  // or no students and imports them before subscribing got a cheap (or a ৳0 and final) first
  // month, and a yearly plan 12 months at that average. It made the count the larger of the two;
  // since 5a-4 (the owner, 31 Dec 2026) it is the students active now alone, which still bills
  // these 5 and 4.
  it('an in-advance invoice bills the students active now: a trial that recorded 0 and has 5 bills 5, not ৳0; a yearly plan too (the security scan, 30 Dec 2026; 5a-4)', async () => {
    const trial = await school('TRIAL');
    const yearly = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const first = monthStart(today);
      await listIn(tx, { CORE: 3000 });
      // trial: every trial day recorded at 0; 5 students imported before the choice.
      await selfServeIn(tx, trial.id, plus(today, -1));
      await daysIn(
        tx,
        trial,
        range(plus(today, -40), plus(today, -1), () => 0),
      );
      await studentsIn(tx, trial, 5);
      await subscribeIn(tx, trial, []);
      // yearly: the month before its year recorded at 0; 4 students at the run.
      await selfServeIn(tx, yearly.id);
      await planIn(tx, yearly.id, {
        prices: { CORE: 1000 },
        cycle: 'YEARLY',
        billingStartsOn: first,
      });
      await daysIn(
        tx,
        yearly,
        range(addMonths(first, -1), plus(first, -1), () => 0),
      );
      await studentsIn(tx, yearly, 4);
      await runFor(tx, first);
      return {
        today,
        first,
        trial: { invoices: await invoicesIn(tx, trial), ledger: await ledgerIn(tx, trial) },
        yearly: await invoicesIn(tx, yearly),
      };
    });
    const days = Number(monthEnd(seen.today).slice(8)) - Number(seen.today.slice(8)) + 1;
    const amount = byDaysOf(5 * 3000, days, daysOf(seen.today));
    expect(seen.trial.invoices).toEqual([
      {
        start: seen.today,
        cycle: 'MONTHLY',
        total: amount,
        lines: [['MODULE', 'CORE', 5, amount]],
      },
    ]);
    expect(seen.trial.ledger).toEqual([[seen.today, 5, null]]);
    expect(seen.yearly).toHaveLength(1);
    expect(seen.yearly[0]).toMatchObject({ start: seen.first, cycle: 'YEARLY' });
    expect(seen.yearly[0]!.lines[0]!.slice(0, 3)).toEqual(['MODULE', 'CORE', 4]);
  }, 60_000);

  // Since 5a-4 (the owner, 31 Dec 2026): an institute that grows pays the students active now,
  // and the month it grew in is trued up to its own average on that invoice (SS-5a2.9); one that
  // shrinks pays the students active now, never the month before's average.
  it('an honest institute that grows pays the students active now, plus the true-up of the month it grew in; one that shrinks pays the students active now (5a-4)', async () => {
    const rising = await school();
    const falling = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -1); // the second run is this month's
      const m1 = addMonths(m0, 1);
      await listIn(tx, { CORE: 1000 });
      // rising: billed at the 100 active at its month's run; 100, 150, then 200 through the
      // month; 250 at the next run.
      await studentsIn(tx, rising, 100);
      await billedFromIn(tx, rising, m0, { CORE: 1000 });
      await runFor(tx, m0);
      await daysIn(
        tx,
        rising,
        range(m0, monthEnd(m0), (d) => (d < plus(m0, 10) ? 100 : d < plus(m0, 20) ? 150 : 200)),
      );
      await studentsIn(tx, rising, 150, 'J');
      // falling: billed from the next month; 300, then 200 from the 21st; 150 at the run.
      await billedFromIn(tx, falling, m1, { CORE: 1000 });
      await daysIn(
        tx,
        falling,
        range(m0, monthEnd(m0), (d) => (d < plus(m0, 20) ? 300 : 200)),
      );
      await studentsIn(tx, falling, 150);
      await runFor(tx, m1);
      return {
        m0,
        m1,
        rising: await invoicesIn(tx, rising),
        falling: await invoicesIn(tx, falling),
      };
    });
    const { m0, m1 } = seen;
    const n = daysOf(m0);
    const grew = Math.ceil((100 * 10 + 150 * 10 + 200 * (n - 20)) / n);
    const unit = (grew - 100) * 1000;
    expect(seen.rising).toEqual([
      {
        start: m0,
        cycle: 'MONTHLY',
        total: 100 * 1000,
        lines: [['MODULE', 'CORE', 100, 100 * 1000]],
      },
      {
        start: m1,
        cycle: 'MONTHLY',
        total: 250 * 1000 + unit,
        lines: [
          ['MODULE', 'CORE', 250, 250 * 1000],
          ['CATCH_UP_STUDENTS', null, grew, unit],
        ],
      },
    ]);
    expect(seen.falling).toEqual([
      {
        start: m1,
        cycle: 'MONTHLY',
        total: 150 * 1000,
        lines: [['MODULE', 'CORE', 150, 150 * 1000]],
      },
    ]);
  }, 60_000);

  // The review of #217, round 1 (N5): the platform's dialog labelled every count of a self-serve
  // institute's invoice an average, from the institute's origin now, though the larger-of rule
  // (SS-5a2.4, 5a-2) may have billed the students active on the invoice's day. Each invoice keeps
  // which rule set its count (students_rule), and a month billed again at its ledger baseline keeps
  // its first settlement's. Since 5a-4 every new self-serve invoice is INVOICE_DAY; DAILY_AVERAGE
  // stays on a month first billed by 5a-2's rule and on its reissue.
  it('an invoice keeps which rule set its count: since 5a-4 the students active on its day, whatever the days say; a reissued month keeps its first settlement’s count and rule, an older DAILY_AVERAGE too; a platform-made one, none (the review of #217, round 1, N5; 5a-4)', async () => {
    const rising = await school();
    const falling = await school();
    const fresh = await school();
    const made = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -1); // the second run is this month's
      const m1 = addMonths(m0, 1);
      await listIn(tx, { CORE: 1000 });
      for (const t of [rising, falling, fresh]) await billedFromIn(tx, t, m1, { CORE: 1000 });
      // rising: 100 a day, 250 at the run; falling: 300 a day, 150 at the run; fresh: none
      // recorded, 40 at the run; made: platform-made, 7.
      await daysIn(
        tx,
        rising,
        range(m0, monthEnd(m0), () => 100),
      );
      await studentsIn(tx, rising, 250);
      await daysIn(
        tx,
        falling,
        range(m0, monthEnd(m0), () => 300),
      );
      await studentsIn(tx, falling, 150);
      await studentsIn(tx, fresh, 40);
      await studentsIn(tx, made, 7);
      await planIn(tx, made.id, { prices: { CORE: 1000 }, billingStartsOn: m1 });
      await runFor(tx, m1);
      await asPlatform(tx);
      await tx.$queryRaw`SELECT platform_generate_invoices(${m1}::date, NULL, '127.0.0.1')::text`;
      const ruleOf = async (t: School) => {
        await asOwnerRole(tx, t.id);
        const [row] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text FROM platform_invoices
          WHERE tenant_id = ${t.id}::uuid AND period_start = ${m1}::date AND status <> 'VOID'`;
        await asPlatform(tx);
        const [detail] = await tx.$queryRaw<
          { v: { studentsRule: string | null; lines: { activeStudents: number | null }[] } }[]
        >`SELECT platform_get_invoice(${row!.id}::uuid) AS v`;
        return {
          id: row!.id,
          rule: detail!.v.studentsRule,
          students: detail!.v.lines[0]!.activeStudents,
        };
      };
      const first = {
        rising: await ruleOf(rising),
        falling: await ruleOf(falling),
        fresh: await ruleOf(fresh),
        made: await ruleOf(made),
      };
      // falling: 300 more join; its invoice is voided, and the button bills the month again at
      // its first settlement's count (the ledger's baseline), so at that count's rule.
      await studentsIn(tx, falling, 300, 'M');
      await asPlatform(tx);
      await tx.$executeRaw`
        SELECT platform_void_invoice(${first.falling.id}::uuid, 'issued by mistake', NULL)`;
      // rising: its month as 5a-2's rule would have billed it (DAILY_AVERAGE), voided and billed
      // again: the reissue keeps that rule and its count, as the ledger keeps the baseline.
      await asOwnerRole(tx, rising.id);
      await tx.$executeRaw`
        UPDATE platform_invoices SET students_rule = 'DAILY_AVERAGE'
        WHERE id = ${first.rising.id}::uuid`;
      await asPlatform(tx);
      await tx.$executeRaw`
        SELECT platform_void_invoice(${first.rising.id}::uuid, 'issued by mistake', NULL)`;
      await tx.$queryRaw`SELECT platform_generate_invoices(${m1}::date, NULL, '127.0.0.1')::text`;
      return {
        first,
        reissued: { falling: await ruleOf(falling), rising: await ruleOf(rising) },
      };
    });
    expect(seen.first).toMatchObject({
      rising: { rule: 'INVOICE_DAY', students: 250 },
      falling: { rule: 'INVOICE_DAY', students: 150 },
      fresh: { rule: 'INVOICE_DAY', students: 40 },
      made: { rule: null, students: 7 },
    });
    // The button's reissue of a voided month keeps its first count (150), not the 450 active now.
    expect(seen.reissued.falling.id).not.toBe(seen.first.falling.id);
    expect(seen.reissued.falling).toMatchObject({ rule: 'INVOICE_DAY', students: 150 });
    expect(seen.reissued.rising.id).not.toBe(seen.first.rising.id);
    expect(seen.reissued.rising).toMatchObject({ rule: 'DAILY_AVERAGE', students: 250 });
  }, 120_000);

  it('a catch-up line is priced at the average of its own days: a module on from the 20th, the students 100 → 200 from the 25th', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -1); // the second run is this month's
      const m1 = addMonths(m0, 1);
      await studentsIn(tx, t, 100);
      await listIn(tx, { CORE: 1000 });
      await billedFromIn(tx, t, m0, { CORE: 1000, EXAMS: 3000 });
      await runFor(tx, m0); // 100
      await daysIn(
        tx,
        t,
        range(m0, monthEnd(m0), (d) => (d >= plus(m0, 24) ? 200 : 100)),
      );
      await chooseAt(tx, t, at(plus(m0, 19)), ['EXAMS']);
      await runFor(tx, m1);
      return {
        m0,
        m1,
        invoices: await invoicesIn(tx, t),
        catchUps: await catchUpsIn(tx, t),
        trueUps: await trueUpsIn(tx, t),
      };
    });
    const { m0, m1 } = seen;
    const n = daysOf(m0);
    // The 20th to the month's end: five days at 100, the rest at 200.
    const line = Math.ceil((100 * 5 + 200 * (n - 24)) / (n - 19));
    const month = Math.ceil((100 * 24 + 200 * (n - 24)) / n);
    const amount = byDaysOf(line * 3000, n - 19, n);
    expect(seen.catchUps).toEqual([[m1, plus(m0, 19), monthEnd(m0), line, line * 3000, amount]]);
    // And the count's true-up, on the paid setting (CORE) only: the month's average above 100.
    const trueUp = (month - 100) * 1000;
    expect(seen.trueUps).toEqual([[m1, m0, monthEnd(m0), month, trueUp, trueUp]]);
    // The next month itself at the 100 active at its run (since 5a-4), CORE and EXAMS.
    expect(seen.invoices.map((i) => [i.start, i.total])).toEqual([
      [m0, 100 * 1000],
      [m1, 100 * 4000 + amount + trueUp],
    ]);
  }, 60_000);

  it('a catch-up of two lines prices each at its own days’ average', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -1); // the second run is this month's
      const m1 = addMonths(m0, 1);
      await studentsIn(tx, t, 100);
      await listIn(tx, { CORE: 1000 });
      await billedFromIn(tx, t, m0, { CORE: 1000, EXAMS: 3000, FEES: 5000 });
      await runFor(tx, m0);
      // 100 to the 9th, 150 from the 10th, 200 from the 20th.
      await daysIn(
        tx,
        t,
        range(m0, monthEnd(m0), (d) => (d < plus(m0, 9) ? 100 : d < plus(m0, 19) ? 150 : 200)),
      );
      await chooseAt(tx, t, at(plus(m0, 4)), ['EXAMS']); // the 5th
      await chooseAt(tx, t, at(plus(m0, 14)), ['EXAMS', 'FEES']); // the 15th
      await chooseAt(tx, t, at(plus(m0, 25), '00:00'), []); // off from the 26th
      await runFor(tx, m1);
      return {
        m0,
        m1,
        invoices: await invoicesIn(tx, t),
        catchUps: await catchUpsIn(tx, t),
        trueUps: await trueUpsIn(tx, t),
      };
    });
    const { m0, m1 } = seen;
    const n = daysOf(m0);
    // The 5th to the 14th: five days at 100, five at 150 → 125. The 15th to the 25th: five at
    // 150, six at 200 → 177.27 → 178.
    const first = 125;
    const second = Math.ceil((150 * 5 + 200 * 6) / 11);
    expect(second).toBe(178);
    expect(seen.catchUps).toEqual([
      [m1, plus(m0, 4), plus(m0, 13), first, first * 3000, byDaysOf(first * 3000, 10, n)],
      [m1, plus(m0, 14), plus(m0, 24), second, second * 8000, byDaysOf(second * 8000, 11, n)],
    ]);
    const month = Math.ceil((100 * 9 + 150 * 10 + 200 * (n - 19)) / n);
    // The count's true-up on the paid setting (CORE): no overlap with the setting lines.
    const trueUp = (month - 100) * 1000;
    expect(seen.trueUps).toEqual([[m1, m0, monthEnd(m0), month, trueUp, trueUp]]);
    // The next month itself at the 100 active at its run (since 5a-4), CORE alone.
    expect(seen.invoices.map((i) => [i.start, i.total])).toEqual([
      [m0, 100 * 1000],
      [m1, 100 * 1000 + byDaysOf(first * 3000, 10, n) + byDaysOf(second * 8000, 11, n) + trueUp],
    ]);
  }, 60_000);

  // SS-5a2.5 (default, owner to confirm): a day before the institute's first row counts the
  // period's own count (the ledger's baseline), in a catch-up line's average as in the month's
  // true-up (the review of #217, round 1, N3: the line's average counted only its days with a row).
  // The deploy month: rows only from the 15th.
  it('a catch-up line’s days before the first row count the period’s baseline: the deploy month, rows from the 15th only', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -2);
      const m1 = addMonths(m0, 1);
      await studentsIn(tx, t, 100);
      await listIn(tx, { CORE: 1000 });
      await billedFromIn(tx, t, m0, { CORE: 1000, FEES: 5000 });
      await runFor(tx, m0); // 100 (no row yet: the students active now)
      await chooseAt(tx, t, at(plus(m0, 4)), ['FEES']); // FEES from the 5th
      // The job's first rows on the 15th: 200 to the month's end.
      await daysIn(
        tx,
        t,
        range(plus(m0, 14), monthEnd(m0), () => 200),
      );
      await runFor(tx, m1);
      return {
        m0,
        m1,
        catchUps: await catchUpsIn(tx, t),
        trueUps: await trueUpsIn(tx, t),
      };
    });
    const { m0, m1 } = seen;
    const n = daysOf(m0);
    // The 5th to the 14th: no row, the baseline 100 (10 days); the 15th on: 200.
    const line = Math.ceil((100 * 10 + 200 * (n - 14)) / (n - 4));
    expect(line).toBeLessThan(200);
    expect(seen.catchUps).toEqual([
      [m1, plus(m0, 4), monthEnd(m0), line, line * 5000, byDaysOf(line * 5000, n - 4, n)],
    ]);
    // The month's true-up counts its first 14 days at the baseline the same way.
    const month = Math.ceil((100 * 14 + 200 * (n - 14)) / n);
    expect(seen.trueUps).toEqual([
      [m1, m0, monthEnd(m0), month, (month - 100) * 1000, (month - 100) * 1000],
    ]);
  }, 60_000);

  // The second security scan of 30 Dec 2026 (default, owner to confirm): an in-advance invoice's
  // count is fixed when it is issued, so students who came after were never billed for that month.
  // Each ended month the ledger holds is trued up once, with its catch-up, on the next invoice
  // (caught_up_by): its own average over its days (a day before any record counts as billed)
  // above the count it billed, priced at its paid setting, by its days; never a credit. A ৳0
  // month too (it stays final: the true-up is a line on the next invoice). Not a year (no ledger).
  it('the count true-up: a month whose own average rose above its billed count gets one line on the next invoice, at its paid setting, by its days; once (the second security scan, 30 Dec 2026)', async () => {
    const t = await school();
    const part = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -2);
      const m1 = addMonths(m0, 1);
      const m2 = addMonths(m1, 1);
      await listIn(tx, { CORE: 1000 });
      // t: billed at 100 (live and average); 50 more from the 16th.
      await studentsIn(tx, t, 100);
      await billedFromIn(tx, t, m0, { CORE: 1000 });
      await runFor(tx, m0);
      await daysIn(
        tx,
        t,
        range(m0, monthEnd(m0), (d) => (d < plus(m0, 15) ? 100 : 150)),
      );
      await studentsIn(tx, t, 50, 'J');
      await runFor(tx, m1);
      // Once: the month's run again, the first invoices, and the next month's run add nothing for
      // it (last month's own days carry 150 on: its true-up is none).
      const again = await runFor(tx, m1);
      await firstInvoicesIn(tx);
      await runFor(tx, m2);
      // part: a first part month from the 11th of last month, billed at 40; 60 from the 21st.
      await studentsIn(tx, part, 40);
      await billedFromIn(tx, part, plus(m1, 10), { CORE: 1000 });
      await firstInvoicesIn(tx);
      await daysIn(
        tx,
        part,
        range(plus(m1, 10), monthEnd(m1), (d) => (d < plus(m1, 20) ? 40 : 60)),
      );
      await runFor(tx, m2);
      // The invoice's lines as the platform shows them.
      await asOwnerRole(tx, t.id);
      const [id] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text FROM platform_invoices
        WHERE tenant_id = ${t.id}::uuid AND period_start = ${m1}::date AND status <> 'VOID'`;
      await asPlatform(tx);
      const [detail] = await tx.$queryRaw<
        { v: { studentsRule: string | null; lines: { kind: string; catchUp: unknown }[] } }[]
      >`SELECT platform_get_invoice(${id!.id}::uuid) AS v`;
      return {
        m0,
        m1,
        m2,
        again,
        t: { trueUps: await trueUpsIn(tx, t), invoices: await invoicesIn(tx, t) },
        part: { trueUps: await trueUpsIn(tx, part), invoices: await invoicesIn(tx, part) },
        detail: detail!.v,
      };
    });
    const { m0, m1, m2 } = seen;
    const n = daysOf(m0);
    const average = Math.ceil((100 * 15 + 150 * (n - 15)) / n);
    const unit = (average - 100) * 1000;
    expect(seen.again.skipped['exists']).toBeGreaterThanOrEqual(1);
    expect(seen.t.trueUps).toEqual([[m1, m0, monthEnd(m0), average, unit, unit]]);
    expect(seen.t.invoices.map((i) => [i.start, i.total])).toEqual([
      [m0, 100 * 1000],
      [m1, 150 * 1000 + unit],
      [m2, 150 * 1000],
    ]);
    // Its own lines' 150: billed here after its month was over (the clock cannot move), at its
    // own average (SS-5a4.1: its days carry m0's last, 150); in advance it is today's count.
    expect(seen.detail.studentsRule).toBe('PERIOD_AVERAGE');
    expect(seen.detail.lines.find((l) => l.kind === 'CATCH_UP_STUDENTS')).toMatchObject({
      catchUp: {
        from: m0,
        to: monthEnd(m0),
        pricing: 'PER_STUDENT',
        packageNameBn: null,
        packageNameEn: null,
      },
    });
    // The first part month, by its own days (the 11th to the end) and its month's.
    const k = daysOf(m1);
    const partAverage = Math.ceil((40 * 10 + 60 * (k - 20)) / (k - 10));
    const partUnit = (partAverage - 40) * 1000;
    expect(seen.part.trueUps).toEqual([
      [m2, plus(m1, 10), monthEnd(m1), partAverage, partUnit, byDaysOf(partUnit, k - 10, k)],
    ]);
  }, 120_000);

  // The owner, 31 Dec 2026: "a shrinking school pays today's count". 300 active students to the
  // 10th, 200 from the 11th: the next month bills 200, and the month that fell, billed in advance
  // at its 300, gets no true-up and no credit.
  it('a shrinking school pays today’s count: 300 to the 10th, 200 from the 11th, the next month bills 200, and the month that fell gets no true-up (no credit); a NO_STUDENTS month at ৳0 with students after gets one, and stays final (5a-4)', async () => {
    const falling = await school();
    const empty = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -2);
      const m1 = addMonths(m0, 1);
      await listIn(tx, { CORE: 1000 });
      // falling: billed at 300; 200 from the 11th.
      await studentsIn(tx, falling, 300);
      await billedFromIn(tx, falling, m0, { CORE: 1000 });
      // empty: billed at ৳0 with no students (NO_STUDENTS); 30 from the 11th.
      await billedFromIn(tx, empty, m0, { CORE: 1000 });
      await runFor(tx, m0);
      await daysIn(
        tx,
        falling,
        range(m0, monthEnd(m0), (d) => (d < plus(m0, 10) ? 300 : 200)),
      );
      await statusOf(tx, falling, 'INACTIVE', 'N', 1, 100);
      await daysIn(
        tx,
        empty,
        range(m0, monthEnd(m0), (d) => (d < plus(m0, 10) ? 0 : 30)),
      );
      await studentsIn(tx, empty, 30);
      await runFor(tx, m1);
      return {
        m0,
        m1,
        falling: { trueUps: await trueUpsIn(tx, falling), invoices: await invoicesIn(tx, falling) },
        empty: {
          trueUps: await trueUpsIn(tx, empty),
          invoices: await invoicesIn(tx, empty),
          ledger: await ledgerIn(tx, empty),
        },
      };
    });
    const { m0, m1 } = seen;
    const n = daysOf(m0);
    expect(seen.falling.trueUps).toEqual([]);
    // The month's own average (234 in a 30-day month, 233 in a 31-day one) is below its 300: no
    // line, no credit. The next month bills the 200 active at its run, not that average.
    const fell = Math.ceil((300 * 10 + 200 * (n - 10)) / n);
    expect(fell).toBeGreaterThan(200);
    expect(fell).toBeLessThan(300);
    expect(seen.falling.invoices).toEqual([
      {
        start: m0,
        cycle: 'MONTHLY',
        total: 300 * 1000,
        lines: [['MODULE', 'CORE', 300, 300 * 1000]],
      },
      {
        start: m1,
        cycle: 'MONTHLY',
        total: 200 * 1000,
        lines: [['MODULE', 'CORE', 200, 200 * 1000]],
      },
    ]);
    const average = Math.ceil((30 * (n - 10)) / n);
    expect(seen.empty.trueUps).toEqual([
      [m1, m0, monthEnd(m0), average, average * 1000, average * 1000],
    ]);
    expect(seen.empty.invoices.map((i) => [i.start, i.total])).toEqual([
      [m1, 30 * 1000 + average * 1000],
    ]);
    // The ৳0 month stays as it was billed: final, its true-up a line on the next invoice.
    expect(seen.empty.ledger).toEqual([
      [m0, 0, 'NO_STUDENTS'],
      [m1, 30, null],
    ]);
  }, 60_000);

  // The owner, 31 Dec 2026: "the drop-and-return dodge is still caught next month". 100 students
  // switched off the day before the run and back the day after: the run bills the 200 active
  // then; the month's own days keep the rest (the day of the drop records its count before it,
  // the trigger, SS-5a2.10; the 1st, the job's 200; the 2nd, the return's 300), so the next
  // invoice adds the month's average above 200. Every student off the same way: a ৳0 NO_STUDENTS
  // month (final), and the next invoice adds its average. The run, the sweep and the button, on
  // either month, bill each month and its true-up once.
  it('the drop-and-return dodge is caught next month: 100 off the day before the run and back the day after bills 200, and the next invoice adds the month’s average above it; every student off, a ৳0 NO_STUDENTS month, the same; the run, the sweep and the button bill each month once (5a-4)', async () => {
    const hundred = await school();
    const all = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -2);
      const m1 = addMonths(m0, 1);
      const m2 = addMonths(m1, 1);
      await listIn(tx, { CORE: 1000 });
      for (const t of [hundred, all]) {
        await studentsIn(tx, t, 300);
        await billedFromIn(tx, t, m1, { CORE: 1000 });
        // 300 every day of the month before, its last too (the drop's day keeps its count before).
        await daysIn(
          tx,
          t,
          range(m0, monthEnd(m0), () => 300),
        );
      }
      // The day before the run: 100 off (hundred), every student off (all). The clock cannot
      // move: m1 is over when this test bills it, so it bills its own days (SS-5a4.1); its 1st,
      // written before the run at the job's count, stands for the count the run on the 1st took
      // (today's count: 200, and 0); the rest of its days come after it.
      await statusOf(tx, hundred, 'INACTIVE', 'N', 201, 300);
      await statusOf(tx, all, 'INACTIVE', 'N', 1, 300);
      await daysIn(tx, hundred, [[m1, 200]]);
      await daysIn(tx, all, [[m1, 0]]);
      const run = await runFor(tx, m1);
      // Once: the button and the sweep on the same month find it billed.
      await asPlatform(tx);
      const [buttonRow] = await tx.$queryRaw<{ v: Run }[]>`
        SELECT platform_generate_invoices(${m1}::date, NULL, '127.0.0.1') AS v`;
      const button = buttonRow!.v;
      await firstInvoicesIn(tx);
      const afterRun = {
        hundred: { invoices: await invoicesIn(tx, hundred), ledger: await ledgerIn(tx, hundred) },
        all: { invoices: await invoicesIn(tx, all), ledger: await ledgerIn(tx, all) },
      };
      // The day after the run: all back, the rest of the month at 300.
      await statusOf(tx, hundred, 'ACTIVE', 'N', 201, 300);
      await statusOf(tx, all, 'ACTIVE', 'N', 1, 300);
      for (const t of [hundred, all]) {
        await daysIn(
          tx,
          t,
          range(plus(m1, 1), monthEnd(m1), () => 300),
        );
      }
      // The next month: the run, the sweep, the button and the run again.
      await runFor(tx, m2);
      await firstInvoicesIn(tx);
      await asPlatform(tx);
      await tx.$queryRaw`SELECT platform_generate_invoices(${m2}::date, NULL, '127.0.0.1')::text`;
      const again = await runFor(tx, m2);
      return {
        m1,
        m2,
        run,
        button,
        again,
        afterRun,
        hundred: {
          invoices: await invoicesIn(tx, hundred),
          trueUps: await trueUpsIn(tx, hundred),
          ledger: await ledgerIn(tx, hundred),
        },
        all: {
          invoices: await invoicesIn(tx, all),
          trueUps: await trueUpsIn(tx, all),
          ledger: await ledgerIn(tx, all),
        },
      };
    });
    const { m1, m2 } = seen;
    const n = daysOf(m1);
    const month = (start: string, students: number) => ({
      start,
      cycle: 'MONTHLY',
      total: students * 1000,
      lines: [['MODULE', 'CORE', students, students * 1000]],
    });
    // The run bills the low count: 200, and every student off a ৳0 month (final, no invoice).
    expect(seen.run.skipped['free']).toBeGreaterThanOrEqual(1);
    expect(seen.afterRun).toEqual({
      hundred: { invoices: [month(m1, 200)], ledger: [[m1, 200, null]] },
      all: { invoices: [], ledger: [[m1, 0, 'NO_STUDENTS']] },
    });
    expect(seen.button.skipped['exists']).toBeGreaterThanOrEqual(2);
    // The next month: 300 each, and the month's average above what it billed.
    const hundredAverage = Math.ceil((200 + 300 * (n - 1)) / n);
    const hundredUnit = (hundredAverage - 200) * 1000;
    expect(seen.hundred.trueUps).toEqual([
      [m2, m1, monthEnd(m1), hundredAverage, hundredUnit, hundredUnit],
    ]);
    expect(seen.hundred.invoices).toEqual([
      month(m1, 200),
      {
        start: m2,
        cycle: 'MONTHLY',
        total: 300 * 1000 + hundredUnit,
        lines: [
          ['MODULE', 'CORE', 300, 300 * 1000],
          ['CATCH_UP_STUDENTS', null, hundredAverage, hundredUnit],
        ],
      },
    ]);
    const allAverage = Math.ceil((300 * (n - 1)) / n);
    expect(seen.all.trueUps).toEqual([
      [m2, m1, monthEnd(m1), allAverage, allAverage * 1000, allAverage * 1000],
    ]);
    expect(seen.all.invoices).toEqual([
      {
        start: m2,
        cycle: 'MONTHLY',
        total: 300 * 1000 + allAverage * 1000,
        lines: [
          ['MODULE', 'CORE', 300, 300 * 1000],
          ['CATCH_UP_STUDENTS', null, allAverage, allAverage * 1000],
        ],
      },
    ]);
    // Each month in the ledger once; the ৳0 month as it was billed.
    expect(seen.hundred.ledger).toEqual([
      [m1, 200, null],
      [m2, 300, null],
    ]);
    expect(seen.all.ledger).toEqual([
      [m1, 0, 'NO_STUDENTS'],
      [m2, 300, null],
    ]);
    expect(seen.again.skipped['exists']).toBeGreaterThanOrEqual(2);
  }, 120_000);

  it('an admin-managed (platform-made) institute is billed as before: the students active now, whatever days it has', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const first = monthStart(today);
      const previous = addMonths(first, -1);
      await studentsIn(tx, t, 7);
      await planIn(tx, t.id, { prices: { CORE: 1000 }, billingStartsOn: first });
      await daysIn(
        tx,
        t,
        range(previous, monthEnd(previous), () => 300),
      );
      await asPlatform(tx);
      await tx.$queryRaw`SELECT platform_generate_invoices(${first}::date, NULL, '127.0.0.1')::text`;
      return { first, invoices: await invoicesIn(tx, t) };
    });
    expect(seen.invoices).toEqual([
      {
        start: seen.first,
        cycle: 'MONTHLY',
        total: 7 * 1000,
        lines: [['MODULE', 'CORE', 7, 7 * 1000]],
      },
    ]);
  }, 120_000);

  // ──────────── A period billed after it was over; a void's catch-up (5a-4, review 1) ────────────

  /** The live (not top-up) invoice of `month`: its id, total and rule (the owner role). */
  const billedIn = async (tx: TenantTx, t: School, month: string) => {
    await asOwnerRole(tx, t.id);
    const [row] = await tx.$queryRaw<{ id: string; total: number; rule: string | null }[]>`
      SELECT id::text, total_paisa AS total, students_rule::text AS rule FROM platform_invoices
      WHERE tenant_id = ${t.id}::uuid AND period_start = ${month}::date AND status <> 'VOID'
        AND NOT top_up`;
    return row ?? null;
  };
  /** The admin's button for `month` (the test admin's session). */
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
  /** The first invoices for one institute alone, as the system writes them (no other is billed). */
  const firstFor = async (tx: TenantTx, t: School) => {
    await asSystem(tx);
    const [row] = await tx.$queryRaw<{ v: Run }[]>`
      SELECT generate_invoices(NULL, NULL, NULL, NULL, 'SYSTEM', 'FIRST_INVOICE', true,
                               ${t.id}::uuid) AS v`;
    return row!.v;
  };
  /** Each ledger period: [first day, the month of the invoice that caught it up, its status]. */
  const caughtUpIn = async (tx: TenantTx, t: School) => {
    await asOwnerRole(tx, t.id);
    const rows = await tx.$queryRaw<{ v: (string | null)[] }[]>`
      SELECT ARRAY[b.period_start::text, c.period_start::text, c.status::text] AS v
      FROM tenant_billing_periods b
      LEFT JOIN platform_invoices c ON c.id = b.caught_up_by
      WHERE b.tenant_id = ${t.id}::uuid ORDER BY b.period_start`;
    return rows.map((r) => r.v);
  };

  // The review of #221, round 1, S1 (default, owner to confirm, 31 Dec 2026): the admin's button on
  // a month never billed charged today's count, so 50 students who joined after it raised a month
  // of 100 every day to 150, and no true-up gives that back. A period already over when it is
  // billed bills its own average daily count (the true-up's measure: its true-up adds nothing),
  // PERIOD_AVERAGE; a period not over keeps today's count. A month billed again keeps its first.
  it('a month already over bills its own average: never billed, 100 every day, it bills 100 though 150 are active now, and its true-up adds nothing; this month bills today’s 150; voided and billed again, its first count; at 0 a ৳0 month, with a minimum the minimum (5a-4, SS-5a4.1)', async () => {
    const late = await school();
    const zero = await school();
    const floor = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const m1 = addMonths(thisMonth, -1);
      await listIn(tx, { CORE: 1000 });
      // late: 100 every day of m1, which no run billed; 50 more joined since (150 active now).
      // This month's 1st recorded at 60: a month priced by the year's rule (the lowest own
      // average of the months after it too) would bill 60 (the review of #221, round 2, nit 5).
      await studentsIn(tx, late, 150);
      await billedFromIn(tx, late, m1, { CORE: 1000 });
      await daysIn(tx, late, [...range(m1, monthEnd(m1), () => 100), [thisMonth, 60]]);
      // zero: none every day of m1, 30 now; floor: the same, with a ৳500 minimum.
      for (const t of [zero, floor]) {
        await studentsIn(tx, t, 30);
        await billedFromIn(tx, t, m1, { CORE: 1000 }, t === floor ? 50_000 : 0);
        await daysIn(
          tx,
          t,
          range(m1, monthEnd(m1), () => 0),
        );
      }
      await buttonIn(tx, m1);
      const first = (await billedIn(tx, late, m1))!;
      // This month's run: today's count, and m1's true-up (none: billed at its own average).
      await runFor(tx, thisMonth);
      const now = (await billedIn(tx, late, thisMonth))!;
      // m1 voided; its days rise to 200 since (rows only add); billed again: its first count.
      await voidIn(tx, first.id);
      await daysIn(
        tx,
        late,
        range(m1, monthEnd(m1), () => 200),
      );
      await buttonIn(tx, m1);
      const again = (await billedIn(tx, late, m1))!;
      const of = async (t: School) => ({
        invoices: await invoicesIn(tx, t),
        trueUps: await trueUpsIn(tx, t),
        ledger: await ledgerIn(tx, t),
      });
      return {
        m1,
        thisMonth,
        rules: [first.rule, now.rule, again.rule],
        late: await of(late),
        zero: await of(zero),
        floor: await of(floor),
      };
    });
    const { m1, thisMonth } = seen;
    const month = (start: string, students: number, extra: unknown[][] = []) => ({
      start,
      cycle: 'MONTHLY',
      total: Math.max(students * 1000, extra.length > 0 ? 50_000 : 0),
      lines: [['MODULE', 'CORE', students, students * 1000], ...extra],
    });
    expect(seen.rules).toEqual(['PERIOD_AVERAGE', 'INVOICE_DAY', 'PERIOD_AVERAGE']);
    expect(seen.late).toEqual({
      invoices: [month(m1, 100), month(thisMonth, 150)],
      trueUps: [],
      ledger: [
        [m1, 100, null],
        [thisMonth, 150, null],
      ],
    });
    // At 0 with no minimum: a ৳0 NO_STUDENTS month, as before; its true-up: none (its days are 0).
    expect(seen.zero).toEqual({
      invoices: [month(thisMonth, 30)],
      trueUps: [],
      ledger: [
        [m1, 0, 'NO_STUDENTS'],
        [thisMonth, 30, null],
      ],
    });
    // With a minimum: the minimum, as always.
    expect(seen.floor).toEqual({
      invoices: [
        month(m1, 0, [['MINIMUM', null, null, 50_000]]),
        month(thisMonth, 30, [['MINIMUM', null, null, 20_000]]),
      ],
      trueUps: [],
      ledger: [
        [m1, 0, null],
        [thisMonth, 30, null],
      ],
    });
  }, 120_000);

  // The review of #221, round 1, S2 (default, owner to confirm, 31 Dec 2026): `caught_up_by` was
  // set once and never cleared, so voiding the invoice that carried a month's catch-up lost it (a
  // ৳0 NO_STUDENTS month's true-up on this month's invoice, gone when that invoice was voided and
  // billed again). Since 5a-4 a VOID carrier's periods are gathered again by the next invoice
  // written, once; a PAID or ISSUED carrier keeps them.
  it('a void gives back the catch-up its invoice carried: a ৳0 month’s true-up on this month’s invoice, voided and billed again twice, is billed once, on the live one; the run, the sweep and the button add nothing; an ISSUED or PAID carrier keeps it, so next month’s invoice never takes it again (5a-4, SS-5a4.2)', async () => {
    const voided = await school();
    const issued = await school();
    const paid = await school();
    const all = [voided, issued, paid];
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const m1 = addMonths(thisMonth, -1);
      const next = addMonths(thisMonth, 1);
      await listIn(tx, { CORE: 1000 });
      for (const t of all) {
        await studentsIn(tx, t, 300);
        await billedFromIn(tx, t, m1, { CORE: 1000 });
        // m1 at ৳0 (NO_STUDENTS): its 1st at 0 when it is billed (the count the run on the 1st
        // took; the clock cannot move), 300 from the 2nd.
        await daysIn(tx, t, [[m1, 0]]);
      }
      await runFor(tx, m1);
      for (const t of all) {
        await daysIn(
          tx,
          t,
          range(plus(m1, 1), monthEnd(m1), () => 300),
        );
      }
      await runFor(tx, thisMonth); // 300 each, and m1's true-up
      // voided: its carrier voided and billed again by the button, twice.
      for (let k = 0; k < 2; k++) {
        await voidIn(tx, (await billedIn(tx, voided, thisMonth))!.id);
        await buttonIn(tx, thisMonth);
      }
      // The run, the sweep and the button on the same month: billed already.
      const run = await runFor(tx, thisMonth);
      await firstInvoicesIn(tx);
      const button = await buttonIn(tx, thisMonth);
      // paid: its carrier paid in full; issued: not paid. Next month's invoice, written early.
      const carrier = (await billedIn(tx, paid, thisMonth))!;
      await asPlatform(tx);
      await tx.$executeRaw`SELECT platform_record_payment(${carrier.id}::uuid, ${carrier.total}::int,
        'CASH', NULL, ${today}::date, '127.0.0.1')`;
      await runFor(tx, next);
      const of = async (t: School) => ({
        invoices: await invoicesIn(tx, t),
        trueUps: await trueUpsIn(tx, t),
        caughtUp: await caughtUpIn(tx, t),
      });
      return {
        m1,
        thisMonth,
        next,
        run,
        button,
        voided: await of(voided),
        issued: await of(issued),
        paid: await of(paid),
      };
    });
    const { m1, thisMonth, next } = seen;
    const n = daysOf(m1);
    const average = Math.ceil((300 * (n - 1)) / n);
    const trueUp = [thisMonth, m1, monthEnd(m1), average, average * 1000, average * 1000];
    const plain = (start: string) => ({
      start,
      cycle: 'MONTHLY',
      total: 300 * 1000,
      lines: [['MODULE', 'CORE', 300, 300 * 1000]],
    });
    const carrying = {
      start: thisMonth,
      cycle: 'MONTHLY',
      total: 300 * 1000 + average * 1000,
      lines: [
        ['MODULE', 'CORE', 300, 300 * 1000],
        ['CATCH_UP_STUDENTS', null, average, average * 1000],
      ],
    };
    expect(seen.run.skipped['exists']).toBeGreaterThanOrEqual(1);
    expect(seen.button.skipped['exists']).toBeGreaterThanOrEqual(1);
    for (const [name, status] of [
      ['voided', 'ISSUED'],
      ['issued', 'ISSUED'],
      ['paid', 'PAID'],
    ] as const) {
      expect(seen[name].invoices, name).toEqual([carrying, plain(next)]);
      expect(seen[name].trueUps, name).toEqual([trueUp]);
      expect(seen[name].caughtUp, name).toEqual([
        [m1, thisMonth, status],
        [thisMonth, null, null],
        [next, null, null],
      ]);
    }
  }, 120_000);

  // The same on two connections, committed (as unpaid-grace.test.ts's races: the db tests' billing
  // lock held for the whole window; the institute left platform-made with no plan and its
  // invoices void). A void of the invoice that carries a month's catch-up and the next run at
  // once: the run locks that ISSUED carrier after the institute, so it waits for the void and then
  // takes the catch-up, once. Then this month billed again for the institute and the admin's
  // button on it at once: the button waits for the institute's lock and finds it billed, so the
  // month and its catch-up are billed once. Then the lock order (the review of #221, round 2,
  // C6): a payment holds the institute (as billing_record_payment does first), the next run waits
  // for it, and the payment then locks the invoice carrying the catch-up: the run locks invoices
  // only after the institute, so neither is a deadlock's victim (40P01).
  it('two connections: a void and the next run at once, the run waits and carries the catch-up the void gave back; the month billed again and the button at once, billed once; a payment holding the institute, then its invoice, while the run waits: no deadlock (5a-4, SS-5a4.2)', async () => {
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
      { timeout: BILLING_RUN_TIMEOUT + 240_000 },
    );
    await holding;
    const signal = <T>() => {
      let set!: (v: T) => void;
      const p = new Promise<T>((r) => (set = r));
      return { p, set };
    };
    const pid = async (tx: TenantTx) =>
      (await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]!.pid;
    /** Until `waiter` waits on `holder`'s lock (or fails after 10 s). */
    const blockedBy = async (waiter: number, holder: number) => {
      for (let i = 0; ; i++) {
        const [w] = await owner.$queryRaw<{ waiting: boolean }[]>`
          SELECT ${holder}::int = ANY (pg_blocking_pids(${waiter}::int)) AS waiting`;
        if (w!.waiting) return;
        if (i > 400) throw new Error('it never waited');
        await new Promise((r) => setTimeout(r, 25));
      }
    };
    // On a failure, the holders commit and every transaction ends before the clean-up.
    const unblock: (() => void)[] = [];
    const pending: Promise<unknown>[] = [];
    /** `fn` in a transaction on `client` that is always rolled back; what `fn` returned. */
    const rolledBackOn = async <T>(client: PrismaClient, fn: (tx: TenantTx) => Promise<T>) => {
      let out: { v: T } | undefined;
      await client
        .$transaction(
          async (raw) => {
            out = { v: await fn(raw as unknown as TenantTx) };
            throw ROLLBACK;
          },
          { timeout: 120_000 },
        )
        .catch((error: unknown) => {
          if (error !== ROLLBACK) throw error;
        });
      return out!.v;
    };
    try {
      // Committed: self-serve from last month's 1st with 300 students; last month at ৳0 by its
      // first invoice (its 1st at 0 when billed), 300 from its 2nd; then its billing moved to this
      // month's 1st, whose first invoice bills 300 and last month's true-up.
      const setup = await owner.$transaction(
        async (raw) => {
          const tx = raw as unknown as TenantTx;
          const today = await todayOf(tx);
          const thisMonth = monthStart(today);
          const m1 = addMonths(thisMonth, -1);
          await studentsIn(tx, t, 300);
          await billedFromIn(tx, t, m1, { CORE: 1000 });
          await daysIn(tx, t, [[m1, 0]]);
          await firstFor(tx, t);
          await daysIn(
            tx,
            t,
            range(plus(m1, 1), monthEnd(m1), () => 300),
          );
          await planIn(tx, t.id, { prices: { CORE: 1000 }, billingStartsOn: thisMonth });
          await firstFor(tx, t);
          return { m1, thisMonth, carrier: (await billedIn(tx, t, thisMonth))!.id };
        },
        { timeout: 60_000 },
      );
      const { m1, thisMonth } = setup;
      const next = addMonths(thisMonth, 1);
      // 1. The void (committed) and the next month's run (rolled back) at once.
      const voidHolds = signal<number>();
      const commitVoid = signal<void>();
      unblock.push(() => commitVoid.set());
      const runStarted = signal<number>();
      const voiding = first.$transaction(
        async (raw) => {
          const tx = raw as unknown as TenantTx;
          await voidIn(tx, setup.carrier);
          voidHolds.set(await pid(tx));
          await commitVoid.p;
        },
        { timeout: 60_000 },
      );
      pending.push(voiding);
      const voidPid = await voidHolds.p;
      const running = rolledBackOn(second, async (tx) => {
        runStarted.set(await pid(tx));
        await runFor(tx, next); // waits for the void
        return { invoices: await invoicesIn(tx, t), trueUps: await trueUpsIn(tx, t) };
      });
      pending.push(running);
      await blockedBy(await runStarted.p, voidPid);
      commitVoid.set();
      await voiding;
      const raced = await running;
      // 2. This month billed again for the institute (committed) and the button (rolled back).
      const billHolds = signal<number>();
      const commitBill = signal<void>();
      unblock.push(() => commitBill.set());
      const buttonStarted = signal<number>();
      const billing = first.$transaction(
        async (raw) => {
          const tx = raw as unknown as TenantTx;
          await firstFor(tx, t);
          billHolds.set(await pid(tx));
          await commitBill.p;
        },
        { timeout: 60_000 },
      );
      pending.push(billing);
      const billPid = await billHolds.p;
      const pressing = rolledBackOn(second, async (tx) => {
        buttonStarted.set(await pid(tx));
        return buttonIn(tx, thisMonth); // waits for the institute's lock
      });
      pending.push(pressing);
      await blockedBy(await buttonStarted.p, billPid);
      commitBill.set();
      await billing;
      const button = await pressing;
      const after = await rolledBackOn(owner, async (tx) => ({
        invoices: await invoicesIn(tx, t),
        trueUps: await trueUpsIn(tx, t),
        caughtUp: await caughtUpIn(tx, t),
      }));
      // 3. A payment (rolled back) holds the institute; the next month's run (rolled back) waits
      // for it; then the payment locks this month's invoice, which carries last month's true-up.
      const payHolds = signal<number>();
      const payNow = signal<void>();
      unblock.push(() => payNow.set());
      const runAgain = signal<number>();
      const paying = rolledBackOn(first, async (tx) => {
        await asOwnerRole(tx, t.id);
        await tx.$executeRaw`SELECT 1 FROM tenants WHERE id = ${t.id}::uuid FOR NO KEY UPDATE`;
        payHolds.set(await pid(tx));
        await payNow.p;
        const today = await todayOf(tx);
        const carrier = (await billedIn(tx, t, thisMonth))!;
        await asPlatform(tx);
        await tx.$executeRaw`SELECT platform_record_payment(${carrier.id}::uuid,
          ${carrier.total}::int, 'CASH', NULL, ${today}::date, '127.0.0.1')`;
        await asOwnerRole(tx, t.id);
        const [row] = await tx.$queryRaw<{ status: string }[]>`
          SELECT status::text AS status FROM platform_invoices WHERE id = ${carrier.id}::uuid`;
        return row!.status;
      });
      pending.push(paying);
      const payPid = await payHolds.p;
      const runningAgain = rolledBackOn(second, async (tx) => {
        runAgain.set(await pid(tx));
        await runFor(tx, next); // waits for the institute
        return invoicesIn(tx, t);
      });
      pending.push(runningAgain);
      await blockedBy(await runAgain.p, payPid);
      payNow.set();
      const paid = await paying;
      const ranAfter = await runningAgain;
      const n = daysOf(m1);
      const average = Math.ceil((300 * (n - 1)) / n);
      const line = ['CATCH_UP_STUDENTS', null, average, average * 1000];
      // 1: the run waited for the void, then took last month's true-up, once.
      expect(raced.invoices).toEqual([
        {
          start: next,
          cycle: 'MONTHLY',
          total: 300 * 1000 + average * 1000,
          lines: [['MODULE', 'CORE', 300, 300 * 1000], line],
        },
      ]);
      expect(raced.trueUps).toEqual([
        [next, m1, monthEnd(m1), average, average * 1000, average * 1000],
      ]);
      // 2: billed once: the institute's own invoice, with the true-up; the button found it billed.
      expect(button.skipped['exists']).toBeGreaterThanOrEqual(1);
      expect(after.invoices).toEqual([
        {
          start: thisMonth,
          cycle: 'MONTHLY',
          total: 300 * 1000 + average * 1000,
          lines: [['MODULE', 'CORE', 300, 300 * 1000], line],
        },
      ]);
      expect(after.trueUps).toEqual([
        [thisMonth, m1, monthEnd(m1), average, average * 1000, average * 1000],
      ]);
      expect(after.caughtUp).toEqual([
        [m1, thisMonth, 'ISSUED'],
        [thisMonth, null, null],
      ]);
      // 3: the payment went through while the run waited, and the run then billed next month
      // (the true-up already carried by this month's invoice): no 40P01 on either side.
      expect(paid).toBe('PAID');
      expect(ranAfter).toEqual([
        {
          start: thisMonth,
          cycle: 'MONTHLY',
          total: 300 * 1000 + average * 1000,
          lines: [['MODULE', 'CORE', 300, 300 * 1000], line],
        },
        {
          start: next,
          cycle: 'MONTHLY',
          total: 300 * 1000,
          lines: [['MODULE', 'CORE', 300, 300 * 1000]],
        },
      ]);
    } finally {
      for (const go of unblock) go();
      await Promise.allSettled(pending);
      try {
        // Inert again for every other file: its live invoices void, no plan, platform-made.
        await owner.$transaction(async (raw) => {
          const tx = raw as unknown as TenantTx;
          await asOwnerRole(tx, t.id);
          const live = await tx.$queryRaw<{ id: string }[]>`
            SELECT id::text FROM platform_invoices
            WHERE tenant_id = ${t.id}::uuid AND status = 'ISSUED'`;
          for (const { id } of live) await voidIn(tx, id);
          await asPlatform(tx);
          await tx.$executeRaw`SELECT platform_set_plan(${t.id}::uuid, NULL, 'PER_STUDENT',
            ${JSON.stringify(zeroModulePrices())}::jsonb, 0::int, 0::int, NULL::uuid,
            NULL::timestamptz, 'MONTHLY', 0::int, 10::int, NULL::date, NULL::date, '127.0.0.1')`;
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

  // ─────────────────────────── The daily job (SS-5a2.2) ───────────────────────────

  // The job samples once a day (23:00 Dhaka, the API's scheduler; here fixed moments): one SAMPLE
  // row per institute and day, the level when it first runs; a rerun or a retry that day adds
  // nothing (a partial unique index). A day's count is the largest of its rows, as a day's setting
  // is its dearest: between samples the trigger adds a CHANGE row at each change that raises the
  // day (SS-5a2.10, below); these changes are out of its sight.
  it('the job records one sample a day, the level when it first runs; a rerun that day adds nothing; a day’s count is the largest of its rows', async () => {
    const t = await school();
    const u = await school();
    const seen = await rolledBack(async (tx) => {
      for (const s of [t, u]) {
        await selfServeIn(tx, s.id);
        await studentsIn(tx, s, 7);
      }
      // u: four away before the 10:30 sample, back before the 11:30 rerun.
      await statusOf(tx, u, 'INACTIVE', 'N', 1, 4);
      const first = await recordAt(tx, at('2027-03-10', '10:30'));
      await statusOf(tx, u, 'ACTIVE', 'N', 1, 4);
      await recordAt(tx, at('2027-03-10', '11:30'));
      // t: two changes' rows that day, one above the sample and one below it.
      await daysIn(tx, t, [
        ['2027-03-10', 9],
        ['2027-03-10', 2],
      ]);
      return {
        first,
        t: { days: await recordedIn(tx, t), rows: await rowsIn(tx, t) },
        u: { days: await recordedIn(tx, u), rows: await rowsIn(tx, u) },
      };
    });
    expect(seen.first.day).toBe('2027-03-10');
    expect(seen.first.institutes).toBeGreaterThanOrEqual(2);
    expect(seen.first.written).toBeGreaterThanOrEqual(2);
    // One sample each: the rerun added none (in use, the trigger records u's return as a change).
    expect(seen.u.rows).toEqual([['2027-03-10', 'SAMPLE', 3]]);
    expect(seen.u.days).toEqual([['2027-03-10', 3]]);
    expect(seen.t.rows).toEqual([
      ['2027-03-10', 'CHANGE', 2],
      ['2027-03-10', 'CHANGE', 9],
      ['2027-03-10', 'SAMPLE', 7],
    ]);
    expect(seen.t.days).toEqual([['2027-03-10', 9]]);
  });

  // The security scan of 30 Dec 2026: the job must never hold up the 06:00 month's run,
  // which locks each institute FOR NO KEY UPDATE (as every plan, module or status change does).
  it('the job takes no lock the month’s run waits on: it writes its own table only, and holds its institutes KEY SHARE (the foreign key) only', async () => {
    const t = await school();
    const added = await rolledBack(async (tx) => {
      await selfServeIn(tx, t.id);
      await studentsIn(tx, t, 2);
      const locks = async () => {
        const rows = await tx.$queryRaw<{ what: string }[]>`
          SELECT c.relname || ' ' || l.mode AS what
          FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
          WHERE l.pid = pg_backend_pid() AND l.locktype = 'relation' AND c.relkind = 'r'
            AND l.mode <> 'AccessShareLock'`;
        return rows.map((r) => r.what);
      };
      const before = new Set(await locks());
      await recordAt(tx, at('2027-03-10', '10:30'));
      return (await locks()).filter((w) => !before.has(w)).sort();
    });
    // Beyond what the test's own setup holds (its writes' foreign keys hold tenants RowShareLock
    // already): a write lock on its own table, and nothing on any other.
    expect(added).toEqual(['tenant_student_days RowExclusiveLock']);
    // A day's row holds its institute KEY SHARE (its foreign key's check), which FOR NO KEY UPDATE
    // does not wait on (FOR UPDATE, a key change or a delete, would): tried from a second
    // connection while the row is not committed.
    const second = ownerClient();
    try {
      let tried: { noKeyUpdate: string | null; update: string | null } | undefined;
      await owner
        .$transaction(async (a) => {
          await setSignedContext(a as unknown as TenantTx, { tenantId: t.id });
          await a.$executeRaw`
            INSERT INTO tenant_student_days (id, tenant_id, day, kind, active_students)
            VALUES (gen_random_uuid(), ${t.id}::uuid, '2027-03-11', 'SAMPLE', 1)`;
          const lockFor = (mode: string) =>
            second
              .$transaction(async (b) => {
                await setSignedContext(b as unknown as TenantTx, { tenantId: t.id });
                await b.$queryRawUnsafe(
                  `SELECT 1 FROM tenants WHERE id = '${t.id}' FOR ${mode} NOWAIT`,
                );
              })
              .then(
                () => null,
                (error: Error) => error.message,
              );
          tried = {
            noKeyUpdate: await lockFor('NO KEY UPDATE'),
            update: await lockFor('UPDATE'),
          };
          throw ROLLBACK;
        })
        .catch((error: unknown) => {
          if (error !== ROLLBACK) throw error;
        });
      expect(tried).toEqual({
        noKeyUpdate: null,
        update: expect.stringMatching(/could not obtain lock/),
      });
    } finally {
      await second.$disconnect();
    }
  });

  it('the job’s day is Asia/Dhaka’s at the UTC 18:00 edge, whatever the session’s time zone', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      await selfServeIn(tx, t.id);
      await studentsIn(tx, t, 2);
      await tx.$executeRaw`SET LOCAL TIME ZONE 'America/New_York'`;
      const before = await recordAt(tx, '2027-03-10T17:59:59Z');
      const after = await recordAt(tx, '2027-03-10T18:00:00Z');
      return { before: before.day, after: after.day, days: await recordedIn(tx, t) };
    });
    expect(seen).toEqual({
      before: '2027-03-10',
      after: '2027-03-11',
      days: [
        ['2027-03-10', 2],
        ['2027-03-11', 2],
      ],
    });
  });

  it('the job covers self-serve institutes in trial, active, suspended or read-only under a lapse or UNPAID; never a platform-made or deleted one, one an admin is closing, or one the purge began', async () => {
    const names = [
      'trial',
      'active',
      'suspended',
      'lapsed',
      'unpaid',
      'cancelled',
      'platformMade',
      'deleted',
      'adminExit',
      'adminArchived',
      'purging',
    ] as const;
    const made = Object.fromEntries(
      await Promise.all(names.map(async (n) => [n, await school()] as const)),
    ) as Record<(typeof names)[number], School>;
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const exitIn = async (
        t: School,
        kind: 'TRIAL_LAPSED' | 'UNPAID' | 'ADMIN',
        o: { archived?: boolean; cancelled?: boolean; deleted?: boolean } = {},
      ) => {
        await asOwnerRole(tx, t.id);
        const admin = session.adminId;
        await tx.$executeRaw`
          INSERT INTO tenant_exits (id, institute_id, requested_by, kind, reason, access_ends_on,
                                    export_until, delete_after, archived_at, previous_status,
                                    cancelled_at, cancelled_by, cancel_reason, deleted_at,
                                    deleted_by)
          VALUES (gen_random_uuid(), ${t.id}::uuid,
                  ${kind === 'ADMIN' ? admin : null}::uuid, ${kind}::exit_kind,
                  'Closed by the test.', ${today}::date, ${plus(today, 30)}::date,
                  ${plus(today, 30)}::date,
                  ${o.archived || o.deleted ? new Date() : null}::timestamptz,
                  ${o.archived || o.deleted ? 'ACTIVE' : null}::tenant_status,
                  ${o.cancelled ? new Date() : null}::timestamptz,
                  ${o.cancelled ? admin : null}::uuid,
                  ${o.cancelled ? 'Cancelled by the test.' : null},
                  ${o.deleted ? new Date() : null}::timestamptz, ${o.deleted ? admin : null}::uuid)`;
        if (o.archived || o.deleted) {
          await tx.$executeRaw`UPDATE tenants SET status = 'ARCHIVED' WHERE id = ${t.id}::uuid`;
        }
      };
      const statusIn = async (t: School, status: string) => {
        await asOwnerRole(tx, t.id);
        await tx.$executeRaw`
          UPDATE tenants SET status = ${status}::tenant_status WHERE id = ${t.id}::uuid`;
      };
      for (const n of names) {
        if (n !== 'platformMade') await selfServeIn(tx, made[n].id);
        await studentsIn(tx, made[n], 3);
      }
      await statusIn(made.trial, 'TRIAL');
      await statusIn(made.suspended, 'SUSPENDED');
      await statusIn(made.deleted, 'DELETED');
      await exitIn(made.lapsed, 'TRIAL_LAPSED', { archived: true });
      await exitIn(made.unpaid, 'UNPAID', { archived: true });
      await exitIn(made.cancelled, 'ADMIN', { cancelled: true });
      await exitIn(made.adminExit, 'ADMIN');
      await exitIn(made.adminArchived, 'ADMIN', { archived: true });
      await exitIn(made.purging, 'TRIAL_LAPSED', { deleted: true });
      await recordAt(tx, at('2027-03-10', '23:00'));
      const out: Record<string, unknown> = {};
      for (const n of names) out[n] = await recordedIn(tx, made[n]);
      return out;
    });
    const recorded = [['2027-03-10', 3]];
    expect(seen).toEqual({
      trial: recorded,
      active: recorded,
      suspended: recorded,
      lapsed: recorded,
      unpaid: recorded,
      cancelled: recorded,
      platformMade: [],
      deleted: [],
      adminExit: [],
      adminArchived: [],
      purging: [],
    });
  }, 60_000);

  it('the system function records today as SYSTEM with one audit row (STUDENT_DAYS); the job’s SQL needs READ COMMITTED', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await selfServeIn(tx, t.id);
      await studentsIn(tx, t, 4);
      await asSystem(tx);
      const [first] = await tx.$queryRaw<
        { v: { day: string; institutes: number; written: number } }[]
      >`
        SELECT platform_system_record_student_days() AS v`;
      const [second] = await tx.$queryRaw<{ v: { written: number } }[]>`
        SELECT platform_system_record_student_days() AS v`;
      await tx.$executeRaw`SET LOCAL ROLE NONE`;
      const audit = await tx.$queryRaw<
        {
          actor: string;
          admin_id: string | null;
          entity: string;
          details: Record<string, unknown>;
        }[]
      >`
        SELECT actor::text, admin_id::text, entity, details FROM platform_audit_logs
        WHERE action = 'STUDENT_DAYS_RECORD' AND created_at = now()::timestamptz(3)
        ORDER BY created_at`;
      return { today, first: first!.v, second: second!.v, audit, days: await recordedIn(tx, t) };
    });
    expect(seen.first.day).toBe(seen.today);
    expect(seen.first.written).toBeGreaterThanOrEqual(1);
    expect(seen.days).toEqual([[seen.today, 4]]);
    // Its audit row only when it wrote (a rerun that raised nothing writes none).
    expect(seen.audit).toHaveLength(seen.second.written > 0 ? 2 : 1);
    expect(seen.audit).toContainEqual({
      actor: 'SYSTEM',
      admin_id: null,
      entity: 'tenant_student_days',
      details: { ...seen.first, cause: 'STUDENT_DAYS' },
    });
    for (const level of ['RepeatableRead', 'Serializable'] as const) {
      for (const sql of [
        'SELECT platform_system_record_student_days()',
        'SELECT billing_record_student_days(now())',
      ]) {
        await expect(
          owner.$transaction(
            async (tx) => {
              await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
              await tx.$queryRawUnsafe(sql);
            },
            { isolationLevel: level },
          ),
          `${sql} at ${level}`,
        ).rejects.toThrow(/PLATFORM_READ_COMMITTED/);
      }
    }
  }, 60_000);

  it('only the platform login runs the job; no login writes the days itself; the institute reads its own', async () => {
    const t = await school();
    const other = await school();
    // The app login: neither function, and no write of its own (in its institute's context).
    for (const sql of [
      'SELECT platform_system_record_student_days()',
      'SELECT billing_record_student_days(now())',
    ]) {
      await expect(app.$queryRawUnsafe(sql), sql).rejects.toThrow(DENIED);
    }
    const viaApp = (sql: string) =>
      withTenant(app, t.id, (tx) => tx.$executeRawUnsafe(sql.replaceAll('$T', t.id)));
    for (const sql of [
      `INSERT INTO tenant_student_days (id, tenant_id, day, kind, active_students)
       VALUES (gen_random_uuid(), '$T', '2027-03-10', 'CHANGE', 1)`,
      `UPDATE tenant_student_days SET active_students = 0 WHERE tenant_id = '$T'`,
      `DELETE FROM tenant_student_days WHERE tenant_id = '$T'`,
    ]) {
      await expect(viaApp(sql), sql).rejects.toThrow(DENIED);
    }
    // The platform login: the system function only; no table right, nor the job's SQL.
    for (const sql of [
      `INSERT INTO tenant_student_days (id, tenant_id, day, kind, active_students)
       VALUES (gen_random_uuid(), '${t.id}', '2027-03-10', 'CHANGE', 1)`,
      'SELECT count(*) FROM tenant_student_days',
      'SELECT billing_record_student_days(now())',
    ]) {
      await expect(platform.$queryRawUnsafe(sql), sql).rejects.toThrow(DENIED);
    }
    // jantrik_platform (the definers) only inserts (the review of #217, round 1, S1: rows are never
    // updated, so no student write waits on another's): it changes no row, and deletes nothing. A
    // count is not negative, and an id is random (version 4): it never tells when a row was
    // written, though the institute reads its ids (the export orders by them).
    const refused = await rolledBack(async (tx) => {
      await daysIn(tx, t, [['2027-03-10', 3]]);
      await asSystem(tx);
      const out: (string | null)[] = [];
      for (const sql of [
        `UPDATE tenant_student_days SET day = '2027-03-11' WHERE tenant_id = '${t.id}'`,
        `UPDATE tenant_student_days SET tenant_id = '${other.id}' WHERE tenant_id = '${t.id}'`,
        `UPDATE tenant_student_days SET active_students = 9 WHERE tenant_id = '${t.id}'`,
        `UPDATE tenant_student_days SET kind = 'SAMPLE' WHERE tenant_id = '${t.id}'`,
        `DELETE FROM tenant_student_days WHERE tenant_id = '${t.id}'`,
        `INSERT INTO tenant_student_days (id, tenant_id, day, kind, active_students)
         VALUES (gen_random_uuid(), '${t.id}', '2027-03-10', 'CHANGE', -1)`,
        `INSERT INTO tenant_student_days (id, tenant_id, day, kind, active_students)
         VALUES ('01890a5d-ac96-774b-bcce-b302099a8057', '${t.id}', '2027-03-10', 'CHANGE', 1)`,
      ]) {
        out.push(await attempt(tx, () => tx.$executeRawUnsafe(sql)));
      }
      return out;
    });
    expect(refused).toEqual([
      expect.stringMatching(DENIED),
      expect.stringMatching(DENIED),
      expect.stringMatching(DENIED),
      expect.stringMatching(DENIED),
      expect.stringMatching(DENIED),
      expect.stringMatching(/tenant_student_days_students/),
      expect.stringMatching(/tenant_student_days_random_id/),
    ]);
    // The institute reads its own past days only (the app login in its context, as GET /billing
    // and the export): one committed past day each for these two platform-made institutes, and
    // today for the first (harmless: no run bills a platform-made institute by its days, and
    // neither the job nor the trigger writes one).
    const today = await rolledBack(todayOf);
    for (const [s, day, n] of [
      [t, '2026-03-10', 3],
      [t, today, 5],
      [other, '2026-03-10', 9],
    ] as const) {
      await owner.$transaction(async (tx) => {
        await setSignedContext(tx as unknown as TenantTx, { tenantId: s.id });
        await tx.$executeRaw`
          INSERT INTO tenant_student_days (id, tenant_id, day, kind, active_students)
          VALUES (gen_random_uuid(), ${s.id}::uuid, ${day}::date, 'CHANGE', ${n}::int)`;
      });
    }
    const byApp = await withTenant(app, t.id, async (tx) => {
      // "Today" as the read sees it (its transaction's Dhaka date, as the policy's): if Dhaka's
      // midnight fell after the rows were written, the row written for "today" is yesterday's
      // now, and the institute sees it (the review of #217, round 2, nit 6).
      const [read] = await tx.$queryRaw<{ today: string }[]>`
        SELECT ((now() AT TIME ZONE 'Asia/Dhaka')::date)::text AS today`;
      const readToday = read!.today;
      const own = await tx.$queryRaw<{ tenant_id: string; day: string; n: number }[]>`
        SELECT tenant_id::text, day::text, active_students AS n FROM tenant_student_days
        WHERE tenant_id IN (${t.id}::uuid, ${other.id}::uuid) ORDER BY day`;
      const [avg] = await tx.$queryRaw<{ mine: number; theirs: number }[]>`
        SELECT billing_average_students(${t.id}::uuid, '2026-03-10', '2026-03-10') AS mine,
               billing_average_students(${other.id}::uuid, '2026-03-10', '2026-03-10') AS theirs`;
      // When a count was taken, and whether by a change or the job's sample, are not the
      // institute's to see (the fourth security scan; the review of #217, round 1, S1); its ids
      // are random (version 4), with no time in them.
      const hidden: (string | null)[] = [];
      for (const col of ['created_at', 'kind', 'recorded_at']) {
        hidden.push(
          await attempt(tx, () => tx.$queryRawUnsafe(`SELECT ${col} FROM tenant_student_days`)),
        );
      }
      const versions = await tx.$queryRaw<{ v: string }[]>`
        SELECT DISTINCT substr(id::text, 15, 1) AS v FROM tenant_student_days`;
      return { own, avg: avg!, hidden, versions: versions.map((r) => r.v), readToday };
    });
    // Not today's row (still moving), nor another institute's.
    expect(byApp.own).toEqual([
      { tenant_id: t.id, day: '2026-03-10', n: 3 },
      ...(today < byApp.readToday ? [{ tenant_id: t.id, day: today, n: 5 }] : []),
    ]);
    // Another institute's days and students are not the app's to see: its "average" is 0.
    expect(byApp.avg).toEqual({ mine: 3, theirs: 0 });
    expect(byApp.hidden).toEqual([
      expect.stringMatching(DENIED),
      expect.stringMatching(DENIED),
      // No such column: a row is never rewritten, so its write time is created_at alone.
      expect.stringMatching(/column "recorded_at" does not exist/),
    ]);
    expect(byApp.versions).toEqual(['4']);
    // The platform's definers see every day, today's too.
    const all = await rolledBack(async (tx) => {
      await asSystem(tx);
      return tx.$queryRaw<{ day: string }[]>`
        SELECT day::text FROM tenant_student_days WHERE tenant_id = ${t.id}::uuid ORDER BY day`;
    });
    expect(all.map((r) => r.day)).toEqual(['2026-03-10', today]);
  });

  it('the days are Jantrik’s accounts of the institute in its exit (JANTRIK_ACCOUNTS), as the ledger, without the times or the kind of a count', () => {
    expect(EXIT_TABLES['tenant_student_days']?.class).toBe(
      EXIT_TABLES['tenant_billing_periods']?.class,
    );
    expect(EXIT_TABLES['tenant_student_days']).toEqual({
      class: 'JANTRIK_ACCOUNTS',
      exclude: {
        kind: expect.any(String),
        created_at: expect.any(String),
      },
    });
  });

  // ─────────────────────────── The trigger (SS-5a2.10) ───────────────────────────

  // The fourth security scan of 30 Dec 2026 (default, owner to confirm): any sample can be
  // planned around (a fixed time, or one an owner sees has run), so each change of an institute's
  // active students (ACTIVE and not deleted) records today, in Asia/Dhaka, at the larger of its
  // count just before and just after the change, when that raises the day: statement triggers on
  // students, one each for INSERT, UPDATE and DELETE (transition tables allow one event each).
  // The daily job records the level of a day with no change.

  it('students switched off and on again within a day: the day keeps the full count, whatever the sample time', async () => {
    const t = await school();
    const u = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await selfServeIn(tx, t.id);
      await studentsIn(tx, t, 10, 'N', true);
      const added = await recordedIn(tx, t);
      // Four away, one deleted (leaving "ACTIVE and not deleted" too).
      await statusOf(tx, t, 'INACTIVE', 'N', 1, 4, true);
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`
        UPDATE students SET deleted_at = now()
        WHERE tenant_id = ${t.id}::uuid AND student_code = 'N-5'`;
      await commitPoint(tx);
      const off = await recordedIn(tx, t);
      // The sample finds 5 and keeps the day's 10, at any time of the day.
      for (const time of ['00:05', '12:00', '23:00']) await recordAt(tx, at(today, time));
      const sampled = await recordedIn(tx, t);
      await statusOf(tx, t, 'ACTIVE', 'N', 1, 4, true);
      const back = await recordedIn(tx, t);
      // u: yesterday's 8; today's first change is a drop, and today keeps the 8 it had before.
      await selfServeIn(tx, u.id);
      await studentsIn(tx, u, 8);
      await daysIn(tx, u, [[plus(today, -1), 8]]);
      await statusOf(tx, u, 'INACTIVE', 'N', 1, 3, true);
      return { today, added, off, sampled, back, u: await recordedIn(tx, u) };
    });
    expect(seen.added).toEqual([[seen.today, 10]]);
    expect(seen.off).toEqual([[seen.today, 10]]);
    expect(seen.sampled).toEqual([[seen.today, 10]]);
    expect(seen.back).toEqual([[seen.today, 10]]);
    expect(seen.u).toEqual([
      [plus(seen.today, -1), 8],
      [seen.today, 8],
    ]);
  });

  it('a graduation, 500 → 400: the day records 500, and the next day’s sample 400', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await selfServeIn(tx, t.id);
      await studentsIn(tx, t, 500, 'N', true);
      await statusOf(tx, t, 'GRADUATED', 'N', 1, 100, true);
      const graduated = await recordedIn(tx, t);
      await recordAt(tx, at(plus(today, 1), '23:00'));
      return { today, graduated, next: await recordedIn(tx, t) };
    });
    expect(seen.graduated).toEqual([[seen.today, 500]]);
    expect(seen.next).toEqual([
      [seen.today, 500],
      [plus(seen.today, 1), 400],
    ]);
  });

  // Since 5a-5 a statement counts nothing: it adds its change to the transaction's tally, and the
  // commit counts each institute once, however many statements changed it.
  it('a change of another column, or between two statuses that are not active, writes nothing; a status change counts the students once, at its commit (5a-5)', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      await selfServeIn(tx, t.id);
      await studentsIn(tx, t, 6);
      await statusOf(tx, t, 'INACTIVE', 'N', 1, 1);
      await asOwnerRole(tx, t.id);
      // Each statement's scans of students, so far in this transaction.
      const scans = async () => {
        const [row] = await tx.$queryRaw<{ n: number }[]>`
          SELECT (coalesce(seq_scan, 0) + coalesce(idx_scan, 0))::int AS n
          FROM pg_stat_xact_user_tables WHERE relid = 'public.students'::regclass`;
        return row!.n;
      };
      const s0 = await scans();
      await tx.$executeRaw`
        UPDATE students SET name_en = 'Renamed', present_address = 'Elsewhere'
        WHERE tenant_id = ${t.id}::uuid AND student_code = 'N-2'`;
      const s1 = await scans();
      await tx.$executeRaw`
        UPDATE students SET status = 'DROPPED_OUT'
        WHERE tenant_id = ${t.id}::uuid AND student_code = 'N-1'`;
      const s2 = await scans();
      await commitPoint(tx);
      const s3 = await scans();
      const quiet = await recordedIn(tx, t);
      await asOwnerRole(tx, t.id);
      const s4 = await scans();
      await tx.$executeRaw`
        UPDATE students SET status = 'INACTIVE'
        WHERE tenant_id = ${t.id}::uuid AND student_code = 'N-2'`;
      const s5 = await scans();
      await tx.$executeRaw`
        UPDATE students SET status = 'INACTIVE'
        WHERE tenant_id = ${t.id}::uuid AND student_code = 'N-3'`;
      const s6 = await scans();
      await commitPoint(tx);
      const s7 = await scans();
      return {
        quiet,
        rows: await recordedIn(tx, t),
        today: await todayOf(tx),
        other: s1 - s0,
        notActive: s2 - s1,
        quietCommit: s3 - s2,
        status: [s5 - s4, s6 - s5],
        commit: s7 - s6,
      };
    });
    expect(seen.quiet).toEqual([]);
    // Each statement's own lookup of its row, nothing more: no count while the transaction runs.
    expect(seen.other).toBe(1);
    expect(seen.notActive).toBe(1);
    expect(seen.status).toEqual([1, 1]);
    // A commit with no change of the active students counts nothing; one with two status changes
    // counts the students once, and records the count before them (5).
    expect(seen.quietCommit).toBe(0);
    expect(seen.commit).toBe(1);
    expect(seen.rows).toEqual([[seen.today, 5]]);
  });

  // Since 5a-5 the trigger's tally of a transaction's change (billing_student_tallies) is what its
  // commit records the count before the change from: no login reads or writes it, so no SQL in
  // the transaction can forge it (a setting could be set by any).
  it('the institute’s login can neither run the triggers’ functions, change its origin, nor write the days or the tally; neither can the platform’s (5a-5)', async () => {
    const t = await school();
    const xact = 'pg_current_xact_id()::text::bigint';
    const byApp = await withTenant(app, t.id, async (tx) => {
      const out: (string | null)[] = [];
      for (const sql of [
        'SELECT billing_students_changed()',
        'SELECT billing_student_days_commit()',
        'SELECT billing_tenants_origin_changed()',
        `UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = '${t.id}'`,
        `SELECT billing_add_student_day(gen_random_uuid(), current_date, 'CHANGE', 1)`,
        `INSERT INTO tenant_student_days (id, tenant_id, day, kind, active_students)
         VALUES (gen_random_uuid(), '${t.id}', current_date, 'CHANGE', 1)`,
        `UPDATE tenant_student_days SET active_students = 1000 WHERE tenant_id = '${t.id}'`,
        'SELECT 1 FROM billing_student_tallies',
        `INSERT INTO billing_student_tallies (xact_id, institute_id, net)
         VALUES (${xact}, '${t.id}', 1000)`,
        `UPDATE billing_student_tallies SET net = 1000 WHERE institute_id = '${t.id}'`,
        `DELETE FROM billing_student_tallies WHERE xact_id = ${xact}`,
      ]) {
        out.push(await attempt(tx, () => tx.$queryRawUnsafe(sql)));
      }
      return out;
    });
    expect(byApp).toEqual(byApp.map(() => expect.stringMatching(DENIED)));
    for (const sql of [
      'SELECT billing_students_changed()',
      'SELECT billing_student_days_commit()',
      'SELECT billing_tenants_origin_changed()',
      `SELECT billing_add_student_day(gen_random_uuid(), current_date, 'CHANGE', 1)`,
      'SELECT 1 FROM billing_student_tallies',
    ]) {
      await expect(platform.$queryRawUnsafe(sql), sql).rejects.toThrow(DENIED);
    }
  });

  // A delete of students goes through the same function (the review of #217, round 1, N6): the
  // app login may delete students, and "no code path deletes one" is no rule the database keeps.
  // Before = after + the deleted rows that were ACTIVE and not deleted.
  it('a delete of active students records the count before it (AFTER DELETE, the same function); a delete of inactive or soft-deleted ones writes nothing', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await selfServeIn(tx, t.id);
      // 10 students, two of them inactive and one soft-deleted: 7 active, no row today.
      await studentsIn(tx, t, 10);
      await statusOf(tx, t, 'INACTIVE', 'N', 9, 10);
      await unseen(tx, t, async () => {
        await asOwnerRole(tx, t.id);
        await tx.$executeRaw`
          UPDATE students SET deleted_at = now()
          WHERE tenant_id = ${t.id}::uuid AND student_code = 'N-8'`;
      });
      // One statement each, in the institute's context (the owner role here; the app login's
      // DELETE fires the same trigger), each committed.
      const deleteIn = async (codes: string[]) => {
        await asOwnerRole(tx, t.id);
        const deleted = await tx.$executeRaw`
          DELETE FROM students WHERE tenant_id = ${t.id}::uuid AND student_code = ANY (${codes})`;
        await commitPoint(tx);
        return deleted;
      };
      const quiet = await deleteIn(['N-8', 'N-9', 'N-10']);
      const afterQuiet = await recordedIn(tx, t);
      const active = await deleteIn(['N-1', 'N-2', 'N-3']);
      return { today, quiet, afterQuiet, active, days: await recordedIn(tx, t) };
    });
    expect(seen.quiet).toBe(3);
    expect(seen.afterQuiet).toEqual([]);
    expect(seen.active).toBe(3);
    expect(seen.days).toEqual([[seen.today, 7]]);
  });

  it('an institute whose leaving has started gets no row from its students’ changes, and a purge’s delete of students writes none (the DELETE trigger skips it)', async () => {
    const closing = await school();
    const purging = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const yesterday = plus(today, -1);
      for (const s of [closing, purging]) {
        await selfServeIn(tx, s.id);
        await studentsIn(tx, s, 5);
        await daysIn(tx, s, [[yesterday, 5]]);
      }
      // An admin's exit (its leaving starts when it is recorded), and a lapse the purge began.
      for (const [s, kind, deleted] of [
        [closing, 'ADMIN', false],
        [purging, 'TRIAL_LAPSED', true],
      ] as const) {
        await asOwnerRole(tx, s.id);
        await tx.$executeRaw`
          INSERT INTO tenant_exits (id, institute_id, requested_by, kind, reason, access_ends_on,
                                    export_until, delete_after, archived_at, previous_status,
                                    deleted_at, deleted_by)
          VALUES (gen_random_uuid(), ${s.id}::uuid,
                  ${kind === 'ADMIN' ? session.adminId : null}::uuid, ${kind}::exit_kind,
                  'Closed by the test.', ${today}::date, ${plus(today, 30)}::date,
                  ${plus(today, 30)}::date, ${deleted ? new Date() : null}::timestamptz,
                  ${deleted ? 'ACTIVE' : null}::tenant_status,
                  ${deleted ? new Date() : null}::timestamptz,
                  ${deleted ? session.adminId : null}::uuid)`;
        if (deleted) {
          await tx.$executeRaw`UPDATE tenants SET status = 'ARCHIVED' WHERE id = ${s.id}::uuid`;
        }
        await studentsIn(tx, s, 3, 'M', true);
        await statusOf(tx, s, 'INACTIVE', 'N', 1, 5, true);
      }
      // The purge deletes the students (the owner role in the institute's context), and commits.
      await asOwnerRole(tx, purging.id);
      const deleted = await tx.$executeRaw`
        DELETE FROM students WHERE tenant_id = ${purging.id}::uuid`;
      await commitPoint(tx);
      return {
        yesterday,
        deleted,
        closing: await recordedIn(tx, closing),
        purging: await recordedIn(tx, purging),
      };
    });
    expect(seen.deleted).toBe(8);
    expect(seen.closing).toEqual([[seen.yesterday, 5]]);
    expect(seen.purging).toEqual([[seen.yesterday, 5]]);
  });

  it('no platform or system path writes students: the platform’s role and login cannot, so every change is made in its institute’s context, and the trigger takes the institute from the rows', async () => {
    const t = await school();
    const u = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      for (const s of [t, u]) await selfServeIn(tx, s.id);
      await asSystem(tx);
      const refused: (string | null)[] = [];
      for (const sql of [
        `INSERT INTO students (id, tenant_id, student_code) VALUES (gen_random_uuid(), '${t.id}', 'X-1')`,
        `UPDATE students SET status = 'INACTIVE' WHERE tenant_id = '${t.id}'`,
      ]) {
        refused.push(await attempt(tx, () => tx.$executeRawUnsafe(sql)));
      }
      // Two institutes' changes in one transaction, each in its own context: each its own row.
      await studentsIn(tx, t, 4, 'N', true);
      await studentsIn(tx, u, 9, 'N', true);
      await statusOf(tx, t, 'INACTIVE', 'N', 1, 4, true);
      return { today, refused, t: await recordedIn(tx, t), u: await recordedIn(tx, u) };
    });
    expect(seen.refused).toEqual([expect.stringMatching(DENIED), expect.stringMatching(DENIED)]);
    await expect(
      platform.$executeRawUnsafe(
        `UPDATE students SET status = 'INACTIVE' WHERE tenant_id = '${t.id}'`,
      ),
    ).rejects.toThrow(DENIED);
    expect(seen.t).toEqual([[seen.today, 4]]);
    expect(seen.u).toEqual([[seen.today, 9]]);
  });

  // The review of #217, round 1 (S1): a day was one row, which each raise updated and held until
  // its commit. An import chunk (admit(): the section FOR UPDATE, then the student, which raised
  // the day) and a recycle-bin restore (takeSeat: the section FOR UPDATE, then the student) then
  // deadlocked: the import's first row held the day, the restore held the section and waited for
  // the day, the import's next row waited for the section. Each change now inserts its own row,
  // so a student write never waits on another's billing row. Two connections on a committed
  // self-serve institute (its writes rolled back; the institute is made platform-made again
  // after); the second's lock_timeout turns any wait into an error. Since 5a-5 a change records at
  // its commit, under the institute's lock, the last lock its transaction takes: here the restore
  // commits (a commit point) while the import is still open, holding no such lock.
  describe('two student writes at once (the review of #217, round 1, S1)', () => {
    let t: School;
    let sectionId: string;
    let second: PrismaClient;

    beforeAll(async () => {
      t = await school();
      sectionId = await withTenant(app, t.id, async (tx) => {
        const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
        const cls = await tx.classLevel.findFirstOrThrow({ orderBy: { sortOrder: 'asc' } });
        const section = await tx.section.create({
          data: { tenantId: t.id, academicYearId: year.id, classLevelId: cls.id, name: 'ক' },
        });
        return section.id;
      });
      // Self-serve since before the tests (a test's history: its flip is no mark, `forgetTally`).
      await withTenant(owner, t.id, async (tx) => {
        await tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${t.id}::uuid`;
        await forgetTally(tx, t.id);
      });
      second = ownerClient();
    });

    afterAll(async () => {
      await withTenant(
        owner,
        t.id,
        (tx) => tx.$executeRaw`UPDATE tenants SET origin = 'PLATFORM' WHERE id = ${t.id}::uuid`,
      );
      await second.$disconnect();
    });

    /** One student, ACTIVE, in its own statement (the owner role in the institute's context). */
    const admit = (tx: TenantTx, code: string) => tx.$executeRaw`
      INSERT INTO students (id, tenant_id, student_code, name_en)
      VALUES (gen_random_uuid(), ${t.id}::uuid, ${code}, ${code})`;
    const lockSection = (tx: TenantTx, wait: 'WAIT' | 'NOWAIT') =>
      tx.$queryRawUnsafe(
        `SELECT 1 FROM sections WHERE id = '${sectionId}' FOR UPDATE${wait === 'NOWAIT' ? ' NOWAIT' : ''}`,
      );
    /**
     * `first` in an open transaction, then `then` on a second connection (lock_timeout 2 s), then
     * `after` back on the first; both rolled back. What each raised, or null.
     */
    const twoWriters = async (
      first: (a: TenantTx) => Promise<unknown>,
      then: (b: TenantTx) => Promise<unknown>,
      after: (a: TenantTx) => Promise<unknown> = () => Promise.resolve(),
    ) => {
      const out: { second: string | null; after: string | null; rows: unknown[] } = {
        second: null,
        after: null,
        rows: [],
      };
      await owner
        .$transaction(
          async (a) => {
            const x = a as unknown as TenantTx;
            await setSignedContext(x, { tenantId: t.id });
            await first(x);
            out.second = await second
              .$transaction(async (b) => {
                const y = b as unknown as TenantTx;
                await setSignedContext(y, { tenantId: t.id });
                await y.$executeRaw`SET LOCAL lock_timeout = '2s'`;
                await then(y);
                await commitPoint(y);
                // Its own change's row (the first's is not committed, so not seen here).
                out.rows = await y.$queryRaw`
                  SELECT kind::text, active_students AS n FROM tenant_student_days
                  WHERE tenant_id = ${t.id}::uuid AND kind = 'CHANGE'
                    AND day = (now() AT TIME ZONE 'Asia/Dhaka')::date
                  ORDER BY active_students`;
                throw ROLLBACK;
              })
              .then(
                () => null,
                (error: unknown) => (error === ROLLBACK ? null : (error as Error).message),
              );
            out.after = await after(x).then(
              () => null,
              (error: Error) => error.message,
            );
            throw ROLLBACK;
          },
          { timeout: 30_000 },
        )
        .catch((error: unknown) => {
          if (error !== ROLLBACK) throw error;
        });
      return out;
    };

    it('an import’s row and a restore that lock one section in turn: the restore records its change without waiting, and the import goes on (no deadlock)', async () => {
      const seen = await twoWriters(
        // The import's row 1, in another section (or none): the student, and the day it raises.
        (x) => admit(x, 'S1-IMPORT-1'),
        // The restore: takeSeat locks the section, then the student comes back (an insert here:
        // the same trigger, the same day).
        async (y) => {
          await lockSection(y, 'WAIT');
          await admit(y, 'S1-RESTORED');
        },
        // The import's row 2 locks the section (the restore is done).
        (x) => lockSection(x, 'NOWAIT'),
      );
      expect(seen.second).toBeNull();
      expect(seen.after).toBeNull();
      // The restore's own change, recorded beside the import's.
      expect(seen.rows).toEqual([{ kind: 'CHANGE', n: 1 }]);
    });

    it('two single-student inserts at once in one institute: neither waits on the other’s day', async () => {
      const seen = await twoWriters(
        (x) => admit(x, 'S1-A'),
        (y) => admit(y, 'S1-B'),
      );
      expect(seen.second).toBeNull();
      expect(seen.rows).toEqual([{ kind: 'CHANGE', n: 1 }]);
    });
  });

  // The cost the trigger adds to the app's own writes (the review of #217, round 1, N1): the app
  // writes one student per statement, so 1,000 one-row inserts, each its own statement (a DO loop:
  // no client round trip in the time), in an institute of 3,000 students, self-serve (the trigger
  // counts its students and adds a row) against platform-made (it stops at the cover check);
  // interleaved in four rounds of 250, so a drift falls on both. Each insert raises the day by
  // one, so each adds one CHANGE row (the row growth: one per admission that raises the day), and
  // the day's count is 4,000. Measured on a developer PC (30 Dec 2026, five runs): 1.17–1.26 ms a
  // write self-serve, 0.36–0.42 ms platform-made, so the trigger adds about 0.8 ms a write at
  // 3,000–4,000 students (0.35–0.42 ms at 300–1,300: most of it is the count of the institute's
  // students, students_tenant_id_status_idx). The bound is generous, for CI.
  // Since 5a-5 the count is taken at the commit: each insert here is followed by its commit point,
  // as each admission is its own request. With real commits, each insert its own transaction
  // (31 Dec 2026, seven runs interleaved with 5a-2's trigger, and three with none; SS-5a2.10):
  // 1.86–2.25 ms a write self-serve (5a-2's: 1.67–2.02), 0.31–0.42 ms platform-made (0.82–0.97),
  // 0.22–0.29 ms with no trigger.
  it('1,000 one-row inserts in an institute of 3,000 students: the trigger’s cost per write, and one row each', async () => {
    const t = await school();
    const p = await school();
    const seen = await rolledBack(async (tx) => {
      await selfServeIn(tx, t.id);
      await studentsIn(tx, t, 3000, 'B');
      await studentsIn(tx, p, 3000, 'B');
      const ms = { selfServe: 0, platformMade: 0 };
      for (let round = 0; round < 4; round++) {
        for (const [name, s] of [
          ['selfServe', t],
          ['platformMade', p],
        ] as const) {
          await asOwnerRole(tx, s.id);
          const start = performance.now();
          await tx.$executeRawUnsafe(`
            DO $$ BEGIN
              FOR i IN ${round * 250 + 1}..${round * 250 + 250} LOOP
                INSERT INTO students (id, tenant_id, student_code, name_en)
                VALUES (gen_random_uuid(), app_current_tenant_id(), 'W-' || i, 'Student ' || i);
                SET CONSTRAINTS public.billing_student_tallies_commit IMMEDIATE;
                SET CONSTRAINTS public.billing_student_tallies_commit DEFERRED;
              END LOOP;
            END $$`);
          ms[name] += performance.now() - start;
        }
      }
      const today = await todayOf(tx);
      await asOwnerRole(tx, t.id);
      const [rows] = await tx.$queryRaw<{ change: number; other: number; top: number }[]>`
        SELECT count(*) FILTER (WHERE kind = 'CHANGE' AND day = ${today}::date)::int AS change,
               count(*) FILTER (WHERE kind <> 'CHANGE' OR day <> ${today}::date)::int AS other,
               max(active_students) AS top
        FROM tenant_student_days WHERE tenant_id = ${t.id}::uuid`;
      // The two reads each write and each day of the billing make: one step of the days' index
      // (tenant_id, day, active_students), never a scan of the institute's rows. Whether the
      // index can serve them, not what the planner picks on a table without statistics: scans of
      // the table are switched off for this transaction (the review of #217, round 2, nit 5).
      await asSystem(tx);
      await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
      await tx.$executeRawUnsafe('SET LOCAL enable_bitmapscan = off');
      const plans: string[] = [];
      for (const q of [
        `SELECT r.active_students FROM tenant_student_days r
         WHERE r.tenant_id = '${t.id}' AND r.day <= '${today}'
         ORDER BY r.day DESC, r.active_students DESC LIMIT 1`,
        `SELECT EXISTS (SELECT 1 FROM tenant_student_days d WHERE d.tenant_id = '${t.id}'
                        AND d.day = '${today}' AND d.active_students >= 3999)`,
      ]) {
        const plan = await tx.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(`EXPLAIN ${q}`);
        plans.push(plan.map((l) => l['QUERY PLAN']).join('\n'));
      }
      return {
        perWrite: { selfServe: ms.selfServe / 1000, platformMade: ms.platformMade / 1000 },
        rows,
        plans,
        platformRows: await recordedIn(tx, p),
      };
    });
    expect(seen.rows).toEqual({ change: 1000, other: 0, top: 4000 });
    expect(seen.platformRows).toEqual([]);
    for (const plan of seen.plans) {
      expect(plan).toMatch(
        /Index (Only )?Scan (Backward )?using tenant_student_days_tenant_id_day_active_students_idx/,
      );
    }
    expect(seen.perWrite.selfServe).toBeLessThan(25);
    expect(seen.perWrite.platformMade).toBeLessThan(25);
  }, 120_000);

  // ─────────────────────────── The count at commit (5a-5) ───────────────────────────

  // The owner's decision of 31 Dec 2026, word for word: "Two student changes at the same instant:
  // yes, fix it in its own small PR." (the review of #217, round 1, M1). Until 5a-5 each statement
  // recorded the larger of the count before and after it as its own transaction saw it, without
  // another's uncommitted rows: one switching 100 off while another added 100, both from N,
  // recorded N and N + 100, though the committed levels were N, N − 100 and N. Now a statement
  // adds its change to its transaction's tally (billing_student_tallies, which no login reads or
  // writes), and the commit (a deferred constraint trigger) takes the lock of each institute it
  // changed, in one order, counts its students in a new statement (every commit before the lock,
  // and its own), and records the larger of that and that less its own change: the level just
  // before its commit and the level its commit makes, between which no other commit of the
  // institute can come.

  it('one transaction that switches 100 off and on again records the level it started at; a 1,000-row import in one transaction writes one row (5a-5)', async () => {
    const t = await school();
    const u = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      for (const s of [t, u]) {
        await selfServeIn(tx, s.id);
        await studentsIn(tx, s, 300);
      }
      // t: 100 off, then on again, two statements of one transaction, then its commit.
      await asOwnerRole(tx, t.id);
      for (const status of ['INACTIVE', 'ACTIVE'] as const) {
        await tx.$executeRaw`
          UPDATE students SET status = ${status}::student_status
          WHERE tenant_id = ${t.id}::uuid AND student_code IN (
            SELECT 'N-' || n FROM generate_series(1, 100) AS n)`;
      }
      await commitPoint(tx);
      // u: an import of 1,000 students, one statement each, in one transaction.
      await asOwnerRole(tx, u.id);
      await tx.$executeRawUnsafe(`
        DO $$ BEGIN
          FOR i IN 1..1000 LOOP
            INSERT INTO students (id, tenant_id, student_code, name_en)
            VALUES (gen_random_uuid(), app_current_tenant_id(), 'I-' || i, 'Student ' || i);
          END LOOP;
        END $$`);
      await commitPoint(tx);
      return { today, t: await rowsIn(tx, t), u: await rowsIn(tx, u) };
    });
    expect(seen.t).toEqual([[seen.today, 'CHANGE', 300]]);
    expect(seen.u).toEqual([[seen.today, 'CHANGE', 1300]]);
  });

  // SET CONSTRAINTS is any login's to run: firing the commit trigger early records each change as
  // its statement ends (its tally's row is written inside the statement, so its event is queued
  // then), and the institute's lock is then held to the end. Nothing is lost either way.
  it('SET CONSTRAINTS, which any login may run, loses no change: fired early, each statement records as it ends; deferred again, the commit records the rest (5a-5)', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await selfServeIn(tx, t.id);
      await studentsIn(tx, t, 50);
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
      await tx.$executeRaw`
        INSERT INTO students (id, tenant_id, student_code, name_en)
        SELECT gen_random_uuid(), ${t.id}::uuid, 'J-' || n, 'Student ' || n
        FROM generate_series(1, 10) AS n`;
      const early = await rowsIn(tx, t);
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`SET CONSTRAINTS ALL DEFERRED`;
      await tx.$executeRaw`
        UPDATE students SET status = 'INACTIVE'
        WHERE tenant_id = ${t.id}::uuid AND student_code IN (
          SELECT 'N-' || n FROM generate_series(1, 30) AS n)`;
      await tx.$executeRaw`
        INSERT INTO students (id, tenant_id, student_code, name_en)
        SELECT gen_random_uuid(), ${t.id}::uuid, 'K-' || n, 'Student ' || n
        FROM generate_series(1, 40) AS n`;
      const deferred = await rowsIn(tx, t);
      await commitPoint(tx);
      return { today, early, deferred, rows: await rowsIn(tx, t) };
    });
    expect(seen.early).toEqual([[seen.today, 'CHANGE', 60]]);
    // 60 − 30 + 40: the commit records 70 (its level before, 60, is recorded already).
    expect(seen.deferred).toEqual([[seen.today, 'CHANGE', 60]]);
    expect(seen.rows).toEqual([
      [seen.today, 'CHANGE', 60],
      [seen.today, 'CHANGE', 70],
    ]);
  });

  // Helpers of the review of #222, round 1 (5a-5): raw statements, no helper's flip.
  /** `active` students ACTIVE (`N-1`…) and `away` INACTIVE (`R-1`…), added while `s` is platform-made. */
  const platformLevel = async (tx: TenantTx, s: School, active: number, away: number) => {
    await asOwnerRole(tx, s.id);
    await tx.$executeRaw`
      INSERT INTO students (id, tenant_id, student_code, name_en, status)
      SELECT gen_random_uuid(), ${s.id}::uuid, 'N-' || n, 'Student ' || n, 'ACTIVE'::student_status
      FROM generate_series(1, ${active}::int) AS n
      UNION ALL
      SELECT gen_random_uuid(), ${s.id}::uuid, 'R-' || n, 'Student ' || n, 'INACTIVE'::student_status
      FROM generate_series(1, ${away}::int) AS n`;
  };
  /** The students `prefix-from`…`prefix-to` switched to `status`, one statement. */
  const switchIn = async (
    tx: TenantTx,
    s: School,
    status: 'ACTIVE' | 'INACTIVE',
    prefix: string,
    from: number,
    to: number,
  ) => {
    await asOwnerRole(tx, s.id);
    await tx.$executeRaw`
      UPDATE students SET status = ${status}::student_status
      WHERE tenant_id = ${s.id}::uuid AND student_code IN (
        SELECT ${prefix} || '-' || n FROM generate_series(${from}::int, ${to}::int) AS n)`;
  };
  /** The institute's origin set, as a sign-up or an admin would (a real flip: no `forgetTally`). */
  const originOf = async (tx: TenantTx, s: School, origin: 'SELF_SERVE' | 'PLATFORM') => {
    await asOwnerRole(tx, s.id);
    await tx.$executeRaw`UPDATE tenants SET origin = ${origin}::tenant_origin WHERE id = ${s.id}::uuid`;
  };
  /** This transaction's rows of the tally (as jantrik_platform). */
  const talliesHere = async (tx: TenantTx) => {
    await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
    const [row] = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM billing_student_tallies
      WHERE xact_id = pg_current_xact_id()::text::bigint`;
    await tx.$executeRaw`SET LOCAL ROLE NONE`;
    return row!.n;
  };
  /** The institute's rows of the days, every kind and day (the owner role in its context). */
  const daysLeft = async (tx: TenantTx, id: string) => {
    await asOwnerRole(tx, id);
    const [row] = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM tenant_student_days WHERE tenant_id = ${id}::uuid`;
    return row!.n;
  };
  /** The cover test of each institute, now (as jantrik_platform). */
  const coveredNow = async (tx: TenantTx, schools: School[]) => {
    await asSystem(tx);
    const out: boolean[] = [];
    for (const s of schools) {
      const [row] = await tx.$queryRaw<{ c: boolean }[]>`
        SELECT billing_student_days_covered(${s.id}::uuid) AS c`;
      out.push(row!.c);
    }
    return out;
  };
  // The review of #222, round 1, S1 (probe D3): the statements check the institute's origin as each
  // runs, and the commit's "before" is its count less the changes they added. An institute made
  // self-serve inside the transaction had changes before the flip that no statement added, so that
  // "before" was a level it never had: 300 committed, 100 on while platform-made, the flip, 50
  // off: 400 recorded, for committed levels of 300 and then 350. Its levels before the flip were
  // a platform-made institute's, so the commit records only the level it makes.
  it('an institute made self-serve in the transaction that changes its students records only the level its commit makes (the review of #222, round 1, S1)', async () => {
    const [t, u, v] = [await school(), await school(), await school()];
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      for (const s of [t, u, v]) await platformLevel(tx, s, 300, 100);
      // t: 100 on while platform-made, then the flip, then 50 off (the levels: 300, then 350).
      await switchIn(tx, t, 'ACTIVE', 'R', 1, 100);
      await originOf(tx, t, 'SELF_SERVE');
      await switchIn(tx, t, 'INACTIVE', 'N', 1, 50);
      // u: the flip first, then 50 off (300, its level while platform-made, then 250).
      await originOf(tx, u, 'SELF_SERVE');
      await switchIn(tx, u, 'INACTIVE', 'N', 1, 50);
      // v: the flip first, then 100 on and 50 off (300, then 350).
      await originOf(tx, v, 'SELF_SERVE');
      await switchIn(tx, v, 'ACTIVE', 'R', 1, 100);
      await switchIn(tx, v, 'INACTIVE', 'N', 1, 50);
      await commitPoint(tx);
      // The next change of t in the same transaction is an ordinary one again: 20 more off records
      // nothing (the day already shows 350, its level before).
      await switchIn(tx, t, 'INACTIVE', 'N', 51, 70);
      await commitPoint(tx);
      return {
        today,
        t: await rowsIn(tx, t),
        u: await rowsIn(tx, u),
        v: await rowsIn(tx, v),
        tallies: await talliesHere(tx),
      };
    });
    expect(seen.t).toEqual([[seen.today, 'CHANGE', 350]]);
    expect(seen.u).toEqual([[seen.today, 'CHANGE', 250]]);
    expect(seen.v).toEqual([[seen.today, 'CHANGE', 350]]);
    expect(seen.tallies).toBe(0);
  });

  // The reverse: a self-serve institute made platform-made in the transaction records nothing (its
  // days are no longer read); made platform-made and self-serve again, the commit records the
  // level it makes, never "before" from changes counted only in part.
  it('an institute made platform-made in the transaction records nothing; made platform-made and self-serve again, the level its commit makes (the review of #222, round 1, S1)', async () => {
    const [w, x] = [await school(), await school()];
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      for (const s of [w, x]) {
        await platformLevel(tx, s, 300, 100);
        await selfServeIn(tx, s.id);
      }
      // w: 20 on (self-serve), the flip to platform-made, 50 off (300, then 270, platform-made).
      await switchIn(tx, w, 'ACTIVE', 'R', 1, 20);
      await originOf(tx, w, 'PLATFORM');
      await switchIn(tx, w, 'INACTIVE', 'N', 1, 50);
      // x: 20 off, platform-made, 50 on, self-serve again (300, then 330: never 350).
      await switchIn(tx, x, 'INACTIVE', 'N', 1, 20);
      await originOf(tx, x, 'PLATFORM');
      await switchIn(tx, x, 'ACTIVE', 'R', 1, 50);
      await originOf(tx, x, 'SELF_SERVE');
      await commitPoint(tx);
      return { today, w: await rowsIn(tx, w), x: await rowsIn(tx, x) };
    });
    expect(seen.w).toEqual([]);
    expect(seen.x).toEqual([[seen.today, 'CHANGE', 330]]);
  });

  // The review of #222, round 2, N-b and N-d (probes P4 and P3): only a real change of the origin
  // marks the institute. An UPDATE of tenants that sets the origin it already has, or another
  // column, adds no row to the tally and no mark, so a later change of its students is an ordinary
  // one and its commit keeps the level before. A flip with no change of students records the
  // institute's level now: a real level, where self-serve billing starts.
  it('only a change of the origin marks the institute: the same origin set again, or another column, adds no tally row, and a later change keeps the level before; a flip with no student change records the level now (the review of #222, round 2)', async () => {
    const [t, u] = [await school(), await school()];
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      for (const s of [t, u]) await platformLevel(tx, s, 300, 100);
      // t: self-serve since before this transaction; the origin it has, then its name.
      await selfServeIn(tx, t.id);
      await originOf(tx, t, 'SELF_SERVE');
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`UPDATE tenants SET name = name || ' (renamed)' WHERE id = ${t.id}::uuid`;
      const afterUpdates = await talliesHere(tx);
      // 50 off: the commit records the level before, 300 (a mark would record 250 alone).
      await switchIn(tx, t, 'INACTIVE', 'N', 1, 50);
      // u: made self-serve with no change of its students.
      await originOf(tx, u, 'SELF_SERVE');
      await commitPoint(tx);
      return {
        today,
        afterUpdates,
        t: await rowsIn(tx, t),
        u: await rowsIn(tx, u),
        tallies: await talliesHere(tx),
      };
    });
    expect(seen.afterUpdates).toBe(0);
    expect(seen.t).toEqual([[seen.today, 'CHANGE', 300]]);
    expect(seen.u).toEqual([[seen.today, 'CHANGE', 300]]);
    expect(seen.tallies).toBe(0);
  });

  // The review of #222, round 2, N-a: `forgetTally` is a test's history only. It refuses a tally
  // row whose net is not 0 (students changed while the institute was self-serve), so a test can
  // never lose a real change silently.
  it('the tests’ forgetTally refuses a real change of the students: its tally row stays, and the commit records it (the review of #222, round 2)', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await platformLevel(tx, t, 10, 0);
      await selfServeIn(tx, t.id);
      await switchIn(tx, t, 'INACTIVE', 'N', 1, 3);
      const refused = await attempt(tx, () => forgetTally(tx, t.id));
      const held = await talliesHere(tx);
      await commitPoint(tx);
      return { today, refused, held, rows: await rowsIn(tx, t) };
    });
    expect(seen.refused).toMatch(/^forgetTally: .* a real change/);
    expect(seen.held).toBe(1);
    expect(seen.rows).toEqual([[seen.today, 'CHANGE', 10]]);
  });

  // The reviewer's probes D1, D1b and D2 (the review of #222, round 1).
  it('a savepoint released is part of its transaction’s change; a commit trigger fired inside a savepoint rolled back fires again at the commit (the review of #222, round 1)', async () => {
    const [t, u] = [await school(), await school()];
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      for (const s of [t, u]) {
        await platformLevel(tx, s, 300, 100);
        await selfServeIn(tx, s.id);
      }
      // t: 100 off in a savepoint released, then 50 on: 300, then 250; the day keeps 300.
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`SAVEPOINT released`;
      await switchIn(tx, t, 'INACTIVE', 'N', 1, 100);
      await tx.$executeRaw`RELEASE SAVEPOINT released`;
      await switchIn(tx, t, 'ACTIVE', 'R', 1, 50);
      await commitPoint(tx);
      // u: 100 on; fired inside a savepoint (400 recorded), rolled back to it (the row and the
      // tally's removal undone), then the commit: 400 again.
      await switchIn(tx, u, 'ACTIVE', 'R', 1, 100);
      await tx.$executeRaw`SAVEPOINT fired`;
      await tx.$executeRaw`SET CONSTRAINTS public.billing_student_tallies_commit IMMEDIATE`;
      const inside = await rowsIn(tx, u);
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT fired`;
      const rolledBackTo = await rowsIn(tx, u);
      await commitPoint(tx);
      return {
        today,
        t: await rowsIn(tx, t),
        inside,
        rolledBackTo,
        u: await rowsIn(tx, u),
        tallies: await talliesHere(tx),
      };
    });
    expect(seen.t).toEqual([[seen.today, 'CHANGE', 300]]);
    expect(seen.inside).toEqual([[seen.today, 'CHANGE', 400]]);
    expect(seen.rolledBackTo).toEqual([]);
    expect(seen.u).toEqual([[seen.today, 'CHANGE', 400]]);
    expect(seen.tallies).toBe(0);
  });

  // A platform-made institute's write adds nothing to the tally, so its commit takes no lock (the
  // statements' self-serve filter; the review of #222, round 1, mutant M8).
  it('a platform-made institute’s student write takes no lock at its commit; a self-serve one’s takes its institute’s (the review of #222, round 1)', async () => {
    const [p, t] = [await school(), await school()];
    const seen = await rolledBack(async (tx) => {
      await platformLevel(tx, p, 10, 0);
      await platformLevel(tx, t, 10, 0);
      await selfServeIn(tx, t.id);
      const locks = async () => {
        const [row] = await tx.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_locks
          WHERE locktype = 'advisory' AND pid = pg_backend_pid()`;
        return row!.n;
      };
      const before = await locks();
      await asOwnerRole(tx, p.id);
      await tx.$executeRaw`
        INSERT INTO students (id, tenant_id, student_code, name_en)
        VALUES (gen_random_uuid(), ${p.id}::uuid, 'P-1', 'Student P-1')`;
      await commitPoint(tx);
      const platformMade = await locks();
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`
        INSERT INTO students (id, tenant_id, student_code, name_en)
        VALUES (gen_random_uuid(), ${t.id}::uuid, 'S-1', 'Student S-1')`;
      await commitPoint(tx);
      return { before, platformMade, selfServe: await locks() };
    });
    expect(seen.platformMade).toBe(seen.before);
    expect(seen.selfServe).toBe(seen.before + 1);
  });

  // The review of #222, round 1, S2 (the purge, X2b, not built): a purge that deletes a covered
  // institute's students and then its days leaves a CHANGE row written at its commit, which a
  // later delete of the institute's row meets (RESTRICT). These orders leave none: each makes the
  // institute uncovered in the transaction that deletes its students, or deletes its row there.
  it('the purge’s safe orders (X2b): the students, the days and the institute’s row in one transaction; or the exit marked deleted, or the status DELETED, in the transaction that deletes them: no row written (the review of #222, round 1, S2)', async () => {
    const [a3, a4] = [await school(), await school()];
    const seen = await rolledBack(async (tx) => {
      // A1: a bare self-serve institute (no row refers to it but its students and days).
      const a1 = randomUUID();
      await asOwnerRole(tx, a3.id);
      const [type] = await tx.$queryRaw<{ id: string }[]>`
        SELECT institute_type_id AS id FROM tenants WHERE id = ${a3.id}::uuid`;
      await asOwnerRole(tx, a1);
      await tx.$executeRaw`
        INSERT INTO tenants (id, slug, name, institute_type_id, origin, status)
        VALUES (${a1}::uuid, ${`p-${a1.slice(0, 8)}`}, 'Purged', ${type!.id}::uuid,
                'SELF_SERVE', 'TRIAL')`;
      const bare = { id: a1, ownerId: '' };
      await studentsIn(tx, bare, 10, 'N', true);
      const a1Before = await rowsIn(tx, bare);
      await asOwnerRole(tx, a1);
      await tx.$executeRaw`DELETE FROM students WHERE tenant_id = ${a1}::uuid`;
      await tx.$executeRaw`DELETE FROM tenant_student_days WHERE tenant_id = ${a1}::uuid`;
      await tx.$executeRaw`DELETE FROM tenants WHERE id = ${a1}::uuid`;
      await commitPoint(tx);
      const a1Days = await daysLeft(tx, a1);
      // A3 and A4: a lapsed trial, still covered (its exit not deleted), 10 students.
      const today = await todayOf(tx);
      for (const s of [a3, a4]) {
        await selfServeIn(tx, s.id);
        await studentsIn(tx, s, 10, 'N', true);
        await asOwnerRole(tx, s.id);
        await tx.$executeRaw`
          INSERT INTO tenant_exits (id, institute_id, kind, reason, access_ends_on, export_until,
                                    delete_after)
          VALUES (gen_random_uuid(), ${s.id}::uuid, 'TRIAL_LAPSED', 'Lapsed in the test.',
                  ${today}::date, ${plus(today, 30)}::date, ${plus(today, 30)}::date)`;
      }
      const covered = await coveredNow(tx, [a3, a4]);
      // A3: the students and the days deleted, then the exit marked deleted, one transaction.
      // A4: the same, then the status DELETED (the tombstone).
      for (const s of [a3, a4]) {
        await asOwnerRole(tx, s.id);
        await tx.$executeRaw`DELETE FROM students WHERE tenant_id = ${s.id}::uuid`;
        await tx.$executeRaw`DELETE FROM tenant_student_days WHERE tenant_id = ${s.id}::uuid`;
      }
      await tx.$executeRaw`
        UPDATE tenant_exits SET archived_at = now(), previous_status = 'TRIAL',
                                deleted_at = now(), deleted_by = ${session.adminId}::uuid
        WHERE institute_id = ${a3.id}::uuid`;
      await asOwnerRole(tx, a4.id);
      await tx.$executeRaw`UPDATE tenants SET status = 'DELETED' WHERE id = ${a4.id}::uuid`;
      await commitPoint(tx);
      return {
        a1Before,
        a1Days,
        covered,
        a3: await daysLeft(tx, a3.id),
        a4: await daysLeft(tx, a4.id),
        tallies: await talliesHere(tx),
      };
    });
    expect(seen.a1Before).toHaveLength(1);
    expect(seen.covered).toEqual([true, true]);
    expect([seen.a1Days, seen.a3, seen.a4]).toEqual([0, 0, 0]);
    expect(seen.tallies).toBe(0);
  });

  // The commit counts in a new statement after the lock, which sees every commit before it only
  // under READ COMMITTED (every app transaction's level, MD-31); a snapshot taken earlier could
  // miss one and record a level that never was. Refused, as the daily job is.
  it('a change of a self-serve institute’s students commits under READ COMMITTED only (5a-5)', async () => {
    const t = await school();
    let refused: string | null = null;
    await owner
      .$transaction(
        async (raw) => {
          const tx = raw as unknown as TenantTx;
          await asOwnerRole(tx, t.id);
          await tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${t.id}::uuid`;
          await tx.$executeRaw`
            INSERT INTO students (id, tenant_id, student_code, name_en)
            VALUES (gen_random_uuid(), ${t.id}::uuid, 'RR-1', 'Student RR-1')`;
          refused = await attempt(tx, () => commitPoint(tx));
          throw ROLLBACK;
        },
        { isolationLevel: 'RepeatableRead', timeout: 30_000 },
      )
      .catch((error: unknown) => {
        if (error !== ROLLBACK) throw error;
      });
    expect(refused).toMatch(/BILLING_READ_COMMITTED/);
  });

  // Two (or three) transactions at once, each committed for real, on institutes committed
  // self-serve for the test and made platform-made again after (inert: the days of a platform-made
  // institute are never read). A held transaction waits for its commit; `waiting` waits until a
  // commit waits on a lock.
  describe('two transactions at once, committed (5a-5)', () => {
    let first: PrismaClient;
    let second: PrismaClient;
    let third: PrismaClient;
    const made: School[] = [];
    const held: { commit: () => Promise<string | null> }[] = [];

    beforeAll(() => {
      first = ownerClient();
      second = ownerClient();
      third = ownerClient();
    });

    afterAll(async () => {
      // Every transaction ends, then every institute is platform-made again.
      await Promise.allSettled(held.map((h) => h.commit()));
      for (const t of made) {
        await withTenant(
          owner,
          t.id,
          (tx) => tx.$executeRaw`UPDATE tenants SET origin = 'PLATFORM' WHERE id = ${t.id}::uuid`,
        );
      }
      await Promise.all([first.$disconnect(), second.$disconnect(), third.$disconnect()]);
    });

    /**
     * An institute committed self-serve, with `active` students ACTIVE (`N-1`…) and `away`
     * INACTIVE (`R-1`…), and no day recorded (they came while it was platform-made, and its flip
     * is a test's history, no mark: `forgetTally`).
     */
    const committedSchool = async (active: number, away = 0) => {
      const t = await school();
      made.push(t);
      await owner.$transaction(async (raw) => {
        const tx = raw as unknown as TenantTx;
        await asOwnerRole(tx, t.id);
        await tx.$executeRaw`
          INSERT INTO students (id, tenant_id, student_code, name_en, status)
          SELECT gen_random_uuid(), ${t.id}::uuid, 'N-' || n, 'Student ' || n, 'ACTIVE'::student_status
          FROM generate_series(1, ${active}::int) AS n
          UNION ALL
          SELECT gen_random_uuid(), ${t.id}::uuid, 'R-' || n, 'Student ' || n, 'INACTIVE'::student_status
          FROM generate_series(1, ${away}::int) AS n`;
        await tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${t.id}::uuid`;
        await forgetTally(tx, t.id);
      });
      return t;
    };
    /** The students `prefix-1`…`prefix-count` switched to `status`, one statement. */
    const switchTo = (
      tx: TenantTx,
      t: School,
      status: 'ACTIVE' | 'INACTIVE',
      prefix: string,
      count: number,
    ) => tx.$executeRaw`
      UPDATE students SET status = ${status}::student_status
      WHERE tenant_id = ${t.id}::uuid AND student_code IN (
        SELECT ${prefix} || '-' || n FROM generate_series(1, ${count}::int) AS n)`;
    /** `count` new students, ACTIVE, `prefix-1`…, one statement (the owner role in `t`'s context). */
    const admitIn = async (tx: TenantTx, t: School, prefix: string, count = 1) => {
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`
        INSERT INTO students (id, tenant_id, student_code, name_en)
        SELECT gen_random_uuid(), ${t.id}::uuid, ${prefix} || '-' || n, 'Student ' || n
        FROM generate_series(1, ${count}::int) AS n`;
    };
    const signal = <T>() => {
      let set!: (v: T) => void;
      const p = new Promise<T>((r) => (set = r));
      return { p, set };
    };
    /**
     * `fn` in a transaction on `client` (the owner role in `t`'s context), held open: its backend,
     * and `commit()`, which lets it commit and gives what its commit raised, or null.
     */
    const open = async (
      client: PrismaClient,
      t: School,
      fn: (tx: TenantTx) => Promise<unknown>,
    ) => {
      const ready = signal<number>();
      const go = signal<void>();
      const done = client
        .$transaction(
          async (raw) => {
            const tx = raw as unknown as TenantTx;
            await asOwnerRole(tx, t.id);
            await fn(tx);
            const [row] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
            ready.set(row!.pid);
            await go.p;
          },
          { timeout: 60_000 },
        )
        .then(
          () => null,
          (error: Error) => error.message,
        );
      const h = {
        commit: () => {
          go.set();
          return done;
        },
      };
      held.push(h);
      const started = await Promise.race([
        ready.p.then((pid) => ({ pid })),
        done.then((error) => ({ error })),
      ]);
      if (!('pid' in started)) throw new Error(`it ended before its commit: ${started.error}`);
      return { pid: started.pid, commit: h.commit };
    };
    /** Until the backend `pid` waits on a lock (or fails after 10 s). */
    const waiting = async (pid: number) => {
      for (let i = 0; ; i++) {
        const [w] = await owner.$queryRaw<{ waiting: boolean }[]>`
          SELECT cardinality(pg_blocking_pids(${pid}::int)) > 0 AS waiting`;
        if (w!.waiting) return;
        if (i > 400) throw new Error(`${pid} never waited`);
        await new Promise((r) => setTimeout(r, 25));
      }
    };
    /** Today's rows of `t` (Asia/Dhaka), each count, lowest first. */
    const countsToday = (t: School) =>
      withTenant(owner, t.id, async (tx) => {
        const rows = await tx.$queryRaw<{ n: number }[]>`
          SELECT active_students AS n FROM tenant_student_days
          WHERE tenant_id = ${t.id}::uuid AND day = (now() AT TIME ZONE 'Asia/Dhaka')::date
          ORDER BY active_students`;
        return rows.map((r) => r.n);
      });
    /** The tally's committed rows: none, ever (each commit removes its own). */
    const talliesLeft = () =>
      owner.$transaction(async (raw) => {
        const tx = raw as unknown as TenantTx;
        await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
        const [row] = await tx.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM billing_student_tallies`;
        return row!.n;
      });

    // From N = 300 (and 100 away): A switches 100 off, B switches the 100 away on, both open at
    // once; then they commit in the order given. A gate (a third transaction holding the
    // institute's row FOR UPDATE) stops the first commit at its day's row (the row's foreign key
    // takes KEY SHARE on it), after it has counted, while the second commits; then the gate ends.
    // Before 5a-5, A's statement recorded 300 and B's 400 whatever the order; off first, 400 is a
    // level the institute never had (300, 200, 300). A commit that counted before its lock, or took
    // none, would record it too (the second counts while the first is not committed).
    it('one switches 100 off while another switches 100 on, from N, in either commit order: every row is a level the institute had once committed, never above the highest (the review of #217, round 1, M1)', async () => {
      const N = 300;
      const out: Record<string, { levels: number[]; rows: number[]; errors: unknown[] }> = {};
      for (const order of ['offFirst', 'onFirst'] as const) {
        const t = await committedSchool(N, 100);
        const a = await open(first, t, (tx) => switchTo(tx, t, 'INACTIVE', 'N', 100));
        const b = await open(second, t, (tx) => switchTo(tx, t, 'ACTIVE', 'R', 100));
        const gate = await open(
          third,
          t,
          (tx) => tx.$queryRaw`SELECT 1 FROM tenants WHERE id = ${t.id}::uuid FOR UPDATE NOWAIT`,
        );
        const [x, y] = order === 'offFirst' ? [a, b] : [b, a];
        const xDone = x.commit();
        await waiting(x.pid);
        const yDone = y.commit();
        await waiting(y.pid);
        const errors = [await gate.commit(), await xDone, await yDone];
        out[order] = {
          levels: order === 'offFirst' ? [N, N - 100, N] : [N, N + 100, N],
          rows: await countsToday(t),
          errors,
        };
      }
      for (const { levels, rows, errors } of Object.values(out)) {
        expect(errors).toEqual([null, null, null]);
        for (const n of rows) expect(levels).toContain(n);
        expect(Math.max(...rows)).toBe(Math.max(...levels));
      }
      // Off first: the day keeps the 300 it started at, and the second commit's 300 adds no row.
      expect(out['offFirst']!.rows).toEqual([N]);
      // On first: 400, which the institute had; the second commit's "before" is 400 too.
      expect(out['onFirst']!.rows).toEqual([N + 100]);
      expect(await talliesLeft()).toBe(0);
    });

    // Before 5a-5 each statement counted without the other's uncommitted 100: two rows of N + 100,
    // and N + 200 recorded by no one until the next change or the 23:00 sample.
    it('two transactions that each add 100, from N, record N + 100 and N + 200, never two N + 100s', async () => {
      const N = 300;
      const t = await committedSchool(N);
      const a = await open(first, t, (tx) => admitIn(tx, t, 'A', 100));
      const b = await open(second, t, (tx) => admitIn(tx, t, 'B', 100));
      expect(await a.commit()).toBeNull();
      expect(await b.commit()).toBeNull();
      expect(await countsToday(t)).toEqual([N + 100, N + 200]);
    });

    it('a transaction that changes students and rolls back records nothing; a savepoint rolled back is no part of its transaction’s change', async () => {
      const N = 300;
      const t = await committedSchool(N, 100);
      const rolled = await first
        .$transaction(async (raw) => {
          const tx = raw as unknown as TenantTx;
          await asOwnerRole(tx, t.id);
          await switchTo(tx, t, 'ACTIVE', 'R', 100);
          throw ROLLBACK;
        })
        .then(
          () => 'committed',
          (error: unknown) => (error === ROLLBACK ? null : (error as Error).message),
        );
      const afterRollback = await countsToday(t);
      // 100 on inside a savepoint it rolls back, then 50 off: the commit records N, the level
      // before it (with the savepoint's 100 counted, it would take N − 50 + 100 − 50 = N − 50 for
      // the level before, and lose N).
      await first.$transaction(async (raw) => {
        const tx = raw as unknown as TenantTx;
        await asOwnerRole(tx, t.id);
        await tx.$executeRaw`SAVEPOINT on_again`;
        await switchTo(tx, t, 'ACTIVE', 'R', 100);
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT on_again`;
        await switchTo(tx, t, 'INACTIVE', 'N', 50);
      });
      expect(rolled).toBeNull();
      expect(afterRollback).toEqual([]);
      expect(await countsToday(t)).toEqual([N]);
      expect(await talliesLeft()).toBe(0);
    });

    // Two transactions change the students of institutes X and Y in opposite orders (the owner
    // role, each institute in its own context, as the seed or a test may; the app writes one
    // institute per transaction). Each commit takes its institutes' locks in one order, by their
    // keys, so neither can hold one the other waits for while waiting for the other's. A gate
    // holds the second key: T2 commits first and waits on it holding the first; T1 then waits on
    // the first; the gate ends, T2 records and commits, then T1. Taken in the order each changed
    // them, T2 would hold Y's lock and T1 X's, each waiting for the other (40P01).
    it('two transactions that change two institutes in opposite orders both commit: the locks are taken in one order (no deadlock)', async () => {
      const p = await committedSchool(10);
      const q = await committedSchool(10);
      const [order] = await owner.$queryRaw<{ less: boolean }[]>`
        SELECT hashtextextended('student-days:' || ${p.id}::text, 0)
             < hashtextextended('student-days:' || ${q.id}::text, 0) AS less`;
      const [x, y] = order!.less ? [p, q] : [q, p];
      const gate = await open(
        third,
        y,
        (tx) =>
          tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('student-days:' || ${y.id}::text, 0))`,
      );
      const t1 = await open(first, x, async (tx) => {
        await admitIn(tx, x, 'T1');
        await admitIn(tx, y, 'T1');
      });
      const t2 = await open(second, y, async (tx) => {
        await admitIn(tx, y, 'T2');
        await admitIn(tx, x, 'T2');
      });
      const t2Done = t2.commit();
      await waiting(t2.pid);
      const t1Done = t1.commit();
      await waiting(t1.pid);
      expect([await gate.commit(), await t2Done, await t1Done]).toEqual([null, null, null]);
      expect(await countsToday(x)).toEqual([11, 12]);
      expect(await countsToday(y)).toEqual([11, 12]);
      expect(await talliesLeft()).toBe(0);
    });
    // The review of #222, round 1, N3: the commit refuses a level other than READ COMMITTED before
    // it takes any lock, so a REPEATABLE READ commit fails at once, never waiting behind another
    // commit of the institute (a gate holds its lock; the commit would otherwise wait for it).
    it('a REPEATABLE READ commit is refused before any lock: it never waits behind another commit (the review of #222, round 1, N3)', async () => {
      const t = await committedSchool(10);
      const gate = await open(
        third,
        t,
        (tx) =>
          tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('student-days:' || ${t.id}::text, 0))`,
      );
      let refused: string | null = null;
      await second
        .$transaction(
          async (raw) => {
            const tx = raw as unknown as TenantTx;
            await asOwnerRole(tx, t.id);
            await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
            await admitIn(tx, t, 'RR');
            refused = await attempt(tx, () => commitPoint(tx));
            throw ROLLBACK;
          },
          { isolationLevel: 'RepeatableRead', timeout: 30_000 },
        )
        .catch((error: unknown) => {
          if (error !== ROLLBACK) throw error;
        });
      expect(await gate.commit()).toBeNull();
      expect(refused).toMatch(/BILLING_READ_COMMITTED/);
    });

    // The reviewer's probe D4: a commit that fails after the commit trigger ran (a deferred
    // foreign key queued after the student write fails) takes its day's row and the tally's
    // removal with it: no row, an empty tally, and the students not added.
    it('a commit that fails for another reason after the commit trigger ran writes no row and leaves the tally empty (the review of #222, round 1)', async () => {
      const t = await committedSchool(10);
      const before = await countsToday(t);
      const failed = await first
        .$transaction(async (raw) => {
          const tx = raw as unknown as TenantTx;
          await asOwnerRole(tx, t.id);
          await admitIn(tx, t, 'FK', 5);
          await tx.$executeRaw`CREATE TEMP TABLE fk_parent (id int PRIMARY KEY) ON COMMIT DROP`;
          await tx.$executeRaw`
            CREATE TEMP TABLE fk_child (pid int REFERENCES fk_parent DEFERRABLE INITIALLY DEFERRED)
            ON COMMIT DROP`;
          await tx.$executeRaw`INSERT INTO fk_child VALUES (1)`;
        })
        .then(
          () => null,
          (error: Error) => error.message,
        );
      const [active] = await withTenant(
        owner,
        t.id,
        (tx) => tx.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM students
          WHERE tenant_id = ${t.id}::uuid AND status = 'ACTIVE' AND deleted_at IS NULL`,
      );
      expect(failed).toMatch(/ForeignKeyConstraintViolation|foreign key/i);
      expect(before).toEqual([]);
      expect(await countsToday(t)).toEqual([]);
      expect(active!.n).toBe(10);
      expect(await talliesLeft()).toBe(0);
    });
  });
});
