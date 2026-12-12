import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import {
  accountsInstitute,
  addFund,
  cr,
  dr,
  moneyOf,
  nextNumber,
  payment,
  receipt,
  START,
  uuid,
  voidVoucher,
  voucher,
  type AccountsInstitute,
} from './accounts-support.js';
import { appClient } from './helpers.js';

/** One line written after the voucher, as jantrik_app could. */
async function line(
  tx: TenantTx,
  s: AccountsInstitute,
  voucherId: string,
  no: number,
  account: string,
  fund: string,
  side: 'DEBIT' | 'CREDIT',
  amount: number,
) {
  await tx.$executeRaw`
    INSERT INTO voucher_lines (id, tenant_id, voucher_id, line_no, account_id, fund_id, side,
                               amount_paisa, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${voucherId}::uuid, ${no}, ${account}::uuid,
            ${fund}::uuid, ${side}::voucher_side, ${amount}, now())`;
}

/**
 * The books' rules the database keeps on every day and for every write (build program item 3,
 * review rounds 1 and 2, docs/accounts.md): a line added after the check is checked too, no fund
 * and no cash or bank account below zero on any day (unless a bank account allows an overdraft), closed funds and accounts hold nothing, the opening
 * journal's day, numbers without gaps, the opening journal's and a fund transfer's shapes, and a
 * reversal that mirrors its voucher once.
 */
describe('accounts: the rules on every day and every write', () => {
  let app: PrismaClient;

  beforeAll(() => {
    app = appClient();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  const run = <T>(s: AccountsInstitute, fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(app, s.tenantId, fn);

  it('a line added after the check ran is checked too (SET CONSTRAINTS ALL IMMEDIATE)', async () => {
    const s = await accountsInstitute(app);
    const { CASH, FEE_INCOME, FOOD } = s.acc as Record<string, string>;
    // The review's steps: a balanced receipt, the check forced now, then a third line.
    await expect(
      run(s, async (tx) => {
        const id = await voucher(tx, s, 'RECEIPT', [
          dr(CASH!, s.general, 100),
          cr(FEE_INCOME!, s.general, 100),
        ]);
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        await line(tx, s, id, 3, CASH!, s.general, 'CREDIT', 1_000_000_000);
      }),
    ).rejects.toThrow(/VOUCHER_UNBALANCED/);
    // Two balanced lines that break the receipt's rule, after the check (one statement).
    await expect(
      run(s, async (tx) => {
        const id = await voucher(tx, s, 'RECEIPT', [
          dr(CASH!, s.general, 100),
          cr(FEE_INCOME!, s.general, 100),
        ]);
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        await tx.$executeRaw`
          INSERT INTO voucher_lines (id, tenant_id, voucher_id, line_no, account_id, fund_id, side,
                                     amount_paisa, updated_at)
          VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${id}::uuid, 3, ${FOOD}::uuid,
                  ${s.general}::uuid, 'DEBIT', 50, now()),
                 (gen_random_uuid(), ${s.tenantId}::uuid, ${id}::uuid, 4, ${CASH}::uuid,
                  ${s.general}::uuid, 'CREDIT', 50, now())`;
      }),
    ).rejects.toThrow(/VOUCHER_TYPE_RULE/);
    expect(await run(s, (tx) => tx.voucher.count())).toBe(0);
  });

  it('no fund below zero on any day: a back-dated payment, and the void of an older receipt', async () => {
    const s = await accountsInstitute(app);
    // Money arrives on 5 March; a payment dated 2 March would leave 2–4 March at −10 000.
    await run(s, (tx) => receipt(tx, s, s.general, 10_000, '2026-03-05'));
    await expect(run(s, (tx) => payment(tx, s, s.general, 10_000, '2026-03-02'))).rejects.toThrow(
      /ACCOUNT_FUND_BALANCE_LOW: fund "সাধারণ তহবিল" .* would be at -10000 paisa on 2026-03-02/,
    );
    // The same payment on the 5th is fine (a day's vouchers count together).
    await run(s, (tx) => payment(tx, s, s.general, 10_000, '2026-03-05'));

    const t = await accountsInstitute(app);
    const first = await run(t, (tx) => receipt(tx, t, t.general, 10_000, '2026-03-01'));
    await run(t, (tx) => payment(tx, t, t.general, 10_000, '2026-03-02'));
    await run(t, (tx) => receipt(tx, t, t.general, 10_000, '2026-03-05'));
    // Today's money would be 10 000, but 2–4 March would be at −10 000.
    await expect(run(t, (tx) => voidVoucher(tx, t, first))).rejects.toThrow(
      /ACCOUNT_FUND_BALANCE_LOW: .* would be at -10000 paisa on 2026-03-02/,
    );
    expect(await run(t, (tx) => moneyOf(tx, t.general))).toBe(10_000);
  });

  it('no cash or bank account below zero on any day, unless a bank account allows an overdraft', async () => {
    const s = await accountsInstitute(app);
    const { CASH, BANK, MOBILE, FEE_INCOME, FOOD } = s.acc as Record<string, string>;
    // Review round 2 of #78: every book (cash, bank, mobile money) is checked by default.
    const flag = (account: string, on: boolean) =>
      run(
        s,
        (tx) =>
          tx.$executeRaw`UPDATE accounts SET allow_overdraft = ${on} WHERE id = ${account}::uuid`,
      );
    // The General fund holds 1 000 in the bank and nothing in cash.
    await run(s, (tx) =>
      voucher(tx, s, 'RECEIPT', [
        dr(BANK!, s.general, 100_000),
        cr(FEE_INCOME!, s.general, 100_000),
      ]),
    );
    await expect(run(s, (tx) => payment(tx, s, s.general, 50_000))).rejects.toThrow(
      /ACCOUNT_BOOK_BELOW_ZERO: .* would be at -50000 paisa on 2026-03-01/,
    );
    // Cash of another fund does not cover it either: cash in hand counts all funds, but a fund's
    // own money must stay at zero or more too; with 300 cash in another fund, 300 may be paid.
    const other = await run(s, (tx) => addFund(tx, s, 'অন্য তহবিল'));
    await run(s, (tx) => receipt(tx, s, other, 30_000, '2026-03-05'));
    await expect(
      run(s, (tx) =>
        voucher(tx, s, 'PAYMENT', [dr(FOOD!, s.general, 30_000), cr(CASH!, s.general, 30_000)], {
          date: '2026-03-04',
        }),
      ),
    ).rejects.toThrow(/ACCOUNT_BOOK_BELOW_ZERO: .* on 2026-03-04/);
    await run(s, (tx) =>
      voucher(tx, s, 'PAYMENT', [dr(FOOD!, s.general, 30_000), cr(CASH!, s.general, 30_000)], {
        date: '2026-03-05',
      }),
    );

    // A bank account: not below zero by default, though the fund's money would stay at zero or more.
    const t = await accountsInstitute(app);
    await run(t, (tx) => receipt(tx, t, t.general, 100_000));
    const fromBank = () =>
      run(t, (tx) =>
        voucher(tx, t, 'PAYMENT', [
          dr(t.acc.FOOD!, t.general, 50_000),
          cr(t.acc.BANK!, t.general, 50_000),
        ]),
      );
    await expect(fromBank()).rejects.toThrow(/ACCOUNT_BOOK_BELOW_ZERO: .* would be at -50000/);
    // Mobile money (a bank book) the same.
    await expect(
      run(t, (tx) =>
        voucher(tx, t, 'PAYMENT', [
          dr(t.acc.FOOD!, t.general, 2_000),
          cr(t.acc.MOBILE!, t.general, 2_000),
        ]),
      ),
    ).rejects.toThrow(/ACCOUNT_BOOK_BELOW_ZERO/);
    // A bank account that allows an overdraft may go below zero.
    const tFlag = (account: string, on: boolean) =>
      run(
        t,
        (tx) =>
          tx.$executeRaw`UPDATE accounts SET allow_overdraft = ${on} WHERE id = ${account}::uuid`,
      );
    await tFlag(t.acc.BANK!, true);
    await fromBank();
    expect(await run(t, (tx) => moneyOf(tx, t.general))).toBe(50_000);
    // Not turned off while it is below zero; only a bank account allows one: never cash in hand
    // nor the mobile money account (a bKash number at 0 cannot pay), and never an account with no
    // book (review of round 2: the check let a NULL book through, and the flag then stuck on a
    // credit-balance account).
    await expect(tFlag(t.acc.BANK!, false)).rejects.toThrow(/ACCOUNT_OVERDRAWN/);
    for (const account of [CASH!, MOBILE!, FEE_INCOME!, s.acc.PAYABLES!]) {
      await expect(flag(account, true), account).rejects.toThrow(/accounts_overdraft_bank/);
    }
    await expect(tFlag(t.acc.STAFF_ADVANCES!, true)).rejects.toThrow(/accounts_overdraft_bank/);
  });

  it('a closed fund or account holds nothing: closing needs 0, a void that touches one is refused', async () => {
    const s = await accountsInstitute(app);
    const { CASH, RENT, MOBILE, FEE_INCOME } = s.acc as Record<string, string>;
    const fund = await run(s, (tx) => addFund(tx, s, 'মেরামত তহবিল'));
    await run(s, (tx) => receipt(tx, s, fund, 1_000));
    await expect(
      run(
        s,
        (tx) => tx.$executeRaw`UPDATE account_funds SET is_active = false WHERE id = ${fund}::uuid`,
      ),
    ).rejects.toThrow(/ACCOUNT_FUND_NOT_EMPTY/);
    const spent = await run(s, (tx) => payment(tx, s, fund, 1_000));
    await run(
      s,
      (tx) => tx.$executeRaw`UPDATE account_funds SET is_active = false WHERE id = ${fund}::uuid`,
    );
    // The payment's void would give the closed fund its money back.
    await expect(run(s, (tx) => voidVoucher(tx, s, spent))).rejects.toThrow(/VOUCHER_VOID_CLOSED/);

    // A closed account: the rent paid cannot be voided while the rent account is closed.
    await run(s, (tx) => receipt(tx, s, s.general, 5_000));
    const rent = await run(s, (tx) =>
      voucher(tx, s, 'PAYMENT', [dr(RENT!, s.general, 2_000), cr(CASH!, s.general, 2_000)]),
    );
    await run(
      s,
      (tx) => tx.$executeRaw`UPDATE accounts SET is_active = false WHERE id = ${RENT}::uuid`,
    );
    await expect(run(s, (tx) => voidVoucher(tx, s, rent))).rejects.toThrow(/VOUCHER_VOID_CLOSED/);

    // A cash or bank account closes only at a balance of 0.
    await run(s, (tx) =>
      voucher(tx, s, 'RECEIPT', [dr(MOBILE!, s.general, 700), cr(FEE_INCOME!, s.general, 700)]),
    );
    await expect(
      run(
        s,
        (tx) => tx.$executeRaw`UPDATE accounts SET is_active = false WHERE id = ${MOBILE}::uuid`,
      ),
    ).rejects.toThrow(/ACCOUNT_NOT_EMPTY/);
    // Review round 2 of #78: so does any balance-sheet account (asset, liability, equity), as a
    // payable holding 5 000; income and expense close with a balance (the rent above).
    const { PAYABLES } = s.acc as Record<string, string>;
    await run(s, (tx) =>
      voucher(tx, s, 'RECEIPT', [dr(CASH!, s.general, 5_000), cr(PAYABLES!, s.general, 5_000)]),
    );
    await expect(
      run(
        s,
        (tx) => tx.$executeRaw`UPDATE accounts SET is_active = false WHERE id = ${PAYABLES}::uuid`,
      ),
    ).rejects.toThrow(/ACCOUNT_NOT_EMPTY/);
  });

  it('a fund being closed waits for a voucher writing into it, then sees its money', async () => {
    const s = await accountsInstitute(app);
    const fund = await run(s, (tx) => addFund(tx, s, 'চলতি তহবিল'));
    const results = await Promise.allSettled([
      run(s, async (tx) => {
        await receipt(tx, s, fund, 1_000);
        await tx.$queryRaw`SELECT 1 AS one FROM pg_sleep(0.8)`;
      }),
      new Promise((r) => setTimeout(r, 300)).then(() =>
        run(
          s,
          (tx) =>
            tx.$executeRaw`UPDATE account_funds SET is_active = false WHERE id = ${fund}::uuid`,
        ),
      ),
    ]);
    expect(results[0].status).toBe('fulfilled');
    expect(results[1].status).toBe('rejected');
    expect(String((results[1] as PromiseRejectedResult).reason)).toMatch(/ACCOUNT_FUND_NOT_EMPTY/);
    const row = await run(s, (tx) => tx.accountFund.findUniqueOrThrow({ where: { id: fund } }));
    expect(row.isActive).toBe(true);
  });

  it('a void in flight and a fund being closed: whichever comes second sees the first', async () => {
    const s = await accountsInstitute(app);
    const close = (fund: string) =>
      run(
        s,
        (tx) => tx.$executeRaw`UPDATE account_funds SET is_active = false WHERE id = ${fund}::uuid`,
      );
    const later = <T>(fn: () => Promise<T>) => new Promise((r) => setTimeout(r, 300)).then(fn);
    // A fund at 0 (1 000 in, 1 000 out); the payment's void is in flight, then the close: it
    // waits for the void and sees the 1 000 back.
    const fund = await run(s, (tx) => addFund(tx, s, 'মেরামত'));
    await run(s, (tx) => receipt(tx, s, fund, 1_000));
    const spent = await run(s, (tx) => payment(tx, s, fund, 1_000));
    const first = await Promise.allSettled([
      run(s, async (tx) => {
        await voidVoucher(tx, s, spent);
        await tx.$queryRaw`SELECT 1 AS one FROM pg_sleep(0.8)`;
      }),
      later(() => close(fund)),
    ]);
    expect(first[0].status).toBe('fulfilled');
    expect(String((first[1] as PromiseRejectedResult).reason)).toMatch(/ACCOUNT_FUND_NOT_EMPTY/);
    // The close in flight, then a void that would bring money back: it waits and is refused.
    const other = await run(s, (tx) => addFund(tx, s, 'বই'));
    await run(s, (tx) => receipt(tx, s, other, 1_000));
    const bought = await run(s, (tx) => payment(tx, s, other, 1_000));
    const second = await Promise.allSettled([
      run(s, async (tx) => {
        await tx.$executeRaw`UPDATE account_funds SET is_active = false WHERE id = ${other}::uuid`;
        await tx.$queryRaw`SELECT 1 AS one FROM pg_sleep(0.8)`;
      }),
      later(() => run(s, (tx) => voidVoucher(tx, s, bought))),
    ]);
    expect(second[0].status).toBe('fulfilled');
    expect(String((second[1] as PromiseRejectedResult).reason)).toMatch(/VOUCHER_VOID_CLOSED/);
  });

  it('the commit check: lines numbered 1, 2, … without a gap; a 50-line voucher; later lines and voids checked', async () => {
    const s = await accountsInstitute(app);
    const { CASH, FEE_INCOME, FOOD } = s.acc as Record<string, string>;
    // Review round 2 of #78: the money is checked once per voucher, by its last line's check.
    // Two balanced lines in one statement (the constraints are immediate after SET CONSTRAINTS).
    const pair = (tx: TenantTx, id: string, no: number, amount: number) => tx.$executeRaw`
      INSERT INTO voucher_lines (id, tenant_id, voucher_id, line_no, account_id, fund_id, side,
                                 amount_paisa, updated_at)
      VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${id}::uuid, ${no}, ${FOOD}::uuid,
              ${s.general}::uuid, 'DEBIT', ${amount}, now()),
             (gen_random_uuid(), ${s.tenantId}::uuid, ${id}::uuid, ${no + 1}, ${CASH}::uuid,
              ${s.general}::uuid, 'CREDIT', ${amount}, now())`;
    await run(s, (tx) => receipt(tx, s, s.general, 4_900));
    const many = (each: number) => [
      ...Array.from({ length: 49 }, () => dr(FOOD!, s.general, each)),
      cr(CASH!, s.general, 49 * each),
    ];
    // Fifty lines that would take the fund below zero: refused…
    await expect(run(s, (tx) => voucher(tx, s, 'PAYMENT', many(101)))).rejects.toThrow(
      /ACCOUNT_FUND_BALANCE_LOW/,
    );
    // …and fifty that fit: written.
    const fifty = await run(s, (tx) => voucher(tx, s, 'PAYMENT', many(100)));
    expect(await run(s, (tx) => tx.voucherLine.count({ where: { voucherId: fifty } }))).toBe(50);
    expect(await run(s, (tx) => moneyOf(tx, s.general))).toBe(0);

    // A gap in the line numbers is refused (so a line added later is always the last one).
    await run(s, (tx) => receipt(tx, s, s.general, 1_000));
    await expect(
      run(s, async (tx) => {
        const id = await voucher(tx, s, 'RECEIPT', [dr(CASH!, s.general, 100)]);
        await line(tx, s, id, 3, FEE_INCOME!, s.general, 'CREDIT', 100);
      }),
    ).rejects.toThrow(/VOUCHER_LINE_NUMBERS/);
    // Lines added after the check ran: their money is checked at commit…
    await expect(
      run(s, async (tx) => {
        const id = await voucher(tx, s, 'PAYMENT', [
          dr(FOOD!, s.general, 100),
          cr(CASH!, s.general, 100),
        ]);
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        await pair(tx, id, 3, 5_000);
      }),
    ).rejects.toThrow(/ACCOUNT_FUND_BALANCE_LOW/);
    // …and numbered after the others.
    await expect(
      run(s, async (tx) => {
        const id = await voucher(tx, s, 'PAYMENT', [
          dr(FOOD!, s.general, 100),
          cr(CASH!, s.general, 100),
        ]);
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        await pair(tx, id, 7, 50);
      }),
    ).rejects.toThrow(/VOUCHER_LINE_NUMBERS/);
    // A void is still checked: the receipt's void would take the fund below zero after a payment.
    const income = await run(s, (tx) => receipt(tx, s, s.general, 2_000));
    await run(s, (tx) => payment(tx, s, s.general, 2_500));
    await expect(run(s, (tx) => voidVoucher(tx, s, income))).rejects.toThrow(
      /ACCOUNT_FUND_BALANCE_LOW/,
    );
  });

  it("the opening journal is dated the books' start", async () => {
    const s = await accountsInstitute(app);
    const { CASH, OPENING_BALANCE } = s.acc as Record<string, string>;
    await expect(
      run(s, (tx) =>
        voucher(
          tx,
          s,
          'JOURNAL',
          [dr(CASH!, s.general, 500), cr(OPENING_BALANCE!, s.general, 500)],
          {
            purpose: 'OPENING',
            date: '2026-02-01',
          },
        ),
      ),
    ).rejects.toThrow(/VOUCHER_OPENING_DATE/);
    await run(s, (tx) =>
      voucher(tx, s, 'JOURNAL', [dr(CASH!, s.general, 500), cr(OPENING_BALANCE!, s.general, 500)], {
        purpose: 'OPENING',
        date: START,
      }),
    );
  });

  it('every number the counter issues belongs to a voucher (no skipped number)', async () => {
    const s = await accountsInstitute(app);
    const { CASH, FEE_INCOME } = s.acc as Record<string, string>;
    const lines = [dr(CASH!, s.general, 100), cr(FEE_INCOME!, s.general, 100)];
    // Moved twice, one voucher: number 1 would be skipped.
    await expect(
      run(s, async (tx) => {
        await nextNumber(tx, 'RECEIPT', 2026);
        const no = await nextNumber(tx, 'RECEIPT', 2026);
        await voucher(tx, s, 'RECEIPT', lines, { number: no });
      }),
    ).rejects.toThrow(/VOUCHER_COUNTER_GAP/);
    // Moved without a voucher.
    await expect(run(s, (tx) => nextNumber(tx, 'RECEIPT', 2026))).rejects.toThrow(
      /VOUCHER_COUNTER_GAP/,
    );
    await run(s, (tx) => voucher(tx, s, 'RECEIPT', lines));
    expect(await run(s, (tx) => tx.voucher.findMany({ select: { number: true } }))).toEqual([
      { number: 1 },
    ]);
  });

  it("the opening journal's and a fund transfer's shapes", async () => {
    const s = await accountsInstitute(app);
    const { CASH, BANK, FEE_INCOME, FOOD, OPENING_BALANCE, FUND_TRANSFERS } = s.acc as Record<
      string,
      string
    >;
    // Opening balances are of assets, liabilities and equity only.
    await expect(
      run(s, (tx) =>
        voucher(
          tx,
          s,
          'JOURNAL',
          [
            dr(CASH!, s.general, 500),
            cr(FEE_INCOME!, s.general, 200),
            cr(OPENING_BALANCE!, s.general, 300),
          ],
          { purpose: 'OPENING', date: START },
        ),
      ),
    ).rejects.toThrow(/VOUCHER_OPENING_LINES/);
    await run(s, (tx) => receipt(tx, s, s.general, 10_000));
    const other = await run(s, (tx) => addFund(tx, s, 'দ্বিতীয় তহবিল'));
    // A transfer only moves money between funds: cash and bank lines and the transfers account…
    await expect(
      run(s, (tx) =>
        voucher(
          tx,
          s,
          'JOURNAL',
          [
            dr(FUND_TRANSFERS!, s.general, 100),
            cr(CASH!, s.general, 100),
            dr(FOOD!, other, 100),
            cr(FUND_TRANSFERS!, other, 100),
          ],
          { purpose: 'FUND_TRANSFER' },
        ),
      ),
    ).rejects.toThrow(/VOUCHER_TRANSFER_LINES/);
    // …and the money in total stays the same (none comes from nowhere).
    await expect(
      run(s, (tx) =>
        voucher(tx, s, 'JOURNAL', [dr(BANK!, other, 100), cr(FUND_TRANSFERS!, other, 100)], {
          purpose: 'FUND_TRANSFER',
        }),
      ),
    ).rejects.toThrow(/VOUCHER_TRANSFER_LINES/);
  });

  it('a reversal mirrors a posted voucher exactly, once; only a transfer’s reversal leaves a restricted fund', async () => {
    const s = await accountsInstitute(app);
    const { CASH, FEE_INCOME, FUND_TRANSFERS } = s.acc as Record<string, string>;
    const zakat = await run(s, (tx) => addFund(tx, s, 'যাকাত', true));
    await run(s, (tx) => receipt(tx, s, s.general, 50_000));
    const into = await run(s, (tx) =>
      voucher(tx, s, 'RECEIPT', [dr(CASH!, zakat, 20_000), cr(FEE_INCOME!, zakat, 20_000)], {
        sourceKey: `donation:${uuid()}`,
      }),
    );
    const transferLines = (from: string, to: string, amount: number) => [
      dr(FUND_TRANSFERS!, from, amount),
      cr(CASH!, from, amount),
      dr(CASH!, to, amount),
      cr(FUND_TRANSFERS!, to, amount),
    ];
    // A "reversal" of the receipt that is a transfer moving the zakat into General: refused.
    await expect(
      run(s, (tx) =>
        voucher(tx, s, 'JOURNAL', transferLines(zakat, s.general, 20_000), {
          purpose: 'FUND_TRANSFER',
          sourceKey: `donation-void:${uuid()}`,
          reversesId: into,
        }),
      ),
    ).rejects.toThrow(/VOUCHER_REVERSAL/);
    // A posted transfer into zakat, then its exact mirror: allowed out of the restricted fund.
    const moved = await run(s, (tx) =>
      voucher(tx, s, 'JOURNAL', transferLines(s.general, zakat, 5_000), {
        purpose: 'FUND_TRANSFER',
        sourceKey: `donation-transfer:${uuid()}`,
      }),
    );
    // Not a mirror (a different amount): refused.
    await expect(
      run(s, (tx) =>
        voucher(tx, s, 'JOURNAL', transferLines(zakat, s.general, 4_000), {
          purpose: 'FUND_TRANSFER',
          sourceKey: `donation-transfer-void:${uuid()}`,
          reversesId: moved,
        }),
      ),
    ).rejects.toThrow(/VOUCHER_REVERSAL/);
    await run(s, (tx) =>
      voucher(tx, s, 'JOURNAL', transferLines(zakat, s.general, 5_000), {
        purpose: 'FUND_TRANSFER',
        sourceKey: `donation-transfer-void:${uuid()}`,
        reversesId: moved,
      }),
    );
    // Reversed once only.
    await expect(
      run(s, (tx) =>
        voucher(tx, s, 'JOURNAL', transferLines(zakat, s.general, 5_000), {
          purpose: 'FUND_TRANSFER',
          sourceKey: `donation-transfer-void:${uuid()}`,
          reversesId: moved,
        }),
      ),
    ).rejects.toThrow(/vouchers_tenant_id_reverses_id|VOUCHER_REVERSAL|Unique constraint/);
    expect(await run(s, (tx) => moneyOf(tx, zakat))).toBe(20_000);
    // A receipt's reversal is a payment of the same lines, sides swapped.
    await run(s, (tx) =>
      voucher(tx, s, 'PAYMENT', [cr(CASH!, zakat, 20_000), dr(FEE_INCOME!, zakat, 20_000)], {
        sourceKey: `donation-void:${uuid()}`,
        reversesId: into,
      }),
    );
    expect(await run(s, (tx) => moneyOf(tx, zakat))).toBe(0);
  });
});
