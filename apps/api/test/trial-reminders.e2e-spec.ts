import { ConfigService } from '@nestjs/config';
import { withTenant, type TenantTx } from '@jantrik/db';
import {
  addDays,
  trialReminderSmsText,
  zeroModulePrices,
  type IsoDate,
  type MeContext,
  type TrialModuleResult,
  type TrialStatus,
} from '@jantrik/shared';
import type { Job } from 'bullmq';
import type { Env } from '../src/config/env.js';
import {
  PlatformTrialsProcessor,
  PlatformTrialsService,
  TRIAL_DAILY_JOB,
} from '../src/platform/platform-trials.js';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  testToday,
  type Harness,
} from './support/harness.js';
import { ownerClient, platform, platformAdminCookie } from './support/platform.js';

// Self-serve step 4b (docs/plans/self-serve-saas.md → "Part 3 as built: reminders and switching
// modules (4b)"): the daily trial job's reminders through the Nest app (SS-4b.1 to SS-4b.4), and
// the owner's switches, PUT /plan/modules (SS-4b.6 to SS-4b.10).
//
// The real clock: the database counts the institute's day. The reminders' days are set from the
// database's Dhaka day just before the runs, never within a minute of 00:00 in Dhaka, and checked
// unchanged after them. Only this file's institutes are checked. CI runs the db tests beside
// these, and a run claims every due institute it finds: each institute here is parked
// (self-serve with no trial end, or its trial 5 days off, never a reminder's day) until just
// before its run, and parked again after it.

describe('self-serve step 4b: trial reminders and switching modules', () => {
  let h: Harness;
  let cookie: string;
  let trials: PlatformTrialsService;
  const p = () => platform(h, cookie);
  /** Today in Dhaka as the database counts it (institutes here are in Dhaka). */
  const dbToday = async (): Promise<IsoDate> => {
    const [row] = await h.prisma.$queryRaw<{ d: IsoDate }[]>`
      SELECT ((now() AT TIME ZONE 'Asia/Dhaka')::date)::text AS d`;
    return row!.d;
  };
  /** Waits past 00:00 in Dhaka when it is less than a minute away (the database's clock). */
  const awayFromMidnight = async () => {
    const [row] = await h.prisma.$queryRaw<{ s: number }[]>`
      SELECT extract(epoch FROM (date_trunc('day', now() AT TIME ZONE 'Asia/Dhaka')
                                 + interval '1 day') - (now() AT TIME ZONE 'Asia/Dhaka'))::float8 AS s`;
    if (row!.s < 60) await new Promise((r) => setTimeout(r, (row!.s + 1) * 1000));
  };
  /** A plan whose trial ends on `trialEndsOn` (an admin's save), or has no trial end. */
  const plan = (id: string, trialEndsOn: IsoDate | null) =>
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
  /** As the owner role, in the institute (what no login role may do). */
  const asOwnerRole = async (id: string, sql: (tx: TenantTx) => Promise<unknown>) => {
    const owner = ownerClient();
    try {
      await withTenant(owner, id, sql);
    } finally {
      await owner.$disconnect();
    }
  };
  /** Self-serve, as step 6's sign-up will mark it (SS-4a.1). */
  const markSelfServe = (id: string) =>
    asOwnerRole(
      id,
      (tx) => tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${id}::uuid`,
    );
  const login = async (phone: string) => {
    await h.redis.del(`rl:otp-phone-cooldown:${phone}`, `rl:otp-phone-15m:${phone}`);
    return (await otpLogin(h, phone)).accessToken;
  };

  beforeAll(async () => {
    h = await createHarness();
    cookie = await platformAdminCookie(h);
    trials = h.app.get(PlatformTrialsService);
  });

  afterAll(async () => {
    await h.close();
  });

  describe('the reminders', () => {
    /** Four self-serve trials, one per reminder day. */
    let due: { id: string; days: number; owners: string[]; admin: string; english: boolean }[];
    /** A platform-made trial 7 days from its end, with an owner. */
    let made: { id: string; owner: string };
    let link: string | null;

    const smsLogs = async (phones: string[]) => {
      const owner = ownerClient();
      try {
        return await owner.platformSmsLog.findMany({
          where: { phone: { in: phones }, purpose: 'TRIAL_REMINDER' },
          select: { phone: true, status: true, segments: true },
        });
      } finally {
        await owner.$disconnect();
      }
    };
    const claimsOf = async (ids: string[]) => {
      const owner = ownerClient();
      try {
        return await owner.$queryRaw<{ id: string; days: number }[]>`
          SELECT institute_id::text AS id, days_left AS days FROM platform_trial_reminders
          WHERE institute_id = ANY (${ids}::uuid[]) ORDER BY days_left DESC`;
      } finally {
        await owner.$disconnect();
      }
    };

    beforeAll(async () => {
      const web = h.app.get(ConfigService<Env, true>).get('WEB_PUBLIC_URL', { infer: true });
      link = web ? `${web.replace(/\/$/, '')}/billing` : null;
      due = [];
      for (const [days, english] of [
        [7, false],
        [3, true],
        [1, false],
        [0, false],
      ] as const) {
        const t = await createTenant(h, { status: 'TRIAL' });
        if (english) {
          await asOwnerRole(
            t.id,
            (tx) =>
              tx.$executeRaw`UPDATE tenants SET default_locale = 'en' WHERE id = ${t.id}::uuid`,
          );
        }
        const owners = [(await addMember(h, t.id, { roles: ['OWNER'] })).phone];
        if (days === 7) owners.push((await addMember(h, t.id, { roles: ['OWNER'] })).phone);
        const admin = (await addMember(h, t.id, { roles: ['ADMIN'] })).phone;
        await plan(t.id, null); // parked
        await markSelfServe(t.id);
        due.push({ id: t.id, days, owners, admin, english });
      }
      const m = await createTenant(h, { status: 'TRIAL' });
      made = { id: m.id, owner: (await addMember(h, m.id, { roles: ['OWNER'] })).phone };
      await plan(m.id, addDays(testToday(), 7));
    });

    it('one SMS to each active owner of a self-serve trial 7, 3, 1 and 0 days from its end, once', async () => {
      await awayFromMidnight();
      const today = await dbToday();
      let first!: Awaited<ReturnType<PlatformTrialsService['run']>>;
      let second!: Awaited<ReturnType<PlatformTrialsService['run']>>;
      try {
        for (const d of due) await plan(d.id, addDays(today, d.days));
        first = await trials.run();
        // A second run, and the job as BullMQ runs it again (a retry or a stalled job's re-run).
        second = await trials.run();
        await h.app.get(PlatformTrialsProcessor).process({ name: TRIAL_DAILY_JOB } as Job);
        expect(await dbToday()).toBe(today);
      } finally {
        for (const d of due) await plan(d.id, null);
      }
      expect(first.failures).toBe(0);
      expect(first.reminded).toBeGreaterThanOrEqual(due.length);
      expect(first.smsQueued).toBeGreaterThanOrEqual(5);
      expect(second.failures).toBe(0);
      expect(second.smsQueued).toBe(0);

      for (const d of due) {
        const text = trialReminderSmsText({
          locale: d.english ? 'en' : 'bn',
          daysLeft: d.days,
          name: 'Test Institute',
          link,
        });
        for (const phone of d.owners) {
          await vi.waitFor(() => expect(h.sms.sentTo(phone)).toEqual([text]), { timeout: 10_000 });
        }
      }
      // Nothing more arrives; nothing for an admin or a platform-made institute's owner.
      await new Promise((r) => setTimeout(r, 500));
      for (const d of due) {
        for (const phone of d.owners) expect(h.sms.sentTo(phone)).toHaveLength(1);
        expect(h.sms.sentTo(d.admin)).toEqual([]);
      }
      expect(h.sms.sentTo(made.owner)).toEqual([]);

      // Jantrik's own SMS, logged with its purpose (not in an institute's sms_logs).
      const phones = due.flatMap((d) => d.owners);
      await vi.waitFor(async () => expect(await smsLogs(phones)).toHaveLength(phones.length), {
        timeout: 10_000,
      });
      for (const row of await smsLogs(phones)) expect(row.status).toBe('SENT');
      expect(await claimsOf(due.map((d) => d.id))).toEqual(
        due.map((d) => ({ id: d.id, days: d.days })),
      );
    });
  });

  describe('the owner’s switches (PUT /plan/modules)', () => {
    let trial: { id: string; slug: string; owner: string; admin: string; teacher: string };
    let made: { owner: string };
    const switchAs = (token: string, module: string, enabled: unknown) =>
      http(h).put('/plan/modules').set(bearer(token)).send({ module, enabled });
    const modulesOf = async (token: string) =>
      ((await http(h).get('/me/context').set(bearer(token)).expect(200)).body as MeContext).modules
        .slice()
        .sort();

    beforeAll(async () => {
      // Self-serve with its trial 5 days off: never a reminder's day, never lapsed by a run.
      const t = await createTenant(h, { status: 'TRIAL', modules: ['ATTENDANCE'], bare: true });
      const owner = await addMember(h, t.id, { roles: ['OWNER'] });
      const admin = await addMember(h, t.id, { roles: ['ADMIN'] });
      const teacher = await addMember(h, t.id, { roles: ['TEACHER'] });
      await plan(t.id, addDays(testToday(), 5));
      await markSelfServe(t.id);
      trial = {
        id: t.id,
        slug: t.slug,
        owner: await login(owner.phone),
        admin: await login(admin.phone),
        teacher: await login(teacher.phone),
      };
      const m = await createTenant(h, { status: 'TRIAL', modules: ['ATTENDANCE'], bare: true });
      const mOwner = await addMember(h, m.id, { roles: ['OWNER'] });
      await plan(m.id, addDays(testToday(), 5));
      made = { owner: await login(mOwner.phone) };
    });

    it('GET /plan/trial says whether the institute signed itself up', async () => {
      const status = async (token: string) =>
        (await http(h).get('/plan/trial').set(bearer(token)).expect(200)).body as TrialStatus;
      expect(await status(trial.owner)).toEqual({
        selfServe: true,
        trial: { endsOn: addDays(testToday(), 5), daysLeft: expect.any(Number) },
      });
      expect((await status(made.owner)).selfServe).toBe(false);
    });

    it('switches one module at a time; the gated routes follow at once', async () => {
      await http(h).get('/fees/heads').set(bearer(trial.owner)).expect(403);
      const res = await switchAs(trial.owner, 'FEES', true).expect(200);
      expect(res.body as TrialModuleResult).toEqual({
        module: 'FEES',
        enabled: true,
        changed: true,
      });
      await http(h).get('/fees/heads').set(bearer(trial.owner)).expect(200);
      expect((await switchAs(trial.owner, 'EXAMS', true).expect(200)).body).toMatchObject({
        changed: true,
      });
      expect((await switchAs(trial.owner, 'ATTENDANCE', false).expect(200)).body).toMatchObject({
        changed: true,
      });
      expect(await modulesOf(trial.owner)).toEqual(['CORE', 'EXAMS', 'FEES']);
      // The same state again: nothing switched.
      expect((await switchAs(trial.owner, 'FEES', true).expect(200)).body).toEqual({
        module: 'FEES',
        enabled: true,
        changed: false,
      });
      // Fees off again: refused at once.
      expect((await switchAs(trial.owner, 'FEES', false).expect(200)).body).toEqual({
        module: 'FEES',
        enabled: false,
        changed: true,
      });
      await http(h).get('/fees/heads').set(bearer(trial.owner)).expect(403);
      expect(await modulesOf(trial.owner)).toEqual(['CORE', 'EXAMS']);
    });

    it('only the owner; one known module, never CORE, and a boolean', async () => {
      await switchAs(trial.admin, 'FEES', true).expect(403);
      await switchAs(trial.teacher, 'FEES', true).expect(403);
      for (const [module, enabled] of [
        ['CORE', true],
        ['NOPE', true],
        ['FEES', 'true'],
        ['FEES', null],
      ] as const) {
        await switchAs(trial.owner, module, enabled).expect(400);
      }
      await http(h).put('/plan/modules').set(bearer(trial.owner)).send({}).expect(400);
      // The old full list is refused.
      await http(h)
        .put('/plan/modules')
        .set(bearer(trial.owner))
        .send({ modules: ['FEES'] })
        .expect(400);
      expect(await modulesOf(trial.owner)).toEqual(['CORE', 'EXAMS']);
    });

    // The review of #214, round 2 (N4): an admin's exit in its notice period leaves the institute
    // in TRIAL, and the switch is refused while it is open. The exit is then cancelled, so the
    // lapse below finds the trial as before. The institute stays parked throughout (its trial 5
    // days off), and the lapse and the reminders skip an open exit anyway.
    it('refused while an admin’s exit is open; allowed again once it is cancelled', async () => {
      await p()
        .post(`/platform/institutes/${trial.id}/exits`)
        .send({
          confirmSlug: trial.slug,
          reason: 'The owner asked to leave',
          accessEndsOn: addDays(await dbToday(), 3),
        })
        .expect(201);
      try {
        const open = await switchAs(trial.owner, 'FEES', true).expect(409);
        expect(open.body).toMatchObject({ code: 'TRIAL_MODULES_CLOSED' });
      } finally {
        await p()
          .post(`/platform/institutes/${trial.id}/exits/cancel`)
          .send({ reason: 'The owner stays' })
          .expect(200);
      }
      expect(await modulesOf(trial.owner)).toEqual(['CORE', 'EXAMS']);
      // Cancelled: let in again (Exams is on already, so nothing is switched).
      expect((await switchAs(trial.owner, 'EXAMS', true).expect(200)).body).toEqual({
        module: 'EXAMS',
        enabled: true,
        changed: false,
      });
    });

    it('refused for a platform-made institute, a trial past its end, and a lapsed one', async () => {
      const closed = await switchAs(made.owner, 'FEES', true).expect(409);
      expect(closed.body).toMatchObject({ code: 'TRIAL_MODULES_CLOSED' });
      // Ended yesterday, not yet lapsed: refused.
      await awayFromMidnight();
      await plan(trial.id, addDays(await dbToday(), -1));
      const ended = await switchAs(trial.owner, 'FEES', true).expect(409);
      expect(ended.body).toMatchObject({ code: 'TRIAL_MODULES_CLOSED' });
      // Lapsed and read-only by the day's run: the read-only refusal comes first.
      expect((await trials.run()).failures).toBe(0);
      const readOnly = await switchAs(trial.owner, 'FEES', true).expect(403);
      expect(readOnly.body).toMatchObject({ code: 'INSTITUTE_READ_ONLY' });
      expect(await modulesOf(trial.owner)).toEqual(['CORE', 'EXAMS']);
    });
  });
});
