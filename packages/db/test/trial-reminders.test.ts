import { zeroModulePrices } from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  findOrCreateUser,
  withContext,
  withPlatformSession,
  withTenant,
  type PrismaClient,
  type TenantTx,
} from '../src/index.js';
import {
  appClient,
  asKiosk,
  createTenant,
  newPlatformSession,
  ownerClient,
  platformClient,
  randomPhone,
  setSignedContext,
  withTenantAt,
} from './helpers.js';

// Self-serve step 4b (docs/plans/self-serve-saas.md → "Part 3 as built: reminders and switching
// modules (4b)"): the reminders' claims, platform_system_trial_reminders() (SS-4b.1, SS-4b.3), and
// trial_set_module() with trial_module_platform_audit() (SS-4b.6).
//
// A claim acts on every due institute in the database, and CI runs this file beside the API's
// tests on one database that is never wiped (the API's trial job commits claims). So no institute
// of this file is committed due, but for the one of the two-runs test (no owner, so no SMS
// anywhere, and parked right after): each is committed platform-made, or with its trial end far
// off or none, and made due only inside a transaction that is rolled back. Every count below is of
// this file's institutes, never of everything a run returned.

const DENIED = /permission denied/i;
const ROLLBACK = new Error('rolled back on purpose');
const plus = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

interface Reminder {
  tenantId: string;
  name: string;
  locale: string;
  trialEndsOn: string;
  daysLeft: number;
  phones: string[];
}
interface Claimed {
  reminders: Reminder[];
}
interface Switched {
  module: string;
  enabled: boolean;
  changed: boolean;
}

describe('self-serve step 4b: trial reminders and switching modules in the trial', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let platform: PrismaClient;
  let session: { adminId: string; tokenHash: string };
  /** Institutes this file committed self-serve with a trial end: parked (no trial end) at the end. */
  const parked: string[] = [];

  /** One transaction, always rolled back; returns what `fn` returned. */
  const rolledBack = async <T>(client: PrismaClient, fn: (tx: TenantTx) => Promise<T>) => {
    let result: { value: T } | undefined;
    await client
      .$transaction(async (tx) => {
        result = { value: await fn(tx as unknown as TenantTx) };
        throw ROLLBACK;
      })
      .catch((error: unknown) => {
        if (error !== ROLLBACK) throw error;
      });
    return result!.value;
  };
  /** Today in Asia/Dhaka as the database counts it (every test institute is in Dhaka). */
  const todayIn = async (tx: TenantTx | PrismaClient) => {
    const [row] = await tx.$queryRaw<{ d: string }[]>`
      SELECT ((now() AT TIME ZONE 'Asia/Dhaka')::date)::text AS d`;
    return row!.d;
  };
  /** As jantrik_platform (the platform functions' owner), with the test admin's session. */
  const asPlatformRole = async (tx: TenantTx) => {
    await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
    await tx.$executeRaw`SELECT set_config('app.platform_session', ${session.tokenHash}, true)`;
  };
  /** Back to the owner role in an institute's signed context, as withTenant does. */
  const asOwner = async (tx: TenantTx, tenantId: string) => {
    await tx.$executeRaw`SET LOCAL ROLE NONE`;
    await setSignedContext(tx, { tenantId });
  };
  /** Self-serve, as step 6's sign-up will mark it (the owner role here: no login role may). */
  const markSelfServe = async (tx: TenantTx, tenantId: string) => {
    await asOwner(tx, tenantId);
    await tx.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE id = ${tenantId}::uuid`;
  };
  /** A plan with this trial end (an admin's plan save), in the caller's transaction. */
  const planIn = async (tx: TenantTx, tenantId: string, trialEndsOn: string | null) => {
    await asPlatformRole(tx);
    await tx.$executeRaw`SELECT platform_set_plan(${tenantId}::uuid, 'Standard', 'PER_STUDENT',
      ${JSON.stringify(zeroModulePrices())}::jsonb, 0::int, 0::int, NULL::uuid,
      NULL::timestamptz, 'MONTHLY', 0::int, 10::int, ${trialEndsOn}::date, NULL::date,
      '127.0.0.1')`;
  };
  /** The day's claim, as the trial job makes it: no platform session (the caller's role). */
  const remindIn = async (tx: TenantTx) => {
    await tx.$executeRaw`SELECT set_config('app.platform_session', '', true)`;
    const [row] = await tx.$queryRaw<
      { v: Claimed }[]
    >`SELECT platform_system_trial_reminders() AS v`;
    return row!.v;
  };
  /** The claim in an owner transaction: as jantrik_platform first. */
  const remindAsPlatform = async (tx: TenantTx) => {
    await asPlatformRole(tx);
    return remindIn(tx);
  };
  /** What a run claimed of `ids`, in the run's order. */
  const mine = (run: Claimed, ids: string[]) =>
    run.reminders.filter((r) => ids.includes(r.tenantId));
  const trialSchool = async (overrides: Parameters<typeof createTenant>[1] = {}) =>
    (await createTenant(app, { status: 'TRIAL', ...overrides })).id;
  /** A member of the institute, with a staff profile holding `phone` unless it is null. */
  const memberOf = async (
    tenantId: string,
    role: 'OWNER' | 'ADMIN' | 'TEACHER',
    {
      status = 'ACTIVE',
      phone = randomPhone(),
    }: { status?: 'ACTIVE' | 'DISABLED'; phone?: string | null } = {},
  ) =>
    withTenant(app, tenantId, async (tx) => {
      const userId = await findOrCreateUser(tx, randomPhone(), `A ${role}`);
      await tx.membership.create({ data: { tenantId, userId, role, status } });
      if (phone !== null) {
        await tx.staffProfile.create({ data: { tenantId, userId, name: `A ${role}`, phone } });
      }
      return { userId, phone };
    });

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    platform = platformClient();
    session = await newPlatformSession(owner);
  });

  afterAll(async () => {
    for (const id of parked) {
      await withTenant(
        owner,
        id,
        (tx) =>
          tx.$executeRaw`UPDATE tenant_subscriptions SET trial_ends_on = NULL
          WHERE tenant_id = ${id}::uuid`,
      );
    }
    await Promise.all([app.$disconnect(), owner.$disconnect(), platform.$disconnect()]);
  });

  // ─────────────────────────── The claims (SS-4b.1, SS-4b.3) ───────────────────────────

  it('claims self-serve trials 7, 3, 1 and 0 days from their end once, with the active owners’ phones', async () => {
    // Committed platform-made with no plan: no run of another file finds any of them.
    const ids = {
      seven: await trialSchool({ name: 'শাপলা স্কুল' }),
      three: await trialSchool({ defaultLocale: 'en' }),
      one: await trialSchool(),
      lastDay: await trialSchool(),
      two: await trialSchool(),
      eight: await trialSchool(),
      ended: await trialSchool(),
      platformMade: await trialSchool(),
      active: await trialSchool({ status: 'ACTIVE' }),
      suspended: await trialSchool(),
      openExit: await trialSchool(),
      noTrialEnd: await trialSchool(),
    };
    const all = Object.values(ids);
    // The owners: the ACTIVE ones with a staff profile get the SMS, nobody else.
    const a = await memberOf(ids.seven, 'OWNER');
    const b = await memberOf(ids.seven, 'OWNER');
    await memberOf(ids.seven, 'OWNER', { status: 'DISABLED' });
    await memberOf(ids.seven, 'OWNER', { phone: null });
    await memberOf(ids.seven, 'ADMIN');
    await memberOf(ids.seven, 'TEACHER');
    const last = await memberOf(ids.lastDay, 'OWNER');
    await memberOf(ids.platformMade, 'OWNER');
    const seen = await rolledBack(owner, async (tx) => {
      const today = await todayIn(tx);
      for (const [name, id] of Object.entries(ids)) {
        if (name !== 'platformMade') await markSelfServe(tx, id);
      }
      await planIn(tx, ids.seven, plus(today, 7));
      await planIn(tx, ids.three, plus(today, 3));
      await planIn(tx, ids.one, plus(today, 1));
      await planIn(tx, ids.lastDay, today);
      await planIn(tx, ids.two, plus(today, 2));
      await planIn(tx, ids.eight, plus(today, 8));
      await planIn(tx, ids.ended, plus(today, -1));
      await planIn(tx, ids.platformMade, plus(today, 7));
      await planIn(tx, ids.active, plus(today, 7));
      await planIn(tx, ids.suspended, plus(today, 7));
      await tx.$queryRaw`SELECT platform_set_institute_status(${ids.suspended}::uuid, 'SUSPEND',
        'a test suspension', NULL)`;
      await planIn(tx, ids.openExit, plus(today, 7));
      const [slug] = await tx.$queryRaw<{ slug: string }[]>`
        SELECT slug FROM tenants WHERE id = ${ids.openExit}::uuid`;
      await tx.$queryRaw`SELECT platform_record_exit(${ids.openExit}::uuid, ${slug!.slug},
        'leaving anyway', ${plus(today, 7)}::date, ${plus(today, 14)}::date, NULL, NULL,
        '127.0.0.1')`;
      await planIn(tx, ids.noTrialEnd, null);
      const first = await remindAsPlatform(tx);
      // A second run, a retry or another instance the same day: nothing.
      const second = await remindAsPlatform(tx);
      // A moved trial end is a new claim: its reminders go again.
      await planIn(tx, ids.three, plus(today, 7));
      const third = await remindAsPlatform(tx);
      const claims = await tx.$queryRaw<
        { institute_id: string; trial_ends_on: string; days_left: number }[]
      >`
        SELECT institute_id::text, trial_ends_on::text, days_left FROM platform_trial_reminders
        WHERE institute_id = ANY (${all}::uuid[]) ORDER BY trial_ends_on, days_left, institute_id`;
      return { today, first, second, third, claims };
    });
    const { today } = seen;
    expect(mine(seen.first, all)).toEqual([
      {
        tenantId: ids.seven,
        name: 'শাপলা স্কুল',
        locale: 'bn',
        trialEndsOn: plus(today, 7),
        daysLeft: 7,
        phones: [a.phone, b.phone].sort(),
      },
      {
        tenantId: ids.three,
        name: 'Test Institute',
        locale: 'en',
        trialEndsOn: plus(today, 3),
        daysLeft: 3,
        phones: [],
      },
      {
        tenantId: ids.one,
        name: 'Test Institute',
        locale: 'bn',
        trialEndsOn: plus(today, 1),
        daysLeft: 1,
        phones: [],
      },
      {
        tenantId: ids.lastDay,
        name: 'Test Institute',
        locale: 'bn',
        trialEndsOn: today,
        daysLeft: 0,
        phones: [last.phone],
      },
    ]);
    expect(mine(seen.second, all)).toEqual([]);
    expect(mine(seen.third, all)).toEqual([
      expect.objectContaining({ tenantId: ids.three, trialEndsOn: plus(today, 7), daysLeft: 7 }),
    ]);
    // One transaction's claims share created_at; listed by the trial end here.
    expect(seen.claims).toEqual([
      { institute_id: ids.lastDay, trial_ends_on: today, days_left: 0 },
      { institute_id: ids.one, trial_ends_on: plus(today, 1), days_left: 1 },
      { institute_id: ids.three, trial_ends_on: plus(today, 3), days_left: 3 },
      ...[
        { institute_id: ids.seven, trial_ends_on: plus(today, 7), days_left: 7 },
        { institute_id: ids.three, trial_ends_on: plus(today, 7), days_left: 7 },
      ].sort((x, y) => (x.institute_id < y.institute_id ? -1 : 1)),
    ]);
  });

  it('two runs at once: the second waits for the first’s claims and then claims nothing of them', async () => {
    // No owner: a claim of it committed here sends no SMS anywhere. Committed self-serve with its
    // trial in 10 days: parked.
    const id = await trialSchool();
    const today = await todayIn(owner);
    await owner.$transaction(async (tx) => {
      await markSelfServe(tx as unknown as TenantTx, id);
      await planIn(tx as unknown as TenantTx, id, plus(today, 10));
    });
    parked.push(id);
    const claimsOf = async (days: number) => {
      const [row] = await owner.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM platform_trial_reminders
        WHERE institute_id = ${id}::uuid AND days_left = ${days}::int`;
      return row!.n;
    };
    // Another file's committed run (the API's trial job) may claim a key first while it is due;
    // then the next key.
    for (const days of [7, 3, 1, 0]) {
      // Due from now, committed: both runs must see it.
      await withTenant(
        owner,
        id,
        (tx) =>
          tx.$executeRaw`UPDATE tenant_subscriptions SET trial_ends_on = ${plus(today, days)}::date
          WHERE tenant_id = ${id}::uuid`,
      );
      let release!: (commit: boolean) => void;
      const gate = new Promise<boolean>((r) => (release = r));
      let ran!: (v: { pid: number; run: Claimed }) => void;
      const firstRan = new Promise<{ pid: number; run: Claimed }>((r) => (ran = r));
      const first = platform
        .$transaction(
          async (raw) => {
            const tx = raw as unknown as TenantTx;
            const [me] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
            ran({ pid: me!.pid, run: await remindIn(tx) });
            if (!(await gate)) throw ROLLBACK;
          },
          { timeout: 30_000 },
        )
        .catch((error: unknown) => {
          if (error !== ROLLBACK) throw error;
        });
      const { pid: firstPid, run } = await Promise.race([
        firstRan,
        first.then(() => {
          throw new Error('the first run ended before it claimed');
        }),
      ]);
      if (!mine(run, [id]).length) {
        release(false);
        await first;
        continue;
      }
      // Committed only if it claimed nothing but this institute (another file's due institutes
      // keep their reminders); else rolled back, and then the second run claims it.
      const commit = run.reminders.every((r) => r.tenantId === id);
      let started!: (pid: number) => void;
      const secondStarted = new Promise<number>((r) => (started = r));
      const second = rolledBack(owner, async (tx) => {
        await asPlatformRole(tx);
        const [me] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        started(me!.pid);
        return remindIn(tx);
      });
      const pid = await secondStarted;
      // Waiting for the first run: on it, or on another file's run that itself waits for it.
      for (let i = 0; ; i++) {
        const [w] = await owner.$queryRaw<{ waiting: boolean }[]>`
          SELECT ${firstPid}::int = ANY (pg_blocking_pids(${pid}::int))
            OR EXISTS (SELECT 1 FROM unnest(pg_blocking_pids(${pid}::int)) AS b(p)
                       WHERE ${firstPid}::int = ANY (pg_blocking_pids(b.p))) AS waiting`;
        if (w!.waiting) break;
        if (i > 200) throw new Error('the second run never waited for the first');
        await new Promise((r) => setTimeout(r, 25));
      }
      release(commit);
      await first;
      const result = await second;
      if (commit) {
        expect(mine(result, [id])).toEqual([]);
        expect(await claimsOf(days)).toBe(1);
      } else {
        expect(mine(result, [id])).toEqual([
          expect.objectContaining({ tenantId: id, daysLeft: days }),
        ]);
        expect(await claimsOf(days)).toBe(0);
      }
      return;
    }
    throw new Error('another run claimed every key of today first');
  });

  it('needs no session, but only the platform login may run it, and only under READ COMMITTED', async () => {
    const res = await rolledBack(platform, async (tx) => {
      const [none] = await tx.$queryRaw<{ s: string | null }[]>`
        SELECT current_setting('app.platform_session', true) AS s`;
      expect(none!.s ?? '').toBe('');
      const [row] = await tx.$queryRaw<{ v: Claimed }[]>`
        SELECT platform_system_trial_reminders() AS v`;
      return row!.v;
    });
    expect(res).toEqual({ reminders: expect.any(Array) });
    await expect(app.$queryRaw`SELECT platform_system_trial_reminders()`).rejects.toThrow(DENIED);
    const [grants] = await owner.$queryRaw<{ who: string[] }[]>`
      SELECT ARRAY(SELECT r FROM unnest(ARRAY['public', 'jantrik_app', 'jantrik_platform_app',
                                              'jantrik_login_app', 'jantrik_ingest_app']) AS r
                   WHERE has_function_privilege(r, 'platform_system_trial_reminders()', 'EXECUTE')
                   ORDER BY 1) AS who`;
    expect(grants!.who).toEqual(['jantrik_platform_app']);
    for (const isolationLevel of ['RepeatableRead', 'Serializable'] as const) {
      await expect(
        platform.$transaction((tx) => tx.$queryRaw`SELECT platform_system_trial_reminders()`, {
          isolationLevel,
        }),
        isolationLevel,
      ).rejects.toThrow(/PLATFORM_READ_COMMITTED/);
    }
    // The claims: the platform functions' owner reads and inserts them; nobody changes or deletes
    // one, and no login reads them.
    const table = await owner.$queryRaw<{ grantee: string; privilege_type: string }[]>`
      SELECT grantee, privilege_type FROM information_schema.table_privileges
      WHERE table_name = 'platform_trial_reminders' AND grantee <> 'jantrik_owner'
      ORDER BY 1, 2`;
    expect(table).toEqual([
      { grantee: 'jantrik_platform', privilege_type: 'INSERT' },
      { grantee: 'jantrik_platform', privilege_type: 'SELECT' },
    ]);
    await expect(app.$queryRaw`SELECT 1 FROM platform_trial_reminders`).rejects.toThrow(DENIED);
    await expect(platform.$queryRaw`SELECT 1 FROM platform_trial_reminders`).rejects.toThrow(
      DENIED,
    );
  });

  // ─────────────────────────── Switching modules in the trial (SS-4b.6) ───────────────────────────

  /** The institute's module rows, in module_key's order (as the owner role). */
  const modulesOf = (tenantId: string) =>
    withTenant(
      owner,
      tenantId,
      (tx) =>
        tx.$queryRaw<{ key: string; enabled: boolean; since: boolean; updated_at: Date }[]>`
        SELECT module_key::text AS key, enabled, enabled_at IS NOT NULL AS since, updated_at
        FROM tenant_modules ORDER BY module_key`,
    );
  const onKeys = (rows: { key: string; enabled: boolean }[]) =>
    rows.filter((r) => r.enabled).map((r) => r.key);
  const switchSql = (tx: TenantTx, module: string | null, enabled: boolean | null) =>
    tx.$queryRaw<
      { v: Switched }[]
    >`SELECT trial_set_module(${module}::text, ${enabled}::boolean) AS v`;
  /** The switch through the app's login, in the person's signed context at the institute. */
  const switchAs = async (tenantId: string, userId: string, module: string, enabled: boolean) => {
    const [row] = await withContext(app, { tenantId, userId }, (tx) =>
      switchSql(tx, module, enabled),
    );
    return row!.v;
  };
  /**
   * A self-serve institute in its trial (committed: its trial ends in 5 days, never a reminder's
   * day, so no run of another file reminds it; parked at the end), Attendance on, with an owner.
   */
  const liveTrial = async () => {
    const id = await trialSchool({ modules: ['ATTENDANCE'] });
    const today = await todayIn(owner);
    await owner.$transaction(async (tx) => {
      await markSelfServe(tx as unknown as TenantTx, id);
      await planIn(tx as unknown as TenantTx, id, plus(today, 5));
    });
    parked.push(id);
    const { userId } = await memberOf(id, 'OWNER');
    return { id, ownerId: userId };
  };
  /** The institute's audit rows of its modules, in no order (as the owner role). */
  const ownAudit = (tenantId: string) =>
    withTenant(
      owner,
      tenantId,
      (tx) =>
        tx.$queryRaw<
          {
            actor_user_id: string;
            entity_id: string;
            action: string;
            old_values: unknown;
            new_values: unknown;
          }[]
        >`
        SELECT actor_user_id::text, entity_id::text, action::text, old_values, new_values
        FROM audit_logs WHERE entity = 'tenant_module'`,
    );
  /** The platform's audit rows of the institute's modules, in no order. */
  const platformAudit = (tenantId: string) =>
    owner.$queryRaw<
      {
        admin_id: string | null;
        actor: string;
        action: string;
        entity_id: string;
        details: unknown;
        ip: string | null;
      }[]
    >`
      SELECT admin_id::text, actor::text, action, entity_id, details, ip
      FROM platform_audit_logs WHERE target_tenant_id = ${tenantId}::uuid AND entity = 'tenant_module'`;
  const sorted = <T>(rows: T[]) =>
    rows
      .map((r) => JSON.stringify(r))
      .sort()
      .map((r) => JSON.parse(r) as T);
  /** An owner's switch as both audits record it. */
  const ownRow = (userId: string, tenantId: string, module: string, enabled: boolean) => ({
    actor_user_id: userId,
    entity_id: tenantId,
    action: 'UPDATE',
    old_values: { module, enabled: !enabled },
    new_values: { module, enabled, via: 'trial' },
  });
  const platformRow = (userId: string, module: string, enabled: boolean) => ({
    admin_id: null,
    actor: 'SYSTEM',
    action: enabled ? 'INSTITUTE_MODULE_ON' : 'INSTITUTE_MODULE_OFF',
    entity_id: module,
    details: { module, cause: 'TRIAL_MODULES', userId },
    ip: null,
  });

  it('the owner switches one module at a time; only a real switch is written, and audited on both sides', async () => {
    const { id, ownerId } = await liveTrial();
    const before = await modulesOf(id);
    expect(onKeys(before)).toEqual(['CORE', 'ATTENDANCE']);
    expect(await switchAs(id, ownerId, 'FEES', true)).toEqual({
      module: 'FEES',
      enabled: true,
      changed: true,
    });
    expect(await switchAs(id, ownerId, 'EXAMS', true)).toEqual({
      module: 'EXAMS',
      enabled: true,
      changed: true,
    });
    expect(await switchAs(id, ownerId, 'ATTENDANCE', false)).toEqual({
      module: 'ATTENDANCE',
      enabled: false,
      changed: true,
    });
    const after = await modulesOf(id);
    expect(onKeys(after)).toEqual(['CORE', 'FEES', 'EXAMS']);
    for (const row of after) {
      const was = before.find((b) => b.key === row.key)!;
      expect(row.since, row.key).toBe(row.enabled);
      if (['ATTENDANCE', 'FEES', 'EXAMS'].includes(row.key)) {
        expect(row.updated_at.getTime(), row.key).toBeGreaterThan(was.updated_at.getTime());
      } else {
        expect(row.updated_at, row.key).toEqual(was.updated_at);
      }
    }
    // A call that matches the row: nothing written, on or off.
    expect(await switchAs(id, ownerId, 'FEES', true)).toEqual({
      module: 'FEES',
      enabled: true,
      changed: false,
    });
    expect(await switchAs(id, ownerId, 'ATTENDANCE', false)).toEqual({
      module: 'ATTENDANCE',
      enabled: false,
      changed: false,
    });
    expect(await modulesOf(id)).toEqual(after);
    expect(await switchAs(id, ownerId, 'FEES', false)).toMatchObject({ changed: true });
    expect(await switchAs(id, ownerId, 'EXAMS', false)).toMatchObject({ changed: true });
    expect(onKeys(await modulesOf(id))).toEqual(['CORE']);

    // Audited on both sides, once for each real switch.
    const switches: [string, boolean][] = [
      ['FEES', true],
      ['EXAMS', true],
      ['ATTENDANCE', false],
      ['FEES', false],
      ['EXAMS', false],
    ];
    expect(sorted(await ownAudit(id))).toEqual(
      sorted(switches.map(([m, on]) => ownRow(ownerId, id, m, on))),
    );
    expect(sorted(await platformAudit(id))).toEqual(
      sorted(switches.map(([m, on]) => platformRow(ownerId, m, on))),
    );
  });

  // The review of #214, round 1 (SF1): the full list each switch sent was the page's, up to 5
  // minutes old, and every module not on it went off. So a second owner's switch, or an owner's
  // after a platform admin's, undid the other's, and the audit named the wrong person. One module
  // per call: each stands. (On the full-list design the second owner's list, read before the
  // first owner's switch, turned Fees off again; this failed there.)
  it('two owners, and an owner after a platform admin, each switch their own module: every switch stands', async () => {
    const { id, ownerId: first } = await liveTrial();
    const { userId: second } = await memberOf(id, 'OWNER');
    // Both pages read Core and Attendance. One owner switches Fees on, the other then Exams.
    expect(await switchAs(id, first, 'FEES', true)).toMatchObject({ changed: true });
    expect(await switchAs(id, second, 'EXAMS', true)).toMatchObject({ changed: true });
    expect(onKeys(await modulesOf(id))).toEqual(['CORE', 'ATTENDANCE', 'FEES', 'EXAMS']);
    // A platform admin switches Hifz on; the first owner, whose page has not seen it, Exams off.
    await withPlatformSession(
      platform,
      session.tokenHash,
      (tx) => tx.$queryRaw`SELECT platform_set_module(${id}::uuid, 'HIFZ', true, NULL)`,
    );
    expect(await switchAs(id, first, 'EXAMS', false)).toMatchObject({ changed: true });
    expect(onKeys(await modulesOf(id))).toEqual(['CORE', 'ATTENDANCE', 'FEES', 'HIFZ']);
    // Each audit names the person who switched, and only what they switched.
    const own = await ownAudit(id);
    const viaTrial = (r: { new_values: unknown }) =>
      (r.new_values as { via?: string }).via === 'trial';
    expect(sorted(own.filter(viaTrial))).toEqual(
      sorted([
        ownRow(first, id, 'FEES', true),
        ownRow(second, id, 'EXAMS', true),
        ownRow(first, id, 'EXAMS', false),
      ]),
    );
    expect(own.filter((r) => !viaTrial(r))).toEqual([
      expect.objectContaining({
        actor_user_id: null,
        new_values: expect.objectContaining({ module: 'HIFZ', enabled: true, via: 'platform' }),
      }),
    ]);
    const theirs = await platformAudit(id);
    expect(sorted(theirs.filter((r) => r.actor === 'SYSTEM'))).toEqual(
      sorted([
        platformRow(first, 'FEES', true),
        platformRow(second, 'EXAMS', true),
        platformRow(first, 'EXAMS', false),
      ]),
    );
    expect(theirs.filter((r) => r.actor !== 'SYSTEM')).toEqual([
      expect.objectContaining({ actor: 'ADMIN', action: 'INSTITUTE_MODULE_ON', entity_id: 'HIFZ' }),
    ]);
  });

  it('refuses anyone but an active owner of the institute, and a context without a person', async () => {
    const { id } = await liveTrial();
    const other = await liveTrial();
    const admin = await memberOf(id, 'ADMIN');
    const disabled = await memberOf(id, 'OWNER', { status: 'DISABLED' });
    const before = await modulesOf(id);
    const NOT_OWNER = /TRIAL_NOT_OWNER/;
    await expect(switchAs(id, admin.userId, 'FEES', true)).rejects.toThrow(NOT_OWNER);
    await expect(switchAs(id, disabled.userId, 'FEES', true)).rejects.toThrow(NOT_OWNER);
    // Another institute's owner, signed in at this one.
    await expect(switchAs(id, other.ownerId, 'FEES', true)).rejects.toThrow(NOT_OWNER);
    // A job's context (the institute, no person), a kiosk login's, a person with no institute
    // selected, and no context at all.
    await expect(withTenant(app, id, (tx) => switchSql(tx, 'FEES', true))).rejects.toThrow(
      NOT_OWNER,
    );
    await expect(asKiosk(app, id, (tx) => switchSql(tx, 'FEES', true))).rejects.toThrow(NOT_OWNER);
    await expect(
      withContext(app, { userId: other.ownerId }, (tx) => switchSql(tx, 'FEES', true)),
    ).rejects.toThrow(NOT_OWNER);
    await expect(app.$queryRaw`SELECT trial_set_module('FEES', true)`).rejects.toThrow(NOT_OWNER);
    expect(await modulesOf(id)).toEqual(before);
  });

  it('refuses a NULL module or state, CORE, and a key that is no module', async () => {
    const { id, ownerId } = await liveTrial();
    const before = await modulesOf(id);
    const BAD = /TRIAL_BAD_MODULE/;
    const asOwnerOf = (module: string | null, enabled: boolean | null) =>
      withContext(app, { tenantId: id, userId: ownerId }, (tx) => switchSql(tx, module, enabled));
    await expect(asOwnerOf('NOPE', true)).rejects.toThrow(BAD);
    await expect(asOwnerOf('fees', true)).rejects.toThrow(BAD);
    await expect(asOwnerOf('CORE', false)).rejects.toThrow(BAD);
    await expect(asOwnerOf('CORE', true)).rejects.toThrow(BAD);
    await expect(asOwnerOf(null, true)).rejects.toThrow(BAD);
    await expect(asOwnerOf('FEES', null)).rejects.toThrow(BAD);
    expect(await modulesOf(id)).toEqual(before);
  });

  // The review of #214, round 2 (N4): a module without its row (a fault: provisioning writes every
  // row) is refused, not created. The row is removed only inside a rolled-back transaction, as the
  // owner role (no login role may delete one), and the switch then runs as the function's owner in
  // the owner's signed context, as the trial-state tests below run it.
  it('refuses a module that has no row (TRIAL_MODULE_MISSING), and writes nothing', async () => {
    const { id, ownerId } = await liveTrial();
    const before = await modulesOf(id);
    const switchWithout = (module: string, enabled: boolean) =>
      rolledBack(owner, async (tx) => {
        await asOwner(tx, id);
        const removed = await tx.$executeRaw`DELETE FROM tenant_modules
          WHERE tenant_id = ${id}::uuid AND module_key = ${module}::module_key`;
        expect(removed).toBe(1);
        await tx.$executeRaw`SET LOCAL ROLE jantrik_auth`;
        await setSignedContext(tx, { tenantId: id, userId: ownerId });
        return switchSql(tx, module, enabled);
      });
    await expect(switchWithout('FEES', true)).rejects.toThrow(/TRIAL_MODULE_MISSING/);
    await expect(switchWithout('ATTENDANCE', false)).rejects.toThrow(/TRIAL_MODULE_MISSING/);
    expect(await modulesOf(id)).toEqual(before);
    expect(await ownAudit(id)).toEqual([]);
    expect(await platformAudit(id)).toEqual([]);
  });

  it('only in a self-serve institute’s trial, its last day included, and never with an open exit', async () => {
    // Committed platform-made with no plan; each state only inside a rolled-back transaction, the
    // switch as the function's owner (it runs alike for every caller it lets in) in the owner's
    // signed context.
    const id = await trialSchool({ modules: ['ATTENDANCE'] });
    const { userId } = await memberOf(id, 'OWNER');
    const today = await todayIn(owner);
    const switchWhen = (setup: (tx: TenantTx) => Promise<void>) =>
      rolledBack(owner, async (tx) => {
        await setup(tx);
        await tx.$executeRaw`SET LOCAL ROLE jantrik_auth`;
        await setSignedContext(tx, { tenantId: id, userId });
        const [row] = await switchSql(tx, 'FEES', true);
        return row!.v;
      });
    const selfServe = (trialEndsOn: string | null) => async (tx: TenantTx) => {
      await markSelfServe(tx, id);
      await planIn(tx, id, trialEndsOn);
    };
    const statusIs = (trialEndsOn: string, status: string) => async (tx: TenantTx) => {
      await selfServe(trialEndsOn)(tx);
      await asOwner(tx, id);
      await tx.$executeRaw`UPDATE tenants SET status = ${status}::tenant_status
        WHERE id = ${id}::uuid`;
    };
    /** An admin's exit, recorded today: in its notice period the institute stays in TRIAL. */
    const exitRecorded = async (tx: TenantTx) => {
      await selfServe(plus(today, 5))(tx);
      const [slug] = await tx.$queryRaw<{ slug: string }[]>`
        SELECT slug FROM tenants WHERE id = ${id}::uuid`;
      await tx.$queryRaw`SELECT platform_record_exit(${id}::uuid, ${slug!.slug},
        'leaving anyway', ${plus(today, 7)}::date, ${plus(today, 14)}::date, NULL, NULL,
        '127.0.0.1')`;
    };
    const switched = { module: 'FEES', enabled: true, changed: true };
    expect(await switchWhen(selfServe(today))).toEqual(switched);
    expect(await switchWhen(selfServe(plus(today, 30)))).toEqual(switched);
    const CLOSED = /TRIAL_CLOSED/;
    await expect(switchWhen(selfServe(plus(today, -1)))).rejects.toThrow(CLOSED);
    await expect(switchWhen(selfServe(null))).rejects.toThrow(CLOSED);
    await expect(switchWhen((tx) => markSelfServe(tx, id))).rejects.toThrow(CLOSED); // no plan
    await expect(switchWhen((tx) => planIn(tx, id, plus(today, 5)))).rejects.toThrow(CLOSED);
    await expect(switchWhen(statusIs(plus(today, 5), 'ACTIVE'))).rejects.toThrow(CLOSED);
    await expect(switchWhen(statusIs(plus(today, 5), 'ARCHIVED'))).rejects.toThrow(CLOSED);
    await expect(
      switchWhen(async (tx) => {
        await selfServe(plus(today, 5))(tx);
        await tx.$queryRaw`SELECT platform_set_institute_status(${id}::uuid, 'SUSPEND',
          'a test suspension', NULL)`;
      }),
    ).rejects.toThrow(CLOSED);
    // The review of #214, round 1 (N3): an open exit, as the lapse and the reminders skip it.
    await expect(switchWhen(exitRecorded)).rejects.toThrow(CLOSED);
    // Cancelled, it no longer counts.
    expect(
      await switchWhen(async (tx) => {
        await exitRecorded(tx);
        await tx.$queryRaw`SELECT platform_cancel_exit(${id}::uuid, 'stays', '127.0.0.1')`;
      }),
    ).toEqual(switched);
    expect(onKeys(await modulesOf(id))).toEqual(['CORE', 'ATTENDANCE']);
  });

  it('jantrik_app still cannot change a module row; the function is its only way, at READ COMMITTED', async () => {
    const { id, ownerId } = await liveTrial();
    await expect(
      withTenant(app, id, (tx) => tx.$executeRaw`UPDATE tenant_modules SET enabled = true`),
    ).rejects.toThrow(DENIED);
    const writers = await owner.$queryRaw<{ grantee: string }[]>`
      SELECT DISTINCT grantee FROM information_schema.column_privileges
      WHERE table_name = 'tenant_modules' AND privilege_type IN ('UPDATE', 'DELETE')
        AND grantee <> 'jantrik_owner'
      ORDER BY 1`;
    expect(writers.map((w) => w.grantee)).toEqual(['jantrik_auth', 'jantrik_platform']);
    const [grants] = await owner.$queryRaw<{ who: string[] }[]>`
      SELECT ARRAY(SELECT r FROM unnest(ARRAY['public', 'jantrik_app', 'jantrik_platform_app',
                                              'jantrik_login_app', 'jantrik_ingest_app']) AS r
                   WHERE has_function_privilege(r, 'trial_set_module(text, boolean)', 'EXECUTE')
                   ORDER BY 1) AS who`;
    expect(grants!.who).toEqual(['jantrik_app']);
    await expect(platform.$queryRaw`SELECT trial_set_module('FEES', true)`).rejects.toThrow(DENIED);
    for (const level of ['REPEATABLE READ', 'SERIALIZABLE'] as const) {
      await expect(
        withTenantAt(app, id, level, (tx) => switchSql(tx, 'FEES', true)),
        level,
      ).rejects.toThrow(/TRIAL_READ_COMMITTED/);
    }
    // The function's owner itself: a live trial's rows but CORE, and only the switch's columns.
    const asAuth = (fn: (tx: TenantTx) => Promise<number>) =>
      rolledBack(owner, async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE jantrik_auth`;
        await setSignedContext(tx, { tenantId: id, userId: ownerId });
        return fn(tx);
      });
    const others = (await modulesOf(id)).filter((m) => m.key !== 'CORE').length;
    expect(
      await asAuth((tx) => tx.$executeRaw`UPDATE tenant_modules SET enabled = NOT enabled`),
    ).toBe(others);
    expect(
      await asAuth(
        (tx) => tx.$executeRaw`UPDATE tenant_modules SET enabled = false WHERE module_key = 'CORE'`,
      ),
    ).toBe(0);
    await expect(
      asAuth((tx) => tx.$executeRaw`UPDATE tenant_modules SET tenant_id = tenant_id`),
    ).rejects.toThrow(DENIED);
    // Its trial over (yesterday), or an open exit (N3), only inside the transaction: no row at all.
    const noRowWhen = (setup: (tx: TenantTx) => Promise<void>) =>
      rolledBack(owner, async (tx) => {
        await setup(tx);
        await tx.$executeRaw`SET LOCAL ROLE jantrik_auth`;
        await setSignedContext(tx, { tenantId: id, userId: ownerId });
        return tx.$executeRaw`UPDATE tenant_modules SET enabled = NOT enabled`;
      });
    expect(
      await noRowWhen(async (tx) => {
        await asOwner(tx, id);
        await tx.$executeRaw`UPDATE tenant_subscriptions SET trial_ends_on = ${plus(await todayIn(tx), -1)}::date
          WHERE tenant_id = ${id}::uuid`;
      }),
    ).toBe(0);
    expect(
      await noRowWhen(async (tx) => {
        const today = await todayIn(tx);
        await asPlatformRole(tx);
        const [slug] = await tx.$queryRaw<{ slug: string }[]>`
          SELECT slug FROM tenants WHERE id = ${id}::uuid`;
        await tx.$queryRaw`SELECT platform_record_exit(${id}::uuid, ${slug!.slug},
          'leaving anyway', ${plus(today, 7)}::date, ${plus(today, 14)}::date, NULL, NULL,
          '127.0.0.1')`;
        await tx.$executeRaw`SET LOCAL ROLE NONE`;
      }),
    ).toBe(0);
  });

  // ──────────── The platform's audit row: through the helper only (review of #214, SF2) ────────────

  it('jantrik_auth writes no platform audit row itself: no right on the table at all', async () => {
    // As the reviewer's probe: an admin's row for any institute, and a CLI row.
    const insertAsAuth = (sql: (tx: TenantTx) => Promise<number>) =>
      rolledBack(owner, async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE jantrik_auth`;
        return sql(tx);
      });
    const { id } = await liveTrial();
    await expect(
      insertAsAuth(
        (tx) => tx.$executeRaw`INSERT INTO platform_audit_logs (id, actor, action, target_tenant_id,
          entity, entity_id, details)
          VALUES (gen_random_uuid(), 'ADMIN', 'INSTITUTE_STATUS', ${id}::uuid, 'tenant', 'x',
                  '{}'::jsonb)`,
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      insertAsAuth(
        (tx) => tx.$executeRaw`INSERT INTO platform_audit_logs (id, actor, action, entity, details)
          VALUES (gen_random_uuid(), 'CLI', 'ANYTHING', 'x', '{}'::jsonb)`,
      ),
    ).rejects.toThrow(DENIED);
    const [rights] = await owner.$queryRaw<{ table: boolean; column: boolean }[]>`
      SELECT has_table_privilege('jantrik_auth', 'platform_audit_logs',
               'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS table,
             has_any_column_privilege('jantrik_auth', 'platform_audit_logs',
               'SELECT, INSERT, UPDATE, REFERENCES') AS column`;
    expect(rights).toEqual({ table: false, column: false });
  });

  it('the helper writes the platform row from the signed context only, for a self-serve institute', async () => {
    const { id, ownerId } = await liveTrial();
    const made = await trialSchool();
    /** The helper as jantrik_auth (trial_set_module's role), in a rolled-back transaction. */
    const auditAsAuth = (
      context: ((tx: TenantTx) => Promise<void>) | null,
      module: string | null = 'FEES',
      enabled: boolean | null = true,
    ) =>
      rolledBack(owner, async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE jantrik_auth`;
        if (context) await context(tx);
        await tx.$executeRaw`SELECT trial_module_platform_audit(${module}::module_key,
          ${enabled}::boolean)`;
      });
    const NO_CONTEXT = /TRIAL_AUDIT_NO_CONTEXT/;
    // No context, a job's (no person), a person with no institute: refused.
    await expect(auditAsAuth(null)).rejects.toThrow(NO_CONTEXT);
    await expect(auditAsAuth((tx) => setSignedContext(tx, { tenantId: id }))).rejects.toThrow(
      NO_CONTEXT,
    );
    await expect(auditAsAuth((tx) => setSignedContext(tx, { userId: ownerId }))).rejects.toThrow(
      NO_CONTEXT,
    );
    // An unsigned context, or one signed for another transaction: the signature is checked.
    const forged = `v2:person:${id}:${ownerId}::1:1:${'0'.repeat(64)}`;
    await expect(
      auditAsAuth(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.context', ${forged}, true)`;
      }),
    ).rejects.toThrow(/invalid request context/);
    const stale = await rolledBack(owner, async (tx) => {
      await setSignedContext(tx, { tenantId: id, userId: ownerId });
      const [row] = await tx.$queryRaw<{ v: string }[]>`
        SELECT current_setting('app.context') AS v`;
      return row!.v;
    });
    await expect(
      auditAsAuth(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.context', ${stale}, true)`;
      }),
    ).rejects.toThrow(/invalid request context/);
    // A platform-made institute's context: refused.
    await expect(
      auditAsAuth((tx) => setSignedContext(tx, { tenantId: made, userId: ownerId })),
    ).rejects.toThrow(/TRIAL_AUDIT_NOT_SELF_SERVE/);
    // NULL, or CORE: refused.
    const signed = (tx: TenantTx) => setSignedContext(tx, { tenantId: id, userId: ownerId });
    await expect(auditAsAuth(signed, null)).rejects.toThrow(/TRIAL_BAD_MODULE/);
    await expect(auditAsAuth(signed, 'FEES', null)).rejects.toThrow(/TRIAL_BAD_MODULE/);
    await expect(auditAsAuth(signed, 'CORE')).rejects.toThrow(/TRIAL_BAD_MODULE/);

    // Signed, after its caller switched the module in the same transaction (Attendance off, as
    // trial_set_module's UPDATE writes it): exactly the row it fixes, for the context's institute
    // and person.
    const written = await rolledBack(owner, async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE jantrik_auth`;
      await signed(tx);
      await tx.$executeRaw`UPDATE tenant_modules SET enabled = false, enabled_at = NULL,
        updated_at = now() WHERE module_key = 'ATTENDANCE'`;
      await tx.$executeRaw`SELECT trial_module_platform_audit('ATTENDANCE', false)`;
      await tx.$executeRaw`RESET ROLE`;
      return tx.$queryRaw<{ target: string; row: unknown }[]>`
        SELECT target_tenant_id::text AS target,
               jsonb_build_object('admin_id', admin_id, 'actor', actor, 'action', action,
                                  'entity', entity, 'entity_id', entity_id, 'details', details,
                                  'ip', ip) AS row
        FROM platform_audit_logs
        WHERE target_tenant_id = ${id}::uuid AND entity = 'tenant_module'`;
    });
    expect(written).toEqual([
      {
        target: id,
        row: {
          admin_id: null,
          actor: 'SYSTEM',
          action: 'INSTITUTE_MODULE_OFF',
          entity: 'tenant_module',
          entity_id: 'ATTENDANCE',
          details: { module: 'ATTENDANCE', cause: 'TRIAL_MODULES', userId: ownerId },
          ip: null,
        },
      },
    ]);
    // Nobody but jantrik_auth may run it: no login, not PUBLIC.
    const [runners] = await owner.$queryRaw<{ who: string[] }[]>`
      SELECT ARRAY(SELECT r FROM unnest(ARRAY['public', 'jantrik_app', 'jantrik_platform_app',
                                              'jantrik_login_app', 'jantrik_ingest_app',
                                              'jantrik_auth']) AS r
                   WHERE has_function_privilege(r,
                           'trial_module_platform_audit(module_key, boolean)', 'EXECUTE')
                   ORDER BY 1) AS who`;
    expect(runners!.who).toEqual(['jantrik_auth']);
    await expect(
      withContext(
        app,
        { tenantId: id, userId: ownerId },
        (tx) => tx.$executeRaw`SELECT trial_module_platform_audit('FEES', true)`,
      ),
    ).rejects.toThrow(DENIED);
  });

  // The review of #214, round 2 (N2): the helper trusted its caller that a switch happened. Now it
  // audits only a module whose row is in that state and was written in this transaction
  // (updated_at = now()); trial_set_module calls it after its UPDATE (the switch tests above).
  it('the helper refuses a module not switched to that state in the same transaction', async () => {
    const { id, ownerId } = await liveTrial();
    // Fees on by the owner's switch, committed: a switch of an earlier transaction.
    expect(await switchAs(id, ownerId, 'FEES', true)).toMatchObject({ changed: true });
    /** As jantrik_auth in the owner's signed context: `first` (a switch), then the helper. */
    const auditAfter = (
      first: ((tx: TenantTx) => Promise<number>) | null,
      module: string,
      enabled: boolean,
    ) =>
      rolledBack(owner, async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE jantrik_auth`;
        await setSignedContext(tx, { tenantId: id, userId: ownerId });
        if (first) expect(await first(tx)).toBe(1);
        await tx.$executeRaw`SELECT trial_module_platform_audit(${module}::module_key,
          ${enabled}::boolean)`;
        return 'audited';
      });
    /** A switch as trial_set_module's UPDATE writes it, in the caller's transaction. */
    const turn = (module: string, enabled: boolean) => (tx: TenantTx) =>
      tx.$executeRaw`UPDATE tenant_modules SET enabled = ${enabled}::boolean,
        updated_at = now() WHERE module_key = ${module}::module_key`;
    const NOT_SWITCHED = /TRIAL_AUDIT_NOT_SWITCHED/;
    // Nothing switched in the transaction: a module off (Exams), on since the trial began
    // (Attendance), or on since an earlier transaction's switch (Fees), in either state.
    for (const [module, enabled] of [
      ['EXAMS', true],
      ['EXAMS', false],
      ['ATTENDANCE', true],
      ['ATTENDANCE', false],
      ['FEES', true],
      ['FEES', false],
    ] as const) {
      await expect(auditAfter(null, module, enabled), `${module} ${enabled}`).rejects.toThrow(
        NOT_SWITCHED,
      );
    }
    // Switched in the transaction, but to the other state, or another module was.
    await expect(auditAfter(turn('ATTENDANCE', false), 'ATTENDANCE', true)).rejects.toThrow(
      NOT_SWITCHED,
    );
    await expect(auditAfter(turn('EXAMS', true), 'HIFZ', true)).rejects.toThrow(NOT_SWITCHED);
    // Switched to that state in the transaction: audited.
    expect(await auditAfter(turn('ATTENDANCE', false), 'ATTENDANCE', false)).toBe('audited');
    expect(await auditAfter(turn('EXAMS', true), 'EXAMS', true)).toBe('audited');
    // Only the committed switch's row stands.
    expect(await platformAudit(id)).toEqual([platformRow(ownerId, 'FEES', true)]);
  });
});
