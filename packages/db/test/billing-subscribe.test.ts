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
  BILLING_RUN_TIMEOUT,
  createStudent,
  createTenant,
  newPlatformSession,
  ownerClient,
  randomPhone,
  serializeBillingRuns,
  setSignedContext,
} from './helpers.js';

// Self-serve step 5a (docs/plans/self-serve-saas.md → "Part 4 as built: subscribing and the
// monthly invoices (5a)"): billing_subscribe() with billing_apply_subscription() (SS-5a.1 to
// SS-5a.5, SS-5a.10), billing_offer() and billing_version() (SS-5a.4), the first invoice by days
// through platform_system_first_invoices() (SS-5a.6, SS-5a.7), platform_void_held() (SS-5a.9), and
// charging by days (SS-5a.14, the owner's decisions of 29 Dec 2026): the setting history and the
// catch-up lines.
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
/** billing_paid(): the billing ledger's row over today, while billed (null: none). */
interface Paid {
  periodEnd: string;
  setting: Record<string, unknown>;
  backFree: boolean;
}

describe('self-serve step 5a: subscribing and the first invoice by days', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let session: { adminId: string; tokenHash: string };

  /**
   * One owner transaction, always rolled back; returns what `fn` returned. Most run a billing run
   * (or an owner's choice, which may issue an invoice), so each first takes the db tests' billing
   * lock (serializeBillingRuns: no two files' runs interleave).
   */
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
  const firstInvoicesIn = async (tx: TenantTx) => {
    await asSystem(tx);
    const [row] = await tx.$queryRaw<{ v: Run }[]>`SELECT platform_system_first_invoices() AS v`;
    return row!.v;
  };
  const monthRunIn = async (tx: TenantTx) => {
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
    await asSystem(tx);
    const [row] = await tx.$queryRaw<{ v: Run }[]>`
      SELECT generate_invoices(${month}::date, NULL, NULL, NULL, 'SYSTEM', 'MONTHLY_INVOICES',
                               false, NULL) AS v`;
    return row!.v;
  };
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
  /** The institute's priced-setting history (SS-5a.14), oldest first (the owner role). */
  const historyIn = async (tx: TenantTx, tenantId: string) => {
    await asOwnerRole(tx, tenantId);
    return tx.$queryRaw<{ at: string; starts: boolean; setting: Record<string, unknown> }[]>`
      SELECT to_char(effective_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD HH24:MI') AS at, starts,
             setting
      FROM tenant_billing_settings WHERE tenant_id = ${tenantId}::uuid ORDER BY effective_at`;
  };
  /**
   * A change made as if at `moment` (the database's clock cannot be moved): `fn` runs, and the
   * setting row it recorded, if any, is moved to `moment` (the owner role; each test moves its
   * rows in the order they were written). Returns how many rows it recorded (0: nothing changed).
   */
  const changeAt = async (
    tx: TenantTx,
    tenantId: string,
    moment: string,
    fn: () => Promise<unknown>,
  ) => {
    const count = async () => (await historyIn(tx, tenantId)).length;
    const before = await count();
    await fn();
    const after = await count();
    if (after > before) {
      await asOwnerRole(tx, tenantId);
      await tx.$executeRaw`
        UPDATE tenant_billing_settings SET effective_at = ${moment}::timestamptz
        WHERE tenant_id = ${tenantId}::uuid
          AND effective_at = (SELECT max(effective_at) FROM tenant_billing_settings
                              WHERE tenant_id = ${tenantId}::uuid)`;
    }
    return after - before;
  };
  /** A month's run as the system's monthly run bills it (any month, at most next month). */
  const runFor = (tx: TenantTx, month: string) => nextRunIn(tx, month);
  /** The CATCH_UP lines of an institute's invoices, by the invoice's month (SS-5a.14). */
  const catchUpsIn = async (tx: TenantTx, tenantId: string) => {
    await asOwnerRole(tx, tenantId);
    return tx.$queryRaw<
      {
        on: string;
        from: string;
        to: string;
        unit: number;
        amount: number;
        students: number;
        pricing: string;
        package: string | null;
      }[]
    >`
      SELECT i.period_start::text AS "on", l.catch_up_from::text AS "from",
             l.catch_up_to::text AS "to", l.unit_paisa AS unit, l.amount_paisa AS amount,
             l.active_students AS students, l.catch_up_setting ->> 'pricing' AS pricing,
             l.catch_up_setting -> 'package' ->> 'nameEn' AS package
      FROM platform_invoice_lines l
      JOIN platform_invoices i ON i.id = l.invoice_id
      WHERE l.tenant_id = ${tenantId}::uuid AND l.kind = 'CATCH_UP' AND i.status <> 'VOID'
      ORDER BY i.period_start, l.sort_order`;
  };
  /**
   * Each period the ledger holds with a live invoice (tenant_billing_periods), and the month of
   * the invoice that billed its catch-up (null: not yet).
   */
  const caughtUpIn = async (tx: TenantTx, tenantId: string) => {
    await asOwnerRole(tx, tenantId);
    const rows = await tx.$queryRaw<{ month: string; by: string | null }[]>`
      SELECT b.period_start::text AS month, c.period_start::text AS by
      FROM tenant_billing_periods b
      JOIN platform_invoices i ON i.id = b.invoice_id
      LEFT JOIN platform_invoices c ON c.id = b.caught_up_by
      WHERE b.tenant_id = ${tenantId}::uuid AND i.status <> 'VOID'
      ORDER BY b.period_start`;
    return Object.fromEntries(rows.map((r) => [r.month, r.by]));
  };
  /**
   * What this month paid for, billing_paid() (the review of #215, round 3, N-c), as the institute
   * reads it (the owner role in its signed context, under its RLS, as GET /billing's app login
   * does) and as the restore reads it (jantrik_platform in the signed context, inside
   * billing_apply_subscription).
   */
  const paidIn = async (tx: TenantTx, tenantId: string) => {
    await asOwnerRole(tx, tenantId);
    const [own] = await tx.$queryRaw<{ v: Paid | null }[]>`SELECT billing_paid() AS v`;
    await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
    await setSignedContext(tx, { tenantId });
    const [restore] = await tx.$queryRaw<{ v: Paid | null }[]>`SELECT billing_paid() AS v`;
    return { own: own!.v, restore: restore!.v };
  };
  /** Who made each change in the institute's history, oldest first. */
  const actorsOf = async (tx: TenantTx, tenantId: string) => {
    await asOwnerRole(tx, tenantId);
    const rows = await tx.$queryRaw<{ actor: string }[]>`
      SELECT actor::text FROM tenant_billing_settings
      WHERE tenant_id = ${tenantId}::uuid ORDER BY effective_at`;
    return rows.map((r) => r.actor);
  };
  /**
   * The catch-up of the ledger's period over `day`, as the next invoice would price it (its paid
   * setting and count, its days), without writing that invoice.
   */
  const pendingCatchUpIn = async (tx: TenantTx, tenantId: string, day: string) => {
    await asOwnerRole(tx, tenantId);
    const [row] = await tx.$queryRaw<
      { setting: unknown; count: number; from: string; to: string }[]
    >`
      SELECT setting, active_students AS count, period_start::text AS "from",
             period_end::text AS "to"
      FROM tenant_billing_periods
      WHERE tenant_id = ${tenantId}::uuid AND period_start <= ${day}::date
        AND period_end >= ${day}::date`;
    await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
    const [v] = await tx.$queryRaw<
      { v: { catchUpFrom: string; catchUpTo: string; unit: number; amount: number }[] }[]
    >`
      SELECT billing_catch_up(${tenantId}::uuid, ${JSON.stringify(row!.setting)}::jsonb,
                              ${row!.from}::date, ${row!.to}::date, ${row!.count}::bigint) AS v`;
    return v!.v.map((l) => [l.catchUpFrom, l.catchUpTo, l.unit, l.amount]);
  };
  /** A list package taken off sale (the platform's package form; the rest as it is). */
  const offSaleIn = async (tx: TenantTx, id: string) => {
    await asPlatform(tx);
    await tx.$queryRaw`
      SELECT platform_update_package(p.id, p.name_bn, p.name_en, to_jsonb(p.modules),
        (SELECT jsonb_agg(jsonb_build_object('upToStudents', b.up_to_students,
                                             'pricePaisa', b.price_paisa)
                          ORDER BY b.up_to_students NULLS LAST)
         FROM platform_package_bands b WHERE b.package_id = p.id),
        false, p.updated_at, NULL)::text
      FROM platform_packages p WHERE p.id = ${id}::uuid`;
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
      /** The yearly discount, in percent. */
      discount?: number;
      trialEndsOn?: string | null;
    },
  ) => {
    await asPlatform(tx);
    await tx.$executeRaw`SELECT platform_set_plan(${tenantId}::uuid, 'Standard',
      ${p.pricing ?? 'PER_STUDENT'}, ${JSON.stringify({ ...zeroModulePrices(), ...p.prices })}::jsonb,
      ${p.minimum ?? 0}::int, 10000::int, NULL::uuid, NULL::timestamptz, ${p.cycle ?? 'MONTHLY'},
      ${p.discount ?? 0}::int, 10::int, ${p.trialEndsOn ?? null}::date, ${p.billingStartsOn}::date,
      '127.0.0.1')`;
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
      // Its month in the ledger, settled anew at the new choice (SF4's exception to "a baseline
      // is set once": its catch-up was never billed).
      await asOwnerRole(tx, t.id);
      const ledger = await tx.$queryRaw<
        { modules: unknown; students: number; by: string | null }[]
      >`
        SELECT setting -> 'modules' AS modules, active_students AS students,
               caught_up_by::text AS by
        FROM tenant_billing_periods WHERE tenant_id = ${t.id}::uuid`;
      return { today, first, afterSweep, again, invoices, swept, ledger };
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
    expect(seen.ledger).toEqual([{ modules: { CORE: 2000 }, students: 1, by: null }]);
  });

  // Self-serve step 5c (SS-5c.6; the owner, 31 Dec 2026: "fix the plan chosen at the 09:00 lapse
  // instant"). An owner's choice whose transaction began before the 09:00 trial lapse's committed
  // used to save the plan with a subscribed_at before the exit's created_at, so the billing took it
  // for no choice after the lapse (`trial`): no invoice, and the choice silently did nothing (the
  // review of #220, round 2, S-A). billing_apply_subscription now refuses it with BILLING_CHANGED
  // (the page reads itself again, lapsed, and offers the choice), and nothing is saved; the
  // owner's next choice counts and issues the first invoice. A choice made after the lapse, in a
  // transaction of its own, works (as "a lapsed trial (read-only or not moved yet)" above, the exit
  // written in the choice's own transaction), and so does one begun while the lapse's transaction
  // was open, which waits on the institute's lock (the other order: the review of #220, round 3).
  // Committed on two connections, behind the billing lock for the whole window: the institute is
  // committed self-serve with its trial ended only for that window (the lapse must find it), then
  // left platform-made, its exit cancelled. The list's prices are set inside the choices' own
  // transactions, never committed, as everywhere in this file.
  const lapseWindow = async (
    run: (w: {
      t: School;
      choiceDb: PrismaClient;
      lapseDb: PrismaClient;
      undone: <T>(db: PrismaClient, fn: (tx: TenantTx) => Promise<T>) => Promise<T>;
      standingIn: (tx: TenantTx) => Promise<{
        plan: string | null;
        subscribedAt: Date | null;
        exits: { kind: string; createdAt: Date }[];
        invoices: Awaited<ReturnType<typeof invoicesIn>>;
      }>;
    }) => Promise<void>,
  ) => {
    const t = await school({ students: 1 });
    const choiceDb = ownerClient();
    const lapseDb = ownerClient();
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
    /** `fn` in one transaction of `db`, always rolled back (the billing lock is the gate's). */
    const undone = async <T>(db: PrismaClient, fn: (tx: TenantTx) => Promise<T>) => {
      let result: { value: T } | undefined;
      await db
        .$transaction(
          async (raw) => {
            result = { value: await fn(raw as unknown as TenantTx) };
            throw ROLLBACK;
          },
          { timeout: 60_000 },
        )
        .catch((error: unknown) => {
          if (error !== ROLLBACK) throw error;
        });
      return result!.value;
    };
    /** The plan's name and the choice's time, the invoices and the open exit, as stored. */
    const standingIn = async (tx: TenantTx) => {
      await asOwnerRole(tx, t.id);
      const [s] = await tx.$queryRaw<{ plan: string | null; subscribedAt: Date | null }[]>`
        SELECT plan_name AS plan, subscribed_at AS "subscribedAt"
        FROM tenant_subscriptions WHERE tenant_id = ${t.id}::uuid`;
      const exits = await tx.$queryRaw<{ kind: string; createdAt: Date }[]>`
        SELECT kind::text, created_at AS "createdAt" FROM tenant_exits
        WHERE institute_id = ${t.id}::uuid AND cancelled_at IS NULL`;
      return { ...s!, exits, invoices: await invoicesIn(tx, t.id) };
    };
    try {
      await owner.$transaction(async (raw) => {
        const tx = raw as unknown as TenantTx;
        await selfServeIn(tx, t.id, plus(await todayOf(tx), -1));
      });
      await run({ t, choiceDb, lapseDb, undone, standingIn });
    } finally {
      try {
        // Inert again for every other file: its exit cancelled, platform-made (no plan was ever
        // committed, nor an invoice).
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
        await Promise.all([choiceDb.$disconnect(), lapseDb.$disconnect()]);
      }
    }
  };
  /** The 09:00 trial lapse on `db`, as the system; `hold` runs before it commits. */
  const lapseOn = (db: PrismaClient, hold: () => Promise<void> = async () => {}) =>
    db.$transaction(
      async (raw) => {
        const tx = raw as unknown as TenantTx;
        await asSystem(tx);
        const [row] = await tx.$queryRaw<{ v: { lapsed: { tenantId: string }[] } }[]>`
          SELECT platform_system_lapse() AS v`;
        await hold();
        return row!.v;
      },
      { timeout: 60_000 },
    );

  it('a choice whose transaction began before the 09:00 trial lapse committed is refused (BILLING_CHANGED) and saves nothing; the owner’s next choice counts and issues the first invoice (SS-5c.6; the owner, 31 Dec 2026)', async () => {
    await lapseWindow(async ({ t, choiceDb, lapseDb, undone, standingIn }) => {
      let began!: () => void;
      const beginning = new Promise<void>((r) => (began = r));
      let lapsed!: () => void;
      const lapseCommitted = new Promise<void>((r) => (lapsed = r));
      // A: the owner's choice, its transaction begun first (now() is its start).
      const choice = undone(choiceDb, async (tx) => {
        const [row] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
        began();
        await lapseCommitted;
        await listIn(tx, { prices: { CORE: 2000 } });
        const version = await versionIn(tx, t.id);
        const offerVersion = (await offerIn(tx)).version;
        const refused = await attempt(tx, () =>
          subscribeIn(tx, t, { modules: [], version, offerVersion }),
        );
        return { began: row!.now, refused, after: await standingIn(tx) };
      });
      await beginning;
      // Milliseconds apart, so the lapse's created_at (stored to the millisecond) is the later.
      await new Promise((r) => setTimeout(r, 20));
      // B: the 09:00 trial lapse, committed while A waits.
      const lapse = await lapseOn(lapseDb);
      lapsed();
      const a = await choice;
      const committed = await undone(owner, standingIn);
      // The owner chooses again, from the page read again.
      const again = await undone(owner, async (tx) => {
        const today = await todayOf(tx);
        await listIn(tx, { prices: { CORE: 2000 } });
        const result = await subscribeIn(tx, t, { modules: [] });
        return { today, result, after: await standingIn(tx) };
      });
      expect(lapse.lapsed.map((l) => l.tenantId)).toContain(t.id);
      expect(a.refused).toEqual(expect.stringMatching(/BILLING_CHANGED/));
      // Nothing saved: no plan, no choice's time, no invoice; the lapse's exit open.
      for (const s of [a.after, committed]) {
        expect(s).toMatchObject({ plan: null, subscribedAt: null, invoices: [] });
        expect(s.exits.map((e) => e.kind)).toEqual(['TRIAL_LAPSED']);
      }
      expect(committed.exits[0]!.createdAt.getTime()).toBeGreaterThan(a.began.getTime());
      expect(again.result.firstInvoiceIssued).toBe(true);
      expect(again.after.subscribedAt!.getTime()).toBeGreaterThanOrEqual(
        committed.exits[0]!.createdAt.getTime(),
      );
      expect(again.after.invoices.map((i) => [i.period_start, i.status])).toEqual([
        [again.today, 'ISSUED'],
      ]);
      expect(again.after.exits.map((e) => e.kind)).toEqual(['TRIAL_LAPSED']);
    });
  }, 300_000);

  it('a choice begun while the 09:00 trial lapse’s transaction is open waits on the institute’s lock, is not refused, and counts: its subscribed_at after the exit, the first invoice issued (SS-5c.6, the other order)', async () => {
    await lapseWindow(async ({ t, choiceDb, lapseDb, undone, standingIn }) => {
      let lapseHolding!: () => void;
      const holdingLapse = new Promise<void>((r) => (lapseHolding = r));
      let calling!: () => void;
      const called = new Promise<void>((r) => (calling = r));
      let committedAt = 0;
      // B: the 09:00 trial lapse, begun first; it holds the institute's lock until A has called
      // its choice, and a while after.
      const lapse = lapseOn(lapseDb, async () => {
        lapseHolding();
        await called;
        await new Promise((r) => setTimeout(r, 1500));
      }).then((v) => {
        committedAt = Date.now();
        return v;
      });
      await holdingLapse;
      await new Promise((r) => setTimeout(r, 20));
      // A: the owner's choice, begun while the lapse is open (now() is its start, after the
      // exit's created_at); it reads the page before the lapse commits, then waits on the lock.
      const choice = undone(choiceDb, async (tx) => {
        const [row] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
        await listIn(tx, { prices: { CORE: 2000 } });
        const version = await versionIn(tx, t.id);
        const offerVersion = (await offerIn(tx)).version;
        const calledAt = Date.now();
        calling();
        let result: { firstInvoiceIssued: boolean } | undefined;
        const refused = await attempt(tx, async () => {
          result = await subscribeIn(tx, t, { modules: [], version, offerVersion });
        });
        const returnedAt = Date.now();
        return {
          began: row!.now,
          calledAt,
          returnedAt,
          refused,
          result,
          after: await standingIn(tx),
        };
      });
      const v = await lapse;
      const a = await choice;
      expect(v.lapsed.map((l) => l.tenantId)).toContain(t.id);
      // It called before the lapse committed and went on only after: it waited on the lock.
      expect(a.calledAt).toBeLessThan(committedAt);
      expect(a.returnedAt).toBeGreaterThanOrEqual(committedAt);
      expect(a.refused).toBeNull();
      expect(a.after.exits.map((e) => e.kind)).toEqual(['TRIAL_LAPSED']);
      const exitAt = a.after.exits[0]!.createdAt.getTime();
      expect(a.began.getTime()).toBeGreaterThan(exitAt);
      expect(a.after.subscribedAt!.getTime()).toBeGreaterThanOrEqual(exitAt);
      expect(a.result?.firstInvoiceIssued).toBe(true);
      expect(a.after.invoices.map((i) => i.status)).toEqual(['ISSUED']);
    });
  }, 300_000);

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

  // The review of #215, round 3 (N-b): the page's notices speak of this month's paid period (no
  // refund for this month; back within it at no extra cost). A page loaded before the month
  // turned sent its choice into the next month under them. The version now holds the paid period
  // (the ledger's row over the institute's today, or else its own month), so a choice made from a
  // page of another period is refused as stale, and the page reloads.
  it('a choice from a page of another paid period is refused (BILLING_CHANGED): the version holds the ledger’s row over today (the review of #215, round 3, N-b)', async () => {
    const t = await school({ status: 'ACTIVE', students: S });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      const lastMonth = addMonths(thisMonth, -1);
      await listIn(tx, { prices: { CORE: 1000 } });
      await billedFromIn(tx, t, thisMonth, { CORE: 1000, FEES: 500 });
      await runFor(tx, thisMonth); // this month paid: the ledger's row over today
      const page = await versionIn(tx, t.id);
      const paid = await paidIn(tx, t.id);
      const again = await versionIn(tx, t.id);
      // The month turned (as on a 1st before its month's run): the row is the month before's,
      // and none is over today. Nothing else changed.
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`
        UPDATE tenant_billing_periods
        SET period_start = ${lastMonth}::date, period_end = ${plus(thisMonth, -1)}::date
        WHERE tenant_id = ${t.id}::uuid`;
      const turned = await versionIn(tx, t.id);
      const offerVersion = (await offerIn(tx)).version;
      return {
        page,
        again,
        paid,
        turned,
        stale: await attempt(tx, () =>
          subscribeIn(tx, t, { modules: ['FEES'], version: page, offerVersion }),
        ),
        fresh: await attempt(tx, () =>
          subscribeIn(tx, t, { modules: ['FEES'], version: turned, offerVersion }),
        ),
      };
    });
    expect(seen.paid.own).not.toBeNull();
    expect(seen.again).toBe(seen.page);
    expect(seen.turned).not.toBe(seen.page);
    expect(seen.stale).toMatch(/BILLING_CHANGED/);
    expect(seen.fresh).toBeNull();
  }, 60_000);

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

  // The review of #215, round 2 (N2): the recorder locks the institute, then reads the latest row;
  // at another level its snapshot could miss a row committed meanwhile.
  it('the setting history is recorded under READ COMMITTED only: an admin’s change at another level is refused (the review of #215, round 2, N2)', async () => {
    const t = await school();
    for (const level of ['RepeatableRead', 'Serializable'] as const) {
      await expect(
        owner.$transaction(
          async (tx) => {
            await selfServeIn(tx as unknown as TenantTx, t.id);
            await planIn(tx as unknown as TenantTx, t.id, {
              prices: { CORE: 1000 },
              billingStartsOn: null,
            });
          },
          { isolationLevel: level },
        ),
        level,
      ).rejects.toThrow(/BILLING_READ_COMMITTED/);
    }
  });

  it('the app login runs billing_subscribe, billing_version and billing_paid only; it has no UPDATE on the plan, modules or institute', async () => {
    const made = await school();
    // Through the app login, in the owner's context: the chain runs (the helper refuses a
    // platform-made institute), and a non-owner is refused by billing_subscribe itself. What this
    // month paid for (GET /billing; the review of #215, round 3, N-c): none for this one.
    const viaApp = (userId: string) =>
      withContext(app, { tenantId: made.id, userId }, async (tx) => {
        const [v] = await tx.$queryRaw<{ v: string }[]>`SELECT billing_version() AS v`;
        expect(v!.v).toMatch(/^[0-9a-f]{32}$/);
        const [paid] = await tx.$queryRaw<{ v: unknown }[]>`SELECT billing_paid() AS v`;
        expect(paid!.v).toBeNull();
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

  it('a yearly plan starting after the 1st: the rest of that month by days at the monthly rate, no discount; its year from the next 1st, in either order, never twice (the owner, 29 Dec 2026)', async () => {
    const sweptFirst = await school({ status: 'ACTIVE', modules: ['ATTENDANCE'], students: 3 });
    const runFirst = await school({ status: 'ACTIVE', modules: ['ATTENDANCE'], students: 3 });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const previous = plus(monthStart(today), -1);
      // The 16th of last month: its last days by days, the year from this month's 1st.
      const startsOn = plus(monthStart(previous), 15);
      const planned = async (t: School) => {
        await selfServeIn(tx, t.id);
        await planIn(tx, t.id, {
          prices: { CORE: 1000, ATTENDANCE: 500 },
          minimum: 10_000,
          cycle: 'YEARLY',
          discount: 10,
          billingStartsOn: startsOn,
        });
      };
      // sweptFirst: the first invoices, then the month's run; runFirst: the other way round.
      await planned(sweptFirst);
      const swept = await firstInvoicesIn(tx);
      await monthRunIn(tx);
      await planned(runFirst);
      await monthRunIn(tx);
      await firstInvoicesIn(tx);
      // Both again: nothing more.
      await firstInvoicesIn(tx);
      await monthRunIn(tx);
      return {
        today,
        previous,
        startsOn,
        swept,
        sweptFirst: await invoicesIn(tx, sweptFirst.id),
        runFirst: await invoicesIn(tx, runFirst.id),
      };
    });
    const n = daysOf(seen.previous);
    const days = n - 15;
    const first = monthStart(seen.today);
    const end = plus(`${Number(first.slice(0, 4)) + 1}${first.slice(4)}`, -1);
    // The part month at the monthly rate, each line by days; no DISCOUNT line (the yearly
    // discount is the year's).
    const part = [
      ['MODULE', 'CORE', 3, 1000, 1, byDaysOf(3000, days, n)],
      ['MODULE', 'ATTENDANCE', 3, 500, 1, byDaysOf(1500, days, n)],
      ['MINIMUM', null, null, 5500, 1, byDaysOf(5500, days, n)],
    ];
    const year = [
      ['MODULE', 'CORE', 3, 1000, 12, 36_000],
      ['MODULE', 'ATTENDANCE', 3, 500, 12, 18_000],
      ['MINIMUM', null, null, 5500, 12, 66_000],
      ['DISCOUNT', null, null, 0, 12, -12_000],
    ];
    expect(seen.swept.skipped).not.toHaveProperty('yearly');
    for (const invoices of [seen.sweptFirst, seen.runFirst]) {
      expect(
        invoices.map((i) => [
          i.cycle,
          i.period_start,
          i.period_end,
          i.status,
          i.total_paisa,
          i.lines.map((l) => [
            l.kind,
            l.module_key,
            l.active_students,
            l.unit_paisa,
            l.months,
            l.amount_paisa,
          ]),
        ]),
      ).toEqual([
        [
          'MONTHLY',
          seen.startsOn,
          monthEnd(seen.previous),
          'ISSUED',
          part.reduce((sum, l) => sum + (l[5] as number), 0),
          part,
        ],
        ['YEARLY', first, end, 'ISSUED', 108_000, year],
      ]);
    }
  });

  it('a yearly plan from a 1st: its year at once, whichever of the first invoices and the month’s run comes first; no part month, never twice', async () => {
    const a = await school({ status: 'ACTIVE', students: 1 });
    const b = await school({ status: 'ACTIVE', students: 1 });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const first = monthStart(today);
      const planned = async (t: School) => {
        await selfServeIn(tx, t.id);
        await planIn(tx, t.id, { prices: { CORE: 1000 }, cycle: 'YEARLY', billingStartsOn: first });
      };
      await planned(a);
      await firstInvoicesIn(tx);
      await monthRunIn(tx);
      await planned(b);
      await monthRunIn(tx);
      await firstInvoicesIn(tx);
      const causes: Record<string, unknown> = {};
      for (const [name, t] of Object.entries({ a, b })) {
        causes[name] = (await platformAuditIn(tx, t.id))
          .filter((r) => r.action === 'INVOICE_ISSUE')
          .map((r) => r.details['cause']);
      }
      return { first, causes, a: await invoicesIn(tx, a.id), b: await invoicesIn(tx, b.id) };
    });
    const end = plus(`${Number(seen.first.slice(0, 4)) + 1}${seen.first.slice(4)}`, -1);
    for (const invoices of [seen.a, seen.b]) {
      expect(
        invoices.map((i) => [i.cycle, i.period_start, i.period_end, i.lines[0]!.months]),
      ).toEqual([['YEARLY', seen.first, end, 12]]);
    }
    expect(seen.causes).toEqual({ a: ['FIRST_INVOICE'], b: ['MONTHLY_INVOICES'] });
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

  // ─────────────────────────── Charging by days (SS-5a.14) ───────────────────────────
  // The owner's decisions of 29 Dec 2026: each setting is billed for the days it was in effect. A
  // month's invoice bills the setting in force when it is written (its paid setting); a dearer
  // setting in force at some moment of a day of that month adds a CATCH_UP line by days on the
  // next invoice written once the month is over; a removal is never refunded. The clock cannot
  // move, so each change is made now and its row moved to the moment it stands for (changeAt), and
  // the system's run bills past months (runFor), as it would have on each month's 1st. Two
  // students each, so every amount is easy to follow.

  const S = 2;
  /** A self-serve ACTIVE subscriber billed from `start`, its plan saved the day before. */
  const billedFromIn = async (
    tx: TenantTx,
    t: School,
    start: string,
    prices: Partial<Record<string, number>>,
  ) => {
    await selfServeIn(tx, t.id);
    await changeAt(tx, t.id, at(plus(start, -1)), () =>
      planIn(tx, t.id, { prices, billingStartsOn: start }),
    );
  };
  /** The owner's change on /billing, as if made at `moment`; how many rows it recorded. */
  const chooseAt = (tx: TenantTx, t: School, moment: string, c: Choice) =>
    changeAt(tx, t.id, moment, () => subscribeIn(tx, t, c));
  /** A platform admin's module switch, as if made at `moment`. */
  const switchAt = (tx: TenantTx, t: School, moment: string, module: string, enabled: boolean) =>
    changeAt(tx, t.id, moment, async () => {
      await asPlatform(tx);
      await tx.$queryRaw`SELECT platform_set_module(${t.id}::uuid, ${module}, ${enabled}, NULL)`;
    });
  const statusIn = async (tx: TenantTx, t: School, action: 'SUSPEND' | 'REACTIVATE') => {
    await asPlatform(tx);
    await tx.$queryRaw`SELECT platform_set_institute_status(${t.id}::uuid, ${action},
      'Changed by the test.', NULL)`;
  };
  /** The CATCH_UP lines as [the invoice's month, from, to, unit, amount]. */
  const linesOf = (rows: Awaited<ReturnType<typeof catchUpsIn>>) =>
    rows.map((r) => [r.on, r.from, r.to, r.unit, r.amount]);
  /** The live invoices as [month, total]. */
  const totalsOf = (invoices: Awaited<ReturnType<typeof invoicesIn>>) =>
    invoices.filter((i) => i.status !== 'VOID').map((i) => [i.period_start, i.total_paisa]);
  /** What a test reads of an institute after its runs. */
  const billedIn = async (tx: TenantTx, t: School) => ({
    invoices: await invoicesIn(tx, t.id),
    catchUps: await catchUpsIn(tx, t.id),
    caughtUp: await caughtUpIn(tx, t.id),
  });

  it('the dodge: a module off before each run and on again after it is charged for every day it was on, three months running, each month once', async () => {
    const t = await school({ status: 'ACTIVE', students: S });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const [m0, m1, m2, m3] = [-3, -2, -1, 0].map((k) => addMonths(monthStart(today), k)) as [
        string,
        string,
        string,
        string,
      ];
      await listIn(tx, { prices: { CORE: 1000 } });
      await billedFromIn(tx, t, m0, { CORE: 1000, FEES: 5000 });
      await runFor(tx, m0); // paid: CORE alone
      await chooseAt(tx, t, at(m0, '06:01'), { modules: ['FEES'] }); // on just after the run
      await chooseAt(tx, t, at(m1, '05:59'), { modules: [] }); // off just before the next
      await runFor(tx, m1);
      await chooseAt(tx, t, at(m1, '06:01'), { modules: ['FEES'] });
      await chooseAt(tx, t, at(m2, '05:59'), { modules: [] });
      await runFor(tx, m2);
      await chooseAt(tx, t, at(m2, '06:01'), { modules: ['FEES'] });
      await chooseAt(tx, t, at(plus(m3, -1), '23:00'), { modules: [] });
      await runFor(tx, m3);
      return { months: [m0, m1, m2, m3], ...(await billedIn(tx, t)) };
    });
    const [m0, m1, m2, m3] = seen.months as [string, string, string, string];
    // Each month on the next invoice, whole (FEES was on at some moment of every day of it).
    expect(linesOf(seen.catchUps)).toEqual([
      [m1, m0, monthEnd(m0), S * 5000, S * 5000],
      [m2, m1, monthEnd(m1), S * 5000, S * 5000],
      [m3, m2, monthEnd(m2), S * 5000, S * 5000],
    ]);
    for (const c of seen.catchUps) expect(c).toMatchObject({ students: S, pricing: 'PER_STUDENT' });
    // Each month billed once: its paid setting (CORE) and the month before's days.
    expect(totalsOf(seen.invoices)).toEqual([
      [m0, S * 1000],
      [m1, S * 6000],
      [m2, S * 6000],
      [m3, S * 6000],
    ]);
    expect(seen.caughtUp).toEqual({ [m0]: m1, [m1]: m2, [m2]: m3, [m3]: null });
  }, 60_000);

  it('a package taken after the run and left before the next is charged for its days; so is a module kept on its own, building one’s own or beside a package', async () => {
    // tourist: its own (CORE) at the run, the dear package from just after it to the month's end.
    const tourist = await school({ status: 'ACTIVE', students: S });
    // builder: the cheap package (FEES in it) at the run; its own with FEES kept, the 10th to 20th.
    const builder = await school({ status: 'ACTIVE', modules: ['FEES'], students: S });
    // keeper: its own with FEES at the run; the dear package with FEES beside it, the 10th to 20th.
    const keeper = await school({ status: 'ACTIVE', modules: ['FEES'], students: S });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -2);
      const m1 = addMonths(m0, 1);
      await listIn(tx, { prices: { CORE: 1000 } });
      const cheap = await packageIn(tx, {
        modules: ['FEES'],
        bands: [{ upToStudents: null, pricePaisa: 5_000 }],
      });
      const dear = await packageIn(tx, {
        modules: ['EXAMS', 'LIBRARY'],
        bands: [{ upToStudents: null, pricePaisa: 90_000 }],
      });
      for (const t of [tourist, builder, keeper]) {
        await billedFromIn(tx, t, m0, { CORE: 1000, FEES: 5000 });
      }
      await chooseAt(tx, builder, at(plus(m0, -1), '13:00'), { packageId: cheap.id, modules: [] });
      await runFor(tx, m0);
      await chooseAt(tx, tourist, at(m0, '06:01'), { packageId: dear.id, modules: [] });
      await chooseAt(tx, tourist, at(monthEnd(m0), '23:00'), { modules: [] });
      await chooseAt(tx, builder, at(plus(m0, 9)), { modules: ['FEES'] });
      await chooseAt(tx, builder, at(plus(m0, 19)), { packageId: cheap.id, modules: [] });
      await chooseAt(tx, keeper, at(plus(m0, 9)), { packageId: dear.id, modules: ['FEES'] });
      await chooseAt(tx, keeper, at(plus(m0, 19)), { modules: ['FEES'] });
      await runFor(tx, m1);
      return {
        m0,
        m1,
        dear: dear.nameEn,
        tourist: await billedIn(tx, tourist),
        builder: await billedIn(tx, builder),
        keeper: await billedIn(tx, keeper),
      };
    });
    const { m0, m1 } = seen;
    const n = daysOf(m0);
    // The dear package (৳900) over its own (CORE): the whole month.
    expect(linesOf(seen.tourist.catchUps)).toEqual([
      [m1, m0, monthEnd(m0), 90_000 - S * 1000, 90_000 - S * 1000],
    ]);
    expect(seen.tourist.catchUps[0]).toMatchObject({ pricing: 'PACKAGE', package: seen.dear });
    // Its own with FEES (CORE and FEES per student) over the cheap package: 11 days.
    expect(linesOf(seen.builder.catchUps)).toEqual([
      [m1, plus(m0, 9), plus(m0, 19), S * 6000 - 5_000, byDaysOf(S * 6000 - 5_000, 11, n)],
    ]);
    expect(seen.builder.catchUps[0]).toMatchObject({ pricing: 'PER_STUDENT', package: null });
    // The dear package and FEES beside it over its own: 11 days.
    expect(linesOf(seen.keeper.catchUps)).toEqual([
      [
        m1,
        plus(m0, 9),
        plus(m0, 19),
        90_000 + S * 5000 - S * 6000,
        byDaysOf(90_000 - S * 1000, 11, n),
      ],
    ]);
    expect(seen.keeper.catchUps[0]).toMatchObject({ pricing: 'PACKAGE', package: seen.dear });
    expect(seen.tourist.caughtUp).toEqual({ [m0]: m1, [m1]: null });
  }, 60_000);

  it('a module that needs another is charged for the days both were on, whichever came on after the run; on alone it is never charged nor recorded', async () => {
    // x: FEES, and ADMISSION_CRM without ADMISSION, at the run; ONLINE_PAYMENTS and ADMISSION after.
    const x = await school({ status: 'ACTIVE', modules: ['FEES', 'ADMISSION_CRM'], students: S });
    // y: ONLINE_PAYMENTS without FEES, and ADMISSION, at the run; FEES and ADMISSION_CRM after.
    const y = await school({
      status: 'ACTIVE',
      modules: ['ONLINE_PAYMENTS', 'ADMISSION'],
      students: S,
    });
    // z: ONLINE_PAYMENTS and ADMISSION_CRM on after the run, each without the module it needs.
    const z = await school({ status: 'ACTIVE', students: S });
    const prices = {
      CORE: 1000,
      FEES: 5000,
      ONLINE_PAYMENTS: 700,
      ADMISSION: 300,
      ADMISSION_CRM: 200,
    };
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -2);
      const m1 = addMonths(m0, 1);
      await listIn(tx, { prices: { CORE: 1000 } });
      for (const t of [x, y, z]) await billedFromIn(tx, t, m0, prices);
      await runFor(tx, m0);
      const all = ['FEES', 'ONLINE_PAYMENTS', 'ADMISSION', 'ADMISSION_CRM'];
      await chooseAt(tx, x, at(m0, '06:01'), { modules: all });
      await chooseAt(tx, x, at(monthEnd(m0), '23:00'), { modules: ['FEES', 'ADMISSION_CRM'] });
      await chooseAt(tx, y, at(m0, '06:01'), { modules: all });
      await chooseAt(tx, y, at(monthEnd(m0), '23:00'), {
        modules: ['ONLINE_PAYMENTS', 'ADMISSION'],
      });
      const zRows = await chooseAt(tx, z, at(m0, '06:01'), {
        modules: ['ONLINE_PAYMENTS', 'ADMISSION_CRM'],
      });
      await runFor(tx, m1);
      return {
        m0,
        m1,
        zRows,
        x: await billedIn(tx, x),
        y: await billedIn(tx, y),
        z: await billedIn(tx, z),
      };
    });
    const { m0, m1 } = seen;
    expect(linesOf(seen.x.catchUps)).toEqual([
      [m1, m0, monthEnd(m0), S * 1200, S * 1200], // ONLINE_PAYMENTS, ADMISSION, ADMISSION_CRM
    ]);
    expect(linesOf(seen.y.catchUps)).toEqual([
      [m1, m0, monthEnd(m0), S * 5900, S * 5900], // FEES, ONLINE_PAYMENTS, ADMISSION_CRM
    ]);
    expect(seen.zRows).toBe(0);
    expect(seen.z.catchUps).toEqual([]);
    expect(totalsOf(seen.z.invoices)).toEqual([
      [m0, S * 1000],
      [m1, S * 1000],
    ]);
  }, 60_000);

  it('an honest owner: an upgrade is charged from its day; a downgrade is not refunded; off and on again in the paid month (the same day too) costs nothing; an equal swap nothing; a busy day once, at its dearest; more students nothing', async () => {
    const up = await school({ status: 'ACTIVE', students: S });
    const down = await school({ status: 'ACTIVE', modules: ['FEES'], students: S });
    const offOn = await school({ status: 'ACTIVE', modules: ['FEES'], students: S });
    const sameDay = await school({ status: 'ACTIVE', modules: ['FEES'], students: S });
    const swap = await school({ status: 'ACTIVE', modules: ['FEES'], students: S });
    const busy = await school({ status: 'ACTIVE', students: S });
    const more = await school({ status: 'ACTIVE', modules: ['FEES'], students: S });
    const all = { up, down, offOn, sameDay, swap, busy, more };
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -2);
      const [m1, m2] = [addMonths(m0, 1), addMonths(m0, 2)];
      await listIn(tx, { prices: { CORE: 1000 } });
      for (const t of Object.values(all)) {
        await billedFromIn(tx, t, m0, { CORE: 1000, FEES: 5000, LIBRARY: 5000, EXAMS: 8000 });
      }
      await runFor(tx, m0);
      const day = (k: number, time?: string) => at(plus(m0, k - 1), time);
      await chooseAt(tx, up, day(10), { modules: ['FEES'] }); // kept on
      await chooseAt(tx, down, day(10), { modules: [] });
      await chooseAt(tx, offOn, day(10), { modules: [] });
      await chooseAt(tx, offOn, day(20), { modules: ['FEES'] });
      await chooseAt(tx, sameDay, day(12, '09:00'), { modules: [] });
      await chooseAt(tx, sameDay, day(12, '15:00'), { modules: ['FEES'] });
      await chooseAt(tx, swap, day(10), { modules: ['LIBRARY'] }); // FEES off, LIBRARY (as dear) on
      await chooseAt(tx, busy, day(15, '09:00'), { modules: ['EXAMS'] });
      await chooseAt(tx, busy, day(15, '11:00'), { modules: [] });
      await chooseAt(tx, busy, day(15, '13:00'), { modules: ['LIBRARY'] });
      await chooseAt(tx, busy, day(15, '15:00'), { modules: [] });
      // more: a third student joins after the run (no setting changes).
      await asOwnerRole(tx, more.id);
      await tx.$executeRaw`INSERT INTO students (id, tenant_id, student_code, name_en)
        VALUES (gen_random_uuid(), ${more.id}::uuid, 'S-new', 'Student S-new')`;
      await runFor(tx, m1);
      await runFor(tx, m2);
      const out: Record<string, Awaited<ReturnType<typeof billedIn>>> = {};
      for (const [name, t] of Object.entries(all)) out[name] = await billedIn(tx, t);
      return { m0, m1, m2, out };
    });
    const { m0, m1, m2, out } = seen;
    const n = daysOf(m0);
    // The upgrade: from the 10th to the month's end.
    expect(linesOf(out['up']!.catchUps)).toEqual([
      [m1, plus(m0, 9), monthEnd(m0), S * 5000, byDaysOf(S * 5000, n - 9, n)],
    ]);
    // The busy day: EXAMS on and off, then the cheaper LIBRARY on and off; once, at EXAMS.
    expect(linesOf(out['busy']!.catchUps)).toEqual([
      [m1, plus(m0, 14), plus(m0, 14), S * 8000, byDaysOf(S * 8000, 1, n)],
    ]);
    for (const name of ['down', 'offOn', 'sameDay', 'swap', 'more']) {
      expect(out[name]!.catchUps, name).toEqual([]);
    }
    expect(totalsOf(out['up']!.invoices)).toEqual([
      [m0, S * 1000],
      [m1, S * 6000 + byDaysOf(S * 5000, n - 9, n)],
      [m2, S * 6000],
    ]);
    expect(totalsOf(out['down']!.invoices)).toEqual([
      [m0, S * 6000],
      [m1, S * 1000],
      [m2, S * 1000],
    ]);
    for (const name of ['offOn', 'sameDay', 'swap']) {
      expect(totalsOf(out[name]!.invoices), name).toEqual([
        [m0, S * 6000],
        [m1, S * 6000],
        [m2, S * 6000],
      ]);
    }
    expect(totalsOf(out['busy']!.invoices)).toEqual([
      [m0, S * 1000],
      [m1, S * 1000 + byDaysOf(S * 8000, 1, n)],
      [m2, S * 1000],
    ]);
    // Three students from m1 on: each month's own invoice counts them; no catch-up for m0.
    expect(totalsOf(out['more']!.invoices)).toEqual([
      [m0, S * 6000],
      [m1, (S + 1) * 6000],
      [m2, (S + 1) * 6000],
    ]);
    for (const [name, o] of Object.entries(out)) {
      expect(o.caughtUp, name).toEqual({ [m0]: m1, [m1]: m2, [m2]: null });
    }
  }, 60_000);

  it('billed once: a rerun and the first invoices after the run add nothing; a month not over yet waits for the invoice after it', async () => {
    const t = await school({ status: 'ACTIVE', students: S });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -1);
      const [m1, m2] = [addMonths(m0, 1), addMonths(m0, 2)];
      await listIn(tx, { prices: { CORE: 1000 } });
      await billedFromIn(tx, t, m0, { CORE: 1000, FEES: 5000, EXAMS: 8000 });
      await runFor(tx, m0);
      await chooseAt(tx, t, at(plus(m0, 9)), { modules: ['FEES'] });
      await runFor(tx, m1);
      const once = await catchUpsIn(tx, t.id);
      const rerun = await runFor(tx, m1);
      await firstInvoicesIn(tx);
      // This month: EXAMS on and off again today (dearer); next month's invoice, written early,
      // leaves this month to the invoice after it.
      await subscribeIn(tx, t, { modules: ['FEES', 'EXAMS'] });
      await subscribeIn(tx, t, { modules: ['FEES'] });
      await runFor(tx, m2);
      return { m0, m1, m2, once, rerun, ...(await billedIn(tx, t)) };
    });
    const { m0, m1, m2 } = seen;
    const n = daysOf(m0);
    const line = [m1, plus(m0, 9), monthEnd(m0), S * 5000, byDaysOf(S * 5000, n - 9, n)];
    expect(linesOf(seen.once)).toEqual([line]);
    expect(seen.rerun.skipped['exists']).toBeGreaterThanOrEqual(1);
    expect(linesOf(seen.catchUps)).toEqual([line]);
    expect(totalsOf(seen.invoices)).toEqual([
      [m0, S * 1000],
      [m1, S * 6000 + byDaysOf(S * 5000, n - 9, n)],
      [m2, S * 6000],
    ]);
    expect(seen.caughtUp).toEqual({ [m0]: m1, [m1]: null, [m2]: null });
  }, 60_000);

  it('a skipped run keeps the catch-up waiting for the next invoice written, once; a month with no live invoice of its own gets none, and since 5a-4 a void gives the catch-up it carried to the next invoice, once (SS-5a4.2)', async () => {
    // skipped: suspended at m1's run (no invoice), active again for m2's.
    const skipped = await school({ status: 'ACTIVE', students: S });
    // voided: m1's invoice (with m0's catch-up) voided by an admin.
    const voided = await school({ status: 'ACTIVE', students: S });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -3);
      const [m1, m2] = [addMonths(m0, 1), addMonths(m0, 2)];
      await listIn(tx, { prices: { CORE: 1000 } });
      for (const t of [skipped, voided]) {
        await billedFromIn(tx, t, m0, { CORE: 1000, FEES: 5000 });
      }
      await runFor(tx, m0);
      for (const t of [skipped, voided]) {
        await chooseAt(tx, t, at(plus(m0, 9)), { modules: ['FEES'] });
        await chooseAt(tx, t, at(plus(m0, 19)), { modules: [] });
      }
      await statusIn(tx, skipped, 'SUSPEND');
      const m1Run = await runFor(tx, m1);
      const waiting = await caughtUpIn(tx, skipped.id);
      // FEES on in m1, the 5th to the 8th: m1 has no invoice of its own (skipped) or a void one.
      await switchAt(tx, skipped, at(plus(m1, 4)), 'FEES', true);
      await switchAt(tx, skipped, at(plus(m1, 7)), 'FEES', false);
      await chooseAt(tx, voided, at(plus(m1, 4)), { modules: ['FEES'] });
      await chooseAt(tx, voided, at(plus(m1, 7)), { modules: [] });
      const [, carrier] = await invoicesIn(tx, voided.id);
      await asPlatform(tx);
      await tx.$executeRaw`SELECT platform_void_invoice(${carrier!.id}::uuid, 'issued by mistake',
        NULL)`;
      await statusIn(tx, skipped, 'REACTIVATE');
      await runFor(tx, m2);
      await runFor(tx, m2);
      return {
        m0,
        m1,
        m2,
        m1Run,
        waiting,
        carrierLines: carrier!.lines.map((l) => l.kind),
        skipped: await billedIn(tx, skipped),
        voided: await billedIn(tx, voided),
      };
    });
    const { m0, m1, m2 } = seen;
    const n = daysOf(m0);
    expect(seen.m1Run.skipped['suspended']).toBeGreaterThanOrEqual(1);
    expect(seen.waiting).toEqual({ [m0]: null });
    // m0's days on m2's invoice, the first written after it; nothing for m1 (no invoice).
    expect(linesOf(seen.skipped.catchUps)).toEqual([
      [m2, plus(m0, 9), plus(m0, 19), S * 5000, byDaysOf(S * 5000, 11, n)],
    ]);
    expect(totalsOf(seen.skipped.invoices)).toEqual([
      [m0, S * 1000],
      [m2, S * 1000 + byDaysOf(S * 5000, 11, n)],
    ]);
    expect(seen.skipped.caughtUp).toEqual({ [m0]: m2, [m2]: null });
    // The voided invoice carried m0's catch-up. Since 5a-4 (SS-5a4.2, default, owner to confirm:
    // the review of #221, round 1, S2) its void gives that catch-up to the next invoice written
    // (m2's), once through m2's rerun; m1 still gets none of its own (its own invoice is void).
    // Before, the void lost it (default, owner to confirm, 5a).
    expect(seen.carrierLines).toEqual(['MODULE', 'CATCH_UP']);
    expect(linesOf(seen.voided.catchUps)).toEqual([
      [m2, plus(m0, 9), plus(m0, 19), S * 5000, byDaysOf(S * 5000, 11, n)],
    ]);
    expect(totalsOf(seen.voided.invoices)).toEqual([
      [m0, S * 1000],
      [m2, S * 1000 + byDaysOf(S * 5000, 11, n)],
    ]);
    expect(seen.voided.caughtUp).toEqual({ [m0]: m2, [m2]: null });
  }, 60_000);

  it('a catch-up waiting goes on the next invoice written, a yearly one too: undiscounted, once (the security review of #215)', async () => {
    const t = await school({ status: 'ACTIVE', students: S });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -2);
      const m1 = addMonths(m0, 1);
      const prices = { CORE: 1000, FEES: 5000 };
      await listIn(tx, { prices: { CORE: 1000 } });
      await billedFromIn(tx, t, m0, prices);
      await runFor(tx, m0);
      await chooseAt(tx, t, at(plus(m0, 9)), { modules: ['FEES'] });
      await chooseAt(tx, t, at(plus(m0, 19)), { modules: [] });
      // The platform's form makes the plan yearly, 10% off, before m1's run.
      await changeAt(tx, t.id, at(plus(m1, -1), '13:00'), () =>
        planIn(tx, t.id, { prices, billingStartsOn: m0, cycle: 'YEARLY', discount: 10 }),
      );
      await runFor(tx, m1);
      const rerun = await runFor(tx, m1);
      return { m0, m1, rerun, ...(await billedIn(tx, t)) };
    });
    const { m0, m1 } = seen;
    const n = daysOf(m0);
    const catchUp = byDaysOf(S * 5000, 11, n);
    expect(linesOf(seen.catchUps)).toEqual([[m1, plus(m0, 9), plus(m0, 19), S * 5000, catchUp]]);
    expect(
      seen.invoices.map((i) => [
        i.period_start,
        i.cycle,
        i.total_paisa,
        i.lines.map((l) => [l.kind, l.amount_paisa]),
      ]),
    ).toEqual([
      [m0, 'MONTHLY', S * 1000, [['MODULE', S * 1000]]],
      [
        m1,
        'YEARLY',
        S * 12_000 - S * 1200 + catchUp,
        [
          ['MODULE', S * 12_000],
          ['DISCOUNT', -S * 1200],
          ['CATCH_UP', catchUp],
        ],
      ],
    ]);
    expect(seen.rerun.skipped['exists']).toBeGreaterThanOrEqual(1);
    // m0 caught up by the yearly invoice; the year itself has no row in the ledger.
    expect(seen.caughtUp).toEqual({ [m0]: m1 });
  }, 60_000);

  it('no day before billing starts: not before the first invoice’s billing start, nor a trial’s setting on the day its owner subscribed', async () => {
    // first: a dearer setting before its billing start; then FEES from the 6th day of billing.
    const first = await school({ status: 'ACTIVE', students: S });
    // trial: an admin's trial plan with FEES on; its owner subscribes without FEES on day D.
    const trial = await school({ modules: ['FEES'], students: S });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const previous = plus(monthStart(today), -1);
      const startsOn = plus(monthEnd(previous), -11);
      const d = plus(monthStart(previous), 14);
      const prices = { CORE: 1000, FEES: 5000 };
      await listIn(tx, { prices });
      await selfServeIn(tx, first.id);
      await changeAt(tx, first.id, at(plus(startsOn, -3)), () =>
        planIn(tx, first.id, { prices, billingStartsOn: startsOn }),
      );
      await chooseAt(tx, first, at(plus(startsOn, -2)), { modules: ['FEES'] });
      await chooseAt(tx, first, at(plus(startsOn, -1)), { modules: [] });
      await selfServeIn(tx, trial.id, plus(today, 3));
      await changeAt(tx, trial.id, at(monthStart(previous)), () =>
        planIn(tx, trial.id, { prices, billingStartsOn: null, trialEndsOn: plus(today, 3) }),
      );
      await chooseAt(tx, trial, at(d, '08:00'), { modules: [] }); // its subscription
      const planRows = await changeAt(tx, trial.id, at(d, '09:00'), () =>
        planIn(tx, trial.id, { prices, billingStartsOn: d }),
      );
      await firstInvoicesIn(tx); // both first invoices: CORE alone
      await chooseAt(tx, first, at(plus(startsOn, 5)), { modules: ['FEES'] });
      await runFor(tx, monthStart(today));
      return {
        today,
        previous,
        startsOn,
        d,
        planRows,
        trialRows: await historyIn(tx, trial.id),
        first: await billedIn(tx, first),
        trial: await billedIn(tx, trial),
      };
    });
    const thisMonth = monthStart(seen.today);
    const n = daysOf(seen.previous);
    expect(linesOf(seen.first.catchUps)).toEqual([
      [
        thisMonth,
        plus(seen.startsOn, 5),
        monthEnd(seen.previous),
        S * 5000,
        byDaysOf(S * 5000, 7, n),
      ],
    ]);
    expect(seen.first.caughtUp).toEqual({ [seen.startsOn]: thisMonth, [thisMonth]: null });
    // The trial's dearer setting was in force on day D until the subscription's starting row; the
    // admin's save after it, equal, is recorded all the same (the review of #215, round 3, SF1)
    // and starts nothing.
    expect(seen.trialRows.map((r) => [r.starts, r.setting['modules']])).toEqual([
      [true, { CORE: 1000, FEES: 5000 }],
      [true, { CORE: 1000 }],
      [false, { CORE: 1000 }],
    ]);
    expect(seen.planRows).toBe(1);
    expect(seen.trial.catchUps).toEqual([]);
    expect(totalsOf(seen.trial.invoices)).toEqual([
      [seen.d, byDaysOf(S * 1000, n - 14, n)],
      [thisMonth, S * 1000],
    ]);
  }, 60_000);

  it('by the days of the month: February has 29 days in a leap year, 28 otherwise; one line per run of days, each rounded half up', async () => {
    const t = await school({ status: 'ACTIVE' });
    const lines = await rolledBack(async (tx) => {
      await selfServeIn(tx, t.id);
      const p = { pricing: 'PER_STUDENT', minimumPaisa: 0, modules: { CORE: 100 } };
      const h = { pricing: 'PER_STUDENT', minimumPaisa: 0, modules: { CORE: 100, FEES: 14 } };
      await asOwnerRole(tx, t.id);
      for (const [moment, setting, starts] of [
        ['2023-01-31 12:00+06', p, true],
        ['2023-02-28 10:00+06', h, false],
        ['2024-01-31 12:00+06', p, true],
        ['2024-02-05 12:00+06', h, false],
        ['2024-02-10 12:00+06', p, false],
        ['2024-02-15 12:00+06', h, false],
      ] as const) {
        await tx.$executeRaw`INSERT INTO tenant_billing_settings (id, tenant_id, effective_at,
                                                                  setting, starts, actor)
          VALUES (gen_random_uuid(), ${t.id}::uuid, ${moment}::timestamptz,
                  ${JSON.stringify(setting)}::jsonb, ${starts}, 'ADMIN')`;
      }
      await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
      const of = async (from: string, to: string) => {
        const [row] = await tx.$queryRaw<{ v: Record<string, unknown>[] }[]>`
          SELECT billing_catch_up(${t.id}::uuid, ${JSON.stringify(p)}::jsonb, ${from}::date,
                                  ${to}::date, 1) AS v`;
        return row!.v.map((l) => [l['catchUpFrom'], l['catchUpTo'], l['unit'], l['amount']]);
      };
      return {
        y2023: await of('2023-02-01', '2023-02-28'),
        y2024: await of('2024-02-01', '2024-02-29'),
      };
    });
    // 14 paisa a month more, for 1 day of 28: 0.5, half up.
    expect(lines.y2023).toEqual([['2023-02-28', '2023-02-28', 14, byDaysOf(14, 1, 28)]]);
    expect(byDaysOf(14, 1, 28)).toBe(1);
    // The 5th to the 10th (the 10th until noon) and the 15th to the 29th, of 29 days.
    expect(lines.y2024).toEqual([
      ['2024-02-05', '2024-02-10', 14, byDaysOf(14, 6, 29)],
      ['2024-02-15', '2024-02-29', 14, byDaysOf(14, 15, 29)],
    ]);
  });

  // The review of #215, round 2 (N1): the days are counted as dates, whatever the session's time
  // zone. A month's days stepped as timestamps in a zone whose clocks skip midnight (Havana's
  // went from 00:00 to 01:00 on 10 March 2024) end past the last day's midnight and lose it.
  it('counts every day of the month whatever the session’s time zone: a midnight skipped by a clock change loses none (the review of #215, round 2, N1)', async () => {
    const t = await school({ status: 'ACTIVE' });
    const lines = await rolledBack(async (tx) => {
      await selfServeIn(tx, t.id);
      const p = { pricing: 'PER_STUDENT', minimumPaisa: 0, modules: { CORE: 100 } };
      const h = { pricing: 'PER_STUDENT', minimumPaisa: 0, modules: { CORE: 100, FEES: 31 } };
      await asOwnerRole(tx, t.id);
      for (const [moment, setting, starts] of [
        ['2024-02-29 12:00+06', p, true],
        ['2024-03-20 12:00+06', h, false],
      ] as const) {
        await tx.$executeRaw`INSERT INTO tenant_billing_settings (id, tenant_id, effective_at,
                                                                  setting, starts, actor)
          VALUES (gen_random_uuid(), ${t.id}::uuid, ${moment}::timestamptz,
                  ${JSON.stringify(setting)}::jsonb, ${starts}, 'ADMIN')`;
      }
      await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
      await tx.$executeRaw`SET LOCAL TimeZone = 'America/Havana'`;
      const [row] = await tx.$queryRaw<{ v: Record<string, unknown>[] }[]>`
        SELECT billing_catch_up(${t.id}::uuid, ${JSON.stringify(p)}::jsonb, '2024-03-01'::date,
                                '2024-03-31'::date, 1) AS v`;
      return row!.v.map((l) => [l['catchUpFrom'], l['catchUpTo'], l['unit'], l['amount']]);
    });
    // The 20th to the 31st: 12 days of 31, 31 paisa a month more.
    expect(lines).toEqual([['2024-03-20', '2024-03-31', 31, 12]]);
  });

  it('the history: the first row, a first subscription and an activation start billing; each change records the setting once; an owner’s unchanged choice and a platform-made institute record nothing, a platform admin’s save is recorded even when it changes nothing billed (the review of #215, round 3, SF1)', async () => {
    const t = await school({ modules: ['FEES'], students: 1 });
    const sub = await school({ modules: ['ATTENDANCE'] });
    const made = await school({ status: 'ACTIVE', modules: ['FEES'] });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      await listIn(tx, { prices: { CORE: 1000, FEES: 400 } });
      const pkg = await packageIn(tx, { modules: ['EXAMS'] });
      const prices = { CORE: 1000, FEES: 400, EXAMS: 300 };
      const trialPlan = { prices, billingStartsOn: null, trialEndsOn: plus(today, 5) };
      const counts: number[] = [];
      const counted = async () => counts.push((await historyIn(tx, t.id)).length);
      const set = async (module: string) => {
        await asPlatform(tx);
        await tx.$queryRaw`SELECT platform_set_module(${t.id}::uuid, ${module}, true, NULL)`;
      };
      await selfServeIn(tx, t.id, plus(today, 5));
      await planIn(tx, t.id, trialPlan);
      await planIn(tx, t.id, trialPlan); // the same again: an admin's save, recorded (SF1)
      await counted();
      await set('LIBRARY'); // at ৳0: the same setting, an admin's switch, recorded (SF1)
      await counted();
      await set('EXAMS');
      await counted();
      await asPlatform(tx);
      await tx.$queryRaw`SELECT platform_set_institute_status(${t.id}::uuid, 'ACTIVATE',
        'Paid by hand.', NULL)`;
      await counted();
      await subscribeIn(tx, t, { modules: [] });
      await counted();
      await subscribeIn(tx, t, { modules: [] }); // the same again: the owner's, nothing
      await counted();
      await subscribeIn(tx, t, { packageId: pkg.id, modules: ['FEES'] });
      await counted();
      await selfServeIn(tx, sub.id, plus(today, 5));
      await subscribeIn(tx, sub, { modules: ['FEES'] });
      await planIn(tx, made.id, { prices, billingStartsOn: monthStart(today) });
      await asPlatform(tx);
      await tx.$queryRaw`SELECT platform_set_module(${made.id}::uuid, 'EXAMS', true, NULL)`;
      return {
        counts,
        pkg,
        t: await historyIn(tx, t.id),
        sub: await historyIn(tx, sub.id),
        made: await historyIn(tx, made.id),
      };
    });
    expect(seen.counts).toEqual([2, 3, 4, 5, 6, 6, 7]);
    const own = (modules: Record<string, number>) => ({
      pricing: 'PER_STUDENT',
      minimumPaisa: 0,
      modules,
    });
    expect(seen.t.map((r) => [r.starts, r.setting])).toEqual([
      [true, own({ CORE: 1000, FEES: 400 })],
      [false, own({ CORE: 1000, FEES: 400 })], // the admin's same save
      [false, own({ CORE: 1000, FEES: 400 })], // LIBRARY at ৳0, by the admin
      [false, own({ CORE: 1000, FEES: 400, EXAMS: 300 })],
      [true, own({ CORE: 1000, FEES: 400, EXAMS: 300 })], // the activation
      [false, own({ CORE: 1000 })],
      [
        false,
        {
          pricing: 'PACKAGE',
          package: {
            id: seen.pkg.id,
            nameBn: `${seen.pkg.nameEn} (bn)`,
            nameEn: seen.pkg.nameEn,
            modules: ['EXAMS'],
            bands: [{ up_to_students: null, price_paisa: 50_000 }],
          },
          modules: { FEES: 400 },
        },
      ],
    ]);
    expect(seen.sub.map((r) => [r.starts, r.setting])).toEqual([
      [true, own({ CORE: 1000, FEES: 400 })],
    ]);
    expect(seen.made).toEqual([]);
  });

  it('the history and the ledger are written by the definers only: the app login reads them and writes nothing; the pricing functions run for jantrik_platform only', async () => {
    const [row] = await owner.$queryRaw<{ v: Record<string, unknown> }[]>`
      SELECT jsonb_build_object(
        'table', (SELECT jsonb_object_agg(t || ' ' || r, ARRAY(
                    SELECT p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p
                    WHERE has_table_privilege(r, t, p)))
                  FROM unnest(ARRAY['tenant_billing_settings', 'tenant_billing_periods']) AS t,
                       unnest(ARRAY['jantrik_app', 'jantrik_auth', 'jantrik_platform',
                                    'jantrik_platform_app', 'jantrik_login_app',
                                    'jantrik_ingest_app']) AS r),
        'functions', (SELECT jsonb_object_agg(f, ARRAY(
                        SELECT r FROM unnest(ARRAY['public', 'jantrik_app', 'jantrik_auth',
                                                   'jantrik_platform', 'jantrik_platform_app',
                                                   'jantrik_login_app', 'jantrik_ingest_app']) AS r
                        WHERE has_function_privilege(r, f, 'EXECUTE') ORDER BY 1))
                      FROM unnest(ARRAY['billing_setting(uuid)',
                                        'billing_setting_lines(jsonb,bigint)',
                                        'billing_setting_month(jsonb,bigint)',
                                        'billing_record_setting(uuid,boolean,billing_setting_actor)',
                                        'billing_catch_up(uuid,jsonb,date,date,bigint)']) AS f),
        'rls', (SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM pg_class
                WHERE oid IN ('tenant_billing_settings'::regclass,
                              'tenant_billing_periods'::regclass))) AS v`;
    // jantrik_platform's UPDATE on the ledger is column by column (schema-safety.test.ts).
    const table = Object.fromEntries(
      ['tenant_billing_settings', 'tenant_billing_periods'].flatMap((t) => [
        [`${t} jantrik_app`, ['SELECT']],
        [`${t} jantrik_auth`, []],
        [`${t} jantrik_platform`, ['SELECT', 'INSERT']],
        [`${t} jantrik_platform_app`, []],
        [`${t} jantrik_login_app`, []],
        [`${t} jantrik_ingest_app`, []],
      ]),
    );
    expect(row!.v).toEqual({
      table,
      functions: {
        'billing_setting(uuid)': ['jantrik_platform'],
        'billing_setting_lines(jsonb,bigint)': ['jantrik_platform'],
        'billing_setting_month(jsonb,bigint)': ['jantrik_platform'],
        'billing_record_setting(uuid,boolean,billing_setting_actor)': ['jantrik_platform'],
        'billing_catch_up(uuid,jsonb,date,date,bigint)': ['jantrik_platform'],
      },
      rls: true,
    });
  });

  // The security review of #215 (the coordinator's addenda, 29 Dec 2026): a period at ৳0 is billed
  // all the same (a row in the ledger, tenant_billing_periods, with no invoice); and (the review of
  // #215, round 2, MF1) a catch-up is priced at its period's own count only, set at its settlement,
  // whatever the count when the next invoice is written.

  /** The periods at ৳0: [start, end, the month of the invoice that caught it up, why ৳0]. */
  const freeIn = async (tx: TenantTx, tenantId: string) => {
    await asOwnerRole(tx, tenantId);
    const rows = await tx.$queryRaw<
      { start: string; end: string; by: string | null; reason: string }[]
    >`
      SELECT b.period_start::text AS start, b.period_end::text AS "end",
             c.period_start::text AS by, b.free_reason::text AS reason
      FROM tenant_billing_periods b
      LEFT JOIN platform_invoices c ON c.id = b.caught_up_by
      WHERE b.tenant_id = ${tenantId}::uuid AND b.free_reason IS NOT NULL
      ORDER BY b.period_start`;
    return rows.map((r) => [r.start, r.end, r.by, r.reason]);
  };

  it('a ৳0 setting at each run does not escape: the month (or the first part month) is billed at ৳0, and a module on between the runs is caught up', async () => {
    // zero: CORE at ৳0 at the run; FEES on just after it, off before the next.
    const zero = await school({ status: 'ACTIVE', students: S });
    // zeroFirst: a first part month at ৳0; FEES on for 4 days of it.
    const zeroFirst = await school({ status: 'ACTIVE', students: S });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -2);
      const m1 = addMonths(m0, 1);
      const previous = plus(monthStart(today), -1);
      const startsOn = plus(monthEnd(previous), -11);
      const prices = { CORE: 0, FEES: 5000 };
      await listIn(tx, { prices: { CORE: 1000 } });
      await billedFromIn(tx, zero, m0, prices);
      const run0 = await runFor(tx, m0); // ৳0: no invoice, a free period
      const rerun0 = await runFor(tx, m0);
      await chooseAt(tx, zero, at(m0, '06:01'), { modules: ['FEES'] });
      await chooseAt(tx, zero, at(monthEnd(m0), '23:00'), { modules: [] });
      await runFor(tx, m1);
      await selfServeIn(tx, zeroFirst.id);
      await changeAt(tx, zeroFirst.id, at(plus(startsOn, -1)), () =>
        planIn(tx, zeroFirst.id, { prices, billingStartsOn: startsOn }),
      );
      await firstInvoicesIn(tx); // ৳0: a free part month
      await chooseAt(tx, zeroFirst, at(plus(startsOn, 5)), { modules: ['FEES'] });
      await chooseAt(tx, zeroFirst, at(plus(startsOn, 8)), { modules: [] });
      await firstInvoicesIn(tx); // the part month is billed: nothing more
      await runFor(tx, monthStart(today));
      return {
        m0,
        m1,
        today,
        previous,
        startsOn,
        run0,
        rerun0,
        zero: { ...(await billedIn(tx, zero)), free: await freeIn(tx, zero.id) },
        zeroFirst: { ...(await billedIn(tx, zeroFirst)), free: await freeIn(tx, zeroFirst.id) },
      };
    });
    const { m0, m1 } = seen;
    const thisMonth = monthStart(seen.today);
    expect(seen.run0.skipped['free']).toBeGreaterThanOrEqual(1);
    expect(seen.rerun0.skipped['exists']).toBeGreaterThanOrEqual(1);
    // m0 billed at ৳0, caught up by m1's invoice: its own month ৳0, the catch-up a real invoice.
    // (This month at ৳0 too, its catch-up waiting for the month to end.)
    expect(seen.zero.free).toEqual([
      [m0, monthEnd(m0), m1, 'SETTING_FREE'],
      [thisMonth, monthEnd(thisMonth), null, 'SETTING_FREE'],
    ]);
    expect(linesOf(seen.zero.catchUps)).toEqual([[m1, m0, monthEnd(m0), S * 5000, S * 5000]]);
    expect(
      seen.zero.invoices.map((i) => [i.period_start, i.total_paisa, i.lines.map((l) => l.kind)]),
    ).toEqual([[m1, S * 5000, ['CATCH_UP']]]);
    // The first part month billed at ৳0; its 4 days of FEES on this month's invoice.
    const n = daysOf(seen.previous);
    expect(seen.zeroFirst.free).toEqual([
      [seen.startsOn, monthEnd(seen.previous), thisMonth, 'SETTING_FREE'],
    ]);
    expect(linesOf(seen.zeroFirst.catchUps)).toEqual([
      [
        thisMonth,
        plus(seen.startsOn, 5),
        plus(seen.startsOn, 8),
        S * 5000,
        byDaysOf(S * 5000, 4, n),
      ],
    ]);
    expect(totalsOf(seen.zeroFirst.invoices)).toEqual([[thisMonth, byDaysOf(S * 5000, 4, n)]]);
  }, 60_000);

  it('a count lowered before the run does not change a catch-up: both settings at the month’s own count; an unchanged setting still makes no line', async () => {
    // lower: FEES on the 10th to the 20th; two of its three students leave before the next run.
    const lower = await school({ status: 'ACTIVE', students: 3 });
    // same: FEES on all month, unchanged; two of its three students leave before the next run.
    const same = await school({ status: 'ACTIVE', modules: ['FEES'], students: 3 });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -2);
      const m1 = addMonths(m0, 1);
      await listIn(tx, { prices: { CORE: 1000 } });
      for (const t of [lower, same]) await billedFromIn(tx, t, m0, { CORE: 1000, FEES: 5000 });
      await runFor(tx, m0); // three students each
      await chooseAt(tx, lower, at(plus(m0, 9)), { modules: ['FEES'] });
      await chooseAt(tx, lower, at(plus(m0, 19)), { modules: [] });
      for (const t of [lower, same]) {
        await asOwnerRole(tx, t.id);
        await tx.$executeRaw`
          UPDATE students SET status = 'INACTIVE'
          WHERE tenant_id = ${t.id}::uuid AND student_code IN ('S-0', 'S-1')`;
      }
      await runFor(tx, m1); // one student each
      return { m0, m1, lower: await billedIn(tx, lower), same: await billedIn(tx, same) };
    });
    const { m0, m1 } = seen;
    const n = daysOf(m0);
    expect(linesOf(seen.lower.catchUps)).toEqual([
      [m1, plus(m0, 9), plus(m0, 19), 3 * 5000, byDaysOf(3 * 5000, 11, n)],
    ]);
    expect(seen.lower.catchUps[0]!.students).toBe(3);
    expect(totalsOf(seen.lower.invoices)).toEqual([
      [m0, 3 * 1000],
      [m1, 1 * 1000 + byDaysOf(3 * 5000, 11, n)],
    ]);
    expect(seen.same.catchUps).toEqual([]);
    expect(totalsOf(seen.same.invoices)).toEqual([
      [m0, 3 * 6000],
      [m1, 1 * 6000],
    ]);
  }, 60_000);

  it('a count raised before the run does not change a catch-up either: priced at the month’s own count only (the review of #215, round 2, MF1)', async () => {
    // Per student (CORE) paid; the dear package from the 10th to the 20th; 48 students join
    // before the next run. At the month's own 2 students the package is ৳880 dearer (at 50 it
    // would be ৳400): the month's count is the catch-up's.
    const t = await school({ status: 'ACTIVE', students: S });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -2);
      const m1 = addMonths(m0, 1);
      await listIn(tx, { prices: { CORE: 1000 } });
      const dear = await packageIn(tx, { bands: [{ upToStudents: null, pricePaisa: 90_000 }] });
      await billedFromIn(tx, t, m0, { CORE: 1000 });
      await runFor(tx, m0);
      await chooseAt(tx, t, at(plus(m0, 9)), { packageId: dear.id, modules: [] });
      await chooseAt(tx, t, at(plus(m0, 19)), { modules: [] });
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`
        INSERT INTO students (id, tenant_id, student_code, name_en)
        SELECT gen_random_uuid(), ${t.id}::uuid, 'N-' || n, 'Student N-' || n
        FROM generate_series(1, 48) AS n`;
      await runFor(tx, m1);
      return { m0, m1, ...(await billedIn(tx, t)) };
    });
    const { m0, m1 } = seen;
    const n = daysOf(m0);
    const unit = 90_000 - S * 1000;
    expect(linesOf(seen.catchUps)).toEqual([
      [m1, plus(m0, 9), plus(m0, 19), unit, byDaysOf(unit, 11, n)],
    ]);
    expect(seen.catchUps[0]!.students).toBe(S);
    expect(totalsOf(seen.invoices)).toEqual([
      [m0, S * 1000],
      [m1, 50 * 1000 + byDaysOf(unit, 11, n)],
    ]);
  }, 60_000);

  // The review of #215, round 2 (MF1): pricing a catch-up also at the writing run's count, and
  // billing the larger, made a setting look dearer than it was while it was held. Each period's
  // catch-up is priced at that period's own count only (fixed when it was settled), so the run's
  // count never enters it.
  it('a catch-up is priced at its month’s own count only: a package cheaper at that count is none, however many leave before the run; a module added mid-month is not billed for students who came after (the review of #215, round 2, MF1)', async () => {
    // cheaper: per student at 40 (CORE ৳10, FEES ৳10: ৳800); a ৳700 package with FEES from the
    // 11th, cheaper at 40; ten students leave before the next run (at 30, ৳600 per student).
    const cheaper = await school({ status: 'ACTIVE', modules: ['FEES'] });
    // added: per student (CORE) at 4; EXAMS on from the 16th; 8 more students before the run.
    const added = await school({ status: 'ACTIVE' });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -2);
      const m1 = addMonths(m0, 1);
      const studentsIn = async (t: School, from: number, to: number) => {
        await asOwnerRole(tx, t.id);
        await tx.$executeRaw`
          INSERT INTO students (id, tenant_id, student_code, name_en)
          SELECT gen_random_uuid(), ${t.id}::uuid, 'N-' || n, 'Student N-' || n
          FROM generate_series(${from}::int, ${to}::int) AS n`;
      };
      await studentsIn(cheaper, 1, 40);
      await studentsIn(added, 1, 4);
      await listIn(tx, { prices: { CORE: 1000 } });
      const pkg = await packageIn(tx, {
        modules: ['FEES'],
        bands: [{ upToStudents: null, pricePaisa: 70_000 }],
      });
      await billedFromIn(tx, cheaper, m0, { CORE: 1000, FEES: 1000 });
      await billedFromIn(tx, added, m0, { CORE: 1000, EXAMS: 3000 });
      await runFor(tx, m0);
      await chooseAt(tx, cheaper, at(plus(m0, 10)), { packageId: pkg.id, modules: [] });
      await chooseAt(tx, added, at(plus(m0, 15)), { modules: ['EXAMS'] });
      await asOwnerRole(tx, cheaper.id);
      await tx.$executeRaw`
        UPDATE students SET status = 'INACTIVE'
        WHERE tenant_id = ${cheaper.id}::uuid AND student_code IN (
          SELECT 'N-' || n FROM generate_series(31, 40) AS n)`;
      await studentsIn(added, 5, 12);
      await runFor(tx, m1);
      return { m0, m1, cheaper: await billedIn(tx, cheaper), added: await billedIn(tx, added) };
    });
    const { m0, m1 } = seen;
    const n = daysOf(m0);
    // At the month's own 40 the package (৳700) is below the paid ৳800: no line.
    expect(seen.cheaper.catchUps).toEqual([]);
    expect(totalsOf(seen.cheaper.invoices)).toEqual([
      [m0, 40 * 2000],
      [m1, 70_000],
    ]);
    // EXAMS from the 16th at the month's own 4 students, not the run's 12.
    expect(linesOf(seen.added.catchUps)).toEqual([
      [m1, plus(m0, 15), monthEnd(m0), 4 * 3000, byDaysOf(4 * 3000, n - 15, n)],
    ]);
    expect(seen.added.catchUps[0]!.students).toBe(4);
    expect(totalsOf(seen.added.invoices)).toEqual([
      [m0, 4 * 1000],
      [m1, 12 * 4000 + byDaysOf(4 * 3000, n - 15, n)],
    ]);
  }, 60_000);

  // The review of #215, round 2 (S1): /billing says switching back to the package this month's
  // invoice paid for costs nothing extra. Choosing it again within that month restores the
  // institute's copy from the paid setting (its names, modules and bands), whatever the list says
  // now, and even off sale (keeping one's own package is always allowed, SS-5a.1).
  it('the package this month paid for, chosen again within the month, is restored as it was paid: a raised list price adds no line, and one off sale may be chosen again (the review of #215, round 2, S1)', async () => {
    const raised = await school({ status: 'ACTIVE', students: S });
    const offSale = await school({ status: 'ACTIVE', students: S });
    const paidBands = [
      { upToStudents: 10, pricePaisa: 30_000 },
      { upToStudents: null, pricePaisa: 50_000 },
    ];
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      /** The platform's package form: new bands, or off sale; the rest as it is. */
      const updatePackageIn = async (
        id: string,
        change: { bands?: typeof paidBands; onSale?: boolean },
      ) => {
        await asPlatform(tx);
        await tx.$queryRaw`
          SELECT platform_update_package(p.id, p.name_bn, p.name_en, to_jsonb(p.modules),
            coalesce(${change.bands ? JSON.stringify(change.bands) : null}::jsonb,
                     (SELECT jsonb_agg(jsonb_build_object('upToStudents', b.up_to_students,
                                                          'pricePaisa', b.price_paisa)
                                       ORDER BY b.up_to_students NULLS LAST)
                      FROM platform_package_bands b WHERE b.package_id = p.id)),
            coalesce(${change.onSale ?? null}::boolean, p.on_sale), p.updated_at, NULL)::text
          FROM platform_packages p WHERE p.id = ${id}::uuid`;
      };
      /** This month's catch-up as the next invoice would price it, from the ledger's row. */
      const catchUpOf = async (t: School) => {
        await asOwnerRole(tx, t.id);
        const [row] = await tx.$queryRaw<{ setting: unknown; count: number }[]>`
          SELECT setting, active_students AS count FROM tenant_billing_periods
          WHERE tenant_id = ${t.id}::uuid AND period_start <= ${today}::date
            AND period_end >= ${today}::date`;
        await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
        const [v] = await tx.$queryRaw<{ v: unknown[] }[]>`
          SELECT billing_catch_up(${t.id}::uuid, ${JSON.stringify(row!.setting)}::jsonb,
                                  ${thisMonth}::date, ${monthEnd(today)}::date,
                                  ${row!.count}::bigint) AS v`;
        return v!.v;
      };
      await listIn(tx, { prices: { CORE: 1000 } });
      const a = await packageIn(tx, { modules: ['EXAMS'], bands: paidBands });
      const b = await packageIn(tx, { modules: ['EXAMS'], bands: paidBands });
      for (const [t, p] of [
        [raised, a],
        [offSale, b],
      ] as const) {
        await billedFromIn(tx, t, thisMonth, { CORE: 1000 });
        await subscribeIn(tx, t, { packageId: p.id, modules: [] });
      }
      await runFor(tx, thisMonth); // this month paid on each package (৳300 for 2 students)
      for (const t of [raised, offSale]) await subscribeIn(tx, t, { modules: [] }); // left
      await updatePackageIn(a.id, {
        bands: [
          { upToStudents: 10, pricePaisa: 45_000 },
          { upToStudents: null, pricePaisa: 60_000 },
        ],
      });
      await updatePackageIn(b.id, { onSale: false });
      const back = {
        raised: await attempt(tx, () => subscribeIn(tx, raised, { packageId: a.id, modules: [] })),
        offSale: await attempt(tx, () =>
          subscribeIn(tx, offSale, { packageId: b.id, modules: [] }),
        ),
      };
      const out = {
        back,
        a,
        b,
        raised: { state: await stateIn(tx, raised.id), catchUp: await catchUpOf(raised) },
        offSale: { state: await stateIn(tx, offSale.id), catchUp: await catchUpOf(offSale) },
      };
      // Next month's invoice bills the restored copy (this month's catch-up waits for its end).
      await runFor(tx, addMonths(thisMonth, 1));
      return {
        ...out,
        next: addMonths(thisMonth, 1),
        raisedInvoices: totalsOf(await invoicesIn(tx, raised.id)),
        offSaleInvoices: totalsOf(await invoicesIn(tx, offSale.id)),
        thisMonth,
      };
    });
    expect(seen.back).toEqual({ raised: null, offSale: null });
    for (const [name, p] of [
      ['raised', seen.a],
      ['offSale', seen.b],
    ] as const) {
      const o = seen[name];
      expect(o.state.plan, name).toMatchObject({
        pricing: 'PACKAGE',
        package_id: p.id,
        package_name_en: p.nameEn,
        package_modules: ['EXAMS'],
      });
      expect(o.state.bands, name).toEqual(paidBands);
      expect(o.catchUp, name).toEqual([]);
    }
    for (const invoices of [seen.raisedInvoices, seen.offSaleInvoices]) {
      expect(invoices).toEqual([
        [seen.thisMonth, 30_000],
        [seen.next, 30_000],
      ]);
    }
  }, 60_000);

  // The review of #215, round 2 (S1, the addendum): the restore must never undo a platform
  // admin's change. It applies only when every change to the priced setting since this month was
  // settled was the owner's own (the history's actor, OWNER); after an admin's change (a package
  // re-copied at new bands, a module switched: anything) the package goes the list's way, on sale
  // at the list's bands. An admin's change before the settlement is in the paid setting itself
  // (each school's plan is an admin's, saved before its month): it never stops the restore.
  it('the package this month paid for is not restored over a platform admin’s change since the month was settled: the list’s way then, on sale at its bands (the review of #215, round 2, S1)', async () => {
    const repriced = await school({ status: 'ACTIVE', students: S });
    const switched = await school({ status: 'ACTIVE', students: S });
    const untouched = await school({ status: 'ACTIVE', students: S });
    const paidBands = [
      { upToStudents: 10, pricePaisa: 30_000 },
      { upToStudents: null, pricePaisa: 50_000 },
    ];
    const listBands = [
      { upToStudents: 10, pricePaisa: 45_000 },
      { upToStudents: null, pricePaisa: 60_000 },
    ];
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      /** The platform's package form: new bands, or off sale; the rest as it is. */
      const updatePackageIn = async (
        id: string,
        change: { bands?: typeof paidBands; onSale?: boolean },
      ) => {
        await asPlatform(tx);
        await tx.$queryRaw`
          SELECT platform_update_package(p.id, p.name_bn, p.name_en, to_jsonb(p.modules),
            coalesce(${change.bands ? JSON.stringify(change.bands) : null}::jsonb,
                     (SELECT jsonb_agg(jsonb_build_object('upToStudents', b.up_to_students,
                                                          'pricePaisa', b.price_paisa)
                                       ORDER BY b.up_to_students NULLS LAST)
                      FROM platform_package_bands b WHERE b.package_id = p.id)),
            coalesce(${change.onSale ?? null}::boolean, p.on_sale), p.updated_at, NULL)::text
          FROM platform_packages p WHERE p.id = ${id}::uuid`;
      };
      /** Who made each change in the history, oldest first. */
      const actorsIn = async (t: School) => {
        await asOwnerRole(tx, t.id);
        const rows = await tx.$queryRaw<{ actor: string }[]>`
          SELECT actor::text FROM tenant_billing_settings
          WHERE tenant_id = ${t.id}::uuid ORDER BY effective_at`;
        return rows.map((r) => r.actor);
      };
      await listIn(tx, { prices: { CORE: 1000 } });
      const a = await packageIn(tx, { modules: ['EXAMS'], bands: paidBands });
      const b = await packageIn(tx, { modules: ['EXAMS'], bands: paidBands });
      const c = await packageIn(tx, { modules: ['EXAMS'], bands: paidBands });
      for (const [t, p] of [
        [repriced, a],
        [switched, b],
        [untouched, c],
      ] as const) {
        await billedFromIn(tx, t, thisMonth, { CORE: 1000, FEES: 500 });
        await subscribeIn(tx, t, { packageId: p.id, modules: [] });
      }
      await runFor(tx, thisMonth); // this month paid on each package (৳300 for 2 students)
      // After the settlement: the list's bands raised and the institute's copy re-copied at them
      // by an admin (the platform's plan form); a module switched on by an admin elsewhere.
      await updatePackageIn(a.id, { bands: listBands });
      await asPlatform(tx);
      await tx.$executeRaw`SELECT platform_set_plan(${repriced.id}::uuid, 'Standard', 'PACKAGE',
        ${JSON.stringify({ ...zeroModulePrices(), CORE: 1000, FEES: 500 })}::jsonb, 0::int,
        10000::int, ${a.id}::uuid,
        (SELECT updated_at FROM platform_packages WHERE id = ${a.id}::uuid), 'MONTHLY', 0::int,
        10::int, NULL::date, ${thisMonth}::date, '127.0.0.1')`;
      await tx.$queryRaw`SELECT platform_set_module(${switched.id}::uuid, 'FEES', true, NULL)`;
      for (const t of [repriced, switched, untouched]) await subscribeIn(tx, t, { modules: [] });
      for (const id of [b.id, c.id]) await updatePackageIn(id, { onSale: false });
      return {
        a,
        c,
        back: {
          repriced: await attempt(tx, () =>
            subscribeIn(tx, repriced, { packageId: a.id, modules: [] }),
          ),
          switched: await attempt(tx, () =>
            subscribeIn(tx, switched, { packageId: b.id, modules: [] }),
          ),
          untouched: await attempt(tx, () =>
            subscribeIn(tx, untouched, { packageId: c.id, modules: [] }),
          ),
        },
        repriced: { state: await stateIn(tx, repriced.id), actors: await actorsIn(repriced) },
        switched: { state: await stateIn(tx, switched.id), actors: await actorsIn(switched) },
        untouched: { state: await stateIn(tx, untouched.id), actors: await actorsIn(untouched) },
      };
    });
    expect(seen.back.repriced).toBeNull();
    expect(seen.back.switched).toMatch(/BILLING_BAD_CHOICE/);
    expect(seen.back.untouched).toBeNull();
    // Re-priced by an admin: back at the list's bands, never the cheaper paid ones.
    expect(seen.repriced.state.plan).toMatchObject({ pricing: 'PACKAGE', package_id: seen.a.id });
    expect(seen.repriced.state.bands).toEqual(listBands);
    // A module switched by an admin: the paid package, off sale now, is not offered back.
    expect(seen.switched.state.plan).toMatchObject({ pricing: 'PER_STUDENT' });
    // No admin since the settlement: restored as paid, off sale or not.
    expect(seen.untouched.state.plan).toMatchObject({ pricing: 'PACKAGE', package_id: seen.c.id });
    expect(seen.untouched.state.bands).toEqual(paidBands);
    // Who made each change: the admin's plan (before the month), the owner's choices, the admin's.
    expect(seen.repriced.actors).toEqual(['ADMIN', 'OWNER', 'ADMIN', 'OWNER', 'OWNER']);
    expect(seen.switched.actors).toEqual(['ADMIN', 'OWNER', 'ADMIN', 'OWNER']);
    expect(seen.untouched.actors).toEqual(['ADMIN', 'OWNER', 'OWNER', 'OWNER']);
  }, 60_000);

  // The review of #215, round 3 (N-c): what this month paid for, and whether going back to it is
  // free (backFree), had two copies, one in GET /billing (Prisma) and one in the restore (SQL).
  // Now one invoker, billing_paid(), read under the caller's RLS: GET /billing runs it on the app
  // login, billing_apply_subscription on jantrik_platform. The two views and the restore agree.
  const PAID_BANDS = [
    { upToStudents: 10, pricePaisa: 30_000 },
    { upToStudents: null, pricePaisa: 50_000 },
  ];
  /**
   * A self-serve subscriber that paid this month on its own copy of `pkg` (bands PAID_BANDS), with
   * FEES priced at ৳5 and off, then left the package for building its own (CORE).
   */
  const paidThenLeftIn = async (tx: TenantTx, thisMonth: string, ts: School[], pkgs: string[]) => {
    for (const [i, t] of ts.entries()) {
      await billedFromIn(tx, t, thisMonth, { CORE: 1000, FEES: 500 });
      await subscribeIn(tx, t, { packageId: pkgs[i]!, modules: [] });
    }
    await runFor(tx, thisMonth); // this month paid on each package (৳300 for 2 students)
    for (const t of ts) await subscribeIn(tx, t, { modules: [] }); // left
  };

  it('this month’s paid setting has one source, billing_paid(): the institute’s view (GET /billing) and the restore’s agree, with and without a platform admin’s change since the settlement (the review of #215, round 3, N-c)', async () => {
    const untouched = await school({ status: 'ACTIVE', students: S });
    const changed = await school({ status: 'ACTIVE', students: S });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      await listIn(tx, { prices: { CORE: 1000 } });
      const a = await packageIn(tx, { modules: ['EXAMS'], bands: PAID_BANDS });
      const b = await packageIn(tx, { modules: ['EXAMS'], bands: PAID_BANDS });
      const before = await paidIn(tx, untouched.id); // nothing settled yet
      await paidThenLeftIn(tx, thisMonth, [untouched, changed], [a.id, b.id]);
      // A platform admin's change since the settlement: FEES switched on.
      await asPlatform(tx);
      await tx.$queryRaw`SELECT platform_set_module(${changed.id}::uuid, 'FEES', true, NULL)`;
      for (const p of [a, b]) await offSaleIn(tx, p.id);
      const paid = {
        untouched: await paidIn(tx, untouched.id),
        changed: await paidIn(tx, changed.id),
      };
      return {
        today,
        a,
        b,
        before,
        paid,
        back: {
          untouched: await attempt(tx, () =>
            subscribeIn(tx, untouched, { packageId: a.id, modules: [] }),
          ),
          changed: await attempt(tx, () =>
            subscribeIn(tx, changed, { packageId: b.id, modules: [] }),
          ),
        },
      };
    });
    expect(seen.before).toEqual({ own: null, restore: null });
    for (const [name, p] of [
      ['untouched', seen.a],
      ['changed', seen.b],
    ] as const) {
      const { own, restore } = seen.paid[name];
      expect(own, name).toEqual(restore);
      expect(own, name).toMatchObject({
        periodEnd: monthEnd(seen.today),
        setting: { pricing: 'PACKAGE', package: { id: p.id, modules: ['EXAMS'] } },
      });
    }
    expect(seen.paid.untouched.own!.backFree).toBe(true);
    expect(seen.paid.changed.own!.backFree).toBe(false);
    // The restore does what billing_paid() says: back as paid (off sale now) only while backFree.
    expect(seen.back.untouched).toBeNull();
    expect(seen.back.changed).toMatch(/BILLING_BAD_CHOICE/);
  }, 60_000);

  // The review of #215, round 3 (SF1): an admin's change that left the billed setting equal (a
  // price of a module that is off is in no setting) wrote no history row, so the promise and the
  // restore stayed, and switching the module back on was then charged at the admin's new price.
  // A platform admin's (or the system's) change is now recorded even when the setting is equal:
  // the owner's decision (30 Dec 2026) "no 'costs nothing extra' promise after an admin change
  // that month" holds for every admin change.
  it('a platform admin’s change that leaves the setting equal is recorded (ADMIN): a module off by the owner, its price raised meanwhile, makes no promise, as the database then charges it; the restore agrees (the review of #215, round 3, SF1)', async () => {
    // probe (r3probe/s1-offmodule.sql): ATTENDANCE paid this month at ৳5, switched off by the
    // owner, its price raised to ৳20 by an admin's plan form while off, switched back on.
    const probe = await school({ status: 'ACTIVE', modules: ['ATTENDANCE'], students: S });
    // left: paid on its own copy of a package, then left it (FEES at ৳5, off); FEES raised to ৳20
    // by an admin while off; then back to the package, off sale now.
    const left = await school({ status: 'ACTIVE', students: S });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      await listIn(tx, { prices: { CORE: 1000 } });
      const a = await packageIn(tx, { modules: ['EXAMS'], bands: PAID_BANDS });
      await billedFromIn(tx, probe, thisMonth, { CORE: 1000, ATTENDANCE: 500 });
      await paidThenLeftIn(tx, thisMonth, [left], [a.id]); // runs this month: probe's too
      await subscribeIn(tx, probe, { modules: [] }); // the owner switches ATTENDANCE off
      const rows = (await historyIn(tx, probe.id)).length;
      await planIn(tx, probe.id, {
        prices: { CORE: 1000, ATTENDANCE: 2000 },
        billingStartsOn: thisMonth,
      });
      await planIn(tx, left.id, { prices: { CORE: 1000, FEES: 2000 }, billingStartsOn: thisMonth });
      const history = await historyIn(tx, probe.id);
      const paid = { probe: await paidIn(tx, probe.id), left: await paidIn(tx, left.id) };
      await offSaleIn(tx, a.id);
      const back = await attempt(tx, () => subscribeIn(tx, left, { packageId: a.id, modules: [] }));
      // Back on (the owner): the database charges the raised price for the rest of the month.
      await subscribeIn(tx, probe, { modules: ['ATTENDANCE'] });
      return {
        today,
        rows,
        history,
        actors: { probe: await actorsOf(tx, probe.id), left: await actorsOf(tx, left.id) },
        paid,
        back,
        catchUp: await pendingCatchUpIn(tx, probe.id, today),
      };
    });
    // One row more for the admin's save, the setting as it was (ATTENDANCE off).
    expect(seen.history).toHaveLength(seen.rows + 1);
    expect(seen.history.at(-1)!.setting).toEqual(seen.history.at(-2)!.setting);
    expect(seen.actors.probe).toEqual(['ADMIN', 'OWNER', 'ADMIN', 'OWNER']);
    expect(seen.actors.left.at(-1)).toBe('ADMIN');
    // No promise, and no restore: both views of billing_paid() say so, and the restore agrees.
    for (const name of ['probe', 'left'] as const) {
      expect(seen.paid[name].own, name).toEqual(seen.paid[name].restore);
      expect(seen.paid[name].own, name).toMatchObject({ backFree: false });
    }
    expect(seen.back).toMatch(/BILLING_BAD_CHOICE/);
    // Why: back on, ATTENDANCE is charged at ৳20 against the ৳5 paid, for the rest of the month.
    const days = Number(monthEnd(seen.today).slice(8)) - Number(seen.today.slice(8)) + 1;
    expect(seen.catchUp).toEqual([
      [seen.today, monthEnd(seen.today), S * 1500, byDaysOf(S * 1500, days, daysOf(seen.today))],
    ]);
  }, 60_000);

  it('an equal row (an admin’s save that changes nothing billed) changes no catch-up (the review of #215, round 3, SF1)', async () => {
    const t = await school({ status: 'ACTIVE', students: S });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const m0 = addMonths(monthStart(today), -1);
      const prices = { CORE: 1000, FEES: 5000 };
      await listIn(tx, { prices: { CORE: 1000 } });
      await billedFromIn(tx, t, m0, prices);
      await runFor(tx, m0); // paid: CORE
      await chooseAt(tx, t, at(plus(m0, 9)), { modules: ['FEES'] }); // FEES the 10th to the 20th
      await chooseAt(tx, t, at(plus(m0, 19)), { modules: [] });
      const before = await pendingCatchUpIn(tx, t.id, m0);
      // The admin saves the plan unchanged three times: before, inside and after FEES's days.
      const recorded = [];
      for (const [k, on] of [
        [4, false],
        [14, true],
        [24, false],
      ] as const) {
        // Inside FEES's days the setting in force has FEES on: the save is made with it on.
        if (on) await subscribeIn(tx, t, { modules: ['FEES'] });
        recorded.push(
          await changeAt(tx, t.id, at(plus(m0, k), '13:00'), () =>
            planIn(tx, t.id, { prices, billingStartsOn: m0 }),
          ),
        );
        if (on) await subscribeIn(tx, t, { modules: [] });
      }
      return { m0, before, recorded, after: await pendingCatchUpIn(tx, t.id, m0) };
    });
    expect(seen.recorded).toEqual([1, 1, 1]);
    const n = daysOf(seen.m0);
    expect(seen.before).toEqual([
      [plus(seen.m0, 9), plus(seen.m0, 19), S * 5000, byDaysOf(S * 5000, 11, n)],
    ]);
    expect(seen.after).toEqual(seen.before);
  }, 60_000);

  // The review of #215, round 3 (SF2; the owner's decision of 30 Dec 2026: "the 'costs nothing
  // extra' promise shows only where it is true"). The page promises it for a paid module switched
  // off only while the choice keeps what billed it (billing-choice.ts, removalNotices): the paid
  // package kept, or still building one's own. Why: the database charges by days what a day's
  // setting adds to what the month paid for, so a paid module switched on again beside another
  // package adds its price to a different setting.
  it('a paid module switched on again costs nothing extra only beside what billed it: the paid package kept costs nothing; moved to a dearer package, its module and one billed beside it are charged by days (the review of #215, round 3, SF2)', async () => {
    // kept: paid on P with ATTENDANCE beside it; ATTENDANCE off, then on again, P kept.
    const kept = await school({ status: 'ACTIVE', students: S });
    // inPackage (r3probe/pkg-module.sql): paid on P (FEES in it); moved to the dearer Q (without
    // FEES); FEES on again beside Q.
    const inPackage = await school({ status: 'ACTIVE', students: S });
    // beside: paid on P with ATTENDANCE beside it; moved to Q, ATTENDANCE off; on again beside Q.
    const beside = await school({ status: 'ACTIVE', students: S });
    const ts = { kept, inPackage, beside };
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const thisMonth = monthStart(today);
      await listIn(tx, { prices: { CORE: 1000 } });
      const p = await packageIn(tx, { modules: ['FEES'], bands: PAID_BANDS });
      const q = await packageIn(tx, {
        modules: [],
        bands: [{ upToStudents: null, pricePaisa: 50_000 }],
      });
      const prices = { CORE: 1000, FEES: 500, ATTENDANCE: 500 };
      for (const [t, modules] of [
        [kept, ['ATTENDANCE']],
        [inPackage, []],
        [beside, ['ATTENDANCE']],
      ] as const) {
        await billedFromIn(tx, t, thisMonth, prices);
        await subscribeIn(tx, t, { packageId: p.id, modules: [...modules] });
      }
      await runFor(tx, thisMonth); // this month paid: P (৳300), and ATTENDANCE beside it
      const catchUps = async () => ({
        kept: await pendingCatchUpIn(tx, kept.id, today),
        inPackage: await pendingCatchUpIn(tx, inPackage.id, today),
        beside: await pendingCatchUpIn(tx, beside.id, today),
      });
      await subscribeIn(tx, kept, { packageId: p.id, modules: [] });
      await subscribeIn(tx, inPackage, { packageId: q.id, modules: [] });
      await subscribeIn(tx, beside, { packageId: q.id, modules: [] });
      const paid = {
        kept: await paidIn(tx, kept.id),
        inPackage: await paidIn(tx, inPackage.id),
        beside: await paidIn(tx, beside.id),
      };
      const off = await catchUps();
      await subscribeIn(tx, kept, { packageId: p.id, modules: ['ATTENDANCE'] });
      await subscribeIn(tx, inPackage, { packageId: q.id, modules: ['FEES'] });
      await subscribeIn(tx, beside, { packageId: q.id, modules: ['ATTENDANCE'] });
      return { today, paid, off, on: await catchUps() };
    });
    const days = Number(monthEnd(seen.today).slice(8)) - Number(seen.today.slice(8)) + 1;
    const line = (unit: number) => [
      [seen.today, monthEnd(seen.today), unit, byDaysOf(unit, days, daysOf(seen.today))],
    ];
    // What billing_paid() says (GET /billing and the restore alike): the month settled, no admin
    // change, so backFree; the page then decides by the choice's package.
    for (const name of Object.keys(ts) as (keyof typeof ts)[]) {
      expect(seen.paid[name].own, name).toEqual(seen.paid[name].restore);
      expect(seen.paid[name].own, name).toMatchObject({ backFree: true });
    }
    // The paid package kept: ATTENDANCE off and on again costs nothing (the promise is true).
    expect(seen.off.kept).toEqual([]);
    expect(seen.on.kept).toEqual([]);
    // Moved to Q (৳500 against the ৳300 paid): the move by days; FEES, paid inside P, on again
    // beside Q adds its own price by days (no promise: "No refund for this month." only).
    expect(seen.off.inPackage).toEqual(line(20_000));
    expect(seen.on.inPackage).toEqual(line(20_000 + S * 500));
    // ATTENDANCE, paid beside P, off with the move and on again beside Q: its price by days too.
    expect(seen.off.beside).toEqual(line(20_000 - S * 500));
    expect(seen.on.beside).toEqual(line(20_000));
  }, 60_000);

  // The review of #215, round 2 (S3): voided months are billed again by the admin's button alone
  // (SS-3.3), so the button must be able to bill a voided first part month: by its own days, from
  // the billing start, at the ledger row's fixed baseline, once. The daily sweep and the month's
  // run hold it.
  it('a TRIAL → ACTIVE subscriber’s voided first part month: held by the sweep and the month’s run, billed again by the button by its own days at its baseline, once (the review of #215, round 2, S3)', async () => {
    const t = await school({ students: S });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const previous = plus(monthStart(today), -1);
      const startsOn = plus(monthEnd(previous), -11); // 12 days of the previous month
      const month = monthStart(previous);
      await listIn(tx, { prices: { CORE: 1000, FEES: 5000 } });
      await selfServeIn(tx, t.id, plus(today, 3));
      const subscribed = await subscribeIn(tx, t, { modules: [] }); // TRIAL → ACTIVE, CORE
      // Its trial ended earlier than the test can wait for: billing from startsOn.
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`
        UPDATE tenant_subscriptions
        SET trial_ends_on = ${plus(startsOn, -1)}::date, billing_starts_on = ${startsOn}::date
        WHERE tenant_id = ${t.id}::uuid`;
      const first = await firstInvoicesIn(tx);
      const [issued] = await invoicesIn(tx, t.id);
      await asPlatform(tx);
      await tx.$executeRaw`SELECT platform_void_invoice(${issued!.id}::uuid, 'wrong start', NULL)`;
      // Dearer since (FEES on), and a student more: the reissue keeps the row's baseline.
      await subscribeIn(tx, t, { modules: ['FEES'] });
      await asOwnerRole(tx, t.id);
      await tx.$executeRaw`INSERT INTO students (id, tenant_id, student_code, name_en)
        VALUES (gen_random_uuid(), ${t.id}::uuid, 'S-new', 'Student S-new')`;
      const sweep = await firstInvoicesIn(tx);
      const monthRun = await runFor(tx, month);
      const button = async () => {
        await asPlatform(tx);
        const [row] = await tx.$queryRaw<{ v: Run }[]>`
          SELECT platform_generate_invoices(${month}::date, NULL, '127.0.0.1') AS v`;
        return row!.v;
      };
      const byButton = await button();
      const again = await button();
      await asOwnerRole(tx, t.id);
      const ledger = await tx.$queryRaw<
        { start: string; students: number; modules: unknown; live: boolean }[]
      >`
        SELECT b.period_start::text AS start, b.active_students AS students,
               b.setting -> 'modules' AS modules, i.status <> 'VOID' AS live
        FROM tenant_billing_periods b JOIN platform_invoices i ON i.id = b.invoice_id
        WHERE b.tenant_id = ${t.id}::uuid`;
      const [audit] = await tx.$queryRaw<{ details: Record<string, unknown> }[]>`
        SELECT a.details FROM platform_audit_logs a
        JOIN platform_invoices i ON i.id::text = a.entity_id
        WHERE a.target_tenant_id = ${t.id}::uuid AND a.action = 'INVOICE_ISSUE'
          AND a.actor = 'ADMIN' AND i.status <> 'VOID'`;
      return {
        previous,
        startsOn,
        subscribed,
        first,
        sweep,
        monthRun,
        byButton,
        again,
        ledger,
        audit: audit?.details,
        invoices: await invoicesIn(tx, t.id),
      };
    });
    const n = daysOf(seen.previous);
    const amount = byDaysOf(S * 1000, 12, n);
    expect(seen.subscribed.status).toBe('ACTIVE');
    expect(seen.first.created).toBe(1);
    expect(seen.sweep.skipped['voided']).toBeGreaterThanOrEqual(1);
    expect(seen.monthRun.skipped['voided']).toBeGreaterThanOrEqual(1);
    expect(seen.byButton.created).toBeGreaterThanOrEqual(1);
    expect(seen.again.skipped['exists']).toBeGreaterThanOrEqual(1);
    // The voided invoice and its reissue: the same days, the same amount (CORE for 2, 12 days).
    // By status: both were written in the test's one transaction (the same created_at).
    expect(
      seen.invoices
        .map((i) => [
          i.status,
          i.period_start,
          i.period_end,
          i.total_paisa,
          i.lines.map((l) => [l.kind, l.module_key, l.active_students, l.amount_paisa]),
        ])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ).toEqual(
      ['ISSUED', 'VOID'].map((status) => [
        status,
        seen.startsOn,
        monthEnd(seen.previous),
        amount,
        [['MODULE', 'CORE', S, amount]],
      ]),
    );
    expect(seen.ledger).toEqual([
      { start: seen.startsOn, students: S, modules: { CORE: 1000 }, live: true },
    ]);
    expect(seen.audit).toMatchObject({
      periodStart: seen.startsOn,
      periodEnd: monthEnd(seen.previous),
      days: 12,
      totalPaisa: amount,
    });
  }, 60_000);

  // The review of #215, round 3 (N-a): the button billed a voided first part month again only
  // when the month's run asked for one month and the billing start was still the row's start. A
  // yearly plan's run asks for a year (from the 1st), and a billing start an admin moved within
  // that month no longer matched the row: both were `notStarted`, never billed again. Now the
  // ledger's row of that month is billed again as a month, by its own days, at its baseline.
  it('a voided first part month of a yearly plan, or of one whose billing start an admin moved within that month: held by the month’s run, billed again by the button by the row’s days, as a month, once (the review of #215, round 3, N-a)', async () => {
    const yearly = await school({ status: 'ACTIVE', students: S });
    const moved = await school({ status: 'ACTIVE', students: S });
    const seen = await rolledBack(async (tx) => {
      const today = await todayOf(tx);
      const previous = plus(monthStart(today), -1);
      const month = monthStart(previous);
      const startsOn = plus(month, 15); // the 16th
      for (const [t, cycle] of [
        [yearly, 'YEARLY'],
        [moved, 'MONTHLY'],
      ] as const) {
        await selfServeIn(tx, t.id);
        await planIn(tx, t.id, {
          prices: { CORE: 1000 },
          cycle,
          discount: 10,
          billingStartsOn: startsOn,
        });
      }
      const first = await firstInvoicesIn(tx);
      for (const t of [yearly, moved]) {
        const [issued] = await invoicesIn(tx, t.id);
        await asPlatform(tx);
        await tx.$executeRaw`SELECT platform_void_invoice(${issued!.id}::uuid, 'wrong start', NULL)`;
      }
      // An admin moves moved's billing start within that month, to the 20th.
      await planIn(tx, moved.id, { prices: { CORE: 1000 }, billingStartsOn: plus(month, 19) });
      const monthRun = await runFor(tx, month);
      // The button last (it locks every institute with a plan, till the rollback: SF4).
      const button = async () => {
        await asPlatform(tx);
        const [row] = await tx.$queryRaw<{ v: Run }[]>`
          SELECT platform_generate_invoices(${month}::date, NULL, '127.0.0.1') AS v`;
        return row!.v;
      };
      const byButton = await button();
      const again = await button();
      return {
        previous,
        startsOn,
        first,
        monthRun,
        byButton,
        again,
        yearly: await invoicesIn(tx, yearly.id),
        moved: await invoicesIn(tx, moved.id),
      };
    });
    const n = daysOf(seen.previous);
    const amount = byDaysOf(S * 1000, n - 15, n);
    expect(seen.first.created).toBeGreaterThanOrEqual(2);
    expect(seen.monthRun.skipped['voided']).toBeGreaterThanOrEqual(2);
    expect(seen.byButton.created).toBeGreaterThanOrEqual(2);
    expect(seen.again.skipped['exists']).toBeGreaterThanOrEqual(2);
    // The voided invoice and its reissue: the row's days (from the 16th), a month, no discount.
    for (const name of ['yearly', 'moved'] as const) {
      expect(
        seen[name]
          .map((i) => [
            i.status,
            i.cycle,
            i.period_start,
            i.period_end,
            i.total_paisa,
            i.lines.map((l) => [l.kind, l.module_key, l.active_students, l.months, l.amount_paisa]),
          ])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
        name,
      ).toEqual(
        ['ISSUED', 'VOID'].map((status) => [
          status,
          'MONTHLY',
          seen.startsOn,
          monthEnd(seen.previous),
          amount,
          [['MODULE', 'CORE', S, 1, amount]],
        ]),
      );
    }
  }, 60_000);
});
