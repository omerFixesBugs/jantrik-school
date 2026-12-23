import { describe, expect, it } from 'vitest';
import {
  OMR_BLANK,
  OMR_MULTI,
  checkOmrRows,
  formatOmrLine,
  omrAnswerLabel,
  omrOverwrite,
  omrScanState,
  omrSetLabel,
  omrSetOfPaper,
  parseCsvRows,
  parseOmrAnswer,
  parseOmrLine,
  parseOmrSet,
  readOmrCsv,
  scoreOmr,
  type OmrSetCode,
  type OmrStudentRef,
} from './omr.js';
import { omrConfirmSchema, omrRescoreSchema, saveOmrKeySchema } from './omr-schema.js';

const B = OMR_BLANK;
const M = OMR_MULTI;

describe('OMR codes (ET-3a.1)', () => {
  it('maps the sets both ways: A–D are ক–ঘ', () => {
    expect(['A', 'B', 'C', 'D'].map((c) => omrSetLabel(c as OmrSetCode))).toEqual([
      'ক',
      'খ',
      'গ',
      'ঘ',
    ]);
    expect(omrSetOfPaper('গ')).toBe('C');
    for (const [text, set] of [
      ['A', 'A'],
      ['b', 'B'],
      ['গ', 'C'],
      ['৪', 'D'],
      ['4', 'D'],
      [' খ ', 'B'],
    ] as const) {
      expect(parseOmrSet(text), text).toBe(set);
    }
    for (const text of ['', 'E', '5', 'AB', 'ঙ', 'set A'])
      expect(parseOmrSet(text), text).toBe(null);
  });

  it('reads an answer: an option, blank, more than one, or none', () => {
    for (const [text, a] of [
      ['A', 0],
      ['d', 3],
      ['ক', 0],
      ['ঘ', 3],
      ['2', 1],
      ['৩', 2],
      ['', B],
      ['  ', B],
      ['-', B],
      ['*', M],
      ['AB', M],
      ['ক/খ', M],
      ['১ ২', M],
      ['AA', 0],
    ] as const) {
      expect(parseOmrAnswer(text), JSON.stringify(text)).toBe(a);
    }
    for (const text of ['E', '5', '0', 'x', 'ঙ', 'A?'])
      expect(parseOmrAnswer(text), text).toBe(null);
    expect([0, 1, 2, 3, B, M].map(omrAnswerLabel)).toEqual(['ক', 'খ', 'গ', 'ঘ', '–', '*']);
  });

  it('reads a typed line and writes it back', () => {
    expect(parseOmrLine('কখগঘ-*')).toEqual({ answers: [0, 1, 2, 3, B, M], invalidAt: null });
    expect(parseOmrLine('abcd')).toEqual({ answers: [0, 1, 2, 3], invalidAt: null });
    expect(parseOmrLine('১২৩৪')).toEqual({ answers: [0, 1, 2, 3], invalidAt: null });
    // Separated: a token may hold two options (more than one).
    expect(parseOmrLine('A, AB, - ,D')).toEqual({ answers: [0, M, B, 3], invalidAt: null });
    expect(parseOmrLine('abxd')).toEqual({ answers: [0, 1, B, 3], invalidAt: 2 });
    expect(formatOmrLine([0, 1, B, M, 3])).toBe('কখ-*ঘ');
    expect(parseOmrLine(formatOmrLine([3, 2, 1, 0, B, M])).answers).toEqual([3, 2, 1, 0, B, M]);
  });
});

describe('scoreOmr (ET-3a.3)', () => {
  const key = [0, 1, 2, 3, 0];

  it('right +1 share; wrong, blank and more than one 0; never negative', () => {
    expect(scoreOmr([0, 1, 2, 3, 0], key, 5)).toEqual({
      right: 5,
      wrong: 0,
      blank: 0,
      multi: 0,
      scoreH: 500,
    });
    expect(scoreOmr([0, 2, B, M, 1], key, 5)).toEqual({
      right: 1,
      wrong: 2,
      blank: 1,
      multi: 1,
      scoreH: 100,
    });
    expect(scoreOmr([B, B, B, B, B], key, 5).scoreH).toBe(0);
    expect(scoreOmr([1, 0, 0, 0, 1], key, 5).scoreH).toBe(0);
  });

  it('shares the full marks by the questions, rounded half up to hundredths', () => {
    // 30 for 30: one each.
    const k30 = Array.from({ length: 30 }, (_, i) => i % 4);
    expect(scoreOmr(k30, k30, 30).scoreH).toBe(3000);
    expect(
      scoreOmr(
        k30.map((a, i) => (i < 17 ? a : B)),
        k30,
        30,
      ).scoreH,
    ).toBe(1700);
    // 25 for 50: half each.
    const k50 = Array.from({ length: 50 }, (_, i) => i % 4);
    expect(
      scoreOmr(
        k50.map((a, i) => (i < 7 ? a : M)),
        k50,
        25,
      ).scoreH,
    ).toBe(350);
    // 30 for 7: 4.2857… each.
    const k7 = [0, 0, 0, 0, 0, 0, 0];
    expect(scoreOmr([0, B, B, B, B, B, B], k7, 30).scoreH).toBe(429);
    expect(scoreOmr([0, 0, 0, 0, 0, 0, 0], k7, 30).scoreH).toBe(3000);
    // 1 for 8: half up at .5 (12.5 hundredths → 13).
    expect(scoreOmr([0, B, B, B, B, B, B, B], [0, 0, 0, 0, 0, 0, 0, 0], 1).scoreH).toBe(13);
  });

  it('a missing answer is blank; answers past the key are not counted', () => {
    expect(scoreOmr([0, 1], key, 5)).toMatchObject({ right: 2, blank: 3, scoreH: 200 });
    expect(scoreOmr([0, 1, 2, 3, 0, 1, 2], key, 5)).toMatchObject({ right: 5, scoreH: 500 });
  });
});

describe('parseCsvRows', () => {
  it('reads quotes, doubled quotes, line breaks in a cell, a BOM and blank rows', () => {
    const text = '\uFEFFroll,name,set\r\n1,"Rahim, A",A\r\n\r\n2,"say ""hi""\nthere",B\n';
    expect(parseCsvRows(text)).toEqual([
      { line: 1, cells: ['roll', 'name', 'set'] },
      { line: 2, cells: ['1', 'Rahim, A', 'A'] },
      { line: 4, cells: ['2', 'say "hi"\nthere', 'B'] },
    ]);
  });

  it('takes the separator from the first line: semicolon or tab', () => {
    expect(parseCsvRows('roll;set\n1;A')).toEqual([
      { line: 1, cells: ['roll', 'set'] },
      { line: 2, cells: ['1', 'A'] },
    ]);
    expect(parseCsvRows('roll\tset\r1\tA')).toEqual([
      { line: 1, cells: ['roll', 'set'] },
      { line: 2, cells: ['1', 'A'] },
    ]);
  });
});

describe('readOmrCsv (ET-3a.7)', () => {
  it('reads a sheet with Bangla digits, ক–ঘ, blanks and more than one', () => {
    const read = readOmrCsv(
      ['রোল,নাম,সেট,প্রশ্ন১,প্রশ্ন২,প্রশ্ন৩,প্রশ্ন৪', '১,রহিম,ক,ক,খ,,গঘ', '2,Karim,B,A,*,d,৪'].join(
        '\n',
      ),
    );
    expect(read.problems).toEqual([]);
    expect(read.questionCount).toBe(4);
    expect(read.rows).toEqual([
      {
        line: 2,
        roll: '1',
        code: null,
        set: 'ক',
        setCode: 'A',
        answers: [0, 1, B, M],
        problems: [],
      },
      {
        line: 3,
        roll: '2',
        code: null,
        set: 'B',
        setCode: 'B',
        answers: [0, M, 3, 3],
        problems: [],
      },
    ]);
  });

  it('takes q1…qN in any order and ignores other columns', () => {
    const read = readOmrCsv('Q2,code,Q1,Set,remarks\nB,ss-2026-0007,A,1,ok');
    expect(read.problems).toEqual([]);
    expect(read.rows[0]).toMatchObject({ code: 'SS-2026-0007', setCode: 'A', answers: [0, 1] });
  });

  it('says what is wrong with the file', () => {
    expect(readOmrCsv('').problems).toEqual([{ code: 'EMPTY' }]);
    expect(readOmrCsv('name,q1\nx,A').problems.map((p) => p.code)).toEqual([
      'NO_ID_COLUMN',
      'NO_SET_COLUMN',
    ]);
    expect(readOmrCsv('roll,set\n1,A').problems).toEqual([{ code: 'NO_QUESTIONS' }]);
    expect(readOmrCsv('roll,set,q1,q3\n1,A,A,B').problems).toEqual([
      { code: 'QUESTION_GAP', count: 2 },
    ]);
    expect(readOmrCsv('roll,set,q1,Q1\n1,A,A,B').problems).toEqual([
      { code: 'DUPLICATE_COLUMN', column: 'Q1' },
    ]);
    const wide = ['roll', 'set', ...Array.from({ length: 101 }, (_, i) => `q${i + 1}`)].join(',');
    expect(readOmrCsv(`${wide}\n1,A`).problems).toEqual([
      { code: 'TOO_MANY_QUESTIONS', count: 101, max: 100 },
    ]);
    const many = ['roll,set,q1', ...Array.from({ length: 201 }, (_, i) => `${i + 1},A,A`)];
    expect(readOmrCsv(many.join('\n')).problems).toEqual([
      { code: 'TOO_MANY_ROWS', count: 201, max: 200 },
    ]);
  });

  it("says what is wrong with each row's cells", () => {
    const read = readOmrCsv('roll,set,q1,q2\n,A,A,B\nx1,B,A,B\n3,,A,B\n4,ঙ,A,B\n5,C,E,B');
    expect(read.rows.map((r) => r.problems)).toEqual([
      [{ code: 'NO_STUDENT_ID' }],
      [{ code: 'BAD_ROLL', text: 'x1' }],
      [{ code: 'NO_SET' }],
      [{ code: 'BAD_SET', text: 'ঙ' }],
      [{ code: 'BAD_ANSWER', question: 1, text: 'E' }],
    ]);
  });
});

describe('checkOmrRows', () => {
  const students: OmrStudentRef[] = [
    { studentId: 's1', studentCode: 'SS-2026-0001', roll: 1, nameBn: 'এক', nameEn: 'One' },
    { studentId: 's2', studentCode: 'SS-2026-0002', roll: 2, nameBn: 'দুই', nameEn: 'Two' },
    { studentId: 's3', studentCode: 'SS-2026-0003', roll: 3, nameBn: 'তিন', nameEn: 'Three' },
    { studentId: 's4', studentCode: 'SS-2026-0004', roll: 4, nameBn: 'চার', nameEn: 'Four' },
  ];
  const keys = new Map<OmrSetCode, number[]>([
    ['A', [0, 1, 2]],
    ['B', [3, 2, 1]],
  ]);

  it('matches by roll or code, scores against the set, and flags each problem', () => {
    const read = readOmrCsv(
      [
        'roll,code,set,q1,q2,q3,q4',
        '1,,A,ক,খ,ঘ,',
        ',ss-2026-0002,B,D,C,*,',
        '3,SS-2026-0001,A,A,B,C,',
        '9,,A,A,B,C,',
        '2,,B,D,C,B,',
        '3,,C,A,B,C,',
        '4,,B,D,C,B,A',
      ].join('\n'),
    );
    const rows = checkOmrRows(read, {
      students,
      keys,
      fullMarks: 30,
      marks: new Map([
        ['s1', { scoreH: 1500, absent: false }],
        ['s2', { scoreH: null, absent: true }],
      ]),
      scans: new Map([['s1', 1500]]),
    });
    expect(rows[0]).toMatchObject({
      student: { studentId: 's1' },
      setCode: 'A',
      answers: [0, 1, 3],
      score: { right: 2, wrong: 1, scoreH: 2000 },
      mark: { scoreH: 1500 },
      replaces: true,
      overwrites: null,
      problems: [],
    });
    expect(rows[1]).toMatchObject({
      student: { studentId: 's2' },
      answers: [3, 2, M],
      score: { right: 2, multi: 1, scoreH: 2000 },
      mark: { absent: true },
      replaces: false,
      overwrites: 'ABSENT',
    });
    expect(rows.slice(2).map((r) => r.problems.map((p) => p.code))).toEqual([
      ['ROLL_CODE_MISMATCH'],
      ['UNKNOWN_STUDENT'],
      ['DUPLICATE_STUDENT'],
      ['NO_KEY_FOR_SET'],
      ['TOO_MANY_ANSWERS'],
    ]);
    expect(rows[4]!.problems[0]).toEqual({ code: 'DUPLICATE_STUDENT', line: 3 });
    expect(rows[6]!.problems[0]).toEqual({ code: 'TOO_MANY_ANSWERS', count: 1, needed: 3 });
    expect(rows.slice(2).every((r) => r.score === null)).toBe(true);
  });

  it('a file with fewer questions than the key: missing answers', () => {
    const rows = checkOmrRows(readOmrCsv('roll,set,q1,q2\n1,A,A,B'), {
      students,
      keys,
      fullMarks: 30,
    });
    expect(rows[0]!.problems).toEqual([{ code: 'MISSING_ANSWERS', count: 2, needed: 3 }]);
  });
});

describe('what a confirm writes over, and confirmed answers against the sheet (ET-3a.10, 3a.11)', () => {
  const mark = (scoreH: number | null, absent = false) => ({ scoreH, absent });
  it('says when a confirm would write over an absent or a mark the OMR did not write', () => {
    expect(omrOverwrite(null, null)).toBeNull();
    expect(omrOverwrite(mark(null), null)).toBeNull();
    expect(omrOverwrite(mark(null, true), null)).toBe('ABSENT');
    // An absent is said even when answers were confirmed before (the sheet was changed since).
    expect(omrOverwrite(mark(null, true), 2000, 2000)).toBe('ABSENT');
    // Typed on the marks sheet: no confirmed answers, or not the mark they wrote.
    expect(omrOverwrite(mark(1800), null)).toBe('TYPED');
    expect(omrOverwrite(mark(1800), 2000)).toBe('TYPED');
    // The mark the confirm wrote, or the same mark again: nothing to say.
    expect(omrOverwrite(mark(2000), 2000, 2500)).toBeNull();
    expect(omrOverwrite(mark(1800), null, 1800)).toBeNull();
  });

  it('a confirmed mark is current, to re-score after a key change, or changed on the sheet', () => {
    expect(omrScanState(mark(2000), 2000, 2000)).toBe('CURRENT');
    // The key changed since: the mark is still what the confirm wrote.
    expect(omrScanState(mark(2000), 2000, 2500)).toBe('RESCORE');
    // Changed on the marks sheet since, absent, or cleared: the teacher decides.
    expect(omrScanState(mark(1900), 2000, 2500)).toBe('MARK_CHANGED');
    expect(omrScanState(mark(null, true), 2000, 2000)).toBe('MARK_CHANGED');
    expect(omrScanState(null, 2000, 2000)).toBe('MARK_CHANGED');
    // A mark typed to today's score is current; no key now: compared with what was written.
    expect(omrScanState(mark(2500), 2000, 2500)).toBe('CURRENT');
    expect(omrScanState(mark(2000), 2000, null)).toBe('CURRENT');
  });
});

describe('OMR schemas', () => {
  const id = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
  it('a key: options 0–3, 1–100 of them, a set A–D', () => {
    const ok = { partKey: 'MCQ', setCode: 'A', answers: [0, 1, 2, 3], updatedAt: null };
    expect(saveOmrKeySchema.safeParse(ok).success).toBe(true);
    for (const bad of [
      { ...ok, answers: [] },
      { ...ok, answers: [4] },
      { ...ok, answers: [B] },
      { ...ok, answers: Array.from({ length: 101 }, () => 0) },
      { ...ok, setCode: 'ক' },
      { ...ok, updatedAt: 'yesterday' },
    ]) {
      expect(saveOmrKeySchema.safeParse(bad).success, JSON.stringify(bad).slice(0, 60)).toBe(false);
    }
  });

  it('a confirm: answers −2 to 3, each student once', () => {
    const entry = { studentId: id, setCode: 'B', answers: [0, B, M, 3], mark: null };
    const ok = {
      sectionId: id,
      partKey: 'MCQ',
      submissionId: id,
      source: 'TYPED',
      entries: [entry],
      keys: [{ setCode: 'B', updatedAt: '2026-12-23T04:00:00.000Z' }],
    };
    expect(omrConfirmSchema.safeParse(ok).success).toBe(true);
    expect(omrConfirmSchema.safeParse({ ...ok, entries: [entry, entry] }).success).toBe(false);
    expect(
      omrConfirmSchema.safeParse({ ...ok, entries: [{ ...entry, answers: [-3] }] }).success,
    ).toBe(false);
    expect(omrConfirmSchema.safeParse({ ...ok, source: 'CAMERA' }).success).toBe(false);
    // Each entry says the mark the screen showed (ET-3a.10); writing over an absent is said too.
    const { mark: _shown, ...noMark } = entry;
    expect(omrConfirmSchema.safeParse({ ...ok, entries: [noMark] }).success).toBe(false);
    for (const mark of [
      { scoreH: 2400, absent: false },
      { scoreH: null, absent: true },
    ]) {
      const parsed = omrConfirmSchema.safeParse({
        ...ok,
        entries: [{ ...entry, mark, overwriteAbsent: true }],
      });
      expect(parsed.success).toBe(true);
    }
    expect(
      omrConfirmSchema.safeParse({
        ...ok,
        entries: [{ ...entry, mark: { scoreH: -1, absent: false } }],
      }).success,
    ).toBe(false);
  });

  it('a re-score: the part, the set, the key as shown and a submission', () => {
    const ok = {
      partKey: 'MCQ',
      setCode: 'A',
      submissionId: id,
      updatedAt: '2026-12-23T04:00:00.000Z',
    };
    expect(omrRescoreSchema.safeParse(ok).success).toBe(true);
    expect(omrRescoreSchema.safeParse({ ...ok, updatedAt: null }).success).toBe(false);
    expect(omrRescoreSchema.safeParse({ ...ok, setCode: 'E' }).success).toBe(false);
    expect(omrRescoreSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });
});
