import {
  ASSET_CONDITIONS,
  ASSET_LIMITS,
  ASSET_STATUSES,
  isAcquiredOnInRange,
  isNextServiceInRange,
  isSerialNo,
  normalizeSerialNo,
  toAsciiDigits,
  type AssetCondition,
  type AssetDetail,
  type AssetNamed,
  type AssetStatus,
  type IsoDate,
  type PersonRef,
} from '@jantrik/shared';
import type { PillTone } from '@/components/kit/pill';
import type { Locale } from '@/i18n/config';
import { displayName } from '@/lib/names';

// The asset register's web helpers (phase 2 item 6, docs/assets.md): no React here.

/** Every asset query starts with this key (a write invalidates them all). */
export const ASSETS_KEY = 'assets';

export const CONDITION_TONE: Record<AssetCondition, PillTone> = {
  GOOD: 'success',
  FAIR: 'info',
  POOR: 'warning',
  BROKEN: 'destructive',
};

export const STATUS_TONE: Record<AssetStatus, PillTone> = {
  IN_USE: 'success',
  IN_STORE: 'neutral',
  IN_REPAIR: 'warning',
  LOST: 'destructive',
  DISPOSED: 'neutral',
};

/** A category's or location's name in the UI language ("" for none). */
export const named = (item: AssetNamed | null | undefined, locale: Locale): string =>
  item ? displayName(item.nameBn, item.nameEn, locale) : '';

/** A person's name: Bangla script in the Bangla UI when set. */
export const personName = (p: PersonRef | null | undefined, locale: Locale): string =>
  p ? (locale === 'bn' ? (p.nameBn ?? p.name) : p.name) || '—' : '';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The list's filters (in the page's address), each one the API takes. */
/**
 * The list's query for the API from the page's address: only well-formed values pass (a hand-made
 * address never turns into a 400): `q` up to 100 characters, ids as UUIDs (category, location,
 * custodian), condition and status
 * from their lists, and `ids` (a selection's labels) as up to 200 UUIDs.
 */
export function assetQuery(params: URLSearchParams): URLSearchParams {
  const out = new URLSearchParams();
  const q = params.get('q')?.trim();
  if (q) out.set('q', [...q].slice(0, 100).join(''));
  for (const key of ['categoryId', 'locationId', 'custodianUserId'] as const) {
    const v = params.get(key);
    if (v && UUID.test(v)) out.set(key, v.toLowerCase());
  }
  const condition = params.get('condition');
  if (condition && (ASSET_CONDITIONS as readonly string[]).includes(condition)) {
    out.set('condition', condition);
  }
  const status = params.get('status');
  if (status && (ASSET_STATUSES as readonly string[]).includes(status)) out.set('status', status);
  const ids = [
    ...new Set(
      (params.get('ids') ?? '')
        .toLowerCase()
        .split(',')
        .filter((id) => UUID.test(id)),
    ),
  ].slice(0, ASSET_LIMITS.ids);
  if (ids.length) out.set('ids', ids.join(','));
  return out;
}

/** The labels of some assets: `/assets/labels?ids=…` (at most 200 ids, the rest left out). */
export const labelsHref = (ids: readonly string[]): string =>
  `/assets/labels?${assetQuery(new URLSearchParams({ ids: ids.join(',') }))}`;

/** Labels on an A4 sheet: 3 across, 8 down (70 × 37 mm), as the library's. */
export const LABELS_PER_SHEET = 24;

/**
 * The label sheets to print: `skip` places already used on the first sheet stay empty, then the
 * labels in order; the last sheet is filled up with empty places.
 */
export function labelSheets<T>(labels: readonly T[], skip = 0): (T | null)[][] {
  const start = Math.min(Math.max(0, Math.trunc(skip) || 0), LABELS_PER_SHEET - 1);
  const slots: (T | null)[] = [
    ...Array.from({ length: start }, () => null),
    ...labels.slice(0, ASSET_LIMITS.labels),
  ];
  const sheets: (T | null)[][] = [];
  for (let i = 0; i < slots.length; i += LABELS_PER_SHEET) {
    const sheet = slots.slice(i, i + LABELS_PER_SHEET);
    while (sheet.length < LABELS_PER_SHEET) sheet.push(null);
    sheets.push(sheet);
  }
  return sheets;
}

/** A whole number typed with ASCII or Bangla digits, or null. */
export function typedCount(v: string): number | null {
  const s = toAsciiDigits(v.trim());
  if (!/^[0-9]{1,6}$/.test(s)) return null;
  return Number(s);
}

/** The asset form's fields, as typed. */
export interface AssetForm {
  name: string;
  categoryId: string;
  locationId: string;
  brandModel: string;
  serialNo: string;
  acquiredOn: string;
  custodianUserId: string;
  note: string;
  condition: AssetCondition;
  status: AssetStatus;
  nextServiceOn: string;
}

export const EMPTY_ASSET_FORM: AssetForm = {
  name: '',
  categoryId: '',
  locationId: '',
  brandModel: '',
  serialNo: '',
  acquiredOn: '',
  custodianUserId: '',
  note: '',
  condition: 'GOOD',
  status: 'IN_USE',
  nextServiceOn: '',
};

/** An asset's fields in the form. */
export const assetFormOf = (d: AssetDetail): AssetForm => ({
  name: d.name,
  categoryId: d.category?.id ?? '',
  locationId: d.location?.id ?? '',
  brandModel: d.brandModel ?? '',
  serialNo: d.serialNo ?? '',
  acquiredOn: d.acquiredOn ?? '',
  custodianUserId: d.custodian?.id ?? '',
  note: d.note ?? '',
  condition: d.condition,
  status: d.status,
  nextServiceOn: d.nextServiceOn ?? '',
});

/** The form as the API takes it: empty fields as null, the serial number in ASCII. */
export function assetBody(f: AssetForm): Record<string, string | null> {
  const text = (v: string) => v.trim() || null;
  return {
    name: f.name.trim(),
    categoryId: f.categoryId || null,
    locationId: f.locationId || null,
    brandModel: text(f.brandModel),
    serialNo: normalizeSerialNo(f.serialNo),
    acquiredOn: f.acquiredOn || null,
    custodianUserId: f.custodianUserId || null,
    note: f.note.replace(/\r\n?/g, '\n').trim() || null,
    condition: f.condition,
    status: f.status,
    nextServiceOn: f.nextServiceOn || null,
  };
}

/** Only the fields changed (an edit sends those and the asset's `updatedAt`); null for none. */
export function assetEdits(was: AssetForm, now: AssetForm): Record<string, string | null> | null {
  const a = assetBody(was);
  const b = assetBody(now);
  const out: Record<string, string | null> = {};
  for (const key of Object.keys(b)) if (a[key] !== b[key]) out[key] = b[key] ?? null;
  return Object.keys(out).length ? out : null;
}

export type AssetFormProblem = 'required' | 'serial' | 'future' | 'acquiredRange' | 'serviceRange';

/** What is wrong with the form, by field (the API checks again). */
export function assetProblems(
  f: AssetForm,
  today: IsoDate,
): Partial<Record<keyof AssetForm, AssetFormProblem>> {
  const out: Partial<Record<keyof AssetForm, AssetFormProblem>> = {};
  if (!f.name.trim()) out.name = 'required';
  const serial = normalizeSerialNo(f.serialNo);
  if (serial !== null && !isSerialNo(serial)) out.serialNo = 'serial';
  if (f.acquiredOn && !isAcquiredOnInRange(f.acquiredOn)) out.acquiredOn = 'acquiredRange';
  else if (f.acquiredOn && f.acquiredOn > today) out.acquiredOn = 'future';
  // The CHECKs' bounds (a typed year like 0202 or 2150 is a typo, never a 500).
  if (f.nextServiceOn && !isNextServiceInRange(f.nextServiceOn)) {
    out.nextServiceOn = 'serviceRange';
  }
  return out;
}
