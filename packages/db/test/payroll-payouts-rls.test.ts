import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import { appClient } from './helpers.js';
import {
  DEC,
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
  nextNumber,
  payrollInstitute,
  type PayrollInstitute,
} from './payroll-support.js';

const TABLES = ['payroll_advances', 'payroll_payouts', 'payroll_advance_repayments'] as const;
const DENIED = /permission denied/i;

/**
 * Payroll 4b (build program item 4, docs/payroll.md): payouts recorded only, advances and loans,
 * their recovery and repayment, as jantrik_app: RLS, grants, CHECKs, a payslip paid at most its
 * net (two payouts at once included), an advance recovered at most its amount, settled exactly
 * when it is, gap-free advance numbers, no payout or advance for oneself.
 */
describe('payroll payouts and advances: RLS, grants and the rules of money', () => {
  let app: PrismaClient;
  let b: PayrollInstitute;

  beforeAll(async () => {
    app = appClient();
    b = await payrollInstitute(app);
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  /** An institute with the teacher on payroll and an approved November payslip of ৳10 000. */
  async function issued() {
    const s = await payrollInstitute(app);
    return withTenant(app, s.tenantId, async (tx) => {
      const emp = await addEmployee(tx, s, s.teacher);
      await addStructure(tx, s, emp, 1_000_000);
      const run = await addRun(tx, s);
      const slip = await addPayslip(tx, s, run, emp, 1_000_000);
      await approve(tx, run, s.owner);
      return { s, emp, run, slip };
    });
  }

  /** Starts `fn` 300 ms later: while a transaction begun now still holds its locks. */
  const later = <T>(fn: () => Promise<T>) => new Promise((r) => setTimeout(r, 300)).then(fn);

  const as =
    (s: PayrollInstitute) =>
    <T>(fn: (tx: TenantTx) => Promise<T>): Promise<T> =>
      withTenant(app, s.tenantId, fn);

  it('forced RLS on the three tables; another institute sees nothing and points at nothing', async () => {
    const { s, emp, slip } = await issued();
    const adv = await as(s)(async (tx) => {
      // Given out with its payout of ৳1 000 (addAdvance records it, as the API does).
      const a = await addAdvance(tx, s, emp, 100_000);
      await addRepayment(tx, s, emp, a, 40_000);
      await addPayout(tx, s, emp, { payslipId: slip }, 500_000);
      return a;
    });
    for (const table of TABLES) {
      const [mine] = (await as(s)((tx) =>
        tx.$queryRawUnsafe(`SELECT count(*) AS n FROM ${table}`),
      )) as { n: bigint }[];
      expect(Number(mine!.n), table).toBeGreaterThan(0);
      const [theirs] = (await as(b)((tx) =>
        tx.$queryRawUnsafe(`SELECT count(*) AS n FROM ${table} WHERE tenant_id = '${s.tenantId}'`),
      )) as { n: bigint }[];
      expect(Number(theirs!.n), table).toBe(0);
      const flags = await app.$queryRawUnsafe<{ rls: boolean; forced: boolean }[]>(
        `SELECT relrowsecurity AS rls, relforcerowsecurity AS forced FROM pg_class WHERE relname = '${table}'`,
      );
      expect(flags[0], table).toEqual({ rls: true, forced: true });
    }
    // Another institute's payslip, advance or employee is never the target of a row here.
    await expect(
      as(b)(async (tx) => {
        const e = await addEmployee(tx, b, b.teacher);
        await addPayout(tx, b, e, { payslipId: slip }, 1);
      }),
    ).rejects.toThrow();
    await expect(as(b)((tx) => addRepayment(tx, b, emp, adv, 1))).rejects.toThrow();
  });

  it('grants: nothing deleted; amounts, methods and targets never updated', async () => {
    const { s, emp, slip } = await issued();
    await as(s)(async (tx) => {
      const a = await addAdvance(tx, s, emp, 100_000);
      await addRepayment(tx, s, emp, a, 10_000);
      await addPayout(tx, s, emp, { payslipId: slip }, 100);
    });
    const checks: [string, string][] = [
      ['DELETE FROM payroll_advances', 'advances'],
      ['DELETE FROM payroll_payouts', 'payouts'],
      ['DELETE FROM payroll_advance_repayments', 'repayments'],
      ['UPDATE payroll_advances SET amount_paisa = 1', 'advance amount'],
      ['UPDATE payroll_advances SET instalment_paisa = 1', 'advance instalment'],
      ['UPDATE payroll_payouts SET amount_paisa = 1', 'payout amount'],
      ["UPDATE payroll_payouts SET method = 'BANK'", 'payout method'],
      ['UPDATE payroll_payouts SET payslip_id = NULL', 'payout target'],
      ['UPDATE payroll_advance_repayments SET amount_paisa = 1', 'repayment amount'],
      ['UPDATE payroll_payslip_lines SET advance_id = NULL', 'line advance'],
    ];
    for (const [sql, what] of checks) {
      await expect(
        as(s)((tx) => tx.$executeRawUnsafe(sql)),
        what,
      ).rejects.toThrow(DENIED);
    }
  });

  it('CHECKs: one target, TrxIDs, references, instalments, opening balances, recovery lines', async () => {
    const { s, emp, slip } = await issued();
    const bad = (fn: (tx: TenantTx) => Promise<unknown>) =>
      expect(as(s)(fn)).rejects.toThrow(/check|violat|PAYROLL/i);
    // Both or neither of payslip and advance.
    await bad(async (tx) => {
      const a = await addAdvance(tx, s, emp, 100, { payout: false });
      await addPayout(tx, s, emp, { payslipId: slip, advanceId: a } as { payslipId: string }, 1);
    });
    // A wallet, bank or cheque payout carries its reference; a reference is ASCII upper case.
    await bad((tx) => addPayout(tx, s, emp, { payslipId: slip }, 1, { method: 'BKASH' }));
    await bad((tx) => addPayout(tx, s, emp, { payslipId: slip }, 1, { method: 'BANK' }));
    await bad((tx) =>
      addPayout(tx, s, emp, { payslipId: slip }, 1, { method: 'BKASH', reference: 'abc def' }),
    );
    // A one-off advance is recovered at once; a loan's instalment is within its amount.
    await bad((tx) => addAdvance(tx, s, emp, 100_000, { instalmentPaisa: 10_000 }));
    await bad((tx) => addAdvance(tx, s, emp, 100_000, { kind: 'LOAN', instalmentPaisa: 0 }));
    await bad((tx) => addAdvance(tx, s, emp, 100_000, { kind: 'LOAN', instalmentPaisa: 200_000 }));
    // What was recovered before Jantrik is only on an opening balance, and less than its amount.
    await bad((tx) => addAdvance(tx, s, emp, 100_000, { openingRecoveredPaisa: 10 }));
    // (As the owner: an opening balance is a person's, review round 2 of #82.)
    await expect(
      asUser(app, s.tenantId, s.owner, (tx) =>
        addAdvance(tx, s, emp, 100_000, { opening: true, openingRecoveredPaisa: 100_000 }),
      ),
    ).rejects.toThrow(/check|violat/i);
    // A recovery line names its advance, and only a recovery line does.
    await bad(async (tx) => {
      const e2 = await addEmployee(tx, s, s.accountant);
      const run = await addRun(tx, s, DEC);
      const p = await addPayslip(tx, s, run, e2, 1000, DEC);
      await tx.payrollPayslipLine.create({
        data: {
          tenantId: s.tenantId,
          payslipId: p,
          lineNo: 7,
          kind: 'DEDUCTION',
          source: 'ADVANCE_RECOVERY',
          labelBn: 'অগ্রিম কর্তন',
          amountPaisa: 1,
          wantedPaisa: 1,
        },
      });
    });
    // A good one: a loan of ৳12 000 in ৳1 000 instalments, a bKash payout with its TrxID.
    await as(s)(async (tx) => {
      await addAdvance(tx, s, emp, 1_200_000, { kind: 'LOAN', instalmentPaisa: 100_000 });
      await addPayout(tx, s, emp, { payslipId: slip }, 100, {
        method: 'BKASH',
        reference: '9JK4ABC123',
      });
    });
  });

  it('a payslip is paid at most its net, also by two payouts at once; only an issued one', async () => {
    const { s, emp, run, slip } = await issued();
    // Partial payouts add up to the net.
    await as(s)((tx) => addPayout(tx, s, emp, { payslipId: slip }, 600_000));
    await expect(
      as(s)((tx) => addPayout(tx, s, emp, { payslipId: slip }, 400_001)),
    ).rejects.toThrow(/PAYROLL_OVERPAID/);
    // Two at once, each fitting alone (review round 1 of #82): the first runs its commit check
    // now (SET CONSTRAINTS … IMMEDIATE, which locks the payslip's row) and stays open; the second
    // starts meanwhile, its check waits for that lock, then sees the first's ৳3 000 and is refused.
    // Without the lock both checks would read ৳6 000 paid and both commit.
    const results = await Promise.allSettled([
      as(s)(async (tx) => {
        await addPayout(tx, s, emp, { payslipId: slip }, 300_000);
        await tx.$executeRaw`SET CONSTRAINTS payroll_payouts_checked IMMEDIATE`;
        await tx.$queryRaw`SELECT 1 AS one FROM pg_sleep(0.8)`;
      }),
      later(() =>
        as(s)(async (tx) => {
          await addPayout(tx, s, emp, { payslipId: slip }, 300_000);
          await tx.$executeRaw`SET CONSTRAINTS payroll_payouts_checked IMMEDIATE`;
        }),
      ),
    ]);
    expect(results[0].status).toBe('fulfilled');
    expect(String((results[1] as PromiseRejectedResult).reason)).toMatch(/PAYROLL_OVERPAID/);
    await as(s)((tx) => addPayout(tx, s, emp, { payslipId: slip }, 100_000));
    // A draft payslip is not paid; a payout to someone else's payslip neither.
    await expect(
      as(s)(async (tx) => {
        const r = await addRun(tx, s, DEC);
        const p = await addPayslip(tx, s, r, emp, 1000, DEC);
        await addPayout(tx, s, emp, { payslipId: p }, 1);
      }),
    ).rejects.toThrow(/PAYROLL_PAYSLIP_NOT_ISSUED/);
    await expect(
      as(s)(async (tx) => {
        const e2 = await addEmployee(tx, s, s.accountant);
        await addPayout(tx, s, e2, { payslipId: slip }, 1);
      }),
    ).rejects.toThrow(/PAYROLL_PAYOUT_EMPLOYEE/);
    expect(run).toBeTruthy();
  });

  it('a payout is voided once; a paid payslip is voided only after its payouts; TrxIDs free again', async () => {
    const { s, emp, slip } = await issued();
    const ref = '9JK4ZZZ001';
    const payout = (await as(s)((tx) =>
      addPayout(tx, s, emp, { payslipId: slip }, 1_000_000, { method: 'BKASH', reference: ref }),
    )) as string;
    // The same TrxID twice: refused while the first is live.
    await expect(
      as(s)(async (tx) => {
        const a = await addAdvance(tx, s, emp, 100);
        await addPayout(tx, s, emp, { advanceId: a }, 100, { method: 'BKASH', reference: ref });
      }),
    ).rejects.toThrow(/payroll_payouts_trxid|Unique/i);
    const voidSlip = (tx: TenantTx) =>
      tx.payrollPayslip.update({
        where: { id: slip },
        data: { status: 'VOID', voidedAt: new Date(), voidedById: s.owner, voidReason: 'ভুল' },
      });
    await expect(as(s)(voidSlip)).rejects.toThrow(/PAYROLL_PAYSLIP_PAID/);
    const voidPayout = (tx: TenantTx) =>
      tx.payrollPayout.update({
        where: { id: payout },
        data: { status: 'VOID', voidedAt: new Date(), voidedById: s.owner, voidReason: 'ভুল' },
      });
    // A void without its reason is refused; a void is once.
    await expect(
      as(s)((tx) =>
        tx.payrollPayout.update({
          where: { id: payout },
          data: { status: 'VOID', voidedAt: new Date(), voidedById: s.owner },
        }),
      ),
    ).rejects.toThrow();
    await as(s)(voidPayout);
    await expect(as(s)(voidPayout)).rejects.toThrow(/PAYROLL_PAYOUT_FINAL/);
    await expect(
      as(s)((tx) => tx.payrollPayout.update({ where: { id: payout }, data: { status: 'ACTIVE' } })),
    ).rejects.toThrow(/PAYROLL_PAYOUT_FINAL|check|violat/i);
    // Free again: the TrxID (after the void) and the payslip's void.
    await as(s)((tx) =>
      addPayout(tx, s, emp, { payslipId: slip }, 1_000_000, { method: 'BKASH', reference: ref }),
    );
    await as(s)((tx) =>
      tx.payrollPayout.updateMany({
        where: { payslipId: slip, status: 'ACTIVE' },
        data: { status: 'VOID', voidedAt: new Date(), voidedById: s.owner, voidReason: 'ভুল' },
      }),
    );
    await as(s)(voidSlip);
    // A void payslip is never paid.
    await expect(as(s)((tx) => addPayout(tx, s, emp, { payslipId: slip }, 1))).rejects.toThrow(
      /PAYROLL_PAYSLIP_NOT_ISSUED/,
    );
  });

  it('nobody records a payout, an advance or a repayment for themselves (unless the owner)', async () => {
    const s = await payrollInstitute(app);
    const { acc, own, slip } = await asUser(app, s.tenantId, s.owner, async (tx) => {
      const acc = await addEmployee(tx, s, s.accountant);
      const own = await addEmployee(tx, s, s.owner);
      const run = await addRun(tx, s);
      const slip = await addPayslip(tx, s, run, acc, 1000);
      await addPayslip(tx, s, run, own, 1000);
      await approve(tx, run, s.owner);
      return { acc, own, slip };
    });
    const OWN = /OWN_PAY/;
    await expect(
      asUser(app, s.tenantId, s.accountant, (tx) => addPayout(tx, s, acc, { payslipId: slip }, 1)),
    ).rejects.toThrow(OWN);
    await expect(
      asUser(app, s.tenantId, s.accountant, (tx) => addAdvance(tx, s, acc, 100)),
    ).rejects.toThrow(OWN);
    const adv = await asUser(app, s.tenantId, s.owner, (tx) => addAdvance(tx, s, acc, 100));
    await expect(
      asUser(app, s.tenantId, s.accountant, (tx) => addRepayment(tx, s, acc, adv, 10)),
    ).rejects.toThrow(OWN);
    // The admin records the accountant's payout; the owner their own advance (flagged by the API).
    await asUser(app, s.tenantId, s.admin, (tx) => addPayout(tx, s, acc, { payslipId: slip }, 1));
    await asUser(app, s.tenantId, s.owner, (tx) => addAdvance(tx, s, own, 100));
  });

  it('an advance: paid out at most its amount, recovered at most its amount, SETTLED exactly when it is', async () => {
    const s = await payrollInstitute(app);
    const emp = (await as(s)((tx) => addEmployee(tx, s, s.teacher))) as string;
    const adv = (await as(s)(async (tx) => {
      // With its payout of ৳3 000 (addAdvance records it).
      return addAdvance(tx, s, emp, 300_000, { kind: 'LOAN', instalmentPaisa: 100_000 });
    })) as string;
    await expect(as(s)((tx) => addPayout(tx, s, emp, { advanceId: adv }, 1))).rejects.toThrow(
      /PAYROLL_OVERPAID/,
    );
    // A recovery on December's payslip counts once the payslip is issued.
    const decRun = (await as(s)(async (tx) => {
      await addStructure(tx, s, emp, 1_000_000, DEC);
      const r = await addRun(tx, s, DEC);
      const p = await addPayslip(tx, s, r, emp, 1_000_000, DEC);
      await addRecovery(tx, s, p, adv, 100_000);
      await approve(tx, r, s.owner);
      return r;
    })) as string;
    // Repayments up to the rest; past it refused.
    await expect(as(s)((tx) => addRepayment(tx, s, emp, adv, 200_001))).rejects.toThrow(
      /PAYROLL_ADVANCE_OVER/,
    );
    // Fully recovered but still ACTIVE: refused at commit; with SETTLED in the same transaction, fine.
    await expect(as(s)((tx) => addRepayment(tx, s, emp, adv, 200_000))).rejects.toThrow(
      /PAYROLL_ADVANCE_STATUS/,
    );
    const rep = (await as(s)(async (tx) => {
      const r = await addRepayment(tx, s, emp, adv, 200_000);
      await tx.payrollAdvance.update({
        where: { id: adv },
        data: { status: 'SETTLED', settledAt: new Date() },
      });
      return r;
    })) as string;
    // A settled advance takes no repayment and no new recovery.
    await expect(as(s)((tx) => addRepayment(tx, s, emp, adv, 1))).rejects.toThrow(
      /PAYROLL_ADVANCE_NOT_PAYABLE/,
    );
    // A repayment voided: the advance goes back to ACTIVE in the same transaction (or it is refused).
    const voidRep = (tx: TenantTx) =>
      tx.payrollAdvanceRepayment.update({
        where: { id: rep },
        data: { status: 'VOID', voidedAt: new Date(), voidedById: s.owner, voidReason: 'ভুল' },
      });
    await expect(as(s)(voidRep)).rejects.toThrow(/PAYROLL_ADVANCE_STATUS/);
    await as(s)(async (tx) => {
      await voidRep(tx);
      await tx.payrollAdvance.update({
        where: { id: adv },
        data: { status: 'ACTIVE', settledAt: null },
      });
    });
    // Its December payslip voided (with its recovery): the recovered total falls with it.
    await as(s)(async (tx) => {
      const p = await tx.payrollPayslip.findFirstOrThrow({ where: { runId: decRun } });
      await tx.payrollPayslip.update({
        where: { id: p.id },
        data: { status: 'VOID', voidedAt: new Date(), voidedById: s.owner, voidReason: 'ভুল' },
      });
    });
    await as(s)(async (tx) => {
      await addRepayment(tx, s, emp, adv, 300_000);
      await tx.payrollAdvance.update({
        where: { id: adv },
        data: { status: 'SETTLED', settledAt: new Date() },
      });
    });
  });

  it('two repayments at once, each fitting alone: the second waits for the advance and is refused', async () => {
    const s = await payrollInstitute(app);
    const emp = (await as(s)((tx) => addEmployee(tx, s, s.teacher))) as string;
    const adv = (await as(s)((tx) =>
      addAdvance(tx, s, emp, 100_000, { kind: 'LOAN', instalmentPaisa: 50_000 }),
    )) as string;
    // ৳600 each, ৳1 000 owed (review round 1 of #82): the first checks now (locking the advance's
    // row) and stays open; the second's check waits, then sees ৳1 200 recovered.
    const results = await Promise.allSettled([
      as(s)(async (tx) => {
        await addRepayment(tx, s, emp, adv, 60_000);
        await tx.$executeRaw`SET CONSTRAINTS payroll_advance_repayments_checked IMMEDIATE`;
        await tx.$queryRaw`SELECT 1 AS one FROM pg_sleep(0.8)`;
      }),
      later(() =>
        as(s)(async (tx) => {
          await addRepayment(tx, s, emp, adv, 60_000);
          await tx.$executeRaw`SET CONSTRAINTS payroll_advance_repayments_checked IMMEDIATE`;
        }),
      ),
    ]);
    expect(results[0].status).toBe('fulfilled');
    expect(String((results[1] as PromiseRejectedResult).reason)).toMatch(/PAYROLL_ADVANCE_OVER/);
    const live = (await as(s)((tx) =>
      tx.payrollAdvanceRepayment.count({ where: { advanceId: adv, status: 'ACTIVE' } }),
    )) as number;
    expect(live).toBe(1);
  });

  it('a recovery is of the employee’s own live advance; a void advance has nothing recovered or paid', async () => {
    const s = await payrollInstitute(app);
    const { emp, other } = (await as(s)(async (tx) => ({
      emp: await addEmployee(tx, s, s.teacher),
      other: await addEmployee(tx, s, s.accountant),
    }))) as { emp: string; other: string };
    const adv = (await as(s)((tx) => addAdvance(tx, s, other, 50_000))) as string;
    await expect(
      as(s)(async (tx) => {
        const r = await addRun(tx, s);
        const p = await addPayslip(tx, s, r, emp, 100_000);
        await addRecovery(tx, s, p, adv, 50_000);
      }),
    ).rejects.toThrow(/PAYROLL_RECOVERY_ADVANCE/);
    // Voided with its payout live: refused; payout voided with it: fine; then final.
    const payout = (
      (await as(s)((tx) => tx.payrollPayout.findFirstOrThrow({ where: { advanceId: adv } }))) as {
        id: string;
      }
    ).id;
    const voidAdv = (tx: TenantTx) =>
      tx.payrollAdvance.update({
        where: { id: adv },
        data: { status: 'VOID', voidedAt: new Date(), voidedById: s.owner, voidReason: 'ভুল' },
      });
    await expect(as(s)(voidAdv)).rejects.toThrow(/PAYROLL_ADVANCE_RECOVERED/);
    await as(s)(async (tx) => {
      await tx.payrollPayout.update({
        where: { id: payout },
        data: { status: 'VOID', voidedAt: new Date(), voidedById: s.owner, voidReason: 'ভুল' },
      });
      await voidAdv(tx);
    });
    await expect(
      as(s)((tx) => tx.payrollAdvance.update({ where: { id: adv }, data: { status: 'ACTIVE' } })),
    ).rejects.toThrow(/PAYROLL_ADVANCE_STATUS|check|violat/i);
    // An opening balance (given before Jantrik) is never paid out here.
    await expect(
      asUser(app, s.tenantId, s.owner, async (tx) => {
        const a = await addAdvance(tx, s, emp, 90_000, {
          kind: 'LOAN',
          instalmentPaisa: 30_000,
          opening: true,
          openingRecoveredPaisa: 30_000,
        });
        await addPayout(tx, s, emp, { advanceId: a }, 1);
      }),
    ).rejects.toThrow(/PAYROLL_ADVANCE_NOT_PAYABLE/);
  });

  it('advance numbers come from their counter in the same transaction, gap-free', async () => {
    const s = await payrollInstitute(app);
    const emp = (await as(s)((tx) => addEmployee(tx, s, s.teacher))) as string;
    await Promise.all([
      as(s)((tx) => addAdvance(tx, s, emp, 100)),
      as(s)((tx) => addAdvance(tx, s, emp, 100)),
      as(s)((tx) => addAdvance(tx, s, emp, 100)),
    ]);
    const rows = (await as(s)((tx) =>
      tx.payrollAdvance.findMany({ select: { number: true }, orderBy: { number: 'asc' } }),
    )) as { number: number }[];
    expect(rows.map((r) => r.number)).toEqual([1, 2, 3]);
    // A number not from the counter, or a counter moved with no advance: refused.
    await expect(
      as(s)((tx) =>
        tx.payrollAdvance.create({
          data: {
            tenantId: s.tenantId,
            employeeId: emp,
            kind: 'ADVANCE',
            year: 2026,
            number: 9,
            amountPaisa: 100,
            instalmentPaisa: 100,
            firstPeriod: new Date(DEC),
            givenOn: new Date(DEC),
            reason: 'x',
            clientRequestId: randomUUID(),
            createdById: s.owner,
          },
        }),
      ),
    ).rejects.toThrow(/PAYROLL_NUMBER_NOT_FROM_COUNTER/);
    await expect(as(s)((tx) => nextNumber(tx, 'ADVANCE', 2026))).rejects.toThrow(
      /PAYROLL_COUNTER_GAP/,
    );
  });
});
