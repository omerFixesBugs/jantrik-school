import { Body, Controller, Get, Injectable, Module, Put } from '@nestjs/common';
import {
  addDays,
  billingPaid,
  billingSubscriptionSchema,
  dateFromDb,
  dateToDb,
  isLockableModule,
  LOCKABLE_MODULES,
  PRICED_MODULES,
  type BillingInvoice,
  type BillingOffer,
  type BillingPlan,
  type BillingState,
  type BillingSubscribeResult,
  type BillingSubscriptionInput,
  type BillingView,
  type InstituteStatus,
  type IsoDate,
  type LockableModule,
  type ModulePrices,
} from '@jantrik/shared';
import { apiError } from '../common/api-error.js';
import { AllowedWhenTrialLapsed, RequireModule, Roles } from '../common/decorators.js';
import { raised } from '../common/prisma-error.filter.js';
import { RequestContext } from '../common/request-context.js';
import { zodDto } from '../common/zod.js';
import { PlatformModule } from '../platform/platform.module.js';
import { PlatformSystemService } from '../platform/platform-system.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';

class BillingSubscriptionDto extends zodDto(billingSubscriptionSchema) {}

/** The invoices /billing lists, newest first. */
const INVOICES_SHOWN = 12;

/** The 1st of the month after `day`'s. */
const firstOfNextMonth = (day: IsoDate): IsoDate => {
  const [y, m] = day.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
};

/**
 * Where the institute stands (SS-5a.3), as billing_apply_subscription decides it: the database
 * re-checks it on every choice; this only says what the page offers.
 */
export function billingState(input: {
  selfServe: boolean;
  status: InstituteStatus;
  exitKind: string | null;
  /** A live invoice ends on or after the billing start (a lapsed trial's first). */
  firstInvoiced: boolean;
  plan: { named: boolean; pricing: string; cycle: string } | null;
}): BillingState {
  const { status, exitKind } = input;
  if (!input.selfServe) return 'closed';
  if (exitKind === 'TRIAL_LAPSED') {
    if (status !== 'TRIAL' && status !== 'ARCHIVED') return 'closed';
    return input.firstInvoiced ? 'waiting' : 'lapsed';
  }
  if (exitKind !== null) return 'closed';
  if (status === 'TRIAL') return 'trial';
  if (status !== 'ACTIVE') return 'closed';
  const plan = input.plan;
  if (plan?.named && (plan.pricing === 'FLAT' || plan.cycle === 'YEARLY')) return 'custom';
  return 'active';
}

/**
 * The owner's plan (self-serve step 5a, docs/plans/self-serve-saas.md → Part 4 as built, SS-5a.11).
 * Read here under RLS (the app's SELECT on its own plan, prices, modules and invoices) and the
 * offer on the platform login (PlatformSystemService: the app cannot read the list). The choice is
 * the database's: `billing_subscribe` checks the person, the state and both versions, and writes
 * the plan, the modules and the status with their audits; the API only maps its refusals. No price
 * is written here, and no payment (5b).
 */
@Injectable()
export class BillingService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly access: TenantAccessService,
    private readonly system: PlatformSystemService,
  ) {}

  async view(): Promise<BillingView> {
    const tx = this.db.tx;
    // The institute's own day from the database's clock (as the invoices take it), not Node's.
    const [head] = await tx.$queryRaw<
      {
        status: InstituteStatus;
        origin: string;
        today: IsoDate;
        version: string;
        exit_kind: string | null;
        paid: { setting: unknown; backFree: boolean } | null;
      }[]
    >`
      SELECT t.status::text AS status, t.origin::text AS origin,
             to_char((now() AT TIME ZONE t.timezone)::date, 'YYYY-MM-DD') AS today,
             public.billing_version() AS version,
             (SELECT x.kind FROM public.auth_my_institute_exit() x LIMIT 1) AS exit_kind,
             public.billing_paid() AS paid
      FROM public.tenants t`;
    if (!head) throw apiError(403, 'NO_TENANT', 'Select an institute first');
    const [sub, modules, prices, bands, invoices] = await Promise.all([
      tx.tenantSubscription.findFirst({
        select: {
          planName: true,
          pricing: true,
          cycle: true,
          minimumPaisa: true,
          trialEndsOn: true,
          billingStartsOn: true,
          packageId: true,
          packageNameBn: true,
          packageNameEn: true,
          packageModules: true,
        },
      }),
      tx.tenantModule.findMany({ where: { enabled: true }, select: { moduleKey: true } }),
      tx.tenantModulePrice.findMany({ select: { moduleKey: true, unitPaisa: true } }),
      tx.tenantPackageBand.findMany({
        select: { upToStudents: true, pricePaisa: true },
        orderBy: { upToStudents: { sort: 'asc', nulls: 'last' } },
      }),
      tx.platformInvoice.findMany({
        orderBy: [{ periodStart: 'desc' }, { createdAt: 'desc' }],
        take: INVOICES_SHOWN,
        select: {
          id: true,
          periodStart: true,
          periodEnd: true,
          issuedOn: true,
          dueOn: true,
          status: true,
          totalPaisa: true,
          paidPaisa: true,
        },
      }),
    ]);
    const selfServe = head.origin === 'SELF_SERVE';
    const billingStartsOn = sub?.billingStartsOn ? dateFromDb(sub.billingStartsOn) : null;
    // A lapsed trial's first invoice, as the database looks for it (every invoice, not the 12).
    const firstInvoiced =
      head.exit_kind === 'TRIAL_LAPSED' && billingStartsOn !== null
        ? (await tx.platformInvoice.count({
            where: { status: { not: 'VOID' }, periodEnd: { gte: dateToDb(billingStartsOn) } },
          })) > 0
        : false;
    const state = billingState({
      selfServe,
      status: head.status,
      exitKind: head.exit_kind,
      firstInvoiced,
      plan: sub && { named: sub.planName !== null, pricing: sub.pricing, cycle: sub.cycle },
    });
    const offer: BillingOffer | null =
      state === 'trial' || state === 'lapsed' || state === 'active'
        ? await this.system.billingOffer()
        : null;
    const own = Object.fromEntries(prices.map((p) => [p.moduleKey, p.unitPaisa]));
    const plan: BillingPlan | null =
      sub?.planName == null
        ? null
        : {
            name: sub.planName,
            pricing: sub.pricing,
            cycle: sub.cycle,
            package:
              sub.pricing === 'PACKAGE' &&
              sub.packageId !== null &&
              sub.packageNameBn !== null &&
              sub.packageNameEn !== null
                ? {
                    id: sub.packageId,
                    nameBn: sub.packageNameBn,
                    nameEn: sub.packageNameEn,
                    modules: sub.packageModules.filter(isLockableModule),
                    bands,
                    onSale: offer?.packages.some((p) => p.id === sub.packageId) ?? false,
                  }
                : null,
            modulePrices: Object.fromEntries(
              PRICED_MODULES.map((m) => [m, own[m] ?? 0]),
            ) as ModulePrices,
            minimumPaisa: sub.minimumPaisa,
          };
    const on = new Set<string>(modules.map((m) => m.moduleKey));
    // What this month was billed at (SS-5a.14), and whether switching back to it is free: the
    // database's billing_paid(), the one source the restore reads too (the review of #215, round
    // 3, N-c). None for a platform-made institute (no ledger), a trial, billing not started, a
    // yearly plan's year, or this month not billed yet. After a platform admin's change since the
    // month was settled the page offers no paid copy and promises nothing (round 2, S1).
    const paid = selfServe && head.paid ? billingPaid(head.paid.setting, head.paid.backFree) : null;
    const trialEndsOn = sub?.trialEndsOn ? dateFromDb(sub.trialEndsOn) : null;
    const next = nextInvoiceOn({
      state,
      billingStartsOn,
      today: head.today,
      // Only asked on the billing start's own day: is its first invoice (live or VOID) there?
      firstInvoiced:
        state === 'active' &&
        billingStartsOn === head.today &&
        (await tx.platformInvoice.count({
          where: { periodEnd: { gte: dateToDb(billingStartsOn) } },
        })) > 0,
    });
    // The students the page shows and estimates with (self-serve step 5a-2, SS-5a2.7): those the
    // next invoice will bill, as the database counts them (billing_advance_students: the average
    // daily count over the month before its first day, or the students active now if more; the
    // days not recorded yet carry the last one's). A platform-made institute's: active now. Read
    // under RLS: the app sees its own institute's days and students only.
    const tenantId = this.context.requireTenantId();
    const from = estimateStartsOn({ state, trialEndsOn, today: head.today, nextInvoiceOn: next });
    const [count] = await tx.$queryRaw<{ n: number }[]>`
      SELECT CASE WHEN ${selfServe}::boolean
                  THEN (public.billing_advance_students(${tenantId}::uuid, ${from}::date)).students
                  ELSE public.billing_active_students(${tenantId}::uuid) END AS n`;
    return {
      selfServe,
      state,
      status: head.status,
      today: head.today,
      trialEndsOn,
      billingStartsOn,
      activeStudents: count!.n,
      modulesOn: LOCKABLE_MODULES.filter((m): m is LockableModule => on.has(m)),
      plan,
      pricesFrom: state === 'active' && plan ? 'own' : 'list',
      offer,
      version: head.version,
      nextInvoiceOn: next,
      paid,
      invoices: invoices.map((i): BillingInvoice => ({
        id: i.id,
        periodStart: dateFromDb(i.periodStart),
        periodEnd: dateFromDb(i.periodEnd),
        issuedOn: dateFromDb(i.issuedOn),
        dueOn: dateFromDb(i.dueOn),
        status: i.status,
        totalPaisa: i.totalPaisa,
        paidPaisa: i.paidPaisa,
      })),
    };
  }

  /**
   * The owner's choice (SS-5a.1 to SS-5a.4). Refusals: 403 BILLING_NOT_OWNER, 409
   * BILLING_CHANGED (either version moved: the page reloads), 409 BILLING_CLOSED, 400
   * BILLING_BAD_CHOICE. A first invoice due at once is issued by the database in the same
   * transaction (billing_apply_subscription), so the answer and the page after it show it. After
   * the commit the modules cache drops when a module was switched.
   */
  async subscribe(input: BillingSubscriptionInput): Promise<BillingSubscribeResult> {
    const tenantId = this.context.requireTenantId();
    let result: BillingSubscribeResult;
    try {
      const [row] = await this.db.tx.$queryRaw<{ v: BillingSubscribeResult }[]>`
        SELECT public.billing_subscribe(${input.packageId}::text, ${input.modules}::text[],
                                        ${input.version}::text, ${input.offerVersion}::text) AS v`;
      result = row!.v;
    } catch (error) {
      throw refusal(error) ?? error;
    }
    if (result.modulesChanged) await this.access.invalidateModulesAfterCommit(tenantId);
    return result;
  }
}

/** billing_subscribe's refusals as the API answers them; anything else stays a 500. */
function refusal(error: unknown) {
  if (raised(error, 'BILLING_NOT_OWNER')) {
    return apiError(403, 'BILLING_NOT_OWNER', 'Only the owner chooses the plan');
  }
  if (raised(error, 'BILLING_CHANGED') || raised(error, 'PLATFORM_STALE')) {
    return apiError(409, 'BILLING_CHANGED', 'The plan or the prices changed: reload the page');
  }
  if (raised(error, 'BILLING_CLOSED')) {
    return apiError(409, 'BILLING_CLOSED', 'The plan cannot be chosen here now');
  }
  if (raised(error, 'BILLING_BAD_CHOICE')) {
    return apiError(400, 'BILLING_BAD_CHOICE', 'This choice is not on offer');
  }
  return null;
}

/**
 * When the next invoice is issued: a subscriber's first on its billing start (the day's sweep, or
 * the monthly run when it starts on the 1st; with the choice itself when it starts that day), so
 * on that day, until it is issued (or voided), the next invoice is today's, not the next 1st.
 * Then the 1st of each month. None while nothing is chosen, while a lapsed trial's first invoice
 * waits for its payment, or on a custom plan.
 */
export function nextInvoiceOn(input: {
  state: BillingState;
  billingStartsOn: IsoDate | null;
  today: IsoDate;
  /** An invoice, live or VOID, ends on or after the billing start. */
  firstInvoiced: boolean;
}): IsoDate | null {
  const { state, billingStartsOn, today } = input;
  if (state !== 'active' || billingStartsOn === null) return null;
  if (billingStartsOn > today) return billingStartsOn;
  if (billingStartsOn === today && !input.firstInvoiced) return today;
  return firstOfNextMonth(today);
}

/**
 * The first day of the invoice /billing estimates (self-serve step 5a-2, SS-5a2.7), whose window
 * (the month before it) the count is averaged over, as the database will set it: a trial's billing
 * starts the day after it ends, or today once it has ended (billing_apply_subscription); a lapsed
 * trial's today; a subscriber's next invoice. Anything else, the next 1st.
 */
export function estimateStartsOn(input: {
  state: BillingState;
  trialEndsOn: IsoDate | null;
  today: IsoDate;
  nextInvoiceOn: IsoDate | null;
}): IsoDate {
  const { state, trialEndsOn, today } = input;
  if (state === 'trial') {
    return trialEndsOn !== null && trialEndsOn >= today ? addDays(trialEndsOn, 1) : today;
  }
  if (state === 'lapsed') return today;
  if (state === 'active' && input.nextInvoiceOn !== null) return input.nextInvoiceOn;
  return firstOfNextMonth(today);
}

/** OWNER only (SS-5a.11); the page is for a self-serve institute's owners (the view says so). */
@Controller('billing')
@RequireModule('CORE')
@Roles('OWNER')
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Get()
  view(): Promise<BillingView> {
    return this.billing.view();
  }

  /** The one write a lapsed trial's read-only owner may make (SS-5a.11). */
  @Put('subscription')
  @AllowedWhenTrialLapsed()
  subscribe(@Body() dto: BillingSubscriptionDto): Promise<BillingSubscribeResult> {
    return this.billing.subscribe(dto);
  }
}

@Module({
  imports: [PlatformModule],
  controllers: [BillingController],
  providers: [BillingService],
})
export class BillingModule {}
