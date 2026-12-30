import {
  Body,
  Controller,
  Get,
  HttpException,
  Injectable,
  Module,
  Post,
  Put,
} from '@nestjs/common';
import { Prisma } from '@jantrik/db';
import {
  addDays,
  billingClaimSchema,
  billingPaid,
  billingSubscriptionSchema,
  dateFromDb,
  dateToDb,
  invoiceReference,
  isLockableModule,
  LOCKABLE_MODULES,
  PRICED_MODULES,
  type BillingClaim,
  type BillingClaimInput,
  type BillingInvoice,
  type BillingTopUp,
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
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { AllowedWhenBillingLocked, RequireModule, Roles } from '../common/decorators.js';
import { raised } from '../common/prisma-error.filter.js';
import { RequestContext } from '../common/request-context.js';
import { zodDto } from '../common/zod.js';
import { PlatformModule } from '../platform/platform.module.js';
import { PlatformSystemService } from '../platform/platform-system.js';
import { RateLimiter } from '../redis/rate-limiter.service.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';

class BillingSubscriptionDto extends zodDto(billingSubscriptionSchema) {}
class BillingClaimDto extends zodDto(billingClaimSchema) {}

/** The invoices /billing lists, newest first. */
const INVOICES_SHOWN = 12;
/**
 * An institute's bKash claims in 24 hours (self-serve step 5b, SS-5b.5; default, owner to
 * confirm): every claim that passes the API's checks counts, refused by the database or not.
 */
const CLAIMS_A_DAY = 10;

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
  // Self-serve step 5c (SS-5c.11): an invoice not paid in time, before read-only starts and after.
  if (exitKind === 'UNPAID')
    return status === 'ACTIVE' || status === 'ARCHIVED' ? 'unpaid' : 'closed';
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
    private readonly limiter: RateLimiter,
    private readonly audit: AuditService,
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
        exit_access: IsoDate | null;
        paid: { setting: unknown; backFree: boolean } | null;
        bkash: string | null;
      }[]
    >`
      SELECT t.status::text AS status, t.origin::text AS origin,
             to_char((now() AT TIME ZONE t.timezone)::date, 'YYYY-MM-DD') AS today,
             public.billing_version() AS version,
             x.kind AS exit_kind, to_char(x.access_ends_on, 'YYYY-MM-DD') AS exit_access,
             public.billing_paid() AS paid,
             (SELECT s.bkash_number FROM public.platform_settings s) AS bkash
      FROM public.tenants t
      LEFT JOIN LATERAL (SELECT e.kind, e.access_ends_on
                         FROM public.auth_my_institute_exit() e LIMIT 1) x ON true`;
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
    // The claims of the invoices shown, newest first (self-serve step 5b, SS-5b.15); a
    // platform-made institute makes none.
    const claims = selfServe
      ? await tx.platformPaymentClaim.findMany({
          where: { invoiceId: { in: invoices.map((i) => i.id) } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: {
            id: true,
            invoiceId: true,
            trxId: true,
            senderNumber: true,
            amountPaisa: true,
            status: true,
            rejectReason: true,
            createdAt: true,
            decidedAt: true,
          },
        })
      : [];
    // The yearly months topped up on the invoices shown (self-serve step 5a-3, SS-5a3.1), oldest
    // month first; their lines are the institute's own, read under RLS.
    const topUps = await tx.platformInvoiceLine.findMany({
      where: { invoiceId: { in: invoices.map((i) => i.id) }, kind: 'YEAR_TOP_UP' },
      orderBy: [{ catchUpFrom: 'asc' }, { sortOrder: 'asc' }],
      select: {
        invoiceId: true,
        catchUpFrom: true,
        activeStudents: true,
        yearStudents: true,
        amountPaisa: true,
      },
    });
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
    // The institute's read-only day (self-serve step 5c, SS-5c.1, SS-5c.2), as the daily run counts
    // it, only where the run would lapse the institute: a self-serve ACTIVE one with no open exit
    // (the `active` and `custom` states). Each open invoice's grace is the database's
    // (billing_invoice_grace, under RLS: its effective due day, from the day a back-dated invoice
    // was written, and its lapse day; the review of #220, round 1, S2): the day is the one after
    // the earliest lapse day of all its open invoices (N1), shown under each one past its own due
    // day; later by a claim only if every invoice lapsing that day waits on one.
    const grace =
      state === 'active' || state === 'custom'
        ? await tx.$queryRaw<
            { id: string; past_due: boolean; read_only_from: IsoDate; delayed: boolean }[]
          >`
            SELECT i.id::text AS id, (now() AT TIME ZONE t.timezone)::date > g.due_on AS past_due,
                   to_char(g.lapse_on + 1, 'YYYY-MM-DD') AS read_only_from, g.delayed
            FROM public.platform_invoices i
            JOIN public.tenants t ON t.id = i.tenant_id
            CROSS JOIN LATERAL public.billing_invoice_grace(i.id) g
            WHERE i.status = 'ISSUED'`
        : [];
    const readOnlyOn = grace.reduce<IsoDate | null>(
      (first, g) => (first === null || g.read_only_from < first ? g.read_only_from : first),
      null,
    );
    const readOnlyDelayed = grace
      .filter((g) => g.read_only_from === readOnlyOn)
      .every((g) => g.delayed);
    const pastDue = new Set(grace.filter((g) => g.past_due).map((g) => g.id));
    // The due day each invoice shown counts its grace from (the review of #220, round 2, N-b;
    // default, owner to confirm): a back-dated invoice's, the day it was written + its days to
    // pay, as the SMS and the billing notice give it. Under RLS: the institute's own invoices. A
    // platform-made institute's are printed (5c is for self-serve institutes only, SS-15).
    const dueDays = new Map(
      !selfServe || invoices.length === 0
        ? []
        : (
            await tx.$queryRaw<{ id: string; due_on: IsoDate }[]>`
              SELECT i.id::text AS id, to_char(g.due_on, 'YYYY-MM-DD') AS due_on
              FROM public.platform_invoices i
              CROSS JOIN LATERAL public.billing_invoice_grace(i.id) g
              WHERE i.id = ANY (${invoices.map((i) => i.id)}::uuid[])`
          ).map((d) => [d.id, d.due_on]),
    );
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
      invoices: invoices.map((i): BillingInvoice => {
        return {
          id: i.id,
          periodStart: dateFromDb(i.periodStart),
          periodEnd: dateFromDb(i.periodEnd),
          issuedOn: dateFromDb(i.issuedOn),
          dueOn: dueDays.get(i.id) ?? dateFromDb(i.dueOn),
          status: i.status,
          totalPaisa: i.totalPaisa,
          paidPaisa: i.paidPaisa,
          reference: invoiceReference(i.id),
          topUps: topUps
            .filter((l) => l.invoiceId === i.id)
            .map((l): BillingTopUp => ({
              month: dateFromDb(l.catchUpFrom!),
              students: l.activeStudents ?? 0,
              yearStudents: l.yearStudents ?? 0,
              amountPaisa: l.amountPaisa,
            })),
          readOnlyFrom: pastDue.has(i.id) ? readOnlyOn : null,
          readOnlyDelayed: pastDue.has(i.id) && readOnlyDelayed,
        };
      }),
      // Jantrik's bKash number (SS-5b.1): a self-serve owner's to pay to; null closes claims.
      bkashNumber: selfServe ? head.bkash : null,
      claims: claims.map((c): BillingClaim => ({
        ...c,
        createdAt: c.createdAt.toISOString(),
        decidedAt: c.decidedAt?.toISOString() ?? null,
      })),
      // SS-5c.11: the day read-only starts (or started) for an invoice not paid in time.
      readOnlyFrom: state === 'unpaid' ? head.exit_access : null,
    };
  }

  /**
   * The owner's claim of a bKash payment (self-serve step 5b, SS-5b.2 to SS-5b.6), for an open
   * invoice of their own self-serve institute while Jantrik's number is set; a lapsed trial's
   * read-only owner too, and one read-only for an unpaid invoice (the controller's exemption,
   * SS-5c.8). The API checks first, in plain answers: 409
   * CLAIM_CLOSED (platform-made), 409 CLAIM_NOT_OPEN (no number), 404 (not this institute's
   * invoice: row-level security hides it), 409 CLAIM_INVOICE_CLOSED, 422 CLAIM_BAD_AMOUNT. Then
   * the day's limit (429), then the insert: the database checks it all again (its guard, under the
   * app's row-level security) and holds a TrxID once and one waiting claim per invoice (409
   * CLAIM_TRX_TAKEN, CLAIM_WAITING). Audited in the institute's log; a platform admin decides it.
   */
  async claim(input: BillingClaimInput): Promise<BillingClaim> {
    const tenantId = this.context.requireTenantId();
    const userId = this.context.requirePrincipal().userId;
    const tx = this.db.tx;
    const [row] = await tx.$queryRaw<
      { origin: string; bkash: string | null; invoice: string | null; due: number | null }[]
    >`
      SELECT t.origin::text AS origin,
             (SELECT s.bkash_number FROM public.platform_settings s) AS bkash,
             i.status::text AS invoice, i.total_paisa - i.paid_paisa AS due
      FROM public.tenants t
      LEFT JOIN public.platform_invoices i
        ON i.tenant_id = t.id AND i.id = ${input.invoiceId}::uuid`;
    if (!row) throw apiError(403, 'NO_TENANT', 'Select an institute first');
    if (row.origin !== 'SELF_SERVE') throw CLAIM_REFUSALS.CLAIM_CLOSED();
    if (row.bkash === null) throw CLAIM_REFUSALS.CLAIM_NOT_OPEN();
    if (row.invoice === null) throw CLAIM_REFUSALS.CLAIM_NOT_FOUND();
    if (row.invoice !== 'ISSUED') throw CLAIM_REFUSALS.CLAIM_INVOICE_CLOSED();
    if (input.amountPaisa > (row.due ?? 0)) throw CLAIM_REFUSALS.CLAIM_BAD_AMOUNT();
    await this.limiter.consumeIfAllowed({
      key: `billing-claim:${tenantId}`,
      limit: CLAIMS_A_DAY,
      windowSec: 86_400,
    });
    let claim: ClaimRow;
    try {
      const [inserted] = await tx.$queryRaw<ClaimRow[]>`
        INSERT INTO public.platform_payment_claims
          (id, tenant_id, invoice_id, trx_id, sender_number, amount_paisa, created_by)
        VALUES (gen_random_uuid(), ${tenantId}::uuid, ${input.invoiceId}::uuid, ${input.trxId},
                ${input.senderNumber}, ${input.amountPaisa}::int, ${userId}::uuid)
        RETURNING id::text, invoice_id::text, trx_id, sender_number, amount_paisa,
                  status::text, reject_reason, created_at, decided_at`;
      claim = inserted!;
    } catch (error) {
      throw claimRefusal(error) ?? error;
    }
    await this.audit.record({
      entity: 'platform_payment_claim',
      entityId: claim.id,
      action: 'CREATE',
      newValues: {
        invoiceId: claim.invoice_id,
        trxId: claim.trx_id,
        amountPaisa: claim.amount_paisa,
        status: claim.status,
      },
    });
    return {
      id: claim.id,
      invoiceId: claim.invoice_id,
      trxId: claim.trx_id,
      senderNumber: claim.sender_number,
      amountPaisa: claim.amount_paisa,
      status: claim.status,
      rejectReason: claim.reject_reason,
      createdAt: claim.created_at.toISOString(),
      decidedAt: claim.decided_at?.toISOString() ?? null,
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

interface ClaimRow {
  id: string;
  invoice_id: string;
  trx_id: string;
  sender_number: string;
  amount_paisa: number;
  status: BillingClaim['status'];
  reject_reason: string | null;
  created_at: Date;
  decided_at: Date | null;
}

/**
 * A claim's refusals in plain words (SS-5b.3 to SS-5b.6), the API's own checks and the database
 * guard's (`payment_claim_guard`, the same names) alike.
 */
const CLAIM_REFUSALS = {
  CLAIM_NOT_OWNER: () => apiError(403, 'CLAIM_NOT_OWNER', 'Only an owner claims a payment'),
  CLAIM_NOT_OPEN: () =>
    apiError(409, 'CLAIM_NOT_OPEN', 'Paying by bKash is not open yet. Please contact Jantrik.'),
  CLAIM_CLOSED: () =>
    apiError(409, 'CLAIM_CLOSED', 'Payments for this institute are settled with Jantrik directly'),
  CLAIM_NOT_FOUND: () => apiError(404, 'NOT_FOUND', 'Invoice not found'),
  CLAIM_INVOICE_CLOSED: () =>
    apiError(409, 'CLAIM_INVOICE_CLOSED', 'The invoice is already paid or void'),
  CLAIM_BAD_AMOUNT: () =>
    apiError(422, 'CLAIM_BAD_AMOUNT', 'More than is left to pay on the invoice', {
      field: 'amountPaisa',
    }),
} as const;

/** The two unique indexes of the claims table (SS-5b.4), by name. */
const CLAIM_UNIQUE: Record<string, () => HttpException> = {
  platform_payment_claims_trx_once: () =>
    apiError(409, 'CLAIM_TRX_TAKEN', 'This TrxID has already been claimed', { field: 'trxId' }),
  platform_payment_claims_one_waiting: () =>
    apiError(409, 'CLAIM_WAITING', 'A claim on this invoice is waiting to be checked'),
};

/**
 * The database's refusal of a claim as the API answers it (the guard's markers; a TrxID held or a
 * claim waiting, by the unique index's name); null for anything else (a logged 500).
 */
export function claimRefusal(error: unknown): HttpException | null {
  // The longer names first: none is part of another today, and none may become one unnoticed.
  const markers = Object.keys(CLAIM_REFUSALS).sort((a, b) => b.length - a.length);
  for (const marker of markers) {
    if (raised(error, marker)) return CLAIM_REFUSALS[marker as keyof typeof CLAIM_REFUSALS]();
  }
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return null;
  const cause = (
    error.meta as
      | {
          driverAdapterError?: {
            cause?: {
              originalCode?: unknown;
              originalMessage?: unknown;
              constraint?: { index?: unknown } | null;
            };
          };
        }
      | undefined
  )?.driverAdapterError?.cause;
  if (error.code !== 'P2002' && cause?.originalCode !== '23505') return null;
  const index = cause?.constraint?.index;
  const text = `${error.message} ${typeof cause?.originalMessage === 'string' ? cause.originalMessage : ''}`;
  const name =
    typeof index === 'string' ? index : Object.keys(CLAIM_UNIQUE).find((n) => text.includes(n));
  const refusal = name ? CLAIM_UNIQUE[name] : undefined;
  return refusal ? refusal() : null;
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

  /**
   * One of the two writes a lapsed trial's read-only owner may make (SS-5a.11). Not under an
   * unpaid invoice's exit (SS-5c.8): that owner pays first and changes the plan after the lift.
   */
  @Put('subscription')
  @AllowedWhenBillingLocked(['TRIAL_LAPSED'])
  subscribe(@Body() dto: BillingSubscriptionDto): Promise<BillingSubscribeResult> {
    return this.billing.subscribe(dto);
  }

  /**
   * The other: claiming a bKash payment (self-serve step 5b, SS-5b.3), of a lapsed trial's first
   * invoice or, read-only for an unpaid invoice, of any open invoice (step 5c, SS-5c.8).
   */
  @Post('claims')
  @AllowedWhenBillingLocked(['TRIAL_LAPSED', 'UNPAID'])
  claim(@Body() dto: BillingClaimDto): Promise<BillingClaim> {
    return this.billing.claim(dto);
  }
}

@Module({
  imports: [PlatformModule],
  controllers: [BillingController],
  providers: [BillingService],
})
export class BillingModule {}
