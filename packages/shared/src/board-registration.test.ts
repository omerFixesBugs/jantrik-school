import { describe, expect, it } from 'vitest';
import {
  BOARD_SERIAL_MAX,
  boardFeeTotals,
  boardYearTotal,
  candidateDefaults,
  candidateGaps,
  candidateName,
  cleanBoardText,
  decodeSerialSet,
  encodeSerialSet,
  formatBoardExamYear,
  formatBoardSerial,
  moveCandidate,
  normalizeBoardIdentifier,
  printSelection,
  proposeBoardExamYear,
  renumber,
  type CandidateSource,
} from './board-registration.js';
import {
  boardCandidateUpdateSchema,
  boardExamYearSchema,
  boardListSettingsSchema,
  boardOrderSchema,
  boardRegisterSchema,
  createExamBoardSchema,
  createBoardMarhalaSchema,
  updateExamBoardSchema,
} from './board-registration-schema.js';

// Build program item 7 (docs/plans/board-registration.md): the board registration's rules.

describe('boardFeeTotals (BR-5: information only, integer paisa)', () => {
  it('multiplies the per-candidate fee by the candidates', () => {
    expect(boardFeeTotals({ registrationFeePaisa: 50_000, examFeePaisa: 70_050 }, 3)).toEqual({
      perCandidatePaisa: 120_050,
      registrationPaisa: 150_000,
      examPaisa: 210_150,
      totalPaisa: 360_150,
    });
  });

  it('is zero for an empty list or no fees', () => {
    expect(boardFeeTotals({ registrationFeePaisa: 50_000, examFeePaisa: 0 }, 0).totalPaisa).toBe(0);
    expect(boardFeeTotals({ registrationFeePaisa: 0, examFeePaisa: 0 }, 40).totalPaisa).toBe(0);
  });

  it('stays exact at the largest list and fees', () => {
    const t = boardFeeTotals(
      { registrationFeePaisa: 100_000_000, examFeePaisa: 100_000_000 },
      BOARD_SERIAL_MAX,
    );
    expect(t.totalPaisa).toBe(200_000_000 * 9999);
    expect(Number.isSafeInteger(t.totalPaisa)).toBe(true);
  });

  it("sums a year's lists", () => {
    expect(
      boardYearTotal([
        { candidateCount: 3, totalPaisa: 360_150 },
        { candidateCount: 0, totalPaisa: 0 },
        { candidateCount: 2, totalPaisa: 10_000 },
      ]),
    ).toEqual({ candidateCount: 5, totalPaisa: 370_150 });
    expect(boardYearTotal([])).toEqual({ candidateCount: 0, totalPaisa: 0 });
  });
});

const student = (over: Partial<CandidateSource> = {}): CandidateSource => ({
  nameBn: 'আব্দুল্লাহ',
  nameEn: 'Abdullah',
  fatherNameBn: 'আব্দুর রহমান',
  fatherNameEn: 'Abdur Rahman',
  motherNameBn: 'আমিনা খাতুন',
  motherNameEn: 'Amina Khatun',
  dateOfBirth: '2010-03-04',
  guardians: [],
  ...over,
});

describe('candidateDefaults (BR-8: the form copy and the name fallbacks)', () => {
  it('copies the names, the parents and the birth date from the student', () => {
    expect(candidateDefaults(student(), [])).toEqual({
      nameBn: 'আব্দুল্লাহ',
      nameEn: 'Abdullah',
      nameAr: null,
      fatherNameBn: 'আব্দুর রহমান',
      fatherNameEn: 'Abdur Rahman',
      fatherNameAr: null,
      motherNameBn: 'আমিনা খাতুন',
      motherNameEn: 'Amina Khatun',
      motherNameAr: null,
      dateOfBirth: '2010-03-04',
    });
  });

  it('takes each Arabic name from the latest earlier candidacy that has it', () => {
    const d = candidateDefaults(student(), [
      { nameAr: null, fatherNameAr: 'عبد الرحمن', motherNameAr: null },
      { nameAr: 'عبد الله', fatherNameAr: 'عبد الرحمن القديم', motherNameAr: 'آمنة' },
    ]);
    expect(d.nameAr).toBe('عبد الله');
    expect(d.fatherNameAr).toBe('عبد الرحمن');
    expect(d.motherNameAr).toBe('آمنة');
  });

  it('never puts a Bangla or English name in an Arabic field', () => {
    const d = candidateDefaults(student(), []);
    expect([d.nameAr, d.fatherNameAr, d.motherNameAr]).toEqual([null, null, null]);
  });

  it("falls back to the father's and mother's guardian records, never a made-up name", () => {
    const d = candidateDefaults(
      student({
        fatherNameBn: null,
        fatherNameEn: null,
        motherNameBn: null,
        motherNameEn: 'Amina',
        guardians: [
          { relation: 'UNCLE', nameBn: 'চাচা', nameEn: 'Uncle' },
          { relation: 'FATHER', nameBn: 'করিম', nameEn: null },
          { relation: 'MOTHER', nameBn: 'আমিনা', nameEn: 'Not this' },
        ],
      }),
      [],
    );
    expect(d.fatherNameBn).toBe('করিম');
    expect(d.fatherNameEn).toBeNull();
    expect(d.motherNameBn).toBe('আমিনা');
    // The student's own record wins over the guardian's.
    expect(d.motherNameEn).toBe('Amina');
    const generated = candidateDefaults(
      student({
        fatherNameBn: null,
        fatherNameEn: null,
        guardians: [
          { relation: 'FATHER', nameBn: 'আব্দুল্লাহ-এর অভিভাবক', nameEn: 'Guardian of Abdullah' },
        ],
      }),
      [],
    );
    expect(generated.fatherNameBn).toBeNull();
    expect(generated.fatherNameEn).toBeNull();
  });

  it("a parent's name the form cannot hold falls back to the guardian record's", () => {
    const d = candidateDefaults(
      student({
        fatherNameBn: 'ক'.repeat(121),
        motherNameEn: '   ',
        guardians: [
          { relation: 'FATHER', nameBn: 'করিম', nameEn: null },
          { relation: 'MOTHER', nameBn: null, nameEn: 'Amina' },
        ],
      }),
      [],
    );
    expect(d.fatherNameBn).toBe('করিম');
    expect(d.motherNameEn).toBe('Amina');
  });

  it('cleans what the form cannot hold: hidden characters dropped, too long left blank', () => {
    const d = candidateDefaults(
      student({ nameBn: '  \u200Fআব্দুল্লাহ\u202E ', nameEn: 'A'.repeat(121), dateOfBirth: null }),
      [],
    );
    expect(d.nameBn).toBe('আব্দুল্লাহ');
    expect(d.nameEn).toBeNull();
    expect(d.dateOfBirth).toBeNull();
  });
});

describe('cleanBoardText', () => {
  it('keeps the Bangla joiners and refuses blanks', () => {
    expect(cleanBoardText('র\u200D্যাব', 120)).toBe('র\u200D্যাব');
    expect(cleanBoardText(' \uFEFF ', 120)).toBeNull();
    expect(cleanBoardText(null, 120)).toBeNull();
  });
});

describe('candidateGaps', () => {
  it('lists what the form still lacks, in the form order', () => {
    const d = candidateDefaults(student({ motherNameEn: null, dateOfBirth: null }), []);
    expect(candidateGaps(d)).toEqual([
      'nameAr',
      'fatherNameAr',
      'motherNameEn',
      'motherNameAr',
      'dateOfBirth',
    ]);
    expect(
      candidateGaps({
        ...d,
        nameAr: 'عبد الله',
        fatherNameAr: 'عبد',
        motherNameAr: 'آمنة',
        motherNameEn: 'Amina',
        dateOfBirth: '2010-01-01',
      }),
    ).toEqual([]);
  });
});

describe('candidateName (the list and the screens)', () => {
  it("shows the UI language's name, else the other", () => {
    expect(candidateName({ nameBn: 'ক', nameEn: 'K' }, 'bn')).toBe('ক');
    expect(candidateName({ nameBn: 'ক', nameEn: 'K' }, 'en')).toBe('K');
    expect(candidateName({ nameBn: null, nameEn: 'K' }, 'bn')).toBe('K');
    expect(candidateName({ nameBn: 'ক', nameEn: null }, 'en')).toBe('ক');
    expect(candidateName({ nameBn: null, nameEn: null }, 'en')).toBe('');
  });
});

const list = [5, 1, 3, 2, 4].map((serialNo) => ({ id: `c${serialNo}`, serialNo }));

describe('printSelection (BR-12: always in serial order)', () => {
  it('prints all', () => {
    expect(printSelection(list, { kind: 'ALL' }).map((c) => c.serialNo)).toEqual([1, 2, 3, 4, 5]);
  });

  it('prints the ticked serials, in serial order, ignoring serials not on the list', () => {
    const chosen = printSelection(list, { kind: 'SELECTED', serials: [4, 2, 99] });
    expect(chosen.map((c) => c.id)).toEqual(['c2', 'c4']);
  });

  it('prints a serial range, inclusive and clamped to the list', () => {
    const range = (from: number, to: number) =>
      printSelection(list, { kind: 'RANGE', from, to }).map((c) => c.serialNo);
    expect(range(2, 4)).toEqual([2, 3, 4]);
    expect(range(4, 2)).toEqual([2, 3, 4]);
    expect(range(4, 99)).toEqual([4, 5]);
    expect(range(3, 3)).toEqual([3]);
    expect(range(6, 9)).toEqual([]);
  });
});

describe('encodeSerialSet and decodeSerialSet (BR-20: a ticked selection in the print link)', () => {
  const all = Array.from({ length: BOARD_SERIAL_MAX }, (_, i) => i + 1);

  it('round-trips any selection, sorted and once each', () => {
    expect(decodeSerialSet(encodeSerialSet([5, 1, 2, 3, 8, 3, 12]))).toEqual([1, 2, 3, 5, 8, 12]);
    expect(decodeSerialSet(encodeSerialSet([BOARD_SERIAL_MAX]))).toEqual([BOARD_SERIAL_MAX]);
    const odd = all.filter((n) => n % 2 === 1);
    expect(decodeSerialSet(encodeSerialSet(odd))).toEqual(odd);
  });

  it('stays short: six serials a character, the largest list under 1,700 characters', () => {
    expect(encodeSerialSet([1, 2, 3, 4, 5, 6])).toHaveLength(1);
    expect(encodeSerialSet(all).length).toBeLessThanOrEqual(1667);
    expect(encodeSerialSet(all.filter((n) => n % 2 === 0)).length).toBeLessThanOrEqual(1667);
    // Only URL-safe characters.
    expect(encodeSerialSet(all.filter((n) => n % 3 !== 0))).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('ignores serials outside 1..9999 when writing', () => {
    expect(decodeSerialSet(encodeSerialSet([0, -1, 2, 10_000, 1.5]))).toEqual([2]);
  });

  it('refuses a malformed or empty link', () => {
    for (const bad of ['', 'A', 'AAAA', '*', 'ab c', 'A'.repeat(1668), '+/']) {
      expect(decodeSerialSet(bad), bad).toBeNull();
    }
  });
});

describe('formatBoardSerial (no grouping: a serial is a number on a form)', () => {
  it('writes Bangla digits in bn and ASCII in en, never a comma', () => {
    expect(formatBoardSerial(1000, 'bn')).toBe('১০০০');
    expect(formatBoardSerial(9999, 'en')).toBe('9999');
    expect(formatBoardSerial(7, 'bn')).toBe('৭');
  });
});

describe('renumber and moveCandidate (BR-7: gap-free)', () => {
  it('numbers 1..N in the given order', () => {
    expect(renumber(['b', 'a', 'c'])).toEqual([
      { id: 'b', serialNo: 1 },
      { id: 'a', serialNo: 2 },
      { id: 'c', serialNo: 3 },
    ]);
    expect(renumber([])).toEqual([]);
  });

  it('moves one up or down, never past the ends', () => {
    const order = ['a', 'b', 'c'];
    expect(moveCandidate(order, 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(moveCandidate(order, 'b', 1)).toEqual(['a', 'c', 'b']);
    expect(moveCandidate(order, 'a', -1)).toEqual(order);
    expect(moveCandidate(order, 'c', 1)).toEqual(order);
    expect(moveCandidate(order, 'x', 1)).toEqual(order);
    expect(order).toEqual(['a', 'b', 'c']);
  });
});

describe('the exam year (BR-4)', () => {
  it('proposes the Hijri year that ends the academic year in progress', () => {
    // 7 Dec 2026 is in Jumada II 1448: the 1447–1448 year ends in Shaban 1448, early 2027.
    expect(proposeBoardExamYear('2026-12-07', 0)).toEqual({ hijriYear: 1448, gregorianYear: 2027 });
    // Shaban 1448 (January 2027) still proposes 1448.
    expect(proposeBoardExamYear('2027-01-25', 0)?.hijriYear).toBe(1448);
    // Ramadan 1448 (February 2027): the next year's, 1449.
    expect(proposeBoardExamYear('2027-02-20', 0)?.hijriYear).toBe(1449);
    // Outside the calendar table: nothing.
    expect(proposeBoardExamYear('2000-01-01', 0)).toBeNull();
  });

  it('formats the Hijri year with its Gregorian year', () => {
    expect(formatBoardExamYear(1448, 2027, 'bn')).toBe('১৪৪৮ হিজরি (২০২৭ ঈসায়ী)');
    expect(formatBoardExamYear(1448, 2027, 'en')).toBe('1448 AH (2027)');
  });
});

describe('normalizeBoardIdentifier (BR-9: the Ilhaq, markaz and registration numbers)', () => {
  it('takes Bangla digits and lower case, and stores ASCII capitals', () => {
    expect(normalizeBoardIdentifier(' ১২৩৪ ')).toBe('1234');
    expect(normalizeBoardIdentifier('dhk-12/৩')).toBe('DHK-12/3');
  });

  it('refuses anything else', () => {
    for (const bad of ['', ' ', '12 34', 'ক১২', '1'.repeat(31), '12_3', '١٢٣']) {
      expect(normalizeBoardIdentifier(bad)).toBeNull();
    }
  });
});

describe('the request schemas', () => {
  it('a board: Bangla name required, Arabic by the Arabic rule, the Ilhaq number normalised', () => {
    const ok = createExamBoardSchema.parse({
      nameBn: ' বেফাকুল মাদারিসিল আরাবিয়া ',
      nameAr: 'وفاق المدارس العربية بنغلاديش',
      addressAr: 'داكا، بنغلاديش',
      ilhaqNo: '১২৩৪',
    });
    expect(ok).toMatchObject({
      nameBn: 'বেফাকুল মাদারিসিল আরাবিয়া',
      nameEn: null,
      ilhaqNo: '1234',
      addressBn: null,
      sortOrder: 0,
    });
    expect(createExamBoardSchema.safeParse({ nameBn: '' }).success).toBe(false);
    expect(createExamBoardSchema.safeParse({ nameBn: 'ক', nameAr: 'Befaq' }).success).toBe(false);
    expect(createExamBoardSchema.safeParse({ nameBn: 'ক', ilhaqNo: '12 34' }).success).toBe(false);
    expect(createExamBoardSchema.safeParse({ nameBn: 'ক\u202Eখ' }).success).toBe(false);
    expect(createExamBoardSchema.safeParse({ nameBn: 'ক\u200Eখ' }).success).toBe(false);
    expect(createExamBoardSchema.safeParse({ nameBn: 'ক'.repeat(121) }).success).toBe(false);
    // An empty optional field clears it.
    expect(updateExamBoardSchema.parse({ ilhaqNo: '', nameEn: '' })).toEqual({
      ilhaqNo: null,
      nameEn: null,
    });
  });

  it('a marhala', () => {
    expect(
      createBoardMarhalaSchema.parse({ nameBn: 'তাকমীল', nameAr: 'التكميل', sortOrder: 1 }),
    ).toMatchObject({ nameBn: 'তাকমীল', nameAr: 'التكميل', classLevelId: null, sortOrder: 1 });
  });

  it('an exam year: Bangla digits taken, the ranges kept', () => {
    expect(boardExamYearSchema.parse({ hijriYear: '১৪৪৮', gregorianYear: 2027 })).toEqual({
      hijriYear: 1448,
      gregorianYear: 2027,
    });
    expect(boardExamYearSchema.safeParse({ hijriYear: 1399, gregorianYear: 2027 }).success).toBe(
      false,
    );
    expect(boardExamYearSchema.safeParse({ hijriYear: 1448, gregorianYear: 1999 }).success).toBe(
      false,
    );
  });

  it("the list's markaz and fees: integer paisa up to the fee cap", () => {
    expect(
      boardListSettingsSchema.parse({
        markazNameBn: 'জামিয়া রাহমানিয়া',
        markazNameAr: '',
        markazCode: 'dh-০১',
        registrationFeePaisa: 50_000,
        examFeePaisa: 0,
      }),
    ).toEqual({
      markazNameBn: 'জামিয়া রাহমানিয়া',
      markazNameAr: null,
      markazCode: 'DH-01',
      registrationFeePaisa: 50_000,
      examFeePaisa: 0,
    });
    const fees = (registrationFeePaisa: number) =>
      boardListSettingsSchema.safeParse({ registrationFeePaisa, examFeePaisa: 0 }).success;
    expect(fees(100_000_000)).toBe(true);
    expect(fees(100_000_001)).toBe(false);
    expect(fees(-1)).toBe(false);
    expect(fees(1.5)).toBe(false);
  });

  it('register and order: distinct ids', () => {
    const a = '0190a1a0-0000-7000-8000-000000000001';
    const b = '0190a1a0-0000-7000-8000-000000000002';
    expect(boardRegisterSchema.parse({ studentIds: [a, b] }).studentIds).toEqual([a, b]);
    expect(boardRegisterSchema.safeParse({ studentIds: [] }).success).toBe(false);
    expect(boardRegisterSchema.safeParse({ studentIds: [a, a] }).success).toBe(false);
    const order = (candidateIds: string[], expectedIds: string[]) =>
      boardOrderSchema.safeParse({ candidateIds, expectedIds });
    expect(order([a, a], [a, b]).success).toBe(false);
    expect(order([b, a], [a, a]).success).toBe(false);
    expect(boardOrderSchema.safeParse({ candidateIds: [b, a] }).success).toBe(false);
    expect(boardOrderSchema.parse({ candidateIds: [b, a], expectedIds: [a, b] })).toEqual({
      candidateIds: [b, a],
      expectedIds: [a, b],
    });
  });

  it("a candidate's form fields and registration number", () => {
    expect(
      boardCandidateUpdateSchema.parse({
        nameAr: 'عبد الله',
        fatherNameEn: '',
        dateOfBirth: '২০১০-০৩-০৪',
        registrationNo: 'b-১২৩',
      }),
    ).toEqual({
      nameAr: 'عبد الله',
      fatherNameEn: null,
      dateOfBirth: '2010-03-04',
      registrationNo: 'B-123',
    });
    expect(boardCandidateUpdateSchema.parse({ registrationNo: null, dateOfBirth: null })).toEqual({
      registrationNo: null,
      dateOfBirth: null,
    });
    expect(boardCandidateUpdateSchema.safeParse({ nameAr: 'Abdullah' }).success).toBe(false);
    expect(boardCandidateUpdateSchema.safeParse({ dateOfBirth: '1900-01-01' }).success).toBe(false);
    expect(boardCandidateUpdateSchema.safeParse({}).success).toBe(false);
  });
});
