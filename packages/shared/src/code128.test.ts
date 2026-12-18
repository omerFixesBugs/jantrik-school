import { describe, expect, it } from 'vitest';
import {
  CODE128_PATTERNS,
  code128Bars,
  code128Modules,
  code128Values,
  code128Widths,
  isCode128Text,
} from './code128.js';

// The library labels' barcode (phase 2 item 4, P2-4.4): the table's own rules, the check symbol,
// the code set choice and a round trip through a decoder written from the standard's rules.

/** Decodes widths back into text (code sets B and C only, as the encoder writes). */
function decode(widths: number[]): string {
  const symbols: number[] = [];
  for (let i = 0; i + 6 <= widths.length; i += 6) {
    const key = widths.slice(i, i + 6).join('');
    const stop = widths.slice(i, i + 7).join('');
    if (stop === CODE128_PATTERNS[106]) {
      symbols.push(106);
      break;
    }
    const v = CODE128_PATTERNS.indexOf(key);
    if (v < 0) throw new Error(`no symbol ${key}`);
    symbols.push(v);
  }
  const [start, ...rest] = symbols;
  const stop = rest.pop();
  const check = rest.pop()!;
  expect(stop).toBe(106);
  const sum = rest.reduce((s, v, i) => s + v * (i + 1), start!);
  expect(sum % 103).toBe(check);
  let set = start === 105 ? 'C' : 'B';
  let out = '';
  for (const v of rest) {
    if (set === 'B' && v === 99) set = 'C';
    else if (set === 'C' && v === 100) set = 'B';
    else if (set === 'B') out += String.fromCharCode(v + 32);
    else out += String(v).padStart(2, '0');
  }
  return out;
}

describe('the symbol table', () => {
  it('107 symbols, all different; each 11 modules (the stop 13); bars an even width', () => {
    expect(CODE128_PATTERNS).toHaveLength(107);
    expect(new Set(CODE128_PATTERNS).size).toBe(107);
    CODE128_PATTERNS.forEach((p, v) => {
      const w = [...p].map(Number);
      expect(
        w.reduce((a, b) => a + b, 0),
        `symbol ${v}`,
      ).toBe(v === 106 ? 13 : 11);
      expect(w.every((x) => x >= 1 && x <= 4)).toBe(true);
      // Code 128's parity: the bars of a symbol add up to an even number of modules.
      const bars = w.filter((_, i) => i % 2 === 0).reduce((a, b) => a + b, 0);
      expect(bars % 2, `symbol ${v}`).toBe(0);
    });
    // The start symbols, as the standard writes them.
    expect(CODE128_PATTERNS[103]).toBe('211412');
    expect(CODE128_PATTERNS[104]).toBe('211214');
    expect(CODE128_PATTERNS[105]).toBe('211232');
    expect(CODE128_PATTERNS[106]).toBe('2331112');
  });
});

describe('encoding', () => {
  it('a short text in code set B, with its check symbol', () => {
    // Start B (104), P (48), J (42), J (42), 1 (17), 2 (18), 3 (19), C (35): the digits are too
    // few in the middle for code set C.
    const v = code128Values('PJJ123C');
    expect(v.slice(0, -2)).toEqual([104, 48, 42, 42, 17, 18, 19, 35]);
    const sum = 104 + 48 * 1 + 42 * 2 + 42 * 3 + 17 * 4 + 18 * 5 + 19 * 6 + 35 * 7;
    expect(v.at(-2)).toBe(sum % 103);
    expect(v.at(-1)).toBe(106);
  });

  it('an accession number: the prefix in B, the digits in pairs in C', () => {
    expect(code128Values('L-000123').slice(0, -2)).toEqual([104, 44, 13, 99, 0, 1, 23]);
    expect(code128Values('123456').slice(0, -2)).toEqual([105, 12, 34, 56]);
    // An odd run: its first digit in B, the rest in C.
    expect(code128Values('L-12345').slice(0, -2)).toEqual([104, 44, 13, 17, 99, 23, 45]);
    // Digits then letters: C, then back to B.
    expect(code128Values('2024/A').slice(0, -2)).toEqual([105, 20, 24, 100, 15, 33]);
    // Three digits are cheaper in B.
    expect(code128Values('A12').slice(0, -2)).toEqual([104, 33, 17, 18]);
  });

  it('round trips, and the widths add up', () => {
    for (const text of ['L-000123', 'L-000001', '000042', 'LIB/2024.7-12', 'A', '12345', 'X9']) {
      const widths = code128Widths(text);
      expect(decode(widths), text).toBe(text);
      const symbols = code128Values(text).length;
      expect(code128Modules(text)).toBe(11 * symbols + 2);
      expect(widths.length % 2).toBe(1); // starts and ends with a bar
    }
  });

  it('bars are where the widths put them', () => {
    const bars = code128Bars('L-1');
    expect(bars[0]).toEqual({ x: 0, width: 2 }); // Start B: 2 1 1 2 1 4
    expect(bars[1]).toEqual({ x: 3, width: 1 });
    expect(bars.at(-1)!.x + bars.at(-1)!.width).toBe(code128Modules('L-1'));
  });

  it('only printable ASCII', () => {
    expect(isCode128Text('L-000123')).toBe(true);
    expect(isCode128Text('L-০১')).toBe(false);
    expect(isCode128Text('')).toBe(false);
    expect(() => code128Values('বই')).toThrow();
    expect(() => code128Values('a\tb')).toThrow();
  });
});
