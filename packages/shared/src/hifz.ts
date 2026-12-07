import type { PersonRef, SectionRef } from './attendance.js';
import { addDays, isoWeekday, type IsoDate } from './dates.js';
import type { HifzTilawatSpan, HifzTilawatView } from './hifz-register.js';

/**
 * The Hifz tracker (madrasa pack 1b, docs/hifz.md): the owner's terms (MP-16) are sabaq (the new
 * lesson heard today), sabqi (the recent lessons, usually the current para so far) and amukhta
 * (older memorised paras, elsewhere "manzil"). One live lesson per student, day and kind.
 *
 * Positions (MP-17) are a para (juz, 1–30) and a page within it on the 15-line mushaf: about 20
 * pages a para, pages 1–30 accepted. VERIFY WITH A HAFIZIA: mushafs differ.
 */

export const HIFZ_PARAS = 30;
/** Pages accepted within a para (a 15-line mushaf has about 20; some editions more). */
export const HIFZ_MAX_PAGE = 30;
/** For pace and projection only: the 15-line mushaf's pages a para (verify with a Hafizia). */
export const HIFZ_PAGES_PER_PARA = 20;
export const HIFZ_LINES_PER_PAGE = 15;
export const HIFZ_MAX_LINES = 600;
/**
 * Mistakes (ভুল), stumbles (আটকা: stopped and went on by himself) and lokma (লোকমা: given the
 * word) are counted 0–99 a lesson (HR-1).
 */
export const HIFZ_MAX_COUNT = 99;
export const HIFZ_NOTE_MAX = 300;
/** A sabaq crosses at most one para end. */
export const HIFZ_SABAQ_MAX_PARAS = 2;
/** The recent lessons a report shows, and the pace's window. */
export const HIFZ_RECENT_DAYS = 30;
export const HIFZ_PACE_DAYS = 28;
/** Amukhta of a memorised para older than this is overdue (the overview). */
export const HIFZ_AMUKHTA_OVERDUE_DAYS = 30;

export const HIFZ_LESSON_KINDS = ['SABAQ', 'SABQI', 'AMUKHTA'] as const;
export type HifzLessonKind = (typeof HIFZ_LESSON_KINDS)[number];

/** Four fixed levels (MP-18): ভালো, মোটামুটি, দুর্বল, আবার শোনাতে হবে. */
export const HIFZ_QUALITIES = ['GOOD', 'FAIR', 'WEAK', 'REPEAT'] as const;
export type HifzQuality = (typeof HIFZ_QUALITIES)[number];
/** A revision heard this way makes its paras weak until heard well again. */
export const HIFZ_WEAK_QUALITIES: readonly HifzQuality[] = ['WEAK', 'REPEAT'];

/**
 * A para's state. A missing row is NOT_STARTED; a row can be set back to NOT_STARTED by hand
 * (rows are never deleted).
 */
export const HIFZ_PARA_STATES = ['NOT_STARTED', 'IN_PROGRESS', 'MEMORIZED'] as const;
export type HifzParaState = (typeof HIFZ_PARA_STATES)[number];

export type HifzLessonStatus = 'ACTIVE' | 'VOID';

export interface HifzSpan {
  paraFrom: number;
  /** Null: from the para's start (whole paras, as amukhta often is). */
  pageFrom: number | null;
  paraTo: number;
  /** Null: to the para's end. */
  pageTo: number | null;
}

export type HifzSpanProblem =
  'PARA_RANGE' | 'PAGE_RANGE' | 'ORDER' | 'SABAQ_TOO_LONG' | 'SABAQ_PAGES' | 'COMPLETES_NOT_SABAQ';

const inRange = (n: number, min: number, max: number) =>
  Number.isInteger(n) && n >= min && n <= max;

/** What is wrong with a lesson's span (empty: nothing). The database has the same CHECKs. */
export function hifzSpanProblems(
  kind: HifzLessonKind,
  span: HifzSpan,
  completesPara: boolean,
): HifzSpanProblem[] {
  const out: HifzSpanProblem[] = [];
  if (!inRange(span.paraFrom, 1, HIFZ_PARAS) || !inRange(span.paraTo, 1, HIFZ_PARAS)) {
    out.push('PARA_RANGE');
  }
  const pages = [span.pageFrom, span.pageTo].filter((p): p is number => p !== null);
  if (pages.some((p) => !inRange(p, 1, HIFZ_MAX_PAGE))) out.push('PAGE_RANGE');
  // A missing start page is the para's start, a missing end page its end.
  const from = span.paraFrom * 100 + (span.pageFrom ?? 0);
  const to = span.paraTo * 100 + (span.pageTo ?? 99);
  if (from > to) out.push('ORDER');
  if (kind === 'SABAQ') {
    if (span.paraTo - span.paraFrom + 1 > HIFZ_SABAQ_MAX_PARAS) out.push('SABAQ_TOO_LONG');
    if (span.pageFrom === null || span.pageTo === null) out.push('SABAQ_PAGES');
  } else if (completesPara) {
    out.push('COMPLETES_NOT_SABAQ');
  }
  return out;
}

/** Pages a sabaq covers: its lines / 15 when given, else its pages (20 a para), both ends in. */
export function sabaqPages(l: HifzSpan & { lines: number | null }): number {
  if (l.lines !== null) return l.lines / HIFZ_LINES_PER_PAGE;
  if (l.pageFrom === null || l.pageTo === null) return 0;
  if (l.paraFrom === l.paraTo) return Math.max(0, l.pageTo - l.pageFrom + 1);
  // The rest of the first para: at least its first page (a para may run past page 20).
  const restOfFirst = Math.max(1, HIFZ_PAGES_PER_PARA - l.pageFrom + 1);
  const middle = Math.max(0, l.paraTo - l.paraFrom - 1) * HIFZ_PAGES_PER_PARA;
  return restOfFirst + middle + l.pageTo;
}

/** A lesson as the para map and the pace read it. */
export interface HifzLessonFact extends HifzSpan {
  date: IsoDate;
  kind: HifzLessonKind;
  lines: number | null;
  quality: HifzQuality;
  status: HifzLessonStatus;
}

/** A stored para state (hifz_para_status). */
export interface HifzParaRow {
  para: number;
  /** What is shown: the further of the hand state and the lessons (`hifzParaState`). */
  state: HifzParaState;
  memorizedOn: IsoDate | null;
  /** The weak mark set by hand. */
  weak: boolean;
  /** The state set by hand, if any. */
  handState?: HifzParaState | null;
}

export interface HifzParaCell {
  para: number;
  state: HifzParaState;
  /** Marked weak by hand, or its last revision was weak or to be repeated. */
  weak: boolean;
  /** The weak mark set by hand only (what the para dialog edits). */
  weakByHand: boolean;
  /** The state set by hand, if any (the lessons may show it further on). */
  handState: HifzParaState | null;
  memorizedOn: IsoDate | null;
  /** The last sabqi or amukhta covering this para (voided lessons ignored). */
  lastRevisedOn: IsoDate | null;
  lastQuality: HifzQuality | null;
}

/** The 30-para map from the stored states and the lessons (voided ones ignored). */
export function hifzParaMap(rows: HifzParaRow[], lessons: HifzLessonFact[]): HifzParaCell[] {
  const byPara = new Map(rows.map((r) => [r.para, r]));
  const revisions = lessons
    .filter((l) => l.status === 'ACTIVE' && l.kind !== 'SABAQ')
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const last = new Map<number, HifzLessonFact>();
  for (const l of revisions) {
    for (let p = l.paraFrom; p <= l.paraTo; p++) last.set(p, l); // later dates overwrite
  }
  return Array.from({ length: HIFZ_PARAS }, (_, i) => {
    const para = i + 1;
    const row = byPara.get(para);
    const rev = last.get(para) ?? null;
    return {
      para,
      state: row?.state ?? 'NOT_STARTED',
      weak: (row?.weak ?? false) || (rev !== null && HIFZ_WEAK_QUALITIES.includes(rev.quality)),
      weakByHand: row?.weak ?? false,
      handState: row?.handState ?? null,
      memorizedOn: row?.state === 'MEMORIZED' ? row.memorizedOn : null,
      lastRevisedOn: rev?.date ?? null,
      lastQuality: rev?.quality ?? null,
    };
  });
}

const PARA_RANK: Record<HifzParaState, number> = { NOT_STARTED: 0, IN_PROGRESS: 1, MEMORIZED: 2 };

/** What decides a para's shown state (MP-34, review round 1 of #53). */
export interface HifzParaFacts {
  /** The state set by hand, with its date when MEMORIZED; null: never set by hand. */
  hand: { state: HifzParaState; memorizedOn: IsoDate | null } | null;
  /** The latest live sabaq that completes this para (ends in it, "completes the para"). */
  completing: { lessonId: string; date: IsoDate } | null;
  /** A live sabaq covers this para. */
  covered: boolean;
}

/**
 * A para's shown state: the further of the state set by hand and the state the live sabaq lessons
 * give (a completing sabaq: MEMORIZED on its day, a covering one: IN_PROGRESS, none: NOT_STARTED).
 * So a sabaq fixed to another para or voided takes back only what it gave, and a state set by
 * hand (memorised before joining, a para begun before) is never lost. Memorised by hand keeps its
 * own date and names no sabaq.
 */
export function hifzParaState(f: HifzParaFacts): {
  state: HifzParaState;
  memorizedOn: IsoDate | null;
  completedByLessonId: string | null;
} {
  const fromLessons: HifzParaState = f.completing
    ? 'MEMORIZED'
    : f.covered
      ? 'IN_PROGRESS'
      : 'NOT_STARTED';
  if (f.hand && PARA_RANK[f.hand.state] >= PARA_RANK[fromLessons]) {
    return {
      state: f.hand.state,
      memorizedOn: f.hand.state === 'MEMORIZED' ? f.hand.memorizedOn : null,
      completedByLessonId: null,
    };
  }
  return {
    state: fromLessons,
    memorizedOn: f.completing?.date ?? null,
    completedByLessonId: f.completing?.lessonId ?? null,
  };
}

export interface HifzSummary {
  memorized: number;
  inProgress: number;
  notStarted: number;
  weak: number;
}

export function hifzSummary(cells: HifzParaCell[]): HifzSummary {
  return {
    memorized: cells.filter((c) => c.state === 'MEMORIZED').length,
    inProgress: cells.filter((c) => c.state === 'IN_PROGRESS').length,
    notStarted: cells.filter((c) => c.state === 'NOT_STARTED').length,
    weak: cells.filter((c) => c.weak).length,
  };
}

export interface HifzPace {
  /** Sabaq pages a working week; null before any sabaq in the window. One decimal. */
  pagesPerWeek: number | null;
  pages: number;
  /** Working days counted (weekly off days and holidays left out). */
  workingDays: number;
  from: IsoDate;
  to: IsoDate;
}

/**
 * Sabaq pages a week over the last `days` days (today included), counting only working days:
 * a weekly off day or a holiday is not a day without a lesson. Voided lessons are ignored. With
 * `since` (the student's first sabaq), a student who began inside the window is measured from
 * then.
 */
export function hifzPace(input: {
  lessons: HifzLessonFact[];
  today: IsoDate;
  days?: number;
  since?: IsoDate | null;
  weeklyOffDays: readonly number[];
  holidays: ReadonlySet<IsoDate>;
}): HifzPace {
  const days = input.days ?? HIFZ_PACE_DAYS;
  const windowStart = addDays(input.today, -(days - 1));
  const from = input.since && input.since > windowStart ? input.since : windowStart;
  const to = input.today;
  const sabaq = input.lessons.filter(
    (l) => l.status === 'ACTIVE' && l.kind === 'SABAQ' && l.date >= from && l.date <= to,
  );
  const pages = sabaq.reduce((sum, l) => sum + sabaqPages(l), 0);
  let workingDays = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (!input.weeklyOffDays.includes(isoWeekday(d)) && !input.holidays.has(d)) workingDays += 1;
  }
  const weekDays = 7 - new Set(input.weeklyOffDays).size;
  const pagesPerWeek =
    sabaq.length === 0 || workingDays === 0 || weekDays <= 0
      ? null
      : Math.round((pages / workingDays) * weekDays * 10) / 10;
  return { pagesPerWeek, pages: Math.round(pages * 10) / 10, workingDays, from, to };
}

/**
 * When the remaining paras would be memorised at this pace (20 pages a para; calendar days).
 * Null without a pace, once all 30 are memorised, or further than 20 years away.
 */
export function hifzProjection(input: {
  memorizedParas: number;
  pagesPerWeek: number | null;
  today: IsoDate;
}): IsoDate | null {
  const remaining = HIFZ_PARAS - input.memorizedParas;
  if (remaining <= 0 || !input.pagesPerWeek || input.pagesPerWeek <= 0) return null;
  const days = Math.ceil(((remaining * HIFZ_PAGES_PER_PARA) / input.pagesPerWeek) * 7);
  return days > 20 * 366 ? null : addDays(input.today, days);
}

// ─────────────────────────── API views ───────────────────────────

/** A lesson as the API returns it. */
export interface HifzLessonView extends HifzSpan {
  id: string;
  studentId: string;
  sectionId: string;
  date: IsoDate;
  kind: HifzLessonKind;
  lines: number | null;
  quality: HifzQuality;
  mistakes: number;
  stumbles: number;
  /** লোকমা, prompts given (HR-1); null: not recorded (lessons heard before it was counted). */
  lokma: number | null;
  note: string | null;
  completesPara: boolean;
  status: HifzLessonStatus;
  version: number;
  /** The client's id of the save that wrote this version (a phone tells its own lost save). */
  submissionId: string;
  heardBy: PersonRef;
  updatedAt: string;
  voidReason: string | null;
}

/** GET /hifz/halaqas: the caller's halaqas (teachers) or all (admins) in the current year. */
export interface HifzHalaqasResponse {
  today: IsoDate;
  halaqas: {
    section: SectionRef;
    studentCount: number;
    /** Today's lessons heard, by kind. */
    heardToday: Record<HifzLessonKind, number>;
  }[];
}

export interface HifzDayStudent {
  id: string;
  studentCode: string;
  roll: number | null;
  nameBn: string | null;
  nameEn: string | null;
  /** The day's live lessons, by kind. */
  lessons: Partial<Record<HifzLessonKind, HifzLessonView>>;
  /** Each kind's last lesson before the day (the screen's prefill). */
  last: Partial<
    Record<
      HifzLessonKind,
      HifzSpan & { date: IsoDate; lines: number | null; completesPara: boolean }
    >
  >;
  memorizedParas: number;
  /** The day's tilawat and remark (HR-4), if recorded. */
  tilawat: HifzTilawatView | null;
  /** The last tilawat before the day that named what was recited (the closed block's hint). */
  lastTilawat: (HifzTilawatSpan & { date: IsoDate }) | null;
}

/** GET /hifz/halaqas/:sectionId/day. */
export interface HifzDay {
  today: IsoDate;
  date: IsoDate;
  section: SectionRef;
  canWrite: boolean;
  blockedReason: 'FUTURE_DATE' | 'EDIT_WINDOW_CLOSED' | null;
  students: HifzDayStudent[];
}

/** PUT /hifz/lessons and POST /hifz/lessons/:id/void. */
export interface HifzLessonResponse {
  today: IsoDate;
  lesson: HifzLessonView;
  /** A retry of an already applied submission: answered from the row, nothing changed. */
  replayed: boolean;
}

/** GET /hifz/students/:id and the guardian's GET /me/children/:id/hifz. */
export interface HifzStudentReport {
  today: IsoDate;
  student: {
    id: string;
    studentCode: string;
    nameBn: string | null;
    nameEn: string | null;
    roll: number | null;
  };
  /** The student's halaqa this year, if any. */
  section: SectionRef | null;
  paras: HifzParaCell[];
  summary: HifzSummary;
  /** The last 30 days' lessons, newest first (voided ones left out). */
  recent: HifzLessonView[];
  pace: HifzPace;
  projectedCompletion: IsoDate | null;
  /** May the caller set para states (the halaqa's teachers, OWNER/ADMIN)? */
  canEdit: boolean;
}

/** GET /hifz/overview (OWNER/ADMIN). */
export interface HifzOverview {
  today: IsoDate;
  date: IsoDate;
  halaqas: {
    section: SectionRef;
    students: number;
    sabaqHeard: number;
    /** Students without a sabaq that day. */
    missing: number;
  }[];
  weakParas: { student: HifzStudentRef; paras: number[] }[];
  /** Students with memorised paras and no amukhta in the last 30 days. */
  amukhtaOverdue: { student: HifzStudentRef; lastAmukhtaOn: IsoDate | null }[];
}

export interface HifzStudentRef {
  id: string;
  nameBn: string | null;
  nameEn: string | null;
  roll: number | null;
  sectionId: string;
}
