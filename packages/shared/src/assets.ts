import type { PersonRef } from './attendance.js';
import { addDays, type IsoDate } from './dates.js';
import { toAsciiDigits } from './digits.js';

// The asset register (phase 2 item 6, docs/plans/phase2.md → P2-6, docs/assets.md): the things an
// institute owns, each with a tag code printed as a QR label, where it is, its condition and
// status, who looks after it, and a log of notes, problems, service and changes. No money. No zod
// here (the browser imports it); the request schemas are in assets-schema.ts.

// ───────────────────────────── Kinds and limits ─────────────────────────────

/** An asset's condition (P2-6.3). */
export const ASSET_CONDITIONS = ['GOOD', 'FAIR', 'POOR', 'BROKEN'] as const;
export type AssetCondition = (typeof ASSET_CONDITIONS)[number];

/** An asset's status (P2-6.3). LOST and DISPOSED are kept, never deleted. */
export const ASSET_STATUSES = ['IN_USE', 'IN_STORE', 'IN_REPAIR', 'LOST', 'DISPOSED'] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

/** Not on hand: left out of the counts by category, location and condition, and of service due. */
export const ASSET_OFF_HAND: readonly AssetStatus[] = ['LOST', 'DISPOSED'];
export const isOnHand = (status: AssetStatus): boolean => !ASSET_OFF_HAND.includes(status);

/**
 * A log entry's kind (P2-6.6). People write the first five; an edit of the location, condition,
 * status or custodian writes CHANGE; closing a problem writes RESOLVED.
 */
export const ASSET_LOG_KINDS = [
  'NOTE',
  'PROBLEM',
  'INSPECTION',
  'SERVICE',
  'REPAIR',
  'CHANGE',
  'RESOLVED',
] as const;
export type AssetLogKind = (typeof ASSET_LOG_KINDS)[number];

/** The kinds a person writes. */
export const ASSET_WRITTEN_KINDS = ['NOTE', 'PROBLEM', 'INSPECTION', 'SERVICE', 'REPAIR'] as const;
export type AssetWrittenKind = (typeof ASSET_WRITTEN_KINDS)[number];

/** What every staff role may write (P2-6.2); the rest are OWNER/ADMIN's. */
export const ASSET_STAFF_KINDS: readonly AssetWrittenKind[] = ['NOTE', 'PROBLEM'];

/** The fields whose change writes a CHANGE entry (P2-6.6), in the order the log shows them. */
export const ASSET_TRACKED_FIELDS = ['location', 'condition', 'status', 'custodian'] as const;
export type AssetTrackedField = (typeof ASSET_TRACKED_FIELDS)[number];

/** Limits; each matches a CHECK on the asset tables (or is the API's own rule). */
export const ASSET_LIMITS = {
  name: 120,
  brandModel: 120,
  serialNo: 60,
  note: 1000,
  logNote: 1000,
  listName: 60,
  categories: 50,
  locations: 300,
  /** A tag code, typed or numbered (the CHECK). */
  tagCode: 18,
  tagPrefix: 8,
  /** Assets added at once (P2-6.5). */
  atOnce: 200,
  /** A log entry's day at most this many days back (P2-6.6). */
  backdateDays: 60,
  /** "Service due": the next service within this many days, or overdue (P2-6.6). */
  serviceDueDays: 7,
  /** Rows of the list on screen, and of the service-due and problem lists (P2-6.7). */
  listRows: 500,
  /** Rows of the CSV (P2-6.7). */
  csvRows: 5000,
  /** Log entries on an asset's page, newest first. */
  logEntries: 200,
  /** Assets chosen by id at once (the labels' address). */
  ids: 200,
  /** Labels printed at once. */
  labels: 480,
  /** The day an asset came: on or after this (the CHECK `assets_acquired_on`). */
  acquiredFrom: '1900-01-01',
  /** The next service: within these days (the CHECK `assets_next_service_on`). */
  serviceFrom: '2000-01-01',
  serviceTo: '2100-12-31',
} as const;

/** A date the asset CHECKs take for the day it came (not after today is the API's own rule). */
export const isAcquiredOnInRange = (on: string): boolean => on >= ASSET_LIMITS.acquiredFrom;

/** A next service day the asset CHECKs take. */
export const isNextServiceInRange = (on: string): boolean =>
  on >= ASSET_LIMITS.serviceFrom && on <= ASSET_LIMITS.serviceTo;

/** The tag prefix an institute starts with (P2-6.4), until OWNER/ADMIN save their own. */
export const ASSET_DEFAULT_TAG_PREFIX = 'A';

/** The categories an institute starts with (P2-6.3), in this order; its own list from then on. */
export const DEFAULT_ASSET_CATEGORIES: readonly { nameBn: string; nameEn: string }[] = [
  { nameBn: 'আসবাবপত্র', nameEn: 'Furniture' },
  { nameBn: 'ইলেকট্রনিক্স', nameEn: 'Electronics' },
  { nameBn: 'কম্পিউটার ও আইটি', nameEn: 'Computers and IT' },
  { nameBn: 'ল্যাবের সরঞ্জাম', nameEn: 'Lab equipment' },
  { nameBn: 'খেলাধুলার সরঞ্জাম', nameEn: 'Sports' },
  { nameBn: 'অন্যান্য', nameEn: 'Other' },
];

/** The words the CSV uses (the web's messages match). */
export const ASSET_CONDITION_LABELS: Readonly<Record<AssetCondition, { bn: string; en: string }>> =
  {
    GOOD: { bn: 'ভালো', en: 'Good' },
    FAIR: { bn: 'মোটামুটি', en: 'Fair' },
    POOR: { bn: 'খারাপ', en: 'Poor' },
    BROKEN: { bn: 'অচল', en: 'Broken' },
  };

export const ASSET_STATUS_LABELS: Readonly<Record<AssetStatus, { bn: string; en: string }>> = {
  IN_USE: { bn: 'ব্যবহারে', en: 'In use' },
  IN_STORE: { bn: 'স্টোরে', en: 'In store' },
  IN_REPAIR: { bn: 'মেরামতে', en: 'In repair' },
  LOST: { bn: 'হারানো', en: 'Lost' },
  DISPOSED: { bn: 'বাতিল', en: 'Disposed' },
};

// ───────────────────────────── Tags ─────────────────────────────

const TAG = /^[A-Z0-9][A-Z0-9.-]{0,17}$/;

/**
 * A tag code as typed, scanned or read from the QR's address (P2-6.4): Bangla digits to ASCII,
 * trimmed, upper case; null when it is not one (the CHECK's pattern: letters, digits, `-` and
 * `.`, at most 18, no `/`).
 */
export function normalizeAssetTag(raw: string): string | null {
  const v = toAsciiDigits(raw).trim().toUpperCase();
  return TAG.test(v) ? v : null;
}

/** The counter's number `n` with the institute's prefix: `A-000123` (just digits with no prefix). */
export function assetTag(prefix: string, n: number): string {
  const digits = String(n).padStart(6, '0');
  return prefix ? `${prefix}-${digits}` : digits;
}

/** The in-app address a tag's QR holds (P2-6.4): no tenant, no secret; a tag needs no escaping. */
export const assetTagPath = (tagCode: string): string => `/assets/tag/${tagCode}`;

/**
 * A serial number as typed (P2-6.3): Bangla digits to ASCII, trimmed; null when empty. Anything
 * else than printable ASCII is refused by the schema (`invalid_serial`).
 */
export function normalizeSerialNo(raw: string): string | null {
  const v = toAsciiDigits(raw).trim();
  return v || null;
}

/** Printable ASCII, no space at either end, at most 60 (the CHECK). */
export const isSerialNo = (v: string): boolean => /^[!-~]([ -~]{0,58}[!-~])?$/.test(v);

// ───────────────────────────── The rules ─────────────────────────────

/**
 * A log entry's day (P2-6.6): today or up to `backdateDays` earlier, never ahead; null when fine.
 */
export function logDateProblem(on: IsoDate, today: IsoDate): 'LOG_DATE' | null {
  return on > today || on < addDays(today, -ASSET_LIMITS.backdateDays) ? 'LOG_DATE' : null;
}

/** Where the next service stands (P2-6.6): overdue, due within the window, or neither. */
export function serviceState(
  nextServiceOn: IsoDate | null,
  today: IsoDate,
): 'OVERDUE' | 'DUE' | null {
  if (!nextServiceOn) return null;
  if (nextServiceOn < today) return 'OVERDUE';
  return nextServiceOn <= addDays(today, ASSET_LIMITS.serviceDueDays) ? 'DUE' : null;
}

/** The tracked values of an asset, as stored (ids, enum codes). */
export interface AssetTracked {
  locationId: string | null;
  condition: AssetCondition;
  status: AssetStatus;
  custodianUserId: string | null;
}

/** A CHANGE entry's `changes` as stored: `{ field: { from, to } }` (ids and codes). */
export type AssetStoredChanges = Partial<
  Record<AssetTrackedField, { from: string | null; to: string | null }>
>;

const TRACKED_KEY: Record<AssetTrackedField, keyof AssetTracked> = {
  location: 'locationId',
  condition: 'condition',
  status: 'status',
  custodian: 'custodianUserId',
};

/** What an edit changed of the tracked fields (P2-6.6), or null when none. */
export function assetChanges(before: AssetTracked, after: AssetTracked): AssetStoredChanges | null {
  const out: AssetStoredChanges = {};
  for (const field of ASSET_TRACKED_FIELDS) {
    const key = TRACKED_KEY[field];
    if (before[key] !== after[key]) out[field] = { from: before[key], to: after[key] };
  }
  return Object.keys(out).length ? out : null;
}

// ───────────────────────────── The API's shapes ─────────────────────────────

export interface AssetNamed {
  id: string;
  nameBn: string;
  nameEn: string | null;
}

/** GET /assets/access: what the signed-in person may do here (P2-6.2). */
export interface AssetAccess {
  /** OWNER/ADMIN: everything; others find, view and add a note or a problem. */
  manage: boolean;
  /** The institute's calendar day (the forms' date limits). */
  today: IsoDate;
}

/** A category or location in its list (GET /assets/categories, /assets/locations). */
export interface AssetListNameView extends AssetNamed {
  sortOrder: number;
  isActive: boolean;
  /** Sent back with a rename or a switch (409 STALE if older). */
  updatedAt: string;
}

/** GET /assets/custodians: active staff with a staff profile. */
export interface AssetStaffOption {
  userId: string;
  name: string;
  nameBn: string | null;
}

/** GET /assets/settings (OWNER/ADMIN). */
export interface AssetSettingsView {
  tagPrefix: string;
  /** The next auto tag. */
  nextTagCode: string;
  /** Null until OWNER/ADMIN first save. */
  updatedAt: string | null;
}

/** One asset in the list. */
export interface AssetListItem {
  id: string;
  tagCode: string;
  name: string;
  category: AssetNamed | null;
  location: AssetNamed | null;
  brandModel: string | null;
  serialNo: string | null;
  custodian: PersonRef | null;
  condition: AssetCondition;
  status: AssetStatus;
  nextServiceOn: IsoDate | null;
  /** Open PROBLEM entries. */
  openProblems: number;
}

/** GET /assets: the register, filtered; at most `listRows`. */
export interface AssetList {
  today: IsoDate;
  items: AssetListItem[];
  /** Every asset the filters match. */
  total: number;
  /** More matched than the list holds. */
  truncated: boolean;
}

/** One change in a CHANGE entry, with the names as they are now. */
export type AssetChangeView =
  | { field: 'location'; from: AssetNamed | null; to: AssetNamed | null }
  | { field: 'custodian'; from: PersonRef | null; to: PersonRef | null }
  | { field: 'condition'; from: AssetCondition; to: AssetCondition }
  | { field: 'status'; from: AssetStatus; to: AssetStatus };

/** One line of an asset's log. */
export interface AssetLogEntryView {
  id: string;
  kind: AssetLogKind;
  happenedOn: IsoDate;
  by: PersonRef;
  /** When it was written. */
  at: string;
  note: string | null;
  /** CHANGE: what changed. */
  changes: AssetChangeView[] | null;
  /** RESOLVED: the problem it closed. */
  problemId: string | null;
  /** PROBLEM: closed, by whom and when (null while open). */
  closedAt: string | null;
  closedBy: PersonRef | null;
}

/** GET /assets/:id. */
export interface AssetDetail extends AssetListItem {
  acquiredOn: IsoDate | null;
  note: string | null;
  createdBy: PersonRef;
  createdAt: string;
  /** Sent back with an edit (409 STALE if older). */
  updatedAt: string;
  /** Newest first: the newest `logEntries` at most. */
  log: AssetLogEntryView[];
  logTotal: number;
  /**
   * The open problems, the oldest first (at most `listRows`; `openProblems` counts them all),
   * whatever their place in the log: a busy asset's old problem is listed too.
   */
  problems: AssetLogEntryView[];
  today: IsoDate;
}

/** POST /assets: the assets made, in tag order. */
export interface AssetCreated {
  assets: { id: string; tagCode: string }[];
}

/** GET /assets/tag/:code: the asset a scanned label names, in the signed-in institute. */
export interface AssetTagLookup {
  id: string;
  tagCode: string;
}

/** A count by one list (the summary). */
export interface AssetCountRow {
  /** Null: none given. */
  item: AssetNamed | null;
  count: number;
}

/** GET /assets/summary (P2-6.7). */
export interface AssetSummary {
  today: IsoDate;
  /** Every asset, LOST and DISPOSED included. */
  total: number;
  /** Not LOST or DISPOSED. */
  onHand: number;
  byStatus: Record<AssetStatus, number>;
  /** On hand. */
  byCondition: Record<AssetCondition, number>;
  byCategory: AssetCountRow[];
  byLocation: AssetCountRow[];
  /** On hand, the next service within the window (not overdue). */
  serviceDue: number;
  /** On hand, the next service past. */
  serviceOverdue: number;
  openProblems: number;
}

/** GET /assets/service-due: on hand, due within the window or overdue, the earliest first. */
export interface AssetServiceDue {
  today: IsoDate;
  rows: AssetListItem[];
  truncated: boolean;
}

/** An open problem (GET /assets/problems). */
export interface AssetProblemRow {
  id: string;
  asset: { id: string; tagCode: string; name: string; location: AssetNamed | null };
  happenedOn: IsoDate;
  note: string;
  by: PersonRef;
  at: string;
}

export interface AssetProblems {
  today: IsoDate;
  rows: AssetProblemRow[];
  truncated: boolean;
}

/**
 * GET /assets/labels (the list's filters, or `ids`): the assets to label, in tag order, and the
 * institute's short name.
 */
export interface AssetLabels {
  institute: string;
  labels: { id: string; tagCode: string; name: string }[];
  truncated: boolean;
}

/** The empty count of every status and condition (the summary's start). */
export const emptyAssetStatusCounts = (): Record<AssetStatus, number> => ({
  IN_USE: 0,
  IN_STORE: 0,
  IN_REPAIR: 0,
  LOST: 0,
  DISPOSED: 0,
});

export const emptyAssetConditionCounts = (): Record<AssetCondition, number> => ({
  GOOD: 0,
  FAIR: 0,
  POOR: 0,
  BROKEN: 0,
});
