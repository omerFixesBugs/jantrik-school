import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DEMO_ACCOUNTS, isDemoSeedPhone, normalizeBdPhone } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';

// The demo server's inbox shows messages to the seed's phone range only (isDemoSeedPhone,
// docs/deploy-demo.md). Every person the seed creates must be in it, or a demo guardian could not
// read their sign-in code. Admission applicants (demo-admission.ts, 01555000…) are not people
// of an institute: their form codes are not part of the demo. The development platform admin
// (platform.ts) is never seeded on a demo server (decision SS-4).
const SEED_DIR = path.resolve(import.meta.dirname, '../src/seed');

function seedSources(): { file: string; text: string }[] {
  return readdirSync(SEED_DIR)
    .filter((f) => f.endsWith('.ts') && !['demo-admission.ts', 'platform.ts'].includes(f))
    .map((file) => ({ file, text: readFileSync(path.join(SEED_DIR, file), 'utf8') }));
}

describe('the demo seed and the demo inbox', () => {
  it("every phone written in the seed is in the demo inbox's range", () => {
    const outside: string[] = [];
    for (const { file, text } of seedSources()) {
      // Local (01…) and E.164 (+8801…) literals.
      for (const [raw] of text.matchAll(/(?<![\d+])(?:\+880)?01\d{9}(?!\d)/g)) {
        const e164 = normalizeBdPhone(raw);
        if (!e164 || !isDemoSeedPhone(e164)) outside.push(`${file}: ${raw}`);
      }
    }
    expect(outside).toEqual([]);
  });

  it('the phones the seed builds from a prefix stay in the range', () => {
    // demo.ts: `01811${700 + roll}`, `01831${100 + n}`, `01841${100 + n}`, six digits padded.
    const built = [700, 799, 100, 199].flatMap((n) =>
      ['01811', '01831', '01841'].map((prefix) => `${prefix}${String(n).padStart(6, '0')}`),
    );
    expect(built.every((p) => isDemoSeedPhone(normalizeBdPhone(p)!))).toBe(true);
    const prefixes = [
      ...seedSources().flatMap(({ text }) => [...text.matchAll(/`(01\d{3})\$\{/g)]),
    ];
    expect(prefixes.map((m) => m[1]).sort()).toEqual(['01811', '01831', '01841']);
  });

  it("the try page's accounts exist in the seed", () => {
    const all = seedSources()
      .map((s) => s.text)
      .join('\n');
    for (const a of DEMO_ACCOUNTS.filter((x) => !/^018[34]1/.test(x.phone))) {
      expect(all, a.phone).toContain(a.phone);
    }
  });
});
