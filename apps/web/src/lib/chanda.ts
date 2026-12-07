import {
  BATCH_MAX_RECEIPTS,
  addMonths,
  monthRange,
  spreadChanda,
  toAsciiDigits,
  type ChandaSpread,
  type Month,
  type PledgeMonthLine,
  type PledgeShape,
} from '@jantrik/shared';

/**
 * Monthly chanda on the screens (build program item 6, docs/donations.md → Monthly chanda): the
 * small rules the pages share. The API decides; these only preview and shape requests.
 */

export type DonationsTab =
  | 'overview'
  | 'receive'
  | 'chanda'
  | 'receipts'
  | 'donors'
  | 'report'
  | 'books'
  | 'closing'
  | 'setup';

/**
 * The donations tab a path belongs to: one receipt (`/donations/receipts/<id>`) belongs to
 * receiving; the day's receipts and their printing to "receipts"; funds, payments and transfers to
 * the overview.
 */
export function donationsTabOf(pathname: string): DonationsTab | null {
  const path = pathname.replace(/\/+$/, '');
  if (
    path === '/donations' ||
    path.startsWith('/donations/funds') ||
    path.startsWith('/donations/disburse') ||
    path.startsWith('/donations/transfer')
  ) {
    return 'overview';
  }
  if (path === '/donations/receipts' || path === '/donations/receipts/print') return 'receipts';
  if (path.startsWith('/donations/receipts/') || path.startsWith('/donations/receive')) {
    return 'receive';
  }
  const section = /^\/donations\/([a-z]+)/.exec(path)?.[1];
  const tabs: DonationsTab[] = ['chanda', 'donors', 'report', 'books', 'closing', 'setup'];
  return tabs.find((t) => t === section) ?? null;
}

/** The months `before` months back to `after` months ahead of `center`, oldest first. */
export function monthsAround(center: Month, before: number, after: number): Month[] {
  return monthRange(addMonths(center, -before), addMonths(center, after));
}

/** A leaf number as typed (Bangla digits accepted): a whole number 1…9 999 999, else null. */
export function parseLeafNo(input: string): number | null {
  const v = toAsciiDigits(input).trim();
  if (!/^\d{1,7}$/.test(v)) return null;
  const n = Number(v);
  return n >= 1 ? n : null;
}

/** What a payment of `amountPaisa` would pay now, as the API spreads it (DC-9). */
export function previewChanda(
  pledge: PledgeShape & { months: readonly PledgeMonthLine[]; currentMonth: Month },
  amountPaisa: number,
  from: Month | null,
): ChandaSpread {
  const paid = new Map(pledge.months.map((m) => [m.month, m.paidPaisa]));
  return spreadChanda(
    { firstMonth: pledge.firstMonth, lastMonth: pledge.lastMonth, terms: pledge.terms },
    paid,
    amountPaisa,
    pledge.currentMonth,
    from,
  );
}

/** The months a payment may start from: those with something left, up to the horizon. */
export function chandaStartMonths(pledge: { months: readonly PledgeMonthLine[] }): Month[] {
  return pledge.months.filter((m) => m.remainingPaisa > 0).map((m) => m.month);
}

/** The batch print page for chosen receipts (at most BATCH_MAX_RECEIPTS), or for a day's. */
export function batchPrintHref(
  q:
    | { ids: readonly string[] }
    | { date: string; collectorId?: string | null; recordedById?: string | null },
): string {
  const params = new URLSearchParams();
  if ('ids' in q) {
    params.set('ids', q.ids.slice(0, BATCH_MAX_RECEIPTS).join(','));
  } else {
    params.set('date', q.date);
    if (q.collectorId) params.set('collectorId', q.collectorId);
    if (q.recordedById) params.set('recordedById', q.recordedById);
  }
  return `/donations/receipts/print?${params.toString()}`;
}

/** The API path for a batch print page's search params (only the keys the API reads). */
export function batchApiPath(search: URLSearchParams): string | null {
  const params = new URLSearchParams();
  const ids = search.get('ids');
  const date = search.get('date');
  if (ids) {
    params.set('ids', ids);
  } else if (date) {
    params.set('date', date);
    for (const key of ['collectorId', 'recordedById']) {
      const v = search.get(key);
      if (v) params.set(key, v);
    }
  } else {
    return null;
  }
  return `/donations/receipts/batch?${params.toString()}`;
}

/** A query string of the set values only (for the list and report API paths and their keys). */
export function queryString(values: Record<string, string | null | undefined>): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) if (v) params.set(k, v);
  return params.toString();
}
