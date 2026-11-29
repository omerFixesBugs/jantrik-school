/**
 * May the end of a seat or a membership be confirmed? (Money review round 2 of #55, item 4.) Not
 * while saving or while the end preview loads, not without a reason of 3 or more characters, and
 * not when the preview names a paid or waived fee. A preview that failed does not block it: the
 * end itself checks again in the API.
 */
export function canConfirmEnd(input: {
  saving: boolean;
  reason: string;
  /** The end preview is loading. */
  loading: boolean;
  /** The end preview names a fee that refuses the end. */
  blocked: boolean;
}): boolean {
  return !input.saving && input.reason.trim().length >= 3 && !input.loading && !input.blocked;
}
