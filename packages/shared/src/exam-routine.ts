/**
 * The exam routine generator (exam tools part 4, docs/exams.md → Routine generator): a date sheet
 * drafted from rules, and the conflict checks shown for the draft and for a routine made by hand.
 * Pure and deterministic; the API gathers the input (papers, who sits which, rooms, the teacher
 * pool, off days and holidays).
 */
import type { NonWorkingDay } from './attendance.js';
import { addDays, type IsoDate } from './dates.js';
import type { ExamRoutineRules } from './exam-routine-schema.js';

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
  /** The gap days leave no exam day for it in the window. */
  'GAP_TOO_LONG',
  /** No sitting left: add days, a second start time or more papers a day. */
  'WINDOW_FULL',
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
      /** Students who sit both. */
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
 * Sets of papers sat together, for the draft: the real ones, plus for a paper nobody sits yet (no
 * students in its group, or no choices typed) one as if a student of its class and group sat it
 * with every paper all such students sit (the class's, and the group's, outside the elective
 * pool), so it is never placed beside one of those.
 */
function draftSets(papers: readonly ExamRoutinePaper[], real: readonly ExamRoutinePaperSet[]) {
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
  for (const [i, p] of papers.entries()) {
    if (sat.has(i)) continue;
    const alongside = papers
      .map((q, j) => ({ q, j }))
      .filter(
        ({ q, j }) =>
          q.examClassId === p.examClassId &&
          (j === i ||
            (!q.isElective &&
              (q.studyGroupId === null ||
                (p.studyGroupId !== null && q.studyGroupId === p.studyGroupId)))),
      )
      .map(({ j }) => j);
    add(alongside, 0);
  }
  return [...sets.values()].sort((a, b) =>
    a.papers.join(',') < b.papers.join(',') ? -1 : a.papers.join(',') > b.papers.join(',') ? 1 : 0,
  );
}

/**
 * Draft a routine. Greedy in time order: for each sitting (an exam day × a start time), for each
 * class in order, the first unplaced unit (a paper, or a combined group as one unit) in subject
 * order that fits is placed, then every later unit of that class that still fits (a group's or an
 * elective's papers sit in parallel when no student sits both). A unit fits when none of its
 * students has a paper in this sitting already, none passes the papers a day, its gap rule (and
 * any placed paper's) holds, and, when rooms exist, the sitting's students fit the seats and the
 * rooms they need are no more than the invigilators (unchecked when the pool is empty).
 */
export function draftExamRoutine(
  input: ExamRoutineInput,
  rules: ExamRoutineRules,
): ExamRoutineDraft {
  const papers = input.papers;
  const index = new Map(papers.map((p, i) => [p.id, i]));
  const sets = draftSets(papers, input.paperSets);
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

  // Each class's units in subject order (a combined unit at its paper's place in each class).
  const unitsByClass = new Map<string, number[]>();
  for (const classId of input.classes) {
    const members = papers
      .map((p, i) => ({ p, i }))
      .filter(({ p }) => p.examClassId === classId)
      .sort((a, b) => a.p.sortOrder - b.p.sortOrder || a.i - b.i)
      .map(({ i }) => unitOf.get(i)!);
    unitsByClass.set(classId, [...new Set(members)]);
  }

  const seats = input.rooms.reduce((n, c) => n + c, 0);
  const hasRooms = input.rooms.length > 0;
  // State: where each unit sits, which sets each sitting holds, each set's papers per day and its
  // placed papers with a gap rule, and each sitting's students.
  const placed = new Map<number, Sitting>();
  const inSitting = new Map<string, Set<number>>();
  const perDay: Map<IsoDate, number>[] = sets.map(() => new Map());
  const gapped: { date: IsoDate; days: number }[][] = sets.map(() => []);
  const students = new Map<string, number>();

  const fits = (u: Unit, s: Sitting, ignoreGaps = false): boolean => {
    const key = sittingKey(s.date, s.startTime);
    const here = inSitting.get(key);
    for (const [si, n] of u.sets) {
      if (here?.has(si)) return false;
      if ((perDay[si]!.get(s.date) ?? 0) + n > rules.papersPerDay) return false;
    }
    if (!ignoreGaps) {
      for (const g of u.gaps) {
        for (const si of g.sets) {
          for (let d = 1; d <= g.days; d++) {
            if (perDay[si]!.get(addDays(s.date, -d))) return false;
          }
        }
      }
      // A paper placed later whose own gap days this date falls in.
      for (const si of u.sets.keys()) {
        for (const q of gapped[si]!) {
          if (q.date > s.date && addDays(q.date, -q.days) <= s.date) return false;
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

  const place = (ui: number, s: Sitting) => {
    const u = units[ui]!;
    const key = sittingKey(s.date, s.startTime);
    placed.set(ui, s);
    const here = inSitting.get(key) ?? new Set<number>();
    for (const [si, n] of u.sets) {
      here.add(si);
      perDay[si]!.set(s.date, (perDay[si]!.get(s.date) ?? 0) + n);
    }
    inSitting.set(key, here);
    for (const g of u.gaps)
      for (const si of g.sets) gapped[si]!.push({ date: s.date, days: g.days });
    students.set(key, (students.get(key) ?? 0) + u.students);
  };

  const times = [...new Set(rules.startTimes)].sort();
  const sittings: Sitting[] = examRoutineDays(input).flatMap((date) =>
    times.map((startTime) => ({ date, startTime })),
  );
  for (const s of sittings) {
    for (const classId of input.classes) {
      for (const ui of unitsByClass.get(classId) ?? []) {
        if (!placed.has(ui) && fits(units[ui]!, s)) place(ui, s);
      }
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
    else if (
      hasRooms &&
      (u.students > seats ||
        (input.invigilators > 0 && examRoomsNeeded(u.students, input.rooms) > input.invigilators))
    ) {
      reason = 'TOO_MANY_CANDIDATES';
    } else if (rules.gaps.length > 0 && sittings.some((s) => fits(u, s, true))) {
      // It fits somewhere but for the gap days (nothing else would let it in now).
      reason = 'GAP_TOO_LONG';
    }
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
 * the same students; a paper on an off day or holiday, or outside the exam's days; more students
 * in a sitting than seats, or more rooms needed than invigilators (both only when rooms exist).
 * A paper with a date and no time is its own sitting. Papers with no date are counted.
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
  const sets = input.paperSets
    .filter((s) => s.students > 0)
    .map((s) => ({
      papers: new Set(
        s.paperIds.map((id) => index.get(id)).filter((i): i is number => i !== undefined),
      ),
      students: s.students,
    }));
  const hasRooms = input.rooms.length > 0;
  const seats = input.rooms.reduce((n, c) => n + c, 0);
  for (const sitting of sittings.values()) {
    const here = [...sitting.papers].sort((a, b) => a - b);
    const where = { date: sitting.date, startTime: sitting.startTime };
    for (let a = 0; a < here.length; a++) {
      for (let b = a + 1; b < here.length; b++) {
        const pa = here[a]!;
        const pb = here[b]!;
        const both = sets
          .filter((s) => s.papers.has(pa) && s.papers.has(pb))
          .reduce((n, s) => n + s.students, 0);
        if (both === 0) continue;
        const x = input.papers[pa]!;
        const y = input.papers[pb]!;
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
    }
    if (!hasRooms) continue;
    const sitters = sets
      .filter((s) => here.some((i) => s.papers.has(i)))
      .reduce((n, s) => n + s.students, 0);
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
