import { describe, expect, it } from 'vitest';
import {
  VERIFY_CODE_BYTES,
  VERIFY_CODE_LENGTH,
  decodeVerifyCode,
  encodeVerifyCode,
  groupVerifyCode,
  normaliseVerifyCode,
  verifyCodeFromScan,
} from './code-text.js';

// Sprint 1 P9a (decision P9-C): the verification code's text, Crockford base32 of 16 bytes.
describe('verification code text', () => {
  const bytes = (fill: (i: number) => number) =>
    new Uint8Array(Array.from({ length: VERIFY_CODE_BYTES }, (_, i) => fill(i)));

  it('16 bytes are 26 upper-case characters and back', () => {
    for (const b of [
      bytes(() => 0),
      bytes(() => 255),
      bytes((i) => i * 17),
      bytes((i) => 255 - i),
    ]) {
      const text = encodeVerifyCode(b);
      expect(text).toHaveLength(VERIFY_CODE_LENGTH);
      expect(text).toMatch(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
      expect(decodeVerifyCode(text)).toEqual(b);
    }
    expect(encodeVerifyCode(bytes(() => 0))).toBe('0'.repeat(26));
    expect(encodeVerifyCode(bytes(() => 255))).toBe(`7${'Z'.repeat(25)}`);
  });

  it('typed input is normalised: case, spaces, dashes, O for 0, I and L for 1', () => {
    const b = bytes((i) => (i * 37 + 11) % 256);
    const text = encodeVerifyCode(b);
    const typed = groupVerifyCode(text)
      .toLowerCase()
      .replace(/0/g, 'o')
      .replace(/1/g, 'l')
      .replace(/ /g, ' - ');
    expect(normaliseVerifyCode(typed)).toBe(text);
    expect(decodeVerifyCode(typed)).toEqual(b);
    expect(decodeVerifyCode(text.replace(/1/g, 'I'))).toEqual(b);
  });

  it('groups of four for print', () => {
    expect(groupVerifyCode('7KQ2M9XD4HTP0ZRAC1VWE8N3FB')).toBe('7KQ2 M9XD 4HTP 0ZRA C1VW E8N3 FB');
  });

  it.each([
    ['25 characters', '7KQ2M9XD4HTP0ZRAC1VWE8N3F'],
    ['27 characters', '7KQ2M9XD4HTP0ZRAC1VWE8N3FBB'],
    ['a U', '7KQ2M9XD4HTP0ZRAC1VWE8N3FU'],
    ['a star', '7KQ2M9XD4HTP0ZRAC1VWE8N3F*'],
    ['more than 128 bits (a first character above 7)', '8KQ2M9XD4HTP0ZRAC1VWE8N3FB'],
    ['nothing', ''],
    ['a very long text', 'A'.repeat(10_000)],
  ])('refuses %s', (_what, text) => {
    expect(decodeVerifyCode(text)).toBeNull();
  });
});

// Workload item 1 (13 Dec 2026): the code in a scanned ID card QR, for the fee counter.
describe('verifyCodeFromScan', () => {
  const code = encodeVerifyCode(new Uint8Array(Array.from({ length: 16 }, (_, i) => i * 13)));

  it('takes the code from a verification URL on any origin', () => {
    expect(verifyCodeFromScan(`https://app.jantrik.com.bd/v/${code}`)).toBe(code);
    expect(verifyCodeFromScan(`http://localhost:3000/v/${code}`)).toBe(code);
    expect(verifyCodeFromScan(`  https://x.test/v/${code}/?utm=1#top \n`)).toBe(code);
    expect(verifyCodeFromScan(`https://x.test/v/${code.toLowerCase()}`)).toBe(code);
    // A USB scanner with Caps Lock on.
    expect(verifyCodeFromScan(`HTTPS://X.TEST/V/${code}`)).toBe(code);
  });

  it('takes a bare or grouped code', () => {
    expect(verifyCodeFromScan(code)).toBe(code);
    expect(verifyCodeFromScan(groupVerifyCode(code))).toBe(code);
  });

  it('is null for names, student IDs, phones and other URLs', () => {
    for (const text of [
      '',
      'Rahim',
      'SHP-2026-0001',
      '01712345678',
      'https://x.test/students/42',
      `https://x.test/v/${code}X`,
      `https://x.test/v/${code.slice(1)}`,
      `https://x.test/${'a'.repeat(300)}/v/${code}`,
    ]) {
      expect(verifyCodeFromScan(text)).toBeNull();
    }
  });
});
