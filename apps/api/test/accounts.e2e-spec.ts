import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  monthSoFar,
  voucherNumber,
  type AccountFundView,
  type AccountsOverview,
  type AccountsSetup,
  type BalanceSheetReport,
  type CashFlowReport,
  type DayBook,
  type FundsReport,
  type IncomeExpenseReport,
  type LedgerReport,
  type TrialBalanceReport,
  type VoucherView,
  type VouchersPage,
} from '@jantrik/shared';
import {
  accountsApi,
  accountsSchool,
  chartIds,
  cr,
  dr,
  type AccountsSchool,
} from './support/accounts.js';
import { AccountsStatementsService } from '../src/accounts/accounts-statements.service.js';
import { createHarness, type Harness } from './support/harness.js';
import { ownerClient } from './support/platform.js';

/**
 * The books (build program item 3a, docs/accounts.md) through the API: who may, starting the
 * books, the opening balances, every voucher type, fund transfers, voids, the lock date, and each
 * report's numbers on one known data set. The database's own rules are tested as jantrik_app in
 * packages/db (accounts-rls).
 *
 * Dates are relative to today (the books start 60 days ago), so the suite runs on any date.
 */
describe('accounts', () => {
  let h: Harness;
  let s: AccountsSchool;
  let owner: ReturnType<typeof accountsApi>;
  let admin: ReturnType<typeof accountsApi>;
  let accountant: ReturnType<typeof accountsApi>;
  let start: string;
  const D = (n: number) => addDays(start, n);
  const yearOf = (date: string) => Number(date.slice(0, 4));
  let acc: Record<string, string>;
  let group: Record<string, string>;
  let G: string; // the General fund
  let Z: string; // zakat, restricted
  let B: string; // building
  const v: Record<string, VoucherView> = {};

  const audit = (entity: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity }, orderBy: { createdAt: 'asc' } }),
    );

  beforeAll(async () => {
    h = await createHarness();
    s = await accountsSchool(h);
    owner = accountsApi(h, s.tokens.owner);
    admin = accountsApi(h, s.tokens.admin);
    accountant = accountsApi(h, s.tokens.accountant);
    start = addDays(s.today, -60);
  });

  afterAll(async () => {
    await h.close();
  });

  describe('who may', () => {
    it('teachers and guardians have no route; the module off is 403', async () => {
      for (const token of [s.tokens.teacher, s.tokens.guardian]) {
        const api = accountsApi(h, token);
        await api.get('/accounts/overview').expect(403);
        await api.get('/accounts/setup').expect(403);
        await api.post('/accounts/vouchers', {}).expect(403);
        await api.get(`/accounts/reports/day-book?date=${s.today}`).expect(403);
      }
      const off = await accountsSchool(h, { modules: [] });
      await accountsApi(h, off.tokens.owner).get('/accounts/overview').expect(403);
    });

    it('an accountant reads and enters, but never sets up, starts or voids', async () => {
      await accountant.get('/accounts/setup').expect(200);
      await accountant.post('/accounts/setup/start', { booksStartDate: start }).expect(403);
      await accountant
        .patch('/accounts/setup', { lockDate: null, updatedAt: new Date().toISOString() })
        .expect(403);
      await accountant.post('/accounts/funds', { nameBn: 'তহবিল', restricted: false }).expect(403);
      await accountant
        .post('/accounts/chart', { code: '9001', nameBn: 'হিসাব', kind: 'EXPENSE' })
        .expect(403);
      await accountant
        .put('/accounts/opening', { lines: [], clientRequestId: randomUUID() })
        .expect(403);
      await accountant
        .post(`/accounts/vouchers/${randomUUID()}/void`, { reason: 'ভুল এন্ট্রি' })
        .expect(403);
    });
  });

  describe('starting the books', () => {
    it('the chart and the General fund are there before the books start', async () => {
      const setup = await accountant.setup();
      expect(setup.settings).toBeNull();
      expect(setup.accounts).toHaveLength(26);
      expect(setup.groups).toHaveLength(11);
      expect(setup.funds.map((f) => [f.nameBn, f.isGeneral, f.moneyPaisa])).toEqual([
        ['সাধারণ তহবিল', true, 0],
      ]);
      const ids = chartIds(setup);
      acc = ids.acc;
      group = ids.group;
      G = ids.fund['সাধারণ তহবিল']!;
      const overview = (await accountant.get('/accounts/overview').expect(200))
        .body as AccountsOverview;
      expect(overview.settings).toBeNull();
    });

    it('nothing is entered before the start; never a start after today; once only', async () => {
      const r = await accountant.voucher(
        'RECEIPT',
        s.today,
        [dr(acc.CASH!, G, 100), cr(acc.FEE_INCOME!, G, 100)],
        {
          status: 409,
        },
      );
      expect(r.code).toBe('NOT_STARTED');
      const future = await admin
        .post('/accounts/setup/start', { booksStartDate: addDays(s.today, 1) })
        .expect(422);
      expect(future.body.code).toBe('FUTURE_DATE');
      const setup = (
        await admin.post('/accounts/setup/start', { booksStartDate: start }).expect(201)
      ).body as AccountsSetup;
      expect(setup.settings).toEqual({
        booksStartDate: start,
        lockDate: null,
        financialYearStartMonth: 7,
        updatedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
      });
      const again = await owner
        .post('/accounts/setup/start', { booksStartDate: start })
        .expect(409);
      expect(again.body.code).toBe('ALREADY_STARTED');
      expect((await audit('accounts_settings')).map((a) => a.action)).toEqual(['CREATE']);
    });

    it('funds: a restricted zakat fund and a building fund; names unique among open funds', async () => {
      const made = (
        await admin.post('/accounts/funds', { nameBn: 'যাকাত তহবিল', restricted: true }).expect(201)
      ).body as AccountFundView[];
      Z = made.find((f) => f.nameBn === 'যাকাত তহবিল')!.id;
      const more = (
        await admin
          .post('/accounts/funds', { nameBn: 'নির্মাণ তহবিল', nameEn: 'Building fund' })
          .expect(201)
      ).body as AccountFundView[];
      B = more.find((f) => f.nameBn === 'নির্মাণ তহবিল')!.id;
      const taken = await admin.post('/accounts/funds', { nameBn: 'যাকাত তহবিল' }).expect(409);
      expect(taken.body.code).toBe('NAME_TAKEN');
      const general = await admin.patch(`/accounts/funds/${G}`, { isActive: false }).expect(422);
      expect(general.body.code).toBe('GENERAL_FUND');
    });
  });

  describe('the opening balances', () => {
    it('an opening journal per fund against the opening balance account; a new one replaces it', async () => {
      const first = (
        await admin
          .put('/accounts/opening', {
            lines: [dr(acc.CASH!, G, 40_000)],
            clientRequestId: randomUUID(),
          })
          .expect(200)
      ).body as VoucherView;
      expect(first.purpose).toBe('OPENING');
      expect(first.date).toBe(start);
      expect(first.lines.map((l) => [l.account.code, l.side, l.amountPaisa])).toEqual([
        ['1001', 'DEBIT', 40_000],
        ['3001', 'CREDIT', 40_000],
      ]);
      const requestId = randomUUID();
      const body = {
        lines: [
          dr(acc.CASH!, G, 50_000),
          dr(acc.BANK!, G, 100_000),
          dr(acc.CASH!, Z, 20_000),
          cr(acc.PAYABLES!, G, 10_000),
        ],
        clientRequestId: requestId,
      };
      v.opening = (await admin.put('/accounts/opening', body).expect(200)).body as VoucherView;
      expect(v.opening.lines).toHaveLength(6);
      expect(
        v.opening.lines
          .filter((l) => l.account.id === acc.OPENING_BALANCE)
          .map((l) => [l.fund.id, l.side, l.amountPaisa]),
      ).toEqual([
        [G, 'CREDIT', 140_000],
        [Z, 'CREDIT', 20_000],
      ]);
      const old = (await admin.get(`/accounts/vouchers/${first.id}`).expect(200))
        .body as VoucherView;
      expect(old.status).toBe('VOID');
      expect(old.void?.reason).toContain('replaced');
      const replay = (await admin.put('/accounts/opening', body).expect(200)).body as VoucherView;
      expect(replay).toMatchObject({ id: v.opening.id, replayed: true });
      const setup = await admin.setup();
      expect(setup.openingVoucherId).toBe(v.opening.id);
    });

    it('opening balances are of assets, liabilities and funds only', async () => {
      const r = await admin
        .put('/accounts/opening', {
          lines: [cr(acc.FEE_INCOME!, G, 1_000)],
          clientRequestId: randomUUID(),
        })
        .expect(422);
      expect(r.body.code).toBe('OPENING_KIND');
    });
  });

  describe('vouchers', () => {
    it('each type, numbered per type and year', async () => {
      v.fee = await accountant.voucher('RECEIPT', D(5), [
        dr(acc.CASH!, G, 30_000),
        cr(acc.FEE_INCOME!, G, 30_000),
      ]);
      v.zakat = await accountant.voucher('RECEIPT', D(5), [
        dr(acc.CASH!, Z, 15_000),
        cr(acc.DONATION_ZAKAT!, Z, 15_000),
      ]);
      v.food = await accountant.voucher('PAYMENT', D(10), [
        dr(acc.FOOD!, G, 12_000),
        cr(acc.CASH!, G, 12_000),
      ]);
      v.help = await accountant.voucher('PAYMENT', D(10), [
        dr(acc.HELP_PAID!, Z, 8_000),
        cr(acc.CASH!, Z, 8_000),
      ]);
      v.contra = await accountant.voucher('CONTRA', D(15), [
        dr(acc.BANK!, G, 10_000),
        cr(acc.CASH!, G, 10_000),
      ]);
      v.salary = await accountant.voucher('JOURNAL', D(20), [
        dr(acc.SALARY!, G, 5_000),
        cr(acc.PAYABLES!, G, 5_000),
      ]);
      expect(v.fee.number).toBe(voucherNumber('RECEIPT', yearOf(D(5)), 1));
      expect(v.zakat.number).toBe(voucherNumber('RECEIPT', yearOf(D(5)), 2));
      expect(v.food.number).toBe(voucherNumber('PAYMENT', yearOf(D(10)), 1));
      expect(v.help.number).toBe(voucherNumber('PAYMENT', yearOf(D(10)), 2));
      expect(v.contra.number).toBe(voucherNumber('CONTRA', yearOf(D(15)), 1));
      expect(v.salary.number).toMatch(/^JV-\d{4}-\d{6}$/);
      expect(v.fee).toMatchObject({ status: 'ACTIVE', totalPaisa: 30_000, posted: false });
      expect(v.fee.createdBy?.id).toBe(s.userIds.accountant);
    });

    it('a fund transfer moves cash from one fund to another; never out of a restricted fund', async () => {
      const transfer = (body: object) =>
        accountant.post('/accounts/fund-transfers', {
          fromFundId: G,
          toFundId: B,
          fromAccountId: acc.CASH,
          toAccountId: acc.CASH,
          amountPaisa: 7_000,
          date: D(25),
          narration: 'নির্মাণ তহবিলে স্থানান্তর',
          clientRequestId: randomUUID(),
          ...body,
        });
      v.transfer = (await transfer({}).expect(201)).body as VoucherView;
      expect(v.transfer).toMatchObject({ type: 'JOURNAL', purpose: 'FUND_TRANSFER' });
      expect(v.transfer.lines).toHaveLength(4);
      const restricted = await transfer({ fromFundId: Z, amountPaisa: 1_000 }).expect(409);
      expect(restricted.body.code).toBe('FUND_RESTRICTED');
      const notBook = await transfer({ toAccountId: acc.FOOD }).expect(422);
      expect(notBook.body.code).toBe('NOT_A_BOOK_ACCOUNT');
    });

    it('the type rules, balance per fund, dates', async () => {
      const typeRule = await accountant.voucher(
        'RECEIPT',
        D(30),
        [dr(acc.FOOD!, G, 1_000), cr(acc.FEE_INCOME!, G, 1_000)],
        { status: 422 },
      );
      expect(typeRule.code).toBe('TYPE_RULE');
      const unbalanced = await accountant.voucher(
        'RECEIPT',
        D(30),
        [dr(acc.CASH!, G, 1_000), cr(acc.FEE_INCOME!, G, 900)],
        { status: 422 },
      );
      expect(unbalanced.code).toBe('UNBALANCED');
      const acrossFunds = await accountant.voucher(
        'RECEIPT',
        D(30),
        [dr(acc.CASH!, G, 1_000), cr(acc.FEE_INCOME!, B, 1_000)],
        { status: 422 },
      );
      expect(acrossFunds.code).toBe('UNBALANCED');
      const system = await accountant.voucher(
        'JOURNAL',
        D(30),
        [dr(acc.SALARY!, G, 1_000), cr(acc.OPENING_BALANCE!, G, 1_000)],
        { status: 422 },
      );
      expect(system.code).toBe('SYSTEM_ACCOUNT');
      const future = await accountant.voucher(
        'RECEIPT',
        addDays(s.today, 1),
        [dr(acc.CASH!, G, 1_000), cr(acc.FEE_INCOME!, G, 1_000)],
        { status: 422 },
      );
      expect(future.code).toBe('FUTURE_DATE');
      const early = await accountant.voucher(
        'RECEIPT',
        addDays(start, -1),
        [dr(acc.CASH!, G, 1_000), cr(acc.FEE_INCOME!, G, 1_000)],
        { status: 422 },
      );
      expect(early.code).toBe('BEFORE_START');
    });

    it('no fund below zero: the error names the fund and its money', async () => {
      const r = await accountant.voucher(
        'PAYMENT',
        D(30),
        [dr(acc.HELP_PAID!, Z, 30_000), cr(acc.CASH!, Z, 30_000)],
        { status: 409 },
      );
      expect(r).toMatchObject({
        code: 'FUND_BALANCE_LOW',
        fund: { id: Z, nameBn: 'যাকাত তহবিল' },
        balancePaisa: 27_000,
      });
    });

    it('a retry gets the same voucher; the same id with another body is refused', async () => {
      const clientRequestId = randomUUID();
      const lines = [dr(acc.CASH!, G, 2_000), cr(acc.OTHER_INCOME!, G, 2_000)];
      v.other = await accountant.voucher('RECEIPT', D(30), lines, { clientRequestId });
      const again = await accountant.voucher('RECEIPT', D(30), lines, { clientRequestId });
      expect(again).toMatchObject({ id: v.other.id, replayed: true, number: v.other.number });
      const other = await accountant.voucher(
        'RECEIPT',
        D(30),
        [dr(acc.CASH!, G, 2_500), cr(acc.OTHER_INCOME!, G, 2_500)],
        { clientRequestId, status: 422 },
      );
      expect(other.code).toBe('IDEMPOTENCY_MISMATCH');
      // Another person with the same id is refused too.
      const admins = await admin.voucher('RECEIPT', D(30), lines, { clientRequestId, status: 422 });
      expect(admins.code).toBe('IDEMPOTENCY_MISMATCH');
    });

    it('a void: owner or admin, once, with a reason; never one that takes a fund below zero', async () => {
      const voided = (
        await admin
          .post(`/accounts/vouchers/${v.other!.id}/void`, { reason: 'ভুল এন্ট্রি' })
          .expect(200)
      ).body as VoucherView;
      expect(voided.status).toBe('VOID');
      expect(voided.void).toMatchObject({ reason: 'ভুল এন্ট্রি', by: { id: s.userIds.admin } });
      const again = await owner
        .post(`/accounts/vouchers/${v.other!.id}/void`, { reason: 'আবার' })
        .expect(409);
      expect(again.body.code).toBe('ALREADY_VOID');
      // The building fund's only money is the transfer (7 000): after a payment of 5 000 from
      // it, the transfer's void would take it to −5 000.
      const build = await accountant.voucher('PAYMENT', D(30), [
        dr(acc.REPAIRS!, B, 5_000),
        cr(acc.CASH!, B, 5_000),
      ]);
      const low = await admin
        .post(`/accounts/vouchers/${v.transfer!.id}/void`, { reason: 'ভুল স্থানান্তর' })
        .expect(409);
      expect(low.body).toMatchObject({
        code: 'FUND_BALANCE_LOW',
        fund: { id: B },
        balancePaisa: 2_000,
      });
      await admin
        .post(`/accounts/vouchers/${build.id}/void`, { reason: 'ভুল এন্ট্রি' })
        .expect(200);
      const actions = (await audit('voucher')).map((a) => a.action);
      expect(actions.filter((a) => a === 'UPDATE')).toHaveLength(3); // the first opening, two voids
    });

    it('the list: a period, newest first, by type', async () => {
      const page = (
        await accountant
          .get(`/accounts/vouchers?from=${start}&to=${s.today}&type=RECEIPT`)
          .expect(200)
      ).body as VouchersPage;
      expect(page.items.map((i) => i.number)).toEqual([
        v.other!.number,
        v.zakat!.number,
        v.fee!.number,
      ]);
      expect(page.items[0]!.status).toBe('VOID');
      const all = (
        await accountant.get(`/accounts/vouchers?from=${start}&to=${s.today}`).expect(200)
      ).body as VouchersPage;
      // Two opening journals, six vouchers, the transfer, the voided receipt and payment.
      expect(all.total).toBe(11);
    });
  });

  describe('reports on the known data set', () => {
    it('the cash book: opening, each line with its balance, each day, closing', async () => {
      const r = (
        await accountant
          .get(`/accounts/reports/ledger?accountId=${acc.CASH}&from=${D(1)}&to=${s.today}`)
          .expect(200)
      ).body as LedgerReport;
      expect(r.openingPaisa).toBe(70_000);
      expect(r.rows.map((x) => [x.date, x.debitPaisa, x.creditPaisa, x.balancePaisa])).toEqual([
        [D(5), 30_000, 0, 100_000],
        [D(5), 15_000, 0, 115_000],
        [D(10), 0, 12_000, 103_000],
        [D(10), 0, 8_000, 95_000],
        [D(15), 0, 10_000, 85_000],
        [D(25), 0, 7_000, 78_000],
        [D(25), 7_000, 0, 85_000],
      ]);
      expect(r.days.map((d) => [d.date, d.closingPaisa])).toEqual([
        [D(5), 115_000],
        [D(10), 95_000],
        [D(15), 85_000],
        [D(25), 85_000],
      ]);
      expect([r.debitPaisa, r.creditPaisa, r.closingPaisa]).toEqual([52_000, 37_000, 85_000]);
      // From the books' start the opening journal is the opening balance, not a line.
      const fromStart = (
        await accountant
          .get(`/accounts/reports/ledger?accountId=${acc.CASH}&from=${start}&to=${s.today}`)
          .expect(200)
      ).body as LedgerReport;
      expect(fromStart.openingPaisa).toBe(70_000);
      expect(fromStart.rows).toHaveLength(7);
      const zakat = (
        await accountant
          .get(
            `/accounts/reports/ledger?accountId=${acc.CASH}&fundId=${Z}&from=${D(1)}&to=${s.today}`,
          )
          .expect(200)
      ).body as LedgerReport;
      expect([zakat.openingPaisa, zakat.rows.length, zakat.closingPaisa]).toEqual([
        20_000, 2, 27_000,
      ]);
      // A ledger of an expense account has no days.
      const food = (
        await accountant
          .get(`/accounts/reports/ledger?accountId=${acc.FOOD}&from=${start}&to=${s.today}`)
          .expect(200)
      ).body as LedgerReport;
      expect([food.closingPaisa, food.days.length]).toEqual([12_000, 0]);
    });

    it('the day book: every voucher of the day, voids listed but not counted', async () => {
      const d5 = (await accountant.get(`/accounts/reports/day-book?date=${D(5)}`).expect(200))
        .body as DayBook;
      expect(d5.vouchers.map((x) => x.number)).toEqual([v.fee!.number, v.zakat!.number]);
      expect([d5.debitPaisa, d5.creditPaisa]).toEqual([45_000, 45_000]);
      const d30 = (await accountant.get(`/accounts/reports/day-book?date=${D(30)}`).expect(200))
        .body as DayBook;
      expect(d30.vouchers.map((x) => x.status)).toEqual(['VOID', 'VOID']);
      expect([d30.debitPaisa, d30.creditPaisa]).toEqual([0, 0]);
    });

    it('the trial balance: in total, per fund and on an earlier day', async () => {
      const row = (r: TrialBalanceReport) =>
        r.rows.map((x) => [x.account.code, x.debitPaisa, x.creditPaisa]);
      const all = (
        await accountant.get(`/accounts/reports/trial-balance?asOf=${s.today}`).expect(200)
      ).body as TrialBalanceReport;
      expect(row(all)).toEqual([
        ['1001', 85_000, 0],
        ['1101', 110_000, 0],
        ['2001', 0, 15_000],
        ['3001', 0, 160_000],
        ['4001', 0, 30_000],
        ['4102', 0, 15_000],
        ['5001', 5_000, 0],
        ['5101', 12_000, 0],
        ['5401', 8_000, 0],
      ]);
      expect([all.debitPaisa, all.creditPaisa]).toEqual([220_000, 220_000]);
      const general = (
        await accountant
          .get(`/accounts/reports/trial-balance?asOf=${s.today}&fundId=${G}`)
          .expect(200)
      ).body as TrialBalanceReport;
      expect(general.fund?.id).toBe(G);
      expect(row(general)).toEqual([
        ['1001', 51_000, 0],
        ['1101', 110_000, 0],
        ['2001', 0, 15_000],
        ['3001', 0, 140_000],
        ['3101', 7_000, 0],
        ['4001', 0, 30_000],
        ['5001', 5_000, 0],
        ['5101', 12_000, 0],
      ]);
      expect([general.debitPaisa, general.creditPaisa]).toEqual([185_000, 185_000]);
      const early = (
        await accountant.get(`/accounts/reports/trial-balance?asOf=${D(7)}`).expect(200)
      ).body as TrialBalanceReport;
      expect([early.debitPaisa, early.creditPaisa]).toEqual([215_000, 215_000]);
    });

    it('income and expense for the committee: by group, per fund, surplus', async () => {
      const r = (
        await accountant
          .get(`/accounts/reports/income-expense?from=${start}&to=${s.today}`)
          .expect(200)
      ).body as IncomeExpenseReport;
      expect(r.funds.map((f) => f.id)).toEqual([G, Z]);
      expect(
        r.income.groups.map((g) => [
          g.group?.id,
          g.rows.map((x) => [x.account.code, x.totalPaisa]),
        ]),
      ).toEqual([
        [group.FEES, [['4001', 30_000]]],
        [group.DONATIONS, [['4102', 15_000]]],
      ]);
      expect(
        r.expense.groups.map((g) => [
          g.group?.id,
          g.rows.map((x) => [x.account.code, x.totalPaisa]),
        ]),
      ).toEqual([
        [group.STAFF, [['5001', 5_000]]],
        [group.BOARDING, [['5101', 12_000]]],
        [group.OTHER_EXPENSE, [['5401', 8_000]]],
      ]);
      expect([r.income.totalPaisa, r.expense.totalPaisa, r.surplusPaisa]).toEqual([
        45_000, 25_000, 20_000,
      ]);
      expect(r.income.byFund).toEqual({ [G]: 30_000, [Z]: 15_000 });
      expect(r.surplusByFund).toEqual({ [G]: 13_000, [Z]: 7_000 });
      expect(r.institute.name).toBe('Test Institute');
    });

    it('the funds: opening, in, out, transfers, closing', async () => {
      const r = (
        await accountant.get(`/accounts/reports/funds?from=${D(1)}&to=${s.today}`).expect(200)
      ).body as FundsReport;
      const rows = r.rows.map((x) => [
        x.fund.id,
        x.openingPaisa,
        x.inPaisa,
        x.outPaisa,
        x.transfersInPaisa,
        x.transfersOutPaisa,
        x.closingPaisa,
      ]);
      // The General fund first, then by order and name (নির্মাণ before যাকাত).
      expect(rows).toEqual([
        [G, 150_000, 30_000, 12_000, 0, 7_000, 161_000],
        [B, 0, 0, 0, 7_000, 0, 7_000],
        [Z, 20_000, 15_000, 8_000, 0, 0, 27_000],
      ]);
      expect(r.totals.closingPaisa).toBe(195_000);
    });

    it('the overview: funds, cash and bank, this month', async () => {
      const r = (await accountant.get('/accounts/overview').expect(200)).body as AccountsOverview;
      expect(r.funds.map((f) => [f.id, f.moneyPaisa])).toEqual([
        [G, 161_000],
        [B, 7_000],
        [Z, 27_000],
      ]);
      expect(r.books.map((b) => [b.account.code, b.balancePaisa])).toEqual([
        ['1001', 85_000],
        ['1101', 110_000],
        ['1201', 0],
      ]);
      const month = monthSoFar(s.today);
      const inMonth = (d: string) => d >= month.from && d <= month.to;
      const income = inMonth(D(5)) ? 45_000 : 0;
      const expense = (inMonth(D(10)) ? 20_000 : 0) + (inMonth(D(20)) ? 5_000 : 0);
      expect(r.month).toEqual({ incomePaisa: income, expensePaisa: expense });
    });

    it('CSV: BOM, Bangla headers, taka with two decimals, never cached', async () => {
      const res = await accountant
        .get(`/accounts/reports/trial-balance/csv?asOf=${s.today}`)
        .expect(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['content-disposition']).toContain(`trial-balance-${s.today}.csv`);
      const text = res.text;
      expect(text.charCodeAt(0)).toBe(0xfeff);
      expect(text).toContain('কোড,হিসাব,ডেবিট,ক্রেডিট');
      expect(text).toContain('1001,হাতে নগদ,850.00,');
      expect(text).toContain(',মোট,2200.00,2200.00');
      for (const path of [
        `ledger/csv?accountId=${acc.CASH}&from=${D(1)}&to=${s.today}&locale=en`,
        `day-book/csv?date=${D(5)}`,
        `income-expense/csv?from=${start}&to=${s.today}`,
        `funds/csv?from=${D(1)}&to=${s.today}`,
      ]) {
        await accountant
          .get(`/accounts/reports/${path}`)
          .expect(200)
          .expect('Content-Type', /text\/csv/);
      }
    });

    it('CSV: a negative is a plain number a spreadsheet adds up, never text (the owner, 20 Dec 2026)', async () => {
      // The fee income account's ledger: credits, so its balance runs below zero.
      const ledger = (
        await accountant
          .get(
            `/accounts/reports/ledger/csv?accountId=${acc.FEE_INCOME}&from=${D(1)}&to=${s.today}&locale=en`,
          )
          .expect(200)
      ).text;
      expect(ledger).toMatch(/\r\n[0-9-]{10},RV-\d{4}-\d{6},[^\r\n]*,300\.00,-300\.00\r\n/);
      expect(ledger).toContain(`\r\n${s.today},,Closing balance,,,,-300.00\r\n`);
      expect(ledger).not.toMatch(/,'|\(\d/);
      // Income and expense of a day with two payments and no income: a deficit in each fund.
      const deficit = (
        await accountant
          .get(`/accounts/reports/income-expense/csv?from=${D(10)}&to=${D(10)}&locale=en`)
          .expect(200)
      ).text;
      expect(deficit).toContain('\r\n,Surplus (deficit),-120.00,-80.00,-200.00\r\n');
      expect(deficit).not.toMatch(/,'|\(\d/);
    });
  });

  /**
   * Phase 2 item 7c (docs/accounts.md → Balance sheet and cash flow): both statements on the known
   * data set above, typed by hand; then a loan, furniture bought on an overdraft and a staff
   * advance (in the General fund, after every date the later tests use) for the classification.
   */
  describe('the balance sheet and the cash flow', () => {
    const sheetRows = (s: BalanceSheetReport['assets']) =>
      s.groups.map((g) => [
        g.group?.id ?? null,
        g.rows.map((x) => [x.account.code, x.byFund, x.totalPaisa, x.odd]),
      ]);
    const flowRows = (s: CashFlowReport['operating']) =>
      s.lines.map((l) => [l.account.code, l.paisa, l.flagged]);

    it('the balance sheet: assets = liabilities + funds + surplus, a column per fund and the total', async () => {
      const r = (
        await accountant.get(`/accounts/reports/balance-sheet?asOf=${s.today}`).expect(200)
      ).body as BalanceSheetReport;
      expect(r.funds.map((f) => f.id)).toEqual([G, B, Z]);
      expect([r.asOf, r.booksStartDate, r.fund]).toEqual([s.today, start, null]);
      const f = (g: number, b: number, z: number) => ({ [G]: g, [B]: b, [Z]: z });
      expect(sheetRows(r.assets)).toEqual([
        [
          group.CASH_BANK,
          [
            ['1001', f(51_000, 7_000, 27_000), 85_000, false],
            ['1101', f(110_000, 0, 0), 110_000, false],
          ],
        ],
      ]);
      expect(sheetRows(r.liabilities)).toEqual([
        [group.PAYABLES, [['2001', f(15_000, 0, 0), 15_000, false]]],
      ]);
      // The fund transfers account: out of the General fund, into the building fund, 0 in total.
      expect(sheetRows(r.equity)).toEqual([
        [
          group.FUNDS,
          [
            ['3001', f(140_000, 0, 20_000), 160_000, false],
            ['3101', f(-7_000, 7_000, 0), 0, false],
          ],
        ],
      ]);
      expect([r.surplusByFund, r.surplusPaisa]).toEqual([f(13_000, 0, 7_000), 20_000]);
      expect([r.assets.byFund, r.assets.totalPaisa]).toEqual([f(161_000, 7_000, 27_000), 195_000]);
      expect([r.claimsByFund, r.claimsPaisa]).toEqual([f(161_000, 7_000, 27_000), 195_000]);
      expect([r.differenceByFund, r.differencePaisa, r.balanced]).toEqual([f(0, 0, 0), 0, true]);
      expect(r.institute.name).toBe('Test Institute');
      expect(r.posting).toBeDefined();

      // One fund: its own column only.
      const general = (
        await accountant
          .get(`/accounts/reports/balance-sheet?asOf=${s.today}&fundId=${G}`)
          .expect(200)
      ).body as BalanceSheetReport;
      expect([general.fund?.id, general.funds.map((x) => x.id)]).toEqual([G, [G]]);
      expect(general.equity.groups[0]!.rows.map((x) => [x.account.code, x.totalPaisa])).toEqual([
        ['3001', 140_000],
        ['3101', -7_000],
      ]);
      expect([general.assets.totalPaisa, general.surplusPaisa, general.claimsPaisa]).toEqual([
        161_000, 13_000, 161_000,
      ]);
      expect(general.balanced).toBe(true);

      // An earlier day: the opening balances and the two receipts; the building fund not yet.
      const early = (
        await accountant.get(`/accounts/reports/balance-sheet?asOf=${D(7)}`).expect(200)
      ).body as BalanceSheetReport;
      expect(early.funds.map((x) => x.id)).toEqual([G, Z]);
      expect([
        early.assets.totalPaisa,
        early.liabilities.totalPaisa,
        early.equity.totalPaisa,
        early.surplusPaisa,
        early.balanced,
      ]).toEqual([215_000, 10_000, 160_000, 45_000, true]);
      // From the books' start, the opening journal alone.
      const first = (
        await accountant.get(`/accounts/reports/balance-sheet?asOf=${start}`).expect(200)
      ).body as BalanceSheetReport;
      expect([first.assets.totalPaisa, first.surplusPaisa, first.balanced]).toEqual([
        170_000,
        0,
        true,
      ]);
    });

    it('the cash flow: opening cash, the flows by class, closing = the cash and bank books', async () => {
      const r = (
        await accountant.get(`/accounts/reports/cash-flow?from=${D(1)}&to=${s.today}`).expect(200)
      ).body as CashFlowReport;
      expect(r.books.map((b) => [b.account.code, b.openingPaisa, b.closingPaisa])).toEqual([
        ['1001', 70_000, 85_000],
        ['1101', 100_000, 110_000],
      ]);
      expect(r.openingPaisa).toBe(170_000);
      // The contra (cash to bank) and the salaries owed (a journal) are no flow.
      expect(flowRows(r.operating)).toEqual([
        ['4001', 30_000, false],
        ['4102', 15_000, false],
        ['5101', -12_000, false],
        ['5401', -8_000, false],
      ]);
      expect([r.operating.totalPaisa, r.investing.lines, r.financing.lines]).toEqual([
        25_000,
        [],
        [],
      ]);
      // The transfer between funds nets to zero for every fund together.
      expect([r.transfersPaisa, r.netPaisa, r.closingPaisa, r.differencePaisa]).toEqual([
        0, 25_000, 195_000, 0,
      ]);
      expect(r.posting).toBeDefined();
      // From the books' start: the opening journal is the opening cash, not a flow.
      const fromStart = (
        await accountant.get(`/accounts/reports/cash-flow?from=${start}&to=${s.today}`).expect(200)
      ).body as CashFlowReport;
      expect([fromStart.openingPaisa, fromStart.netPaisa, fromStart.closingPaisa]).toEqual([
        170_000, 25_000, 195_000,
      ]);
      expect(fromStart.financing.lines).toEqual([]);
      // One fund's view: the transfer is money between funds.
      const view = async (fund: string) =>
        (
          await accountant
            .get(`/accounts/reports/cash-flow?from=${D(1)}&to=${s.today}&fundId=${fund}`)
            .expect(200)
        ).body as CashFlowReport;
      const g = await view(G);
      expect(flowRows(g.operating)).toEqual([
        ['4001', 30_000, false],
        ['5101', -12_000, false],
      ]);
      expect([g.openingPaisa, g.transfersPaisa, g.netPaisa, g.closingPaisa]).toEqual([
        150_000, -7_000, 11_000, 161_000,
      ]);
      const b = await view(B);
      expect([b.openingPaisa, b.operating.lines, b.transfersPaisa, b.closingPaisa]).toEqual([
        0,
        [],
        7_000,
        7_000,
      ]);
      const z = await view(Z);
      expect([z.openingPaisa, z.operating.totalPaisa, z.closingPaisa, z.differencePaisa]).toEqual([
        20_000, 7_000, 27_000, 0,
      ]);
    });

    it('CSV: BOM, a column per fund, two-decimal taka, never cached', async () => {
      const sheet = await accountant
        .get(`/accounts/reports/balance-sheet/csv?asOf=${s.today}`)
        .expect(200);
      expect(sheet.headers['content-type']).toContain('text/csv');
      expect(sheet.headers['cache-control']).toBe('no-store');
      expect(sheet.headers['content-disposition']).toContain(`balance-sheet-${s.today}.csv`);
      expect(sheet.text.charCodeAt(0)).toBe(0xfeff);
      expect(sheet.text).toContain('কোড,হিসাব,সাধারণ তহবিল,নির্মাণ তহবিল,যাকাত তহবিল,মোট,নোট');
      expect(sheet.text).toContain('1001,হাতে নগদ,510.00,70.00,270.00,850.00,');
      // A negative is a plain number a spreadsheet adds up: no brackets, no apostrophe (the
      // owner, 20 Dec 2026).
      expect(sheet.text).toContain('3101,তহবিল স্থানান্তর,-70.00,70.00,0.00,0.00,');
      expect(sheet.text).not.toMatch(/,'/);
      expect(sheet.text).toContain(',মোট সম্পদ,1610.00,70.00,270.00,1950.00');
      expect(sheet.text).toContain(',"দায়, তহবিল ও উদ্বৃত্ত",1610.00,70.00,270.00,1950.00');
      expect(sheet.text).not.toContain('পার্থক্য');
      const one = await accountant
        .get(`/accounts/reports/balance-sheet/csv?asOf=${s.today}&fundId=${Z}&locale=en`)
        .expect(200);
      expect(one.text).toContain('Code,Account,Total,Note');
      expect(one.text).toContain('1001,Cash in hand,270.00,');
      const flow = await accountant
        .get(`/accounts/reports/cash-flow/csv?from=${D(1)}&to=${s.today}`)
        .expect(200);
      expect(flow.headers['content-disposition']).toContain(`cash-flow-${D(1)}-${s.today}.csv`);
      expect(flow.text.charCodeAt(0)).toBe(0xfeff);
      // In and out in their own columns, both positive (the direct method's layout); the
      // totals and the net in a third.
      expect(flow.text).toContain('কোড,হিসাব,প্রাপ্তি,প্রদান,নিট,নোট');
      expect(flow.text).toContain('\r\n,প্রারম্ভিক নগদ ও ব্যাংক,,,1700.00\r\n');
      expect(flow.text).toMatch(/\r\n4001,[^,\r\n]+,300\.00,,,\r\n/);
      expect(flow.text).toContain('\r\n5101,খাবার ও বাজার,,120.00,,\r\n');
      expect(flow.text).toContain('\r\n,পরিচালন কার্যক্রমে নিট নগদ,450.00,200.00,250.00\r\n');
      expect(flow.text).toContain('\r\n,সমাপনী নগদ ও ব্যাংক,,,1950.00\r\n');
      expect(flow.text).not.toMatch(/,'/);
      expect(flow.text).not.toContain('স্থানান্তর');
      const building = await accountant
        .get(`/accounts/reports/cash-flow/csv?from=${D(1)}&to=${s.today}&fundId=${B}&locale=en`)
        .expect(200);
      expect(building.text).toContain('Code,Account,In,Out,Net,Note');
      expect(building.text).toContain(',Transfers between funds,,,70.00');
      const general = await accountant
        .get(`/accounts/reports/cash-flow/csv?from=${D(1)}&to=${s.today}&fundId=${G}&locale=en`)
        .expect(200);
      expect(general.text).toContain('\r\n,Transfers between funds,,,-70.00\r\n');
      expect(general.text).not.toMatch(/,'/);
    });

    it('who reads them: the owner, an admin and the accountant; never a teacher or a guardian', async () => {
      for (const api of [owner, admin, accountant]) {
        await api.get(`/accounts/reports/balance-sheet?asOf=${s.today}`).expect(200);
        await api.get(`/accounts/reports/cash-flow?from=${D(1)}&to=${s.today}`).expect(200);
      }
      for (const token of [s.tokens.teacher, s.tokens.guardian]) {
        const api = accountsApi(h, token);
        await api.get(`/accounts/reports/balance-sheet?asOf=${s.today}`).expect(403);
        await api.get(`/accounts/reports/balance-sheet/csv?asOf=${s.today}`).expect(403);
        await api.get(`/accounts/reports/cash-flow?from=${D(1)}&to=${s.today}`).expect(403);
        await api.get(`/accounts/reports/cash-flow/csv?from=${D(1)}&to=${s.today}`).expect(403);
      }
      const off = await accountsSchool(h, { modules: [] });
      const offApi = accountsApi(h, off.tokens.owner);
      await offApi.get(`/accounts/reports/balance-sheet?asOf=${s.today}`).expect(403);
      await offApi.get(`/accounts/reports/cash-flow?from=${s.today}&to=${s.today}`).expect(403);
      // ACCOUNTS on, the books not started: 409, never a 500.
      const fresh = accountsApi(h, (await accountsSchool(h)).tokens.owner);
      const notStarted = await fresh
        .get(`/accounts/reports/balance-sheet?asOf=${s.today}`)
        .expect(409);
      expect(notStarted.body.code).toBe('NOT_STARTED');
    });

    it('bad input: 400 or 422, never 500', async () => {
      const code = async (path: string, status: number) =>
        (await accountant.get(`/accounts/reports/${path}`).expect(status)).body.code as string;
      expect(await code(`balance-sheet?asOf=${addDays(s.today, 1)}`, 422)).toBe('FUTURE_DATE');
      const early = await accountant
        .get(`/accounts/reports/balance-sheet?asOf=${addDays(start, -1)}`)
        .expect(422);
      expect(early.body).toMatchObject({ code: 'BEFORE_START', booksStartDate: start });
      await accountant.get('/accounts/reports/balance-sheet?asOf=2026-02-30').expect(400);
      await accountant.get('/accounts/reports/balance-sheet').expect(400);
      await accountant
        .get(`/accounts/reports/balance-sheet?asOf=${s.today}&fundId=not-a-uuid`)
        .expect(400);
      await accountant
        .get(`/accounts/reports/balance-sheet?asOf=${s.today}&fundId=${randomUUID()}`)
        .expect(404);
      expect(await code(`cash-flow?from=${addDays(start, -1)}&to=${s.today}`, 422)).toBe(
        'BEFORE_START',
      );
      expect(await code(`cash-flow?from=${D(1)}&to=${addDays(s.today, 1)}`, 422)).toBe(
        'FUTURE_DATE',
      );
      await accountant.get(`/accounts/reports/cash-flow?from=${s.today}&to=${D(1)}`).expect(400);
      await accountant
        .get(`/accounts/reports/cash-flow?from=${D(1)}&to=${addDays(D(1), 366)}`)
        .expect(400);
      await accountant
        .get(`/accounts/reports/cash-flow/csv?from=${D(1)}&to=${s.today}&fundId=${randomUUID()}`)
        .expect(404);
    });

    it('the class of an account: owner or admin, audited; never on a book or the system pair', async () => {
      const made = (
        await admin
          .post('/accounts/chart', { code: '1401', nameBn: 'আসবাবপত্র', kind: 'ASSET' })
          .expect(201)
      ).body as AccountsSetup;
      const furniture = made.accounts.find((a) => a.code === '1401')!;
      expect(furniture.cashFlowClass).toBeNull();
      const loan = (
        (
          await admin
            .post('/accounts/chart', { code: '2101', nameBn: 'ব্যাংক ঋণ', kind: 'LIABILITY' })
            .expect(201)
        ).body as AccountsSetup
      ).accounts.find((a) => a.code === '2101')!;
      // Who may: not the accountant.
      await accountant.editAccount(furniture.id, { cashFlowClass: 'INVESTING' }, 403);
      // Never on a cash, bank or mobile money account, the opening balance or fund transfers.
      for (const id of [
        acc.CASH!,
        acc.BANK!,
        acc.MOBILE!,
        acc.OPENING_BALANCE!,
        acc.FUND_TRANSFERS!,
      ]) {
        const refused = await admin.editAccount(id, { cashFlowClass: 'OPERATING' }, 422);
        expect(refused.body.code).toBe('CASH_FLOW_CLASS');
      }
      // The default rule (null) is always allowed; an unknown class is a 400.
      await admin.editAccount(acc.CASH!, { cashFlowClass: null });
      await admin.editAccount(furniture.id, { cashFlowClass: 'OTHER' }, 400);

      // A loan comes in, furniture is bought from the bank on an overdraft, a staff advance paid.
      await owner.editAccount(acc.BANK!, { allowOverdraft: true });
      await accountant.voucher('RECEIPT', D(35), [
        dr(acc.CASH!, G, 20_000),
        cr(loan.id, G, 20_000),
      ]);
      await accountant.voucher('PAYMENT', D(35), [
        dr(furniture.id, G, 120_000),
        cr(acc.BANK!, G, 120_000),
      ]);
      await accountant.voucher('PAYMENT', D(35), [
        dr(acc.STAFF_ADVANCES!, G, 1_000),
        cr(acc.CASH!, G, 1_000),
      ]);
      const flow = async () =>
        (
          await accountant
            .get(`/accounts/reports/cash-flow?from=${D(31)}&to=${s.today}`)
            .expect(200)
        ).body as CashFlowReport;
      const byDefault = await flow();
      // By the default rule: furniture investing, the loan financing, both marked; the staff
      // advance (the default chart's advances group) operating, unmarked.
      expect(flowRows(byDefault.operating)).toEqual([['1301', -1_000, false]]);
      expect(flowRows(byDefault.investing)).toEqual([['1401', -120_000, true]]);
      expect(flowRows(byDefault.financing)).toEqual([['2101', 20_000, true]]);
      expect([
        byDefault.openingPaisa,
        byDefault.netPaisa,
        byDefault.closingPaisa,
        byDefault.differencePaisa,
      ]).toEqual([195_000, -101_000, 94_000, 0]);
      // The CSV marks them too: in its own column, positive, with the note (খাত, not শ্রেণি).
      const marked = (
        await accountant
          .get(`/accounts/reports/cash-flow/csv?from=${D(31)}&to=${s.today}`)
          .expect(200)
      ).text;
      expect(marked).toContain('\r\n1401,আসবাবপত্র,,1200.00,,নির্ধারিত নিয়মে খাত: যাচাই করুন\r\n');
      expect(marked).toContain('\r\n2101,ব্যাংক ঋণ,200.00,,,নির্ধারিত নিয়মে খাত: যাচাই করুন\r\n');
      expect(marked).toContain('\r\n,নগদ ও ব্যাংকের নিট পরিবর্তন,,,-1010.00\r\n');

      // Set in the chart: no longer marked; a class moves the line; null is the default again.
      await admin.editAccount(furniture.id, { cashFlowClass: 'INVESTING' });
      const setup = (await owner.editAccount(acc.STAFF_ADVANCES!, { cashFlowClass: 'FINANCING' }))
        .body as AccountsSetup;
      expect(setup.accounts.find((a) => a.id === acc.STAFF_ADVANCES)!.cashFlowClass).toBe(
        'FINANCING',
      );
      const set = await flow();
      expect(flowRows(set.investing)).toEqual([['1401', -120_000, false]]);
      expect(flowRows(set.financing)).toEqual([
        ['1301', -1_000, false],
        ['2101', 20_000, true],
      ]);
      expect(set.operating.lines).toEqual([]);
      await owner.editAccount(acc.STAFF_ADVANCES!, { cashFlowClass: null });
      expect(flowRows((await flow()).operating)).toEqual([['1301', -1_000, false]]);
      const audited = await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.auditLog.findMany({
          where: { entity: 'account', entityId: acc.STAFF_ADVANCES! },
          orderBy: { createdAt: 'asc' },
        }),
      );
      expect(
        audited.map((a) => [
          a.action,
          (a.oldValues as { cashFlowClass: string | null }).cashFlowClass,
          (a.newValues as { cashFlowClass: string | null }).cashFlowClass,
        ]),
      ).toEqual([
        ['UPDATE', null, 'FINANCING'],
        ['UPDATE', 'FINANCING', null],
      ]);

      // The sheet: the overdrawn bank stays an asset, negative and marked; the accounts with no
      // group under "Other …"; still balanced.
      const r = (
        await accountant.get(`/accounts/reports/balance-sheet?asOf=${s.today}`).expect(200)
      ).body as BalanceSheetReport;
      expect(
        r.assets.groups.map((g) => [
          g.group?.id ?? null,
          g.rows.map((x) => [x.account.code, x.totalPaisa, x.odd]),
        ]),
      ).toEqual([
        [
          group.CASH_BANK,
          [
            ['1001', 104_000, false],
            ['1101', -10_000, true],
          ],
        ],
        [group.ADVANCES, [['1301', 1_000, false]]],
        [null, [['1401', 120_000, false]]],
      ]);
      expect(
        r.liabilities.groups.map((g) => [g.group?.id ?? null, g.rows.map((x) => x.account.code)]),
      ).toEqual([
        [group.PAYABLES, ['2001']],
        [null, ['2101']],
      ]);
      expect([r.assets.totalPaisa, r.claimsPaisa, r.differencePaisa, r.balanced]).toEqual([
        215_000,
        215_000,
        0,
        true,
      ]);
      const csv = await accountant
        .get(`/accounts/reports/balance-sheet/csv?asOf=${s.today}&locale=en`)
        .expect(200);
      expect(csv.text).toContain('1101,Bank account,-100.00,0.00,0.00,-100.00,Credit balance');
      expect(csv.text).toContain('Other assets');
    });
  });

  /**
   * Review round 1 of #170: a second, independent book worked by hand (three books, three funds,
   * receipts and payments on several books, a transfer, a contra between two banks, a void, a
   * journal with no cash), a bank account without a group, and a voucher committed while the cash
   * flow reads.
   */
  describe('the balance sheet and the cash flow: a second book, by hand', () => {
    let t: Awaited<ReturnType<typeof accountsSchool>>;
    let api: ReturnType<typeof accountsApi>;
    let a: Record<string, string>;
    let g: Record<string, string>;
    let F: { G: string; B: string; Z: string };
    let day0: string;
    const d = (n: number) => addDays(day0, n);
    const flows = (s: CashFlowReport['operating']) =>
      Object.fromEntries(s.lines.map((l) => [l.account.id, l.paisa]));
    const cashFlow = async (from: string, to: string, fundId?: string) =>
      (
        await api
          .get(
            `/accounts/reports/cash-flow?from=${from}&to=${to}${fundId ? `&fundId=${fundId}` : ''}`,
          )
          .expect(200)
      ).body as CashFlowReport;

    beforeAll(async () => {
      t = await accountsSchool(h);
      api = accountsApi(h, t.tokens.accountant);
      const boss = accountsApi(h, t.tokens.admin);
      day0 = addDays(t.today, -60);
      const ids = chartIds(await api.setup());
      a = ids.acc;
      g = ids.group;
      await boss.post('/accounts/setup/start', { booksStartDate: day0 }).expect(201);
      const fundId = async (nameBn: string, restricted: boolean) =>
        (
          (await boss.post('/accounts/funds', { nameBn, restricted }).expect(201))
            .body as AccountFundView[]
        ).find((f) => f.nameBn === nameBn)!.id;
      F = {
        G: ids.fund['সাধারণ তহবিল']!,
        B: await fundId('নির্মাণ', false),
        Z: await fundId('যাকাত', true),
      };
      await boss
        .put('/accounts/opening', {
          lines: [
            dr(a.CASH!, F.G, 50_000),
            dr(a.BANK!, F.G, 100_000),
            dr(a.MOBILE!, F.Z, 20_000),
            dr(a.STAFF_ADVANCES!, F.G, 3_000),
            cr(a.PAYABLES!, F.G, 10_000),
          ],
          clientRequestId: randomUUID(),
        })
        .expect(200);
      // A receipt on three books in two funds; a payment from two books.
      await api.voucher('RECEIPT', d(5), [
        dr(a.CASH!, F.G, 10_001),
        dr(a.BANK!, F.G, 5_000),
        dr(a.MOBILE!, F.Z, 7_777),
        cr(a.FEE_INCOME!, F.G, 12_345),
        cr(a.STAFF_ADVANCES!, F.G, 2_656),
        cr(a.DONATION_ZAKAT!, F.Z, 7_777),
      ]);
      await api.voucher('PAYMENT', d(8), [
        dr(a.FOOD!, F.G, 3_333),
        dr(a.PAYABLES!, F.G, 4_000),
        cr(a.CASH!, F.G, 5_000),
        cr(a.BANK!, F.G, 2_333),
      ]);
      // The General fund's cash to the building fund's bank; mobile money to the bank (zakat).
      await api
        .post('/accounts/fund-transfers', {
          fromFundId: F.G,
          toFundId: F.B,
          fromAccountId: a.CASH,
          toAccountId: a.BANK,
          amountPaisa: 7_000,
          date: d(10),
          narration: 'নির্মাণে স্থানান্তর',
          clientRequestId: randomUUID(),
        })
        .expect(201);
      await api.voucher('CONTRA', d(12), [dr(a.BANK!, F.Z, 1_000), cr(a.MOBILE!, F.Z, 1_000)]);
      // A void (never counted) and salaries owed (no cash).
      const wrong = await api.voucher('RECEIPT', d(14), [
        dr(a.CASH!, F.G, 99_999),
        cr(a.FEE_INCOME!, F.G, 99_999),
      ]);
      await boss.post(`/accounts/vouchers/${wrong.id}/void`, { reason: 'ভুল এন্ট্রি' }).expect(200);
      await api.voucher('JOURNAL', d(16), [
        dr(a.SALARY!, F.G, 2_000),
        cr(a.SALARIES_PAYABLE!, F.G, 2_000),
      ]);
    });

    it('the cash flow, worked by hand: all funds, each fund, a later start', async () => {
      // Opening: cash 500, bank 1000 (General), mobile 200 (zakat). The receipt's and the
      // payment's other lines are the flows; the transfer, the contra, the void and the journal
      // are not.
      const all = await cashFlow(day0, t.today);
      expect(flows(all.operating)).toEqual({
        [a.FEE_INCOME!]: 12_345,
        [a.STAFF_ADVANCES!]: 2_656,
        [a.DONATION_ZAKAT!]: 7_777,
        [a.FOOD!]: -3_333,
        [a.PAYABLES!]: -4_000,
      });
      expect([all.investing.lines, all.financing.lines]).toEqual([[], []]);
      expect(all.books.map((b) => [b.account.id, b.openingPaisa, b.closingPaisa])).toEqual([
        [a.CASH, 50_000, 48_001],
        [a.BANK, 100_000, 110_667],
        [a.MOBILE, 20_000, 26_777],
      ]);
      expect([
        all.openingPaisa,
        all.operating.totalPaisa,
        all.transfersPaisa,
        all.netPaisa,
        all.closingPaisa,
        all.differencePaisa,
      ]).toEqual([170_000, 15_445, 0, 15_445, 185_445, 0]);
      const general = await cashFlow(day0, t.today, F.G);
      expect([
        general.openingPaisa,
        general.operating.totalPaisa,
        general.transfersPaisa,
        general.netPaisa,
        general.closingPaisa,
      ]).toEqual([150_000, 7_668, -7_000, 668, 150_668]);
      const building = await cashFlow(day0, t.today, F.B);
      expect([building.openingPaisa, building.transfersPaisa, building.closingPaisa]).toEqual([
        0, 7_000, 7_000,
      ]);
      const zakat = await cashFlow(day0, t.today, F.Z);
      expect([zakat.openingPaisa, flows(zakat.operating), zakat.closingPaisa]).toEqual([
        20_000,
        { [a.DONATION_ZAKAT!]: 7_777 },
        27_777,
      ]);
      // From the day before the transfer: the receipt and the payment are in the opening.
      const later = await cashFlow(d(9), t.today, F.G);
      expect([
        later.openingPaisa,
        later.operating.lines,
        later.netPaisa,
        later.closingPaisa,
      ]).toEqual([157_668, [], -7_000, 150_668]);
    });

    it('the balance sheet, worked by hand, and a bank account with no group listed with the money', async () => {
      const sheet = async () =>
        (await api.get(`/accounts/reports/balance-sheet?asOf=${t.today}`).expect(200))
          .body as BalanceSheetReport;
      const r = await sheet();
      // Assets: cash 480.01, bank 1106.67, mobile 267.77, advances 30 - 26.56. Liabilities:
      // payables 100 - 40, salaries owed 20. Surplus: 123.45 + 77.77 - 33.33 - 20.
      expect([
        r.assets.totalPaisa,
        r.liabilities.totalPaisa,
        r.equity.totalPaisa,
        r.surplusPaisa,
        r.claimsPaisa,
        r.balanced,
      ]).toEqual([185_789, 8_000, 163_000, 14_789, 185_789, true]);
      expect([r.assets.byFund[F.G], r.claimsByFund[F.G], r.surplusByFund[F.G]]).toEqual([
        151_012, 151_012, 7_012,
      ]);

      // A second bank with no group, 10 taka from the General fund's cash: listed after the cash
      // and bank group, before the advances; never under "Other assets".
      const made = (
        await accountsApi(h, t.tokens.admin)
          .post('/accounts/chart', {
            code: '1199',
            nameBn: 'দ্বিতীয় ব্যাংক',
            nameEn: 'Second bank',
            kind: 'ASSET',
            book: 'BANK',
          })
          .expect(201)
      ).body as AccountsSetup;
      const second = made.accounts.find((x) => x.code === '1199')!;
      expect([second.groupId, second.book]).toEqual([null, 'BANK']);
      await api.voucher('CONTRA', d(20), [dr(second.id, F.G, 1_000), cr(a.CASH!, F.G, 1_000)]);
      const after = await sheet();
      expect(
        after.assets.groups.map((x) => [
          x.group?.id ?? null,
          x.cashAndBank,
          x.rows.map((row) => [row.account.id, row.totalPaisa]),
        ]),
      ).toEqual([
        [
          g.CASH_BANK,
          false,
          [
            [a.CASH, 47_001],
            [a.BANK, 110_667],
            [a.MOBILE, 26_777],
          ],
        ],
        [null, true, [[second.id, 1_000]]],
        [g.ADVANCES, false, [[a.STAFF_ADVANCES, 344]]],
      ]);
      expect([after.assets.totalPaisa, after.balanced]).toEqual([185_789, true]);
      const csv = (
        await api.get(`/accounts/reports/balance-sheet/csv?asOf=${t.today}&locale=en`).expect(200)
      ).text;
      expect(csv).toContain(
        '\r\nOther cash and bank\r\n1199,Second bank,10.00,0.00,0.00,10.00,\r\n',
      );
      expect(csv.indexOf('Other cash and bank')).toBeLessThan(
        csv.indexOf('Advances and receivables'),
      );
      expect(csv).not.toContain('Other assets');
      const bn = (await api.get(`/accounts/reports/balance-sheet/csv?asOf=${t.today}`).expect(200))
        .text;
      expect(bn).toContain('\r\nঅন্যান্য নগদ ও ব্যাংক\r\n1199,দ্বিতীয় ব্যাংক,');
    });

    it('the cash flow reads one moment: a voucher committed while it reads makes no difference', async () => {
      const before = await cashFlow(d(1), t.today);
      // Each statement of the report that reads voucher lines lets a receipt of 10 taka commit
      // right after it, inside the report's own transaction (READ COMMITTED).
      const service = h.app.get(AccountsStatementsService);
      const holder = service as unknown as { db: { tx: object } };
      const real = holder.db;
      let commits = 0;
      holder.db = {
        get tx() {
          const tx = real.tx;
          return new Proxy(tx, {
            get(target, prop) {
              const value: unknown = Reflect.get(target, prop);
              if (typeof value !== 'function') return value;
              const fn = value as (...args: unknown[]) => Promise<unknown>;
              if (prop !== '$queryRaw') return fn.bind(target);
              return async (...args: unknown[]) => {
                const out = await fn.apply(target, args);
                const sql = Array.isArray(args[0]) ? (args[0] as string[]).join('?') : '';
                if (sql.includes('voucher_lines') && commits < 3) {
                  commits += 1;
                  await api.voucher('RECEIPT', t.today, [
                    dr(a.CASH!, F.G, 1_000),
                    cr(a.FEE_INCOME!, F.G, 1_000),
                  ]);
                }
                return out;
              };
            },
          });
        },
      };
      let r: CashFlowReport;
      try {
        r = await cashFlow(d(1), t.today);
      } finally {
        holder.db = real;
      }
      expect(commits).toBeGreaterThan(0);
      expect([r.differencePaisa, r.closingPaisa]).toEqual([0, r.openingPaisa + r.netPaisa]);
      expect(r.closingPaisa).toBe(before.closingPaisa);
      // Afterwards every one of them is read.
      const now = await cashFlow(d(1), t.today);
      expect([now.differencePaisa, now.closingPaisa]).toEqual([
        0,
        before.closingPaisa + commits * 1_000,
      ]);
    });
  });

  describe('after the reports', () => {
    it('two payments at once from one fund: only one fits', async () => {
      const pay = () =>
        accountant.post('/accounts/vouchers', {
          type: 'PAYMENT',
          date: s.today,
          narration: 'নির্মাণ সামগ্রী',
          lines: [dr(acc.REPAIRS!, B, 5_000), cr(acc.CASH!, B, 5_000)],
          clientRequestId: randomUUID(),
        });
      const results = await Promise.all([pay(), pay()]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(results.find((r) => r.status === 409)!.body.code).toMatch(/FUND_BALANCE_LOW|BUSY/);
    });

    it('the chart: codes unique, groups of the account’s kind, used accounts deactivated not deleted', async () => {
      const taken = await admin
        .post('/accounts/chart', { code: '1001', nameBn: 'আরেক নগদ', kind: 'ASSET', book: 'CASH' })
        .expect(409);
      expect(taken.body.code).toBe('CODE_TAKEN');
      const kind = await admin
        .post('/accounts/chart', {
          code: '6001',
          nameBn: 'বিবিধ',
          kind: 'INCOME',
          groupId: group.RUNNING,
        })
        .expect(422);
      expect(kind.body.code).toBe('GROUP_KIND');
      const setup = (
        await admin
          .post('/accounts/chart', {
            code: '৫৯৯৯',
            nameBn: 'বিবিধ ব্যয়',
            kind: 'EXPENSE',
            groupId: group.RUNNING,
          })
          .expect(201)
      ).body as AccountsSetup;
      const misc = setup.accounts.find((a) => a.code === '5999')!;
      expect(misc).toMatchObject({ used: false, isActive: true, systemKey: null });
      await accountant.voucher('PAYMENT', s.today, [dr(misc.id, G, 500), cr(acc.CASH!, G, 500)]);
      const inUse = await admin.delete(`/accounts/chart/${misc.id}`).expect(409);
      expect(inUse.body.code).toBe('IN_USE');
      await admin.editAccount(misc.id, { isActive: false });
      const inactive = await accountant.voucher(
        'PAYMENT',
        s.today,
        [dr(misc.id, G, 500), cr(acc.CASH!, G, 500)],
        { status: 422 },
      );
      expect(inactive.code).toBe('ACCOUNT_INACTIVE');
      const system = await admin.delete(`/accounts/chart/${acc.RENT}`).expect(422);
      expect(system.body.code).toBe('SYSTEM_ACCOUNT');
      const opening = await admin.editAccount(acc.OPENING_BALANCE!, { isActive: false }, 422);
      expect(opening.body.code).toBe('SYSTEM_ACCOUNT');
      const unused = (
        await admin
          .post('/accounts/chart', { code: '6002', nameBn: 'অব্যবহৃত', kind: 'EXPENSE' })
          .expect(201)
      ).body as AccountsSetup;
      const id = unused.accounts.find((a) => a.code === '6002')!.id;
      await admin.delete(`/accounts/chart/${id}`).expect(200);
    });

    it('a fund is closed only when its money is 0', async () => {
      const full = await admin.patch(`/accounts/funds/${Z}`, { isActive: false }).expect(422);
      expect(full.body).toMatchObject({ code: 'FUND_NOT_EMPTY', balancePaisa: 27_000 });
      const empty = (await admin.post('/accounts/funds', { nameBn: 'খালি তহবিল' }).expect(201))
        .body as AccountFundView[];
      const id = empty.find((f) => f.nameBn === 'খালি তহবিল')!.id;
      const closed = (await admin.patch(`/accounts/funds/${id}`, { isActive: false }).expect(200))
        .body as AccountFundView[];
      expect(closed.find((f) => f.id === id)!.isActive).toBe(false);
      const r = await accountant.voucher(
        'RECEIPT',
        s.today,
        [dr(acc.CASH!, id, 100), cr(acc.OTHER_INCOME!, id, 100)],
        { status: 422 },
      );
      expect(r.code).toBe('FUND_INACTIVE');
    });

    it('the lock date: the owner only, from the start to yesterday; locked days take nothing', async () => {
      const byAdmin = await admin.editSettings({ lockDate: D(12) }, 403);
      expect(byAdmin.body.code).toBe('OWNER_ONLY');
      const today = await owner.editSettings({ lockDate: s.today }, 422);
      expect(today.body.code).toBe('LOCK_DATE_RANGE');
      const early = await owner.editSettings({ lockDate: addDays(start, -1) }, 422);
      expect(early.body.code).toBe('LOCK_DATE_RANGE');
      // Every settings write carries the updatedAt the settings showed (review round 2 of #170):
      // a date without it is 400, and nothing changes.
      const before = (await owner.setup()).settings;
      for (const body of [{ lockDate: D(12) }, { lockDate: null }, { booksStartDate: D(1) }]) {
        await owner.patch('/accounts/setup', body).expect(400);
      }
      expect((await owner.setup()).settings).toEqual(before);
      const set = (await owner.editSettings({ lockDate: D(12) })).body as AccountsSetup;
      expect(set.settings?.lockDate).toBe(D(12));
      const entry = await accountant.voucher(
        'RECEIPT',
        D(12),
        [dr(acc.CASH!, G, 100), cr(acc.FEE_INCOME!, G, 100)],
        { status: 409 },
      );
      expect(entry).toMatchObject({ code: 'LOCKED', lockDate: D(12) });
      const voided = await owner
        .post(`/accounts/vouchers/${v.food!.id}/void`, { reason: 'ভুল এন্ট্রি' })
        .expect(409);
      expect(voided.body.code).toBe('LOCKED');
      const opening = await owner
        .put('/accounts/opening', { lines: [dr(acc.CASH!, G, 1)], clientRequestId: randomUUID() })
        .expect(409);
      expect(opening.body.code).toBe('LOCKED');
      // After the lock date, entries go on.
      await accountant.voucher('RECEIPT', D(13), [
        dr(acc.CASH!, G, 100),
        cr(acc.FEE_INCOME!, G, 100),
      ]);
      const start2 = await owner.editSettings({ booksStartDate: D(1) }, 409);
      expect(start2.body.code).toBe('START_FIXED');
      const removed = (await owner.editSettings({ lockDate: null })).body as AccountsSetup;
      expect(removed.settings?.lockDate).toBeNull();
    });

    it('another institute sees none of it', async () => {
      const other = await accountsSchool(h);
      const api = accountsApi(h, other.tokens.owner);
      await api.get(`/accounts/vouchers/${v.fee!.id}`).expect(404);
      await api.post('/accounts/setup/start', { booksStartDate: start }).expect(201);
      const r = await api.voucher(
        'RECEIPT',
        D(5),
        [dr(acc.CASH!, G, 100), cr(acc.FEE_INCOME!, G, 100)],
        { status: 422 },
      );
      expect(r.code).toBe('ACCOUNT_UNKNOWN');
    });
  });

  /**
   * Review round 1: the money rules hold on every day from a voucher's date, cash in hand never
   * goes below zero, a closed fund or account holds nothing, and the API says so before the
   * database does (its own institute, so the known data set above stays as it is).
   */
  describe('every day, cash in hand, closed funds and accounts', () => {
    let o: ReturnType<typeof accountsApi>;
    let a: Record<string, string>;
    let g: string;
    let d: (n: number) => string;
    let t: AccountsSchool;

    beforeAll(async () => {
      t = await accountsSchool(h);
      o = accountsApi(h, t.tokens.owner);
      const begin = addDays(t.today, -30);
      d = (n: number) => addDays(begin, n);
      await o.post('/accounts/setup/start', { booksStartDate: begin }).expect(201);
      const ids = chartIds(await o.setup());
      a = ids.acc;
      g = ids.fund['সাধারণ তহবিল']!;
    });

    it('a back-dated payment, and the void of an older receipt, are refused (409 FUND_BALANCE_LOW)', async () => {
      // 10 000 arrives on day 5 (in the bank); a payment on day 2 would leave days 2–4 at −10 000.
      await o.voucher('RECEIPT', d(5), [dr(a.BANK!, g, 10_000), cr(a.FEE_INCOME!, g, 10_000)]);
      const early = await o.voucher(
        'PAYMENT',
        d(2),
        [dr(a.FOOD!, g, 10_000), cr(a.BANK!, g, 10_000)],
        { status: 409 },
      );
      expect(early).toMatchObject({ code: 'FUND_BALANCE_LOW', balancePaisa: 0, onDate: d(2) });
      // A receipt on day 1, a payment on day 2: the day-1 receipt's void would leave day 2 short.
      const first = await o.voucher('RECEIPT', d(1), [
        dr(a.BANK!, g, 4_000),
        cr(a.FEE_INCOME!, g, 4_000),
      ]);
      await o.voucher('PAYMENT', d(2), [dr(a.FOOD!, g, 4_000), cr(a.BANK!, g, 4_000)]);
      const voided = await o
        .post(`/accounts/vouchers/${first.id}/void`, { reason: 'ভুল এন্ট্রি' })
        .expect(409);
      // Day 2 is where it would be short: 0 there, −4 000 after the void.
      expect(voided.body).toMatchObject({
        code: 'FUND_BALANCE_LOW',
        balancePaisa: 0,
        onDate: d(2),
      });
    });

    it('cash in hand never goes below zero on any day (409 BOOK_BELOW_ZERO)', async () => {
      // The fund holds 10 000 in the bank and nothing in cash.
      const cash = await o.voucher('PAYMENT', d(6), [dr(a.FOOD!, g, 500), cr(a.CASH!, g, 500)], {
        status: 409,
      });
      expect(cash).toMatchObject({ code: 'BOOK_BELOW_ZERO', balancePaisa: 0, onDate: d(6) });
      expect(cash).toHaveProperty('account.nameBn');
      // 300 cash comes on day 8: a payment of 300 on day 7 is refused, on day 8 it is fine.
      await o.voucher('RECEIPT', d(8), [dr(a.CASH!, g, 300), cr(a.FEE_INCOME!, g, 300)]);
      const before = await o.voucher('PAYMENT', d(7), [dr(a.FOOD!, g, 300), cr(a.CASH!, g, 300)], {
        status: 409,
      });
      expect(before).toMatchObject({ code: 'BOOK_BELOW_ZERO', onDate: d(7) });
      await o.voucher('PAYMENT', d(8), [dr(a.FOOD!, g, 300), cr(a.CASH!, g, 300)]);
    });

    it('a bank or mobile money account neither, unless the owner or an admin allows it an overdraft (audited)', async () => {
      // Review round 2 of #78. 5 000 cash comes in: the fund holds 15 000, the bank 10 000.
      await o.voucher('RECEIPT', d(10), [dr(a.CASH!, g, 5_000), cr(a.FEE_INCOME!, g, 5_000)]);
      const big = [dr(a.FOOD!, g, 12_000), cr(a.BANK!, g, 12_000)];
      const refused = await o.voucher('PAYMENT', d(10), big, { status: 409 });
      expect(refused).toMatchObject({ code: 'BOOK_BELOW_ZERO', balancePaisa: 10_000 });
      expect(refused).toHaveProperty('account.code', '1101');
      const mobile = await o.voucher(
        'PAYMENT',
        d(10),
        [dr(a.FOOD!, g, 2_000), cr(a.MOBILE!, g, 2_000)],
        { status: 409 },
      );
      expect(mobile).toMatchObject({ code: 'BOOK_BELOW_ZERO', balancePaisa: 0 });
      // An accountant may not allow it; a cash account never has one.
      await accountsApi(h, t.tokens.accountant).editAccount(a.BANK!, { allowOverdraft: true }, 403);
      // Nor mobile money (a bKash number at 0 cannot pay), nor an account with no book.
      for (const account of [a.CASH!, a.MOBILE!, a.FEE_INCOME!, a.PAYABLES!]) {
        const refusedFlag = await o.editAccount(account, { allowOverdraft: true }, 422);
        expect(refusedFlag.body.code).toBe('OVERDRAFT_BANK_ONLY');
      }
      // The owner allows the bank one: the payment goes through, the bank at −2 000.
      const setup = (await o.editAccount(a.BANK!, { allowOverdraft: true })).body as AccountsSetup;
      expect(setup.accounts.find((x) => x.id === a.BANK)).toMatchObject({ allowOverdraft: true });
      expect(setup.accounts.find((x) => x.id === a.CASH)).toMatchObject({ allowOverdraft: false });
      await o.voucher('PAYMENT', d(10), big);
      const audited = await withTenant(h.prisma, t.tenantId, (tx) =>
        tx.auditLog.findMany({ where: { entity: 'account', entityId: a.BANK! } }),
      );
      expect(audited).toContainEqual(
        expect.objectContaining({
          action: 'UPDATE',
          oldValues: expect.objectContaining({ allowOverdraft: false }),
          newValues: expect.objectContaining({ allowOverdraft: true }),
        }),
      );
      // Not taken back while the bank is below zero.
      const off = await o.editAccount(a.BANK!, { allowOverdraft: false }, 409);
      expect(off.body).toMatchObject({
        code: 'ACCOUNT_OVERDRAWN',
        balancePaisa: -2_000,
        onDate: d(10),
      });
    });

    it('a second click on void is told the voucher is already void', async () => {
      const funds = (
        await o.post('/accounts/funds', { nameBn: 'দুই ক্লিক', restricted: false }).expect(201)
      ).body as AccountFundView[];
      const f = funds.find((x) => x.nameBn === 'দুই ক্লিক')!.id;
      const income = await o.voucher('RECEIPT', d(11), [
        dr(a.CASH!, f, 1_000),
        cr(a.FEE_INCOME!, f, 1_000),
      ]);
      // Both requests wait at the fund's lock (held here a moment), then run one after the other.
      const holder = withTenant(h.prisma, t.tenantId, async (tx) => {
        await tx.$queryRaw`SELECT 1 AS one FROM public.account_funds WHERE id = ${f}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT 1 AS one FROM pg_sleep(0.6)`;
      });
      await new Promise((r) => setTimeout(r, 150));
      const voidIt = () =>
        o.post(`/accounts/vouchers/${income.id}/void`, { reason: 'দুবার চাপা হয়েছে' });
      const [one, two] = await Promise.all([voidIt(), voidIt(), holder]);
      const statuses = [one!.status, two!.status].sort();
      expect(statuses).toEqual([200, 409]);
      expect([one!, two!].find((r) => r.status === 409)!.body.code).toBe('ALREADY_VOID');
    });

    it('a closed fund or account holds nothing (VOID_CLOSED, ACCOUNT_NOT_EMPTY)', async () => {
      const funds = (
        await o.post('/accounts/funds', { nameBn: 'মেরামত', restricted: false }).expect(201)
      ).body as AccountFundView[];
      const f = funds.find((x) => x.nameBn === 'মেরামত')!.id;
      await o.voucher('RECEIPT', d(9), [dr(a.BANK!, f, 1_000), cr(a.FEE_INCOME!, f, 1_000)]);
      const spent = await o.voucher('PAYMENT', d(9), [
        dr(a.FOOD!, f, 1_000),
        cr(a.BANK!, f, 1_000),
      ]);
      await o.patch(`/accounts/funds/${f}`, { isActive: false }).expect(200);
      const voided = await o
        .post(`/accounts/vouchers/${spent.id}/void`, { reason: 'ভুল এন্ট্রি' })
        .expect(409);
      expect(voided.body.code).toBe('VOID_CLOSED');
      // A cash or bank account closes only at a balance of 0.
      await o.voucher('RECEIPT', d(9), [dr(a.MOBILE!, g, 700), cr(a.FEE_INCOME!, g, 700)]);
      const closing = await o.editAccount(a.MOBILE!, { isActive: false }, 422);
      expect(closing.body).toMatchObject({ code: 'ACCOUNT_NOT_EMPTY', balancePaisa: 700 });
      // Review round 2 of #78: any balance-sheet account (a payable holding 5 000); an income
      // account closes with a balance.
      await o.voucher('RECEIPT', d(12), [dr(a.CASH!, g, 5_000), cr(a.PAYABLES!, g, 5_000)]);
      const payable = await o.editAccount(a.PAYABLES!, { isActive: false }, 422);
      expect(payable.body).toMatchObject({ code: 'ACCOUNT_NOT_EMPTY', balancePaisa: 5_000 });
      await o.voucher('RECEIPT', d(12), [dr(a.CASH!, g, 800), cr(a.EVENT_INCOME!, g, 800)]);
      await o.editAccount(a.EVENT_INCOME!, { isActive: false });
      await o.editAccount(a.EVENT_INCOME!, { isActive: true });
    });
  });

  /**
   * Review of #170: two admins editing one account never undo each other's change. An edit
   * carries the `updatedAt` its form showed; the account is locked first, and a change made
   * meanwhile answers 409 STALE (its own institute; the books need not be started).
   */
  describe('two admins editing one account (the version check)', () => {
    let t: AccountsSchool;
    let o: ReturnType<typeof accountsApi>;
    let ad: ReturnType<typeof accountsApi>;
    let a: Record<string, string>;
    const account = async (id: string) => (await o.setup()).accounts.find((x) => x.id === id)!;

    beforeAll(async () => {
      t = await accountsSchool(h);
      o = accountsApi(h, t.tokens.owner);
      ad = accountsApi(h, t.tokens.admin);
      a = chartIds(await o.setup()).acc;
    });

    it('the second edit from the same copy is 409 STALE: the first one’s change stays; only what changed is written and audited', async () => {
      const id = a.FOOD!;
      const seen = await account(id);
      expect(seen.updatedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      const first = (
        await o
          .patch(`/accounts/chart/${id}`, { nameBn: 'খাবার খরচ', updatedAt: seen.updatedAt })
          .expect(200)
      ).body as AccountsSetup;
      const after = first.accounts.find((x) => x.id === id)!;
      expect(after).toMatchObject({ nameBn: 'খাবার খরচ', nameEn: 'Food and bazar' });
      expect(after.updatedAt > seen.updatedAt).toBe(true);
      // The other admin's form showed the old copy (and sends both names, as the form did).
      const second = await ad
        .patch(`/accounts/chart/${id}`, {
          nameBn: seen.nameBn,
          nameEn: 'Food',
          updatedAt: seen.updatedAt,
        })
        .expect(409);
      expect(second.body.code).toBe('STALE');
      expect(await account(id)).toEqual(after);
      // From the copy as it is now it goes through.
      await ad
        .patch(`/accounts/chart/${id}`, { nameEn: 'Food', updatedAt: after.updatedAt })
        .expect(200);
      expect(await account(id)).toMatchObject({ nameBn: 'খাবার খরচ', nameEn: 'Food' });
      const audits = await withTenant(h.prisma, t.tenantId, (tx) =>
        tx.auditLog.findMany({
          where: { entity: 'account', entityId: id },
          orderBy: { createdAt: 'asc' },
        }),
      );
      expect(audits.map((x) => [x.action, x.oldValues, x.newValues])).toEqual([
        ['UPDATE', { nameBn: 'খাবার ও বাজার' }, { nameBn: 'খাবার খরচ' }],
        ['UPDATE', { nameEn: 'Food and bazar' }, { nameEn: 'Food' }],
      ]);
    });

    it('a stale edit after another field changed is refused too, never undoing it; an edit that changes nothing writes nothing', async () => {
      const id = a.STATIONERY!;
      const seen = await account(id);
      await o
        .patch(`/accounts/chart/${id}`, { isActive: false, updatedAt: seen.updatedAt })
        .expect(200);
      const rename = await ad
        .patch(`/accounts/chart/${id}`, { nameBn: 'কাগজ-কলম', updatedAt: seen.updatedAt })
        .expect(409);
      expect(rename.body.code).toBe('STALE');
      const now = await account(id);
      expect(now).toMatchObject({ isActive: false, nameBn: seen.nameBn });
      await ad
        .patch(`/accounts/chart/${id}`, { isActive: false, updatedAt: now.updatedAt })
        .expect(200);
      expect(await account(id)).toEqual(now);
    });

    it('a rename, then a cash flow class from the old copy: 409 STALE, nothing lost (phase 2 item 7c)', async () => {
      const id = a.STAFF_ADVANCES!;
      const seen = await account(id);
      expect(seen.cashFlowClass).toBeNull();
      const renamed = (
        await o
          .patch(`/accounts/chart/${id}`, {
            nameEn: 'Advances to staff',
            updatedAt: seen.updatedAt,
          })
          .expect(200)
      ).body as AccountsSetup;
      const after = renamed.accounts.find((x) => x.id === id)!;
      // The other admin's "Cash flow" select still on the old copy: refused, the rename stays.
      const stale = await ad
        .patch(`/accounts/chart/${id}`, { cashFlowClass: 'INVESTING', updatedAt: seen.updatedAt })
        .expect(409);
      expect(stale.body.code).toBe('STALE');
      expect(await account(id)).toEqual(after);
      // From the copy as it is now the class goes in, the rename kept.
      await ad
        .patch(`/accounts/chart/${id}`, { cashFlowClass: 'INVESTING', updatedAt: after.updatedAt })
        .expect(200);
      const classed = await account(id);
      expect(classed).toMatchObject({ nameEn: 'Advances to staff', cashFlowClass: 'INVESTING' });
      // The other way round: a class, then a rename from the copy before it, is refused too.
      await o
        .patch(`/accounts/chart/${id}`, {
          cashFlowClass: 'FINANCING',
          updatedAt: classed.updatedAt,
        })
        .expect(200);
      const staleRename = await ad
        .patch(`/accounts/chart/${id}`, { nameEn: 'Staff loans', updatedAt: classed.updatedAt })
        .expect(409);
      expect(staleRename.body.code).toBe('STALE');
      expect(await account(id)).toMatchObject({
        nameEn: 'Advances to staff',
        cashFlowClass: 'FINANCING',
      });
      const audits = await withTenant(h.prisma, t.tenantId, (tx) =>
        tx.auditLog.findMany({
          where: { entity: 'account', entityId: id },
          orderBy: { createdAt: 'asc' },
        }),
      );
      expect(audits.map((x) => [x.action, x.oldValues, x.newValues])).toEqual([
        ['UPDATE', { nameEn: seen.nameEn }, { nameEn: 'Advances to staff' }],
        ['UPDATE', { cashFlowClass: null }, { cashFlowClass: 'INVESTING' }],
        ['UPDATE', { cashFlowClass: 'INVESTING' }, { cashFlowClass: 'FINANCING' }],
      ]);
    });

    it('two edits at once from one copy: exactly one goes through, the other is 409 STALE (the account is locked first)', async () => {
      const id = a.RENT!;
      const seen = await account(id);
      // Both wait at the account's lock (held here a moment), then run one after the other.
      const holder = withTenant(h.prisma, t.tenantId, async (tx) => {
        await tx.$queryRaw`SELECT 1 AS one FROM public.accounts WHERE id = ${id}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT 1 AS one FROM pg_sleep(0.6)`;
      });
      await new Promise((r) => setTimeout(r, 150));
      const [close, rename] = await Promise.all([
        o.patch(`/accounts/chart/${id}`, { isActive: false, updatedAt: seen.updatedAt }),
        ad.patch(`/accounts/chart/${id}`, { nameBn: 'ঘর ভাড়া', updatedAt: seen.updatedAt }),
        holder,
      ]);
      expect([close.status, rename.status].sort()).toEqual([200, 409]);
      expect([close, rename].find((r) => r.status === 409)!.body.code).toBe('STALE');
      // Exactly the winner's change: the other one's is not written, and the winner's not undone.
      expect(await account(id)).toMatchObject(
        close.status === 200
          ? { isActive: false, nameBn: seen.nameBn }
          : { isActive: true, nameBn: 'ঘর ভাড়া' },
      );
    });

    it('a missing, malformed or non-UTC updatedAt is 400, never a 500', async () => {
      const id = a.UTILITIES!;
      for (const updatedAt of [
        undefined,
        'yesterday',
        '2026-02-30T00:00:00.000Z',
        '2026-12-20T10:00:00.000+06:00',
        '0001-01-01T00:00:00.000Z',
        12_345,
      ]) {
        const res = await o.patch(`/accounts/chart/${id}`, {
          nameEn: 'Power',
          ...(updatedAt === undefined ? {} : { updatedAt }),
        });
        expect(res.status, String(updatedAt)).toBe(400);
      }
      expect((await account(id)).nameEn).toBe('Utilities');
    });

    it('who may, as before: an accountant or a teacher never, even from the copy as it is now', async () => {
      const id = a.REPAIRS!;
      const seen = await account(id);
      for (const token of [t.tokens.accountant, t.tokens.teacher, t.tokens.guardian]) {
        await accountsApi(h, token)
          .patch(`/accounts/chart/${id}`, { nameEn: 'Fixes', updatedAt: seen.updatedAt })
          .expect(403);
      }
      expect(await account(id)).toEqual(seen);
    });

    it('a read-only institute (ARCHIVED) refuses the edit as before (403 INSTITUTE_READ_ONLY)', async () => {
      const gone = await accountsSchool(h);
      const api = accountsApi(h, gone.tokens.owner);
      const id = chartIds(await api.setup()).acc.RENT!;
      const seen = (await api.setup()).accounts.find((x) => x.id === id)!;
      const db = ownerClient();
      try {
        await withTenant(db, gone.tenantId, (tx) =>
          tx.tenant.update({ where: { id: gone.tenantId }, data: { status: 'ARCHIVED' } }),
        );
      } finally {
        await db.$disconnect();
      }
      const res = await api
        .patch(`/accounts/chart/${id}`, { nameEn: 'Rent paid', updatedAt: seen.updatedAt })
        .expect(403);
      expect(res.body.code).toBe('INSTITUTE_READ_ONLY');
      expect((await api.setup()).accounts.find((x) => x.id === id)).toEqual(seen);
    });
  });

  /**
   * The owner's decisions of 20 Dec 2026 on item 7c: the balance sheet splits the surplus by
   * financial year (July–June by default; the start month set in the books' settings, with
   * #175's version check). Dates are relative to today: the year is made to start about 100 days
   * ago, and the books 200 days ago, so the split falls inside the books on any date.
   */
  describe('the surplus by financial year (the owner, 20 Dec 2026)', () => {
    let t: Awaited<ReturnType<typeof accountsSchool>>;
    let o: ReturnType<typeof accountsApi>;
    let ad: ReturnType<typeof accountsApi>;
    let a: Record<string, string>;
    let G: string;
    let Z: string;
    let books: string; // the books' start
    let yearStart: string; // the 1st of the start month, inside the books
    let month: number;
    let label: string;
    const settings = async () => (await o.setup()).settings!;
    const sheet = async (asOf: string, fundId?: string) =>
      (
        await o
          .get(`/accounts/reports/balance-sheet?asOf=${asOf}${fundId ? `&fundId=${fundId}` : ''}`)
          .expect(200)
      ).body as BalanceSheetReport;

    beforeAll(async () => {
      t = await accountsSchool(h);
      o = accountsApi(h, t.tokens.owner);
      ad = accountsApi(h, t.tokens.admin);
      books = addDays(t.today, -200);
      yearStart = `${addDays(t.today, -100).slice(0, 7)}-01`;
      month = Number(yearStart.slice(5, 7));
      const y = Number(yearStart.slice(0, 4));
      label = month === 1 ? String(y) : `${y}–${String((y + 1) % 100).padStart(2, '0')}`;
      await o.post('/accounts/setup/start', { booksStartDate: books }).expect(201);
      const ids = chartIds(await o.setup());
      a = ids.acc;
      G = ids.fund['সাধারণ তহবিল']!;
      Z = (
        (await o.post('/accounts/funds', { nameBn: 'যাকাত তহবিল', restricted: true }).expect(201))
          .body as AccountFundView[]
      ).find((f) => f.nameBn === 'যাকাত তহবিল')!.id;
      const accountant = accountsApi(h, t.tokens.accountant);
      // Earlier years: fees 500, food 120 (General); zakat 90.
      await accountant.voucher('RECEIPT', addDays(books, 5), [
        dr(a.CASH!, G, 50_000),
        cr(a.FEE_INCOME!, G, 50_000),
      ]);
      await accountant.voucher('PAYMENT', addDays(books, 6), [
        dr(a.FOOD!, G, 12_000),
        cr(a.CASH!, G, 12_000),
      ]);
      await accountant.voucher('RECEIPT', addDays(books, 7), [
        dr(a.CASH!, Z, 9_000),
        cr(a.DONATION_ZAKAT!, Z, 9_000),
      ]);
      // This year: food 300 and fees 40 (General): a deficit of 260.
      await accountant.voucher('PAYMENT', addDays(t.today, -10), [
        dr(a.FOOD!, G, 30_000),
        cr(a.CASH!, G, 30_000),
      ]);
      await accountant.voucher('RECEIPT', addDays(t.today, -5), [
        dr(a.CASH!, G, 4_000),
        cr(a.FEE_INCOME!, G, 4_000),
      ]);
    });

    it('the books’ settings carry the start month, July by default, and their updatedAt', async () => {
      const s = await settings();
      expect(s).toMatchObject({
        booksStartDate: books,
        lockDate: null,
        financialYearStartMonth: 7,
      });
      expect(s.updatedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    });

    it('the start month: owner or admin, with the copy’s updatedAt (409 STALE from an older one), audited; 1 to 12 only', async () => {
      const seen = await settings();
      // Who may: not the accountant, a teacher or a guardian.
      for (const token of [t.tokens.accountant, t.tokens.teacher, t.tokens.guardian]) {
        await accountsApi(h, token)
          .patch('/accounts/setup', { financialYearStartMonth: 1, updatedAt: seen.updatedAt })
          .expect(403);
      }
      // Bounds as the database's CHECK, and the copy's updatedAt required: 400, never a 500.
      for (const bad of [0, 13, 7.5, '7', null]) {
        await o
          .patch('/accounts/setup', { financialYearStartMonth: bad, updatedAt: seen.updatedAt })
          .expect(400);
      }
      await o.patch('/accounts/setup', { financialYearStartMonth: 1 }).expect(400);
      await o
        .patch('/accounts/setup', { financialYearStartMonth: 1, updatedAt: 'yesterday' })
        .expect(400);
      expect((await settings()).financialYearStartMonth).toBe(7);
      // An admin sets it (to a month other than July, whatever today is); the other person's copy
      // is now old: 409 STALE, the first change kept.
      const first = month === 7 ? 8 : month;
      const set = (
        (await ad
          .patch('/accounts/setup', { financialYearStartMonth: first, updatedAt: seen.updatedAt })
          .expect(200)) as { body: AccountsSetup }
      ).body.settings!;
      expect(set.financialYearStartMonth).toBe(first);
      expect(set.updatedAt > seen.updatedAt).toBe(true);
      const stale = await o
        .patch('/accounts/setup', { financialYearStartMonth: 4, updatedAt: seen.updatedAt })
        .expect(409);
      expect(stale.body.code).toBe('STALE');
      expect(await settings()).toEqual(set);
      // The same month again from the copy as it is now: nothing to write, nothing audited.
      await o
        .patch('/accounts/setup', { financialYearStartMonth: first, updatedAt: set.updatedAt })
        .expect(200);
      expect(await settings()).toEqual(set);
      // The lock date, from the settings as they are now, never undoes the start month.
      await o.editSettings({ lockDate: addDays(books, 1) });
      await o.editSettings({ lockDate: null });
      expect((await settings()).financialYearStartMonth).toBe(first);
      const audits = await withTenant(h.prisma, t.tenantId, (tx) =>
        tx.auditLog.findMany({
          where: { entity: 'accounts_settings', action: 'UPDATE' },
          orderBy: { createdAt: 'asc' },
        }),
      );
      expect(audits.map((x) => [x.oldValues, x.newValues])).toEqual([
        [{ financialYearStartMonth: 7 }, { financialYearStartMonth: first }],
        [{ lockDate: null }, { lockDate: addDays(books, 1) }],
        [{ lockDate: addDays(books, 1) }, { lockDate: null }],
      ]);
    });

    it('two edits at once from one copy: exactly one goes through, the other is 409 STALE (the row is locked first)', async () => {
      const seen = await settings();
      // Two months, both other than the one set now (each would write).
      const [one, two] = [2, 3, 4].filter((m) => m !== seen.financialYearStartMonth) as [
        number,
        number,
      ];
      const holder = withTenant(h.prisma, t.tenantId, async (tx) => {
        await tx.$queryRaw`SELECT 1 AS one FROM public.accounts_settings FOR UPDATE`;
        await tx.$queryRaw`SELECT 1 AS one FROM pg_sleep(0.6)`;
      });
      await new Promise((r) => setTimeout(r, 150));
      const [first, second] = await Promise.all([
        o.patch('/accounts/setup', { financialYearStartMonth: one, updatedAt: seen.updatedAt }),
        ad.patch('/accounts/setup', { financialYearStartMonth: two, updatedAt: seen.updatedAt }),
        holder,
      ]);
      expect([first.status, second.status].sort()).toEqual([200, 409]);
      expect([first, second].find((r) => r.status === 409)!.body.code).toBe('STALE');
      const won = first.status === 200 ? one : two;
      expect((await settings()).financialYearStartMonth).toBe(won);
      // Back to the month the next tests read.
      await o
        .patch('/accounts/setup', {
          financialYearStartMonth: month,
          updatedAt: (await settings()).updatedAt,
        })
        .expect(200);
    });

    it('"Remove the lock" while another session’s lock date is not yet committed: it waits for the row, then 409 STALE; never "no lock" over that date (review round 2)', async () => {
      const seen = await settings();
      expect(seen.lockDate).toBeNull();
      const lockDay = addDays(books, 1);
      let removing!: Promise<{ status: number; body: { code?: string } }>;
      await withTenant(
        h.prisma,
        t.tenantId,
        async (tx) => {
          const [me] = await tx.$queryRaw<{ xid: string }[]>`
            SELECT (txid_current() % 4294967296)::text AS xid`;
          const xid = me!.xid;
          // The other owner's write in progress, as updateSettings makes it: the row locked, the
          // lock date set and the version moved on, not yet committed.
          await tx.$queryRaw`
            SELECT id::text AS id FROM public.accounts_settings
             WHERE tenant_id = ${t.tenantId}::uuid FOR NO KEY UPDATE`;
          await tx.$executeRaw`
            UPDATE public.accounts_settings
               SET lock_date = ${lockDay}::date, updated_at = updated_at + interval '1 millisecond'
             WHERE tenant_id = ${t.tenantId}::uuid`;
          removing = o
            .patch('/accounts/setup', { lockDate: null, updatedAt: seen.updatedAt })
            .then((r) => ({ status: r.status, body: r.body as { code?: string } }));
          // The removal waits for this transaction's row lock before it reads the settings.
          await vi.waitFor(
            async () => {
              const [w] = await tx.$queryRaw<{ n: number }[]>`
                SELECT count(*)::int AS n FROM pg_locks
                 WHERE NOT granted
                   AND ((locktype = 'transactionid' AND transactionid::text = ${xid})
                     OR (locktype = 'tuple' AND relation = 'public.accounts_settings'::regclass))`;
              if (w!.n < 1) throw new Error('the removal is not waiting yet');
            },
            { timeout: 15_000, interval: 25 },
          );
        },
        { timeout: 30_000 },
      );
      const r = await removing;
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('STALE');
      // The other session's lock date stands; nothing was undone or written over it.
      const now = await settings();
      expect(now.lockDate).toBe(lockDay);
      expect(now.updatedAt > seen.updatedAt).toBe(true);
      // From the settings as they are now, the lock comes off.
      await o.editSettings({ lockDate: null });
      expect((await settings()).lockDate).toBeNull();
    });

    it('the sheet: the earlier years’ surplus and the year’s, in total and in each fund; still balanced', async () => {
      const r = await sheet(t.today);
      expect(r.financialYear).toMatchObject({ start: yearStart, label });
      expect(r.yearFrom).toBe(yearStart);
      expect(r.funds.map((f) => f.id)).toEqual([G, Z]);
      expect([r.earlierSurplusByFund, r.earlierSurplusPaisa]).toEqual([
        { [G]: 38_000, [Z]: 9_000 },
        47_000,
      ]);
      expect([r.yearSurplusByFund, r.yearSurplusPaisa]).toEqual([
        { [G]: -26_000, [Z]: 0 },
        -26_000,
      ]);
      // Together the one line they replace.
      expect([r.surplusByFund, r.surplusPaisa]).toEqual([{ [G]: 12_000, [Z]: 9_000 }, 21_000]);
      expect([r.claimsByFund, r.claimsPaisa]).toEqual([r.assets.byFund, r.assets.totalPaisa]);
      expect([r.assets.totalPaisa, r.balanced]).toEqual([21_000, true]);
      // One fund: its own parts.
      const zakat = await sheet(t.today, Z);
      expect([zakat.earlierSurplusPaisa, zakat.yearSurplusPaisa, zakat.balanced]).toEqual([
        9_000,
        0,
        true,
      ]);
      // On the year's first day: everything before is earlier, the year's part is nothing yet.
      const first = await sheet(yearStart);
      expect([first.earlierSurplusPaisa, first.yearSurplusPaisa, first.yearFrom]).toEqual([
        47_000,
        0,
        yearStart,
      ]);
      // The day before: a year that began before the books, so no earlier part; the year's part
      // from the books' start.
      const before = await sheet(addDays(yearStart, -1));
      expect(before.financialYear.end).toBe(addDays(yearStart, -1));
      expect([before.earlierSurplusPaisa, before.yearSurplusPaisa, before.yearFrom]).toEqual([
        0,
        47_000,
        books,
      ]);
      expect(before.balanced).toBe(true);
    });

    it('CSV: both lines, the year’s label (Bangla digits in bn), negatives as numbers; no earlier line when zero', async () => {
      const en = (
        await o.get(`/accounts/reports/balance-sheet/csv?asOf=${t.today}&locale=en`).expect(200)
      ).text;
      expect(en).toContain(
        '\r\n,Surplus (deficit) of earlier financial years,380.00,90.00,470.00\r\n',
      );
      expect(en).toContain(
        `\r\n,Surplus (deficit) of financial year ${label},-260.00,0.00,-260.00\r\n`,
      );
      expect(en).not.toMatch(/,'|\(\d/);
      const bn = (await o.get(`/accounts/reports/balance-sheet/csv?asOf=${t.today}`).expect(200))
        .text;
      const bnLabel = label.replace(/[0-9]/g, (d) => '০১২৩৪৫৬৭৮৯'[Number(d)]!);
      expect(bn).toContain('\r\n,পূর্ববর্তী অর্থবছরগুলোর উদ্বৃত্ত (ঘাটতি),380.00,90.00,470.00\r\n');
      expect(bn).toContain(`\r\n,অর্থবছর ${bnLabel}-এর উদ্বৃত্ত (ঘাটতি),-260.00,0.00,-260.00\r\n`);
      // The day before the year began: one line, the year's, from the books' start.
      const before = (
        await o
          .get(`/accounts/reports/balance-sheet/csv?asOf=${addDays(yearStart, -1)}&locale=en`)
          .expect(200)
      ).text;
      expect(before).not.toContain('earlier financial years');
      expect(before).toMatch(
        /\r\n,Surplus \(deficit\) of financial year [^,]+,380\.00,90\.00,470\.00\r\n/,
      );
    });
  });
});
