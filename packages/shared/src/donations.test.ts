import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DONATION_FUNDS,
  DONATION_FUND_KINDS,
  canTransferFrom,
  donationReceiptNumber,
  fundBalance,
  hasUnsafeText,
  mustBeRestricted,
  normalizeDonationReference,
  normalizeReceiptPrefix,
  type FundEntry,
} from './donations.js';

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
