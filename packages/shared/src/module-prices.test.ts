import { describe, expect, it } from 'vitest';
import {
  PLATFORM_MODULES,
  PRICED_MODULES,
  modulePricesSchema,
  platformCreateInstituteSchema,
  platformModulePricesSchema,
  platformMonthlyMinimumSchema,
  platformSetPlanSchema,
  zeroModulePrices,
} from './platform.js';
import { MODULE_NEEDS, modulesNotBilled } from './self-serve.js';

// Self-serve step 2b (docs/plans/self-serve-saas.md → "4a as built: prices and the minimum (2b)"):
// a price for every module, the monthly minimum, and the list's prices. No price is written in
// code: everything starts at 0.

const plan = {
  planName: 'Standard',
  pricing: 'PER_STUDENT',
  trialEndsOn: null,
  billingStartsOn: null,
} as const;

describe('module prices', () => {
  it('cover CORE first, then every platform module, and start at 0', () => {
    expect(PRICED_MODULES).toEqual(['CORE', ...PLATFORM_MODULES]);
    const zero = zeroModulePrices();
    expect(Object.keys(zero)).toEqual([...PRICED_MODULES]);
    expect(Object.values(zero).every((p) => p === 0)).toBe(true);
  });

  it('the plan: the prices and the minimum are required, for a flat plan too; the four fields before 2b are refused', () => {
    // A platform tab still on the build before step 2b sends corePaisa…examsPaisa and no
    // modulePrices: refused, never saved as every price at 0 (review round 1 of #209).
    const prices = { ...zeroModulePrices(), CORE: 1000 };
    const full = { ...plan, modulePrices: prices, minimumPaisa: 0 };
    expect(platformSetPlanSchema.safeParse(full).success).toBe(true);
    expect(platformSetPlanSchema.safeParse({ ...full, pricing: 'FLAT' }).success).toBe(true);
    const { modulePrices: _prices, ...noPrices } = full;
    const { minimumPaisa: _minimum, ...noMinimum } = full;
    const old = { corePaisa: 1000, attendancePaisa: 500, feesPaisa: 0, examsPaisa: 0 };
    for (const bad of [
      plan,
      noPrices,
      noMinimum,
      { ...noPrices, pricing: 'FLAT', flatPaisa: 500_000 },
      { ...plan, ...old },
      { ...full, ...old },
      { ...full, corePaisa: 1000 },
    ]) {
      expect(platformSetPlanSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    // The new institute's plan says the same.
    const institute = {
      name: 'নতুন বিদ্যালয়',
      slug: 'new-school',
      instituteTypeKey: 'NCTB_SCHOOL_BN',
      owner: { phone: '01712345678', name: 'Owner' },
    };
    const newPlan = { planName: 'Standard', pricing: 'PER_STUDENT' } as const;
    expect(
      platformCreateInstituteSchema.safeParse({
        ...institute,
        plan: { ...newPlan, modulePrices: prices, minimumPaisa: 0 },
      }).success,
    ).toBe(true);
    for (const bad of [
      newPlan,
      { ...newPlan, minimumPaisa: 0 },
      { ...newPlan, modulePrices: prices },
      { ...newPlan, modulePrices: prices, minimumPaisa: 0, attendancePaisa: 500 },
    ]) {
      expect(
        platformCreateInstituteSchema.safeParse({ ...institute, plan: bad }).success,
        JSON.stringify(bad),
      ).toBe(false);
    }
  });

  it('the plan: a price for every module, whole paisa from ৳0 to ৳10,00,000', () => {
    const prices = { ...zeroModulePrices(), CORE: 1000, HIFZ: 250, ONLINE_PAYMENTS: 100_000_000 };
    const parsed = platformSetPlanSchema.parse({ ...plan, modulePrices: prices, minimumPaisa: 5 });
    expect(parsed.modulePrices).toEqual(prices);
    expect(parsed.minimumPaisa).toBe(5);
    // A missing key, an unknown one, a fraction, a negative or too large a price: refused.
    const { HIFZ: _hifz, ...missing } = prices;
    for (const bad of [
      missing,
      { ...prices, NOT_A_MODULE: 0 },
      { ...prices, CORE: 10.5 },
      { ...prices, FEES: -1 },
      { ...prices, FEES: 100_000_001 },
    ]) {
      expect(
        platformSetPlanSchema.safeParse({ ...plan, modulePrices: bad, minimumPaisa: 0 }).success,
      ).toBe(false);
    }
    expect(modulePricesSchema.safeParse(prices).success).toBe(true);
    for (const minimumPaisa of [-1, 100_000_001, 1.5]) {
      expect(
        platformSetPlanSchema.safeParse({ ...plan, modulePrices: prices, minimumPaisa }).success,
      ).toBe(false);
    }
  });

  it('the list: any modules at once, never none; the minimum in range', () => {
    expect(platformModulePricesSchema.parse({ prices: { FEES: 300 } })).toEqual({
      prices: { FEES: 300 },
    });
    expect(platformModulePricesSchema.safeParse({ prices: {} }).success).toBe(false);
    expect(platformModulePricesSchema.safeParse({ prices: { NOT_A_MODULE: 1 } }).success).toBe(
      false,
    );
    expect(platformModulePricesSchema.safeParse({ prices: { CORE: 0.5 } }).success).toBe(false);
    expect(platformMonthlyMinimumSchema.parse({ monthlyMinimumPaisa: 0 })).toEqual({
      monthlyMinimumPaisa: 0,
    });
    expect(platformMonthlyMinimumSchema.safeParse({ monthlyMinimumPaisa: -1 }).success).toBe(false);
  });

  it('a module on while the module it needs is off is not billed (the owner, 28 Dec 2026)', () => {
    expect(MODULE_NEEDS).toEqual({ ONLINE_PAYMENTS: 'FEES', ADMISSION_CRM: 'ADMISSION' });
    expect(modulesNotBilled([])).toEqual([]);
    expect(modulesNotBilled(['FEES', 'ONLINE_PAYMENTS', 'ADMISSION', 'ADMISSION_CRM'])).toEqual([]);
    // The required module alone is fine; the one that needs it, alone, is not billed.
    expect(modulesNotBilled(['FEES', 'ADMISSION'])).toEqual([]);
    expect(modulesNotBilled(['ONLINE_PAYMENTS', 'ATTENDANCE', 'ADMISSION_CRM'])).toEqual([
      { module: 'ADMISSION_CRM', needs: 'ADMISSION' },
      { module: 'ONLINE_PAYMENTS', needs: 'FEES' },
    ]);
    expect(modulesNotBilled(['CORE', 'ADMISSION', 'ADMISSION_CRM', 'ONLINE_PAYMENTS'])).toEqual([
      { module: 'ONLINE_PAYMENTS', needs: 'FEES' },
    ]);
  });
});
