import {
  zeroModulePrices,
  type BillingOffer,
  type BillingPlan,
  type BillingView,
} from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import {
  bandRanges,
  billingStartFor,
  canChoose,
  choiceEstimate,
  choicePrices,
  choiceProblem,
  firstInvoiceEstimate,
  firstInvoiceToday,
  initialChoice,
  modulesRemoved,
  monthEnd,
  packageOptions,
  removalNotices,
  subscriptionBody,
} from './billing-choice';

// The owner's choice on /billing (self-serve step 5a, SS-5a.12): what the form starts from, the
// prices it bills at, its month's total, when it cannot be sent, and what it sends. The prices
// are the tests' own (none is written in the app).

const PKG = '0190e000-0000-7000-8000-000000000001';
const OTHER = '0190e000-0000-7000-8000-000000000002';

const offer = (over: Partial<BillingOffer> = {}): BillingOffer => ({
  models: 'BOTH',
  minimumPaisa: 20_000,
  modulePrices: { ...zeroModulePrices(), CORE: 1000, ATTENDANCE: 500, FEES: 700 },
  packages: [
    {
      id: PKG,
      nameBn: 'মানক',
      nameEn: 'Standard',
      modules: ['ATTENDANCE', 'FEES'],
      bands: [
        { upToStudents: 100, pricePaisa: 100_000 },
        { upToStudents: null, pricePaisa: 250_000 },
      ],
    },
  ],
  onSale: true,
  version: 'a'.repeat(32),
  ...over,
});

const view = (over: Partial<BillingView> = {}): BillingView => ({
  selfServe: true,
  state: 'trial',
  status: 'TRIAL',
  today: '2027-01-12',
  trialEndsOn: '2027-01-19',
  billingStartsOn: null,
  activeStudents: 7,
  modulesOn: ['ATTENDANCE'],
  plan: null,
  pricesFrom: 'list',
  offer: offer(),
  version: 'b'.repeat(32),
  nextInvoiceOn: null,
  paid: null,
  invoices: [],
  ...over,
});

/** An ACTIVE subscriber on its own copy of the package (its own prices and bands). */
const ownPlan: BillingPlan = {
  name: 'Standard',
  pricing: 'PACKAGE',
  cycle: 'MONTHLY',
  package: {
    id: PKG,
    nameBn: 'মানক',
    nameEn: 'Standard',
    modules: ['ATTENDANCE'],
    bands: [{ upToStudents: null, pricePaisa: 80_000 }],
    onSale: true,
  },
  modulePrices: { ...zeroModulePrices(), CORE: 900, FEES: 600 },
  minimumPaisa: 15_000,
};
const active = (over: Partial<BillingView> = {}) =>
  view({
    state: 'active',
    status: 'ACTIVE',
    billingStartsOn: '2027-01-20',
    modulesOn: ['ATTENDANCE', 'EXAMS'],
    plan: ownPlan,
    pricesFrom: 'own',
    ...over,
  });

describe('the choice on /billing', () => {
  it('starts from what the institute has: the modules on, or its own package and those beside it', () => {
    expect(initialChoice(view())).toEqual({ packageId: null, modules: ['ATTENDANCE'] });
    expect(initialChoice(active())).toEqual({ packageId: PKG, modules: ['EXAMS'] });
    // Packages only: nothing chosen yet.
    expect(initialChoice(view({ offer: offer({ models: 'PACKAGES' }) }))).toEqual({
      packageId: null,
      modules: [],
    });
  });

  it('offers the institute’s own package first (its copy), and the list’s others once', () => {
    expect(packageOptions(view()).map((p) => [p.id, p.own])).toEqual([[PKG, false]]);
    const both = active({
      offer: offer({
        packages: [...offer().packages, { ...offer().packages[0]!, id: OTHER, nameEn: 'Plus' }],
      }),
    });
    const options = packageOptions(both);
    expect(options.map((p) => [p.id, p.own])).toEqual([
      [PKG, true],
      [OTHER, false],
    ]);
    // The own copy's bands, not the list's.
    expect(options[0]!.bands).toEqual([{ upToStudents: null, pricePaisa: 80_000 }]);
  });

  it('offers again, within the month, the package this month paid for as it was paid, on sale or not (the review of #215, round 2, S1)', () => {
    // The institute left the package this month paid for (৳800 a month then) to build its own;
    // the list now sells it dearer, or not at all.
    const paidCopy = {
      id: PKG,
      nameBn: 'মানক',
      nameEn: 'Standard',
      modules: ['ATTENDANCE' as const],
      bands: [{ upToStudents: null, pricePaisa: 80_000 }],
    };
    const left = (packages: BillingOffer['packages']) =>
      active({
        plan: { ...ownPlan, pricing: 'PER_STUDENT', package: null, name: 'Build your own' },
        offer: offer({ packages }),
        paid: { packageId: PKG, package: paidCopy, modules: ['ATTENDANCE'], backFree: true },
      });
    for (const v of [left(offer().packages), left([])]) {
      const options = packageOptions(v);
      expect(options.map((p) => [p.id, p.own])).toEqual([[PKG, true]]);
      expect(options[0]!.bands).toEqual(paidCopy.bands);
      expect(choiceEstimate(v, { packageId: PKG, modules: [] }).totalPaisa).toBe(80_000);
      expect(choiceProblem(v, { packageId: PKG, modules: [] })).toBeNull();
    }
    // After a platform admin's change since the month was settled, GET /billing sends no paid
    // copy (the database would not restore it): the list's package at the list's bands, or none.
    const changed = (packages: BillingOffer['packages']) => ({
      ...left(packages),
      paid: { packageId: PKG, package: null, modules: ['ATTENDANCE' as const], backFree: false },
    });
    const listed = packageOptions(changed(offer().packages));
    expect(listed.map((p) => [p.id, p.own])).toEqual([[PKG, false]]);
    expect(listed[0]!.bands).toEqual(offer().packages[0]!.bands);
    expect(packageOptions(changed([]))).toEqual([]);
    // A first subscription has no paid month: the list's packages only.
    expect(packageOptions(view({ paid: null })).map((p) => p.own)).toEqual([false]);
  });

  it('bills a first subscription at the list’s prices, an ACTIVE subscriber at its own', () => {
    expect(choicePrices(view())).toEqual({
      modulePrices: offer().modulePrices,
      minimumPaisa: 20_000,
    });
    expect(choicePrices(active())).toEqual({
      modulePrices: ownPlan.modulePrices,
      minimumPaisa: 15_000,
    });
  });

  it('works out the month as the invoice does: build your own with the minimum, a package by its band', () => {
    // 7 × (৳10 + ৳5) = ৳105, below the ৳200 minimum by ৳95.
    expect(choiceEstimate(view(), { packageId: null, modules: ['ATTENDANCE'] })).toEqual({
      lines: [
        { kind: 'MODULE', module: 'CORE', students: 7, unitPaisa: 1000, amountPaisa: 7000 },
        { kind: 'MODULE', module: 'ATTENDANCE', students: 7, unitPaisa: 500, amountPaisa: 3500 },
        { kind: 'MINIMUM', module: null, students: null, unitPaisa: 9500, amountPaisa: 9500 },
      ],
      totalPaisa: 20_000,
    });
    // The list's package: its band for 7, nothing for its own modules, no minimum.
    expect(choiceEstimate(view(), { packageId: PKG, modules: [] }).totalPaisa).toBe(100_000);
    // The own copy, with Fees beside it at the institute's own price.
    const own = choiceEstimate(active(), { packageId: PKG, modules: ['FEES'] });
    expect(own.lines.map((l) => [l.kind, l.module, l.amountPaisa])).toEqual([
      ['PACKAGE', null, 80_000],
      ['MODULE', 'FEES', 4200],
    ]);
  });

  it('says why a choice cannot be sent', () => {
    const v = view();
    expect(choiceProblem(v, { packageId: null, modules: ['FEES'] })).toBeNull();
    expect(choiceProblem(view({ offer: offer({ onSale: false }) }), initialChoice(v))).toBe(
      'closed',
    );
    expect(choiceProblem(view({ state: 'waiting', offer: null }), initialChoice(v))).toBe('closed');
    // A package not offered, or packages only and none chosen (or modules beside it).
    expect(choiceProblem(v, { packageId: OTHER, modules: [] })).toBe('pickPackage');
    const packagesOnly = view({ offer: offer({ models: 'PACKAGES' }) });
    expect(choiceProblem(packagesOnly, { packageId: null, modules: [] })).toBe('pickPackage');
    expect(choiceProblem(packagesOnly, { packageId: PKG, modules: ['EXAMS'] })).toBe('pickPackage');
    expect(choiceProblem(packagesOnly, { packageId: PKG, modules: [] })).toBeNull();
    // A lapsed trial at ৳0: no invoice would lift its read-only.
    const free = offer({ minimumPaisa: 0, modulePrices: zeroModulePrices() });
    expect(
      choiceProblem(view({ state: 'lapsed', offer: free }), { packageId: null, modules: [] }),
    ).toBe('free');
    // A trial at ৳0 may subscribe (nothing is invoiced while it costs nothing).
    expect(choiceProblem(view({ offer: free }), { packageId: null, modules: [] })).toBeNull();
    // An ACTIVE subscriber's unchanged choice.
    expect(choiceProblem(active(), initialChoice(active()))).toBe('unchanged');
    expect(choiceProblem(active(), { packageId: PKG, modules: [] })).toBeNull();
  });

  it('sends the choice with the modules in their order and the two versions the page showed', () => {
    expect(subscriptionBody(view(), { packageId: null, modules: ['FEES', 'ATTENDANCE'] })).toEqual({
      packageId: null,
      modules: ['ATTENDANCE', 'FEES'],
      version: 'b'.repeat(32),
      offerVersion: 'a'.repeat(32),
    });
  });

  it('names the modules a change switches off (no refund)', () => {
    expect(modulesRemoved(active(), { packageId: null, modules: ['FEES'] })).toEqual([
      'ATTENDANCE',
      'EXAMS',
    ]);
    expect(modulesRemoved(active(), initialChoice(active()))).toEqual([]);
  });

  it('says what a change switching something off costs (SS-5a.14, the owner’s decisions of 29 Dec 2026)', () => {
    // Paid this month: the package (ATTENDANCE in it) and EXAMS beside it; FEES on since (৳6).
    const paidView = active({
      modulesOn: ['ATTENDANCE', 'EXAMS', 'FEES'],
      paid: { packageId: PKG, package: null, modules: ['ATTENDANCE', 'EXAMS'], backFree: true },
    });
    // EXAMS off: paid for, no refund; FEES off: on since the invoice, paid by days.
    expect(removalNotices(paidView, { packageId: PKG, modules: [] })).toEqual({
      noRefund: ['EXAMS'],
      byDays: ['FEES'],
      packageLeft: null,
      backFree: true,
    });
    // The package left for a cheaper month: named once, its own module not again.
    const left = removalNotices(paidView, { packageId: null, modules: [] });
    expect(left?.packageLeft?.id).toBe(PKG);
    expect(left?.noRefund).toEqual(['EXAMS']);
    // A module at ৳0 on since the invoice costs nothing: no notice; nothing off, none.
    expect(
      removalNotices(active({ modulesOn: ['ATTENDANCE', 'LIBRARY'], paid: paidView.paid }), {
        packageId: PKG,
        modules: [],
      }),
    ).toBeNull();
    expect(removalNotices(paidView, initialChoice(paidView))).toBeNull();
    // After a platform admin's change since the month was settled (the review of #215, round 2,
    // S1): the same notices, but nothing promised free to switch back.
    const changed = active({ ...paidView, paid: { ...paidView.paid!, backFree: false } });
    expect(removalNotices(changed, { packageId: null, modules: [] })).toMatchObject({
      noRefund: ['EXAMS'],
      packageLeft: { id: PKG },
      backFree: false,
    });
    // No invoice this month (a trial, billing not started): no notice.
    expect(removalNotices(view(), { packageId: null, modules: [] })).toBeNull();
    expect(removalNotices(active(), { packageId: PKG, modules: [] })).toBeNull();
  });

  it('only a trial, a lapsed trial or a subscriber chooses, while plans are on sale', () => {
    expect(canChoose(view())).toBe(true);
    expect(canChoose(view({ state: 'lapsed' }))).toBe(true);
    expect(canChoose(active())).toBe(true);
    for (const state of ['waiting', 'custom', 'closed'] as const) {
      expect(canChoose(view({ state })), state).toBe(false);
    }
    expect(canChoose(view({ offer: offer({ onSale: false }) }))).toBe(false);
  });
});

describe('when billing starts', () => {
  it('the day after the trial, today once it passed, today for a lapsed trial; a subscriber keeps its own', () => {
    expect(billingStartFor(view())).toBe('2027-01-20');
    expect(firstInvoiceToday(view())).toBe(false);
    const ended = view({ trialEndsOn: '2027-01-10' });
    expect(billingStartFor(ended)).toBe('2027-01-12');
    expect(firstInvoiceToday(ended)).toBe(true);
    const lapsed = view({ state: 'lapsed', status: 'ARCHIVED' });
    expect(billingStartFor(lapsed)).toBe('2027-01-12');
    expect(firstInvoiceToday(lapsed)).toBe(true);
    expect(billingStartFor(active())).toBe('2027-01-20');
    expect(firstInvoiceToday(active())).toBe(false);
  });

  it('a first invoice due at once: the month’s total by days, as the invoice works it out', () => {
    const lapsed = view({ state: 'lapsed', status: 'ARCHIVED' });
    const choice = { packageId: null, modules: ['ATTENDANCE' as const] };
    // 7 × ৳10 + 7 × ৳5 = ৳105, under the ৳200 minimum: ৳200 for the month; 12 to 31 January:
    // 20 of 31 days, each line by days (7000 → 4516, 3500 → 2258, 9500 → 6129).
    const first = firstInvoiceEstimate(lapsed, choice);
    expect(first).toMatchObject({ days: 20, monthDays: 31, totalPaisa: 4516 + 2258 + 6129 });
    expect(choiceEstimate(lapsed, choice).totalPaisa).toBe(20_000);
    // Later (the day after the trial, or a subscriber's change): none now.
    expect(firstInvoiceEstimate(view(), choice)).toBeNull();
    expect(firstInvoiceEstimate(active(), choice)).toBeNull();
  });

  it('a first invoice ends with its month', () => {
    expect(monthEnd('2027-01-20')).toBe('2027-01-31');
    expect(monthEnd('2027-02-10')).toBe('2027-02-28');
    expect(monthEnd('2028-02-03')).toBe('2028-02-29');
    expect(monthEnd('2027-04-30')).toBe('2027-04-30');
  });

  it('shows a package’s bands as ranges of students', () => {
    expect(bandRanges(offer().packages[0]!.bands)).toEqual([
      { from: null, to: 100, pricePaisa: 100_000 },
      { from: 101, to: null, pricePaisa: 250_000 },
    ]);
    expect(bandRanges([{ upToStudents: null, pricePaisa: 5000 }])).toEqual([
      { from: null, to: null, pricePaisa: 5000 },
    ]);
  });
});
