/**
 * A cell that is exactly an ASCII number (`-120.00`, `-5`): a spreadsheet reads it as a number,
 * never as a formula, so it is written as is (the owner, 20 Dec 2026: negative numbers stay
 * numbers in every report's CSV).
 */
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

/**
 * One CSV cell, safe to open in Excel/Sheets.
 * - Quoted when it contains a comma, quote or line break (quotes doubled).
 * - Formula injection: a cell starting with = + - @ (or a tab/CR) would be run as a formula by
 *   spreadsheet apps, so it gets a leading apostrophe and is shown as text.
 *   (OWASP "CSV Injection". Phones are exported as 01…, so they never start with +.)
 *   The one exception is a plain ASCII number (`PLAIN_NUMBER`): `-120.00` stays a number a
 *   spreadsheet adds up. Anything else (`-1+1`, `-cmd`, `-1e5`, `- 5`) is escaped as before.
 */
export function csvCell(value: string | number | null | undefined): string {
  let v = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(v) && !PLAIN_NUMBER.test(v)) v = `'${v}`;
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

const BOM = String.fromCharCode(0xfeff);

/** Rows → CSV text: UTF-8 BOM (so Excel shows Bangla), CRLF line ends. */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  return `${BOM}${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
