import { parse as parseCsv } from 'csv-parse/sync';
import {
  DEVICE_LOG_MAX_BYTES,
  DEVICE_LOG_MAX_COLUMNS,
  DEVICE_LOG_MAX_LINES,
  isAttlog,
  parseAttlogFile,
  type DeviceLogRow,
} from '@jantrik/shared';
import { readSheet } from 'read-excel-file/node';
import { apiError } from '../common/api-error.js';
import { assertInflatedSize, assertZipSize, sheetShape } from '../imports/spreadsheet.js';

/** Characters per cell kept (an ID or a date-time is short). */
const MAX_CELL_CHARS = 100;
/** Rows read: the data rows allowed and a header. */
const MAX_ROWS = DEVICE_LOG_MAX_LINES + 1;
/**
 * The most cells read-excel-file may build for a sheet (its rows × its widest row): the rows
 * allowed with 16 columns (ZKTeco's exports have about 10).
 */
const MAX_SHEET_CELLS = MAX_ROWS * 16;

export type DeviceLogFile =
  { format: 'ATTLOG'; rows: DeviceLogRow[] } | { format: 'TABLE'; grid: string[][] };

/**
 * An uploaded device log: ZKTeco's `attlog.dat` (tab-separated, recognised by its lines), or a
 * table (.xlsx, or text with commas, semicolons or tabs). The student import's guards apply to
 * .xlsx (the zip's sizes, checked before and while unpacking); formulas are never evaluated.
 * The row limit is kept while reading, counting rows that hold something: more is 422
 * TOO_MANY_ROWS, never a file cut off, and never a whole file of tiny rows held first.
 */
export async function readDeviceLogFile(buffer: Buffer, fileName: string): Promise<DeviceLogFile> {
  if (buffer.length === 0) throw apiError(422, 'FILE_EMPTY', 'The file is empty');
  if (buffer.length > DEVICE_LOG_MAX_BYTES) {
    throw apiError(413, 'FILE_TOO_LARGE', 'At most 8 MB');
  }
  const lower = fileName.toLowerCase();
  const isZip = buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  if (lower.endsWith('.xls') || buffer.subarray(0, 4).equals(OLE_MAGIC)) {
    throw apiError(422, 'FILE_TYPE', 'Save the file as .xlsx or .csv');
  }
  if (isZip || lower.endsWith('.xlsx')) {
    if (!isZip) throw apiError(422, 'FILE_INVALID', 'Not an .xlsx file');
    assertZipSize(buffer);
    assertInflatedSize(buffer);
    // read-excel-file builds the whole grid, gaps and padding included: measure it first.
    const shape = sheetShape(buffer);
    if (shape.rows > MAX_ROWS) throw tooManyLines();
    if (shape.cells > MAX_SHEET_CELLS) {
      throw apiError(422, 'FILE_INVALID', 'The sheet is too large to read');
    }
    let data: unknown[][];
    try {
      data = (await readSheet(buffer, { parseNumber: (s: string) => s })) as unknown[][];
    } catch {
      throw apiError(422, 'FILE_INVALID', 'Could not read the spreadsheet');
    }
    return { format: 'TABLE', grid: tooMany(clean(data.map((r) => r.map(cellText)))) };
  }

  const text = decode(buffer);
  if (isAttlog(text)) {
    const read = parseAttlogFile(text, DEVICE_LOG_MAX_LINES);
    if (read.lines > DEVICE_LOG_MAX_LINES) throw tooManyLines();
    if (read.rows.length === 0) throw apiError(422, 'FILE_EMPTY', 'No rows in the file');
    return { format: 'ATTLOG', rows: read.rows };
  }
  let grid: string[][];
  let kept = 0;
  try {
    grid = parseCsv(text, {
      delimiter: [',', ';', '\t'],
      relax_column_count: true,
      relax_quotes: true,
      skip_empty_lines: true,
      max_record_size: DEVICE_LOG_MAX_COLUMNS * MAX_CELL_CHARS * 4,
      // Each record is cut to size as it is read and a blank one dropped (spaces or separators
      // only), and reading stops at the first row over the limit. Not to_line or to: they count
      // blank records too, and would cut a long file off.
      on_record: (record: string[]) => {
        const row = cleanRow(record);
        if (isBlank(row)) return null;
        if (++kept > MAX_ROWS) throw tooManyLines();
        return row;
      },
    });
  } catch {
    if (kept > MAX_ROWS) throw tooManyLines();
    throw apiError(422, 'FILE_INVALID', 'Could not read the file');
  }
  return { format: 'TABLE', grid: tooMany(clean(grid)) };
}

/** An old binary .xls (OLE2 compound file). */
const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0]);

/** UTF-8 (BOM dropped), or UTF-16 LE with its BOM (Excel's "Unicode text"). */
function decode(buffer: Buffer): string {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString('utf16le');
  const text = buffer.toString('utf8');
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * A cell as text. Excel date-time cells (a JS Date holding the wall clock as UTC) become
 * `YYYY-MM-DD HH:MM:SS`, rounded to the second; a time-only cell reads as 1899-12-30 plus the
 * time, which the parser takes as a time.
 */
function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return '';
    const d = new Date(Math.round(v.getTime() / 1000) * 1000);
    return d.toISOString().slice(0, 19).replace('T', ' ');
  }
  return String(v);
}

const cleanRow = (row: unknown[]): string[] =>
  row.slice(0, DEVICE_LOG_MAX_COLUMNS).map((c) => (c ?? '').toString().slice(0, MAX_CELL_CHARS));

const isBlank = (row: string[]) => row.every((c) => c.trim() === '');

function clean(grid: unknown[][]): string[][] {
  const rows = grid.map(cleanRow).filter((r) => !isBlank(r));
  if (rows.length === 0) throw apiError(422, 'FILE_EMPTY', 'No rows in the file');
  return rows;
}

function tooMany(grid: string[][]): string[][] {
  if (grid.length > MAX_ROWS) throw tooManyLines();
  return grid;
}

const tooManyLines = () =>
  apiError(422, 'TOO_MANY_ROWS', `At most ${DEVICE_LOG_MAX_LINES} lines`, {
    max: DEVICE_LOG_MAX_LINES,
  });
