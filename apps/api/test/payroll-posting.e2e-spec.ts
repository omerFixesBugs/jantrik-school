import { randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  addMonths,
  type AccountFundView,
  type DonationFundView,
  type OpeningPayrollView,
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
import { lockPosting } from '../src/accounts/accounts-posting-maps.service.js';
import { AccountsPostingService } from '../src/accounts/accounts-posting.service.js';
import { isPayrollMoneyWrite } from '../src/payroll/payroll-money-events.js';
import { accountsApi, chartIds, cr, dr } from './support/accounts.js';
import { createHarness, type Harness } from './support/harness.js';
import { payrollApi, payrollSchool, type PayrollSchool } from './support/payroll.js';
import { ownerClient, platform, platformAdminCookie } from './support/platform.js';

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

  /**
   * An institute with PAYROLL and ACCOUNTS on, its books started `startedDaysAgo` days ago (40),
   * cash and bank in (today).
   */
  async function school(
    modules: NonNullable<Parameters<typeof payrollSchool>[1]>['modules'] = ['PAYROLL', 'ACCOUNTS'],
    startedDaysAgo = 40,
  ) {
    const s = await payrollSchool(h, { modules });
    const owner = payrollApi(h, s.tokens.owner);
    const admin = payrollApi(h, s.tokens.admin);
    const accountant = payrollApi(h, s.tokens.accountant);
    await admin
      .post('/accounts/setup/start', { booksStartDate: addDays(s.today, -startedDaysAgo) })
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
    body: { amountPaisa?: number; method?: string; reference?: string; paidOn?: string },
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
  const openingPayroll = async (s: PayrollSchool) =>
    (await payrollApi(h, s.tokens.admin).get('/accounts/postings/opening-payroll').expect(200))
      .body as OpeningPayrollView;

  /**
   * Back-dates a run's approval and its payslips' issue to noon of `day` (Dhaka), to put them
   * before the books' start. As the schema owner, with the guards that freeze an approved run and
   * an issued payslip off inside that one transaction only (they never change otherwise; PB-85).
   */
  async function backDate(s: PayrollSchool, runId: string, day: string) {
    const at = new Date(`${day}T06:00:00.000Z`);
    const owner = ownerClient();
    try {
      await withTenant(owner, s.tenantId, async (tx) => {
        await tx.$executeRawUnsafe('ALTER TABLE payroll_runs DISABLE TRIGGER payroll_runs_guard');
        await tx.$executeRawUnsafe(
          'ALTER TABLE payroll_payslips DISABLE TRIGGER payroll_payslips_guard',
        );
        await tx.$executeRaw`UPDATE payroll_runs SET approved_at = ${at} WHERE id = ${runId}::uuid`;
        await tx.$executeRaw`
          UPDATE payroll_payslips SET issued_at = ${at}
           WHERE run_id = ${runId}::uuid AND issued_at IS NOT NULL`;
        // The deferred checks of these rows run now: a table with pending ones is never altered.
        await tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE');
        await tx.$executeRawUnsafe(
          'ALTER TABLE payroll_payslips ENABLE TRIGGER payroll_payslips_guard',
        );
        await tx.$executeRawUnsafe('ALTER TABLE payroll_runs ENABLE TRIGGER payroll_runs_guard');
      });
    } finally {
      await owner.$disconnect();
    }
  }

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
    // Every fund is listed (so a payslip's fund always shows by its name), with whether it may
    // pay salaries now (review round 1 of #84).
    let setup = (await accountant.get('/payroll/setup').expect(200)).body as PayrollSetupView;
    expect(setup.funds.map((f) => [f.nameBn, f.canPaySalaries, f.isActive])).toEqual([
      [GENERAL, true, true],
      ['যাকাত তহবিল', false, true],
    ]);
    await admin.patch(`/accounts/funds/${zakat.id}`, { paysSalaries: true }).expect(200);
    setup = (await accountant.get('/payroll/setup').expect(200)).body as PayrollSetupView;
    expect(setup.funds.map((f) => [f.nameBn, f.canPaySalaries])).toEqual([
      [GENERAL, true],
      ['যাকাত তহবিল', true],
    ]);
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
    // Choosing the person's own fund is "the person's own", never a flagged choice (review round 1
    // of #84); none of these draft changes queues a posting run, the approval does (PB-73).
    const processor = h.app.get(AccountsPostingProcessor);
    const queued = vi.spyOn(processor, 'enqueue');
    try {
      run = (
        await accountant.put(`/payroll/payslips/${slip.id}/fund`, { fundId: zakat.id }).expect(200)
      ).body as PayrollRunView;
      expect(slipOf(run, 'T-001')).toMatchObject({ fundId: zakat.id, fundChosen: false });
      expect(run.flags.map((f) => f.kind)).not.toContain('FUND_CHOSEN');
      await accountant.post(`/payroll/runs/${run.id}/recompute`).expect(200);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(queued).not.toHaveBeenCalledWith(s.tenantId);
      run = await owner.approve(run.id);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(queued).toHaveBeenCalledWith(s.tenantId);
    } finally {
      queued.mockRestore();
    }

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
    // an advance given to the teacher (from their fund, zakat) before is held, never moved; a new
    // one is refused while their fund cannot pay (review round 1 of #84, PB-72).
    const give = (expect: number) =>
      admin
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
        .expect(expect);
    const adv = (await give(201)).body as PayrollAdvanceDetail;
    await admin.patch(`/accounts/funds/${zakat.id}`, { paysSalaries: false }).expect(200);
    expect((await give(409)).body).toMatchObject({
      code: 'ADVANCE_FUND_CANNOT_PAY',
      fundId: zakat.id,
      because: 'FUND_RESTRICTED',
    });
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

  // ──────────────────────── Review round 1 of #84 ────────────────────────

  it('an advance from General recovered on a payslip paid from zakat: each fund bears its part; per-fund trial balances after the approval, the payout and the void (PB-67)', async () => {
    const { s, owner, admin, accountant, ids, G, component, add } = await school();
    const ZAKAT = 'যাকাত তহবিল';
    const zakat = (
      (await admin.post('/accounts/funds', { nameBn: ZAKAT, restricted: true }).expect(201))
        .body as AccountFundView[]
    ).find((f) => f.nameBn === ZAKAT)!;
    await admin.patch(`/accounts/funds/${zakat.id}`, { paysSalaries: true }).expect(200);
    const staff = await add(s.userIds.staff, 'S-001', { payoutMethod: 'CASH' }, [
      { componentId: component('BASIC'), amountPaisa: 800_000 },
    ]);
    // ৳2 000 given from General (the person's fund that day), in cash.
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
    // From now on zakat pays the person; the advance keeps its fund (PB-29). ৳10 000 into zakat.
    await owner
      .patch(`/payroll/employees/${staff}`, {
        employeeCode: 'S-001',
        designationBn: 'শিক্ষক',
        joinedOn: '2020-01-01',
        payoutMethod: 'CASH',
        payingFundId: zakat.id,
      })
      .expect(200);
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
    let run = (
      await accountant.post('/payroll/runs', { kind: 'MONTHLY', month: s.month }).expect(201)
    ).body as PayrollRunView;
    run = await owner.approve(run.id);
    const slip = slipOf(run, 'S-001');
    expect(slip).toMatchObject({ fundId: zakat.id, netPaisa: 600_000 });

    // Approved: zakat bears the net (৳6 000, owed); General the ৳2 000 recovered of its advance.
    expect(await sync(s)).toMatchObject({ posted: 2, newlyHeld: 0, heldCount: 0 });
    expect((await posted(s, `payroll-payout:${advance.payouts[0]!.id}`))[0]!.lines).toEqual([
      ['STAFF_ADVANCES', GENERAL, 'DEBIT', 200_000],
      ['CASH', GENERAL, 'CREDIT', 200_000],
    ]);
    expect(await posted(s, `payroll-payslip:${slip.id}`)).toEqual([
      {
        type: 'JOURNAL',
        date: s.today,
        reverses: false,
        lines: [
          ['SALARY', ZAKAT, 'DEBIT', 600_000],
          ['SALARIES_PAYABLE', ZAKAT, 'CREDIT', 600_000],
          ['SALARY', GENERAL, 'DEBIT', 200_000],
          ['STAFF_ADVANCES', GENERAL, 'CREDIT', 200_000],
        ],
      },
    ]);
    // General: cash 100 000 − 2 000 − 10 000; bank 50 000; transferred out 10 000; salaries
    // 2 000; staff advances back at 0. Zakat: cash 10 000 in; salaries 6 000 owed.
    const generalAfterApproval = {
      rows: [
        ['1001', 8_800_000, 0],
        ['1101', 5_000_000, 0],
        ['3101', 1_000_000, 0],
        ['4301', 0, 15_000_000],
        ['5001', 200_000, 0],
      ],
      debit: 15_000_000,
      credit: 15_000_000,
    };
    expect(await trial(s, G)).toEqual(generalAfterApproval);
    expect(await trial(s, zakat.id)).toEqual({
      rows: [
        ['1001', 1_000_000, 0],
        ['2002', 0, 600_000],
        ['3101', 0, 1_000_000],
        ['5001', 600_000, 0],
      ],
      debit: 1_600_000,
      credit: 1_600_000,
    });

    // Paid in cash from zakat.
    const paid = await payout(s, slip.id, { amountPaisa: 600_000 });
    expect(await sync(s)).toMatchObject({ posted: 1, newlyHeld: 0 });
    expect((await posted(s, `payroll-payout:${paid.id}`))[0]!.lines).toEqual([
      ['SALARIES_PAYABLE', ZAKAT, 'DEBIT', 600_000],
      ['CASH', ZAKAT, 'CREDIT', 600_000],
    ]);
    expect(await trial(s, G)).toEqual(generalAfterApproval);
    expect(await trial(s, zakat.id)).toEqual({
      rows: [
        ['1001', 400_000, 0],
        ['3101', 0, 1_000_000],
        ['5001', 600_000, 0],
      ],
      debit: 1_000_000,
      credit: 1_000_000,
    });

    // Voided (the payout, then the payslip): the exact mirror, in both funds.
    await admin.post(`/payroll/payouts/${paid.id}/void`, { reason: 'ভুল এন্ট্রি' }).expect(200);
    await owner.post(`/payroll/payslips/${slip.id}/void`, { reason: 'ভুল হিসাব' }).expect(200);
    expect(await sync(s)).toMatchObject({ posted: 2, newlyHeld: 0 });
    expect(await posted(s, `payroll-payslip-void:${slip.id}`)).toEqual([
      {
        type: 'JOURNAL',
        date: s.today,
        reverses: true,
        lines: [
          ['SALARY', ZAKAT, 'CREDIT', 600_000],
          ['SALARIES_PAYABLE', ZAKAT, 'DEBIT', 600_000],
          ['SALARY', GENERAL, 'CREDIT', 200_000],
          ['STAFF_ADVANCES', GENERAL, 'DEBIT', 200_000],
        ],
      },
    ]);
    expect(await trial(s, G)).toEqual({
      rows: [
        ['1001', 8_800_000, 0],
        ['1101', 5_000_000, 0],
        ['1301', 200_000, 0],
        ['3101', 1_000_000, 0],
        ['4301', 0, 15_000_000],
      ],
      debit: 15_000_000,
      credit: 15_000_000,
    });
    expect(await trial(s, zakat.id)).toEqual({
      rows: [
        ['1001', 1_000_000, 0],
        ['3101', 0, 1_000_000],
      ],
      debit: 1_000_000,
      credit: 1_000_000,
    });
  });

  it('from before the books’ start, voided after it: an advance’s payout given back posts even into a fund that no longer pays salaries; a repayment’s void (money out) waits for "pays salaries" (PB-71)', async () => {
    const s = await payrollSchool(h, { modules: ['PAYROLL', 'ACCOUNTS'] });
    const owner = payrollApi(h, s.tokens.owner);
    const admin = payrollApi(h, s.tokens.admin);
    const accountant = payrollApi(h, s.tokens.accountant);
    // The books start 10 days ago; the advance was given 20 days ago and repaid in part 15 days ago.
    await admin
      .post('/accounts/setup/start', { booksStartDate: addDays(s.today, -10) })
      .expect(201);
    const ZAKAT = 'যাকাত তহবিল';
    const zakat = (
      (await admin.post('/accounts/funds', { nameBn: ZAKAT, restricted: true }).expect(201))
        .body as AccountFundView[]
    ).find((f) => f.nameBn === ZAKAT)!;
    await admin.patch(`/accounts/funds/${zakat.id}`, { paysSalaries: true }).expect(200);
    await owner.post('/payroll/components/defaults').expect(201);
    const staff = (
      await owner
        .post('/payroll/employees', {
          userId: s.userIds.staff,
          employeeCode: 'S-001',
          designationBn: 'প্রহরী',
          joinedOn: '2020-01-01',
          payoutMethod: 'CASH',
          payingFundId: zakat.id,
        })
        .expect(201)
    ).body as PayrollEmployeeView;
    const advance = (
      await admin
        .post('/payroll/advances', {
          clientRequestId: randomUUID(),
          employeeId: staff.id,
          kind: 'ADVANCE',
          amountPaisa: 300_000,
          firstMonth: s.month,
          givenOn: addDays(s.today, -20),
          reason: 'চিকিৎসা',
          method: 'CASH',
        })
        .expect(201)
    ).body as PayrollAdvanceDetail;
    const repaid = (
      await accountant
        .post(`/payroll/advances/${advance.id}/repayments`, {
          clientRequestId: randomUUID(),
          amountPaisa: 100_000,
          method: 'CASH',
          paidOn: addDays(s.today, -15),
        })
        .expect(201)
    ).body as PayrollRepaymentView;
    // Both before the books' start: theirs (the opening balances); never read.
    expect(await sync(s)).toMatchObject({ posted: 0, newlyHeld: 0, heldCount: 0 });
    expect(await postingRow(s, `payroll-payout:${advance.payouts[0]!.id}`)).toBeNull();

    // Zakat stops paying salaries; both are voided today.
    await admin.patch(`/accounts/funds/${zakat.id}`, { paysSalaries: false }).expect(200);
    await admin
      .post(`/payroll/repayments/${repaid.id}/void`, { reason: 'ভুল এন্ট্রি' })
      .expect(200);
    await admin.post(`/payroll/advances/${advance.id}/void`, { reason: 'ভুল এন্ট্রি' }).expect(200);
    const payoutId = advance.payouts[0]!.id;
    expect(await sync(s)).toMatchObject({ posted: 1, newlyHeld: 1 });
    // The advance's money comes back into zakat: no restriction stops money coming in.
    expect(await posted(s, `payroll-payout-void:${payoutId}`)).toEqual([
      {
        type: 'RECEIPT',
        date: s.today,
        reverses: false,
        lines: [
          ['STAFF_ADVANCES', ZAKAT, 'CREDIT', 300_000],
          ['CASH', ZAKAT, 'DEBIT', 300_000],
        ],
      },
    ]);
    // The repayment's void takes money out of zakat for a salary advance: it waits.
    expect(await postingRow(s, `payroll-repayment-void:${repaid.id}`)).toMatchObject({
      status: 'HELD',
      reason: 'RESTRICTED',
    });
    // "Pays salaries" on again: it posts.
    await admin.patch(`/accounts/funds/${zakat.id}`, { paysSalaries: true }).expect(200);
    expect(await sync(s)).toMatchObject({ posted: 1, heldCount: 0 });
    expect((await posted(s, `payroll-repayment-void:${repaid.id}`))[0]!.lines).toEqual([
      ['CASH', ZAKAT, 'CREDIT', 100_000],
      ['STAFF_ADVANCES', ZAKAT, 'DEBIT', 100_000],
    ]);
    expect(await trial(s, zakat.id)).toEqual({
      rows: [
        ['1001', 200_000, 0],
        ['1301', 0, 200_000],
      ],
      debit: 200_000,
      credit: 200_000,
    });
  });

  it('a fund holding a donation fund’s money pays salaries only when it says so, as a restricted one (PB-68)', async () => {
    const { s, owner, admin, accountant, ids, component, add } = await school([
      'PAYROLL',
      'ACCOUNTS',
      'DONATIONS',
    ]);
    const BUILDING = 'ভবন তহবিল';
    const building = (
      (await admin.post('/accounts/funds', { nameBn: BUILDING }).expect(201))
        .body as AccountFundView[]
    ).find((f) => f.nameBn === BUILDING)!;
    // The teacher is paid from it while it is an ordinary fund.
    await add(
      s.userIds.teacher,
      'T-001',
      { payoutMethod: 'CASH' },
      [{ componentId: component('BASIC'), amountPaisa: 500_000 }],
      { payingFundId: building.id },
    );
    // Then a donation fund's money goes into it.
    const df = (
      await admin
        .post('/donations/funds', {
          kind: 'CONSTRUCTION',
          nameBn: 'ভবন নির্মাণ',
          receiptPrefix: 'BN',
          restricted: false,
        })
        .expect(201)
    ).body as DonationFundView;
    await admin
      .put('/accounts/postings/maps', {
        kind: 'DONATION_FUND',
        donationFundId: df.id,
        accountId: ids.acc.DONATION_GENERAL,
        payoutAccountId: ids.acc.HELP_PAID,
        fundId: building.id,
      })
      .expect(200);
    const books = (await accountant.get('/accounts/funds').expect(200)).body as AccountFundView[];
    expect(books.find((f) => f.id === building.id)).toMatchObject({
      restricted: false,
      donationLinked: true,
      paysSalaries: false,
    });
    let setup = (await accountant.get('/payroll/setup').expect(200)).body as PayrollSetupView;
    expect(setup.funds.find((f) => f.id === building.id)).toMatchObject({
      canPaySalaries: false,
    });
    // No one else is put on it, and nothing is given from it.
    const staff = await add(s.userIds.staff, 'S-001', { payoutMethod: 'CASH' }, [
      { componentId: component('BASIC'), amountPaisa: 400_000 },
    ]);
    const onIt = await owner
      .patch(`/payroll/employees/${staff}`, {
        employeeCode: 'S-001',
        designationBn: 'শিক্ষক',
        joinedOn: '2020-01-01',
        payoutMethod: 'CASH',
        payingFundId: building.id,
      })
      .expect(422);
    expect(onIt.body.code).toBe('FUND_DONATION');
    // The teacher's payslip (their fund, set before) waits: RESTRICTED.
    let run = (
      await accountant.post('/payroll/runs', { kind: 'MONTHLY', month: s.month }).expect(201)
    ).body as PayrollRunView;
    const chosen = await accountant
      .put(`/payroll/payslips/${slipOf(run, 'S-001').id}/fund`, { fundId: building.id })
      .expect(422);
    expect(chosen.body.code).toBe('FUND_DONATION');
    run = await owner.approve(run.id);
    const slip = slipOf(run, 'T-001');
    expect(slip.fundId).toBe(building.id);
    expect(await sync(s)).toMatchObject({ newlyHeld: 1 });
    expect(await postingRow(s, `payroll-payslip:${slip.id}`)).toMatchObject({
      status: 'HELD',
      reason: 'RESTRICTED',
    });
    // "Pays salaries" on: it posts there, and it may be chosen.
    await admin.patch(`/accounts/funds/${building.id}`, { paysSalaries: true }).expect(200);
    expect(await sync(s)).toMatchObject({ posted: 1, heldCount: 0 });
    expect((await posted(s, `payroll-payslip:${slip.id}`))[0]!.lines).toEqual([
      ['SALARY', BUILDING, 'DEBIT', 500_000],
      ['SALARIES_PAYABLE', BUILDING, 'CREDIT', 500_000],
    ]);
    setup = (await accountant.get('/payroll/setup').expect(200)).body as PayrollSetupView;
    expect(setup.funds.find((f) => f.id === building.id)).toMatchObject({ canPaySalaries: true });
  });

  it('an opening advance is never given in the books; its recoveries and repayments credit staff advances; what was outstanding at the books’ start, per fund, for the opening balances (PB-69)', async () => {
    const { s, owner, admin, accountant, ids, G, component, add } = await school();
    const teacher = await add(s.userIds.teacher, 'T-001', { payoutMethod: 'CASH' }, [
      { componentId: component('BASIC'), amountPaisa: 500_000 },
    ]);
    // A loan from before Jantrik: ৳3 000, ৳1 000 of it recovered then, ৳500 a month.
    const loan = (
      await owner
        .post('/payroll/advances', {
          clientRequestId: randomUUID(),
          employeeId: teacher,
          kind: 'LOAN',
          amountPaisa: 300_000,
          instalmentPaisa: 50_000,
          firstMonth: s.month,
          givenOn: addDays(s.today, -100),
          reason: 'পুরনো ঋণ',
          opening: true,
          openingRecoveredPaisa: 100_000,
        })
        .expect(201)
    ).body as PayrollAdvanceDetail;
    expect(loan.payouts).toEqual([]);
    const atStart = () => openingPayroll(s);
    const expected: OpeningPayrollView = {
      advances: {
        accountId: ids.acc.STAFF_ADVANCES!,
        funds: [
          {
            fund: expect.objectContaining({ id: G, nameBn: GENERAL }) as never,
            outstandingPaisa: 200_000,
            advances: 1,
          },
        ],
      },
      payable: { accountId: ids.acc.SALARIES_PAYABLE!, funds: [] },
      byHand: [],
    };
    expect(await atStart()).toEqual(expected);
    await accountant.get('/accounts/postings/opening-payroll').expect(403);

    // A month recovers ৳500; ৳200 is repaid in cash: each credits staff advances, nothing ever
    // debited it (no payout), so it is below zero in the books ...
    let run = (
      await accountant.post('/payroll/runs', { kind: 'MONTHLY', month: s.month }).expect(201)
    ).body as PayrollRunView;
    run = await owner.approve(run.id);
    const slip = slipOf(run, 'T-001');
    const repaid = (
      await accountant
        .post(`/payroll/advances/${loan.id}/repayments`, {
          clientRequestId: randomUUID(),
          amountPaisa: 20_000,
          method: 'CASH',
          paidOn: s.today,
        })
        .expect(201)
    ).body as PayrollRepaymentView;
    expect(await sync(s)).toMatchObject({ posted: 2, newlyHeld: 0 });
    expect((await posted(s, `payroll-payslip:${slip.id}`))[0]!.lines).toEqual([
      ['SALARY', GENERAL, 'DEBIT', 500_000],
      ['SALARIES_PAYABLE', GENERAL, 'CREDIT', 450_000],
      ['STAFF_ADVANCES', GENERAL, 'CREDIT', 50_000],
    ]);
    expect((await posted(s, `payroll-repayment:${repaid.id}`))[0]!.lines).toEqual([
      ['CASH', GENERAL, 'DEBIT', 20_000],
      ['STAFF_ADVANCES', GENERAL, 'CREDIT', 20_000],
    ]);
    expect((await trial(s, G)).rows).toContainEqual(['1301', 0, 70_000]);
    // ... until the opening balances hold what was outstanding at the start (unchanged by what
    // was recovered after it): then staff advances is what the loan still owes, ৳1 300.
    expect(await atStart()).toEqual(expected);
    await admin
      .put('/accounts/opening', {
        lines: [dr(ids.acc.STAFF_ADVANCES!, G, 200_000)],
        clientRequestId: randomUUID(),
      })
      .expect(200);
    expect((await trial(s, G)).rows).toContainEqual(['1301', 130_000, 0]);
    const now = (await accountant.get(`/payroll/advances/${loan.id}`).expect(200))
      .body as PayrollAdvanceDetail;
    expect(now.leftPaisa).toBe(130_000);
  });

  it('payroll’s part of the opening balances: staff advances outstanding at the start (given in Jantrik before it, or opening ones live then), salaries payable at the start, and the opening advances a voucher by hand settles; entered so, the books agree with payroll (PB-82, PB-83)', async () => {
    const { s, owner, admin, accountant, books, ids, G, component, add } = await school(
      undefined,
      10,
    );
    const basic = component('BASIC');
    const teacher = await add(s.userIds.teacher, 'T-001', { payoutMethod: 'CASH' }, [
      { componentId: basic, amountPaisa: 500_000 },
    ]);
    const staff = await add(s.userIds.staff, 'S-001', { payoutMethod: 'CASH' }, [
      { componentId: basic, amountPaisa: 400_000 },
    ]);
    const next = addMonths(s.month, 1);
    const give = async (by: ReturnType<typeof payrollApi>, body: object) =>
      (
        await by
          .post('/payroll/advances', {
            clientRequestId: randomUUID(),
            kind: 'ADVANCE',
            reason: 'চিকিৎসা',
            ...body,
          })
          .expect(201)
      ).body as PayrollAdvanceDetail;
    // Given in Jantrik 20 days ago, before the books' start (its payout is the books' past),
    // ৳1 000 of it repaid 15 days ago: ৳2 000 outstanding at the start.
    const given = await give(admin, {
      employeeId: staff,
      amountPaisa: 300_000,
      firstMonth: next,
      givenOn: addDays(s.today, -20),
      method: 'CASH',
    });
    await accountant
      .post(`/payroll/advances/${given.id}/repayments`, {
        clientRequestId: randomUUID(),
        amountPaisa: 100_000,
        method: 'CASH',
        paidOn: addDays(s.today, -15),
      })
      .expect(201);
    // A loan from before Jantrik: ৳3 000, ৳1 000 of it recovered then, ৳500 a month from now.
    const loan = await give(owner, {
      employeeId: teacher,
      kind: 'LOAN',
      amountPaisa: 300_000,
      instalmentPaisa: 50_000,
      firstMonth: s.month,
      givenOn: addDays(s.today, -100),
      opening: true,
      openingRecoveredPaisa: 100_000,
    });
    // An opening advance given 5 days ago, after the books' start: a voucher by hand.
    const late = await give(owner, {
      employeeId: staff,
      amountPaisa: 50_000,
      firstMonth: next,
      givenOn: addDays(s.today, -5),
      opening: true,
    });
    // An opening advance given 30 days ago (live at the start), voided today as a mistake.
    const wrong = await give(owner, {
      employeeId: teacher,
      amountPaisa: 80_000,
      firstMonth: next,
      givenOn: addDays(s.today, -30),
      opening: true,
    });
    // This month's run, approved 12 days ago (before the start): the teacher's ৳5 000 less the
    // loan's ৳500, the staff member's ৳4 000; ৳2 000 and ৳4 000 paid 11 days ago.
    let run = (
      await accountant.post('/payroll/runs', { kind: 'MONTHLY', month: s.month }).expect(201)
    ).body as PayrollRunView;
    run = await owner.approve(run.id);
    await backDate(s, run.id, addDays(s.today, -12));
    const t = slipOf(run, 'T-001');
    const g = slipOf(run, 'S-001');
    expect([t.netPaisa, g.netPaisa]).toEqual([450_000, 400_000]);
    await payout(s, t.id, { amountPaisa: 200_000, paidOn: addDays(s.today, -11) });
    await payout(s, g.id, { amountPaisa: 400_000, paidOn: addDays(s.today, -11) });
    await admin.post(`/payroll/advances/${wrong.id}/void`, { reason: 'ভুল এন্ট্রি' }).expect(200);
    // All of it is the books' past: nothing posts.
    expect(await sync(s)).toMatchObject({ posted: 0, newlyHeld: 0, heldCount: 0 });

    const general = expect.objectContaining({ id: G, nameBn: GENERAL }) as never;
    const expected: OpeningPayrollView = {
      // ৳3 000 − ৳1 000 repaid; the loan's ৳3 000 − ৳1 000 before Jantrik − ৳500 on the payslip
      // before the start; the one voided today, ৳800 (live at the start). Not the late one.
      advances: {
        accountId: ids.acc.STAFF_ADVANCES!,
        funds: [{ fund: general, outstandingPaisa: 430_000, advances: 3 }],
      },
      // The teacher's ৳4 500 less ৳2 000 paid before the start; the staff member's paid in full.
      payable: {
        accountId: ids.acc.SALARIES_PAYABLE!,
        funds: [{ fund: general, payablePaisa: 250_000, payslips: 1 }],
      },
      byHand: [
        {
          advanceId: late.id,
          number: late.number,
          employeeCode: 'S-001',
          fund: general,
          reason: 'GIVEN_AFTER_START',
          givenOn: addDays(s.today, -5),
          voidedOn: null,
          amountPaisa: 50_000,
          recoveredBeforePaisa: 0,
        },
        {
          advanceId: wrong.id,
          number: wrong.number,
          employeeCode: 'T-001',
          fund: general,
          reason: 'VOIDED_AFTER_START',
          givenOn: addDays(s.today, -30),
          voidedOn: s.today,
          amountPaisa: 80_000,
          recoveredBeforePaisa: 0,
        },
      ],
    };
    expect(await openingPayroll(s)).toEqual(expected);

    // Entered as the screen says: the opening balances (with cash), the late advance's voucher
    // on its day, and the voided one taken out of the opening balances again.
    const opening = (advancesPaisa: number) =>
      admin
        .put('/accounts/opening', {
          lines: [
            dr(ids.acc.CASH!, G, 1_000_000),
            dr(ids.acc.STAFF_ADVANCES!, G, advancesPaisa),
            cr(ids.acc.SALARIES_PAYABLE!, G, 250_000),
          ],
          clientRequestId: randomUUID(),
        })
        .expect(200);
    await opening(430_000);
    await books.voucher('PAYMENT', addDays(s.today, -5), [
      dr(ids.acc.STAFF_ADVANCES!, G, 50_000),
      cr(ids.acc.CASH!, G, 50_000),
    ]);
    await opening(350_000);
    // After the start: the teacher's last ৳2 500 paid, ৳500 of the first advance repaid.
    await payout(s, t.id, { amountPaisa: 250_000 });
    await accountant
      .post(`/payroll/advances/${given.id}/repayments`, {
        clientRequestId: randomUUID(),
        amountPaisa: 50_000,
        method: 'CASH',
        paidOn: s.today,
      })
      .expect(201);
    expect(await sync(s)).toMatchObject({ posted: 2, newlyHeld: 0 });
    // Staff advances is what payroll says is still owed (৳1 500 + ৳1 500 + ৳500); salaries
    // payable is 0. Cash: ৳10 000 opening + ৳100 000 in − ৳500 − ৳2 500 + ৳500.
    expect(await trial(s, G)).toEqual({
      rows: [
        ['1001', 10_750_000, 0],
        ['1101', 5_000_000, 0],
        ['1301', 350_000, 0],
        ['3001', 0, 1_100_000],
        ['4301', 0, 15_000_000],
      ],
      debit: 16_100_000,
      credit: 16_100_000,
    });
    let owed = 0;
    for (const a of [given, loan, late, wrong]) {
      owed += (
        (await accountant.get(`/payroll/advances/${a.id}`).expect(200)).body as PayrollAdvanceDetail
      ).leftPaisa;
    }
    expect(owed).toBe(350_000);
    // What was outstanding at the start never moves with what came after it.
    expect(await openingPayroll(s)).toEqual(expected);
  });

  it('a payslip from before the books’ start, voided after it: its reversal posts in its fund even when the fund no longer pays salaries (the expense comes back; PB-71)', async () => {
    const { s, owner, admin, accountant, ids, component, add } = await school(undefined, 10);
    const ZAKAT = 'যাকাত তহবিল';
    const zakat = (
      (await admin.post('/accounts/funds', { nameBn: ZAKAT, restricted: true }).expect(201))
        .body as AccountFundView[]
    ).find((f) => f.nameBn === ZAKAT)!;
    await admin.patch(`/accounts/funds/${zakat.id}`, { paysSalaries: true }).expect(200);
    await add(
      s.userIds.teacher,
      'T-001',
      { payoutMethod: 'CASH' },
      [{ componentId: component('BASIC'), amountPaisa: 500_000 }],
      { payingFundId: zakat.id },
    );
    let run = (
      await accountant.post('/payroll/runs', { kind: 'MONTHLY', month: s.month }).expect(201)
    ).body as PayrollRunView;
    run = await owner.approve(run.id);
    await backDate(s, run.id, addDays(s.today, -12));
    const slip = slipOf(run, 'T-001');
    expect(await sync(s)).toMatchObject({ posted: 0, newlyHeld: 0 });
    // Owed at the start, in zakat: the opening balances hold it.
    const zakatRef = expect.objectContaining({ id: zakat.id, nameBn: ZAKAT }) as never;
    expect((await openingPayroll(s)).payable.funds).toEqual([
      { fund: zakatRef, payablePaisa: 500_000, payslips: 1 },
    ]);
    await admin
      .put('/accounts/opening', {
        lines: [cr(ids.acc.SALARIES_PAYABLE!, zakat.id, 500_000)],
        clientRequestId: randomUUID(),
      })
      .expect(200);

    // Zakat stops paying salaries; the payslip is voided today.
    await admin.patch(`/accounts/funds/${zakat.id}`, { paysSalaries: false }).expect(200);
    await owner.post(`/payroll/payslips/${slip.id}/void`, { reason: 'ভুল হিসাব' }).expect(200);
    expect(await sync(s)).toMatchObject({ posted: 1, newlyHeld: 0, heldCount: 0 });
    // The reversal of the journal today's maps give it (no voucher to point at), on the void's
    // day, in zakat: the expense back, nothing owed.
    expect(await posted(s, `payroll-payslip-void:${slip.id}`)).toEqual([
      {
        type: 'JOURNAL',
        date: s.today,
        reverses: false,
        lines: [
          ['SALARY', ZAKAT, 'CREDIT', 500_000],
          ['SALARIES_PAYABLE', ZAKAT, 'DEBIT', 500_000],
        ],
      },
    ]);
    expect(await trial(s, zakat.id)).toEqual({
      rows: [
        ['3001', 500_000, 0],
        ['5001', 0, 500_000],
      ],
      debit: 500_000,
      credit: 500_000,
    });
    // Still what was owed at the start (it was live then).
    expect((await openingPayroll(s)).payable.funds).toEqual([
      { fund: zakatRef, payablePaisa: 500_000, payslips: 1 },
    ]);
  });

  it('books started before 4c: payroll’s payable made and mapped in one request; an account of that code already there is picked, or refused while closed', async () => {
    const { s, admin, accountant, ids } = await school();
    // As if the chart were made before 4c: no account 2002 (the default one renumbered, closed).
    await admin
      .patch(`/accounts/chart/${ids.acc.SALARIES_PAYABLE}`, { code: '2992', isActive: false })
      .expect(200);
    const maps = async () =>
      ((await accountant.get('/accounts/postings/maps').expect(200)).body as PostingMapsView)
        .payroll.accounts;
    expect((await maps()).find((a) => a.kind === 'PAYROLL_PAYABLE')).toMatchObject({
      isDefault: true,
    });
    const make = (kind: string, expect: number, as = admin) =>
      as.post('/accounts/postings/maps/payroll-account', { kind }).expect(expect);
    await make('PAYROLL_PAYABLE', 403, accountant);
    await make('PAYROLL_ADVANCES', 400);
    const made = (await make('PAYROLL_PAYABLE', 201)).body as PostingMapsView;
    const chart = chartIds(await accountsApi(h, s.tokens.accountant).setup());
    const setup = await accountsApi(h, s.tokens.accountant).setup();
    const payable = setup.accounts.find((a) => a.code === '2002')!;
    expect(payable).toMatchObject({
      kind: 'LIABILITY',
      isActive: true,
      nameEn: 'Salaries payable',
    });
    expect(payable.groupId).toBe(chart.group.PAYABLES);
    expect(made.payroll.accounts.find((a) => a.kind === 'PAYROLL_PAYABLE')).toMatchObject({
      accountId: payable.id,
      isDefault: false,
    });
    // Again: the 2002 there is picked, nothing new is made.
    await make('PAYROLL_PAYABLE', 201);
    expect(
      (await accountsApi(h, s.tokens.accountant).setup()).accounts.filter((a) => a.code === '2002'),
    ).toHaveLength(1);
    // A closed 4302 is never made again or picked: reopen it (or pick another).
    await admin
      .patch(`/accounts/chart/${ids.acc.SALARY_DEDUCTIONS}`, { isActive: false })
      .expect(200);
    expect((await make('PAYROLL_DEDUCTIONS', 409)).body.code).toBe('CODE_TAKEN');
    await admin
      .patch(`/accounts/chart/${ids.acc.SALARY_DEDUCTIONS}`, { isActive: true })
      .expect(200);
    const picked = (await make('PAYROLL_DEDUCTIONS', 201)).body as PostingMapsView;
    expect(picked.payroll.accounts.find((a) => a.kind === 'PAYROLL_DEDUCTIONS')).toMatchObject({
      accountId: ids.acc.SALARY_DEDUCTIONS,
      isDefault: false,
    });
  });

  it('two "create 2002" at the same moment: the one that comes second picks the account the first made, never an error (PB-84)', async () => {
    const { s, admin, owner, ids } = await school();
    await admin
      .patch(`/accounts/chart/${ids.acc.SALARIES_PAYABLE}`, { code: '2992', isActive: false })
      .expect(200);
    const key = `accounts-posting:${s.tenantId}`;
    /** How many wait for the posting lock, and how many for another transaction to end. */
    const waiting = async () => {
      const [row] = await h.prisma.$queryRaw<{ posting: number; tx: number }[]>`
        WITH k AS (SELECT hashtext(${key})::bigint AS v)
        SELECT count(*) FILTER (
                 WHERE l.locktype = 'advisory' AND l.objsubid = 1
                   AND l.classid::bigint = ((k.v >> 32) & 4294967295)
                   AND l.objid::bigint = (k.v & 4294967295))::int AS posting,
               count(*) FILTER (WHERE l.locktype = 'transactionid')::int AS tx
          FROM pg_locks l, k
         WHERE NOT l.granted`;
      return row!;
    };
    // A posting run holds the institute's posting lock while both requests come in.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const holding = new Promise<void>((resolve) => (locked = resolve));
    const run = withTenant(
      h.prisma,
      s.tenantId,
      async (tx) => {
        await lockPosting(tx);
        locked();
        await held;
      },
      { timeout: 30_000 },
    );
    try {
      await holding;
      const make = (as: ReturnType<typeof payrollApi>) =>
        Promise.resolve(
          as.post('/accounts/postings/maps/payroll-account', { kind: 'PAYROLL_PAYABLE' }),
        );
      // The first makes 2002 and waits to map it; the second finds none yet, and its own 2002
      // waits for the first's (the code is unique).
      const first = make(admin);
      await vi.waitFor(
        async () => {
          if ((await waiting()).posting < 1) throw new Error('the first is not waiting yet');
        },
        { timeout: 5_000, interval: 25 },
      );
      const second = make(owner);
      await vi.waitFor(
        async () => {
          const w = await waiting();
          if (w.posting < 2 && w.tx < 1) throw new Error('the second is not waiting yet');
        },
        { timeout: 5_000, interval: 25 },
      );
      release();
      await run;
      const [a, b] = await Promise.all([first, second]);
      expect([a.status, b.status]).toEqual([201, 201]);
      const chart = await accountsApi(h, s.tokens.accountant).setup();
      const made = chart.accounts.filter((x) => x.code === '2002');
      expect(made).toHaveLength(1);
      for (const r of [a, b]) {
        expect(
          (r.body as PostingMapsView).payroll.accounts.find((x) => x.kind === 'PAYROLL_PAYABLE'),
        ).toMatchObject({ accountId: made[0]!.id, isDefault: false });
      }
    } finally {
      release();
      await run.catch(() => undefined);
    }
  });

  it('only payroll’s money writes queue a posting run: an approval, a payslip’s void, a payout, a repayment (PB-73)', () => {
    const write = (entity: string, action: 'CREATE' | 'UPDATE' | 'DELETE', newValues?: object) =>
      isPayrollMoneyWrite({ entity, action, newValues } as never);
    expect(write('payroll_run', 'UPDATE', { status: 'APPROVED', issued: 2 })).toBe(true);
    expect(write('payroll_run', 'CREATE', { kind: 'MONTHLY' })).toBe(false);
    expect(write('payroll_run', 'UPDATE', { recomputed: true })).toBe(false);
    expect(write('payroll_run', 'UPDATE', { status: 'CANCELLED' })).toBe(false);
    expect(write('payroll_payslip', 'UPDATE', { status: 'VOID', reason: 'x' })).toBe(true);
    expect(write('payroll_payslip', 'UPDATE', { fundId: null, fundChosen: false })).toBe(false);
    expect(write('payroll_payslip', 'UPDATE', { status: 'EXCLUDED' })).toBe(false);
    expect(write('payroll_payslip', 'DELETE')).toBe(false);
    expect(write('payroll_payout', 'CREATE', { amountPaisa: 1 })).toBe(true);
    expect(write('payroll_payout', 'UPDATE', { status: 'VOID' })).toBe(true);
    expect(write('payroll_advance_repayment', 'CREATE', { amountPaisa: 1 })).toBe(true);
    expect(write('payroll_advance_repayment', 'UPDATE', { status: 'VOID' })).toBe(true);
    // An advance's money is its payout's entry; its own entries are not money.
    expect(write('payroll_advance', 'CREATE', { amountPaisa: 1 })).toBe(false);
    expect(write('payroll_advance', 'UPDATE', { status: 'SETTLED' })).toBe(false);
    expect(write('fee_payment', 'CREATE')).toBe(false);
  });
});
