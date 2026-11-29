// CSV of the full export (docs/exit.md → Format): UTF-8 with a BOM (Excel shows Bangla), CRLF line
// ends, RFC 4180 quoting. Values are written as stored, with one exception against spreadsheet
// formula injection (OWASP "CSV Injection"): a text that starts with = + - @, a tab or a carriage
// return and is not a plain number or phone number gets a leading apostrophe, so a name an
// applicant typed as "=HYPERLINK(…)" is shown as text. The README says so.

export const CSV_BOM = '﻿';

/** A number, a signed number or a phone number: never a formula, written as it is. */
const PLAIN_NUMBER = /^[+-]?\d[\d\s.,:/-]*$/;

export function exportCsvCell(value: string | null): string {
  if (value === null) return '';
  let v = value;
  if (/^[=+\-@\t\r]/.test(v) && !PLAIN_NUMBER.test(v)) v = `'${v}`;
  return /[",\r\n]/.test(v) || /^\s|\s$/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function exportCsvLine(values: readonly (string | null)[]): string {
  return `${values.map(exportCsvCell).join(',')}\r\n`;
}
