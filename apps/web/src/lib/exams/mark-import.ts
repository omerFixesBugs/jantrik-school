import { parseMarks, toAsciiDigits, type ExamComponentView } from '@jantrik/shared';
import { cellKey } from './sheet-controller';
import type { MarkDraftStudent } from './sheet-drafts';

// Marks from an Excel file (workload item 10, docs/exams.md → Marks from Excel): the blank sheet
// the page gives (roll, name, a column per part with its full marks), filled in offline, read
// back and checked with the very rules of typing (`parseMarks`) before anything changes. What it
// fills is a draft like typing: saved, checked and submitted as usual.

/** A cell as the reader gives it: text, a number, or anything else (a date, true/false: never marks). */
export type ImportCell = unknown;

/** A sheet longer than this is not a section's (refused before it is read through). */
export const IMPORT_MAX_ROWS = 400;

const words = {
  bn: { roll: 'রোল', name: 'নাম' },
  en: { roll: 'Roll', name: 'Name' },
} as const;

/** A part's column title: its name in the UI's language and its full marks. */
export function partTitle(c: ExamComponentView, locale: 'bn' | 'en'): string {
  const name = locale === 'bn' ? c.nameBn : c.nameEn || c.nameBn;
  return `${name} (${c.fullMarks})`;
}

/** The blank sheet: a header, then each student in the sheet's order with what is typed so far. */
export function templateRows(
  roster: readonly MarkDraftStudent[],
  components: readonly ExamComponentView[],
  values: Readonly<Record<string, string>>,
  locale: 'bn' | 'en',
): string[][] {
  return [
    [words[locale].roll, words[locale].name, ...components.map((c) => partTitle(c, locale))],
    ...roster.map((st) => [
      st.roll === null ? '' : String(st.roll),
      (locale === 'bn' ? st.nameBn || st.nameEn : st.nameEn || st.nameBn) ?? '',
      ...components.map((c) => values[cellKey(st.id, c.key)] ?? ''),
    ]),
  ];
}

export interface ImportPreview {
  /** Parts with no column in the file (their marks stay as they are). */
  missingParts: string[];
  /** Students the file fills, with their changes. */
  matched: number;
  /** cellKey → the value to set: only cells that change. */
  changes: Record<string, string>;
  /** Of the changes, those that replace marks already typed. */
  replaced: number;
  /** Cells that are not marks (or above the part's full marks): nothing is filled until fixed. */
  invalid: { row: number; part: string; value: string }[];
  /** File rows (as Excel numbers them) naming nobody on this sheet. */
  unmatched: number[];
  /** File rows naming a student an earlier row already named. */
  repeated: number[];
}

const fold = (v: string) =>
  toAsciiDigits(v)
    .toLowerCase()
    .replace(/[\s.()[\]:]+/g, '');
const text = (cell: ImportCell | undefined): string =>
  cell === null || cell === undefined
    ? ''
    : typeof cell === 'number'
      ? String(cell)
      : typeof cell === 'string'
        ? cell.trim()
        : '\u0000'; // a date or a true/false: never marks

/** The header's column for each part, the roll and the name (-1: none). */
function columns(header: readonly ImportCell[], components: readonly ExamComponentView[]) {
  // "লিখিত (70)" → "লিখিত": the title without its full marks, then compared whole (a part named
  // "MCQ" never takes the column of "MCQ 2").
  const titles = header.map((c) => fold(text(c).replace(/\(\s*[\d০-৯.]+\s*\)\s*$/, '')));
  const find = (...names: string[]) =>
    titles.findIndex((t) => t !== '' && names.some((n) => n !== '' && t === fold(n)));
  return {
    roll: find(words.bn.roll, words.en.roll),
    name: find(words.bn.name, words.en.name),
    parts: components.map((c) => ({ c, at: find(c.nameBn, c.nameEn, c.key) })),
  };
}

/** Reads a filled sheet against the mark sheet on screen. */
export function readImport(
  rows: readonly (readonly ImportCell[])[],
  roster: readonly MarkDraftStudent[],
  components: readonly ExamComponentView[],
  values: Readonly<Record<string, string>>,
): ImportPreview {
  const [header = [], ...body] = rows;
  const col = columns(header, components);
  const preview: ImportPreview = {
    missingParts: col.parts.filter((p) => p.at < 0).map((p) => p.c.key),
    matched: 0,
    changes: {},
    replaced: 0,
    invalid: [],
    unmatched: [],
    repeated: [],
  };
  const byRoll = new Map<number, MarkDraftStudent[]>();
  const byName = new Map<string, MarkDraftStudent[]>();
  for (const st of roster) {
    if (st.roll !== null) byRoll.set(st.roll, [...(byRoll.get(st.roll) ?? []), st]);
    for (const n of new Set([st.nameBn, st.nameEn].filter(Boolean).map((n) => fold(n!)))) {
      byName.set(n, [...(byName.get(n) ?? []), st]);
    }
  }
  const seen = new Set<string>();
  body.forEach((cells, i) => {
    const row = i + 2; // Excel's numbering: the header is row 1
    const marks = col.parts.filter((p) => p.at >= 0 && text(cells[p.at]) !== '');
    if (marks.length === 0) return; // a blank line, or a student left blank
    const roll = col.roll >= 0 ? Number(toAsciiDigits(text(cells[col.roll]))) : NaN;
    const byR = Number.isInteger(roll) && roll > 0 ? byRoll.get(roll) : undefined;
    const name = col.name >= 0 ? fold(text(cells[col.name])) : '';
    const byN = name ? byName.get(name) : undefined;
    const student = byR?.length === 1 ? byR[0] : byN?.length === 1 ? byN[0] : undefined;
    if (!student) {
      preview.unmatched.push(row);
      return;
    }
    if (seen.has(student.id)) {
      preview.repeated.push(row);
      return;
    }
    seen.add(student.id);
    preview.matched++;
    for (const { c, at } of marks) {
      const value = text(cells[at]);
      if (parseMarks(value, c.fullMarks).kind === 'invalid') {
        preview.invalid.push({ row, part: c.key, value: value === '\u0000' ? '?' : value });
        continue;
      }
      const key = cellKey(student.id, c.key);
      const before = (values[key] ?? '').trim();
      if (fold(before) === fold(value)) continue;
      preview.changes[key] = value;
      if (before !== '') preview.replaced++;
    }
  });
  return preview;
}
