import {
  PACKAGE_MAX_BANDS,
  PACKAGE_MAX_STUDENTS,
  PLATFORM_MODULES,
  type PlatformCreatePackageInput,
  type PlatformModule,
  type PlatformPackage,
} from '@jantrik/shared';
import { paisaToTaka, priceOf } from './plan-form';

// The package form on /platform/packages (self-serve step 2c, SS-2c.2 and SS-2c.3): plain
// TypeScript, unit-tested on its own. No package or price is written here: a new package starts
// with empty names, no modules and one open band the admin prices.

/** A band as typed: the last one is the open band (its count is not asked). */
export interface BandRow {
  upTo: string;
  price: string;
}

export interface PackageForm {
  nameBn: string;
  nameEn: string;
  modules: PlatformModule[];
  bands: BandRow[];
  onSale: boolean;
}

export const newPackageForm = (): PackageForm => ({
  nameBn: '',
  nameEn: '',
  modules: [],
  bands: [{ upTo: '', price: '' }],
  onSale: false,
});

export const packageFormOf = (p: PlatformPackage): PackageForm => ({
  nameBn: p.nameBn,
  nameEn: p.nameEn,
  modules: [...p.modules],
  bands: p.bands.map((b) => ({
    upTo: b.upToStudents === null ? '' : String(b.upToStudents),
    price: paisaToTaka(b.pricePaisa),
  })),
  onSale: p.onSale,
});

/** A module ticked or not; kept in the list's order (the database's too). */
export function toggleModule(form: PackageForm, m: PlatformModule, on: boolean): PackageForm {
  const next = new Set(form.modules);
  if (on) next.add(m);
  else next.delete(m);
  return { ...form, modules: PLATFORM_MODULES.filter((x) => next.has(x)) };
}

/** A band added above the open band (at most 20). */
export function addBand(form: PackageForm): PackageForm {
  if (form.bands.length >= PACKAGE_MAX_BANDS) return form;
  const open = form.bands.at(-1)!;
  return { ...form, bands: [...form.bands.slice(0, -1), { upTo: '', price: '' }, open] };
}

/** A band taken out; the open band stays (the last row is always it). */
export function removeBand(form: PackageForm, i: number): PackageForm {
  if (i >= form.bands.length - 1) return form;
  return { ...form, bands: form.bands.filter((_, n) => n !== i) };
}

/**
 * The package to send; adds the paths of the fields that are not right (`nameBn`, `nameEn`,
 * `bands.<i>.upToStudents`, `bands.<i>.pricePaisa`: the API's paths too) to `invalid`. A count
 * is a whole number of students from 1 to 1,000,000, each above the one before; the last band is
 * open. A price is ৳0 to ৳10,00,000, typed: one left empty is not right (a forgotten price would
 * make a free band, which every institute put on the package copies); 0 typed is ৳0.
 */
export function packageFromForm(
  form: PackageForm,
  invalid: Set<string>,
): Required<PlatformCreatePackageInput> {
  const nameBn = form.nameBn.trim();
  const nameEn = form.nameEn.trim();
  if (!nameBn || nameBn.length > 60) invalid.add('nameBn');
  if (!nameEn || nameEn.length > 60) invalid.add('nameEn');
  const last = form.bands.length - 1;
  let before = 0;
  const bands = form.bands.map((row, i) => {
    const price = row.price.trim() === '' ? null : priceOf(row.price);
    if (price === null) invalid.add(`bands.${i}.pricePaisa`);
    if (i === last) return { upToStudents: null, pricePaisa: price ?? 0 };
    const count = /^\d{1,7}$/.test(row.upTo.trim()) ? Number(row.upTo.trim()) : NaN;
    if (!(count >= 1 && count <= PACKAGE_MAX_STUDENTS && count > before)) {
      invalid.add(`bands.${i}.upToStudents`);
    } else {
      before = count;
    }
    return { upToStudents: Number.isNaN(count) ? 0 : count, pricePaisa: price ?? 0 };
  });
  return { nameBn, nameEn, modules: form.modules, bands, onSale: form.onSale };
}
