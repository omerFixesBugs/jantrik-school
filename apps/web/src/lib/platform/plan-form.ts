import {
  PRICED_MODULES,
  type PlatformModulePrice,
  type PlatformPlanInput,
  type PlatformSubscription,
  type PricedModule,
} from '@jantrik/shared';

// The platform's money as typed, and the plan form's state (self-serve step 2b): plain TypeScript
// the plan dialog, the new-institute form and /platform/settings share, unit-tested on its own.

/** "120.50" (taka, as typed) → 12050 paisa; null when empty or not a number. */
export function takaToPaisa(value: string): number | null {
  const v = value.trim();
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(v)) return null;
  return Math.round(Number(v) * 100);
}

export const paisaToTaka = (paisa: number): string =>
  paisa % 100 === 0 ? String(paisa / 100) : (paisa / 100).toFixed(2);

/** The most a price or the minimum may be: ৳10,00,000 (the API's and the database's limit). */
export const MAX_PRICE_PAISA = 100_000_000;

/** A price as typed: '' is ৳0; null when it is not an amount from ৳0 to ৳10,00,000. */
export function priceOf(raw: string): number | null {
  if (raw.trim() === '') return 0;
  const paisa = takaToPaisa(raw);
  return paisa !== null && paisa <= MAX_PRICE_PAISA ? paisa : null;
}

/** A plan as typed (taka amounts and numbers as text). */
export interface PlanForm {
  planName: string;
  pricing: 'PER_STUDENT' | 'FLAT';
  /** Per active student a month, for every module (CORE first): self-serve step 2b. */
  modulePrices: Record<PricedModule, string>;
  minimum: string;
  flat: string;
  cycle: 'MONTHLY' | 'YEARLY';
  yearlyDiscountPercent: string;
  dueDays: string;
}

export const pricesAs = (price: (m: PricedModule) => string) =>
  Object.fromEntries(PRICED_MODULES.map((m) => [m, price(m)])) as Record<PricedModule, string>;

export const newPlanForm = (): PlanForm => ({
  planName: 'Standard',
  pricing: 'PER_STUDENT',
  modulePrices: pricesAs(() => ''),
  minimum: '',
  flat: '',
  cycle: 'MONTHLY',
  yearlyDiscountPercent: '0',
  dueDays: '10',
});

export const planFormOf = (s: PlatformSubscription): PlanForm => ({
  planName: s.planName ?? 'Standard',
  pricing: s.pricing,
  modulePrices: pricesAs((m) => paisaToTaka(s.modulePrices[m] ?? 0)),
  minimum: paisaToTaka(s.minimumPaisa),
  flat: paisaToTaka(s.flatPaisa),
  cycle: s.cycle,
  yearlyDiscountPercent: String(s.yearlyDiscountPercent),
  dueDays: String(s.dueDays),
});

/** The price fields of the pricing not chosen: kept and sent, but not on screen. */
export const hiddenPricePaths = (form: PlanForm): string[] =>
  form.pricing === 'FLAT'
    ? [...PRICED_MODULES.map((m) => `plan.modulePrices.${m}`), 'plan.minimumPaisa']
    : ['plan.flatPaisa'];

/**
 * The plan to send; adds the paths of fields that are not right (`plan.<field>`, the API's paths
 * too, e.g. `plan.modulePrices.CORE`) to `invalid`. Every module's price, the minimum and the flat
 * price are sent whichever pricing is chosen (the API requires the prices and the minimum), so
 * saving a flat plan keeps the per-student prices and the other way round (review round 1 of
 * #209). A price of the pricing not chosen is checked too (`hiddenPricePaths`).
 */
export function planFromForm(form: PlanForm, invalid: Set<string>): PlatformPlanInput {
  if (!form.planName.trim()) invalid.add('plan.planName');
  const price = (raw: string, path: string) => {
    const paisa = priceOf(raw);
    if (paisa === null) invalid.add(path);
    return paisa ?? 0;
  };
  const modulePrices = Object.fromEntries(
    PRICED_MODULES.map((m) => [m, price(form.modulePrices[m], `plan.modulePrices.${m}`)]),
  ) as Record<PricedModule, number>;
  const minimumPaisa = price(form.minimum, 'plan.minimumPaisa');
  const flatPaisa = price(form.flat, 'plan.flatPaisa');
  const discount = Number(form.yearlyDiscountPercent);
  if (!Number.isInteger(discount) || discount < 0 || discount > 100) {
    invalid.add('plan.yearlyDiscountPercent');
  }
  const due = Number(form.dueDays);
  if (!Number.isInteger(due) || due < 1 || due > 90) invalid.add('plan.dueDays');
  return {
    planName: form.planName.trim(),
    pricing: form.pricing,
    modulePrices,
    minimumPaisa,
    flatPaisa,
    cycle: form.cycle,
    yearlyDiscountPercent: form.cycle === 'YEARLY' ? discount : 0,
    dueDays: due,
  };
}

/** The list prices as loaded into /platform/settings' inputs: paisa by module. */
export const listPricesLoaded = (
  prices: readonly PlatformModulePrice[],
): Partial<Record<PricedModule, number>> =>
  Object.fromEntries(prices.map((p) => [p.module, p.unitPaisa]));

/** The same prices as the inputs show them (taka). */
export const listPriceInputs = (
  prices: readonly PlatformModulePrice[],
): Partial<Record<PricedModule, string>> =>
  Object.fromEntries(prices.map((p) => [p.module, paisaToTaka(p.unitPaisa)]));

/**
 * What a save of the list sends: only the prices typed differently from those the inputs were
 * loaded with (`loaded`, never the page's latest copy of the list), so a price another admin
 * changed meanwhile is not sent back as it was (review round 1 of #209). `invalid`: the modules
 * whose input is not an amount from ৳0 to ৳10,00,000.
 */
export function listPriceChanges(
  loaded: Partial<Record<PricedModule, number>>,
  typed: Partial<Record<PricedModule, string>>,
): { changed: Partial<Record<PricedModule, number>>; invalid: PricedModule[] } {
  const changed: Partial<Record<PricedModule, number>> = {};
  const invalid: PricedModule[] = [];
  for (const m of PRICED_MODULES) {
    if (!(m in loaded)) continue;
    const paisa = priceOf(typed[m] ?? '');
    if (paisa === null) invalid.push(m);
    else if (paisa !== loaded[m]) changed[m] = paisa;
  }
  return { changed, invalid };
}
