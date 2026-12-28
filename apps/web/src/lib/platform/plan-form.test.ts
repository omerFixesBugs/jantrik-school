import {
  platformSetPlanSchema,
  zeroModulePrices,
  type PlatformSubscription,
} from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { newPlanForm, planFormOf, planFromForm, priceOf } from './plan-form';

// The platform's plan form (self-serve step 2b): what it sends for a plan. The API requires every
// module's price and the minimum, for a flat plan too, so saving a flat plan never wipes the
// institute's per-student prices (review round 1 of #209).

const subscription = (over: Partial<PlatformSubscription> = {}): PlatformSubscription => ({
  planName: 'Standard',
  pricing: 'PER_STUDENT',
  modulePrices: { ...zeroModulePrices(), CORE: 1000, FEES: 350, HIFZ: 250 },
  minimumPaisa: 4000,
  flatPaisa: 0,
  cycle: 'MONTHLY',
  yearlyDiscountPercent: 0,
  dueDays: 10,
  trialEndsOn: null,
  studentLimit: null,
  smsDailyCap: null,
  billingStartsOn: null,
  ...over,
});
const send = (plan: ReturnType<typeof planFromForm>) =>
  platformSetPlanSchema.safeParse({ ...plan, trialEndsOn: null, billingStartsOn: null });

describe('the plan form', () => {
  it('sends every module’s price and the minimum', () => {
    const invalid = new Set<string>();
    const plan = planFromForm(planFormOf(subscription()), invalid);
    expect(invalid.size).toBe(0);
    expect(plan).toMatchObject({
      pricing: 'PER_STUDENT',
      modulePrices: subscription().modulePrices,
      minimumPaisa: 4000,
    });
    expect(send(plan).success).toBe(true);
  });

  it('a flat plan sends the prices and the minimum it was loaded with, so they are kept', () => {
    const form = { ...planFormOf(subscription()), pricing: 'FLAT' as const, flat: '5000' };
    const invalid = new Set<string>();
    const plan = planFromForm(form, invalid);
    expect(invalid.size).toBe(0);
    expect(plan).toMatchObject({
      pricing: 'FLAT',
      flatPaisa: 500_000,
      modulePrices: subscription().modulePrices,
      minimumPaisa: 4000,
    });
    expect(send(plan).success).toBe(true);
  });

  it('a new flat plan sends every price at ৳0 and no minimum', () => {
    const invalid = new Set<string>();
    const plan = planFromForm({ ...newPlanForm(), pricing: 'FLAT', flat: '100' }, invalid);
    expect(invalid.size).toBe(0);
    expect(plan).toMatchObject({ modulePrices: zeroModulePrices(), minimumPaisa: 0 });
    expect(send(plan).success).toBe(true);
  });

  it('marks a price that is not an amount, per module', () => {
    const form = planFormOf(subscription());
    const invalid = new Set<string>();
    planFromForm({ ...form, modulePrices: { ...form.modulePrices, FEES: 'abc' } }, invalid);
    expect([...invalid]).toEqual(['plan.modulePrices.FEES']);
    expect(priceOf('')).toBe(0);
    expect(priceOf('10000000.01')).toBeNull();
  });
});
