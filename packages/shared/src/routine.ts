import { addDays, type IsoDate } from './dates.js';
import { toAsciiDigits } from './digits.js';
import { formatWallClock, type UiLocale } from './format.js';
import type { PersonRef } from './attendance.js';

// The class routine (build program item 9, docs/plans/class-routine.md): the rules the API, the
// editor and the views share. Pure: no zod here (routine-schema.ts), so the browser loads it free.

/** The week as the routine shows it: Saturday first, in ISO weekday numbers (1 = Monday). */
export const ROUTINE_WEEK = [6, 7, 1, 2, 3, 4, 5] as const;

/** At most this many periods (breaks included) in one version's bell (RT-13). */
export const ROUTINE_MAX_PERIODS = 30;
export const ROUTINE_LABEL_MAX = 40;
export const ROUTINE_NOTE_MAX = 60;
export const ROUTINE_VERSION_NOTE_MAX = 100;
export const CLASS_ROOM_NAME_MAX = 60;
export const CLASS_ROOM_CAPACITY_MAX = 999;
/** Every cell of a section's week: 7 days × the most periods. */
export const ROUTINE_MAX_CELLS = 7 * ROUTINE_MAX_PERIODS;

/**
 * Characters no routine text may hold (the database CHECKs refuse the same): control characters,
 * the bidi marks, embeddings, overrides and isolates, the line and paragraph separators and the
 * byte order mark. The joiners Bangla needs (ZWJ, ZWNJ) are kept.
 */
export const ROUTINE_TEXT_HIDDEN =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]/;

export type RoutinePeriodKind = 'CLASS' | 'BREAK';
export const ROUTINE_PERIOD_KINDS: readonly RoutinePeriodKind[] = ['CLASS', 'BREAK'];

export type RoutineVersionState = 'CURRENT' | 'UPCOMING' | 'PAST';

// ─────────────────────────── The week ───────────────────────────

/** The routine's days: the week, Saturday first, without the institute's weekly off days (RT-4). */
export function routineWorkingDays(weeklyOffDays: readonly number[]): number[] {
  return ROUTINE_WEEK.filter((d) => !weeklyOffDays.includes(d));
}

/** The days a week shows: the working days and any day that still has cells, in week order. */
export function routineDays(workingDays: readonly number[], cellDays: readonly number[]): number[] {
  return ROUTINE_WEEK.filter((d) => workingDays.includes(d) || cellDays.includes(d));
}

// ─────────────────────────── Clock times ───────────────────────────

const CLOCK = /^(\d{1,2})[:.](\d{2})$/;

/** "HH:MM" (or H:MM, Bangla digits, a dot for the colon) → minutes after midnight; null if not. */
export function clockMinutes(value: string): number | null {
  const m = CLOCK.exec(toAsciiDigits(value.trim()));
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/** Minutes after midnight → "HH:MM". */
export function clockText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** A typed time as the API stores it ("৯.৩০" → "09:30"); null when it is not a time. */
export function normalizeClock(value: string): string | null {
  const minutes = clockMinutes(value);
  return minutes === null ? null : clockText(minutes);
}

// ─────────────────────────── The bell ───────────────────────────

export interface BellPeriodInput {
  id?: string | null;
  kind: RoutinePeriodKind;
  label?: string | null;
  shiftId?: string | null;
  startTime: string;
  endTime: string;
}

export type BellProblem =
  | { kind: 'TIME'; index: number; field: 'startTime' | 'endTime' }
  | { kind: 'ORDER'; index: number }
  | { kind: 'OVERLAP'; index: number; other: number }
  | { kind: 'TOO_MANY' };

interface Timed {
  startTime: string;
  endTime: string;
}

/** Two periods share a minute (touching ends do not: 08:00–08:40 and 08:40–09:20 are fine). */
export function periodsOverlap(a: Timed, b: Timed): boolean {
  const [as, ae, bs, be] = [a.startTime, a.endTime, b.startTime, b.endTime].map(clockMinutes);
  if (as == null || ae == null || bs == null || be == null) return false;
  return as < be && bs < ae;
}

/**
 * What is wrong with a bell (RT-3, RT-13): a time that is not HH:MM, a start not before its end,
 * two periods that overlap (named by the later one in the list and the one it overlaps), more than
 * `ROUTINE_MAX_PERIODS`. Shifts change nothing: no two periods of a version share a minute, so the
 * same time is the same period across the institute.
 */
export function bellProblems(periods: readonly BellPeriodInput[]): BellProblem[] {
  if (periods.length > ROUTINE_MAX_PERIODS) return [{ kind: 'TOO_MANY' }];
  const out: BellProblem[] = [];
  const ok: boolean[] = periods.map((p, index) => {
    const start = clockMinutes(p.startTime);
    const end = clockMinutes(p.endTime);
    if (start === null) out.push({ kind: 'TIME', index, field: 'startTime' });
    else if (end === null) out.push({ kind: 'TIME', index, field: 'endTime' });
    else if (start >= end) out.push({ kind: 'ORDER', index });
    else return true;
    return false;
  });
  periods.forEach((p, index) => {
    if (!ok[index]) return;
    for (let other = 0; other < index; other++) {
      if (ok[other] && periodsOverlap(p, periods[other]!)) {
        out.push({ kind: 'OVERLAP', index, other });
        return;
      }
    }
  });
  return out;
}

export interface RoutinePeriodLike extends Timed {
  id: string;
  kind: RoutinePeriodKind;
  shiftId: string | null;
}

const byTime = <T extends Timed>(a: T, b: T) =>
  (clockMinutes(a.startTime) ?? 0) - (clockMinutes(b.startTime) ?? 0);

/** The periods a section sees (RT-3): its shift's and the untagged ones; no shift: all. */
export function periodsForShift<T extends RoutinePeriodLike>(
  periods: readonly T[],
  shiftId: string | null,
): T[] {
  return periods
    .filter((p) => shiftId === null || p.shiftId === null || p.shiftId === shiftId)
    .sort(byTime);
}

/**
 * The periods a teacher's or a room's week shows: those of every shift they appear in (a section
 * with no shift, `null`, or none at all: every period).
 */
export function periodsForShifts<T extends RoutinePeriodLike>(
  periods: readonly T[],
  shiftIds: readonly (string | null)[],
): T[] {
  if (shiftIds.length === 0 || shiftIds.includes(null)) return [...periods].sort(byTime);
  return periods.filter((p) => p.shiftId === null || shiftIds.includes(p.shiftId)).sort(byTime);
}

/** The class periods of a view numbered 1, 2, … in time order (breaks are not numbered). */
export function classPeriodOrdinals(periods: readonly RoutinePeriodLike[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of [...periods].sort(byTime)) {
    if (p.kind === 'CLASS') out.set(p.id, out.size + 1);
  }
  return out;
}

const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
const bnDigits = (n: number) => String(n).replace(/\d/g, (d) => BN_DIGITS[Number(d)]!);

/** "১ম", "২য়", "৪র্থ", "৬ষ্ঠ", "১১তম" / "1st", "2nd", "11th". */
export function formatPeriodOrdinal(n: number, locale: UiLocale): string {
  if (locale === 'bn') {
    const suffix =
      n === 1 || n === 5 || n === 7 || n === 8 || n === 9 || n === 10
        ? 'ম'
        : n === 2 || n === 3
          ? 'য়'
          : n === 4
            ? 'র্থ'
            : n === 6
              ? 'ষ্ঠ'
              : 'তম';
    return `${bnDigits(n)}${suffix}`;
  }
  const tens = n % 100;
  const suffix =
    tens >= 11 && tens <= 13
      ? 'th'
      : n % 10 === 1
        ? 'st'
        : n % 10 === 2
          ? 'nd'
          : n % 10 === 3
            ? 'rd'
            : 'th';
  return `${n}${suffix}`;
}

/**
 * A period's times: "সকাল ৭:৩০–৮:১০" (the day-period word once when both ends share it,
 * "সকাল ১১:৪০–দুপুর ১২:২০" otherwise) / "07:30–08:10".
 */
export function formatPeriodTime(start: string, end: string, locale: UiLocale): string {
  const a = formatWallClock(start, locale);
  const b = formatWallClock(end, locale);
  if (locale === 'bn') {
    const [wordA, ...restA] = a.split(' ');
    const [wordB, ...restB] = b.split(' ');
    if (restA.length > 0 && restB.length > 0 && wordA === wordB) {
      return `${wordA} ${restA.join(' ')}–${restB.join(' ')}`;
    }
  }
  return `${a}–${b}`;
}

// ─────────────────────────── Versions ───────────────────────────

export interface RoutineVersionLike {
  id: string;
  validFrom: IsoDate;
}

/**
 * Each version's last day (the day before the next version starts, or the year's end) and its
 * state today (RT-2): UPCOMING before it starts, PAST after its last day, CURRENT between. Sorted
 * by start.
 */
export function routineVersionStates<T extends RoutineVersionLike>(
  versions: readonly T[],
  yearEnd: IsoDate,
  today: IsoDate,
): (T & { validTo: IsoDate; state: RoutineVersionState })[] {
  const sorted = [...versions].sort((a, b) => a.validFrom.localeCompare(b.validFrom));
  return sorted.map((v, i) => {
    const next = sorted[i + 1];
    const validTo = next ? addDays(next.validFrom, -1) : yearEnd;
    const state: RoutineVersionState =
      v.validFrom > today ? 'UPCOMING' : validTo < today ? 'PAST' : 'CURRENT';
    return { ...v, validTo, state };
  });
}

/** The version in force on a date: the latest that started on or before it. */
export function routineVersionOn<T extends RoutineVersionLike>(
  versions: readonly T[],
  date: IsoDate,
): T | null {
  let found: T | null = null;
  for (const v of versions) {
    if (v.validFrom <= date && (!found || v.validFrom > found.validFrom)) found = v;
  }
  return found;
}

/** The version a screen opens on: today's, else the next to come, else the last. */
export function defaultRoutineVersion<T extends RoutineVersionLike>(
  versions: readonly T[],
  today: IsoDate,
): T | null {
  const now = routineVersionOn(versions, today);
  if (now) return now;
  const sorted = [...versions].sort((a, b) => a.validFrom.localeCompare(b.validFrom));
  return sorted.find((v) => v.validFrom > today) ?? sorted.at(-1) ?? null;
}

// ─────────────────────────── Cells and conflicts ───────────────────────────

export interface RoutineCellLike {
  weekday: number;
  periodId: string;
  teacherId: string | null;
  roomId: string | null;
}

export interface RoutineCellValue extends RoutineCellLike {
  subjectId: string | null;
  note: string | null;
}

/** Another section's cell with a teacher or a room, in the same version. */
export interface RoutineBusy extends RoutineCellLike {
  sectionId: string;
}

export type RoutineConflict =
  | { weekday: number; periodId: string; kind: 'TEACHER'; teacherId: string; sectionId: string }
  | { weekday: number; periodId: string; kind: 'ROOM'; roomId: string; sectionId: string };

export const routineSlotKey = (weekday: number, periodId: string): string =>
  `${weekday}:${periodId}`;

/**
 * The clashes of a section's cells with the other sections of the version (RT-8): a teacher or a
 * room already taken at the same day and period. The database refuses the same with its unique
 * keys; this says which and where, before saving.
 */
export function routineConflicts(
  cells: readonly RoutineCellLike[],
  busy: readonly RoutineBusy[],
  sectionId: string,
): RoutineConflict[] {
  const teachers = new Map<string, RoutineBusy>();
  const rooms = new Map<string, RoutineBusy>();
  for (const b of busy) {
    if (b.sectionId === sectionId) continue;
    const slot = routineSlotKey(b.weekday, b.periodId);
    if (b.teacherId) teachers.set(`${slot}:${b.teacherId}`, b);
    if (b.roomId) rooms.set(`${slot}:${b.roomId}`, b);
  }
  const out: RoutineConflict[] = [];
  for (const c of cells) {
    const slot = routineSlotKey(c.weekday, c.periodId);
    const t = c.teacherId ? teachers.get(`${slot}:${c.teacherId}`) : undefined;
    if (t && c.teacherId) {
      out.push({
        weekday: c.weekday,
        periodId: c.periodId,
        kind: 'TEACHER',
        teacherId: c.teacherId,
        sectionId: t.sectionId,
      });
    }
    const r = c.roomId ? rooms.get(`${slot}:${c.roomId}`) : undefined;
    if (r && c.roomId) {
      out.push({
        weekday: c.weekday,
        periodId: c.periodId,
        kind: 'ROOM',
        roomId: c.roomId,
        sectionId: r.sectionId,
      });
    }
  }
  return out;
}

/** Two cells hold the same thing (subject, teacher, room and note). */
export function sameRoutineCell(a: RoutineCellValue, b: RoutineCellValue): boolean {
  return (
    a.subjectId === b.subjectId &&
    a.teacherId === b.teacherId &&
    a.roomId === b.roomId &&
    (a.note ?? null) === (b.note ?? null)
  );
}

/** A week's cells before and after, by slot (the save's writes and its audit entry). */
export function routineCellChanges<T extends RoutineCellValue>(
  before: readonly T[],
  after: readonly T[],
): { added: T[]; changed: { before: T; after: T }[]; removed: T[]; unchanged: T[] } {
  const old = new Map(before.map((c) => [routineSlotKey(c.weekday, c.periodId), c]));
  const added: T[] = [];
  const changed: { before: T; after: T }[] = [];
  const unchanged: T[] = [];
  const seen = new Set<string>();
  for (const c of after) {
    const key = routineSlotKey(c.weekday, c.periodId);
    seen.add(key);
    const b = old.get(key);
    if (!b) added.push(c);
    else if (sameRoutineCell(b, c)) unchanged.push(c);
    else changed.push({ before: b, after: c });
  }
  const removed = before.filter((c) => !seen.has(routineSlotKey(c.weekday, c.periodId)));
  return { added, changed, removed, unchanged };
}

// ─────────────────────────── API shapes ───────────────────────────

export interface RoutineShiftRef {
  id: string;
  nameBn: string;
  nameEn: string;
  startTime: string;
  endTime: string;
  isActive: boolean;
}

export interface RoutineVersionView {
  id: string;
  academicYearId: string;
  validFrom: IsoDate;
  validTo: IsoDate;
  state: RoutineVersionState;
  note: string | null;
  periodCount: number;
  cellCount: number;
}

export interface RoutineYearRef {
  id: string;
  name: string;
  startDate: IsoDate;
  endDate: IsoDate;
  isCurrent: boolean;
}

export interface RoutineVersionsResponse {
  today: IsoDate;
  year: RoutineYearRef | null;
  years: RoutineYearRef[];
  versions: RoutineVersionView[];
  /** The year's sections and the active teaching staff: the office screen's pickers. */
  sections: RoutineSectionRef[];
  teachers: RoutineStaffMember[];
}

export interface RoutinePeriodView {
  id: string;
  kind: RoutinePeriodKind;
  label: string | null;
  shiftId: string | null;
  startTime: string;
  endTime: string;
}

export interface RoutineBellPeriodView extends RoutinePeriodView {
  /** Cells on it (a used period cannot be removed). */
  cellCount: number;
}

export interface RoutineBellResponse {
  today: IsoDate;
  version: RoutineVersionView;
  editable: boolean;
  periods: RoutineBellPeriodView[];
  shifts: RoutineShiftRef[];
}

export interface ClassRoomView {
  id: string;
  name: string;
  capacity: number | null;
  sortOrder: number;
  isActive: boolean;
  /** Cells that use it, in every version. */
  cellCount: number;
}

export interface RoutineClassRef {
  id: string;
  nameBn: string;
  nameEn: string;
  nameAr: string | null;
}

export interface RoutineSectionRef {
  id: string;
  name: string;
  shiftId: string | null;
  isActive: boolean;
  classLevel: RoutineClassRef & { sortOrder: number };
  sortOrder: number;
}

export interface RoutineSubjectRef {
  id: string;
  nameBn: string;
  nameEn: string;
  nameAr: string | null;
}

export interface RoutineRoomRef {
  id: string;
  name: string;
  isActive: boolean;
}

export interface RoutineTeacherRef extends PersonRef {
  /** Still an active teacher, admin or owner here (a cell keeps a teacher who left). */
  active: boolean;
}

export interface RoutineCellView {
  weekday: number;
  periodId: string;
  section: RoutineSectionRef;
  subject: RoutineSubjectRef | null;
  teacher: RoutineTeacherRef | null;
  room: RoutineRoomRef | null;
  note: string | null;
}

/** A printed page's head: the institute as documents print it, and a section's class teacher. */
export interface RoutinePrintHeader {
  institute: {
    name: string;
    nameBn: string | null;
    nameEn: string | null;
    addressBn: string | null;
    addressEn: string | null;
    phone: string | null;
    headTitleBn: string | null;
    headTitleEn: string | null;
    logoFileId: string | null;
  };
  classTeacher: PersonRef | null;
}

export type RoutineWeekKind = 'section' | 'teacher' | 'room' | 'master' | 'my';

export interface RoutineWeek {
  today: IsoDate;
  kind: RoutineWeekKind;
  /** Today's ISO weekday, and whether today is off (a weekly off day or a holiday). */
  todayWeekday: number;
  todayOff: 'OFF_DAY' | 'HOLIDAY' | null;
  version: RoutineVersionView | null;
  /** The year's versions (to pick another). */
  versions: RoutineVersionView[];
  section: RoutineSectionRef | null;
  teacher: PersonRef | null;
  room: RoutineRoomRef | null;
  /** The days shown, Saturday first, and the institute's working days among them. */
  days: number[];
  workingDays: number[];
  /** The columns: the periods this week shows, in time order. */
  periods: RoutinePeriodView[];
  shifts: RoutineShiftRef[];
  /** For the master routine: every section of the version's year, in order. */
  sections: RoutineSectionRef[];
  cells: RoutineCellView[];
  print: RoutinePrintHeader;
  /**
   * A teacher's week ("my" and "teacher"): substitutions from today for 7 days, taken for someone
   * away (COVERING) or given for this teacher's own periods (COVERED). Empty for other views.
   */
  cover: RoutineCoverView[];
}

// ── Substitute teachers (workload item 8, SB-1 to SB-4) ──

/** A substitution on a teacher's week: the period, and who covers or is covered. */
export interface RoutineCoverView {
  id: string;
  date: IsoDate;
  weekday: number;
  startTime: string;
  endTime: string;
  section: RoutineSectionRef;
  /** The cell's subject, while the cell is still in the routine. */
  subject: RoutineSubjectRef | null;
  role: 'COVERING' | 'COVERED';
  /** The teacher away (COVERING) or the substitute (COVERED). */
  other: PersonRef;
}

/** A substitution as the office lists it. */
export interface RoutineSubstitutionView {
  id: string;
  date: IsoDate;
  entryId: string;
  startTime: string;
  endTime: string;
  section: RoutineSectionRef;
  absentTeacher: PersonRef;
  substitute: PersonRef;
  note: string | null;
  /** SB-3: the absent teacher has no approved leave that day any more. */
  teacherBack: boolean;
  /** The routine changed: the cell is gone, has another teacher, or its period moved. */
  routineChanged: boolean;
  /** The substitute has approved leave that day now. */
  substituteAway: boolean;
  /** The substitute has a class of their own at that time now (a routine edit). */
  substituteBusy: boolean;
}

/** A free teacher for a period (SB-1, SB-4): fewest periods that day first, then the subject. */
export interface SubstituteSuggestion extends PersonRef {
  /** Their routine periods that weekday plus the substitutions they take that date. */
  periodsToday: number;
  /** Substitutions they take in the 7 days ending on that date (a load, no limit, SB-4). */
  weekSubstitutions: number;
  /** They teach this subject somewhere in the routine. */
  sameSubject: boolean;
}

/** A period whose teacher is away on the date. */
export interface SubstitutePeriodView {
  entryId: string;
  period: RoutinePeriodView;
  section: RoutineSectionRef;
  subject: RoutineSubjectRef | null;
  teacher: PersonRef;
  /** SB-1: approved leave gets suggestions; a pending one is shown without. */
  leave: 'APPROVED' | 'PENDING';
  substitution: RoutineSubstitutionView | null;
  suggestions: SubstituteSuggestion[];
}

/** GET /routine/substitutes?date: the office's day. */
export interface SubstitutesDay {
  date: IsoDate;
  off: 'OFF_DAY' | 'HOLIDAY' | null;
  version: RoutineVersionView | null;
  periods: SubstitutePeriodView[];
  /** Substitutions of the date that no longer match a period above (routine edited, teacher back). */
  stale: RoutineSubstitutionView[];
}

export interface RoutineEditorSubject extends RoutineSubjectRef {
  isActive: boolean;
  /** The section's subject teachers for it (`section_subject_teachers`). */
  teacherIds: string[];
}

export interface RoutineStaffMember extends PersonRef {
  role: 'OWNER' | 'ADMIN' | 'TEACHER';
}

export interface RoutineCellInput {
  weekday: number;
  periodId: string;
  subjectId: string | null;
  teacherId: string | null;
  roomId: string | null;
  note: string | null;
}

export interface RoutineBusyView extends RoutineBusy {
  section: RoutineSectionRef;
}

export interface RoutineEditor {
  today: IsoDate;
  version: RoutineVersionView;
  editable: boolean;
  section: RoutineSectionRef;
  days: number[];
  workingDays: number[];
  periods: RoutinePeriodView[];
  cells: RoutineCellInput[];
  /** A fingerprint of the cells as loaded: the save sends it back (RT-14). */
  revision: string;
  subjects: RoutineEditorSubject[];
  staff: RoutineStaffMember[];
  /** Teachers the cells name who are not active staff any more (shown, marked). */
  formerTeachers: PersonRef[];
  rooms: RoutineRoomRef[];
  /** The other sections' cells with a teacher or a room at these periods. */
  busy: RoutineBusyView[];
}

export interface RoutineSaveResponse {
  revision: string;
  cells: RoutineCellInput[];
  changed: number;
}

export interface RoutineConflictView {
  weekday: number;
  periodId: string;
  kind: 'TEACHER' | 'ROOM';
  teacher: PersonRef | null;
  room: RoutineRoomRef | null;
  section: RoutineSectionRef;
}
