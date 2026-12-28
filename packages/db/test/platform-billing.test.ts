import { randomUUID } from 'node:crypto';
import {
  MODULE_NEEDS,
  PLATFORM_MODULES,
  PRICED_MODULES,
  addMonths,
  todayIn,
  zeroModulePrices,
  type ModulePrices,
} from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  withPlatformSession,
  withTenant,
  type ModuleKey,
  type PrismaClient,
  type TenantTx,
} from '../src/index.js';
import {
  appClient,
  createStudent,
  createTenant,
  newPlatformSession,
  ownerClient,
  platformClient,
} from './helpers.js';

// Step 8, part 3: plans, monthly invoices, payments. Invoices are tenant rows the institute may
// only read; every write goes through a platform function and is audited. See docs/platform.md.
// Self-serve step 2b (SS-2b): a price for every module as rows, MODULE lines, the monthly minimum.
// No price is written in code: these are the tests' own.

const DENIED = /permission denied/i;
const iso = (d: Date) => d.toISOString().slice(0, 10);
/**
 * The first day of the month `delta` months from this month in Asia/Dhaka, as the platform
 * functions count months (the UTC month is the one before until 06:00 on every 1st).
 */
const month = (delta: number) => `${addMonths(todayIn('Asia/Dhaka').slice(0, 7), delta)}-01`;

interface Plan {
  pricing?: 'PER_STUDENT' | 'FLAT';
  core?: number;
  attendance?: number;
  fees?: number;
  /** Any other module's price (0 when left out). */
  prices?: Partial<ModulePrices>;
  minimum?: number;
  flat?: number;
  cycle?: 'MONTHLY' | 'YEARLY';
  discount?: number;
  dueDays?: number;
  billingStartsOn?: string | null;
  planName?: string | null;
}

/** Every module's price: CORE ৳10, ATTENDANCE ৳5, FEES ৳7 unless given, the others 0. */
const pricesOf = (p: Plan): ModulePrices => ({
  ...zeroModulePrices(),
  CORE: p.core ?? 1000,
  ATTENDANCE: p.attendance ?? 500,
  FEES: p.fees ?? 700,
  ...p.prices,
});
/** A line as the tests compare it: a MODULE line by its module, any other by its kind. */
const nameOf = (l: { kind: string; moduleKey: string | null }) =>
  l.kind === 'MODULE' ? l.moduleKey : l.kind;

describe('platform billing', () => {
  let app: PrismaClient;
  let platform: PrismaClient;
  let owner: PrismaClient;
  let session: { adminId: string; tokenHash: string };

  const asPlatform = <T>(fn: (tx: TenantTx) => Promise<T>) =>
    withPlatformSession(platform, session.tokenHash, fn);
  /** platform_set_plan in the caller's platform transaction. */
  const planIn = (tx: TenantTx, tenantId: string, p: Plan = {}) =>
    tx.$executeRaw`SELECT platform_set_plan(${tenantId}::uuid,
      ${p.planName === undefined ? 'Standard' : p.planName}, ${p.pricing ?? 'PER_STUDENT'},
      ${JSON.stringify(pricesOf(p))}::jsonb, ${p.minimum ?? 0}::int,
      ${p.flat ?? 0}::int, ${p.cycle ?? 'MONTHLY'}, ${p.discount ?? 0}::int,
      ${p.dueDays ?? 10}::int, NULL,
      ${p.billingStartsOn === undefined ? month(-12) : p.billingStartsOn}::date, '127.0.0.1')`;
  const setPlan = (tenantId: string, p: Plan = {}) => asPlatform((tx) => planIn(tx, tenantId, p));
  const setModule = (tenantId: string, module: ModuleKey, enabled: boolean) =>
    asPlatform(
      (tx) =>
        tx.$queryRaw`SELECT platform_set_module(${tenantId}::uuid, ${module}, ${enabled}, NULL)`,
    );
  const generate = (m: string, issuedOn: string | null = null) =>
    asPlatform(async (tx) => {
      const [row] = await tx.$queryRaw<
        { v: { created: number; skipped: Record<string, number> } }[]
      >`
        SELECT platform_generate_invoices(${m}::date, ${issuedOn}::date, '127.0.0.1') AS v`;
      return row!.v;
    });
  /** The institute's own view of its invoices (as jantrik_app, RLS). */
  const invoicesOf = (tenantId: string) =>
    withTenant(app, tenantId, (tx) =>
      tx.platformInvoice.findMany({
        include: { lines: { orderBy: { sortOrder: 'asc' } }, payments: true },
        orderBy: { periodStart: 'asc' },
      }),
    );
  const school = async (
    opts: {
      status?: 'ACTIVE' | 'TRIAL' | 'SUSPENDED';
      modules?: ModuleKey[];
      students?: number;
    } = {},
  ) => {
    const t = await createTenant(app, { status: opts.status ?? 'ACTIVE', modules: opts.modules });
    for (let i = 0; i < (opts.students ?? 0); i++) await createStudent(app, t.id, `S-${i}`);
    return t;
  };
  const pay = (invoiceId: string, amount: number, paidOn = iso(new Date())) =>
    asPlatform(
      (tx) => tx.$executeRaw`SELECT platform_record_payment(${invoiceId}::uuid, ${amount}::int,
        'BKASH', 'TRX-1', ${paidOn}::date, NULL)`,
    );

  beforeAll(async () => {
    app = appClient();
    platform = platformClient();
    owner = ownerClient();
    session = await newPlatformSession(owner);
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), platform.$disconnect(), owner.$disconnect()]);
  });

  it('every billing function refuses without a platform session', async () => {
    const id = randomUUID();
    for (const sql of [
      `SELECT platform_set_plan('${id}', 'x', 'FLAT', '{}', 0, 0, 'MONTHLY', 0, 10, NULL, NULL, NULL)`,
      `SELECT platform_generate_invoices('2026-01-01', NULL, NULL)`,
      `SELECT platform_record_payment('${id}', 1, 'CASH', NULL, '2026-01-01', NULL)`,
      `SELECT platform_void_invoice('${id}', 'reason', NULL)`,
      `SELECT * FROM platform_list_invoices(NULL, NULL, NULL, NULL, 0, 10)`,
      `SELECT platform_get_invoice('${id}')`,
    ]) {
      await expect(platform.$queryRawUnsafe(sql)).rejects.toThrow(/platform session required/);
    }
  });

  it('per student × enabled modules (CORE always), one invoice per period, audited', async () => {
    const t = await school({ modules: ['ATTENDANCE'], students: 3 });
    await setPlan(t.id); // CORE 10, ATTENDANCE 5, FEES 7 (FEES off: not billed)
    const m = month(-2);
    await generate(m);
    const again = await generate(m); // idempotent
    expect(again.skipped['exists']).toBeGreaterThanOrEqual(1);
    const [inv] = await invoicesOf(t.id);
    expect(await invoicesOf(t.id)).toHaveLength(1);
    expect(inv).toMatchObject({
      status: 'ISSUED',
      cycle: 'MONTHLY',
      totalPaisa: 3 * 1000 + 3 * 500,
      paidPaisa: 0,
    });
    expect(iso(inv!.periodStart)).toBe(m);
    // MODULE lines with their module, in module_key's order (CORE, then PLATFORM_MODULES').
    expect(
      inv!.lines.map((l) => [
        l.kind,
        l.moduleKey,
        l.activeStudents,
        l.unitPaisa,
        l.months,
        l.amountPaisa,
        l.sortOrder,
      ]),
    ).toEqual([
      ['MODULE', 'CORE', 3, 1000, 1, 3000, 0],
      ['MODULE', 'ATTENDANCE', 3, 500, 1, 1500, 1],
    ]);
    expect(iso(inv!.dueOn)).toBe(iso(new Date(inv!.issuedOn.getTime() + 10 * 86_400_000)));
    const logs = await owner.platformAuditLog.findMany({
      where: { targetTenantId: t.id, action: 'INVOICE_ISSUE' },
    });
    expect(logs).toHaveLength(1);
    const own = await withTenant(app, t.id, (tx) =>
      tx.auditLog.findMany({ where: { entity: 'platform_invoice' } }),
    );
    expect(own).toEqual([expect.objectContaining({ action: 'CREATE', actorUserId: null })]);
  });

  it('HIFZ is billed once it has a price (free until step 2b, MP-14); at 0 it has no line', async () => {
    const priced = await school({ modules: ['ATTENDANCE', 'HIFZ'], students: 2 });
    await setPlan(priced.id, { prices: { HIFZ: 300 } });
    const free = await school({ modules: ['ATTENDANCE', 'HIFZ'], students: 2 });
    await setPlan(free.id); // HIFZ at 0
    await generate(month(-2));
    const [inv] = await invoicesOf(priced.id);
    expect(inv!.lines.map((l) => [nameOf(l), l.amountPaisa])).toEqual([
      ['CORE', 2000],
      ['ATTENDANCE', 1000],
      ['HIFZ', 600],
    ]);
    expect(inv!.totalPaisa).toBe(3600);
    const [same] = await invoicesOf(free.id);
    expect(same!.lines.map((l) => [nameOf(l), l.amountPaisa])).toEqual([
      ['CORE', 2000],
      ['ATTENDANCE', 1000],
    ]);
    expect(same!.totalPaisa).toBe(3000);
  });

  it('module_key lists CORE, then PLATFORM_MODULES in order: the order of an invoice’s lines', async () => {
    const [row] = await app.$queryRaw<{ keys: string[] }[]>`
      SELECT enum_range(NULL::module_key)::text[] AS keys`;
    expect(row!.keys).toEqual([...PRICED_MODULES]);
  });

  it('every module is billed while on and priced above 0, in that order; off or at 0, no line', async () => {
    // Every module on; each priced by its place (CORE ৳0.01, ATTENDANCE ৳0.02…), but DIARY at 0;
    // then LIBRARY switched off.
    const t = await school({ modules: [...PLATFORM_MODULES], students: 1 });
    const prices = Object.fromEntries(
      PRICED_MODULES.map((m, i) => [m, m === 'DIARY' ? 0 : i + 1]),
    ) as ModulePrices;
    await setPlan(t.id, { prices });
    await asPlatform(
      (tx) => tx.$queryRaw`SELECT platform_set_module(${t.id}::uuid, 'LIBRARY', false, NULL)`,
    );
    await generate(month(-2));
    const [inv] = await invoicesOf(t.id);
    const billed = PRICED_MODULES.filter((m) => m !== 'DIARY' && m !== 'LIBRARY');
    expect(inv!.lines.map((l) => [l.kind, l.moduleKey, l.unitPaisa, l.sortOrder])).toEqual(
      billed.map((m) => ['MODULE', m, prices[m], PRICED_MODULES.indexOf(m)]),
    );
    expect(inv!.totalPaisa).toBe(billed.reduce((sum, m) => sum + prices[m], 0));
  });

  // The owner, 28 Dec 2026 (SS-2b.10): "a module whose required module is off is NOT billed (e.g.
  // Online payments without Fees costs nothing)". The map is MODULE_NEEDS.
  it('ONLINE_PAYMENTS on and priced is not billed while FEES is off; it is once FEES is on', async () => {
    const t = await school({ modules: ['ONLINE_PAYMENTS'], students: 2 });
    await setPlan(t.id, { attendance: 0, fees: 300, prices: { ONLINE_PAYMENTS: 200 } });
    await generate(month(-3));
    await setModule(t.id, 'FEES', true);
    await generate(month(-2));
    const [off, on] = await invoicesOf(t.id);
    expect(off!.lines.map((l) => [nameOf(l), l.amountPaisa])).toEqual([['CORE', 2000]]);
    expect(off!.totalPaisa).toBe(2000);
    expect(on!.lines.map((l) => [nameOf(l), l.amountPaisa])).toEqual([
      ['CORE', 2000],
      ['FEES', 600],
      ['ONLINE_PAYMENTS', 400],
    ]);
    expect(on!.totalPaisa).toBe(3000);
  });

  it('ADMISSION_CRM on and priced is not billed while ADMISSION is off; it is once ADMISSION is on', async () => {
    const t = await school({ modules: ['ADMISSION_CRM'], students: 1 });
    await setPlan(t.id, { attendance: 0, fees: 0, prices: { ADMISSION_CRM: 150, ADMISSION: 100 } });
    await generate(month(-3));
    await setModule(t.id, 'ADMISSION', true);
    await generate(month(-2));
    const [off, on] = await invoicesOf(t.id);
    expect(off!.lines.map((l) => [nameOf(l), l.amountPaisa])).toEqual([['CORE', 1000]]);
    // In module_key's order: ADMISSION_CRM comes before ADMISSION.
    expect(on!.lines.map((l) => [nameOf(l), l.amountPaisa])).toEqual([
      ['CORE', 1000],
      ['ADMISSION_CRM', 150],
      ['ADMISSION', 100],
    ]);
  });

  it('the minimum is compared with the modules billed: an unbilled module does not count', async () => {
    // 1 student: CORE ৳10, and ONLINE_PAYMENTS ৳50 on without FEES (not billed). Against a ৳30
    // minimum the month comes to ৳10, so a MINIMUM line adds ৳20 (with ONLINE_PAYMENTS counted it
    // would have had none).
    const t = await school({ modules: ['ONLINE_PAYMENTS'], students: 1 });
    await setPlan(t.id, {
      attendance: 0,
      fees: 700,
      prices: { ONLINE_PAYMENTS: 5000 },
      minimum: 3000,
    });
    await generate(month(-2));
    const [inv] = await invoicesOf(t.id);
    expect(inv!.lines.map((l) => [nameOf(l), l.amountPaisa])).toEqual([
      ['CORE', 1000],
      ['MINIMUM', 2000],
    ]);
    expect(inv!.totalPaisa).toBe(3000);
  });

  it('the database’s map of which module needs which is MODULE_NEEDS; only the billing runs it', async () => {
    const rows = await owner.$queryRaw<{ module: string; needs: string }[]>`
      SELECT module_key::text AS module, needs::text AS needs FROM module_needs()`;
    const pairs = (list: { module: string; needs: string }[]) =>
      list.map((r) => `${r.module}>${r.needs}`).sort();
    expect(pairs(rows)).toEqual(
      pairs(Object.entries(MODULE_NEEDS).map(([module, needs]) => ({ module, needs: needs! }))),
    );
    const [grants] = await owner.$queryRaw<{ who: string[] }[]>`
      SELECT ARRAY(SELECT r FROM unnest(ARRAY['public', 'jantrik_app', 'jantrik_platform',
                                              'jantrik_platform_app', 'jantrik_login_app',
                                              'jantrik_ingest_app']) AS r
                   WHERE has_function_privilege(r, 'module_needs()', 'EXECUTE')
                   ORDER BY 1) AS who`;
    expect(grants!.who).toEqual(['jantrik_platform']);
  });

  it('the monthly minimum: a MINIMUM line adds the difference; none when the modules reach it', async () => {
    // 2 students × (CORE ৳10 + ATTENDANCE ৳5) = ৳30 a month, below a ৳50 minimum.
    const below = await school({ modules: ['ATTENDANCE'], students: 2 });
    await setPlan(below.id, { minimum: 5000 });
    // ৳30 a month, above a ৳25 minimum: no line.
    const above = await school({ modules: ['ATTENDANCE'], students: 2 });
    await setPlan(above.id, { minimum: 2500 });
    // No active student: the whole minimum.
    const empty = await school({ modules: ['ATTENDANCE'] });
    await setPlan(empty.id, { minimum: 5000 });
    // Every module free: the minimum alone.
    const free = await school({ students: 3 });
    await setPlan(free.id, { core: 0, attendance: 0, fees: 0, minimum: 4000 });
    await generate(month(-3));
    const [b] = await invoicesOf(below.id);
    expect(
      b!.lines.map((l) => [nameOf(l), l.activeStudents, l.unitPaisa, l.months, l.amountPaisa]),
    ).toEqual([
      ['CORE', 2, 1000, 1, 2000],
      ['ATTENDANCE', 2, 500, 1, 1000],
      ['MINIMUM', null, 2000, 1, 2000],
    ]);
    expect(b!.lines.at(-1)).toMatchObject({ moduleKey: null, sortOrder: 900 });
    expect(b!.totalPaisa).toBe(5000);
    const [a] = await invoicesOf(above.id);
    expect(a!.lines.map(nameOf)).toEqual(['CORE', 'ATTENDANCE']);
    expect(a!.totalPaisa).toBe(3000);
    const [e] = await invoicesOf(empty.id);
    expect(e!.lines.map((l) => [nameOf(l), l.amountPaisa])).toEqual([
      ['CORE', 0],
      ['ATTENDANCE', 0],
      ['MINIMUM', 5000],
    ]);
    expect(e!.totalPaisa).toBe(5000);
    const [f] = await invoicesOf(free.id);
    expect(f!.lines.map((l) => [nameOf(l), l.amountPaisa])).toEqual([['MINIMUM', 4000]]);
  });

  it('yearly with the minimum: 12 × (the modules and the minimum line), then the discount', async () => {
    // 1 student × CORE ৳10 = ৳10 a month; the minimum ৳30 adds ৳20 a month. A year: 120 + 240
    // = ৳360, minus 10% = ৳324.
    const t = await school({ students: 1 });
    await setPlan(t.id, {
      minimum: 3000,
      cycle: 'YEARLY',
      discount: 10,
      billingStartsOn: month(-4),
    });
    await generate(month(-4));
    const [inv] = await invoicesOf(t.id);
    expect(
      inv!.lines.map((l) => [nameOf(l), l.unitPaisa, l.months, l.amountPaisa, l.sortOrder]),
    ).toEqual([
      ['CORE', 1000, 12, 12_000, 0],
      ['MINIMUM', 2000, 12, 24_000, 900],
      ['DISCOUNT', 0, 12, -3600, 901],
    ]);
    expect(inv!.totalPaisa).toBe(32_400);
  });

  it('yearly with an unbilled module: neither its line nor the minimum counts it, 12 months over', async () => {
    // 1 student: CORE ৳10 a month, and ONLINE_PAYMENTS ৳50 on without FEES (not billed). The
    // minimum ৳30 adds ৳20 a month. A year: 120 + 240 = ৳360, minus 10% = ৳324, as without it.
    const t = await school({ modules: ['ONLINE_PAYMENTS'], students: 1 });
    await setPlan(t.id, {
      attendance: 0,
      fees: 700,
      prices: { ONLINE_PAYMENTS: 5000 },
      minimum: 3000,
      cycle: 'YEARLY',
      discount: 10,
      billingStartsOn: month(-4),
    });
    await generate(month(-4));
    const [inv] = await invoicesOf(t.id);
    expect(inv!.lines.map((l) => [nameOf(l), l.unitPaisa, l.months, l.amountPaisa])).toEqual([
      ['CORE', 1000, 12, 12_000],
      ['MINIMUM', 2000, 12, 24_000],
      ['DISCOUNT', 0, 12, -3600],
    ]);
    expect(inv!.totalPaisa).toBe(32_400);
  });

  it('a plan saved while the run waits for the institute is billed whole, never mixed with the old one', async () => {
    // Plan 1: CORE ৳10, minimum ৳30. Plan 2: CORE ৳20, minimum ৳60. The save holds the institute
    // while the run reaches it; the run waits, then must bill plan 2 alone (CORE 2000 + MINIMUM
    // 4000). Plan 1's minimum read before the wait with plan 2's price would give MINIMUM 1000.
    const t = await school({ students: 1 });
    await setPlan(t.id, { minimum: 3000 });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let inSave!: (pid: number) => void;
    const savePid = new Promise<number>((r) => (inSave = r));
    const save = asPlatform(async (tx) => {
      await planIn(tx, t.id, { core: 2000, minimum: 6000 });
      const [me] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      inSave(me!.pid);
      await gate;
    });
    const pid = await savePid;
    const run = generate(month(-2));
    for (let i = 0; ; i++) {
      const [w] = await owner.$queryRaw<{ waiting: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM pg_stat_activity a
                        WHERE ${pid}::int = ANY (pg_blocking_pids(a.pid))) AS waiting`;
      if (w!.waiting) break;
      if (i > 200) throw new Error('the run never waited for the save');
      await new Promise((r) => setTimeout(r, 25));
    }
    release();
    await save;
    await run;
    const [inv] = await invoicesOf(t.id);
    expect(inv!.lines.map((l) => [nameOf(l), l.amountPaisa])).toEqual([
      ['CORE', 2000],
      ['MINIMUM', 4000],
    ]);
  });

  it('the old price columns are not read: rows only (SS-2b.4)', async () => {
    const t = await school({ modules: ['ATTENDANCE'], students: 1 });
    await setPlan(t.id);
    // As a release before 2b would have left them: other amounts in the four columns.
    await withTenant(owner, t.id, (tx) =>
      tx.tenantSubscription.update({
        where: { tenantId: t.id },
        data: { corePaisa: 99_900, attendancePaisa: 99_900, feesPaisa: 99_900, examsPaisa: 99_900 },
      }),
    );
    await generate(month(-2));
    const [inv] = await invoicesOf(t.id);
    expect(inv!.lines.map((l) => [nameOf(l), l.amountPaisa])).toEqual([
      ['CORE', 1000],
      ['ATTENDANCE', 500],
    ]);
    // Nor written: a new plan leaves them as they were.
    await setPlan(t.id, { core: 2000 });
    const sub = await withTenant(app, t.id, (tx) => tx.tenantSubscription.findFirstOrThrow());
    expect([sub.corePaisa, sub.attendancePaisa, sub.feesPaisa, sub.examsPaisa]).toEqual([
      99_900, 99_900, 99_900, 99_900,
    ]);
  });

  it('the plan: a price for every module, whole paisa in range, and the minimum; audited with them', async () => {
    const t = await school({ students: 1 });
    const call = (prices: unknown, minimum: number | null = 0) =>
      asPlatform(
        (tx) => tx.$executeRaw`SELECT platform_set_plan(${t.id}::uuid, 'Standard', 'PER_STUDENT',
          ${JSON.stringify(prices)}::jsonb, ${minimum}::int, 0, 'MONTHLY', 0, 10, NULL, NULL,
          NULL)`,
      );
    const all = pricesOf({});
    const { HIFZ: _hifz, ...missing } = all;
    for (const bad of [
      missing,
      { ...all, NOT_A_MODULE: 1 },
      { ...all, CORE: 10.5 },
      { ...all, CORE: -1 },
      { ...all, CORE: 100_000_001 },
      { ...all, CORE: '1000' },
      [1000],
    ]) {
      await expect(call(bad)).rejects.toThrow(/PLATFORM_BAD_PRICES/);
    }
    for (const minimum of [-1, 100_000_001, null]) {
      await expect(call(all, minimum)).rejects.toThrow(/PLATFORM_BAD_PRICES/);
    }
    await call(all, 1500);
    await call({ ...all, CORE: 1200, HIFZ: 50 }, 2500);
    const rows = await withTenant(app, t.id, (tx) =>
      tx.tenantModulePrice.findMany({ orderBy: { moduleKey: 'asc' } }),
    );
    expect(rows.map((r) => [r.moduleKey, r.unitPaisa])).toEqual(
      PRICED_MODULES.map((m) => [m, m === 'CORE' ? 1200 : m === 'HIFZ' ? 50 : all[m]]),
    );
    const sub = await withTenant(app, t.id, (tx) => tx.tenantSubscription.findFirstOrThrow());
    expect(sub.minimumPaisa).toBe(2500);
    const [, second] = await owner.platformAuditLog.findMany({
      where: { targetTenantId: t.id, action: 'INSTITUTE_PLAN' },
      orderBy: { createdAt: 'asc' },
    });
    const details = second!.details as Record<string, Record<string, unknown>>;
    expect(details['before']).toMatchObject({
      minimum_paisa: 1500,
      module_prices: { CORE: 1000, HIFZ: 0 },
    });
    expect(details['after']).toMatchObject({
      minimum_paisa: 2500,
      module_prices: { CORE: 1200, HIFZ: 50 },
    });
    expect(details['after']).not.toHaveProperty('core_paisa');
    expect(details['before']).not.toHaveProperty('exams_paisa');
  });

  it('flat price (no minimum); yearly = 12 months minus the discount, then from the end of the last one', async () => {
    const flat = await school({ students: 2 });
    await setPlan(flat.id, { pricing: 'FLAT', flat: 250_000, minimum: 900_000 });
    const yearly = await school({ students: 4 });
    await setPlan(yearly.id, { cycle: 'YEARLY', discount: 10, billingStartsOn: month(-14) });

    await generate(month(-14)); // the start: 12 months, month(-14) … month(-3)
    await generate(month(-13)); // yearly: covered
    await generate(month(-3)); // flat: due; yearly: covered
    await generate(month(-2)); // yearly: the next year
    const [f] = await invoicesOf(flat.id);
    expect(f!.lines.map((l) => [l.kind, l.amountPaisa])).toEqual([['FLAT', 250_000]]);
    const y = await invoicesOf(yearly.id);
    expect(y.map((i) => iso(i.periodStart))).toEqual([month(-14), month(-2)]);
    // 4 students × (CORE 10) × 12 months = 480; minus 10% = 432.
    expect(y[1]!.lines.map((l) => [nameOf(l), l.months, l.amountPaisa])).toEqual([
      ['CORE', 12, 4 * 1000 * 12],
      ['DISCOUNT', 12, -4800],
    ]);
    expect(y[1]!.totalPaisa).toBe(43_200);
    expect(iso(y[1]!.periodEnd)).toBe(iso(new Date(Date.parse(month(10)) - 86_400_000)));
  });

  it('a change of cycle neither bills a month twice nor leaves a gap', async () => {
    // Yearly from month(-12): covers month(-12) … month(-1). Switched to monthly: nothing
    // until that year is over.
    const a = await school({ students: 1 });
    await setPlan(a.id, { cycle: 'YEARLY', billingStartsOn: month(-12) });
    await generate(month(-12));
    await setPlan(a.id, { cycle: 'MONTHLY', billingStartsOn: month(-12) });
    const covered = await generate(month(-8));
    expect(covered.skipped['exists']).toBeGreaterThanOrEqual(1);
    expect((await invoicesOf(a.id)).map((i) => [iso(i.periodStart), i.cycle])).toEqual([
      [month(-12), 'YEARLY'],
    ]);
    // Monthly until month(-10), then yearly: the year starts right after (month(-9)).
    const b = await school({ students: 1 });
    await setPlan(b.id, { billingStartsOn: month(-11) });
    await generate(month(-11));
    await generate(month(-10));
    await setPlan(b.id, { cycle: 'YEARLY', billingStartsOn: month(-11) });
    await generate(month(-9));
    expect((await invoicesOf(b.id)).map((i) => [iso(i.periodStart), i.cycle])).toEqual([
      [month(-11), 'MONTHLY'],
      [month(-10), 'MONTHLY'],
      [month(-9), 'YEARLY'],
    ]);
  });

  it('a skipped month only moves the year; a backdated year never overlaps invoiced months', async () => {
    // No students in the first month: nothing to pay; the year starts with the next month.
    const fresh = await school();
    await setPlan(fresh.id, { cycle: 'YEARLY', billingStartsOn: month(-11) });
    expect((await generate(month(-11))).skipped['free']).toBeGreaterThanOrEqual(1);
    await createStudent(app, fresh.id, 'LATE-1');
    await generate(month(-10));
    expect((await invoicesOf(fresh.id)).map((i) => [iso(i.periodStart), iso(i.periodEnd)])).toEqual(
      [[month(-10), iso(new Date(Date.parse(month(2)) - 86_400_000))]],
    );
    // Monthly for months -8 … -6, then yearly from -9: a year from -9 would overlap them.
    const b = await school({ students: 1 });
    await setPlan(b.id, { billingStartsOn: month(-8) });
    for (const m of [-8, -7, -6]) await generate(month(m));
    await setPlan(b.id, { cycle: 'YEARLY', billingStartsOn: month(-9) });
    await generate(month(-9));
    await generate(month(-5));
    expect((await invoicesOf(b.id)).map((i) => [iso(i.periodStart), i.cycle])).toEqual([
      [month(-8), 'MONTHLY'],
      [month(-7), 'MONTHLY'],
      [month(-6), 'MONTHLY'],
      [month(-5), 'YEARLY'],
    ]);
  });

  it('refuses months after next; a mispriced institute is skipped, not the whole run', async () => {
    await expect(generate(month(2))).rejects.toThrow(/PLATFORM_BAD_MONTH/);
    // The highest price (৳10 lakh) × 2 students × 12 months is past what an invoice can hold.
    const big = await school({ students: 2 });
    await setPlan(big.id, { core: 100_000_000, cycle: 'YEARLY', billingStartsOn: month(-9) });
    const fine = await school({ students: 1 });
    await setPlan(fine.id);
    const res = await generate(month(-9));
    expect(res.skipped['tooLarge']).toBeGreaterThanOrEqual(1);
    expect(await invoicesOf(big.id)).toEqual([]);
    expect(await invoicesOf(fine.id)).toHaveLength(1);
  });

  it('skips institutes in trial, suspended, without a plan, not started yet, or free', async () => {
    const trial = await school({ status: 'TRIAL', students: 1 });
    const suspended = await school({ status: 'SUSPENDED', students: 1 });
    const noPlan = await school({ students: 1 });
    await setPlan(noPlan.id, { planName: null });
    const later = await school({ students: 1 });
    await setPlan(later.id, { billingStartsOn: month(1) });
    const free = await school({ students: 1 });
    await setPlan(free.id, { core: 0, attendance: 0 });
    for (const t of [trial, suspended]) await setPlan(t.id);
    const res = await generate(month(-1));
    for (const reason of ['trial', 'suspended', 'noPlan', 'notStarted', 'free']) {
      expect(res.skipped[reason], reason).toBeGreaterThanOrEqual(1);
    }
    for (const t of [trial, suspended, noPlan, later, free]) {
      expect(await invoicesOf(t.id)).toEqual([]);
    }
  });

  it('payments: partial, then the rest marks it PAID; never more than is left', async () => {
    const t = await school({ students: 2 });
    await setPlan(t.id); // 2 × 10 = 20 taka
    await generate(month(-4));
    const [inv] = await invoicesOf(t.id);
    await expect(pay(inv!.id, 2001)).rejects.toThrow(/PLATFORM_BAD_AMOUNT/);
    const tomorrow = iso(new Date(Date.now() + 2 * 86_400_000));
    await expect(pay(inv!.id, 500, tomorrow)).rejects.toThrow(/PLATFORM_BAD_DATE/);
    await pay(inv!.id, 500);
    expect((await invoicesOf(t.id))[0]).toMatchObject({ status: 'ISSUED', paidPaisa: 500 });
    await pay(inv!.id, 1500);
    const [paid] = await invoicesOf(t.id);
    expect(paid).toMatchObject({ status: 'PAID', paidPaisa: 2000 });
    expect(paid!.payments.map((p) => [p.amountPaisa, p.method, p.recordedById])).toEqual([
      [500, 'BKASH', session.adminId],
      [1500, 'BKASH', session.adminId],
    ]);
    await expect(pay(inv!.id, 1)).rejects.toThrow(/PLATFORM_INVOICE_CLOSED/);
  });

  it('void: only without payments; the period can then be invoiced again', async () => {
    const t = await school({ students: 1 });
    await setPlan(t.id);
    await generate(month(-5));
    const [inv] = await invoicesOf(t.id);
    const voidIt = (id: string, reason = 'wrong plan') =>
      asPlatform(
        (tx) => tx.$executeRaw`SELECT platform_void_invoice(${id}::uuid, ${reason}, NULL)`,
      );
    await expect(voidIt(inv!.id, 'no')).rejects.toThrow(/PLATFORM_REASON_REQUIRED/);
    await voidIt(inv!.id);
    await generate(month(-5));
    const both = await invoicesOf(t.id);
    expect(both.map((i) => i.status).sort()).toEqual(['ISSUED', 'VOID']);
    const fresh = both.find((i) => i.status === 'ISSUED')!;
    await pay(fresh.id, 100);
    await expect(voidIt(fresh.id)).rejects.toThrow(/PLATFORM_INVOICE_HAS_PAYMENTS/);
  });

  it('overdue: issued, past its due date; in the invoice list, the institute list and detail', async () => {
    const t = await school({ students: 1 });
    await setPlan(t.id); // due in 10 days
    const issued = iso(new Date(Date.now() - 30 * 86_400_000));
    await generate(month(-6), issued);
    const rows = await asPlatform(
      (tx) => tx.$queryRaw<{ tenant_id: string; overdue: boolean; total: bigint }[]>`
        SELECT * FROM platform_list_invoices(${t.id}::uuid, NULL, true, NULL, 0, 10)`,
    );
    expect(rows.map((r) => [r.tenant_id, r.overdue])).toEqual([[t.id, true]]);
    const listed = await asPlatform(
      (tx) => tx.$queryRaw<{ id: string; overdue_count: bigint; overdue_paisa: bigint }[]>`
        SELECT * FROM platform_list_institutes(NULL, NULL, NULL, NULL, NULL, true, 0, 100)`,
    );
    expect(listed.find((r) => r.id === t.id)).toMatchObject({
      overdue_count: 1n,
      overdue_paisa: 1000n,
    });
    const [d] = await asPlatform(
      (tx) => tx.$queryRaw<{ v: { billing: Record<string, number> } }[]>`
        SELECT platform_get_institute(${t.id}::uuid) AS v`,
    );
    expect(d!.v.billing).toMatchObject({ overdueCount: 1, overduePaisa: 1000, openCount: 1 });
    await expect(generate(month(-6), iso(new Date(Date.now() + 3 * 86_400_000)))).rejects.toThrow(
      /PLATFORM_BAD_DATE/,
    );
  });

  it('activate: TRIAL → ACTIVE, billing starts next month; plan changes audited', async () => {
    const t = await school({ status: 'TRIAL' });
    await setPlan(t.id, { billingStartsOn: null });
    await asPlatform(
      (tx) => tx.$queryRaw`SELECT platform_set_institute_status(${t.id}::uuid, 'ACTIVATE',
        'trial over, paid', NULL)::text`,
    );
    const sub = await withTenant(app, t.id, (tx) => tx.tenantSubscription.findFirstOrThrow());
    expect(iso(sub.billingStartsOn!)).toBe(month(1));
    expect((await withTenant(app, t.id, (tx) => tx.tenant.findFirstOrThrow())).status).toBe(
      'ACTIVE',
    );
    const actions = (
      await owner.platformAuditLog.findMany({
        where: { targetTenantId: t.id },
        orderBy: { createdAt: 'asc' },
      })
    ).map((l) => l.action);
    expect(actions).toEqual(['INSTITUTE_PLAN', 'INSTITUTE_ACTIVATE']);
  });

  it('an institute reads only its own invoices and can write none of the billing tables', async () => {
    const a = await school({ students: 1 });
    const b = await school({ students: 1 });
    await setPlan(a.id);
    await setPlan(b.id);
    await generate(month(-7));
    const [inv] = await invoicesOf(a.id);
    expect(await invoicesOf(b.id)).toHaveLength(1);
    const seenByA = await withTenant(app, a.id, (tx) => tx.platformInvoice.findMany());
    expect(seenByA.map((i) => i.tenantId)).toEqual([a.id]);
    await expect(
      withTenant(app, a.id, (tx) =>
        tx.platformInvoice.update({ where: { id: inv!.id }, data: { status: 'PAID' } }),
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, a.id, (tx) => tx.$executeRaw`DELETE FROM platform_invoices`),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, a.id, (tx) =>
        tx.platformPayment.create({
          data: {
            tenantId: a.id,
            invoiceId: inv!.id,
            amountPaisa: 1000,
            method: 'CASH',
            paidOn: new Date(),
            recordedById: session.adminId,
          },
        }),
      ),
    ).rejects.toThrow(DENIED);
  });
});
