import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient } from '../src/index.js';
import { appClient } from './helpers.js';
import {
  DEC,
  NOV,
  addEmployee,
  addPayslip,
  addRun,
  addStructure,
  approve,
  asUser,
  nextNumber,
  payrollInstitute,
  type PayrollInstitute,
} from './payroll-support.js';

const TABLES = [
  'payroll_settings',
  'payroll_components',
  'payroll_employees',
  'payroll_structures',
  'payroll_structure_lines',
  'payroll_runs',
  'payroll_payslips',
  'payroll_payslip_lines',
  'payroll_number_counters',
] as const;

const DENIED = /permission denied/i;

/**
 * Payroll 4a (build program item 4, docs/payroll.md): RLS, grants and the database's own rules,
 * as jantrik_app: frozen payslips, own pay, one live monthly run, gap-free numbers.
 */
describe('payroll: RLS, grants and the rules of pay', () => {
  let app: PrismaClient;
  let a: PayrollInstitute;
  let b: PayrollInstitute;

  beforeAll(async () => {
    app = appClient();
    a = await payrollInstitute(app);
    b = await payrollInstitute(app);
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  /** An institute with the teacher on payroll (৳10 000 basic) and an approved November run. */
  async function approvedRun() {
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

  it('every table has forced RLS: another institute sees and writes nothing of it', async () => {
    const { s } = await approvedRun();
    await withTenant(app, s.tenantId, (tx) =>
      tx.payrollSettings.create({ data: { tenantId: s.tenantId } }),
    );
    for (const table of TABLES) {
      const [mine] = await withTenant(app, s.tenantId, (tx) =>
        tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM ${table}`),
      );
      expect(Number(mine!.n), table).toBeGreaterThan(0);
      const [theirs] = await withTenant(app, b.tenantId, (tx) =>
        tx.$queryRawUnsafe<{ n: bigint }[]>(
          `SELECT count(*) AS n FROM ${table} WHERE tenant_id = '${s.tenantId}'`,
        ),
      );
      expect(Number(theirs!.n), table).toBe(0);
      const flags = await app.$queryRawUnsafe<{ rls: boolean; forced: boolean }[]>(
        `SELECT relrowsecurity AS rls, relforcerowsecurity AS forced FROM pg_class WHERE relname = '${table}'`,
      );
      expect(flags[0], table).toEqual({ rls: true, forced: true });
    }
  });

  it('a row never points at another institute: composite keys refuse it', async () => {
    const emp = await withTenant(app, a.tenantId, (tx) => addEmployee(tx, a, a.accountant));
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.payrollStructure.create({
          data: {
            tenantId: b.tenantId,
            employeeId: emp,
            effectiveFrom: new Date(NOV),
            createdById: b.owner,
          },
        }),
      ),
    ).rejects.toThrow();
    // Another institute's staff profile cannot be put on payroll here.
    await expect(
      withTenant(app, b.tenantId, (tx) => addEmployee(tx, b, a.teacher)),
    ).rejects.toThrow();
  });

  it('grants: no DELETE of employees, components, structures or runs; structures and lines never updated', async () => {
    const { s, emp, run } = await approvedRun();
    const checks: [string, string][] = [
      ['DELETE FROM payroll_employees', 'employees'],
      ['DELETE FROM payroll_components', 'components'],
      ['DELETE FROM payroll_structures', 'structures'],
      ['DELETE FROM payroll_structure_lines', 'structure lines'],
      ['DELETE FROM payroll_runs', 'runs'],
      ['DELETE FROM payroll_number_counters', 'counters'],
      ["UPDATE payroll_structures SET note = 'x'", 'structure update'],
      ['UPDATE payroll_structure_lines SET amount_paisa = 1', 'structure line update'],
      // A line's amount moves in place on a draft (review round 1); nothing else of a line.
      ["UPDATE payroll_payslip_lines SET label_bn = 'x'", 'payslip line update'],
      [`UPDATE payroll_employees SET user_id = '${s.admin}'`, 'employee user'],
      ["UPDATE payroll_components SET kind = 'DEDUCTION'", 'component kind'],
      ["UPDATE payroll_components SET system_key = 'TDS'", 'component system key'],
      ["UPDATE payroll_runs SET period = '2026-10-01'", 'run period'],
    ];
    for (const [sql, what] of checks) {
      await expect(
        withTenant(app, s.tenantId, (tx) => tx.$executeRawUnsafe(sql)),
        what,
      ).rejects.toThrow(DENIED);
    }
    expect(emp && run).toBeTruthy();
  });

  it('CHECKs: basis points, exactly one of amount and percent, codes, payout shapes, net', async () => {
    const s = await payrollInstitute(app);
    await withTenant(app, s.tenantId, async (tx) => {
      const emp = await addEmployee(tx, s, s.teacher);
      const st = await tx.payrollStructure.create({
        data: {
          tenantId: s.tenantId,
          employeeId: emp,
          effectiveFrom: new Date(NOV),
          createdById: s.owner,
        },
      });
      await tx.payrollStructureLine.create({
        data: { tenantId: s.tenantId, structureId: st.id, componentId: s.basic, amountPaisa: 100 },
      });
    });
    const bad = async (fn: Parameters<typeof withTenant>[2]) =>
      expect(withTenant(app, s.tenantId, fn)).rejects.toThrow(/check|violat|PAYROLL/i);
    await bad((tx) =>
      tx.payrollComponent.create({
        data: {
          tenantId: s.tenantId,
          nameBn: 'x',
          kind: 'EARNING',
          calc: 'PERCENT_OF_BASIC',
          defaultBasisPoints: 10_001,
        },
      }),
    );
    await bad((tx) =>
      tx.payrollComponent.create({
        data: {
          tenantId: s.tenantId,
          nameBn: 'y',
          kind: 'DEDUCTION',
          calc: 'FIXED',
          systemKey: 'BASIC',
        },
      }),
    );
    await bad((tx) =>
      tx.payrollComponent.create({
        data: {
          tenantId: s.tenantId,
          nameBn: 'z',
          kind: 'EARNING',
          calc: 'FIXED',
          systemKey: 'SOMETHING',
        },
      }),
    );
    // Exactly one of amount and percent, in the structure's own transaction.
    await bad(async (tx) => {
      const emp = await tx.payrollEmployee.findFirstOrThrow();
      const st = await tx.payrollStructure.create({
        data: {
          tenantId: s.tenantId,
          employeeId: emp.id,
          effectiveFrom: new Date(DEC),
          createdById: s.owner,
        },
      });
      await tx.payrollStructureLine.create({
        data: {
          tenantId: s.tenantId,
          structureId: st.id,
          componentId: s.houseRent,
          amountPaisa: 1,
          basisPoints: 100,
        },
      });
    });
    // A structure starts on the 1st of a month.
    await bad(async (tx) => {
      const emp = await tx.payrollEmployee.findFirstOrThrow();
      await tx.payrollStructure.create({
        data: {
          tenantId: s.tenantId,
          employeeId: emp.id,
          effectiveFrom: new Date('2026-12-02'),
          createdById: s.owner,
        },
      });
    });
    await bad((tx) =>
      tx.payrollEmployee.create({
        data: {
          tenantId: s.tenantId,
          userId: s.admin,
          employeeCode: 'e-lower',
          designationBn: 'x',
          joinedOn: new Date(NOV),
          createdById: s.owner,
        },
      }),
    );
    await bad((tx) =>
      tx.payrollEmployee.create({
        data: {
          tenantId: s.tenantId,
          userId: s.admin,
          employeeCode: 'BANK-1',
          designationBn: 'x',
          joinedOn: new Date(NOV),
          createdById: s.owner,
          payoutMethod: 'BANK',
        },
      }),
    );
    await bad((tx) =>
      tx.payrollEmployee.create({
        data: {
          tenantId: s.tenantId,
          userId: s.admin,
          employeeCode: 'WALLET-1',
          designationBn: 'x',
          joinedOn: new Date(NOV),
          createdById: s.owner,
          payoutMethod: 'BKASH',
          walletNo: '01711000000',
        },
      }),
    );
    await bad(async (tx) => {
      const emp = await tx.payrollEmployee.findFirstOrThrow();
      const run = await addRun(tx, s);
      await tx.payrollPayslip.create({
        data: {
          tenantId: s.tenantId,
          runId: run,
          employeeId: emp.id,
          period: new Date(NOV),
          grossPaisa: 100,
          deductionsPaisa: 10,
          netPaisa: 100,
          daysInMonth: 30,
          daysPaid: 30,
          employeeCode: 'E',
          name: 'n',
          designationBn: 'd',
          payoutMethod: 'CASH',
        },
      });
    });
    // A manual line needs its reason.
    await bad(async (tx) => {
      const emp = await tx.payrollEmployee.findFirstOrThrow();
      const run = await addRun(tx, s, DEC);
      const slip = await addPayslip(tx, s, run, emp.id, 100, DEC);
      await tx.payrollPayslipLine.create({
        data: {
          tenantId: s.tenantId,
          payslipId: slip,
          lineNo: 2,
          kind: 'DEDUCTION',
          source: 'MANUAL',
          labelBn: 'জরিমানা',
          amountPaisa: 10,
          wantedPaisa: 10,
          createdById: s.admin,
        },
      });
    });
  });

  it('nobody changes their own pay (PY-5): an admin is refused, an owner passes', async () => {
    const s = await payrollInstitute(app);
    const OWN = /OWN_PAY/;
    // An admin puts themselves on payroll: refused; another admin's hand is fine.
    await expect(
      asUser(app, s.tenantId, s.admin, (tx) => addEmployee(tx, s, s.admin, s.admin)),
    ).rejects.toThrow(OWN);
    const adminEmp = await asUser(app, s.tenantId, s.owner, (tx) => addEmployee(tx, s, s.admin));
    await expect(
      asUser(app, s.tenantId, s.admin, (tx) =>
        tx.payrollEmployee.update({ where: { id: adminEmp }, data: { bankName: 'x' } }),
      ),
    ).rejects.toThrow(OWN);
    await expect(
      asUser(app, s.tenantId, s.admin, (tx) =>
        addStructure(tx, s, adminEmp, 5_000_000, NOV, s.admin),
      ),
    ).rejects.toThrow(OWN);
    // The accountant's manual line on their own payslip: refused; on a colleague's: fine.
    const accEmp = await asUser(app, s.tenantId, s.owner, (tx) => addEmployee(tx, s, s.accountant));
    const teacherEmp = await asUser(app, s.tenantId, s.owner, (tx) =>
      addEmployee(tx, s, s.teacher),
    );
    const { run, accSlip, teacherSlip } = await withTenant(app, s.tenantId, async (tx) => {
      const run = await addRun(tx, s);
      return {
        run,
        accSlip: await addPayslip(tx, s, run, accEmp, 100),
        teacherSlip: await addPayslip(tx, s, run, teacherEmp, 100),
      };
    });
    const manual =
      (payslipId: string, by: string) => (tx: Parameters<Parameters<typeof withTenant>[2]>[0]) =>
        tx.payrollPayslipLine.create({
          data: {
            tenantId: s.tenantId,
            payslipId,
            lineNo: 2,
            kind: 'EARNING',
            source: 'MANUAL',
            labelBn: 'ভাতা',
            amountPaisa: 10,
            wantedPaisa: 10,
            reason: 'ঈদ',
            createdById: by,
          },
        });
    await expect(
      asUser(app, s.tenantId, s.accountant, manual(accSlip, s.accountant)),
    ).rejects.toThrow(OWN);
    await asUser(app, s.tenantId, s.accountant, manual(teacherSlip, s.accountant));
    // An owner may (the PY-5 exception, flagged by the API).
    const ownerEmp = await asUser(app, s.tenantId, s.owner, (tx) =>
      addEmployee(tx, s, s.owner, s.owner),
    );
    await asUser(app, s.tenantId, s.owner, (tx) =>
      addStructure(tx, s, ownerEmp, 100, NOV, s.owner),
    );
    // An admin never approves a run that holds their own payslip (PY-4).
    await withTenant(app, s.tenantId, (tx) => addPayslip(tx, s, run, adminEmp, 100));
    await expect(
      asUser(app, s.tenantId, s.admin, (tx) => approve(tx, run, s.admin)),
    ).rejects.toThrow(OWN);
    await asUser(app, s.tenantId, s.owner, (tx) => approve(tx, run, s.owner));
  });

  it('structure lines only in the structure’s own transaction: a version never changes', async () => {
    const s = await payrollInstitute(app);
    const st = await withTenant(app, s.tenantId, async (tx) => {
      const emp = await addEmployee(tx, s, s.teacher);
      return addStructure(tx, s, emp, 100);
    });
    await expect(
      withTenant(app, s.tenantId, (tx) =>
        tx.payrollStructureLine.create({
          data: {
            tenantId: s.tenantId,
            structureId: st,
            componentId: s.houseRent,
            basisPoints: 100,
          },
        }),
      ),
    ).rejects.toThrow(/PAYROLL_STRUCTURE_FROZEN/);
    // A percent of basic is never the basic itself.
    await expect(
      withTenant(app, s.tenantId, async (tx) => {
        const emp = await tx.payrollEmployee.findFirstOrThrow();
        const v = await tx.payrollStructure.create({
          data: {
            tenantId: s.tenantId,
            employeeId: emp.id,
            effectiveFrom: new Date(DEC),
            createdById: s.owner,
          },
        });
        await tx.payrollStructureLine.create({
          data: { tenantId: s.tenantId, structureId: v.id, componentId: s.basic, basisPoints: 100 },
        });
      }),
    ).rejects.toThrow(/PAYROLL_BASIC_AMOUNT/);
  });

  it('one live MONTHLY run per month, also two at once; a cancelled one frees the month', async () => {
    const s = await payrollInstitute(app);
    const results = await Promise.allSettled([
      withTenant(app, s.tenantId, (tx) => addRun(tx, s)),
      withTenant(app, s.tenantId, (tx) => addRun(tx, s)),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const run = (results.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<string>)
      .value;
    await withTenant(app, s.tenantId, (tx) =>
      tx.payrollRun.update({
        where: { id: run },
        data: {
          status: 'CANCELLED',
          cancelledById: s.owner,
          cancelledAt: new Date(),
          cancelReason: 'ভুল',
        },
      }),
    );
    await withTenant(app, s.tenantId, (tx) => addRun(tx, s));
    // A supplementary run for the same month is fine.
    await withTenant(app, s.tenantId, (tx) => addRun(tx, s, NOV, 'SUPPLEMENTARY'));
    // A cancelled run is final.
    await expect(
      withTenant(app, s.tenantId, (tx) =>
        tx.payrollRun.update({ where: { id: run }, data: { title: 'x' } }),
      ),
    ).rejects.toThrow(/PAYROLL_RUN_FINAL/);
  });

  it('an issued payslip and its lines are frozen; void once; a draft’s lines may be replaced', async () => {
    const { s, run, slip } = await approvedRun();
    const FROZEN = /PAYROLL_PAYSLIP_FROZEN|PAYROLL_RUN_FINAL/;
    const tx = (fn: Parameters<typeof withTenant>[2]) => withTenant(app, s.tenantId, fn);
    await expect(
      tx((t) =>
        t.payrollPayslip.update({ where: { id: slip }, data: { netPaisa: 1, grossPaisa: 1 } }),
      ),
    ).rejects.toThrow(FROZEN);
    await expect(
      tx((t) => t.payrollPayslipLine.deleteMany({ where: { payslipId: slip } })),
    ).rejects.toThrow(FROZEN);
    await expect(
      tx((t) =>
        t.payrollPayslipLine.create({
          data: {
            tenantId: s.tenantId,
            payslipId: slip,
            lineNo: 9,
            kind: 'EARNING',
            source: 'STRUCTURE',
            labelBn: 'x',
            amountPaisa: 0,
            wantedPaisa: 0,
          },
        }),
      ),
    ).rejects.toThrow(FROZEN);
    await expect(tx((t) => t.payrollPayslip.delete({ where: { id: slip } }))).rejects.toThrow(
      FROZEN,
    );
    await expect(
      tx((t) => t.payrollRun.update({ where: { id: run }, data: { title: 'x' } })),
    ).rejects.toThrow(FROZEN);
    // A void without its reason, then a void, then a second one.
    await expect(
      tx((t) =>
        t.payrollPayslip.update({
          where: { id: slip },
          data: { status: 'VOID', voidedAt: new Date(), voidedById: s.owner },
        }),
      ),
    ).rejects.toThrow();
    await tx((t) =>
      t.payrollPayslip.update({
        where: { id: slip },
        data: {
          status: 'VOID',
          voidedAt: new Date(),
          voidedById: s.owner,
          voidReason: 'ভুল হিসাব',
        },
      }),
    );
    await expect(
      tx((t) => t.payrollPayslip.update({ where: { id: slip }, data: { voidReason: 'আবার' } })),
    ).rejects.toThrow(FROZEN);
    // A draft's lines and payslips are deleted and written again freely.
    await tx(async (t) => {
      const emp = await t.payrollEmployee.findFirstOrThrow();
      const draft = await addRun(t, s, DEC);
      const p = await addPayslip(t, s, draft, emp.id, 500, DEC);
      await t.payrollPayslipLine.deleteMany({ where: { payslipId: p } });
      await t.payrollPayslip.delete({ where: { id: p } });
    });
  });

  it('a run is approved only with every payslip numbered (at commit)', async () => {
    const s = await payrollInstitute(app);
    await expect(
      withTenant(app, s.tenantId, async (tx) => {
        const emp = await addEmployee(tx, s, s.teacher);
        const run = await addRun(tx, s);
        await addPayslip(tx, s, run, emp, 100);
        await tx.payrollRun.update({
          where: { id: run },
          data: { status: 'APPROVED', approvedById: s.owner, approvedAt: new Date() },
        });
      }),
    ).rejects.toThrow(/PAYROLL_RUN_NOT_ISSUED/);
    // A number not from the counter in this transaction is refused.
    await expect(
      withTenant(app, s.tenantId, async (tx) => {
        const emp = await tx.payrollEmployee.findFirst();
        const e = emp?.id ?? (await addEmployee(tx, s, s.teacher));
        const run = await addRun(tx, s);
        const slip = await addPayslip(tx, s, run, e, 100);
        await tx.payrollPayslip.update({
          where: { id: slip },
          data: { status: 'ISSUED', year: 2026, number: 7, issuedAt: new Date() },
        });
      }),
    ).rejects.toThrow(/PAYROLL_NUMBER_NOT_FROM_COUNTER/);
  });

  it('payslip numbers are gap-free: two approvals at once, a rollback gives its numbers back', async () => {
    const s = await payrollInstitute(app);
    const runs = await withTenant(app, s.tenantId, async (tx) => {
      const emps = [
        await addEmployee(tx, s, s.teacher),
        await addEmployee(tx, s, s.accountant),
        await addEmployee(tx, s, s.admin),
      ];
      const out: string[] = [];
      for (const period of ['2026-09-01', '2026-10-01', NOV]) {
        const run = await addRun(tx, s, period);
        for (const e of emps) await addPayslip(tx, s, run, e, 100, period);
        out.push(run);
      }
      return out;
    });
    // A rolled-back approval.
    await expect(
      withTenant(app, s.tenantId, async (tx) => {
        await approve(tx, runs[0]!, s.owner);
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    await Promise.all(
      runs.map((r) => withTenant(app, s.tenantId, (tx) => approve(tx, r, s.owner))),
    );
    const numbers = await withTenant(app, s.tenantId, (tx) =>
      tx.payrollPayslip.findMany({ where: { status: 'ISSUED' }, select: { number: true } }),
    );
    expect(numbers.map((n) => n.number).sort((x, y) => x! - y!)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9,
    ]);
    // A counter moved with no payslip to hold the number: refused at commit.
    await expect(
      withTenant(app, s.tenantId, (tx) => nextNumber(tx, 'PAYSLIP', 2026)),
    ).rejects.toThrow(/PAYROLL_COUNTER_GAP/);
  });
});
