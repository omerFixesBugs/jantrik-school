import { describe, expect, it } from 'vitest';
import { canConfirmEnd } from './boarding';

// Money review round 2 of #55, item 4: the end's confirm waits for the preview, is refused when
// the preview names a touched fee, and stays possible when the preview itself failed (the API
// checks again on the end).
describe('canConfirmEnd', () => {
  const ok = { saving: false, reason: 'বাড়ি চলে গেছে', loading: false, blocked: false };

  it('a reason of 3 or more characters, the preview in, nothing blocking: yes', () => {
    expect(canConfirmEnd(ok)).toBe(true);
  });

  it('while the preview loads, while saving, or with too short a reason: no', () => {
    expect(canConfirmEnd({ ...ok, loading: true })).toBe(false);
    expect(canConfirmEnd({ ...ok, saving: true })).toBe(false);
    expect(canConfirmEnd({ ...ok, reason: ' ab ' })).toBe(false);
  });

  it('a paid or waived fee in the preview blocks it', () => {
    expect(canConfirmEnd({ ...ok, blocked: true })).toBe(false);
  });

  it('a preview that failed does not block it (not loading, nothing blocking)', () => {
    expect(canConfirmEnd({ ...ok, loading: false, blocked: false })).toBe(true);
  });
});
