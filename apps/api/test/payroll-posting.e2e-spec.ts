import { randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  type AccountFundView,
  type PayrollAdvanceDetail,
  type PayrollEmployeeView,
  type PayrollPayoutView,
  type PayrollRepaymentView,
  type PayrollRunView,
  type PayrollSetupView,
  type PostingMapsView,
  type PostingRunView,
  type PostingStatusView,
  type TrialBalanceReport,
} from '@jantrik/shared';
import type { Queue } from 'bullmq';
import {
  ACCOUNTS_POSTING_QUEUE,
  AccountsPostingProcessor,
} from '../src/accounts/accounts-posting.processor.js';
import { AccountsPostingService } from '../src/accounts/accounts-posting.service.js';
import { accountsApi, chartIds, cr, dr } from './support/accounts.js';
import { createHarness, type Harness } from './support/harness.js';
import { payrollApi, payrollSchool, type PayrollSchool } from './support/payroll.js';
import { platform, platformAdminCookie } from './support/platform.js';

/**
 * Payroll 4c (build program item 4, docs/accounts.md → Posting): payroll's money in the books
 * through 3b's posting. A run approved and paid on known numbers gives these vouchers and this
 * trial balance (the figures typed here, never recomputed); posting is once per event; voids are
 * reversals; a person's or a payslip's fund (a restricted one only when it pays salaries); a fund
 * short of money and a missing account hold their events until fixed. The queue is paused, so
 * each test decides when a run happens.
 */
describe('payroll posting into the books', () => {
  let h: Harness;
  let queue: Queue;

  beforeAll(async () => {
    h = await createHarness();
    queue = h.app.get<Queue>(getQueueToken(ACCOUNTS_POSTING_QUEUE));
    await queue.pause();
  });

  afterAll(async () => {
    await queue.resume();
    await h.close();
  });

  const GENERAL = 'সাধারণ তহবিল';

  /** An institute with PAYROLL and ACCOUNTS on, its books started 40 days ago, cash and bank in. */
  async function school() {
    const s = await payrollSchool(h, { modules: ['PAYROLL', 'ACCOUNTS'] });
    const owner = payrollApi(h, s.tokens.owner);
    const admin = payrollApi(h, s.tokens.admin);
    const accountant = payrollApi(h, s.tokens.accountant);
    await admin
      .post('/accounts/setup/start', { booksStartDate: addDays(s.today, -40) })
      .expect(201);
    const books = accountsApi(h, s.tokens.accountant);
    const ids = chartIds(await books.setup());
    const G = ids.fund[GENERAL]!;
    await books.voucher('RECEIPT', s.today, [
      dr(ids.acc.CASH!, G, 10_000_000),
      cr(ids.acc.OTHER_INCOME!, G, 10_000_000),
    ]);
    await books.voucher('RECEIPT', s.today, [
      dr(ids.acc.BANK!, G, 5_000_000),
      cr(ids.acc.OTHER_INCOME!, G, 5_000_000),
    ]);
    await owner.post('/payroll/components/defaults').expect(201);
    const setup = (await owner.get('/payroll/setup').expect(200)).body as PayrollSetupView;
    const component = (key: string) =>
      setup.components.find((c) => c.systemKey === key || c.nameEn === key)!.id;
    const add = async (
      userId: string,
      code: string,
      payout: object,
      lines: { componentId: string; amountPaisa: number }[],
      extra: object = {},
    ) => {
      const e = (
        await owner
          .post('/payroll/employees', {
            userId,
            employeeCode: code,
            designationBn: 'শিক্ষক',
            joinedOn: '2020-01-01',
            ...payout,
            ...extra,
          })
          .expect(201)
      ).body as PayrollEmployeeView;
      await owner
        .post(`/payroll/employees/${e.id}/structures`, { month: s.prev2, lines })
        .expect(201);
      return e.id;
    };
    return { s, owner, admin, accountant, books, ids, G, component, add };
  }

  const sync = async (s: PayrollSchool) =>
    (await payrollApi(h, s.tokens.accountant).post('/accounts/postings/sync').expect(200))
      .body as PostingRunView;
  const status = async (s: PayrollSchool) =>
    (await payrollApi(h, s.tokens.accountant).get('/accounts/postings').expect(200))
      .body as PostingStatusView;
  /** A voucher posted for a source key, its lines as [system key or code, fund, side, amount]. */
  const posted = async (s: PayrollSchool, key: string) => {
    const vs = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.voucher.findMany({
        where: { sourceKey: key },
        include: { lines: { include: { account: true, fund: true }, orderBy: { lineNo: 'asc' } } },
      }),
    );
    return vs.map((v) => ({
      type: v.type,
      date: v.voucherDate.toISOString().slice(0, 10),
      reverses: v.reversesId !== null,
      lines: v.lines.map((l) => [
        l.account.systemKey ?? l.account.code,
        l.fund.nameBn,
        l.side,
        l.amountPaisa,
      ]),
    }));
  };
  const postingRow = (s: PayrollSchool, key: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.accountsPosting.findFirst({ where: { sourceKey: key } }),
    );
  /** The trial balance's rows that are not zero, as [code, debit, credit], and its totals. */
  const trial = async (s: PayrollSchool, fundId?: string) => {
    const tb = (
      await payrollApi(h, s.tokens.accountant)
        .get(`/accounts/reports/trial-balance?asOf=${s.today}${fundId ? `&fundId=${fundId}` : ''}`)
        .expect(200)
    ).body as TrialBalanceReport;
    return {
      rows: tb.rows
        .filter((r) => r.debitPaisa !== 0 || r.creditPaisa !== 0)
        .map((r) => [r.account.code, r.debitPaisa, r.creditPaisa]),
      debit: tb.debitPaisa,
      credit: tb.creditPaisa,
    };
  };
  const payout = async (
    s: PayrollSchool,
    payslipId: string,
    body: { amountPaisa?: number; method?: string; reference?: string },
    expect = 201,
  ) =>
    (
      await payrollApi(h, s.tokens.accountant)
        .post(`/payroll/payslips/${payslipId}/payouts`, {
          clientRequestId: randomUUID(),
          method: 'CASH',
          paidOn: s.today,
          ...body,
        })
        .expect(expect)
    ).body as PayrollPayoutView & { code?: string };
  const slipOf = (run: PayrollRunView, code: string) =>
    run.payslipList.find((p) => p.employeeCode === code)!;

  it('a month approved and paid: each payslip’s journal, each payout, the advance and its recovery, on known numbers; once only', async () => {
    const { s, owner, admin, accountant, ids, component, add } = await school();
    const basic = component('BASIC');
    const medical = component('Medical allowance');
    await add(
      s.userIds.teacher,
      'T-001',
      { payoutMethod: 'BANK', bankName: 'Sonali Bank', bankAccountNo: '0012345678' },
      [
        { componentId: basic, amountPaisa: 1_000_000 },
        { componentId: medical, amountPaisa: 50_000 },
      ],
    );
    const staff = await add(s.userIds.staff, 'S-001', { payoutMethod: 'CASH' }, [
      { componentId: basic, amountPaisa: 800_000 },
    ]);
    // The medical allowance's expense goes to other expenses (a component's map).
    await admin
      .put('/accounts/postings/maps', {
        kind: 'PAYROLL_COMPONENT',
        componentId: medical,
        accountId: ids.acc.OTHER_EXPENSE,
      })
      .expect(200);
    // An advance of ৳2 000 to the staff member, in cash, recovered from this month's pay.
    const advance = (
      await admin
        .post('/payroll/advances', {
          clientRequestId: randomUUID(),
          employeeId: staff,
          kind: 'ADVANCE',
          amountPaisa: 200_000,
          firstMonth: s.month,
          givenOn: s.today,
          reason: 'চিকিৎসা',
          method: 'CASH',
        })
        .expect(201)
    ).body as PayrollAdvanceDetail;
    let run = (
      await accountant.post('/payroll/runs', { kind: 'MONTHLY', month: s.month }).expect(201)
    ).body as PayrollRunView;
    await accountant
      .post(`/payroll/payslips/${slipOf(run, 'T-001').id}/lines`, {
        kind: 'DEDUCTION',
        labelBn: 'বিলম্ব জরিমানা',
        amountPaisa: 30_000,
        reason: 'তিন দিন দেরি',
      })
      .expect(201);
    run = await owner.approve(run.id);
    const t = slipOf(run, 'T-001');
    const g = slipOf(run, 'S-001');
    expect([t.netPaisa, g.netPaisa]).toEqual([1_020_000, 600_000]);
    const p1 = await payout(s, t.id, {
      amountPaisa: 500_000,
      method: 'BANK',
      reference: 'TRF-0001',
    });
    const p2 = await payout(s, t.id, {
      amountPaisa: 520_000,
      method: 'CHEQUE',
      reference: 'CHQ-1234',
    });
    const p3 = await payout(s, g.id, { amountPaisa: 600_000 });

    // Nothing is in the books until a run: the payroll writes never wait for one.
    expect(await posted(s, `payroll-payslip:${t.id}`)).toEqual([]);
    const first = await sync(s);
    expect(first).toMatchObject({ posted: 6, newlyHeld: 0, heldCount: 0 });

    expect(await posted(s, `payroll-payout:${advance.payouts[0]!.id}`)).toEqual([
      {
        type: 'PAYMENT',
        date: s.today,
        reverses: false,
        lines: [
          ['STAFF_ADVANCES', GENERAL, 'DEBIT', 200_000],
          ['CASH', GENERAL, 'CREDIT', 200_000],
        ],
      },
    ]);
    expect(await posted(s, `payroll-payslip:${t.id}`)).toEqual([
      {
        type: 'JOURNAL',
        date: s.today,
        reverses: false,
        lines: [
          ['SALARY', GENERAL, 'DEBIT', 1_000_000],
          ['OTHER_EXPENSE', GENERAL, 'DEBIT', 50_000],
          ['SALARIES_PAYABLE', GENERAL, 'CREDIT', 1_020_000],
          ['SALARY_DEDUCTIONS', GENERAL, 'CREDIT', 30_000],
        ],
      },
    ]);
    expect((await posted(s, `payroll-payslip:${g.id}`))[0]!.lines).toEqual([
      ['SALARY', GENERAL, 'DEBIT', 800_000],
      ['SALARIES_PAYABLE', GENERAL, 'CREDIT', 600_000],
      ['STAFF_ADVANCES', GENERAL, 'CREDIT', 200_000],
    ]);
    expect((await posted(s, `payroll-payout:${p1.id}`))[0]!.lines).toEqual([
      ['SALARIES_PAYABLE', GENERAL, 'DEBIT', 500_000],
      ['BANK', GENERAL, 'CREDIT', 500_000],
    ]);
    // A cheque is paid from the bank.
    expect((await posted(s, `payroll-payout:${p2.id}`))[0]!.lines).toEqual([
      ['SALARIES_PAYABLE', GENERAL, 'DEBIT', 520_000],
      ['BANK', GENERAL, 'CREDIT', 520_000],
    ]);
    expect((await posted(s, `payroll-payout:${p3.id}`))[0]).toMatchObject({ type: 'PAYMENT' });

    // The trial balance, typed: cash 100 000 − 2 000 − 6 000; bank 50 000 − 5 000 − 5 200;
    // salaries 18 000; medical (other expenses) 500; deductions 300; payable and advances at 0.
    expect(await trial(s)).toEqual({
      rows: [
        ['1001', 9_200_000, 0],
        ['1101', 3_980_000, 0],
        ['4301', 0, 15_000_000],
        ['4302', 0, 30_000],
        ['5001', 1_800_000, 0],
        ['5901', 50_000, 0],
      ],
      debit: 15_030_000,
      credit: 15_030_000,
    });

    // Once only: another run, and a replayed job, post nothing more.
    expect(await sync(s)).toMatchObject({ posted: 0, skipped: 0, newlyHeld: 0 });
    const service = h.app.get(AccountsPostingService);
    expect(await service.run(s.tenantId, { sweep: true, heldMax: 100 })).toMatchObject({
      posted: 0,
      skipped: 0,
      held: 0,
    });

    // Voids: the staff member's payout, then their payslip (its recovery given back to the
    // advance): each a reversal dated the void's day; the trial balance moves back exactly.
    await admin.post(`/payroll/payouts/${p3.id}/void`, { reason: 'ভুল এন্ট্রি' }).expect(200);
    await owner.post(`/payroll/payslips/${g.id}/void`, { reason: 'ভুল হিসাব' }).expect(200);
    expect(await sync(s)).toMatchObject({ posted: 2, newlyHeld: 0 });
    expect(await posted(s, `payroll-payout-void:${p3.id}`)).toEqual([
      {
        type: 'RECEIPT',
        date: s.today,
        reverses: true,
        lines: [
          ['SALARIES_PAYABLE', GENERAL, 'CREDIT', 600_000],
          ['CASH', GENERAL, 'DEBIT', 600_000],
        ],
      },
    ]);
    expect((await posted(s, `payroll-payslip-void:${g.id}`))[0]).toMatchObject({
      type: 'JOURNAL',
      reverses: true,
      lines: [
        ['SALARY', GENERAL, 'CREDIT', 800_000],
        ['SALARIES_PAYABLE', GENERAL, 'DEBIT', 600_000],
        ['STAFF_ADVANCES', GENERAL, 'DEBIT', 200_000],
      ],
    });
    expect(await trial(s)).toEqual({
      rows: [
        ['1001', 9_800_000, 0],
        ['1101', 3_980_000, 0],
        ['1301', 200_000, 0],
        ['4301', 0, 15_000_000],
        ['4302', 0, 30_000],
        ['5001', 1_000_000, 0],
        ['5901', 50_000, 0],
      ],
      debit: 15_030_000,
      credit: 15_030_000,
    });
    // The advance, open again, repaid in cash: a receipt into cash from staff advances.
    const repaid = (
      await accountant
        .post(`/payroll/advances/${advance.id}/repayments`, {
          clientRequestId: randomUUID(),
          amountPaisa: 200_000,
          method: 'CASH',
          paidOn: s.today,
        })
        .expect(201)
    ).body as PayrollRepaymentView;
    await sync(s);
    expect((await posted(s, `payroll-repayment:${repaid.id}`))[0]).toMatchObject({
      type: 'RECEIPT',
      lines: [
        ['CASH', GENERAL, 'DEBIT', 200_000],
        ['STAFF_ADVANCES', GENERAL, 'CREDIT', 200_000],
      ],
    });
  });

  it('which fund pays it: a restricted fund only when it pays salaries; a payslip’s own choice, flagged; a short fund waits, then posts', async () => {
    const { s, owner, admin, accountant, ids, G, component, add } = await school();
    const zakat = (
      (await admin.post('/accounts/funds', { nameBn: 'যাকাত তহবিল', restricted: true }).expect(201))
        .body as AccountFundView[]
    ).find((f) => f.nameBn === 'যাকাত তহবিল')!;
    const teacher = await add(s.userIds.teacher, 'T-001', { payoutMethod: 'CASH' }, [
      { componentId: component('BASIC'), amountPaisa: 1_000_000 },
    ]);
    const edit = (payingFundId: string | null, expect: number) =>
      owner
        .patch(`/payroll/employees/${teacher}`, {
          employeeCode: 'T-001',
          designationBn: 'শিক্ষক',
          joinedOn: '2020-01-01',
          payoutMethod: 'CASH',
          payingFundId,
        })
        .expect(expect);
    // Zakat stays safe: a restricted fund pays no salary until it says so.
    expect((await edit(zakat.id, 422)).body.code).toBe('FUND_RESTRICTED');
    let setup = (await accountant.get('/payroll/setup').expect(200)).body as PayrollSetupView;
    expect(setup.funds.map((f) => f.nameBn)).toEqual([GENERAL]);
    await admin.patch(`/accounts/funds/${zakat.id}`, { paysSalaries: true }).expect(200);
    setup = (await accountant.get('/payroll/setup').expect(200)).body as PayrollSetupView;
    expect(setup.funds.map((f) => f.nameBn)).toEqual([GENERAL, 'যাকাত তহবিল']);
    expect(((await edit(zakat.id, 200)).body as PayrollEmployeeView).payingFundId).toBe(zakat.id);

    // The draft takes the person's fund; the preparer may choose another, flagged and audited.
    let run = (
      await accountant.post('/payroll/runs', { kind: 'MONTHLY', month: s.month }).expect(201)
    ).body as PayrollRunView;
    const slip = slipOf(run, 'T-001');
    expect(slip).toMatchObject({ fundId: zakat.id, fundChosen: false });
    run = (await accountant.put(`/payroll/payslips/${slip.id}/fund`, { fundId: G }).expect(200))
      .body as PayrollRunView;
    expect(slipOf(run, 'T-001')).toMatchObject({ fundId: G, fundChosen: true });
    expect(run.flags.map((f) => f.kind)).toContain('FUND_CHOSEN');
    // Computing again keeps the choice; back to the person's own.
    run = (await accountant.post(`/payroll/runs/${run.id}/recompute`).expect(200))
      .body as PayrollRunView;
    expect(slipOf(run, 'T-001')).toMatchObject({ fundId: G, fundChosen: true });
    run = (await accountant.put(`/payroll/payslips/${slip.id}/fund`, { fundId: null }).expect(200))
      .body as PayrollRunView;
    expect(slipOf(run, 'T-001')).toMatchObject({ fundId: zakat.id, fundChosen: false });
    run = await owner.approve(run.id);

    // The accrual posts (no money moves); paying from zakat, which has no money, waits.
    const p = await payout(s, slip.id, { amountPaisa: 1_000_000 });
    const r1 = await sync(s);
    expect(r1).toMatchObject({ posted: 1, newlyHeld: 1 });
    expect((await posted(s, `payroll-payslip:${slip.id}`))[0]!.lines).toEqual([
      ['SALARY', 'যাকাত তহবিল', 'DEBIT', 1_000_000],
      ['SALARIES_PAYABLE', 'যাকাত তহবিল', 'CREDIT', 1_000_000],
    ]);
    expect(await postingRow(s, `payroll-payout:${p.id}`)).toMatchObject({
      status: 'HELD',
      reason: 'FUND_BALANCE_LOW',
    });
    expect((await status(s)).held).toEqual([
      expect.objectContaining({
        source: 'payroll-payout',
        sourceId: p.id,
        reason: 'FUND_BALANCE_LOW',
      }),
    ]);
    // Money moved into zakat; "Post now" tries the held one again: it posts.
    await accountant
      .post('/accounts/fund-transfers', {
        fromFundId: G,
        toFundId: zakat.id,
        fromAccountId: ids.acc.CASH,
        toAccountId: ids.acc.CASH,
        amountPaisa: 1_000_000,
        date: s.today,
        narration: 'বেতনের জন্য',
        clientRequestId: randomUUID(),
      })
      .expect(201);
    expect(await sync(s)).toMatchObject({ posted: 1, heldCount: 0 });
    expect((await posted(s, `payroll-payout:${p.id}`))[0]!.lines).toEqual([
      ['SALARIES_PAYABLE', 'যাকাত তহবিল', 'DEBIT', 1_000_000],
      ['CASH', 'যাকাত তহবিল', 'CREDIT', 1_000_000],
    ]);
    const zakatTb = await trial(s, zakat.id);
    expect(zakatTb.debit).toBe(zakatTb.credit);
    expect(zakatTb.rows).toEqual([
      ['3101', 0, 1_000_000],
      ['5001', 1_000_000, 0],
    ]);

    // "Pays salaries" turned off later: money paid from zakat for salaries waits (RESTRICTED):
    // an advance given to the teacher (from their fund, zakat) is held, never moved.
    await admin.patch(`/accounts/funds/${zakat.id}`, { paysSalaries: false }).expect(200);
    const adv = (
      await admin
        .post('/payroll/advances', {
          clientRequestId: randomUUID(),
          employeeId: teacher,
          kind: 'ADVANCE',
          amountPaisa: 10_000,
          firstMonth: s.month,
          givenOn: s.today,
          reason: 'জরুরি',
          method: 'CASH',
        })
        .expect(201)
    ).body as PayrollAdvanceDetail;
    expect(await sync(s)).toMatchObject({ posted: 0, newlyHeld: 1 });
    expect(await postingRow(s, `payroll-payout:${adv.payouts[0]!.id}`)).toMatchObject({
      status: 'HELD',
      reason: 'RESTRICTED',
    });
    // The payroll write itself never waited for, nor failed because of, the books.
    expect(adv.status).toBe('ACTIVE');
  });

  it('books started before 4c: no salaries payable account; the payslip waits (MAPPING) until one is picked', async () => {
    const { s, owner, admin, accountant, ids, component, add } = await school();
    await add(s.userIds.teacher, 'T-001', { payoutMethod: 'CASH' }, [
      { componentId: component('BASIC'), amountPaisa: 700_000 },
    ]);
    // As if the chart were made before 4c: its 2002 is closed and no map points anywhere.
    await admin
      .patch(`/accounts/chart/${ids.acc.SALARIES_PAYABLE}`, { isActive: false })
      .expect(200);
    let run = (
      await accountant.post('/payroll/runs', { kind: 'MONTHLY', month: s.month }).expect(201)
    ).body as PayrollRunView;
    run = await owner.approve(run.id);
    const slip = slipOf(run, 'T-001');
    expect(await sync(s)).toMatchObject({ posted: 0, newlyHeld: 1 });
    expect(await postingRow(s, `payroll-payslip:${slip.id}`)).toMatchObject({
      status: 'HELD',
      reason: 'MAPPING',
    });
    const maps = (await accountant.get('/accounts/postings/maps').expect(200))
      .body as PostingMapsView;
    expect(maps.payroll.accounts.map((a) => [a.kind, a.isDefault])).toEqual([
      ['PAYROLL_PAYABLE', true],
      ['PAYROLL_ADVANCES', true],
      ['PAYROLL_DEDUCTIONS', true],
    ]);
    // Picked: the ordinary payables account. An expense account does not fit.
    await admin
      .put('/accounts/postings/maps', { kind: 'PAYROLL_PAYABLE', accountId: ids.acc.SALARY })
      .expect(422);
    await accountant
      .put('/accounts/postings/maps', { kind: 'PAYROLL_PAYABLE', accountId: ids.acc.PAYABLES })
      .expect(403);
    await admin
      .put('/accounts/postings/maps', { kind: 'PAYROLL_PAYABLE', accountId: ids.acc.PAYABLES })
      .expect(200);
    expect(await sync(s)).toMatchObject({ posted: 1, heldCount: 0 });
    expect((await posted(s, `payroll-payslip:${slip.id}`))[0]!.lines).toEqual([
      ['SALARY', GENERAL, 'DEBIT', 700_000],
      ['PAYABLES', GENERAL, 'CREDIT', 700_000],
    ]);
  });

  it('ACCOUNTS off: payroll works and nothing posts; switched on, the books catch up; a payroll write never fails for posting', async () => {
    const { s, owner, accountant, component, add } = await school();
    await add(s.userIds.teacher, 'T-001', { payoutMethod: 'CASH' }, [
      { componentId: component('BASIC'), amountPaisa: 900_000 },
    ]);
    const processor = h.app.get(AccountsPostingProcessor);
    const cookie = await platformAdminCookie(h);
    const accounts = (enabled: boolean) =>
      platform(h, cookie)
        .put(`/platform/institutes/${s.tenantId}/modules/ACCOUNTS`)
        .send({ enabled })
        .expect(200);
    const queued = vi.spyOn(processor, 'enqueue');
    let slip: string;
    let paid: PayrollPayoutView;
    await accounts(false);
    try {
      let run = (
        await accountant.post('/payroll/runs', { kind: 'MONTHLY', month: s.month }).expect(201)
      ).body as PayrollRunView;
      run = await owner.approve(run.id);
      slip = slipOf(run, 'T-001').id;
      paid = await payout(s, slip, { amountPaisa: 400_000 });
      // After the commits' callbacks: nothing queued for an institute without ACCOUNTS.
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(queued).not.toHaveBeenCalledWith(s.tenantId);
      await accountant.post('/accounts/postings/sync').expect(403);
    } finally {
      queued.mockRestore();
      await accounts(true);
    }
    expect(
      await withTenant(h.prisma, s.tenantId, (tx) =>
        tx.accountsPosting.count({ where: { sourceKey: { startsWith: 'payroll-' } } }),
      ),
    ).toBe(0);

    // The books "down": the queueing throws; the payroll write still succeeds.
    const broken = vi.spyOn(processor, 'enqueue').mockImplementation(() => {
      throw new Error('redis is down');
    });
    let rest: PayrollPayoutView;
    try {
      rest = await payout(s, slip, { amountPaisa: 500_000 });
      expect(rest.amountPaisa).toBe(500_000);
    } finally {
      broken.mockRestore();
    }

    // Switched on again: the next run posts everything from the books' start.
    expect(await sync(s)).toMatchObject({ posted: 3, heldCount: 0 });
    expect((await posted(s, `payroll-payslip:${slip}`))[0]!.lines).toEqual([
      ['SALARY', GENERAL, 'DEBIT', 900_000],
      ['SALARIES_PAYABLE', GENERAL, 'CREDIT', 900_000],
    ]);
    expect((await posted(s, `payroll-payout:${paid.id}`))[0]!.lines).toEqual([
      ['SALARIES_PAYABLE', GENERAL, 'DEBIT', 400_000],
      ['CASH', GENERAL, 'CREDIT', 400_000],
    ]);
    expect((await posted(s, `payroll-payout:${rest.id}`))[0]!.type).toBe('PAYMENT');
    expect(await sync(s)).toMatchObject({ posted: 0 });
  });
});
