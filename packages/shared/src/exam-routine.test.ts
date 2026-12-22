import { describe, expect, it } from 'vitest';
import type { IsoDate } from './dates.js';
import {
  draftExamRoutine,
  examRoomsNeeded,
  examRoutineConflicts,
  examRoutineDays,
  examRoutineFromPattern,
  examRoutinePatternStartTimes,
  examRoutineRulesProblem,
  examRoutineWindowTooLong,
  type ExamRoutineDraft,
  type ExamRoutineInput,
  type ExamRoutinePaper,
  type ExamRoutinePaperSet,
  type ExamRoutinePattern,
  type ExamRoutinePatternPaper,
} from './exam-routine.js';
import { examRoutineRulesSchema, type ExamRoutineRules } from './exam-routine-schema.js';
import { EXAM_ROUTINE_MAX_WINDOW_DAYS } from './exam-routine-values.js';

// Exam tools part 4: the routine generator. 1 June 2026 is a Monday; Friday (5) is the weekly off
// day and 3 June a holiday in these inputs.

const paper = (
  id: string,
  examClassId: string,
  sortOrder: number,
  extra: Partial<ExamRoutinePaper> = {},
): ExamRoutinePaper => ({
  id,
  examClassId,
  classLevelId: `level-${examClassId}`,
  subjectId: `subject-${id}`,
  studyGroupId: null,
  isElective: false,
  sortOrder,
  ...extra,
});

/** Class 6: three papers everyone sits. */
const SIX = [paper('ban6', 'c6', 0), paper('eng6', 'c6', 1), paper('math6', 'c6', 2)];
/**
 * Class 9: Bangla for all; Physics (Science) and Accounting (Business); Biology and Higher Maths in
 * the Science pool.
 */
const NINE = [
  paper('ban9', 'c9', 0),
  paper('phy9', 'c9', 1, { studyGroupId: 'sci' }),
  paper('acc9', 'c9', 2, { studyGroupId: 'bus' }),
  paper('bio9', 'c9', 3, { studyGroupId: 'sci', isElective: true }),
  paper('hm9', 'c9', 4, { studyGroupId: 'sci', isElective: true }),
];
const SETS: ExamRoutinePaperSet[] = [
  { paperIds: ['ban6', 'eng6', 'math6'], students: 30 },
  { paperIds: ['ban9', 'phy9', 'bio9', 'hm9'], students: 10 },
  { paperIds: ['ban9', 'phy9', 'bio9'], students: 2 },
  { paperIds: ['ban9', 'acc9'], students: 8 },
];

/**
 * The CPU time this test process has used so far, in ms: Node's `process.cpuUsage()` (this
 * package has no Node types; the tests run in Node).
 */
const cpuMs = (): number => {
  const { user, system } = (
    globalThis as unknown as { process: { cpuUsage(): { user: number; system: number } } }
  ).process.cpuUsage();
  return (user + system) / 1000;
};

/** A fresh uuid-shaped id for the schema checks. */
let uuids = 0;
const randomUUID = () => `00000000-0000-4000-8000-${String(++uuids).padStart(12, '0')}`;

const input = (over: Partial<ExamRoutineInput> = {}): ExamRoutineInput => ({
  startsOn: '2026-06-01',
  endsOn: '2026-06-12',
  nonWorkingDays: {
    '2026-06-03': { reason: 'HOLIDAY', nameBn: 'ছুটি', nameEn: 'Holiday' },
    '2026-06-05': { reason: 'OFF_DAY' },
    '2026-06-12': { reason: 'OFF_DAY' },
  },
  classes: ['c6', 'c9'],
  papers: [...SIX, ...NINE],
  paperSets: SETS,
  rooms: [],
  invigilators: 0,
  ...over,
});

const rules = (over: Partial<ExamRoutineRules> = {}): ExamRoutineRules => ({
  ...examRoutineRulesSchema.parse({}),
  ...over,
});

const slotOf = (draft: ReturnType<typeof draftExamRoutine>, id: string) =>
  draft.slots.find((s) => s.paperId === id);
const dateOf = (draft: ReturnType<typeof draftExamRoutine>, id: string) => slotOf(draft, id)?.date;

describe('the rules (examRoutineRulesSchema)', () => {
  it('defaults to one paper a day at 10:00, no gaps and nothing combined', () => {
    expect(examRoutineRulesSchema.parse({})).toEqual({
      startTimes: ['10:00'],
      papersPerDay: 1,
      gaps: [],
      together: [],
    });
  });

  it('refuses start times out of order or repeated, and too many papers a day or gap days', () => {
    const bad = [
      { startTimes: ['14:00', '10:00'] },
      { startTimes: ['10:00', '10:00'] },
      { startTimes: ['08:00', '10:00', '12:00', '14:00'] },
      { startTimes: ['25:00'] },
      { papersPerDay: 4 },
      { papersPerDay: 0 },
      { gaps: [{ paperId: randomUUID(), days: 4 }] },
    ];
    for (const b of bad)
      expect(examRoutineRulesSchema.safeParse(b).success, JSON.stringify(b)).toBe(false);
    const id = randomUUID();
    expect(
      examRoutineRulesSchema.safeParse({
        startTimes: ['09:30', '14:00'],
        papersPerDay: 2,
        gaps: [{ paperId: id, days: 3 }],
        together: [[id, randomUUID(), randomUUID()]],
      }).success,
    ).toBe(true);
    expect(
      examRoutineRulesSchema.safeParse({
        gaps: [
          { paperId: id, days: 1 },
          { paperId: id, days: 2 },
        ],
      }).success,
    ).toBe(false);
    expect(
      examRoutineRulesSchema.safeParse({
        together: [
          [id, randomUUID()],
          [id, randomUUID()],
        ],
      }).success,
    ).toBe(false);
    expect(examRoutineRulesSchema.safeParse({ together: [[id]] }).success).toBe(false);
  });

  it('caps the rule lists, so a large body cannot make the draft slow', () => {
    const ok = (body: unknown) => examRoutineRulesSchema.safeParse(body).success;
    const gaps = (n: number) =>
      Array.from({ length: n }, () => ({ paperId: randomUUID(), days: 1 }));
    expect(ok({ gaps: gaps(200) })).toBe(true);
    expect(ok({ gaps: gaps(201) })).toBe(false);
    const group = (n: number) => Array.from({ length: n }, () => randomUUID());
    expect(ok({ together: [group(20)] })).toBe(true);
    expect(ok({ together: [group(21)] })).toBe(false);
    const groups = (n: number) => Array.from({ length: n }, () => group(2));
    expect(ok({ together: groups(100) })).toBe(true);
    expect(ok({ together: groups(101) })).toBe(false);
  });

  it('drafts for windows of up to 120 days from the first day to the last', () => {
    expect(EXAM_ROUTINE_MAX_WINDOW_DAYS).toBe(120);
    expect(examRoutineWindowTooLong('2026-06-01', '2026-06-01')).toBe(false);
    expect(examRoutineWindowTooLong('2026-06-01', '2026-09-29')).toBe(false); // + 120 days
    expect(examRoutineWindowTooLong('2026-06-01', '2026-09-30')).toBe(true);
    expect(examRoutineWindowTooLong('2026-06-01', '2036-06-01')).toBe(true);
  });

  it('names a paper the exam does not have, or a combined paper within one class', () => {
    const i = input();
    expect(
      examRoutineRulesProblem(i, { gaps: [{ paperId: 'math6', days: 1 }], together: [] }),
    ).toBe(null);
    expect(examRoutineRulesProblem(i, { gaps: [{ paperId: 'nope', days: 1 }], together: [] })).toBe(
      'UNKNOWN_PAPER',
    );
    expect(examRoutineRulesProblem(i, { gaps: [], together: [['ban6', 'ban9']] })).toBe(null);
    expect(examRoutineRulesProblem(i, { gaps: [], together: [['ban6', 'eng6']] })).toBe(
      'TOGETHER_SAME_CLASS',
    );
  });
});

describe('draftExamRoutine', () => {
  it('skips off days and holidays, and keeps each class in subject order', () => {
    expect(examRoutineDays(input())).toEqual([
      '2026-06-01',
      '2026-06-02',
      '2026-06-04',
      '2026-06-06',
      '2026-06-07',
      '2026-06-08',
      '2026-06-09',
      '2026-06-10',
      '2026-06-11',
    ]);
    const draft = draftExamRoutine(input(), rules());
    expect(draft.unplaced).toEqual([]);
    expect(SIX.map((p) => dateOf(draft, p.id))).toEqual(['2026-06-01', '2026-06-02', '2026-06-04']);
    expect(draft.slots.every((s) => s.startTime === '10:00')).toBe(true);
    const days = new Set(examRoutineDays(input()));
    expect(draft.slots.every((s) => days.has(s.date))).toBe(true);
  });

  it('puts group and elective papers in parallel, never beside a paper everyone sits', () => {
    const draft = draftExamRoutine(input(), rules());
    // Bangla first; then Physics and Accounting together (no student sits both).
    expect(dateOf(draft, 'ban9')).toBe('2026-06-01');
    expect(dateOf(draft, 'phy9')).toBe('2026-06-02');
    expect(dateOf(draft, 'acc9')).toBe('2026-06-02');
    // Biology and Higher Maths: science students sit both, so one after the other.
    expect(dateOf(draft, 'bio9')).toBe('2026-06-04');
    expect(dateOf(draft, 'hm9')).toBe('2026-06-06');
    expect(examRoutineConflicts(input(), draft.slots)).toEqual({ conflicts: [], unscheduled: 0 });
  });

  it('two start times: a second sitting a day for students with nothing yet that day', () => {
    const one = draftExamRoutine(input(), rules({ startTimes: ['10:00', '14:00'] }));
    // One paper a day per student still: the afternoon is for whoever had none.
    expect(one.slots.filter((s) => s.startTime === '14:00')).toEqual([]);
    const two = draftExamRoutine(
      input(),
      rules({ startTimes: ['10:00', '14:00'], papersPerDay: 2 }),
    );
    expect(SIX.map((p) => slotOf(two, p.id))).toEqual([
      { paperId: 'ban6', date: '2026-06-01', startTime: '10:00' },
      { paperId: 'eng6', date: '2026-06-01', startTime: '14:00' },
      { paperId: 'math6', date: '2026-06-02', startTime: '10:00' },
    ]);
  });

  it('papers a day: two in one day only at two start times, never two in one sitting', () => {
    const draft = draftExamRoutine(input(), rules({ papersPerDay: 2 }));
    // One start time: still one paper per sitting for a student.
    expect(SIX.map((p) => dateOf(draft, p.id))).toEqual(['2026-06-01', '2026-06-02', '2026-06-04']);
    const three = draftExamRoutine(
      input(),
      rules({ startTimes: ['09:00', '12:00', '15:00'], papersPerDay: 3 }),
    );
    expect(SIX.map((p) => dateOf(three, p.id))).toEqual(['2026-06-01', '2026-06-01', '2026-06-01']);
  });

  it('a gap rule keeps the days before the paper free for its students (an off day counts)', () => {
    // One free day before English: not on 2 June (Bangla on 1 June), so Maths goes first and
    // English takes 4 June (3 June, a holiday, is free).
    const one = draftExamRoutine(input(), rules({ gaps: [{ paperId: 'eng6', days: 1 }] }));
    expect(SIX.map((p) => dateOf(one, p.id))).toEqual(['2026-06-01', '2026-06-04', '2026-06-02']);
    // Two free days before Maths: 4 June has English on 2 June, so Maths waits for 6 June.
    const two = draftExamRoutine(input(), rules({ gaps: [{ paperId: 'math6', days: 2 }] }));
    expect(SIX.map((p) => dateOf(two, p.id))).toEqual(['2026-06-01', '2026-06-02', '2026-06-06']);
    // Class 9 is untouched by class 6's rules.
    expect(dateOf(two, 'phy9')).toBe('2026-06-02');
  });

  it('combines papers of different classes in one sitting', () => {
    const banglas = draftExamRoutine(input(), rules({ together: [['ban6', 'ban9']] }));
    expect(slotOf(banglas, 'ban6')).toEqual({ ...slotOf(banglas, 'ban9'), paperId: 'ban6' });
    expect(dateOf(banglas, 'ban6')).toBe('2026-06-01');
    // Class 6's Maths with class 9's Bangla: one sitting, wherever it falls.
    const mixed = draftExamRoutine(input(), rules({ together: [['math6', 'ban9']] }));
    expect(slotOf(mixed, 'math6')).toEqual({ ...slotOf(mixed, 'ban9'), paperId: 'math6' });
    expect(mixed.unplaced).toEqual([]);
    expect(examRoutineConflicts(input(), mixed.slots).conflicts).toEqual([]);
  });

  it('a paper nobody sits yet never sits beside one its class all sits', () => {
    // No choices typed yet: Biology and Higher Maths have no students.
    const sets = SETS.map((s) => ({
      ...s,
      paperIds: s.paperIds.filter((id) => !['bio9', 'hm9'].includes(id)),
    }));
    const draft = draftExamRoutine(input({ paperSets: sets }), rules());
    const compulsory = ['ban9', 'phy9'].map((id) => dateOf(draft, id));
    for (const id of ['bio9', 'hm9']) {
      expect(compulsory).not.toContain(dateOf(draft, id));
    }
    expect(draft.unplaced).toEqual([]);
    // Nor beside each other: science students take both once they choose.
    expect(dateOf(draft, 'bio9')).not.toBe(dateOf(draft, 'hm9'));
  });

  it('an elective for every group that nobody chose yet sits apart from every group’s papers', () => {
    // Class 9: Bangla and English for all, Physics (Science), Accounting (Business) and
    // Agriculture, an elective open to both groups that nobody has chosen yet.
    const papers = [
      paper('ban', 'c9', 0),
      paper('eng', 'c9', 1),
      paper('phy', 'c9', 2, { studyGroupId: 'sci' }),
      paper('acc', 'c9', 3, { studyGroupId: 'bus' }),
      paper('agr', 'c9', 4, { isElective: true }),
    ];
    const base = input({ classes: ['c9'], papers, endsOn: '2026-06-30' });
    const draft = draftExamRoutine(
      {
        ...base,
        paperSets: [
          { paperIds: ['ban', 'eng', 'phy'], students: 20 },
          { paperIds: ['ban', 'eng', 'acc'], students: 20 },
        ],
      },
      rules(),
    );
    expect(draft.unplaced).toEqual([]);
    for (const id of ['ban', 'eng', 'phy', 'acc']) {
      expect(dateOf(draft, 'agr'), id).not.toBe(dateOf(draft, id));
    }
    // Five science students then choose it: still nothing clashes.
    const later = {
      ...base,
      paperSets: [
        { paperIds: ['ban', 'eng', 'phy'], students: 15 },
        { paperIds: ['ban', 'eng', 'phy', 'agr'], students: 5 },
        { paperIds: ['ban', 'eng', 'acc'], students: 20 },
      ],
    };
    expect(examRoutineConflicts(later, draft.slots).conflicts).toEqual([]);
  });

  it('a pool option with no takers does not stop chosen options sharing a sitting, and no CLASH between them', () => {
    // Class 6: five papers for all and a choose-one religion pool; nobody takes Christianity.
    const commons = ['ban', 'eng', 'math', 'sci', 'bgs'].map((id, i) => paper(id, 'c6', i));
    const pool = ['isl', 'hin', 'bud', 'chr'].map((id, i) =>
      paper(id, 'c6', 10 + i, { isElective: true }),
    );
    const takers = { isl: 40, hin: 8, bud: 2 };
    const window = (days: number): ExamRoutineInput => ({
      startsOn: '2026-06-01',
      endsOn: `2026-06-0${days}`,
      nonWorkingDays: {},
      classes: ['c6'],
      papers: [...commons, ...pool],
      paperSets: Object.entries(takers).map(([id, students]) => ({
        paperIds: [...commons.map((p) => p.id), id],
        students,
      })),
      rooms: [],
      invigilators: 0,
    });
    // Six days: the commons, then the three chosen religions together; only Christianity (kept
    // apart from each, in case someone takes it with another) waits for a day of its own.
    const six = draftExamRoutine(window(6), rules());
    expect(six.unplaced).toEqual([{ paperId: 'chr', reason: 'WINDOW_FULL' }]);
    expect(new Set(['isl', 'hin', 'bud'].map((id) => dateOf(six, id)))).toEqual(
      new Set(['2026-06-06']),
    );
    const seven = draftExamRoutine(window(7), rules());
    expect(seven.unplaced).toEqual([]);
    // The usual hand routine, every religion in one sitting: only Christianity is flagged.
    const hand = [
      ...commons.map((p, i) => ({ paperId: p.id, date: `2026-06-0${i + 1}`, startTime: '10:00' })),
      ...pool.map((p) => ({ paperId: p.id, date: '2026-06-06', startTime: '10:00' })),
    ];
    const clashes = examRoutineConflicts(window(6), hand).conflicts.map((c) =>
      c.type === 'CLASH' ? [...c.paperIds, c.students] : c.type,
    );
    expect(clashes).toEqual([
      ['isl', 'chr', 0],
      ['hin', 'chr', 0],
      ['bud', 'chr', 0],
    ]);
  });

  it('a group with no students does not join the electives others chose', () => {
    // Class 9 with no Humanities students; a pool open to all groups, both options chosen.
    const papers = [
      paper('ban', 'c9', 0),
      paper('eng', 'c9', 1),
      paper('phy', 'c9', 2, { studyGroupId: 'sci' }),
      paper('hist', 'c9', 3, { studyGroupId: 'hum' }),
      paper('agri', 'c9', 4, { isElective: true }),
      paper('home', 'c9', 5, { isElective: true }),
    ];
    const four: ExamRoutineInput = {
      ...input({ classes: ['c9'], papers }),
      startsOn: '2026-06-01',
      endsOn: '2026-06-04',
      nonWorkingDays: {},
      paperSets: [
        { paperIds: ['ban', 'eng', 'phy', 'agri'], students: 30 },
        { paperIds: ['ban', 'eng', 'phy', 'home'], students: 20 },
      ],
    };
    const draft = draftExamRoutine(four, rules());
    expect(draft.unplaced).toEqual([]);
    expect(dateOf(draft, 'agri')).toBe(dateOf(draft, 'home'));
    expect(dateOf(draft, 'hist')).not.toBe(dateOf(draft, 'agri'));
    expect(examRoutineConflicts(four, draft.slots).conflicts).toEqual([]);
  });

  it('a half-typed pool (Biology chosen, Higher Maths not yet) keeps the two apart', () => {
    const sets = [
      { paperIds: ['ban6', 'eng6', 'math6'], students: 30 },
      { paperIds: ['ban9', 'phy9', 'bio9'], students: 12 },
      { paperIds: ['ban9', 'acc9'], students: 8 },
    ];
    const draft = draftExamRoutine(input({ paperSets: sets }), rules());
    expect(draft.unplaced).toEqual([]);
    expect(dateOf(draft, 'hm9')).not.toBe(dateOf(draft, 'bio9'));
    // Typed by hand into one sitting: flagged, with no students yet.
    const { conflicts } = examRoutineConflicts(input({ paperSets: sets }), [
      { paperId: 'bio9', date: '2026-06-01', startTime: '10:00' },
      { paperId: 'hm9', date: '2026-06-01', startTime: '10:00' },
    ]);
    expect(conflicts).toEqual([
      {
        type: 'CLASH',
        date: '2026-06-01',
        startTime: '10:00',
        paperIds: ['bio9', 'hm9'],
        students: 0,
        kind: 'ELECTIVE',
      },
    ]);
  });

  it('keeps a sitting within the seats and the rooms within the invigilators', () => {
    // 30 + 20 seats: class 6 (30) and class 9 (20) fit together.
    const fits = draftExamRoutine(input({ rooms: [30, 20] }), rules());
    expect(dateOf(fits, 'ban6')).toBe(dateOf(fits, 'ban9'));
    // 45 seats: class 9 waits for a sitting of its own.
    const small = draftExamRoutine(input({ rooms: [25, 20] }), rules());
    expect(dateOf(small, 'ban6')).toBe('2026-06-01');
    expect(dateOf(small, 'ban9')).not.toBe('2026-06-01');
    expect(small.slots.length + small.unplaced.length).toBe(8);
    // Enough seats, one invigilator: one room a sitting (30 seats), so class 9 again waits.
    const one = draftExamRoutine(input({ rooms: [30, 30], invigilators: 1 }), rules());
    expect(dateOf(one, 'ban9')).not.toBe(dateOf(one, 'ban6'));
    // No pool: invigilators are not checked.
    const none = draftExamRoutine(input({ rooms: [30, 30], invigilators: 0 }), rules());
    expect(dateOf(none, 'ban9')).toBe(dateOf(none, 'ban6'));
    expect(examRoomsNeeded(31, [20, 30, 10])).toBe(2);
    expect(examRoomsNeeded(0, [20])).toBe(0);
    expect(examRoomsNeeded(99, [20, 30])).toBe(2);
  });

  it('says why each paper could not be placed', () => {
    const allOff = draftExamRoutine(
      input({ startsOn: '2026-06-03', endsOn: '2026-06-03' }),
      rules(),
    );
    expect(allOff.slots).toEqual([]);
    expect(new Set(allOff.unplaced.map((u) => u.reason))).toEqual(new Set(['NO_EXAM_DAYS']));

    const tooMany = draftExamRoutine(input({ rooms: [20] }), rules());
    expect(tooMany.unplaced.filter((u) => u.paperId.endsWith('6'))).toEqual(
      SIX.map((p) => ({ paperId: p.id, reason: 'TOO_MANY_CANDIDATES' })),
    );

    // Two exam days (1 and 2 June): class 6 has three papers.
    const short = input({ endsOn: '2026-06-02' });
    expect(draftExamRoutine(short, rules()).unplaced).toContainEqual({
      paperId: 'math6',
      reason: 'WINDOW_FULL',
    });
    // Two papers, two days, a free day before each: the second can never have its free day.
    const pair = input({
      endsOn: '2026-06-02',
      classes: ['c6'],
      papers: SIX.slice(0, 2),
      paperSets: [{ paperIds: ['ban6', 'eng6'], students: 30 }],
    });
    expect(
      draftExamRoutine(
        pair,
        rules({
          gaps: [
            { paperId: 'ban6', days: 1 },
            { paperId: 'eng6', days: 1 },
          ],
        }),
      ).unplaced,
    ).toEqual([{ paperId: 'eng6', reason: 'GAP_TOO_LONG' }]);
    expect(draftExamRoutine(pair, rules()).unplaced).toEqual([]);
    // Three papers in two days: the days are short with or without the free day before Maths.
    const three = input({
      endsOn: '2026-06-02',
      classes: ['c6'],
      papers: SIX,
      paperSets: [{ paperIds: ['ban6', 'eng6', 'math6'], students: 30 }],
    });
    expect(
      draftExamRoutine(three, rules({ gaps: [{ paperId: 'math6', days: 1 }] })).unplaced,
    ).toEqual([{ paperId: 'math6', reason: 'WINDOW_FULL' }]);
  });

  it('puts a paper with free days first when subject order leaves no room for them', () => {
    // A class of one set; every day of the window is an exam day.
    const run = (n: number, days: number, gaps: { paperId: string; days: number }[]) => {
      const papers = Array.from({ length: n }, (_, i) => paper(`p${i}`, 'c6', i));
      return draftExamRoutine(
        {
          startsOn: '2026-06-01',
          endsOn: `2026-06-0${days}`,
          nonWorkingDays: {},
          classes: ['c6'],
          papers,
          paperSets: [{ paperIds: papers.map((p) => p.id), students: 30 }],
          rooms: [],
          invigilators: 0,
        },
        rules({ gaps }),
      );
    };
    // Two papers in two days, a free day before the second: it goes first.
    const two = run(2, 2, [{ paperId: 'p1', days: 1 }]);
    expect(two.unplaced).toEqual([]);
    expect(two.slots.map((s) => [s.paperId, s.date])).toEqual([
      ['p1', '2026-06-01'],
      ['p0', '2026-06-02'],
    ]);
    // Four papers in five days, a free day before p1 and p3: p1, p0, p2, a free day, p3.
    const four = run(4, 5, [
      { paperId: 'p1', days: 1 },
      { paperId: 'p3', days: 1 },
    ]);
    expect(four.unplaced).toEqual([]);
    expect(four.slots.map((s) => [s.paperId, s.date])).toEqual([
      ['p1', '2026-06-01'],
      ['p0', '2026-06-02'],
      ['p2', '2026-06-03'],
      ['p3', '2026-06-05'],
    ]);
    // When subject order fits, it is kept.
    expect(run(3, 4, [{ paperId: 'p2', days: 1 }]).slots.map((s) => s.paperId)).toEqual([
      'p0',
      'p1',
      'p2',
    ]);
  });

  it('gives the same draft for the same input', () => {
    const r = rules({
      startTimes: ['10:00', '14:00'],
      papersPerDay: 2,
      gaps: [{ paperId: 'math6', days: 1 }],
      together: [['eng6', 'ban9']],
    });
    const a = draftExamRoutine(input({ rooms: [30, 20, 10], invigilators: 2 }), r);
    const b = draftExamRoutine(input({ rooms: [30, 20, 10], invigilators: 2 }), r);
    expect(a).toEqual(b);
    // Shuffled sets give the same draft too.
    const c = draftExamRoutine(
      input({ rooms: [30, 20, 10], invigilators: 2, paperSets: [...SETS].reverse() }),
      r,
    );
    expect(c).toEqual(a);
  });

  it('drafts a large school with many free-day rules in well under the request budget', () => {
    // 25 classes of 300 students (three groups, a four-elective pool), the longest window (120
    // days after the first), three start times, 200 papers with three free days before them, and
    // one hall of 300 seats, so some papers are left over and every pass runs.
    let seed = 3;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const papers: ExamRoutinePaper[] = [];
    const sets = new Map<string, ExamRoutinePaperSet>();
    const classes = Array.from({ length: 25 }, (_, c) => `c${c}`);
    for (const c of classes) {
      const groups = ['sci', 'bus', 'hum'].map((g) => `${g}${c}`);
      const mine: ExamRoutinePaper[] = [];
      const add = (studyGroupId: string | null, isElective: boolean) =>
        mine.push(paper(`${c}p${mine.length}`, c, mine.length, { studyGroupId, isElective }));
      for (let i = 0; i < 10; i++) add(null, false);
      for (const g of groups) for (let i = 0; i < 3; i++) add(g, false);
      for (let i = 0; i < 4; i++) add(null, true);
      papers.push(...mine);
      for (let s = 0; s < 300; s++) {
        const g = groups[Math.floor(rnd() * 3)];
        const ids = mine
          .filter(
            (p) =>
              (p.studyGroupId === null || p.studyGroupId === g) && (!p.isElective || rnd() < 0.5),
          )
          .map((p) => p.id);
        const set = sets.get(ids.join(',')) ?? { paperIds: ids, students: 0 };
        set.students += 1;
        sets.set(ids.join(','), set);
      }
    }
    const big: ExamRoutineInput = {
      startsOn: '2026-06-01',
      endsOn: '2026-09-29',
      nonWorkingDays: {},
      classes,
      papers,
      paperSets: [...sets.values()],
      rooms: [300],
      invigilators: 0,
    };
    const r = rules({
      startTimes: ['08:00', '11:00', '14:00'],
      papersPerDay: 3,
      gaps: papers.slice(0, 200).map((p) => ({ paperId: p.id, days: 3 })),
    });
    // The CPU time the draft costs, not the time that passed: on a busy runner the other test
    // processes take turns on the cores, and the time that passed grows with them (CI once took
    // 2.54 s for what a quiet run does in 0.9 s; here 2.2 s against 1.1 s of CPU with every core
    // busy). A slower draft, or one that does far more work, still costs more CPU time.
    const started = cpuMs();
    const draft = draftExamRoutine(big, r);
    const took = cpuMs() - started;
    const reasons = new Map<string, number>();
    for (const u of draft.unplaced) reasons.set(u.reason, (reasons.get(u.reason) ?? 0) + 1);
    // The same draft as before the speed-up: how many placed, why the rest were not, and a
    // fingerprint (FNV-1a) of every slot and every paper left over.
    let hash = 0x811c9dc5;
    for (const ch of JSON.stringify(draft)) hash = Math.imul(hash ^ ch.charCodeAt(0), 0x01000193);
    expect({
      placed: draft.slots.length,
      reasons: Object.fromEntries(reasons),
      hash: (hash >>> 0).toString(16),
    }).toEqual({ placed: 536, reasons: { WINDOW_FULL: 35, GAP_TOO_LONG: 4 }, hash: '8c1e6247' });
    // About 4 s before the speed-up, 0.6-0.8 s of CPU after (a laptop; 1.1 s with every core
    // busy); generous for a slower runner.
    expect(took).toBeLessThan(2500);
  }, 30_000);
});

describe('examRoutineFromPattern (ET-6: the last exam’s date sheet)', () => {
  // The last exam sat in March 2026: 1 March is a Sunday and 6 March a Friday (off). Its papers
  // match this exam's by class level, subject and group (the `paper` helper's ids).
  const at = (
    p: ExamRoutinePaper,
    date: IsoDate,
    startTime: string | null = '10:00',
  ): ExamRoutinePatternPaper => ({
    classLevelId: p.classLevelId,
    subjectId: p.subjectId,
    studyGroupId: p.studyGroupId,
    date,
    startTime,
  });
  const [ban6, eng6, math6] = SIX as [ExamRoutinePaper, ExamRoutinePaper, ExamRoutinePaper];
  const [ban9, phy9, acc9, bio9, hm9] = NINE as [
    ExamRoutinePaper,
    ExamRoutinePaper,
    ExamRoutinePaper,
    ExamRoutinePaper,
    ExamRoutinePaper,
  ];
  /**
   * Bangla of both classes together on the 1st; English, Physics and Accounting on the 2nd; a
   * free day (the 3rd) before Maths at 2 pm on the 4th; Biology on the 5th; Friday the 6th off;
   * Higher Maths on Saturday the 7th.
   */
  const MARCH: ExamRoutinePattern = {
    papers: [
      at(ban6, '2026-03-01'),
      at(ban9, '2026-03-01'),
      at(eng6, '2026-03-02'),
      at(phy9, '2026-03-02'),
      at(acc9, '2026-03-02'),
      at(math6, '2026-03-04', '14:00'),
      at(bio9, '2026-03-05'),
      at(hm9, '2026-03-07'),
    ],
    nonWorkingDays: { '2026-03-06': { reason: 'OFF_DAY' } },
  };
  const slots = (draft: ExamRoutineDraft) =>
    Object.fromEntries(draft.slots.map((s) => [s.paperId, `${s.date} ${s.startTime}`]));

  it('keeps the offsets in exam days across off days and holidays, and the start times', () => {
    // This exam's days: 1, 2, 4 (the 3rd a holiday, the 5th a Friday), 6, 7, 8 June…
    const draft = examRoutineFromPattern(input(), MARCH);
    expect(draft.unplaced).toEqual([]);
    expect(slots(draft)).toEqual({
      ban6: '2026-06-01 10:00',
      ban9: '2026-06-01 10:00',
      eng6: '2026-06-02 10:00',
      phy9: '2026-06-02 10:00',
      acc9: '2026-06-02 10:00',
      // The free day before Maths is kept (the 4th stays empty), at 2 pm as before.
      math6: '2026-06-06 14:00',
      bio9: '2026-06-07 10:00',
      // The source's Friday was off: Higher Maths sat the next counted day, so here too.
      hm9: '2026-06-08 10:00',
    });
    // In date, time and paper order, like the generator's draft; and it checks clean.
    expect(draft.slots.map((s) => s.paperId)).toEqual([
      'ban6',
      'ban9',
      'eng6',
      'phy9',
      'acc9',
      'math6',
      'bio9',
      'hm9',
    ]);
    expect(examRoutineConflicts(input(), draft.slots)).toEqual({ conflicts: [], unscheduled: 0 });
  });

  it('keeps two papers of a day apart by their times, and combined papers together', () => {
    const draft = examRoutineFromPattern(input(), {
      papers: [
        at(ban6, '2026-03-02', '09:30'),
        at(eng6, '2026-03-02', '14:00'),
        at(ban9, '2026-03-02', '09:30'),
        at(math6, '2026-03-03', '09:30'),
      ],
      nonWorkingDays: {},
    });
    expect(slots(draft)).toEqual({
      ban6: '2026-06-01 09:30',
      ban9: '2026-06-01 09:30',
      eng6: '2026-06-01 14:00',
      math6: '2026-06-02 09:30',
    });
    // The rest of class 9 is not in that pattern.
    expect(draft.unplaced).toEqual(
      ['phy9', 'acc9', 'bio9', 'hm9'].map((paperId) => ({ paperId, reason: 'NOT_IN_PATTERN' })),
    );
  });

  it('leaves out papers the source does not date, or of another group', () => {
    const pattern: ExamRoutinePattern = {
      ...MARCH,
      // Higher Maths undated there (not in the pattern); Physics there was of the Business group.
      papers: MARCH.papers
        .filter((p) => p.subjectId !== hm9.subjectId)
        .map((p) => (p.subjectId === phy9.subjectId ? { ...p, studyGroupId: 'bus' } : p)),
    };
    const draft = examRoutineFromPattern(input(), pattern);
    expect(draft.unplaced).toEqual([
      { paperId: 'phy9', reason: 'NOT_IN_PATTERN' },
      { paperId: 'hm9', reason: 'NOT_IN_PATTERN' },
    ]);
    expect(slots(draft)['bio9']).toBe('2026-06-07 10:00');
    // Nothing matches an empty pattern.
    const none = examRoutineFromPattern(input(), { papers: [], nonWorkingDays: {} });
    expect(none.slots).toEqual([]);
    expect(none.unplaced.every((u) => u.reason === 'NOT_IN_PATTERN')).toBe(true);
    expect(none.unplaced).toHaveLength(SIX.length + NINE.length);
  });

  it('leaves out what falls past the last exam day (WINDOW_FULL), all when none (NO_EXAM_DAYS)', () => {
    // 1 to 6 June: exam days 1, 2, 4 and 6; Biology and Higher Maths fall after.
    const short = examRoutineFromPattern(input({ endsOn: '2026-06-06' }), MARCH);
    expect(short.unplaced).toEqual([
      { paperId: 'bio9', reason: 'WINDOW_FULL' },
      { paperId: 'hm9', reason: 'WINDOW_FULL' },
    ]);
    expect(slots(short)['math6']).toBe('2026-06-06 14:00');
    // A Friday alone: no exam day at all.
    const friday = examRoutineFromPattern(
      input({ startsOn: '2026-06-05', endsOn: '2026-06-05' }),
      MARCH,
    );
    expect(friday.slots).toEqual([]);
    expect(new Set(friday.unplaced.map((u) => u.reason))).toEqual(new Set(['NO_EXAM_DAYS']));
  });

  it('counts from the first day of a paper this exam matches, not the source’s first day', () => {
    // The source sat class 6 on 1 to 3 March and class 9 on 4 and 5 March; a class 9 exam starts
    // with class 9's first paper on its first exam day, its gaps kept (review of #181).
    const nineOnly = input({ endsOn: '2026-06-04', classes: ['c9'], papers: NINE, paperSets: [] });
    const draft = examRoutineFromPattern(nineOnly, {
      papers: [
        at(ban6, '2026-03-01'),
        at(eng6, '2026-03-02'),
        at(math6, '2026-03-03'),
        at(ban9, '2026-03-04'),
        at(phy9, '2026-03-05'),
        at(acc9, '2026-03-05'),
        // A free day (Friday the 6th off, Saturday the 7th free) before Biology on the 8th.
        at(bio9, '2026-03-08'),
      ],
      nonWorkingDays: { '2026-03-06': { reason: 'OFF_DAY' } },
    });
    expect(slots(draft)).toEqual({
      ban9: '2026-06-01 10:00',
      phy9: '2026-06-02 10:00',
      acc9: '2026-06-02 10:00',
    });
    // Exam days 1, 2 and 4 June (the 3rd a holiday): Biology's free day takes the 4th, so it is
    // past the window; Higher Maths is not in the pattern.
    expect(draft.unplaced).toEqual([
      { paperId: 'bio9', reason: 'WINDOW_FULL' },
      { paperId: 'hm9', reason: 'NOT_IN_PATTERN' },
    ]);
    const longer = examRoutineFromPattern(input({ classes: ['c9'], papers: NINE }), {
      papers: [at(ban6, '2026-03-01'), at(ban9, '2026-03-04'), at(bio9, '2026-03-08')],
      nonWorkingDays: { '2026-03-06': { reason: 'OFF_DAY' } },
    });
    expect(slots(longer)).toEqual({ ban9: '2026-06-01 10:00', bio9: '2026-06-06 10:00' });
  });

  it('never merges two days: a source paper on a day off by today’s calendar keeps its own day', () => {
    // A holiday was added on 2 March after English sat that day.
    const draft = examRoutineFromPattern(input(), {
      papers: [at(ban6, '2026-03-01'), at(eng6, '2026-03-02'), at(math6, '2026-03-03')],
      nonWorkingDays: { '2026-03-02': { reason: 'HOLIDAY', nameBn: 'ছুটি', nameEn: 'Holiday' } },
    });
    expect(slots(draft)).toMatchObject({
      ban6: '2026-06-01 10:00',
      eng6: '2026-06-02 10:00',
      math6: '2026-06-04 10:00',
    });
  });

  it('gives a paper typed without a time the source’s most used time (10:00 when none)', () => {
    const mixed = examRoutineFromPattern(input(), {
      papers: [
        at(ban6, '2026-03-01', '09:00'),
        at(eng6, '2026-03-02', '09:00'),
        at(math6, '2026-03-03', null),
      ],
      nonWorkingDays: {},
    });
    expect(slots(mixed)['math6']).toBe('2026-06-04 09:00');
    const timeless = examRoutineFromPattern(input(), {
      papers: [at(ban6, '2026-03-01', null)],
      nonWorkingDays: {},
    });
    expect(slots(timeless)['ban6']).toBe('2026-06-01 10:00');
  });

  it('is deterministic: the same exam and pattern, in any order, give the same draft', () => {
    const draft = examRoutineFromPattern(input(), MARCH);
    expect(examRoutineFromPattern(input(), MARCH)).toEqual(draft);
    const reversed = { ...MARCH, papers: [...MARCH.papers].reverse() };
    expect(examRoutineFromPattern(input(), reversed)).toEqual(draft);
  });

  it('offers the three most used start times, earliest first', () => {
    const times = (list: (string | null)[]) =>
      examRoutinePatternStartTimes(list.map((startTime) => ({ startTime })));
    expect(times(['14:00', '10:00', '10:00', '09:00', '16:00', '16:00', null])).toEqual([
      '09:00',
      '10:00',
      '16:00',
    ]);
    expect(times(['14:00', '10:00', '14:00'])).toEqual(['10:00', '14:00']);
    expect(times([null])).toEqual([]);
  });
});

describe('examRoutineConflicts', () => {
  it('names clashes by kind, off days, holidays, days outside the exam, seats and invigilators', () => {
    const i = input({ rooms: [25, 20], invigilators: 1 });
    const { conflicts, unscheduled } = examRoutineConflicts(i, [
      // Class 6: two papers at once.
      { paperId: 'ban6', date: '2026-06-01', startTime: '10:00' },
      { paperId: 'eng6', date: '2026-06-01', startTime: '10:00' },
      // Class 9: Bangla and Physics at once (a group's subject), Biology with Higher Maths (the
      // pool); Accounting beside Biology is no clash (no student sits both).
      { paperId: 'ban9', date: '2026-06-02', startTime: '10:00' },
      { paperId: 'phy9', date: '2026-06-02', startTime: '10:00' },
      { paperId: 'bio9', date: '2026-06-04', startTime: null },
      { paperId: 'hm9', date: '2026-06-04', startTime: null },
      { paperId: 'acc9', date: '2026-06-04', startTime: null },
      // A holiday, and a Friday after the exam.
      { paperId: 'math6', date: '2026-06-03', startTime: '10:00' },
    ]);
    expect(unscheduled).toBe(0);
    expect(conflicts).toEqual([
      {
        type: 'CLASH',
        date: '2026-06-01',
        startTime: '10:00',
        paperIds: ['ban6', 'eng6'],
        students: 30,
        kind: 'CLASS',
      },
      // 30 students in a 25-seat room: two rooms, one invigilator.
      { type: 'INVIGILATORS', date: '2026-06-01', startTime: '10:00', rooms: 2, invigilators: 1 },
      {
        type: 'CLASH',
        date: '2026-06-02',
        startTime: '10:00',
        paperIds: ['ban9', 'phy9'],
        students: 12,
        kind: 'GROUP',
      },
      {
        type: 'NON_WORKING_DAY',
        paperId: 'math6',
        date: '2026-06-03',
        reason: 'HOLIDAY',
        nameBn: 'ছুটি',
        nameEn: 'Holiday',
      },
      // Every paper of class 6 needs both rooms.
      { type: 'INVIGILATORS', date: '2026-06-03', startTime: '10:00', rooms: 2, invigilators: 1 },
      {
        type: 'CLASH',
        date: '2026-06-04',
        startTime: null,
        paperIds: ['bio9', 'hm9'],
        students: 10,
        kind: 'ELECTIVE',
      },
    ]);

    const more = examRoutineConflicts(input({ rooms: [20] }), [
      { paperId: 'ban6', date: '2026-06-01', startTime: '10:00' },
      { paperId: 'ban9', date: '2026-06-12', startTime: '10:00' },
      { paperId: 'phy9', date: '2026-06-13', startTime: '10:00' },
    ]);
    expect(more.unscheduled).toBe(5);
    expect(more.conflicts).toEqual([
      { type: 'SEATS', date: '2026-06-01', startTime: '10:00', students: 30, seats: 20 },
      {
        type: 'NON_WORKING_DAY',
        paperId: 'ban9',
        date: '2026-06-12',
        reason: 'OFF_DAY',
        nameBn: null,
        nameEn: null,
      },
      { type: 'OUTSIDE_EXAM', paperId: 'phy9', date: '2026-06-13' },
    ]);
  });

  it('flags clashes nobody sits yet (no students, no choices) with no students counted', () => {
    // A class with no students yet, every paper in one sitting.
    const empty = examRoutineConflicts(
      input({ classes: ['c6'], papers: SIX, paperSets: [] }),
      SIX.map((p) => ({ paperId: p.id, date: '2026-06-01', startTime: '10:00' })),
    );
    const clash = (a: string, b: string, kind: string) => ({
      type: 'CLASH',
      date: '2026-06-01',
      startTime: '10:00',
      paperIds: [a, b],
      students: 0,
      kind,
    });
    expect(empty.conflicts).toEqual([
      clash('ban6', 'eng6', 'CLASS'),
      clash('ban6', 'math6', 'CLASS'),
      clash('eng6', 'math6', 'CLASS'),
    ]);
    // Biology (nobody has chosen it yet) beside Bangla, and Accounting (no business students)
    // beside Physics, which science students sit: Accounting and Physics never meet.
    const sets = SETS.filter((s) => !s.paperIds.includes('acc9')).map((s) => ({
      ...s,
      paperIds: s.paperIds.filter((id) => id !== 'bio9'),
    }));
    const unchosen = examRoutineConflicts(input({ paperSets: sets }), [
      { paperId: 'ban9', date: '2026-06-01', startTime: '10:00' },
      { paperId: 'bio9', date: '2026-06-01', startTime: '10:00' },
      { paperId: 'phy9', date: '2026-06-02', startTime: '10:00' },
      { paperId: 'acc9', date: '2026-06-02', startTime: '10:00' },
      { paperId: 'hm9', date: '2026-06-04', startTime: '10:00' },
      { paperId: 'ban6', date: '2026-06-04', startTime: '10:00' },
    ]);
    expect(unchosen.conflicts).toEqual([
      {
        type: 'CLASH',
        date: '2026-06-01',
        startTime: '10:00',
        paperIds: ['ban9', 'bio9'],
        students: 0,
        kind: 'ELECTIVE',
      },
    ]);
  });

  it('no rooms: neither seats nor invigilators are checked', () => {
    const { conflicts } = examRoutineConflicts(input({ rooms: [], invigilators: 1 }), [
      { paperId: 'ban6', date: '2026-06-01', startTime: '10:00' },
      { paperId: 'ban9', date: '2026-06-01', startTime: '10:00' },
    ]);
    expect(conflicts).toEqual([]);
  });
});
