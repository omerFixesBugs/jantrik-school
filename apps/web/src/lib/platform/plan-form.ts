import {
  PRICED_MODULES,
  type PlanPricing,
  type PlatformModule,
  type PlatformModulePrice,
  type PlatformPackage,
  type PlatformPackageBand,
  type PlatformPlanInput,
  type PlatformSubscription,
  type PlatformSubscriptionPackage,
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
  pricing: PlanPricing;
  /** Per active student a month, for every module (CORE first): self-serve step 2b. */
  modulePrices: Record<PricedModule, string>;
  minimum: string;
  flat: string;
  /** The package chosen (self-serve step 2c): a list package's id or the institute's own; null: none. */
  packageId: string | null;
  /**
   * The list package's updatedAt when it is to be copied on save (a package other than the
   * institute's, or "Use the list package"); null keeps the institute's copy as it is.
   */
  packageListUpdatedAt: string | null;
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
  packageId: null,
  packageListUpdatedAt: null,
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
  packageId: s.package?.id ?? null,
  packageListUpdatedAt: null,
  cycle: s.cycle,
  yearlyDiscountPercent: String(s.yearlyDiscountPercent),
  dueDays: String(s.dueDays),
});

/**
 * The price fields of the pricing not chosen: kept and sent, but not on screen. A package plan
 * shows the module prices (a module outside the package is billed by them, SS-2c.6).
 */
export const hiddenPricePaths = (form: PlanForm): string[] =>
  form.pricing === 'FLAT'
    ? [...PRICED_MODULES.map((m) => `plan.modulePrices.${m}`), 'plan.minimumPaisa']
    : form.pricing === 'PACKAGE'
      ? ['plan.minimumPaisa', 'plan.flatPaisa']
      : ['plan.flatPaisa'];

/** The pricing a hidden price field belongs to (to name it when one is not right). */
export const pricingOfPath = (path: string): PlanPricing =>
  path === 'plan.flatPaisa' ? 'FLAT' : 'PER_STUDENT';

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
  const onPackage = form.pricing === 'PACKAGE';
  if (onPackage && !form.packageId) invalid.add('plan.packageId');
  return {
    planName: form.planName.trim(),
    pricing: form.pricing,
    modulePrices,
    minimumPaisa,
    flatPaisa,
    // Another pricing keeps the institute's package as it is (SS-2c.4): nothing is copied.
    packageId: onPackage ? form.packageId : null,
    packageListUpdatedAt: onPackage ? form.packageListUpdatedAt : null,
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

// ─────────────────────────── The plan's package (self-serve step 2c) ───────────────────────────

/** A package as the plan form shows it: the list's, or the institute's copy. */
export type PackageShown = Pick<
  PlatformSubscriptionPackage,
  'id' | 'nameBn' | 'nameEn' | 'bands'
> & {
  modules: readonly PlatformModule[];
};

/**
 * The packages to choose from (SS-2c.4): those on sale, in the list's order, and the institute's
 * own (`current`) when it is not among them (off sale since). `listed`: whether the list still has
 * it (then "Use the list package" can copy it again).
 */
export function packageChoices(
  list: readonly PlatformPackage[],
  current: PlatformSubscriptionPackage | null,
): { id: string; nameBn: string; nameEn: string; current: boolean; onSale: boolean }[] {
  const onSale = list.filter((p) => p.onSale);
  const choices = onSale.map((p) => ({
    id: p.id,
    nameBn: p.nameBn,
    nameEn: p.nameEn,
    current: p.id === current?.id,
    onSale: true,
  }));
  if (current && !onSale.some((p) => p.id === current.id)) {
    choices.unshift({ ...current, current: true, onSale: false });
  }
  return choices;
}

/**
 * The form after a package is chosen: the institute's own keeps its copy (no list time); any
 * other is copied from the list as the form shows it (its updatedAt, else 409 STALE on save).
 */
export function choosePackage(
  form: PlanForm,
  id: string | null,
  list: readonly PlatformPackage[],
  current: PlatformSubscriptionPackage | null,
): PlanForm {
  if (!id) return { ...form, packageId: null, packageListUpdatedAt: null };
  if (id === current?.id) return { ...form, packageId: id, packageListUpdatedAt: null };
  return {
    ...form,
    packageId: id,
    packageListUpdatedAt: list.find((p) => p.id === id)?.updatedAt ?? null,
  };
}

/** "Use the list package": the institute's own package copied again, as the list has it now. */
export function withListPackage(form: PlanForm, list: readonly PlatformPackage[]): PlanForm {
  const listed = list.find((p) => p.id === form.packageId);
  return listed ? { ...form, packageListUpdatedAt: listed.updatedAt } : form;
}

/**
 * The package the plan will have once saved: the list's when it is copied, else the institute's
 * copy; null when none is chosen (or the list has not loaded yet).
 */
export function packageShown(
  form: PlanForm,
  list: readonly PlatformPackage[] | undefined,
  current: PlatformSubscriptionPackage | null,
): PackageShown | null {
  if (!form.packageId) return null;
  if (form.packageListUpdatedAt === null && form.packageId === current?.id) return current;
  return list?.find((p) => p.id === form.packageId) ?? null;
}

/**
 * The modules a plan's package covers, none billed apart (SS-2c.6): CORE, always included, then
 * the package's own; none outside PACKAGE pricing. `shown`: the package the plan will have
 * (`packageShown`), null before one is chosen.
 */
export function modulesInPackage(
  form: PlanForm,
  shown: Pick<PackageShown, 'modules'> | null,
): ReadonlySet<string> {
  if (form.pricing !== 'PACKAGE') return new Set();
  return new Set<string>(['CORE', ...(shown?.modules ?? [])]);
}

/** A band's range: from (0 for the first band, else the band below's count + 1) to its count. */
export function bandRanges(
  bands: readonly PlatformPackageBand[],
): { from: number; to: number | null; pricePaisa: number }[] {
  return bands.map((b, i) => ({
    from: i === 0 ? 0 : (bands[i - 1]!.upToStudents ?? 0) + 1,
    to: b.upToStudents,
    pricePaisa: b.pricePaisa,
  }));
}
