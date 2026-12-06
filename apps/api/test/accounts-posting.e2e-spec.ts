import { randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  type DayBook,
  type FeeHeadView,
  type FeeLedger,
  type FeeReceipt,
  type PostingMapsView,
  type PostingRunView,
  type PostingStatusView,
  type VoucherView,
} from '@jantrik/shared';
import type { Queue } from 'bullmq';
import { ACCOUNTS_POSTING_QUEUE } from '../src/accounts/accounts-posting.processor.js';
import { accountsApi, chartIds, cr, dr } from './support/accounts.js';
import { donationsApi, donationsSchool } from './support/donations.js';
import { feesSchool, type FeesSchool } from './support/fees.js';
import { bearer, createHarness, http, type Harness } from './support/harness.js';

/**
 * Posting the fees' and the donations' money into the books (build program item 3b,
 * docs/accounts.md → Posting): once per event, voids as reversals, maps and their defaults, held
 * events (the lock date, a fund's money) released later, before a report, after commit (the
 * queue), and nothing for another institute or books not started. The queue is paused until the
 * after-commit test, so every other test decides when a run happens.
 */
describe('accounts: posting from fees and donations', () => {
  let h: Harness;
  let s: FeesSchool;
  let queue: Queue;
  let tuition: FeeHeadView;
  let ids: ReturnType<typeof chartIds>;

  const api = (token: string) => ({
    get: (path: string) => http(h).get(path).set(bearer(token)),
    post: (path: string, body: object = {}) => http(h).post(path).set(bearer(token)).send(body),
    put: (path: string, body: object) => http(h).put(path).set(bearer(token)).send(body),
    patch: (path: string, body: object) => http(h).patch(path).set(bearer(token)).send(body),
  });
  const sync = async (token = s.tokens.accountant) =>
    (await api(token).post('/accounts/postings/sync').expect(200)).body as PostingRunView;
  const status = async (token = s.tokens.accountant) =>
    (await api(token).get('/accounts/postings').expect(200)).body as PostingStatusView;
  const maps = async (token = s.tokens.accountant) =>
    (await api(token).get('/accounts/postings/maps').expect(200)).body as PostingMapsView;

  /** The vouchers posted for a source key (the database's own rows). */
  const posted = (tenantId: string, key: string) =>
    withTenant(h.prisma, tenantId, (tx) =>
      tx.voucher.findMany({
        where: { sourceKey: key },
        include: { lines: { include: { account: true, fund: true }, orderBy: { lineNo: 'asc' } } },
      }),
    );
  const postingRow = (tenantId: string, key: string) =>
    withTenant(h.prisma, tenantId, (tx) =>
      tx.accountsPosting.findFirst({ where: { sourceKey: key } }),
    );
  type Posted = Awaited<ReturnType<typeof posted>>[number];
  /** A voucher's lines as [system key or code, fund name, side, amount]. */
  const linesOf = (v: Posted) =>
    v.lines.map((l) => [
      l.account.systemKey ?? l.account.code,
      l.fund.nameBn,
      l.side,
      l.amountPaisa,
    ]);
  const money = async (fundName: string) => {
    const setup = await accountsApi(h, s.tokens.accountant).setup();
    return setup.funds.find((f) => f.nameBn === fundName)!.moneyPaisa;
  };

  const ledger = async (studentId: string) =>
    (await api(s.tokens.accountant).get(`/fees/students/${studentId}/ledger`).expect(200))
      .body as FeeLedger;
  /** Pay all (or `amount`) of a student's open dues at the counter. */
  const collect = async (studentId: string, amount?: number) => {
    const view = await ledger(studentId);
    const chosen = view.dues.filter((d) => d.status === 'OPEN' && d.balance.total > 0);
    const outstanding = chosen.reduce((sum, d) => sum + d.balance.total, 0);
    return (
      await api(s.tokens.accountant)
        .post('/fees/payments', {
          studentId,
          dueIds: chosen.map((d) => d.id),
          amountPaisa: amount ?? outstanding,
          expectedOutstandingPaisa: outstanding,
          clientRequestId: randomUUID(),
        })
        .expect(201)
    ).body as FeeReceipt;
  };
  const sums = (r: FeeReceipt) => ({
    principal: r.lines.reduce((t, l) => t + l.principalPaisa, 0),
    fine: r.lines.reduce((t, l) => t + l.finePaisa, 0),
  });

  beforeAll(async () => {
    h = await createHarness();
    queue = h.app.get<Queue>(getQueueToken(ACCOUNTS_POSTING_QUEUE));
    await queue.pause();
    s = await feesSchool(h, { modules: ['FEES', 'ATTENDANCE', 'DONATIONS', 'ACCOUNTS'] });
    const admin = api(s.tokens.admin);
    tuition = (
      await admin
        .post('/fees/heads', {
          nameBn: 'মাসিক বেতন',
          nameEn: 'Monthly tuition',
          kind: 'TUITION',
          frequency: 'MONTHLY',
          dueDay: 10,
          fine: { type: 'PER_DAY', amountPaisa: 1000, capPaisa: 10000 },
        })
        .expect(201)
    ).body as FeeHeadView;
    await admin
      .put('/fees/amounts', {
        academicYearId: s.yearId,
        amounts: [
          { feeHeadId: tuition.id, classLevelId: s.class6, amountPaisa: 100000 },
          { feeHeadId: tuition.id, classLevelId: s.class9, amountPaisa: 150000 },
        ],
      })
      .expect(200);
    await admin
      .put('/fees/settings', {
        duesFrom: `${s.months.previous}-01`,
        receiptSmsEnabled: false,
        sibling: null,
        receiptNote: null,
      })
      .expect(200);
    await admin
      .post('/accounts/setup/start', { booksStartDate: addDays(s.today, -40) })
      .expect(201);
    await admin.post('/donations/funds/defaults').expect(201);
    ids = chartIds(await accountsApi(h, s.tokens.admin).setup());
  });

  afterAll(async () => {
    await queue.resume();
    await h.close();
  });

  it('a fee payment waits, then posts once: cash in, fees and the fine as income', async () => {
    const receipt = await collect(s.students[2]!.id);
    const { principal, fine } = sums(receipt);
    expect(fine).toBeGreaterThan(0);
    const key = `fee-payment:${receipt.id}`;
    expect(await status()).toMatchObject({ waiting: 1, heldCount: 0 });

    // Two runs at once, then another: one voucher.
    await Promise.all([sync(), sync(s.tokens.owner)]);
    expect((await sync()).posted).toBe(0);
    const [v, ...more] = await posted(s.tenantId, key);
    expect(more).toEqual([]);
    expect(v).toMatchObject({ type: 'RECEIPT', createdById: null, status: 'ACTIVE' });
    expect(v!.voucherDate.toISOString().slice(0, 10)).toBe(s.today);
    expect(v!.narration).toContain(receipt.receiptNumber);
    expect(linesOf(v!)).toEqual([
      ['CASH', 'সাধারণ তহবিল', 'DEBIT', principal + fine],
      ['FEE_INCOME', 'সাধারণ তহবিল', 'CREDIT', principal],
      ['FINE_INCOME', 'সাধারণ তহবিল', 'CREDIT', fine],
    ]);
    expect(await postingRow(s.tenantId, key)).toMatchObject({ status: 'POSTED', voucherId: v!.id });
    expect(await status()).toMatchObject({ waiting: 0, heldCount: 0 });

    // The voucher says where it came from; only its source reverses it.
    const view = (await api(s.tokens.accountant).get(`/accounts/vouchers/${v!.id}`).expect(200))
      .body as VoucherView;
    expect(view).toMatchObject({ posted: true, sourceKey: key, createdBy: null });
    const refused = await api(s.tokens.admin)
      .post(`/accounts/vouchers/${v!.id}/void`, { reason: 'ভুল' })
      .expect(409);
    expect(refused.body.code).toBe('POSTED');
  });

  it('a void posts the reversal on its own day; a payment voided before posting never enters', async () => {
    const receipt = await collect(s.students[3]!.id, 50_000);
    await sync();
    const [original] = await posted(s.tenantId, `fee-payment:${receipt.id}`);
    await api(s.tokens.admin)
      .post(`/fees/payments/${receipt.id}/void`, { reason: 'ভুল টাকা লেখা হয়েছিল' })
      .expect(200);
    expect((await status()).waiting).toBe(1);
    await sync();
    const [reversal] = await posted(s.tenantId, `fee-payment-void:${receipt.id}`);
    expect(reversal).toMatchObject({ type: 'PAYMENT', reversesId: original!.id });
    expect(reversal!.voucherDate.toISOString().slice(0, 10)).toBe(s.today);
    expect(linesOf(reversal!)).toEqual(
      linesOf(original!).map(([a, f, side, n]) => [a, f, side === 'DEBIT' ? 'CREDIT' : 'DEBIT', n]),
    );

    // Paid and voided before any run: neither enters the books.
    const quick = await collect(s.students[3]!.id, 20_000);
    await api(s.tokens.admin)
      .post(`/fees/payments/${quick.id}/void`, { reason: 'দুবার লেখা হয়েছিল' })
      .expect(200);
    await sync();
    for (const key of [`fee-payment:${quick.id}`, `fee-payment-void:${quick.id}`]) {
      expect(await posted(s.tenantId, key)).toEqual([]);
      expect(await postingRow(s.tenantId, key)).toMatchObject({
        status: 'SKIPPED',
        reason: 'VOIDED',
      });
    }
    expect(await status()).toMatchObject({ waiting: 0, heldCount: 0 });
  });

  it('maps: defaults first; a fee head and a method moved; checked; OWNER/ADMIN only', async () => {
    const before = await maps();
    expect(before.methods.find((m) => m.method === 'CASH')).toEqual({
      method: 'CASH',
      accountId: ids.acc.CASH,
      isDefault: true,
    });
    expect(before.methods.find((m) => m.method === 'BKASH')!.accountId).toBe(ids.acc.MOBILE);
    expect(before.feeHeads.find((f) => f.feeHeadId === tuition.id)).toMatchObject({
      accountId: ids.acc.FEE_INCOME,
      fundId: ids.fund['সাধারণ তহবিল'],
      isDefault: true,
    });
    expect(before.fines).toMatchObject({ accountId: ids.acc.FINE_INCOME, isDefault: true });
    const zakat = before.donationFunds.find((f) => f.nameBn === 'যাকাত তহবিল')!;
    expect(zakat).toMatchObject({
      restricted: true,
      accountId: ids.acc.DONATION_ZAKAT,
      payoutAccountId: ids.acc.HELP_PAID,
      fundId: null,
    });

    const cashToBank = { kind: 'METHOD', method: 'CASH', accountId: ids.acc.BANK };
    await api(s.tokens.accountant).put('/accounts/postings/maps', cashToBank).expect(403);
    await api(s.tokens.teacher).get('/accounts/postings/maps').expect(403);
    const wrong = await api(s.tokens.admin)
      .put('/accounts/postings/maps', { ...cashToBank, accountId: ids.acc.FEE_INCOME })
      .expect(422);
    expect(wrong.body.code).toBe('MAP_ACCOUNT');
    await api(s.tokens.admin)
      .put('/accounts/postings/maps', { kind: 'METHOD', method: 'GOLD', accountId: ids.acc.BANK })
      .expect(400);

    const building = (
      (
        await api(s.tokens.admin)
          .post('/accounts/funds', { nameBn: 'ভবন তহবিল', restricted: false, sortOrder: 5 })
          .expect(201)
      ).body as { id: string; nameBn: string }[]
    ).find((f) => f.nameBn === 'ভবন তহবিল')!.id;
    await api(s.tokens.admin).put('/accounts/postings/maps', cashToBank).expect(200);
    const after = (
      await api(s.tokens.owner)
        .put('/accounts/postings/maps', {
          kind: 'FEE_HEAD',
          feeHeadId: tuition.id,
          accountId: ids.acc.OTHER_INCOME,
          fundId: building,
        })
        .expect(200)
    ).body as PostingMapsView;
    expect(after.feeHeads.find((f) => f.feeHeadId === tuition.id)).toMatchObject({
      accountId: ids.acc.OTHER_INCOME,
      fundId: building,
      isDefault: false,
    });

    const receipt = await collect(s.students[0]!.id);
    const { principal, fine } = sums(receipt);
    await sync();
    const [v] = await posted(s.tenantId, `fee-payment:${receipt.id}`);
    expect(linesOf(v!)).toEqual([
      ['BANK', 'ভবন তহবিল', 'DEBIT', principal],
      ['OTHER_INCOME', 'ভবন তহবিল', 'CREDIT', principal],
      ['BANK', 'সাধারণ তহবিল', 'DEBIT', fine],
      ['FINE_INCOME', 'সাধারণ তহবিল', 'CREDIT', fine],
    ]);
    // Back to the defaults' accounts for the tests below.
    await api(s.tokens.admin)
      .put('/accounts/postings/maps', { ...cashToBank, accountId: ids.acc.CASH })
      .expect(200);
  });

  it('donations: each fund gets its fund in the books; a payout; a transfer and its reversal', async () => {
    const d = donationsApi(h, s.tokens.accountant);
    const zakat = await d.fund('Z');
    const general = await d.fund('G');
    const z = await d.donate(zakat.id, 50_000);
    const g = await d.donate(general.id, 30_000);
    await sync();

    const setup = await accountsApi(h, s.tokens.accountant).setup();
    expect(setup.funds.find((f) => f.nameBn === 'যাকাত তহবিল')).toMatchObject({
      restricted: true,
      moneyPaisa: 50_000,
    });
    expect(setup.funds.find((f) => f.nameBn === 'সাধারণ দান')).toMatchObject({
      restricted: false,
      moneyPaisa: 30_000,
    });
    const [zv] = await posted(s.tenantId, `donation:${z.id}`);
    expect(linesOf(zv!)).toEqual([
      ['CASH', 'যাকাত তহবিল', 'DEBIT', 50_000],
      ['DONATION_ZAKAT', 'যাকাত তহবিল', 'CREDIT', 50_000],
    ]);
    const [gv] = await posted(s.tenantId, `donation:${g.id}`);
    expect(linesOf(gv!)[1]).toEqual(['DONATION_GENERAL', 'সাধারণ দান', 'CREDIT', 30_000]);
    const linked = (await maps()).donationFunds.find((f) => f.donationFundId === zakat.id)!;
    expect(linked.fundId).toBe(setup.funds.find((f) => f.nameBn === 'যাকাত তহবিল')!.id);
    // A donation fund's fund never changes.
    const fixed = await api(s.tokens.admin)
      .put('/accounts/postings/maps', {
        kind: 'DONATION_FUND',
        donationFundId: zakat.id,
        accountId: ids.acc.DONATION_ZAKAT,
        payoutAccountId: ids.acc.HELP_PAID,
        fundId: ids.fund['সাধারণ তহবিল'],
      })
      .expect(409);
    expect(fixed.body.code).toBe('LINK_FIXED');

    const paid = await donationsApi(h, s.tokens.admin).disburse(zakat.id, 20_000, {
      beneficiaryName: 'বিধবা রহিমা খাতুন',
    });
    await sync();
    const [pv] = await posted(s.tenantId, `donation-disbursement:${paid.id}`);
    expect(linesOf(pv!)).toEqual([
      ['HELP_PAID', 'যাকাত তহবিল', 'DEBIT', 20_000],
      ['CASH', 'যাকাত তহবিল', 'CREDIT', 20_000],
    ]);

    const moved = await donationsApi(h, s.tokens.admin).transfer(general.id, zakat.id, 10_000);
    await sync();
    const [tv] = await posted(s.tenantId, `donation-transfer:${moved.id}`);
    expect(tv).toMatchObject({ type: 'JOURNAL', purpose: 'FUND_TRANSFER' });
    expect(await money('যাকাত তহবিল')).toBe(40_000);
    expect(await money('সাধারণ দান')).toBe(20_000);

    // Its void takes the money back out of zakat (a reversal, so not a transfer out).
    await api(s.tokens.admin)
      .post(`/donations/transfers/${moved.id}/void`, { reason: 'ভুল স্থানান্তর' })
      .expect(200);
    await sync();
    const [back] = await posted(s.tenantId, `donation-transfer-void:${moved.id}`);
    expect(back).toMatchObject({ purpose: 'FUND_TRANSFER', reversesId: tv!.id });
    expect(await money('যাকাত তহবিল')).toBe(30_000);
    expect(await money('সাধারণ দান')).toBe(30_000);
    expect(await status()).toMatchObject({ waiting: 0, heldCount: 0 });
  });

  it('held: a fund’s money would go below zero; posted once money comes', async () => {
    const books = accountsApi(h, s.tokens.accountant);
    const fund = (await books.setup()).funds.find((f) => f.nameBn === 'সাধারণ দান')!.id;
    // The accountant spends the fund's money in the books by hand.
    await books.voucher('PAYMENT', s.today, [
      dr(ids.acc.FOOD!, fund, 30_000),
      cr(ids.acc.CASH!, fund, 30_000),
    ]);
    const d = donationsApi(h, s.tokens.accountant);
    const paid = await donationsApi(h, s.tokens.admin).disburse((await d.fund('G')).id, 5_000);
    const run = await sync();
    expect(run.newlyHeld).toBe(1);
    expect(run.heldCount).toBe(1);
    expect(run.held[0]).toMatchObject({
      source: 'donation-disbursement',
      sourceId: paid.id,
      reason: 'FUND_BALANCE_LOW',
      amountPaisa: 5_000,
      eventDay: s.today,
    });
    // The fees and donations writes go on regardless.
    await d.donate((await d.fund('L')).id, 1_000);

    await books.voucher('RECEIPT', s.today, [
      dr(ids.acc.CASH!, fund, 5_000),
      cr(ids.acc.OTHER_INCOME!, fund, 5_000),
    ]);
    await sync();
    expect(await posted(s.tenantId, `donation-disbursement:${paid.id}`)).toHaveLength(1);
    expect(await status()).toMatchObject({ waiting: 0, heldCount: 0 });
    expect(await money('সাধারণ দান')).toBe(0);
  });

  it('held: on or before the lock date; posted when the owner moves it back', async () => {
    const yesterday = addDays(s.today, -1);
    // A donation of yesterday's date, not yet posted (as if the posting had lagged).
    const donationId = await withTenant(h.prisma, s.tenantId, async (tx) => {
      const fund = await tx.donationFund.findFirstOrThrow({ where: { receiptPrefix: 'G' } });
      const year = Number(yesterday.slice(0, 4));
      const [counter] = await tx.$queryRaw<{ seq: number }[]>`
        INSERT INTO donation_receipt_counters (id, tenant_id, fund_id, year, next_value, updated_at)
        VALUES (gen_random_uuid(), app_current_tenant_id(), ${fund.id}::uuid, ${year}, 2, now())
        ON CONFLICT (tenant_id, fund_id, year)
          DO UPDATE SET next_value = donation_receipt_counters.next_value + 1, updated_at = now()
        RETURNING next_value - 1 AS seq`;
      const row = await tx.donation.create({
        data: {
          tenantId: s.tenantId,
          fundId: fund.id,
          amountPaisa: 7_000,
          method: 'CASH',
          receivedOn: new Date(`${yesterday}T00:00:00Z`),
          receiptYear: year,
          receiptNo: Number(counter!.seq),
          collectedById: s.userIds.accountant,
          clientRequestId: randomUUID(),
        },
      });
      return row.id;
    });
    await api(s.tokens.owner).patch('/accounts/setup', { lockDate: yesterday }).expect(200);
    const run = await sync();
    expect(run.held).toEqual([
      expect.objectContaining({ sourceId: donationId, reason: 'LOCKED', eventDay: yesterday }),
    ]);
    await api(s.tokens.owner).patch('/accounts/setup', { lockDate: null }).expect(200);
    await sync();
    const [v] = await posted(s.tenantId, `donation:${donationId}`);
    expect(v!.voucherDate.toISOString().slice(0, 10)).toBe(yesterday);
    expect(await postingRow(s.tenantId, `donation:${donationId}`)).toMatchObject({
      status: 'POSTED',
      reason: null,
    });
  });

  it('a report posts what waits first', async () => {
    const d = donationsApi(h, s.tokens.accountant);
    const r = await d.donate((await d.fund('G')).id, 1_500);
    expect((await status()).waiting).toBe(1);
    const day = (
      await api(s.tokens.accountant)
        .get(`/accounts/reports/day-book?date=${s.today}&locale=bn`)
        .expect(200)
    ).body as DayBook;
    expect(day.vouchers.some((v) => v.sourceKey === `donation:${r.id}`)).toBe(true);
    expect(day.debitPaisa).toBe(day.creditPaisa);
    expect((await status()).waiting).toBe(0);
  });

  it('roles; books not started; another institute’s money is never posted here', async () => {
    await api(s.tokens.teacher).get('/accounts/postings').expect(403);
    await api(s.tokens.teacher).post('/accounts/postings/sync').expect(403);
    await api(s.tokens.guardian).get('/accounts/postings').expect(403);

    const other = await donationsSchool(h, { modules: ['DONATIONS', 'ACCOUNTS'] });
    const o = api(other.tokens.admin);
    await o.post('/donations/funds/defaults').expect(201);
    const od = donationsApi(h, other.tokens.accountant);
    const gift = await od.donate((await od.fund('G')).id, 2_500);
    // Not started: nothing to post, nothing waits.
    const before = (await o.post('/accounts/postings/sync').expect(200)).body as PostingRunView;
    expect(before).toMatchObject({ waiting: 0, posted: 0, heldCount: 0 });
    expect(await posted(other.tenantId, `donation:${gift.id}`)).toEqual([]);
    // Started (from yesterday): today's donation posts in its own books only.
    await o.post('/accounts/setup/start', { booksStartDate: addDays(other.today, -1) }).expect(201);
    expect(
      ((await o.get('/accounts/postings').expect(200)).body as PostingStatusView).waiting,
    ).toBe(1);
    await o.post('/accounts/postings/sync').expect(200);
    expect(await posted(other.tenantId, `donation:${gift.id}`)).toHaveLength(1);
    expect(await posted(s.tenantId, `donation:${gift.id}`)).toEqual([]);
  });

  it('after commit, the queue posts a donation on its own', async () => {
    await queue.resume();
    const d = donationsApi(h, s.tokens.accountant);
    const r = await d.donate((await d.fund('G')).id, 2_000);
    await vi.waitFor(
      async () => expect(await posted(s.tenantId, `donation:${r.id}`)).toHaveLength(1),
      { timeout: 20_000, interval: 500 },
    );
  });
});
