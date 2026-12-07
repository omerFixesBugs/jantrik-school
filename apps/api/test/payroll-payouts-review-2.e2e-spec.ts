import { randomUUID } from 'node:crypto';
import { withTenant, type TenantTx } from '@jantrik/db';
import {
  addDays,
  PAYROLL_PAY_MANY_MAX,
  type PayrollAdvanceView,
  type PayrollComponentView,
  type PayrollEmployeeView,
  type PayrollPayoutView,
  type PayrollRunPaymentsView,
  type PayrollRunView,
  type PayrollSetupView,
} from '@jantrik/shared';
import { lockTrxId } from '../src/fees/fee-locks.js';
import { REQUEST_TX_TIMEOUT_MS } from '../src/tenancy/request-transaction.service.js';
import { addMember, createHarness, type Harness } from './support/harness.js';
import { payrollApi, payrollSchool, type PayrollSchool } from './support/payroll.js';

type Api = ReturnType<typeof payrollApi>;
type Answer = { status: number; body: { code?: string; [k: string]: unknown } };

/**
 * Payroll 4b after review round 2 of #82 (docs/payroll.md → Payouts, Advances and loans): an
 * opening balance waits for an approval in flight and then sees it; a payout's bKash or Nagad
 * TrxID waits for a repayment of it in flight (the fees module's per-TrxID lock, as a repayment
 * takes it); a TrxID that slips past the check is still 409 TRXID_USED from its unique index, on
 * payouts and repayments; the CSVs flag an account changed after the approval; no repayment dated
 * before its advance was given; pay many at its cap well inside the request's time.
 */
describe('payroll payouts and advances: review round 2 of #82', () => {
  let h: Harness;
  let s: PayrollSchool;
  let owner: Api;
  let admin: Api;
  let accountant: Api;
  const emp: Record<string, string> = {};
  let run: PayrollRunView;

  const slipOf = (r: PayrollRunView, employeeId: string) =>
    r.payslipList.find((p) => p.employeeId === employeeId)!;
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
  const settled = <T>(p: PromiseLike<T>): Promise<T> => Promise.resolve(p);

  /** How many wait for the transaction-scoped advisory lock of `key` (hashtextextended(key, 0)). */
  const waitingFor = async (key: string): Promise<number> => {
    const [row] = await h.prisma.$queryRaw<{ n: number }[]>`
      WITH k AS (SELECT hashtextextended(${key}, 0) AS v)
      SELECT count(*)::int AS n FROM pg_locks l, k
       WHERE l.locktype = 'advisory' AND NOT l.granted AND l.objsubid = 1
         AND l.classid::bigint = ((k.v >> 32) & 4294967295)
         AND l.objid::bigint = (k.v & 4294967295)`;
    return row!.n;
  };
  const untilWaiting = (key: string, n: number, what: string) =>
    vi.waitFor(
      async () => {
        if ((await waitingFor(key)) < n) throw new Error(`${what} is not waiting yet`);
      },
      { timeout: 5_000, interval: 25 },
    );
  /** Until a transaction waits for transaction `xid` to end (a unique index's wait). */
  const untilWaitingOnTx = (xid: string, what: string) =>
    vi.waitFor(
      async () => {
        const [w] = await h.prisma.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_locks
           WHERE NOT granted AND locktype = 'transactionid' AND transactionid::text = ${xid}`;
        if (w!.n < 1) throw new Error(`${what} is not waiting yet`);
      },
      { timeout: 5_000, interval: 25 },
    );

  /** A transaction of the institute's own, held open until `release` is called. */
  function heldOpen(work: (tx: TenantTx) => Promise<void>) {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let ready!: (xid: string) => void;
    let fail!: (error: unknown) => void;
    const started = new Promise<string>((resolve, reject) => {
      ready = resolve;
      fail = reject;
    });
    const done = withTenant(
      h.prisma,
      s.tenantId,
      async (tx) => {
        const [x] = await tx.$queryRaw<{ xid: string }[]>`
          SELECT (txid_current() % 4294967296)::text AS xid`;
        await work(tx);
        ready(x!.xid);
        await held;
      },
      { timeout: 30_000 },
    );
    done.catch(fail);
    return { started, release, done };
  }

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

  it('nit: an opening balance waits for an approval in flight and then sees it: an admin’s refused after the first approved monthly run', async () => {
    run = (await accountant.post('/payroll/runs', { kind: 'MONTHLY', month: s.prev2 }).expect(201))
      .body as PayrollRunView;
    const shown = await owner.run(run.id);
    const key = `payroll-approve:${s.tenantId}`;
    // Something holds the approvals' lock: the approval queues behind it, the opening balance
    // behind the approval.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const taken = new Promise<void>((resolve) => (locked = resolve));
    const blocker = h.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
        locked();
        await held;
      },
      { timeout: 30_000 },
    );
    await taken;
    const approving = settled<Answer>(
      owner.post(`/payroll/runs/${run.id}/approve`, { previewToken: shown.previewToken }),
    );
    let opening: Promise<Answer> | undefined;
    try {
      await untilWaiting(key, 1, 'the approval');
      opening = settled<Answer>(
        give(admin, {
          clientRequestId: randomUUID(),
          employeeId: emp.accountant,
          kind: 'LOAN',
          amountPaisa: 1_000_000,
          instalmentPaisa: 250_000,
          givenOn: '2025-06-01',
          opening: true,
          openingRecoveredPaisa: 500_000,
        }),
      );
      await untilWaiting(key, 2, 'the opening balance');
    } finally {
      // The next tests pay this run's payslips: approved whatever happened above.
      release();
      await blocker;
      const approved = await approving;
      expect(approved.status).toBe(200);
      run = approved.body as unknown as PayrollRunView;
    }
    const refused = (await opening)!;
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('OPENING_OWNER_ONLY');
  });

  it('S1: a payout’s bKash TrxID waits for a repayment of it in flight (the per-TrxID lock), then 409', async () => {
    const loan = (
      await give(admin, {
        clientRequestId: randomUUID(),
        employeeId: emp.teacher,
        kind: 'LOAN',
        amountPaisa: 1_500_000,
        instalmentPaisa: 600_000,
        method: 'CASH',
      }).expect(201)
    ).body as PayrollAdvanceView;
    const trx = 'LK12AB34CD';
    // A repayment of the TrxID in flight, as `repay` writes it: under the fees module's lock.
    const repayment = heldOpen(async (tx) => {
      await lockTrxId(tx, 'BKASH', trx);
      await tx.payrollAdvanceRepayment.create({
        data: {
          tenantId: s.tenantId,
          advanceId: loan.id,
          employeeId: emp.teacher!,
          amountPaisa: 10_000,
          method: 'BKASH',
          reference: trx,
          paidOn: new Date(`${s.today}T00:00:00Z`),
          clientRequestId: randomUUID(),
          recordedById: s.userIds.accountant,
        },
      });
    });
    await repayment.started;
    const payout = settled<Answer>(
      pay(accountant, slipOf(run, emp.staff!).id, {
        clientRequestId: randomUUID(),
        amountPaisa: 100,
        method: 'BKASH',
        reference: trx,
      }),
    );
    try {
      await untilWaiting(`fees-trx:${s.tenantId}:BKASH:${trx}`, 1, 'the payout');
    } finally {
      repayment.release();
      await repayment.done;
    }
    const res = await payout;
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'TRXID_USED', repaymentId: expect.any(String) });
  });

  it('nit: a TrxID that slips past the check is 409 TRXID_USED from its unique index (payouts and repayments), never a 500 or DUPLICATE', async () => {
    // A payout of the TrxID written without the lock, held open: the request's check cannot see
    // it, so its insert waits on the unique index and fails when this one commits.
    const trx = 'RC12AB34CD';
    const other = heldOpen(async (tx) => {
      await tx.payrollPayout.create({
        data: {
          tenantId: s.tenantId,
          employeeId: emp.teacher!,
          payslipId: slipOf(run, emp.teacher!).id,
          amountPaisa: 100,
          method: 'BKASH',
          reference: trx,
          paidOn: new Date(`${s.today}T00:00:00Z`),
          clientRequestId: randomUUID(),
          recordedById: s.userIds.accountant,
        },
      });
    });
    const xid = await other.started;
    const payout = settled<Answer>(
      pay(accountant, slipOf(run, emp.staff!).id, {
        clientRequestId: randomUUID(),
        amountPaisa: 100,
        method: 'BKASH',
        reference: trx,
      }),
    );
    try {
      await untilWaitingOnTx(xid, 'the payout');
    } finally {
      other.release();
      await other.done;
    }
    const res = await payout;
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('TRXID_USED');

    // The same for a repayment, on two loans.
    const loan = async (employeeId: string) =>
      (
        await give(admin, {
          clientRequestId: randomUUID(),
          employeeId,
          kind: 'LOAN',
          amountPaisa: 500_000,
          instalmentPaisa: 100_000,
          method: 'CASH',
        }).expect(201)
      ).body as PayrollAdvanceView;
    const [l1, l2] = [await loan(emp.accountant!), await loan(emp.teacher!)];
    const ng = 'NG98ZY76XW';
    const first = heldOpen(async (tx) => {
      await tx.payrollAdvanceRepayment.create({
        data: {
          tenantId: s.tenantId,
          advanceId: l1!.id,
          employeeId: emp.accountant!,
          amountPaisa: 100,
          method: 'NAGAD',
          reference: ng,
          paidOn: new Date(`${s.today}T00:00:00Z`),
          clientRequestId: randomUUID(),
          recordedById: s.userIds.owner,
        },
      });
    });
    const xid2 = await first.started;
    const repaying = settled<Answer>(
      repay(owner, l2!.id, {
        clientRequestId: randomUUID(),
        amountPaisa: 100,
        method: 'NAGAD',
        reference: ng,
      }),
    );
    try {
      await untilWaitingOnTx(xid2, 'the repayment');
    } finally {
      first.release();
      await first.done;
    }
    const r2 = await repaying;
    expect(r2.status).toBe(409);
    expect(r2.body.code).toBe('TRXID_USED');
  });

  it('nit: the bank advice and wallet list CSVs flag an account changed after the approval and list it last', async () => {
    const patchEmployee = async (id: string, changes: Partial<PayrollEmployeeView>) => {
      const e = (await owner.get(`/payroll/employees/${id}`).expect(200))
        .body as PayrollEmployeeView;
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
    await patchEmployee(emp.admin!, { bankAccountNo: '0099887766' });
    const csv = await accountant.get(`/payroll/runs/${run.id}/bank-advice/csv`).expect(200);
    expect(csv.text.split('\r\n').slice(0, 3)).toEqual([
      '﻿employee_code,name,bank,branch,account_no,routing_no,amount,account_changed',
      // The teacher's ৳1 paid by the race above.
      'T-001,Teacher Ali,Sonali Bank,Motijheel,0022334455,200270522,9999.00,',
      'D-001,Admin Karim,Sonali Bank,Motijheel,0099887766,200270522,9000.00,yes',
    ]);
    await patchEmployee(emp.admin!, { bankAccountNo: '0012345678' });
    await patchEmployee(emp.staff!, { walletNo: '01799999999' });
    const bkash = await accountant
      .get(`/payroll/runs/${run.id}/wallet-list/csv?method=BKASH`)
      .expect(200);
    expect(bkash.text.split('\r\n')[0]).toBe(
      '﻿employee_code,name,wallet_no,amount,account_changed',
    );
    expect(bkash.text.split('\r\n')[1]).toMatch(/^G-001,Guard Mia,01799999999,[\d.]+,yes$/);
    await patchEmployee(emp.staff!, { walletNo: '01712345678' });
  });

  it('nit: no repayment dated before its advance was given', async () => {
    const yesterday = addDays(s.today, -1);
    const a = (
      await give(admin, {
        clientRequestId: randomUUID(),
        employeeId: emp.teacher,
        kind: 'LOAN',
        amountPaisa: 300_000,
        instalmentPaisa: 100_000,
        method: 'CASH',
      }).expect(201)
    ).body as PayrollAdvanceView;
    const early = await repay(accountant, a.id, {
      clientRequestId: randomUUID(),
      amountPaisa: 100,
      method: 'CASH',
      paidOn: yesterday,
    }).expect(422);
    expect(early.body).toMatchObject({ code: 'REPAID_BEFORE_GIVEN', givenOn: s.today });
    await repay(accountant, a.id, {
      clientRequestId: randomUUID(),
      amountPaisa: 100,
      method: 'CASH',
    }).expect(201);
  });

  it(`nit: pay many at its cap (${PAYROLL_PAY_MANY_MAX} payslips) stays well inside the request’s time`, async () => {
    const x = await payrollSchool(h);
    const o = payrollApi(h, x.tokens.owner);
    const acc = payrollApi(h, x.tokens.accountant);
    await o.post('/payroll/components/defaults').expect(201);
    const setup = (await o.get('/payroll/setup').expect(200)).body as PayrollSetupView;
    const basic = (setup.components as PayrollComponentView[]).find(
      (c) => c.systemKey === 'BASIC',
    )!.id;
    const users: string[] = [];
    for (let i = 0; i < PAYROLL_PAY_MANY_MAX; i += 1) {
      users.push((await addMember(h, x.tenantId, { roles: ['STAFF'], name: `Staff ${i}` })).userId);
    }
    // On payroll with a structure each (written directly: the screens' way is tested elsewhere).
    await withTenant(
      h.prisma,
      x.tenantId,
      async (tx) => {
        const employees = users.map((userId, i) => ({
          id: randomUUID(),
          tenantId: x.tenantId,
          userId,
          employeeCode: `S-${String(i + 1).padStart(3, '0')}`,
          designationBn: 'কর্মী',
          joinedOn: new Date('2020-01-01'),
          createdById: x.userIds.owner,
        }));
        await tx.payrollEmployee.createMany({ data: employees });
        const structures = employees.map((e) => ({
          id: randomUUID(),
          tenantId: x.tenantId,
          employeeId: e.id,
          effectiveFrom: new Date('2026-01-01'),
          createdById: x.userIds.owner,
        }));
        await tx.payrollStructure.createMany({ data: structures });
        await tx.payrollStructureLine.createMany({
          data: structures.map((st, i) => ({
            tenantId: x.tenantId,
            structureId: st.id,
            componentId: basic,
            amountPaisa: 1_000_000 + i * 100,
          })),
        });
      },
      { timeout: 60_000 },
    );
    const r = (await o.post('/payroll/runs', { kind: 'MONTHLY', month: x.prev }).expect(201))
      .body as PayrollRunView;
    await o.approve(r.id);
    const p = (await acc.get(`/payroll/runs/${r.id}/payments`).expect(200))
      .body as PayrollRunPaymentsView;
    expect(p.rows).toHaveLength(PAYROLL_PAY_MANY_MAX);
    const started = performance.now();
    const res = await acc
      .post(`/payroll/runs/${r.id}/pay-many`, {
        batchId: randomUUID(),
        payslips: p.rows.map((row) => ({ payslipId: row.payslipId, amountPaisa: row.leftPaisa })),
        method: 'CASH',
        reference: null,
        paidOn: x.today,
      })
      .expect(201);
    const took = performance.now() - started;
    console.info(
      `[payroll] paid ${PAYROLL_PAY_MANY_MAX} payslips at once in ${Math.round(took)} ms`,
    );
    expect((res.body as { payouts: PayrollPayoutView[] }).payouts).toHaveLength(
      PAYROLL_PAY_MANY_MAX,
    );
    // Half the request's 15 s at most: room for a slower machine.
    expect(took).toBeLessThan(REQUEST_TX_TIMEOUT_MS / 2);
    // One more is refused by the schema: the rest are paid in a second batch.
    await acc
      .post(`/payroll/runs/${r.id}/pay-many`, {
        batchId: randomUUID(),
        payslips: Array.from({ length: PAYROLL_PAY_MANY_MAX + 1 }, () => ({
          payslipId: randomUUID(),
          amountPaisa: 1,
        })),
        method: 'CASH',
        reference: null,
        paidOn: x.today,
      })
      .expect(400);
  }, 180_000);
});
