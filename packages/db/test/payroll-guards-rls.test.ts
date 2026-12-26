import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import { appClient, asKiosk } from './helpers.js';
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

const DENIED = /permission denied/i;
const OWN = /OWN_PAY/;
const JAN = '2027-01-01';
const OCT = '2026-10-01';

/**
 * Payroll 4a, review round 1 of #81 (docs/payroll.md → The database's rules): a month's pay and a
 * month's arrears issued once (a commit-time check with the person's row locked; a void frees
 * them), only the owner lets admins approve, who approves, an issued payslip only in an approved
 * run, own pay on leaving out, a line's amount moved in place by the cap, a leaver's draft payslip.
 */
describe('payroll: pay once, who approves, and the guards of review round 1', () => {
  let app: PrismaClient;

  beforeAll(() => {
    app = appClient();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  const as =
    (s: PayrollInstitute) =>
    <T>(fn: (tx: TenantTx) => Promise<T>) =>
      withTenant(app, s.tenantId, fn);

  /** A draft payslip paid from a structure version (its `structure_id`). */
  async function structurePayslip(
    tx: TenantTx,
    s: PayrollInstitute,
    run: string,
    emp: string,
    st: string,
    period = NOV,
  ) {
    const p = await addPayslip(tx, s, run, emp, 1_000_000, period);
    await tx.payrollPayslip.update({ where: { id: p }, data: { structureId: st } });
    return p;
  }

  /** An arrears line for `month` on a draft payslip (its totals moved with it). */
  async function arrearsLine(tx: TenantTx, s: PayrollInstitute, payslip: string, month: string) {
    const p = await tx.payrollPayslip.findUniqueOrThrow({ where: { id: payslip } });
    await tx.payrollPayslipLine.create({
      data: {
        tenantId: s.tenantId,
        payslipId: payslip,
        lineNo: 2,
        kind: 'EARNING',
        source: 'ARREARS',
        labelBn: 'বকেয়া',
        amountPaisa: 50_000,
        wantedPaisa: 50_000,
        arrearsPeriod: new Date(month),
      },
    });
    await tx.payrollPayslip.update({
      where: { id: payslip },
      data: { grossPaisa: p.grossPaisa + 50_000, netPaisa: p.netPaisa + 50_000 },
    });
  }

  const voidSlip = (tx: TenantTx, s: PayrollInstitute, id: string) =>
    tx.payrollPayslip.update({
      where: { id },
      data: { status: 'VOID', voidedAt: new Date(), voidedById: s.owner, voidReason: 'ভুল' },
    });

  it('a month’s pay from a structure is issued once a person: a second run is refused at commit, a void frees the month', async () => {
    const s = await payrollInstitute(app);
    const { monthly, supplementary, first, handOnly } = await as(s)(async (tx) => {
      const emp = await addEmployee(tx, s, s.teacher);
      const st = await addStructure(tx, s, emp, 1_000_000);
      const monthly = await addRun(tx, s);
      const supplementary = await addRun(tx, s, NOV, 'SUPPLEMENTARY');
      const handOnly = await addRun(tx, s, NOV, 'SUPPLEMENTARY');
      return {
        monthly,
        supplementary,
        handOnly,
        first: await structurePayslip(tx, s, monthly, emp, st),
        second: await structurePayslip(tx, s, supplementary, emp, st),
        // A payslip of lines by hand only (no structure) for the same month.
        hand: await addPayslip(tx, s, handOnly, emp, 20_000),
      };
    });
    await as(s)((tx) => approve(tx, monthly, s.owner));
    await expect(as(s)((tx) => approve(tx, supplementary, s.owner))).rejects.toThrow(
      /PAYROLL_PAID_TWICE/,
    );
    // Lines by hand for the same month are not the month's pay again.
    await as(s)((tx) => approve(tx, handOnly, s.owner));
    // Voided, the month is free again.
    await as(s)((tx) => voidSlip(tx, s, first));
    await as(s)((tx) => approve(tx, supplementary, s.owner));
  });

  it('two approvals at once paying the same month: the second to commit is refused', async () => {
    const s = await payrollInstitute(app);
    const runs = await as(s)(async (tx) => {
      const emp = await addEmployee(tx, s, s.teacher);
      const st = await addStructure(tx, s, emp, 1_000_000);
      const a = await addRun(tx, s);
      const b = await addRun(tx, s, NOV, 'SUPPLEMENTARY');
      await structurePayslip(tx, s, a, emp, st);
      await structurePayslip(tx, s, b, emp, st);
      return [a, b] as const;
    });
    // Different years: the two approvals never wait for one counter, only for the person's row.
    let arrived = 0;
    let release!: () => void;
    const both = new Promise<void>((resolve) => (release = resolve));
    const go = (run: string, year: number) =>
      as(s)(async (tx) => {
        await approve(tx, run, s.owner, year);
        arrived += 1;
        if (arrived === 2) release();
        await both;
      });
    const results = await Promise.allSettled([go(runs[0], 2026), go(runs[1], 2027)]);
    const refused = results.filter((r) => r.status === 'rejected');
    expect(refused).toHaveLength(1);
    expect(String((refused[0] as PromiseRejectedResult).reason)).toMatch(/PAYROLL_PAID_TWICE/);
  });

  it('a month’s arrears are issued once a person (direct SQL too); a void frees them', async () => {
    const s = await payrollInstitute(app);
    const { dec, jan, decSlip } = await as(s)(async (tx) => {
      const emp = await addEmployee(tx, s, s.teacher);
      const dec = await addRun(tx, s, DEC);
      const jan = await addRun(tx, s, JAN);
      const decSlip = await addPayslip(tx, s, dec, emp, 1_000_000, DEC);
      const janSlip = await addPayslip(tx, s, jan, emp, 1_000_000, JAN);
      await arrearsLine(tx, s, decSlip, OCT);
      await arrearsLine(tx, s, janSlip, OCT);
      return { dec, jan, decSlip, janSlip };
    });
    await as(s)((tx) => approve(tx, dec, s.owner));
    // The run approved by hand in SQL, as the API would: refused at commit.
    const issueBySql = (tx: TenantTx) =>
      (async () => {
        const n = await nextNumber(tx, 'PAYSLIP', 2027);
        await tx.$executeRaw`
          UPDATE payroll_payslips SET status = 'ISSUED', year = 2027, number = ${n}, issued_at = now()
          WHERE run_id = ${jan}::uuid AND status = 'DRAFT'`;
        await tx.$executeRaw`
          UPDATE payroll_runs SET status = 'APPROVED', approved_by_id = ${s.owner}::uuid,
            approved_at = now() WHERE id = ${jan}::uuid`;
      })();
    await expect(as(s)(issueBySql)).rejects.toThrow(/PAYROLL_ARREARS_TWICE/);
    await as(s)((tx) => voidSlip(tx, s, decSlip));
    await as(s)(issueBySql);
  });

  it('only the owner lets admins approve: an admin turning it on or off is refused, other settings are theirs', async () => {
    const s = await payrollInstitute(app);
    const OWNER_ONLY = /PAYROLL_OWNER_ONLY/;
    await expect(
      asUser(app, s.tenantId, s.admin, (tx) =>
        tx.payrollSettings.create({ data: { tenantId: s.tenantId, adminsApprove: true } }),
      ),
    ).rejects.toThrow(OWNER_ONLY);
    // Settings without the switch: an admin may.
    await asUser(app, s.tenantId, s.admin, (tx) =>
      tx.payrollSettings.create({ data: { tenantId: s.tenantId, rounding: 'PAISA' } }),
    );
    await expect(
      asUser(app, s.tenantId, s.admin, (tx) =>
        tx.payrollSettings.update({
          where: { tenantId: s.tenantId },
          data: { adminsApprove: true },
        }),
      ),
    ).rejects.toThrow(OWNER_ONLY);
    await asUser(app, s.tenantId, s.owner, (tx) =>
      tx.payrollSettings.update({ where: { tenantId: s.tenantId }, data: { adminsApprove: true } }),
    );
    await expect(
      asUser(app, s.tenantId, s.admin, (tx) =>
        tx.payrollSettings.update({
          where: { tenantId: s.tenantId },
          data: { adminsApprove: false },
        }),
      ),
    ).rejects.toThrow(OWNER_ONLY);
    await asUser(app, s.tenantId, s.admin, (tx) =>
      tx.payrollSettings.update({ where: { tenantId: s.tenantId }, data: { rounding: 'TAKA' } }),
    );
    const row = await as(s)((tx) => tx.payrollSettings.findFirstOrThrow());
    expect(row).toMatchObject({ adminsApprove: true, rounding: 'TAKA' });
  });

  it('who approves: the owner, or an admin only when the owner lets admins approve', async () => {
    const s = await payrollInstitute(app);
    const run = await as(s)(async (tx) => {
      const emp = await addEmployee(tx, s, s.teacher);
      const run = await addRun(tx, s);
      await addPayslip(tx, s, run, emp, 1_000_000);
      return run;
    });
    const APPROVER = /PAYROLL_APPROVER/;
    await expect(
      asUser(app, s.tenantId, s.accountant, (tx) => approve(tx, run, s.accountant)),
    ).rejects.toThrow(APPROVER);
    await expect(
      asUser(app, s.tenantId, s.admin, (tx) => approve(tx, run, s.admin)),
    ).rejects.toThrow(APPROVER);
    // Without a person (a job), the approver named must still be one who may.
    await expect(as(s)((tx) => approve(tx, run, s.admin))).rejects.toThrow(APPROVER);
    await asUser(app, s.tenantId, s.owner, (tx) =>
      tx.payrollSettings.create({ data: { tenantId: s.tenantId, adminsApprove: true } }),
    );
    await asUser(app, s.tenantId, s.admin, (tx) => approve(tx, run, s.admin));
  });

  it('a kiosk login’s context (no person, not a job) approves no run, turns on no switch, changes no pay; a job is not checked (9c, review of #185)', async () => {
    const s = await payrollInstitute(app);
    const { run, slip } = await as(s)(async (tx) => {
      const emp = await addEmployee(tx, s, s.teacher);
      const run = await addRun(tx, s);
      return { run, slip: await addPayslip(tx, s, run, emp, 1_000_000) };
    });
    const kiosk = <T>(fn: (tx: TenantTx) => Promise<T>) => asKiosk(app, s.tenantId, fn);
    const switchOn = (tx: TenantTx) =>
      tx.payrollSettings.create({ data: { tenantId: s.tenantId, adminsApprove: true } });
    const leaveOut = (tx: TenantTx) =>
      tx.payrollPayslip.update({
        where: { id: slip },
        data: { status: 'EXCLUDED', excludeReason: 'ছুটিতে' },
      });
    const backIn = (tx: TenantTx) =>
      tx.payrollPayslip.update({
        where: { id: slip },
        data: { status: 'DRAFT', excludeReason: null },
      });
    // The run's own row, approved in the owner's name (its payslips' numbers aside).
    const approveRun = (tx: TenantTx) =>
      tx.payrollRun.update({
        where: { id: run },
        data: { status: 'APPROVED', approvedById: s.owner, approvedAt: new Date() },
      });
    await expect(kiosk(approveRun)).rejects.toThrow(/PAYROLL_APPROVER/);
    await expect(kiosk(switchOn)).rejects.toThrow(/PAYROLL_OWNER_ONLY/);
    await expect(kiosk(leaveOut)).rejects.toThrow(OWN);
    // The same in a job's context: not checked, as before.
    await as(s)(switchOn);
    await as(s)(leaveOut);
    await as(s)(backIn);
    await as(s)((tx) => approve(tx, run, s.owner));
  });

  it('an issued payslip only in an approved run: left in a draft run or the run cancelled, refused at commit', async () => {
    const s = await payrollInstitute(app);
    const { run, slip } = await as(s)(async (tx) => {
      const emp = await addEmployee(tx, s, s.teacher);
      const run = await addRun(tx, s);
      return { run, slip: await addPayslip(tx, s, run, emp, 1_000_000) };
    });
    const issue = async (tx: TenantTx) => {
      const n = await nextNumber(tx, 'PAYSLIP', 2026);
      await tx.payrollPayslip.update({
        where: { id: slip },
        data: { status: 'ISSUED', year: 2026, number: n, issuedAt: new Date() },
      });
    };
    await expect(as(s)(issue)).rejects.toThrow(/PAYROLL_PAYSLIP_UNAPPROVED/);
    await expect(
      as(s)(async (tx) => {
        await issue(tx);
        await tx.payrollRun.update({
          where: { id: run },
          data: {
            status: 'CANCELLED',
            cancelledAt: new Date(),
            cancelledById: s.owner,
            cancelReason: 'ভুল মাস',
          },
        });
      }),
    ).rejects.toThrow(/PAYROLL_PAYSLIP_UNAPPROVED/);
    await as(s)((tx) => approve(tx, run, s.owner));
  });

  it('own pay: nobody brings their own payslip back from a left-out, nor leaves it out; the system’s reasons pass', async () => {
    const s = await payrollInstitute(app);
    const { accSlip, teacherSlip } = await asUser(app, s.tenantId, s.owner, async (tx) => {
      const acc = await addEmployee(tx, s, s.accountant);
      const teacher = await addEmployee(tx, s, s.teacher);
      const run = await addRun(tx, s);
      return {
        accSlip: await addPayslip(tx, s, run, acc, 100),
        teacherSlip: await addPayslip(tx, s, run, teacher, 100),
      };
    });
    const set = (by: string, id: string, excludeReason: string | null) =>
      asUser(app, s.tenantId, by, (tx) =>
        tx.payrollPayslip.update({
          where: { id },
          data: { status: excludeReason ? 'EXCLUDED' : 'DRAFT', excludeReason },
        }),
      );
    await expect(set(s.accountant, accSlip, 'ছুটিতে')).rejects.toThrow(OWN);
    await set(s.owner, accSlip, 'ছুটিতে');
    await expect(set(s.accountant, accSlip, null)).rejects.toThrow(OWN);
    await expect(set(s.accountant, accSlip, 'NO_STRUCTURE')).rejects.toThrow(OWN);
    await set(s.accountant, teacherSlip, 'ছুটিতে');
    await set(s.accountant, teacherSlip, null);
    // The engine's own reasons (computing the draft again) pass, also on one's own payslip.
    await set(s.owner, accSlip, null);
    await set(s.accountant, accSlip, 'NO_STRUCTURE');
    await set(s.accountant, accSlip, 'PAID_ALREADY');
    await set(s.accountant, accSlip, null);
  });

  it('a line’s amount moves in place (the cap), nothing else; cut below what was wanted only when nothing is left', async () => {
    const s = await payrollInstitute(app);
    const { slip, line, approvedLine } = await asUser(app, s.tenantId, s.owner, async (tx) => {
      const acc = await addEmployee(tx, s, s.accountant);
      const teacher = await addEmployee(tx, s, s.teacher);
      const run = await addRun(tx, s);
      const slip = await addPayslip(tx, s, run, acc, 1_000);
      const line = await tx.payrollPayslipLine.create({
        data: {
          tenantId: s.tenantId,
          payslipId: slip,
          lineNo: 2,
          kind: 'DEDUCTION',
          source: 'MANUAL',
          labelBn: 'জরিমানা',
          amountPaisa: 500,
          wantedPaisa: 500,
          reason: 'দেরি',
          createdById: s.owner,
        },
      });
      await tx.payrollPayslip.update({
        where: { id: slip },
        data: { deductionsPaisa: 500, netPaisa: 500 },
      });
      const done = await addRun(tx, s, DEC);
      const doneSlip = await addPayslip(tx, s, done, teacher, 1_000, DEC);
      await approve(tx, done, s.owner);
      const approvedLine = await tx.payrollPayslipLine.findFirstOrThrow({
        where: { payslipId: doneSlip },
      });
      return { slip, line: line.id, approvedLine: approvedLine.id };
    });
    const asAcc = <T>(fn: (tx: TenantTx) => Promise<T>) =>
      asUser(app, s.tenantId, s.accountant, fn);
    // Nothing but the amount.
    await expect(
      asAcc(
        (tx) =>
          tx.$executeRaw`UPDATE payroll_payslip_lines SET label_bn = 'x' WHERE id = ${line}::uuid`,
      ),
    ).rejects.toThrow(DENIED);
    // Cut below what was wanted while the payslip still pays something: refused at commit.
    await expect(
      asAcc((tx) =>
        tx.payrollPayslipLine.update({ where: { id: line }, data: { amountPaisa: 300 } }),
      ),
    ).rejects.toThrow(/PAYROLL_LINE_CUT/);
    // The gross fell to 300: the deduction cut to fit and net 0, as the engine writes it; on the
    // accountant's own payslip too (computing the draft again).
    await asAcc(async (tx) => {
      await tx.payrollPayslip.update({
        where: { id: slip },
        data: { grossPaisa: 300, deductionsPaisa: 300, netPaisa: 0, shortfallPaisa: 200 },
      });
      await tx.payrollPayslipLine.update({ where: { id: line }, data: { amountPaisa: 300 } });
    });
    // An issued payslip's line never moves.
    await expect(
      asAcc((tx) =>
        tx.payrollPayslipLine.update({ where: { id: approvedLine }, data: { amountPaisa: 1 } }),
      ),
    ).rejects.toThrow(/PAYROLL_PAYSLIP_FROZEN/);
  });

  it('a leaver’s draft payslip goes with its lines, also when the leaver computes the draft', async () => {
    const s = await payrollInstitute(app);
    const { emp, slip } = await asUser(app, s.tenantId, s.owner, async (tx) => {
      const emp = await addEmployee(tx, s, s.accountant);
      const run = await addRun(tx, s);
      const slip = await addPayslip(tx, s, run, emp, 1_000);
      await tx.payrollPayslipLine.create({
        data: {
          tenantId: s.tenantId,
          payslipId: slip,
          lineNo: 2,
          kind: 'DEDUCTION',
          source: 'MANUAL',
          labelBn: 'জরিমানা',
          amountPaisa: 100,
          wantedPaisa: 100,
          reason: 'দেরি',
          createdById: s.owner,
        },
      });
      return { emp, slip };
    });
    const drop = () =>
      asUser(app, s.tenantId, s.accountant, async (tx) => {
        await tx.payrollPayslipLine.deleteMany({ where: { payslipId: slip } });
        await tx.payrollPayslip.delete({ where: { id: slip } });
      });
    // Still employed in November: their own deduction is not theirs to remove.
    await expect(drop()).rejects.toThrow(OWN);
    await asUser(app, s.tenantId, s.owner, (tx) =>
      tx.payrollEmployee.update({
        where: { id: emp },
        data: { leftOn: new Date('2026-10-15'), status: 'LEFT' },
      }),
    );
    await drop();
  });

  it('a month whose arrears were issued later is paid from a structure again only once that payslip is voided (review round 2 of #81)', async () => {
    const s = await payrollInstitute(app);
    const { oct, nov, octSlip, novSlip, again } = await as(s)(async (tx) => {
      const emp = await addEmployee(tx, s, s.teacher);
      const st = await addStructure(tx, s, emp, 1_000_000, OCT);
      const oct = await addRun(tx, s, OCT);
      const nov = await addRun(tx, s, NOV);
      const octSlip = await structurePayslip(tx, s, oct, emp, st, OCT);
      const novSlip = await structurePayslip(tx, s, nov, emp, st, NOV);
      await arrearsLine(tx, s, novSlip, OCT);
      const again = await addRun(tx, s, OCT, 'SUPPLEMENTARY');
      await structurePayslip(tx, s, again, emp, st, OCT);
      return { oct, nov, octSlip, novSlip, again };
    });
    await as(s)((tx) => approve(tx, oct, s.owner));
    await as(s)((tx) => approve(tx, nov, s.owner));
    // October voided while its arrears stand on November's payslip: paying October again from
    // the structure would pay the arrears twice.
    await as(s)((tx) => voidSlip(tx, s, octSlip));
    await expect(as(s)((tx) => approve(tx, again, s.owner))).rejects.toThrow(
      /PAYROLL_ARREARS_PAID/,
    );
    await as(s)((tx) => voidSlip(tx, s, novSlip));
    await as(s)((tx) => approve(tx, again, s.owner));
  });
});
