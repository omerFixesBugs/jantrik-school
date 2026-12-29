import { Body, Controller, Get, Injectable, Module, Put } from '@nestjs/common';
import {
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
        active: number;
      }[]
    >`
      SELECT t.status::text AS status, t.origin::text AS origin,
             to_char((now() AT TIME ZONE t.timezone)::date, 'YYYY-MM-DD') AS today,
             public.billing_version() AS version,
             (SELECT x.kind FROM public.auth_my_institute_exit() x LIMIT 1) AS exit_kind,
             (SELECT count(*)::int FROM public.students st
              WHERE st.status = 'ACTIVE' AND st.deleted_at IS NULL) AS active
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
    // What this month was billed at (SS-5a.14): the billing ledger's period over today, billed
    // (its invoice live, or at ৳0), its paid setting as the run wrote it (none: a trial, billing
    // not started, a yearly plan's year, or this month not billed yet).
    const thisMonth = selfServe
      ? await tx.tenantBillingPeriod.findFirst({
          where: {
            periodStart: { lte: dateToDb(head.today) },
            periodEnd: { gte: dateToDb(head.today) },
            OR: [{ invoiceId: null }, { invoice: { is: { status: { not: 'VOID' } } } }],
          },
          select: { setting: true, createdAt: true },
        })
      : null;
    // Whether switching back to what it paid for is free (the review of #215, round 2, S1): only
    // while every change to the priced setting since the month was settled is the owner's own, as
    // billing_apply_subscription decides its restore (from a millisecond before the ledger row:
    // its created_at is rounded to the millisecond). After a platform admin's change the page
    // offers no paid copy and promises nothing.
    const backFree =
      thisMonth !== null &&
      (await tx.tenantBillingSetting.count({
        where: {
          effectiveAt: { gte: new Date(thisMonth.createdAt.getTime() - 1) },
          actor: { not: 'OWNER' },
        },
      })) === 0;
    return {
      selfServe,
      state,
      status: head.status,
      today: head.today,
      trialEndsOn: sub?.trialEndsOn ? dateFromDb(sub.trialEndsOn) : null,
      billingStartsOn,
      activeStudents: head.active,
      modulesOn: LOCKABLE_MODULES.filter((m): m is LockableModule => on.has(m)),
      plan,
      pricesFrom: state === 'active' && plan ? 'own' : 'list',
      offer,
      version: head.version,
      nextInvoiceOn: nextInvoiceOn({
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
      }),
      paid: billingPaid(thisMonth?.setting ?? null, backFree),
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
