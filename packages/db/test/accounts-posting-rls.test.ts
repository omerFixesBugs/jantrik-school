import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import {
  accountsInstitute,
  addFund,
  cr,
  dr,
  moneyOf,
  receipt,
  uuid,
  voucher,
  type AccountsInstitute,
} from './accounts-support.js';
import { appClient, ownerClient } from './helpers.js';

const TABLES = ['accounts_postings', 'accounts_posting_maps'] as const;
const DENIED = /permission denied/i;

/** A posting row as the API writes it. */
async function posting(
  tx: TenantTx,
  s: AccountsInstitute,
  p: { key: string; status: 'POSTED' | 'SKIPPED' | 'HELD'; voucherId?: string; reason?: string },
): Promise<string> {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO accounts_postings (id, tenant_id, source_key, event_day, amount_paisa, status,
                                   voucher_id, reason, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${p.key}, '2026-03-01'::date, 5000,
            ${p.status}::posting_status, ${p.voucherId ?? null}::uuid, ${p.reason ?? null}, now())
    RETURNING id::text`;
  return row!.id;
}

/** A posted fee receipt (5 000 paisa into the General fund's cash) and its posting row. */
async function postedReceipt(tx: TenantTx, s: AccountsInstitute) {
  const key = `fee-payment:${uuid()}`;
  const voucherId = await voucher(
    tx,
    s,
    'RECEIPT',
    [dr(s.acc.CASH!, s.general, 5_000), cr(s.acc.FEE_INCOME!, s.general, 5_000)],
    { sourceKey: key },
  );
  const id = await posting(tx, s, { key, status: 'POSTED', voucherId });
  return { key, voucherId, id };
}

async function feeHead(tx: TenantTx, s: AccountsInstitute): Promise<string> {
  const row = await tx.feeHead.create({
    data: {
      tenantId: s.tenantId,
      nameBn: `বেতন ${uuid().slice(0, 6)}`,
      nameEn: 'Tuition',
      kind: 'TUITION',
      frequency: 'MONTHLY',
      dueDay: 10,
    },
    select: { id: true },
  });
  return row.id;
}

async function donationFund(tx: TenantTx, s: AccountsInstitute, prefix: string): Promise<string> {
  const row = await tx.donationFund.create({
    data: {
      tenantId: s.tenantId,
      kind: 'ZAKAT',
      nameBn: `যাকাত ${prefix}`,
      receiptPrefix: prefix,
      restricted: true,
      createdById: s.userId,
    },
    select: { id: true },
  });
  return row.id;
}

type MapRow = {
  kind: 'FEE_HEAD' | 'FEE_FINES' | 'METHOD' | 'DONATION_FUND';
  feeHeadId?: string;
  donationFundId?: string;
  method?: string;
  accountId: string;
  fundId?: string;
  payoutAccountId?: string;
};

async function map(tx: TenantTx, s: AccountsInstitute, m: MapRow): Promise<string> {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO accounts_posting_maps (id, tenant_id, kind, fee_head_id, donation_fund_id, method,
                                       account_id, fund_id, payout_account_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${m.kind}::posting_map_kind,
            ${m.feeHeadId ?? null}::uuid, ${m.donationFundId ?? null}::uuid, ${m.method ?? null},
            ${m.accountId}::uuid, ${m.fundId ?? null}::uuid, ${m.payoutAccountId ?? null}::uuid, now())
    RETURNING id::text`;
  return row!.id;
}

/**
 * Posting from fees and donations (build program item 3b, docs/accounts.md → Posting): the two
 * new tables' RLS, grants and rules, the cursor, and the reversal of a posted fund transfer.
 */
describe('accounts posting: RLS, grants and rules', () => {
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

  it('both tables have forced RLS: another institute sees and writes nothing of them', async () => {
    await withTenant(app, a.tenantId, async (tx) => {
      await postedReceipt(tx, a);
      await map(tx, a, { kind: 'METHOD', method: 'BKASH', accountId: a.acc.MOBILE! });
    });
    for (const table of TABLES) {
      const [mine] = await withTenant(app, a.tenantId, (tx) =>
        tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM ${table}`),
      );
      const [bSees] = await withTenant(app, b.tenantId, (tx) =>
        tx.$queryRawUnsafe<{ n: bigint }[]>(
          `SELECT count(*) AS n FROM ${table} WHERE tenant_id = '${a.tenantId}'`,
        ),
      );
      expect(Number(mine!.n), table).toBeGreaterThan(0);
      expect(Number(bSees!.n), table).toBe(0);
    }
    // B writes nothing as A, and its own rows never point at A's accounts, funds or vouchers.
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        posting(tx, a, { key: `fee-payment:${uuid()}`, status: 'HELD', reason: 'LOCKED' }),
      ),
    ).rejects.toThrow(/row-level security/i);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        map(tx, b, { kind: 'METHOD', method: 'NAGAD', accountId: a.acc.MOBILE! }),
      ),
    ).rejects.toThrow(/foreign key/i);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        map(tx, b, { kind: 'FEE_FINES', accountId: b.acc.FINE_INCOME!, fundId: a.general }),
      ),
    ).rejects.toThrow(/foreign key/i);
    const aVoucher = await withTenant(app, a.tenantId, (tx) => postedReceipt(tx, a));
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        posting(tx, b, { key: aVoucher.key, status: 'POSTED', voucherId: aVoucher.voucherId }),
      ),
    ).rejects.toThrow(/foreign key|POSTING_VOUCHER/i);
  });

  it('grants: nothing is deleted; a posting’s source, day and amount never change', async () => {
    const p = await withTenant(app, a.tenantId, (tx) => postedReceipt(tx, a));
    const m = await withTenant(app, a.tenantId, (tx) =>
      map(tx, a, { kind: 'METHOD', method: 'ROCKET', accountId: a.acc.MOBILE! }),
    );
    await expect(
      withTenant(
        app,
        a.tenantId,
        (tx) => tx.$executeRaw`DELETE FROM accounts_postings WHERE id = ${p.id}::uuid`,
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(
        app,
        a.tenantId,
        (tx) => tx.$executeRaw`DELETE FROM accounts_posting_maps WHERE id = ${m}::uuid`,
      ),
    ).rejects.toThrow(DENIED);
    for (const set of [
      `source_key = 'fee-payment:${uuid()}'`,
      `event_day = '2026-03-02'`,
      'amount_paisa = 1',
    ]) {
      await expect(
        withTenant(app, a.tenantId, (tx) =>
          tx.$executeRawUnsafe(`UPDATE accounts_postings SET ${set} WHERE id = '${p.id}'`),
        ),
      ).rejects.toThrow(DENIED);
    }
    for (const set of ["method = 'CASH'", "kind = 'FEE_FINES'"]) {
      await expect(
        withTenant(app, a.tenantId, (tx) =>
          tx.$executeRawUnsafe(`UPDATE accounts_posting_maps SET ${set} WHERE id = '${m}'`),
        ),
      ).rejects.toThrow(DENIED);
    }
  });

  it('checks: the key’s shape, a voucher only when POSTED, a reason fitting the status', async () => {
    const bad = [
      { key: 'fee-payment:not-a-uuid', status: 'HELD' as const, reason: 'LOCKED' },
      { key: `Fee:${uuid()}`, status: 'HELD' as const, reason: 'LOCKED' },
      { key: `fee-payment:${uuid()}`, status: 'POSTED' as const },
      { key: `fee-payment:${uuid()}`, status: 'HELD' as const },
      { key: `fee-payment:${uuid()}`, status: 'HELD' as const, reason: 'VOIDED' },
      { key: `fee-payment:${uuid()}`, status: 'SKIPPED' as const, reason: 'LOCKED' },
      { key: `fee-payment:${uuid()}`, status: 'HELD' as const, reason: 'SOMETHING' },
      // Renamed in review round 2 of #80 (every cash or bank book, not cash only).
      { key: `fee-payment:${uuid()}`, status: 'HELD' as const, reason: 'CASH_LOW' },
    ];
    for (const p of bad) {
      await expect(
        withTenant(app, a.tenantId, (tx) => posting(tx, a, p)),
        JSON.stringify(p),
      ).rejects.toThrow(/accounts_postings_/);
    }
    await withTenant(app, a.tenantId, async (tx) => {
      await posting(tx, a, { key: `donation:${uuid()}`, status: 'SKIPPED', reason: 'VOIDED' });
      await posting(tx, a, {
        key: `fee-payment:${uuid()}`,
        status: 'HELD',
        reason: 'FUND_BALANCE_LOW',
      });
      // Review rounds 1 and 2 of #80: a cash or bank account would go below zero (3a's AC-27);
      // money would leave a restricted fund (a void of a transfer from before the books' start).
      await posting(tx, a, { key: `fee-payment:${uuid()}`, status: 'HELD', reason: 'BOOK_LOW' });
      await posting(tx, a, {
        key: `donation-transfer-void:${uuid()}`,
        status: 'HELD',
        reason: 'RESTRICTED',
      });
      // An online (gateway) payment's money has a map of its own (review round 1 of #80).
      await map(tx, a, { kind: 'METHOD', method: 'GATEWAY', accountId: a.acc.BANK! });
    });
  });

  it('a posting is final once posted or skipped; a held one moves on, to its own voucher only', async () => {
    const posted = await withTenant(app, a.tenantId, (tx) => postedReceipt(tx, a));
    await expect(
      withTenant(
        app,
        a.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE accounts_postings SET status = 'HELD', voucher_id = NULL,
                         reason = 'ERROR' WHERE id = ${posted.id}::uuid`,
      ),
    ).rejects.toThrow(/POSTING_FINAL/);
    // The same source key is posted once (the voucher's key and the posting's key are unique).
    await expect(
      withTenant(app, a.tenantId, (tx) =>
        posting(tx, a, { key: posted.key, status: 'HELD', reason: 'ERROR' }),
      ),
    ).rejects.toThrow(/accounts_postings_tenant_id_source_key_key|Unique/i);

    const key = `donation:${uuid()}`;
    const held = await withTenant(app, a.tenantId, (tx) =>
      posting(tx, a, { key, status: 'HELD', reason: 'LOCKED' }),
    );
    // Another reason, then posted: but only with the voucher of its own key.
    await withTenant(
      app,
      a.tenantId,
      (tx) =>
        tx.$executeRaw`UPDATE accounts_postings SET reason = 'MAPPING' WHERE id = ${held}::uuid`,
    );
    await expect(
      withTenant(
        app,
        a.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE accounts_postings SET status = 'POSTED', reason = NULL,
                           voucher_id = ${posted.voucherId}::uuid WHERE id = ${held}::uuid`,
      ),
    ).rejects.toThrow(/POSTING_VOUCHER/);
    await withTenant(app, a.tenantId, async (tx) => {
      const own = await voucher(
        tx,
        a,
        'RECEIPT',
        [dr(a.acc.CASH!, a.general, 5_000), cr(a.acc.DONATION_GENERAL!, a.general, 5_000)],
        { sourceKey: key },
      );
      await tx.$executeRaw`UPDATE accounts_postings SET status = 'POSTED', reason = NULL,
                             voucher_id = ${own}::uuid WHERE id = ${held}::uuid`;
    });
    // The owner role is held to it too.
    await expect(
      withTenant(
        owner,
        a.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE accounts_postings SET event_day = '2026-04-01' WHERE id = ${held}::uuid`,
      ),
    ).rejects.toThrow(/POSTING_FINAL/);
  });

  it('maps: their shape, one per source, and a donation fund’s fund never changes', async () => {
    const s = await accountsInstitute(app);
    const zakat = await withTenant(app, s.tenantId, (tx) => addFund(tx, s, 'যাকাত', true));
    const lillah = await withTenant(app, s.tenantId, (tx) => addFund(tx, s, 'লিল্লাহ', true));
    const head = await withTenant(app, s.tenantId, (tx) => feeHead(tx, s));
    const df = await withTenant(app, s.tenantId, (tx) => donationFund(tx, s, 'Z'));
    const df2 = await withTenant(app, s.tenantId, (tx) => donationFund(tx, s, 'ZB'));
    const bad: MapRow[] = [
      { kind: 'FEE_HEAD', accountId: s.acc.FEE_INCOME!, fundId: s.general },
      { kind: 'FEE_HEAD', feeHeadId: head, accountId: s.acc.FEE_INCOME! },
      { kind: 'FEE_FINES', accountId: s.acc.FINE_INCOME! },
      { kind: 'METHOD', accountId: s.acc.CASH! },
      { kind: 'METHOD', method: 'GOLD', accountId: s.acc.CASH! },
      { kind: 'METHOD', method: 'CASH', accountId: s.acc.CASH!, fundId: s.general },
      {
        kind: 'DONATION_FUND',
        donationFundId: df,
        accountId: s.acc.DONATION_ZAKAT!,
        fundId: zakat,
      },
    ];
    for (const m of bad) {
      await expect(
        withTenant(app, s.tenantId, (tx) => map(tx, s, m)),
        JSON.stringify(m),
      ).rejects.toThrow(/accounts_posting_maps_(shape|method_name)/);
    }
    const headMap = await withTenant(app, s.tenantId, (tx) =>
      map(tx, s, {
        kind: 'FEE_HEAD',
        feeHeadId: head,
        accountId: s.acc.FEE_INCOME!,
        fundId: s.general,
      }),
    );
    const link = {
      kind: 'DONATION_FUND' as const,
      donationFundId: df,
      accountId: s.acc.DONATION_ZAKAT!,
      fundId: zakat,
      payoutAccountId: s.acc.HELP_PAID!,
    };
    const linkId = await withTenant(app, s.tenantId, (tx) => map(tx, s, link));
    // One per fee head, per method, per donation fund; one donation fund per fund in the books.
    for (const m of [
      {
        kind: 'FEE_HEAD' as const,
        feeHeadId: head,
        accountId: s.acc.OTHER_INCOME!,
        fundId: s.general,
      },
      link,
      { ...link, donationFundId: df2 },
    ]) {
      await expect(withTenant(app, s.tenantId, (tx) => map(tx, s, m))).rejects.toThrow(
        /accounts_posting_maps_(fee_head|donation_fund|fund_link)|Unique/i,
      );
    }
    await withTenant(app, s.tenantId, (tx) =>
      map(tx, s, { ...link, donationFundId: df2, fundId: lillah }),
    );
    // A fee head's account and fund may change; a donation fund's fund never does.
    await withTenant(
      app,
      s.tenantId,
      (tx) =>
        tx.$executeRaw`UPDATE accounts_posting_maps SET account_id = ${s.acc.OTHER_INCOME!}::uuid,
                         fund_id = ${zakat}::uuid WHERE id = ${headMap}::uuid`,
    );
    await withTenant(
      app,
      s.tenantId,
      (tx) =>
        tx.$executeRaw`UPDATE accounts_posting_maps SET account_id = ${s.acc.DONATION_GENERAL!}::uuid
                         WHERE id = ${linkId}::uuid`,
    );
    await expect(
      withTenant(
        owner,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE accounts_posting_maps SET fund_id = ${s.general}::uuid WHERE id = ${linkId}::uuid`,
      ),
    ).rejects.toThrow(/POSTING_MAP_FIXED/);
  });

  it('a posted transfer’s reversal may take money back out of a restricted fund; nothing else may', async () => {
    const s = await accountsInstitute(app);
    await withTenant(app, s.tenantId, (tx) => receipt(tx, s, s.general, 100_000));
    const zakat = await withTenant(app, s.tenantId, (tx) => addFund(tx, s, 'যাকাত', true));
    const { CASH, FUND_TRANSFERS } = s.acc as Record<string, string>;
    const lines = (from: string, to: string, amount: number) => [
      dr(FUND_TRANSFERS!, from, amount),
      cr(CASH!, from, amount),
      dr(CASH!, to, amount),
      cr(FUND_TRANSFERS!, to, amount),
    ];
    const transfer = uuid();
    const original = await withTenant(app, s.tenantId, (tx) =>
      voucher(tx, s, 'JOURNAL', lines(s.general, zakat, 30_000), {
        purpose: 'FUND_TRANSFER',
        sourceKey: `donation-transfer:${transfer}`,
      }),
    );
    // A hand-made transfer out of zakat: refused, as in 3a.
    await expect(
      withTenant(app, s.tenantId, (tx) =>
        voucher(tx, s, 'JOURNAL', lines(zakat, s.general, 30_000), { purpose: 'FUND_TRANSFER' }),
      ),
    ).rejects.toThrow(/ACCOUNT_FUND_RESTRICTED/);
    // The reversal of the posted transfer (the donations transfer was voided): allowed.
    await withTenant(app, s.tenantId, (tx) =>
      voucher(tx, s, 'JOURNAL', lines(zakat, s.general, 30_000), {
        purpose: 'FUND_TRANSFER',
        sourceKey: `donation-transfer-void:${transfer}`,
        reversesId: original,
      }),
    );
    expect(await withTenant(app, s.tenantId, (tx) => moneyOf(tx, zakat))).toBe(0);
    expect(await withTenant(app, s.tenantId, (tx) => moneyOf(tx, s.general))).toBe(100_000);
  });

  it('the cursor: the app moves it; moving the books’ start clears it', async () => {
    const s = await accountsInstitute(app);
    await withTenant(
      app,
      s.tenantId,
      (tx) => tx.$executeRaw`UPDATE accounts_settings SET posting_cursor = now()`,
    );
    const cursor = async () =>
      (await withTenant(app, s.tenantId, (tx) => tx.accountsSettings.findFirstOrThrow()))
        .postingCursor;
    expect(await cursor()).not.toBeNull();
    await withTenant(
      app,
      s.tenantId,
      (tx) => tx.$executeRaw`UPDATE accounts_settings SET lock_date = '2026-01-05'`,
    );
    expect(await cursor()).not.toBeNull();
    await withTenant(
      app,
      s.tenantId,
      (tx) =>
        tx.$executeRaw`UPDATE accounts_settings SET books_start_date = '2025-12-01', lock_date = NULL`,
    );
    expect(await cursor()).toBeNull();
  });
});
