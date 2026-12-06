import type { IsoDate } from '@jantrik/shared';

/**
 * Reading the fees', the donations' and payroll's money events a page at a time, for the books (build
 * program item 3b, review round 2 of #80: a long wait is never read whole). Each source table
 * gives one stream per kind of event (written, voided), read by its time column and row id; the
 * streams of both modules merge in one order by (time, rank, id), the rank fixed per stream, so
 * events of one moment keep one order everywhere (a payment before its void).
 */

/** Where an event (or a row read that is no event) stands in that order. */
export interface MoneyEventPosition {
  at: Date;
  rank: number;
  id: string;
}

/** One row read: its position, and its event unless the row gives none (filtered out). */
export interface MoneyEventRow<E> {
  pos: MoneyEventPosition;
  event: E | null;
}

/** What a page asks for: events since `since` (null: all) on or after `fromDay`, after `after`. */
export interface MoneyEventPageQuery {
  since: Date | null;
  fromDay: IsoDate;
  timezone: string;
  after: MoneyEventPosition | null;
  limit: number;
}

/** The streams' ranks within one moment. */
export const MONEY_EVENT_RANK = {
  'fee-payment': 0,
  'fee-payment-void': 1,
  donation: 2,
  'donation-void': 3,
  'donation-disbursement': 4,
  'donation-disbursement-void': 5,
  'donation-transfer': 6,
  'donation-transfer-void': 7,
  // Payroll (4c).
  'payroll-payslip': 8,
  'payroll-payslip-void': 9,
  'payroll-payout': 10,
  'payroll-payout-void': 11,
  'payroll-repayment': 12,
  'payroll-repayment-void': 13,
} as const;

export function comparePositions(a: MoneyEventPosition, b: MoneyEventPosition): number {
  return (
    a.at.getTime() - b.at.getTime() || a.rank - b.rank || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/**
 * The rows of one stream (its time column, its rank) that come after `after`: a later time; or
 * the same time and a later stream; or the same time and stream and a later id. Spread into the
 * stream's `where` (the id compares as the database orders uuids: as their lower-case text).
 */
export function afterPosition<C extends 'createdAt' | 'voidedAt' | 'issuedAt'>(
  column: C,
  rank: number,
  after: MoneyEventPosition | null,
): object {
  if (!after) return {};
  if (rank < after.rank) return { [column]: { gt: after.at } };
  if (rank > after.rank) return { [column]: { gte: after.at } };
  return { OR: [{ [column]: { gt: after.at } }, { [column]: after.at, id: { gt: after.id } }] };
}

/** The first `limit` rows of several streams' pages (each in order), merged. */
export function firstRows<E>(limit: number, ...pages: MoneyEventRow<E>[][]): MoneyEventRow<E>[] {
  return pages
    .flat()
    .sort((a, b) => comparePositions(a.pos, b.pos))
    .slice(0, limit);
}
