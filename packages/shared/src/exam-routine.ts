/**
 * The exam routine generator (exam tools part 4, docs/exams.md → Routine generator): a date sheet
 * drafted from rules or from another exam's date sheet (ET-6), and the conflict checks shown for
 * the draft and for a routine made by hand. Pure and deterministic; the API gathers the input (papers, who sits which, rooms, the teacher
 * pool, off days and holidays).
 */
import type { NonWorkingDay } from './attendance.js';
import { addDays, type IsoDate } from './dates.js';
import type { ExamRoutineRules } from './exam-routine-schema.js';
import {
  EXAM_ROUTINE_DEFAULT_START_TIME,
  EXAM_ROUTINE_MAX_START_TIMES,
  EXAM_ROUTINE_MAX_WINDOW_DAYS,
} from './exam-routine-values.js';

/** An exam subject ("paper") of the exam. */
export interface ExamRoutinePaper {
  id: string;
  examClassId: string;
  classLevelId: string;
  subjectId: string;
  /** Null: every group sits it. */
  studyGroupId: string | null;
  /** In the elective pool: sat only by those who chose it. */
  isElective: boolean;
  sortOrder: number;
}

/** A distinct set of papers some students sit, and how many sit exactly that set. */
export interface ExamRoutinePaperSet {
  paperIds: string[];
  students: number;
}

export interface ExamRoutineInput {
  startsOn: IsoDate;
  endsOn: IsoDate;
  /** Off days and holidays (from the attendance settings and the calendar). */
  nonWorkingDays: Record<IsoDate, NonWorkingDay>;
  /** Exam class ids, in class order. */
  classes: string[];
  /** In subject order within each class. */
  papers: ExamRoutinePaper[];
  paperSets: ExamRoutinePaperSet[];
  /** Seats (rows × columns) of each active exam room. */
  rooms: number[];
  /** Teachers who can be given an invigilation duty (0: not checked). */
  invigilators: number;
}

/** A paper's place in a drafted routine. */
export interface ExamRoutineSlot {
  paperId: string;
  date: IsoDate;
  startTime: string;
}

/** A paper's place in a saved routine (the time may be missing). */
export interface SavedExamRoutineSlot {
  paperId: string;
  date: IsoDate;
  startTime: string | null;
}

export const EXAM_ROUTINE_UNPLACED_REASONS = [
  /** The window has no exam day (every day off or a holiday). */
  'NO_EXAM_DAYS',
  /** More students sit it than all the seats (or the rooms the invigilators can watch) hold. */
  'TOO_MANY_CANDIDATES',
  /** The free days are what keeps it out: without them it (and more papers) would be placed. */
  'GAP_TOO_LONG',
  /** No sitting left: add days, a second start time or more papers a day. */
  'WINDOW_FULL',
  /**
   * Started from another exam's date sheet (ET-6): that exam has no dated paper of this class,
   * subject and group. Apply leaves the paper's date and time as they are.
   */
  'NOT_IN_PATTERN',
] as const;
export type ExamRoutineUnplacedReason = (typeof EXAM_ROUTINE_UNPLACED_REASONS)[number];

export interface ExamRoutineUnplaced {
  paperId: string;
  reason: ExamRoutineUnplacedReason;
}

export interface ExamRoutineDraft {
  slots: ExamRoutineSlot[];
  unplaced: ExamRoutineUnplaced[];
}

/** Why two papers in one sitting clash: an elective, a group's subject, or two of a class. */
export const EXAM_ROUTINE_CLASH_KINDS = ['CLASS', 'GROUP', 'ELECTIVE'] as const;
export type ExamRoutineClashKind = (typeof EXAM_ROUTINE_CLASH_KINDS)[number];

export type ExamRoutineConflict =
  | {
      type: 'CLASH';
      date: IsoDate;
      startTime: string | null;
      /** In paper order. */
      paperIds: [string, string];
      /**
       * Students who sit both; 0 when nobody does yet (a class with no students, an elective
       * nobody chose) but some would once they join or choose.
       */
      students: number;
      kind: ExamRoutineClashKind;
    }
  | {
      type: 'NON_WORKING_DAY';
      paperId: string;
      date: IsoDate;
      reason: NonWorkingDay['reason'];
      nameBn: string | null;
      nameEn: string | null;
    }
  | { type: 'OUTSIDE_EXAM'; paperId: string; date: IsoDate }
  | { type: 'SEATS'; date: IsoDate; startTime: string | null; students: number; seats: number }
  | {
      type: 'INVIGILATORS';
      date: IsoDate;
      startTime: string | null;
      rooms: number;
      invigilators: number;
    };
export type ExamRoutineConflictType = ExamRoutineConflict['type'];

export interface ExamRoutineConflicts {
  conflicts: ExamRoutineConflict[];
  /** Papers with no date yet. */
  unscheduled: number;
}

/**
 * POST /exams/:id/routine/preview: the draft for the rules sent, its conflicts (`unscheduled`:
 * papers left without a date), the exam days of the window and how many papers already have a
 * date or time the draft would change. `version` is what apply must send back.
 */
export interface ExamRoutinePreview extends ExamRoutineConflicts {
  version: string;
  examDays: IsoDate[];
  slots: ExamRoutineSlot[];
  unplaced: ExamRoutineUnplaced[];
  replaces: number;
  /** Papers the draft would move that already have marks: apply refuses (409 MARKS_EXIST). */
  withMarks: string[];
}

/** A dated paper of the exam whose date sheet a new routine starts from (ET-6). */
export interface ExamRoutinePatternPaper {
  classLevelId: string;
  subjectId: string;
  studyGroupId: string | null;
  date: IsoDate;
  startTime: string | null;
}

/** Another exam's date sheet: its dated papers, and its days off by today's calendar. */
export interface ExamRoutinePattern {
  papers: ExamRoutinePatternPaper[];
  /** Off days and holidays from its first paper day to its last (the attendance calendar). */
  nonWorkingDays: Record<IsoDate, NonWorkingDay>;
}

/**
 * GET /exams/:id/routine/pattern-sources: an exam whose date sheet this one can start from. Only
 * exams that date at least one of this exam's papers are listed.
 */
export interface ExamRoutinePatternSource {
  id: string;
  nameBn: string;
  nameEn: string;
  academicYear: { id: string; name: string };
  firstDay: IsoDate;
  lastDay: IsoDate;
  /** Its dated papers. */
  papers: number;
  /** This exam's papers it dates (the papers the pattern places, window allowing). */
  matched: number;
  /** Its start times for the rules form: the three most used, earliest first. */
  startTimes: string[];
}

export interface ExamRoutinePatternSources {
  /** The last exam before this one's first day, or null; when set, it is the list's first. */
  defaultId: string | null;
  /** Newest first (by last dated paper), the default first, at most 20. */
  sources: ExamRoutinePatternSource[];
}

/** Whether the exam's days run longer than the generator drafts for (422 WINDOW_TOO_LONG). */
export function examRoutineWindowTooLong(startsOn: IsoDate, endsOn: IsoDate): boolean {
  return endsOn > addDays(startsOn, EXAM_ROUTINE_MAX_WINDOW_DAYS);
}

/** A rule naming a paper the exam does not have, or a combined paper within one class. */
export type ExamRoutineRulesProblem = 'UNKNOWN_PAPER' | 'TOGETHER_SAME_CLASS';

/** The window's exam days: every date from the first to the last day that is not off. */
export function examRoutineDays(
  input: Pick<ExamRoutineInput, 'startsOn' | 'endsOn' | 'nonWorkingDays'>,
) {
  const days: IsoDate[] = [];
  for (let d = input.startsOn; d <= input.endsOn; d = addDays(d, 1)) {
    if (!input.nonWorkingDays[d]) days.push(d);
  }
  return days;
}

/** The fewest rooms (largest first) that seat `students`; all of them when even they cannot. */
export function examRoomsNeeded(students: number, rooms: readonly number[]): number {
  if (students <= 0) return 0;
  const largest = [...rooms].sort((a, b) => b - a);
  let seats = 0;
  for (const [i, cap] of largest.entries()) {
    seats += cap;
    if (seats >= students) return i + 1;
  }
  return largest.length;
}

/** Whether the rules name only this exam's papers, and combine papers of different classes. */
export function examRoutineRulesProblem(
  input: Pick<ExamRoutineInput, 'papers'>,
  rules: Pick<ExamRoutineRules, 'gaps' | 'together'>,
): ExamRoutineRulesProblem | null {
  const byId = new Map(input.papers.map((p) => [p.id, p]));
  const ids = [...rules.gaps.map((g) => g.paperId), ...rules.together.flat()];
  if (ids.some((id) => !byId.has(id))) return 'UNKNOWN_PAPER';
  for (const group of rules.together) {
    const classes = group.map((id) => byId.get(id)!.examClassId);
    if (new Set(classes).size !== classes.length) return 'TOGETHER_SAME_CLASS';
  }
  return null;
}

// ─────────────────────────── The draft ───────────────────────────

interface Sitting {
  date: IsoDate;
  startTime: string;
}

interface Unit {
  /** Paper indexes, in input order. */
  papers: number[];
  /** Set indexes touching the unit, with how many of its papers each holds. */
  sets: Map<number, number>;
  /** Real students sitting it. */
  students: number;
  /** Its papers' gap rules: the sets of that paper and the free days asked for. */
  gaps: { sets: number[]; days: number }[];
}

const sittingKey = (date: IsoDate, startTime: string | null) => `${date}|${startTime ?? ''}`;

/**
 * Sets of papers sat together, for the draft and the conflict checks: the real ones, plus for a
 * paper nobody sits yet (no students in its group, or no choices typed) placeholders with no
 * students, for each group open to it (every group of the class when the paper is common to all):
 * a student of that group who sits it, the class's common and the group's compulsory papers, and
 * every elective open to them that nobody sits yet either; and one such student more for each
 * elective open to them that others already sit, with that elective alone. So the paper never
 * lands beside a paper it may share students with once students join or choose, while two
 * electives already chosen are never tied together by it (a choose-one pool with an option nobody
 * takes still sits its chosen options side by side).
 */
function routineSets(papers: readonly ExamRoutinePaper[], real: readonly ExamRoutinePaperSet[]) {
  const index = new Map(papers.map((p, i) => [p.id, i]));
  const sets = new Map<string, { papers: number[]; students: number }>();
  const add = (ids: number[], students: number) => {
    const sorted = [...new Set(ids)].sort((a, b) => a - b);
    if (sorted.length === 0) return;
    const key = sorted.join(',');
    const seen = sets.get(key);
    if (seen) seen.students += students;
    else sets.set(key, { papers: sorted, students });
  };
  const sat = new Set<number>();
  for (const s of real) {
    const ids = s.paperIds.map((id) => index.get(id)).filter((i): i is number => i !== undefined);
    if (s.students > 0) for (const i of ids) sat.add(i);
    add(ids, Math.max(0, s.students));
  }
  // Each class's groups (null: a class without groups).
  const groupsOf = new Map<string, (string | null)[]>();
  for (const p of papers) {
    const groups = groupsOf.get(p.examClassId) ?? [];
    if (p.studyGroupId !== null && !groups.includes(p.studyGroupId)) groups.push(p.studyGroupId);
    groupsOf.set(p.examClassId, groups);
  }
  for (const [i, p] of papers.entries()) {
    if (sat.has(i)) continue;
    const classGroups = groupsOf.get(p.examClassId)!;
    const groups =
      p.studyGroupId !== null ? [p.studyGroupId] : classGroups.length > 0 ? classGroups : [null];
    for (const g of groups) {
      const open = papers
        .map((q, j) => ({ q, j }))
        .filter(
          ({ q, j }) =>
            q.examClassId === p.examClassId &&
            (j === i || q.studyGroupId === null || q.studyGroupId === g),
        );
      const base = open
        .filter(({ q, j }) => j === i || !q.isElective || !sat.has(j))
        .map(({ j }) => j);
      add(base, 0);
      for (const { q, j } of open) {
        if (j !== i && q.isElective && sat.has(j)) add([...base, j], 0);
      }
    }
  }
  // In the order of their keys (the papers joined), worked out once.
  return [...sets.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, set]) => set);
}

/**
 * Draft a routine. Greedy in time order: for each sitting (an exam day × a start time), for each
 * class in order, every unplaced unit (a paper, or a combined group as one unit) in subject order
 * that fits is placed (a group's or an elective's papers sit in parallel when no student sits
 * both). A unit fits when none of its students has a paper in this sitting already, none passes
 * the papers a day, none sat anything on its free days, and, when rooms exist, the sitting's
 * students fit the seats and the rooms they need are no more than the invigilators (unchecked when
 * the pool is empty). When subject order leaves a paper out, there are free-day rules and a draft
 * without them would place more papers, the papers with free days are tried first (a paper sat
 * first needs no free day before it), then those with the longest free days first; the draft that
 * places the most papers wins, subject order on a tie. Deterministic: the same input and rules give
 * the same draft.
 */
export function draftExamRoutine(
  input: ExamRoutineInput,
  rules: ExamRoutineRules,
): ExamRoutineDraft {
  const papers = input.papers;
  const index = new Map(papers.map((p, i) => [p.id, i]));
  const sets = routineSets(papers, input.paperSets);
  const setsOf: number[][] = papers.map(() => []);
  for (const [si, s] of sets.entries()) for (const i of s.papers) setsOf[i]!.push(si);
  const gapOf = new Map(
    rules.gaps
      .filter((g) => index.has(g.paperId))
      .map((g) => [index.get(g.paperId)!, g.days] as const),
  );

  // Units: each combined group once (its known papers), every other paper alone.
  const unitOf = new Map<number, number>();
  const units: Unit[] = [];
  const makeUnit = (ids: number[]) => {
    const u: Unit = { papers: ids, sets: new Map(), students: 0, gaps: [] };
    for (const i of ids) {
      for (const si of setsOf[i]!) u.sets.set(si, (u.sets.get(si) ?? 0) + 1);
      const days = gapOf.get(i);
      if (days) u.gaps.push({ sets: setsOf[i]!, days });
    }
    for (const si of u.sets.keys()) u.students += sets[si]!.students;
    for (const i of ids) unitOf.set(i, units.length);
    units.push(u);
  };
  for (const group of rules.together) {
    const ids = group
      .map((id) => index.get(id))
      .filter((i): i is number => i !== undefined && !unitOf.has(i));
    if (ids.length > 0) makeUnit([...new Set(ids)].sort((a, b) => a - b));
  }
  for (const i of papers.keys()) if (!unitOf.has(i)) makeUnit([i]);

  const seats = input.rooms.reduce((n, c) => n + c, 0);
  const hasRooms = input.rooms.length > 0;
  /** More students than all the seats, or than the rooms the invigilators can watch. */
  const tooMany = (u: Unit) =>
    hasRooms &&
    (u.students > seats ||
      (input.invigilators > 0 && examRoomsNeeded(u.students, input.rooms) > input.invigilators));

  // Each class's units in subject order (a combined unit at its paper's place in each class),
  // leaving out those that fit no sitting.
  const subjectOrder = new Map<string, number[]>();
  for (const classId of input.classes) {
    const members = papers
      .map((p, i) => ({ p, i }))
      .filter(({ p }) => p.examClassId === classId)
      .sort((a, b) => a.p.sortOrder - b.p.sortOrder || a.i - b.i)
      .map(({ i }) => unitOf.get(i)!)
      .filter((ui) => !tooMany(units[ui]!));
    subjectOrder.set(classId, [...new Set(members)]);
  }
  const times = [...new Set(rules.startTimes)].sort();
  const examDays = examRoutineDays(input);
  const sittings: Sitting[] = examDays.flatMap((date) =>
    times.map((startTime) => ({ date, startTime })),
  );
  // Each exam day's earlier days, nearest first, as far back as the longest free-day rule: worked
  // out once here, not on every check.
  const longest = Math.max(0, ...gapOf.values());
  const before = new Map(
    examDays.map((date) => [
      date,
      Array.from({ length: longest }, (_, d) => addDays(date, -(d + 1))),
    ]),
  );

  /** One greedy pass over the sittings, units tried in `order`; where each unit was placed. */
  const run = (order: Map<string, number[]>, withGaps: boolean): Map<number, Sitting> => {
    // State: which sets each sitting holds, each set's papers per day, each sitting's students.
    const placed = new Map<number, Sitting>();
    const inSitting = new Map<string, Set<number>>();
    const perDay: Map<IsoDate, number>[] = sets.map(() => new Map());
    const students = new Map<string, number>();
    const fits = (u: Unit, s: Sitting): boolean => {
      const key = sittingKey(s.date, s.startTime);
      const here = inSitting.get(key);
      for (const [si, n] of u.sets) {
        if (here?.has(si)) return false;
        if ((perDay[si]!.get(s.date) ?? 0) + n > rules.papersPerDay) return false;
      }
      // Sittings run in time order, so only the days before can hold a paper already.
      if (withGaps && u.gaps.length > 0) {
        const earlier = before.get(s.date)!;
        for (const g of u.gaps) {
          for (const si of g.sets) {
            for (let d = 0; d < g.days; d++) {
              if (perDay[si]!.get(earlier[d]!)) return false;
            }
          }
        }
      }
      if (hasRooms) {
        const total = (students.get(key) ?? 0) + u.students;
        if (total > seats) return false;
        if (input.invigilators > 0 && examRoomsNeeded(total, input.rooms) > input.invigilators) {
          return false;
        }
      }
      return true;
    };
    const place = (u: Unit, ui: number, s: Sitting) => {
      const key = sittingKey(s.date, s.startTime);
      placed.set(ui, s);
      const here = inSitting.get(key) ?? new Set<number>();
      for (const [si, n] of u.sets) {
        here.add(si);
        perDay[si]!.set(s.date, (perDay[si]!.get(s.date) ?? 0) + n);
      }
      inSitting.set(key, here);
      students.set(key, (students.get(key) ?? 0) + u.students);
    };
    for (const s of sittings) {
      for (const classId of input.classes) {
        for (const ui of order.get(classId) ?? []) {
          const u = units[ui]!;
          if (!placed.has(ui) && fits(u, s)) place(u, ui, s);
        }
      }
    }
    return placed;
  };
  const paperCount = (placed: Map<number, Sitting>) =>
    [...placed.keys()].reduce((n, ui) => n + units[ui]!.papers.length, 0);
  // The papers any draft could place (the others have too many candidates).
  const placeable = [...new Set([...subjectOrder.values()].flat())].reduce(
    (n, ui) => n + units[ui]!.papers.length,
    0,
  );
  /** Each class's units with the given key first (higher first), subject order otherwise. */
  const reorder = (key: (u: Unit) => number) =>
    new Map(
      [...subjectOrder].map(([classId, list]) => [
        classId,
        list
          .map((ui, k) => ({ ui, k, w: key(units[ui]!) }))
          .sort((a, b) => b.w - a.w || a.k - b.k)
          .map(({ ui }) => ui),
      ]),
    );

  let placed = run(subjectOrder, true);
  // The free days are to blame when dropping them would place more papers: then the other orders
  // are tried, and a paper still left over that the draft without them places waits for them
  // (GAP_TOO_LONG); the rest need more days (WINDOW_FULL).
  let withoutGaps: Map<number, Sitting> | null = null;
  if (paperCount(placed) < placeable && gapOf.size > 0) {
    const free = run(subjectOrder, false);
    if (paperCount(free) > paperCount(placed)) {
      for (const order of [
        reorder((u) => (u.gaps.length > 0 ? 1 : 0)),
        reorder((u) => Math.max(0, ...u.gaps.map((g) => g.days))),
      ]) {
        const other = run(order, true);
        if (paperCount(other) > paperCount(placed)) placed = other;
      }
      if (paperCount(free) > paperCount(placed)) withoutGaps = free;
    }
  }

  const slots: ExamRoutineSlot[] = [];
  const unplaced: ExamRoutineUnplaced[] = [];
  for (const [i, p] of papers.entries()) {
    const ui = unitOf.get(i)!;
    const s = placed.get(ui);
    if (s) {
      slots.push({ paperId: p.id, date: s.date, startTime: s.startTime });
      continue;
    }
    const u = units[ui]!;
    let reason: ExamRoutineUnplacedReason = 'WINDOW_FULL';
    if (sittings.length === 0) reason = 'NO_EXAM_DAYS';
    else if (tooMany(u)) reason = 'TOO_MANY_CANDIDATES';
    else if (withoutGaps?.has(ui)) reason = 'GAP_TOO_LONG';
    unplaced.push({ paperId: p.id, reason });
  }
  slots.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.startTime.localeCompare(b.startTime) ||
      index.get(a.paperId)! - index.get(b.paperId)!,
  );
  return { slots, unplaced };
}

// ─────────────────────── From the last exam's pattern (ET-6) ───────────────────────

/** What a paper matches another exam's paper on: class level, subject and group. */
export const examRoutinePatternKey = (p: {
  classLevelId: string;
  subjectId: string;
  studyGroupId: string | null;
}): string => `${p.classLevelId}|${p.subjectId}|${p.studyGroupId ?? ''}`;

/** Start times by use, most used first (earliest on a tie). */
function timesByUse(papers: readonly { startTime: string | null }[]): string[] {
  const uses = new Map<string, number>();
  for (const p of papers) if (p.startTime) uses.set(p.startTime, (uses.get(p.startTime) ?? 0) + 1);
  return [...uses.entries()]
    .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0))
    .map(([time]) => time);
}

/**
 * A date sheet's start times for the rules form: the three most used (earliest on a tie), earliest
 * first, as the rules list them. None when no paper has a time.
 */
export function examRoutinePatternStartTimes(
  papers: readonly { startTime: string | null }[],
): string[] {
  return timesByUse(papers).slice(0, EXAM_ROUTINE_MAX_START_TIMES).sort();
}

/**
 * Draft a routine from another exam's date sheet (ET-6). Each paper goes where the source's paper
 * of the same class level, subject and group sat, counted in exam days. The source's days holding
 * a paper this exam matches get an offset: their index among its counted days from the first of
 * them, so papers another class sat earlier leave no empty days. A counted day is one that is not
 * off by today's calendar, or one a source paper sat on (a holiday added since never merges two
 * days). A paper goes to the new window's exam day of that offset, at the source paper's start
 * time (its most used time, 10:00 when none, for a paper typed without one). So the order, the
 * papers sharing a day, the free days between them, the times and the combined papers carry
 * over. A paper the source does not date is `NOT_IN_PATTERN`; one whose offset is past the
 * window's last exam day is `WINDOW_FULL` (`NO_EXAM_DAYS` when the window has none). Pure and
 * deterministic.
 */
export function examRoutineFromPattern(
  input: Pick<ExamRoutineInput, 'startsOn' | 'endsOn' | 'nonWorkingDays' | 'papers'>,
  pattern: ExamRoutinePattern,
): ExamRoutineDraft {
  // The source's paper for each key; were a key there twice, the earliest sitting.
  const source = new Map<string, ExamRoutinePatternPaper>();
  const sorted = [...pattern.papers].sort(
    (a, b) => a.date.localeCompare(b.date) || (a.startTime ?? '').localeCompare(b.startTime ?? ''),
  );
  for (const p of sorted) {
    const key = examRoutinePatternKey(p);
    if (!source.has(key)) source.set(key, p);
  }
  // The source days holding a paper this exam matches; the first of them is offset 0, so papers
  // another class sat earlier leave no empty days at the start (review of #181).
  const matched = [
    ...new Set(input.papers.flatMap((p) => source.get(examRoutinePatternKey(p))?.date ?? [])),
  ].sort();
  // Each such day's offset among the counted days from the first.
  const offsets = new Map<IsoDate, number>();
  if (matched.length > 0) {
    const sat = new Set(sorted.map((p) => p.date));
    const wanted = new Set(matched);
    const last = matched[matched.length - 1]!;
    let counted = 0;
    for (let d = matched[0]!; d <= last; d = addDays(d, 1)) {
      if (wanted.has(d)) offsets.set(d, counted);
      if (sat.has(d) || !pattern.nonWorkingDays[d]) counted += 1;
    }
  }
  const fallbackTime = timesByUse(sorted)[0] ?? EXAM_ROUTINE_DEFAULT_START_TIME;
  const days = examRoutineDays(input);
  const index = new Map(input.papers.map((p, i) => [p.id, i]));

  const slots: ExamRoutineSlot[] = [];
  const unplaced: ExamRoutineUnplaced[] = [];
  for (const p of input.papers) {
    const from = source.get(examRoutinePatternKey(p));
    if (!from) {
      unplaced.push({ paperId: p.id, reason: 'NOT_IN_PATTERN' });
      continue;
    }
    const date = days[offsets.get(from.date)!];
    if (!date) {
      unplaced.push({ paperId: p.id, reason: days.length === 0 ? 'NO_EXAM_DAYS' : 'WINDOW_FULL' });
      continue;
    }
    slots.push({ paperId: p.id, date, startTime: from.startTime ?? fallbackTime });
  }
  slots.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.startTime.localeCompare(b.startTime) ||
      index.get(a.paperId)! - index.get(b.paperId)!,
  );
  return { slots, unplaced };
}

// ─────────────────────────── Conflicts ───────────────────────────

const TYPE_RANK: Record<ExamRoutineConflictType, number> = {
  CLASH: 0,
  SEATS: 1,
  INVIGILATORS: 2,
  NON_WORKING_DAY: 3,
  OUTSIDE_EXAM: 4,
};

/**
 * What is wrong with a routine (a draft, or one saved by hand): two papers in one sitting sat by
 * the same students (or that would be, by the placeholders the draft keeps for papers nobody sits
 * yet: such a clash has no students); a paper on an off day or holiday, or outside the exam's
 * days; more students in a sitting than seats, or more rooms needed than invigilators (both only
 * when rooms exist). The papers of a date with no time form one sitting of their own. Papers with
 * no date are counted.
 */
export function examRoutineConflicts(
  input: ExamRoutineInput,
  slots: readonly SavedExamRoutineSlot[],
): ExamRoutineConflicts {
  const index = new Map(input.papers.map((p, i) => [p.id, i]));
  const at = new Map<string, SavedExamRoutineSlot>();
  for (const s of slots) if (index.has(s.paperId)) at.set(s.paperId, s);
  const conflicts: (ExamRoutineConflict & { order: number })[] = [];

  for (const [i, p] of input.papers.entries()) {
    const s = at.get(p.id);
    if (!s) continue;
    const off = input.nonWorkingDays[s.date];
    if (off) {
      conflicts.push({
        type: 'NON_WORKING_DAY',
        paperId: p.id,
        date: s.date,
        reason: off.reason,
        nameBn: off.reason === 'HOLIDAY' ? off.nameBn : null,
        nameEn: off.reason === 'HOLIDAY' ? off.nameEn : null,
        order: i,
      });
    }
    if (s.date < input.startsOn || s.date > input.endsOn) {
      conflicts.push({ type: 'OUTSIDE_EXAM', paperId: p.id, date: s.date, order: i });
    }
  }

  // Sittings: the sets (students) and papers in each.
  const sittings = new Map<string, { date: IsoDate; startTime: string | null; papers: number[] }>();
  for (const s of at.values()) {
    const key = sittingKey(s.date, s.startTime);
    const sitting = sittings.get(key) ?? { date: s.date, startTime: s.startTime, papers: [] };
    sitting.papers.push(index.get(s.paperId)!);
    sittings.set(key, sitting);
  }
  const sets = routineSets(input.papers, input.paperSets);
  const setsOf: number[][] = input.papers.map(() => []);
  for (const [si, s] of sets.entries()) for (const i of s.papers) setsOf[i]!.push(si);
  const hasRooms = input.rooms.length > 0;
  const seats = input.rooms.reduce((n, c) => n + c, 0);
  const count = input.papers.length;
  for (const sitting of sittings.values()) {
    const here = [...sitting.papers].sort((a, b) => a - b);
    const where = { date: sitting.date, startTime: sitting.startTime };
    // Each set's papers in this sitting (in paper order), gathered once; then every pair of them
    // adds the set's students to that pair's clash (a set with no students still makes one).
    const inSet = new Map<number, number[]>();
    for (const i of here) {
      for (const si of setsOf[i]!) {
        const list = inSet.get(si);
        if (list) list.push(i);
        else inSet.set(si, [i]);
      }
    }
    const pairs = new Map<number, number>();
    for (const [si, list] of inSet) {
      for (let a = 0; a < list.length; a++) {
        for (let b = a + 1; b < list.length; b++) {
          const key = list[a]! * count + list[b]!;
          pairs.set(key, (pairs.get(key) ?? 0) + sets[si]!.students);
        }
      }
    }
    for (const [key, both] of [...pairs].sort((a, b) => a[0] - b[0])) {
      const pa = Math.floor(key / count);
      const x = input.papers[pa]!;
      const y = input.papers[key % count]!;
      conflicts.push({
        type: 'CLASH',
        ...where,
        paperIds: [x.id, y.id],
        students: both,
        kind:
          x.isElective || y.isElective
            ? 'ELECTIVE'
            : x.studyGroupId !== null || y.studyGroupId !== null
              ? 'GROUP'
              : 'CLASS',
        order: pa,
      });
    }
    if (!hasRooms) continue;
    let sitters = 0;
    for (const si of inSet.keys()) sitters += sets[si]!.students;
    if (sitters > seats) {
      conflicts.push({ type: 'SEATS', ...where, students: sitters, seats, order: 0 });
    }
    const needed = examRoomsNeeded(sitters, input.rooms);
    if (input.invigilators > 0 && needed > input.invigilators) {
      conflicts.push({
        type: 'INVIGILATORS',
        ...where,
        rooms: needed,
        invigilators: input.invigilators,
        order: 0,
      });
    }
  }

  const timeOf = (c: ExamRoutineConflict) => ('startTime' in c ? (c.startTime ?? '') : '');
  conflicts.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      timeOf(a).localeCompare(timeOf(b)) ||
      TYPE_RANK[a.type] - TYPE_RANK[b.type] ||
      a.order - b.order ||
      (a.type === 'CLASH' && b.type === 'CLASH'
        ? index.get(a.paperIds[1])! - index.get(b.paperIds[1])!
        : 0),
  );
  return {
    conflicts: conflicts.map(({ order: _order, ...c }) => c as ExamRoutineConflict),
    unscheduled: input.papers.filter((p) => !at.has(p.id)).length,
  };
}
