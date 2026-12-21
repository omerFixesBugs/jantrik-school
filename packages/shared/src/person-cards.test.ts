import { describe, expect, it } from 'vitest';
import { attendanceSettingsSchema } from './attendance-schema.js';
import { DEVICE_SETTINGS_DEFAULTS } from './attendance.js';
import {
  CARD_MAX_ACTIVE,
  cardNoColumn,
  checkCardImport,
  formatCardNo,
  normalizeCardNo,
  personCardsCsvColumns,
  readCardCsvHeader,
  type CardImportLine,
  type CardImportLookup,
} from './person-cards.js';
import { addPersonCardSchema, endPersonCardSchema } from './person-cards-schema.js';

describe('normalizeCardNo (P2-9.3)', () => {
  it('keeps a decimal number as the reader typed it', () => {
    expect(normalizeCardNo('2785713557', 'DECIMAL')).toBe('2785713557');
    expect(normalizeCardNo('100', 'DECIMAL')).toBe('100');
  });

  it('reads Bangla digits', () => {
    expect(normalizeCardNo('২৭৮৫৭১৩৫৫৭', 'DECIMAL')).toBe('2785713557');
    expect(normalizeCardNo('০০২৭৮৫৭১৩৫৫৭', 'DECIMAL')).toBe('2785713557');
  });

  it('drops spaces, hyphens and colons, and trims', () => {
    expect(normalizeCardNo('  2785 713 557\t', 'DECIMAL')).toBe('2785713557');
    expect(normalizeCardNo('2785-713-557', 'DECIMAL')).toBe('2785713557');
    expect(normalizeCardNo('27:85:71:35:57', 'DECIMAL')).toBe('2785713557');
  });

  it('drops leading zeros (some readers pad to 10 digits)', () => {
    expect(normalizeCardNo('0012345678', 'DECIMAL')).toBe('12345678');
    expect(normalizeCardNo('0000000123', 'DECIMAL')).toBe('123');
  });

  it('wants 3 to 20 digits after the zeros are gone', () => {
    expect(normalizeCardNo('12', 'DECIMAL')).toBeNull();
    expect(normalizeCardNo('012', 'DECIMAL')).toBeNull();
    expect(normalizeCardNo('0000', 'DECIMAL')).toBeNull();
    expect(normalizeCardNo('1'.repeat(20), 'DECIMAL')).toBe('1'.repeat(20));
    expect(normalizeCardNo('1'.repeat(21), 'DECIMAL')).toBeNull();
    // Padding does not count against the 20.
    expect(normalizeCardNo(`0000${'9'.repeat(20)}`, 'DECIMAL')).toBe('9'.repeat(20));
  });

  it('refuses the Wiegand-26 print form and anything else', () => {
    expect(normalizeCardNo('078,22016', 'DECIMAL')).toBeNull();
    expect(normalizeCardNo('078,22016', 'HEX')).toBeNull();
    expect(normalizeCardNo('', 'DECIMAL')).toBeNull();
    expect(normalizeCardNo('   ', 'DECIMAL')).toBeNull();
    expect(normalizeCardNo('12A45', 'DECIMAL')).toBeNull();
    expect(normalizeCardNo('1234.5', 'DECIMAL')).toBeNull();
    expect(normalizeCardNo('+12345', 'DECIMAL')).toBeNull();
    expect(normalizeCardNo('１２３４', 'DECIMAL')).toBeNull();
  });

  it('turns hexadecimal into decimal, either case', () => {
    expect(normalizeCardNo('A60C1B15', 'HEX')).toBe(String(0xa60c1b15));
    expect(normalizeCardNo('a60c1b15', 'HEX')).toBe(String(0xa60c1b15));
    expect(normalizeCardNo('00A6:0C:1B:15', 'HEX')).toBe(String(0xa60c1b15));
    expect(normalizeCardNo('১০A', 'HEX')).toBe('266');
    // Digits only are still hex.
    expect(normalizeCardNo('1000', 'HEX')).toBe('4096');
  });

  it('reads hex exactly (BigInt, past 2^53) up to the 20 decimal digits a number may have', () => {
    expect(normalizeCardNo('FFFFFFFFFFFFFFFF', 'HEX')).toBe('18446744073709551615');
    expect(normalizeCardNo('0123456789ABCDEF', 'HEX')).toBe('81985529216486895');
    // 17 hex digits: a number typed in decimal past 2^64 still reads back (the CSV round trip).
    expect(normalizeCardNo('56BC75E2D630FFFFF', 'HEX')).toBe('99999999999999999999');
    expect(normalizeCardNo('56BC75E2D63100000', 'HEX')).toBeNull(); // 10^20: 21 digits
    expect(normalizeCardNo('0000056BC75E2D630FFFFF', 'HEX')).toBe('99999999999999999999');
    expect(normalizeCardNo('F', 'HEX')).toBeNull(); // 15: two digits
    expect(normalizeCardNo('0', 'HEX')).toBeNull();
    expect(normalizeCardNo('G12', 'HEX')).toBeNull();
    expect(normalizeCardNo('0x1A2B', 'HEX')).toBeNull();
  });
});

describe("formatCardNo: a stored number as the institute's readers type it", () => {
  const stored = ['100', '11211469', '2785713557', '18446744073709551615', '99999999999999999999'];

  it('DECIMAL: as stored', () => {
    for (const n of stored) expect(formatCardNo(n, 'DECIMAL')).toBe(n);
  });

  it('HEX: upper case hexadecimal without leading zeros', () => {
    expect(formatCardNo('11211469', 'HEX')).toBe('AB12CD');
    expect(formatCardNo(String(0xa60c1b15), 'HEX')).toBe('A60C1B15');
    expect(formatCardNo('100', 'HEX')).toBe('64');
  });

  it('reads back as the same number in either format (download, then upload)', () => {
    for (const format of ['DECIMAL', 'HEX'] as const) {
      for (const n of stored) expect(normalizeCardNo(formatCardNo(n, format), format)).toBe(n);
    }
  });
});

describe("the CSV's card column, named by the format", () => {
  it('is card_no under DECIMAL and card_no_hex under HEX, in the download too', () => {
    expect(cardNoColumn('DECIMAL')).toBe('card_no');
    expect(cardNoColumn('HEX')).toBe('card_no_hex');
    expect(personCardsCsvColumns('DECIMAL')).toEqual([
      'student_code',
      'staff_phone',
      'card_no',
      'name',
      'class',
      'section',
      'role',
      'since',
    ]);
    expect(personCardsCsvColumns('HEX')[2]).toBe('card_no_hex');
  });

  it('finds the columns in any order and case', () => {
    expect(readCardCsvHeader([' Card_No ', 'name', 'STUDENT_CODE'], 'DECIMAL')).toEqual({
      ok: true,
      studentCode: 2,
      staffPhone: -1,
      cardNo: 0,
    });
    expect(readCardCsvHeader(['staff_phone', 'card_no_hex'], 'HEX')).toEqual({
      ok: true,
      studentCode: -1,
      staffPhone: 0,
      cardNo: 1,
    });
    // Both card columns: the institute's own is read.
    expect(readCardCsvHeader(['student_code', 'card_no', 'card_no_hex'], 'HEX')).toMatchObject({
      ok: true,
      cardNo: 2,
    });
  });

  it('refuses a file of the other format whole: its numbers would read wrong', () => {
    // Downloaded under DECIMAL, uploaded after the switch to HEX: 11211469 would read as hex.
    expect(readCardCsvHeader(['student_code', 'card_no'], 'HEX')).toEqual({
      ok: false,
      code: 'CARD_FORMAT_MISMATCH',
      fileFormat: 'DECIMAL',
      format: 'HEX',
    });
    expect(readCardCsvHeader(['staff_phone', 'Card_No_Hex'], 'DECIMAL')).toEqual({
      ok: false,
      code: 'CARD_FORMAT_MISMATCH',
      fileFormat: 'HEX',
      format: 'DECIMAL',
    });
  });

  it('names what is missing', () => {
    expect(readCardCsvHeader(['student_code', 'number'], 'HEX')).toEqual({
      ok: false,
      code: 'MISSING_COLUMNS',
      column: 'card_no_hex',
      missing: ['staff_phone', 'card_no_hex'],
    });
    expect(readCardCsvHeader(['card_no'], 'DECIMAL')).toEqual({
      ok: false,
      code: 'MISSING_COLUMNS',
      column: 'card_no',
      missing: ['student_code', 'staff_phone'],
    });
  });
});

describe('the request schemas', () => {
  const student = '0193c9a0-0000-7000-8000-000000000001';
  it('a card goes to exactly one person; the note is one plain line', () => {
    expect(addPersonCardSchema.safeParse({ cardNo: '123' }).success).toBe(false);
    expect(
      addPersonCardSchema.safeParse({ studentId: student, staffUserId: student, cardNo: '123' })
        .success,
    ).toBe(false);
    expect(addPersonCardSchema.parse({ studentId: student, cardNo: '123', note: '  ' }).note).toBe(
      null,
    );
    expect(
      addPersonCardSchema.safeParse({ studentId: student, cardNo: '1', note: 'a\nb' }).success,
    ).toBe(false);
    expect(
      addPersonCardSchema.safeParse({ studentId: student, cardNo: '1', note: 'x'.repeat(201) })
        .success,
    ).toBe(false);
  });

  it('ending needs a reason and the version read', () => {
    expect(endPersonCardSchema.safeParse({ reason: 'LOST' }).success).toBe(false);
    expect(
      endPersonCardSchema.safeParse({ reason: 'GONE', updatedAt: '2026-12-21T10:00:00.000Z' })
        .success,
    ).toBe(false);
    expect(
      endPersonCardSchema.safeParse({ reason: 'LOST', updatedAt: '2026-12-21T10:00:00.000Z' })
        .success,
    ).toBe(true);
  });

  it('the settings take the kiosk fields within the CHECKs, and leave them out', () => {
    const base = {
      mode: 'DAILY',
      weeklyOffDays: [5],
      editWindowDays: 0,
      leaveCountsAsAbsent: false,
      absentSmsEnabled: false,
      absentSmsTemplate: null,
      absentSmsDelayMinutes: 10,
      dailySmsCap: null,
      ...DEVICE_SETTINGS_DEFAULTS,
    };
    const without = attendanceSettingsSchema.parse(base);
    expect(without.kioskRepeatMinutes).toBeUndefined();
    expect(without.kioskCardFormat).toBeUndefined();
    const parsed = attendanceSettingsSchema.parse({
      ...base,
      kioskRepeatMinutes: '৬০',
      kioskOutFrom: '১৩:৩০',
      kioskCardFormat: 'HEX',
    });
    expect(parsed).toMatchObject({
      kioskRepeatMinutes: 60,
      kioskOutFrom: '13:30',
      kioskCardFormat: 'HEX',
    });
    for (const bad of [
      { kioskRepeatMinutes: 0 },
      { kioskRepeatMinutes: 61 },
      { kioskOutFrom: '24:00' },
      { kioskCardFormat: 'OCTAL' },
    ]) {
      expect(
        attendanceSettingsSchema.safeParse({ ...base, ...bad }).success,
        JSON.stringify(bad),
      ).toBe(false);
    }
  });
});

describe('checkCardImport', () => {
  const lookup = (over: Partial<CardImportLookup> = {}): CardImportLookup => ({
    students: new Map([
      ['SHS-1', 's1'],
      ['SHS-2', 's2'],
      ['SHS-3', 's3'],
    ]),
    staff: new Map([['+8801711000001', 't1']]),
    active: new Map([
      ['5000', 's2'],
      ['6000', 'x9'],
    ]),
    activeCount: new Map([['s2', 1]]),
    hasDeviceId: new Set(['s1', 's2', 't1']),
    defaults: new Map([['s3', '3']]),
    inRoster: new Set(['s1', 's2', 's3', 't1']),
    ...over,
  });
  let n = 1;
  const line = (studentCode: string, cardNo: string, staffPhone = ''): CardImportLine => ({
    row: ++n,
    studentCode,
    staffPhone,
    cardNo,
  });
  const check = (lines: CardImportLine[], l = lookup()) =>
    checkCardImport(lines, l, 'DECIMAL').map(({ row: _row, ...r }) => r);

  it('names a person by student code (any case, Bangla digits) or staff phone', () => {
    expect(
      check([
        line('shs-১', '0001234'),
        line('', '1235', '01711-000001'),
        line('', '1236', '1711000001'),
      ]),
    ).toEqual([
      { key: 's1', cardNo: '1234', status: 'OK' },
      { key: 't1', cardNo: '1235', status: 'OK' },
      { key: 't1', cardNo: '1236', status: 'OK' },
    ]);
  });

  it('per row: the person first, then the number', () => {
    expect(
      check([
        line('', '1234'),
        line('SHS-1', '1234', '01711000001'),
        line('SHS-9', '1234'),
        line('', '1234', '01999999999'),
        line('SHS-1', ''),
        line('SHS-1', '078,22016'),
      ]),
    ).toEqual([
      { key: null, cardNo: '1234', status: 'ERROR', error: 'NO_PERSON_KEY' },
      { key: null, cardNo: '1234', status: 'ERROR', error: 'BOTH_KEYS' },
      { key: null, cardNo: '1234', status: 'ERROR', error: 'UNKNOWN_STUDENT' },
      { key: null, cardNo: '1234', status: 'ERROR', error: 'UNKNOWN_STAFF' },
      { key: 's1', cardNo: null, status: 'UNCHANGED' },
      { key: 's1', cardNo: null, status: 'ERROR', error: 'CARD_FORMAT' },
    ]);
  });

  it('one number on two rows marks both, also after normalising', () => {
    expect(check([line('SHS-1', '7777'), line('SHS-3', '0007777')])).toEqual([
      { key: 's1', cardNo: '7777', status: 'ERROR', error: 'DUPLICATE_CARD' },
      { key: 's3', cardNo: '7777', status: 'ERROR', error: 'DUPLICATE_CARD' },
    ]);
  });

  it('a card the person holds is unchanged; one someone else holds is taken', () => {
    expect(check([line('SHS-2', '5000'), line('SHS-1', '6000')])).toEqual([
      { key: 's2', cardNo: '5000', status: 'UNCHANGED' },
      { key: 's1', cardNo: '6000', status: 'ERROR', error: 'CARD_TAKEN', holder: 'x9' },
    ]);
  });

  it('a card the person holds stays unchanged on every row that repeats it (no DUPLICATE_CARD)', () => {
    expect(check([line('SHS-2', '5000'), line('SHS-2', '0005000'), line('SHS-1', '5000')])).toEqual(
      [
        { key: 's2', cardNo: '5000', status: 'UNCHANGED' },
        { key: 's2', cardNo: '5000', status: 'UNCHANGED' },
        { key: 's1', cardNo: '5000', status: 'ERROR', error: 'CARD_TAKEN', holder: 's2' },
      ],
    );
  });

  it('someone without a device ID gets the default, or the row waits for one', () => {
    expect(check([line('SHS-3', '8000')])).toEqual([
      { key: 's3', cardNo: '8000', status: 'OK', newDeviceId: '3' },
    ]);
    expect(check([line('SHS-3', '8000')], lookup({ defaults: new Map() }))).toEqual([
      { key: 's3', cardNo: '8000', status: 'ERROR', error: 'DEVICE_ID_NEEDED' },
    ]);
  });

  it("someone without a device ID outside this year's roster cannot get one here (NOT_IN_ROSTER)", () => {
    const outside = lookup({ inRoster: new Set(['s1', 's2', 't1']), defaults: new Map() });
    expect(check([line('SHS-3', '8000'), line('SHS-1', '8001')], outside)).toEqual([
      { key: 's3', cardNo: '8000', status: 'ERROR', error: 'NOT_IN_ROSTER' },
      { key: 's1', cardNo: '8001', status: 'OK' },
    ]);
    // With a device ID, someone outside the roster may hold a card.
    expect(
      check([line('SHS-1', '8001')], lookup({ inRoster: new Set(['s2', 's3', 't1']) })),
    ).toEqual([{ key: 's1', cardNo: '8001', status: 'OK' }]);
  });

  it(`rows past a person's ${CARD_MAX_ACTIVE} active cards are refused, in file order`, () => {
    // s2 holds one: two more fit.
    expect(
      check([
        line('SHS-2', '901'),
        line('SHS-2', '902'),
        line('SHS-2', '903'),
        line('SHS-1', '904'),
      ]),
    ).toEqual([
      { key: 's2', cardNo: '901', status: 'OK' },
      { key: 's2', cardNo: '902', status: 'OK' },
      { key: 's2', cardNo: '903', status: 'ERROR', error: 'CARD_LIMIT' },
      { key: 's1', cardNo: '904', status: 'OK' },
    ]);
  });

  it('a HEX institute reads the file as hex', () => {
    expect(
      checkCardImport([line('SHS-1', 'A60C1B15')], lookup(), 'HEX').map((r) => r.cardNo),
    ).toEqual([String(0xa60c1b15)]);
    expect(checkCardImport([line('SHS-1', 'A60C1B15')], lookup(), 'DECIMAL')[0]!.error).toBe(
      'CARD_FORMAT',
    );
  });
});
