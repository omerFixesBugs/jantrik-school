import { describe, expect, it } from 'vitest';
import { kioskLoginNameSchema, kioskPairSchema, kioskPairingSchema } from './kiosk-login.js';

describe('kioskPairSchema', () => {
  it('takes 8 digits as typed: Bangla digits, spaces and dashes are fine', () => {
    expect(kioskPairSchema.parse({ code: '12345678' })).toEqual({ code: '12345678' });
    expect(kioskPairSchema.parse({ code: '১২৩৪ ৫৬৭৮' })).toEqual({ code: '12345678' });
    expect(kioskPairSchema.parse({ code: ' 1234-5678 ' })).toEqual({ code: '12345678' });
  });

  it('refuses anything else', () => {
    for (const code of ['1234567', '123456789', '1234567a', '', '１２３４５６７８']) {
      expect(kioskPairSchema.safeParse({ code }).success, code).toBe(false);
    }
    expect(kioskPairSchema.safeParse({ code: '12345678', extra: 1 }).success).toBe(false);
    expect(kioskPairSchema.safeParse({ code: 12345678 }).success).toBe(false);
  });
});

describe('kioskLoginNameSchema', () => {
  it('one plain line of 1 to 60, trimmed', () => {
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
