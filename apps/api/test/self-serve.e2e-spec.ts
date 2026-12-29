import { withTenant } from '@jantrik/db';
import {
  addDays,
  dateToDb,
  type MeContext,
  type ModuleTrialRequestView,
  type SetupChecklist,
  type TrialStatus,
} from '@jantrik/shared';
import {
  addMember,
  bearer,
  createHarness,
  createStudent,
  createTenant,
  http,
  otpLogin,
  testToday,
  type Harness,
} from './support/harness.js';
import { ownerClient, platform, platformAdminCookie } from './support/platform.js';

// Phase 2 item 1, self-serve UX (docs/plans/phase2.md → P2-1): the setup checklist worked out from
// the institute's data, hidden by an owner; the trial's days left; an owner's trial request for a
// module the institute does not have, which only tells Jantrik.

describe('self-serve UX', () => {
  let h: Harness;
  const owner = ownerClient();

  /** A new institute and a signed-in member per role asked for. */
  const institute = async (
    opts: Parameters<typeof createTenant>[1] = {},
    roles: ('OWNER' | 'ADMIN' | 'TEACHER')[] = ['OWNER'],
  ) => {
    const tenant = await createTenant(h, opts);
    const tokens: Record<string, string> = {};
    for (const role of roles) {
      const member = await addMember(h, tenant.id, { roles: [role] });
      tokens[role] = (await otpLogin(h, member.phone)).accessToken;
    }
    return { tenantId: tenant.id, tokens };
  };
  const audits = (tenantId: string, entity: string) =>
    withTenant(h.prisma, tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity }, orderBy: { createdAt: 'asc' } }),
    );

  beforeAll(async () => {
    h = await createHarness();
  });

  afterAll(async () => {
    await owner.$disconnect();
    await h.close();
  });

  describe('the setup checklist', () => {
    const checklist = async (token: string) =>
      (await http(h).get('/setup/checklist').set(bearer(token)).expect(200)).body as SetupChecklist;

    it('lists the steps of the modules that are on, each worked out from the data', async () => {
      const { tenantId, tokens } = await institute({ modules: ['ATTENDANCE', 'FEES', 'EXAMS'] });
      let list = await checklist(tokens['OWNER']!);
      // The institute type brings the year and its subjects; nothing else is there yet.
      expect(list).toEqual({
        steps: [
          { key: 'profile', done: false },
          { key: 'year', done: true },
          { key: 'classes', done: false },
          { key: 'subjects', done: true },
          { key: 'staff', done: false },
          { key: 'students', done: false },
          { key: 'attendance', done: false },
          { key: 'sms', done: false },
          { key: 'fees', done: false },
          { key: 'exams', done: false },
        ],
        done: 2,
        total: 10,
        nextStep: 'profile',
        hidden: false,
        wizard: null,
      });

      // A phone but no address: the profile is not done yet.
      await withTenant(h.prisma, tenantId, (tx) =>
        tx.instituteProfile.create({
          data: { tenantId, nameBn: 'নতুন বিদ্যালয়', phone: '+8801711000123' },
        }),
      );
      expect((await checklist(tokens['OWNER']!)).nextStep).toBe('profile');

      await withTenant(h.prisma, tenantId, async (tx) => {
        await tx.instituteProfile.update({ where: { tenantId }, data: { addressBn: 'ঢাকা' } });
        const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
        const classLevel = await tx.classLevel.findFirstOrThrow({ orderBy: { sortOrder: 'asc' } });
        await tx.section.create({
          data: { tenantId, academicYearId: year.id, classLevelId: classLevel.id, name: 'ক' },
        });
        await tx.attendanceSettings.update({
          where: { tenantId },
          data: { absentSmsEnabled: true },
        });
        await tx.feeHead.create({
          data: {
            tenantId,
            nameBn: 'ভর্তি ফি',
            nameEn: 'Admission',
            kind: 'ADMISSION',
            frequency: 'ONE_TIME',
          },
        });
      });
      await addMember(h, tenantId, { roles: ['TEACHER'] });
      await createStudent(h, tenantId, 'SS-1');

      list = await checklist(tokens['OWNER']!);
      expect(list.steps.filter((s) => !s.done).map((s) => s.key)).toEqual(['attendance', 'exams']);
      expect(list).toMatchObject({ done: 8, total: 10, nextStep: 'attendance' });
    });

    it('a module step goes away with its module; a deleted student does not count', async () => {
      const { tenantId, tokens } = await institute();
      const student = await createStudent(h, tenantId, 'SS-2');
      await withTenant(h.prisma, tenantId, (tx) =>
        tx.student.update({ where: { id: student.id }, data: { deletedAt: new Date() } }),
      );
      const list = await checklist(tokens['OWNER']!);
      expect(list.steps.map((s) => s.key)).toEqual([
        'profile',
        'year',
        'classes',
        'subjects',
        'staff',
        'students',
      ]);
      expect(list.steps.find((s) => s.key === 'students')).toEqual({
        key: 'students',
        done: false,
      });
    });

    it('an owner who is also an admin is not "someone besides the owners"', async () => {
      const { tenantId } = await institute();
      const both = await addMember(h, tenantId, { roles: ['OWNER', 'ADMIN'] });
      const token = (await otpLogin(h, both.phone)).accessToken;
      const staffDone = async () =>
        (await checklist(token)).steps.find((s) => s.key === 'staff')?.done;
      expect(await staffDone()).toBe(false);
      await addMember(h, tenantId, { roles: ['ADMIN'] });
      expect(await staffDone()).toBe(true);
    });

    it('carries the setup wizard while it is open', async () => {
      const { tenantId, tokens } = await institute();
      // The platform makes this row when it creates an institute (its function, here the owner).
      await withTenant(owner, tenantId, (tx) =>
        tx.onboardingProgress.create({ data: { tenantId, steps: { year: 'done' } } }),
      );
      expect((await checklist(tokens['OWNER']!)).wizard).toEqual({ nextStep: 'classes' });
      await http(h).post('/onboarding/finish').set(bearer(tokens['OWNER']!)).expect(200);
      expect((await checklist(tokens['OWNER']!)).wizard).toBeNull();
    });

    it('an owner hides it for the institute and shows it again; audited once per change', async () => {
      const { tenantId, tokens } = await institute({}, ['OWNER', 'ADMIN', 'TEACHER']);
      const other = await institute();
      const put = (token: string, hidden: unknown) =>
        http(h).put('/setup/checklist').set(bearer(token)).send({ hidden });

      expect(((await put(tokens['OWNER']!, true).expect(200)).body as SetupChecklist).hidden).toBe(
        true,
      );
      // Hidden for the admin too, and for nobody in another institute.
      expect((await checklist(tokens['ADMIN']!)).hidden).toBe(true);
      expect((await checklist(other.tokens['OWNER']!)).hidden).toBe(false);
      // Hiding again changes nothing and writes no second entry.
      await put(tokens['OWNER']!, true).expect(200);
      expect((await put(tokens['OWNER']!, false).expect(200)).body).toMatchObject({
        hidden: false,
      });
      const entries = await audits(tenantId, 'setup_checklist');
      expect(entries.map((e) => [e.action, e.newValues])).toEqual([
        ['CREATE', { hidden: true }],
        ['UPDATE', { hidden: false }],
      ]);

      // Only an owner hides it; a teacher does not even read it.
      await put(tokens['ADMIN']!, true).expect(403);
      await put(tokens['OWNER']!, 'yes').expect(400);
      await http(h).get('/setup/checklist').set(bearer(tokens['TEACHER']!)).expect(403);
      await put(tokens['TEACHER']!, true).expect(403);
    });

    it('hidden from two tabs at once the first time: both succeed, one entry', async () => {
      const { tenantId, tokens } = await institute();
      const results = await Promise.all(
        Array.from({ length: 4 }, () =>
          http(h).put('/setup/checklist').set(bearer(tokens['OWNER']!)).send({ hidden: true }),
        ),
      );
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
      expect(results.every((r) => (r.body as SetupChecklist).hidden)).toBe(true);
      const entries = await audits(tenantId, 'setup_checklist');
      expect(entries.map((e) => [e.action, e.newValues])).toEqual([['CREATE', { hidden: true }]]);
    });
  });

  describe('the trial', () => {
    const trial = async (token: string) =>
      (await http(h).get('/plan/trial').set(bearer(token)).expect(200)).body as TrialStatus;
    /** Jantrik's plan row (the platform writes it; here the owner role, in the institute). */
    const plan = (tenantId: string, trialEndsOn: string | null) =>
      withTenant(owner, tenantId, (tx) =>
        tx.tenantSubscription.create({
          data: { tenantId, trialEndsOn: trialEndsOn ? dateToDb(trialEndsOn) : null },
        }),
      );

    it('counts the days left to the last day, 0 on it and below 0 after it', async () => {
      const today = testToday(h);
      for (const [offset, daysLeft] of [
        [12, 12],
        [0, 0],
        [-3, -3],
      ] as const) {
        const { tenantId, tokens } = await institute({ status: 'TRIAL' }, ['OWNER', 'ADMIN']);
        await plan(tenantId, addDays(today, offset));
        const expected = { selfServe: false, trial: { endsOn: addDays(today, offset), daysLeft } };
        expect(await trial(tokens['OWNER']!)).toEqual(expected);
        expect(await trial(tokens['ADMIN']!)).toEqual(expected);
      }
    });

    it('is null outside a trial or without an end date; owners and admins only', async () => {
      const active = await institute({ status: 'ACTIVE' }, ['OWNER', 'TEACHER']);
      await plan(active.tenantId, addDays(testToday(h), 5));
      expect(await trial(active.tokens['OWNER']!)).toEqual({ selfServe: false, trial: null });
      await http(h).get('/plan/trial').set(bearer(active.tokens['TEACHER']!)).expect(403);

      const noEnd = await institute({ status: 'TRIAL' });
      await plan(noEnd.tenantId, null);
      expect(await trial(noEnd.tokens['OWNER']!)).toEqual({ selfServe: false, trial: null });
      const noPlan = await institute({ status: 'TRIAL' });
      expect(await trial(noPlan.tokens['OWNER']!)).toEqual({ selfServe: false, trial: null });
    });
  });

  describe('trial requests for a module not in the plan', () => {
    const ask = (token: string, body: object) =>
      http(h).post('/plan/module-requests').set(bearer(token)).send(body);
    const requests = async (token: string) =>
      (await http(h).get('/plan/module-requests').set(bearer(token)).expect(200))
        .body as ModuleTrialRequestView[];

    it('an owner asks once per module; nothing is switched on; audited', async () => {
      const { tenantId, tokens } = await institute({ modules: ['ATTENDANCE'], bare: true }, [
        'OWNER',
        'ADMIN',
      ]);
      const made = (await ask(tokens['OWNER']!, { module: 'HIFZ' }).expect(201))
        .body as ModuleTrialRequestView;
      expect(made).toEqual({
        id: expect.any(String),
        module: 'HIFZ',
        requestedAt: expect.any(String),
      });
      expect(await requests(tokens['ADMIN']!)).toEqual([made]);

      const again = await ask(tokens['OWNER']!, { module: 'HIFZ' }).expect(409);
      expect(again.body).toMatchObject({
        code: 'TRIAL_ALREADY_REQUESTED',
        requestedAt: made.requestedAt,
      });
      expect(
        (await ask(tokens['OWNER']!, { module: 'ATTENDANCE' }).expect(409)).body,
      ).toMatchObject({ code: 'MODULE_ALREADY_ON' });
      await ask(tokens['OWNER']!, { module: 'DIARY' }).expect(201);
      expect((await requests(tokens['OWNER']!)).map((r) => r.module)).toEqual(['HIFZ', 'DIARY']);

      // The institute's modules are what they were.
      const context = (await http(h).get('/me/context').set(bearer(tokens['OWNER']!)).expect(200))
        .body as MeContext;
      expect(context.modules.sort()).toEqual(['ATTENDANCE', 'CORE']);

      const entries = await audits(tenantId, 'module_trial_request');
      expect(entries).toHaveLength(2);
      expect(entries[0]).toMatchObject({
        action: 'CREATE',
        entityId: made.id,
        newValues: { module: 'HIFZ', status: 'OPEN' },
        actorUserId: expect.any(String),
      });
    });

    it('only an owner asks, only for a module that can be off; others read or get 403', async () => {
      const { tokens } = await institute({}, ['OWNER', 'ADMIN', 'TEACHER']);
      await ask(tokens['ADMIN']!, { module: 'HIFZ' }).expect(403);
      await ask(tokens['TEACHER']!, { module: 'HIFZ' }).expect(403);
      await http(h).get('/plan/module-requests').set(bearer(tokens['TEACHER']!)).expect(403);
      for (const body of [
        { module: 'CORE' },
        { module: 'NOT_A_MODULE' },
        {},
        { module: 'HIFZ', x: 1 },
      ]) {
        await ask(tokens['OWNER']!, body).expect(400);
      }
      expect(await requests(tokens['OWNER']!)).toEqual([]);
    });

    it('asked at the same moment: one request is made, the others are told it is asked', async () => {
      const { tokens } = await institute();
      // Several at once, so that two pass the check before either has saved (the one-open index
      // then refuses the later one).
      const results = await Promise.all(
        Array.from({ length: 4 }, () => ask(tokens['OWNER']!, { module: 'BOARDING' })),
      );
      expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
      for (const r of results.filter((r) => r.status === 409)) {
        expect(r.body).toMatchObject({ code: 'TRIAL_ALREADY_REQUESTED' });
      }
      expect(await requests(tokens['OWNER']!)).toHaveLength(1);
    });

    it('a request from before its module was switched on and off again no longer counts', async () => {
      const { tenantId, tokens } = await institute();
      const first = (await ask(tokens['OWNER']!, { module: 'HIFZ' }).expect(201))
        .body as ModuleTrialRequestView;
      // Jantrik gives the trial and later ends it, through the platform (platform_set_module), so
      // the test also holds that function to changing tenant_modules.updated_at on a switch.
      const p = platform(h, await platformAdminCookie(h));
      const hifz = (enabled: boolean) =>
        p.put(`/platform/institutes/${tenantId}/modules/HIFZ`).send({ enabled }).expect(200);
      await hifz(true);
      expect(await requests(tokens['OWNER']!)).toEqual([]);
      await hifz(false);
      expect(await requests(tokens['OWNER']!)).toEqual([]);

      // The owner may ask again; the new request is the one that counts.
      const second = (await ask(tokens['OWNER']!, { module: 'HIFZ' }).expect(201))
        .body as ModuleTrialRequestView;
      expect(second.id).not.toBe(first.id);
      expect(await requests(tokens['OWNER']!)).toEqual([second]);
      expect((await ask(tokens['OWNER']!, { module: 'HIFZ' }).expect(409)).body).toMatchObject({
        code: 'TRIAL_ALREADY_REQUESTED',
        requestedAt: second.requestedAt,
      });
    });

    it("another institute never sees an institute's requests", async () => {
      const a = await institute();
      const b = await institute();
      await ask(a.tokens['OWNER']!, { module: 'PAYROLL' }).expect(201);
      expect(await requests(b.tokens['OWNER']!)).toEqual([]);
      // B may ask for the same module.
      await ask(b.tokens['OWNER']!, { module: 'PAYROLL' }).expect(201);
    });
  });
});
