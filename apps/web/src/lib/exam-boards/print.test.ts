import type { BoardCandidateView, BoardPlacement } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { boardPrintHref, orderByClassAndRoll, parseBoardPrint, parseSerial } from './print';

// Board registration's print links and ordering (build program item 7, BR-7 and BR-12).

const YEAR = '0190a1a0-0000-7000-8000-00000000000a';
const MARHALA = '0190a1a0-0000-7000-8000-00000000000b';
const A = '0190a1a0-0000-7000-8000-000000000001';
const B = '0190a1a0-0000-7000-8000-000000000002';

const params = (href: string) => new URL(href, 'http://x').searchParams;

describe('the print link', () => {
  it('round-trips each choice', () => {
    for (const choice of [
      { kind: 'ALL' } as const,
      { kind: 'SELECTED', ids: [B, A] } as const,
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

  it('needs the year and the marhala; a bad range or ids fall back safely', () => {
    expect(parseBoardPrint(new URLSearchParams(`year=${YEAR}`))).toBeNull();
    expect(parseBoardPrint(new URLSearchParams(`year=x&marhala=${MARHALA}`))).toBeNull();
    const base = `year=${YEAR}&marhala=${MARHALA}`;
    expect(parseBoardPrint(new URLSearchParams(`${base}&pick=range&from=a&to=3`))?.choice).toEqual({
      kind: 'ALL',
    });
    expect(parseBoardPrint(new URLSearchParams(`${base}&pick=range&from=১&to=৫`))?.choice).toEqual({
      kind: 'RANGE',
      from: 1,
      to: 5,
    });
    expect(
      parseBoardPrint(new URLSearchParams(`${base}&pick=selected&ids=${A},nope`))?.choice,
    ).toEqual({ kind: 'SELECTED', ids: [A] });
    expect(parseBoardPrint(new URLSearchParams(`${base}&kind=other`))?.kind).toBe('FORMS');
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
