import { describe, expect, it } from 'vitest';
import {
  createClassLevelSchema,
  createShiftSchema,
  nameArSchema,
  updateLabelsSchema,
} from './setup.js';
import { suggestNextYear } from './setup-values.js';

describe('suggestNextYear', () => {
  it.each([
    ['2026', '2027'],
    ['২০২৬', '2027'],
    ['2025-2026', '2026-2027'],
    ['2025-26', '2026-27'],
    ['2099-00', '2100-01'],
    ['Session A', 'Session A (+1)'],
  ])('%s → %s', (name, next) => {
    expect(suggestNextYear({ name, startDate: '2026-01-01', endDate: '2026-12-31' }).name).toBe(
      next,
    );
  });

  it('moves the dates one year on, 29 Feb → 28 Feb', () => {
    expect(
      suggestNextYear({ name: '2028', startDate: '2028-02-29', endDate: '2029-01-31' }),
    ).toMatchObject({ startDate: '2029-02-28', endDate: '2030-01-31' });
  });
});

describe('setup schemas', () => {
  it('normalises codes (case, spaces, Bangla digits)', () => {
    expect(
      createClassLevelSchema.parse({ code: ' class ৬ ', nameBn: 'ষষ্ঠ', nameEn: 'Six' }).code,
    ).toBe('CLASS_6');
    expect(
      createClassLevelSchema.safeParse({ code: 'ক্লাস', nameBn: 'x', nameEn: 'x' }).success,
    ).toBe(false);
  });

  it('shift times are HH:MM with end after start', () => {
    const ok = createShiftSchema.parse({
      nameBn: 'প্রভাতি',
      nameEn: 'Morning',
      startTime: '০৭:৩০',
      endTime: '12:00',
    });
    expect(ok.startTime).toBe('07:30');
    expect(
      createShiftSchema.safeParse({
        nameBn: 'x',
        nameEn: 'x',
        startTime: '12:00',
        endTime: '11:00',
      }).success,
    ).toBe(false);
    expect(
      createShiftSchema.safeParse({
        nameBn: 'x',
        nameEn: 'x',
        startTime: '25:00',
        endTime: '26:00',
      }).success,
    ).toBe(false);
  });

  it('labels: known keys only, no duplicates', () => {
    expect(
      updateLabelsSchema.safeParse({ labels: [{ key: 'section', bn: 'ব্যাচ', en: 'Batch' }] })
        .success,
    ).toBe(true);
    expect(
      updateLabelsSchema.safeParse({ labels: [{ key: 'fee', bn: 'x', en: 'x' }] }).success,
    ).toBe(false);
    expect(
      updateLabelsSchema.safeParse({
        labels: [
          { key: 'section', bn: 'a', en: 'a' },
          { key: 'section', bn: 'b', en: 'b' },
        ],
      }).success,
    ).toBe(false);
  });
});

describe('nameArSchema: an Arabic name (madrasa pack 1a, review of #47)', () => {
  it('accepts Arabic and Persian letters, trims, and clears on empty', () => {
    expect(nameArSchema.parse(' ميزان الصرف ')).toBe('ميزان الصرف');
    expect(nameArSchema.parse('پنج گنج')).toBe('پنج گنج');
    expect(nameArSchema.parse('الصف ٥')).toBe('الصف ٥');
    expect(nameArSchema.parse('')).toBeNull();
    expect(nameArSchema.parse(null)).toBeNull();
  });

  it.each([
    ['no letter: the Arabic letter mark alone', '\u061c'],
    ['no letter: Arabic digits only', '١٢٣'],
    ['no letter: punctuation only', '؟،'],
    ['no letter: tatweel only', 'ـــ'],
    ['Latin', 'Mizan'],
    ['a right-to-left mark', 'ميزان\u200f'],
    ['a left-to-right mark', 'ميزان\u200e'],
    ['the Arabic letter mark', 'ميزان\u061c'],
    ['a zero-width space', 'ميزان\u200b'],
    ['a zero-width joiner', 'مي\u200dزان'],
    ['a byte order mark', '\ufeffميزان'],
    ['a line separator', 'ميزان\u2028'],
    ['a paragraph separator', 'ميزان\u2029'],
    ['an override', 'ميزان\u202e'],
    ['a control', 'ميزان\u0007'],
  ])('refuses %s', (_what, value) => {
    expect(nameArSchema.safeParse(value).success).toBe(false);
  });
});
