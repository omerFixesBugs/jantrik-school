import type { BillingSubscriptionInput } from './billing-schema.js';
import type { IsoDate } from './dates.js';
import { formatDayMonth, formatTaka, type UiLocale } from './format.js';
import type {
  BillingModels,
  InstituteStatus,
  InvoiceStatus,
  ModulePrices,
  PlanPricing,
  PlatformPackageBand,
  PricedModule,
} from './platform.js';
import { LOCKABLE_MODULES, modulesNotBilled, type LockableModule } from './self-serve.js';
import { smsLength } from './sms.js';

// ─────────────────────────── The owner's /billing (self-serve step 5a) ───────────────────────────
// docs/plans/self-serve-saas.md → "Part 4 as built: subscribing and the monthly invoices (5a)".
// No price is written here: every price comes from the platform's list or the institute's plan.
// Zod-free, for the browser (docs/design.md → Performance budget): the request's schema is
// billing-schema.ts, and the types of platform.ts are imported as types only.

/**
 * Every priced module in the order an invoice's MODULE lines follow: CORE, then the rest in
 * `module_key`'s order. PRICED_MODULES' order (platform.ts, which carries zod), from
 * LOCKABLE_MODULES, which a test keeps equal to PLATFORM_MODULES (billing.test.ts checks this).
 */
export const BILLED_MODULES: readonly PricedModule[] = ['CORE', ...LOCKABLE_MODULES];

/** A package on sale, as the owner may choose it. */
export interface BillingPackageOffer {
  id: string;
  nameBn: string;
  nameEn: string;
  modules: LockableModule[];
  /** The open band last. */
  bands: PlatformPackageBand[];
}

/** What an owner may choose (SS-5a.5): the platform's list. */
export interface BillingOffer {
  models: BillingModels;
  minimumPaisa: number;
  /** Paisa per active student per month, every module (0: free). */
  modulePrices: ModulePrices;
  /** On sale, in the list's order (none when the models are MODULES). */
  packages: BillingPackageOffer[];
  /** False: plans are not on sale yet; subscribing is refused. */
  onSale: boolean;
  version: string;
}

/**
 * Where the institute stands (SS-5a.3): `trial` (may subscribe), `lapsed` (read-only, may
 * subscribe), `waiting` (lapsed and subscribed: its first invoice waits for the payment),
 * `unpaid` (an invoice not paid in time: read-only from `BillingView.readOnlyFrom` until it is
 * paid; self-serve step 5c, SS-5c.11), `active` (a subscriber: may change), `custom` (a platform
 * admin's FLAT or yearly plan: only they change it), `closed` (suspended, an admin's exit, or not
 * self-serve: nothing to choose here).
 */
export const BILLING_STATES = [
  'trial',
  'lapsed',
  'waiting',
  'unpaid',
  'active',
  'custom',
  'closed',
] as const;
export type BillingState = (typeof BILLING_STATES)[number];

/** One of the institute's invoices from Jantrik. */
export interface BillingInvoice {
  id: string;
  periodStart: IsoDate;
  /** A first invoice ends with its month but starts on the billing start (SS-5a.6). */
  periodEnd: IsoDate;
  issuedOn: IsoDate;
  /**
   * The due day the owner's grace counts from (self-serve step 5c; the review of #220, round 2,
   * N-b; default, owner to confirm), as the SMS and the billing notice give it: the invoice's due
   * date, or for a self-serve institute's back-dated invoice the day it was written + its days to
   * pay (`billing_invoice_grace`). The platform shows the printed date and this day beside it. A
   * platform-made institute's is the printed date (5c is for self-serve institutes only, SS-15).
   */
  dueOn: IsoDate;
  status: InvoiceStatus;
  totalPaisa: number;
  paidPaisa: number;
  /**
   * What the owner writes as bKash's reference when paying it (self-serve step 5b, SS-5b.15):
   * invoiceReference(id), as the platform's list shows it.
   */
  reference: string;
  /**
   * Its yearly plan's months' top-ups (self-serve step 5a-3, SS-5a3.1), oldest month first: a
   * top-up invoice's every line, or the last month's on the next year's invoice; none otherwise.
   */
  topUps: BillingTopUp[];
  /**
   * An open (ISSUED) invoice past its due date, of a self-serve ACTIVE institute with no open exit:
   * the day the institute becomes read-only unless every overdue invoice is paid by then
   * (self-serve step 5c, SS-5c.1, SS-5c.4). The institute's day, not the invoice's: the day after
   * the earliest lapse day of its open invoices (the review of #220, round 1, N1). The database
   * counts each invoice's grace (`billing_invoice_grace`: its due date + 15, from the day a
   * back-dated invoice was written, S2) and whether it is past its due date. Null otherwise.
   */
  readOnlyFrom: IsoDate | null;
  /** A claim waiting, made in time, moved that day 3 days later (SS-5c.2). */
  readOnlyDelayed: boolean;
}

/**
 * A month of a yearly plan whose own average daily active students (`students`) were above the
 * count its year billed (`yearStudents`): the extra students for that month at the yearly
 * per-month rate, after the yearly discount (SS-5a3.1, SS-5a3.2).
 */
export interface BillingTopUp {
  /** The month's 1st. */
  month: IsoDate;
  students: number;
  yearStudents: number;
  amountPaisa: number;
}

/** An owner's bKash claim (self-serve step 5b, SS-5b.2), as checked by hand. */
export type BillingClaimStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

/** An owner's bKash claim of one of its invoices (GET /billing, POST /billing/claims). */
export interface BillingClaim {
  id: string;
  invoiceId: string;
  trxId: string;
  senderNumber: string;
  amountPaisa: number;
  status: BillingClaimStatus;
  /** Why a platform admin rejected it (REJECTED only). */
  rejectReason: string | null;
  createdAt: string;
  decidedAt: string | null;
}

/**
 * An invoice's reference (SS-5b.15, default, owner to confirm): `J` and the last 8 characters of
 * its id, upper-cased (the first 8 of a uuid v7 are its time, shared by invoices issued together;
 * the review of #218, round 1, N7). The owner writes it in bKash's reference; the platform's list
 * shows it.
 */
export function invoiceReference(invoiceId: string): string {
  return `J${invoiceId.replace(/-/g, '').slice(-8).toUpperCase()}`;
}

// ─────────────────────────── The invoice SMS (self-serve step 5c) ───────────────────────────

/**
 * The SMS a self-serve institute's owners get about an open invoice (SS-5c.9): on its issue day,
 * its due day and 7 days after it, each once (`invoice_reminder_kind`).
 */
export const INVOICE_REMINDER_KINDS = ['ISSUE', 'DUE', 'OVERDUE'] as const;
export type InvoiceReminderKind = (typeof INVOICE_REMINDER_KINDS)[number];

/**
 * The invoice SMS to an owner (SS-5c.10), in the institute's language: what is left to pay (the
 * invoice's own amount: no price in code), the due date, the reference to pay with (ASCII), and in
 * the last one the day read-only starts. Bangla digits in bn. The dates are day and month only:
 * the SMS goes within weeks of them (default, owner to confirm). As short as it can be, since
 * Jantrik pays for each segment: en in one ("Tk", not "৳", which would make it Unicode), bn in
 * two. The institute's name goes in only if it adds no segment.
 */
export function invoiceSmsText(input: {
  locale: UiLocale;
  kind: InvoiceReminderKind;
  duePaisa: number;
  dueOn: IsoDate;
  reference: string;
  readOnlyOn: IsoDate;
  name?: string | null;
}): string {
  const name = (input.name ?? '').replace(/\s+/g, ' ').trim();
  const plain = invoiceText(input, null);
  if (!name) return plain;
  const named = invoiceText(input, name);
  return smsLength(named).segments <= smsLength(plain).segments ? named : plain;
}

function invoiceText(input: Parameters<typeof invoiceSmsText>[0], name: string | null): string {
  const { locale, kind, reference } = input;
  // UTC noon: the same calendar day in Dhaka.
  const day = (d: IsoDate) => formatDayMonth(new Date(`${d}T12:00:00Z`), locale);
  const due = day(input.dueOn);
  if (locale === 'en') {
    const amount = `Tk ${formatTaka(input.duePaisa, 'en').slice(1)}`;
    const whose = name ? `${name}'s` : 'your';
    const what = `Jantrik: ${whose} invoice of ${amount}`;
    if (kind === 'ISSUE') return `${what} is due on ${due}. Pay with reference ${reference}.`;
    if (kind === 'DUE') return `${what} is due today, ${due}. Pay with reference ${reference}.`;
    return (
      `${what} was due on ${due}. Pay with reference ${reference}, ` +
      `or the institute is read-only from ${day(input.readOnlyOn)}.`
    );
  }
  const what = `জান্ত্রিক: ${name ? `${name}-এর` : 'আপনার'} ${formatTaka(input.duePaisa, 'bn')} বিলের`;
  const pay = `রেফারেন্স ${reference} দিয়ে পরিশোধ করুন`;
  if (kind === 'ISSUE') return `${what} শেষ তারিখ ${due}। ${pay}।`;
  if (kind === 'DUE') return `${what} শেষ তারিখ আজ, ${due}। ${pay}।`;
  return `${what} শেষ তারিখ ছিল ${due}। ${pay}, নইলে ${day(input.readOnlyOn)} থেকে শুধু দেখা যাবে।`;
}

/** A TrxID as stored (SS-5b.2): trimmed and upper-cased; null unless 8 to 12 letters and digits. */
export function normalizeClaimTrxId(value: string): string | null {
  const id = value.trim().toUpperCase();
  return /^[A-Z0-9]{8,12}$/.test(id) ? id : null;
}

/** The institute's own plan (null: none chosen yet). */
export interface BillingPlan {
  name: string | null;
  pricing: PlanPricing;
  cycle: 'MONTHLY' | 'YEARLY';
  /** Its copy of the package (on PACKAGE pricing only). */
  package: (BillingPackageOffer & { onSale: boolean }) | null;
  modulePrices: ModulePrices;
  minimumPaisa: number;
}

/** GET /billing (OWNER). */
export interface BillingView {
  /** Only a self-serve institute chooses here (SS-15); the rest is null then. */
  selfServe: boolean;
  state: BillingState;
  status: InstituteStatus;
  /** The institute's own today. */
  today: IsoDate;
  trialEndsOn: IsoDate | null;
  billingStartsOn: IsoDate | null;
  /**
   * The students the next invoice will bill, as the database counts them (self-serve step 5a-2,
   * SS-5a2.7): since 5a-4 (SS-5a2.4) every institute's students active now
   * (billing_active_students); a month whose own average comes out higher adds the difference to
   * the next invoice (SS-5a2.9).
   */
  activeStudents: number;
  /** The modules on besides CORE, in the modules' order. */
  modulesOn: LockableModule[];
  plan: BillingPlan | null;
  /**
   * The prices a choice is billed at: `list` (a first subscription copies the list's) or `own`
   * (an ACTIVE subscriber keeps its own; a package newly chosen is the list's, SS-5a.2).
   */
  pricesFrom: 'list' | 'own';
  offer: BillingOffer | null;
  /** The institute's version (SS-5a.4): send it back. */
  version: string;
  /** When the next invoice is issued (a first invoice, or the 1st of next month). */
  nextInvoiceOn: IsoDate | null;
  /**
   * What this month's invoice paid for (its paid setting, SS-5a.14): null without one (a trial,
   * billing not started, no invoice yet this month). A change that switches off what it paid for
   * is not refunded, and switching it back on within the month costs nothing extra; anything else
   * on is charged by days, for the days it is on (the owner, 29 Dec 2026).
   */
  paid: BillingPaid | null;
  /** The latest invoices, newest first. */
  invoices: BillingInvoice[];
  /**
   * Jantrik's bKash number (self-serve step 5b, SS-5b.1): null until a platform admin sets it,
   * and always for a platform-made institute (it pays by the platform's form only). While null,
   * no claim.
   */
  bkashNumber: string | null;
  /** The bKash claims of the invoices listed, newest first (SS-5b.15). */
  claims: BillingClaim[];
  /**
   * The `unpaid` state's first read-only day (its exit's access end, SS-5c.4): today or later
   * while still ACTIVE, before it once read-only. Null in every other state.
   */
  readOnlyFrom: IsoDate | null;
}

/** What a month's invoice paid for (BillingView.paid). */
export interface BillingPaid {
  /** Its package (null: built its own, or a flat price). */
  packageId: string | null;
  /**
   * That package as this month paid for it (its names, modules and bands). An ACTIVE subscriber
   * that left it may choose it again within the month at these bands, on sale or not: the
   * database restores it as it was paid (the review of #215, round 2, S1). Null when `backFree`
   * is false: the database would not restore it then.
   */
  package: BillingPackageOffer | null;
  /** The modules it paid for: its package's and those billed beside it or on their own. */
  modules: LockableModule[];
  /**
   * Switching back within the month to what it paid for costs nothing extra: every change to the
   * priced setting since the month was settled was the owner's own (none by a platform admin).
   * False after an admin's change: the page promises nothing, and offers no paid copy (S1).
   */
  backFree: boolean;
}

/** A paid setting's package as /billing offers it again: its bands as the list writes them. */
function paidPackage(p: {
  id?: unknown;
  nameBn?: unknown;
  nameEn?: unknown;
  modules?: unknown;
  bands?: unknown;
}): BillingPackageOffer | null {
  if (
    typeof p.id !== 'string' ||
    typeof p.nameBn !== 'string' ||
    typeof p.nameEn !== 'string' ||
    !Array.isArray(p.bands)
  ) {
    return null;
  }
  const modules = Array.isArray(p.modules) ? (p.modules as unknown[]) : [];
  return {
    id: p.id,
    nameBn: p.nameBn,
    nameEn: p.nameEn,
    modules: modules.filter((m): m is LockableModule => LOCKABLE_MODULES.includes(m as never)),
    bands: (p.bands as { up_to_students?: unknown; price_paisa?: unknown }[]).map((b) => ({
      upToStudents: typeof b.up_to_students === 'number' ? b.up_to_students : null,
      pricePaisa: Number(b.price_paisa),
    })),
  };
}

/**
 * A month's paid setting (tenant_billing_periods.setting, as billing_setting() wrote it) as
 * /billing reads it: its package (as it was paid, while `backFree`) and the modules it paid for;
 * null for none (a platform-made institute, or a month not settled in the ledger). `backFree`:
 * every change since the month was settled was the owner's own (BillingPaid.backFree).
 */
export function billingPaid(setting: unknown, backFree: boolean): BillingPaid | null {
  if (setting === null || typeof setting !== 'object' || Array.isArray(setting)) return null;
  const s = setting as {
    pricing?: unknown;
    package?: {
      id?: unknown;
      nameBn?: unknown;
      nameEn?: unknown;
      modules?: unknown;
      bands?: unknown;
    } | null;
    modules?: unknown;
  };
  const onPackage = s.pricing === 'PACKAGE' && typeof s.package?.id === 'string';
  const billed =
    s.modules !== null && typeof s.modules === 'object' ? Object.keys(s.modules as object) : [];
  const inPackage = onPackage && Array.isArray(s.package?.modules) ? s.package.modules : [];
  const paid = new Set<unknown>([...billed, ...inPackage]);
  return {
    packageId: onPackage ? (s.package!.id as string) : null,
    package: onPackage && backFree ? paidPackage(s.package!) : null,
    modules: LOCKABLE_MODULES.filter((m) => paid.has(m)),
    backFree,
  };
}

/** PUT /billing/subscription's answer. */
export interface BillingSubscribeResult {
  status: InstituteStatus;
  billingStartsOn: IsoDate;
  modulesChanged: boolean;
  /**
   * Its first invoice was issued with the choice, in the same transaction (billing starts today,
   * and it came to more than ৳0).
   */
  firstInvoiceIssued: boolean;
}

// ─────────────────────────── The month's estimate ───────────────────────────

export interface BillingEstimateLine {
  kind: 'PACKAGE' | 'MODULE' | 'MINIMUM';
  module: PricedModule | null;
  /** MODULE: the active students; PACKAGE: the count that picked its band; MINIMUM: null. */
  students: number | null;
  unitPaisa: number;
  amountPaisa: number;
}
export interface BillingEstimate {
  lines: BillingEstimateLine[];
  /** ৳0: no invoice (none is ever issued for ৳0). */
  totalPaisa: number;
}

/**
 * A month's bill for a choice, worked out as the monthly invoice works it (generate_invoices):
 * - build your own (`pkg` null): CORE and each module on, at its price per active student, but
 *   none at ৳0 and none whose required module is off (SS-2b.10); below the minimum, a MINIMUM line
 *   adds the difference;
 * - a package: its band's price for the active students, plus each module on outside it per
 *   student (CORE never: it is included); no minimum.
 * The live total on /billing; the invoice itself is the database's.
 */
export function billingMonthly(input: {
  activeStudents: number;
  modulePrices: ModulePrices;
  minimumPaisa: number;
  pkg: { modules: readonly string[]; bands: readonly PlatformPackageBand[] } | null;
  /** The modules to be on besides CORE (a package's own may be listed or not). */
  modules: readonly string[];
}): BillingEstimate {
  const { activeStudents: n, modulePrices, pkg } = input;
  const on = new Set<string>(['CORE', ...(pkg?.modules ?? []), ...input.modules]);
  const idle = new Set(modulesNotBilled([...on]).map((m) => m.module as string));
  const lines: BillingEstimateLine[] = [];
  if (pkg) {
    // The band the active students fall in (packageBandFor's rule): up to and including its top,
    // above every top the open band.
    const band = pkg.bands.find((b) => b.upToStudents === null || n <= b.upToStudents);
    if (band) {
      lines.push({
        kind: 'PACKAGE',
        module: null,
        students: n,
        unitPaisa: band.pricePaisa,
        amountPaisa: band.pricePaisa,
      });
    }
  }
  for (const module of BILLED_MODULES) {
    const unit = modulePrices[module] ?? 0;
    if (unit <= 0 || !on.has(module) || idle.has(module)) continue;
    if (pkg && (module === 'CORE' || pkg.modules.includes(module))) continue;
    lines.push({ kind: 'MODULE', module, students: n, unitPaisa: unit, amountPaisa: unit * n });
  }
  if (!pkg) {
    const sum = lines.reduce((s, l) => s + l.amountPaisa, 0);
    if (sum < input.minimumPaisa) {
      const gap = input.minimumPaisa - sum;
      lines.push({
        kind: 'MINIMUM',
        module: null,
        students: null,
        unitPaisa: gap,
        amountPaisa: gap,
      });
    }
  }
  return { lines, totalPaisa: lines.reduce((s, l) => s + l.amountPaisa, 0) };
}

/** A first invoice's estimate: the month's lines by days, and the days it counts. */
export interface BillingFirstInvoiceEstimate extends BillingEstimate {
  /** From the billing start to its month's end, both counted. */
  days: number;
  monthDays: number;
}

/**
 * A first invoice (SS-5a.6), worked out as generate_invoices works it: from `start` to the end of
 * its month, each of the month's lines (`month`, billingMonthly's) × the days ÷ the month's days,
 * rounded to the paisa half up (SQL's round() of a positive numeric), the MINIMUM line too; the
 * total is their sum. Whole-number arithmetic, so no float lands a half on the wrong side.
 */
export function billingFirstInvoice(
  month: BillingEstimate,
  start: IsoDate,
): BillingFirstInvoiceEstimate {
  const [y, m, d] = start.split('-').map(Number) as [number, number, number];
  const monthDays = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const days = monthDays - d + 1;
  const lines = month.lines.map((l) => ({
    ...l,
    // round(a × days ÷ monthDays) half up, for a ≥ 0: ⌊(2·a·days + monthDays) ÷ (2·monthDays)⌋.
    amountPaisa: Math.floor((2 * l.amountPaisa * days + monthDays) / (2 * monthDays)),
  }));
  return { lines, totalPaisa: lines.reduce((s, l) => s + l.amountPaisa, 0), days, monthDays };
}

/** The choice as PUT /billing/subscription takes it: the modules in the modules' order. */
export function billingSubscriptionPayload(choice: {
  packageId: string | null;
  modules: Iterable<string>;
  version: string;
  offerVersion: string;
}): BillingSubscriptionInput {
  const chosen = new Set(choice.modules);
  return {
    packageId: choice.packageId,
    modules: LOCKABLE_MODULES.filter((m) => chosen.has(m)),
    version: choice.version,
    offerVersion: choice.offerVersion,
  };
}
