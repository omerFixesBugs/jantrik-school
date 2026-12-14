import type { ExamComponentView } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { readImport, templateRows } from './mark-import';
import { cellKey } from './sheet-controller';
import type { MarkDraftStudent } from './sheet-drafts';

// Workload item 10: marks from the blank sheet, filled in Excel, read back with the rules of
// typing. Nothing invalid is filled; rows are matched by roll, else by name.

const parts: ExamComponentView[] = [
  { key: 'CQ', kind: 'CQ', nameBn: 'সৃজনশীল', nameEn: 'Creative', fullMarks: 70, passMarks: null },
  {
    key: 'MCQ',
    kind: 'MCQ',
    nameBn: 'বহুনির্বাচনি',
    nameEn: 'MCQ',
    fullMarks: 30,
    passMarks: null,
  },
] as ExamComponentView[];
const roster: MarkDraftStudent[] = [
  { id: 's1', roll: 1, nameBn: 'তানভীর আহমেদ', nameEn: 'Tanvir Ahmed' },
  { id: 's2', roll: 2, nameBn: 'নুসরাত জাহান', nameEn: 'Nusrat Jahan' },
  { id: 's3', roll: null, nameBn: 'রাফি', nameEn: null },
];

describe('the blank sheet', () => {
  it('has the roll, the name and each part with its full marks, and what is typed so far', () => {
    const rows = templateRows(roster, parts, { [cellKey('s2', 'CQ')]: '৫৫' }, 'bn');
    expect(rows[0]).toEqual(['রোল', 'নাম', 'সৃজনশীল (70)', 'বহুনির্বাচনি (30)']);
    expect(rows[2]).toEqual(['2', 'নুসরাত জাহান', '৫৫', '']);
    expect(rows[3]).toEqual(['', 'রাফি', '', '']);
  });
});

describe('reading it back', () => {
  const header = ['রোল', 'নাম', 'সৃজনশীল (70)', 'বহুনির্বাচনি (30)'];

  it('fills by roll, else by name; Bangla digits and absent are marks', () => {
    const p = readImport(
      [header, [1, 'x', 55, 28.5], ['২', '', '৬০', 'অ'], [null, ' রাফি ', 40, null]],
      roster,
      parts,
      {},
    );
    expect(p).toMatchObject({ matched: 3, invalid: [], unmatched: [], repeated: [], replaced: 0 });
    expect(p.changes).toEqual({
      [cellKey('s1', 'CQ')]: '55',
      [cellKey('s1', 'MCQ')]: '28.5',
      [cellKey('s2', 'CQ')]: '৬০',
      [cellKey('s2', 'MCQ')]: 'অ',
      [cellKey('s3', 'CQ')]: '40',
    });
  });

  it('flags what is not marks, over the full marks or too precise, and fills none of it', () => {
    const p = readImport([header, [1, '', 71, 'ten'], [2, '', 33.333, true]], roster, parts, {});
    expect(p.invalid).toEqual([
      { row: 2, part: 'CQ', value: '71' },
      { row: 2, part: 'MCQ', value: 'ten' },
      { row: 3, part: 'CQ', value: '33.333' },
      { row: 3, part: 'MCQ', value: '?' },
    ]);
  });

  it('names rows for nobody, a student twice, the parts with no column and what it replaces', () => {
    const p = readImport(
      [['Roll', 'Name', 'Creative'], [9, 'Someone', 50], [1, '', 50], [1, '', 51], [], [2, '', '']],
      roster,
      parts,
      { [cellKey('s1', 'CQ')]: '45' },
    );
    expect(p.missingParts).toEqual(['MCQ']);
    expect(p.unmatched).toEqual([2]);
    expect(p.repeated).toEqual([4]);
    expect(p.matched).toBe(1);
    expect(p.replaced).toBe(1);
    // The same marks again change nothing.
    expect(
      readImport([header, [1, '', '45']], roster, parts, { [cellKey('s1', 'CQ')]: '৪৫' }).changes,
    ).toEqual({});
  });
});
