import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  MAX_PAYROLL_LINE_PAISA,
  type PayrollComponentView,
  type PayrollEmployeeView,
  type PayrollRunView,
  type PayrollSetupView,
} from '@jantrik/shared';
import { REQUEST_TX_TIMEOUT_MS } from '../src/tenancy/request-transaction.service.js';
import { addMember, createHarness, type Harness } from './support/harness.js';
import { payrollApi, payrollSchool, type PayrollSchool } from './support/payroll.js';

type Api = ReturnType<typeof payrollApi>;

/**
 * Payroll 4a, review round 2 of #81 (docs/payroll.md): a month whose arrears were paid later is
 * voided only after the arrears payslip; a typed reason never mimics the engine's; two approvals
 * at once of runs paying the same month or the same arrears (one approved, the other 409, never a
 * 500); an employer's share or a shortfall too large to store; the Bangla sheet's status in
 * Bangla; an approval of 300 people well inside the request's time.
 */
describe('payroll: review round 2', () => {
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
    accountant: Api;
    c: Record<string, string>;
    emp: Record<'teacher' | 'accountant' | 'staff', string>;
  }

  /**
   * The usual components and three people on payroll from 2020, each with a structure from
   * January 2026: the teacher T-001 (৳10 000 basic, house rent 50 %, medical ৳500: ৳15 500), the
   * accountant A-001 (৳12 000) and the guard G-001 (৳8 000).
   */
  async function school(): Promise<School> {
    const s = await payrollSchool(h);
    const owner = payrollApi(h, s.tokens.owner);
    const accountant = payrollApi(h, s.tokens.accountant);
    await owner.post('/payroll/components/defaults').expect(201);
    const setup = (await owner.get('/payroll/setup').expect(200)).body as PayrollSetupView;
    const c: Record<string, string> = {};
    for (const x of setup.components as PayrollComponentView[])
      c[x.systemKey ?? x.nameEn ?? x.nameBn] = x.id;
    const add = async (userId: string, code: string, designationBn: string) =>
      (
        (
          await owner
            .post('/payroll/employees', {
              userId,
              employeeCode: code,
              designationBn,
              joinedOn: '2020-01-01',
            })
            .expect(201)
        ).body as PayrollEmployeeView
      ).id;
    const emp = {
      teacher: await add(s.userIds.teacher, 'T-001', 'শিক্ষক'),
      accountant: await add(s.userIds.accountant, 'A-001', 'হিসাবরক্ষক'),
      staff: await add(s.userIds.staff, 'G-001', 'প্রহরী'),
    };
    const structure = (employeeId: string, lines: object[], month = '2026-01') =>
      owner.post(`/payroll/employees/${employeeId}/structures`, { month, lines }).expect(201);
    await structure(emp.teacher, [
      { componentId: c.BASIC, amountPaisa: 1_000_000 },
      { componentId: c['House rent'], basisPoints: 5000 },
      { componentId: c['Medical allowance'], amountPaisa: 50_000 },
    ]);
    await structure(emp.accountant, [{ componentId: c.BASIC, amountPaisa: 1_200_000 }]);
    await structure(emp.staff, [{ componentId: c.BASIC, amountPaisa: 800_000 }]);
    return { s, owner, accountant, c, emp };
  }

  const slipOf = (run: PayrollRunView, employeeId: string) =>
    run.payslipList.find((p) => p.employeeId === employeeId);
  const monthly = async (x: School, month: string) =>
    (await x.accountant.post('/payroll/runs', { kind: 'MONTHLY', month }).expect(201))
      .body as PayrollRunView;
  /** The teacher raised to ৳12 000 basic (৳18 500) from `month`, back-dated. */
  const raise = (x: School, month: string) =>
    x.owner
      .post(`/payroll/employees/${x.emp.teacher}/structures`, {
        month,
        lines: [
          { componentId: x.c.BASIC, amountPaisa: 1_200_000 },
          { componentId: x.c['House rent'], basisPoints: 5000 },
          { componentId: x.c['Medical allowance'], amountPaisa: 50_000 },
        ],
      })
      .expect(201);
  /** Approve two runs at once, each with the token its screen shows: the two answers' statuses. */
  const approveBoth = async (x: School, a: string, b: string) => {
    const [ta, tb] = [(await x.owner.run(a)).previewToken, (await x.owner.run(b)).previewToken];
    const res = await Promise.all([
      x.owner.post(`/payroll/runs/${a}/approve`, { previewToken: ta }),
      x.owner.post(`/payroll/runs/${b}/approve`, { previewToken: tb }),
    ]);
    return res.map((r) => ({ status: r.status, code: (r.body as { code?: string }).code }));
  };

  it('a month whose arrears were paid later is voided only after the arrears payslip: 409 ARREARS_PAID_LATER', async () => {
    const x = await school();
    const june = await x.owner.approve((await monthly(x, '2026-06')).id);
    await raise(x, '2026-06');
    const draft = await monthly(x, '2026-07');
    const t = slipOf(draft, x.emp.teacher)!;
    await x.accountant.post(`/payroll/payslips/${t.id}/arrears`, { month: '2026-06' }).expect(200);
    const july = await x.owner.approve(draft.id);
    const juneSlip = slipOf(june, x.emp.teacher)!;
    const julySlip = slipOf(july, x.emp.teacher)!;
    expect(julySlip.grossPaisa).toBe(1_850_000 + 300_000);
    const reason = { reason: 'ভুল বেতন' };
    const refused = await x.owner.post(`/payroll/payslips/${juneSlip.id}/void`, reason).expect(409);
    expect(refused.body).toMatchObject({
      code: 'ARREARS_PAID_LATER',
      payslipNumber: julySlip.number,
    });
    // Another June payslip with no arrears paid later is voided as before.
    await x.owner
      .post(`/payroll/payslips/${slipOf(june, x.emp.staff)!.id}/void`, reason)
      .expect(200);
    // The arrears payslip first, then June: paid again at the new structure, once.
    await x.owner.post(`/payroll/payslips/${julySlip.id}/void`, reason).expect(200);
    await x.owner.post(`/payroll/payslips/${juneSlip.id}/void`, reason).expect(200);
    const again = (
      await x.owner
        .post('/payroll/runs', {
          kind: 'SUPPLEMENTARY',
          month: '2026-06',
          employeeIds: [x.emp.teacher],
        })
        .expect(201)
    ).body as PayrollRunView;
    expect(slipOf(again, x.emp.teacher)?.grossPaisa).toBe(1_850_000);
    expect((await x.owner.approve(again.id)).status).toBe('APPROVED');
  });

  // Review round 2 of #82 (#81's nit): a void during an approval could let that approval pay
  // arrears for the month being voided; the void waits for the approval (PB-76).
  it('a payslip’s void waits for an approval in flight (one at a time with approvals)', async () => {
    const x = await school();
    const june = await x.owner.approve((await monthly(x, '2026-06')).id);
    const juneSlip = slipOf(june, x.emp.staff)!;
    // An approval in flight: its lock held in a transaction of its own.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const taken = new Promise<void>((resolve) => (locked = resolve));
    const approval = h.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`
          SELECT pg_advisory_xact_lock(hashtextextended(${`payroll-approve:${x.s.tenantId}`}, 0))`;
        locked();
        await held;
      },
      { timeout: 30_000 },
    );
    await taken;
    let answered = false;
    const voiding = x.owner
      .post(`/payroll/payslips/${juneSlip.id}/void`, { reason: 'ভুল বেতন' })
      .then((r) => {
        answered = true;
        return r;
      });
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(answered).toBe(false);
    release();
    await approval;
    expect((await voiding).status).toBe(200);
  });

  it('a typed reason never mimics the engine’s: 422 RESERVED_REASON; a person’s reason stays when computed again', async () => {
    const x = await school();
    const run = await monthly(x, '2026-05');
    const g = slipOf(run, x.emp.staff)!;
    for (const reason of ['NO_STRUCTURE', 'PAID_ALREADY', 'NOTHING_TO_PAY', 'paid_already']) {
      const res = await x.accountant
        .post(`/payroll/payslips/${g.id}/exclude`, { reason })
        .expect(422);
      expect(res.body.code, reason).toBe('RESERVED_REASON');
    }
    expect(slipOf(await x.owner.run(run.id), x.emp.staff)?.status).toBe('DRAFT');
    await x.accountant
      .post(`/payroll/payslips/${g.id}/exclude`, { reason: 'ছুটিতে আছেন' })
      .expect(200);
    const again = (await x.accountant.post(`/payroll/runs/${run.id}/recompute`).expect(200))
      .body as PayrollRunView;
    expect(slipOf(again, x.emp.staff)).toMatchObject({
      status: 'EXCLUDED',
      excludeReason: 'ছুটিতে আছেন',
    });
  });

  it('two approvals at once of runs paying the same month: one approved, the other 409 RUN_CHANGED, never a 500; the Bangla sheet says জারি', async () => {
    const x = await school();
    const may = await monthly(x, '2026-05');
    const sup = (
      await x.owner
        .post('/payroll/runs', {
          kind: 'SUPPLEMENTARY',
          month: '2026-05',
          employeeIds: [x.emp.teacher],
        })
        .expect(201)
    ).body as PayrollRunView;
    const answers = await approveBoth(x, may.id, sup.id);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    expect(answers.find((a) => a.status === 409)?.code).toBe('RUN_CHANGED');
    // Whichever won, the teacher's May is issued once.
    const issued = [await x.owner.run(may.id), await x.owner.run(sup.id)]
      .map((r) => slipOf(r, x.emp.teacher))
      .filter((p) => p?.status === 'ISSUED');
    expect(issued).toHaveLength(1);
    const approved = answers[0]!.status === 200 ? may.id : sup.id;
    const bn = (await x.accountant.get(`/payroll/runs/${approved}/sheet/csv?locale=bn`)).text;
    expect(bn).toContain(',জারি\r\n');
    expect(bn).not.toContain('ISSUED');
    const en = (await x.accountant.get(`/payroll/runs/${approved}/sheet/csv?locale=en`)).text;
    expect(en).toContain(',ISSUED\r\n');
  });

  it('two approvals at once paying the same month’s arrears: one approved, the other 409 RUN_CHANGED, never a 500', async () => {
    const x = await school();
    await x.owner.approve((await monthly(x, '2026-02')).id);
    await raise(x, '2026-02');
    const march = await monthly(x, '2026-03');
    const april = await monthly(x, '2026-04');
    for (const run of [march, april]) {
      const t = slipOf(run, x.emp.teacher)!;
      await x.accountant
        .post(`/payroll/payslips/${t.id}/arrears`, { month: '2026-02' })
        .expect(200);
    }
    const answers = await approveBoth(x, march.id, april.id);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    expect(answers.find((a) => a.status === 409)?.code).toBe('RUN_CHANGED');
    const withArrears = [await x.owner.run(march.id), await x.owner.run(april.id)]
      .map((r) => slipOf(r, x.emp.teacher)!)
      .filter((p) => p.status === 'ISSUED' && p.lines.some((l) => l.source === 'ARREARS'));
    expect(withArrears).toHaveLength(1);
  });

  it('an employer’s share or a shortfall too large to store is 422 AMOUNT_TOO_LARGE', async () => {
    const x = await school();
    const component = async (kind: 'EMPLOYER' | 'DEDUCTION', nameBn: string) =>
      (
        (await x.owner.post('/payroll/components', { nameBn, kind, calc: 'FIXED' }).expect(201))
          .body as PayrollComponentView
      ).id;
    const crore = async (kind: 'EMPLOYER' | 'DEDUCTION', names: string[]) =>
      (await Promise.all(names.map((n) => component(kind, n)))).map((componentId) => ({
        componentId,
        amountPaisa: MAX_PAYROLL_LINE_PAISA,
      }));
    // ৳3 crore of the employer's share on ৳10 000 of pay.
    await x.owner
      .post(`/payroll/employees/${x.emp.teacher}/structures`, {
        month: '2026-01',
        lines: [
          { componentId: x.c.BASIC, amountPaisa: 1_000_000 },
          ...(await crore('EMPLOYER', ['ভবিষ্য তহবিল ১', 'ভবিষ্য তহবিল ২', 'ভবিষ্য তহবিল ৩'])),
        ],
      })
      .expect(201);
    const employer = await x.accountant
      .post('/payroll/runs', { kind: 'MONTHLY', month: '2026-05' })
      .expect(422);
    expect(employer.body).toMatchObject({ code: 'AMOUNT_TOO_LARGE', employeeId: x.emp.teacher });
    await x.owner
      .post(`/payroll/employees/${x.emp.teacher}/structures`, {
        month: '2026-01',
        lines: [{ componentId: x.c.BASIC, amountPaisa: 1_000_000 }],
      })
      .expect(201);
    // ৳3 crore of deductions on ৳12 000 of pay: almost all of it a shortfall.
    await x.owner
      .post(`/payroll/employees/${x.emp.accountant}/structures`, {
        month: '2026-01',
        lines: [
          { componentId: x.c.BASIC, amountPaisa: 1_200_000 },
          ...(await crore('DEDUCTION', ['ঋণ ১', 'ঋণ ২', 'ঋণ ৩'])),
        ],
      })
      .expect(201);
    const shortfall = await x.accountant
      .post('/payroll/runs', { kind: 'MONTHLY', month: '2026-05' })
      .expect(422);
    expect(shortfall.body).toMatchObject({
      code: 'AMOUNT_TOO_LARGE',
      employeeId: x.emp.accountant,
    });
  });

  it('an approval of 300 people stays well inside the request’s time', async () => {
    const s = await payrollSchool(h);
    const owner = payrollApi(h, s.tokens.owner);
    await owner.post('/payroll/components/defaults').expect(201);
    const setup = (await owner.get('/payroll/setup').expect(200)).body as PayrollSetupView;
    const c: Record<string, string> = {};
    for (const x of setup.components as PayrollComponentView[])
      c[x.systemKey ?? x.nameEn ?? x.nameBn] = x.id;
    const users: string[] = [];
    for (let i = 0; i < 300; i += 1) {
      users.push((await addMember(h, s.tenantId, { roles: ['STAFF'], name: `Staff ${i}` })).userId);
    }
    // On payroll with a structure each (written directly: the screens' way is tested elsewhere).
    await withTenant(
      h.prisma,
      s.tenantId,
      async (tx) => {
        const employees = users.map((userId, i) => ({
          id: randomUUID(),
          tenantId: s.tenantId,
          userId,
          employeeCode: `S-${String(i + 1).padStart(3, '0')}`,
          designationBn: 'কর্মী',
          joinedOn: new Date('2020-01-01'),
          createdById: s.userIds.owner,
        }));
        await tx.payrollEmployee.createMany({ data: employees });
        const structures = employees.map((e) => ({
          id: randomUUID(),
          tenantId: s.tenantId,
          employeeId: e.id,
          effectiveFrom: new Date('2026-01-01'),
          createdById: s.userIds.owner,
        }));
        await tx.payrollStructure.createMany({ data: structures });
        await tx.payrollStructureLine.createMany({
          data: structures.flatMap((st, i) => [
            {
              tenantId: s.tenantId,
              structureId: st.id,
              componentId: c.BASIC!,
              amountPaisa: 1_000_000 + i * 100,
            },
            {
              tenantId: s.tenantId,
              structureId: st.id,
              componentId: c['House rent']!,
              basisPoints: 5000,
            },
            {
              tenantId: s.tenantId,
              structureId: st.id,
              componentId: c['Medical allowance']!,
              amountPaisa: 50_000,
            },
          ]),
        });
      },
      { timeout: 60_000 },
    );
    const run = (await owner.post('/payroll/runs', { kind: 'MONTHLY', month: s.prev }).expect(201))
      .body as PayrollRunView;
    expect(run.payslipList.filter((p) => p.status === 'DRAFT')).toHaveLength(300);
    const shown = await owner.run(run.id);
    const started = performance.now();
    const approved = await owner
      .post(`/payroll/runs/${run.id}/approve`, { previewToken: shown.previewToken })
      .expect(200);
    const took = performance.now() - started;
    console.info(`[payroll] approved 300 payslips in ${Math.round(took)} ms`);
    expect(
      (approved.body as PayrollRunView).payslipList.filter((p) => p.status === 'ISSUED'),
    ).toHaveLength(300);
    // Half the request's 15 s at most: room for a slower machine and a larger institute.
    expect(took).toBeLessThan(REQUEST_TX_TIMEOUT_MS / 2);
  }, 180_000);
});
