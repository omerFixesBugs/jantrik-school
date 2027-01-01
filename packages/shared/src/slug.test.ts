import { describe, expect, it } from 'vitest';
import { instituteSlugSchema } from './platform.js';
import { isInstituteSlug, RESERVED_SLUGS, suggestSlug } from './slug.js';

// An institute's link name (self-serve step 6b, SS-6b.5): the rules without zod, for the browser,
// and the suggestion /start makes from the English name.

describe('the link-name rules without zod', () => {
  it('say what the schema says, for every kind of name', () => {
    const names = [
      'alor-poth',
      'abc',
      'a1-b2-c3',
      'ab',
      'a'.repeat(40),
      'a'.repeat(41),
      'Alor-Poth',
      'alor--poth',
      '-alor',
      'alor-',
      'alor_poth',
      'আলো',
      ...RESERVED_SLUGS,
    ];
    for (const name of names) {
      const schema = instituteSlugSchema.safeParse(name);
      // The schema lower-cases and trims first; the rule takes the name as it will be sent.
      expect(isInstituteSlug(name), name).toBe(schema.success && schema.data === name);
    }
  });

  it('refuse names fixed here, not taken from the rules’ own constants (6b review round 1)', () => {
    for (const bad of [
      'Bad_Name',
      'a_b',
      '-ab',
      'ab-',
      'a--b',
      'ab',
      'x'.repeat(41),
      'Abc',
      'ab c',
      'www',
      'jantrik',
      '',
    ]) {
      expect(isInstituteSlug(bad), JSON.stringify(bad)).toBe(false);
    }
    for (const good of ['abc', 'a-b', 'a1-b2', '123', 'x'.repeat(40), 'www1', 'help-desk']) {
      expect(isInstituteSlug(good), good).toBe(true);
    }
  });

  it('refuse every reserved name', () => {
    expect(RESERVED_SLUGS).toContain('admin');
    for (const name of RESERVED_SLUGS) expect(isInstituteSlug(name), name).toBe(false);
  });
});

describe('the suggestion from the English name', () => {
  it('lower-cases, joins the words with single hyphens and drops the rest', () => {
    expect(suggestSlug('Alor Poth School')).toBe('alor-poth-school');
    expect(suggestSlug('  St. Joseph’s  High School, Dhaka ')).toBe(
      'st-joseph-s-high-school-dhaka',
    );
    expect(suggestSlug('Darul Uloom -- Madrasa')).toBe('darul-uloom-madrasa');
    expect(suggestSlug('Class 10 Coaching')).toBe('class-10-coaching');
  });

  it('keeps Latin letters with accents as their plain letter, and digits typed in Bangla', () => {
    expect(suggestSlug('Café Académie')).toBe('cafe-academie');
    expect(suggestSlug('১২৩ School')).toBe('123-school');
  });

  it('cuts a long name at a word, within 40 characters', () => {
    const s = suggestSlug('Shaheed Bir Uttam Lieutenant Anwar Girls College Dhaka Cantonment');
    expect(s.length).toBeLessThanOrEqual(40);
    expect(s).toBe('shaheed-bir-uttam-lieutenant-anwar-girls');
    expect(isInstituteSlug(s)).toBe(true);
    // One long word is cut where it must.
    expect(suggestSlug('x'.repeat(60))).toBe('x'.repeat(40));
  });

  it('suggests nothing it would refuse: too short, reserved or no Latin letter', () => {
    expect(suggestSlug('')).toBe('');
    expect(suggestSlug('AB')).toBe('');
    expect(suggestSlug('Admin')).toBe('');
    expect(suggestSlug('Help')).toBe('');
    expect(suggestSlug('আলোর পথ')).toBe('');
  });

  it('every suggestion passes the rules', () => {
    for (const name of ['Alor Poth', 'A B C D', 'Jantrik School', 'API Academy', '১২৩ School']) {
      const s = suggestSlug(name);
      expect(s === '' || isInstituteSlug(s), `${name} → ${s}`).toBe(true);
    }
  });
});
