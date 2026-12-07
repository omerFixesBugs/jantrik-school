/**
 * Monthly chanda (build program item 6, docs/donations.md → Monthly chanda): regular donors'
 * pledges, their dues, and how a payment is spread over the months. Rules shared by the API, the
 * web app, the seed and the tests. Months are Asia/Dhaka calendar months as `YYYY-MM` (the
 * database stores the 1st). Money is integer paisa. The database holds the same rules itself
 * (migration 20261207400000_donor_chanda: `donor_pledge_month_amount`, the allocation and term
 * triggers); these functions mirror them for screens and tests.
 */
import type { IsoDate } from './dates.js';
import { toAsciiDigits } from './digits.js';
import { addMonths } from './format.js';

/** A calendar month, `YYYY-MM`. */
export type Month = string;

/** How far ahead a payment may run (DC-9): this month and 12 more. */
export const ADVANCE_MONTHS = 12;
/** A pledge's first month: at most this many months before or after the current month (DC-6). */
export const PLEDGE_FIRST_MONTH_SPAN = 12;
/** A donor-wise report covers at most 12 months (DC-17). */
export const REPORT_MAX_MONTHS = 12;
/** A paper receipt book holds at most 1 000 leaves (DC-12). */
export const BOOK_MAX_LEAVES = 1_000;
/** Receipts printed together at most (DC-16). */
export const BATCH_MAX_RECEIPTS = 200;
/** The month's list: at most this many months back, and ahead (DC-21). */
export const MONTH_LIST_PAST = 24;
export const MONTH_LIST_AHEAD = 12;

/** One version of a pledge from a month on: an amount, or paused (`null`). */
export interface PledgeTermInput {
  version: number;
  fromMonth: Month;
  amountPaisa: number | null;
}

/** What the month rules need of a pledge. */
export interface PledgeShape {
  firstMonth: Month;
  /** The last month it asks for; `null`: open-ended. */
  lastMonth: Month | null;
  terms: readonly PledgeTermInput[];
}

/** What was paid towards each month (live donations only), in paisa. */
export type MonthPaid = ReadonlyMap<Month, number>;

// ─────────────────────────── Months ───────────────────────────

/** The month of a date. */
export const monthOfDate = (date: IsoDate): Month => date.slice(0, 7);

/** The 1st of a month (as the database stores it). */
export const monthStartDate = (month: Month): IsoDate => `${month}-01`;

/** Months from `a` to `b` (negative when `b` is before `a`). */
export function monthsBetween(a: Month, b: Month): number {
  const [ay, am] = a.split('-').map(Number) as [number, number];
  const [by, bm] = b.split('-').map(Number) as [number, number];
  return (by - ay) * 12 + (bm - am);
}

/** Every month from `from` to `to`, both included (none when `to` is before `from`). */
export function monthRange(from: Month, to: Month): Month[] {
  const n = monthsBetween(from, to);
  return n < 0 ? [] : Array.from({ length: n + 1 }, (_, i) => addMonths(from, i));
}

/** Months in a report period, both ends included (DC-17: at most REPORT_MAX_MONTHS). */
export const reportRangeMonths = (from: Month, to: Month): number => monthsBetween(from, to) + 1;

/**
 * The first month the pledge form proposes (DC-5): the month the pledge is made, so a pledge made
 * mid-month counts that month. The office may choose another (firstMonthBounds).
 */
export const defaultFirstMonth = (today: IsoDate): Month => monthOfDate(today);

/** The months the month's list may show (DC-21): 24 back to 12 ahead of the current month. */
export function monthListBounds(current: Month): { min: Month; max: Month } {
  return { min: addMonths(current, -MONTH_LIST_PAST), max: addMonths(current, MONTH_LIST_AHEAD) };
}

/** A pledge's first month: at most 12 months before or after the current month (DC-6). */
export function firstMonthBounds(current: Month): { min: Month; max: Month } {
  return {
    min: addMonths(current, -PLEDGE_FIRST_MONTH_SPAN),
    max: addMonths(current, PLEDGE_FIRST_MONTH_SPAN),
  };
}

/**
 * A pledge ended by mistake in the past continues as a new pledge (DC-31): from the month after its
 * last month, never more than 12 months back (DC-6).
 */
export function continuationFirstMonth(lastMonth: Month, current: Month): Month {
  const next = addMonths(lastMonth, 1);
  const { min } = firstMonthBounds(current);
  return next < min ? min : next;
}

/**
 * A change (amount, pause, resume) applies from a month on (DC-7): never a past month, never
 * before the first month, never after the last.
 */
export function termMonthBounds(
  p: Pick<PledgeShape, 'firstMonth' | 'lastMonth'>,
  current: Month,
): { min: Month; max: Month | null } {
  return { min: p.firstMonth > current ? p.firstMonth : current, max: p.lastMonth };
}

/**
 * Whether moving an end (DC-22) would make a past month ask again: an end moves later, or is
 * removed (opened again), only while the old last month is the month before the current one or
 * later. A pledge that ended earlier is not opened again: a new pledge starts from now.
 */
export function endChangeAsksPast(
  oldLast: Month | null,
  nextLast: Month | null,
  current: Month,
): boolean {
  const later = oldLast !== null && (nextLast === null || nextLast > oldLast);
  return later && oldLast < addMonths(current, -1);
}

/**
 * An end (DC-8): the last month is never before a month something was paid for, and at most the
 * month before the first (no months at all: a pledge made by mistake).
 */
export function endMonthBounds(
  p: Pick<PledgeShape, 'firstMonth'>,
  paid: MonthPaid,
): { min: Month } {
  let min = addMonths(p.firstMonth, -1);
  for (const [month, amount] of paid) if (amount > 0 && month > min) min = month;
  return { min };
}

// ─────────────────────────── Amounts and dues ───────────────────────────

/** The version in force for a month: the latest one whose `fromMonth` is not after it. */
function termFor(p: PledgeShape, month: Month): PledgeTermInput | null {
  let best: PledgeTermInput | null = null;
  for (const t of p.terms) {
    if (t.fromMonth <= month && (!best || t.version > best.version)) best = t;
  }
  return best;
}

/**
 * What a month asks (the SQL `donor_pledge_month_amount`): the latest version from that month on;
 * 0 when paused, before the first month or after the last.
 */
export function monthAmount(p: PledgeShape, month: Month): number {
  if (month < p.firstMonth || (p.lastMonth !== null && month > p.lastMonth)) return 0;
  return termFor(p, month)?.amountPaisa ?? 0;
}

/**
 * The amount in force now (`null`: paused), or the first month's for a pledge not started yet: what
 * the screens show as "৳500 a month", and what "resume" proposes when it is paused (the last
 * amount: currentAmount of the month before).
 */
export function currentAmount(p: PledgeShape, current: Month): number | null {
  const month = current < p.firstMonth ? p.firstMonth : current;
  return termFor(p, month)?.amountPaisa ?? null;
}

/** The latest amount ever set (what "resume" proposes). */
export function lastAmount(p: PledgeShape): number | null {
  let best: PledgeTermInput | null = null;
  for (const t of p.terms) {
    if (t.amountPaisa !== null && (!best || t.version > best.version)) best = t;
  }
  return best?.amountPaisa ?? null;
}

export interface PledgeMonthLine {
  month: Month;
  amountPaisa: number;
  paidPaisa: number;
  remainingPaisa: number;
}

/** Each month from `from` to `to`: what it asks, what was paid, what remains (never below 0). */
export function pledgeMonths(
  p: PledgeShape,
  paid: MonthPaid,
  from: Month,
  to: Month,
): PledgeMonthLine[] {
  return monthRange(from, to).map((month) => {
    const amountPaisa = monthAmount(p, month);
    const paidPaisa = paid.get(month) ?? 0;
    return { month, amountPaisa, paidPaisa, remainingPaisa: Math.max(0, amountPaisa - paidPaisa) };
  });
}

/** What a run of months asked, what was paid towards them, and what they still ask. */
export interface MonthsDues {
  /** What the months asked. */
  askedPaisa: number;
  /** What was paid towards those months. */
  paidPaisa: number;
  /** What they still ask: a reminder, never an invoice (DC-10). Never below 0. */
  duesPaisa: number;
  /** Months with something left. */
  monthsBehind: number;
}

export interface PledgeDues extends MonthsDues {
  /** Paid for months after the current one (an advance), shown apart. */
  aheadPaisa: number;
}

/**
 * The months `from`…`to` (both included) as one sum (DC-21): arithmetic per version (a version's
 * amount times its months), then each paid month, so a long run of months costs no more than a
 * short one. The same figures as adding pledgeMonths' lines.
 */
export function duesBetween(p: PledgeShape, paid: MonthPaid, from: Month, to: Month): MonthsDues {
  const a = from < p.firstMonth ? p.firstMonth : from;
  const b = p.lastMonth !== null && p.lastMonth < to ? p.lastMonth : to;
  let askedPaisa = 0;
  let asking = 0;
  const starts = [...new Set(p.terms.map((t) => t.fromMonth))].sort();
  starts.forEach((start, i) => {
    const next = starts[i + 1];
    const lo = start > a ? start : a;
    const end = next === undefined ? b : addMonths(next, -1);
    const hi = end < b ? end : b;
    const months = monthsBetween(lo, hi) + 1;
    const amount = termFor(p, start)?.amountPaisa ?? 0;
    if (months <= 0 || amount <= 0) return;
    askedPaisa += amount * months;
    asking += months;
  });
  let paidPaisa = 0;
  let covered = 0;
  let settled = 0;
  for (const [month, amount] of paid) {
    if (month < from || month > to) continue;
    paidPaisa += amount;
    const ask = monthAmount(p, month);
    if (ask <= 0) continue;
    covered += Math.min(amount, ask);
    if (amount >= ask) settled += 1;
  }
  return { askedPaisa, paidPaisa, duesPaisa: askedPaisa - covered, monthsBehind: asking - settled };
}

/** A pledge's dues as of a month (DC-10). */
export function pledgeDues(p: PledgeShape, paid: MonthPaid, current: Month): PledgeDues {
  const until = p.lastMonth !== null && p.lastMonth < current ? p.lastMonth : current;
  let aheadPaisa = 0;
  for (const [month, amount] of paid) if (month > current) aheadPaisa += amount;
  return { ...duesBetween(p, paid, p.firstMonth, until), aheadPaisa };
}

/**
 * The month's list's "earlier dues" for `month` (DC-15, DC-21): what the months before it still
 * ask, never counting a month after the current one (not due yet).
 */
export function earlierDues(p: PledgeShape, paid: MonthPaid, month: Month, current: Month): number {
  const before = addMonths(month, -1);
  return duesBetween(p, paid, p.firstMonth, before < current ? before : current).duesPaisa;
}

/** The last month a payment may reach: the pledge's end, at most ADVANCE_MONTHS ahead. */
export function spreadHorizon(p: Pick<PledgeShape, 'lastMonth'>, current: Month): Month {
  const cap = addMonths(current, ADVANCE_MONTHS);
  return p.lastMonth !== null && p.lastMonth < cap ? p.lastMonth : cap;
}

export interface ChandaSpread {
  /** The months the payment pays, oldest first, with what each takes. */
  months: { month: Month; amountPaisa: number }[];
  /** What no month could take (the API refuses a payment with any: CHANDA_TOO_MUCH). */
  leftoverPaisa: number;
  /** The most a payment could take now. */
  maxPaisa: number;
}

/**
 * How a payment is spread (DC-9): the oldest month with something left first (arrears, then the
 * current month, then months ahead up to the end or ADVANCE_MONTHS ahead); a paused month takes
 * nothing; a part payment leaves its last month part-paid. `from`: the donor names the month the
 * payment starts at (earlier dues stay due); by default the first month.
 */
export function spreadChanda(
  p: PledgeShape,
  paid: MonthPaid,
  amountPaisa: number,
  current: Month,
  from?: Month | null,
): ChandaSpread {
  const start = from && from > p.firstMonth ? from : p.firstMonth;
  const lines = pledgeMonths(p, paid, start, spreadHorizon(p, current));
  let left = amountPaisa;
  const months: ChandaSpread['months'] = [];
  for (const l of lines) {
    if (left <= 0) break;
    if (l.remainingPaisa <= 0) continue;
    const take = Math.min(left, l.remainingPaisa);
    months.push({ month: l.month, amountPaisa: take });
    left -= take;
  }
  return {
    months,
    leftoverPaisa: left,
    maxPaisa: lines.reduce((s, l) => s + l.remainingPaisa, 0),
  };
}

export const PLEDGE_STATUSES = ['ACTIVE', 'PAUSED', 'ENDED', 'NOT_STARTED'] as const;
export type PledgeStatus = (typeof PLEDGE_STATUSES)[number];

/** Where a pledge stands in the current month. */
export function pledgeStatus(p: PledgeShape, current: Month): PledgeStatus {
  if (p.lastMonth !== null && (p.lastMonth < current || p.lastMonth < p.firstMonth)) return 'ENDED';
  if (p.firstMonth > current) return 'NOT_STARTED';
  return termFor(p, current)?.amountPaisa === null ? 'PAUSED' : 'ACTIVE';
}

// ─────────────────────────── Receipt books ───────────────────────────

const BOOK_NO = /^[A-Z0-9][A-Z0-9-]{0,19}$/;

/** A book number as typed → ASCII capitals, digits and hyphens (Bangla digits accepted), or null. */
export function normalizeBookNo(input: string): string | null {
  const v = toAsciiDigits(input).trim().toUpperCase();
  return BOOK_NO.test(v) ? v : null;
}

/** A book's leaves not used or cancelled, as ranges `[from, to]`. */
export function unusedLeafRanges(
  first: number,
  last: number,
  taken: readonly number[],
): [number, number][] {
  const set = new Set(taken);
  const out: [number, number][] = [];
  let start: number | null = null;
  for (let leaf = first; leaf <= last; leaf++) {
    if (set.has(leaf)) {
      if (start !== null) out.push([start, leaf - 1]);
      start = null;
    } else if (start === null) {
      start = leaf;
    }
  }
  if (start !== null) out.push([start, last]);
  return out;
}
