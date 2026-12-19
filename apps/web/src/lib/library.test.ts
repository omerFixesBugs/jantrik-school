import type { LibraryLabel } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_TITLE_FORM,
  LABELS_PER_SHEET,
  labelSheets,
  memberHref,
  parseAccessionList,
  titleBody,
  titleChanges,
  titleFormOf,
  titleProblems,
} from './library';

const label = (n: number): LibraryLabel => ({
  copyId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  accessionNo: `L-${String(n).padStart(6, '0')}`,
  title: `Book ${n}`,
  state: 'AVAILABLE',
});

describe('library helpers', () => {
  it('reads typed or scanned numbers: Bangla digits, lower case, any separator, each once', () => {
    expect(parseAccessionList('l-০০০১২, L-000013\nOLD/7;  l-000012  #bad')).toEqual({
      numbers: ['L-00012', 'L-000013', 'OLD/7', 'L-000012'],
      bad: ['#bad'],
      repeated: [],
      tooLong: [],
    });
    expect(parseAccessionList('A1 a1 A1')).toEqual({
      numbers: ['A1'],
      bad: [],
      repeated: ['A1'],
      tooLong: [],
    });
    expect(parseAccessionList('  ')).toEqual({ numbers: [], bad: [], repeated: [], tooLong: [] });
  });

  it('a typed number longer than 18 characters is too long for a label', () => {
    // 18 is fine; 19 (after reading Bangla digits and lower case) is not.
    expect(parseAccessionList('old-register-12345 old-register-১২৩৪৫৬')).toEqual({
      numbers: ['OLD-REGISTER-12345', 'OLD-REGISTER-123456'],
      bad: [],
      repeated: [],
      tooLong: ['OLD-REGISTER-123456'],
    });
  });

  it('fills A4 sheets of 24 after the places already used', () => {
    const labels = Array.from({ length: 30 }, (_, i) => label(i + 1));
    const sheets = labelSheets(labels);
    expect(sheets).toHaveLength(2);
    expect(sheets[0]![0]!.accessionNo).toBe('L-000001');
    expect(sheets[1]!.filter(Boolean)).toHaveLength(6);
    expect(sheets[1]).toHaveLength(LABELS_PER_SHEET);

    const skipped = labelSheets(labels.slice(0, 2), 5);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]!.slice(0, 5)).toEqual([null, null, null, null, null]);
    expect(skipped[0]![5]!.accessionNo).toBe('L-000001');
    // Never a whole empty sheet: at most 23 places skipped.
    expect(labelSheets([label(1)], 99)[0]![23]!.accessionNo).toBe('L-000001');
    expect(labelSheets([])).toEqual([]);
  });

  it('links a member’s page by a checked id only', () => {
    const id = '0195f3a4-1234-7abc-8def-0123456789ab';
    expect(memberHref({ kind: 'STUDENT', id })).toBe(`/library/members/student/${id}`);
    expect(memberHref({ kind: 'STAFF', id })).toBe(`/library/members/staff/${id}`);
    expect(() => memberHref({ kind: 'STAFF', id: '../x' })).toThrow();
  });
});

describe('the title form', () => {
  const form = { ...EMPTY_TITLE_FORM, title: ' পথের পাঁচালী ', publishedYear: '১৯২৯', isbn: '' };

  it('sends empty fields as null and the year in ASCII digits', () => {
    expect(titleBody(form)).toMatchObject({
      title: 'পথের পাঁচালী',
      authors: null,
      publishedYear: 1929,
      isbn: null,
      categoryId: null,
      language: 'bn',
    });
  });

  it('finds a missing title, a wrong ISBN and a year that is not one', () => {
    expect(titleProblems(form)).toEqual({});
    expect(
      titleProblems({ ...form, title: ' ', isbn: '978-0-306-40615-8', publishedYear: '29' }),
    ).toEqual({ title: 'required', isbn: 'isbn', publishedYear: 'year' });
    expect(titleProblems({ ...form, isbn: '০-৩০৬-৪০৬১৫-২' })).toEqual({});
  });

  it('an edit sends only what changed', () => {
    const was = titleFormOf({
      title: 'পথের পাঁচালী',
      authors: null,
      publisher: null,
      edition: null,
      publishedYear: 1929,
      isbn: null,
      category: null,
      language: 'bn',
      shelf: 'A-1',
      note: null,
    });
    expect(titleChanges(was, { ...was })).toBeNull();
    expect(titleChanges(was, { ...was, shelf: 'B-2', authors: 'বিভূতিভূষণ' })).toEqual({
      authors: 'বিভূতিভূষণ',
      shelf: 'B-2',
    });
    expect(titleChanges(was, { ...was, shelf: '' })).toEqual({ shelf: null });
  });
});
