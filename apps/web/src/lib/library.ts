import {
  LIBRARY_LIMITS,
  normalizeAccessionNo,
  normalizeIsbn,
  toAsciiDigits,
  type LibraryCopyState,
  type LibraryLabel,
  type LibraryMemberRef,
} from '@jantrik/shared';
import type { PillTone } from '@/components/kit/pill';
import type { Locale } from '@/i18n/config';
import { idPart } from '@/lib/documents/ids';
import { displayName } from '@/lib/names';

/** Every library query starts with this key (a write invalidates them all). */
export const LIBRARY_KEY = 'library';

/** A copy's state as a pill. */
export const STATE_TONE: Record<LibraryCopyState, PillTone> = {
  AVAILABLE: 'success',
  ON_LOAN: 'info',
  LOST: 'destructive',
  DAMAGED: 'warning',
  WITHDRAWN: 'neutral',
};

/** A member's name in the UI language ("—" when unnamed). */
export const memberName = (m: Pick<LibraryMemberRef, 'nameBn' | 'nameEn'>, locale: Locale) =>
  displayName(m.nameBn, m.nameEn, locale) || '—';

/** A member's page: `/library/members/student/<id>` or `/library/members/staff/<userId>`. */
export const memberHref = (m: Pick<LibraryMemberRef, 'kind' | 'id'>): string =>
  m.kind === 'STUDENT'
    ? `/library/members/student/${idPart(m.id)}`
    : `/library/members/staff/${idPart(m.id)}`;

/**
 * Accession numbers typed or scanned into one box (P2-4.4): split at spaces, commas, semicolons
 * and line breaks, each normalised (Bangla digits, upper case). `bad` are not numbers at all;
 * `repeated` came twice (kept once in `numbers`); `tooLong` are over
 * `LIBRARY_LIMITS.typedAccessionNo`, too long for a label's bars (the API's 422
 * `ACCESSION_TOO_LONG`).
 */
export function parseAccessionList(text: string): {
  numbers: string[];
  bad: string[];
  repeated: string[];
  tooLong: string[];
} {
  const numbers: string[] = [];
  const bad: string[] = [];
  const repeated: string[] = [];
  for (const raw of text.split(/[\s,;]+/)) {
    if (!raw) continue;
    const n = normalizeAccessionNo(raw);
    if (n === null) bad.push(raw);
    else if (numbers.includes(n)) {
      if (!repeated.includes(n)) repeated.push(n);
    } else numbers.push(n);
  }
  const tooLong = numbers.filter((n) => n.length > LIBRARY_LIMITS.typedAccessionNo);
  return { numbers, bad, repeated, tooLong };
}

/** Labels on an A4 sheet: 3 across, 8 down. */
export const LABELS_PER_SHEET = 24;

/**
 * The label sheets to print: `skip` places already used on the first sheet stay empty (a sheet
 * printed before), then the labels in order; the last sheet is filled up with empty places.
 */
export function labelSheets(labels: readonly LibraryLabel[], skip = 0): (LibraryLabel | null)[][] {
  const start = Math.min(Math.max(0, Math.trunc(skip)), LABELS_PER_SHEET - 1);
  const slots: (LibraryLabel | null)[] = [
    ...Array.from({ length: start }, () => null),
    ...labels.slice(0, LIBRARY_LIMITS.labels),
  ];
  const sheets: (LibraryLabel | null)[][] = [];
  for (let i = 0; i < slots.length; i += LABELS_PER_SHEET) {
    const sheet = slots.slice(i, i + LABELS_PER_SHEET);
    while (sheet.length < LABELS_PER_SHEET) sheet.push(null);
    sheets.push(sheet);
  }
  return sheets;
}

/** The title form's fields, as typed (every one a string). */
export interface TitleForm {
  title: string;
  authors: string;
  publisher: string;
  edition: string;
  publishedYear: string;
  isbn: string;
  categoryId: string;
  language: string;
  shelf: string;
  note: string;
}

export const EMPTY_TITLE_FORM: TitleForm = {
  title: '',
  authors: '',
  publisher: '',
  edition: '',
  publishedYear: '',
  isbn: '',
  categoryId: '',
  language: 'bn',
  shelf: '',
  note: '',
};

/** A title's fields in the form. */
export const titleFormOf = (d: {
  title: string;
  authors: string | null;
  publisher: string | null;
  edition: string | null;
  publishedYear: number | null;
  isbn: string | null;
  category: { id: string } | null;
  language: string;
  shelf: string | null;
  note: string | null;
}): TitleForm => ({
  title: d.title,
  authors: d.authors ?? '',
  publisher: d.publisher ?? '',
  edition: d.edition ?? '',
  publishedYear: d.publishedYear === null ? '' : String(d.publishedYear),
  isbn: d.isbn ?? '',
  categoryId: d.category?.id ?? '',
  language: d.language,
  shelf: d.shelf ?? '',
  note: d.note ?? '',
});

/** The form as the API takes it: empty fields as null, the year as a number. */
export function titleBody(f: TitleForm): Record<string, string | number | null> {
  const text = (v: string) => v.trim() || null;
  const year = toAsciiDigits(f.publishedYear.trim());
  return {
    title: f.title.trim(),
    authors: text(f.authors),
    publisher: text(f.publisher),
    edition: text(f.edition),
    publishedYear: year ? Number(year) : null,
    isbn: text(f.isbn),
    categoryId: f.categoryId || null,
    language: f.language,
    shelf: text(f.shelf),
    note: text(f.note),
  };
}

/** Only the fields changed (an edit sends those and the title's `updatedAt`); null for none. */
export function titleChanges(
  was: TitleForm,
  now: TitleForm,
): Record<string, string | number | null> | null {
  const a = titleBody(was);
  const b = titleBody(now);
  const out: Record<string, string | number | null> = {};
  for (const key of Object.keys(b)) if (a[key] !== b[key]) out[key] = b[key] ?? null;
  return Object.keys(out).length ? out : null;
}

/** What is wrong with the form, by field: 'required', 'isbn' or 'year'. */
export function titleProblems(f: TitleForm): Partial<Record<keyof TitleForm, string>> {
  const out: Partial<Record<keyof TitleForm, string>> = {};
  if (!f.title.trim()) out.title = 'required';
  if (f.isbn.trim() && normalizeIsbn(f.isbn) === null) out.isbn = 'isbn';
  const year = toAsciiDigits(f.publishedYear.trim());
  if (year && !(/^[0-9]{4}$/.test(year) && Number(year) >= 1000 && Number(year) <= 2100)) {
    out.publishedYear = 'year';
  }
  return out;
}
