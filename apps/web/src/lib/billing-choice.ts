import {
  billingFirstInvoice,
  billingMonthly,
  addDays,
  billingSubscriptionPayload,
  LOCKABLE_MODULES,
  type BillingEstimate,
  type BillingFirstInvoiceEstimate,
  type BillingPackageOffer,
  type BillingSubscriptionInput,
  type BillingView,
  type IsoDate,
  type LockableModule,
  type ModulePrices,
  type PlatformPackageBand,
} from '@jantrik/shared';

// The owner's /billing (self-serve step 5a, SS-5a.12): the choice, its prices, its month's total
// and what may be sent, pure and tested apart (billing-choice.test.ts); the form uses them, the
// requests are lib/billing.ts. No price is written here: every price is the view's (the list's,
// or the institute's own).

/** What the owner picks: a package (or build your own, null) and the modules beside it. */
export interface BillingChoice {
  packageId: string | null;
  /** The modules on besides CORE and the package's own (each once, in the modules' order). */
  modules: LockableModule[];
}

/**
 * A package the form offers: on sale, or the institute's own kept as copied (SS-5a.2), or the
 * one this month paid for, as it was paid (the review of #215, round 2, S1).
 */
export interface BillingPackageOption extends BillingPackageOffer {
  /** The institute's own copy (its current package, or this month's paid one): its own bands. */
  own: boolean;
}

/** Choosing is possible in these states (SS-5a.3). */
export const canChoose = (view: BillingView): boolean =>
  (view.state === 'trial' || view.state === 'lapsed' || view.state === 'active') &&
  view.offer !== null &&
  view.offer.onSale;

/** The institute keeps its own copy of its current package (an ACTIVE subscriber, SS-5a.2). */
const ownPackage = (view: BillingView): BillingPackageOption | null =>
  view.pricesFrom === 'own' && view.plan?.package ? { ...view.plan.package, own: true } : null;

/**
 * The package this month's invoice paid for, which an ACTIVE subscriber has left: offered again as
 * it was paid (its bands), on sale or not, as the database restores it within the month (the
 * review of #215, round 2, S1: "switching back to it within this month costs nothing extra").
 */
const paidPackage = (view: BillingView): BillingPackageOption | null => {
  const paid = view.paid?.package ?? null;
  return view.pricesFrom === 'own' && paid && paid.id !== ownPackage(view)?.id
    ? { ...paid, own: true }
    : null;
};

/**
 * The packages to choose from: the institute's own first (kept as copied), then the one this
 * month paid for (as it was paid), then the list's on sale (neither one's list entry is shown
 * twice: choosing it keeps, or restores, the copy).
 */
export function packageOptions(view: BillingView): BillingPackageOption[] {
  const kept = [ownPackage(view), paidPackage(view)].filter(
    (p): p is BillingPackageOption => p !== null,
  );
  const listed = (view.offer?.packages ?? [])
    .filter((p) => !kept.some((k) => k.id === p.id))
    .map((p) => ({ ...p, own: false }));
  return [...kept, ...listed];
}

/** Whether building one's own, and modules beside a package, are on offer (`billing_models`). */
export const modulesOnOffer = (view: BillingView): boolean => view.offer?.models !== 'PACKAGES';

/**
 * The page's first choice: what the institute has now. Its own package (when kept) with the
 * modules beside it; otherwise build your own with the modules on, or, when only packages are
 * offered, nothing chosen yet.
 */
export function initialChoice(view: BillingView): BillingChoice {
  const own = ownPackage(view);
  if (own) {
    return { packageId: own.id, modules: view.modulesOn.filter((m) => !own.modules.includes(m)) };
  }
  return { packageId: null, modules: modulesOnOffer(view) ? view.modulesOn : [] };
}

/** The package a choice names, as the form offers it. */
export const chosenPackage = (
  view: BillingView,
  choice: BillingChoice,
): BillingPackageOption | null =>
  choice.packageId === null
    ? null
    : (packageOptions(view).find((p) => p.id === choice.packageId) ?? null);

/**
 * The prices a choice is billed at (SS-5a.2): a first subscription's are the list's; an ACTIVE
 * subscriber keeps its own module prices and minimum (a package newly chosen is the list's).
 */
export function choicePrices(view: BillingView): {
  modulePrices: ModulePrices;
  minimumPaisa: number;
} {
  if (view.pricesFrom === 'own' && view.plan) {
    return { modulePrices: view.plan.modulePrices, minimumPaisa: view.plan.minimumPaisa };
  }
  return {
    modulePrices: view.offer!.modulePrices,
    minimumPaisa: view.offer!.minimumPaisa,
  };
}

/** A choice's month, as the monthly invoice works it out (the shared function). */
export function choiceEstimate(view: BillingView, choice: BillingChoice): BillingEstimate {
  const pkg = chosenPackage(view, choice);
  return billingMonthly({
    activeStudents: view.activeStudents,
    ...choicePrices(view),
    pkg,
    modules: choice.modules,
  });
}

/** The modules on after the choice (CORE aside): the package's and those ticked. */
export function choiceModules(view: BillingView, choice: BillingChoice): LockableModule[] {
  const on = new Set<string>([...(chosenPackage(view, choice)?.modules ?? []), ...choice.modules]);
  return LOCKABLE_MODULES.filter((m) => on.has(m));
}

/** The modules on now that the choice switches off (no refund, the data kept: SS-14). */
export const modulesRemoved = (view: BillingView, choice: BillingChoice): LockableModule[] => {
  const after = new Set(choiceModules(view, choice));
  return view.modulesOn.filter((m) => !after.has(m));
};

/**
 * What the page says about a change that switches something off (SS-5a.14, the owner's decisions
 * of 29 Dec 2026): nothing is ever refunded, and what this month's invoice paid for may come back
 * within the month at no extra cost. Null without this month's invoice (a trial, billing not
 * started: no day is billed yet), or when nothing billed goes off.
 * - `noRefund`: modules this month's invoice paid for that come back within it at no extra cost
 *   (no refund; on again within the month costs nothing extra);
 * - `noRefundOnly`: modules it paid for whose way back would cost extra: no refund, and no promise.
 *   The promise shows only where it is true (the owner's decision of 30 Dec 2026; the review of
 *   #215, round 3, SF2). The database compares the month's totals: a module switched on again
 *   comes back free while the setting it is in costs no more than what the month paid for, and is
 *   billed by days when it costs more (always so after a move to a dearer package). The page
 *   promises only where the way back is free whatever the prices and the count: beside what
 *   billed it, the paid package kept (a module in it, or billed beside it), or still building
 *   one's own (a module billed on its own). It is stricter than the database on purpose: after a
 *   move to another package a module may still come back free (the new package with it no
 *   dearer), but the page does not promise it. Also every module after a platform admin's change
 *   since the month was settled (`backFree` false; round 2, S1);
 * - `byDays`: priced modules switched on after it (paid by days, only for the days they are on);
 * - `packageLeft`: the package it paid for, left for a cheaper month (no refund; back within the
 *   month costs nothing extra). Its own modules are not named again.
 * - `backFree`: whether "back within the month costs nothing extra" holds (BillingPaid.backFree):
 *   false after a platform admin's change since the month was settled, when the page says only
 *   that nothing is refunded (the review of #215, round 2, S1).
 */
export interface RemovalNotices {
  noRefund: LockableModule[];
  noRefundOnly: LockableModule[];
  byDays: LockableModule[];
  packageLeft: BillingPackageOption | null;
  backFree: boolean;
}
export function removalNotices(view: BillingView, choice: BillingChoice): RemovalNotices | null {
  const paid = view.paid;
  if (paid === null) return null;
  const now = ownPackage(view);
  const packageLeft =
    now !== null &&
    now.id === paid.packageId &&
    choice.packageId !== now.id &&
    choiceEstimate(view, choice).totalPaisa < choiceEstimate(view, initialChoice(view)).totalPaisa
      ? now
      : null;
  const removed = modulesRemoved(view, choice).filter((m) => !packageLeft?.modules.includes(m));
  const prices = choicePrices(view).modulePrices;
  const paidOff = removed.filter((m) => paid.modules.includes(m));
  const backFree = paid.backFree && choice.packageId === paid.packageId;
  const notices: RemovalNotices = {
    noRefund: backFree ? paidOff : [],
    noRefundOnly: backFree ? [] : paidOff,
    byDays: removed.filter((m) => !paid.modules.includes(m) && (prices[m] ?? 0) > 0),
    packageLeft,
    backFree: paid.backFree,
  };
  return notices.noRefund.length > 0 ||
    notices.noRefundOnly.length > 0 ||
    notices.byDays.length > 0 ||
    notices.packageLeft
    ? notices
    : null;
}

/** Why the choice cannot be sent, or null when it can. */
export function choiceProblem(
  view: BillingView,
  choice: BillingChoice,
): 'closed' | 'pickPackage' | 'free' | 'unchanged' | null {
  if (!canChoose(view)) return 'closed';
  const pkg = chosenPackage(view, choice);
  if (choice.packageId !== null && !pkg) return 'pickPackage';
  if (!modulesOnOffer(view) && (pkg === null || choice.modules.length > 0)) return 'pickPackage';
  // A lapsed trial's first invoice lifts its read-only once paid: at ৳0 none would be issued, so
  // nothing would ever lift it (SS-5a.5).
  if (view.state === 'lapsed' && choiceEstimate(view, choice).totalPaisa <= 0) return 'free';
  if (view.state === 'active') {
    const now = initialChoice(view);
    const same =
      now.packageId === choice.packageId &&
      choiceModules(view, now).join() === choiceModules(view, choice).join();
    if (same) return 'unchanged';
  }
  return null;
}

/** What PUT /billing/subscription is sent: the choice and the two versions the page showed. */
export function subscriptionBody(
  view: BillingView,
  choice: BillingChoice,
): BillingSubscriptionInput {
  return billingSubscriptionPayload({
    packageId: choice.packageId,
    modules: choice.modules,
    version: view.version,
    offerVersion: view.offer!.version,
  });
}

/**
 * When billing starts if the choice is sent now, as billing_subscribe sets it (SS-5a.3): a lapsed
 * trial today; a trial the day after it ends (today, once that has passed); a subscriber keeps
 * its own.
 */
export function billingStartFor(view: BillingView): IsoDate {
  if (view.state === 'lapsed') return view.today;
  if (view.state === 'trial') {
    const after = view.trialEndsOn ? addDays(view.trialEndsOn, 1) : view.today;
    return after > view.today ? after : view.today;
  }
  return view.billingStartsOn ?? view.today;
}

/** A first invoice is issued as soon as the choice is saved (its billing has started). */
export const firstInvoiceToday = (view: BillingView): boolean =>
  (view.state === 'lapsed' || view.state === 'trial' || view.plan === null) &&
  billingStartFor(view) <= view.today;

/**
 * The first invoice a choice sent now gets at once (firstInvoiceToday): the month's lines by days,
 * from the billing start to its month's end, as generate_invoices works it out (the shared
 * function). Null when the first invoice comes later.
 */
export function firstInvoiceEstimate(
  view: BillingView,
  choice: BillingChoice,
): BillingFirstInvoiceEstimate | null {
  if (!firstInvoiceToday(view)) return null;
  return billingFirstInvoice(choiceEstimate(view, choice), billingStartFor(view));
}

/** The last day of `day`'s month: a first invoice's end (SS-5a.6). */
export function monthEnd(day: IsoDate): IsoDate {
  const [y, m] = day.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${day.slice(0, 8)}${String(last).padStart(2, '0')}`;
}

/**
 * A package's bands as ranges of active students: `from` null for the first (up to its top),
 * `to` null for the open one (from the band below's top + 1).
 */
export function bandRanges(
  bands: readonly PlatformPackageBand[],
): { from: number | null; to: number | null; pricePaisa: number }[] {
  return bands.map((b, i) => ({
    from: i === 0 ? null : (bands[i - 1]!.upToStudents ?? 0) + 1,
    to: b.upToStudents,
    pricePaisa: b.pricePaisa,
  }));
}
