import { withTenant } from '@jantrik/db';
import {
  daysInMonth,
  type MyPayslipSummary,
  type PayrollComponentView,
  type PayrollEmployeeView,
  type PayrollPayslipView,
  type PayrollRunView,
  type PayrollSetupView,
  type PayrollSheetView,
} from '@jantrik/shared';
import { createHarness, type Harness } from './support/harness.js';
import { payrollApi, payrollSchool, type PayrollSchool } from './support/payroll.js';

/**
 * Payroll 4a (build program item 4, docs/payroll.md) through the API: roles, components,
 * employees and their payout accounts, structures and increments, a monthly run computed on known
 * numbers, manual lines with reasons, exclusions, arrears, approval with the preview token,
 * numbers, voids, a supplementary run, the salary sheet and "my payslips". The database's own
 * rules are tested as jantrik_app in packages/db (payroll-rls.test.ts).
 */
describe('payroll', () => {
  let h: Harness;
  let s: PayrollSchool;
  let owner: ReturnType<typeof payrollApi>;
  let admin: ReturnType<typeof payrollApi>;
  let accountant: ReturnType<typeof payrollApi>;
  let teacher: ReturnType<typeof payrollApi>;
  const c: Record<string, string> = {};
  const emp: Record<string, string> = {};
  let run1: PayrollRunView;
  let run2: PayrollRunView;
  const year = () => Number(s.today.slice(0, 4));

  const audit = (entity: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity }, orderBy: { createdAt: 'asc' } }),
    );
  const slipOf = (run: PayrollRunView, employeeId: string) =>
    run.payslipList.find((p) => p.employeeId === employeeId)!;

  beforeAll(async () => {
    h = await createHarness();
    s = await payrollSchool(h);
    owner = payrollApi(h, s.tokens.owner);
    admin = payrollApi(h, s.tokens.admin);
    accountant = payrollApi(h, s.tokens.accountant);
    teacher = payrollApi(h, s.tokens.teacher);
  });

  afterAll(async () => {
    await h.close();
  });

  it('who may: teachers, staff and guardians have no route; the module off is 403; the accountant never sets up', async () => {
    for (const token of [s.tokens.teacher, s.tokens.staff, s.tokens.guardian]) {
      const api = payrollApi(h, token);
      await api.get('/payroll/setup').expect(403);
      await api.get('/payroll/runs').expect(403);
      await api.post('/payroll/runs', { kind: 'MONTHLY', month: s.month }).expect(403);
    }
    await payrollApi(h, s.tokens.guardian).get('/me/payslips').expect(403);
    const off = await payrollSchool(h, { modules: [] });
    await payrollApi(h, off.tokens.owner).get('/payroll/setup').expect(403);
    await payrollApi(h, off.tokens.teacher).get('/me/payslips').expect(403);
    const setup = (await accountant.get('/payroll/setup').expect(200)).body as PayrollSetupView;
    expect(setup).toMatchObject({ canManage: false, canApprove: false, canVoid: false });
    await accountant.post('/payroll/components/defaults').expect(403);
    await accountant
      .put('/payroll/settings', { adminsApprove: true, rounding: 'TAKA' })
      .expect(403);
    await accountant
      .post('/payroll/employees', {
        userId: s.userIds.teacher,
        employeeCode: 'X1',
        designationBn: 'শিক্ষক',
        joinedOn: '2020-01-01',
      })
      .expect(403);
    const res = await owner.get('/payroll/setup').expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({ canManage: true, canApprove: true, canVoid: true });
  });

  it('the usual components once (PY-7)', async () => {
    expect((await owner.post('/payroll/components/defaults').expect(201)).body).toEqual({
      created: 6,
    });
    expect((await admin.post('/payroll/components/defaults').expect(201)).body).toEqual({
      created: 0,
    });
    const setup = (await owner.get('/payroll/setup').expect(200)).body as PayrollSetupView;
    for (const x of setup.components) c[x.systemKey ?? x.nameEn ?? x.nameBn] = x.id;
    expect(Object.keys(c)).toEqual(
      expect.arrayContaining(['BASIC', 'House rent', 'Medical allowance', 'Conveyance', 'ARREARS']),
    );
    const fine = (
      await admin
        .post('/payroll/components', {
          nameBn: 'ভবিষ্য তহবিল কর্তন',
          kind: 'DEDUCTION',
          calc: 'FIXED',
          defaultAmountPaisa: 0,
        })
        .expect(201)
    ).body as PayrollComponentView;
    expect(fine.kind).toBe('DEDUCTION');
    await admin.patch(`/payroll/components/${c.BASIC}`, { calc: 'PERCENT_OF_BASIC' }).expect(422);
  });

  it('employees: own record refused (PY-5), codes unique, any staff profile may be added (PY-2)', async () => {
    const add = (
      api: ReturnType<typeof payrollApi>,
      userId: string,
      code: string,
      joinedOn = '2020-01-01',
      status = 201,
    ) =>
      api
        .post('/payroll/employees', {
          userId,
          employeeCode: code,
          designationBn: 'শিক্ষক',
          joinedOn,
        })
        .expect(status);
    const own = await add(admin, s.userIds.admin, 'D-001', '2020-01-01', 403);
    expect(own.body.code).toBe('OWN_PAY');
    emp.teacher = ((await add(admin, s.userIds.teacher, 't-০০১')).body as PayrollEmployeeView).id;
    await add(admin, s.userIds.staff, 'T-001', '2020-01-01', 409);
    emp.admin = ((await add(owner, s.userIds.admin, 'D-001')).body as PayrollEmployeeView).id;
    emp.accountant = (
      (await add(owner, s.userIds.accountant, 'A-001', `${s.prev2}-16`)).body as PayrollEmployeeView
    ).id;
    emp.staff = ((await add(owner, s.userIds.staff, 'G-001')).body as PayrollEmployeeView).id;
    // The owner may put themselves on payroll (the PY-5 exception), flagged later.
    const list = (await accountant.get('/payroll/employees').expect(200))
      .body as PayrollEmployeeView[];
    expect(list.map((e) => e.employeeCode)).toEqual(['A-001', 'D-001', 'G-001', 'T-001']);
    const candidates = (await owner.get('/payroll/staff').expect(200)).body as { userId: string }[];
    expect(candidates.map((x) => x.userId)).toEqual([s.userIds.owner]);
  });

  it('structures: one basic, versions by month; an admin never writes their own', async () => {
    const structure = (
      api: ReturnType<typeof payrollApi>,
      id: string,
      month: string,
      lines: object[],
      status = 201,
    ) => api.post(`/payroll/employees/${id}/structures`, { month, lines }).expect(status);
    await structure(
      admin,
      emp.teacher!,
      s.prev2,
      [{ componentId: c['House rent'], basisPoints: 5000 }],
      422,
    );
    await structure(admin, emp.teacher!, s.prev2, [
      { componentId: c.BASIC, amountPaisa: 1_000_000 },
      { componentId: c['House rent'], basisPoints: 5000 },
      { componentId: c['Medical allowance'], amountPaisa: 50_000 },
    ]);
    await structure(owner, emp.accountant!, s.prev2, [
      { componentId: c.BASIC, amountPaisa: 1_200_000 },
    ]);
    await structure(
      admin,
      emp.admin!,
      s.prev2,
      [{ componentId: c.BASIC, amountPaisa: 2_000_000 }],
      403,
    );
    await structure(owner, emp.admin!, s.prev2, [{ componentId: c.BASIC, amountPaisa: 2_000_000 }]);
    const t = (await accountant.get(`/payroll/employees/${emp.teacher}`).expect(200)).body;
    expect(t.structures).toHaveLength(1);
    expect(t.basicPaisa).toBe(1_000_000);
  });

  it('a monthly run on known numbers: proration, nothing for no structure, one run a month', async () => {
    run1 = (await accountant.post('/payroll/runs', { kind: 'MONTHLY', month: s.prev2 }).expect(201))
      .body;
    expect(run1.status).toBe('DRAFT');
    const t = slipOf(run1, emp.teacher!);
    expect(t.lines.map((l) => [l.labelEn, l.amountPaisa])).toEqual([
      ['Basic', 1_000_000],
      ['House rent', 500_000],
      ['Medical allowance', 50_000],
    ]);
    expect(t).toMatchObject({ grossPaisa: 1_550_000, netPaisa: 1_550_000, status: 'DRAFT' });
    const dim = daysInMonth(s.prev2);
    const a = slipOf(run1, emp.accountant!);
    expect(a.daysPaid).toBe(dim - 15);
    // ৳12 000 for the days from the 16th, worked by hand for each length of month: 16/31 →
    // 6 193.55 → 6 194; 15/30 → 6 000; 14/29 → 5 793.10 → 5 793; 13/28 → 5 571.43 → 5 571.
    const byLength: Record<number, number> = {
      31: 619_400,
      30: 600_000,
      29: 579_300,
      28: 557_100,
    };
    expect(a.grossPaisa).toBe(byLength[dim]);
    expect(slipOf(run1, emp.staff!)).toMatchObject({
      status: 'EXCLUDED',
      excludeReason: 'NO_STRUCTURE',
    });
    const again = await accountant
      .post('/payroll/runs', { kind: 'MONTHLY', month: s.prev2 })
      .expect(409);
    expect(again.body.code).toBe('RUN_EXISTS');
  });

  it('manual lines need a reason; never on one’s own payslip; a person left out with a reason', async () => {
    const t = slipOf(run1, emp.teacher!);
    await accountant
      .post(`/payroll/payslips/${t.id}/lines`, {
        kind: 'DEDUCTION',
        labelBn: 'জরিমানা',
        amountPaisa: 20_000,
      })
      .expect(400);
    run1 = (
      await accountant
        .post(`/payroll/payslips/${t.id}/lines`, {
          kind: 'DEDUCTION',
          labelBn: 'জরিমানা',
          amountPaisa: 20_000,
          reason: 'দেরিতে আসা',
        })
        .expect(201)
    ).body;
    expect(slipOf(run1, emp.teacher!)).toMatchObject({
      deductionsPaisa: 20_000,
      netPaisa: 1_530_000,
    });
    const mine = slipOf(run1, emp.accountant!);
    const own = await accountant
      .post(`/payroll/payslips/${mine.id}/lines`, {
        kind: 'EARNING',
        labelBn: 'ভাতা',
        amountPaisa: 1,
        reason: 'নিজে',
      })
      .expect(403);
    expect(own.body.code).toBe('OWN_PAY');
    run1 = (
      await accountant
        .post(`/payroll/payslips/${slipOf(run1, emp.admin!).id}/exclude`, {
          reason: 'বিনা বেতনে ছুটি',
        })
        .expect(200)
    ).body;
    expect(slipOf(run1, emp.admin!)).toMatchObject({
      status: 'EXCLUDED',
      excludeReason: 'বিনা বেতনে ছুটি',
    });
    // Recomputed: the manual line and the exclusion stay.
    run1 = (await accountant.post(`/payroll/runs/${run1.id}/recompute`).expect(200)).body;
    expect(slipOf(run1, emp.teacher!).netPaisa).toBe(1_530_000);
    expect(slipOf(run1, emp.admin!).status).toBe('EXCLUDED');
    const kinds = run1.flags.filter((f) => f.employeeId === emp.teacher).map((f) => f.kind);
    expect(kinds).toEqual(expect.arrayContaining(['MANUAL_LINES', 'NEW_ON_PAYROLL']));
    expect(run1.flags).toContainEqual(
      expect.objectContaining({ employeeId: emp.admin, kind: 'LEFT_OUT' }),
    );
  });

  it('approval: the owner only, with the token the run showed (PY-4); numbers in code order (PY-17); then frozen', async () => {
    const res = await accountant
      .post(`/payroll/runs/${run1.id}/approve`, { previewToken: run1.previewToken })
      .expect(403);
    expect(res.body.code).toBe('APPROVER_ONLY');
    expect((await accountant.get(`/payroll/runs/${run1.id}`).expect(200)).body.approveBlocked).toBe(
      'NOT_ALLOWED',
    );
    const stale = run1.previewToken!;
    const t = slipOf(run1, emp.teacher!);
    run1 = (
      await accountant
        .post(`/payroll/payslips/${t.id}/lines`, {
          kind: 'EARNING',
          labelBn: 'যাতায়াত',
          amountPaisa: 10_000,
          reason: 'পরীক্ষার দায়িত্ব',
        })
        .expect(201)
    ).body;
    const changed = await owner
      .post(`/payroll/runs/${run1.id}/approve`, { previewToken: stale })
      .expect(409);
    expect(changed.body.code).toBe('RUN_CHANGED');
    run1 = await owner.approve(run1.id);
    expect(run1.status).toBe('APPROVED');
    const y = year();
    expect(slipOf(run1, emp.accountant!).number).toBe(`PS-${y}-000001`);
    expect(slipOf(run1, emp.teacher!)).toMatchObject({
      number: `PS-${y}-000002`,
      status: 'ISSUED',
      netPaisa: 1_540_000,
    });
    expect(slipOf(run1, emp.admin!).number).toBeNull();
    await accountant
      .post(`/payroll/payslips/${t.id}/lines`, {
        kind: 'EARNING',
        labelBn: 'x',
        amountPaisa: 1,
        reason: 'পরে',
      })
      .expect(409);
    await accountant.post(`/payroll/runs/${run1.id}/recompute`).expect(409);
  });

  it('a payout account change is the owner’s or an admin’s, flagged, and audited masked (PY-6)', async () => {
    const before = (await owner.get(`/payroll/employees/${emp.teacher}`).expect(200))
      .body as PayrollEmployeeView;
    await accountant.patch(`/payroll/employees/${emp.teacher}`, { ...before }).expect(403);
    const after = (
      await admin
        .patch(`/payroll/employees/${emp.teacher}`, {
          employeeCode: before.employeeCode,
          designationBn: before.designationBn,
          joinedOn: before.joinedOn,
          payoutMethod: 'BANK',
          bankName: 'সোনালী ব্যাংক',
          bankBranch: 'মতিঝিল',
          bankAccountNo: '00112233৪৪',
          bankRoutingNo: '200270522',
        })
        .expect(200)
    ).body as PayrollEmployeeView;
    expect(after).toMatchObject({ bankAccountNo: '0011223344', payoutMethod: 'BANK' });
    expect(after.accountChangedAt).not.toBeNull();
    const rows = await audit('payroll_employee');
    const last = rows.at(-1)!.newValues as Record<string, unknown>;
    expect(last).toMatchObject({
      bankAccountNo: '3344',
      bankRoutingNo: '0522',
      accountChanged: true,
    });
    expect(JSON.stringify(rows)).not.toContain('0011223344');
  });

  it('an increment back-dated into an approved month: arrears proposed, accepted, flagged; an admin never approves their own', async () => {
    await owner
      .post(`/payroll/employees/${emp.teacher}/structures`, {
        month: s.prev2,
        note: 'বার্ষিক বৃদ্ধি',
        lines: [
          { componentId: c.BASIC, amountPaisa: 1_200_000 },
          { componentId: c['House rent'], basisPoints: 5000 },
          { componentId: c['Medical allowance'], amountPaisa: 50_000 },
        ],
      })
      .expect(201);
    run2 = (await accountant.post('/payroll/runs', { kind: 'MONTHLY', month: s.prev }).expect(201))
      .body;
    const t = slipOf(run2, emp.teacher!);
    expect(t.grossPaisa).toBe(1_850_000);
    expect(run2.proposals).toEqual([
      { payslipId: t.id, employeeId: emp.teacher, month: s.prev2, amountPaisa: 300_000 },
    ]);
    const kinds = run2.flags.filter((f) => f.employeeId === emp.teacher).map((f) => f.kind);
    expect(kinds).toEqual(
      expect.arrayContaining(['ACCOUNT_CHANGED', 'ARREARS_PENDING', 'NET_MOVED']),
    );
    run2 = (
      await accountant.post(`/payroll/payslips/${t.id}/arrears`, { month: s.prev2 }).expect(200)
    ).body;
    expect(slipOf(run2, emp.teacher!).lines.at(-1)).toMatchObject({
      source: 'ARREARS',
      arrearsMonth: s.prev2,
      amountPaisa: 300_000,
    });
    expect(slipOf(run2, emp.teacher!).grossPaisa).toBe(2_150_000);
    expect(run2.proposals).toEqual([]);
    await owner.put('/payroll/settings', { adminsApprove: true, rounding: 'TAKA' }).expect(200);
    expect((await admin.get(`/payroll/runs/${run2.id}`).expect(200)).body.approveBlocked).toBe(
      'OWN_PAYSLIP',
    );
    const own = await admin.approve(run2.id, 403);
    expect((own as unknown as { code: string }).code).toBe('OWN_PAY');
    run2 = await owner.approve(run2.id);
    expect(run2.status).toBe('APPROVED');
  });

  it('a void is the owner’s; a supplementary run pays the month again only to someone with nothing live for it', async () => {
    const a = slipOf(run1, emp.accountant!);
    expect(
      (
        await admin
          .post(`/payroll/payslips/${a.id}/void`, { reason: 'ভুল যোগদান তারিখ' })
          .expect(403)
      ).body.code,
    ).toBe('OWNER_ONLY');
    const voided = (
      await owner.post(`/payroll/payslips/${a.id}/void`, { reason: 'ভুল যোগদান তারিখ' }).expect(200)
    ).body as PayrollPayslipView;
    expect(voided).toMatchObject({
      status: 'VOID',
      number: a.number,
      voidReason: 'ভুল যোগদান তারিখ',
    });
    expect(
      (await owner.post(`/payroll/payslips/${a.id}/void`, { reason: 'আবার' }).expect(409)).body
        .code,
    ).toBe('ALREADY_VOID');
    const sup = (
      await owner
        .post('/payroll/runs', {
          kind: 'SUPPLEMENTARY',
          month: s.prev2,
          employeeIds: [emp.accountant, emp.teacher],
        })
        .expect(201)
    ).body as PayrollRunView;
    expect(slipOf(sup, emp.accountant!).grossPaisa).toBe(a.grossPaisa);
    // The teacher was paid for that month: the run starts empty for them (manual lines only).
    expect(slipOf(sup, emp.teacher!).grossPaisa).toBe(0);
    const done = await owner.approve(sup.id);
    expect(slipOf(done, emp.accountant!)).toMatchObject({
      status: 'ISSUED',
      number: `PS-${year()}-000006`,
    });
    expect(slipOf(done, emp.teacher!)).toMatchObject({
      status: 'EXCLUDED',
      excludeReason: 'NOTHING_TO_PAY',
    });
  });

  it('the salary sheet and its CSV', async () => {
    const sheet = (await accountant.get(`/payroll/runs/${run1.id}/sheet`).expect(200))
      .body as PayrollSheetView;
    expect(sheet.rows.map((r) => [r.employeeCode, r.status])).toEqual([
      ['A-001', 'VOID'],
      ['T-001', 'ISSUED'],
    ]);
    expect(sheet.columns.map((x) => x.labelEn)).toEqual([
      'Basic',
      'House rent',
      'Medical allowance',
      'Other earnings',
      'Other deductions',
    ]);
    expect(sheet.totals.netPaisa).toBe(1_540_000);
    const csv = await accountant.get(`/payroll/runs/${run1.id}/sheet/csv?locale=en`).expect(200);
    expect(csv.headers['cache-control']).toBe('no-store');
    const text = csv.text;
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const lines = text.slice(1).split('\r\n');
    expect(lines[0]).toBe(
      'Code,Name,Designation,Payslip,Basic,House rent,Medical allowance,Other earnings,Other deductions,Gross,Deductions,Net,Status',
    );
    expect(lines[2]).toBe(
      `T-001,Teacher Ali,শিক্ষক,PS-${year()}-000002,10000.00,5000.00,500.00,100.00,200.00,15600.00,200.00,15400.00,ISSUED`,
    );
  });

  it('my payslips: only one’s own issued or void ones (PY-3); another’s or a draft is 404', async () => {
    const draft = (
      await owner.post('/payroll/runs', { kind: 'MONTHLY', month: s.month }).expect(201)
    ).body as PayrollRunView;
    const mine = await teacher.get('/me/payslips').expect(200);
    expect(mine.headers['cache-control']).toBe('no-store');
    const list = mine.body as MyPayslipSummary[];
    expect(list.map((p) => [p.month, p.status])).toEqual([
      [s.prev, 'ISSUED'],
      [s.prev2, 'ISSUED'],
    ]);
    const one = (await teacher.get(`/me/payslips/${list[0]!.id}`).expect(200))
      .body as PayrollPayslipView;
    expect(one.netPaisa).toBe(2_150_000);
    await teacher.get(`/me/payslips/${slipOf(draft, emp.teacher!).id}`).expect(404);
    await teacher.get(`/me/payslips/${slipOf(run1, emp.accountant!).id}`).expect(404);
    await teacher.get(`/payroll/payslips/${list[0]!.id}`).expect(403);
    // The guard has a payslip nowhere (no structure): an empty list.
    expect((await payrollApi(h, s.tokens.staff).get('/me/payslips').expect(200)).body).toEqual([]);
  });

  it('every write is audited', async () => {
    expect((await audit('payroll_component')).length).toBeGreaterThanOrEqual(6);
    expect((await audit('payroll_structure')).length).toBe(4);
    const lines = await audit('payroll_payslip_line');
    expect(lines.map((l) => (l.newValues as { reason?: string } | null)?.reason)).toContain(
      'দেরিতে আসা',
    );
    const runs = await audit('payroll_run');
    expect(
      runs.some((r) => (r.newValues as { status?: string } | null)?.status === 'APPROVED'),
    ).toBe(true);
    const slips = await audit('payroll_payslip');
    expect(slips.some((r) => (r.newValues as { status?: string } | null)?.status === 'VOID')).toBe(
      true,
    );
    expect((await audit('payroll_settings')).length).toBe(1);
  });
});
