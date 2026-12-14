import { describe, expect, it } from 'vitest';
import { DEMO_ACCOUNTS, isDemoSeedPhone } from './demo.js';
import { normalizeBdPhone } from './phone.js';

describe('the demo server', () => {
  it("knows the seed's phone range, and nothing else", () => {
    for (const p of ['01711000001', '01831000111', '01811000799', '01911000999', '01411000604']) {
      expect(isDemoSeedPhone(normalizeBdPhone(p)!)).toBe(true);
    }
    for (const p of ['01712345678', '01711001001', '01555000101', '01211000001', '01711100001']) {
      expect(isDemoSeedPhone(normalizeBdPhone(p)!)).toBe(false);
    }
    expect(isDemoSeedPhone('01711000001')).toBe(false); // the E.164 form only
    expect(isDemoSeedPhone('+88017110000011')).toBe(false);
  });

  it('offers one-tap sign-ins only for seeded phones, each once', () => {
    const phones = DEMO_ACCOUNTS.map((a) => normalizeBdPhone(a.phone)!);
    expect(phones.every(isDemoSeedPhone)).toBe(true);
    expect(new Set(phones).size).toBe(phones.length);
    expect(
      DEMO_ACCOUNTS.filter((a) => a.role === 'guardian').every((a) => a.method === 'code'),
    ).toBe(true);
  });
});
