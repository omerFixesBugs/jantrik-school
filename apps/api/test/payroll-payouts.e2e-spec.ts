import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  addMonths,
  type MyAdvanceSummary,
  type PayrollAdvanceDetail,
  type PayrollAdvanceView,
  type PayrollBankAdviceView,
  type PayrollEmployeeView,
  type PayrollPayManyResult,
  type PayrollPayoutListView,
  type PayrollPayoutView,
  type PayrollRunPaymentsView,
  type PayrollRunView,
  type PayrollSetupView,
  type PayrollWalletListView,
} from '@jantrik/shared';
import { createHarness, type Harness } from './support/harness.js';
import { payrollApi, payrollSchool, type PayrollSchool } from './support/payroll.js';

/**
 * Payroll 4b (build program item 4, docs/payroll.md) through the API: payouts recorded only
 * (nothing is sent anywhere), partial payouts, the overpay refused, retries, TrxIDs, voids, pay
 * many at once, the bank advice and the wallet lists; advances and loans given, recovered month by
 * month and capped by the net, settled, a payslip's void giving its recovery back, cash
 * repayments, an opening balance, own pay refused, audit. The database's own rules are tested as
 * jantrik_app in packages/db (payroll-payouts-rls.test.ts).
 */
describe('payroll payouts, advances and loans', () => {
  let h: Harness;
  let s: PayrollSchool;
  let owner: ReturnType<typeof payrollApi>;
  let admin: ReturnType<typeof payrollApi>;
  let accountant: ReturnType<typeof payrollApi>;
  const emp: Record<string, string> = {};
  let run2: PayrollRunView;
  let run1: PayrollRunView;
  let runNow: PayrollRunView;
  const adv: Record<string, string> = {};

  const slipOf = (run: PayrollRunView, employeeId: string) =>
    run.payslipList.find((p) => p.employeeId === employeeId)!;
  const audit = (entity: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity }, orderBy: { createdAt: 'asc' } }),
    );
  const payments = async (runId: string) =>
    (await accountant.get(`/payroll/runs/${runId}/payments`).expect(200))
      .body as PayrollRunPaymentsView;
  const rowOf = (p: PayrollRunPaymentsView, employeeId: string) =>
    p.rows.find((r) => r.employeeId === employeeId)!;
  const pay = (
    api: ReturnType<typeof payrollApi>,
    payslipId: string,
    body: Partial<{
      clientRequestId: string;
      amountPaisa: number;
      method: string;
      reference: string;
      paidOn: string;
    }>,
    status = 201,
  ) =>
    api
      .post(`/payroll/payslips/${payslipId}/payouts`, {
        clientRequestId: randomUUID(),
        method: 'CASH',
        paidOn: s.today,
        ...body,
      })
      .expect(status);
  const advance = async (id: string) =>
    (await accountant.get(`/payroll/advances/${id}`).expect(200)).body as PayrollAdvanceDetail;

  beforeAll(async () => {
    h = await createHarness();
    s = await payrollSchool(h);
    owner = payrollApi(h, s.tokens.owner);
    admin = payrollApi(h, s.tokens.admin);
    accountant = payrollApi(h, s.tokens.accountant);
    await owner.post('/payroll/components/defaults').expect(201);
    const setup = (await owner.get('/payroll/setup').expect(200)).body as PayrollSetupView;
    const basic = setup.components.find((c) => c.systemKey === 'BASIC')!.id;
    const add = async (
      userId: string,
      code: string,
      payout: object,
      basicPaisa: number,
    ): Promise<string> => {
      const e = (
        await owner
          .post('/payroll/employees', {
            userId,
            employeeCode: code,
            designationBn: 'শিক্ষক',
            joinedOn: '2020-01-01',
            ...payout,
          })
          .expect(201)
      ).body as PayrollEmployeeView;
      await owner
        .post(`/payroll/employees/${e.id}/structures`, {
          month: s.prev2,
          lines: [{ componentId: basic, amountPaisa: basicPaisa }],
        })
        .expect(201);
      return e.id;
    };
    emp.teacher = await add(
      s.userIds.teacher,
      'T-001',
      {
        payoutMethod: 'BANK',
        bankName: 'Sonali Bank',
        bankBranch: 'Motijheel',
        bankAccountNo: '0012345678',
        bankRoutingNo: '200270522',
      },
      1_000_000,
    );
    emp.staff = await add(
      s.userIds.staff,
      'G-001',
      { payoutMethod: 'BKASH', walletNo: '01712345678' },
      600_000,
    );
    emp.accountant = await add(s.userIds.accountant, 'A-001', { payoutMethod: 'CASH' }, 800_000);
    emp.admin = await add(
      s.userIds.admin,
      'D-001',
      { payoutMethod: 'NAGAD', walletNo: '01812345678' },
      900_000,
    );
    run2 = (await accountant.post('/payroll/runs', { kind: 'MONTHLY', month: s.prev2 }).expect(201))
      .body;
    run2 = await owner.approve(run2.id);
  });

  afterAll(async () => {
    await h.close();
  });

  it('an approved run: every payslip unpaid; teachers and guardians have no route', async () => {
    const p = await payments(run2.id);
    expect(p.rows.map((r) => [r.employeeCode, r.state, r.leftPaisa])).toEqual([
      ['A-001', 'UNPAID', 800_000],
      ['D-001', 'UNPAID', 900_000],
      ['G-001', 'UNPAID', 600_000],
      ['T-001', 'UNPAID', 1_000_000],
    ]);
    expect(p.totals).toEqual({
      netPaisa: 3_300_000,
      paidPaisa: 0,
      leftPaisa: 3_300_000,
      paid: 0,
      payslips: 4,
    });
    expect(rowOf(p, emp.accountant!).own).toBe(true);
    expect(p.canVoid).toBe(false);
    for (const token of [s.tokens.teacher, s.tokens.guardian]) {
      await payrollApi(h, token).get(`/payroll/runs/${run2.id}/payments`).expect(403);
      await payrollApi(h, token).get('/payroll/advances').expect(403);
    }
  });

  it('a payout and its retry; partial payouts up to the net; the overpay, the wrong day and one’s own payslip refused', async () => {
    const t = slipOf(run2, emp.teacher!).id;
    const id = randomUUID();
    const first = (await pay(accountant, t, { clientRequestId: id, amountPaisa: 400_000 }))
      .body as PayrollPayoutView;
    expect(first).toMatchObject({
      amountPaisa: 400_000,
      method: 'CASH',
      reference: null,
      payslipNumber: slipOf(run2, emp.teacher!).number,
      status: 'ACTIVE',
      recordedBy: 'Accountant Hasan',
    });
    const retry = (await pay(accountant, t, { clientRequestId: id, amountPaisa: 400_000 })).body;
    expect(retry).toMatchObject({ id: first.id, replayed: true });
    const other = await pay(accountant, t, { clientRequestId: id, amountPaisa: 1 }, 422);
    expect(other.body.code).toBe('IDEMPOTENCY_MISMATCH');
    const over = await pay(accountant, t, { amountPaisa: 600_001 }, 422);
    expect(over.body).toMatchObject({ code: 'OVERPAID', leftPaisa: 600_000 });
    expect(rowOf(await payments(run2.id), emp.teacher!)).toMatchObject({
      state: 'PART',
      paidPaisa: 400_000,
      leftPaisa: 600_000,
    });
    expect(
      (await pay(accountant, t, { amountPaisa: 1, paidOn: addDays(s.today, 1) }, 422)).body.code,
    ).toBe('PAID_ON_FUTURE');
    expect(
      (await pay(accountant, t, { amountPaisa: 1, paidOn: addDays(s.today, -32) }, 422)).body.code,
    ).toBe('PAID_ON_TOO_OLD');
    expect(
      (await pay(accountant, t, { amountPaisa: 1, method: 'BANK', reference: 'a b' }, 400)).status,
    ).toBe(400);
    const bank = (
      await pay(accountant, t, { amountPaisa: 600_000, method: 'BANK', reference: 'adv/12-1' })
    ).body as PayrollPayoutView;
    expect(bank).toMatchObject({ reference: 'ADV/12-1', accountMasked: '5678' });
    expect(rowOf(await payments(run2.id), emp.teacher!).state).toBe('PAID');
    // Nobody records a payout to their own payslip (PY-5).
    const own = await pay(accountant, slipOf(run2, emp.accountant!).id, { amountPaisa: 1 }, 403);
    expect(own.body.code).toBe('OWN_PAY');
    await payrollApi(h, s.tokens.teacher)
      .post(`/payroll/payslips/${t}/payouts`, {
        clientRequestId: randomUUID(),
        amountPaisa: 1,
        method: 'CASH',
        paidOn: s.today,
      })
      .expect(403);
  });

  it('TrxIDs: stored upper case, unique among live payouts, free again after a void; a paid payslip is not voided', async () => {
    const g = slipOf(run2, emp.staff!).id;
    const d = slipOf(run2, emp.admin!).id;
    const first = (
      await pay(accountant, g, { amountPaisa: 600_000, method: 'BKASH', reference: '9jk4 abc১২৩' })
    ).body as PayrollPayoutView;
    expect(first).toMatchObject({ reference: '9JK4ABC123', accountMasked: '5678' });
    const twice = await pay(
      accountant,
      d,
      { amountPaisa: 100, method: 'BKASH', reference: '9JK4ABC123' },
      409,
    );
    expect(twice.body).toMatchObject({ code: 'TRXID_USED', payoutId: first.id });
    // A paid payslip is voided only after its payouts.
    expect(
      (await owner.post(`/payroll/payslips/${g}/void`, { reason: 'ভুল হিসাব' }).expect(409)).body
        .code,
    ).toBe('PAYSLIP_PAID');
    await accountant.post(`/payroll/payouts/${first.id}/void`, { reason: 'ভুল নম্বর' }).expect(403);
    const voided = (
      await admin.post(`/payroll/payouts/${first.id}/void`, { reason: 'ভুল নম্বর' }).expect(200)
    ).body as PayrollPayoutView;
    expect(voided).toMatchObject({ status: 'VOID', voidReason: 'ভুল নম্বর' });
    expect(
      (await admin.post(`/payroll/payouts/${first.id}/void`, { reason: 'আবার' }).expect(409)).body
        .code,
    ).toBe('ALREADY_VOID');
    await pay(accountant, d, { amountPaisa: 100, method: 'BKASH', reference: '9JK4ABC123' });
    // The admin's own payout is not theirs to void.
    const p = await payments(run2.id);
    const adminsOwn = p.payouts.find((x) => x.payslipId === d && x.status === 'ACTIVE')!;
    expect(
      (await admin.post(`/payroll/payouts/${adminsOwn.id}/void`, { reason: 'নিজে' }).expect(403))
        .body.code,
    ).toBe('OWN_PAY');
    expect(p.canVoid).toBe(false);
  });

  it('pay many at once: each its remaining net, all or nothing, a retry returns the same payouts', async () => {
    const a = slipOf(run2, emp.accountant!).id;
    const g = slipOf(run2, emp.staff!).id;
    const t = slipOf(run2, emp.teacher!).id;
    const batchId = randomUUID();
    const many = (api: ReturnType<typeof payrollApi>, body: object, status: number) =>
      api
        .post(`/payroll/runs/${run2.id}/pay-many`, {
          batchId,
          method: 'CASH',
          paidOn: s.today,
          ...body,
        })
        .expect(status);
    const both = [
      { payslipId: a, amountPaisa: 800_000 },
      { payslipId: g, amountPaisa: 600_000 },
    ];
    // The accountant's own payslip is in it: nothing at all is paid.
    expect((await many(accountant, { payslips: both }, 403)).body.code).toBe('OWN_PAY');
    // A payslip with nothing left: refused, nothing paid.
    expect(
      (
        await many(
          admin,
          {
            payslips: [
              { payslipId: g, amountPaisa: 600_000 },
              { payslipId: t, amountPaisa: 1 },
            ],
          },
          409,
        )
      ).body,
    ).toMatchObject({
      code: 'NOTHING_LEFT',
      payslipId: t,
    });
    expect(rowOf(await payments(run2.id), emp.staff!).paidPaisa).toBe(0);
    const done = (await many(admin, { payslips: both }, 201)).body as PayrollPayManyResult;
    expect(done.replayed).toBe(false);
    expect(done.payouts.map((x) => [x.employeeCode, x.amountPaisa, x.batchId])).toEqual([
      ['A-001', 800_000, batchId],
      ['G-001', 600_000, batchId],
    ]);
    const again = (await many(admin, { payslips: both }, 201)).body as PayrollPayManyResult;
    expect(again.replayed).toBe(true);
    expect(again.payouts.map((x) => x.id)).toEqual(done.payouts.map((x) => x.id));
    expect((await many(admin, { payslips: both.slice(0, 1) }, 422)).body.code).toBe(
      'IDEMPOTENCY_MISMATCH',
    );
    const p = await payments(run2.id);
    expect(p.totals).toMatchObject({ paid: 3, leftPaisa: 900_000 - 100 });
  });

  it('the bank advice and the bKash and Nagad lists: what is left to pay, full numbers, CSV bytes', async () => {
    run1 = (await accountant.post('/payroll/runs', { kind: 'MONTHLY', month: s.prev }).expect(201))
      .body;
    run1 = await owner.approve(run1.id);
    await pay(accountant, slipOf(run1, emp.teacher!).id, { amountPaisa: 400_000 });
    const advice = (await accountant.get(`/payroll/runs/${run1.id}/bank-advice`).expect(200))
      .body as PayrollBankAdviceView;
    expect(advice.rows).toEqual([
      expect.objectContaining({
        employeeCode: 'T-001',
        accountNo: '0012345678',
        routingNo: '200270522',
        amountPaisa: 600_000,
        accountChanged: false,
      }),
    ]);
    expect(advice).toMatchObject({ totalPaisa: 600_000, changedPaisa: 0 });
    // An account changed after the approval was never on the approval screen: the advice marks it.
    const t = (await owner.get(`/payroll/employees/${emp.teacher}`).expect(200))
      .body as PayrollEmployeeView;
    const account = (bankAccountNo: string) =>
      owner
        .patch(`/payroll/employees/${emp.teacher}`, {
          employeeCode: t.employeeCode,
          designationBn: t.designationBn,
          joinedOn: t.joinedOn,
          payoutMethod: 'BANK',
          bankName: t.bankName,
          bankBranch: t.bankBranch,
          bankAccountNo,
          bankRoutingNo: t.bankRoutingNo,
        })
        .expect(200);
    await account('0099887766');
    const changed = (await accountant.get(`/payroll/runs/${run1.id}/bank-advice`).expect(200))
      .body as PayrollBankAdviceView;
    expect(changed.rows[0]).toMatchObject({ accountNo: '0099887766', accountChanged: true });
    // Listed apart on paper with its own subtotal, still in the total (review round 1 of #82).
    expect(changed).toMatchObject({ totalPaisa: 600_000, changedPaisa: 600_000 });
    // Changed back, still changed after the approval: flagged in the CSV as on paper.
    await account('0012345678');
    const csv = await accountant.get(`/payroll/runs/${run1.id}/bank-advice/csv`).expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.headers['cache-control']).toBe('no-store');
    expect(csv.headers['content-disposition']).toContain(`bank-advice-${s.prev}.csv`);
    expect(csv.text).toBe(
      '﻿employee_code,name,bank,branch,account_no,routing_no,amount,account_changed\r\nT-001,Teacher Ali,Sonali Bank,Motijheel,0012345678,200270522,6000.00,yes\r\n',
    );
    const bkash = (
      await accountant.get(`/payroll/runs/${run1.id}/wallet-list?method=BKASH`).expect(200)
    ).body as PayrollWalletListView;
    expect(
      bkash.rows.map((r) => [r.employeeCode, r.walletNo, r.amountPaisa, r.accountChanged]),
    ).toEqual([['G-001', '01712345678', 600_000, false]]);
    const nagad = await accountant
      .get(`/payroll/runs/${run1.id}/wallet-list/csv?method=NAGAD`)
      .expect(200);
    expect(nagad.text).toBe(
      '﻿employee_code,name,wallet_no,amount,account_changed\r\nD-001,Admin Karim,01812345678,9000.00,\r\n',
    );
    await accountant.get(`/payroll/runs/${run1.id}/wallet-list?method=CASH`).expect(400);
    // A draft has no payouts and no advice.
    const draft = (
      await accountant.post('/payroll/runs', { kind: 'MONTHLY', month: s.month }).expect(201)
    ).body as PayrollRunView;
    expect(
      (await accountant.get(`/payroll/runs/${draft.id}/bank-advice`).expect(409)).body.code,
    ).toBe('NOT_APPROVED');
    await accountant.post(`/payroll/runs/${draft.id}/cancel`, { reason: 'পরে হবে' }).expect(200);
  });

  it('advances and loans: given with their payout by the owner or an admin, never to oneself; an opening balance', async () => {
    const give = (api: ReturnType<typeof payrollApi>, body: object, status = 201) =>
      api
        .post('/payroll/advances', {
          clientRequestId: randomUUID(),
          givenOn: s.today,
          firstMonth: s.month,
          reason: 'চিকিৎসা',
          ...body,
        })
        .expect(status);
    expect(
      (
        await give(
          admin,
          { employeeId: emp.admin, kind: 'ADVANCE', amountPaisa: 100, method: 'CASH' },
          403,
        )
      ).body.code,
    ).toBe('OWN_PAY');
    await give(
      accountant,
      { employeeId: emp.teacher, kind: 'ADVANCE', amountPaisa: 100, method: 'CASH' },
      403,
    );
    const id = randomUUID();
    const loan = (
      await give(admin, {
        clientRequestId: id,
        employeeId: emp.teacher,
        kind: 'LOAN',
        amountPaisa: 1_500_000,
        instalmentPaisa: 600_000,
        method: 'CASH',
      })
    ).body as PayrollAdvanceView;
    expect(loan).toMatchObject({
      number: `ADV-${s.today.slice(0, 4)}-0001`,
      status: 'ACTIVE',
      recoveredPaisa: 0,
      leftPaisa: 1_500_000,
      paidOutPaisa: 1_500_000,
    });
    adv.loan = loan.id;
    const replay = (
      await give(admin, {
        clientRequestId: id,
        employeeId: emp.teacher,
        kind: 'LOAN',
        amountPaisa: 1_500_000,
        instalmentPaisa: 600_000,
        method: 'CASH',
      })
    ).body as PayrollAdvanceView;
    expect(replay).toMatchObject({ id: loan.id, replayed: true });
    adv.staff = (
      (
        await give(owner, {
          employeeId: emp.staff,
          kind: 'ADVANCE',
          amountPaisa: 800_000,
          method: 'BKASH',
          reference: '7AB12CD34X',
        })
      ).body as PayrollAdvanceView
    ).id;
    // The institute's first monthly run is approved (run2): an opening balance is the owner's
    // alone now (review round 1 of #82).
    const openingBody = {
      employeeId: emp.accountant,
      kind: 'LOAN',
      amountPaisa: 1_000_000,
      instalmentPaisa: 250_000,
      opening: true,
      openingRecoveredPaisa: 500_000,
      givenOn: '2025-06-01',
    };
    expect((await give(admin, openingBody, 403)).body.code).toBe('OPENING_OWNER_ONLY');
    const opening = (
      await give(owner, {
        employeeId: emp.accountant,
        kind: 'LOAN',
        amountPaisa: 1_000_000,
        instalmentPaisa: 250_000,
        opening: true,
        openingRecoveredPaisa: 500_000,
        givenOn: '2025-06-01',
      })
    ).body as PayrollAdvanceView;
    expect(opening).toMatchObject({
      number: `ADV-${s.today.slice(0, 4)}-0003`,
      opening: true,
      recoveredPaisa: 500_000,
      leftPaisa: 500_000,
      paidOutPaisa: 0,
    });
    adv.opening = opening.id;
    const list = (await accountant.get('/payroll/advances').expect(200))
      .body as PayrollAdvanceView[];
    expect(list.map((a) => a.number)).toHaveLength(3);
    const detail = await advance(adv.loan!);
    expect(detail.payouts.map((p) => [p.method, p.amountPaisa, p.advanceNumber])).toEqual([
      ['CASH', 1_500_000, loan.number],
    ]);
  });

  it('recovery: an instalment on the month’s draft, capped by the net; a stale draft is computed again before approval', async () => {
    runNow = (
      await accountant.post('/payroll/runs', { kind: 'MONTHLY', month: s.month }).expect(201)
    ).body;
    const rec = (employeeId: string) =>
      slipOf(runNow, employeeId).lines.filter((l) => l.source === 'ADVANCE_RECOVERY');
    expect(rec(emp.teacher!).map((l) => [l.labelBn, l.amountPaisa])).toEqual([
      ['অগ্রিম কর্তন', 600_000],
    ]);
    expect(slipOf(runNow, emp.teacher!).netPaisa).toBe(400_000);
    // The staff member's advance (৳8 000) is more than their pay (৳6 000): capped, the rest listed.
    expect(rec(emp.staff!).map((l) => [l.amountPaisa, l.wantedPaisa])).toEqual([
      [600_000, 800_000],
    ]);
    expect(slipOf(runNow, emp.staff!)).toMatchObject({ netPaisa: 0, shortfallPaisa: 200_000 });
    expect(runNow.flags).toContainEqual(
      expect.objectContaining({ employeeId: emp.staff, kind: 'SHORTFALL' }),
    );
    expect(rec(emp.accountant!).map((l) => l.amountPaisa)).toEqual([250_000]);
    expect(rec(emp.admin!)).toEqual([]);
    // A cash repayment meanwhile: the draft's recovery no longer fits. Approval computes the draft
    // again (PB-35), finds the recovery moved and asks for a new look.
    const repay = (
      await accountant
        .post(`/payroll/advances/${adv.loan}/repayments`, {
          clientRequestId: randomUUID(),
          amountPaisa: 1_000_000,
          method: 'CASH',
          paidOn: s.today,
        })
        .expect(201)
    ).body as { id: string };
    adv.repayment = repay.id;
    expect((await owner.approve(runNow.id, 409)) as unknown as { code: string }).toMatchObject({
      code: 'RUN_CHANGED',
    });
    runNow = (await accountant.post(`/payroll/runs/${runNow.id}/recompute`).expect(200)).body;
    expect(rec(emp.teacher!).map((l) => l.amountPaisa)).toEqual([500_000]);
    runNow = await owner.approve(runNow.id);
    // The guard's payslip has a net of 0: nothing is due, counted as paid (review round 1 of #82).
    const p = await payments(runNow.id);
    expect(rowOf(p, emp.staff!)).toMatchObject({ state: 'NOTHING_DUE', leftPaisa: 0 });
    expect(p.totals).toMatchObject({ paid: 1, payslips: 4 });
    expect(await advance(adv.loan!)).toMatchObject({
      status: 'SETTLED',
      recoveredPaisa: 1_500_000,
      leftPaisa: 0,
    });
    expect(await advance(adv.staff!)).toMatchObject({
      status: 'ACTIVE',
      recoveredPaisa: 600_000,
      leftPaisa: 200_000,
    });
    const detail = await advance(adv.staff!);
    expect(detail.recoveries).toEqual([
      expect.objectContaining({ month: s.month, amountPaisa: 600_000, status: 'ISSUED' }),
    ]);
  });

  it('a payslip voided gives its recovery back; a repayment voided too; then settled over the next month', async () => {
    await owner
      .post(`/payroll/payslips/${slipOf(runNow, emp.teacher!).id}/void`, { reason: 'ভুল হিসাব' })
      .expect(200);
    expect(await advance(adv.loan!)).toMatchObject({ status: 'ACTIVE', recoveredPaisa: 1_000_000 });
    await accountant
      .post(`/payroll/repayments/${adv.repayment}/void`, { reason: 'ভুল' })
      .expect(403);
    await admin.post(`/payroll/repayments/${adv.repayment}/void`, { reason: 'ভুল' }).expect(200);
    expect(await advance(adv.loan!)).toMatchObject({ status: 'ACTIVE', recoveredPaisa: 0 });

    const next = addMonths(s.month, 1);
    let run = (await accountant.post('/payroll/runs', { kind: 'MONTHLY', month: next }).expect(201))
      .body as PayrollRunView;
    const rec = (employeeId: string) =>
      slipOf(run, employeeId)
        .lines.filter((l) => l.source === 'ADVANCE_RECOVERY')
        .map((l) => l.amountPaisa);
    expect(rec(emp.teacher!)).toEqual([600_000]);
    expect(rec(emp.staff!)).toEqual([200_000]);
    expect(rec(emp.accountant!)).toEqual([250_000]);
    run = await owner.approve(run.id);
    expect((await advance(adv.staff!)).status).toBe('SETTLED');
    expect(await advance(adv.opening!)).toMatchObject({ status: 'SETTLED', leftPaisa: 0 });
    // Repaid in cash beyond what is left: refused; to the taka: settled.
    const repay = (body: object, status: number) =>
      accountant
        .post(`/payroll/advances/${adv.loan}/repayments`, {
          clientRequestId: randomUUID(),
          paidOn: s.today,
          ...body,
        })
        .expect(status);
    expect((await repay({ amountPaisa: 900_001, method: 'CASH' }, 422)).body).toMatchObject({
      code: 'REPAYMENT_TOO_MUCH',
      leftPaisa: 900_000,
    });
    await repay({ amountPaisa: 900_000, method: 'NAGAD', reference: 'nx12ab34' }, 201);
    expect(await advance(adv.loan!)).toMatchObject({ status: 'SETTLED', leftPaisa: 0 });
    expect((await repay({ amountPaisa: 1, method: 'CASH' }, 409)).body.code).toBe(
      'ADVANCE_NOT_ACTIVE',
    );
    // The accountant repays nothing of their own (PY-5).
    expect(
      (
        await accountant
          .post(`/payroll/advances/${adv.opening}/repayments`, {
            clientRequestId: randomUUID(),
            amountPaisa: 1,
            method: 'CASH',
            paidOn: s.today,
          })
          .expect(403)
      ).body.code,
    ).toBe('OWN_PAY');
  });

  it('voiding an advance: only with nothing recovered; its payout goes with it', async () => {
    expect(
      (await admin.post(`/payroll/advances/${adv.loan}/void`, { reason: 'ভুল' }).expect(409)).body
        .code,
    ).toBe('ADVANCE_RECOVERED');
    const a = (
      await owner
        .post('/payroll/advances', {
          clientRequestId: randomUUID(),
          employeeId: emp.teacher,
          kind: 'ADVANCE',
          amountPaisa: 50_000,
          firstMonth: addMonths(s.month, 1),
          givenOn: s.today,
          reason: 'ভুল করে',
          method: 'CASH',
        })
        .expect(201)
    ).body as PayrollAdvanceView;
    await accountant.post(`/payroll/advances/${a.id}/void`, { reason: 'ভুল' }).expect(403);
    const voided = (
      await admin.post(`/payroll/advances/${a.id}/void`, { reason: 'ভুল করে দেওয়া' }).expect(200)
    ).body as PayrollAdvanceDetail;
    expect(voided.status).toBe('VOID');
    expect(voided.payouts.map((p) => p.status)).toEqual(['VOID']);
    // An advance's payout is voided only with its advance.
    const loan = await advance(adv.loan!);
    expect(
      (
        await admin
          .post(`/payroll/payouts/${loan.payouts[0]!.id}/void`, { reason: 'ভুল' })
          .expect(409)
      ).body.code,
    ).toBe('ADVANCE_PAYOUT');
  });

  it('the payout list, my advances, and audit', async () => {
    const list = (
      await accountant.get(`/payroll/payouts?from=${s.today}&to=${s.today}`).expect(200)
    ).body as PayrollPayoutListView;
    // Every payout of this file, worked by hand (review round 1 of #82): live ones counted, the
    // guard's voided bKash payout (৳6 000) and the voided advance's (৳500) not.
    expect(list).toMatchObject({
      count: 10,
      truncated: false,
      totalPaisa: 5_100_100,
      byMethod: [
        { method: 'CASH', amountPaisa: 3_700_000, count: 5 },
        { method: 'BANK', amountPaisa: 600_000, count: 1 },
        { method: 'BKASH', amountPaisa: 800_100, count: 2 },
      ],
      byRecorder: [
        { recordedBy: 'Admin Karim', amountPaisa: 2_900_000, count: 3 },
        { recordedBy: 'Accountant Hasan', amountPaisa: 1_400_100, count: 4 },
        { recordedBy: 'Owner Rahman', amountPaisa: 800_000, count: 1 },
      ],
    });
    expect(list.payouts).toHaveLength(10);
    const mine = (await payrollApi(h, s.tokens.teacher).get('/me/payslips/advances').expect(200))
      .body as MyAdvanceSummary[];
    expect(mine.map((a) => [a.kind, a.status, a.leftPaisa])).toEqual([['LOAN', 'SETTLED', 0]]);
    await payrollApi(h, s.tokens.guardian).get('/me/payslips/advances').expect(403);
    const payouts = await audit('payroll_payout');
    expect(payouts.length).toBeGreaterThanOrEqual(8);
    expect(JSON.stringify(payouts)).not.toContain('0012345678');
    expect((await audit('payroll_advance')).map((r) => r.action)).toEqual(
      expect.arrayContaining(['CREATE', 'UPDATE']),
    );
    expect((await audit('payroll_advance_repayment')).length).toBeGreaterThanOrEqual(3);
    const res = await accountant.get('/payroll/advances').expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
  });
});
