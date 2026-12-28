import {
  platformSetPlanSchema,
  zeroModulePrices,
  type PlatformPackage,
  type PlatformSubscription,
  type PlatformSubscriptionPackage,
} from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import {
  bandRanges,
  choosePackage,
  hiddenPricePaths,
  packageChoices,
  packageShown,
  withListPackage,
  listPriceChanges,
  listPriceInputs,
  listPricesLoaded,
  modulesInPackage,
  newPlanForm,
  planFormOf,
  planFromForm,
  priceOf,
} from './plan-form';

// The platform's plan form (self-serve step 2b): what it sends for a plan. The API requires every
// module's price and the minimum, for a flat plan too, so saving a flat plan never wipes the
// institute's per-student prices (review round 1 of #209).

const subscription = (over: Partial<PlatformSubscription> = {}): PlatformSubscription => ({
  planName: 'Standard',
  pricing: 'PER_STUDENT',
  modulePrices: { ...zeroModulePrices(), CORE: 1000, FEES: 350, HIFZ: 250 },
  minimumPaisa: 4000,
  flatPaisa: 0,
  package: null,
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

describe('the list prices on /platform/settings', () => {
  const loaded = { CORE: 1000, FEES: 0, HIFZ: 250 };
  const typed = (over: Record<string, string> = {}) => ({
    CORE: '10',
    FEES: '0',
    HIFZ: '2.50',
    ...over,
  });

  it('sends only the prices typed differently from those the inputs were loaded with', () => {
    expect(listPriceChanges(loaded, typed())).toEqual({ changed: {}, invalid: [] });
    expect(listPriceChanges(loaded, typed({ CORE: '12', HIFZ: '' }))).toEqual({
      changed: { CORE: 1200, HIFZ: 0 },
      invalid: [],
    });
    expect(listPriceChanges(loaded, typed({ FEES: 'x', HIFZ: '10000000.01' }))).toEqual({
      changed: {},
      invalid: ['FEES', 'HIFZ'],
    });
  });

  it('never sends a price another admin changed meanwhile', () => {
    // Admin A loaded FEES at ৳0; admin B then set it to ৳300 (the page's query now says 300).
    // A changes only CORE: FEES is compared with what A's inputs were loaded with, so it is not
    // sent, and B's price stays.
    expect(listPriceChanges(loaded, typed({ CORE: '11' }))).toEqual({
      changed: { CORE: 1100 },
      invalid: [],
    });
  });

  it('after a save the inputs are the answer’s prices', () => {
    const answer = [
      { module: 'CORE' as const, unitPaisa: 1100, updatedAt: null, updatedBy: null },
      { module: 'FEES' as const, unitPaisa: 30_000, updatedAt: null, updatedBy: null },
    ];
    expect(listPricesLoaded(answer)).toEqual({ CORE: 1100, FEES: 30_000 });
    expect(listPriceInputs(answer)).toEqual({ CORE: '11', FEES: '300' });
  });
});

// Self-serve step 2c (SS-2c.4): the plan's package. The tests' own packages: no package is written
// in code.
describe('the plan’s package', () => {
  const listed = (id: string, over: Partial<PlatformPackage> = {}): PlatformPackage => ({
    id,
    nameBn: `প্যাকেজ ${id}`,
    nameEn: `Package ${id}`,
    modules: ['ATTENDANCE'],
    onSale: true,
    sortOrder: 0,
    bands: [
      { upToStudents: 100, pricePaisa: 100_000 },
      { upToStudents: null, pricePaisa: 200_000 },
    ],
    institutes: 0,
    createdAt: '2026-12-01T00:00:00.000000+00:00',
    updatedAt: `2026-12-28T10:00:00.12345${id.length}+00:00`,
    updatedBy: 'Admin',
    ...over,
  });
  const list = [listed('a'), listed('b', { onSale: false }), listed('c')];
  const copy: PlatformSubscriptionPackage = {
    id: 'b',
    nameBn: 'পুরনো',
    nameEn: 'Old copy',
    modules: ['FEES'],
    bands: [{ upToStudents: null, pricePaisa: 50_000 }],
  };
  const onPackage = planFormOf(subscription({ pricing: 'PACKAGE', package: copy }));

  it('loads the institute’s package as kept: nothing copied unless asked', () => {
    expect(onPackage).toMatchObject({ packageId: 'b', packageListUpdatedAt: null });
    expect(newPlanForm()).toMatchObject({ packageId: null, packageListUpdatedAt: null });
    const invalid = new Set<string>();
    const plan = planFromForm(onPackage, invalid);
    expect(invalid.size).toBe(0);
    expect(plan).toMatchObject({ pricing: 'PACKAGE', packageId: 'b', packageListUpdatedAt: null });
    // Module prices stay shown (a module outside the package is billed by them); the minimum not.
    expect(hiddenPricePaths(onPackage)).toEqual(['plan.minimumPaisa', 'plan.flatPaisa']);
  });

  it('offers the packages on sale, and the institute’s own while it is off sale', () => {
    expect(packageChoices(list, null).map((c) => c.id)).toEqual(['a', 'c']);
    expect(packageChoices(list, copy).map((c) => [c.id, c.current, c.onSale])).toEqual([
      ['b', true, false],
      ['a', false, true],
      ['c', false, true],
    ]);
    // On sale: listed once, as the current one.
    expect(packageChoices(list, { ...copy, id: 'a' }).map((c) => [c.id, c.current])).toEqual([
      ['a', true],
      ['c', false],
    ]);
  });

  it('another package is copied from the list as shown; the institute’s own keeps its copy', () => {
    const other = choosePackage(onPackage, 'c', list, copy);
    expect(other).toMatchObject({ packageId: 'c', packageListUpdatedAt: list[2]!.updatedAt });
    expect(packageShown(other, list, copy)?.nameEn).toBe('Package c');
    const back = choosePackage(other, 'b', list, copy);
    expect(back).toMatchObject({ packageId: 'b', packageListUpdatedAt: null });
    expect(packageShown(back, list, copy)).toBe(copy);
    // "Use the list package": the list's version, off sale or not.
    const refreshed = withListPackage(back, list);
    expect(refreshed.packageListUpdatedAt).toBe(list[1]!.updatedAt);
    expect(packageShown(refreshed, list, copy)?.nameEn).toBe('Package b');
    // Not in the list (it cannot be, a package is never deleted): nothing changes.
    expect(withListPackage({ ...back, packageId: 'gone' }, list).packageListUpdatedAt).toBeNull();
    expect(choosePackage(other, null, list, copy)).toMatchObject({ packageId: null });
  });

  it('PACKAGE needs a package; another pricing sends none, keeping the institute’s', () => {
    const invalid = new Set<string>();
    planFromForm({ ...newPlanForm(), pricing: 'PACKAGE' }, invalid);
    expect([...invalid]).toEqual(['plan.packageId']);
    const chosen = choosePackage(onPackage, 'c', list, copy);
    const perStudent = planFromForm({ ...chosen, pricing: 'PER_STUDENT' }, new Set());
    expect(perStudent).toMatchObject({ packageId: null, packageListUpdatedAt: null });
    expect(send(perStudent).success).toBe(true);
    const plan = planFromForm(chosen, new Set());
    expect(send({ ...plan, packageId: '8d0f3c1e-6a59-4b8e-9d65-2f4a5b6c7d8e' }).success).toBe(true);
  });

  it('a package plan covers CORE and the package’s modules: none of them is billed apart', () => {
    // CORE is always in a package (SS-2c.6), so its price is never billed beside one.
    expect([...modulesInPackage(onPackage, copy)]).toEqual(['CORE', 'FEES']);
    // No package chosen yet: CORE still.
    expect([...modulesInPackage({ ...newPlanForm(), pricing: 'PACKAGE' }, null)]).toEqual([
      'CORE',
    ]);
    // Per student or flat: no package, everything is billed by its own price.
    expect([...modulesInPackage({ ...onPackage, pricing: 'PER_STUDENT' }, copy)]).toEqual([]);
    expect([...modulesInPackage({ ...onPackage, pricing: 'FLAT' }, copy)]).toEqual([]);
  });

  it('band ranges: from 0, then the band below’s count + 1; the open band last', () => {
    expect(bandRanges(list[0]!.bands)).toEqual([
      { from: 0, to: 100, pricePaisa: 100_000 },
      { from: 101, to: null, pricePaisa: 200_000 },
    ]);
    expect(bandRanges([{ upToStudents: null, pricePaisa: 0 }])).toEqual([
      { from: 0, to: null, pricePaisa: 0 },
    ]);
  });
});
