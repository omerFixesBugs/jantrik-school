import { describe, expect, it } from 'vitest';
import {
  classifyDeviceLog,
  deviceLogWindowFrom,
  guessDeviceLogMapping,
  isAttlog,
  normalizeLogId,
  normalizeLogTime,
  parseAttlogFile,
  parseLogState,
  readDeviceLogTable,
  slashDateOrder,
  type DeviceLogRow,
} from './device-log.js';
import { deviceLogQuerySchema } from './device-log-schema.js';

const TZ = 'Asia/Dhaka';

describe('attlog.dat (ZKTeco USB export)', () => {
  const file = [
    '        1\t2026-12-10 07:55:02\t0\t1\t0\t0',
    '      101\t2026-12-10 08:01:00\t1\t15\t0\t0',
    '',
    '      102\t2026-13-10 08:01:00\t0\t1',
    'garbage line',
    '\t2026-12-10 08:01:00\t0\t1',
  ].join('\r\n');

  it('is recognised by its tab-separated ID and date-time', () => {
    expect(isAttlog(file)).toBe(true);
    expect(isAttlog('id,time\n101,2026-12-10 08:00:00')).toBe(false);
    expect(isAttlog('')).toBe(false);
  });

  it('reads the ID (padding trimmed), time, state and verify; bad lines stay as INVALID rows', () => {
    const { rows, lines } = parseAttlogFile(`\uFEFF${file}`);
    expect(lines).toBe(5);
    expect(rows[0]).toEqual({
      line: 1,
      rawId: '1',
      id: '1',
      rawTime: '2026-12-10 07:55:02',
      deviceTime: '2026-12-10 07:55:02',
      state: 0,
      verify: 1,
    });
    expect(rows[1]).toMatchObject({ line: 2, id: '101', state: 1, verify: 15 });
    expect(rows[2]).toMatchObject({ line: 4, id: '102', deviceTime: null });
    expect(rows[3]).toMatchObject({ line: 5, id: null, deviceTime: null });
    expect(rows[4]).toMatchObject({ line: 6, id: null });
  });

  it('stops reading one row past a limit (blank lines not counted), keeping line numbers', () => {
    const many = Array.from({ length: 50 }, (_, i) => `${101 + i}\t2026-12-10 08:00:00\t0\t1`)
      .join('\n\n\n')
      .concat('\n');
    const read = parseAttlogFile(many, 10);
    expect(read.lines).toBe(11);
    expect(read.rows).toHaveLength(11);
    expect(read.rows[10]).toMatchObject({ line: 31, id: '111' });
    expect(parseAttlogFile(many).lines).toBe(50);
    expect(parseAttlogFile(many, 50).lines).toBe(50);
  });

  it('looks at the first lines only to recognise the file', () => {
    const head = '101\t2026-12-10 08:00:00\t0\t1\n'.repeat(20);
    expect(isAttlog(head + 'x\n'.repeat(1_000_000))).toBe(true);
    expect(isAttlog('\n'.repeat(1_000) + 'id,time\n')).toBe(false);
  });
});

describe('IDs, times and states', () => {
  it('normalises IDs: Bangla digits, spaces and leading zeros; refuses anything else', () => {
    expect(normalizeLogId(' ০১০১ ')).toBe('101');
    expect(normalizeLogId('00042')).toBe('42');
    expect(normalizeLogId('A12')).toBe('A12');
    expect(normalizeLogId('0')).toBeNull();
    expect(normalizeLogId('12 34')).toBeNull();
    expect(normalizeLogId('')).toBeNull();
    expect(normalizeLogId('x'.repeat(25))).toBeNull();
  });

  it('reads the common date-time shapes, Bangla digits and AM/PM', () => {
    expect(normalizeLogTime('2026-12-10 08:05:09')).toBe('2026-12-10 08:05:09');
    expect(normalizeLogTime('2026/12/10 8:05')).toBe('2026-12-10 08:05:00');
    expect(normalizeLogTime('2026-12-10T08:05:09')).toBe('2026-12-10 08:05:09');
    expect(normalizeLogTime('10/12/2026 08:05 PM')).toBe('2026-12-10 20:05:00');
    expect(normalizeLogTime('10-12-2026 12:05 AM')).toBe('2026-12-10 00:05:00');
    expect(normalizeLogTime('১০/১২/২০২৬ ০৮:০৫:০০')).toBe('2026-12-10 08:05:00');
    expect(normalizeLogTime('12/10/2026 08:05', null, 'MDY')).toBe('2026-12-10 08:05:00');
    expect(normalizeLogTime('10/12/26 08:05')).toBe('2026-12-10 08:05:00');
  });

  it('joins a separate date and time column', () => {
    expect(normalizeLogTime('10/12/2026', '7:45:00 AM')).toBe('2026-12-10 07:45:00');
    expect(normalizeLogTime('2026-12-10', '1899-12-30 07:45:00')).toBe('2026-12-10 07:45:00');
    expect(normalizeLogTime('2026-12-10 00:00:00', '07:45')).toBe('2026-12-10 07:45:00');
  });

  it('refuses times that do not exist', () => {
    expect(normalizeLogTime('2026-02-30 08:00:00')).toBeNull();
    expect(normalizeLogTime('2026-12-10 24:00:00')).toBeNull();
    expect(normalizeLogTime('2026-12-10 13:00 PM')).toBeNull();
    expect(normalizeLogTime('2026-12-10')).toBeNull();
    expect(normalizeLogTime('soon')).toBeNull();
  });

  it('takes the day first in slash dates unless the file shows the month first', () => {
    expect(slashDateOrder(['01/02/2026 08:00', '13/02/2026 08:00'])).toBe('DMY');
    expect(slashDateOrder(['01/02/2026 08:00', '02/03/2026 08:00'])).toBe('DMY');
    expect(slashDateOrder(['02/13/2026 08:00', '02/14/2026 08:00'])).toBe('MDY');
  });

  it('reads states as numbers or the words device software writes', () => {
    expect(parseLogState('0')).toBe(0);
    expect(parseLogState('১')).toBe(1);
    expect(parseLogState('C/In')).toBe(0);
    expect(parseLogState('Check Out')).toBe(1);
    expect(parseLogState('OUT')).toBe(1);
    expect(parseLogState('Break Out')).toBe(2);
    expect(parseLogState('OverTime In')).toBe(4);
    expect(parseLogState('')).toBeNull();
    expect(parseLogState('300')).toBeNull();
    expect(parseLogState('lunch')).toBeNull();
  });
});

describe('CSV and Excel tables', () => {
  it('finds the columns by their headers (ZKTeco software export) and is sure', () => {
    const grid = [
      ['Department', 'Name', 'No.', 'Date/Time', 'Status', 'Location ID'],
      ['Office', 'Rahim', '0101', '10/12/2026 07:58:00', 'C/In', '1'],
      ['Office', 'Karim', '102', '10/12/2026 16:30:10', 'C/Out', '1'],
    ];
    const guess = guessDeviceLogMapping(grid);
    expect(guess).toEqual({
      mapping: { header: true, id: 2, dateTime: 3, date: null, time: null, state: 4 },
      sure: true,
    });
    const rows = readDeviceLogTable(grid, guess.mapping!);
    expect(rows).toEqual([
      {
        line: 2,
        rawId: '0101',
        id: '101',
        rawTime: '10/12/2026 07:58:00',
        deviceTime: '2026-12-10 07:58:00',
        state: 0,
        verify: null,
      },
      expect.objectContaining({ line: 3, id: '102', deviceTime: '2026-12-10 16:30:10', state: 1 }),
    ]);
  });

  it('finds separate date and time columns (Excel cells as the API reads them)', () => {
    const grid = [
      ['User ID', 'Date', 'Time'],
      ['101', '2026-12-10', '1899-12-30 07:45:00'],
      ['102', '2026-12-10', '1899-12-30 08:15:30'],
    ];
    const guess = guessDeviceLogMapping(grid);
    expect(guess.mapping).toEqual({
      header: true,
      id: 0,
      dateTime: null,
      date: 1,
      time: 2,
      state: null,
    });
    expect(guess.sure).toBe(true);
    expect(readDeviceLogTable(grid, guess.mapping!).map((r) => r.deviceTime)).toEqual([
      '2026-12-10 07:45:00',
      '2026-12-10 08:15:30',
    ]);
  });

  it('a "Time" header holding whole date-times is the date-time column', () => {
    const grid = [
      ['AC-No.', 'Time'],
      ['101', '2026/12/10 07:45:00'],
    ];
    expect(guessDeviceLogMapping(grid).mapping).toMatchObject({ id: 0, dateTime: 1, time: null });
  });

  it('without headers it guesses from the values and asks (not sure)', () => {
    const grid = [
      ['101', '২০২৬-১২-১০ ০৭:৪৫:০০', '0'],
      ['102', '2026-12-10 08:00:00', '1'],
    ];
    const guess = guessDeviceLogMapping(grid);
    expect(guess).toEqual({
      mapping: { header: false, id: 0, dateTime: 1, date: null, time: null, state: null },
      sure: false,
    });
    expect(readDeviceLogTable(grid, guess.mapping!).map((r) => [r.line, r.id])).toEqual([
      [1, '101'],
      [2, '102'],
    ]);
  });

  it('gives no mapping when nothing looks like a time', () => {
    expect(
      guessDeviceLogMapping([
        ['a', 'b'],
        ['c', 'd'],
      ]),
    ).toEqual({ mapping: null, sure: false });
  });

  it('keeps bad rows as INVALID material (no ID, no time)', () => {
    const grid = [
      ['ID', 'DateTime'],
      ['', '2026-12-10 08:00:00'],
      ['101', 'tomorrow'],
    ];
    const rows = readDeviceLogTable(grid, guessDeviceLogMapping(grid).mapping!);
    expect(rows.map((r) => [r.id, r.deviceTime])).toEqual([
      [null, '2026-12-10 08:00:00'],
      ['101', null],
    ]);
  });
});

describe('classifyDeviceLog', () => {
  const row = (line: number, id: string | null, deviceTime: string | null): DeviceLogRow => ({
    line,
    rawId: id ?? '',
    id,
    rawTime: deviceTime ?? '',
    deviceTime,
    state: null,
    verify: null,
  });
  // 12 Dec 2026, 10:00 in Dhaka.
  const now = new Date('2026-12-12T04:00:00Z');
  const people = new Map([
    ['101', 'Rahim'],
    ['102', 'Karim'],
  ]);

  it('puts each row in one group, in the order of the checks', () => {
    const out = classifyDeviceLog(
      [
        row(1, '101', '2026-12-11 08:00:00'),
        row(2, '101', '2026-12-11 08:00:00'),
        row(3, '999', '2026-12-11 08:00:00'),
        row(4, '102', '2026-12-10 08:00:00'),
        row(5, '102', '2026-12-12 10:04:59'),
        row(6, '102', '2026-12-12 10:05:01'),
        row(7, '102', '2026-11-13 08:00:00'),
        row(8, '102', '2026-11-12 23:59:59'),
        row(9, null, '2026-12-11 08:00:00'),
        row(10, '101', null),
      ],
      {
        now,
        timeZone: TZ,
        person: (id) => people.get(id) ?? null,
        stored: new Set(['102|2026-12-10 08:00:00']),
      },
    );
    expect(out.map((r) => [r.line, r.group])).toEqual([
      [1, 'NEW'],
      [2, 'DUPLICATE_FILE'],
      [3, 'UNKNOWN_ID'],
      [4, 'DUPLICATE_STORED'],
      [5, 'NEW'],
      [6, 'FUTURE'],
      [7, 'NEW'],
      [8, 'OUTSIDE_WINDOW'],
      [9, 'INVALID'],
      [10, 'INVALID'],
    ]);
    expect(out[0]).toMatchObject({ person: 'Rahim', localDate: '2026-12-11' });
    expect(out[6]).toMatchObject({ localDate: '2026-11-13' });
  });

  it('takes the last 30 days, today included (inside the shortest punch retention)', () => {
    expect(deviceLogWindowFrom('2026-12-12')).toBe('2026-11-13');
    expect(deviceLogWindowFrom('2026-03-01')).toBe('2026-01-31');
  });
});

describe('deviceLogQuerySchema', () => {
  const deviceId = '0193b7c4-0000-7000-8000-000000000001';

  it('takes no mapping (auto-detect) or a whole one', () => {
    expect(deviceLogQuerySchema.parse({ deviceId })).toEqual({ deviceId, mapping: null });
    expect(
      deviceLogQuerySchema.parse({ deviceId, header: '1', id: '2', dateTime: '3', state: '৪' }),
    ).toEqual({
      deviceId,
      mapping: { header: true, id: 2, dateTime: 3, date: null, time: null, state: 4 },
    });
    expect(
      deviceLogQuerySchema.parse({ deviceId, header: '0', id: '0', date: '1', time: '2' }).mapping,
    ).toEqual({ header: false, id: 0, dateTime: null, date: 1, time: 2, state: null });
  });

  it('refuses a mapping without a time, or with a column used twice', () => {
    expect(deviceLogQuerySchema.safeParse({ deviceId, id: '0' }).success).toBe(false);
    expect(deviceLogQuerySchema.safeParse({ deviceId, id: '0', date: '1' }).success).toBe(false);
    expect(deviceLogQuerySchema.safeParse({ deviceId, id: '1', dateTime: '1' }).success).toBe(
      false,
    );
    expect(deviceLogQuerySchema.safeParse({ deviceId: 'x' }).success).toBe(false);
  });
});
