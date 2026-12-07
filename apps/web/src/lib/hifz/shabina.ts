import {
  HIFZ_REMARK_MAX,
  hifzShabinaProblems,
  type HifzShabinaInput,
  type HifzShabinaProblem,
  type HifzShabinaView,
  type IsoDate,
} from '@jantrik/shared';

/**
 * The weekly shabina form (HR-5, HR-6): one per student and week, filled at the madrasa and saved
 * on the spot (no phone drafts: a failed save keeps the form on screen and says so).
 */
export interface ShabinaForm {
  parasSet: number;
  parasRecited: number;
  lokma: number;
  mistakes: number;
  remark: string;
}

export const blankShabina = (): ShabinaForm => ({
  parasSet: 0,
  parasRecited: 0,
  lokma: 0,
  mistakes: 0,
  remark: '',
});

export const shabinaFormOf = (v: HifzShabinaView): ShabinaForm => ({
  parasSet: v.parasSet,
  parasRecited: v.parasRecited,
  lokma: v.lokma,
  mistakes: v.mistakes,
  remark: v.remark ?? '',
});

/** Fewer paras set than recited pulls the recited down with it (never an impossible form). */
export function setParasSet(f: ShabinaForm, parasSet: number): ShabinaForm {
  return { ...f, parasSet, parasRecited: Math.min(f.parasRecited, parasSet) };
}

export type ShabinaFormProblem = HifzShabinaProblem | 'REMARK_LONG';

/** What stops the form from being saved (the API and the database check the same). */
export function shabinaFormProblems(f: ShabinaForm): ShabinaFormProblem[] {
  const out: ShabinaFormProblem[] = hifzShabinaProblems(f);
  if (f.remark.trim().length > HIFZ_REMARK_MAX) out.push('REMARK_LONG');
  return out;
}

export function shabinaInput(
  f: ShabinaForm,
  at: {
    studentId: string;
    sectionId: string;
    weekStart: IsoDate;
    submissionId: string;
    baseVersion: number | null;
  },
): HifzShabinaInput {
  return {
    ...at,
    parasSet: f.parasSet,
    parasRecited: f.parasRecited,
    lokma: f.lokma,
    mistakes: f.mistakes,
    remark: f.remark.trim() || null,
  };
}

/** True when the saved week says what the form says (nothing to save). */
export function sameShabina(f: ShabinaForm, v: HifzShabinaView | null | undefined): boolean {
  if (!v) {
    const b = blankShabina();
    return (
      f.parasSet === b.parasSet &&
      f.parasRecited === b.parasRecited &&
      f.lokma === b.lokma &&
      f.mistakes === b.mistakes &&
      f.remark.trim() === ''
    );
  }
  return (
    f.parasSet === v.parasSet &&
    f.parasRecited === v.parasRecited &&
    f.lokma === v.lokma &&
    f.mistakes === v.mistakes &&
    f.remark.trim() === (v.remark ?? '')
  );
}
