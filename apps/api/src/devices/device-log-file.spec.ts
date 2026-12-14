import { HttpException } from '@nestjs/common';
import { DEVICE_LOG_MAX_LINES } from '@jantrik/shared';
import type { InfoRecord, Options } from 'csv-parse/sync';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import writeXlsxFile from 'write-excel-file/node';
import { readDeviceLogFile } from './device-log-file.js';

/** The records csv-parse hands on, to show that reading stops at the limit. */
const handed = vi.hoisted(() => ({ records: 0 }));

vi.mock('csv-parse/sync', async (importOriginal) => {
  const real = await importOriginal<typeof import('csv-parse/sync')>();
  const parse = (input: string, options: Options = {}): string[][] =>
    real.parse(input, {
      ...options,
      on_record: (record: string[], context: InfoRecord) => {
        handed.records += 1;
        return options.on_record ? options.on_record(record, context) : record;
      },
    });
  return { ...real, parse };
});

beforeEach(() => {
  handed.records = 0;
});

const MAX = DEVICE_LOG_MAX_LINES;

async function refusal(file: Buffer, name: string): Promise<{ status: number; code: string }> {
  const error = await readDeviceLogFile(file, name).then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HttpException);
  const http = error as HttpException;
  return { status: http.getStatus(), code: (http.getResponse() as { code: string }).code };
}

const row = (i: number) => `${101 + (i % 800)},2026-12-10 08:${String(i % 60).padStart(2, '0')}:00`;

describe('device log file: the row limit is kept while reading', () => {
  it('CSV: more rows than allowed (blank lines between) is 422, and reading stops at once', async () => {
    const lines = ['ID,Time'];
    for (let i = 0; i < MAX + 1_000; i++) lines.push(row(i), '');
    const r = await refusal(Buffer.from(lines.join('\n')), 'log.csv');
    expect(r).toEqual({ status: 422, code: 'TOO_MANY_ROWS' });
    expect(handed.records).toBeLessThanOrEqual(MAX + 2);
  });

  it('CSV: blank, space-only and separator-only lines never count, so a full file is read whole', async () => {
    const lines = ['ID,Time'];
    for (let i = 0; i < MAX; i++) lines.push(row(i), i % 2 ? ',,' : ' ', '');
    const read = await readDeviceLogFile(Buffer.from(lines.join('\n')), 'log.csv');
    expect(read.format).toBe('TABLE');
    const grid = read.format === 'TABLE' ? read.grid : [];
    expect(grid).toHaveLength(MAX + 1);
    expect(grid.at(-1)).toEqual(row(MAX - 1).split(','));
  });

  it('attlog.dat: more rows than allowed is 422', async () => {
    const line = (i: number) => `${101 + (i % 800)}\t2026-12-10 08:00:00\t0\t1`;
    const text = Array.from({ length: MAX + 1 }, (_, i) => line(i)).join('\r\n');
    expect(await refusal(Buffer.from(text), 'attlog.dat')).toEqual({
      status: 422,
      code: 'TOO_MANY_ROWS',
    });
  });
});

describe('device log file: an .xlsx is measured before it is read', () => {
  const header = ['AC-No.', 'Time'];
  const data = ['101', '2026-12-10 08:00:00'];
  const sheet = 'xl/worksheets/sheet1.xml';

  /** A real .xlsx with its first sheet's XML changed. */
  async function xlsx(change: (xml: string) => string): Promise<Buffer> {
    const files = unzipSync(new Uint8Array(await writeXlsxFile([header, data]).toBuffer()));
    files[sheet] = strToU8(change(strFromU8(files[sheet]!)));
    return Buffer.from(zipSync(files));
  }
  const beforeEnd = (rows: string) => (xml: string) =>
    xml.replace('</sheetData>', `${rows}</sheetData>`);

  it('reads a normal sheet', async () => {
    const read = await readDeviceLogFile(await xlsx((xml) => xml), 'log.xlsx');
    expect(read).toEqual({ format: 'TABLE', grid: [header, data] });
  });

  it('reads a sheet as Excel writes it: more attributes, an empty styled cell, a comment', async () => {
    const excel = (xml: string) =>
      xml
        .replace(
          '<sheetData>',
          '<dimension ref="A1:C2"/><sheetFormatPr defaultRowHeight="15" x14ac:dyDescent="0.25"/>' +
            '<cols><col min="1" max="2" width="12.7" customWidth="1"/></cols><sheetData>',
        )
        .replace('<row r="1">', '<row r="1" spans="1:3" x14ac:dyDescent="0.25">')
        .replace('</row>', '<c r="C1" s="0"/></row>')
        .replace('<row r="2">', "<!-- exported --><row r='2' spans='1:3' >");
    const read = await readDeviceLogFile(await xlsx(excel), 'log.xlsx');
    expect(read).toEqual({ format: 'TABLE', grid: [header, data] });
  });

  const unreadable: [string, (xml: string) => string][] = [
    ['a lowercase cell', (x) => x.replace('r="A1"', () => 'r="a1"')],
    ['an absolute cell', (x) => x.replace('r="A1"', () => 'r="$A$1"')],
    ['an entity in a cell', (x) => x.replace('r="A2"', () => 'r="A&#50;"')],
    ['an entity in a row', (x) => x.replace('<row r="2">', () => '<row r="&#50;">')],
    ['a leading zero', (x) => x.replace('r="A2"', () => 'r="A02"')],
    ['a row number too long', (x) => x.replace('<row r="2">', () => '<row r="12345678">')],
    ['a cell without its number', (x) => x.replace('<c r="A2" ', () => '<c ')],
    ['an attribute twice', (x) => x.replace('<c r="A2"', () => '<c r="A2" r="XFD2"')],
    ['attributes run together', (x) => x.replace('<c r="A2" t="s"', () => '<c r="A2"t="s"')],
    // XML forbids a "<" in a value, but a lenient parser may read past it: never measure around it.
    ['a "<" in a cell attribute', (x) => x.replace('<c r="A2"', () => '<c x="<" r="A2"')],
    [
      'a "<" in a row attribute',
      (x) => x.replace('<row r="2"', () => `<row x="<c r='XFD2'>" r="2"`),
    ],
    ['a ">" in a cell attribute', (x) => x.replace('<c r="A2"', () => '<c x=">" r="A2"')],
    ['a quote in a cell attribute', (x) => x.replace('<c r="A2"', () => `<c x='"' r="A2"`)],
    [
      'a document type',
      (x) => x.replace('<worksheet', () => '<!DOCTYPE worksheet [<!ENTITY e "1">]><worksheet'),
    ],
  ];
  it.each(unreadable)('refuses %s as unreadable, never guessing', async (_, change) => {
    expect(await refusal(await xlsx(change), 'log.xlsx')).toEqual({
      status: 422,
      code: 'FILE_INVALID',
    });
  });

  it('refuses a row numbered past the limit (the reader would fill every row up to it)', async () => {
    const far = `<row r="${MAX + 2}"><c r="A${MAX + 2}" t="inlineStr"><is><t>x</t></is></c></row>`;
    expect(await refusal(await xlsx(beforeEnd(far)), 'log.xlsx')).toEqual({
      status: 422,
      code: 'TOO_MANY_ROWS',
    });
    // In single quotes too.
    const quoted = `<row r='${MAX + 2}'/>`;
    expect((await refusal(await xlsx(beforeEnd(quoted)), 'log.xlsx')).code).toBe('TOO_MANY_ROWS');
  });

  it('refuses more row elements than allowed (rows without numbers), across unpacked chunks', async () => {
    const many = '<row/>'.repeat(MAX + 2);
    expect((await refusal(await xlsx(beforeEnd(many)), 'log.xlsx')).code).toBe('TOO_MANY_ROWS');
  });

  it('refuses a value far to the right of many rows (the reader would pad every row to it)', async () => {
    const rows = Array.from(
      { length: 300 },
      (_, i) => `<row r="${i + 3}"><c r="A${i + 3}" t="inlineStr"><is><t>1</t></is></c></row>`,
    ).join('');
    const wide = (xml: string) =>
      beforeEnd(rows)(
        xml.replace('</row>', '<c r="XFD1" t="inlineStr"><is><t>x</t></is></c></row>'),
      );
    expect(await refusal(await xlsx(wide), 'log.xlsx')).toEqual({
      status: 422,
      code: 'FILE_INVALID',
    });
  });
});
