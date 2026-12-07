/**
 * The boarding bazar ledger (build program item 8, docs/boarding.md → The bazar ledger): the
 * kitchen's daily bazar and expense entries with photos of the shop's memo. Pure rules shared by
 * the API, the web app, the seed and the tests; the request schemas are in bazar-schema.ts (the
 * browser never loads zod). Dates are the institute's calendar dates (Asia/Dhaka, the server's
 * today); money is integer paisa. The ledger does not post into the books (BZ-1).
 */
import { kitchenCount, type MealKind } from './boarding.js';
import { addDays, type IsoDate } from './dates.js';
import type { PersonRef } from './attendance.js';
import { addMonths } from './format.js';

/** What an entry was for (BZ-4): a fixed list, in the order screens and totals show it. */
export const BAZAR_CATEGORIES = ['BAZAR', 'FUEL', 'STAFF', 'UTENSILS', 'OTHER'] as const;
export type BazarCategory = (typeof BAZAR_CATEGORIES)[number];

/** How it was paid (BZ-7). Cash first: most bazar is paid in cash. No shop credit. */
export const BAZAR_METHODS = ['CASH', 'BKASH', 'NAGAD', 'BANK', 'OTHER'] as const;
export type BazarMethod = (typeof BAZAR_METHODS)[number];

export type BazarEntryStatus = 'ACTIVE' | 'VOID';

/** One entry's amount: 1 paisa to ৳10 lakh (BZ-6; the database CHECK has the same numbers). */
export const BAZAR_MAX_PAISA = 100_000_000;
/** Memo photos per entry (BZ-10; the database's position 1–4). */
export const BAZAR_MAX_PHOTOS = 4;
/** Text limits (the database CHECKs): what was bought, the shop, the buyer's name, the note. */
export const BAZAR_LIMITS = {
  items: 500,
  shop: 100,
  buyerName: 100,
  note: 300,
  reasonMin: 3,
  reasonMax: 500,
} as const;

/** A YYYY-MM month's first and last day. */
export function monthBounds(month: string): { from: IsoDate; to: IsoDate } {
  const from = `${month}-01` as IsoDate;
  return { from, to: addDays(`${addMonths(month, 1)}-01` as IsoDate, -1) };
}

/**
 * The days an entry may be dated (BZ-3): from the 1st of the previous month to today, in the
 * institute's calendar. On 7 December: 1 November to 7 December.
 */
export function bazarWindow(today: IsoDate): { from: IsoDate; to: IsoDate } {
  return { from: `${addMonths(today.slice(0, 7), -1)}-01` as IsoDate, to: today };
}

export type BazarDateProblem = 'FUTURE_DATE' | 'TOO_OLD';

/** Why an entry may not be dated `date` (null: it may). */
export function bazarDateProblem(date: IsoDate, today: IsoDate): BazarDateProblem | null {
  if (date > today) return 'FUTURE_DATE';
  if (date < bazarWindow(today).from) return 'TOO_OLD';
  return null;
}

export type BazarChangeProblem = 'ALREADY_VOID' | 'ENTRY_CLOSED' | 'NOT_OWN_ENTRY';

/**
 * Why this person may not void an entry or add a memo photo to it (null: they may; BZ-2, BZ-9,
 * BZ-10). OWNER/ADMIN (`manages`): any live entry dated inside the window. An accountant: only
 * their own, on the day they recorded it (`recordedOn`: the API's today when it was written, kept
 * on the entry, BZ-16).
 */
export function bazarChangeProblem(input: {
  entry: { status: BazarEntryStatus; spentOn: IsoDate; recordedById: string; recordedOn: IsoDate };
  today: IsoDate;
  me: string;
  manages: boolean;
}): BazarChangeProblem | null {
  const { entry, today } = input;
  if (entry.status === 'VOID') return 'ALREADY_VOID';
  if (input.manages) return entry.spentOn < bazarWindow(today).from ? 'ENTRY_CLOSED' : null;
  if (entry.recordedById !== input.me) return 'NOT_OWN_ENTRY';
  return entry.recordedOn === today ? null : 'ENTRY_CLOSED';
}

/** What the totals need of an entry. */
export interface BazarAmount {
  spentOn: IsoDate;
  category: BazarCategory;
  amountPaisa: number;
  status: BazarEntryStatus;
}

export interface BazarCategoryTotal {
  category: BazarCategory;
  totalPaisa: number;
  count: number;
}

export interface BazarTotals {
  /** Live entries only: a voided entry counts in no total (BZ-9). */
  totalPaisa: number;
  count: number;
  /** Every category in the fixed order, 0 where nothing was spent. */
  byCategory: BazarCategoryTotal[];
  voidCount: number;
}

/** The live entries' total, count and categories, and how many were voided. */
export function bazarTotals(entries: readonly BazarAmount[]): BazarTotals {
  const live = entries.filter((e) => e.status === 'ACTIVE');
  return {
    totalPaisa: live.reduce((n, e) => n + e.amountPaisa, 0),
    count: live.length,
    byCategory: BAZAR_CATEGORIES.map((category) => {
      const of = live.filter((e) => e.category === category);
      return { category, totalPaisa: of.reduce((n, e) => n + e.amountPaisa, 0), count: of.length };
    }),
    voidCount: entries.length - live.length,
  };
}

export interface BazarDayTotal {
  date: IsoDate;
  totalPaisa: number;
  count: number;
}

/** Every day of a YYYY-MM month with its live total and count (days without entries are 0). */
export function bazarMonthDays(month: string, entries: readonly BazarAmount[]): BazarDayTotal[] {
  const { from, to } = monthBounds(month);
  const out: BazarDayTotal[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const live = entries.filter((e) => e.spentOn === d && e.status === 'ACTIVE');
    out.push({
      date: d,
      totalPaisa: live.reduce((n, e) => n + e.amountPaisa, 0),
      count: live.length,
    });
  }
  return out;
}

/**
 * The month's meals by the kitchen count (BZ-13): for each day of the month up to `through`, the
 * members of a plan with each meal less their absences (`kitchenCount`), summed. These are meals
 * planned, not meals served, so the screens show the count beside the month's total as
 * information only and never divide the money by it (no cost per meal: the matrix's "later").
 */
export function monthMealCount(input: {
  month: string;
  through: IsoDate;
  plans: readonly { id: string; meals: readonly MealKind[] }[];
  members: readonly { studentId: string; planId: string; from: IsoDate; to: IsoDate | null }[];
  absences: readonly { studentId: string; date: IsoDate; meal: MealKind }[];
}): number {
  const { from, to } = monthBounds(input.month);
  const last = input.through < to ? input.through : to;
  let total = 0;
  for (let d = from; d <= last; d = addDays(d, 1)) {
    const day = d;
    total += kitchenCount({
      date: day,
      plans: input.plans,
      members: input.members,
      absences: input.absences.filter((a) => a.date === day),
    }).reduce((n, m) => n + m.count, 0);
  }
  return total;
}

// ─────────────────────────── Response shapes ───────────────────────────

export interface BazarPhotoView {
  id: string;
  /** The stored file's id: the image cache's key. */
  fileId: string;
  position: number;
  width: number;
  height: number;
  sizeBytes: number;
}

export interface BazarEntryView {
  id: string;
  spentOn: IsoDate;
  category: BazarCategory;
  items: string;
  amountPaisa: number;
  method: BazarMethod;
  reference: string | null;
  /** A staff member (`userId`) or a typed name (`userId` null). */
  buyer: { userId: string | null; name: string; nameBn: string | null };
  shopName: string | null;
  note: string | null;
  status: BazarEntryStatus;
  void: { at: string; reason: string; by: PersonRef } | null;
  recordedBy: PersonRef;
  /** When it was recorded; the institute's day it was recorded (the API's today then, BZ-16). */
  recordedAt: string;
  recordedOn: IsoDate;
  photos: BazarPhotoView[];
  /** Whether the caller may void it or add a photo now (bazarChangeProblem). */
  canChange: boolean;
  /** POST /boarding/bazar/entries: true when a retry got the entry it first made. */
  replayed?: boolean;
}

export interface BazarDayView {
  date: IsoDate;
  today: IsoDate;
  window: { from: IsoDate; to: IsoDate };
  entries: BazarEntryView[];
  totals: BazarTotals;
  /** OWNER/ADMIN: may void any entry in the window (the screen offers it). */
  manages: boolean;
}

/** The institute as the printed ledger carries it (as documents print it). */
export interface BazarPrintHeader {
  name: string;
  nameBn: string | null;
  nameEn: string | null;
  addressBn: string | null;
  addressEn: string | null;
  phone: string | null;
  headTitleBn: string | null;
  headTitleEn: string | null;
  logoFileId: string | null;
}

export interface BazarMonthView {
  month: string;
  today: IsoDate;
  window: { from: IsoDate; to: IsoDate };
  totals: BazarTotals;
  days: BazarDayTotal[];
  /** Every entry of the month, voided ones too, by day then as recorded. */
  entries: BazarEntryView[];
  /**
   * The kitchen count's planned meals over the month's days up to today (BZ-13, information only);
   * null with no meal plan.
   */
  meals: { count: number; through: IsoDate } | null;
  header: BazarPrintHeader;
}

export interface BazarBuyer {
  userId: string;
  name: string;
  nameBn: string | null;
}
