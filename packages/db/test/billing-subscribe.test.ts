import { randomUUID } from 'node:crypto';
import {
  billingFirstInvoice,
  billingMonthly,
  PRICED_MODULES,
  zeroModulePrices,
  type BillingEstimate,
} from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  findOrCreateUser,
  withContext,
  withTenant,
  type PrismaClient,
  type TenantTx,
} from '../src/index.js';
import {
  appClient,
  createStudent,
  createTenant,
  newPlatformSession,
  ownerClient,
  randomPhone,
  setSignedContext,
} from './helpers.js';

// Self-serve step 5a (docs/plans/self-serve-saas.md → "Part 4 as built: subscribing and the
// monthly invoices (5a)"): billing_subscribe() with billing_apply_subscription() (SS-5a.1 to
// SS-5a.5, SS-5a.10), billing_offer() and billing_version() (SS-5a.4), the first invoice by days
// through platform_system_first_invoices() (SS-5a.6, SS-5a.7), and platform_void_held() (SS-5a.9).
//
// CI runs this file beside the API's tests on one database that is never wiped, and both the
// list (prices, minimum, billing models, packages) and a run of the first invoices or of the month
// act on everything in it. So every institute of this file is committed platform-made with no
// plan (no run of any file bills it, no lapse finds it), and everything else (self-serve, the
// trial end, the plan, the list, the exits, the subscription, the runs) happens inside one owner
// transaction that is always rolled back: no other file ever sees the list this file sets. The
// roles switch inside it (SET LOCAL ROLE): jantrik_platform for the platform's functions (they
// act alike for every caller they let in), jantrik_auth with the owner's signed context for
// billing_subscribe (its owner; the app login's own right to run it is tested apart), and the
// owner role in an institute's signed context to read its rows. The days are the database's
// (Asia/Dhaka, as every test institute's), never Node's clock.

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

type Models = 'MODULES' | 'PACKAGES' | 'BOTH';
interface Offer {
  models: Models;
  minimumPaisa: number;
  modulePrices: Record<string, number>;
  packages: {
    id: string;
    nameBn: string;
    nameEn: string;
    modules: string[];
    bands: { upToStudents: number | null; pricePaisa: number }[];
    seenAt: string;
  }[];
  onSale: boolean;
  version: string;
}
interface Subscribed {
  status: string;
  billingStartsOn: string;
  modulesChanged: boolean;
  firstInvoiceIssued: boolean;
}
interface Run {
  created: number;
  skipped: Record<string, number>;
}
interface Choice {
  packageId?: string | null;
  modules: string[];
  version?: string | null;
  offerVersion?: string | null;
}
interface School {
  id: string;
  ownerId: string;
}

describe('self-serve step 5a: subscribing and the first invoice by days', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let session: { adminId: string; tokenHash: string };

  /** One owner transaction, always rolled back; returns what `fn` returned. */
  const rolledBack = async <T>(fn: (tx: TenantTx) => Promise<T>) => {
    let result: { value: T } | undefined;
    await owner
      .$transaction(
        async (tx) => {
          result = { value: await fn(tx as unknown as TenantTx) };
          throw ROLLBACK;
        },
        { timeout: 60_000 },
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

  /** The list: every module's price (the rest 0), the minimum, the billing models. */
  const listIn = async (
    tx: TenantTx,
    l: { prices?: Partial<Record<string, number>>; minimum?: number; models?: Models } = {},
  ) => {
    await asPlatform(tx);
    await tx.$executeRaw`SELECT platform_set_module_prices(
      ${JSON.stringify({ ...zeroModulePrices(), ...l.prices })}::jsonb, NULL)`;
    await tx.$executeRaw`SELECT platform_set_monthly_minimum(${l.minimum ?? 0}::int, NULL)`;
    await tx.$executeRaw`SELECT platform_set_billing_models(${l.models ?? 'BOTH'}, NULL)`;
  };
  /** A list package of the test's own. */
  const packageIn = async (
    tx: TenantTx,
    p: {
      modules?: string[];
      bands?: { upToStudents: number | null; pricePaisa: number }[];
      onSale?: boolean;
    } = {},
  ) => {
    await asPlatform(tx);
    const nameEn = `Pack ${randomUUID().slice(0, 6)}`;
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      SELECT platform_create_package(${`${nameEn} (bn)`}, ${nameEn},
        ${JSON.stringify(p.modules ?? [])}::jsonb,
        ${JSON.stringify(p.bands ?? [{ upToStudents: null, pricePaisa: 50_000 }])}::jsonb,
        ${p.onSale ?? true}, NULL)::text AS id`;
    return { id: row!.id, nameEn };
  };
  const offerIn = async (tx: TenantTx) => {
    await asSystem(tx);
    const [row] = await tx.$queryRaw<{ v: Offer }[]>`SELECT platform_system_billing_offer() AS v`;
    return row!.v;
  };
  /** The institute's version, as GET /billing reads it (its signed context). */
  const versionIn = async (tx: TenantTx, tenantId: string) => {
    await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
    await setSignedContext(tx, { tenantId });
    const [row] = await tx.$queryRaw<{ v: string }[]>`SELECT billing_version() AS v`;
    return row!.v;
  };
  /**
   * An owner's choice, with the versions the page would have shown unless given. Another test
   * file may change the list meanwhile (CI runs the files at once: a package created or put on
   * sale moves the offer's version), so a choice whose offer version the test did not give is
   * tried again on BILLING_CHANGED, as the page reloads; a test that gives it tests the refusal.
   */
  const subscribeIn = async (tx: TenantTx, t: School, c: Choice, userId = t.ownerId) => {
    for (let tries = 1; ; tries++) {
      const version = c.version === undefined ? await versionIn(tx, t.id) : c.version;
      const offerVersion =
        c.offerVersion === undefined ? (await offerIn(tx)).version : c.offerVersion;
      await tx.$executeRaw`SAVEPOINT subscribe`;
      try {
        await tx.$executeRaw`SET LOCAL ROLE jantrik_auth`;
        await setSignedContext(tx, { tenantId: t.id, userId });
        const [row] = await tx.$queryRaw<{ v: Subscribed }[]>`
          SELECT billing_subscribe(${c.packageId ?? null}::text, ${c.modules}::text[],
                                   ${version}, ${offerVersion}) AS v`;
        await tx.$executeRaw`RELEASE SAVEPOINT subscribe`;
        return row!.v;
      } catch (error) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT subscribe`;
        const moved = /BILLING_CHANGED/.test((error as Error).message);
        if (!moved || c.offerVersion !== undefined || tries >= 5) throw error;
      }
    }
  };
  /**
   * Before a run: every institute a system run may lock (self-serve, with a plan), locked in the
   * runs' order. A run locks institutes in one order, so two runs never deadlock; but a test
   * runs two or three in one transaction, and a later one may want an institute another file's
   * run holds while that run waits for one the test's first run took (CI runs the files at
   * once). Taken in order, before any run, they are all held already.
   */
  const lockRunsIn = async (tx: TenantTx) => {
    await tx.$executeRaw`SET LOCAL ROLE NONE`;
    await tx.$queryRaw`
      SELECT t.id::text FROM tenants t JOIN tenant_subscriptions s ON s.tenant_id = t.id
      WHERE t.origin = 'SELF_SERVE' AND s.plan_name IS NOT NULL
      ORDER BY t.created_at, t.id FOR NO KEY UPDATE OF t`;
  };
  const firstInvoicesIn = async (tx: TenantTx) => {
    await lockRunsIn(tx);
    await asSystem(tx);
    const [row] = await tx.$queryRaw<{ v: Run }[]>`SELECT platform_system_first_invoices() AS v`;
    return row!.v;
  };
  const monthRunIn = async (tx: TenantTx) => {
    await lockRunsIn(tx);
    await asSystem(tx);
    const [row] = await tx.$queryRaw<{ v: Run }[]>`SELECT platform_system_generate_invoices() AS v`;
    return row!.v;
  };
  /**
   * The next month's run (its 1st), as the system's monthly run bills it then: the same SQL, as
   * SYSTEM, so it bills self-serve institutes only and locks no other file's platform-made one
   * (the admin's button would lock every institute with a plan).
   */
  const nextRunIn = async (tx: TenantTx, month: string) => {
    await lockRunsIn(tx);
    await asSystem(tx);
    const [row] = await tx.$queryRaw<{ v: Run }[]>`
      SELECT generate_invoices(${month}::date, NULL, NULL, NULL, 'SYSTEM', 'MONTHLY_INVOICES',
                               false, NULL) AS v`;
    return row!.v;
  };
  /** The modules flagged to be billed at the next run (SS-5a.14), as stored. */
  const flagsIn = async (tx: TenantTx, tenantId: string) => {
    await asOwnerRole(tx, tenantId);
    const rows = await tx.$queryRaw<{ module_key: string }[]>`
      SELECT module_key::text FROM tenant_modules
      WHERE tenant_id = ${tenantId}::uuid AND bill_next_run ORDER BY module_key`;
    return rows.map((r) => r.module_key);
  };
  /** The packages held for the next run (SS-5a.14), their English names in order. */
  const holdsIn = async (tx: TenantTx, tenantId: string) => {
    await asOwnerRole(tx, tenantId);
    const [row] = await tx.$queryRaw<{ v: { nameEn: string }[] }[]>`
      SELECT bill_next_packages AS v FROM tenant_subscriptions
      WHERE tenant_id = ${tenantId}::uuid`;
    return row!.v.map((p) => p.nameEn);
  };
  /** The platform's plan form, for a plan the test sets itself. */
  const planIn = async (
    tx: TenantTx,
    tenantId: string,
    p: {
      prices?: Partial<Record<string, number>>;
      minimum?: number;
      billingStartsOn: string | null;
      pricing?: 'PER_STUDENT' | 'FLAT';
      cycle?: 'MONTHLY' | 'YEARLY';
      trialEndsOn?: string | null;
    },
  ) => {
    await asPlatform(tx);
    await tx.$executeRaw`SELECT platform_set_plan(${tenantId}::uuid, 'Standard',
      ${p.pricing ?? 'PER_STUDENT'}, ${JSON.stringify({ ...zeroModulePrices(), ...p.prices })}::jsonb,
      ${p.minimum ?? 0}::int, 10000::int, NULL::uuid, NULL::timestamptz, ${p.cycle ?? 'MONTHLY'},
      0::int, 10::int, ${p.trialEndsOn ?? null}::date, ${p.billingStartsOn}::date, '127.0.0.1')`;
  };
  /** Self-serve (as step 6's sign-up will mark it), in a trial that ends on `trialEndsOn`. */
  const selfServeIn = async (tx: TenantTx, tenantId: string, trialEndsOn: string | null = null) => {
    await asOwnerRole(tx, tenantId);
    await tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${tenantId}::uuid`;
    await tx.$executeRaw`
      INSERT INTO tenant_subscriptions (id, tenant_id, trial_ends_on)
      VALUES (gen_random_uuid(), ${tenantId}::uuid, ${trialEndsOn}::date)
      ON CONFLICT (tenant_id) DO UPDATE SET trial_ends_on = excluded.trial_ends_on`;
  };
  /** An open exit, as the lapse (TRIAL_LAPSED), 5c (UNPAID) or an admin (ADMIN) records it. */
  const exitIn = async (
    tx: TenantTx,
    tenantId: string,
    kind: 'TRIAL_LAPSED' | 'UNPAID' | 'ADMIN',
    { archived = false }: { archived?: boolean } = {},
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
  /** The institute's plan, prices, modules and package as stored (its signed context). */
  const stateIn = async (tx: TenantTx, tenantId: string) => {
    await asOwnerRole(tx, tenantId);
    const [t] = await tx.$queryRaw<{ status: string }[]>`
      SELECT status::text FROM tenants WHERE id = ${tenantId}::uuid`;
    const [s] = await tx.$queryRaw<Record<string, unknown>[]>`
      SELECT plan_name, pricing::text, minimum_paisa, flat_paisa, cycle::text,
             yearly_discount_percent, due_days, trial_ends_on::text, billing_starts_on::text,
             package_id::text, package_name_bn, package_name_en, package_modules::text[]
      FROM tenant_subscriptions WHERE tenant_id = ${tenantId}::uuid`;
    const prices = await tx.$queryRaw<{ module_key: string; unit_paisa: number }[]>`
      SELECT module_key::text, unit_paisa FROM tenant_module_prices
      WHERE tenant_id = ${tenantId}::uuid ORDER BY module_key`;
    const modules = await tx.$queryRaw<{ module_key: string }[]>`
      SELECT module_key::text FROM tenant_modules
      WHERE tenant_id = ${tenantId}::uuid AND enabled ORDER BY module_key`;
    const bands = await tx.$queryRaw<{ up_to_students: number | null; price_paisa: number }[]>`
      SELECT up_to_students, price_paisa FROM tenant_package_bands
      WHERE tenant_id = ${tenantId}::uuid ORDER BY up_to_students NULLS LAST`;
    return {
      status: t!.status,
      plan: s!,
      prices: Object.fromEntries(prices.map((p) => [p.module_key, p.unit_paisa])),
      modules: modules.map((m) => m.module_key),
      bands: bands.map((b) => ({ upToStudents: b.up_to_students, pricePaisa: b.price_paisa })),
    };
  };
  /** An institute's invoices with their lines, as stored (the owner role, its context). */
  const invoicesIn = async (tx: TenantTx, tenantId: string) => {
    await asOwnerRole(tx, tenantId);
    const invoices = await tx.$queryRaw<
      {
        id: string;
        period_start: string;
        period_end: string;
        cycle: string;
        issued_on: string;
        due_on: string;
        status: string;
        total_paisa: number;
      }[]
    >`
      SELECT id::text, period_start::text, period_end::text, cycle::text, issued_on::text,
             due_on::text, status::text, total_paisa
      FROM platform_invoices WHERE tenant_id = ${tenantId}::uuid
      ORDER BY period_start, created_at`;
    const out = [];
    for (const i of invoices) {
      const lines = await tx.$queryRaw<
        {
          kind: string;
          module_key: string | null;
          active_students: number | null;
          unit_paisa: number;
          months: number;
          amount_paisa: number;
        }[]
      >`
        SELECT kind::text, module_key::text, active_students, unit_paisa, months, amount_paisa
        FROM platform_invoice_lines WHERE invoice_id = ${i.id}::uuid ORDER BY sort_order`;
      out.push({ ...i, lines });
    }
    return out;
  };
  /** The platform's audit rows of an institute written in this transaction, oldest first. */
  const platformAuditIn = async (tx: TenantTx, tenantId: string) => {
    await tx.$executeRaw`SET LOCAL ROLE NONE`;
    return tx.$queryRaw<
      { action: string; actor: string; admin_id: string | null; details: Record<string, unknown> }[]
    >`
      SELECT action, actor::text, admin_id::text, details FROM platform_audit_logs
      WHERE target_tenant_id = ${tenantId}::uuid AND created_at = now()::timestamptz(3)
      ORDER BY action, entity_id`;
  };
  /** The institute's own audit rows written in this transaction. */
  const ownAuditIn = async (tx: TenantTx, tenantId: string) => {
    await asOwnerRole(tx, tenantId);
    return tx.$queryRaw<
      {
        entity: string;
        action: string;
        actor_user_id: string | null;
        old_values: Record<string, unknown> | null;
        new_values: Record<string, unknown> | null;
      }[]
    >`
      SELECT entity, action::text, actor_user_id::text, old_values, new_values FROM audit_logs
      WHERE tenant_id = ${tenantId}::uuid AND created_at = now()::timestamptz(3)
      ORDER BY entity, new_values ->> 'module'`;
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
    opts: { status?: 'TRIAL' | 'ACTIVE' | 'SUSPENDED'; modules?: string[]; students?: number } = {},
  ): Promise<School> => {
    const t = await createTenant(app, {
      status: opts.status ?? 'TRIAL',
      modules: opts.modules as never,
    });
    for (let i = 0; i < (opts.students ?? 0); i++) await createStudent(app, t.id, `S-${i}`);
    return { id: t.id, ownerId: await memberOf(t.id, 'OWNER') };
  };

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    session = await newPlatformSession(owner);
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect()]);
  });

  // ─────────────────────────── The offer and the versions (SS-5a.4, SS-5a.5) ───────────────────────────

  it('the offer: every module’s list price, the minimum, the models and the packages on sale, with a version', async () => {
    const seen = await rolledBack(async (tx) => {
      await listIn(tx, { prices: { CORE: 1000, FEES: 300 }, minimum: 20_000, models: 'BOTH' });
      const onSale = await packageIn(tx, {
        modules: ['ATTENDANCE'],
        bands: [
          { upToStudents: 100, pricePaisa: 50_000 },
          { upToStudents: null, pricePaisa: 90_000 },
        ],
      });
      const offSale = await packageIn(tx, { onSale: false });
      const both = await offerIn(tx);
      // The version is the same text whatever the session's time zone.
      await tx.$executeRaw`SET LOCAL TIME ZONE 'America/New_York'`;
      const elsewhere = await offerIn(tx);
      await tx.$executeRaw`SET LOCAL TIME ZONE 'Asia/Dhaka'`;
      // A list price change, then models without packages, then nothing on sale.
      await listIn(tx, { prices: { CORE: 1001, FEES: 300 }, minimum: 20_000, models: 'BOTH' });
      const repriced = await offerIn(tx);
      await listIn(tx, { prices: { CORE: 1001 }, models: 'MODULES' });
      const modulesOnly = await offerIn(tx);
      await listIn(tx, { models: 'MODULES' });
      const nothing = await offerIn(tx);
      await listIn(tx, { models: 'PACKAGES' });
      const packagesOnly = await offerIn(tx);
      return { both, elsewhere, repriced, modulesOnly, nothing, packagesOnly, onSale, offSale };
    });
    expect(Object.keys(seen.both.modulePrices).sort()).toEqual([...PRICED_MODULES].sort());
    expect(seen.both).toMatchObject({
      models: 'BOTH',
      minimumPaisa: 20_000,
      onSale: true,
      version: expect.stringMatching(/^[0-9a-f]{32}$/),
    });
    expect(seen.both.modulePrices).toEqual({ ...zeroModulePrices(), CORE: 1000, FEES: 300 });
    const mine = seen.both.packages.find((p) => p.id === seen.onSale.id);
    expect(mine).toEqual({
      id: seen.onSale.id,
      nameBn: `${seen.onSale.nameEn} (bn)`,
      nameEn: seen.onSale.nameEn,
      modules: ['ATTENDANCE'],
      bands: [
        { upToStudents: 100, pricePaisa: 50_000 },
        { upToStudents: null, pricePaisa: 90_000 },
      ],
      seenAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
    });
    expect(seen.both.packages.some((p) => p.id === seen.offSale.id)).toBe(false);
    expect(seen.elsewhere).toEqual(seen.both);
    expect(seen.repriced.version).not.toBe(seen.both.version);
    // MODULES: no package is offered; with a price above 0 it is on sale, with none it is not.
    expect(seen.modulesOnly).toMatchObject({ models: 'MODULES', packages: [], onSale: true });
    expect(seen.nothing).toMatchObject({ models: 'MODULES', packages: [], onSale: false });
    // PACKAGES: on sale through this file's package (others' may be too).
    expect(seen.packagesOnly.onSale).toBe(true);
  });

  it('the institute’s version changes with a plan save, a module switch and a status change', async () => {
    const t = await school({ status: 'ACTIVE' });
    const seen = await rolledBack(async (tx) => {
      const before = await versionIn(tx, t.id);
      const again = await versionIn(tx, t.id);
      await planIn(tx, t.id, { billingStartsOn: null });
      const planned = await versionIn(tx, t.id);
      await asPlatform(tx);
      await tx.$queryRaw`SELECT platform_set_module(${t.id}::uuid, 'FEES', true, NULL)`;
      const switched = await versionIn(tx, t.id);
      await tx.$queryRaw`SELECT platform_set_institute_status(${t.id}::uuid, 'SUSPEND',
        'a test suspension', NULL)`;
      const suspended = await versionIn(tx, t.id);
      return { before, again, planned, switched, suspended };
    });
    expect(seen.before).toMatch(/^[0-9a-f]{32}$/);
    expect(seen.again).toBe(seen.before);
    const all = [seen.before, seen.planned, seen.switched, seen.suspended];
    expect(new Set(all).size).toBe(all.length);
  });

  // ─────────────────────────── Subscribing (SS-5a.1 to SS-5a.3) ───────────────────────────

  it('from a trial: the list prices copied, MONTHLY, 10 days, modules as chosen, ACTIVE, billing from the day after the trial', async () => {
    const t = await school({ modules: ['ATTENDANCE', 'EXAMS'] });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const trialEndsOn = plus(today, 5);
      await selfServeIn(tx, t.id, trialEndsOn);
      await listIn(tx, { prices: { CORE: 1000, FEES: 400, LIBRARY: 200 }, minimum: 15_000 });
      const result = await subscribeIn(tx, t, { modules: ['FEES', 'LIBRARY'] });
      const state = await stateIn(tx, t.id);
      const platformRows = await platformAuditIn(tx, t.id);
      const ownRows = await ownAuditIn(tx, t.id);
      const first = await firstInvoicesIn(tx);
      return { today, trialEndsOn, result, state, platformRows, ownRows, first };
    });
    const startsOn = plus(seen.trialEndsOn, 1);
    expect(seen.result).toEqual({
      status: 'ACTIVE',
      billingStartsOn: startsOn,
      modulesChanged: true,
      firstInvoiceIssued: false,
    });
    expect(seen.state.status).toBe('ACTIVE');
    expect(seen.state.plan).toMatchObject({
      plan_name: 'Build your own',
      pricing: 'PER_STUDENT',
      minimum_paisa: 15_000,
      cycle: 'MONTHLY',
      yearly_discount_percent: 0,
      due_days: 10,
      trial_ends_on: seen.trialEndsOn,
      billing_starts_on: startsOn,
      package_id: null,
    });
    // Every module's list price, exactly (a missing row is 0).
    expect(seen.state.prices).toEqual({
      ...zeroModulePrices(),
      CORE: 1000,
      FEES: 400,
      LIBRARY: 200,
    });
    // CORE, and exactly the modules chosen: ATTENDANCE and EXAMS off, FEES and LIBRARY on.
    expect(seen.state.modules).toEqual(['CORE', 'FEES', 'LIBRARY']);
    // The platform's rows: the plan, each switch and the activation, SYSTEM with the cause and
    // the owner, no admin.
    const actions = seen.platformRows.map((r) => [r.action, r.details['module'] ?? null]);
    expect(actions).toEqual([
      ['INSTITUTE_ACTIVATE', null],
      ['INSTITUTE_MODULE_OFF', 'ATTENDANCE'],
      ['INSTITUTE_MODULE_OFF', 'EXAMS'],
      ['INSTITUTE_MODULE_ON', 'FEES'],
      ['INSTITUTE_MODULE_ON', 'LIBRARY'],
      ['INSTITUTE_PLAN', null],
    ]);
    for (const row of seen.platformRows) {
      expect(row).toMatchObject({ actor: 'SYSTEM', admin_id: null });
      expect(row.details).toMatchObject({ cause: 'BILLING_SUBSCRIBE', userId: t.ownerId });
    }
    // The institute's own rows name the owner, via the system.
    expect(seen.ownRows.map((r) => [r.entity, r.new_values?.['module'] ?? null])).toEqual([
      ['tenant', null],
      ['tenant_module', 'ATTENDANCE'],
      ['tenant_module', 'EXAMS'],
      ['tenant_module', 'FEES'],
      ['tenant_module', 'LIBRARY'],
      ['tenant_subscription', null],
    ]);
    for (const row of seen.ownRows) {
      expect(row.actor_user_id).toBe(t.ownerId);
      expect(row.new_values).toMatchObject({ via: 'system', cause: 'BILLING_SUBSCRIBE' });
    }
    // Billing has not started: no first invoice yet.
    expect(seen.first.skipped['notStarted']).toBeGreaterThanOrEqual(1);
  });

  it('with a package: its names, modules and bands copied; its modules on, another beside it billed per student', async () => {
    const t = await school({ modules: ['FEES'] });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await selfServeIn(tx, t.id, plus(today, 3));
      await listIn(tx, { prices: { CORE: 1000, LIBRARY: 300 } });
      const pkg = await packageIn(tx, {
        modules: ['ATTENDANCE', 'EXAMS'],
        bands: [
          { upToStudents: 50, pricePaisa: 40_000 },
          { upToStudents: null, pricePaisa: 70_000 },
        ],
      });
      const result = await subscribeIn(tx, t, { packageId: pkg.id, modules: ['LIBRARY'] });
      return { pkg, result, state: await stateIn(tx, t.id) };
    });
    expect(seen.result.status).toBe('ACTIVE');
    expect(seen.state.plan).toMatchObject({
      plan_name: seen.pkg.nameEn,
      pricing: 'PACKAGE',
      package_id: seen.pkg.id,
      package_name_bn: `${seen.pkg.nameEn} (bn)`,
      package_name_en: seen.pkg.nameEn,
      package_modules: ['ATTENDANCE', 'EXAMS'],
    });
    expect(seen.state.bands).toEqual([
      { upToStudents: 50, pricePaisa: 40_000 },
      { upToStudents: null, pricePaisa: 70_000 },
    ]);
    expect(seen.state.modules).toEqual(['ATTENDANCE', 'CORE', 'EXAMS', 'LIBRARY']);
    expect(seen.state.prices).toMatchObject({ CORE: 1000, LIBRARY: 300 });
  });

  it('a trial past its end, not lapsed yet: billing starts today and its first invoice is issued with the choice', async () => {
    const t = await school({ students: 2 });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await selfServeIn(tx, t.id, plus(today, -1));
      await listIn(tx, { prices: { CORE: 3000 } });
      const result = await subscribeIn(tx, t, { modules: [] });
      // Written by the choice itself, in its own transaction (the review of #215, round 1, SF7):
      // no sweep has run.
      const invoices = await invoicesIn(tx, t.id);
      const rows = await platformAuditIn(tx, t.id);
      const swept = await firstInvoicesIn(tx);
      return { today, result, invoices, rows, swept, after: await invoicesIn(tx, t.id) };
    });
    expect(seen.result).toEqual({
      status: 'ACTIVE',
      billingStartsOn: seen.today,
      modulesChanged: false,
      firstInvoiceIssued: true,
    });
    // As the sweep issues it: SYSTEM, cause FIRST_INVOICE; the sweep then finds it.
    expect(
      seen.rows
        .filter((r) => r.action === 'INVOICE_ISSUE')
        .map((r) => [r.actor, r.details['cause']]),
    ).toEqual([['SYSTEM', 'FIRST_INVOICE']]);
    expect(seen.swept.skipped['exists']).toBeGreaterThanOrEqual(1);
    expect(seen.after).toEqual(seen.invoices);
    const days = Number(monthEnd(seen.today).slice(8)) - Number(seen.today.slice(8)) + 1;
    expect(seen.invoices).toHaveLength(1);
    expect(seen.invoices[0]).toMatchObject({
      period_start: seen.today,
      period_end: monthEnd(seen.today),
      cycle: 'MONTHLY',
      issued_on: seen.today,
      due_on: plus(seen.today, 10),
      status: 'ISSUED',
      total_paisa: Math.round((2 * 3000 * days) / daysOf(seen.today)),
    });
  });

  it('a lapsed trial (read-only or not moved yet): billing today, its status kept, the first invoice with the choice; then it waits for the payment', async () => {
    const moved = await school({ students: 1 });
    const notMoved = await school({ students: 1 });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await listIn(tx, { prices: { CORE: 2000, FEES: 500 } });
      const out: Record<string, unknown> = { today };
      for (const [name, t, archived] of [
        ['moved', moved, true],
        ['notMoved', notMoved, false],
      ] as const) {
        await selfServeIn(tx, t.id, plus(today, -3));
        await exitIn(tx, t.id, 'TRIAL_LAPSED', { archived });
        const result = await subscribeIn(tx, t, { modules: ['FEES'] });
        const state = await stateIn(tx, t.id);
        const invoices = await invoicesIn(tx, t.id); // issued with the choice (SF7)
        await firstInvoicesIn(tx);
        const again = await attempt(tx, () => subscribeIn(tx, t, { modules: [] }));
        out[name] = { result, state, invoices, again, after: await invoicesIn(tx, t.id) };
      }
      return out as {
        today: string;
        moved: Record<string, never>;
        notMoved: Record<string, never>;
      };
    });
    const today = seen.today;
    const days = Number(monthEnd(today).slice(8)) - Number(today.slice(8)) + 1;
    for (const [name, status] of [
      ['moved', 'ARCHIVED'],
      ['notMoved', 'TRIAL'],
    ] as const) {
      const s = seen[name] as unknown as {
        result: Subscribed;
        state: { status: string; modules: string[]; plan: Record<string, unknown> };
        invoices: { period_start: string; period_end: string; total_paisa: number }[];
        again: string | null;
        after: unknown[];
      };
      expect(s.result, name).toEqual({
        status,
        billingStartsOn: today,
        modulesChanged: true, // FEES on
        firstInvoiceIssued: true,
      });
      expect(s.after, name).toEqual(s.invoices);
      expect(s.state.status, name).toBe(status);
      expect(s.state.modules, name).toEqual(['CORE', 'FEES']);
      expect(s.state.plan['billing_starts_on'], name).toBe(today);
      expect(s.invoices, name).toHaveLength(1);
      expect(s.invoices[0], name).toMatchObject({
        period_start: today,
        period_end: monthEnd(today),
        total_paisa:
          Math.round((2000 * days) / daysOf(today)) + Math.round((500 * days) / daysOf(today)),
      });
      expect(s.again, name).toMatch(/BILLING_CLOSED/);
    }
  });

  it('a lapsed trial whose choice came to ৳0 got no invoice and may choose again', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await listIn(tx, { prices: { CORE: 2000 } });
      await selfServeIn(tx, t.id, plus(today, -3));
      await exitIn(tx, t.id, 'TRIAL_LAPSED', { archived: true });
      // No active student and no minimum: ৳0, no invoice (SS-5a.5).
      const free = await subscribeIn(tx, t, { modules: [] });
      // The list gains a minimum; the owner chooses again (the last choice counts).
      await listIn(tx, { prices: { CORE: 2000 }, minimum: 31_000 });
      const priced = await subscribeIn(tx, t, { modules: ['FEES'] });
      return { today, free, priced, invoices: await invoicesIn(tx, t.id) };
    });
    expect(seen.free.firstInvoiceIssued).toBe(false);
    expect(seen.priced.firstInvoiceIssued).toBe(true);
    const days = Number(monthEnd(seen.today).slice(8)) - Number(seen.today.slice(8)) + 1;
    expect(seen.invoices.map((i) => [i.period_start, i.total_paisa])).toEqual([
      [seen.today, Math.round((31_000 * days) / daysOf(seen.today))],
    ]);
  });

  it('a lapsed trial is billed from its owner’s choice only: a billing start an admin set on it issues nothing (the review of #215, round 1, SF5)', async () => {
    const moved = await school({ students: 1 });
    const notMoved = await school({ students: 1 });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const out: Record<string, unknown> = {};
      for (const [name, t, archived] of [
        ['moved', moved, true],
        ['notMoved', notMoved, false],
      ] as const) {
        await selfServeIn(tx, t.id, plus(today, -3));
        await exitIn(tx, t.id, 'TRIAL_LAPSED', { archived });
        // A platform admin's plan form, billing from today: not the owner's choice.
        await planIn(tx, t.id, {
          prices: { CORE: 2000 },
          billingStartsOn: today,
          trialEndsOn: plus(today, -3),
        });
        await firstInvoicesIn(tx);
        out[name] = await invoicesIn(tx, t.id);
      }
      return out;
    });
    expect(seen).toEqual({ moved: [], notMoved: [] });
  });

  it('a lapsed trial whose first invoice an admin voided: the sweep holds it; its owner’s new choice issues it again (the review of #215, round 1, SF4)', async () => {
    const t = await school({ students: 1 });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await listIn(tx, { prices: { CORE: 2000, FEES: 500 } });
      await selfServeIn(tx, t.id, plus(today, -3));
      await exitIn(tx, t.id, 'TRIAL_LAPSED', { archived: true });
      const first = await subscribeIn(tx, t, { modules: ['FEES'] });
      const [issued] = await invoicesIn(tx, t.id);
      await asPlatform(tx);
      await tx.$executeRaw`SELECT platform_void_invoice(${issued!.id}::uuid,
        'wrong modules', NULL)`;
      // The daily sweep honours the void (SS-3.3): nothing issued again by itself.
      await firstInvoicesIn(tx);
      const afterSweep = (await invoicesIn(tx, t.id)).map((i) => i.status);
      // Its owner, still read-only, chooses again: made after the void, the choice issues it.
      const again = await subscribeIn(tx, t, { modules: [] });
      const invoices = await invoicesIn(tx, t.id);
      // Then the sweep finds it.
      const swept = await firstInvoicesIn(tx);
      return { today, first, afterSweep, again, invoices, swept };
    });
    expect(seen.first.firstInvoiceIssued).toBe(true);
    expect(seen.afterSweep).toEqual(['VOID']);
    expect(seen.again.firstInvoiceIssued).toBe(true);
    const days = Number(monthEnd(seen.today).slice(8)) - Number(seen.today.slice(8)) + 1;
    // Both from this transaction: the same period start and created_at, so in no set order.
    const byStatus = seen.invoices.map((i) => [i.status, i.total_paisa] as const).sort();
    expect(byStatus).toEqual([
      ['ISSUED', Math.round((2000 * days) / daysOf(seen.today))],
      ['VOID', expect.any(Number)],
    ]);
    expect(seen.swept.created).toBe(0);
  });

  it('an ACTIVE subscriber’s change keeps its own prices and billing start; FLAT or YEARLY is refused', async () => {
    const t = await school({ status: 'ACTIVE', modules: ['FEES'] });
    const custom = await school({ status: 'ACTIVE' });
    const yearly = await school({ status: 'ACTIVE' });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const startsOn = plus(today, -40);
      await selfServeIn(tx, t.id);
      // As a platform admin set them: its own prices, not the list's.
      await planIn(tx, t.id, {
        prices: { CORE: 777, FEES: 55 },
        minimum: 999,
        billingStartsOn: startsOn,
      });
      await listIn(tx, { prices: { CORE: 5000, FEES: 5000, DIARY: 5000 }, minimum: 50_000 });
      const pkg = await packageIn(tx, { modules: ['DIARY'] });
      const changed = await subscribeIn(tx, t, { modules: ['LIBRARY'] });
      const afterChange = await stateIn(tx, t.id);
      const rows = await platformAuditIn(tx, t.id);
      // Then a package: copied from the list, its own prices kept.
      const onPackage = await subscribeIn(tx, t, { packageId: pkg.id, modules: [] });
      const afterPackage = await stateIn(tx, t.id);
      // A platform admin's deal is theirs to change.
      for (const [x, p] of [
        [custom, { pricing: 'FLAT' }],
        [yearly, { cycle: 'YEARLY' }],
      ] as const) {
        await selfServeIn(tx, x.id);
        await planIn(tx, x.id, { ...p, billingStartsOn: monthStart(today) });
      }
      const refused = [
        await attempt(tx, () => subscribeIn(tx, custom, { modules: [] })),
        await attempt(tx, () => subscribeIn(tx, yearly, { modules: [] })),
      ];
      return { startsOn, changed, afterChange, rows, onPackage, afterPackage, refused, pkg };
    });
    expect(seen.changed).toEqual({
      status: 'ACTIVE',
      billingStartsOn: seen.startsOn,
      modulesChanged: true,
      firstInvoiceIssued: false,
    });
    expect(seen.afterChange.prices).toMatchObject({ CORE: 777, FEES: 55, DIARY: 0 });
    expect(seen.afterChange.plan).toMatchObject({
      minimum_paisa: 999,
      billing_starts_on: seen.startsOn,
      plan_name: 'Build your own',
    });
    expect(seen.afterChange.modules).toEqual(['CORE', 'LIBRARY']);
    expect(seen.rows.map((r) => r.action)).not.toContain('INSTITUTE_ACTIVATE');
    expect(seen.onPackage.billingStartsOn).toBe(seen.startsOn);
    expect(seen.afterPackage.plan).toMatchObject({ pricing: 'PACKAGE', package_id: seen.pkg.id });
    expect(seen.afterPackage.prices).toMatchObject({ CORE: 777, FEES: 55 });
    expect(seen.afterPackage.modules).toEqual(['CORE', 'DIARY']);
    expect(seen.refused).toEqual([
      expect.stringMatching(/BILLING_CLOSED/),
      expect.stringMatching(/BILLING_CLOSED/),
    ]);
  });

  it('refuses a person who is not an ACTIVE owner, and an institute it does not serve; nothing is written', async () => {
    const t = await school();
    const admin = await memberOf(t.id, 'ADMIN');
    const disabled = await memberOf(t.id, 'OWNER', 'DISABLED');
    const made = await school();
    const suspended = await school({ status: 'SUSPENDED' });
    const adminExit = await school();
    const unpaid = await school({ status: 'ACTIVE' });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await listIn(tx, { prices: { CORE: 1000 } });
      await selfServeIn(tx, t.id, plus(today, 5));
      await selfServeIn(tx, suspended.id, plus(today, 5));
      await selfServeIn(tx, adminExit.id, plus(today, 5));
      await exitIn(tx, adminExit.id, 'ADMIN');
      await selfServeIn(tx, unpaid.id);
      await planIn(tx, unpaid.id, { billingStartsOn: monthStart(today) });
      await exitIn(tx, unpaid.id, 'UNPAID', { archived: true });
      // `made` stays platform-made, in its trial.
      await asPlatform(tx);
      await tx.$executeRaw`SELECT platform_set_plan(${made.id}::uuid, NULL, 'PER_STUDENT',
        ${JSON.stringify(zeroModulePrices())}::jsonb, 0::int, 0::int, NULL::uuid,
        NULL::timestamptz, 'MONTHLY', 0::int, 10::int, ${plus(today, 5)}::date, NULL::date, NULL)`;
      const before = await versionIn(tx, t.id);
      const tries = {
        admin: await attempt(tx, () => subscribeIn(tx, t, { modules: [] }, admin)),
        disabled: await attempt(tx, () => subscribeIn(tx, t, { modules: [] }, disabled)),
        made: await attempt(tx, () => subscribeIn(tx, made, { modules: [] })),
        suspended: await attempt(tx, () => subscribeIn(tx, suspended, { modules: [] })),
        adminExit: await attempt(tx, () => subscribeIn(tx, adminExit, { modules: [] })),
        unpaid: await attempt(tx, () => subscribeIn(tx, unpaid, { modules: [] })),
      };
      // No person in the context (a job's): refused by both functions.
      await tx.$executeRaw`SET LOCAL ROLE jantrik_auth`;
      await setSignedContext(tx, { tenantId: t.id });
      const noPerson = await attempt(
        tx,
        () => tx.$queryRaw`SELECT billing_subscribe(NULL, '{}'::text[], 'x', 'y')`,
      );
      return { tries, noPerson, before, after: await versionIn(tx, t.id) };
    });
    expect(seen.tries).toEqual({
      admin: expect.stringMatching(/BILLING_NOT_OWNER/),
      disabled: expect.stringMatching(/BILLING_NOT_OWNER/),
      made: expect.stringMatching(/BILLING_CLOSED/),
      suspended: expect.stringMatching(/BILLING_CLOSED/),
      adminExit: expect.stringMatching(/BILLING_CLOSED/),
      unpaid: expect.stringMatching(/BILLING_CLOSED/),
    });
    expect(seen.noPerson).toMatch(/BILLING_NOT_OWNER/);
    expect(seen.after).toBe(seen.before);
  });

  it('refuses a bad choice, a model the setting does not allow, nothing on sale, and either version changed', async () => {
    const t = await school();
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await selfServeIn(tx, t.id, plus(today, 5));
      await listIn(tx, { prices: { CORE: 1000 } });
      const pkg = await packageIn(tx, { modules: ['FEES'] });
      const offSale = await packageIn(tx, { onSale: false });
      const bad = (c: Choice) => attempt(tx, () => subscribeIn(tx, t, c));
      const choices = {
        core: await bad({ modules: ['CORE'] }),
        unknown: await bad({ modules: ['NOPE'] }),
        lowercase: await bad({ modules: ['fees'] }),
        duplicate: await bad({ modules: ['FEES', 'FEES'] }),
        nullKey: await bad({ modules: [null as unknown as string] }),
        notUuid: await bad({ packageId: 'not-a-uuid', modules: [] }),
        noSuchPackage: await bad({ packageId: randomUUID(), modules: [] }),
        offSale: await bad({ packageId: offSale.id, modules: [] }),
        staleVersion: await bad({ modules: [], version: 'f'.repeat(32) }),
        noVersion: await bad({ modules: [], version: null }),
        staleOffer: await bad({ modules: [], offerVersion: 'f'.repeat(32) }),
      };
      await listIn(tx, { prices: { CORE: 1000 }, models: 'MODULES' });
      const packageNotAllowed = await bad({ packageId: pkg.id, modules: [] });
      await listIn(tx, { prices: { CORE: 1000 }, models: 'PACKAGES' });
      const ownNotAllowed = await bad({ modules: [] });
      const besideNotAllowed = await bad({ packageId: pkg.id, modules: ['LIBRARY'] });
      const packageAllowed = await bad({ packageId: pkg.id, modules: ['FEES'] });
      return { choices, packageNotAllowed, ownNotAllowed, besideNotAllowed, packageAllowed };
    });
    const nothing = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await selfServeIn(tx, t.id, plus(today, 5));
      await listIn(tx, { models: 'MODULES' });
      return attempt(tx, () => subscribeIn(tx, t, { modules: [] }));
    });
    expect(seen.choices).toEqual({
      core: expect.stringMatching(/BILLING_BAD_CHOICE/),
      unknown: expect.stringMatching(/BILLING_BAD_CHOICE/),
      lowercase: expect.stringMatching(/BILLING_BAD_CHOICE/),
      duplicate: expect.stringMatching(/BILLING_BAD_CHOICE/),
      nullKey: expect.stringMatching(/BILLING_BAD_CHOICE/),
      notUuid: expect.stringMatching(/BILLING_BAD_CHOICE/),
      noSuchPackage: expect.stringMatching(/BILLING_BAD_CHOICE/),
      offSale: expect.stringMatching(/BILLING_BAD_CHOICE/),
      staleVersion: expect.stringMatching(/BILLING_CHANGED/),
      noVersion: expect.stringMatching(/BILLING_CHANGED/),
      staleOffer: expect.stringMatching(/BILLING_CHANGED/),
    });
    expect(seen.packageNotAllowed).toMatch(/BILLING_BAD_CHOICE/);
    expect(seen.ownNotAllowed).toMatch(/BILLING_BAD_CHOICE/);
    expect(seen.besideNotAllowed).toMatch(/BILLING_BAD_CHOICE/);
    // A package's own module ticked is no module beside it.
    expect(seen.packageAllowed).toBeNull();
    expect(nothing).toMatch(/BILLING_CLOSED/);
  });

  it('a lost update: a second choice made from the same page is refused (BILLING_CHANGED)', async () => {
    const t = await school({ status: 'ACTIVE' });
    const second = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await selfServeIn(tx, t.id);
      await planIn(tx, t.id, { billingStartsOn: monthStart(today) });
      await listIn(tx, { prices: { CORE: 1000 } });
      const version = await versionIn(tx, t.id);
      const offerVersion = (await offerIn(tx)).version;
      await subscribeIn(tx, t, { modules: ['FEES'], version, offerVersion });
      return attempt(tx, () => subscribeIn(tx, t, { modules: ['LIBRARY'], version, offerVersion }));
    });
    expect(second).toMatch(/BILLING_CHANGED/);
  });

  it('only READ COMMITTED: both functions refuse another level', async () => {
    const t = await school();
    for (const level of ['RepeatableRead', 'Serializable'] as const) {
      await expect(
        owner.$transaction(
          async (tx) => {
            await tx.$executeRaw`SET LOCAL ROLE jantrik_auth`;
            await setSignedContext(tx as unknown as TenantTx, {
              tenantId: t.id,
              userId: t.ownerId,
            });
            await tx.$queryRaw`SELECT billing_subscribe(NULL, '{}'::text[], 'x', 'y')`;
          },
          { isolationLevel: level },
        ),
        level,
      ).rejects.toThrow(/BILLING_READ_COMMITTED/);
      await expect(
        owner.$transaction(
          async (tx) => {
            await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
            await setSignedContext(tx as unknown as TenantTx, {
              tenantId: t.id,
              userId: t.ownerId,
            });
            await tx.$queryRaw`SELECT billing_apply_subscription(NULL, '{}'::text[], 'x', 'y')`;
          },
          { isolationLevel: level },
        ),
        level,
      ).rejects.toThrow(/BILLING_READ_COMMITTED/);
    }
  });

  it('the app login runs billing_subscribe and billing_version only; it has no UPDATE on the plan, modules or institute', async () => {
    const made = await school();
    // Through the app login, in the owner's context: the chain runs (the helper refuses a
    // platform-made institute), and a non-owner is refused by billing_subscribe itself.
    const viaApp = (userId: string) =>
      withContext(app, { tenantId: made.id, userId }, async (tx) => {
        const [v] = await tx.$queryRaw<{ v: string }[]>`SELECT billing_version() AS v`;
        expect(v!.v).toMatch(/^[0-9a-f]{32}$/);
        return tx.$queryRaw`SELECT billing_subscribe(NULL, '{}'::text[], ${v!.v}, 'x')`;
      });
    await expect(viaApp(made.ownerId)).rejects.toThrow(/BILLING_CLOSED/);
    await expect(viaApp(await memberOf(made.id, 'ADMIN'))).rejects.toThrow(/BILLING_NOT_OWNER/);
    // Nothing else of 5a's.
    for (const sql of [
      `SELECT billing_apply_subscription(NULL, '{}'::text[], 'x', 'y')`,
      `SELECT billing_offer()`,
      `SELECT platform_system_billing_offer()`,
      `SELECT platform_system_first_invoices()`,
      `SELECT platform_void_held()`,
    ]) {
      await expect(app.$queryRawUnsafe(sql), sql).rejects.toThrow(DENIED);
    }
    const [grants] = await owner.$queryRaw<{ any_update: boolean }[]>`
      SELECT bool_or(has_table_privilege('jantrik_app', t, 'UPDATE')
                     OR has_any_column_privilege('jantrik_app', t, 'UPDATE')) AS any_update
      FROM unnest(ARRAY['tenants', 'tenant_modules', 'tenant_subscriptions',
                        'tenant_module_prices', 'tenant_package_bands']::regclass[]) AS t`;
    expect(grants!.any_update).toBe(false);
  });

  // ─────────────────────────── The first invoice by days (SS-5a.6, SS-5a.7) ───────────────────────────

  it('the page’s first-invoice estimate (billingFirstInvoice) is the invoice: a mid-month start, the half-paisa edge, the minimum, a package (the review of #215, round 1)', async () => {
    // The days come from the database's clock: a leap February cannot be reached here, so the
    // shared tests hold it (billing.test.ts); the SQL takes the month's days from the dates.
    const mid = await school({ status: 'ACTIVE', modules: ['ATTENDANCE'], students: 7 });
    const edge = await school({ status: 'ACTIVE', students: 1 });
    const pkgSchool = await school({ students: 3 });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const previous = plus(monthStart(today), -1);
      const n = daysOf(previous);
      // The last 12 days of last month; and half of it (or nearly: a month of odd days has no
      // exact half), at a price whose by-days amount is nearest to a half paisa.
      const midStart = plus(monthEnd(previous), -11);
      const half = Math.floor(n / 2);
      const edgeStart = plus(monthEnd(previous), -(half - 1));
      let unit = 1;
      for (let a = 1; a <= 2 * n; a++) {
        const off = (x: number) => Math.abs(((2 * x * half) % (2 * n)) - n);
        if (off(a) < off(unit)) unit = a;
      }
      unit += 2 * n * 50; // the same fraction, at a price of some taka
      await selfServeIn(tx, mid.id);
      await planIn(tx, mid.id, {
        prices: { CORE: 1000, ATTENDANCE: 500 },
        minimum: 20_000,
        billingStartsOn: midStart,
      });
      await selfServeIn(tx, edge.id);
      await planIn(tx, edge.id, { prices: { CORE: unit }, billingStartsOn: edgeStart });
      await firstInvoicesIn(tx);
      // A package with a module outside it, from today: issued with the owner's choice.
      await listIn(tx, { prices: { CORE: 1000, ATTENDANCE: 500, FEES: 701 } });
      const pkg = await packageIn(tx, {
        modules: ['ATTENDANCE'],
        bands: [{ upToStudents: null, pricePaisa: 50_001 }],
      });
      await selfServeIn(tx, pkgSchool.id, plus(today, -1));
      await subscribeIn(tx, pkgSchool, { packageId: pkg.id, modules: ['FEES'] });
      return {
        today,
        midStart,
        edgeStart,
        unit,
        mid: await invoicesIn(tx, mid.id),
        edge: await invoicesIn(tx, edge.id),
        pkg: await invoicesIn(tx, pkgSchool.id),
      };
    });
    const lines = (estimate: BillingEstimate) =>
      estimate.lines.map((l) => [l.kind, l.module, l.amountPaisa]);
    const stored = (invoices: Awaited<ReturnType<typeof invoicesIn>>) => {
      expect(invoices).toHaveLength(1);
      return {
        lines: invoices[0]!.lines.map((l) => [l.kind, l.module_key, l.amount_paisa]),
        total: invoices[0]!.total_paisa,
      };
    };
    const prices = zeroModulePrices();
    for (const [invoices, start, month] of [
      [
        seen.mid,
        seen.midStart,
        billingMonthly({
          activeStudents: 7,
          modulePrices: { ...prices, CORE: 1000, ATTENDANCE: 500 },
          minimumPaisa: 20_000,
          pkg: null,
          modules: ['ATTENDANCE'],
        }),
      ],
      [
        seen.edge,
        seen.edgeStart,
        billingMonthly({
          activeStudents: 1,
          modulePrices: { ...prices, CORE: seen.unit },
          minimumPaisa: 0,
          pkg: null,
          modules: [],
        }),
      ],
      [
        seen.pkg,
        seen.today,
        billingMonthly({
          activeStudents: 3,
          modulePrices: { ...prices, CORE: 1000, ATTENDANCE: 500, FEES: 701 },
          minimumPaisa: 0,
          pkg: { modules: ['ATTENDANCE'], bands: [{ upToStudents: null, pricePaisa: 50_001 }] },
          modules: ['FEES'],
        }),
      ],
    ] as const) {
      const estimate = billingFirstInvoice(month, start);
      expect(stored(invoices), start).toEqual({
        lines: lines(estimate),
        total: estimate.totalPaisa,
      });
    }
  });

  it('a first invoice: from the billing start to its month’s end, each line by days rounded half up, the minimum too', async () => {
    const t = await school({ status: 'ACTIVE', modules: ['ATTENDANCE'], students: 7 });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      // The month before this one: its last 12 days (the plan's worked example, by that month).
      const previous = plus(monthStart(today), -1);
      const n = daysOf(previous);
      const startsOn = plus(monthEnd(previous), -11);
      await selfServeIn(tx, t.id);
      // FEES on at ৳0 (no line); ACTIVE as a platform admin would have made it, mid-month start.
      await planIn(tx, t.id, {
        prices: { CORE: 1000, ATTENDANCE: 500 },
        minimum: 20_000,
        billingStartsOn: startsOn,
      });
      const run = await firstInvoicesIn(tx);
      const invoices = await invoicesIn(tx, t.id);
      const rows = await platformAuditIn(tx, t.id);
      const own = await ownAuditIn(tx, t.id);
      await tx.$executeRaw`SET LOCAL ROLE NONE`;
      const runRows = await tx.$queryRaw<{ details: Record<string, unknown> }[]>`
        SELECT details FROM platform_audit_logs
        WHERE action = 'INVOICES_GENERATE' AND created_at = now()::timestamptz(3)`;
      // The platform's list files it under its month.
      await asPlatform(tx);
      const listed = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text FROM platform_list_invoices(${t.id}::uuid, NULL, NULL,
                                                    ${monthStart(previous)}::date, 0, 10)`;
      const again = await firstInvoicesIn(tx);
      const monthRun = await monthRunIn(tx);
      return {
        today,
        n,
        startsOn,
        previous,
        run,
        invoices,
        rows,
        own,
        runRows,
        listed,
        again,
        monthRun,
        after: await invoicesIn(tx, t.id),
      };
    });
    const { n } = seen;
    const byDays = (paisa: number) => Math.round((paisa * 12) / n);
    const core = byDays(7 * 1000);
    const attendance = byDays(7 * 500);
    const minimum = byDays(20_000 - 7 * 1500);
    expect(seen.run.created).toBeGreaterThanOrEqual(1);
    expect(seen.invoices).toHaveLength(1);
    const [inv] = seen.invoices;
    expect(inv).toMatchObject({
      period_start: seen.startsOn,
      period_end: monthEnd(seen.previous),
      cycle: 'MONTHLY',
      issued_on: seen.today,
      due_on: plus(seen.today, 10),
      status: 'ISSUED',
      total_paisa: core + attendance + minimum,
    });
    expect(inv!.lines).toEqual([
      {
        kind: 'MODULE',
        module_key: 'CORE',
        active_students: 7,
        unit_paisa: 1000,
        months: 1,
        amount_paisa: core,
      },
      {
        kind: 'MODULE',
        module_key: 'ATTENDANCE',
        active_students: 7,
        unit_paisa: 500,
        months: 1,
        amount_paisa: attendance,
      },
      {
        kind: 'MINIMUM',
        module_key: null,
        active_students: null,
        unit_paisa: 9500,
        months: 1,
        amount_paisa: minimum,
      },
    ]);
    if (n === 31) {
      // The plan's worked example exactly (SS-5a.6): 12 of 31 days.
      expect([core, attendance, minimum]).toEqual([2710, 1355, 3677]);
    }
    // Audited as SYSTEM, cause FIRST_INVOICE, with its range and days.
    const issued = seen.rows.filter((r) => r.action === 'INVOICE_ISSUE');
    expect(issued).toEqual([
      expect.objectContaining({ action: 'INVOICE_ISSUE', actor: 'SYSTEM', admin_id: null }),
    ]);
    expect(issued[0]!.details).toMatchObject({
      cause: 'FIRST_INVOICE',
      periodStart: seen.startsOn,
      periodEnd: monthEnd(seen.previous),
      days: 12,
      monthDays: n,
      totalPaisa: inv!.total_paisa,
      activeStudents: 7,
    });
    expect(seen.own.find((r) => r.entity === 'platform_invoice')?.new_values).toMatchObject({
      periodStart: seen.startsOn,
      periodEnd: monthEnd(seen.previous),
      days: 12,
      via: 'system',
    });
    expect(seen.runRows.some((r) => r.details['cause'] === 'FIRST_INVOICE')).toBe(true);
    expect(seen.listed.map((r) => r.id)).toEqual([inv!.id]);
    // Idempotent; and this month's run bills this month in full, never those days again.
    expect(seen.again.skipped['exists']).toBeGreaterThanOrEqual(1);
    expect(seen.after.map((i) => [i.period_start, i.period_end])).toEqual([
      [seen.startsOn, monthEnd(seen.previous)],
      [monthStart(seen.today), monthEnd(seen.today)],
    ]);
    expect(seen.after[1]!.total_paisa).toBe(20_000);
  });

  it('rounds each line to the nearest paisa, half up', async () => {
    const t = await school({ status: 'ACTIVE', students: 1 });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const previous = plus(monthStart(today), -1);
      const n = daysOf(previous);
      // One day, the month's last; CORE at half the month's days in paisa (+ 1 when the days are
      // odd, as no whole price is exactly a half then): 0.5 paisa, or just over.
      await selfServeIn(tx, t.id);
      await planIn(tx, t.id, {
        prices: { CORE: Math.ceil(n / 2) + 2 * n },
        billingStartsOn: monthEnd(previous),
      });
      await firstInvoicesIn(tx);
      return { n, invoices: await invoicesIn(tx, t.id) };
    });
    // (n/2 + 2n) / n = 2.5 exactly when n is even: half up gives 3 (half to even would give 2).
    expect(seen.invoices[0]!.total_paisa).toBe(3);
  });

  it('a start on the 1st: the whole month, once, whichever of the first invoices and the month’s run comes first', async () => {
    const a = await school({ status: 'ACTIVE', students: 2 });
    const b = await school({ status: 'ACTIVE', students: 2 });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const planned = async (t: School) => {
        await selfServeIn(tx, t.id);
        await planIn(tx, t.id, { prices: { CORE: 1500 }, billingStartsOn: monthStart(today) });
      };
      // a: the first invoices first (a subscription after the month's run, say), then the run.
      await planned(a);
      await firstInvoicesIn(tx);
      const aFirst = await invoicesIn(tx, a.id);
      // b: the month's run first (planned after the first invoices ran), then the first invoices
      // (the review of #215, round 1, SF6: b had the same order as a before).
      await planned(b);
      await monthRunIn(tx);
      const bFirst = await invoicesIn(tx, b.id);
      await firstInvoicesIn(tx);
      // Which run issued each, from its INVOICE_ISSUE row's cause.
      const causes: Record<string, unknown> = {};
      for (const [name, t] of Object.entries({ a, b })) {
        causes[name] = (await platformAuditIn(tx, t.id))
          .filter((r) => r.action === 'INVOICE_ISSUE')
          .map((r) => r.details['cause']);
      }
      return {
        today,
        aFirst,
        bFirst,
        causes,
        a: await invoicesIn(tx, a.id),
        b: await invoicesIn(tx, b.id),
      };
    });
    const whole = {
      period_start: monthStart(seen.today),
      period_end: monthEnd(seen.today),
      total_paisa: 3000,
    };
    // Exactly one invoice for the month in both orders, issued by whichever ran first.
    expect(seen.aFirst).toEqual([expect.objectContaining(whole)]);
    expect(seen.bFirst).toEqual([expect.objectContaining(whole)]);
    expect(seen.a).toEqual([expect.objectContaining(whole)]);
    expect(seen.b).toEqual([expect.objectContaining(whole)]);
    expect(seen.causes).toEqual({ a: ['FIRST_INVOICE'], b: ['MONTHLY_INVOICES'] });
  });

  it('skips: platform-made, not started, older than last month, a trial, ৳0, and a void until an admin bills it again', async () => {
    const made = await school({ status: 'ACTIVE', students: 1 });
    const later = await school({ status: 'ACTIVE', students: 1 });
    const old = await school({ status: 'ACTIVE', students: 1 });
    const trial = await school({ students: 1 });
    const free = await school({ status: 'ACTIVE' });
    const voided = await school({ status: 'ACTIVE', students: 1 });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const previous = plus(monthStart(today), -1);
      const midPrevious = plus(monthStart(previous), 9);
      // A platform-made institute's billing still starts on the 1st only.
      const midMonth = await attempt(tx, () =>
        planIn(tx, made.id, { prices: { CORE: 1000 }, billingStartsOn: midPrevious }),
      );
      await planIn(tx, made.id, { prices: { CORE: 1000 }, billingStartsOn: monthStart(previous) });
      for (const [t, startsOn] of [
        [later, plus(today, 1)],
        [old, plus(monthStart(previous), -20)],
        [trial, midPrevious],
        [free, midPrevious],
        [voided, midPrevious],
      ] as const) {
        await selfServeIn(tx, t.id);
        await planIn(tx, t.id, { prices: { CORE: 1000 }, billingStartsOn: startsOn });
      }
      const first = await firstInvoicesIn(tx);
      const issuedVoided = await invoicesIn(tx, voided.id);
      await asPlatform(tx);
      await tx.$executeRaw`SELECT platform_void_invoice(${issuedVoided[0]!.id}::uuid,
        'issued by mistake', NULL)`;
      const again = await firstInvoicesIn(tx);
      const counts: Record<string, number> = {};
      for (const [name, t] of Object.entries({ made, later, old, trial, free, voided })) {
        counts[name] = (await invoicesIn(tx, t.id)).filter((i) => i.status !== 'VOID').length;
      }
      return { midMonth, first, again, counts, issuedVoided };
    });
    expect(seen.midMonth).toMatch(/PLATFORM_BAD_BILLING_START/);
    for (const reason of ['platformMade', 'notStarted', 'old', 'trial', 'free']) {
      expect(seen.first.skipped[reason], reason).toBeGreaterThanOrEqual(1);
    }
    expect(seen.issuedVoided).toHaveLength(1);
    expect(seen.again.skipped['voided']).toBeGreaterThanOrEqual(1);
    expect(seen.counts).toEqual({ made: 0, later: 0, old: 0, trial: 0, free: 0, voided: 0 });
  });

  it('only the system: the first invoices need no session but only the platform login may run them', async () => {
    const [grants] = await owner.$queryRaw<{ who: string[] }[]>`
      SELECT ARRAY(SELECT r FROM unnest(ARRAY['public', 'jantrik_app', 'jantrik_auth',
                                              'jantrik_platform_app', 'jantrik_login_app',
                                              'jantrik_ingest_app']) AS r
                   WHERE has_function_privilege(r, 'platform_system_first_invoices()', 'EXECUTE')
                   ORDER BY 1) AS who`;
    expect(grants!.who).toEqual(['jantrik_platform_app']);
  });

  it('a yearly plan (an admin’s deal) gets no first invoice: the month’s run bills it in whole years from a 1st (the review of #215, round 1)', async () => {
    const onFirst = await school({ status: 'ACTIVE', students: 1 });
    const later = await school({ status: 'ACTIVE', students: 1 });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const first = monthStart(today);
      // A start after the 1st: today, or the middle of last month on a 1st.
      const mid = today === first ? plus(first, -15) : today;
      for (const [t, start] of [
        [onFirst, first],
        [later, mid],
      ] as const) {
        await selfServeIn(tx, t.id);
        await planIn(tx, t.id, { prices: { CORE: 1000 }, cycle: 'YEARLY', billingStartsOn: start });
      }
      const swept = await firstInvoicesIn(tx);
      const afterSweep = [
        (await invoicesIn(tx, onFirst.id)).length,
        (await invoicesIn(tx, later.id)).length,
      ];
      await monthRunIn(tx);
      return { first, swept, afterSweep, invoices: await invoicesIn(tx, onFirst.id) };
    });
    expect(seen.swept.skipped['yearly']).toBeGreaterThanOrEqual(2);
    expect(seen.afterSweep).toEqual([0, 0]);
    // Whichever runs first on the 1st, one yearly invoice from it (never a month's first).
    const end = plus(`${Number(seen.first.slice(0, 4)) + 1}${seen.first.slice(4)}`, -1);
    expect(
      seen.invoices.map((i) => [i.cycle, i.period_start, i.period_end, i.lines[0]!.months]),
    ).toEqual([['YEARLY', seen.first, end, 12]]);
  });

  // ─────────────────────────── The void-held list (SS-5a.9) ───────────────────────────

  it('lists the institutes the latest monthly run held off by a void, by name; it needs a session', async () => {
    const t = await school({ status: 'ACTIVE', students: 1 });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await selfServeIn(tx, t.id);
      await planIn(tx, t.id, { prices: { CORE: 1000 }, billingStartsOn: monthStart(today) });
      // Issued by the first invoices (a start on the 1st: the whole month), not by a monthly run:
      // two monthly runs in this one transaction would share created_at, and the list's tie-break
      // (the run row's random id) would pick either of them (the review of #215, round 1, MF2).
      await firstInvoicesIn(tx);
      const [inv] = await invoicesIn(tx, t.id);
      await asPlatform(tx);
      await tx.$executeRaw`SELECT platform_void_invoice(${inv!.id}::uuid, 'issued by mistake', NULL)`;
      await monthRunIn(tx); // the one monthly run: held by the void
      await asPlatform(tx);
      const [row] = await tx.$queryRaw<
        {
          v: {
            runAt: string;
            month: string;
            institutes: { id: string; name: string; slug: string }[];
          };
        }[]
      >`SELECT platform_void_held() AS v`;
      await asSystem(tx);
      const noSession = await attempt(tx, () => tx.$queryRaw`SELECT platform_void_held()`);
      return { today, held: row!.v, noSession };
    });
    expect(seen.held.month).toBe(monthStart(seen.today));
    expect(seen.held.institutes).toContainEqual({
      id: t.id,
      name: 'Test Institute',
      slug: expect.any(String),
    });
    expect(seen.noSession).toMatch(/platform session required/);
  });

  // ─────────────────────────── Billed since the last run (SS-5a.14) ───────────────────────────
  // The review of #215, round 1 (MF1): a run bills the highest setting in force since the last
  // run. A module an owner switched on since then is billed even if it is off again, and so is a
  // package left since then (held, the dearest billed); the run that writes the institute's
  // invoice clears both.

  /** An institute's invoices as [period start, the module of each line (PACKAGE: its price)]. */
  const shapeOf = (invoices: Awaited<ReturnType<typeof invoicesIn>>) =>
    invoices.map((i) => [
      i.period_start,
      i.lines.map((l) => (l.kind === 'PACKAGE' ? `PACKAGE ${l.unit_paisa}` : l.module_key)),
    ]);

  it('the gap: a module switched off before the run and on again after it is billed at the next run', async () => {
    const t = await school({ status: 'ACTIVE', modules: ['FEES'], students: 10 });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const next = plus(monthEnd(today), 1);
      await selfServeIn(tx, t.id);
      await planIn(tx, t.id, {
        prices: { CORE: 1000, FEES: 5000 },
        billingStartsOn: monthStart(today),
      });
      await listIn(tx, { prices: { CORE: 1000 } });
      await subscribeIn(tx, t, { modules: [] }); // off just before the run (05:59 on the 1st)
      await monthRunIn(tx); // the run (06:00)
      await subscribeIn(tx, t, { modules: ['FEES'] }); // on again just after it (06:01)
      const flagged = await flagsIn(tx, t.id);
      await subscribeIn(tx, t, { modules: [] }); // off again just before the next run
      await nextRunIn(tx, next); // the next run (next month's)
      return {
        today,
        next,
        flagged,
        invoices: await invoicesIn(tx, t.id),
        after: await flagsIn(tx, t.id),
      };
    });
    expect(shapeOf(seen.invoices)).toEqual([
      [monthStart(seen.today), ['CORE']],
      [seen.next, ['CORE', 'FEES']],
    ]);
    expect(seen.invoices[1]!.total_paisa).toBe(10 * 1000 + 10 * 5000);
    expect(seen.flagged).toEqual(['FEES']);
    expect(seen.after).toEqual([]);
  });

  it('on after one run and off before the next: billed at the next run, once', async () => {
    const t = await school({ status: 'ACTIVE', students: 10 });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const previous = plus(monthStart(today), -1);
      const startsOn = plus(monthEnd(previous), -9);
      const next = plus(monthEnd(today), 1);
      await selfServeIn(tx, t.id);
      await planIn(tx, t.id, { prices: { CORE: 1000, FEES: 5000 }, billingStartsOn: startsOn });
      await listIn(tx, { prices: { CORE: 1000 } });
      await firstInvoicesIn(tx); // run 1: the first invoice, last month's last 10 days
      await subscribeIn(tx, t, { modules: ['FEES'] }); // on (the 2nd, say)
      await subscribeIn(tx, t, { modules: [] }); // off (the 30th)
      await monthRunIn(tx); // run 2
      await nextRunIn(tx, next); // run 3
      return { today, startsOn, next, invoices: await invoicesIn(tx, t.id) };
    });
    expect(shapeOf(seen.invoices)).toEqual([
      [seen.startsOn, ['CORE']],
      [monthStart(seen.today), ['CORE', 'FEES']],
      [seen.next, ['CORE']],
    ]);
  });

  it('a package left since the last run is billed at the next, the dearest; the run after bills the cheaper; a package’s own modules go with it', async () => {
    const mover = await school({ status: 'ACTIVE', students: 10 });
    const downgrader = await school({ status: 'ACTIVE', students: 10 });
    const tourist = await school({ status: 'ACTIVE', students: 10 });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const previous = plus(monthStart(today), -1);
      const startsOn = plus(monthEnd(previous), -9);
      const next = plus(monthEnd(today), 1);
      await listIn(tx, { prices: { CORE: 1000 } });
      const cheap = await packageIn(tx, {
        modules: ['FEES'],
        bands: [{ upToStudents: null, pricePaisa: 30_000 }],
      });
      const dear = await packageIn(tx, {
        modules: ['FEES', 'EXAMS'],
        bands: [{ upToStudents: null, pricePaisa: 90_000 }],
      });
      for (const [t, first] of [
        [mover, cheap],
        [downgrader, dear],
        [tourist, null],
      ] as const) {
        await selfServeIn(tx, t.id);
        // FEES priced per student: billed so only when on beside a package or built one's own.
        await planIn(tx, t.id, { prices: { CORE: 1000, FEES: 5000 }, billingStartsOn: startsOn });
        await subscribeIn(tx, t, { packageId: first?.id ?? null, modules: [] });
      }
      await firstInvoicesIn(tx); // run 1: the first invoices, each on its package (or CORE)
      // The mover: the dear package just after the run, back to the cheap one before the next.
      await subscribeIn(tx, mover, { packageId: dear.id, modules: [] });
      await subscribeIn(tx, mover, { packageId: cheap.id, modules: [] });
      const held = await holdsIn(tx, mover.id);
      // The downgrader: on the dear package at the run (billed by it), then the cheap one.
      await subscribeIn(tx, downgrader, { packageId: cheap.id, modules: [] });
      // The tourist: building its own (CORE), the cheap package (FEES in it) and back.
      await subscribeIn(tx, tourist, { packageId: cheap.id, modules: [] });
      await subscribeIn(tx, tourist, { modules: [] });
      const flags = [await flagsIn(tx, mover.id), await flagsIn(tx, tourist.id)];
      await monthRunIn(tx); // run 2
      await nextRunIn(tx, next); // run 3
      return {
        today,
        startsOn,
        next,
        cheap,
        dear,
        held,
        flags,
        mover: await invoicesIn(tx, mover.id),
        downgrader: await invoicesIn(tx, downgrader.id),
        tourist: await invoicesIn(tx, tourist.id),
        heldAfter: await holdsIn(tx, mover.id),
      };
    });
    // Each package left, in the order left.
    expect(seen.held).toEqual([seen.cheap.nameEn, seen.dear.nameEn]);
    // A package's own modules are not flagged: the package left is held with them.
    expect(seen.flags).toEqual([[], []]);
    expect(shapeOf(seen.mover)).toEqual([
      [seen.startsOn, ['PACKAGE 30000']],
      [monthStart(seen.today), ['PACKAGE 90000']],
      [seen.next, ['PACKAGE 30000']],
    ]);
    expect(seen.mover.slice(1).map((i) => i.total_paisa)).toEqual([90_000, 30_000]);
    // Moving to a cheaper package: the next run still bills the dear one (in force since the last
    // run), the run after it the cheap one.
    expect(shapeOf(seen.downgrader)).toEqual([
      [seen.startsOn, ['PACKAGE 90000']],
      [monthStart(seen.today), ['PACKAGE 90000']],
      [seen.next, ['PACKAGE 30000']],
    ]);
    // The package it tried is billed as the package (৳300), never its FEES per student beside
    // CORE (৳100 + ৳500, a setting it never had).
    expect(shapeOf(seen.tourist)).toEqual([
      [seen.startsOn, ['CORE']],
      [monthStart(seen.today), ['PACKAGE 30000']],
      [seen.next, ['CORE']],
    ]);
    expect(seen.heldAfter).toEqual([]);
  });

  it('a module that becomes billable on its own without being switched on (kept beside a new package, or kept building one’s own) is billed at the next run; an unchanged save flags nothing', async () => {
    const beside = await school({ status: 'ACTIVE', students: 10 });
    const own = await school({ status: 'ACTIVE', students: 10 });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const previous = plus(monthStart(today), -1);
      const startsOn = plus(monthEnd(previous), -9);
      const next = plus(monthEnd(today), 1);
      await listIn(tx, { prices: { CORE: 1000 } });
      // A: FEES in it (৳300); B: dearer (৳600), FEES not in it. FEES is ৳50 a student beside.
      const a = await packageIn(tx, {
        modules: ['FEES'],
        bands: [{ upToStudents: null, pricePaisa: 30_000 }],
      });
      const b = await packageIn(tx, {
        modules: ['EXAMS'],
        bands: [{ upToStudents: null, pricePaisa: 60_000 }],
      });
      for (const t of [beside, own]) {
        await selfServeIn(tx, t.id);
        await planIn(tx, t.id, { prices: { CORE: 1000, FEES: 5000 }, billingStartsOn: startsOn });
        await subscribeIn(tx, t, { packageId: a.id, modules: [] });
      }
      await firstInvoicesIn(tx); // run 1: on A
      // Saved as it is: nothing flagged.
      await subscribeIn(tx, beside, { packageId: a.id, modules: [] });
      const unchanged = await flagsIn(tx, beside.id);
      // A → B with FEES kept beside it (on all along: never switched on), then B without it.
      await subscribeIn(tx, beside, { packageId: b.id, modules: ['FEES'] });
      const besideFlags = await flagsIn(tx, beside.id);
      await subscribeIn(tx, beside, { packageId: b.id, modules: [] });
      // A → build your own keeping FEES, then FEES dropped.
      await subscribeIn(tx, own, { modules: ['FEES'] });
      const ownFlags = await flagsIn(tx, own.id);
      await subscribeIn(tx, own, { modules: [] });
      await monthRunIn(tx); // run 2
      await nextRunIn(tx, next); // run 3
      return {
        today,
        startsOn,
        next,
        unchanged,
        besideFlags,
        ownFlags,
        beside: await invoicesIn(tx, beside.id),
        own: await invoicesIn(tx, own.id),
      };
    });
    expect(seen.unchanged).toEqual([]);
    expect(seen.besideFlags).toEqual(['FEES']);
    expect(seen.ownFlags).toEqual(['FEES']);
    // B (৳600) and FEES beside it (10 × ৳50) beat A held (৳300, FEES in it).
    expect(shapeOf(seen.beside)).toEqual([
      [seen.startsOn, ['PACKAGE 30000']],
      [monthStart(seen.today), ['PACKAGE 60000', 'FEES']],
      [seen.next, ['PACKAGE 60000']],
    ]);
    expect(seen.beside[1]!.total_paisa).toBe(60_000 + 10 * 5000);
    // Building its own with FEES (CORE 10 × ৳10 + FEES 10 × ৳50 = ৳600) beats A held (৳300): one
    // setting is billed, whole, never both. FEES is in A, so A held bills no FEES line.
    expect(shapeOf(seen.own)).toEqual([
      [seen.startsOn, ['PACKAGE 30000']],
      [monthStart(seen.today), ['CORE', 'FEES']],
      [seen.next, ['CORE']],
    ]);
    expect(seen.own[1]!.total_paisa).toBe(10 * 1000 + 10 * 5000);
  });

  it('the first invoice bills a module on since the subscription and clears it: never billed twice across it and the next run', async () => {
    const t = await school({ students: 10 });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const next = plus(monthEnd(today), 1);
      const prices = { CORE: 1000, FEES: 5000, LIBRARY: 2000 };
      await selfServeIn(tx, t.id, plus(today, 5)); // in its trial: billing starts after it
      await listIn(tx, { prices });
      await subscribeIn(tx, t, { modules: ['FEES', 'LIBRARY'] });
      await subscribeIn(tx, t, { modules: ['LIBRARY'] }); // FEES off before billing starts
      // The day billing starts (an admin moving the start to today stands for it).
      await planIn(tx, t.id, { prices, billingStartsOn: today });
      await firstInvoicesIn(tx); // the first invoice: FEES too, on since the subscription
      const flagged = await flagsIn(tx, t.id);
      await subscribeIn(tx, t, { modules: [] }); // LIBRARY off after it
      await nextRunIn(tx, next); // the next run: neither, both off and billed already
      return { today, next, flagged, invoices: await invoicesIn(tx, t.id) };
    });
    expect(shapeOf(seen.invoices)).toEqual([
      [seen.today, ['CORE', 'FEES', 'LIBRARY']],
      [seen.next, ['CORE']],
    ]);
    expect(seen.flagged).toEqual([]);
  });

  it('the flags are cleared only for an institute whose invoice was written, not one skipped as voided, suspended or ৳0', async () => {
    const billed = await school({ status: 'ACTIVE', students: 1 });
    const voided = await school({ status: 'ACTIVE', students: 1 });
    const suspended = await school({ status: 'ACTIVE', students: 1 });
    const free = await school({ status: 'ACTIVE' });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const prices = { CORE: 1000, FEES: 500 };
      await listIn(tx, { prices: { CORE: 1000 } });
      // `voided`: its first invoice issued, then voided by an admin.
      await selfServeIn(tx, voided.id);
      await planIn(tx, voided.id, { prices, billingStartsOn: today });
      await firstInvoicesIn(tx);
      const [issued] = await invoicesIn(tx, voided.id);
      await asPlatform(tx);
      await tx.$executeRaw`SELECT platform_void_invoice(${issued!.id}::uuid, 'issued by mistake', NULL)`;
      // The others: billing from tomorrow, so nothing is issued while their flags are set.
      for (const t of [billed, suspended, free]) {
        await selfServeIn(tx, t.id);
        await planIn(tx, t.id, { prices, billingStartsOn: plus(today, 1) });
      }
      for (const t of [billed, voided, suspended, free]) {
        await subscribeIn(tx, t, { modules: ['FEES'] });
        await subscribeIn(tx, t, { modules: [] });
      }
      // Then billing starts today for them (an admin's move stands for tomorrow coming).
      for (const t of [billed, suspended, free]) {
        await planIn(tx, t.id, { prices, billingStartsOn: today });
      }
      await asPlatform(tx);
      await tx.$queryRaw`SELECT platform_set_institute_status(${suspended.id}::uuid, 'SUSPEND',
        'a test suspension', NULL)`;
      const run = await firstInvoicesIn(tx);
      const flags: Record<string, string[]> = {};
      for (const [name, t] of Object.entries({ billed, voided, suspended, free })) {
        flags[name] = await flagsIn(tx, t.id);
      }
      return { run, flags, billed: await invoicesIn(tx, billed.id) };
    });
    for (const reason of ['voided', 'suspended', 'free']) {
      expect(seen.run.skipped[reason], reason).toBeGreaterThanOrEqual(1);
    }
    expect(shapeOf(seen.billed).map(([, lines]) => lines)).toEqual([['CORE', 'FEES']]);
    expect(seen.flags).toEqual({
      billed: [],
      voided: ['FEES'],
      suspended: ['FEES'],
      free: ['FEES'],
    });
  });

  // The addendum to MF1 (the review of #215, round 1): a module that needs another (module_needs:
  // ONLINE_PAYMENTS needs FEES, ADMISSION_CRM needs ADMISSION) is billed at the next run when it
  // was usable at some time since the last run. Its flag means exactly that: the choice that makes
  // it usable (it, or a module it needs, switched on, with every module it needs on after the
  // choice) flags it. The module it needs is not flagged for it (the last run billed it, in
  // advance, when it was on then).
  it('a module that needs another: billed at the next run when it was usable since the last one, in either order', async () => {
    // `used`: FEES and ADMISSION on at the last run; the dependents on after it, their needs off
    // before the next. `opened`: the dependents on at the last run with their needs off (unbilled,
    // SS-2b.10); their needs switched on after it, then off again before the next run.
    const used = await school({ status: 'ACTIVE', modules: ['FEES', 'ADMISSION'], students: 10 });
    const opened = await school({
      status: 'ACTIVE',
      modules: ['ONLINE_PAYMENTS', 'ADMISSION_CRM'],
      students: 10,
    });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const previous = plus(monthStart(today), -1);
      const startsOn = plus(monthEnd(previous), -9);
      const prices = {
        CORE: 1000,
        FEES: 500,
        ONLINE_PAYMENTS: 300,
        ADMISSION: 200,
        ADMISSION_CRM: 100,
      };
      await listIn(tx, { prices: { CORE: 1000 } });
      for (const t of [used, opened]) {
        await selfServeIn(tx, t.id);
        await planIn(tx, t.id, { prices, billingStartsOn: startsOn });
      }
      await firstInvoicesIn(tx); // run 1
      await subscribeIn(tx, used, {
        modules: ['FEES', 'ONLINE_PAYMENTS', 'ADMISSION', 'ADMISSION_CRM'],
      });
      const usedFlags = await flagsIn(tx, used.id);
      await subscribeIn(tx, used, { modules: ['ONLINE_PAYMENTS', 'ADMISSION_CRM'] });
      await subscribeIn(tx, opened, {
        modules: ['FEES', 'ONLINE_PAYMENTS', 'ADMISSION', 'ADMISSION_CRM'],
      });
      const openedFlags = await flagsIn(tx, opened.id);
      await subscribeIn(tx, opened, { modules: ['ONLINE_PAYMENTS', 'ADMISSION_CRM'] });
      await monthRunIn(tx); // run 2
      return {
        startsOn,
        today,
        usedFlags,
        openedFlags,
        used: await invoicesIn(tx, used.id),
        opened: await invoicesIn(tx, opened.id),
      };
    });
    // used: run 1 billed FEES and ADMISSION; run 2 the dependents (usable since), not their needs.
    expect(seen.usedFlags).toEqual(['ADMISSION_CRM', 'ONLINE_PAYMENTS']);
    expect(shapeOf(seen.used)).toEqual([
      [seen.startsOn, ['CORE', 'FEES', 'ADMISSION']],
      [monthStart(seen.today), ['CORE', 'ADMISSION_CRM', 'ONLINE_PAYMENTS']],
    ]);
    // opened: run 1 billed neither dependent; run 2 the needs and the dependents they opened.
    expect(seen.openedFlags).toEqual(['ADMISSION', 'ADMISSION_CRM', 'FEES', 'ONLINE_PAYMENTS']);
    expect(shapeOf(seen.opened)).toEqual([
      [seen.startsOn, ['CORE']],
      [monthStart(seen.today), ['CORE', 'FEES', 'ADMISSION_CRM', 'ADMISSION', 'ONLINE_PAYMENTS']],
    ]);
  });

  it('a module switched on while the one it needs is off, never usable, is not flagged nor billed; an unchanged save flags nothing', async () => {
    const t = await school({ status: 'ACTIVE', modules: ['LIBRARY'], students: 10 });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const previous = plus(monthStart(today), -1);
      const startsOn = plus(monthEnd(previous), -9);
      await listIn(tx, { prices: { CORE: 1000 } });
      await selfServeIn(tx, t.id);
      await planIn(tx, t.id, {
        prices: { CORE: 1000, FEES: 500, ONLINE_PAYMENTS: 300, LIBRARY: 200 },
        billingStartsOn: startsOn,
      });
      await firstInvoicesIn(tx); // run 1: CORE and LIBRARY
      // The same plan saved again: nothing switched, nothing flagged.
      await subscribeIn(tx, t, { modules: ['LIBRARY'] });
      const unchanged = await flagsIn(tx, t.id);
      // ONLINE_PAYMENTS on while FEES is off: it does nothing, so it is not flagged.
      await subscribeIn(tx, t, { modules: ['LIBRARY', 'ONLINE_PAYMENTS'] });
      const dependentAlone = await flagsIn(tx, t.id);
      await subscribeIn(tx, t, { modules: ['LIBRARY', 'ONLINE_PAYMENTS'] });
      const again = await flagsIn(tx, t.id);
      await monthRunIn(tx); // run 2
      return { today, unchanged, dependentAlone, again, invoices: await invoicesIn(tx, t.id) };
    });
    expect(seen.unchanged).toEqual([]);
    expect(seen.dependentAlone).toEqual([]);
    expect(seen.again).toEqual([]);
    expect(shapeOf(seen.invoices)[1]).toEqual([monthStart(seen.today), ['CORE', 'LIBRARY']]);
  });
});
