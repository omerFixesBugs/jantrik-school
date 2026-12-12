import { describe, expect, it } from 'vitest';
import { checkVoucher, fundNets, moneyChanges, type AccountRule } from './accounts.js';
import {
  DEFAULT_METHOD_ACCOUNT,
  POSTING_METHODS,
  POSTING_SOURCES,
  defaultDonationIncome,
  gatewayChargePaisa,
  isVoidSource,
  originalSource,
  parsePostingKey,
  postingKey,
  postingMethodOf,
  receiptLines,
  reversedLines,
} from './accounts-posting.js';
import { postingMapSchema } from './accounts-posting-schema.js';

const ID = '0193a3a0-0000-7000-8000-000000000001';

const rule = (id: string, kind: AccountRule['kind'], book: AccountRule['book'] = null) => ({
  id,
  kind,
  book,
  systemKey: null,
  isActive: true,
});

const accounts = new Map<string, AccountRule>([
  ['cash', rule('cash', 'ASSET', 'CASH')],
  ['fees', rule('fees', 'INCOME')],
  ['fines', rule('fines', 'INCOME')],
  ['help', rule('help', 'EXPENSE')],
]);

describe('posting keys', () => {
  it('a key names its source and id; a void names the original', () => {
    for (const source of POSTING_SOURCES) {
      const key = postingKey(source, ID);
      expect(parsePostingKey(key)).toEqual({ source, id: ID });
      // The database's own check (vouchers_source_key, accounts_postings_source_key).
      expect(key).toMatch(/^[a-z][a-z-]{1,39}:[0-9a-f-]{36}$/);
    }
    expect(isVoidSource('donation-void')).toBe(true);
    expect(originalSource('donation-transfer-void')).toBe('donation-transfer');
    expect(originalSource('fee-payment')).toBe('fee-payment');
    expect(parsePostingKey(`payroll:${ID}`)).toBeNull();
    expect(parsePostingKey('fee-payment:nope')).toBeNull();
  });

  it('every method has a default cash or bank account; donation income by the fund’s kind', () => {
    for (const m of POSTING_METHODS) expect(DEFAULT_METHOD_ACCOUNT[m]).toBeTruthy();
    expect(DEFAULT_METHOD_ACCOUNT.CASH).toBe('CASH');
    expect(DEFAULT_METHOD_ACCOUNT.BKASH).toBe('MOBILE');
    expect(DEFAULT_METHOD_ACCOUNT.BANK).toBe('BANK');
    expect(defaultDonationIncome('ZAKAT')).toBe('DONATION_ZAKAT');
    expect(defaultDonationIncome('LILLAH')).toBe('DONATION_LILLAH');
    expect(defaultDonationIncome('CONSTRUCTION')).toBe('DONATION_GENERAL');
  });

  it('an online (gateway) payment is mapped by its channel: the bank by default, whatever the instrument', () => {
    expect(DEFAULT_METHOD_ACCOUNT.GATEWAY).toBe('BANK');
    expect(postingMethodOf('BKASH', 'GATEWAY')).toBe('GATEWAY');
    expect(postingMethodOf('ROCKET', 'GATEWAY')).toBe('GATEWAY');
    expect(postingMethodOf('BKASH', 'MOBILE_MANUAL')).toBe('BKASH');
    expect(postingMethodOf('CASH', 'COUNTER')).toBe('CASH');
    expect(postingMethodOf('BANK')).toBe('BANK');
    expect(originalSource('fee-payment-charge-void')).toBe('fee-payment-charge');
  });

  it("the gateway's charge: the validated amount less the store amount, when both are known and it fits", () => {
    expect(
      gatewayChargePaisa({ amountPaisa: 120000, validatedPaisa: 120000, storePaisa: 117600 }),
    ).toBe(2400);
    expect(
      gatewayChargePaisa({ amountPaisa: 120000, validatedPaisa: 120000, storePaisa: 120000 }),
    ).toBe(0);
    expect(
      gatewayChargePaisa({ amountPaisa: 120000, validatedPaisa: null, storePaisa: 117600 }),
    ).toBe(0);
    expect(
      gatewayChargePaisa({ amountPaisa: 120000, validatedPaisa: 120000, storePaisa: null }),
    ).toBe(0);
    // A store amount above the validated one is no charge; a charge never reaches the payment.
    expect(
      gatewayChargePaisa({ amountPaisa: 120000, validatedPaisa: 120000, storePaisa: 130000 }),
    ).toBe(0);
    expect(
      gatewayChargePaisa({ amountPaisa: 1000, validatedPaisa: 120000, storePaisa: 100000 }),
    ).toBe(0);
  });
});

describe('receipt lines and their reversal', () => {
  it('a fee payment over two funds: balanced in each, a valid receipt, the money where it came', () => {
    const lines = receiptLines('cash', [
      { accountId: 'fees', fundId: 'G', amountPaisa: 50_000 },
      { accountId: 'fees', fundId: 'G', amountPaisa: 20_000 },
      { accountId: 'fines', fundId: 'G', amountPaisa: 1_000 },
      { accountId: 'fees', fundId: 'B', amountPaisa: 30_000 },
      { accountId: 'fines', fundId: 'B', amountPaisa: 0 },
    ]);
    expect(lines).toEqual([
      { accountId: 'cash', fundId: 'G', side: 'DEBIT', amountPaisa: 71_000 },
      { accountId: 'fees', fundId: 'G', side: 'CREDIT', amountPaisa: 70_000 },
      { accountId: 'fines', fundId: 'G', side: 'CREDIT', amountPaisa: 1_000 },
      { accountId: 'cash', fundId: 'B', side: 'DEBIT', amountPaisa: 30_000 },
      { accountId: 'fees', fundId: 'B', side: 'CREDIT', amountPaisa: 30_000 },
    ]);
    expect(checkVoucher({ type: 'RECEIPT', purpose: 'ORDINARY', lines, accounts })).toEqual({
      ok: true,
    });
    expect([...fundNets(lines).values()].every((n) => n === 0)).toBe(true);
    expect(Object.fromEntries(moneyChanges(lines, accounts))).toEqual({ G: 71_000, B: 30_000 });
  });

  it('a reversal swaps every side: a receipt’s is a payment, and the money changes cancel', () => {
    const lines = receiptLines('cash', [{ accountId: 'fees', fundId: 'G', amountPaisa: 5_000 }]);
    const back = reversedLines(lines);
    expect(checkVoucher({ type: 'PAYMENT', purpose: 'ORDINARY', lines: back, accounts })).toEqual({
      ok: true,
    });
    expect(moneyChanges(back, accounts).get('G')).toBe(-5_000);
    const payout = [
      { accountId: 'help', fundId: 'Z', side: 'DEBIT' as const, amountPaisa: 900 },
      { accountId: 'cash', fundId: 'Z', side: 'CREDIT' as const, amountPaisa: 900 },
    ];
    expect(
      checkVoucher({
        type: 'RECEIPT',
        purpose: 'ORDINARY',
        lines: reversedLines(payout),
        accounts,
      }),
    ).toEqual({ ok: true });
  });
});

describe('postingMapSchema', () => {
  it('one map of each kind; ids lowercased; a method from the list', () => {
    const upper = ID.toUpperCase();
    expect(postingMapSchema.parse({ kind: 'METHOD', method: 'BKASH', accountId: upper })).toEqual({
      kind: 'METHOD',
      method: 'BKASH',
      accountId: ID,
    });
    expect(
      postingMapSchema.safeParse({ kind: 'METHOD', method: 'GOLD', accountId: ID }).success,
    ).toBe(false);
    expect(
      postingMapSchema.safeParse({ kind: 'FEE_HEAD', feeHeadId: ID, accountId: ID }).success,
    ).toBe(false);
    expect(
      postingMapSchema.safeParse({
        kind: 'DONATION_FUND',
        donationFundId: ID,
        accountId: ID,
        payoutAccountId: ID,
      }).success,
    ).toBe(true);
    expect(postingMapSchema.safeParse({ kind: 'PAYROLL', accountId: ID }).success).toBe(false);
  });
});
