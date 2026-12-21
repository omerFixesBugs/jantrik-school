import type {
  ExamRoutinePreview,
  ExamRoutineRulesInput,
  ExamRoutineUnplaced,
  ExamRoutineUnplacedReason,
} from '@jantrik/shared';

// The routine sheet's decisions (exam tools part 4 and ET-6), apart from the screen so they are
// unit tested: what a preview was drafted from, what keeps apply off, how a left-out paper is
// explained.

/** Where a draft starts from: the last exam's date sheet (ET-6), or rules. */
export type StartFrom = 'pattern' | 'rules';

/** What a preview drafted from, sent again with its version to apply it. */
export type Ask =
  { kind: 'rules'; rules: ExamRoutineRulesInput } | { kind: 'pattern'; sourceExamId: string };

/** A preview on the sheet, with what it was drafted from. */
export interface Shown {
  ask: Ask;
  preview: ExamRoutinePreview;
}

/** Papers a preview could not place that block apply (not those the pattern leaves as they are). */
export const blocking = (unplaced: ExamRoutineUnplaced[]) =>
  unplaced.filter((u) => u.reason !== 'NOT_IN_PATTERN');

/** Why apply stays off for a preview (a key under `applyBlocked`), or null. */
export function applyBlock(
  preview: Pick<ExamRoutinePreview, 'unplaced' | 'withMarks' | 'slots'>,
  _kind: StartFrom,
): 'unplaced' | 'withMarks' | 'nothingInPattern' | null {
  if (blocking(preview.unplaced).length > 0) return 'unplaced';
  if (preview.withMarks.length > 0) return 'withMarks';
  return null;
}

/** The message key that explains why a paper was left out of a draft. */
export function unplacedReasonKey(reason: ExamRoutineUnplacedReason, _kind: StartFrom): string {
  return `reason.${reason}`;
}

/** The preview to show for the sheet's current start. */
export function previewFor(shown: Shown | null, _mode: StartFrom): Shown | null {
  return shown;
}
