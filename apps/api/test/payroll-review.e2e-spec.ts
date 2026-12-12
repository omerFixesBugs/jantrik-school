import type {
  PayrollComponentView,
  PayrollEmployeeView,
  PayrollRunView,
  PayrollSetupView,
  PayrollSheetView,
} from '@jantrik/shared';
import { createHarness, type Harness } from './support/harness.js';
import { payrollApi, payrollSchool, type PayrollSchool } from './support/payroll.js';

type Api = ReturnType<typeof payrollApi>;

/**
 * Payroll 4a, review round 1 of #81 (docs/payroll.md): a month's pay and a month's arrears are
 * paid once whatever the run; approval computes the draft again and refuses one that moved
 * (stale inputs: a structure corrected, a new employee, a leaving day, a payout account); only
 * the owner lets admins approve; own pay on every path; a preparer's own payslip computed again;
 * amounts too large; the payout-account flag before the first approved month; the sheet's
 * designation in English. The database's side is in packages/db (payroll-guards-rls.test.ts).
 */
describe('payroll: review round 1', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await createHarness();
  });

  afterAll(async () => {
    await h.close();
  });

  interface School {
    s: PayrollSchool;
    owner: Api;
    admin: Api;
    accountant: Api;
    c: Record<string, string>;
    emp: Record<'teacher' | 'accountant' | 'staff', string>;
  }

  /**
   * An institute with the usual components and three people on payroll from 2020, each with a
   * structure from January 2026: the teacher T-001 (৳10 000 basic, house rent 50 %, medical
   * ৳500: ৳15 500), the accountant A-001 (৳12 000) and the guard G-001 (৳8 000).
   */
  async function school(): Promise<School> {
    const s = await payrollSchool(h);
    const owner = payrollApi(h, s.tokens.owner);
    const admin = payrollApi(h, s.tokens.admin);
    const accountant = payrollApi(h, s.tokens.accountant);
    await owner.post('/payroll/components/defaults').expect(201);
    const setup = (await owner.get('/payroll/setup').expect(200)).body as PayrollSetupView;
    const c: Record<string, string> = {};
    for (const x of setup.components as PayrollComponentView[])
      c[x.systemKey ?? x.nameEn ?? x.nameBn] = x.id;
    const add = async (
      userId: string,
      code: string,
      designationBn: string,
      designationEn?: string,
    ) =>
      (
        (
          await owner
            .post('/payroll/employees', {
              userId,
              employeeCode: code,
              designationBn,
              designationEn,
              joinedOn: '2020-01-01',
            })
            .expect(201)
        ).body as PayrollEmployeeView
      ).id;
    const emp = {
      teacher: await add(s.userIds.teacher, 'T-001', 'শিক্ষক'),
      accountant: await add(s.userIds.accountant, 'A-001', 'হিসাবরক্ষক'),
      staff: await add(s.userIds.staff, 'G-001', 'প্রহরী', 'Guard'),
    };
    await owner
      .post(`/payroll/employees/${emp.teacher}/structures`, {
        month: '2026-01',
        lines: [
          { componentId: c.BASIC, amountPaisa: 1_000_000 },
          { componentId: c['House rent'], basisPoints: 5000 },
          { componentId: c['Medical allowance'], amountPaisa: 50_000 },
        ],
      })
      .expect(201);
    await owner
      .post(`/payroll/employees/${emp.accountant}/structures`, {
        month: '2026-01',
        lines: [{ componentId: c.BASIC, amountPaisa: 1_200_000 }],
      })
      .expect(201);
    await owner
      .post(`/payroll/employees/${emp.staff}/structures`, {
        month: '2026-01',
        lines: [{ componentId: c.BASIC, amountPaisa: 800_000 }],
      })
      .expect(201);
    return { s, owner, admin, accountant, c, emp };
  }

  const slipOf = (run: PayrollRunView, employeeId: string) =>
    run.payslipList.find((p) => p.employeeId === employeeId);
  const flagsOf = (run: PayrollRunView, employeeId: string) =>
    run.flags.filter((f) => f.employeeId === employeeId).map((f) => f.kind);
  /** Approve with the token the screen shows now, expecting `status`; the error's code or the run. */
  const approveNow = async (api: Api, id: string, status: number) => {
    const shown = await api.run(id);
    const res = await api
      .post(`/payroll/runs/${id}/approve`, { previewToken: shown.previewToken })
      .expect(status);
    return res.body as PayrollRunView & { code?: string };
  };

  describe('one institute, month by month', () => {
    let x: School;

    beforeAll(async () => {
      x = await school();
    });

    it('only the owner lets admins approve: an admin turning it on or off is 403 and nothing changes', async () => {
      const settings = async () =>
        ((await x.owner.get('/payroll/setup').expect(200)).body as PayrollSetupView).settings;
      const canSet = async (api: Api) =>
        ((await api.get('/payroll/setup').expect(200)).body as PayrollSetupView).canSetApprovers;
      expect([await canSet(x.owner), await canSet(x.admin)]).toEqual([true, false]);
      const on = await x.admin
        .put('/payroll/settings', { adminsApprove: true, rounding: 'TAKA' })
        .expect(403);
      expect(on.body.code).toBe('OWNER_ONLY');
      expect((await settings()).adminsApprove).toBe(false);
      // The rest of the settings stay an admin's, the switch untouched.
      await x.admin
        .put('/payroll/settings', { adminsApprove: false, rounding: 'TAKA', payslipNote: 'নোট' })
        .expect(200);
      expect(await settings()).toMatchObject({ adminsApprove: false, payslipNote: 'নোট' });
      await x.owner.put('/payroll/settings', { adminsApprove: true, rounding: 'TAKA' }).expect(200);
      const off = await x.admin
        .put('/payroll/settings', { adminsApprove: false, rounding: 'TAKA' })
        .expect(403);
      expect(off.body.code).toBe('OWNER_ONLY');
      expect((await settings()).adminsApprove).toBe(true);
      await x.owner
        .put('/payroll/settings', { adminsApprove: false, rounding: 'TAKA' })
        .expect(200);
    });

    it('a month is paid once whatever the run: a monthly draft and a supplementary run for the same month', async () => {
      const monthly = (
        await x.accountant.post('/payroll/runs', { kind: 'MONTHLY', month: '2026-06' }).expect(201)
      ).body as PayrollRunView;
      expect(slipOf(monthly, x.emp.teacher)?.grossPaisa).toBe(1_550_000);
      const sup = (
        await x.owner
          .post('/payroll/runs', {
            kind: 'SUPPLEMENTARY',
            month: '2026-06',
            employeeIds: [x.emp.teacher],
          })
          .expect(201)
      ).body as PayrollRunView;
      expect(slipOf(sup, x.emp.teacher)?.grossPaisa).toBe(1_550_000);
      expect((await approveNow(x.owner, sup.id, 200)).status).toBe('APPROVED');
      // The monthly draft still shows the teacher's pay: approval computes it again and refuses.
      expect((await approveNow(x.owner, monthly.id, 409)).code).toBe('RUN_CHANGED');
      const again = (await x.accountant.post(`/payroll/runs/${monthly.id}/recompute`).expect(200))
        .body as PayrollRunView;
      expect(slipOf(again, x.emp.teacher)).toMatchObject({
        status: 'EXCLUDED',
        excludeReason: 'PAID_ALREADY',
        grossPaisa: 0,
        lines: [],
      });
      const done = await approveNow(x.owner, monthly.id, 200);
      expect(slipOf(done, x.emp.teacher)).toMatchObject({ status: 'EXCLUDED', number: null });
      expect(slipOf(done, x.emp.accountant)?.status).toBe('ISSUED');
      // The sheet names the designation in English where there is one.
      const sheet = (await x.accountant.get(`/payroll/runs/${monthly.id}/sheet`).expect(200))
        .body as PayrollSheetView;
      expect(sheet.rows.map((r) => [r.employeeCode, r.designationBn, r.designationEn])).toEqual([
        ['A-001', 'হিসাবরক্ষক', null],
        ['G-001', 'প্রহরী', 'Guard'],
      ]);
      const en = (await x.accountant.get(`/payroll/runs/${monthly.id}/sheet/csv?locale=en`)).text;
      expect(en).toContain('G-001,Guard Mia,Guard,');
      expect(en).toContain('A-001,Accountant Hasan,হিসাবরক্ষক,');
      const bn = (await x.accountant.get(`/payroll/runs/${monthly.id}/sheet/csv?locale=bn`)).text;
      expect(bn).toContain(',প্রহরী,');
    });

    it('a month’s arrears are paid once: two drafts accept the same month, the second is refused and computed again without it', async () => {
      await x.owner
        .post(`/payroll/employees/${x.emp.teacher}/structures`, {
          month: '2026-06',
          lines: [
            { componentId: x.c.BASIC, amountPaisa: 1_200_000 },
            { componentId: x.c['House rent'], basisPoints: 5000 },
            { componentId: x.c['Medical allowance'], amountPaisa: 50_000 },
          ],
        })
        .expect(201);
      const july = (
        await x.accountant.post('/payroll/runs', { kind: 'MONTHLY', month: '2026-07' }).expect(201)
      ).body as PayrollRunView;
      const august = (
        await x.accountant.post('/payroll/runs', { kind: 'MONTHLY', month: '2026-08' }).expect(201)
      ).body as PayrollRunView;
      for (const run of [july, august]) {
        const t = slipOf(run, x.emp.teacher)!;
        expect(run.proposals).toEqual([
          { payslipId: t.id, employeeId: x.emp.teacher, month: '2026-06', amountPaisa: 300_000 },
        ]);
        const accepted = (
          await x.accountant
            .post(`/payroll/payslips/${t.id}/arrears`, { month: '2026-06' })
            .expect(200)
        ).body as PayrollRunView;
        expect(slipOf(accepted, x.emp.teacher)?.grossPaisa).toBe(2_150_000);
      }
      const paid = await approveNow(x.owner, july.id, 200);
      expect(slipOf(paid, x.emp.teacher)).toMatchObject({
        status: 'ISSUED',
        grossPaisa: 2_150_000,
      });
      expect((await approveNow(x.owner, august.id, 409)).code).toBe('RUN_CHANGED');
      const again = (await x.accountant.post(`/payroll/runs/${august.id}/recompute`).expect(200))
        .body as PayrollRunView;
      const t = slipOf(again, x.emp.teacher)!;
      expect(t.grossPaisa).toBe(1_850_000);
      expect(t.lines.some((l) => l.source === 'ARREARS')).toBe(false);
      expect(again.proposals).toEqual([]);
      expect((await approveNow(x.owner, august.id, 200)).status).toBe('APPROVED');
    });

    it('a stale draft is refused at approval and computed again: a structure corrected, a new employee, a leaving day, a payout account', async () => {
      let run = (
        await x.accountant.post('/payroll/runs', { kind: 'MONTHLY', month: '2026-09' }).expect(201)
      ).body as PayrollRunView;
      expect(slipOf(run, x.emp.staff)?.grossPaisa).toBe(800_000);

      // A structure corrected for the month: the flag follows the payslip, not the structure now.
      await x.owner
        .post(`/payroll/employees/${x.emp.staff}/structures`, {
          month: '2026-09',
          lines: [{ componentId: x.c.BASIC, amountPaisa: 900_000 }],
        })
        .expect(201);
      expect(flagsOf(await x.owner.run(run.id), x.emp.staff)).not.toContain('NEW_STRUCTURE');
      expect((await approveNow(x.owner, run.id, 409)).code).toBe('RUN_CHANGED');
      run = (await x.accountant.post(`/payroll/runs/${run.id}/recompute`).expect(200)).body;
      expect(slipOf(run, x.emp.staff)?.grossPaisa).toBe(900_000);
      expect(flagsOf(run, x.emp.staff)).toContain('NEW_STRUCTURE');

      // A new employee.
      const adminEmp = (
        (
          await x.owner
            .post('/payroll/employees', {
              userId: x.s.userIds.admin,
              employeeCode: 'D-001',
              designationBn: 'প্রশাসক',
              joinedOn: '2020-01-01',
            })
            .expect(201)
        ).body as PayrollEmployeeView
      ).id;
      await x.owner
        .post(`/payroll/employees/${adminEmp}/structures`, {
          month: '2026-01',
          lines: [{ componentId: x.c.BASIC, amountPaisa: 2_000_000 }],
        })
        .expect(201);
      expect((await approveNow(x.owner, run.id, 409)).code).toBe('RUN_CHANGED');
      run = (await x.accountant.post(`/payroll/runs/${run.id}/recompute`).expect(200)).body;
      expect(slipOf(run, adminEmp)?.grossPaisa).toBe(2_000_000);

      // A leaving day: the accountant left in August. Their payslip holds the owner's deduction;
      // the accountant computing the draft again removes it with the payslip (no 500).
      const a = slipOf(run, x.emp.accountant)!;
      await x.owner
        .post(`/payroll/payslips/${a.id}/lines`, {
          kind: 'DEDUCTION',
          labelBn: 'অগ্রিম',
          amountPaisa: 50_000,
          reason: 'অগ্রিম সমন্বয়',
        })
        .expect(201);
      await x.owner
        .patch(`/payroll/employees/${x.emp.accountant}`, {
          employeeCode: 'A-001',
          designationBn: 'হিসাবরক্ষক',
          joinedOn: '2020-01-01',
          leftOn: '2026-08-31',
          payoutMethod: 'CASH',
        })
        .expect(200);
      expect((await approveNow(x.owner, run.id, 409)).code).toBe('RUN_CHANGED');
      run = (await x.accountant.post(`/payroll/runs/${run.id}/recompute`).expect(200)).body;
      expect(slipOf(run, x.emp.accountant)).toBeUndefined();

      // A payout account changed: the token shown before it, the draft computed again, fails.
      const before = run.previewToken!;
      await x.admin
        .patch(`/payroll/employees/${x.emp.teacher}`, {
          employeeCode: 'T-001',
          designationBn: 'শিক্ষক',
          joinedOn: '2020-01-01',
          payoutMethod: 'BKASH',
          walletNo: '01712345678',
        })
        .expect(200);
      expect((await approveNow(x.owner, run.id, 409)).code).toBe('RUN_CHANGED');
      run = (await x.accountant.post(`/payroll/runs/${run.id}/recompute`).expect(200)).body;
      expect(slipOf(run, x.emp.teacher)).toMatchObject({
        payoutMethod: 'BKASH',
        payoutMasked: '5678',
      });
      expect(flagsOf(run, x.emp.teacher)).toContain('ACCOUNT_CHANGED');
      const old = await x.owner
        .post(`/payroll/runs/${run.id}/approve`, { previewToken: before })
        .expect(409);
      expect(old.body.code).toBe('RUN_CHANGED');
      const done = await approveNow(x.owner, run.id, 200);
      expect(slipOf(done, adminEmp)?.status).toBe('ISSUED');
    });

    it('own pay on every path: a supplementary run naming oneself, bringing oneself back, accepting one’s own arrears', async () => {
      for (const ids of [[x.emp.accountant], [x.emp.teacher, x.emp.accountant]]) {
        const res = await x.accountant
          .post('/payroll/runs', { kind: 'SUPPLEMENTARY', month: '2026-05', employeeIds: ids })
          .expect(403);
        expect(res.body.code).toBe('OWN_PAY');
      }
      const adminEmp = (
        (await x.owner.get('/payroll/employees').expect(200)).body as PayrollEmployeeView[]
      ).find((e) => e.employeeCode === 'D-001')!.id;
      let run = (
        await x.admin.post('/payroll/runs', { kind: 'MONTHLY', month: '2026-10' }).expect(201)
      ).body as PayrollRunView;
      const d = slipOf(run, adminEmp)!;
      await x.owner
        .post(`/payroll/payslips/${d.id}/exclude`, { reason: 'বিনা বেতনে ছুটি' })
        .expect(200);
      const back = await x.admin.post(`/payroll/payslips/${d.id}/include`).expect(403);
      expect(back.body.code).toBe('OWN_PAY');
      await x.owner.post(`/payroll/payslips/${d.id}/include`).expect(200);
      // An increment back-dated into September: arrears proposed on the admin's own payslip.
      await x.owner
        .post(`/payroll/employees/${adminEmp}/structures`, {
          month: '2026-09',
          lines: [{ componentId: x.c.BASIC, amountPaisa: 2_200_000 }],
        })
        .expect(201);
      run = (await x.admin.post(`/payroll/runs/${run.id}/recompute`).expect(200)).body;
      expect(run.proposals).toEqual([
        { payslipId: d.id, employeeId: adminEmp, month: '2026-09', amountPaisa: 200_000 },
      ]);
      const own = await x.admin
        .post(`/payroll/payslips/${d.id}/arrears`, { month: '2026-09' })
        .expect(403);
      expect(own.body.code).toBe('OWN_PAY');
      await x.owner.post(`/payroll/payslips/${d.id}/arrears`, { month: '2026-09' }).expect(200);
    });

    it('a preparer computing a draft again never fails on their own payslip: a capped deduction moves in place', async () => {
      const adminEmp = (
        (await x.owner.get('/payroll/employees').expect(200)).body as PayrollEmployeeView[]
      ).find((e) => e.employeeCode === 'D-001')!.id;
      const run = (await x.admin.get('/payroll/runs').expect(200)).body.find(
        (r: { month: string; kind: string }) => r.month === '2026-10' && r.kind === 'MONTHLY',
      ) as { id: string };
      const d = slipOf(await x.admin.run(run.id), adminEmp)!;
      // ৳22 000 pay, ৳2 000 arrears; the owner's ৳30 000 deduction is cut to what there is.
      const capped = (
        await x.owner
          .post(`/payroll/payslips/${d.id}/lines`, {
            kind: 'DEDUCTION',
            labelBn: 'অগ্রিম',
            amountPaisa: 3_000_000,
            reason: 'অগ্রিম সমন্বয়',
          })
          .expect(201)
      ).body as PayrollRunView;
      const line = slipOf(capped, adminEmp)!.lines.find((l) => l.source === 'MANUAL')!;
      expect(line).toMatchObject({ amountPaisa: 2_400_000, wantedPaisa: 3_000_000 });
      // The structure corrected for October: the cap moves when the admin computes again.
      await x.owner
        .post(`/payroll/employees/${adminEmp}/structures`, {
          month: '2026-10',
          lines: [{ componentId: x.c.BASIC, amountPaisa: 2_500_000 }],
        })
        .expect(201);
      const again = (await x.admin.post(`/payroll/runs/${run.id}/recompute`).expect(200))
        .body as PayrollRunView;
      const slip = slipOf(again, adminEmp)!;
      expect(slip).toMatchObject({ grossPaisa: 2_700_000, netPaisa: 0, shortfallPaisa: 300_000 });
      expect(slip.lines.find((l) => l.source === 'MANUAL')).toMatchObject({
        id: line.id,
        lineNo: line.lineNo,
        amountPaisa: 2_700_000,
        wantedPaisa: 3_000_000,
      });
      expect(flagsOf(again, adminEmp)).toContain('SHORTFALL');
    });
  });

  it('amounts too large to store are 422 AMOUNT_TOO_LARGE; a payout account changed before the first approved month is flagged', async () => {
    const x = await school();
    await x.owner
      .post(`/payroll/employees/${x.emp.teacher}/structures`, {
        month: '2026-01',
        lines: [
          { componentId: x.c.BASIC, amountPaisa: 1_000_000_000 },
          { componentId: x.c['House rent'], basisPoints: 10_000 },
          { componentId: x.c['Medical allowance'], amountPaisa: 100 },
        ],
      })
      .expect(201);
    const big = await x.accountant
      .post('/payroll/runs', { kind: 'MONTHLY', month: '2026-05' })
      .expect(422);
    expect(big.body).toMatchObject({ code: 'AMOUNT_TOO_LARGE', employeeId: x.emp.teacher });
    // The same month, the latest version wins: the teacher back to ৳10 000.
    await x.owner
      .post(`/payroll/employees/${x.emp.teacher}/structures`, {
        month: '2026-01',
        lines: [{ componentId: x.c.BASIC, amountPaisa: 1_000_000 }],
      })
      .expect(201);
    // The accountant paid ৳10 for May, then an increment back-dated into May: ৳1.35 crore due.
    await x.owner
      .post(`/payroll/employees/${x.emp.accountant}/structures`, {
        month: '2026-01',
        lines: [{ componentId: x.c.BASIC, amountPaisa: 1_000 }],
      })
      .expect(201);
    const may = (
      await x.owner
        .post('/payroll/runs', {
          kind: 'SUPPLEMENTARY',
          month: '2026-05',
          employeeIds: [x.emp.accountant],
        })
        .expect(201)
    ).body as PayrollRunView;
    await approveNow(x.owner, may.id, 200);
    await x.owner
      .post(`/payroll/employees/${x.emp.accountant}/structures`, {
        month: '2026-05',
        lines: [
          { componentId: x.c.BASIC, amountPaisa: 900_000_000 },
          { componentId: x.c['House rent'], basisPoints: 5000 },
        ],
      })
      .expect(201);
    // Before any approved monthly run: the guard's account changed since they were added.
    await x.admin
      .patch(`/payroll/employees/${x.emp.staff}`, {
        employeeCode: 'G-001',
        designationBn: 'প্রহরী',
        designationEn: 'Guard',
        joinedOn: '2020-01-01',
        payoutMethod: 'NAGAD',
        walletNo: '01812345678',
      })
      .expect(200);
    const june = (
      await x.owner.post('/payroll/runs', { kind: 'MONTHLY', month: '2026-06' }).expect(201)
    ).body as PayrollRunView;
    expect(flagsOf(june, x.emp.staff)).toContain('ACCOUNT_CHANGED');
    expect(flagsOf(june, x.emp.teacher)).not.toContain('ACCOUNT_CHANGED');
    const a = slipOf(june, x.emp.accountant)!;
    expect(june.proposals).toEqual([
      {
        payslipId: a.id,
        employeeId: x.emp.accountant,
        month: '2026-05',
        amountPaisa: 1_349_999_000,
      },
    ]);
    const arrears = await x.owner
      .post(`/payroll/payslips/${a.id}/arrears`, { month: '2026-05' })
      .expect(422);
    expect(arrears.body).toMatchObject({ code: 'AMOUNT_TOO_LARGE', employeeId: x.emp.accountant });
  });
});
