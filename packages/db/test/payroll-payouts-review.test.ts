import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import { appClient } from './helpers.js';
import {
  addAdvance,
  addEmployee,
  addPayout,
  addPayslip,
  addRecovery,
  addRepayment,
  addRun,
  addStructure,
  approve,
  asUser,
  payrollInstitute,
  type PayrollInstitute,
} from './payroll-support.js';

const VOID = { status: 'VOID' as const, voidedAt: new Date(), voidReason: 'ভুল' };

/**
 * Payroll 4b after review round 1 of #82 (docs/payroll.md → Payouts, Advances and loans), as
 * jantrik_app: an advance's request id once an institute; an opening balance the owner's or an
 * admin's before the first approved monthly run, the owner's after it; a bKash or Nagad TrxID on
 * one live repayment, in the wallet form; nobody voids their own payout, repayment or advance; a
 * recovery only on a monthly payslip; an advance given in Jantrik always paid out in full.
 */
describe('payroll payouts and advances after review round 1 of #82', () => {
  let app: PrismaClient;

  beforeAll(() => {
    app = appClient();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  const as =
    (s: PayrollInstitute) =>
    <T>(fn: (tx: TenantTx) => Promise<T>): Promise<T> =>
      withTenant(app, s.tenantId, fn);

  it('an advance’s request id is used once in an institute', async () => {
    const s = await payrollInstitute(app);
    const emp = (await as(s)((tx) => addEmployee(tx, s, s.teacher))) as string;
    const id = randomUUID();
    await as(s)((tx) => addAdvance(tx, s, emp, 100_000, { clientRequestId: id }));
    await expect(
      as(s)((tx) => addAdvance(tx, s, emp, 100_000, { clientRequestId: id })),
    ).rejects.toThrow(/client_request_id|Unique/i);
    const other = await payrollInstitute(app);
    const e2 = (await as(other)((tx) => addEmployee(tx, other, other.teacher))) as string;
    await as(other)((tx) => addAdvance(tx, other, e2, 100_000, { clientRequestId: id }));
  });

  it('an opening balance: the owner or an admin before the first approved monthly run, the owner after it', async () => {
    const s = await payrollInstitute(app);
    const { teacher, accountant } = (await as(s)(async (tx) => ({
      teacher: await addEmployee(tx, s, s.teacher),
      accountant: await addEmployee(tx, s, s.accountant),
    }))) as { teacher: string; accountant: string };
    const opening = (by: string, employeeId = teacher) =>
      asUser(app, s.tenantId, by, (tx) =>
        addAdvance(tx, s, employeeId, 90_000, {
          kind: 'LOAN',
          instalmentPaisa: 30_000,
          opening: true,
          openingRecoveredPaisa: 30_000,
          by,
        }),
      );
    const OPENING = /PAYROLL_OPENING/;
    await opening(s.admin);
    await expect(opening(s.accountant)).rejects.toThrow(OPENING);
    // An approved supplementary run does not start payroll; the first approved monthly run does.
    await asUser(app, s.tenantId, s.owner, async (tx) => {
      await addStructure(tx, s, accountant, 500_000);
      const run = await addRun(tx, s, '2026-10-01', 'SUPPLEMENTARY');
      await addPayslip(tx, s, run, accountant, 500_000, '2026-10-01');
      await approve(tx, run, s.owner);
    });
    await opening(s.admin);
    await asUser(app, s.tenantId, s.owner, async (tx) => {
      const run = await addRun(tx, s);
      await addPayslip(tx, s, run, accountant, 500_000);
      await approve(tx, run, s.owner);
    });
    await expect(opening(s.admin)).rejects.toThrow(OPENING);
    await opening(s.owner);
    // An advance given now (with its payout) is still the admin's to give.
    await asUser(app, s.tenantId, s.admin, (tx) => addAdvance(tx, s, teacher, 10_000));
  });

  it('a bKash or Nagad TrxID: on one live repayment of its method, free again after a void; the wallet form on payouts and repayments', async () => {
    const s = await payrollInstitute(app);
    const emp = (await as(s)((tx) => addEmployee(tx, s, s.teacher))) as string;
    const adv = (await as(s)((tx) =>
      addAdvance(tx, s, emp, 500_000, { kind: 'LOAN', instalmentPaisa: 100_000 }),
    )) as string;
    const ref = '9JK4ABC123';
    const first = (await as(s)((tx) =>
      addRepayment(tx, s, emp, adv, 50_000, { method: 'BKASH', reference: ref }),
    )) as string;
    await expect(
      as(s)((tx) => addRepayment(tx, s, emp, adv, 50_000, { method: 'BKASH', reference: ref })),
    ).rejects.toThrow(/payroll_advance_repayments_trxid|Unique/i);
    // Another method's TrxID space: Nagad's own.
    await as(s)((tx) => addRepayment(tx, s, emp, adv, 50_000, { method: 'NAGAD', reference: ref }));
    await as(s)((tx) =>
      tx.payrollAdvanceRepayment.update({
        where: { id: first },
        data: { ...VOID, voidedById: s.owner },
      }),
    );
    await as(s)((tx) => addRepayment(tx, s, emp, adv, 50_000, { method: 'BKASH', reference: ref }));
    // A wallet's TrxID is 8 to 20 letters and digits, on a repayment and on a payout alike.
    for (const bad of ['AB/12345', '9JK4-ABC123', 'AB12']) {
      await expect(
        as(s)((tx) => addRepayment(tx, s, emp, adv, 1, { method: 'BKASH', reference: bad })),
        bad,
      ).rejects.toThrow(/wallet_trxid|check/i);
    }
    await expect(
      as(s)(async (tx) => {
        const run = await addRun(tx, s);
        const slip = await addPayslip(tx, s, run, emp, 100_000);
        await approve(tx, run, s.owner);
        await addPayout(tx, s, emp, { payslipId: slip }, 1, {
          method: 'NAGAD',
          reference: 'NAGAD/2026',
        });
      }),
    ).rejects.toThrow(/wallet_trxid|check/i);
  });

  it('nobody voids their own payout, repayment or advance (the owner may)', async () => {
    const s = await payrollInstitute(app);
    const { payout, adv, repayment } = await asUser(app, s.tenantId, s.owner, async (tx) => {
      const acc = await addEmployee(tx, s, s.accountant);
      await addStructure(tx, s, acc, 500_000);
      const run = await addRun(tx, s);
      const slip = await addPayslip(tx, s, run, acc, 500_000);
      await approve(tx, run, s.owner);
      const payout = await addPayout(tx, s, acc, { payslipId: slip }, 100_000);
      const adv = await addAdvance(tx, s, acc, 200_000, { kind: 'LOAN', instalmentPaisa: 50_000 });
      const repayment = await addRepayment(tx, s, acc, adv, 10_000);
      return { payout, adv, repayment };
    });
    const voidAs = (by: string, fn: (tx: TenantTx, data: object) => Promise<unknown>) =>
      asUser(app, s.tenantId, by, (tx) => fn(tx, { ...VOID, voidedById: by }));
    const OWN = /OWN_PAY/;
    await expect(
      voidAs(s.accountant, (tx, data) => tx.payrollPayout.update({ where: { id: payout }, data })),
    ).rejects.toThrow(OWN);
    await expect(
      voidAs(s.accountant, (tx, data) =>
        tx.payrollAdvanceRepayment.update({ where: { id: repayment }, data }),
      ),
    ).rejects.toThrow(OWN);
    await expect(
      voidAs(s.accountant, (tx, data) => tx.payrollAdvance.update({ where: { id: adv }, data })),
    ).rejects.toThrow(OWN);
    // The admin voids the accountant's repayment; the owner their payout.
    await voidAs(s.admin, (tx, data) =>
      tx.payrollAdvanceRepayment.update({ where: { id: repayment }, data }),
    );
    await voidAs(s.owner, (tx, data) => tx.payrollPayout.update({ where: { id: payout }, data }));
  });

  it('a recovery line only on a monthly payslip', async () => {
    const s = await payrollInstitute(app);
    const emp = (await as(s)((tx) => addEmployee(tx, s, s.teacher))) as string;
    const adv = (await as(s)((tx) => addAdvance(tx, s, emp, 50_000))) as string;
    await expect(
      as(s)(async (tx) => {
        const run = await addRun(tx, s, '2026-11-01', 'SUPPLEMENTARY');
        const p = await addPayslip(tx, s, run, emp, 100_000);
        await addRecovery(tx, s, p, adv, 50_000);
      }),
    ).rejects.toThrow(/PAYROLL_RECOVERY_MONTHLY/);
    await as(s)(async (tx) => {
      const run = await addRun(tx, s);
      const p = await addPayslip(tx, s, run, emp, 100_000);
      await addRecovery(tx, s, p, adv, 50_000);
    });
  });

  it('an advance given in Jantrik is paid out in full with it, and its payout goes only with it', async () => {
    const s = await payrollInstitute(app);
    const emp = (await as(s)((tx) => addEmployee(tx, s, s.teacher))) as string;
    const UNPAID = /PAYROLL_ADVANCE_UNPAID/;
    await expect(as(s)((tx) => addAdvance(tx, s, emp, 100_000, { payout: false }))).rejects.toThrow(
      UNPAID,
    );
    await expect(
      as(s)(async (tx) => {
        const a = await addAdvance(tx, s, emp, 100_000, { payout: false });
        await addPayout(tx, s, emp, { advanceId: a }, 40_000);
      }),
    ).rejects.toThrow(UNPAID);
    const adv = (await as(s)((tx) => addAdvance(tx, s, emp, 100_000))) as string;
    const voidPayout = (tx: TenantTx) =>
      tx.payrollPayout.updateMany({
        where: { advanceId: adv },
        data: { ...VOID, voidedById: s.owner },
      });
    await expect(as(s)(voidPayout)).rejects.toThrow(UNPAID);
    // With the advance, in one transaction: fine (an opening balance never has a payout).
    await as(s)(async (tx) => {
      await voidPayout(tx);
      await tx.payrollAdvance.update({
        where: { id: adv },
        data: { ...VOID, voidedById: s.owner },
      });
    });
    await asUser(app, s.tenantId, s.owner, (tx) =>
      addAdvance(tx, s, emp, 90_000, {
        kind: 'LOAN',
        instalmentPaisa: 30_000,
        opening: true,
        openingRecoveredPaisa: 30_000,
      }),
    );
  });

  it('an opening balance is a person’s: never written without one (a job, the seed) (review round 2 of #82)', async () => {
    const s = await payrollInstitute(app);
    const emp = (await as(s)((tx) => addEmployee(tx, s, s.teacher))) as string;
    const opening = (tx: TenantTx) =>
      addAdvance(tx, s, emp, 90_000, {
        kind: 'LOAN',
        instalmentPaisa: 30_000,
        opening: true,
        openingRecoveredPaisa: 30_000,
      });
    await expect(as(s)(opening)).rejects.toThrow(/PAYROLL_OPENING_WHO/);
    await asUser(app, s.tenantId, s.owner, opening);
    // An advance given now (with its payout) still passes without a person, as with own pay.
    await as(s)((tx) => addAdvance(tx, s, emp, 10_000));
  });

  it('an opening balance waits for an approval in flight and then sees it (the approvals’ lock, shared) (review round 2 of #82)', async () => {
    const s = await payrollInstitute(app);
    const { teacher, accountant } = (await as(s)(async (tx) => ({
      teacher: await addEmployee(tx, s, s.teacher),
      accountant: await addEmployee(tx, s, s.accountant),
    }))) as { teacher: string; accountant: string };
    await as(s)((tx) => addStructure(tx, s, accountant, 500_000));
    // The institute's first monthly run approved, in a transaction held open under the
    // approvals' lock (as the API approves).
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let ready!: () => void;
    const approved = new Promise<void>((resolve) => (ready = resolve));
    const approval = asUser(app, s.tenantId, s.owner, async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtextextended('payroll-approve:' || app_current_tenant_id()::text, 0))`;
      const run = await addRun(tx, s);
      await addPayslip(tx, s, run, accountant, 500_000);
      await approve(tx, run, s.owner);
      ready();
      await held;
    });
    await approved;
    let answered = false;
    const opening = asUser(app, s.tenantId, s.admin, (tx) =>
      addAdvance(tx, s, teacher, 90_000, {
        kind: 'LOAN',
        instalmentPaisa: 30_000,
        opening: true,
        openingRecoveredPaisa: 30_000,
        by: s.admin,
      }),
    ).finally(() => {
      answered = true;
    });
    opening.catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const waited = !answered;
    release();
    await approval;
    expect(waited).toBe(true);
    await expect(opening).rejects.toThrow(/PAYROLL_OPENING_WHO/);
  });
});
