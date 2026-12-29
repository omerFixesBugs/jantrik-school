import { describe, expect, it } from 'vitest';
import { BILLED_MODULES, billingMonthly, billingSubscriptionPayload } from './billing.js';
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
