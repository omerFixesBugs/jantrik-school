import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  billingSubscriptionPayload,
  zeroModulePrices,
  type BillingSubscribeResult,
  type BillingView,
  type IsoDate,
  type MeContext,
  type PlatformPackage,
} from '@jantrik/shared';
import { PlatformTrialsService } from '../src/platform/platform-trials.js';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  type Harness,
} from './support/harness.js';
import { ownerClient, platform, platformAdminCookie } from './support/platform.js';

// Self-serve step 5a (docs/plans/self-serve-saas.md → "Part 4 as built: subscribing and the
// monthly invoices (5a)"): the owner's /billing through the Nest app. GET /billing (SS-5a.11), PUT
// /billing/subscription from a trial (SS-5a.3) and from a lapsed trial's read-only, the one write
// it allows (SS-5a.11), and the first invoice by days, issued with the choice itself (SS-5a.6,
// SS-5a.7; the 09:00 job then finds it). The database's own tests (billing-subscribe.test.ts) hold every rule;
// these hold the routes, the refusals' answers, the read-only exemption and the jobs' wiring.
//
// The real clock: the database counts the institute's day (read from it, never Node's). Only this
// file's institutes are checked. CI runs the db tests beside these, and a run bills or lapses
// every due institute it finds: every institute here is parked (a trial ending in 5 days, or a
// billing start after today) until just before its run. The list's prices are left as they are
// (0, or another file's): the offer is on sale through this file's own package, which is taken off
// sale at the end. Another file changing the list meanwhile moves the offer's version: a choice
// is tried again then (the routes' own refusal of a stale version is tested apart).

/** The package's one band: a month, whole paisa (the test's own price; none is in code). */
const BAND_PAISA = 50_000;

describe('self-serve step 5a: /billing', () => {
  let h: Harness;
  let cookie: string;
  let trials: PlatformTrialsService;
  let pkg: PlatformPackage;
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
  /** A platform admin's plan at no price, its trial ending on `trialEndsOn` (as today). */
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
  const asOwnerRole = async (id: string, sql: Parameters<typeof withTenant>[2]) => {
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
  const view = async (token: string) =>
    (await http(h).get('/billing').set(bearer(token)).expect(200)).body as BillingView;
  const put = (token: string, body: object) =>
    http(h).put('/billing/subscription').set(bearer(token)).send(body);
  /** The choice with the versions the page shows now; tried again if the list moved meanwhile. */
  const choose = async (token: string, choice: { packageId: string | null; modules: string[] }) => {
    for (let attempt = 1; ; attempt++) {
      const v = await view(token);
      const res = await put(
        token,
        billingSubscriptionPayload({
          ...choice,
          version: v.version,
          offerVersion: v.offer?.version ?? '0'.repeat(32),
        }),
      );
      if (res.status === 409 && res.body.code === 'BILLING_CHANGED' && attempt < 3) continue;
      return res;
    }
  };
  const modulesOf = async (token: string) =>
    ((await http(h).get('/me/context').set(bearer(token)).expect(200)).body as MeContext).modules
      .slice()
      .sort();
  const platformLogs = async (id: string, action: string) => {
    const owner = ownerClient();
    try {
      return await owner.platformAuditLog.findMany({
        where: { targetTenantId: id, action },
        orderBy: { createdAt: 'asc' },
      });
    } finally {
      await owner.$disconnect();
    }
  };
  /** The last day of `day`'s month, and the days from `day` to it. */
  const restOfMonth = (day: IsoDate) => {
    const [y, m, d] = day.split('-').map(Number) as [number, number, number];
    const monthDays = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return {
      end: `${day.slice(0, 8)}${String(monthDays).padStart(2, '0')}`,
      days: monthDays - d + 1,
      monthDays,
    };
  };

  beforeAll(async () => {
    h = await createHarness();
    cookie = await platformAdminCookie(h);
    trials = h.app.get(PlatformTrialsService);
    pkg = (
      await p()
        .post('/platform/packages')
        .send({
          nameBn: 'বিলিং পরীক্ষা',
          nameEn: `Billing ${randomUUID().slice(0, 8)}`,
          modules: ['ATTENDANCE'],
          bands: [{ upToStudents: null, pricePaisa: BAND_PAISA }],
          onSale: true,
        })
        .expect(201)
    ).body as PlatformPackage;
  });

  afterAll(async () => {
    // Off sale again for the other test files (a package is never deleted).
    const list = (await p().get('/platform/packages').expect(200)).body as PlatformPackage[];
    const mine = list.find((x) => x.id === pkg.id)!;
    await p()
      .put(`/platform/packages/${mine.id}`)
      .send({
        nameBn: mine.nameBn,
        nameEn: mine.nameEn,
        modules: mine.modules,
        bands: mine.bands,
        onSale: false,
        updatedAt: mine.updatedAt,
      })
      .expect(200);
    await h.close();
  });

  it('a platform-made institute: closed, no offer, nothing to choose; staff are refused', async () => {
    const t = await createTenant(h, { modules: ['ATTENDANCE'] });
    const owner = await login((await addMember(h, t.id, { roles: ['OWNER'] })).phone);
    const admin = await login((await addMember(h, t.id, { roles: ['ADMIN'] })).phone);
    const v = await view(owner);
    expect(v).toMatchObject({ selfServe: false, state: 'closed', offer: null, plan: null });
    expect(
      ((await http(h).get('/me/context').set(bearer(owner)).expect(200)).body as MeContext)
        .selfServe,
    ).toBe(false);
    const closed = await put(owner, {
      packageId: null,
      modules: [],
      version: v.version,
      offerVersion: '0'.repeat(32),
    }).expect(409);
    expect(closed.body).toMatchObject({ code: 'BILLING_CLOSED' });
    await http(h).get('/billing').set(bearer(admin)).expect(403);
    await put(admin, {
      packageId: null,
      modules: [],
      version: v.version,
      offerVersion: v.version,
    }).expect(403);
  });

  describe('from a trial', () => {
    let trial: { id: string; owner: string; admin: string; endsOn: IsoDate };

    beforeAll(async () => {
      // Self-serve with its trial 5 days off: never lapsed by a run, and once subscribed its billing
      // starts after the trial (parked for every run).
      const t = await createTenant(h, { status: 'TRIAL', modules: ['ATTENDANCE'], bare: true });
      const owner = await addMember(h, t.id, { roles: ['OWNER'] });
      const admin = await addMember(h, t.id, { roles: ['ADMIN'] });
      await awayFromMidnight();
      const endsOn = addDays(await dbToday(), 5);
      await plan(t.id, endsOn);
      await markSelfServe(t.id);
      trial = {
        id: t.id,
        owner: await login(owner.phone),
        admin: await login(admin.phone),
        endsOn,
      };
    });

    it('GET /billing: the trial, the offer with this file’s package, the modules on', async () => {
      const v = await view(trial.owner);
      expect(v).toMatchObject({
        selfServe: true,
        state: 'trial',
        status: 'TRIAL',
        trialEndsOn: trial.endsOn,
        billingStartsOn: null,
        activeStudents: 0,
        modulesOn: ['ATTENDANCE'],
        pricesFrom: 'list',
        nextInvoiceOn: null,
        invoices: [],
        // Nothing billed yet (SS-5a.14): no paid setting, no removal notice.
        paid: null,
      });
      expect(v.version).toMatch(/^[0-9a-f]{32}$/);
      expect(v.offer).toMatchObject({
        onSale: true,
        version: expect.stringMatching(/^[0-9a-f]{32}$/),
      });
      expect(v.offer!.packages.find((x) => x.id === pkg.id)).toMatchObject({
        nameEn: pkg.nameEn,
        modules: ['ATTENDANCE'],
        bands: [{ upToStudents: null, pricePaisa: BAND_PAISA }],
      });
      expect(
        ((await http(h).get('/me/context').set(bearer(trial.owner)).expect(200)).body as MeContext)
          .selfServe,
      ).toBe(true);
    });

    it('refuses staff, a stale version, a bad choice, and CORE or an unknown key', async () => {
      const v = await view(trial.owner);
      const ok = {
        packageId: null,
        modules: ['FEES'],
        version: v.version,
        offerVersion: v.offer!.version,
      };
      await http(h).get('/billing').set(bearer(trial.admin)).expect(403);
      await put(trial.admin, ok).expect(403);
      const stale = await put(trial.owner, { ...ok, version: '0'.repeat(32) }).expect(409);
      expect(stale.body).toMatchObject({ code: 'BILLING_CHANGED' });
      const staleOffer = await put(trial.owner, { ...ok, offerVersion: '0'.repeat(32) }).expect(
        409,
      );
      expect(staleOffer.body).toMatchObject({ code: 'BILLING_CHANGED' });
      const notListed = await put(trial.owner, { ...ok, packageId: randomUUID() }).expect(400);
      expect(notListed.body).toMatchObject({ code: 'BILLING_BAD_CHOICE' });
      for (const modules of [['CORE'], ['NOPE'], ['FEES', 'FEES']]) {
        await put(trial.owner, { ...ok, modules }).expect(400);
      }
      await put(trial.owner, { ...ok, cycle: 'YEARLY' }).expect(400);
      await put(trial.owner, {}).expect(400);
      expect((await view(trial.owner)).state).toBe('trial');
    });

    it('subscribes: ACTIVE at once, billed from the day after the trial, modules as chosen', async () => {
      const res = await choose(trial.owner, { packageId: null, modules: ['FEES'] });
      expect(res.status).toBe(200);
      expect(res.body as BillingSubscribeResult).toEqual({
        status: 'ACTIVE',
        billingStartsOn: addDays(trial.endsOn, 1),
        modulesChanged: true,
        firstInvoiceIssued: false,
      });
      // The modules cache dropped at once: Attendance off, Fees on.
      expect(await modulesOf(trial.owner)).toEqual(['CORE', 'FEES']);
      await http(h).get('/fees/heads').set(bearer(trial.owner)).expect(200);
      const v = await view(trial.owner);
      expect(v).toMatchObject({
        state: 'active',
        status: 'ACTIVE',
        billingStartsOn: addDays(trial.endsOn, 1),
        modulesOn: ['FEES'],
        pricesFrom: 'own',
        nextInvoiceOn: addDays(trial.endsOn, 1),
        invoices: [],
        plan: { name: 'Build your own', pricing: 'PER_STUDENT', cycle: 'MONTHLY', package: null },
      });
      const [activate] = await platformLogs(trial.id, 'INSTITUTE_ACTIVATE');
      expect(activate).toMatchObject({ actor: 'SYSTEM' });
      expect(activate!.details).toMatchObject({
        from: 'TRIAL',
        to: 'ACTIVE',
        cause: 'BILLING_SUBSCRIBE',
      });
    });

    it('an ACTIVE subscriber changes to a package; its billing start stays', async () => {
      const res = await choose(trial.owner, { packageId: pkg.id, modules: [] });
      expect(res.status).toBe(200);
      expect(res.body as BillingSubscribeResult).toMatchObject({
        status: 'ACTIVE',
        billingStartsOn: addDays(trial.endsOn, 1),
        modulesChanged: true,
      });
      expect(await modulesOf(trial.owner)).toEqual(['ATTENDANCE', 'CORE']);
      const v = await view(trial.owner);
      expect(v.plan).toMatchObject({
        name: pkg.nameEn,
        pricing: 'PACKAGE',
        package: { id: pkg.id, modules: ['ATTENDANCE'], onSale: true },
      });
      expect(v.plan!.package!.bands).toEqual([{ upToStudents: null, pricePaisa: BAND_PAISA }]);
    });
  });

  describe('from a lapsed trial’s read-only', () => {
    let lapsed: { id: string; owner: string; teacher: string };

    beforeAll(async () => {
      const t = await createTenant(h, { status: 'TRIAL', modules: ['ATTENDANCE'], bare: true });
      const owner = await addMember(h, t.id, { roles: ['OWNER'] });
      const teacher = await addMember(h, t.id, { roles: ['TEACHER'] });
      await plan(t.id, addDays(await dbToday(), 5)); // parked
      await markSelfServe(t.id);
      lapsed = { id: t.id, owner: await login(owner.phone), teacher: await login(teacher.phone) };
      // Ended two days ago: the day's run lapses it and makes it read-only.
      await awayFromMidnight();
      await plan(t.id, addDays(await dbToday(), -2));
      expect((await trials.run()).failures).toBe(0);
    });

    it('reads as lapsed; every other write is still refused', async () => {
      const v = await view(lapsed.owner);
      expect(v).toMatchObject({ state: 'lapsed', status: 'ARCHIVED', invoices: [] });
      const other = await http(h)
        .post('/plan/module-requests')
        .set(bearer(lapsed.owner))
        .send({ module: 'FEES' })
        .expect(403);
      expect(other.body).toMatchObject({ code: 'INSTITUTE_READ_ONLY' });
      // Staff were signed out by the move to read-only.
      await http(h)
        .get('/billing')
        .set(bearer(lapsed.teacher))
        .expect((r) => expect([401, 403]).toContain(r.status));
    });

    it('subscribes: billed from today; the first invoice issued with the choice, by days', async () => {
      await awayFromMidnight();
      const today = await dbToday();
      const res = await choose(lapsed.owner, { packageId: pkg.id, modules: [] });
      expect(res.status).toBe(200);
      expect(res.body as BillingSubscribeResult).toEqual({
        status: 'ARCHIVED',
        billingStartsOn: today,
        modulesChanged: false,
        firstInvoiceIssued: true,
      });
      // Issued in the choice's own transaction, as the sweep issues it.
      const issued = await platformLogs(lapsed.id, 'INVOICE_ISSUE');
      expect(issued.map((r) => [r.actor, (r.details as { cause?: string }).cause])).toEqual([
        ['SYSTEM', 'FIRST_INVOICE'],
      ]);

      // The page after it shows it at once: from today to the month's end, by days.
      const { end, days, monthDays } = restOfMonth(today);
      const shown = (await view(lapsed.owner)).invoices;
      // The 09:00 run finds it there and issues nothing more.
      expect((await trials.run()).failures).toBe(0);
      expect(await dbToday()).toBe(today);
      expect((await platformLogs(lapsed.id, 'INVOICE_ISSUE')).length).toBe(1);
      const v = await view(lapsed.owner);
      expect(v.invoices).toEqual(shown);
      expect(v).toMatchObject({
        state: 'waiting',
        status: 'ARCHIVED',
        billingStartsOn: today,
        nextInvoiceOn: null,
        // What this month was billed at (SS-5a.14): the package and its module.
        paid: { packageId: pkg.id, modules: ['ATTENDANCE'] },
      });
      expect(v.invoices).toEqual([
        {
          id: expect.any(String),
          periodStart: today,
          periodEnd: end,
          issuedOn: today,
          dueOn: addDays(today, 10),
          status: 'ISSUED',
          totalPaisa: Math.round((BAND_PAISA * days) / monthDays),
          paidPaisa: 0,
          // What the owner writes as bKash's reference (self-serve step 5b, SS-5b.15).
          reference: expect.stringMatching(/^J[0-9A-F]{8}$/),
        },
      ]);
    });

    it('waits for its payment: a second choice is refused; still read-only', async () => {
      const again = await choose(lapsed.owner, { packageId: null, modules: ['FEES'] });
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({ code: 'BILLING_CLOSED' });
      const other = await http(h)
        .put('/plan/modules')
        .set(bearer(lapsed.owner))
        .send({ module: 'FEES', enabled: true })
        .expect(403);
      expect(other.body).toMatchObject({ code: 'INSTITUTE_READ_ONLY' });
      expect((await view(lapsed.owner)).status).toBe('ARCHIVED');
    });

    // The review of #215, round 2 (S1, the addendum): GET /billing offers the paid package back
    // as it was paid, and promises a free way back, only while every change to the priced setting
    // since the month was settled is the owner's own, as the database decides the restore.
    it('what this month paid for: offered back as paid until a platform admin’s change since; then no copy and no promise', async () => {
      expect((await view(lapsed.owner)).paid).toEqual({
        packageId: pkg.id,
        package: {
          id: pkg.id,
          nameBn: pkg.nameBn,
          nameEn: pkg.nameEn,
          modules: ['ATTENDANCE'],
          bands: [{ upToStudents: null, pricePaisa: BAND_PAISA }],
        },
        modules: ['ATTENDANCE'],
        backFree: true,
      });
      // A platform admin's change after the settlement, as its definers record one (the setting
      // itself as it is: only who made it matters here; billing-subscribe.test.ts holds the rest).
      await asOwnerRole(
        lapsed.id,
        (tx) => tx.$executeRaw`
          INSERT INTO tenant_billing_settings (id, tenant_id, effective_at, setting, actor)
          SELECT gen_random_uuid(), s.tenant_id, clock_timestamp(), s.setting, 'ADMIN'
          FROM tenant_billing_settings s WHERE s.tenant_id = ${lapsed.id}::uuid
          ORDER BY s.effective_at DESC LIMIT 1`,
      );
      expect((await view(lapsed.owner)).paid).toEqual({
        packageId: pkg.id,
        package: null,
        modules: ['ATTENDANCE'],
        backFree: false,
      });
    });
  });

  it('the exemption is the lapsed trial’s only: read-only by an admin’s exit or UNPAID refuses it', async () => {
    const t = await createTenant(h, { status: 'TRIAL', modules: ['ATTENDANCE'], bare: true });
    const owner = await login((await addMember(h, t.id, { roles: ['OWNER'] })).phone);
    await plan(t.id, addDays(await dbToday(), 5)); // parked
    await markSelfServe(t.id);
    const before = await view(owner);
    // An admin's exit whose access ends today: read-only at once.
    await awayFromMidnight();
    await p()
      .post(`/platform/institutes/${t.id}/exits`)
      .send({
        confirmSlug: t.slug,
        reason: 'The owner asked to leave',
        accessEndsOn: await dbToday(),
      })
      .expect(201);
    const body = {
      packageId: null,
      modules: [],
      version: before.version,
      offerVersion: before.offer!.version,
    };
    const admin = await put(owner, body).expect(403);
    expect(admin.body).toMatchObject({ code: 'INSTITUTE_READ_ONLY' });
    expect(await view(owner)).toMatchObject({ state: 'closed', status: 'ARCHIVED', offer: null });
    // The same exit as UNPAID's (5c records those): refused too.
    await asOwnerRole(
      t.id,
      (tx) => tx.$executeRaw`UPDATE tenant_exits SET kind = 'UNPAID', requested_by = NULL
                             WHERE institute_id = ${t.id}::uuid AND cancelled_at IS NULL`,
    );
    const unpaid = await put(owner, body).expect(403);
    expect(unpaid.body).toMatchObject({ code: 'INSTITUTE_READ_ONLY' });
    expect((await view(owner)).state).toBe('closed');
  });

  // Self-serve step 5a-2 (SS-5a2.7): the count the page shows (and estimates with) is the one the
  // next invoice will bill: the average daily count over the month before its first day
  // (billing_advance_students); until the daily job has recorded a day, the students active now.
  it('GET /billing counts the students as the next invoice will: the average daily count of the month before it (5a-2)', async () => {
    const t = await createTenant(h, { status: 'TRIAL', bare: true });
    const owner = await login((await addMember(h, t.id, { roles: ['OWNER'] })).phone);
    await awayFromMidnight();
    const today = await dbToday();
    await plan(t.id, addDays(today, 5)); // parked: its first invoice from the day after
    await markSelfServe(t.id);
    await asOwnerRole(
      t.id,
      (tx) => tx.$executeRaw`
        INSERT INTO students (id, tenant_id, student_code, name_en)
        SELECT gen_random_uuid(), ${t.id}::uuid, 'S-' || n, 'Student ' || n
        FROM generate_series(1, 3) AS n`,
    );
    expect((await view(owner)).activeStudents).toBe(3);
    // The days the job recorded, 20 each to yesterday: the window (to the trial's end) carries
    // yesterday's count on.
    await asOwnerRole(
      t.id,
      (tx) => tx.$executeRaw`
        INSERT INTO tenant_student_days (id, tenant_id, day, kind, active_students)
        SELECT gen_random_uuid(), ${t.id}::uuid, d::date, 'SAMPLE', 20
        FROM generate_series(${addDays(today, -40)}::date, ${addDays(today, -1)}::date,
                             interval '1 day') AS d`,
    );
    expect((await view(owner)).activeStudents).toBe(20);
  });
});
