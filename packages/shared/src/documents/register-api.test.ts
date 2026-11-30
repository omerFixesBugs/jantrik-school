import { describe, expect, it } from 'vitest';
import { publicDocumentText } from './register-api.js';

// Review of #56, 7: the public fields copied into the register (names and class at issue) are
// typed by the institute, and the public page shows them. Bidi and other invisible format
// characters could reorder or hide what the verifier reads, so they are taken out at issue.
describe('publicDocumentText', () => {
  it('takes out bidi embeddings, overrides, isolates and marks', () => {
    // "Rafi" with a right-to-left override that would show "ifaR" reversed text after it.
    expect(publicDocumentText('Rafi\u202eTSET\u202c Ahmed', 200)).toBe('RafiTSET Ahmed');
    for (const c of ['\u202a', '\u202b', '\u202d', '\u2066', '\u2067', '\u2068', '\u2069']) {
      expect(publicDocumentText(`a${c}b`, 200)).toBe('ab');
    }
    for (const c of ['\u200e', '\u200f', '\u061c'])
      expect(publicDocumentText(`a${c}b`, 200)).toBe('ab');
  });

  it('takes out controls, invisible joiners other than ZWJ/ZWNJ, the BOM and lone surrogates', () => {
    expect(publicDocumentText('a\u0000b\u0007c\u0085d\u009fe', 200)).toBe('abc de'); // NEL (U+0085) is a line break: one space
    expect(publicDocumentText('a\u2060b\u2061c\u2064d\ufeffe', 200)).toBe('abcde');
    expect(publicDocumentText('a\ud800b\udc00c', 200)).toBe('abc');
  });

  it('keeps Bangla as typed, ZWNJ and ZWJ included (they shape conjuncts)', () => {
    const bangla = 'র\u200d্যাব ক\u200cষ রাফি আহমেদ';
    expect(publicDocumentText(bangla, 200)).toBe(bangla);
    expect(publicDocumentText('ষষ্ঠ শ্রেণি, ক', 120)).toBe('ষষ্ঠ শ্রেণি, ক');
  });

  it('folds white space (line breaks, tabs) into one space, trims, and keeps at most `max`', () => {
    expect(publicDocumentText('  Rafi\n\tAhmed  ', 200)).toBe('Rafi Ahmed');
    expect(publicDocumentText('x'.repeat(250), 200)).toBe('x'.repeat(200));
  });

  it('nothing left is null', () => {
    expect(publicDocumentText('\u202e\u202c  ', 200)).toBeNull();
    expect(publicDocumentText(null, 200)).toBeNull();
    expect(publicDocumentText(undefined, 200)).toBeNull();
  });
});
