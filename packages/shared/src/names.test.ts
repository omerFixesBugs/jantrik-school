import { describe, expect, it } from 'vitest';
import { displayNameSchema, nameHasHiddenText } from './names.js';

// Review round 2 of self-serve step 6a (A2): the hidden characters of a name people see.

describe('nameHasHiddenText', () => {
  it('refuses controls, format and default-ignorable characters, but ZWNJ and ZWJ', () => {
    for (const c of [
      '\u0000',
      '\u0007',
      '\u0085',
      '\u00AD',
      '\u034F',
      '\u115F',
      '\u17B4',
      '\u17B5',
      '\u180B',
      '\u180E',
      '\u200B',
      '\u200E',
      '\u2028',
      '\u202E',
      '\u2066',
      '\u2800',
      '\u3164',
      '\uFE00',
      '\uFE0F',
      '\uFEFF',
      '\uFFA0',
      '\uFFF0',
      '\u{110BD}',
      '\u{13430}',
      '\u{1BCA0}',
      '\u{1D173}',
      '\u{E0001}',
      '\u{E0100}',
      '\u{E0FFF}',
    ]) {
      expect(nameHasHiddenText(`a${c}b`), c.codePointAt(0)!.toString(16)).toBe(true);
    }
    expect(nameHasHiddenText('র\u200D্যাব কৃষ্ণ\u200Cপুর')).toBe(false);
  });

  it('refuses a run of more than 4 combining marks, never real Bangla', () => {
    expect(nameHasHiddenText(`a${'\u0301'.repeat(4)}`)).toBe(false);
    expect(nameHasHiddenText(`a${'\u0301'.repeat(5)}`)).toBe(true);
    expect(nameHasHiddenText(`a${'\u0301'.repeat(119)}`)).toBe(true);
    // Marks of different kinds count together (a nukta, a vowel sign, candrabindu, a virama…).
    expect(nameHasHiddenText('ড\u09BC\u09BE\u0981\u09CD\u09BC')).toBe(true);
    for (const name of [
      'লক্ষ্মী',
      'চাঁদপুর',
      'ড\u09BC\u09BE\u0981',
      'স্ত্রী',
      'ক্ষ্ম',
      'শ্রীমতী',
    ]) {
      expect(nameHasHiddenText(name), name).toBe(false);
    }
    // Spaces break a run.
    expect(nameHasHiddenText(`a${'\u0301'.repeat(3)} ${'\u0301'.repeat(3)}`)).toBe(false);
  });

  it('is what displayNameSchema refuses', () => {
    const schema = displayNameSchema(1, 200);
    expect(schema.safeParse('Rahima\u034FKhatun').success).toBe(false);
    expect(schema.safeParse(`R${'\u0301'.repeat(5)}ahima`).success).toBe(false);
    expect(schema.safeParse(`R${'\u0301'.repeat(4)}ahima`).success).toBe(true);
  });
});
