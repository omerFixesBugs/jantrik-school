import { describe, expect, it } from 'vitest';
import { CardReader, READER_MAX_CHARS, READER_WINDOW_MS } from './reader';

/** Types `text` from `start`, one character every `gap` ms, then Enter `gap` ms later. */
function type(reader: CardReader, text: string, start: number, gap: number): string | null {
  let at = start;
  for (const ch of text) {
    expect(reader.key(ch, at)).toBeNull();
    at += gap;
  }
  return reader.key('Enter', at);
}

describe('the reader check', () => {
  it('reads a number typed at reader speed and ended with Enter', () => {
    const reader = new CardReader();
    expect(type(reader, '0002785713557', 1000, 10)).toBe('0002785713557');
    // And the next one, as a new number.
    expect(type(reader, '3510000101', 5000, 8)).toBe('3510000101');
  });

  it('drops slower typing silently: every character and the Enter within the window', () => {
    const reader = new CardReader();
    // 10 digits at 100 ms each: a person typing, not a reader.
    expect(type(reader, '3510000101', 0, 100)).toBeNull();
    // Just inside the window, Enter included (11 keys 50 ms apart = 500 ms) …
    expect(type(reader, '3510000101', 10_000, 50)).toBe('3510000101');
    // … and just outside it (51 ms apart: the Enter comes at 510 ms).
    expect(type(reader, '3510000101', 20_000, 51)).toBeNull();
    expect(READER_WINDOW_MS).toBe(500);
  });

  it('a late Enter drops the number', () => {
    const reader = new CardReader();
    for (const [i, ch] of [...'3510000101'].entries()) reader.key(ch, i * 5);
    expect(reader.key('Enter', 700)).toBeNull();
  });

  it('a pause longer than the window starts a new number (a stray key does not spoil a tap)', () => {
    const reader = new CardReader();
    reader.key('x', 0);
    expect(type(reader, '3510000101', 2_000, 10)).toBe('3510000101');
  });

  it('ignores keys that are not characters, and Enter with nothing typed', () => {
    const reader = new CardReader();
    expect(reader.key('Enter', 0)).toBeNull();
    reader.key('Shift', 10);
    reader.key('3', 11);
    reader.key('Shift', 12);
    reader.key('5', 13);
    reader.key('1', 14);
    expect(reader.key('Enter', 20)).toBe('351');
  });

  it('refuses an over-long read and forgets a half-typed number on reset', () => {
    const reader = new CardReader();
    expect(type(reader, '1'.repeat(READER_MAX_CHARS + 1), 0, 1)).toBeNull();
    expect(type(reader, '1'.repeat(READER_MAX_CHARS), 1_000, 1)).toBe('1'.repeat(READER_MAX_CHARS));
    reader.key('3', 5_000);
    reader.key('5', 5_001);
    reader.reset();
    expect(reader.key('Enter', 5_002)).toBeNull();
  });

  it('says when a number is being typed, so its Enter never presses a focused button', () => {
    const reader = new CardReader();
    expect(reader.pending(0)).toBe(false);
    reader.key('3', 100);
    expect(reader.pending(110)).toBe(true);
    expect(reader.pending(100 + READER_WINDOW_MS + 1)).toBe(false);
    reader.key('Enter', 120);
    expect(reader.pending(121)).toBe(false);
  });
});
