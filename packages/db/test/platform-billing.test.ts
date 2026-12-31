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
  BILLING_RUN_TIMEOUT,
  createStudent,
  createTenant,
  newPlatformSession,
  ownerClient,
  platformClient,
  serializeBillingRuns,
  setSignedContext,
} from './helpers.js';

// Step 8, part 3: plans, monthly invoices, payments. Invoices are tenant rows the institute may
// only read; every write goes through a platform function and is audited. See docs/platform.md.
// Self-serve step 2b (SS-2b): a price for every module as rows, MODULE lines, the monthly minimum.
// No price is written in code: these are the tests' own.

const DENIED = /permission denied/i;
const ROLLBACK = new Error('rolled back on purpose');
const iso = (d: Date) => d.toISOString().slice(0, 10);
/**
 * The first day of the month `delta` months from this month in Asia/Dhaka, as the platform
 * functions count months (the UTC month is the one before until 06:00 on every 1st).
 */
const month = (delta: number) => `${addMonths(todayIn('Asia/Dhaka').slice(0, 7), delta)}-01`;

interface Plan {
  pricing?: 'PER_STUDENT' | 'FLAT' | 'PACKAGE';
  /** Self-serve step 2c: a list package, and the updatedAt it was seen with (a copy is made). */
  packageId?: string | null;
  packageSeenAt?: string | null;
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
/** A band of a package (self-serve step 2c): its highest active-student count (null: "and more"). */
interface Band {
  upToStudents: number | null;
  pricePaisa: number;
}
interface ListedPackage {
  id: string;
  nameBn: string;
  nameEn: string;
  modules: ModuleKey[];
  bands: Band[];
  onSale: boolean;
  updatedAt: string;
}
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
  /**
   * A platform transaction that runs a billing run: the db tests' billing lock first
   * (serializeBillingRuns; the review of #215, round 2, MF2), and time to wait for it.
   */
  const asPlatformRun = <T>(fn: (tx: TenantTx) => Promise<T>) =>
    withPlatformSession(
      platform,
      session.tokenHash,
      async (tx) => {
        await serializeBillingRuns(tx);
        return fn(tx);
      },
      { timeout: BILLING_RUN_TIMEOUT },
    );
  /** platform_set_plan in the caller's platform transaction. */
  const planIn = (tx: TenantTx, tenantId: string, p: Plan = {}) =>
    tx.$executeRaw`SELECT platform_set_plan(${tenantId}::uuid,
      ${p.planName === undefined ? 'Standard' : p.planName}, ${p.pricing ?? 'PER_STUDENT'},
      ${JSON.stringify(pricesOf(p))}::jsonb, ${p.minimum ?? 0}::int,
      ${p.flat ?? 0}::int, ${p.packageId ?? null}::uuid, ${p.packageSeenAt ?? null}::timestamptz,
      ${p.cycle ?? 'MONTHLY'}, ${p.discount ?? 0}::int,
      ${p.dueDays ?? 10}::int, NULL,
      ${p.billingStartsOn === undefined ? month(-12) : p.billingStartsOn}::date, '127.0.0.1')`;
  const setPlan = (tenantId: string, p: Plan = {}) => asPlatform((tx) => planIn(tx, tenantId, p));
  const setModule = (tenantId: string, module: ModuleKey, enabled: boolean) =>
    asPlatform(
      (tx) =>
        tx.$queryRaw`SELECT platform_set_module(${tenantId}::uuid, ${module}, ${enabled}, NULL)`,
    );
  const generate = (m: string, issuedOn: string | null = null) =>
    asPlatformRun(async (tx) => {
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
      /** Self-serve (SS-15), as step 6's sign-up will mark it: the owner role (no login may). */
      selfServe?: boolean;
    } = {},
  ) => {
    const t = await createTenant(app, { status: opts.status ?? 'ACTIVE', modules: opts.modules });
    for (let i = 0; i < (opts.students ?? 0); i++) await createStudent(app, t.id, `S-${i}`);
    if (opts.selfServe) {
      await withTenant(
        owner,
        t.id,
        (tx) => tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${t.id}::uuid`,
      );
    }
    return t;
  };
  const pay = (invoiceId: string, amount: number, paidOn = iso(new Date())) =>
    asPlatform(
      // A bKash reference is recorded once (self-serve step 5b, SS-5b.9): each payment its own.
      (tx) => tx.$executeRaw`SELECT platform_record_payment(${invoiceId}::uuid, ${amount}::int,
        'BKASH', ${`TRX-${randomUUID().slice(0, 8)}`}, ${paidOn}::date, NULL)`,
    );

  /** A list package of the test's own: its id and the updatedAt a plan form would have shown. */
  const listPackage = (opts: {
    modules?: ModuleKey[];
    bands: Band[];
    onSale?: boolean;
    nameEn?: string;
  }) =>
    asPlatform(async (tx) => {
      const nameEn = opts.nameEn ?? `Package ${randomUUID().slice(0, 6)}`;
      const [row] = await tx.$queryRaw<{ id: string }[]>`
        SELECT platform_create_package(${`${nameEn} (bn)`}, ${nameEn},
          ${JSON.stringify(opts.modules ?? [])}::jsonb, ${JSON.stringify(opts.bands)}::jsonb,
          ${opts.onSale ?? true}, NULL)::text AS id`;
      return listed(tx, row!.id);
    });
  /** A package as the list shows it. */
  const listed = async (tx: TenantTx, id: string) => {
    const [row] = await tx.$queryRaw<{ v: ListedPackage[] }[]>`
      SELECT platform_list_packages() AS v`;
    return row!.v.find((p) => p.id === id)!;
  };
  const updatePackage = (pkg: ListedPackage, change: Partial<ListedPackage>) =>
    asPlatform(async (tx) => {
      const next = { ...pkg, ...change };
      await tx.$executeRaw`SELECT platform_update_package(${pkg.id}::uuid, ${next.nameBn},
        ${next.nameEn}, ${JSON.stringify(next.modules)}::jsonb, ${JSON.stringify(next.bands)}::jsonb,
        ${next.onSale}, ${pkg.updatedAt}::timestamptz, NULL)`;
      return listed(tx, pkg.id);
    });
  /** Puts the institute on the package, copied from the list as `pkg` shows it. */
  const onPackage = (tenantId: string, pkg: ListedPackage, p: Plan = {}) =>
    setPlan(tenantId, {
      pricing: 'PACKAGE',
      packageId: pkg.id,
      packageSeenAt: pkg.updatedAt,
      ...p,
    });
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
  /** A line as the PACKAGE tests compare it. */
  const packageLine = (l: {
    kind: string;
    moduleKey: string | null;
    activeStudents: number | null;
    unitPaisa: number;
    months: number;
    amountPaisa: number;
    packageNameEn: string | null;
    bandFromStudents: number | null;
    bandToStudents: number | null;
  }) =>
    l.kind === 'PACKAGE'
      ? [
          'PACKAGE',
          l.packageNameEn,
          [l.bandFromStudents, l.bandToStudents],
          l.activeStudents,
          l.unitPaisa,
          l.months,
          l.amountPaisa,
        ]
      : [nameOf(l), l.activeStudents, l.unitPaisa, l.months, l.amountPaisa];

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
      `SELECT platform_set_plan('${id}', 'x', 'FLAT', '{}', 0, 0, NULL, NULL, 'MONTHLY', 0, 10, NULL, NULL, NULL)`,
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
          ${JSON.stringify(prices)}::jsonb, ${minimum}::int, 0, NULL, NULL, 'MONTHLY', 0, 10,
          NULL, NULL, NULL)`,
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

  // ─────────────── Self-serve step 2c: packages (SS-2c.6). The tests bring their own bands. ───────────────

  it('PACKAGE: the band of the active students, at each band’s edge; one line naming it', async () => {
    // Up to 2 students ৳100, up to 4 ৳150, 5 and more ৳200. ATTENDANCE is in the package.
    const pkg = await listPackage({
      modules: ['ATTENDANCE'],
      bands: [
        { upToStudents: 2, pricePaisa: 10_000 },
        { upToStudents: 4, pricePaisa: 15_000 },
        { upToStudents: null, pricePaisa: 20_000 },
      ],
    });
    const counts = [0, 2, 3, 4, 5];
    const schools = [];
    for (const students of counts) {
      const t = await school({ modules: ['ATTENDANCE'], students });
      await onPackage(t.id, pkg);
      schools.push(t);
    }
    await generate(month(-2));
    const expected: [number, number | null, number][] = [
      [0, 2, 10_000], // no student: the first band
      [0, 2, 10_000], // exactly its upper count
      [3, 4, 15_000], // one more: the next band
      [3, 4, 15_000],
      [5, null, 20_000], // one more than the last count: the open band
    ];
    for (const [i, t] of schools.entries()) {
      const [inv] = await invoicesOf(t.id);
      const [from, to, price] = expected[i]!;
      // CORE (always included) and ATTENDANCE (in the package) have no line of their own.
      expect(inv!.lines.map(packageLine), `${counts[i]} students`).toEqual([
        ['PACKAGE', pkg.nameEn, [from, to], counts[i], price, 1, price],
      ]);
      expect(inv!.lines[0]).toMatchObject({
        moduleKey: null,
        sortOrder: 0,
        packageNameBn: pkg.nameBn,
      });
      expect(inv!.totalPaisa).toBe(price);
    }
    // The platform's invoice names the package and its band.
    const [open] = await invoicesOf(schools[4]!.id);
    const [row] = await asPlatform(
      (tx) => tx.$queryRaw<{ v: { lines: Record<string, unknown>[] } }[]>`
        SELECT platform_get_invoice(${open!.id}::uuid) AS v`,
    );
    expect(row!.v.lines).toEqual([
      expect.objectContaining({
        kind: 'PACKAGE',
        module: null,
        activeStudents: 5,
        unitPaisa: 20_000,
        package: { nameBn: pkg.nameBn, nameEn: pkg.nameEn, fromStudents: 5, toStudents: null },
      }),
    ]);
  });

  it('PACKAGE with one open band: any number of students, from 0', async () => {
    const pkg = await listPackage({ bands: [{ upToStudents: null, pricePaisa: 5000 }] });
    const t = await school({ students: 3 });
    await onPackage(t.id, pkg);
    await generate(month(-2));
    const [inv] = await invoicesOf(t.id);
    expect(inv!.lines.map(packageLine)).toEqual([
      ['PACKAGE', pkg.nameEn, [0, null], 3, 5000, 1, 5000],
    ]);
  });

  it('PACKAGE: a module on outside the package has a MODULE line per student; one off or inside has none', async () => {
    // In the package: ATTENDANCE and EXAMS (EXAMS off: included, not billed either way). On
    // outside it: FEES ৳7 and HIFZ ৳3; LIBRARY ৳4 is priced but off; DIARY is on at ৳0.
    const pkg = await listPackage({
      modules: ['ATTENDANCE', 'EXAMS'],
      bands: [{ upToStudents: null, pricePaisa: 10_000 }],
    });
    const t = await school({ modules: ['ATTENDANCE', 'FEES', 'HIFZ', 'DIARY'], students: 3 });
    await onPackage(t.id, pkg, { prices: { HIFZ: 300, LIBRARY: 400, EXAMS: 900 } });
    await generate(month(-2));
    const [inv] = await invoicesOf(t.id);
    expect(inv!.lines.map(packageLine)).toEqual([
      ['PACKAGE', pkg.nameEn, [0, null], 3, 10_000, 1, 10_000],
      ['FEES', 3, 700, 1, 2100],
      ['HIFZ', 3, 300, 1, 900],
    ]);
    // In module_key's place, as in 2b.
    expect(inv!.lines.map((l) => l.sortOrder)).toEqual([
      0,
      PRICED_MODULES.indexOf('FEES'),
      PRICED_MODULES.indexOf('HIFZ'),
    ]);
    expect(inv!.totalPaisa).toBe(13_000);
  });

  // The owner, 28 Dec 2026 (SS-2b.10), beside a package too.
  it('PACKAGE: a module outside it whose required module is off is not billed; one inside counts only when on', async () => {
    // FEES is in the package; ONLINE_PAYMENTS (needs FEES) is outside it, on and priced.
    const pkg = await listPackage({
      modules: ['FEES'],
      bands: [{ upToStudents: null, pricePaisa: 10_000 }],
    });
    const t = await school({ modules: ['ONLINE_PAYMENTS'], students: 2 });
    await onPackage(t.id, pkg, { prices: { ONLINE_PAYMENTS: 200 } });
    await generate(month(-3)); // FEES off: in the package, but off
    await setModule(t.id, 'FEES', true);
    await generate(month(-2));
    const [off, on] = await invoicesOf(t.id);
    expect(off!.lines.map(packageLine)).toEqual([
      ['PACKAGE', pkg.nameEn, [0, null], 2, 10_000, 1, 10_000],
    ]);
    // FEES on: included in the package (no line of its own); ONLINE_PAYMENTS is billed.
    expect(on!.lines.map(packageLine)).toEqual([
      ['PACKAGE', pkg.nameEn, [0, null], 2, 10_000, 1, 10_000],
      ['ONLINE_PAYMENTS', 2, 200, 1, 400],
    ]);
  });

  it('PACKAGE has no monthly minimum', async () => {
    const pkg = await listPackage({ bands: [{ upToStudents: null, pricePaisa: 1000 }] });
    const t = await school({ students: 1 });
    await onPackage(t.id, pkg, { minimum: 900_000 });
    await generate(month(-2));
    const [inv] = await invoicesOf(t.id);
    expect(inv!.lines.map((l) => l.kind)).toEqual(['PACKAGE']);
    expect(inv!.totalPaisa).toBe(1000);
  });

  it('PACKAGE yearly: 12 × (the PACKAGE and MODULE lines), then the discount', async () => {
    // ৳100 a month for the band and FEES outside it, 1 student × ৳7: ৳107 a month, ৳1,284 a year,
    // minus 10% (৳128.40) = ৳1,155.60.
    const pkg = await listPackage({ bands: [{ upToStudents: null, pricePaisa: 10_000 }] });
    const t = await school({ modules: ['FEES'], students: 1 });
    await onPackage(t.id, pkg, { cycle: 'YEARLY', discount: 10, billingStartsOn: month(-4) });
    await generate(month(-4));
    const [inv] = await invoicesOf(t.id);
    expect(
      inv!.lines.map((l) => [nameOf(l), l.unitPaisa, l.months, l.amountPaisa, l.sortOrder]),
    ).toEqual([
      ['PACKAGE', 10_000, 12, 120_000, 0],
      ['FEES', 700, 12, 8400, PRICED_MODULES.indexOf('FEES')],
      ['DISCOUNT', 0, 12, -12_840, 901],
    ]);
    expect(inv!.totalPaisa).toBe(115_560);
  });

  it('PACKAGE past what an invoice can hold is skipped (tooLarge), not the whole run', async () => {
    // The highest band price and FEES outside it at the highest price, 1 student, 12 months:
    // ৳2,40,00,000, past an invoice's ৳2,14,74,836.47. The band alone (৳1,20,00,000) is fine.
    const pkg = await listPackage({ bands: [{ upToStudents: null, pricePaisa: 100_000_000 }] });
    const big = await school({ modules: ['FEES'], students: 1 });
    await onPackage(big.id, pkg, {
      fees: 100_000_000,
      cycle: 'YEARLY',
      billingStartsOn: month(-7),
    });
    const alone = await school({ students: 1 });
    await onPackage(alone.id, pkg, { cycle: 'YEARLY', billingStartsOn: month(-7) });
    const res = await generate(month(-7));
    expect(res.skipped['tooLarge']).toBeGreaterThanOrEqual(1);
    expect(await invoicesOf(big.id)).toEqual([]);
    const [inv] = await invoicesOf(alone.id);
    expect(inv!.lines.map((l) => [nameOf(l), l.amountPaisa])).toEqual([['PACKAGE', 1_200_000_000]]);
  });

  it('a band of ৳0 writes its PACKAGE line of ৳0 beside the modules; alone, nothing is issued', async () => {
    // SS-2c.6: the line names the package the institute is on. A total of ৳0 issues nothing.
    const pkg = await listPackage({ bands: [{ upToStudents: null, pricePaisa: 0 }] });
    const withModule = await school({ modules: ['FEES'], students: 2 });
    await onPackage(withModule.id, pkg);
    const alone = await school({ students: 2 });
    await onPackage(alone.id, pkg);
    const res = await generate(month(-2));
    const [inv] = await invoicesOf(withModule.id);
    expect(inv!.lines.map(packageLine)).toEqual([
      ['PACKAGE', pkg.nameEn, [0, null], 2, 0, 1, 0],
      ['FEES', 2, 700, 1, 1400],
    ]);
    expect(inv!.totalPaisa).toBe(1400);
    expect(await invoicesOf(alone.id)).toEqual([]);
    expect(res.skipped['free']).toBeGreaterThanOrEqual(1);
  });

  it('a list change does not touch an institute: its copy stays until "Use the list package"', async () => {
    const pkg = await listPackage({
      modules: ['ATTENDANCE'],
      bands: [
        { upToStudents: 2, pricePaisa: 1000 },
        { upToStudents: null, pricePaisa: 2000 },
      ],
    });
    const t = await school({ modules: ['ATTENDANCE', 'FEES'], students: 1 });
    await onPackage(t.id, pkg);
    // The list changes: another name, FEES added, one band at ৳99.
    const changed = await updatePackage(pkg, {
      nameEn: `${pkg.nameEn} new`,
      modules: ['ATTENDANCE', 'FEES'],
      bands: [{ upToStudents: null, pricePaisa: 9900 }],
    });
    // The plan saved again for something else, the package kept (no time seen): the old copy.
    await setPlan(t.id, { pricing: 'PACKAGE', packageId: pkg.id, dueDays: 20 });
    await generate(month(-3));
    const [before] = await invoicesOf(t.id);
    expect(before!.lines.map(packageLine)).toEqual([
      ['PACKAGE', pkg.nameEn, [0, 2], 1, 1000, 1, 1000],
      ['FEES', 1, 700, 1, 700],
    ]);
    // "Use the list package" as the list shows it before it changed: stale.
    await expect(onPackage(t.id, pkg)).rejects.toThrow(/PLATFORM_STALE/);
    // As it shows it now: copied again.
    await onPackage(t.id, changed);
    await generate(month(-2));
    const [, after] = await invoicesOf(t.id);
    expect(after!.lines.map(packageLine)).toEqual([
      ['PACKAGE', changed.nameEn, [0, null], 1, 9900, 1, 9900],
    ]);
    const bands = await withTenant(app, t.id, (tx) => tx.tenantPackageBand.findMany());
    expect(bands.map((b) => [b.upToStudents, b.pricePaisa])).toEqual([[null, 9900]]);
  });

  it('a package saved while the run waits for the institute is billed whole: B’s name, modules and band', async () => {
    // A: ATTENDANCE inside, ৳10. B: FEES inside, ৳50. Both on, one student. The save of A → B
    // holds the institute while the run reaches it; the run waits, then must bill B alone
    // (PACKAGE B ৳50 + ATTENDANCE outside it). A's name and modules read before the wait with B's
    // band would give PACKAGE "A" ৳50 + FEES.
    const a = await listPackage({
      nameEn: `A ${randomUUID().slice(0, 6)}`,
      modules: ['ATTENDANCE'],
      bands: [{ upToStudents: null, pricePaisa: 1000 }],
    });
    const b = await listPackage({
      nameEn: `B ${randomUUID().slice(0, 6)}`,
      modules: ['FEES'],
      bands: [{ upToStudents: null, pricePaisa: 5000 }],
    });
    const t = await school({ modules: ['ATTENDANCE', 'FEES'], students: 1 });
    await onPackage(t.id, a);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let inSave!: (pid: number) => void;
    const savePid = new Promise<number>((r) => (inSave = r));
    const save = asPlatform(async (tx) => {
      await planIn(tx, t.id, { pricing: 'PACKAGE', packageId: b.id, packageSeenAt: b.updatedAt });
      const [me] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      inSave(me!.pid);
      await gate;
    });
    const pid = await savePid;
    const run = generate(month(-2));
    await untilBlocking(pid);
    release();
    await save;
    await run;
    const [inv] = await invoicesOf(t.id);
    expect(inv!.lines.map(packageLine)).toEqual([
      ['PACKAGE', b.nameEn, [0, null], 1, 5000, 1, 5000],
      ['ATTENDANCE', 1, 500, 1, 500],
    ]);
  });

  it('the plan’s package: needed for PACKAGE, on sale and as seen when new; audited with the copy', async () => {
    const pkg = await listPackage({
      modules: ['FEES', 'ATTENDANCE'],
      bands: [
        { upToStudents: 100, pricePaisa: 5000 },
        { upToStudents: null, pricePaisa: 8000 },
      ],
    });
    const offSale = await listPackage({
      bands: [{ upToStudents: null, pricePaisa: 1 }],
      onSale: false,
    });
    const t = await school({ students: 1 });
    await setPlan(t.id); // per student, no package
    for (const bad of [
      { pricing: 'PACKAGE' as const }, // no package
      { packageSeenAt: pkg.updatedAt }, // a time without a package
      { pricing: 'PACKAGE' as const, packageId: randomUUID(), packageSeenAt: pkg.updatedAt },
      { pricing: 'PACKAGE' as const, packageId: offSale.id, packageSeenAt: offSale.updatedAt },
      { pricing: 'PACKAGE' as const, packageId: pkg.id }, // new, but no time seen
    ]) {
      await expect(setPlan(t.id, bad)).rejects.toThrow(/PLATFORM_BAD_PACKAGE/);
    }
    await expect(
      setPlan(t.id, {
        pricing: 'PACKAGE',
        packageId: pkg.id,
        packageSeenAt: new Date(Date.parse(pkg.updatedAt) - 1000).toISOString(),
      }),
    ).rejects.toThrow(/PLATFORM_STALE/);
    await onPackage(t.id, pkg);
    const sub = await withTenant(app, t.id, (tx) => tx.tenantSubscription.findFirstOrThrow());
    expect(sub).toMatchObject({
      pricing: 'PACKAGE',
      packageId: pkg.id,
      packageNameBn: pkg.nameBn,
      packageNameEn: pkg.nameEn,
      // In module_key's order, whatever order they were given in.
      packageModules: ['ATTENDANCE', 'FEES'],
    });
    const logs = await owner.platformAuditLog.findMany({
      where: { targetTenantId: t.id, action: 'INSTITUTE_PLAN' },
      orderBy: { createdAt: 'asc' },
    });
    const details = logs.at(-1)!.details as Record<string, Record<string, unknown>>;
    expect(details['before']).toMatchObject({ package_id: null, package_bands: [] });
    expect(details['after']).toMatchObject({
      pricing: 'PACKAGE',
      package_id: pkg.id,
      package_name_en: pkg.nameEn,
      package_modules: ['ATTENDANCE', 'FEES'],
      package_bands: [
        { up_to_students: 100, price_paisa: 5000 },
        { up_to_students: null, price_paisa: 8000 },
      ],
    });
    // The list takes the package off sale: the institute keeps it, and may copy it again.
    const gone = await updatePackage(pkg, { onSale: false });
    await setPlan(t.id, { pricing: 'PACKAGE', packageId: pkg.id });
    await onPackage(t.id, gone);
    // Back to per student: the module prices were kept, and so is the copy (for a switch back).
    await setPlan(t.id, { packageId: pkg.id });
    const back = await withTenant(app, t.id, (tx) => tx.tenantSubscription.findFirstOrThrow());
    expect(back).toMatchObject({ pricing: 'PER_STUDENT', packageId: pkg.id });
    await generate(month(-2));
    const [inv] = await invoicesOf(t.id);
    expect(inv!.lines.map((l) => [nameOf(l), l.amountPaisa])).toEqual([['CORE', 1000]]);
    // The list changes meanwhile; back to the package (its id, no list time): the copy as it was,
    // although the package is off sale.
    await updatePackage(gone, {
      nameEn: `${gone.nameEn} new`,
      bands: [{ upToStudents: null, pricePaisa: 1 }],
    });
    await setPlan(t.id, { pricing: 'PACKAGE', packageId: pkg.id });
    const again = await withTenant(app, t.id, (tx) => tx.tenantSubscription.findFirstOrThrow());
    expect(again).toMatchObject({
      pricing: 'PACKAGE',
      packageId: pkg.id,
      packageNameEn: pkg.nameEn,
      packageModules: ['ATTENDANCE', 'FEES'],
    });
    await generate(month(-1));
    const [, next] = await invoicesOf(t.id);
    expect(next!.lines.map(packageLine)).toEqual([
      ['PACKAGE', pkg.nameEn, [0, 100], 1, 5000, 1, 5000],
    ]);
  });

  it('an institute on PACKAGE without a band is skipped (noPackage), never invoiced', async () => {
    const pkg = await listPackage({ bands: [{ upToStudents: null, pricePaisa: 1000 }] });
    const t = await school({ students: 1 });
    await onPackage(t.id, pkg);
    // Not possible through the functions: the owner role removes the copy's bands.
    await withTenant(owner, t.id, (tx) => tx.tenantPackageBand.deleteMany());
    const res = await generate(month(-2));
    expect(res.skipped['noPackage']).toBeGreaterThanOrEqual(1);
    expect(await invoicesOf(t.id)).toEqual([]);
  });

  // ─────────────────────────── The system run (self-serve step 3) ───────────────────────────
  // SS-3.2, SS-3.3: platform_system_generate_invoices() is the button's billing as SYSTEM: this
  // month in Asia/Dhaka, issued today, cause MONTHLY_INVOICES, with no session. These tests are
  // the file's only runs of this month: no other test invoices it. Every run of this month here,
  // the system's and the button's, is in a transaction that is rolled back (the review of #212):
  // a committed one would bill this month for every due institute in the shared CI database,
  // other files' institutes too. Only the API's test (platform-system.e2e-spec.ts) commits one,
  // through the service.

  // Self-serve step 5a (SS-5a.8): a system run bills self-serve institutes only, so this part's
  // institutes are self-serve; a platform-made one is the button's alone (its own test below).
  const subscriber = (opts: Parameters<typeof school>[0] = {}) =>
    school({ ...opts, selfServe: true });

  /**
   * One transaction, always rolled back; returns what `fn` returned. Each runs a billing run, so
   * it first takes the db tests' billing lock (serializeBillingRuns).
   */
  const rolledBack = async <T>(client: PrismaClient, fn: (tx: TenantTx) => Promise<T>) => {
    let result: { value: T } | undefined;
    await client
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
  /** The system run in the caller's transaction (the platform module's has no platform session). */
  const systemIn = async (tx: TenantTx) => {
    const [row] = await tx.$queryRaw<{ v: { created: number; skipped: Record<string, number> } }[]>`
      SELECT platform_system_generate_invoices() AS v`;
    return row!.v;
  };
  /** The test admin's platform session, in the caller's transaction (the button and the lists). */
  const sessionIn = (tx: TenantTx) =>
    tx.$executeRaw`SELECT set_config('app.platform_session', ${session.tokenHash}, true)`;
  /** No platform session again for what follows in the transaction (the platform module's runs). */
  const noSessionIn = (tx: TenantTx) =>
    tx.$executeRaw`SELECT set_config('app.platform_session', '', true)`;
  /**
   * For the tests that also read what a run wrote outside the platform functions (the platform
   * audit rows as stored, the institute's own audit row), on the owner login inside the run's own
   * transaction, which `rolledBack(owner, …)` then rolls back. On the platform login the run would
   * have to commit for another login to read them.
   *
   * `asPlatformRole` runs what follows as jantrik_platform, the platform functions' owner (a
   * definer runs alike for every caller it lets in; the platform login's own right to run them
   * is the test "needs no session, but only the platform login may run it"). As that role the
   * platform tables are readable whole. `ownRows` reads an institute's own rows as the owner,
   * with the institute's signed context, as withTenant does.
   */
  const asPlatformRole = (tx: TenantTx) => tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
  const ownRows = async <T>(tx: TenantTx, tenantId: string, read: () => Promise<T>) => {
    await tx.$executeRaw`SET LOCAL ROLE NONE`;
    await setSignedContext(tx, { tenantId });
    return read();
  };
  /** The admin's button in the caller's transaction, whose platform session is set. */
  const buttonIn = async (tx: TenantTx, m: string) => {
    const [row] = await tx.$queryRaw<{ v: { created: number; skipped: Record<string, number> } }[]>`
      SELECT platform_generate_invoices(${m}::date, NULL, '127.0.0.1') AS v`;
    return row!.v;
  };
  /** An institute's invoices of `m` as the platform reads them (a session's transaction). */
  const invoicesIn = async (tx: TenantTx, tenantId: string, m: string) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM platform_list_invoices(${tenantId}::uuid, NULL, NULL, ${m}::date, 0, 10)`;
    const out: Record<string, unknown>[] = [];
    for (const r of rows) {
      const [row] = await tx.$queryRaw<{ v: Record<string, unknown> }[]>`
        SELECT platform_get_invoice(${r.id}::uuid) AS v`;
      // Everything an invoice says but its own id.
      const { id: _id, ...rest } = row!.v;
      out.push(rest);
    }
    return out;
  };

  it('the system run bills exactly what the admin’s button bills, for every pricing, issued today', async () => {
    const thisMonth = month(0);
    // Per student below its minimum (a MINIMUM line); flat; yearly with a discount; a package
    // with a module outside it; a module on whose required module is off; and two not due.
    const minimum = await subscriber({ modules: ['ATTENDANCE'], students: 3 });
    await setPlan(minimum.id, { minimum: 10_000 });
    const flat = await subscriber({ students: 2 });
    await setPlan(flat.id, { pricing: 'FLAT', flat: 25_000 });
    const yearly = await subscriber({ modules: ['ATTENDANCE', 'FEES'], students: 2 });
    await setPlan(yearly.id, { cycle: 'YEARLY', discount: 10 });
    const pkg = await listPackage({
      modules: ['ATTENDANCE'],
      bands: [
        { upToStudents: 1, pricePaisa: 2000 },
        { upToStudents: null, pricePaisa: 5000 },
      ],
    });
    const onPkg = await subscriber({ modules: ['ATTENDANCE', 'FEES'], students: 2 });
    await onPackage(onPkg.id, pkg);
    const needs = await subscriber({ modules: ['ONLINE_PAYMENTS'], students: 1 });
    await setPlan(needs.id, { prices: { ONLINE_PAYMENTS: 400 } });
    const trial = await subscriber({ status: 'TRIAL', students: 1 });
    await setPlan(trial.id);
    const later = await subscriber({ students: 1 });
    await setPlan(later.id, { billingStartsOn: month(1) });
    const all = [minimum, flat, yearly, onPkg, needs, trial, later].map((t) => t.id);

    // The button's run, then the system run (with no session, as the platform module makes it),
    // each in a platform transaction of its own, read as the platform reads them, rolled back.
    const byAdmin = await rolledBack(platform, async (tx) => {
      await sessionIn(tx);
      await buttonIn(tx, thisMonth);
      const out: Record<string, unknown>[][] = [];
      for (const id of all) out.push(await invoicesIn(tx, id, thisMonth));
      return out;
    });
    const bySystem = await rolledBack(platform, async (tx) => {
      await systemIn(tx);
      await sessionIn(tx); // to read them
      const out: Record<string, unknown>[][] = [];
      for (const id of all) out.push(await invoicesIn(tx, id, thisMonth));
      return out;
    });

    expect(bySystem).toEqual(byAdmin);
    expect(bySystem.map((list) => list.length)).toEqual([1, 1, 1, 1, 1, 0, 0]);
    const today = todayIn('Asia/Dhaka');
    for (const [inv] of bySystem.slice(0, 5)) {
      expect(inv).toMatchObject({ periodStart: thisMonth, issuedOn: today, status: 'ISSUED' });
    }
    // What each pricing came to (the button's rules, SS-2b.6, SS-2c.6).
    const totals = bySystem.slice(0, 5).map((list) => list[0]!['totalPaisa']);
    expect(totals).toEqual([
      10_000, // per student: 3 × (৳10 + ৳5) = ৳45, up to the ৳100 minimum
      25_000, // flat
      Math.round(12 * 2 * (1000 + 500 + 700) * 0.9), // yearly, 10% off
      5000 + 2 * 700, // the package's open band, plus FEES outside the package
      1000, // CORE only: ONLINE_PAYMENTS needs FEES, which is off
    ]);
  });

  it('the system run and the button are idempotent with each other: neither invoices a month twice', async () => {
    const thisMonth = month(0);
    // Committed with no plan (`noPlan`): each gets its plan only inside its rolled-back
    // transaction below. Committed due this month, a run another file commits meanwhile (the
    // API's e2e) could invoice them first, and `second` would then be the system's, not the
    // button's (review round 3 of #212). A run skips a `noPlan` institute without locking it.
    const first = await subscriber({ modules: ['ATTENDANCE'], students: 2 });
    const second = await subscriber({ modules: ['ATTENDANCE'], students: 2 });
    // Each order in a transaction of its own, rolled back, so each starts with no invoice of this
    // month: the system run first (for `first`), then the button first (for `second`).
    const systemFirst = await rolledBack(owner, async (tx) => {
      await asPlatformRole(tx);
      await sessionIn(tx);
      await planIn(tx, first.id);
      await noSessionIn(tx); // the system runs as the platform module makes them
      await systemIn(tx);
      const again = await systemIn(tx); // a second run
      await sessionIn(tx);
      const button = await buttonIn(tx, thisMonth); // the button
      return {
        again,
        button,
        invoices: await tx.platformInvoice.findMany({
          where: { tenantId: first.id },
          orderBy: { periodStart: 'asc' },
        }),
        issued: await tx.platformAuditLog.findMany({
          where: { targetTenantId: first.id, action: 'INVOICE_ISSUE' },
        }),
      };
    });
    expect(systemFirst.again.skipped['exists']).toBeGreaterThanOrEqual(1);
    expect(systemFirst.button.skipped['exists']).toBeGreaterThanOrEqual(1);
    const [one, ...none] = systemFirst.invoices;
    expect(none).toEqual([]);
    expect(iso(one!.periodStart)).toBe(thisMonth);

    // The other way round: the button first, then the system run.
    const buttonFirst = await rolledBack(owner, async (tx) => {
      await asPlatformRole(tx);
      await sessionIn(tx);
      await planIn(tx, second.id);
      await buttonIn(tx, thisMonth);
      await systemIn(tx);
      return {
        invoices: await tx.platformInvoice.findMany({ where: { tenantId: second.id } }),
        issued: await tx.platformAuditLog.findMany({
          where: { targetTenantId: second.id, action: 'INVOICE_ISSUE' },
        }),
        own: await ownRows(tx, second.id, () =>
          tx.auditLog.findMany({ where: { entity: 'platform_invoice' } }),
        ),
      };
    });
    expect(buttonFirst.invoices).toHaveLength(1);
    const issued = [...systemFirst.issued, ...buttonFirst.issued];
    expect(issued.map((l) => [l.targetTenantId, l.actor]).sort()).toEqual(
      [
        [first.id, 'SYSTEM'],
        [second.id, 'ADMIN'],
      ].sort(),
    );
    // The button's rows are as before step 3: the admin, the ip, no cause; the institute's own row
    // names the admin.
    const admin = issued.find((l) => l.actor === 'ADMIN')!;
    expect(admin).toMatchObject({ adminId: session.adminId, ip: '127.0.0.1' });
    expect(admin.details).not.toHaveProperty('cause');
    expect(buttonFirst.own.map((l) => l.newValues)).toEqual([
      {
        periodStart: thisMonth,
        totalPaisa: 3000,
        issuedOn: todayIn('Asia/Dhaka'),
        via: 'platform',
        platformAdminId: session.adminId,
      },
    ]);
  });

  // SS-3.3 (the review of #212): an admin who voids a month (a waiver, a wrong price) decides
  // whether it is billed again. A system run (a retry, a catch-up run, a later caller) skips it as
  // `voided`; only the button bills it again.
  it('the system run never bills again a month an admin voided; the button does', async () => {
    const thisMonth = month(0);
    const x = await subscriber({ modules: ['ATTENDANCE'], students: 1 });
    await setPlan(x.id);
    // One platform transaction, rolled back: nothing of this month is kept.
    const seen = await rolledBack(platform, async (tx) => {
      await sessionIn(tx);
      const xMonth = () => tx.$queryRaw<{ id: string; status: string }[]>`
        SELECT id, status FROM platform_list_invoices(${x.id}::uuid, NULL, NULL, ${thisMonth}::date,
          0, 10)`;
      // 1. The system run issues X's month (the button is step 3's alone: it locks every
      // institute with a plan till the rollback, the review of #215, round 3, SF4); the admin
      // voids it.
      await systemIn(tx);
      const [issued] = await xMonth();
      const before = await systemIn(tx); // every due institute's month is invoiced now
      await tx.$executeRaw`SELECT platform_void_invoice(${issued!.id}::uuid, 'waived this month',
        NULL)`;
      // 2. The system run creates nothing for X, and counts it as voided.
      const after = await systemIn(tx);
      const afterSystem = (await xMonth()).map((i) => i.status);
      // 3. The admin's button bills X's month again.
      const again = await buttonIn(tx, thisMonth);
      const afterButton = (await xMonth()).map((i) => i.status).sort();
      return { before, after, afterSystem, again, afterButton };
    });
    expect(seen.before.skipped['exists']).toBeGreaterThanOrEqual(1);
    expect(seen.afterSystem).toEqual(['VOID']);
    expect(seen.after.skipped['voided']).toBe((seen.before.skipped['voided'] ?? 0) + 1);
    expect(seen.again.created).toBeGreaterThanOrEqual(1);
    expect(seen.again.skipped).not.toHaveProperty('voided'); // the button never skips as voided
    expect(seen.afterButton).toEqual(['ISSUED', 'VOID']);
  });

  /**
   * A yearly plan for `tenantId`, its year from month(-3) (month(-3) … month(8), so this month too)
   * issued by the button and voided, in one committed platform transaction (past months only).
   * Then the institute is parked with no plan (`noPlan`), so no run another test file commits
   * (the API's e2e runs beside these in CI) bills it, or lifts the hold with an admin's invoice;
   * each test gives it its plan back in its own rolled-back transaction. Parked with a plan (billed
   * from next month), it was still a candidate to every other run, whose quick look does not read
   * the billing start: a test's rolled-back plan save locked it, its run then waited on another
   * file's run, which had reached it, and Postgres broke the cycle with 40P01 (review round 3 of
   * #212). A run skips a `noPlan` institute without locking it. Returns the voided invoice.
   */
  const voidedYear = (tenantId: string) =>
    asPlatformRun(async (tx) => {
      await planIn(tx, tenantId, { cycle: 'YEARLY' });
      await buttonIn(tx, month(-3));
      const [year] = await tx.$queryRaw<{ id: string; period_start: Date; period_end: Date }[]>`
        SELECT id, period_start, period_end
        FROM platform_list_invoices(${tenantId}::uuid, NULL, NULL, NULL, 0, 10)`;
      await tx.$executeRaw`SELECT platform_void_invoice(${year!.id}::uuid, 'waived this year',
        NULL)`;
      await planIn(tx, tenantId, { cycle: 'YEARLY', planName: null });
      return year!;
    });
  /** This transaction's own rows of the platform audit log (as jantrik_platform, which reads them all). */
  const runRowsIn = (tx: TenantTx) =>
    tx.$queryRaw<{ actor: string; details: Record<string, unknown> }[]>`
      SELECT actor::text AS actor, details FROM platform_audit_logs
      WHERE action = 'INVOICES_GENERATE' AND xmin::text::bigint = txid_current() % 4294967296
      ORDER BY actor`;

  // SS-3.3, review round 2 of #212: a void holds the system run off an institute only until an
  // admin bills it again. X's year is voided; X moves to MONTHLY; the button bills one month. The
  // next system run bills X's month: no live invoice overlaps it, and the void came before the
  // button's invoice.
  it('a void holds the system run off until the button bills the institute again (any month)', async () => {
    const thisMonth = month(0);
    const x = await subscriber({ modules: ['ATTENDANCE'], students: 1 });
    const year = await voidedYear(x.id);
    // month(-3) to the last day of month(8): this month is in it.
    expect([iso(year.period_start), iso(year.period_end)]).toEqual([
      month(-3),
      iso(new Date(Date.parse(month(9)) - 86_400_000)),
    ]);
    // In one platform transaction, rolled back: nothing of this month is kept.
    const seen = await rolledBack(platform, async (tx) => {
      await sessionIn(tx);
      const xInvoices = async () =>
        (
          await tx.$queryRaw<{ period_start: Date; cycle: string; status: string }[]>`
            SELECT period_start, cycle, status
            FROM platform_list_invoices(${x.id}::uuid, NULL, NULL, NULL, 0, 10)`
        )
          .map((i) => [iso(i.period_start), i.cycle, i.status])
          .sort();
      // 1. X gets its plan back, MONTHLY (billed from month(-12)). No admin billed it since the
      // void: the system run still holds it.
      await planIn(tx, x.id);
      const held = await systemIn(tx);
      const afterHeld = await xInvoices();
      // 2. The admin's button, for last month: X's first invoice since the void.
      await buttonIn(tx, month(-1));
      // 3. The system run bills X's month.
      const next = await systemIn(tx);
      return { held, afterHeld, next, after: await xInvoices() };
    });
    expect(seen.held.skipped['voided']).toBeGreaterThanOrEqual(1);
    expect(seen.afterHeld).toEqual([[month(-3), 'YEARLY', 'VOID']]);
    expect(seen.next.created).toBeGreaterThanOrEqual(1);
    expect(seen.after).toEqual(
      [
        [month(-3), 'YEARLY', 'VOID'],
        [month(-1), 'MONTHLY', 'ISSUED'],
        [thisMonth, 'MONTHLY', 'ISSUED'],
      ].sort(),
    );
  });

  it('a void with no later button run: the system run skips the institute and its audit names it; the button’s row is as before', async () => {
    const thisMonth = month(0);
    const x = await subscriber({ modules: ['ATTENDANCE'], students: 1 });
    await voidedYear(x.id);
    // The system run, then the button (to compare its row), on the owner login as
    // jantrik_platform, which reads the stored rows; rolled back.
    const seen = await rolledBack(owner, async (tx) => {
      await asPlatformRole(tx);
      await sessionIn(tx);
      await planIn(tx, x.id, { cycle: 'YEARLY' }); // its plan back, from month(-12); no invoice
      const res = await systemIn(tx);
      const xLive = await tx.platformInvoice.findMany({
        where: { tenantId: x.id, status: { not: 'VOID' } },
      });
      await buttonIn(tx, thisMonth);
      return { res, xLive, rows: await runRowsIn(tx) };
    });
    expect(seen.res.skipped['voided']).toBeGreaterThanOrEqual(1);
    expect(seen.xLive).toEqual([]);
    const [admin, system] = seen.rows;
    expect([admin?.actor, system?.actor]).toEqual(['ADMIN', 'SYSTEM']);
    // The system run names the institutes it held, X among them, as many as it counted.
    const voided = system!.details['voidedTenants'] as string[];
    expect(voided).toContain(x.id);
    expect(voided).toHaveLength(seen.res.skipped['voided']!);
    expect(new Set(voided).size).toBe(voided.length);
    // The button's row is as before step 3: no cause, and no list.
    expect(Object.keys(admin!.details).sort()).toEqual(['created', 'issuedOn', 'month', 'skipped']);
  });

  // SS-3.3, review round 2 of #212 (the coordinator's correction): only an invoice an admin issued
  // (the button) after the void lifts its hold, never one the system run issued. The case: this
  // month an admin issues next month's invoice early with the button and voids it; a system run
  // later this month (a catch-up run, or for an institute that became due mid-month) issues this
  // month (a live invoice after the void, the system's); next month's system run must still skip
  // it. Here the voided month is month(-2), standing for next month: a committed button run of
  // next month would bill it for every due institute of the shared database. A system run of
  // month(-2) is the helper called as the system function calls it, for that month.
  it('only an invoice the button issued after the void lifts its hold, never one the system run issued', async () => {
    const thisMonth = month(0);
    const voidedMonth = month(-2);
    const x = await subscriber({ modules: ['ATTENDANCE'], students: 1 });
    // One committed platform transaction: X's month(-2) issued by the button and voided, then X
    // parked with no plan, so a run another test file commits meanwhile skips X without locking
    // it (as voidedYear does; review round 3 of #212).
    await asPlatformRun(async (tx) => {
      await planIn(tx, x.id, { billingStartsOn: voidedMonth });
      await buttonIn(tx, voidedMonth);
      const [inv] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM platform_list_invoices(${x.id}::uuid, NULL, NULL, NULL, 0, 10)`;
      await tx.$executeRaw`SELECT platform_void_invoice(${inv!.id}::uuid, 'issued early by mistake',
        NULL)`;
      await planIn(tx, x.id, { planName: null });
    });
    // On the owner login as jantrik_platform (it reads the stored rows), rolled back.
    const seen = await rolledBack(owner, async (tx) => {
      await asPlatformRole(tx);
      await sessionIn(tx);
      await planIn(tx, x.id); // its plan back (billing from month(-12)); a plan save is no invoice
      const xLive = async (m: string) =>
        (
          await tx.platformInvoice.findMany({
            where: { tenantId: x.id, status: { not: 'VOID' }, periodStart: new Date(m) },
          })
        ).map((i) => i.status);
      // 1. This month's system run issues X's month: a live invoice after the void, the system's.
      await systemIn(tx);
      const issued = (
        await tx.platformAuditLog.findMany({
          where: { targetTenantId: x.id, action: 'INVOICE_ISSUE' },
        })
      )
        .map((l) => [(l.details as { periodStart: string }).periodStart, l.actor])
        .sort();
      // 2. The system run of the voided month: still held.
      const [run] = await tx.$queryRaw<
        { v: { created: number; skipped: Record<string, number> } }[]
      >`
        SELECT generate_invoices(${voidedMonth}::date, NULL, NULL, NULL, 'SYSTEM',
          'MONTHLY_INVOICES', false, NULL) AS v`;
      const afterSystem = await xLive(voidedMonth);
      const row = (await runRowsIn(tx)).find(
        (r) => r.actor === 'SYSTEM' && r.details['month'] === voidedMonth,
      );
      // 3. The admin's button bills it.
      await buttonIn(tx, voidedMonth);
      return { issued, run: run!.v, afterSystem, row, afterButton: await xLive(voidedMonth) };
    });
    expect(seen.issued).toEqual(
      [
        [voidedMonth, 'ADMIN'],
        [thisMonth, 'SYSTEM'],
      ].sort(),
    );
    expect(seen.run.skipped['voided']).toBeGreaterThanOrEqual(1);
    expect(seen.afterSystem).toEqual([]);
    expect(seen.row?.details['voidedTenants']).toContain(x.id);
    expect(seen.afterButton).toEqual(['ISSUED']);
  });

  // SS-3.3, review round 3 of #212 (N1, defence in depth): platform_audit lets an admin session
  // write an ADMIN row with any action, entity and id. One that names a system-issued invoice must
  // not lift a hold: only the INVOICE_ISSUE row written with the invoice, in the invoice's own
  // transaction (so with its created_at), says an admin issued it.
  it('a forged ADMIN INVOICE_ISSUE row naming a system-issued invoice does not lift a hold', async () => {
    // Two years back: no other institute is billed from that far, so the committed button run
    // below bills X alone.
    const voidedMonth = month(-24);
    const systemMonth = month(-23);
    const today = todayIn('Asia/Dhaka');
    const x = await subscriber({ modules: ['ATTENDANCE'], students: 1 });
    // 1. One committed platform transaction: X's voided month issued by the button and voided,
    // then X parked with no plan (as voidedYear does).
    await asPlatformRun(async (tx) => {
      await planIn(tx, x.id, { billingStartsOn: voidedMonth });
      await buttonIn(tx, voidedMonth);
      const [inv] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM platform_list_invoices(${x.id}::uuid, NULL, NULL, NULL, 0, 10)`;
      await tx.$executeRaw`SELECT platform_void_invoice(${inv!.id}::uuid, 'waived that month',
        NULL)`;
      await planIn(tx, x.id, { planName: null });
    });
    // 2. X's following month as a system run issues it (the invoice and its SYSTEM INVOICE_ISSUE row,
    // what the hold reads), committed in a transaction of its own after the void. Written as
    // jantrik_platform, the billing's own role: a committed system run would bill every due
    // institute of the shared database and leave a SYSTEM run row, which the API's e2e and the
    // audit test below read. And the invoice must not share the forged row's transaction (its
    // created_at): a forged row from an admin's session never does.
    const issued = randomUUID();
    await owner.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
      await tx.$executeRaw`
        INSERT INTO platform_invoices (id, tenant_id, period_start, period_end, cycle, issued_on,
                                       due_on, total_paisa)
        VALUES (${issued}::uuid, ${x.id}::uuid, ${systemMonth}::date,
                (${systemMonth}::date + interval '1 month' - interval '1 day')::date, 'MONTHLY',
                ${today}::date, ${today}::date + 10, 1500)`;
      await tx.$executeRaw`
        INSERT INTO platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                         entity_id, details, ip)
        VALUES (gen_random_uuid(), NULL, 'SYSTEM', 'INVOICE_ISSUE', ${x.id}::uuid,
                'platform_invoice', ${issued},
                jsonb_build_object('periodStart', ${systemMonth}::date, 'totalPaisa', 1500,
                                   'issuedOn', ${today}::date, 'activeStudents', 1,
                                   'cause', 'MONTHLY_INVOICES'), NULL)`;
    });
    // 3, 4. On the owner login as jantrik_platform, rolled back: the forged row through
    // platform_audit with the admin's session, X's plan back, then the system run of the voided
    // month (the helper, called as the system function calls it).
    const seen = await rolledBack(owner, async (tx) => {
      await asPlatformRole(tx);
      await sessionIn(tx);
      await tx.$queryRaw`SELECT platform_audit('INVOICE_ISSUE', ${x.id}::uuid, 'platform_invoice',
        ${issued}, ${JSON.stringify({ periodStart: systemMonth })}::jsonb, '127.0.0.1')`;
      const rows = await tx.platformAuditLog.findMany({
        where: { targetTenantId: x.id, action: 'INVOICE_ISSUE', entityId: issued },
      });
      const invoice = await tx.platformInvoice.findUniqueOrThrow({ where: { id: issued } });
      await planIn(tx, x.id, { billingStartsOn: voidedMonth });
      await noSessionIn(tx);
      const [run] = await tx.$queryRaw<
        { v: { created: number; skipped: Record<string, number> } }[]
      >`
        SELECT generate_invoices(${voidedMonth}::date, NULL, NULL, NULL, 'SYSTEM',
          'MONTHLY_INVOICES', false, NULL) AS v`;
      const live = await tx.platformInvoice.findMany({
        where: { tenantId: x.id, status: { not: 'VOID' }, periodStart: new Date(voidedMonth) },
      });
      const row = (await runRowsIn(tx)).find(
        (r) => r.actor === 'SYSTEM' && r.details['month'] === voidedMonth,
      );
      return { rows, invoice, run: run!.v, live, row };
    });
    // The system's own row and the forged one, which is the admin's, after the void, and not of
    // the invoice's transaction.
    expect(seen.rows.map((l) => l.actor).sort()).toEqual(['ADMIN', 'SYSTEM']);
    const forged = seen.rows.find((l) => l.actor === 'ADMIN')!;
    expect(forged.adminId).toBe(session.adminId);
    expect(forged.createdAt.getTime()).toBeGreaterThan(seen.invoice.createdAt.getTime());
    // The system run of the voided month still holds X.
    expect(seen.run.skipped['voided']).toBeGreaterThanOrEqual(1);
    expect(seen.live).toEqual([]);
    expect(seen.row?.details['voidedTenants']).toContain(x.id);
  });

  interface ListedAudit {
    id: string;
    created_at: Date;
    action: string;
    actor: string;
    admin_name: string | null;
    target_tenant_id: string | null;
  }
  /**
   * The audit entries written since this transaction began that `match` picks, as the platform's
   * audit page reads them (platform_list_audit, newest first). Paged with the function's (time,
   * id) cursor, never read from one page: a run writes a row for each institute it bills, all with
   * the transaction's created_at and random ids, so past a page of them a row's place is random.
   * (Review round 2 of #212: the due institutes each run of this file leaves pushed the test's row
   * off the first page 3 times in 10.) Stops at the first row older than this transaction, so it
   * sees every row of it; at most 50 pages.
   */
  const listedIn = async (tx: TenantTx, match: (r: ListedAudit) => boolean) => {
    const [now] = await tx.$queryRaw<{ t: Date }[]>`SELECT now()::timestamptz(3) AS t`;
    const started = now!.t.getTime();
    const found: ListedAudit[] = [];
    let cursor: ListedAudit | undefined;
    for (let page = 0; page < 50; page++) {
      const rows = await tx.$queryRaw<ListedAudit[]>`
        SELECT id, created_at, action, actor, admin_name, target_tenant_id
        FROM platform_list_audit(${cursor?.created_at ?? null}::timestamptz,
          ${cursor?.id ?? null}::uuid, 200)`;
      found.push(...rows.filter((r) => r.created_at.getTime() >= started && match(r)));
      cursor = rows.at(-1);
      if (!cursor || cursor.created_at.getTime() < started) return found;
    }
    throw new Error('50 pages of the audit list and still this transaction’s rows');
  };

  it('a system run’s audit: SYSTEM, no admin, no ip, cause MONTHLY_INVOICES; the institute’s row says via system', async () => {
    const thisMonth = month(0);
    const since = new Date(Date.now() - 1000);
    // Committed with no plan: it gets its plan only inside the rolled-back transaction below, so
    // no run another file commits meanwhile (the API's e2e) invoices it first, and this run
    // issues its month (review round 3 of #212). A run skips a `noPlan` institute without locking
    // it.
    const t = await subscriber({ modules: ['ATTENDANCE'], students: 1 });
    // The plan, then the run (with no session, as the platform module makes it), and every read
    // of its audit in one transaction, rolled back.
    const seen = await rolledBack(owner, async (tx) => {
      await asPlatformRole(tx);
      await sessionIn(tx);
      await planIn(tx, t.id);
      await noSessionIn(tx);
      const res = await systemIn(tx);
      const issue = await tx.platformAuditLog.findMany({
        where: { targetTenantId: t.id, action: 'INVOICE_ISSUE' },
      });
      const runs = await tx.platformAuditLog.findMany({
        where: { action: 'INVOICES_GENERATE', actor: 'SYSTEM', createdAt: { gte: since } },
      });
      // As the platform's audit page reads it, paged (one page may not hold it).
      await sessionIn(tx);
      const listed = (
        await listedIn(tx, (r) => r.action === 'INVOICE_ISSUE' && r.target_tenant_id === t.id)
      ).map(({ actor, admin_name, target_tenant_id }) => ({ actor, admin_name, target_tenant_id }));
      const own = await ownRows(tx, t.id, () =>
        tx.auditLog.findMany({ where: { entity: 'platform_invoice' } }),
      );
      return { res, issue, runs, listed, own };
    });
    const { res, issue, runs, listed, own } = seen;
    expect(res.created).toBeGreaterThanOrEqual(1);
    const today = todayIn('Asia/Dhaka');
    expect(issue).toEqual([
      expect.objectContaining({
        actor: 'SYSTEM',
        adminId: null,
        ip: null,
        entity: 'platform_invoice',
        details: {
          periodStart: thisMonth,
          totalPaisa: 1500,
          issuedOn: today,
          activeStudents: 1,
          cause: 'MONTHLY_INVOICES',
        },
      }),
    ]);
    // The run's own row: the month, no date given (today in each institute's timezone), the counts.
    expect(runs.length).toBeGreaterThanOrEqual(1);
    for (const r of runs) {
      expect(r).toMatchObject({ adminId: null, ip: null, targetTenantId: null });
      expect(r.details).toMatchObject({
        month: thisMonth,
        issuedOn: null,
        cause: 'MONTHLY_INVOICES',
      });
    }
    expect(
      runs.find((r) => (r.details as { created: number }).created === res.created),
    ).toBeDefined();
    // The institute's own log: via system, and no admin.
    expect(own).toEqual([
      expect.objectContaining({
        action: 'CREATE',
        actorUserId: null,
        newValues: { periodStart: thisMonth, totalPaisa: 1500, issuedOn: today, via: 'system' },
      }),
    ]);
    // As the platform's audit page reads it.
    expect(listed).toEqual([{ actor: 'SYSTEM', admin_name: null, target_tenant_id: t.id }]);
  });

  it('the system run needs no session, but only the platform login may run it; the button still needs one', async () => {
    // No platform session in the transaction (rolled back: nothing kept).
    const res = await rolledBack(platform, async (tx) => {
      const [none] = await tx.$queryRaw<{ s: string | null }[]>`
        SELECT current_setting('app.platform_session', true) AS s`;
      expect(none!.s ?? '').toBe('');
      return systemIn(tx);
    });
    expect(res).toEqual({ created: expect.any(Number), skipped: expect.any(Object) });
    // The rest of the API (jantrik_app) cannot run it, nor the helper behind both.
    await expect(app.$queryRaw`SELECT platform_system_generate_invoices()`).rejects.toThrow(DENIED);
    const helper = (client: PrismaClient) =>
      client.$queryRaw`SELECT generate_invoices(${month(0)}::date, NULL, NULL, NULL, 'SYSTEM',
        'MONTHLY_INVOICES', false, NULL)`;
    await expect(helper(app)).rejects.toThrow(DENIED);
    await expect(helper(platform)).rejects.toThrow(DENIED);
    // The button refuses without a session, this month too.
    await expect(
      platform.$queryRaw`SELECT platform_generate_invoices(${month(0)}::date, NULL, NULL)`,
    ).rejects.toThrow(/platform session required/);
  });

  it('the helper runs only for jantrik_platform, and refuses an actor that does not fit', async () => {
    const [grants] = await owner.$queryRaw<{ who: string[] }[]>`
      SELECT ARRAY(SELECT r FROM unnest(ARRAY['public', 'jantrik_app', 'jantrik_platform',
                                              'jantrik_platform_app', 'jantrik_login_app',
                                              'jantrik_ingest_app']) AS r
                   WHERE has_function_privilege(r,
                     'generate_invoices(date, date, text, uuid, platform_actor, text, boolean, uuid)',
                     'EXECUTE')
                   ORDER BY 1) AS who`;
    expect(grants!.who).toEqual(['jantrik_platform']);
    // As its owner (the migration's role), rolled back: refused before anything is read.
    const admin = session.adminId;
    for (const [adminId, actor, ip, cause] of [
      [null, 'ADMIN', '127.0.0.1', null], // ADMIN without an admin
      [admin, 'ADMIN', '127.0.0.1', 'MONTHLY_INVOICES'], // ADMIN with a cause
      [admin, 'SYSTEM', null, 'MONTHLY_INVOICES'], // SYSTEM with an admin
      [null, 'SYSTEM', '127.0.0.1', 'MONTHLY_INVOICES'], // SYSTEM with an ip
      [null, 'SYSTEM', null, null], // SYSTEM without a cause
      [admin, 'CLI', null, null], // not an actor of the billing
    ] as const) {
      await expect(
        rolledBack(
          owner,
          (tx) =>
            tx.$queryRaw`SELECT generate_invoices(${month(0)}::date, NULL, ${ip}, ${adminId}::uuid,
            ${actor}::platform_actor, ${cause}, false, NULL)`,
        ),
        `${actor} ${adminId ? 'admin' : '-'} ${ip ?? '-'} ${cause ?? '-'}`,
      ).rejects.toThrow(/PLATFORM_BAD_ACTOR/);
    }
    // Self-serve step 5a (SS-5a.7): the first invoices are the system's alone, with no month and
    // no issue date; and `p_first` must be said.
    // One institute (the review of #215, round 1, SF7): its first invoice only.
    const one = randomUUID();
    for (const [m, issuedOn, adminId, ip, actor, cause, first, tenant] of [
      [null, null, admin, '127.0.0.1', 'ADMIN', null, true, null], // the button's actor
      [month(0), null, null, null, 'SYSTEM', 'FIRST_INVOICE', true, null], // a month
      [null, todayIn('Asia/Dhaka'), null, null, 'SYSTEM', 'FIRST_INVOICE', true, null], // a date
      [month(0), null, null, null, 'SYSTEM', 'MONTHLY_INVOICES', null, null], // not said
      [month(0), null, null, null, 'SYSTEM', 'MONTHLY_INVOICES', false, one], // a month's run
      [month(0), null, admin, '127.0.0.1', 'ADMIN', null, false, one], // the button
    ] as const) {
      await expect(
        rolledBack(
          owner,
          (tx) =>
            tx.$queryRaw`SELECT generate_invoices(${m}::date, ${issuedOn}::date, ${ip},
            ${adminId}::uuid, ${actor}::platform_actor, ${cause}, ${first}::boolean,
            ${tenant}::uuid)`,
        ),
        `${actor} ${m ?? '-'} ${issuedOn ?? '-'} ${String(first)} ${tenant ?? '-'}`,
      ).rejects.toThrow(/PLATFORM_BAD_ACTOR/);
    }
  });

  // Self-serve step 5a (SS-5a.8, owner to confirm): the system's runs bill self-serve institutes
  // only. A platform-made institute due this month is skipped as `platformMade`, unlocked, and
  // the button bills it as before (SS-15). Rolled back, as every run of this month here.
  it('a system run skips a platform-made institute (platformMade); the button bills it', async () => {
    const thisMonth = month(0);
    const made = await school({ modules: ['ATTENDANCE'], students: 1 });
    const seen = await rolledBack(owner, async (tx) => {
      await asPlatformRole(tx);
      await sessionIn(tx);
      await planIn(tx, made.id);
      await noSessionIn(tx);
      const system = await systemIn(tx);
      await sessionIn(tx);
      const afterSystem = await invoicesIn(tx, made.id, thisMonth);
      const button = await buttonIn(tx, thisMonth);
      return { system, afterSystem, button, afterButton: await invoicesIn(tx, made.id, thisMonth) };
    });
    expect(seen.system.skipped['platformMade']).toBeGreaterThanOrEqual(1);
    expect(seen.afterSystem).toEqual([]);
    expect(seen.button.skipped['platformMade']).toBeUndefined();
    expect(seen.afterButton).toHaveLength(1);
    expect(seen.afterButton[0]).toMatchObject({ periodStart: thisMonth, status: 'ISSUED' });
  });

  // SS-5a.14 (charging by days, the owner's decisions of 29 Dec 2026): the button writes the same
  // invoices as the system run, the catch-up too, and marks each month caught up once.
  it('charging by days: the button bills a month’s catch-up once, through its rerun and a month voided and billed again (since 5a-4 the new invoice carries it again, SS-5a4.2); the invoice names its days', async () => {
    const [m0, m1] = [month(-2), month(-1)];
    const day = (k: number) => `${m0.slice(0, 8)}${String(k).padStart(2, '0')} 12:00:00+06`;
    const x = await subscriber({ students: 2 });
    const seen = await rolledBack(owner, async (tx) => {
      /** Moves the setting row just recorded to `moment` (the clock cannot move). */
      const movedTo = (moment: string) =>
        ownRows(
          tx,
          x.id,
          () => tx.$executeRaw`
            UPDATE tenant_billing_settings SET effective_at = ${moment}::timestamptz
            WHERE tenant_id = ${x.id}::uuid
              AND effective_at = (SELECT max(effective_at) FROM tenant_billing_settings
                                  WHERE tenant_id = ${x.id}::uuid)`,
        );
      const asAdmin = async () => {
        await asPlatformRole(tx);
        await sessionIn(tx);
      };
      await asAdmin();
      await planIn(tx, x.id, { billingStartsOn: m0, fees: 5000 }); // CORE alone on
      await movedTo(`${m0.slice(0, 8)}01 05:00:00+06`);
      // m0 by the system's run (self-serve institutes only): the button, which locks every
      // institute with a plan till the rollback, is m1's alone, at the end (the review of #215,
      // round 3, SF4).
      await systemRunIn(tx, m0);
      await asAdmin();
      await tx.$queryRaw`SELECT platform_set_module(${x.id}::uuid, 'FEES', true, NULL)`;
      await movedTo(day(10));
      await asAdmin();
      await tx.$queryRaw`SELECT platform_set_module(${x.id}::uuid, 'FEES', false, NULL)`;
      await movedTo(day(20));
      await asAdmin();
      await buttonIn(tx, m1);
      const [carrier] = await invoicesIn(tx, x.id, m1);
      const rerun = await buttonIn(tx, m1);
      const [listed] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM platform_list_invoices(${x.id}::uuid, NULL, NULL, ${m1}::date, 0, 10)`;
      await tx.$executeRaw`SELECT platform_void_invoice(${listed!.id}::uuid, 'issued by mistake', NULL)`;
      const again = await buttonIn(tx, m1);
      const after = (await invoicesIn(tx, x.id, m1)).filter((i) => i['status'] !== 'VOID');
      return { carrier, rerun, again, after };
    });
    const n = Number(
      new Date(Date.UTC(Number(m0.slice(0, 4)), Number(m0.slice(5, 7)), 0)).getUTCDate(),
    );
    const amount = Math.floor((2 * 2 * 5000 * 11 + n) / (2 * n)); // 11 days of ৳100, half up
    expect(seen.carrier).toMatchObject({ periodStart: m1, totalPaisa: 2000 + amount });
    expect(
      (seen.carrier!['lines'] as Record<string, unknown>[]).map((l) => [
        l['kind'],
        l['amountPaisa'],
        l['catchUp'],
      ]),
    ).toEqual([
      ['MODULE', 2000, null],
      [
        'CATCH_UP',
        amount,
        {
          from: `${m0.slice(0, 8)}10`,
          to: `${m0.slice(0, 8)}20`,
          pricing: 'PER_STUDENT',
          packageNameBn: null,
          packageNameEn: null,
        },
      ],
    ]);
    expect(seen.rerun.skipped['exists']).toBeGreaterThanOrEqual(1);
    expect(seen.again.created).toBeGreaterThanOrEqual(1);
    // Billed again after the void: since 5a-4 (SS-5a4.2, default, owner to confirm: the review of
    // #221, round 1, S2) m0's days come back with it, once, on the one live invoice; before, they
    // went with the voided invoice (5a's default). Never billed twice.
    expect(seen.after).toHaveLength(1);
    expect(seen.after[0]).toMatchObject({ periodStart: m1, totalPaisa: 2000 + amount });
    expect(
      (seen.after[0]!['lines'] as Record<string, unknown>[]).map((l) => [
        l['kind'],
        l['amountPaisa'],
      ]),
    ).toEqual([
      ['MODULE', 2000],
      ['CATCH_UP', amount],
    ]);
  });

  // The security review of #215 (scans 3 to 5): the billing ledger, tenant_billing_periods, one
  // row per monthly period settled, with an invoice or at ৳0; its baseline set once.
  /**
   * The ledger: [start, why ৳0, the month of the invoice that caught it up, its invoice's month,
   * its invoice's status].
   */
  const ledgerIn = (tx: TenantTx, tenantId: string) =>
    ownRows(tx, tenantId, async () => {
      const rows = await tx.$queryRaw<{ v: (string | null)[] }[]>`
        SELECT ARRAY[b.period_start::text, b.free_reason::text, c.period_start::text,
                     i.period_start::text, i.status::text] AS v
        FROM tenant_billing_periods b
        LEFT JOIN platform_invoices c ON c.id = b.caught_up_by
        LEFT JOIN platform_invoices i ON i.id = b.invoice_id
        WHERE b.tenant_id = ${tenantId}::uuid ORDER BY b.period_start`;
      return rows.map((r) => r.v);
    });
  /** An institute's live invoices as [month, total, its lines' kinds] (a session's transaction). */
  const liveIn = async (tx: TenantTx, tenantId: string) => {
    const ids = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM platform_list_invoices(${tenantId}::uuid, NULL, NULL, NULL, 0, 50)`;
    const invoices: {
      periodStart: string;
      status: string;
      totalPaisa: number;
      lines: { kind: string }[];
    }[] = [];
    for (const { id } of ids) {
      const [row] = await tx.$queryRaw<{ v: (typeof invoices)[number] }[]>`
        SELECT platform_get_invoice(${id}::uuid) AS v`;
      invoices.push(row!.v);
    }
    return invoices
      .filter((i) => i.status !== 'VOID')
      .sort((a, b) => a.periodStart.localeCompare(b.periodStart))
      .map((i) => [i.periodStart, i.totalPaisa, i.lines.map((l) => l.kind)]);
  };
  /**
   * The system's run in the caller's transaction: a month's (the monthly run's SQL, any month), or
   * the first invoices (the daily sweep's) for no month.
   */
  const systemRunIn = async (tx: TenantTx, m: string | null) => {
    await asPlatformRole(tx);
    await noSessionIn(tx);
    const [row] = await tx.$queryRaw<{ v: { created: number; skipped: Record<string, number> } }[]>`
      SELECT generate_invoices(${m}::date, NULL, NULL, NULL, 'SYSTEM',
                               ${m === null ? 'FIRST_INVOICE' : 'MONTHLY_INVOICES'},
                               ${m === null}, NULL) AS v`;
    return row!.v;
  };
  /** All of an institute's students made INACTIVE or ACTIVE again (its own rows). */
  const studentsIn = (tx: TenantTx, tenantId: string, active: boolean) =>
    ownRows(tx, tenantId, () =>
      active
        ? tx.$executeRaw`UPDATE students SET status = 'ACTIVE' WHERE tenant_id = ${tenantId}::uuid`
        : tx.$executeRaw`UPDATE students SET status = 'INACTIVE' WHERE tenant_id = ${tenantId}::uuid`,
    );
  /** Moves the institute's setting row just recorded to `moment` (the clock cannot move). */
  const movedIn = (tx: TenantTx, tenantId: string, moment: string) =>
    ownRows(
      tx,
      tenantId,
      () => tx.$executeRaw`
        UPDATE tenant_billing_settings SET effective_at = ${moment}::timestamptz
        WHERE tenant_id = ${tenantId}::uuid
          AND effective_at = (SELECT max(effective_at) FROM tenant_billing_settings
                              WHERE tenant_id = ${tenantId}::uuid)`,
    );
  /** The admin's session in the caller's transaction, as jantrik_platform. */
  const asAdminIn = async (tx: TenantTx) => {
    await asPlatformRole(tx);
    await sessionIn(tx);
  };
  /** FEES switched by the admin, as if at `moment`. */
  const feesIn = async (tx: TenantTx, tenantId: string, on: boolean, moment: string) => {
    await asAdminIn(tx);
    await tx.$queryRaw`SELECT platform_set_module(${tenantId}::uuid, 'FEES', ${on}, NULL)`;
    await movedIn(tx, tenantId, moment);
  };
  /** Voids an institute's invoice of month `m`. */
  const voidIn = async (tx: TenantTx, tenantId: string, m: string) => {
    await asAdminIn(tx);
    const [listed] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM platform_list_invoices(${tenantId}::uuid, NULL, NULL, ${m}::date, 0, 10)`;
    await tx.$executeRaw`SELECT platform_void_invoice(${listed!.id}::uuid, 'issued by mistake', NULL)`;
  };
  /** What a test reads of an institute: its ledger and its live invoices. */
  const billedOf = async (tx: TenantTx, tenantId: string) => {
    await asAdminIn(tx);
    const invoices = await liveIn(tx, tenantId);
    return { ledger: await ledgerIn(tx, tenantId), invoices };
  };
  /** FEES for 2 students, by `days` of month `m`, half up. */
  const feesByDays = (m: string, days: number) => {
    const n = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();
    return Math.floor((2 * 2 * 5000 * days + n) / (2 * n));
  };
  const dayOf = (m: string, k: number) =>
    `${m.slice(0, 8)}${String(k).padStart(2, '0')} 12:00:00+06`;

  it('charging by days: a month at ৳0 is final, for want of students or by its setting: neither the button nor the daily sweep bills it again; its catch-up goes on the next invoice, once', async () => {
    const [m0, m1] = [month(-2), month(-1)];
    const startsOn = `${m1.slice(0, 8)}16`;
    // none: no student active at m0's run; zero: CORE at ৳0; part: its first part month (m1, from
    // the 16th) with no student active.
    const none = await subscriber({ students: 2 });
    const zero = await subscriber({ students: 2 });
    const part = await subscriber({ students: 2 });
    const seen = await rolledBack(owner, async (tx) => {
      for (const [t, core] of [
        [none, 1000],
        [zero, 0],
      ] as const) {
        await asAdminIn(tx);
        await planIn(tx, t.id, { billingStartsOn: m0, core, attendance: 0, fees: 5000 });
        await movedIn(tx, t.id, `${m0.slice(0, 8)}01 05:00:00+06`);
      }
      await asAdminIn(tx);
      await planIn(tx, part.id, { billingStartsOn: startsOn, attendance: 0 });
      for (const t of [none, part]) await studentsIn(tx, t.id, false);
      await systemRunIn(tx, m0); // none and zero at ৳0
      await systemRunIn(tx, null); // part at ৳0
      for (const t of [none, zero]) {
        await feesIn(tx, t.id, true, dayOf(m0, 10));
        await feesIn(tx, t.id, false, dayOf(m0, 20));
      }
      for (const t of [none, part]) await studentsIn(tx, t.id, true);
      const sweep = await systemRunIn(tx, null); // part: final
      const monthRun = await systemRunIn(tx, m0); // none and zero: final
      // none and zero: m1, with m0's catch-up; part: its first part month, at ৳0, final.
      await systemRunIn(tx, m1);
      const again = await systemRunIn(tx, m1);
      // The button last: it locks every institute with a plan till the rollback (the review of
      // #215, round 3, SF4).
      await asAdminIn(tx);
      const button = await buttonIn(tx, m0); // none and zero: final
      return {
        button,
        sweep,
        monthRun,
        again,
        none: await billedOf(tx, none.id),
        zero: await billedOf(tx, zero.id),
        part: await billedOf(tx, part.id),
      };
    });
    expect(seen.button.skipped['exists']).toBeGreaterThanOrEqual(2);
    expect(seen.sweep.skipped['exists']).toBeGreaterThanOrEqual(1);
    expect(seen.monthRun.skipped['exists']).toBeGreaterThanOrEqual(2);
    expect(seen.again.skipped['exists']).toBeGreaterThanOrEqual(3);
    // m0's FEES days (11) on m1's invoice, priced at m0's own count, once (the review of #215,
    // round 2, MF1): zero's 2 students; none had no student active, so its catch-up (at 0) is
    // nothing, though marked billed all the same (the count at a run: the owner decided the
    // average daily count on 30 Dec 2026, built in 5a-2).
    const catchUp = feesByDays(m0, 11);
    expect(seen.none.ledger).toEqual([
      [m0, 'NO_STUDENTS', m1, null, null],
      [m1, null, null, m1, 'ISSUED'],
    ]);
    expect(seen.none.invoices).toEqual([[m1, 2000, ['MODULE']]]);
    expect(seen.zero.ledger).toEqual([
      [m0, 'SETTING_FREE', m1, null, null],
      [m1, null, null, m1, 'ISSUED'],
    ]);
    expect(seen.zero.invoices).toEqual([[m1, catchUp, ['CATCH_UP']]]);
    expect(seen.part.ledger).toEqual([[startsOn, 'NO_STUDENTS', null, null, null]]);
    expect(seen.part.invoices).toEqual([]);
  });

  it('charging by days: a voided month billed again by the button keeps its baseline and its catch-up is billed once; a voided month not billed again gets none', async () => {
    const [m0, m1] = [month(-2), month(-1)];
    const reissued = await subscriber({ students: 2 });
    const dropped = await subscriber({ students: 2 });
    const seen = await rolledBack(owner, async (tx) => {
      for (const t of [reissued, dropped]) {
        await asAdminIn(tx);
        await planIn(tx, t.id, { billingStartsOn: m0, attendance: 0, fees: 5000 }); // CORE
        await movedIn(tx, t.id, `${m0.slice(0, 8)}01 05:00:00+06`);
      }
      await systemRunIn(tx, m0);
      for (const t of [reissued, dropped]) {
        await feesIn(tx, t.id, true, dayOf(m0, 10));
        await feesIn(tx, t.id, false, dayOf(m0, 20));
      }
      // reissued: voided, FEES on again from m1, then billed again by the button: at its
      // baseline (CORE), not the setting now.
      await voidIn(tx, reissued.id, m0);
      await feesIn(tx, reissued.id, true, `${m1.slice(0, 8)}01 05:00:00+06`);
      await asAdminIn(tx);
      await buttonIn(tx, m0);
      await voidIn(tx, dropped.id, m0); // dropped: voided after the button, never billed again
      await systemRunIn(tx, m1);
      const rerun = await systemRunIn(tx, m1);
      return {
        rerun,
        reissued: await billedOf(tx, reissued.id),
        dropped: await billedOf(tx, dropped.id),
      };
    });
    expect(seen.rerun.skipped['exists']).toBeGreaterThanOrEqual(2);
    const catchUp = feesByDays(m0, 11);
    expect(seen.reissued.ledger).toEqual([
      [m0, null, m1, m0, 'ISSUED'],
      [m1, null, null, m1, 'ISSUED'],
    ]);
    expect(seen.reissued.invoices).toEqual([
      [m0, 2000, ['MODULE']],
      [m1, 2000 + 10_000 + catchUp, ['MODULE', 'MODULE', 'CATCH_UP']],
    ]);
    expect(seen.dropped.ledger).toEqual([
      [m0, null, null, m0, 'VOID'],
      [m1, null, null, m1, 'ISSUED'],
    ]);
    expect(seen.dropped.invoices).toEqual([[m1, 2000, ['MODULE']]]);
  });

  // The review of #215, round 2 (N3): a month whose own setting is ৳0 is invoiced when it carries
  // an earlier month's catch-up. Voided, its baseline comes to ৳0 again at the button once that
  // catch-up has gone on another invoice (since 5a-4 a void gives it to the next invoice written,
  // SS-5a4.2: here the system's run of the month after), so no invoice is issued: its row becomes
  // a ৳0 row (final), and its own catch-up is still billed, once.
  it('charging by days: a voided month billed again at ৳0 becomes a ৳0 month, final, and its own catch-up is still billed once (the review of #215, round 2, N3; 5a-4)', async () => {
    const [ma, m0, m1, m2] = [month(-3), month(-2), month(-1), month(0)];
    const t = await subscriber({ students: 2 });
    const seen = await rolledBack(owner, async (tx) => {
      await asAdminIn(tx);
      await planIn(tx, t.id, { billingStartsOn: ma, core: 0, attendance: 0, fees: 5000 });
      await movedIn(tx, t.id, `${ma.slice(0, 8)}01 05:00:00+06`);
      await systemRunIn(tx, ma); // ma at ৳0
      await feesIn(tx, t.id, true, dayOf(ma, 10));
      await feesIn(tx, t.id, false, dayOf(ma, 20));
      await systemRunIn(tx, m0); // m0: ৳0 of its own, and ma's catch-up
      const issued = await billedOf(tx, t.id);
      await feesIn(tx, t.id, true, dayOf(m0, 5));
      await feesIn(tx, t.id, false, dayOf(m0, 15));
      await voidIn(tx, t.id, m0);
      // m1: ৳0 of its own, and ma's catch-up again (its carrier void); m0's waits (its own void).
      await systemRunIn(tx, m1);
      const moved = await billedOf(tx, t.id);
      await asAdminIn(tx);
      await buttonIn(tx, m0);
      const reissued = await billedOf(tx, t.id);
      // Final: neither the month's run nor the button bills it again. m2 by the system's run:
      // the button, which locks every institute with a plan, again only at the end (the review
      // of #215, round 3, SF4).
      await systemRunIn(tx, m0);
      await systemRunIn(tx, m2); // m2: ৳0 of its own, and m0's catch-up
      await asAdminIn(tx);
      const final = await buttonIn(tx, m0);
      return { issued, moved, reissued, final, after: await billedOf(tx, t.id) };
    });
    expect(seen.issued).toEqual({
      ledger: [
        [ma, 'SETTING_FREE', m0, null, null],
        [m0, null, null, m0, 'ISSUED'],
      ],
      invoices: [[m0, feesByDays(ma, 11), ['CATCH_UP']]],
    });
    expect(seen.moved).toEqual({
      ledger: [
        [ma, 'SETTING_FREE', m1, null, null],
        [m0, null, null, m0, 'VOID'],
        [m1, null, null, m1, 'ISSUED'],
      ],
      invoices: [[m1, feesByDays(ma, 11), ['CATCH_UP']]],
    });
    expect(seen.final.skipped['exists']).toBeGreaterThanOrEqual(1);
    // Billed again at ৳0: no invoice, the row at ৳0 (its catch-up not billed yet).
    expect(seen.reissued).toEqual({
      ledger: [
        [ma, 'SETTING_FREE', m1, null, null],
        [m0, 'SETTING_FREE', null, null, null],
        [m1, null, null, m1, 'ISSUED'],
      ],
      invoices: [[m1, feesByDays(ma, 11), ['CATCH_UP']]],
    });
    expect(seen.after).toEqual({
      ledger: [
        [ma, 'SETTING_FREE', m1, null, null],
        [m0, 'SETTING_FREE', m2, null, null],
        [m1, null, m2, m1, 'ISSUED'],
        [m2, null, null, m2, 'ISSUED'],
      ],
      invoices: [
        [m1, feesByDays(ma, 11), ['CATCH_UP']],
        [m2, feesByDays(m0, 11), ['CATCH_UP']],
      ],
    });
  });

  it('charging by days: a yearly invoice never covers a month the ledger holds (voided or at ৳0); a year after it carries the ended months’ catch-up', async () => {
    const [m0, m1] = [month(-2), month(-1)];
    // voided: m0's invoice voided; free: m0 at ৳0 by its setting (CORE at ৳0 then; a month at ৳0
    // for want of students has no catch-up to carry: its own count is 0, MF1).
    const voided = await subscriber({ students: 2 });
    const free = await subscriber({ students: 2 });
    const seen = await rolledBack(owner, async (tx) => {
      const plan = async (tenantId: string, cycle: 'MONTHLY' | 'YEARLY', core?: number) => {
        await asAdminIn(tx);
        await planIn(tx, tenantId, { billingStartsOn: m0, core, attendance: 0, fees: 5000, cycle });
      };
      for (const t of [voided, free]) {
        await plan(t.id, 'MONTHLY', t === free ? 0 : undefined);
        await movedIn(tx, t.id, `${m0.slice(0, 8)}01 05:00:00+06`);
      }
      await systemRunIn(tx, m0);
      await voidIn(tx, voided.id, m0);
      for (const t of [voided, free]) {
        await feesIn(tx, t.id, true, dayOf(m0, 10));
        await feesIn(tx, t.id, false, dayOf(m0, 20));
        await plan(t.id, 'YEARLY');
      }
      // The system's runs (self-serve institutes only), not the button, which locks every
      // institute with a plan till the rollback (the review of #215, round 3, SF4). It checks
      // `exists` before `voided`, as the button has no `voided`.
      const over = await systemRunIn(tx, m0); // both: `exists`
      // voided is held as `exists` (a year never covers the ledger's month), not as `voided`:
      // were the ledger rule broken, the system run's own hold would still keep the year off,
      // and only this tells the two apart (the short check of #215's round 3 fixes).
      const heldAsVoided = (await runRowsIn(tx)).some(
        (r) =>
          r.actor === 'SYSTEM' &&
          r.details['month'] === m0 &&
          ((r.details['voidedTenants'] as string[] | undefined) ?? []).includes(voided.id),
      );
      const afterOver = [await billedOf(tx, voided.id), await billedOf(tx, free.id)];
      await systemRunIn(tx, m1); // the year from m1
      return {
        over,
        heldAsVoided,
        afterOver,
        voided: await billedOf(tx, voided.id),
        free: await billedOf(tx, free.id),
      };
    });
    expect(seen.over.skipped['exists']).toBeGreaterThanOrEqual(2);
    expect(seen.heldAsVoided).toBe(false);
    expect(seen.afterOver).toEqual([
      { ledger: [[m0, null, null, m0, 'VOID']], invoices: [] },
      { ledger: [[m0, 'SETTING_FREE', null, null, null]], invoices: [] },
    ]);
    // The year from m1 (CORE for 2, twelve months): no row of its own; free's m0 caught up on
    // it (FEES, 11 days, at m0's own count, not discounted); voided's m0 gets none.
    expect(seen.voided.ledger).toEqual([[m0, null, null, m0, 'VOID']]);
    expect(seen.voided.invoices).toEqual([[m1, 24_000, ['MODULE']]]);
    expect(seen.free.ledger).toEqual([[m0, 'SETTING_FREE', m1, null, null]]);
    expect(seen.free.invoices).toEqual([[m1, 24_000 + feesByDays(m0, 11), ['MODULE', 'CATCH_UP']]]);
  });

  // SS-3.2, review round 2 of #212: the billing locks each institute, then reads it, which sees a
  // change committed meanwhile only at READ COMMITTED (MD-31). The API's transactions are READ
  // COMMITTED and check it; the helper itself also refuses any other level, for the system run
  // and the button alike. Each try is rolled back, whatever it does.
  it('the billing refuses a transaction that is not READ COMMITTED, the system run’s and the button’s', async () => {
    const runs = {
      system: (tx: TenantTx) => systemIn(tx),
      button: async (tx: TenantTx) => {
        await sessionIn(tx);
        return buttonIn(tx, month(0));
      },
    };
    const at = (
      level: 'ReadCommitted' | 'RepeatableRead' | 'Serializable',
      run: keyof typeof runs,
    ) =>
      platform.$transaction(
        async (tx) => {
          await serializeBillingRuns(tx as unknown as TenantTx);
          const res = await runs[run](tx as unknown as TenantTx);
          throw Object.assign(new Error('rolled back on purpose'), { res });
        },
        { isolationLevel: level, timeout: BILLING_RUN_TIMEOUT },
      );
    for (const level of ['RepeatableRead', 'Serializable'] as const) {
      for (const run of ['system', 'button'] as const) {
        await expect(at(level, run), `${run} at ${level}`).rejects.toThrow(
          /PLATFORM_READ_COMMITTED/,
        );
      }
    }
    // At READ COMMITTED both run.
    for (const run of ['system', 'button'] as const) {
      await expect(at('ReadCommitted', run), run).rejects.toMatchObject({
        message: 'rolled back on purpose',
        res: { created: expect.any(Number), skipped: expect.any(Object) },
      });
    }
  });
});
