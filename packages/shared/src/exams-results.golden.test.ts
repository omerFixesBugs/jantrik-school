import { describe, expect, it } from 'vitest';
import { DEFAULT_MERIT_ORDER, type ComponentSpec, type MarkEntry } from './exams.js';
import {
  computeClassResults,
  type ClassResultsInput,
  type ClassSubjectInput,
} from './exams-results.js';
import type { GradeBand } from './grading.js';

/**
 * Golden results (the owner's condition for flexible assessment, 13 Dec 2026): today's NCTB GPA,
 * division and marks results for fixed classes, stored in __golden__/. Any change to how a result
 * is calculated shows here as a changed file; the flexible assessment work must leave every line
 * as it is. Never update these files to make a test pass without the owner's decision.
 */

/** A fixed pseudo-random sequence (mulberry32), so the classes are the same on every run. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const GPA5: GradeBand[] = [
  { minPercent: 80, letter: 'A+', gradePoint: 5 },
  { minPercent: 70, letter: 'A', gradePoint: 4 },
  { minPercent: 60, letter: 'A-', gradePoint: 3.5 },
  { minPercent: 50, letter: 'B', gradePoint: 3 },
  { minPercent: 40, letter: 'C', gradePoint: 2 },
  { minPercent: 33, letter: 'D', gradePoint: 1 },
  { minPercent: 0, letter: 'F', gradePoint: 0 },
];

const DIVISIONS: GradeBand[] = [
  { minPercent: 80, letter: 'Mumtaz', gradePoint: 4 },
  { minPercent: 65, letter: 'Jayyid Jiddan', gradePoint: 3 },
  { minPercent: 50, letter: 'Jayyid', gradePoint: 2 },
  { minPercent: 33, letter: 'Maqbul', gradePoint: 1 },
  { minPercent: 0, letter: 'Rasib', gradePoint: 0 },
];

const part = (
  key: string,
  kind: ComponentSpec['kind'],
  fullMarks: number,
  passMarks: number | null,
) => ({
  key,
  kind,
  fullMarks,
  passMarks,
});

const subject = (
  id: string,
  components: ComponentSpec[],
  data: Partial<ClassSubjectInput> = {},
): ClassSubjectInput => ({
  examSubjectId: `es-${id}`,
  subjectId: id,
  studyGroupId: null,
  isElective: false,
  passRule: 'PER_COMPONENT',
  components,
  passGroups: [],
  ...data,
});

/** An SSC-like class: two papers combined, parts with their own pass marks, a 50-mark subject, electives. */
const NCTB_SUBJECTS: ClassSubjectInput[] = [
  subject(
    'bangla',
    [
      part('P1_CQ', 'CQ', 70, null),
      part('P1_MCQ', 'MCQ', 30, null),
      part('P2_CQ', 'CQ', 70, null),
      part('P2_MCQ', 'MCQ', 30, null),
    ],
    {
      passRule: 'COMBINED',
      passGroups: [
        { kind: 'CQ', passMarks: 46 },
        { kind: 'MCQ', passMarks: 20 },
      ],
    },
  ),
  subject('english', [part('WRITTEN', 'WRITTEN', 100, 33)]),
  subject('math', [part('CQ', 'CQ', 70, 23), part('MCQ', 'MCQ', 30, 10)]),
  subject(
    'physics',
    [part('CQ', 'CQ', 50, 17), part('MCQ', 'MCQ', 25, 8), part('PR', 'PRACTICAL', 25, 8)],
    { studyGroupId: 'science' },
  ),
  subject('accounting', [part('CQ', 'CQ', 70, 23), part('MCQ', 'MCQ', 30, 10)], {
    studyGroupId: 'business',
  }),
  subject('ict', [part('MCQ', 'MCQ', 25, 8), part('PR', 'PRACTICAL', 25, 8)]),
  subject(
    'higher-math',
    [part('CQ', 'CQ', 50, 17), part('MCQ', 'MCQ', 25, 8), part('PR', 'PRACTICAL', 25, 8)],
    {
      isElective: true,
    },
  ),
  subject(
    'biology',
    [part('CQ', 'CQ', 50, 17), part('MCQ', 'MCQ', 25, 8), part('PR', 'PRACTICAL', 25, 8)],
    {
      isElective: true,
    },
  ),
];

const DIVISION_SUBJECTS: ClassSubjectInput[] = [
  'mizan',
  'munshaib',
  'nahwemir',
  'urdu',
  'quran',
].map((id) => subject(id, [part('WRITTEN', 'WRITTEN', 100, 33)]));

const MARKS_SUBJECTS: ClassSubjectInput[] = [
  subject('math', [part('WRITTEN', 'WRITTEN', 40, 14), part('MCQ', 'MCQ', 10, null)]),
  subject('science', [part('WRITTEN', 'WRITTEN', 50, 17)]),
];

/**
 * Students of steady ability with some noise; marks in half marks; about 0.5% of parts absent and
 * 0.3% left blank (the student without a result yet).
 */
function makeClass(
  seed: number,
  size: number,
  subjects: ClassSubjectInput[],
  rest: Omit<ClassResultsInput, 'subjects' | 'candidates' | 'marks'>,
  extra: { nullRollEvery?: number; absentIn?: { studentId: string; subjectId: string } } = {},
): ClassResultsInput {
  const next = random(seed);
  const candidates: ClassResultsInput['candidates'] = [];
  const marks = new Map<string, Record<string, MarkEntry>>();
  for (let n = 1; n <= size; n++) {
    const studentId = `s${String(n).padStart(2, '0')}`;
    const section = n % 2 === 0 ? 'B' : 'A';
    const roll: number | null = Math.ceil(n / 2);
    // Electives: higher math as the 4th subject and biology compulsory, or the other way round,
    // or (every fifth student) biology alone.
    const hmFourth = next() < 0.5;
    const choices =
      subjects === NCTB_SUBJECTS
        ? n % 5 === 0
          ? [{ subjectId: 'biology', kind: 'COMPULSORY' as const }]
          : [
              {
                subjectId: 'higher-math',
                kind: hmFourth ? ('OPTIONAL' as const) : ('COMPULSORY' as const),
              },
              {
                subjectId: 'biology',
                kind: hmFourth ? ('COMPULSORY' as const) : ('OPTIONAL' as const),
              },
            ]
        : [];
    const studyGroupId = subjects === NCTB_SUBJECTS ? (n % 3 === 0 ? 'business' : 'science') : null;
    candidates.push({ studentId, sectionId: section, roll, studyGroupId, choices });
    const ability = 0.2 + next() * 0.78;
    for (const s of subjects) {
      const entries: Record<string, MarkEntry> = {};
      for (const c of s.components) {
        const r = next();
        if (r < 0.005) entries[c.key] = { scoreH: null, absent: true };
        else if (r < 0.008) entries[c.key] = { scoreH: null, absent: false };
        else {
          const share = Math.min(1, Math.max(0, ability + (next() - 0.5) * 0.3));
          entries[c.key] = { scoreH: Math.round(share * c.fullMarks * 2) * 50, absent: false };
        }
      }
      marks.set(`${s.examSubjectId}:${studentId}`, entries);
    }
  }
  if (extra.nullRollEvery) {
    for (const [i, c] of candidates.entries()) {
      if ((i + 1) % extra.nullRollEvery === 0) c.roll = null;
    }
  }
  if (extra.absentIn) {
    const { studentId, subjectId } = extra.absentIn;
    const s = subjects.find((x) => x.subjectId === subjectId)!;
    marks.set(
      `${s.examSubjectId}:${studentId}`,
      Object.fromEntries(s.components.map((c) => [c.key, { scoreH: null, absent: true }])),
    );
  }
  // Merit ties (reviews of #112): copies of the first two students who passed. The first copy
  // goes to a third section under the same roll (equal on every key: one shared place in the
  // class); the second stays in its section under another roll (equal but for the roll).
  const base = computeClassResults({ ...rest, subjects, candidates, marks });
  const passed = base.students.filter((x) => x.result.complete && x.result.passed);
  for (const [original, copy] of [
    [passed[0]!, { sectionId: 'C' }],
    [passed[1]!, { roll: 98 }],
  ] as const) {
    const from = original.studentId;
    const studentId = `copy-of-${from}`;
    candidates.push({ ...candidates.find((c) => c.studentId === from)!, ...copy, studentId });
    for (const x of subjects) {
      marks.set(`${x.examSubjectId}:${studentId}`, marks.get(`${x.examSubjectId}:${from}`)!);
    }
  }
  return { ...rest, subjects, candidates, marks };
}

/** One line per student, the subjects' stats and the students without a result. */
function golden(input: ClassResultsInput): string {
  const out = computeClassResults(input);
  return [
    ...out.students.map((s) => JSON.stringify(s)),
    JSON.stringify({ subjectStats: out.subjectStats }),
    JSON.stringify({ incomplete: out.incomplete }),
    '',
  ].join('\n');
}

describe('golden results: today’s calculation, unchanged', () => {
  it('NCTB GPA: bands cut, GPA truncated, the 4th subject above 2, a failed compulsory gives 0', async () => {
    const input = makeClass(20261213, 60, NCTB_SUBJECTS, {
      mode: 'GPA',
      bands: GPA5,
      roundingMode: 'NONE',
      rules: {
        gpaMax: 5,
        optionalBonusAbove: 2,
        gpaDecimals: 2,
        gpaRounding: 'TRUNCATE',
        compulsoryFailZero: true,
      },
      meritOrder: DEFAULT_MERIT_ORDER.GPA,
      failedRanking: 'AFTER_PASSED',
    });
    await expect(golden(input)).toMatchFileSnapshot('./__golden__/results-gpa-nctb.txt');
  });

  it('GPA with half-up percentages, a one-decimal half-up GPA, no 4th-subject bonus, no compulsory-fail rule', async () => {
    const input = makeClass(7, 40, NCTB_SUBJECTS, {
      mode: 'GPA',
      bands: GPA5,
      roundingMode: 'ROUND_HALF_UP',
      rules: {
        gpaMax: 5,
        optionalBonusAbove: null,
        gpaDecimals: 1,
        gpaRounding: 'ROUND_HALF_UP',
        compulsoryFailZero: false,
      },
      meritOrder: DEFAULT_MERIT_ORDER.GPA,
      failedRanking: 'UNRANKED',
    });
    await expect(golden(input)).toMatchFileSnapshot('./__golden__/results-gpa-variant.txt');
  });

  it('division mode (Befaq): divisions by the total percentage, rounded up (CEIL)', async () => {
    const input = makeClass(1446, 40, DIVISION_SUBJECTS, {
      mode: 'DIVISION',
      bands: DIVISIONS,
      roundingMode: 'CEIL',
      rules: {
        gpaMax: 5,
        optionalBonusAbove: null,
        gpaDecimals: 2,
        gpaRounding: 'TRUNCATE',
        compulsoryFailZero: true,
      },
      meritOrder: DEFAULT_MERIT_ORDER.DIVISION,
      failedRanking: 'AFTER_PASSED',
    });
    await expect(golden(input)).toMatchFileSnapshot('./__golden__/results-division.txt');
  });

  it('GPA with a custom merit order, rolls missing and a subject wholly absent', async () => {
    const input = makeClass(
      2027,
      40,
      NCTB_SUBJECTS,
      {
        mode: 'GPA',
        bands: GPA5,
        roundingMode: 'NONE',
        rules: {
          gpaMax: 5,
          optionalBonusAbove: 2,
          gpaDecimals: 2,
          gpaRounding: 'TRUNCATE',
          compulsoryFailZero: true,
        },
        meritOrder: [
          'PERCENT',
          'FEWER_FAILED_SUBJECTS',
          'GPA_WITHOUT_OPTIONAL',
          'SUBJECT:math',
          'ROLL',
        ],
        failedRanking: 'AFTER_PASSED',
      },
      { nullRollEvery: 6, absentIn: { studentId: 's07', subjectId: 'english' } },
    );
    await expect(golden(input)).toMatchFileSnapshot('./__golden__/results-gpa-custom-order.txt');
  });

  it('marks mode (coaching): totals and percentages, pass marks without letters', async () => {
    const input = makeClass(42, 30, MARKS_SUBJECTS, {
      mode: 'MARKS',
      bands: GPA5,
      roundingMode: 'NONE',
      rules: {
        gpaMax: 5,
        optionalBonusAbove: null,
        gpaDecimals: 2,
        gpaRounding: 'TRUNCATE',
        compulsoryFailZero: true,
      },
      meritOrder: DEFAULT_MERIT_ORDER.MARKS,
      failedRanking: 'AFTER_PASSED',
    });
    await expect(golden(input)).toMatchFileSnapshot('./__golden__/results-marks.txt');
  });
});
