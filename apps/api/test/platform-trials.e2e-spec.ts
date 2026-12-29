import { withTenant } from '@jantrik/db';
import {
  addDays,
  zeroModulePrices,
  type ExitNotice,
  type IsoDate,
  type MeContext,
  type PlatformInstituteDetail,
  type PlatformInstituteExit,
  type PlatformInstitutePage,
  type PlatformSettings,
} from '@jantrik/shared';
import { EXITS_OPEN_KEY } from '../src/exits/exit-queues.js';
import { PlatformSystemService } from '../src/platform/platform-system.js';
import { PlatformTrialsService } from '../src/platform/platform-trials.js';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  randomIp,
  testToday,
  type Harness,
} from './support/harness.js';
import { ownerClient, platform, platformAdminCookie } from './support/platform.js';

// Self-serve step 4a (docs/plans/self-serve-saas.md → "Part 3 as built: the trial lapse (4a)"):
// the daily trial job through the Nest app. A self-serve institute whose trial ended is given a
// TRIAL_LAPSED exit by the system (no admin, no session) and goes read-only the way an admin's
// exit does (docs/exit.md → Read-only): its owner reads and exports, staff are signed out. A
// platform-made institute past its trial end is left as it is, and a second run changes nothing.
//
// The real clock: the database counts the institute's day, so the trial ends two days before
// today in Dhaka. The lapse's day is the database's Dhaka day read just before or just after the
// run (the run's own day is one of the two, even across 00:00 in Dhaka), and its other dates
// follow from it. Only this file's institutes are checked. CI runs the db tests beside these, and
// their runs lock every institute they find: the self-serve one is parked (its trial in the
// future, which a run's quick look skips without a lock) until just before this file's run.
// So is the one whose move is lost after its lapse (the review of #213, SF1).

const PASSWORD = 'Trial-Owner-Pass-2027!';

describe('platform: the daily trial job (self-serve step 4a)', () => {
  let h: Harness;
  let cookie: string;
  let trials: PlatformTrialsService;
  const p = () => platform(h, cookie);
  const today = (): IsoDate => testToday();
  /** Today in Dhaka as the database counts it, the lapse's own expression (institutes here are in Dhaka). */
  const dbToday = async (): Promise<IsoDate> => {
    const [row] = await h.prisma.$queryRaw<{ d: IsoDate }[]>`
      SELECT ((now() AT TIME ZONE 'Asia/Dhaka')::date)::text AS d`;
    return row!.d;
  };

  const login = async (phone: string) => {
    await h.redis.del(`rl:otp-phone-cooldown:${phone}`, `rl:otp-phone-15m:${phone}`);
    const res = await otpLogin(h, phone);
    return { access: res.accessToken, refresh: res.refreshToken! };
  };
  const refresh = (token: string) =>
    http(h)
      .post('/auth/refresh')
      .set('X-Forwarded-For', randomIp())
      .send({ refreshToken: token, client: 'mobile' });
  /** A plan whose trial ends on `trialEndsOn` (an admin's save, as today). */
  const plan = (id: string, trialEndsOn: IsoDate) =>
    p()
      .put(`/platform/institutes/${id}/plan`)
      .send({
        planName: 'Standard',
        pricing: 'PER_STUDENT',
        modulePrices: zeroModulePrices(),
        minimumPaisa: 0,
        cycle: 'MONTHLY',
        dueDays: 10,
        trialEndsOn,
        billingStartsOn: null,
      })
      .expect(200);
  /** Self-serve, as step 6's sign-up will mark it (the owner role: no login role may, SS-4a.1). */
  const markSelfServe = async (id: string) => {
    const owner = ownerClient();
    try {
      await withTenant(
        owner,
        id,
        (tx) => tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${id}::uuid`,
      );
    } finally {
      await owner.$disconnect();
    }
  };
  const detailOf = async (id: string) =>
    (await p().get(`/platform/institutes/${id}`).expect(200)).body as PlatformInstituteDetail;
  const exitsOf = async (id: string) =>
    (await p().get(`/platform/institutes/${id}/exits`).expect(200)).body as PlatformInstituteExit[];
  const platformLogs = async (id: string) => {
    const owner = ownerClient();
    try {
      return await owner.platformAuditLog.findMany({
        where: { targetTenantId: id },
        orderBy: { createdAt: 'asc' },
      });
    } finally {
      await owner.$disconnect();
    }
  };
  const listed = async (slug: string, selfServe?: string) =>
    (
      (
        await p()
          .get('/platform/institutes')
          .query({ search: slug, ...(selfServe ? { selfServe } : {}) })
          .expect(200)
      ).body as PlatformInstitutePage
    ).items;

  let selfServe: {
    id: string;
    slug: string;
    owner: { phone: string };
    ownerLogin: { access: string; refresh: string };
    teacherLogin: { access: string; refresh: string };
  };
  let made: { id: string; slug: string };
  let stalled: { id: string };
  /** The self-serve trial's last day, and the day its run lapsed it (the database's). */
  let trialEnded: IsoDate;
  let lapsedOn: IsoDate;

  beforeAll(async () => {
    h = await createHarness();
    cookie = await platformAdminCookie(h);
    trials = h.app.get(PlatformTrialsService);

    // Both made by the platform, as today. The one marked self-serve below is parked (its trial
    // ends in 10 days) until its run; the job skips the other, a platform institute, whatever
    // its trial end.
    const t = await createTenant(h, { status: 'TRIAL' });
    const owner = await addMember(h, t.id, { roles: ['OWNER'], password: PASSWORD });
    const teacher = await addMember(h, t.id, { roles: ['TEACHER'] });
    await plan(t.id, addDays(today(), 10));
    selfServe = {
      id: t.id,
      slug: t.slug,
      owner,
      ownerLogin: await login(owner.phone),
      teacherLogin: await login(teacher.phone),
    };
    const m = await createTenant(h, { status: 'TRIAL' });
    await plan(m.id, addDays(today(), -2));
    made = { id: m.id, slug: m.slug };
    // Self-serve, parked until its test: its lapse commits but its move is lost (SF1).
    const s = await createTenant(h, { status: 'TRIAL' });
    await plan(s.id, addDays(today(), 10));
    await markSelfServe(s.id);
    stalled = { id: s.id };
  });

  afterAll(async () => {
    await h.close();
  });

  it('shows the marker and the self-serve filter on the list and the institute page', async () => {
    await markSelfServe(selfServe.id);
    expect((await detailOf(selfServe.id)).origin).toBe('SELF_SERVE');
    expect((await detailOf(made.id)).origin).toBe('PLATFORM');
    const [item] = await listed(selfServe.slug);
    expect(item).toMatchObject({ id: selfServe.id, origin: 'SELF_SERVE', openExit: null });
    expect((await listed(selfServe.slug, 'TRIAL')).map((i) => i.id)).toEqual([selfServe.id]);
    expect(await listed(selfServe.slug, 'LAPSED')).toEqual([]);
    expect(await listed(made.slug, 'ALL')).toEqual([]);
    await p().get('/platform/institutes').query({ selfServe: 'SOMETIMES' }).expect(400);
  });

  it('lapses the self-serve trial: a TRIAL_LAPSED exit from the system, read-only today', async () => {
    // Its trial ended two days ago (an admin's plan save), then at once the day's run.
    trialEnded = addDays(today(), -2);
    await plan(selfServe.id, trialEnded);
    const before = await dbToday();
    const run = await trials.run();
    const after = await dbToday();
    expect(run.lapsed).toBeGreaterThanOrEqual(1);
    expect(run.readOnly).toBeGreaterThanOrEqual(1);
    expect(run.failures).toBe(0);

    const [exit, ...more] = await exitsOf(selfServe.id);
    expect(more).toEqual([]);
    lapsedOn = exit!.accessEndsOn;
    expect([before, after]).toContain(lapsedOn);
    expect(exit).toMatchObject({
      kind: 'TRIAL_LAPSED',
      requestedBy: null,
      reason: `The free trial ended on ${trialEnded}.`,
      accessEndsOn: lapsedOn,
      exportUntil: addDays(lapsedOn, 30),
      deleteAfter: addDays(lapsedOn, 30),
    });
    expect(exit!.archivedAt).not.toBeNull();
    expect((await detailOf(selfServe.id)).status).toBe('ARCHIVED');

    const [item] = await listed(selfServe.slug, 'LAPSED');
    expect(item).toMatchObject({
      id: selfServe.id,
      openExit: { kind: 'TRIAL_LAPSED', deleteAfter: addDays(lapsedOn, 30) },
    });
    // Not past its delete date yet; nor in trial any more.
    expect(await listed(selfServe.slug, 'PAST_DELETE')).toEqual([]);
    expect(await listed(selfServe.slug, 'TRIAL')).toEqual([]);
  });

  it('audited it as SYSTEM (cause TRIAL_LAPSED), and in the institute’s own log', async () => {
    const logs = await platformLogs(selfServe.id);
    expect(logs.map((l) => [l.action, l.actor])).toEqual([
      ['INSTITUTE_PLAN', 'ADMIN'],
      ['INSTITUTE_PLAN', 'ADMIN'],
      ['INSTITUTE_EXIT_RECORDED', 'SYSTEM'],
    ]);
    expect(logs[2]).toMatchObject({
      adminId: null,
      ip: null,
      entity: 'tenant_exit',
      details: expect.objectContaining({
        cause: 'TRIAL_LAPSED',
        kind: 'TRIAL_LAPSED',
        trialEndsOn: trialEnded,
        accessEndsOn: lapsedOn,
      }),
    });
    const owner = ownerClient();
    try {
      const own = await withTenant(owner, selfServe.id, (tx) =>
        tx.auditLog.findMany({ where: { entity: { in: ['tenant_exit', 'tenant'] } } }),
      );
      expect(own.every((r) => r.actorUserId === null)).toBe(true);
      expect(own.find((r) => r.entity === 'tenant_exit')?.newValues).toMatchObject({
        kind: 'TRIAL_LAPSED',
        via: 'system',
      });
      // The move to read-only, as an admin's exit's (docs/exit.md → Read-only).
      expect(own.find((r) => r.entity === 'tenant')?.newValues).toMatchObject({
        status: 'ARCHIVED',
        exit: true,
      });
    } finally {
      await owner.$disconnect();
    }
  });

  it('signed staff out: their tokens and refresh tokens stop', async () => {
    await http(h).get('/me/context').set(bearer(selfServe.teacherLogin.access)).expect(401);
    await refresh(selfServe.teacherLogin.refresh).expect(401);
  });

  it('keeps the owner in, read-only, told the trial ended: reads pass, writes are refused, the export is allowed', async () => {
    const token = selfServe.ownerLogin.access;
    const context = (await http(h).get('/me/context').set(bearer(token)).expect(200))
      .body as MeContext;
    expect(context).toMatchObject({ readOnly: true, readOnlyKind: 'TRIAL_LAPSED' });
    const notice = (await http(h).get('/me/exit-notice').set(bearer(token)).expect(200))
      .body as ExitNotice;
    expect(notice.exit).toMatchObject({
      kind: 'TRIAL_LAPSED',
      readOnly: true,
      accessEndsOn: lapsedOn,
    });
    await http(h).get('/students').set(bearer(token)).expect(200);
    const write = await http(h)
      .post('/students')
      .set(bearer(token))
      .send({ nameEn: 'New Student' })
      .expect(403);
    expect(write.body).toMatchObject({ code: 'INSTITUTE_READ_ONLY' });
    await http(h)
      .post('/institute/exports')
      .set(bearer(token))
      .send({ password: PASSWORD })
      .expect(202);
    // Made while read-only (waited for: the app's close would cut the export short).
    const list = async () =>
      (await http(h).get('/institute/exports').set(bearer(token)).expect(200)).body as {
        exports: { id: string; status: string }[];
      };
    const done = await vi.waitFor(
      async () => {
        const found = (await list()).exports.find(
          (e) => e.status !== 'QUEUED' && e.status !== 'RUNNING',
        );
        if (!found) throw new Error('not done yet');
        return found;
      },
      { timeout: 25_000, interval: 200 },
    );
    expect(done.status).toBe('READY');
    await refresh(selfServe.ownerLogin.refresh).expect(200);
  });

  it('left the platform-made institute past its trial end as it was', async () => {
    expect(await exitsOf(made.id)).toEqual([]);
    expect((await detailOf(made.id)).status).toBe('TRIAL');
    expect((await platformLogs(made.id)).map((l) => l.action)).toEqual(['INSTITUTE_PLAN']);
  });

  it('changes nothing on a second run', async () => {
    const before = {
      exits: await exitsOf(selfServe.id),
      logs: (await platformLogs(selfServe.id)).length,
    };
    const run = await trials.run();
    expect(run.failures).toBe(0);
    expect(await exitsOf(selfServe.id)).toEqual(before.exits);
    expect((await platformLogs(selfServe.id)).length).toBe(before.logs);
    expect(await exitsOf(made.id)).toEqual([]);
    expect((await detailOf(made.id)).status).toBe('TRIAL');
  });

  // The review of #213 (SF1): a lapse whose move never happened (the worker stopped after its
  // commit, or the listing and the move failed) is moved by the next run, which re-drives every
  // open TRIAL_LAPSED exit not yet read-only, not only those it lapses itself.
  it('moves, on the next run, a lapsed trial whose move never happened', async () => {
    /** The institute's open exit and status, read directly (the platform's exit card lists it). */
    const stateOf = async (id: string) => {
      const owner = ownerClient();
      try {
        return await withTenant(owner, id, async (tx) => {
          const rows = await tx.$queryRaw<
            { status: string; kind: string; access: string; archived: boolean }[]
          >`
            SELECT t.status::text AS status, e.kind::text AS kind,
                   e.access_ends_on::text AS access, e.archived_at IS NOT NULL AS archived
            FROM tenants t
            JOIN tenant_exits e ON e.institute_id = t.id AND e.cancelled_at IS NULL
            WHERE t.id = ${id}::uuid`;
          return rows;
        });
      } finally {
        await owner.$disconnect();
      }
    };
    await plan(stalled.id, addDays(today(), -2));
    // The lapse alone, committed: as when the worker stops before the listing and the move.
    const before = await dbToday();
    const { lapsed, pending } = await h.app.get(PlatformSystemService).lapseTrials();
    const after = await dbToday();
    const on = lapsed.find((l) => l.tenantId === stalled.id)?.accessEndsOn;
    expect([before, after]).toContain(on);
    const mine = { tenantId: stalled.id, accessEndsOn: on };
    expect(lapsed.filter((l) => l.tenantId === stalled.id)).toEqual([mine]);
    expect(pending.filter((l) => l.tenantId === stalled.id)).toEqual([mine]);
    const [lapse] = await stateOf(stalled.id);
    expect(lapse).toEqual({ status: 'TRIAL', kind: 'TRIAL_LAPSED', access: on, archived: false });
    expect(await h.redis.zscore(EXITS_OPEN_KEY, stalled.id.toLowerCase())).toBeNull();

    // The next run lapses it no more (its exit is open), but moves it.
    const run = await trials.run();
    expect(run.failures).toBe(0);
    expect(run.redriven).toBeGreaterThanOrEqual(1);
    expect(run.readOnly).toBeGreaterThanOrEqual(1);
    expect(await stateOf(stalled.id)).toEqual([{ ...lapse, status: 'ARCHIVED', archived: true }]);
    // Listed for the sweep too, as an admin's exit; and no second exit.
    expect(await h.redis.zscore(EXITS_OPEN_KEY, stalled.id.toLowerCase())).not.toBeNull();
    expect(await exitsOf(stalled.id)).toHaveLength(1);
  });

  it('sets the trial settings together within their ranges, audited', async () => {
    const current = (await p().get('/platform/settings').expect(200)).body as PlatformSettings;
    const same = { trialDays: current.trialDays, trialSmsDailyCap: current.trialSmsDailyCap };
    for (const bad of [
      { ...same, trialDays: 6 },
      { ...same, trialDays: 61 },
      { ...same, trialSmsDailyCap: -1 },
      { ...same, trialSmsDailyCap: 101 },
    ]) {
      await p().put('/platform/settings/trial').send(bad).expect(400);
    }
    await p()
      .put('/platform/settings/trial')
      .send({ ...same, extra: 1 })
      .expect(400);
    await platform(h).put('/platform/settings/trial').send(same).expect(401);
    // The same values again: other files read the settings, so this one changes nothing.
    const since = new Date(Date.now() - 1000);
    const saved = (await p().put('/platform/settings/trial').send(same).expect(200))
      .body as PlatformSettings;
    expect(saved).toMatchObject(same);
    const owner = ownerClient();
    try {
      const [log] = await owner.platformAuditLog.findMany({
        where: { action: 'SETTINGS_TRIAL', createdAt: { gte: since } },
        orderBy: { createdAt: 'desc' },
        take: 1,
      });
      expect(log).toMatchObject({
        actor: 'ADMIN',
        entity: 'platform_settings',
        details: { from: same, to: same },
      });
    } finally {
      await owner.$disconnect();
    }
  });
});
