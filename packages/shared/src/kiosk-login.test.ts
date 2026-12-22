import { describe, expect, it } from 'vitest';
import { kioskLoginNameSchema, kioskPairSchema, kioskPairingSchema } from './kiosk-login-schema.js';
import {
  formatKioskPairCode,
  KIOSK_PAIR_ALPHABET,
  KIOSK_PAIR_CODE_LENGTH,
  kioskLoginName,
  normalizeKioskPairCode,
} from './kiosk-login.js';

describe('the pairing code (review of 9c, round 3)', () => {
  it('is 12 characters of Crockford base32: upper case, no I, L, O or U (60 bits)', () => {
    expect(KIOSK_PAIR_CODE_LENGTH).toBe(12);
    expect(KIOSK_PAIR_ALPHABET).toBe('0123456789ABCDEFGHJKMNPQRSTVWXYZ');
    expect(new Set(KIOSK_PAIR_ALPHABET).size).toBe(32);
    for (const c of 'ILOU') expect(KIOSK_PAIR_ALPHABET).not.toContain(c);
  });

  it('reads as typed: any case, hyphens and spaces, Bangla digits; I and L as 1, O as 0', () => {
    expect(normalizeKioskPairCode('abcd-efgh-jkmn')).toBe('ABCDEFGHJKMN');
    expect(normalizeKioskPairCode(' ABCD EFGH  JKMN ')).toBe('ABCDEFGHJKMN');
    expect(normalizeKioskPairCode('০১২৩-৪৫৬৭-৮৯AB')).toBe('0123456789AB');
    expect(normalizeKioskPairCode('iLoO-1234-5678')).toBe('1100' + '12345678');
    // Partial input too (the page cleans as it is typed).
    expect(normalizeKioskPairCode('ab-c')).toBe('ABC');
  });

  it('is shown in three groups of four', () => {
    expect(formatKioskPairCode('ABCDEFGHJKMN')).toBe('ABCD-EFGH-JKMN');
  });
});

describe('kioskPairSchema', () => {
  it('takes the code as typed, normalised', () => {
    expect(kioskPairSchema.parse({ code: 'abcd-efgh-jkmn' })).toEqual({ code: 'ABCDEFGHJKMN' });
    expect(kioskPairSchema.parse({ code: 'ABCD EFGH JKMO' })).toEqual({ code: 'ABCDEFGHJKM0' });
  });

  it('refuses anything else', () => {
    for (const code of [
      'ABCDEFGHJKM',
      'ABCDEFGHJKMNP',
      'ABCDEFGHJKMU',
      'ABCDEFGHJKM!',
      'ABCDEFGHJKMÄ',
      '12345678',
      '',
    ]) {
      expect(kioskPairSchema.safeParse({ code }).success, code).toBe(false);
    }
    expect(kioskPairSchema.safeParse({ code: 'ABCDEFGHJKMN', extra: 1 }).success).toBe(false);
    expect(kioskPairSchema.safeParse({ code: 'ABCDEFGHJKMN', institute: 'x' }).success).toBe(false);
    expect(kioskPairSchema.safeParse({ code: 123456789012 }).success).toBe(false);
  });
});

describe('kioskLoginNameSchema', () => {
  it('one plain line of 1 to 60, trimmed; the browser’s check says the same', () => {
    for (const name of [
      '  Gate tablet ',
      'অফিসের ট্যাব',
      'x'.repeat(60),
      '',
      '   ',
      'two\nlines',
    ]) {
      const parsed = kioskLoginNameSchema.safeParse(name);
      expect(kioskLoginName(name), JSON.stringify(name)).toBe(parsed.success ? parsed.data : null);
    }
    expect(kioskLoginNameSchema.parse('  Gate tablet ')).toBe('Gate tablet');
    expect(kioskLoginNameSchema.parse('অফিসের ট্যাব')).toBe('অফিসের ট্যাব');
    expect(kioskLoginNameSchema.parse('x'.repeat(60))).toBe('x'.repeat(60));
    for (const name of ['', '   ', 'x'.repeat(61), 'two\nlines', 'tab\there', '\u202Eevil']) {
      expect(kioskLoginNameSchema.safeParse(name).success, JSON.stringify(name)).toBe(false);
    }
  });

  it('is the pairing request’s only field', () => {
    expect(kioskPairingSchema.parse({ name: 'Gate' })).toEqual({ name: 'Gate' });
    expect(kioskPairingSchema.safeParse({ name: 'Gate', deviceId: 'x' }).success).toBe(false);
  });
});
