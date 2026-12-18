// Code 128 barcodes for library labels (phase 2 item 4, P2-4.4): a small encoder, no dependency.
// A symbol is three bars and three spaces, 11 modules wide (the stop symbol 13, with its final
// bar). Code set B carries printable ASCII; code set C packs two digits into one symbol, so a run
// of digits (an accession number's `000123`) costs half. The check symbol is the start value plus
// each symbol's value times its position, modulo 103.

/** Bar and space widths of symbols 0–106 (106 is the stop, ending in its 2-module bar). */
// prettier-ignore
const PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
] as const;

/** For tests: the width string of a symbol value. */
export const CODE128_PATTERNS: readonly string[] = PATTERNS;

const START_B = 104;
const START_C = 105;
const CODE_B = 100; // in code set C: switch to B
const CODE_C = 99; // in code set B: switch to C
const STOP = 106;

/** Printable ASCII only (space to `~`): what code set B carries. */
export const isCode128Text = (text: string): boolean => /^[\x20-\x7E]+$/.test(text);

const isDigit = (c: string): boolean => c >= '0' && c <= '9';

/** How many digits start at `i`. */
function digitRun(text: string, i: number): number {
  let n = 0;
  while (i + n < text.length && isDigit(text[i + n]!)) n++;
  return n;
}

/**
 * The symbol values for `text` (start, data, check, stop). Code set C for a run of at least four
 * digits at the start or end of the text, or six in the middle (an even count of them; an odd
 * one's first digit stays in B), else code set B. Throws for anything but printable ASCII.
 */
export function code128Values(text: string): number[] {
  if (!isCode128Text(text)) throw new Error('Code 128 (set B) takes printable ASCII only');
  const values: number[] = [];
  let set: 'B' | 'C' | null = null;
  let i = 0;
  while (i < text.length) {
    const run = digitRun(text, i);
    const atEdge = i === 0 || i + run === text.length;
    const useC = run >= (atEdge ? 4 : 6);
    if (useC) {
      // An odd run: its first digit in B, the rest in pairs.
      if (run % 2 === 1) {
        if (set !== 'B') {
          values.push(set === null ? START_B : CODE_B);
          set = 'B';
        }
        values.push(text.charCodeAt(i) - 32);
        i++;
      }
      if (set !== 'C') {
        values.push(set === null ? START_C : CODE_C);
        set = 'C';
      }
      const end = i + run - (run % 2);
      for (; i < end; i += 2) values.push(Number(text.slice(i, i + 2)));
      continue;
    }
    if (set !== 'B') {
      values.push(set === null ? START_B : CODE_B);
      set = 'B';
    }
    values.push(text.charCodeAt(i) - 32);
    i++;
  }
  let sum = values[0]!;
  for (let k = 1; k < values.length; k++) sum += values[k]! * k;
  values.push(sum % 103, STOP);
  return values;
}

/**
 * The barcode for `text` as module widths, bar first and alternating bar and space (the quiet
 * zones are the caller's: at least 10 modules each side). Sums to 11 × symbols + 2.
 */
export function code128Widths(text: string): number[] {
  return code128Values(text).flatMap((v) => [...PATTERNS[v]!].map(Number));
}

/** The bars as `[x, width]` in modules from the left edge (for an SVG's rects). */
export function code128Bars(text: string): { x: number; width: number }[] {
  const bars: { x: number; width: number }[] = [];
  let x = 0;
  code128Widths(text).forEach((w, i) => {
    if (i % 2 === 0) bars.push({ x, width: w });
    x += w;
  });
  return bars;
}

/** The barcode's width in modules, without quiet zones. */
export const code128Modules = (text: string): number =>
  code128Widths(text).reduce((a, b) => a + b, 0);
