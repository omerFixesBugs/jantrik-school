import type { AttendanceCounts, PersonRef, SectionRef } from './attendance.js';
import { addDays, isoWeekday, type IsoDate } from './dates.js';
import {
  HIFZ_LESSON_KINDS,
  HIFZ_PARAS,
  HIFZ_QUALITIES,
  hifzSpanProblems,
  sabaqPages,
  type HifzLessonFact,
  type HifzLessonKind,
  type HifzLessonView,
  type HifzQuality,
  type HifzSpan,
} from './hifz.js';

/**
 * The full Hifz register (build program item 5, docs/plans/hifz-register.md; decisions HR-1 to
 * HR-12): lokma counted per lesson, the daily tilawat and remark, the weekly shabina (Saturday to
 * Friday), the monthly report and the printouts.
 *
 * Terms (HR-1): ভুল (mistake) a wrong word, letter or harakat corrected; আটকা (stumble) the student
 * stopped and went on by himself; লোকমা (lokma) the ustad gave him the word. Lessons heard before
 * lokma was counted have none recorded (null: "not recorded", never 0).
 */

/** A remark (the day's with the tilawat, the week's with the shabina): 1–300 characters. */
export const HIFZ_REMARK_MAX = 300;
/** Shabina lokma and mistakes: a whole sitting of several paras, so up to 999. */
export const HIFZ_SHABINA_MAX_COUNT = 999;
/** The week starts on Saturday (ISO weekday 6) and ends on Friday (HR-5). */
export const HIFZ_WEEK_START_WEEKDAY = 6;

// ─────────────────────────── The week ───────────────────────────

/** The Saturday on or before a calendar date (the institute's date, never the device's). */
export function hifzWeekStart(date: IsoDate): IsoDate {
  return addDays(date, -((isoWeekday(date) - HIFZ_WEEK_START_WEEKDAY + 7) % 7));
}

/** The week's Friday. */
export const hifzWeekEnd = (weekStart: IsoDate): IsoDate => addDays(weekStart, 6);

/** The seven days, Saturday to Friday. */
export function hifzWeekDates(weekStart: IsoDate): IsoDate[] {
  return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
}

/** Is this a week's first day (a Saturday)? */
export const isHifzWeekStart = (date: IsoDate): boolean =>
  isoWeekday(date) === HIFZ_WEEK_START_WEEKDAY;

/** A week belongs to the month its Friday falls in (HR-7). */
export const hifzShabinaInMonth = (weekStart: IsoDate, month: string): boolean =>
  hifzWeekEnd(weekStart).slice(0, 7) === month;

/**
 * May the caller write this week's shabina (HR-6)? Never a week still to come; teachers from its
 * Saturday until `editWindowDays` after its Friday; OWNER/ADMIN any begun week (a late edit, audited).
 */
export function hifzShabinaAccess(x: {
  weekStart: IsoDate;
  today: IsoDate;
  editWindowDays: number;
  isAdmin: boolean;
}): {
  allowed: boolean;
  blockedReason: 'FUTURE_DATE' | 'EDIT_WINDOW_CLOSED' | null;
  lateEdit: boolean;
} {
  if (x.weekStart > x.today)
    return { allowed: false, blockedReason: 'FUTURE_DATE', lateEdit: false };
  const closesOn = addDays(hifzWeekEnd(x.weekStart), x.editWindowDays);
  if (x.today <= closesOn) return { allowed: true, blockedReason: null, lateEdit: false };
  return x.isAdmin
    ? { allowed: true, blockedReason: null, lateEdit: true }
    : { allowed: false, blockedReason: 'EDIT_WINDOW_CLOSED', lateEdit: false };
}

// ─────────────────────────── Tilawat and shabina rules ───────────────────────────

/** What a tilawat names: a span (pages optional: whole paras), or nothing (all null). */
export interface HifzTilawatSpan {
  paraFrom: number | null;
  pageFrom: number | null;
  paraTo: number | null;
  pageTo: number | null;
}

export type HifzTilawatProblem = 'PARTIAL' | 'PARA_RANGE' | 'PAGE_RANGE' | 'ORDER';

/** What is wrong with a tilawat's span (empty: nothing). The database has the same CHECKs. */
export function hifzTilawatProblems(s: HifzTilawatSpan): HifzTilawatProblem[] {
  if (s.paraFrom === null && s.paraTo === null) {
    return s.pageFrom === null && s.pageTo === null ? [] : ['PARTIAL'];
  }
  if (s.paraFrom === null || s.paraTo === null) return ['PARTIAL'];
  const out: HifzTilawatProblem[] = [];
  for (const p of hifzSpanProblems('SABQI', s as HifzSpan, false)) {
    if (p === 'PARA_RANGE' || p === 'PAGE_RANGE' || p === 'ORDER') out.push(p);
  }
  return out;
}

/** A tilawat that names what was recited. */
export const hasTilawatSpan = (s: HifzTilawatSpan): s is HifzSpan =>
  s.paraFrom !== null && s.paraTo !== null;

export interface HifzShabinaCounts {
  /** Whole paras set for the week's recitation; 0: no shabina this week. */
  parasSet: number;
  parasRecited: number;
  lokma: number;
  mistakes: number;
}

export type HifzShabinaProblem = 'SET_RANGE' | 'RECITED_RANGE' | 'COUNT_RANGE';

const whole = (n: number, max: number) => Number.isInteger(n) && n >= 0 && n <= max;

/** What is wrong with a week's counts (empty: nothing). The database has the same CHECKs. */
export function hifzShabinaProblems(c: HifzShabinaCounts): HifzShabinaProblem[] {
  const out: HifzShabinaProblem[] = [];
  if (!whole(c.parasSet, HIFZ_PARAS)) out.push('SET_RANGE');
  else if (!whole(c.parasRecited, c.parasSet)) out.push('RECITED_RANGE');
  if (!whole(c.lokma, HIFZ_SHABINA_MAX_COUNT) || !whole(c.mistakes, HIFZ_SHABINA_MAX_COUNT)) {
    out.push('COUNT_RANGE');
  }
  return out;
}

// ─────────────────────────── The month (HR-7) ───────────────────────────

/** A lesson as the month reads it: its counts, and its lokma (null: not recorded). */
export interface HifzMonthLesson extends HifzLessonFact {
  mistakes: number;
  stumbles: number;
  lokma: number | null;
}

export interface HifzMonthTilawat extends HifzTilawatSpan {
  date: IsoDate;
  remark: string | null;
}

export interface HifzMonthShabina extends HifzShabinaCounts {
  weekStart: IsoDate;
  remark: string | null;
}

export interface HifzKindTotals {
  lessons: number;
  mistakes: number;
  stumbles: number;
  /** Over the lessons where lokma was recorded. */
  lokma: number;
  /** Lessons heard before lokma was counted (or never given one). */
  lokmaNotRecorded: number;
}

export interface HifzMonthSummary {
  month: string;
  /** Present and late days on the attendance register; null while ATTENDANCE is off. */
  daysPresent: number | null;
  attendance: AttendanceCounts | null;
  /** Days with a live sabaq. */
  sabaqDays: number;
  /** Days with any live lesson. */
  lessonDays: number;
  /** Days whose tilawat names what was recited (a remark alone is not a tilawat). */
  tilawatDays: number;
  byKind: Record<HifzLessonKind, HifzKindTotals>;
  total: HifzKindTotals;
  /** Sabaq pages heard in the month (lines / 15 when given), one decimal. */
  sabaqPages: number;
  qualities: Record<HifzQuality, number>;
  /** The month's last live sabaq. */
  lastSabaq: (HifzSpan & { date: IsoDate }) | null;
  /** The weeks whose Friday is in the month: held weeks (paras set > 0) and their sums. */
  shabina: {
    weeks: number;
    parasSet: number;
    parasRecited: number;
    lokma: number;
    mistakes: number;
  };
}

const emptyTotals = (): HifzKindTotals => ({
  lessons: 0,
  mistakes: 0,
  stumbles: 0,
  lokma: 0,
  lokmaNotRecorded: 0,
});

const inMonth = (date: IsoDate, month: string) => date.slice(0, 7) === month;

/** The month's live lessons, oldest first (voided ones and other months left out). */
const monthLessons = (lessons: readonly HifzMonthLesson[], month: string) =>
  lessons
    .filter((l) => l.status === 'ACTIVE' && inMonth(l.date, month))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

/** The monthly figures of one student (HR-7). Voided lessons never count. */
export function hifzMonthSummary(input: {
  month: string;
  lessons: readonly HifzMonthLesson[];
  tilawat: readonly HifzMonthTilawat[];
  shabina: readonly HifzMonthShabina[];
  attendance: AttendanceCounts | null;
}): HifzMonthSummary {
  const lessons = monthLessons(input.lessons, input.month);
  const byKind = Object.fromEntries(HIFZ_LESSON_KINDS.map((k) => [k, emptyTotals()])) as Record<
    HifzLessonKind,
    HifzKindTotals
  >;
  const total = emptyTotals();
  const qualities = Object.fromEntries(HIFZ_QUALITIES.map((q) => [q, 0])) as Record<
    HifzQuality,
    number
  >;
  let pages = 0;
  for (const l of lessons) {
    for (const t of [byKind[l.kind], total]) {
      t.lessons += 1;
      t.mistakes += l.mistakes;
      t.stumbles += l.stumbles;
      if (l.lokma === null) t.lokmaNotRecorded += 1;
      else t.lokma += l.lokma;
    }
    qualities[l.quality] += 1;
    if (l.kind === 'SABAQ') pages += sabaqPages(l);
  }
  const sabaq = lessons.filter((l) => l.kind === 'SABAQ');
  const last = sabaq.at(-1) ?? null;
  const weeks = input.shabina.filter((w) => hifzShabinaInMonth(w.weekStart, input.month));
  const a = input.attendance;
  return {
    month: input.month,
    daysPresent: a ? a.present + a.late : null,
    attendance: a ? { ...a } : null,
    sabaqDays: new Set(sabaq.map((l) => l.date)).size,
    lessonDays: new Set(lessons.map((l) => l.date)).size,
    tilawatDays: new Set(
      input.tilawat
        .filter((t) => inMonth(t.date, input.month) && hasTilawatSpan(t))
        .map((t) => t.date),
    ).size,
    byKind,
    total,
    sabaqPages: Math.round(pages * 10) / 10,
    qualities,
    lastSabaq: last
      ? {
          date: last.date,
          paraFrom: last.paraFrom,
          pageFrom: last.pageFrom,
          paraTo: last.paraTo,
          pageTo: last.pageTo,
        }
      : null,
    shabina: {
      weeks: weeks.filter((w) => w.parasSet > 0).length,
      parasSet: weeks.reduce((n, w) => n + w.parasSet, 0),
      parasRecited: weeks.reduce((n, w) => n + w.parasRecited, 0),
      lokma: weeks.reduce((n, w) => n + w.lokma, 0),
      mistakes: weeks.reduce((n, w) => n + w.mistakes, 0),
    },
  };
}

/** One day of the monthly report's table. */
export interface HifzMonthDay {
  date: IsoDate;
  lessons: Partial<Record<HifzLessonKind, HifzMonthLesson>>;
  tilawat: HifzMonthTilawat | null;
}

/** The month's days with a live lesson, a tilawat or a remark, oldest first. */
export function hifzMonthDays(input: {
  month: string;
  lessons: readonly HifzMonthLesson[];
  tilawat: readonly HifzMonthTilawat[];
}): HifzMonthDay[] {
  const days = new Map<IsoDate, HifzMonthDay>();
  const day = (date: IsoDate) => {
    let d = days.get(date);
    if (!d) {
      d = { date, lessons: {}, tilawat: null };
      days.set(date, d);
    }
    return d;
  };
  for (const l of monthLessons(input.lessons, input.month)) day(l.date).lessons[l.kind] = l;
  for (const t of input.tilawat) {
    if (inMonth(t.date, input.month) && (hasTilawatSpan(t) || t.remark)) day(t.date).tilawat = t;
  }
  return [...days.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

// ─────────────────────────── API views ───────────────────────────

/** A student's tilawat and remark of a day, as the API returns it. */
export interface HifzTilawatView extends HifzTilawatSpan {
  id: string;
  studentId: string;
  sectionId: string;
  date: IsoDate;
  remark: string | null;
  version: number;
  submissionId: string;
  recordedBy: PersonRef;
  updatedAt: string;
}

/** PUT /hifz/tilawat. */
export interface HifzTilawatResponse {
  today: IsoDate;
  tilawat: HifzTilawatView;
  /** A retry of an already applied submission: answered from the row, nothing changed. */
  replayed: boolean;
}

/** A student's shabina of a week, as the API returns it. */
export interface HifzShabinaView extends HifzShabinaCounts {
  id: string;
  studentId: string;
  sectionId: string;
  weekStart: IsoDate;
  remark: string | null;
  version: number;
  submissionId: string;
  recordedBy: PersonRef;
  updatedAt: string;
}

/** PUT /hifz/shabina. */
export interface HifzShabinaResponse {
  today: IsoDate;
  shabina: HifzShabinaView;
  replayed: boolean;
}

/** What a printed page's header carries: the institute (as documents print it) and the ustad. */
export interface HifzPrintHeader {
  institute: {
    /** The registered name, when the profile has no name in the UI's language. */
    name: string;
    nameBn: string | null;
    nameEn: string | null;
    addressBn: string | null;
    addressEn: string | null;
    phone: string | null;
    headTitleBn: string | null;
    headTitleEn: string | null;
    /** The logo's file id (its version for the image cache); null: no logo. */
    logoFileId: string | null;
  };
  /** The halaqa's class teacher, else its first teacher; null: none assigned. */
  ustad: { name: string; nameBn: string | null } | null;
}

export interface HifzWeekStudent {
  id: string;
  studentCode: string;
  roll: number | null;
  nameBn: string | null;
  nameEn: string | null;
  /**
   * The day the student left (on the register through it), or null: a leaver stays on the week
   * they left in, and the day sheet drops them after that day.
   */
  leftOn: IsoDate | null;
  /** The week's live lessons, oldest first. */
  lessons: HifzLessonView[];
  /** The week's tilawat records, oldest first. */
  tilawat: HifzTilawatView[];
  shabina: HifzShabinaView | null;
}

/** GET /hifz/halaqas/:sectionId/week. */
export interface HifzWeek {
  today: IsoDate;
  weekStart: IsoDate;
  weekEnd: IsoDate;
  dates: IsoDate[];
  section: SectionRef;
  /** May the caller write this week's shabina (HR-6)? */
  canWrite: boolean;
  blockedReason: 'FUTURE_DATE' | 'EDIT_WINDOW_CLOSED' | null;
  /** The first week of the halaqa's year (the week screen goes no further back). */
  firstWeek: IsoDate;
  students: HifzWeekStudent[];
  print: HifzPrintHeader;
}

/** GET /hifz/students/:id/month and the guardian's GET /me/children/:id/hifz/month. */
export interface HifzMonthReport {
  today: IsoDate;
  month: string;
  /** The first month of the student's year (the screen goes no further back). */
  firstMonth: string;
  student: {
    id: string;
    studentCode: string;
    nameBn: string | null;
    nameEn: string | null;
    roll: number | null;
  };
  section: SectionRef | null;
  summary: HifzMonthSummary;
  days: HifzMonthDay[];
  /** The weeks whose Friday falls in the month, oldest first. */
  shabina: HifzShabinaView[];
  /** Paras memorised now, and memorised during the month. */
  memorized: { now: number; inMonth: number };
  print: HifzPrintHeader;
}

/** GET /hifz/settings (OWNER/ADMIN). */
export interface HifzSettings {
  /** Guardians see their children's Hifz pages (HR-10); on by default. */
  guardianView: boolean;
}
