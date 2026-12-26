import { describe, expect, it } from 'vitest';
import { cleanKioskPairCode, codeFromFragment } from './kiosk-pair-screen';

describe('the pairing page’s code (9c, review round 3)', () => {
  it('keeps what is typed as the API reads it: upper case, the alphabet only, 12 at most', () => {
    expect(cleanKioskPairCode('abcd-efgh-jkmn')).toBe('ABCDEFGHJKMN');
    expect(cleanKioskPairCode('ab cd')).toBe('ABCD');
    expect(cleanKioskPairCode('iLoO')).toBe('1100');
    expect(cleanKioskPairCode('০১২৩')).toBe('0123');
    expect(cleanKioskPairCode('UUAB!?')).toBe('AB');
    expect(cleanKioskPairCode('ABCDEFGHJKMNPQ')).toBe('ABCDEFGHJKMN');
  });

  it('the link’s fragment fills a whole code in, nothing else', () => {
    expect(codeFromFragment('#ABCDEFGHJKMN')).toBe('ABCDEFGHJKMN');
    expect(codeFromFragment('#abcd-efgh-jkmn')).toBe('ABCDEFGHJKMN');
    expect(codeFromFragment('#ABCD%20EFGH%20JKMN')).toBe('ABCDEFGHJKMN');
    for (const hash of ['', '#', '#ABCD', '#%E0%A4%A', '#ABCDEFGHJKMU']) {
      expect(codeFromFragment(hash), hash).toBeNull();
    }
  });
});
