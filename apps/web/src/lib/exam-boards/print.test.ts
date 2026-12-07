import type { BoardCandidateView, BoardPlacement } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { boardPrintHref, orderByClassAndRoll, parseBoardPrint, parseSerial } from './print';

// Board registration's print links and ordering (build program item 7, BR-7 and BR-12).

const YEAR = '0190a1a0-0000-7000-8000-00000000000a';
const MARHALA = '0190a1a0-0000-7000-8000-00000000000b';

const params = (href: string) => new URL(href, 'http://x').searchParams;

describe('the print link', () => {
  it('round-trips each choice', () => {
    for (const choice of [
      { kind: 'ALL' } as const,
      { kind: 'SELECTED', serials: [2, 5, 9] } as const,
      { kind: 'RANGE', from: 3, to: 9 } as const,
    ]) {
      for (const kind of ['FORMS', 'LIST'] as const) {
        const href = boardPrintHref({ yearId: YEAR, marhalaId: MARHALA, kind, choice });
        expect(href.startsWith('/exams/boards/print?')).toBe(true);
        expect(parseBoardPrint(params(href))).toEqual({
          yearId: YEAR,
          marhalaId: MARHALA,
          kind,
          choice,
        });
      }
    }
  });

  it('carries any ticked selection in a short link: under 1,900 characters', () => {
    // Every serial but one of a full list (9,999), and every other serial of 4,000.
    const all = Array.from({ length: 9999 }, (_, i) => i + 1);
    for (const serials of [
      all.filter((n) => n !== 4321),
      all.filter((n) => n % 2 === 0 && n <= 4000),
    ]) {
      const href = boardPrintHref({
        yearId: YEAR,
        marhalaId: MARHALA,
        kind: 'FORMS',
        choice: { kind: 'SELECTED', serials },
      });
      expect(href.length).toBeLessThan(1900);
      expect(parseBoardPrint(params(href))?.choice).toEqual({ kind: 'SELECTED', serials });
    }
  });

  it('needs the year and the marhala; a malformed range or selection is a bad link', () => {
    expect(parseBoardPrint(new URLSearchParams(`year=${YEAR}`))).toBeNull();
    expect(parseBoardPrint(new URLSearchParams(`year=x&marhala=${MARHALA}`))).toBeNull();
    const base = `year=${YEAR}&marhala=${MARHALA}`;
    const parse = (q: string) => parseBoardPrint(new URLSearchParams(`${base}&${q}`));
    expect(parse('pick=range&from=১&to=৫')?.choice).toEqual({ kind: 'RANGE', from: 1, to: 5 });
    // Never "everything" for a link that asked for less.
    for (const q of [
      'pick=range&from=a&to=3',
      'pick=range&from=1',
      'pick=range&from=0&to=3',
      'pick=selected',
      'pick=selected&sel=',
      'pick=selected&sel=*',
      'pick=selected&sel=AAAA',
      'pick=some',
    ]) {
      expect(parse(q), q).toBeNull();
    }
    expect(parseBoardPrint(new URLSearchParams(base))?.choice).toEqual({ kind: 'ALL' });
    expect(parse('kind=other')?.kind).toBe('FORMS');
  });

  it('reads serials with Bangla digits, never zero or negative', () => {
    expect(parseSerial('১২')).toBe(12);
    expect(parseSerial(' 7 ')).toBe(7);
    expect(parseSerial('0')).toBeNull();
    expect(parseSerial('-1')).toBeNull();
    expect(parseSerial('1.5')).toBeNull();
    expect(parseSerial('')).toBeNull();
    expect(parseSerial(null)).toBeNull();
  });
});

const place = (classSortOrder: number, sectionName: string, rollNo: string | null) =>
  ({
    classLevelId: `class-${classSortOrder}`,
    classNameBn: '',
    classNameEn: '',
    classSortOrder,
    sectionId: sectionName,
    sectionName,
    rollNo,
  }) satisfies BoardPlacement;

const candidate = (
  id: string,
  serialNo: number,
  placement: BoardPlacement | null,
  studentCode = id,
) =>
  ({
    id,
    serialNo,
    placement,
    registeredFrom: null,
    studentCode,
    studentId: id,
    registrationNo: null,
    nameBn: null,
    nameEn: null,
    nameAr: null,
    fatherNameBn: null,
    fatherNameEn: null,
    fatherNameAr: null,
    motherNameBn: null,
    motherNameEn: null,
    motherNameAr: null,
    dateOfBirth: null,
  }) satisfies BoardCandidateView;

describe('orderByClassAndRoll', () => {
  it('orders by class, section and roll (numbers as numbers), the unplaced last', () => {
    expect(
      orderByClassAndRoll([
        candidate('gone', 1, null),
        candidate('b10', 2, place(1, 'খ', '10')),
        candidate('a2', 3, place(1, 'ক', '2')),
        candidate('a10', 4, place(1, 'ক', '10')),
        candidate('upper', 5, place(2, 'ক', '1')),
        candidate('noRoll', 6, place(1, 'ক', null)),
        candidate('gone2', 7, null),
      ]),
    ).toEqual(['a2', 'a10', 'noRoll', 'b10', 'upper', 'gone', 'gone2']);
  });

  it('breaks ties by student code', () => {
    expect(
      orderByClassAndRoll([
        candidate('x', 1, place(1, 'ক', null), 'S-2'),
        candidate('y', 2, place(1, 'ক', null), 'S-1'),
      ]),
    ).toEqual(['y', 'x']);
  });
});
