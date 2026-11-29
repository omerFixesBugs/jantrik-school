import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DONATION_FUNDS,
  DONATION_FUND_KINDS,
  canTransferFrom,
  donationReceiptNumber,
  fundBalance,
  hasLetterOrDigit,
  hasUnsafeText,
  mustBeRestricted,
  normalizeDonationReference,
  normalizeReceiptPrefix,
  pageSpan,
  statementBounds,
  statementRangeOk,
  type FundEntry,
} from './donations.js';
import {
  createDisbursementSchema,
  createDonationFundSchema,
  donationReceiptsQuerySchema,
  donorSchema,
  fundStatementQuerySchema,
} from './donations-api.js';

describe('donation funds', () => {
  it('zakat and lillah must be restricted; the other kinds may be either', () => {
    expect(DONATION_FUND_KINDS.filter(mustBeRestricted)).toEqual(['ZAKAT', 'LILLAH']);
  });

  it('the usual funds: zakat (Z) and lillah (L) restricted, general (G) not, prefixes unique', () => {
    expect(
      DEFAULT_DONATION_FUNDS.map((f) => [f.kind, f.receiptPrefix, f.restricted, f.nameBn]),
    ).toEqual([
      ['ZAKAT', 'Z', true, 'যাকাত তহবিল'],
      ['LILLAH', 'L', true, 'লিল্লাহ তহবিল'],
      ['GENERAL', 'G', false, 'সাধারণ দান'],
    ]);
    for (const f of DEFAULT_DONATION_FUNDS) {
      expect(normalizeReceiptPrefix(f.receiptPrefix)).toBe(f.receiptPrefix);
      if (mustBeRestricted(f.kind)) expect(f.restricted).toBe(true);
    }
  });

  it('money may be moved out of an active unrestricted fund only', () => {
    expect(canTransferFrom({ restricted: false, isActive: true })).toBe(true);
    expect(canTransferFrom({ restricted: true, isActive: true })).toBe(false);
    expect(canTransferFrom({ restricted: false, isActive: false })).toBe(false);
  });
});

describe('receipt numbers and references', () => {
  it('a receipt number is the fund prefix, the year and six digits (ASCII)', () => {
    expect(donationReceiptNumber('Z', 2026, 12)).toBe('Z-2026-000012');
    expect(donationReceiptNumber('GEN', 2027, 1234567)).toBe('GEN-2027-1234567');
  });

  it('a prefix is 1–4 capital letters, typed in any case', () => {
    expect(normalizeReceiptPrefix(' zk ')).toBe('ZK');
    expect(normalizeReceiptPrefix('')).toBeNull();
    expect(normalizeReceiptPrefix('ABCDE')).toBeNull();
    expect(normalizeReceiptPrefix('Z1')).toBeNull();
    expect(normalizeReceiptPrefix('যা')).toBeNull();
  });

  it('a reference is upper-case ASCII without spaces; Bangla digits accepted', () => {
    expect(normalizeDonationReference(' 9bk ৩৪৫ xyz ')).toBe('9BK345XYZ');
    expect(normalizeDonationReference('chq-00123')).toBe('CHQ-00123');
    expect(normalizeDonationReference('ab/12')).toBe('AB-12');
    expect(normalizeDonationReference('ab')).toBeNull();
    expect(normalizeDonationReference('x'.repeat(31))).toBeNull();
    expect(normalizeDonationReference('ab_12')).toBeNull();
  });

  it('names refuse control, bidi and separator characters but keep Bangla joiners', () => {
    expect(hasUnsafeText('যাকাত তহবিল')).toBe(false);
    expect(hasUnsafeText('র\u200D্যাব')).toBe(false); // ZWJ inside a Bangla conjunct
    expect(hasUnsafeText('a\u202Eb')).toBe(true);
    expect(hasUnsafeText('a\nb')).toBe(true);
    expect(hasUnsafeText('a\u2028b')).toBe(true);
    expect(hasUnsafeText('\uFEFFa')).toBe(true);
  });
});

describe('fund balances', () => {
  const zakat = 'z';
  const general = 'g';
  const entries: FundEntry[] = [
    { type: 'DONATION', fundId: zakat, amountPaisa: 100_000, status: 'ACTIVE' },
    { type: 'DONATION', fundId: zakat, amountPaisa: 50_000, status: 'VOID' },
    { type: 'DONATION', fundId: general, amountPaisa: 80_000, status: 'ACTIVE' },
    { type: 'DISBURSEMENT', fundId: zakat, amountPaisa: 30_000, status: 'ACTIVE' },
    { type: 'DISBURSEMENT', fundId: zakat, amountPaisa: 999_000, status: 'VOID' },
    {
      type: 'TRANSFER',
      fromFundId: general,
      toFundId: zakat,
      amountPaisa: 20_000,
      status: 'ACTIVE',
    },
    {
      type: 'TRANSFER',
      fromFundId: general,
      toFundId: zakat,
      amountPaisa: 5_000,
      status: 'VOID',
    },
  ];

  it('donations − disbursements + transfers in − transfers out, voids excluded', () => {
    expect(fundBalance(zakat, entries)).toBe(100_000 - 30_000 + 20_000);
    expect(fundBalance(general, entries)).toBe(80_000 - 20_000);
    expect(fundBalance('other', entries)).toBe(0);
  });

  it('a fund with no entries is at zero', () => {
    expect(fundBalance(zakat, [])).toBe(0);
  });
});

// Review round 1 of #54 (nit 6): no invisible beneficiary, donor or fund name.
describe('names are visible', () => {
  it('format characters are refused (zero-width space, word joiner, soft hyphen, …) but not Bangla joiners', () => {
    for (const hidden of ['\u200B', '\u2060', '\u00AD', '\u2061', '\u180E', '\u0600', '\uFFF9']) {
      expect(hasUnsafeText(`a${hidden}b`), JSON.stringify(hidden)).toBe(true);
    }
    expect(hasUnsafeText('র\u200D্যাব')).toBe(false);
    expect(hasUnsafeText('কর্\u200Cমী')).toBe(false);
  });

  it('a name needs a letter or a digit', () => {
    expect(hasLetterOrDigit('আব্দুল্লাহ')).toBe(true);
    expect(hasLetterOrDigit('১২')).toBe(true);
    expect(hasLetterOrDigit('- . ,')).toBe(false);
    expect(hasLetterOrDigit('')).toBe(false);
  });

  it('the schemas refuse an invisible or letterless beneficiary, donor or fund name', () => {
    const base = {
      fundId: '0194d2a0-0000-7000-8000-000000000001',
      amountPaisa: 100,
      purpose: 'বই',
      clientRequestId: '0194d2a0-0000-7000-8000-000000000002',
    };
    expect(createDisbursementSchema.safeParse({ ...base, beneficiaryName: '\u200B' }).success).toBe(
      false,
    );
    expect(createDisbursementSchema.safeParse({ ...base, beneficiaryName: '--' }).success).toBe(
      false,
    );
    expect(createDisbursementSchema.safeParse({ ...base, purpose: '\u2060' }).success).toBe(false);
    expect(createDisbursementSchema.safeParse({ ...base, beneficiaryName: 'রহিমা' }).success).toBe(
      true,
    );
    expect(donorSchema.safeParse({ name: '\u00AD' }).success).toBe(false);
    expect(donorSchema.safeParse({ name: '...' }).success).toBe(false);
    const fund = { kind: 'OTHER', receiptPrefix: 'O', restricted: false };
    expect(createDonationFundSchema.safeParse({ ...fund, nameBn: '\u200Bতহবিল' }).success).toBe(
      false,
    );
    expect(createDonationFundSchema.safeParse({ ...fund, nameBn: '—' }).success).toBe(false);
    expect(
      createDonationFundSchema.safeParse({ ...fund, nameBn: 'তহবিল', nameEn: '\u2060' }).success,
    ).toBe(false);
  });
});

// Review round 1 of #54 (nit 10): bounded reads.
describe('limits', () => {
  it('a statement covers at most 366 days', () => {
    expect(
      fundStatementQuerySchema.safeParse({ from: '2026-01-01', to: '2026-12-31' }).success,
    ).toBe(true);
    expect(
      fundStatementQuerySchema.safeParse({ from: '2024-01-01', to: '2024-12-31' }).success,
    ).toBe(true);
    expect(
      fundStatementQuerySchema.safeParse({ from: '2025-01-01', to: '2026-01-02' }).success,
    ).toBe(false);
    expect(
      fundStatementQuerySchema.safeParse({ from: '2026-02-01', to: '2026-01-01' }).success,
    ).toBe(false);
  });

  it('a day of receipts comes in pages of at most 100', () => {
    expect(donationReceiptsQuerySchema.parse({})).toMatchObject({ page: 1, pageSize: 50 });
    expect(donationReceiptsQuerySchema.parse({ page: '3', pageSize: '20' })).toMatchObject({
      page: 3,
      pageSize: 20,
    });
    expect(donationReceiptsQuerySchema.safeParse({ pageSize: '101' }).success).toBe(false);
    expect(donationReceiptsQuerySchema.safeParse({ page: '0' }).success).toBe(false);
  });
});

// Review round 2 of #54 (should-fix 2): the statement screen's date fields never allow a period
// the API refuses (at most 366 days, never after today).
describe('statement bounds', () => {
  it('from is at most 365 days before to; to is at most today and 365 days after from', () => {
    expect(statementBounds({ from: '2026-01-01', to: '2026-10-21', today: '2026-10-21' })).toEqual({
      fromMin: '2025-10-21',
      fromMax: '2026-10-21',
      toMin: '2026-01-01',
      toMax: '2026-10-21',
    });
    expect(statementBounds({ from: '2025-01-01', to: '2025-06-01', today: '2026-10-21' })).toEqual({
      fromMin: '2024-06-01',
      fromMax: '2025-06-01',
      toMin: '2025-01-01',
      toMax: '2026-01-01',
    });
  });

  it('a range is fine within 366 days and in order; the API schema agrees', () => {
    for (const [from, to, ok] of [
      ['2025-01-01', '2026-01-01', true],
      ['2025-01-01', '2026-01-02', false],
      ['2026-02-01', '2026-01-01', false],
      ['2026-01-01', '2026-01-01', true],
    ] as const) {
      expect(statementRangeOk(from, to)).toBe(ok);
      expect(fundStatementQuerySchema.safeParse({ from, to }).success).toBe(ok);
    }
  });
});

// Review round 2 of #54 (nit 3): letters that show nothing, tag characters, and a name that is
// only a fraction.
describe('names are visible (round 2)', () => {
  const cp = (...points: number[]) => String.fromCodePoint(...points);
  it('Hangul fillers, the blank Braille pattern and tag characters are refused', () => {
    for (const point of [0x115f, 0x1160, 0x3164, 0xffa0, 0x2800, 0xe0001, 0xe0041, 0xe007f]) {
      expect(hasUnsafeText(`a${cp(point)}b`), point.toString(16)).toBe(true);
    }
    expect(hasUnsafeText('한국어 이름')).toBe(false);
  });

  it('a name needs a letter or a decimal digit: a fraction alone is not a name', () => {
    expect(hasLetterOrDigit('½')).toBe(false);
    expect(hasLetterOrDigit('²')).toBe(false);
    expect(hasLetterOrDigit('১২')).toBe(true);
    expect(hasLetterOrDigit('12')).toBe(true);
    expect(donorSchema.safeParse({ name: '½' }).success).toBe(false);
    expect(donorSchema.safeParse({ name: cp(0x3164) }).success).toBe(false);
  });
});

// Review round 2 of #54 (nit 7): the day's donations page by page, with how many there are.
describe('pages of the day', () => {
  it('names the first and last row shown and whether there is a page before or after', () => {
    expect(pageSpan({ page: 1, pageSize: 50, total: 120 })).toEqual({
      first: 1,
      last: 50,
      hasPrevious: false,
      hasNext: true,
    });
    expect(pageSpan({ page: 3, pageSize: 50, total: 120 })).toEqual({
      first: 101,
      last: 120,
      hasPrevious: true,
      hasNext: false,
    });
    expect(pageSpan({ page: 1, pageSize: 50, total: 0 })).toEqual({
      first: 0,
      last: 0,
      hasPrevious: false,
      hasNext: false,
    });
  });
});
