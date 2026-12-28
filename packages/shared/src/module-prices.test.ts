import { describe, expect, it } from 'vitest';
import {
  PLATFORM_MODULES,
  PRICED_MODULES,
  modulePricesSchema,
  platformModulePricesSchema,
  platformMonthlyMinimumSchema,
  platformSetPlanSchema,
  zeroModulePrices,
} from './platform.js';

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

  it('the plan: prices left out are all 0, and so is the minimum', () => {
    const parsed = platformSetPlanSchema.parse(plan);
    expect(parsed.modulePrices).toEqual(zeroModulePrices());
    expect(parsed.minimumPaisa).toBe(0);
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
      expect(platformSetPlanSchema.safeParse({ ...plan, modulePrices: bad }).success).toBe(false);
    }
    expect(modulePricesSchema.safeParse(prices).success).toBe(true);
    for (const minimumPaisa of [-1, 100_000_001, 1.5]) {
      expect(platformSetPlanSchema.safeParse({ ...plan, minimumPaisa }).success).toBe(false);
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
});
