import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  addMonths,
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
import { DonationTrxIds } from '../src/donations/donation-trx-ids.js';
import { FeeTrxIds } from '../src/fees/fee-trx-ids.js';
import { createHarness, type Harness } from './support/harness.js';
import { payrollApi, payrollSchool, type PayrollSchool } from './support/payroll.js';

type Api = ReturnType<typeof payrollApi>;

/**
 * Payroll 4b after review round 1 of #82 (docs/payroll.md → Payouts, Advances and loans): an
 * advance retried (opening balance or not) is the same advance, matched on every field and the
 * person; opening balances an admin's until the first approved monthly run; a repayment's TrxID
 * once among live repayments and payouts and never a fee's or a donation's; payouts and pay many
 * retried or clicked twice at once are the same payouts; pay many with the amounts confirmed; a
 * payout never dated before its run's approval; the bank advice's changed accounts apart; the
 * wallet list's missing numbers; the payout list totalled over its whole range; RECOVERY_CHANGED;
 * no advance to someone who has left. The database's side: packages/db
 * (payroll-payouts-review.test.ts).
 */
describe('payroll payouts and advances: review round 1 of #82', () => {
  let h: Harness;
  let s: PayrollSchool;
  let owner: Api;
  let admin: Api;
  let accountant: Api;
  const emp: Record<string, string> = {};
  let run2: PayrollRunView;
  let loan: PayrollAdvanceView;

  const slipOf = (run: PayrollRunView, employeeId: string) =>
    run.payslipList.find((p) => p.employeeId === employeeId)!;
  const payments = async (runId: string) =>
    (await accountant.get(`/payroll/runs/${runId}/payments`).expect(200))
      .body as PayrollRunPaymentsView;
  const give = (api: Api, body: object) =>
    api.post('/payroll/advances', {
      givenOn: s.today,
      firstMonth: s.month,
      reason: 'চিকিৎসা',
      ...body,
    });
  const pay = (api: Api, payslipId: string, body: object) =>
    api.post(`/payroll/payslips/${payslipId}/payouts`, {
      method: 'CASH',
      paidOn: s.today,
      ...body,
    });
  const repay = (api: Api, advanceId: string, body: object) =>
    api.post(`/payroll/advances/${advanceId}/repayments`, { paidOn: s.today, ...body });
  /** The employee's record sent back whole (the edit form's way) with `changes`. */
  const patchEmployee = async (id: string, changes: Partial<PayrollEmployeeView>) => {
    const e = (await owner.get(`/payroll/employees/${id}`).expect(200)).body as PayrollEmployeeView;
    await owner
      .patch(`/payroll/employees/${id}`, {
        employeeCode: e.employeeCode,
        designationBn: e.designationBn,
        joinedOn: e.joinedOn,
        leftOn: e.leftOn,
        payoutMethod: e.payoutMethod,
        bankName: e.bankName,
        bankBranch: e.bankBranch,
        bankAccountNo: e.bankAccountNo,
        bankRoutingNo: e.bankRoutingNo,
        walletNo: e.walletNo,
        ...changes,
      })
      .expect(200);
  };

  beforeAll(async () => {
    h = await createHarness();
    s = await payrollSchool(h);
    owner = payrollApi(h, s.tokens.owner);
    admin = payrollApi(h, s.tokens.admin);
    accountant = payrollApi(h, s.tokens.accountant);
    await owner.post('/payroll/components/defaults').expect(201);
    const setup = (await owner.get('/payroll/setup').expect(200)).body as PayrollSetupView;
    const basic = setup.components.find((c) => c.systemKey === 'BASIC')!.id;
    const add = async (userId: string, code: string, payout: object, basicPaisa: number) => {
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
    const bank = (bankAccountNo: string) => ({
      payoutMethod: 'BANK',
      bankName: 'Sonali Bank',
      bankBranch: 'Motijheel',
      bankAccountNo,
      bankRoutingNo: '200270522',
    });
    emp.teacher = await add(s.userIds.teacher, 'T-001', bank('0022334455'), 1_000_000);
    emp.staff = await add(
      s.userIds.staff,
      'G-001',
      { payoutMethod: 'BKASH', walletNo: '01712345678' },
      600_000,
    );
    emp.accountant = await add(s.userIds.accountant, 'A-001', { payoutMethod: 'CASH' }, 800_000);
    emp.admin = await add(s.userIds.admin, 'D-001', bank('0012345678'), 900_000);
  });

  afterAll(async () => {
    await h.close();
  });

  it('M1: an opening balance retried is the same one, changed or by another person refused; an admin’s until the first approved monthly run, the owner’s after it', async () => {
    const setup = async () =>
      ((await owner.get('/payroll/setup').expect(200)).body as PayrollSetupView).openingOwnerOnly;
    expect(await setup()).toBe(false);
    const body = {
      clientRequestId: randomUUID(),
      employeeId: emp.accountant,
      kind: 'LOAN',
      amountPaisa: 1_000_000,
      instalmentPaisa: 250_000,
      givenOn: '2025-06-01',
      opening: true,
      openingRecoveredPaisa: 500_000,
    };
    const first = (await give(admin, body).expect(201)).body as PayrollAdvanceView;
    // The answer lost after the commit, the admin presses again: the same loan, not a second one.
    const again = (await give(admin, body).expect(201)).body as PayrollAdvanceView;
    expect(again).toMatchObject({ id: first.id, number: first.number, replayed: true });
    const list = (await accountant.get('/payroll/advances').expect(200))
      .body as PayrollAdvanceView[];
    expect(list.map((a) => a.id)).toEqual([first.id]);
    for (const [api, changed] of [
      [admin, { amountPaisa: 900_000 }],
      [admin, { instalmentPaisa: 200_000 }],
      [admin, { openingRecoveredPaisa: 400_000 }],
      [admin, { reason: 'অন্য কারণ' }],
      [owner, {}],
    ] as const) {
      expect((await give(api, { ...body, ...changed }).expect(422)).body.code).toBe(
        'IDEMPOTENCY_MISMATCH',
      );
    }
    // The first approved monthly run: from now on an opening balance is the owner's alone.
    run2 = (await accountant.post('/payroll/runs', { kind: 'MONTHLY', month: s.prev2 }).expect(201))
      .body as PayrollRunView;
    run2 = await owner.approve(run2.id);
    expect(await setup()).toBe(true);
    const later = { ...body, clientRequestId: randomUUID(), employeeId: emp.staff };
    const refused = (await give(admin, { ...later, firstMonth: addMonths(s.month, 6) }).expect(403))
      .body;
    expect(refused.code).toBe('OPENING_OWNER_ONLY');
    await give(owner, { ...later, firstMonth: addMonths(s.month, 6) }).expect(201);
  });

  it('M2, S6: a loan retried is the same one; a repayment’s TrxID once among live repayments and payouts, never a fee’s or a donation’s; retries matched on every field and the person', async () => {
    const body = {
      clientRequestId: randomUUID(),
      employeeId: emp.teacher,
      kind: 'LOAN',
      amountPaisa: 1_500_000,
      instalmentPaisa: 600_000,
      method: 'BKASH',
      reference: 'LN12AB34CD',
    };
    loan = (await give(admin, body).expect(201)).body as PayrollAdvanceView;
    expect(((await give(admin, body).expect(201)).body as PayrollAdvanceView).id).toBe(loan.id);
    for (const [api, changed] of [
      [admin, { reference: 'LN12AB34CE' }],
      [admin, { method: 'CASH', reference: null }],
      [admin, { givenOn: addDays(s.today, -1) }],
      [owner, {}],
    ] as const) {
      expect((await give(api, { ...body, ...changed }).expect(422)).body.code).toBe(
        'IDEMPOTENCY_MISMATCH',
      );
    }
    const trx = 'RP12AB34CD';
    const r1 = {
      clientRequestId: randomUUID(),
      amountPaisa: 10_000,
      method: 'BKASH',
      reference: trx,
    };
    const first = (await repay(accountant, loan.id, r1).expect(201)).body as { id: string };
    expect((await repay(accountant, loan.id, r1).expect(201)).body).toMatchObject({
      id: first.id,
      replayed: true,
    });
    for (const [api, changed] of [
      [accountant, { paidOn: addDays(s.today, -1) }],
      [accountant, { method: 'NAGAD' }],
      [admin, {}],
    ] as const) {
      expect((await repay(api, loan.id, { ...r1, ...changed }).expect(422)).body.code).toBe(
        'IDEMPOTENCY_MISMATCH',
      );
    }
    // Two accountants, one bKash transfer: the second is refused, the loan drops once.
    const twice = await repay(admin, loan.id, { ...r1, clientRequestId: randomUUID() }).expect(409);
    expect(twice.body.code).toBe('TRXID_USED');
    const pays = await pay(accountant, slipOf(run2, emp.staff!).id, {
      clientRequestId: randomUUID(),
      amountPaisa: 100,
      method: 'BKASH',
      reference: trx,
    }).expect(409);
    expect(pays.body.code).toBe('TRXID_USED');
    // A payout's TrxID is not a repayment's either.
    await pay(accountant, slipOf(run2, emp.staff!).id, {
      clientRequestId: randomUUID(),
      amountPaisa: 100,
      method: 'BKASH',
      reference: 'PO12AB34CD',
    }).expect(201);
    expect(
      (
        await repay(accountant, loan.id, {
          clientRequestId: randomUUID(),
          amountPaisa: 100,
          method: 'BKASH',
          reference: 'PO12AB34CD',
        }).expect(409)
      ).body.code,
    ).toBe('TRXID_USED');
    // A fee's or a donation's TrxID (the fees and donations modules answer through their services).
    for (const reader of [h.app.get(FeeTrxIds), h.app.get(DonationTrxIds)]) {
      const spy = vi.spyOn(reader, 'inUse').mockResolvedValueOnce(true);
      expect(
        (
          await repay(accountant, loan.id, {
            clientRequestId: randomUUID(),
            amountPaisa: 100,
            method: 'NAGAD',
            reference: 'NG12AB34CD',
          }).expect(409)
        ).body.code,
      ).toBe('TRXID_USED');
      expect(spy).toHaveBeenCalledWith('NAGAD', 'NG12AB34CD');
      spy.mockRestore();
    }
    // Free again after a void.
    await admin.post(`/payroll/repayments/${first.id}/void`, { reason: 'ভুল' }).expect(200);
    await repay(accountant, loan.id, { ...r1, clientRequestId: randomUUID() }).expect(201);
    const detail = (await accountant.get(`/payroll/advances/${loan.id}`).expect(200))
      .body as PayrollAdvanceDetail;
    expect(detail).toMatchObject({ recoveredPaisa: 10_000, leftPaisa: 1_490_000 });
  });

  it('S2, nit: the bank advice lists the accounts changed after the approval apart, with their subtotal; a wallet list names who has no number and leaves them out of its total', async () => {
    await patchEmployee(emp.teacher!, { bankAccountNo: '0099887766' });
    const advice = (await accountant.get(`/payroll/runs/${run2.id}/bank-advice`).expect(200))
      .body as PayrollBankAdviceView;
    expect(
      advice.rows.map((r) => [r.employeeCode, r.accountNo, r.amountPaisa, r.accountChanged]),
    ).toEqual([
      ['D-001', '0012345678', 900_000, false],
      ['T-001', '0099887766', 1_000_000, true],
    ]);
    expect(advice).toMatchObject({ totalPaisa: 1_900_000, changedPaisa: 1_000_000 });
    await patchEmployee(emp.teacher!, { bankAccountNo: '0022334455' });
    // The guard's wallet number gone (paid in cash from now on): the bKash list names them apart.
    await patchEmployee(emp.staff!, { payoutMethod: 'CASH', walletNo: null });
    const bkash = (
      await accountant.get(`/payroll/runs/${run2.id}/wallet-list?method=BKASH`).expect(200)
    ).body as PayrollWalletListView;
    expect(bkash).toMatchObject({
      rows: [],
      totalPaisa: 0,
      changedPaisa: 0,
      missing: [{ employeeCode: 'G-001', name: 'Guard Mia' }],
    });
    await patchEmployee(emp.staff!, { payoutMethod: 'BKASH', walletNo: '01712345678' });
  });

  it('S6, nit: a payout retried or clicked twice at once is the same payout; another day, reference or person refused; never dated before the run’s approval', async () => {
    const t = slipOf(run2, emp.teacher!).id;
    const body = { clientRequestId: randomUUID(), amountPaisa: 100_000 };
    const both = await Promise.all([pay(accountant, t, body), pay(accountant, t, body)]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    const [a, b] = both.map((r) => r.body as PayrollPayoutView);
    expect(a!.id).toBe(b!.id);
    expect([a!.replayed, b!.replayed].filter(Boolean)).toHaveLength(1);
    for (const [api, changed] of [
      [accountant, { paidOn: addDays(s.today, -1) }],
      [accountant, { method: 'CHEQUE', reference: 'CHQ-1001' }],
      [admin, {}],
    ] as const) {
      expect((await pay(api, t, { ...body, ...changed }).expect(422)).body.code).toBe(
        'IDEMPOTENCY_MISMATCH',
      );
    }
    // run2 was approved today: a payout dated yesterday would be before it.
    const early = await pay(accountant, t, {
      clientRequestId: randomUUID(),
      amountPaisa: 1,
      paidOn: addDays(s.today, -1),
    }).expect(422);
    expect(early.body.code).toBe('PAID_BEFORE_APPROVAL');
    expect((await payments(run2.id)).rows.find((r) => r.employeeId === emp.teacher)).toMatchObject({
      paidPaisa: 100_000,
      leftPaisa: 900_000,
    });
  });

  it('S6, nit: pay many with the amounts confirmed (a change refused); clicked twice at once, the same payouts; another person or day refused', async () => {
    const a = slipOf(run2, emp.accountant!).id;
    const g = slipOf(run2, emp.staff!).id;
    const batchId = randomUUID();
    const many = (api: Api, payslips: object[], more: object = {}) =>
      api.post(`/payroll/runs/${run2.id}/pay-many`, {
        batchId,
        method: 'CASH',
        paidOn: s.today,
        payslips,
        ...more,
      });
    // The guard's ৳6 000 is ৳5 999 now (৳1 paid by bKash above): what was confirmed changed.
    const changed = await many(admin, [
      { payslipId: a, amountPaisa: 800_000 },
      { payslipId: g, amountPaisa: 600_000 },
    ]).expect(409);
    expect(changed.body).toMatchObject({
      code: 'AMOUNT_CHANGED',
      payslipId: g,
      leftPaisa: 599_900,
    });
    const confirmed = [
      { payslipId: a, amountPaisa: 800_000 },
      { payslipId: g, amountPaisa: 599_900 },
    ];
    const both = await Promise.all([many(admin, confirmed), many(admin, confirmed)]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    const [x, y] = both.map((r) => r.body as PayrollPayManyResult);
    expect(x!.payouts.map((p) => p.id)).toEqual(y!.payouts.map((p) => p.id));
    expect([x!.replayed, y!.replayed].filter(Boolean)).toHaveLength(1);
    expect(x!.payouts.map((p) => [p.employeeCode, p.amountPaisa])).toEqual([
      ['A-001', 800_000],
      ['G-001', 599_900],
    ]);
    expect((await many(accountant, confirmed).expect(422)).body.code).toBe('IDEMPOTENCY_MISMATCH');
    expect(
      (await many(admin, confirmed, { paidOn: addDays(s.today, -1) }).expect(422)).body.code,
    ).toBe('IDEMPOTENCY_MISMATCH');
    expect((await payments(run2.id)).totals).toEqual({
      netPaisa: 3_300_000,
      paidPaisa: 100_000 + 800_000 + 600_000,
      leftPaisa: 3_300_000 - 1_500_000,
      paid: 2,
      payslips: 4,
    });
  });

  it('S4: the payout list totals its whole range and says when it shows only the newest rows', async () => {
    const day = addDays(s.today, -3);
    const d = slipOf(run2, emp.admin!).id;
    await withTenant(
      h.prisma,
      s.tenantId,
      (tx) =>
        tx.payrollPayout.createMany({
          data: Array.from({ length: 501 }, () => ({
            tenantId: s.tenantId,
            employeeId: emp.admin!,
            payslipId: d,
            amountPaisa: 100,
            method: 'CASH' as const,
            paidOn: new Date(`${day}T00:00:00Z`),
            clientRequestId: randomUUID(),
            recordedById: s.userIds.accountant,
          })),
        }),
      { timeout: 30_000 },
    );
    const list = (await accountant.get(`/payroll/payouts?from=${day}&to=${day}`).expect(200))
      .body as PayrollPayoutListView;
    expect(list).toMatchObject({
      count: 501,
      truncated: true,
      totalPaisa: 50_100,
      byMethod: [{ method: 'CASH', amountPaisa: 50_100, count: 501 }],
      byRecorder: [
        {
          recordedById: s.userIds.accountant,
          recordedBy: 'Accountant Hasan',
          amountPaisa: 50_100,
          count: 501,
        },
      ],
    });
    expect(list.payouts).toHaveLength(500);
  });

  it('RECOVERY_CHANGED: a repayment that commits while the approval waits for the loan is caught at the last guard; computed again, approved', async () => {
    let run = (
      await accountant.post('/payroll/runs', { kind: 'MONTHLY', month: s.month }).expect(201)
    ).body as PayrollRunView;
    const recovery = (r: PayrollRunView) =>
      slipOf(r, emp.teacher!)
        .lines.filter((l) => l.source === 'ADVANCE_RECOVERY')
        .map((l) => l.amountPaisa);
    expect(recovery(run)).toEqual([600_000]);
    let approving: Promise<{ status: number; body: { code?: string } }> | undefined;
    await withTenant(
      h.prisma,
      s.tenantId,
      async (tx) => {
        const [x] = await tx.$queryRaw<{ xid: string }[]>`
          SELECT (txid_current() % 4294967296)::text AS xid`;
        await tx.$queryRaw`SELECT id FROM public.payroll_advances WHERE id = ${loan.id}::uuid FOR NO KEY UPDATE`;
        // The rest of the loan paid back in cash, in this still open transaction.
        await tx.payrollAdvanceRepayment.create({
          data: {
            tenantId: s.tenantId,
            advanceId: loan.id,
            employeeId: emp.teacher!,
            amountPaisa: 1_490_000,
            method: 'CASH',
            paidOn: new Date(`${s.today}T00:00:00Z`),
            clientRequestId: randomUUID(),
            recordedById: s.userIds.accountant,
          },
        });
        await tx.$executeRaw`UPDATE public.payroll_advances SET status = 'SETTLED', settled_at = now() WHERE id = ${loan.id}::uuid`;
        approving = owner
          .post(`/payroll/runs/${run.id}/approve`, { previewToken: run.previewToken })
          .then((r) => r);
        await vi.waitFor(
          async () => {
            const [w] = await tx.$queryRaw<{ n: number }[]>`
              SELECT count(*)::int AS n FROM pg_locks
               WHERE NOT granted AND locktype = 'transactionid' AND transactionid::text = ${x!.xid}`;
            if (w!.n < 1) throw new Error('the approval is not waiting yet');
          },
          { timeout: 15_000, interval: 25 },
        );
      },
      { timeout: 30_000 },
    );
    const res = await approving!;
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('RECOVERY_CHANGED');
    run = (await accountant.post(`/payroll/runs/${run.id}/recompute`).expect(200)).body;
    expect(recovery(run)).toEqual([]);
    run = await owner.approve(run.id);
    expect(run.status).toBe('APPROVED');
  });

  it('S1: a payslip with a net of 0 is nothing due and counted as paid', async () => {
    // The guard's pay this month taken whole by a deduction typed with its reason.
    let run = (
      await accountant
        .post('/payroll/runs', {
          kind: 'SUPPLEMENTARY',
          month: s.prev,
          title: 'বকেয়া',
          employeeIds: [emp.staff],
        })
        .expect(201)
    ).body as PayrollRunView;
    const slip = slipOf(run, emp.staff!);
    await admin
      .post(`/payroll/payslips/${slip.id}/lines`, {
        kind: 'DEDUCTION',
        labelBn: 'অগ্রিম সমন্বয়',
        amountPaisa: slip.grossPaisa,
        reason: 'আগে নগদে দেওয়া',
      })
      .expect(201);
    run = await owner.approve(run.id);
    expect(slipOf(run, emp.staff!).netPaisa).toBe(0);
    const p = await payments(run.id);
    expect(p.rows.map((r) => [r.employeeCode, r.state, r.leftPaisa])).toEqual([
      ['G-001', 'NOTHING_DUE', 0],
    ]);
    expect(p.totals).toMatchObject({ paid: 1, payslips: 1, leftPaisa: 0 });
  });

  it('nit: no advance to someone who has left', async () => {
    await patchEmployee(emp.staff!, { leftOn: addDays(s.today, -1) });
    const left = await give(admin, {
      clientRequestId: randomUUID(),
      employeeId: emp.staff,
      kind: 'ADVANCE',
      amountPaisa: 10_000,
      method: 'CASH',
    }).expect(409);
    expect(left.body.code).toBe('EMPLOYEE_LEFT');
  });
});
