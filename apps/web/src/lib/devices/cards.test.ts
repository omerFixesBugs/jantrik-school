import type {
  CardHoldRefusal,
  CardImportResult,
  PersonCards,
  PersonCardView,
} from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import {
  cardsFilterFromUrl,
  cardsFilterUrl,
  cardsListPath,
  checkReader,
  DEFAULT_CARDS_FILTER,
  pageCount,
  pager,
  panelState,
  personQuery,
  previewCardNo,
  previewRows,
} from './cards';

const card = (id: string): PersonCardView => ({
  id,
  cardNo: '2785713557',
  note: null,
  holder: { kind: 'STUDENT', id: 's1', name: 'Rahim', nameBn: 'রহিম', studentCode: 'C-1' },
  classLevel: null,
  section: null,
  createdAt: '2026-12-21T04:00:00.000Z',
  createdBy: { id: 'u1', name: 'Office', nameBn: null },
  endedAt: null,
  endedBy: null,
  endReason: null,
  updatedAt: '2026-12-21T04:00:00.000Z',
});

const cards = (active: number, cannotHold: CardHoldRefusal | null = null): PersonCards => ({
  person: { kind: 'STUDENT', id: 's1', name: 'Rahim', nameBn: 'রহিম', studentCode: 'C-1' },
  deviceUserId: null,
  canHold: cannotHold === null,
  cannotHold,
  active: Array.from({ length: active }, (_, i) => card(`c${i}`)),
  ended: [],
  cardFormat: 'DECIMAL',
  maxActive: 3,
});

describe('the cards panel', () => {
  it('offers adding while places are left, and says why not otherwise', () => {
    expect(panelState(cards(0))).toEqual({ add: true, left: 3 });
    expect(panelState(cards(2))).toEqual({ add: true, left: 1 });
    expect(panelState(cards(3))).toEqual({ add: false, why: 'LIMIT' });
    // A deleted student, a student outside this year's roster with no device ID, former staff:
    // their cards only, nothing to add, and the panel says which.
    expect(panelState(cards(0, 'DELETED'))).toEqual({ add: false, why: 'DELETED' });
    expect(panelState(cards(0, 'NOT_IN_ROSTER'))).toEqual({ add: false, why: 'NOT_IN_ROSTER' });
    expect(panelState(cards(3, 'NOT_STAFF'))).toEqual({ add: false, why: 'NOT_STAFF' });
  });

  it('shows the number as it will be saved', () => {
    expect(previewCardNo('', 'DECIMAL')).toEqual({ kind: 'EMPTY' });
    expect(previewCardNo('  ', 'DECIMAL')).toEqual({ kind: 'EMPTY' });
    expect(previewCardNo('2785713557', 'DECIMAL')).toEqual({
      kind: 'OK',
      cardNo: '2785713557',
      changed: false,
    });
    expect(previewCardNo('০০২৭৮৫৭১৩৫৫৭', 'DECIMAL')).toEqual({
      kind: 'OK',
      cardNo: '2785713557',
      changed: true,
    });
    expect(previewCardNo('078,22016', 'DECIMAL')).toEqual({ kind: 'BAD' });
    expect(previewCardNo('A60C1B15', 'HEX')).toEqual({
      kind: 'OK',
      cardNo: String(0xa60c1b15),
      changed: true,
    });
  });

  it('asks for one person', () => {
    expect(personQuery({ studentId: 'a' })).toBe('studentId=a');
    expect(personQuery({ staffUserId: 'b' })).toBe('staffUserId=b');
  });
});

describe('the Test reader box', () => {
  it('waits for a tap, then compares with the print as a CSV would store it', () => {
    expect(checkReader('', '', 'DECIMAL')).toEqual({ kind: 'WAITING' });
    expect(checkReader('12', '', 'DECIMAL')).toEqual({ kind: 'BAD_READ' });
    expect(checkReader('0002785713557', '', 'DECIMAL')).toEqual({
      kind: 'READ',
      read: '2785713557',
    });
    expect(checkReader('0002785713557', '২৭৮৫৭১৩৫৫৭', 'DECIMAL')).toEqual({
      kind: 'MATCH',
      read: '2785713557',
    });
    expect(checkReader('0002785713557', '078,22016', 'DECIMAL')).toEqual({
      kind: 'BAD_PRINT',
      read: '2785713557',
    });
    expect(checkReader('0002785713557', '2785713558', 'DECIMAL')).toEqual({
      kind: 'DIFFERENT',
      read: '2785713557',
      printed: '2785713558',
    });
    // A hex reader against a decimal print: they differ, so a CSV of prints would not match.
    expect(checkReader('A60C1B15', '2785810197', 'HEX').kind).toBe('DIFFERENT');
  });
});

describe('the list filters', () => {
  it('reads the URL, defaulting anything unknown', () => {
    expect(cardsFilterFromUrl(new URLSearchParams(''))).toEqual(DEFAULT_CARDS_FILTER);
    expect(
      cardsFilterFromUrl(new URLSearchParams('q=রহিম&status=ENDED&kind=STAFF&page=3')),
    ).toEqual({ q: 'রহিম', status: 'ENDED', kind: 'STAFF', page: 3 });
    expect(cardsFilterFromUrl(new URLSearchParams('status=GONE&kind=PARENT&page=-1'))).toEqual(
      DEFAULT_CARDS_FILTER,
    );
    expect(cardsFilterFromUrl(new URLSearchParams('page=1.5')).page).toBe(1);
  });

  it('writes only what differs from the defaults, keeping other parameters', () => {
    const p = cardsFilterUrl(new URLSearchParams('x=1&page=4'), {
      ...DEFAULT_CARDS_FILTER,
      q: ' 2785 ',
      kind: 'STUDENT',
    });
    expect(p.toString()).toBe('x=1&q=2785&kind=STUDENT');
  });

  it("builds the API's query and counts pages", () => {
    expect(cardsListPath(DEFAULT_CARDS_FILTER)).toBe('/attendance/cards?status=ACTIVE&page=1');
    expect(cardsListPath({ q: 'রহিম', status: 'ALL', kind: 'STAFF', page: 2 })).toBe(
      `/attendance/cards?status=ALL&page=2&q=${encodeURIComponent('রহিম')}&kind=STAFF`,
    );
    expect(pageCount(0, 50)).toBe(1);
    expect(pageCount(50, 50)).toBe(1);
    expect(pageCount(51, 50)).toBe(2);
  });

  it('shows the pager with more than one page, and past the end goes back to the last page', () => {
    expect(pager(1, 0, 50)).toBeNull();
    expect(pager(1, 50, 50)).toBeNull();
    expect(pager(1, 120, 50)).toEqual({ page: 1, pages: 3, prev: null, next: 2, pastEnd: false });
    expect(pager(3, 120, 50)).toEqual({ page: 3, pages: 3, prev: 2, next: null, pastEnd: false });
    // An old link, or the last card of the last page ended: no rows here, but a way back.
    expect(pager(5, 120, 50)).toEqual({ page: 5, pages: 3, prev: 3, next: null, pastEnd: true });
    expect(pager(2, 50, 50)).toEqual({ page: 2, pages: 1, prev: 1, next: null, pastEnd: true });
    expect(pager(4, 0, 50)).toEqual({ page: 4, pages: 1, prev: 1, next: null, pastEnd: true });
  });
});

describe('the CSV preview', () => {
  it('shows errors first, then the cards to add; unchanged rows only in the counts', () => {
    const result: CardImportResult = {
      applied: false,
      rows: [
        { row: 2, person: null, cardNo: '111', status: 'OK' },
        { row: 3, person: null, cardNo: null, status: 'UNCHANGED' },
        { row: 4, person: null, cardNo: null, status: 'ERROR', error: 'CARD_FORMAT' },
      ],
      counts: { ok: 1, unchanged: 1, error: 1 },
      deviceIdsGiven: 0,
      queued: 0,
    };
    expect(previewRows(result).map((r) => r.row)).toEqual([4, 2]);
  });
});
