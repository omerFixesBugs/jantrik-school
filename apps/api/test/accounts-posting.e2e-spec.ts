import { randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  type DayBook,
  type DonationFundView,
  type FeeHeadView,
  type FeeLedger,
  type FeeReceipt,
  type PostingMapsView,
  type PostingRunView,
  type PostingStatusView,
  type VoucherView,
  voucherNumber,
} from '@jantrik/shared';
import type { Job, Queue } from 'bullmq';
import {
  ACCOUNTS_POSTING_QUEUE,
  AccountsPostingProcessor,
  NIGHTLY_RUN,
  POSTING_HELD_JOB,
  POSTING_SYNC_JOB,
} from '../src/accounts/accounts-posting.processor.js';
import { AccountsPostingService } from '../src/accounts/accounts-posting.service.js';
import { AccountsService, type VoucherToWrite } from '../src/accounts/accounts.service.js';
import { TenantJobRunner } from '../src/tenancy/tenant-job-runner.service.js';
import { accountsApi, chartIds, cr, dr } from './support/accounts.js';
import { donationsApi, donationsSchool, type DonationsSchool } from './support/donations.js';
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
  /**
   * A donation of `day` written straight in its table (as the API writes it, but on another day:
   * the API writes today's only), not yet posted.
   */
  const donationOn = (
    tenantId: string,
    prefix: string,
    day: string,
    amountPaisa: number,
    collectedById: string,
    createdAt?: Date,
  ) =>
    withTenant(h.prisma, tenantId, async (tx) => {
      const fund = await tx.donationFund.findFirstOrThrow({ where: { receiptPrefix: prefix } });
      const year = Number(day.slice(0, 4));
      const [counter] = await tx.$queryRaw<{ seq: number }[]>`
        INSERT INTO donation_receipt_counters (id, tenant_id, fund_id, year, next_value, updated_at)
        VALUES (gen_random_uuid(), app_current_tenant_id(), ${fund.id}::uuid, ${year}, 2, now())
        ON CONFLICT (tenant_id, fund_id, year)
          DO UPDATE SET next_value = donation_receipt_counters.next_value + 1, updated_at = now()
        RETURNING next_value - 1 AS seq`;
      const row = await tx.donation.create({
        data: {
          tenantId,
          fundId: fund.id,
          amountPaisa,
          method: 'CASH',
          receivedOn: new Date(`${day}T00:00:00Z`),
          receiptYear: year,
          receiptNo: Number(counter!.seq),
          collectedById,
          clientRequestId: randomUUID(),
          ...(createdAt ? { createdAt } : {}),
        },
      });
      return row.id;
    });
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

  // ──────────────────────── Review round 1 of #80 ────────────────────────

  it('a restricted donation fund’s money stays restricted: restricted later, its books fund follows; never General', async () => {
    const admin = api(s.tokens.admin);
    const building = (
      await admin
        .post('/donations/funds', {
          kind: 'CONSTRUCTION',
          nameBn: 'ভবন নির্মাণ',
          receiptPrefix: 'BN',
          restricted: false,
        })
        .expect(201)
    ).body as DonationFundView;
    const d = donationsApi(h, s.tokens.accountant);
    await d.donate(building.id, 8_000);
    await sync();
    const booksFund = async () =>
      (await accountsApi(h, s.tokens.accountant).setup()).funds.find(
        (f) => f.nameBn === 'ভবন নির্মাণ',
      )!;
    expect(await booksFund()).toMatchObject({ restricted: false, moneyPaisa: 8_000 });

    // The donations side restricts the fund later: its next posting restricts the books fund.
    await admin.patch(`/donations/funds/${building.id}`, { restricted: true }).expect(200);
    const later = await d.donate(building.id, 2_000);
    await sync();
    expect(await posted(s.tenantId, `donation:${later.id}`)).toHaveLength(1);
    const fund = await booksFund();
    expect(fund).toMatchObject({ restricted: true, moneyPaisa: 10_000 });
    // So no hand-made transfer takes its money out.
    const out = await api(s.tokens.accountant)
      .post('/accounts/fund-transfers', {
        fromFundId: fund.id,
        toFundId: ids.fund['সাধারণ তহবিল'],
        fromAccountId: ids.acc.CASH,
        toAccountId: ids.acc.CASH,
        amountPaisa: 1_000,
        date: s.today,
        narration: 'ভবনের টাকা সাধারণে',
        clientRequestId: randomUUID(),
      })
      .expect(409);
    expect(out.body.code).toBe('FUND_RESTRICTED');

    // A donation fund is never linked to the General fund ...
    const help = (
      await admin
        .post('/donations/funds', {
          kind: 'SADAQAH',
          nameBn: 'বিশেষ সাহায্য',
          receiptPrefix: 'BS',
          restricted: true,
        })
        .expect(201)
    ).body as DonationFundView;
    const general = await admin
      .put('/accounts/postings/maps', {
        kind: 'DONATION_FUND',
        donationFundId: help.id,
        accountId: ids.acc.DONATION_GENERAL,
        payoutAccountId: ids.acc.HELP_PAID,
        fundId: ids.fund['সাধারণ তহবিল'],
      })
      .expect(422);
    expect(general.body.code).toBe('MAP_GENERAL');
    // ... and a link to it made some other way holds the restricted money (MAPPING).
    await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.accountsPostingMap.create({
        data: {
          tenantId: s.tenantId,
          kind: 'DONATION_FUND',
          donationFundId: help.id,
          accountId: ids.acc.DONATION_GENERAL!,
          payoutAccountId: ids.acc.HELP_PAID!,
          fundId: ids.fund['সাধারণ তহবিল']!,
        },
      }),
    );
    const gift = await d.donate(help.id, 3_000);
    const run = await sync();
    expect(run.held).toContainEqual(
      expect.objectContaining({ sourceId: gift.id, reason: 'MAPPING' }),
    );
    expect(await posted(s.tenantId, `donation:${gift.id}`)).toEqual([]);
    // (Voided, so it leaves the banner for the tests below.)
    await admin
      .post(`/donations/receipts/${gift.id}/void`, { reason: 'ভুল ফান্ডে লেখা' })
      .expect(200);
    await sync();
    expect(await postingRow(s.tenantId, `donation:${gift.id}`)).toMatchObject({
      status: 'SKIPPED',
      reason: 'VOIDED',
    });

    // A fund in the books holds a donation fund's money or fees, never both.
    const mixed = await admin
      .put('/accounts/postings/maps', {
        kind: 'FEE_HEAD',
        feeHeadId: tuition.id,
        accountId: ids.acc.FEE_INCOME,
        fundId: fund.id,
      })
      .expect(409);
    expect(mixed.body.code).toBe('FUND_MIXED');
    const fines = await admin
      .put('/accounts/postings/maps', {
        kind: 'FEE_FINES',
        accountId: ids.acc.FINE_INCOME,
        fundId: fund.id,
      })
      .expect(409);
    expect(fines.body.code).toBe('FUND_MIXED');
  });

  it('a void after the books’ start of money from before it posts a reversal from today’s maps, noted', async () => {
    const d = donationsApi(h, s.tokens.accountant);
    // Money in the books fund of the general donations (so the reversal has money to take back).
    await d.donate((await d.fund('G')).id, 5_000);
    await sync();
    const before = addDays(s.today, -41); // the books start 40 days ago
    const bounced = await donationOn(s.tenantId, 'G', before, 3_000, s.userIds.accountant);
    await sync();
    // Before the start: not the books' (the opening balances hold it).
    expect(await posted(s.tenantId, `donation:${bounced}`)).toEqual([]);
    // The cheque bounces today: the money really leaves after the start.
    await api(s.tokens.admin)
      .post(`/donations/receipts/${bounced}/void`, { reason: 'চেক ফেরত এসেছে' })
      .expect(200);
    expect((await status()).waiting).toBe(1);
    await sync();
    const [v, ...more] = await posted(s.tenantId, `donation-void:${bounced}`);
    expect(more).toEqual([]);
    expect(v).toMatchObject({ type: 'PAYMENT', reversesId: null, status: 'ACTIVE' });
    expect(v!.voucherDate.toISOString().slice(0, 10)).toBe(s.today);
    expect(v!.narration).toContain('খাতা শুরুর আগের');
    // The donation's lines as they would be posted today, every side swapped.
    expect(linesOf(v!)).toEqual([
      ['CASH', 'সাধারণ দান', 'CREDIT', 3_000],
      ['DONATION_GENERAL', 'সাধারণ দান', 'DEBIT', 3_000],
    ]);
    const after = await status();
    expect(after).toMatchObject({ waiting: 0 });
    expect(after.preStartVoids).toContainEqual(
      expect.objectContaining({
        sourceKey: `donation-void:${bounced}`,
        source: 'donation-void',
        sourceId: bounced,
        eventDay: s.today,
        originalDay: before,
        amountPaisa: 3_000,
        voucherId: v!.id,
      }),
    );
  });

  it('a donation’s void and a payout’s void post their reversals; a void of a held event skips both', async () => {
    const d = donationsApi(h, s.tokens.accountant);
    const general = await d.fund('G');
    const gift = await d.donate(general.id, 4_000);
    await sync();
    const [gv] = await posted(s.tenantId, `donation:${gift.id}`);
    await api(s.tokens.admin)
      .post(`/donations/receipts/${gift.id}/void`, { reason: 'ভুল ফান্ডে লেখা' })
      .expect(200);
    const payout = await donationsApi(h, s.tokens.admin).disburse(general.id, 1_000);
    await sync();
    const [pv] = await posted(s.tenantId, `donation-disbursement:${payout.id}`);
    await api(s.tokens.admin)
      .post(`/donations/disbursements/${payout.id}/void`, { reason: 'টাকা দেওয়া হয়নি' })
      .expect(200);
    await sync();
    const swap = (v: Posted) =>
      linesOf(v).map(([a, f, side, n]) => [a, f, side === 'DEBIT' ? 'CREDIT' : 'DEBIT', n]);
    const [gBack] = await posted(s.tenantId, `donation-void:${gift.id}`);
    expect(gBack).toMatchObject({ type: 'PAYMENT', reversesId: gv!.id });
    expect(linesOf(gBack!)).toEqual(swap(gv!));
    const [pBack] = await posted(s.tenantId, `donation-disbursement-void:${payout.id}`);
    expect(pBack).toMatchObject({ type: 'RECEIPT', reversesId: pv!.id });
    expect(linesOf(pBack!)).toEqual(swap(pv!));

    // Held (yesterday is locked), then voided: neither enters the books, nothing stays held.
    const yesterday = addDays(s.today, -1);
    const late = await donationOn(s.tenantId, 'G', yesterday, 6_000, s.userIds.accountant);
    await api(s.tokens.owner).patch('/accounts/setup', { lockDate: yesterday }).expect(200);
    try {
      expect((await sync()).held).toContainEqual(
        expect.objectContaining({ sourceId: late, reason: 'LOCKED' }),
      );
      await api(s.tokens.admin)
        .post(`/donations/receipts/${late}/void`, { reason: 'দুবার লেখা হয়েছিল' })
        .expect(200);
      await sync();
      for (const key of [`donation:${late}`, `donation-void:${late}`]) {
        expect(await postingRow(s.tenantId, key)).toMatchObject({
          status: 'SKIPPED',
          reason: 'VOIDED',
        });
      }
      expect((await status()).held.some((x) => x.sourceId === late)).toBe(false);
    } finally {
      await api(s.tokens.owner).patch('/accounts/setup', { lockDate: null }).expect(200);
    }
  });

  it('a bKash payment verified by staff posts into mobile money', async () => {
    const bkash = (
      await api(s.tokens.owner)
        .post('/fees/mobile-accounts', { method: 'BKASH', phone: '01711000951', kind: 'PERSONAL' })
        .expect(201)
    ).body as { id: string };
    const student = s.students[1]!.id;
    const due = (await ledger(student)).dues.find(
      (x) => x.status === 'OPEN' && x.balance.total > 0,
    )!;
    const submission = (
      await api(s.tokens.accountant)
        .post('/fees/submissions', {
          studentId: student,
          method: 'BKASH',
          accountId: bkash.id,
          amountPaisa: 10_000,
          trxId: `BK${randomUUID().slice(0, 8).toUpperCase()}`,
          senderPhone: '01811222333',
          dueIds: [due.id],
          clientRequestId: randomUUID(),
        })
        .expect(201)
    ).body as { id: string };
    const receipt = (
      await api(s.tokens.accountant)
        .post(`/fees/submissions/${submission.id}/verify`, { clientRequestId: randomUUID() })
        .expect(200)
    ).body as FeeReceipt;
    expect(receipt).toMatchObject({ channel: 'MOBILE_MANUAL', method: 'BKASH' });
    await sync();
    const [v] = await posted(s.tenantId, `fee-payment:${receipt.id}`);
    const debits = linesOf(v!).filter(([, , side]) => side === 'DEBIT');
    expect(debits.every(([account]) => account === 'MOBILE')).toBe(true);
    expect(debits.reduce((t, [, , , n]) => t + Number(n), 0)).toBe(10_000);
  });

  it('the observer never fails a payment; nothing is queued for an institute without ACCOUNTS', async () => {
    const processor = h.app.get(AccountsPostingProcessor);
    const broken = vi.spyOn(processor, 'enqueue').mockImplementation(() => {
      throw new Error('redis is down');
    });
    try {
      const receipt = await collect(s.students[1]!.id, 5_000);
      expect(receipt.amountPaisa).toBe(5_000);
    } finally {
      broken.mockRestore();
    }
    const queued = vi.spyOn(processor, 'enqueue');
    try {
      const plain = await donationsSchool(h, { modules: ['DONATIONS'] });
      await api(plain.tokens.admin).post('/donations/funds/defaults').expect(201);
      const pd = donationsApi(h, plain.tokens.accountant);
      await pd.donate((await pd.fund('G')).id, 1_000);
      const d = donationsApi(h, s.tokens.accountant);
      await d.donate((await d.fund('G')).id, 1_000);
      await vi.waitFor(() => expect(queued).toHaveBeenCalledWith(s.tenantId), { timeout: 5_000 });
      expect(queued).not.toHaveBeenCalledWith(plain.tenantId);
    } finally {
      queued.mockRestore();
    }
    await sync();
  });

  it('a report posts first, as no one, outside its transaction; its answer carries the status', async () => {
    const admin = api(s.tokens.admin);
    const hides = (
      await admin
        .post('/donations/funds', {
          kind: 'HIDES',
          nameBn: 'চামড়া বিক্রি',
          receiptPrefix: 'CB',
          restricted: false,
        })
        .expect(201)
    ).body as DonationFundView;
    const d = donationsApi(h, s.tokens.accountant);
    const r = await d.donate(hides.id, 2_500);
    const day = (
      await api(s.tokens.accountant)
        .get(`/accounts/reports/day-book?date=${s.today}&locale=bn`)
        .expect(200)
    ).body as DayBook & { posting: PostingStatusView };
    expect(day.vouchers.some((v) => v.sourceKey === `donation:${r.id}`)).toBe(true);
    expect(day.posting).toMatchObject({ waiting: 0 });
    // The books fund made for it at that posting is nobody's doing: no person in its audit entry.
    const [made] = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { entity: 'account_fund', action: 'CREATE' },
        orderBy: { createdAt: 'desc' },
        take: 1,
      }),
    );
    expect(made).toMatchObject({ actorUserId: null });
    expect(made!.newValues).toMatchObject({ nameBn: 'চামড়া বিক্রি', donationFundId: hides.id });
  });

  // ──────────────────────── Review round 2 of #80 ────────────────────────

  it('the observer never holds up a payment’s answer: the queueing after commit is not waited for', async () => {
    const processor = h.app.get(AccountsPostingProcessor);
    // The check before queueing takes 6 s here: the donation's answer does not wait for it.
    const slow = vi
      .spyOn(
        processor as unknown as { enqueueIfOn: (...args: unknown[]) => Promise<void> },
        'enqueueIfOn',
      )
      .mockImplementation(() => new Promise<void>((resolve) => setTimeout(resolve, 6_000)));
    try {
      const d = donationsApi(h, s.tokens.accountant);
      const fund = (await d.fund('G')).id;
      const answered = d.donate(fund, 1_000);
      const waited = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('the answer waited for the queue')), 4_000).unref(),
      );
      await Promise.race([answered, waited]);
      expect(slow).toHaveBeenCalled();
    } finally {
      slow.mockRestore();
    }
    await sync();
  });

  /** An institute of its own: books started 10 days ago, the default donation funds. */
  const ownBooks = async () => {
    const o = await donationsSchool(h, { modules: ['DONATIONS', 'ACCOUNTS'] });
    await api(o.tokens.admin).post('/donations/funds/defaults').expect(201);
    await api(o.tokens.admin)
      .post('/accounts/setup/start', { booksStartDate: addDays(o.today, -10) })
      .expect(201);
    return o;
  };
  const runJob = (name: string, tenantId: string) =>
    h.app
      .get(AccountsPostingProcessor)
      .process({ name, data: { tenantId } } as Job<{ tenantId: string }>);

  it('cash would go below zero: held (BOOK_LOW), shown with a report; an ordinary posting job leaves it alone, a hand-made change tries it again', async () => {
    const o = await ownBooks();
    const d = donationsApi(h, o.tokens.accountant);
    const general = await d.fund('G');
    // The fund's money came by bank: the fund has money, cash in hand has none.
    await d.donate(general.id, 10_000, { method: 'BANK' });
    const payout = await donationsApi(h, o.tokens.admin).disburse(general.id, 4_000);
    const report = (
      await api(o.tokens.accountant)
        .get(`/accounts/reports/day-book?date=${o.today}&locale=bn`)
        .expect(200)
    ).body as DayBook & { posting: PostingStatusView };
    expect(report.posting.held).toEqual([
      expect.objectContaining({
        source: 'donation-disbursement',
        sourceId: payout.id,
        reason: 'BOOK_LOW',
        amountPaisa: 4_000,
      }),
    ]);

    const processor = h.app.get(AccountsPostingProcessor);
    const heldRuns = vi.spyOn(processor, 'enqueueHeld').mockImplementation(() => undefined);
    try {
      // Cash comes with an ordinary donation: the job that posts it does not try the held payout,
      // nor does a report's short run, and neither asks for a run of the held ones.
      const cash = await d.donate(general.id, 5_000);
      await runJob(POSTING_SYNC_JOB, o.tenantId);
      expect(await posted(o.tenantId, `donation:${cash.id}`)).toHaveLength(1);
      await api(o.tokens.accountant).get('/accounts/overview').expect(200);
      expect(await postingRow(o.tenantId, `donation-disbursement:${payout.id}`)).toMatchObject({
        status: 'HELD',
        reason: 'BOOK_LOW',
      });
      expect(heldRuns).not.toHaveBeenCalled();

      // A hand-made change to the books (a voucher) asks for one, after its commit.
      const books = accountsApi(h, o.tokens.accountant);
      const own = chartIds(await accountsApi(h, o.tokens.admin).setup());
      await books.voucher('RECEIPT', o.today, [
        dr(own.acc.CASH!, own.fund['সাধারণ দান']!, 100),
        cr(own.acc.OTHER_INCOME!, own.fund['সাধারণ দান']!, 100),
      ]);
      await vi.waitFor(() => expect(heldRuns).toHaveBeenCalledWith(o.tenantId), {
        timeout: 5_000,
      });
    } finally {
      heldRuns.mockRestore();
    }
    await runJob(POSTING_HELD_JOB, o.tenantId);
    expect(await posted(o.tenantId, `donation-disbursement:${payout.id}`)).toHaveLength(1);
    expect(await postingRow(o.tenantId, `donation-disbursement:${payout.id}`)).toMatchObject({
      status: 'POSTED',
    });
  });

  it('“Post now” runs before its transaction, as no one; a transfer into a restricted fund from before the start, voided after it, is held as RESTRICTED', async () => {
    const o = await ownBooks();
    const admin = api(o.tokens.admin);
    const d = donationsApi(h, o.tokens.accountant);
    // The general donations hold 5 000, so 2 000 of them can have moved before the start.
    await d.donate((await d.fund('G')).id, 5_000);
    const before = addDays(o.today, -11);
    const moved = await withTenant(h.prisma, o.tenantId, async (tx) => {
      const from = await tx.donationFund.findFirstOrThrow({ where: { receiptPrefix: 'G' } });
      const to = await tx.donationFund.findFirstOrThrow({ where: { receiptPrefix: 'Z' } });
      const row = await tx.fundTransfer.create({
        data: {
          tenantId: o.tenantId,
          fromFundId: from.id,
          toFundId: to.id,
          amountPaisa: 2_000,
          transferredOn: new Date(`${before}T00:00:00Z`),
          reason: 'খাতা শুরুর আগের স্থানান্তর',
          recordedById: o.userIds.admin,
          clientRequestId: randomUUID(),
        },
      });
      return row.id;
    });
    await admin.post('/accounts/postings/sync').expect(200);
    // Before the start: not the books' (the opening balances hold it).
    expect(await posted(o.tenantId, `donation-transfer:${moved}`)).toEqual([]);
    // The books fund made at that run is nobody's doing: "Post now" ran as no one.
    const made = await withTenant(h.prisma, o.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity: 'account_fund', action: 'CREATE' } }),
    );
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ actorUserId: null });

    await admin
      .post(`/donations/transfers/${moved}/void`, { reason: 'ভুল স্থানান্তর' })
      .expect(200);
    const run = (await admin.post('/accounts/postings/sync').expect(200)).body as PostingRunView;
    expect(run.held).toEqual([
      expect.objectContaining({
        source: 'donation-transfer-void',
        sourceId: moved,
        reason: 'RESTRICTED',
      }),
    ]);
    expect(await posted(o.tenantId, `donation-transfer-void:${moved}`)).toEqual([]);
  });

  it('a long wait is read a page at a time: a short run posts the oldest and moves the cursor up to what is left; the waiting count stops at its bound', async () => {
    const o = await ownBooks();
    const ago = (min: number) => new Date(Date.now() - min * 60_000);
    // Five donations of the last hour, two of them written at the same moment.
    const times = [ago(60), ago(50), ago(50), ago(40), ago(30)];
    times[2] = times[1]!;
    const gifts: string[] = [];
    for (const at of times) {
      gifts.push(await donationOn(o.tenantId, 'G', o.today, 1_000, o.userIds.accountant, at));
    }
    const cursor = async () =>
      (await withTenant(h.prisma, o.tenantId, (tx) => tx.accountsSettings.findFirstOrThrow()))
        .postingCursor;
    const statusOf = async () =>
      (await api(o.tokens.accountant).get('/accounts/postings').expect(200))
        .body as PostingStatusView;
    expect(await statusOf()).toMatchObject({ waiting: 5, waitingMore: false });
    const posting = h.app.get(AccountsPostingService);
    const jobs = h.app.get(TenantJobRunner);
    expect(await jobs.run(o.tenantId, () => posting.status({ waitingMax: 3 }))).toMatchObject({
      waiting: 3,
      waitingMore: true,
    });

    // Pages of two, three events at most: the oldest three, and the cursor at the first left.
    expect(await posting.run(o.tenantId, { maxEvents: 3, pageSize: 2 })).toMatchObject({
      posted: 3,
      complete: false,
    });
    for (const id of gifts.slice(0, 3)) {
      expect(await posted(o.tenantId, `donation:${id}`)).toHaveLength(1);
    }
    expect(await cursor()).toEqual(times[3]);
    expect(await statusOf()).toMatchObject({ waiting: 2, waitingMore: false });
    expect(await posting.run(o.tenantId, { maxEvents: 3, pageSize: 2 })).toMatchObject({
      posted: 2,
      complete: true,
    });
    for (const id of gifts) expect(await posted(o.tenantId, `donation:${id}`)).toHaveLength(1);
    expect((await cursor())!.getTime()).toBeGreaterThan(times[4]!.getTime());
    expect(await statusOf()).toMatchObject({ waiting: 0, waitingMore: false });
  });

  it('a donation fund restricted later: its books fund is restricted under the ordered locks, so a hand-made write taking the funds in order never deadlocks with the posting', async () => {
    const o = await ownBooks();
    const admin = api(o.tokens.admin);
    const d = donationsApi(h, o.tokens.accountant);
    const general = await d.fund('G');
    const mosque = (
      await admin
        .post('/donations/funds', {
          kind: 'CONSTRUCTION',
          nameBn: 'মসজিদ নির্মাণ',
          receiptPrefix: 'MN',
          restricted: false,
        })
        .expect(201)
    ).body as DonationFundView;
    // Their books funds, made in this order (the general donations' first: the lower id).
    await d.donate(general.id, 6_000);
    await admin.post('/accounts/postings/sync').expect(200);
    await d.donate(mosque.id, 1_000);
    await admin.post('/accounts/postings/sync').expect(200);
    const funds = (await accountsApi(h, o.tokens.accountant).setup()).funds;
    const from = funds.find((f) => f.nameBn === 'সাধারণ দান')!.id;
    const to = funds.find((f) => f.nameBn === 'মসজিদ নির্মাণ')!.id;
    expect(from < to).toBe(true);
    await admin.patch(`/donations/funds/${mosque.id}`, { restricted: true }).expect(200);
    const moved = await donationsApi(h, o.tokens.admin).transfer(general.id, mosque.id, 2_000);

    // A hand-made write holds the first fund, then (a moment later) takes the second.
    const hand = withTenant(h.prisma, o.tenantId, async (tx) => {
      await tx.$queryRaw`SELECT 1 AS one FROM public.account_funds WHERE id = ${from}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT 1 AS one FROM pg_sleep(1.2)`;
      await tx.$queryRaw`SELECT 1 AS one FROM public.account_funds WHERE id = ${to}::uuid FOR UPDATE`;
      throw new Error('HAND_DONE');
    });
    await new Promise((r) => setTimeout(r, 200));
    const [handDone, run] = await Promise.allSettled([
      hand,
      admin.post('/accounts/postings/sync').expect(200),
    ]);
    expect(handDone).toMatchObject({
      status: 'rejected',
      reason: expect.objectContaining({ message: 'HAND_DONE' }),
    });
    expect(run.status).toBe('fulfilled');
    expect(await posted(o.tenantId, `donation-transfer:${moved.id}`)).toHaveLength(1);
    const after = (await accountsApi(h, o.tokens.accountant).setup()).funds;
    expect(after.find((f) => f.id === to)).toMatchObject({ restricted: true, moneyPaisa: 3_000 });
  });

  it('held events are tried again least recently tried first: events stuck on the lock date never starve a later one that can post', async () => {
    const o = await ownBooks();
    const d = donationsApi(h, o.tokens.accountant);
    const general = await d.fund('G');
    const yesterday = addDays(o.today, -1);
    // Three donations of yesterday, not posted yet; the owner then locks yesterday: held for good.
    const stuck: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      stuck.push(await donationOn(o.tenantId, 'G', yesterday, 1_000, o.userIds.accountant));
    }
    await api(o.tokens.owner).patch('/accounts/setup', { lockDate: yesterday }).expect(200);
    // Today's payout comes later and waits for cash (the fund's money came by bank).
    await d.donate(general.id, 10_000, { method: 'BANK' });
    const payout = await donationsApi(h, o.tokens.admin).disburse(general.id, 4_000);
    const posting = h.app.get(AccountsPostingService);
    expect(await posting.run(o.tenantId)).toMatchObject({ posted: 1, held: 4 });
    const payoutKey = `donation-disbursement:${payout.id}`;
    expect(await postingRow(o.tenantId, payoutKey)).toMatchObject({ reason: 'BOOK_LOW' });

    // Cash comes by hand: the payout can post now, and the stuck ones still cannot.
    const own = chartIds(await accountsApi(h, o.tokens.admin).setup());
    await accountsApi(h, o.tokens.accountant).voucher('RECEIPT', o.today, [
      dr(own.acc.CASH!, own.fund['সাধারণ দান']!, 4_000),
      cr(own.acc.OTHER_INCOME!, own.fund['সাধারণ দান']!, 4_000),
    ]);
    // Two held ones a run: a failed try moves an event to the back, so the payout's turn comes.
    for (let run = 0; run < 2; run += 1) await posting.run(o.tenantId, { heldMax: 2 });
    expect(await posted(o.tenantId, payoutKey)).toHaveLength(1);
    for (const id of stuck) {
      expect(await postingRow(o.tenantId, `donation:${id}`)).toMatchObject({
        status: 'HELD',
        reason: 'LOCKED',
      });
    }
  });

  it('a transfer out of a donation fund restricted after it was made is held as RESTRICTED, and stays held', async () => {
    const o = await ownBooks();
    const admin = api(o.tokens.admin);
    const d = donationsApi(h, o.tokens.accountant);
    const general = await d.fund('G');
    const mosque = (
      await admin
        .post('/donations/funds', {
          kind: 'CONSTRUCTION',
          nameBn: 'মসজিদ নির্মাণ',
          receiptPrefix: 'MN',
          restricted: false,
        })
        .expect(201)
    ).body as DonationFundView;
    await d.donate(mosque.id, 3_000);
    await admin.post('/accounts/postings/sync').expect(200);
    // Moved out while the fund was free; restricted before the move is posted.
    const moved = await donationsApi(h, o.tokens.admin).transfer(mosque.id, general.id, 1_000);
    await admin.patch(`/donations/funds/${mosque.id}`, { restricted: true }).expect(200);
    for (let run = 0; run < 2; run += 1) {
      const view = (await admin.post('/accounts/postings/sync').expect(200)).body as PostingRunView;
      expect(view.held).toEqual([
        expect.objectContaining({
          source: 'donation-transfer',
          sourceId: moved.id,
          reason: 'RESTRICTED',
        }),
      ]);
    }
    expect(await posted(o.tenantId, `donation-transfer:${moved.id}`)).toEqual([]);
  });

  it('vouchers of one type written together each take their number, in turn', async () => {
    const o = await ownBooks();
    const own = chartIds(await accountsApi(h, o.tokens.admin).setup());
    const general = own.fund['সাধারণ তহবিল']!;
    const receipt = (amountPaisa: number): VoucherToWrite => ({
      type: 'RECEIPT',
      purpose: 'ORDINARY',
      date: o.today,
      narration: 'একসাথে লেখা রসিদ',
      lines: [
        { accountId: own.acc.CASH!, fundId: general, side: 'DEBIT', amountPaisa },
        { accountId: own.acc.OTHER_INCOME!, fundId: general, side: 'CREDIT', amountPaisa },
      ],
      clientRequestId: randomUUID(),
      createdById: o.userIds.accountant,
    });
    const accounts = h.app.get(AccountsService);
    const written = await h.app
      .get(TenantJobRunner)
      .run(o.tenantId, () => accounts.writeVouchers([receipt(1_000), receipt(2_000)]));
    const rows = await withTenant(h.prisma, o.tenantId, (tx) =>
      tx.voucher.findMany({ where: { type: 'RECEIPT' }, orderBy: { number: 'asc' } }),
    );
    // The institute's first receipts: numbers 1 and 2, in the order given.
    expect(rows.map((r) => r.number)).toEqual([1, 2]);
    expect(written).toEqual(
      rows.map((r) => ({ id: r.id, number: voucherNumber('RECEIPT', r.year, r.number) })),
    );
  });

  describe('held events, the start and late commits (an institute of its own)', () => {
    let o: DonationsSchool;
    let posting: AccountsPostingService;
    const oStatus = async () =>
      (await api(o.tokens.accountant).get('/accounts/postings').expect(200))
        .body as PostingStatusView;

    beforeAll(async () => {
      o = await donationsSchool(h, { modules: ['DONATIONS', 'ACCOUNTS'] });
      await api(o.tokens.admin).post('/donations/funds/defaults').expect(201);
      await api(o.tokens.admin)
        .post('/accounts/setup/start', { booksStartDate: addDays(o.today, -10) })
        .expect(201);
      posting = h.app.get(AccountsPostingService);
    });

    it('new events go first; held ones are tried apart and never make a job run again', async () => {
      const yesterday = addDays(o.today, -1);
      const old = await donationOn(o.tenantId, 'G', yesterday, 2_000, o.userIds.accountant);
      await api(o.tokens.owner).patch('/accounts/setup', { lockDate: yesterday }).expect(200);
      try {
        expect(
          (await api(o.tokens.accountant).post('/accounts/postings/sync').expect(200)).body,
        ).toMatchObject({ heldCount: 1 });
        const d = donationsApi(h, o.tokens.accountant);
        const fresh = await d.donate((await d.fund('G')).id, 1_000);
        // One event only: the new one, not the held one written earlier.
        const r = await posting.run(o.tenantId, { maxEvents: 1 });
        expect(r).toMatchObject({ posted: 1, complete: true });
        expect(await posted(o.tenantId, `donation:${fresh.id}`)).toHaveLength(1);
        // A job with only held events left does not queue itself again.
        const processor = h.app.get(AccountsPostingProcessor);
        const again = vi.spyOn(processor, 'enqueue');
        try {
          await processor.process({
            name: POSTING_SYNC_JOB,
            data: { tenantId: o.tenantId },
          } as Job<{
            tenantId: string;
          }>);
          expect(again).not.toHaveBeenCalled();
        } finally {
          again.mockRestore();
        }
        expect(await oStatus()).toMatchObject({ waiting: 0, heldCount: 1 });
        expect(await postingRow(o.tenantId, `donation:${old}`)).toMatchObject({ status: 'HELD' });
      } finally {
        await api(o.tokens.owner).patch('/accounts/setup', { lockDate: null }).expect(200);
      }
      await api(o.tokens.accountant).post('/accounts/postings/sync').expect(200);
      expect(await oStatus()).toMatchObject({ waiting: 0, heldCount: 0 });
    });

    it('an event the cursor passed (a late commit) is counted as waiting and posted by the nightly run', async () => {
      const d = donationsApi(h, o.tokens.accountant);
      const late = await d.donate((await d.fund('G')).id, 1_200);
      // As if it had committed after a run moved the cursor past its time.
      await withTenant(
        h.prisma,
        o.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE accounts_settings SET posting_cursor = now() + interval '1 minute'`,
      );
      expect((await posting.run(o.tenantId)).posted).toBe(0);
      expect((await oStatus()).waiting).toBe(1);
      const night = await posting.run(o.tenantId, NIGHTLY_RUN);
      expect(night.posted).toBe(1);
      expect(await posted(o.tenantId, `donation:${late.id}`)).toHaveLength(1);
      expect((await oStatus()).waiting).toBe(0);
    });

    it('a held event dated before a later start is skipped (BEFORE_START), not left held', async () => {
      const fresh = await donationsSchool(h, { modules: ['DONATIONS', 'ACCOUNTS'] });
      const admin = api(fresh.tokens.admin);
      await admin.post('/donations/funds/defaults').expect(201);
      await admin
        .post('/accounts/setup/start', { booksStartDate: addDays(fresh.today, -10) })
        .expect(201);
      const day = addDays(fresh.today, -5);
      const gift = await donationOn(fresh.tenantId, 'G', day, 3_000, fresh.userIds.accountant);
      await api(fresh.tokens.owner)
        .patch('/accounts/setup', { lockDate: addDays(fresh.today, -1) })
        .expect(200);
      const first = (await admin.post('/accounts/postings/sync').expect(200))
        .body as PostingRunView;
      expect(first.held).toEqual([expect.objectContaining({ sourceId: gift, reason: 'LOCKED' })]);
      // Nothing is live yet, so the start may move: past the held donation's day.
      await api(fresh.tokens.owner)
        .patch('/accounts/setup', { booksStartDate: addDays(fresh.today, -2) })
        .expect(200);
      const after = (await admin.post('/accounts/postings/sync').expect(200))
        .body as PostingRunView;
      expect(after).toMatchObject({ heldCount: 0, waiting: 0 });
      expect(await postingRow(fresh.tenantId, `donation:${gift}`)).toMatchObject({
        status: 'SKIPPED',
        reason: 'BEFORE_START',
      });
    });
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
