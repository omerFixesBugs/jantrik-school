import {
  HIFZ_MAX_COUNT,
  HIFZ_MAX_PAGE,
  HIFZ_PARAS,
  hifzSpanProblems,
  toAsciiDigits,
  type HifzDayStudent,
  type HifzLessonInput,
  type HifzLessonKind,
  type HifzLessonView,
  type HifzQuality,
  type HifzSpanProblem,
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
  note: l.note ?? '',
  completesPara: l.completesPara,
});

/**
 * Where a lesson not heard yet starts: the sabaq goes on from the page after the last one, the
 * same length; sabqi and amukhta repeat where they were (the ustad moves them on). With nothing
 * before, para 1 (a sabaq from page 1).
 */
export function prefill(kind: HifzLessonKind, student: Pick<HifzDayStudent, 'last'>): LessonForm {
  const last = student.last[kind];
  const blank = { quality: null, mistakes: 0, stumbles: 0, note: '', completesPara: false };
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
  if (start > HIFZ_MAX_PAGE) {
    // The para ran out of pages: the next para's first page.
    const para = clamp(last.paraTo + 1, 1, HIFZ_PARAS);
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
    note: f.note.trim() || null,
    completesPara: at.kind === 'SABAQ' && f.completesPara,
  };
}

/** True when the saved lesson says what the form says (a conflict that changes nothing). */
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
    g.note === f.note.trim() &&
    g.completesPara === f.completesPara
  );
}

/** A count typed on the phone: Bangla digits accepted; out of range or not a number → null. */
export function parseCount(raw: string, max = HIFZ_MAX_COUNT, min = 0): number | null {
  const digits = toAsciiDigits(raw).trim();
  if (!/^\d+$/.test(digits)) return null;
  const n = Number(digits);
  return n >= min && n <= max ? n : null;
}
