import { describe, expect, it } from 'vitest';
import {
  BILLED_MODULES,
  billingFirstInvoice,
  billingMonthly,
  billingPaid,
  billingSubscriptionPayload,
} from './billing.js';
import { billingSubscriptionSchema } from './billing-schema.js';
import { PRICED_MODULES, zeroModulePrices } from './platform.js';

// Self-serve step 5a (SS-5a.12): the live total on /billing works a month out as the monthly
// invoice does (generate_invoices; platform-billing.test.ts pins the database's own amounts).
// Prices here are the tests' own: no price is written in code.

const version = 'a'.repeat(32);

describe('billingMonthly', () => {
  it('build your own: CORE and each module on at its price per student, the minimum’s gap', () => {
    const prices = { ...zeroModulePrices(), CORE: 1000, ATTENDANCE: 500, FEES: 700 };
    const estimate = billingMonthly({
      activeStudents: 7,
      modulePrices: prices,
      minimumPaisa: 20_000,
      pkg: null,
      // EXAMS on at ৳0: no line; FEES off: none.
      modules: ['ATTENDANCE', 'EXAMS'],
    });
    expect(estimate.lines).toEqual([
      { kind: 'MODULE', module: 'CORE', students: 7, unitPaisa: 1000, amountPaisa: 7000 },
      { kind: 'MODULE', module: 'ATTENDANCE', students: 7, unitPaisa: 500, amountPaisa: 3500 },
      { kind: 'MINIMUM', module: null, students: null, unitPaisa: 9500, amountPaisa: 9500 },
    ]);
    expect(estimate.totalPaisa).toBe(20_000);
    // Above the minimum: no MINIMUM line.
    expect(
      billingMonthly({
        activeStudents: 30,
        modulePrices: prices,
        minimumPaisa: 20_000,
        pkg: null,
        modules: ['ATTENDANCE'],
      }),
    ).toMatchObject({ totalPaisa: 45_000 });
  });

  it('a module whose required module is off is not billed (SS-2b.10)', () => {
    const prices = { ...zeroModulePrices(), CORE: 1000, FEES: 300, ONLINE_PAYMENTS: 400 };
    const alone = billingMonthly({
      activeStudents: 2,
      modulePrices: prices,
      minimumPaisa: 0,
      pkg: null,
      modules: ['ONLINE_PAYMENTS'],
    });
    expect(alone.lines.map((l) => l.module)).toEqual(['CORE']);
    const both = billingMonthly({
      activeStudents: 2,
      modulePrices: prices,
      minimumPaisa: 0,
      pkg: null,
      modules: ['ONLINE_PAYMENTS', 'FEES'],
    });
    expect(both.lines.map((l) => l.module)).toEqual(['CORE', 'FEES', 'ONLINE_PAYMENTS']);
  });

  it('a package: the band of the active students, each module on outside it per student, no minimum', () => {
    const pkg = {
      modules: ['ATTENDANCE', 'FEES'],
      bands: [
        { upToStudents: 50, pricePaisa: 40_000 },
        { upToStudents: null, pricePaisa: 70_000 },
      ],
    };
    const prices = { ...zeroModulePrices(), CORE: 1000, FEES: 500, LIBRARY: 200 };
    const small = billingMonthly({
      activeStudents: 50,
      modulePrices: prices,
      minimumPaisa: 99_999,
      pkg,
      modules: ['LIBRARY', 'FEES'],
    });
    expect(small.lines).toEqual([
      { kind: 'PACKAGE', module: null, students: 50, unitPaisa: 40_000, amountPaisa: 40_000 },
      { kind: 'MODULE', module: 'LIBRARY', students: 50, unitPaisa: 200, amountPaisa: 10_000 },
    ]);
    expect(small.totalPaisa).toBe(50_000);
    const large = billingMonthly({
      activeStudents: 51,
      modulePrices: prices,
      minimumPaisa: 0,
      pkg,
      modules: [],
    });
    expect(large.totalPaisa).toBe(70_000);
  });

  it('nothing priced: ৳0, no line (no invoice is issued)', () => {
    expect(
      billingMonthly({
        activeStudents: 10,
        modulePrices: zeroModulePrices(),
        minimumPaisa: 0,
        pkg: null,
        modules: ['FEES'],
      }),
    ).toEqual({ lines: [], totalPaisa: 0 });
  });
});

describe('billingFirstInvoice', () => {
  const prices = { ...zeroModulePrices(), CORE: 1000, ATTENDANCE: 500 };
  const month = billingMonthly({
    activeStudents: 7,
    modulePrices: prices,
    minimumPaisa: 20_000,
    pkg: null,
    modules: ['ATTENDANCE'],
  });

  it('a mid-month start: each line × its days ÷ the month’s, the minimum too (the plan’s example)', () => {
    // 20 to 31 January: 12 of 31 days.
    const first = billingFirstInvoice(month, '2027-01-20');
    expect([first.days, first.monthDays]).toEqual([12, 31]);
    expect(first.lines.map((l) => [l.kind, l.module, l.amountPaisa])).toEqual([
      ['MODULE', 'CORE', 2710], // 7000 × 12 ÷ 31 = 2709.68
      ['MODULE', 'ATTENDANCE', 1355], // 3500 × 12 ÷ 31 = 1354.84
      ['MINIMUM', null, 3677], // 9500 × 12 ÷ 31 = 3677.42
    ]);
    expect(first.totalPaisa).toBe(2710 + 1355 + 3677);
  });

  it('a leap February counts 29 days; a start on the 1st is the whole month', () => {
    const leap = billingFirstInvoice(month, '2028-02-15');
    expect([leap.days, leap.monthDays]).toEqual([15, 29]);
    expect(leap.lines[0]!.amountPaisa).toBe(3621); // 7000 × 15 ÷ 29 = 3620.69
    expect(billingFirstInvoice(month, '2027-02-15').monthDays).toBe(28);
    const whole = billingFirstInvoice(month, '2027-03-01');
    expect(whole.lines.map((l) => l.amountPaisa)).toEqual(month.lines.map((l) => l.amountPaisa));
    expect(whole.totalPaisa).toBe(20_000);
  });

  it('half a paisa rounds up, just below half rounds down', () => {
    const one = (amountPaisa: number, start: string) =>
      billingFirstInvoice(
        {
          lines: [{ kind: 'MINIMUM', module: null, students: null, unitPaisa: 0, amountPaisa }],
          totalPaisa: amountPaisa,
        },
        start,
      ).totalPaisa;
    expect(one(1001, '2027-04-16')).toBe(501); // 1001 × 15 ÷ 30 = 500.5
    expect(one(999, '2027-04-16')).toBe(500); // 499.5
    expect(one(1000, '2027-01-31')).toBe(32); // 32.26
    expect(one(0, '2027-01-31')).toBe(0);
  });
});

describe('billingPaid (SS-5a.14)', () => {
  it('reads what a month’s invoice paid for: its package and modules, the modules billed beside it or on their own', () => {
    expect(
      billingPaid(
        {
          pricing: 'PACKAGE',
          package: {
            id: 'p1',
            nameBn: 'ক',
            nameEn: 'A',
            modules: ['FEES', 'ATTENDANCE'],
            bands: [
              { up_to_students: 100, price_paisa: 50_000 },
              { up_to_students: null, price_paisa: 80_000 },
            ],
          },
          modules: { LIBRARY: 300 },
        },
        true,
      ),
    ).toEqual({
      packageId: 'p1',
      // The package as it was paid (the review of #215, round 2, S1): /billing offers it again
      // within the month at these bands.
      package: {
        id: 'p1',
        nameBn: 'ক',
        nameEn: 'A',
        modules: ['FEES', 'ATTENDANCE'],
        bands: [
          { upToStudents: 100, pricePaisa: 50_000 },
          { upToStudents: null, pricePaisa: 80_000 },
        ],
      },
      modules: ['ATTENDANCE', 'FEES', 'LIBRARY'],
      backFree: true,
    });
    expect(
      billingPaid(
        { pricing: 'PER_STUDENT', minimumPaisa: 0, modules: { CORE: 1000, EXAMS: 50 } },
        true,
      ),
    ).toEqual({ packageId: null, package: null, modules: ['EXAMS'], backFree: true });
    expect(billingPaid({ pricing: 'FLAT', flatPaisa: 100 }, true)).toEqual({
      packageId: null,
      package: null,
      modules: [],
      backFree: true,
    });
  });

  it('after a platform admin’s change since the month was settled: the package is not offered back as it was paid, and nothing is free to switch back (the review of #215, round 2, S1)', () => {
    expect(
      billingPaid(
        {
          pricing: 'PACKAGE',
          package: {
            id: 'p1',
            nameBn: 'ক',
            nameEn: 'A',
            modules: ['FEES'],
            bands: [{ up_to_students: null, price_paisa: 50_000 }],
          },
          modules: { LIBRARY: 300 },
        },
        false,
      ),
    ).toEqual({ packageId: 'p1', package: null, modules: ['FEES', 'LIBRARY'], backFree: false });
  });

  it('none for an invoice without a paid setting', () => {
    expect(billingPaid(null, true)).toBeNull();
    expect(billingPaid('x', true)).toBeNull();
    expect(billingPaid([], true)).toBeNull();
  });
});

describe('the subscription payload', () => {
  it('lists the modules once, in the modules’ order', () => {
    const payload = billingSubscriptionPayload({
      packageId: null,
      modules: new Set(['LIBRARY', 'ATTENDANCE', 'FEES']),
      version,
      offerVersion: version,
    });
    expect(payload).toEqual({
      packageId: null,
      modules: ['ATTENDANCE', 'FEES', 'LIBRARY'],
      version,
      offerVersion: version,
    });
    expect(billingSubscriptionSchema.safeParse(payload).success).toBe(true);
  });

  it('refuses CORE, an unknown or repeated module, a package id that is no uuid, and a bad version', () => {
    const base = { packageId: null, modules: [], version, offerVersion: version };
    for (const bad of [
      { ...base, modules: ['CORE'] },
      { ...base, modules: ['NOPE'] },
      { ...base, modules: ['FEES', 'FEES'] },
      { ...base, packageId: 'not-a-uuid' },
      { ...base, version: 'x' },
      { ...base, offerVersion: 'A'.repeat(32) },
      { ...base, extra: true },
    ]) {
      expect(billingSubscriptionSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

// billing.ts is zod-free (the browser loads it): it orders the lines by its own list, which must
// be PRICED_MODULES' order (the database's `module_key`).
it('bills the modules in PRICED_MODULES’ order', () => {
  expect([...BILLED_MODULES]).toEqual([...PRICED_MODULES]);
});
