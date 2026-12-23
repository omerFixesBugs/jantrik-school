import {
  normalizeCardNo,
  type CardHoldRefusal,
  type CardImportResult,
  type CardImportRow,
  type CardListStatus,
  type DevicePersonKind,
  type KioskCardFormat,
  type PersonCards,
} from '@jantrik/shared';

/*
 * The cards screens' rules (phase 2 item 9b-1, docs/devices.md → Cards): the panel's state, the
 * number as it will be saved, the Test reader box, the list's filters in the URL. Plain
 * TypeScript, tested in cards.test.ts.
 */

/** React Query keys: [name, institute, ...params]. Writes invalidate by the name. */
export const cardKeys = {
  all: 'attendance-cards',
  list: (tenantId: string | undefined, f: CardsFilter) =>
    ['attendance-cards', tenantId, 'list', f.q, f.status, f.kind, f.page] as const,
  person: (tenantId: string | undefined, person: CardPerson) =>
    ['attendance-cards', tenantId, 'person', personQuery(person)] as const,
  /** Tap to assign's list (P2-9.17): `''` (the sections only), a section's id or `staff`. */
  assign: (tenantId: string | undefined, who: string) =>
    ['attendance-cards', tenantId, 'assign', who] as const,
};

/** Whose cards: a student, or a staff member by their user id. */
export type CardPerson = { studentId: string } | { staffUserId: string };

/** `studentId=…` or `staffUserId=…`. */
export const personQuery = (p: CardPerson): string =>
  'studentId' in p ? `studentId=${p.studentId}` : `staffUserId=${p.staffUserId}`;

/**
 * What the panel offers: adding and how many places are left, or why not: the person cannot hold
 * a card (deleted, outside this year's roster with no device ID, not staff) or has three.
 */
export type PanelState =
  { add: true; left: number } | { add: false; why: CardHoldRefusal | 'LIMIT' };

export function panelState(data: PersonCards): PanelState {
  if (!data.canHold) {
    const why = data.cannotHold ?? (data.person.kind === 'STUDENT' ? 'DELETED' : 'NOT_STAFF');
    return { add: false, why };
  }
  const left = data.maxActive - data.active.length;
  return left > 0 ? { add: true, left } : { add: false, why: 'LIMIT' };
}

/** A typed or read number as it will be saved: nothing yet, the number, or not a card number. */
export type CardPreview =
  { kind: 'EMPTY' } | { kind: 'OK'; cardNo: string; changed: boolean } | { kind: 'BAD' };

export function previewCardNo(raw: string, format: KioskCardFormat): CardPreview {
  if (raw.trim() === '') return { kind: 'EMPTY' };
  const cardNo = normalizeCardNo(raw, format);
  if (cardNo === null) return { kind: 'BAD' };
  return { kind: 'OK', cardNo, changed: cardNo !== raw.trim() };
}

/**
 * The Test reader box (P2-9.4): the number a tap on the reader gives beside the one printed on the
 * card, both as a CSV of printed numbers would store them (the institute's format).
 */
export type ReaderCheck =
  | { kind: 'WAITING' }
  | { kind: 'BAD_READ' }
  | { kind: 'READ'; read: string }
  | { kind: 'BAD_PRINT'; read: string }
  | { kind: 'MATCH'; read: string }
  | { kind: 'DIFFERENT'; read: string; printed: string };

export function checkReader(tapped: string, printed: string, format: KioskCardFormat): ReaderCheck {
  if (tapped.trim() === '') return { kind: 'WAITING' };
  const read = normalizeCardNo(tapped, format);
  if (read === null) return { kind: 'BAD_READ' };
  if (printed.trim() === '') return { kind: 'READ', read };
  const typed = normalizeCardNo(printed, format);
  if (typed === null) return { kind: 'BAD_PRINT', read };
  return typed === read ? { kind: 'MATCH', read } : { kind: 'DIFFERENT', read, printed: typed };
}

// ─────────────────────────── The list's filters ───────────────────────────

export interface CardsFilter {
  q: string;
  status: CardListStatus;
  kind: DevicePersonKind | '';
  page: number;
}

export const DEFAULT_CARDS_FILTER: CardsFilter = { q: '', status: 'ACTIVE', kind: '', page: 1 };

/** The filters from the URL; anything unknown is the default (a bad link still opens). */
export function cardsFilterFromUrl(params: URLSearchParams): CardsFilter {
  const status = params.get('status');
  const kind = params.get('kind');
  const page = Number(params.get('page'));
  return {
    q: (params.get('q') ?? '').slice(0, 100),
    status: status === 'ENDED' || status === 'ALL' ? status : 'ACTIVE',
    kind: kind === 'STUDENT' || kind === 'STAFF' ? kind : '',
    page: Number.isInteger(page) && page >= 1 && page <= 100_000 ? page : 1,
  };
}

/** The filters as URL parameters, leaving out the defaults (other parameters kept). */
export function cardsFilterUrl(params: URLSearchParams, f: CardsFilter): URLSearchParams {
  const out = new URLSearchParams(params);
  const set = (k: string, v: string, fallback: string) =>
    v === fallback ? out.delete(k) : out.set(k, v);
  set('q', f.q.trim(), '');
  set('status', f.status, 'ACTIVE');
  set('kind', f.kind, '');
  set('page', String(f.page), '1');
  return out;
}

/** GET /attendance/cards's query for these filters. */
export function cardsListPath(f: CardsFilter): string {
  const q = new URLSearchParams({ status: f.status, page: String(f.page) });
  if (f.q.trim()) q.set('q', f.q.trim());
  if (f.kind) q.set('kind', f.kind);
  return `/attendance/cards?${q}`;
}

/** Pages for `total` cards (at least one). */
export const pageCount = (total: number, pageSize: number) =>
  Math.max(1, Math.ceil(total / pageSize));

/**
 * The list's pager: none on a single page. Past the last page (an old link, or the last card there
 * just ended) the list is empty, and Previous goes to the last page.
 */
export type Pager = {
  page: number;
  pages: number;
  prev: number | null;
  next: number | null;
  pastEnd: boolean;
};

export function pager(page: number, total: number, pageSize: number): Pager | null {
  const pages = pageCount(total, pageSize);
  if (page <= 1 && pages <= 1) return null;
  return {
    page,
    pages,
    prev: page > 1 ? Math.min(page - 1, pages) : null,
    next: page < pages ? page + 1 : null,
    pastEnd: page > pages,
  };
}

// ─────────────────────────── The CSV preview ───────────────────────────

/** Rows the preview draws (errors first, then OK; unchanged ones are only counted). */
export const PREVIEW_ROWS_SHOWN = 300;

export function previewRows(result: CardImportResult): CardImportRow[] {
  return [
    ...result.rows.filter((r) => r.status === 'ERROR'),
    ...result.rows.filter((r) => r.status === 'OK'),
  ];
}
