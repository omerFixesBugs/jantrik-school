// CSV of the full export (docs/exit.md → Format): UTF-8 with a BOM (Excel shows Bangla), CRLF line
// ends, RFC 4180 quoting. Values are written as stored, with one exception against spreadsheet
// formula injection (OWASP "CSV Injection"): a text that starts with = + - @, a tab or a carriage
// return gets a leading apostrophe, so a name an applicant typed as "=HYPERLINK(…)" is shown as
// text. Only a phone number or a plain number is left as it is (arithmetic such as -1-1 or +1/0
// is neutralised too; review round 1 of #58, nit 14). The README says so.

export const CSV_BOM = '﻿';

/** A phone number: an optional + and digits, spaces allowed. */
const PHONE = /^\+?\d[\d ]*$/;
/** A plain number, signed or with decimals. */
const NUMBER = /^-?\d+(\.\d+)?$/;

export function exportCsvCell(value: string | null): string {
  if (value === null) return '';
  let v = value;
  if (/^[=+\-@\t\r]/.test(v) && !PHONE.test(v) && !NUMBER.test(v)) v = `'${v}`;
  return /[",\r\n]/.test(v) || /^\s|\s$/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function exportCsvLine(values: readonly (string | null)[]): string {
  return `${values.map(exportCsvCell).join(',')}\r\n`;
}
