import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient } from '../src/index.js';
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
import { appClient, ownerClient, withTenantAt } from './helpers.js';

const TABLES = [
  'accounts_settings',
  'account_groups',
  'accounts',
  'account_funds',
  'voucher_counters',
  'vouchers',
  'voucher_lines',
] as const;

const DENIED = /permission denied/i;

/**
 * Accounts (build program item 3, docs/accounts.md): RLS, grants and the database's own rules of
 * the books, as jantrik_app (and the owner role where a rule must hold for it too).
 */
describe('accounts: RLS, grants and the rules of the books', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let a: AccountsInstitute;
  let b: AccountsInstitute;

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    a = await accountsInstitute(app);
    b = await accountsInstitute(app);
  });

  afterAll(async () => {
    await app.$disconnect();
    await owner.$disconnect();
  });

  /** A fresh institute with 1 000 taka cash in its General fund (a receipt on 1 March). */
  async function funded(): Promise<AccountsInstitute> {
    const s = await accountsInstitute(app);
    await withTenant(app, s.tenantId, (tx) => receipt(tx, s, s.general, 100_000));
    return s;
  }

  it('provisioning copies the default chart and the General fund', async () => {
    const counts = await withTenant(app, a.tenantId, async (tx) => ({
      groups: await tx.accountGroup.count(),
      accounts: await tx.account.count(),
      books: await tx.account.count({ where: { book: { not: null } } }),
      funds: await tx.accountFund.findMany(),
    }));
    expect(counts.groups).toBe(11);
    expect(counts.accounts).toBe(26);
    expect(counts.books).toBe(3);
    expect(counts.funds).toEqual([
      expect.objectContaining({ isGeneral: true, nameBn: 'সাধারণ তহবিল' }),
    ]);
    for (const key of [
      'CASH',
      'BANK',
      'MOBILE',
      'OPENING_BALANCE',
      'FUND_TRANSFERS',
      'FEE_INCOME',
    ]) {
      expect(a.acc[key]).toBeDefined();
    }
  });

  it('every table has forced RLS: another institute sees and writes nothing of it', async () => {
    await withTenant(app, a.tenantId, (tx) => receipt(tx, a, a.general, 5_000));
    for (const table of TABLES) {
      const [mine] = await withTenant(app, a.tenantId, (tx) =>
        tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM ${table}`),
      );
      const [theirs] = await withTenant(app, b.tenantId, (tx) =>
        tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM ${table}`),
      );
      expect(Number(mine!.n), table).toBeGreaterThan(0);
      const [bOwn] = await withTenant(app, b.tenantId, (tx) =>
        tx.$queryRawUnsafe<{ n: bigint }[]>(
          `SELECT count(*) AS n FROM ${table} WHERE tenant_id = '${a.tenantId}'`,
        ),
      );
      expect(Number(bOwn!.n), table).toBe(0);
      expect(Number(theirs!.n), table).toBeLessThanOrEqual(Number(mine!.n));
    }
    // B cannot write a row as A, nor point its own line at A's account or fund.
    await expect(withTenant(app, b.tenantId, (tx) => addFund(tx, a, 'চুরি তহবিল'))).rejects.toThrow(
      /row-level security/i,
    );
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        voucher(tx, b, 'RECEIPT', [
          dr(a.acc.CASH!, b.general, 100),
          cr(b.acc.FEE_INCOME!, b.general, 100),
        ]),
      ),
    ).rejects.toThrow(/foreign key|ACCOUNT_INACTIVE/i);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        voucher(tx, b, 'RECEIPT', [
          dr(b.acc.CASH!, a.general, 100),
          cr(b.acc.FEE_INCOME!, a.general, 100),
        ]),
      ),
    ).rejects.toThrow(/foreign key|ACCOUNT_FUND_INACTIVE/i);
  });

  it('grants: money is never deleted or edited; kinds, books and system keys never change', async () => {
    const id = await withTenant(app, a.tenantId, (tx) => receipt(tx, a, a.general, 1_000));
    const denied = async (sql: string) =>
      expect(withTenant(app, a.tenantId, (tx) => tx.$executeRawUnsafe(sql))).rejects.toThrow(
        DENIED,
      );
    await denied(`DELETE FROM vouchers WHERE id = '${id}'`);
    await denied(`DELETE FROM voucher_lines WHERE voucher_id = '${id}'`);
    await denied(`DELETE FROM account_funds WHERE id = '${a.general}'`);
    await denied(`DELETE FROM accounts_settings`);
    await denied(`DELETE FROM voucher_counters`);
    await denied(`UPDATE voucher_lines SET amount_paisa = 1 WHERE voucher_id = '${id}'`);
    await denied(`UPDATE vouchers SET narration = 'বদল' WHERE id = '${id}'`);
    await denied(`UPDATE vouchers SET voucher_date = '2026-03-02' WHERE id = '${id}'`);
    await denied(`UPDATE accounts SET kind = 'EXPENSE' WHERE id = '${a.acc.CASH}'`);
    await denied(`UPDATE accounts SET book = NULL WHERE id = '${a.acc.CASH}'`);
    await denied(`UPDATE accounts SET system_key = 'X' WHERE id = '${a.acc.CASH}'`);
    await denied(`UPDATE account_funds SET is_general = false WHERE id = '${a.general}'`);
    await denied(`UPDATE account_groups SET kind = 'ASSET'`);
    // For the owner role too (triggers): kind, book and system key; a restriction; "general".
    await expect(
      withTenant(owner, a.tenantId, (tx) =>
        tx.$executeRawUnsafe(`UPDATE accounts SET kind = 'EXPENSE' WHERE id = '${a.acc.CASH}'`),
      ),
    ).rejects.toThrow(/ACCOUNT_FIXED/);
    await expect(
      withTenant(owner, a.tenantId, (tx) =>
        tx.$executeRawUnsafe(
          `UPDATE account_funds SET is_general = false WHERE id = '${a.general}'`,
        ),
      ),
    ).rejects.toThrow(/ACCOUNT_FUND_FIXED|account_funds_general_open/);
  });

  it('accounts: an unused one may be deleted, a used or system one never; groups are of their kind', async () => {
    const s = await accountsInstitute(app);
    await withTenant(app, s.tenantId, async (tx) => {
      const group = await tx.accountGroup.findFirstOrThrow({ where: { systemKey: 'FEES' } });
      await expect(
        tx.$executeRaw`INSERT INTO accounts (id, tenant_id, code, name_bn, kind, group_id, updated_at)
          VALUES (gen_random_uuid(), ${s.tenantId}::uuid, '5999', 'ভুল দল', 'EXPENSE', ${group.id}::uuid, now())`,
      ).rejects.toThrow(/foreign key/i);
    });
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`INSERT INTO accounts (id, tenant_id, code, name_bn, kind, book, updated_at)
          VALUES (gen_random_uuid(), ${s.tenantId}::uuid, '5998', 'নগদ ব্যয়', 'EXPENSE', 'CASH', now())`,
      ),
    ).rejects.toThrow(/accounts_book_asset/);
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`INSERT INTO accounts (id, tenant_id, code, name_bn, kind, updated_at)
          VALUES (gen_random_uuid(), ${s.tenantId}::uuid, '৫০০১', 'বাংলা কোড', 'EXPENSE', now())`,
      ),
    ).rejects.toThrow(/accounts_code/);
    const [own] = await withTenant(
      app,
      s.tenantId,
      (tx) =>
        tx.$queryRaw<
          { id: string }[]
        >`INSERT INTO accounts (id, tenant_id, code, name_bn, kind, updated_at)
        VALUES (gen_random_uuid(), ${s.tenantId}::uuid, '5997', 'নিজের খাত', 'EXPENSE', now()) RETURNING id::text`,
    );
    await withTenant(app, s.tenantId, (tx) => receipt(tx, s, s.general, 1_000));
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) => tx.$executeRaw`DELETE FROM accounts WHERE id = ${s.acc.FOOD}::uuid`,
      ),
    ).rejects.toThrow(/ACCOUNT_SYSTEM/);
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) => tx.$executeRaw`DELETE FROM accounts WHERE id = ${s.acc.FEE_INCOME}::uuid`,
      ),
    ).rejects.toThrow(/ACCOUNT_SYSTEM|foreign key/i);
    // A used account of the institute's own is kept by the lines' key; an unused one goes.
    await withTenant(app, s.tenantId, (tx) =>
      voucher(tx, s, 'PAYMENT', [dr(own!.id, s.general, 100), cr(s.acc.CASH!, s.general, 100)]),
    );
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) => tx.$executeRaw`DELETE FROM accounts WHERE id = ${own!.id}::uuid`,
      ),
    ).rejects.toThrow(/foreign key/i);
    const [unused] = await withTenant(
      app,
      s.tenantId,
      (tx) =>
        tx.$queryRaw<
          { id: string }[]
        >`INSERT INTO accounts (id, tenant_id, code, name_bn, kind, updated_at)
        VALUES (gen_random_uuid(), ${s.tenantId}::uuid, '5996', 'অব্যবহৃত খাত', 'EXPENSE', now()) RETURNING id::text`,
    );
    const deleted = await withTenant(
      app,
      s.tenantId,
      (tx) => tx.$executeRaw`DELETE FROM accounts WHERE id = ${unused!.id}::uuid`,
    );
    expect(deleted).toBe(1);
  });

  it('a voucher balances in every fund, has two lines at least and fits its type', async () => {
    const s = await funded();
    const lillah = await withTenant(app, s.tenantId, (tx) => addFund(tx, s, 'লিল্লাহ বোর্ডিং'));
    const fails = (
      lines: Parameters<typeof voucher>[3],
      type: Parameters<typeof voucher>[2],
      re: RegExp,
      purpose?: 'OPENING' | 'FUND_TRANSFER',
    ) =>
      expect(
        withTenant(app, s.tenantId, (tx) =>
          // The opening journal is dated the books' start (VOUCHER_OPENING_DATE otherwise).
          voucher(tx, s, type, lines, { purpose, date: purpose === 'OPENING' ? START : undefined }),
        ),
      ).rejects.toThrow(re);
    const g = s.general;
    const { CASH, BANK, FOOD, FEE_INCOME, PAYABLES, OPENING_BALANCE, FUND_TRANSFERS } =
      s.acc as Record<string, string>;
    await fails([dr(CASH!, g, 500), cr(FEE_INCOME!, g, 400)], 'RECEIPT', /VOUCHER_UNBALANCED/);
    // Balanced in total, not in each fund.
    await fails([dr(CASH!, g, 500), cr(FEE_INCOME!, lillah, 500)], 'RECEIPT', /VOUCHER_UNBALANCED/);
    await fails([dr(CASH!, g, 500)], 'RECEIPT', /VOUCHER_LINES/);
    await fails([], 'JOURNAL', /VOUCHER_LINES/);
    // The type's rule.
    await fails([dr(FOOD!, g, 500), cr(CASH!, g, 500)], 'RECEIPT', /VOUCHER_TYPE_RULE/);
    await fails([dr(CASH!, g, 500), cr(FEE_INCOME!, g, 500)], 'PAYMENT', /VOUCHER_TYPE_RULE/);
    await fails([dr(BANK!, g, 500), cr(FEE_INCOME!, g, 500)], 'CONTRA', /VOUCHER_TYPE_RULE/);
    await fails([dr(FOOD!, g, 500), cr(CASH!, g, 500)], 'JOURNAL', /VOUCHER_TYPE_RULE/);
    // The system accounts only in their own vouchers.
    await fails(
      [dr(FOOD!, g, 500), cr(OPENING_BALANCE!, g, 500)],
      'JOURNAL',
      /VOUCHER_SYSTEM_ACCOUNT/,
    );
    await fails(
      [dr(FOOD!, g, 500), cr(FUND_TRANSFERS!, g, 500)],
      'JOURNAL',
      /VOUCHER_SYSTEM_ACCOUNT/,
    );
    // A purpose other than ORDINARY is a journal.
    await fails(
      [dr(CASH!, g, 500), cr(OPENING_BALANCE!, g, 500)],
      'RECEIPT',
      /vouchers_purpose_journal/,
      'OPENING',
    );
    // What fits: a contra (cash to bank), an ordinary journal (an expense on credit).
    await withTenant(app, s.tenantId, async (tx) => {
      await voucher(tx, s, 'CONTRA', [dr(BANK!, g, 30_000), cr(CASH!, g, 30_000)]);
      await voucher(tx, s, 'JOURNAL', [dr(FOOD!, g, 2_000), cr(PAYABLES!, g, 2_000)]);
      expect(await moneyOf(tx, g)).toBe(100_000);
    });
  });

  it('amounts: whole paisa from 1 to ৳1 crore a line', async () => {
    const s = await funded();
    for (const amount of [0, -5, 1_000_000_001]) {
      await expect(
        withTenant(app, s.tenantId, (tx) => receipt(tx, s, s.general, amount)),
      ).rejects.toThrow(/voucher_lines_amount/);
    }
  });

  it('no fund below zero: a payment, a void, and two payments at once (the error names the fund)', async () => {
    const s = await funded();
    await expect(
      withTenant(app, s.tenantId, (tx) => payment(tx, s, s.general, 100_001)),
    ).rejects.toThrow(/ACCOUNT_FUND_BALANCE_LOW: fund "সাধারণ তহবিল" .* would be at -1 paisa/);
    // 110 000 in, 105 000 spent: the second receipt cannot be voided (it would leave −5 000).
    const second = await withTenant(app, s.tenantId, (tx) => receipt(tx, s, s.general, 10_000));
    await withTenant(app, s.tenantId, (tx) => payment(tx, s, s.general, 105_000));
    await expect(withTenant(app, s.tenantId, (tx) => voidVoucher(tx, s, second))).rejects.toThrow(
      /ACCOUNT_FUND_BALANCE_LOW/,
    );
    // A void that lowers nothing passes (a payment's void gives the money back).
    const out = await withTenant(app, s.tenantId, (tx) => payment(tx, s, s.general, 5_000));
    expect(await withTenant(app, s.tenantId, (tx) => moneyOf(tx, s.general))).toBe(0);
    await withTenant(app, s.tenantId, (tx) => voidVoucher(tx, s, out));
    expect(await withTenant(app, s.tenantId, (tx) => moneyOf(tx, s.general))).toBe(5_000);
    // Two payments of 3 000 from 5 000 at once: exactly one commits.
    const results = await Promise.allSettled([
      withTenant(app, s.tenantId, (tx) => payment(tx, s, s.general, 3_000)),
      withTenant(app, s.tenantId, (tx) => payment(tx, s, s.general, 3_000)),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      String((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason),
    ).toMatch(/ACCOUNT_FUND_BALANCE_LOW/);
    expect(await withTenant(app, s.tenantId, (tx) => moneyOf(tx, s.general))).toBe(2_000);
  });

  it('under REPEATABLE READ the fund lock is a write: a stale balance fails to serialize', async () => {
    const s = await funded();
    const results = await Promise.allSettled([
      withTenantAt(app, s.tenantId, 'REPEATABLE READ', (tx) => payment(tx, s, s.general, 60_000)),
      withTenantAt(app, s.tenantId, 'REPEATABLE READ', (tx) => payment(tx, s, s.general, 60_000)),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await withTenant(app, s.tenantId, (tx) => moneyOf(tx, s.general))).toBe(40_000);
  });

  it('fund transfers: through their own account, never out of a restricted fund', async () => {
    const s = await funded();
    const zakat = await withTenant(app, s.tenantId, (tx) => addFund(tx, s, 'যাকাত', true));
    const { CASH, FUND_TRANSFERS } = s.acc as Record<string, string>;
    const move = (from: string, to: string, amount: number) =>
      withTenant(app, s.tenantId, (tx) =>
        voucher(
          tx,
          s,
          'JOURNAL',
          [
            dr(FUND_TRANSFERS!, from, amount),
            cr(CASH!, from, amount),
            dr(CASH!, to, amount),
            cr(FUND_TRANSFERS!, to, amount),
          ],
          { purpose: 'FUND_TRANSFER' },
        ),
      );
    await move(s.general, zakat, 30_000);
    expect(await withTenant(app, s.tenantId, (tx) => moneyOf(tx, zakat))).toBe(30_000);
    await expect(move(zakat, s.general, 1_000)).rejects.toThrow(/ACCOUNT_FUND_RESTRICTED/);
    await expect(move(s.general, zakat, 70_001)).rejects.toThrow(/ACCOUNT_FUND_BALANCE_LOW/);
    // A restriction is never lifted, for the owner role too.
    await expect(
      withTenant(
        owner,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE account_funds SET restricted = false WHERE id = ${zakat}::uuid`,
      ),
    ).rejects.toThrow(/ACCOUNT_FUND_RESTRICTION_PERMANENT/);
    // The General fund is never restricted or closed (an empty one: a fund with money never
    // closes).
    const empty = await accountsInstitute(app);
    await expect(
      withTenant(
        app,
        empty.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE account_funds SET is_active = false WHERE id = ${empty.general}::uuid`,
      ),
    ).rejects.toThrow(/account_funds_general_open/);
  });

  it('numbers come from the counter in the same transaction, one at a time, with no gaps', async () => {
    const s = await funded();
    // A hand-made number, and a number the counter issued in another transaction, are refused.
    await expect(
      withTenant(app, s.tenantId, (tx) =>
        voucher(
          tx,
          s,
          'RECEIPT',
          [dr(s.acc.CASH!, s.general, 100), cr(s.acc.FEE_INCOME!, s.general, 100)],
          {
            number: 50,
          },
        ),
      ),
    ).rejects.toThrow(/VOUCHER_NUMBER_NOT_FROM_COUNTER/);
    // The receipt counter (funded()'s) issued number 1 in another transaction.
    await expect(
      withTenant(app, s.tenantId, (tx) =>
        voucher(
          tx,
          s,
          'RECEIPT',
          [dr(s.acc.CASH!, s.general, 100), cr(s.acc.FEE_INCOME!, s.general, 100)],
          {
            number: 1,
          },
        ),
      ),
    ).rejects.toThrow(/VOUCHER_NUMBER_NOT_FROM_COUNTER/);
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE voucher_counters SET next_value = next_value + 5 WHERE type = 'RECEIPT'`,
      ),
    ).rejects.toThrow(/VOUCHER_COUNTER_STEP/);
    // 24 receipts at once, every third rolled back: the committed ones are numbered 2..17 with no
    // gap (number 1 is funded()'s).
    const results = await Promise.allSettled(
      Array.from({ length: 24 }, (_, i) =>
        withTenant(app, s.tenantId, async (tx) => {
          await receipt(tx, s, s.general, 100 + i);
          if (i % 3 === 0) throw new Error('rolled back');
        }),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(16);
    const numbers = await withTenant(app, s.tenantId, (tx) =>
      tx.voucher.findMany({
        where: { type: 'RECEIPT' },
        select: { number: true },
        orderBy: { number: 'asc' },
      }),
    );
    expect(numbers.map((v) => v.number)).toEqual(Array.from({ length: 17 }, (_, i) => i + 1));
  });

  it("the books' start and the lock date: nothing before or on them is entered or voided", async () => {
    const s = await funded();
    const unstarted = await accountsInstitute(app, { started: false });
    await expect(
      withTenant(app, unstarted.tenantId, (tx) => receipt(tx, unstarted, unstarted.general, 100)),
    ).rejects.toThrow(/ACCOUNTS_NOT_STARTED/);
    await expect(
      withTenant(app, s.tenantId, (tx) => receipt(tx, s, s.general, 100, '2025-12-31')),
    ).rejects.toThrow(/VOUCHER_BEFORE_START/);
    const march = await withTenant(app, s.tenantId, (tx) =>
      payment(tx, s, s.general, 1_000, '2026-03-10'),
    );
    await withTenant(
      app,
      s.tenantId,
      (tx) =>
        tx.$executeRaw`UPDATE accounts_settings SET lock_date = '2026-03-10', updated_at = now()`,
    );
    await expect(
      withTenant(app, s.tenantId, (tx) => receipt(tx, s, s.general, 100, '2026-03-10')),
    ).rejects.toThrow(/VOUCHER_LOCKED/);
    await expect(withTenant(app, s.tenantId, (tx) => voidVoucher(tx, s, march))).rejects.toThrow(
      /VOUCHER_LOCKED/,
    );
    await withTenant(app, s.tenantId, (tx) => receipt(tx, s, s.general, 100, '2026-03-11'));
    // The lock date is never before the start; the start moves only while no voucher is live.
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE accounts_settings SET lock_date = '2025-12-31', updated_at = now()`,
      ),
    ).rejects.toThrow(/accounts_settings_lock_date/);
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE accounts_settings SET books_start_date = '2025-07-01', updated_at = now()`,
      ),
    ).rejects.toThrow(/ACCOUNTS_START_FIXED/);
    await withTenant(app, unstarted.tenantId, async (tx) => {
      await tx.$executeRaw`
        INSERT INTO accounts_settings (id, tenant_id, books_start_date, updated_at)
        VALUES (gen_random_uuid(), ${unstarted.tenantId}::uuid, ${START}::date, now())`;
      await tx.$executeRaw`UPDATE accounts_settings SET books_start_date = '2025-07-01', updated_at = now()`;
    });
  });

  it('a void is once, changes nothing else, and never touches a posted voucher', async () => {
    const s = await funded();
    const id = await withTenant(app, s.tenantId, (tx) => payment(tx, s, s.general, 1_000));
    await withTenant(app, s.tenantId, (tx) => voidVoucher(tx, s, id));
    await expect(withTenant(app, s.tenantId, (tx) => voidVoucher(tx, s, id))).rejects.toThrow(
      /VOUCHER_VOID_ONLY/,
    );
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE vouchers SET status = 'ACTIVE', voided_at = NULL, voided_by_id = NULL,
          void_reason = NULL WHERE id = ${id}::uuid`,
      ),
    ).rejects.toThrow(/VOUCHER_VOID_ONLY/);
    // Created live only.
    await expect(
      withTenant(app, s.tenantId, async (tx) => {
        const no = await nextNumber(tx, 'JOURNAL', 2026);
        await tx.$executeRaw`
          INSERT INTO vouchers (id, tenant_id, type, year, number, voucher_date, narration,
                                client_request_id, created_by_id, status, voided_at, voided_by_id,
                                void_reason, updated_at)
          VALUES (gen_random_uuid(), ${s.tenantId}::uuid, 'JOURNAL', 2026, ${no}, '2026-03-01', 'বাতিল',
                  gen_random_uuid(), ${s.userId}::uuid, 'VOID', now(), ${s.userId}::uuid, 'কারণ', now())`;
      }),
    ).rejects.toThrow(/VOUCHER_CREATED_LIVE/);
    // A posted voucher (3b) is never voided: only its source reverses it.
    const posted = await withTenant(app, s.tenantId, (tx) =>
      voucher(
        tx,
        s,
        'RECEIPT',
        [dr(s.acc.CASH!, s.general, 700), cr(s.acc.FEE_INCOME!, s.general, 700)],
        {
          sourceKey: `fee-payment:${uuid()}`,
        },
      ),
    );
    await expect(withTenant(app, s.tenantId, (tx) => voidVoucher(tx, s, posted))).rejects.toThrow(
      /VOUCHER_POSTED/,
    );
    // Lines only with their voucher, in its own transaction.
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`
          INSERT INTO voucher_lines (id, tenant_id, voucher_id, line_no, account_id, fund_id, side,
                                     amount_paisa, updated_at)
          VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${posted}::uuid, 9, ${s.acc.CASH}::uuid,
                  ${s.general}::uuid, 'DEBIT', 1, now())`,
      ),
    ).rejects.toThrow(/VOUCHER_LINES_WITH_VOUCHER/);
  });

  it('a closed account or fund takes no new line', async () => {
    const s = await funded();
    const fund = await withTenant(app, s.tenantId, (tx) => addFund(tx, s, 'বন্ধ তহবিল'));
    await withTenant(app, s.tenantId, async (tx) => {
      await tx.$executeRaw`UPDATE accounts SET is_active = false WHERE id = ${s.acc.RENT}::uuid`;
      await tx.$executeRaw`UPDATE account_funds SET is_active = false WHERE id = ${fund}::uuid`;
    });
    await expect(
      withTenant(app, s.tenantId, (tx) =>
        voucher(tx, s, 'PAYMENT', [
          dr(s.acc.RENT!, s.general, 100),
          cr(s.acc.CASH!, s.general, 100),
        ]),
      ),
    ).rejects.toThrow(/ACCOUNT_INACTIVE/);
    await expect(withTenant(app, s.tenantId, (tx) => receipt(tx, s, fund, 100))).rejects.toThrow(
      /ACCOUNT_FUND_INACTIVE/,
    );
  });

  it('one live opening journal; a new one replaces it by a void in the same transaction', async () => {
    const s = await accountsInstitute(app);
    const { CASH, BANK, OPENING_BALANCE } = s.acc as Record<string, string>;
    const opening = (tx: Parameters<typeof voucher>[0], cash: number) =>
      voucher(
        tx,
        s,
        'JOURNAL',
        [
          dr(CASH!, s.general, cash),
          dr(BANK!, s.general, 500),
          cr(OPENING_BALANCE!, s.general, cash + 500),
        ],
        {
          purpose: 'OPENING',
          date: START,
        },
      );
    const first = await withTenant(app, s.tenantId, (tx) => opening(tx, 1_000));
    await expect(withTenant(app, s.tenantId, (tx) => opening(tx, 2_000))).rejects.toThrow(
      /vouchers_one_live_opening|Unique constraint/i,
    );
    await withTenant(app, s.tenantId, async (tx) => {
      await voidVoucher(tx, s, first);
      await opening(tx, 2_000);
    });
    expect(await withTenant(app, s.tenantId, (tx) => moneyOf(tx, s.general))).toBe(2_500);
  });

  /**
   * Phase 2 item 7c (docs/accounts.md → Balance sheet and cash flow): an account's cash flow
   * class. The app may set it (its own column grant, nothing else added); never on a cash or bank
   * account, the opening balance or the fund transfers account (the CHECK, for the owner role too).
   */
  it('cash_flow_class: the app sets it; never on a cash or bank account, the opening balance or fund transfers', async () => {
    const s = await accountsInstitute(app);
    const set = (client: PrismaClient, id: string, value: string | null) =>
      withTenant(
        client,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE accounts SET cash_flow_class = ${value}::cash_flow_class WHERE id = ${id}::uuid`,
      );
    const classOf = async (id: string) =>
      (
        await withTenant(app, s.tenantId, (tx) =>
          tx.account.findUniqueOrThrow({ where: { id }, select: { cashFlowClass: true } }),
        )
      ).cashFlowClass;
    // An account with no book: any class, and back to the default rule (NULL).
    expect(await set(app, s.acc.STAFF_ADVANCES!, 'INVESTING')).toBe(1);
    expect(await classOf(s.acc.STAFF_ADVANCES!)).toBe('INVESTING');
    expect(await set(app, s.acc.PAYABLES!, 'FINANCING')).toBe(1);
    expect(await set(app, s.acc.FOOD!, 'OPERATING')).toBe(1);
    expect(await set(app, s.acc.STAFF_ADVANCES!, null)).toBe(1);
    expect(await classOf(s.acc.STAFF_ADVANCES!)).toBeNull();
    // Never on a cash, bank or mobile money account, the opening balance or fund transfers.
    for (const key of ['CASH', 'BANK', 'MOBILE', 'OPENING_BALANCE', 'FUND_TRANSFERS']) {
      await expect(set(app, s.acc[key]!, 'OPERATING'), key).rejects.toThrow(
        /accounts_cash_flow_class/,
      );
      await expect(set(owner, s.acc[key]!, 'FINANCING'), key).rejects.toThrow(
        /accounts_cash_flow_class/,
      );
      // NULL stays allowed (the default rule).
      expect(await set(app, s.acc[key]!, null), key).toBe(1);
    }
    // A new account: a book account with a class is refused, one without a book takes one.
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`INSERT INTO accounts (id, tenant_id, code, name_bn, kind, book, cash_flow_class, updated_at)
          VALUES (gen_random_uuid(), ${s.tenantId}::uuid, '1102', 'দ্বিতীয় ব্যাংক', 'ASSET', 'BANK', 'INVESTING', now())`,
      ),
    ).rejects.toThrow(/accounts_cash_flow_class/);
    expect(
      await withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`INSERT INTO accounts (id, tenant_id, code, name_bn, kind, cash_flow_class, updated_at)
          VALUES (gen_random_uuid(), ${s.tenantId}::uuid, '1401', 'আসবাবপত্র', 'ASSET', 'INVESTING', now())`,
      ),
    ).toBe(1);
    // Another institute's account is out of reach (RLS unchanged): nothing updated.
    const other = await accountsInstitute(app);
    expect(
      await withTenant(
        app,
        other.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE accounts SET cash_flow_class = 'FINANCING' WHERE id = ${s.acc.PAYABLES}::uuid`,
      ),
    ).toBe(0);
    expect(await classOf(s.acc.PAYABLES!)).toBe('FINANCING');
    // The app's UPDATE grant on accounts: the existing columns plus cash_flow_class, nothing else
    // (kind, book and system key still never change).
    const columns = await owner.$queryRaw<{ column: string }[]>`
      SELECT a.attname::text AS column
      FROM pg_attribute a
      WHERE a.attrelid = 'public.accounts'::regclass AND a.attnum > 0 AND NOT a.attisdropped
        AND has_column_privilege('jantrik_app', a.attrelid, a.attnum, 'UPDATE')
      ORDER BY a.attname`;
    expect(columns.map((c) => c.column)).toEqual([
      'allow_overdraft',
      'cash_flow_class',
      'code',
      'group_id',
      'is_active',
      'name_bn',
      'name_en',
      'updated_at',
    ]);
  });

  /**
   * Phase 2 item 7c, the owner's decisions of 20 Dec 2026: the books' financial year starts on the
   * 1st of a month, July by default. The app sets it (its own column grant, nothing else added);
   * 1 to 12 only, never NULL (the CHECK, for the owner role too).
   */
  it('financial_year_start_month: July by default; the app sets 1 to 12, nothing else', async () => {
    const s = await accountsInstitute(app);
    const month = async (tenantId = s.tenantId) =>
      (
        await withTenant(
          app,
          tenantId,
          (tx) =>
            tx.$queryRaw<
              { month: number }[]
            >`SELECT financial_year_start_month AS month FROM accounts_settings`,
        )
      )[0]!.month;
    const set = (client: PrismaClient, value: number | null) =>
      withTenant(
        client,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE accounts_settings SET financial_year_start_month = ${value}::smallint`,
      );
    expect(await month()).toBe(7);
    expect(await set(app, 1)).toBe(1);
    expect(await month()).toBe(1);
    expect(await set(app, 12)).toBe(1);
    for (const bad of [0, 13, -7]) {
      await expect(set(app, bad), String(bad)).rejects.toThrow(
        /accounts_settings_financial_year_start_month/,
      );
      await expect(set(owner, bad), String(bad)).rejects.toThrow(
        /accounts_settings_financial_year_start_month/,
      );
    }
    await expect(set(app, null)).rejects.toThrow(/null/i);
    expect(await month()).toBe(12);
    // Another institute's row is out of reach (RLS unchanged): nothing updated.
    const other = await accountsInstitute(app);
    expect(
      await withTenant(
        app,
        other.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE accounts_settings SET financial_year_start_month = 3 WHERE tenant_id = ${s.tenantId}::uuid`,
      ),
    ).toBe(0);
    expect([await month(), await month(other.tenantId)]).toEqual([12, 7]);
    // The app's UPDATE grant on accounts_settings: the existing columns plus this one, nothing
    // else (the institute and the row's id never change).
    const columns = await owner.$queryRaw<{ column: string }[]>`
      SELECT a.attname::text AS column
      FROM pg_attribute a
      WHERE a.attrelid = 'public.accounts_settings'::regclass AND a.attnum > 0
        AND NOT a.attisdropped
        AND has_column_privilege('jantrik_app', a.attrelid, a.attnum, 'UPDATE')
      ORDER BY a.attname`;
    expect(columns.map((c) => c.column)).toEqual([
      'books_start_date',
      'financial_year_start_month',
      'lock_date',
      'posting_cursor',
      'updated_at',
      'updated_by_id',
    ]);
  });
});
