import {
  HIFZ_MAX_COUNT,
  HIFZ_MAX_PAGE,
  HIFZ_PAGES_PER_PARA,
  HIFZ_PARAS,
  HIFZ_REMARK_MAX,
  hifzSpanProblems,
  hifzTilawatProblems,
  toAsciiDigits,
  type HifzDayStudent,
  type HifzLessonInput,
  type HifzLessonKind,
  type HifzLessonView,
  type HifzParaCell,
  type HifzParaState,
  type HifzQuality,
  type HifzSpanProblem,
  type HifzTilawatInput,
  type HifzTilawatProblem,
  type HifzTilawatView,
  type IsoDate,
} from '@jantrik/shared';

/** What the ustad sets for one lesson (one kind of one student on a day). */
export interface LessonForm {
  paraFrom: number;
  pageFrom: number | null;
  paraTo: number;
  pageTo: number | null;
  /** Not chosen yet: the lesson cannot be saved. */
  quality: HifzQuality | null;
  mistakes: number;
  stumbles: number;
  /**
   * লোকমা (HR-1): the times the ustad gave the word. null: not recorded (a lesson heard before
   * lokma was counted, left so until the ustad sets it; never sent, so the server keeps it).
   */
  lokma: number | null;
  note: string;
  completesPara: boolean;
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** The form of a lesson already heard. */
export const formOf = (l: HifzLessonView): LessonForm => ({
  paraFrom: l.paraFrom,
  pageFrom: l.pageFrom,
  paraTo: l.paraTo,
  pageTo: l.pageTo,
  quality: l.quality,
  mistakes: l.mistakes,
  stumbles: l.stumbles,
  lokma: l.lokma,
  note: l.note ?? '',
  completesPara: l.completesPara,
});

/**
 * Where a lesson not heard yet starts: the sabaq goes on from the page after the last one, the
 * same length; after the last pages of a para (20 on the 15-line mushaf) or a sabaq that
 * completed its para, from page 1 of the next para; after para 30, nothing is offered (the plain
 * form). Sabqi and amukhta repeat where they were (the ustad moves them on). With nothing before,
 * para 1 (a sabaq from page 1).
 */
export function prefill(kind: HifzLessonKind, student: Pick<HifzDayStudent, 'last'>): LessonForm {
  const last = student.last[kind];
  const blank = {
    quality: null,
    mistakes: 0,
    stumbles: 0,
    lokma: 0,
    note: '',
    completesPara: false,
  };
  if (!last) {
    return kind === 'SABAQ'
      ? { paraFrom: 1, pageFrom: 1, paraTo: 1, pageTo: 1, ...blank }
      : { paraFrom: 1, pageFrom: null, paraTo: 1, pageTo: null, ...blank };
  }
  if (kind !== 'SABAQ') {
    return {
      paraFrom: last.paraFrom,
      pageFrom: last.pageFrom,
      paraTo: last.paraTo,
      pageTo: last.pageTo,
      ...blank,
    };
  }
  const end = last.pageTo ?? 1;
  const length =
    last.paraFrom === last.paraTo && last.pageFrom !== null ? Math.max(0, end - last.pageFrom) : 0;
  const start = end + 1;
  if (last.completesPara || end >= HIFZ_PAGES_PER_PARA || start > HIFZ_MAX_PAGE) {
    // The para is done: the next para's first page, or nothing after the last para.
    if (last.paraTo >= HIFZ_PARAS) return prefill(kind, { last: {} });
    const para = last.paraTo + 1;
    return { paraFrom: para, pageFrom: 1, paraTo: para, pageTo: 1 + length, ...blank };
  }
  return {
    paraFrom: last.paraTo,
    pageFrom: start,
    paraTo: last.paraTo,
    pageTo: clamp(start + length, start, HIFZ_MAX_PAGE),
    ...blank,
  };
}

export type FormProblem = HifzSpanProblem | 'QUALITY';

/** What stops the form from being saved (the API checks the same). */
export function formProblems(kind: HifzLessonKind, f: LessonForm): FormProblem[] {
  const out: FormProblem[] = hifzSpanProblems(kind, f, f.completesPara);
  if (f.quality === null) out.push('QUALITY');
  return out;
}

/** The request for a form that has no problems. */
export function lessonInput(
  f: LessonForm,
  at: {
    kind: HifzLessonKind;
    studentId: string;
    sectionId: string;
    date: IsoDate;
    submissionId: string;
    baseVersion: number | null;
  },
): HifzLessonInput {
  return {
    ...at,
    paraFrom: f.paraFrom,
    pageFrom: f.pageFrom,
    paraTo: f.paraTo,
    pageTo: f.pageTo,
    quality: f.quality!,
    mistakes: f.mistakes,
    stumbles: f.stumbles,
    // Not recorded stays so: left out, the server keeps what it has (HR-3). A draft kept before
    // lokma was counted has none either.
    ...(f.lokma === null || f.lokma === undefined ? {} : { lokma: f.lokma }),
    note: f.note.trim() || null,
    completesPara: at.kind === 'SABAQ' && f.completesPara,
  };
}

/**
 * True when the saved lesson says what the form says (a conflict that changes nothing). A form
 * without lokma (an old lesson, "not recorded") never sends one, so the saved count is no
 * difference.
 */
export function sameLesson(f: LessonForm, l: HifzLessonView | null | undefined): boolean {
  if (!l) return false;
  const g = formOf(l);
  return (
    g.paraFrom === f.paraFrom &&
    g.pageFrom === f.pageFrom &&
    g.paraTo === f.paraTo &&
    g.pageTo === f.pageTo &&
    g.quality === f.quality &&
    g.mistakes === f.mistakes &&
    g.stumbles === f.stumbles &&
    (f.lokma === null || f.lokma === undefined || g.lokma === f.lokma) &&
    g.note === f.note.trim() &&
    g.completesPara === f.completesPara
  );
}

/**
 * The saved lesson says what the form says but has no lokma, and the form counts it (HR-14): an
 * older page, which never sends lokma, saved the same lesson first. Not a conflict: the form goes
 * on from that save and sends its count on top, changing nothing else.
 */
export function lessonAddsLokma(f: LessonForm, l: HifzLessonView | null | undefined): boolean {
  if (!l || l.lokma !== null || f.lokma === null || f.lokma === undefined) return false;
  return sameLesson({ ...f, lokma: null }, l);
}

/**
 * Where the para dialog starts: the state shown, the weak mark set by hand (a para shown weak
 * only because its last revision was weak starts unmarked, so saving never makes that permanent),
 * and the day memorised (today for a para not memorised yet).
 */
export function paraDialogStart(
  cell: HifzParaCell,
  today: IsoDate,
): { state: HifzParaState; weak: boolean; memorizedOn: IsoDate } {
  return { state: cell.state, weak: cell.weakByHand, memorizedOn: cell.memorizedOn ?? today };
}

/** A count typed on the phone: Bangla digits accepted; out of range or not a number → null. */
export function parseCount(raw: string, max = HIFZ_MAX_COUNT, min = 0): number | null {
  const digits = toAsciiDigits(raw).trim();
  if (!/^\d+$/.test(digits)) return null;
  const n = Number(digits);
  return n >= min && n <= max ? n : null;
}

// ─────────────────────────── The day's tilawat and remark (HR-4) ───────────────────────────

/** What the ustad sets for a student's tilawat of the day: a span (or none) and a remark. */
export interface TilawatForm {
  paraFrom: number | null;
  pageFrom: number | null;
  paraTo: number | null;
  pageTo: number | null;
  remark: string;
}

export const blankTilawat = (): TilawatForm => ({
  paraFrom: null,
  pageFrom: null,
  paraTo: null,
  pageTo: null,
  remark: '',
});

export const tilawatFormOf = (t: HifzTilawatView): TilawatForm => ({
  paraFrom: t.paraFrom,
  pageFrom: t.pageFrom,
  paraTo: t.paraTo,
  pageTo: t.pageTo,
  remark: t.remark ?? '',
});

/**
 * The span a tilawat starts from when the ustad turns it on: where the last one ended (its last
 * page, as the student goes on from there), else para 1; whole paras when the last had no pages.
 */
export function tilawatStart(student: Pick<HifzDayStudent, 'lastTilawat'>): TilawatForm {
  const last = student.lastTilawat ?? null;
  if (!last) return { paraFrom: 1, pageFrom: null, paraTo: 1, pageTo: null, remark: '' };
  return {
    paraFrom: last.paraTo,
    pageFrom: last.pageTo,
    paraTo: last.paraTo,
    pageTo: last.pageTo,
    remark: '',
  };
}

export type TilawatFormProblem = HifzTilawatProblem | 'REMARK_LONG';

/** What stops the tilawat from being saved (the API checks the same). */
export function tilawatFormProblems(f: TilawatForm): TilawatFormProblem[] {
  const out: TilawatFormProblem[] = hifzTilawatProblems(f);
  if (f.remark.trim().length > HIFZ_REMARK_MAX) out.push('REMARK_LONG');
  return out;
}

/** The request for a tilawat form that has no problems. */
export function tilawatInput(
  f: TilawatForm,
  at: {
    studentId: string;
    sectionId: string;
    date: IsoDate;
    submissionId: string;
    baseVersion: number | null;
  },
): HifzTilawatInput {
  return {
    ...at,
    paraFrom: f.paraFrom,
    pageFrom: f.paraFrom === null ? null : f.pageFrom,
    paraTo: f.paraTo,
    pageTo: f.paraTo === null ? null : f.pageTo,
    remark: f.remark.trim() || null,
  };
}

/** True when the saved tilawat says what the form says. */
export function sameTilawat(f: TilawatForm, t: HifzTilawatView | null | undefined): boolean {
  if (!t) return false;
  return (
    t.paraFrom === f.paraFrom &&
    t.pageFrom === f.pageFrom &&
    t.paraTo === f.paraTo &&
    t.pageTo === f.pageTo &&
    (t.remark ?? '') === f.remark.trim()
  );
}
