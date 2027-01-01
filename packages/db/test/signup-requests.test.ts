import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  findOrCreateUser,
  provisionTenant,
  withPlatformSession,
  withTenant,
  type ModuleKey,
  type PrismaClient,
  type TenantTx,
} from '../src/index.js';
import { RESERVED_SLUGS } from '@jantrik/shared';
import {
  appClient,
  createTenant,
  newPlatformSession,
  ownerClient,
  platformClient,
  randomPhone,
  setSignedContext,
  testYear,
  yearRange,
} from './helpers.js';

// Self-serve step 6a (docs/plans/self-serve-saas.md → "Part 2 as built: sign-up, the server side
// (6a)"): signup_requests (SS-6a.6), the mode and the caps (SS-6a.4, SS-6a.12), one trial per
// phone (SS-6a.13), the link names (SS-6a.14), the steps and platform_system_register_institute
// (SS-6a.7, SS-6a.8) and the nightly sweep (SS-6a.11). The institute is SELF_SERVE from its
// insert (SS-6a.7 step 3): nothing flips its origin, so 5a-5's commit-time count (SS-5a2.10)
// records each level its students reach from the start.
//
// The database's suites share one database that is never wiped between files (CI gives the API's
// tests a database of their own), and a run may sit beside another on it. So this file commits a
// settings change only for the two-connection tests of the open's lock, which must commit the
// mode (withOpenCommitted, put back in `finally`); every other request it commits is written in a
// transaction that sets the mode and the cap, opens, and puts both back before it commits (the
// settings row stays locked meanwhile). Everything else is rolled back.
// The sweep deletes and abandons across the whole table, so it runs only in rolled-back
// transactions. Committed institutes here are self-serve trials that end in the future: nothing
// the lapse, the reminders or the billing runs act on today.

const DENIED = /permission denied/i;
const CHECK = /violates check constraint/i;
const ROLLBACK = new Error('rolled back on purpose');

/** As the API makes it (SS-6a.6): any 64 hex digits will do here. */
const hashOf = (phone: string) => createHash('sha256').update(`test:${phone}`).digest('hex');
const randomIp = () =>
  `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
const randomSlug = () => `su-${randomUUID().slice(0, 8)}`;
const plus = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

interface Form {
  phone: string;
  hash: string;
  ip: string;
  locale: 'bn' | 'en';
  ownerName: string;
  nameBn: string;
  nameEn: string;
  typeKey: string;
  slug: string;
  modules: string[];
  studentCount: number | null;
  terms: string;
}
const form = (over: Partial<Form> = {}): Form => {
  const phone = over.phone ?? randomPhone();
  return {
    phone,
    hash: hashOf(phone),
    ip: randomIp(),
    locale: 'bn',
    ownerName: 'Sign-up Owner',
    nameBn: 'সাইন আপ স্কুল',
    nameEn: 'Sign-up School',
    typeKey: 'NCTB_SCHOOL_BN',
    slug: randomSlug(),
    modules: ['FEES', 'ATTENDANCE'],
    studentCount: 120,
    terms: '2026-12-31',
    ...over,
  };
};

interface Request {
  id: string;
  state: string;
  phone: string | null;
  locale: string;
  ownerName: string;
  instituteNameBn: string;
  instituteNameEn: string;
  instituteTypeKey: string;
  slug: string;
  modules: string[];
  studentCount: number | null;
  userId: string | null;
  /** Step 2 made the person (only then does the submit sign them in, review round 1, A3). */
  userCreated: boolean | null;
  instituteId: string | null;
  attempts: number;
}
interface Opened {
  outcome: string;
  reason?: string;
  request?: Request;
}

describe('self-serve step 6a: sign-up requests', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let platform: PrismaClient;
  /** A second platform login: two calls at once (the races, review round 1). */
  let platform2: PrismaClient;
  let session: { adminId: string; tokenHash: string };

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    platform = platformClient();
    platform2 = platformClient();
    session = await newPlatformSession(owner);
  });
  afterAll(async () => {
    await app.$disconnect();
    await owner.$disconnect();
    await platform.$disconnect();
    await platform2.$disconnect();
  });

  /** One transaction, always rolled back; returns what `fn` returned. */
  const rolledBack = async <T>(client: PrismaClient, fn: (tx: TenantTx) => Promise<T>) => {
    let result: { value: T } | undefined;
    await client
      .$transaction(
        async (tx) => {
          result = { value: await fn(tx as unknown as TenantTx) };
          throw ROLLBACK;
        },
        { timeout: 30_000, maxWait: 20_000 },
      )
      .catch((error: unknown) => {
        if (error !== ROLLBACK) throw error;
      });
    return result!.value;
  };

  /**
   * The settings for this transaction only (the owner role, which may write them; locked until
   * the transaction ends), then the platform functions' owner, as the platform login's calls run
   * them. Returns the values to put back.
   */
  const settingsIn = async (
    tx: TenantTx,
    mode: 'OPEN' | 'APPROVAL' | 'CLOSED',
    cap = 1000,
  ): Promise<{ mode: string; cap: number }> => {
    await tx.$executeRaw`SET LOCAL ROLE NONE`;
    const [was] = await tx.$queryRaw<{ mode: string; cap: number }[]>`
      SELECT signup_mode::text AS mode, signup_daily_cap AS cap
      FROM platform_settings WHERE id = 1 FOR UPDATE`;
    await tx.$executeRaw`
      UPDATE platform_settings SET signup_mode = ${mode}::signup_mode, signup_daily_cap = ${cap}
      WHERE id = 1`;
    await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
    await tx.$executeRaw`SELECT set_config('app.platform_session', '', true)`;
    return was!;
  };
  const restoreIn = async (tx: TenantTx, was: { mode: string; cap: number }) => {
    await tx.$executeRaw`SET LOCAL ROLE NONE`;
    await tx.$executeRaw`
      UPDATE platform_settings
      SET signup_mode = ${was.mode}::signup_mode, signup_daily_cap = ${was.cap} WHERE id = 1`;
  };
  const openIn = async (tx: TenantTx, f: Form): Promise<Opened> => {
    const [row] = await tx.$queryRaw<{ v: Opened }[]>`
      SELECT platform_system_signup_open(${f.phone}, ${f.hash}, ${f.ip}, ${f.locale},
        ${f.ownerName}, ${f.nameBn}, ${f.nameEn}, ${f.typeKey}, ${f.slug}, ${f.modules}::text[],
        ${f.studentCount}::int, ${f.terms}) AS v`;
    return row!.v;
  };
  /** A request written and committed in OPEN mode, the settings put back before the commit. */
  const openCommitted = (f: Form): Promise<Opened> =>
    owner.$transaction(
      async (t) => {
        const tx = t as unknown as TenantTx;
        const was = await settingsIn(tx, 'OPEN');
        const opened = await openIn(tx, f);
        await restoreIn(tx, was);
        return opened;
      },
      { timeout: 30_000, maxWait: 20_000 },
    );
  /** A system function on the platform login, as the API's platform module calls it. */
  const onPlatform = <T>(fn: (tx: TenantTx) => Promise<T>) =>
    platform.$transaction((t) => fn(t as unknown as TenantTx), { timeout: 30_000 });
  const rowOf = async (client: PrismaClient | TenantTx, id: string) => {
    const [row] = await client.$queryRaw<
      {
        state: string;
        phone: string | null;
        user_id: string | null;
        institute_id: string | null;
        attempts: number;
        last_error: string | null;
        queued_reason: string | null;
        completed_at: Date | null;
        user_created: boolean | null;
      }[]
    >`SELECT state::text, phone, user_id::text, institute_id::text, attempts, last_error,
             queued_reason, completed_at, user_created
      FROM signup_requests WHERE id = ${id}::uuid`;
    return row;
  };
  /**
   * Step 2 as the API does it: the existing definer, in the planned institute's context; `created`
   * says whether the person was new (the API looks before it makes one).
   */
  const userStep = async (r: Request, created = true) => {
    const userId = await withTenant(app, r.instituteId!, (tx) =>
      findOrCreateUser(tx, r.phone!, r.ownerName),
    );
    await onPlatform(
      (tx) => tx.$executeRaw`
      SELECT platform_system_signup_user(${r.id}::uuid, ${userId}::uuid, ${created})`,
    );
    return userId;
  };
  /**
   * Step 3's institute as InstituteProvisioning makes it (the template copy, the request's
   * modules, SELF_SERVE from its insert); `over` changes what it is made with.
   */
  const provision = (
    r: Request,
    over: {
      id?: string;
      slug?: string;
      origin?: 'PLATFORM' | 'SELF_SERVE';
      status?: 'TRIAL' | 'ACTIVE';
      /** Runs last in the institute's transaction (a slow insert, for the races). */
      inTx?: (tx: TenantTx) => Promise<void>;
    } = {},
  ) =>
    provisionTenant(
      app,
      {
        id: over.id ?? r.instituteId!,
        slug: over.slug ?? r.slug,
        name: r.instituteNameBn,
        instituteTypeKey: r.instituteTypeKey,
        modules: r.modules as ModuleKey[],
        status: over.status ?? 'TRIAL',
        origin: over.origin ?? 'SELF_SERVE',
        academicYear: yearRange(testYear()),
      },
      over.inTx,
    );
  /** Step 3 as the API does it: the institute, then the request's step. */
  const instituteStep = async (r: Request) => {
    await provision(r);
    await onPlatform(
      (tx) => tx.$executeRaw`
      SELECT platform_system_signup_institute(${r.id}::uuid)`,
    );
  };
  /** `count` more ACTIVE students, committed in one transaction of the app (the institute's). */
  const addStudents = (tenantId: string, count: number, prefix: string) =>
    withTenant(
      app,
      tenantId,
      (tx) => tx.$executeRaw`
      INSERT INTO students (id, tenant_id, student_code, name_en)
      SELECT gen_random_uuid(), ${tenantId}::uuid, ${prefix} || '-' || n, 'Student ' || n
      FROM generate_series(1, ${count}::int) AS n`,
    );
  /** The institute's recorded student days, as [kind, count] (the owner role, its context). */
  const studentDays = (tenantId: string) =>
    withTenant(owner, tenantId, async (tx) =>
      (
        await tx.$queryRaw<{ kind: string; n: number }[]>`
          SELECT kind::text, active_students AS n FROM tenant_student_days
          WHERE tenant_id = ${tenantId}::uuid ORDER BY created_at, active_students`
      ).map((r) => [r.kind, r.n]),
    );
  const originOf = (tenantId: string) =>
    withTenant(owner, tenantId, async (tx) => {
      const [row] = await tx.$queryRaw<{ origin: string; plans: number }[]>`
        SELECT t.origin::text,
               (SELECT count(*)::int FROM tenant_subscriptions s WHERE s.tenant_id = t.id) AS plans
        FROM tenants t WHERE t.id = ${tenantId}::uuid`;
      return row;
    });
  const registerOn = async (id: string) => {
    const [row] = await onPlatform(
      (tx) =>
        tx.$queryRaw<{ v: { registered: boolean; tenantId: string; trialEndsOn?: string } }[]>`
        SELECT platform_system_register_institute(${id}::uuid) AS v`,
    );
    return row!.v;
  };
  const todayIn = async (client: PrismaClient | TenantTx) => {
    const [row] = await client.$queryRaw<{ d: string }[]>`
      SELECT ((now() AT TIME ZONE 'Asia/Dhaka')::date)::text AS d`;
    return row!.d;
  };

  // ─────────────────────────── The table and its rights ───────────────────────────

  it('signup_requests: grants only (jantrik_platform), no row-level security, nothing for any login', async () => {
    const [table] = await owner.$queryRaw<{ rls: boolean; privileges: string[] }[]>`
      SELECT c.relrowsecurity AS rls,
             ARRAY(SELECT x.grantee::regrole::text || ':' || x.privilege_type
                   FROM aclexplode(c.relacl) x
                   WHERE x.grantee <> c.relowner ORDER BY 1) AS privileges
      FROM pg_class c WHERE c.oid = 'signup_requests'::regclass`;
    expect(table).toEqual({
      rls: false,
      privileges: [
        'jantrik_platform:DELETE',
        'jantrik_platform:INSERT',
        'jantrik_platform:SELECT',
        'jantrik_platform:UPDATE',
      ],
    });
    await expect(app.$queryRaw`SELECT 1 FROM signup_requests`).rejects.toThrow(DENIED);
    await expect(platform.$queryRaw`SELECT 1 FROM signup_requests`).rejects.toThrow(DENIED);
  });

  it('every sign-up function runs for the platform login only, and the locking ones under READ COMMITTED only', async () => {
    const fns = [
      'platform_system_signup_mode()',
      'platform_system_signup_open(text,text,text,text,text,text,text,text,text,text[],integer,text)',
      'platform_system_signup_user(uuid,uuid,boolean)',
      'platform_system_signup_institute(uuid)',
      'platform_system_register_institute(uuid)',
      'platform_system_signup_failed(uuid,text)',
      'platform_system_signup_sweep()',
      'platform_system_signup_resumable(text)',
      'platform_system_admission_code(uuid,date,text,text,integer)',
      'platform_set_signup_settings(text,integer,text)',
    ];
    for (const fn of fns) {
      const [grants] = await owner.$queryRaw<{ who: string[] }[]>`
        SELECT ARRAY(SELECT r FROM unnest(ARRAY['public', 'jantrik_app', 'jantrik_platform_app',
                                                'jantrik_login_app', 'jantrik_ingest_app']) AS r
                     WHERE has_function_privilege(r, ${fn}::regprocedure, 'EXECUTE')
                     ORDER BY 1) AS who`;
      expect(grants!.who, fn).toEqual(['jantrik_platform_app']);
    }
    // The view the functions return requests in: only for their owner (no login).
    const [view] = await owner.$queryRaw<{ who: string[] }[]>`
      SELECT ARRAY(SELECT r FROM unnest(ARRAY['public', 'jantrik_app', 'jantrik_platform_app',
                                              'jantrik_platform']) AS r
                   WHERE has_function_privilege(r, 'signup_request_view(uuid)', 'EXECUTE')
                   ORDER BY 1) AS who`;
    expect(view!.who).toEqual(['jantrik_platform']);
    await expect(app.$queryRaw`SELECT platform_system_signup_sweep()`).rejects.toThrow(DENIED);
    const id = randomUUID();
    for (const sql of [
      `SELECT platform_system_signup_sweep()`,
      `SELECT platform_system_register_institute('${id}'::uuid)`,
      `SELECT platform_system_signup_failed('${id}'::uuid, 'X')`,
      `SELECT platform_system_signup_user('${id}'::uuid, '${id}'::uuid, true)`,
      `SELECT platform_system_signup_institute('${id}'::uuid)`,
    ]) {
      for (const isolationLevel of ['RepeatableRead', 'Serializable'] as const) {
        await expect(
          platform.$transaction((tx) => tx.$queryRawUnsafe(sql), { isolationLevel }),
          `${sql} ${isolationLevel}`,
        ).rejects.toThrow(/PLATFORM_READ_COMMITTED/);
      }
    }
  });

  it('the settings: CLOSED and 30 a day by default; the cap 0 to 1 000', async () => {
    const cols = await owner.$queryRaw<{ column_name: string; column_default: string }[]>`
      SELECT column_name::text, column_default::text FROM information_schema.columns
      WHERE table_name = 'platform_settings' AND column_name IN ('signup_mode', 'signup_daily_cap')
      ORDER BY 1`;
    expect(cols).toEqual([
      { column_name: 'signup_daily_cap', column_default: '30' },
      { column_name: 'signup_mode', column_default: "'CLOSED'::signup_mode" },
    ]);
    for (const cap of [-1, 1001]) {
      await expect(
        rolledBack(
          owner,
          (tx) =>
            tx.$executeRaw`UPDATE platform_settings SET signup_daily_cap = ${cap} WHERE id = 1`,
        ),
      ).rejects.toThrow(CHECK);
    }
  });

  it('an admin sets the mode and the cap, audited as SETTINGS_SIGNUP; nobody without a session', async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const [was] = await tx.$queryRaw<{ mode: string; cap: number }[]>`
        SELECT signup_mode::text AS mode, signup_daily_cap AS cap FROM platform_settings`;
      await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
      await tx.$executeRaw`SELECT set_config('app.platform_session', ${session.tokenHash}, true)`;
      await tx.$executeRaw`SELECT platform_set_signup_settings('APPROVAL', 12, '127.0.0.1')`;
      const [now] = await tx.$queryRaw<{ mode: string; cap: number }[]>`
        SELECT signup_mode::text AS mode, signup_daily_cap AS cap FROM platform_settings`;
      const [audit] = await tx.$queryRaw<{ admin_id: string; actor: string; details: unknown }[]>`
        SELECT admin_id::text, actor::text, details FROM platform_audit_logs
        WHERE action = 'SETTINGS_SIGNUP' AND admin_id = ${session.adminId}::uuid
        ORDER BY created_at DESC LIMIT 1`;
      return { was, now, audit };
    });
    expect(seen.now).toEqual({ mode: 'APPROVAL', cap: 12 });
    expect(seen.audit).toEqual({
      admin_id: session.adminId,
      actor: 'ADMIN',
      details: {
        from: { signupMode: seen.was!.mode, signupDailyCap: seen.was!.cap },
        to: { signupMode: 'APPROVAL', signupDailyCap: 12 },
      },
    });
    for (const [mode, cap] of [
      ['SOMETIMES', 10],
      ['OPEN', 1001],
      ['OPEN', -1],
    ] as const) {
      await expect(
        withPlatformSession(
          platform,
          session.tokenHash,
          (tx) =>
            tx.$executeRaw`SELECT platform_set_signup_settings(${mode}, ${cap}::int, '127.0.0.1')`,
        ),
      ).rejects.toThrow(/PLATFORM_BAD_SIGNUP_SETTINGS/);
    }
    await expect(
      platform.$executeRaw`SELECT platform_set_signup_settings('OPEN', 30, '127.0.0.1')`,
    ).rejects.toThrow(/platform session required/);
  });

  // ─────────────────────────── Opening a request (SS-6a.7 step 1) ───────────────────────────

  it('CLOSED writes nothing; the mode function says CLOSED', async () => {
    const f = form();
    const seen = await rolledBack(owner, async (tx) => {
      await settingsIn(tx, 'CLOSED');
      const [mode] = await tx.$queryRaw<{ m: string }[]>`SELECT platform_system_signup_mode() AS m`;
      const opened = await openIn(tx, f);
      const [n] = await tx.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM signup_requests WHERE phone_hash = ${f.hash}`;
      return { mode: mode!.m, opened, n: n!.n };
    });
    expect(seen).toEqual({ mode: 'CLOSED', opened: { outcome: 'CLOSED' }, n: 0 });
  });

  it('OPEN: a RECEIVED request with CORE added, the institute id chosen; again the same phone resumes it', async () => {
    const f = form({ modules: ['LIBRARY', 'FEES'] });
    const seen = await rolledBack(owner, async (tx) => {
      await settingsIn(tx, 'OPEN');
      const first = await openIn(tx, f);
      const again = await openIn(tx, form({ phone: f.phone, slug: randomSlug() }));
      return { first, again, row: await rowOf(tx, first.request!.id) };
    });
    expect(seen.first).toEqual({
      outcome: 'CREATE',
      request: expect.objectContaining({
        state: 'RECEIVED',
        phone: f.phone,
        locale: 'bn',
        ownerName: f.ownerName,
        instituteNameBn: f.nameBn,
        instituteNameEn: f.nameEn,
        instituteTypeKey: f.typeKey,
        slug: f.slug,
        // module_key's order, CORE first, each once.
        modules: ['CORE', 'FEES', 'LIBRARY'],
        studentCount: 120,
        userId: null,
        instituteId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        attempts: 0,
      }),
    });
    expect(seen.again).toEqual({ outcome: 'RESUME', request: seen.first.request });
    expect(seen.row).toMatchObject({ state: 'RECEIVED', queued_reason: null });
  });

  it('refuses what the form refuses: CORE or an unknown module, a bad phone, hash, link name or count', async () => {
    const bad: Partial<Form>[] = [
      { modules: ['CORE'] },
      { modules: ['TELEPORT'] },
      { phone: '+8801212345678' },
      { hash: 'abc' },
      { slug: 'Bad_Slug' },
      { slug: 'ab' },
      { studentCount: 0 },
      { nameBn: ' ' },
      { locale: 'fr' as 'bn' },
      { terms: '' },
    ];
    for (const over of bad) {
      await expect(
        rolledBack(owner, async (tx) => {
          await settingsIn(tx, 'OPEN');
          return openIn(tx, form(over));
        }),
        JSON.stringify(over),
      ).rejects.toThrow(/PLATFORM_BAD_SIGNUP/);
    }
  });

  it('an unknown institute type, and a link name taken or held, are answered and write nothing', async () => {
    const taken = await createTenant(app);
    const seen = await rolledBack(owner, async (tx) => {
      await settingsIn(tx, 'OPEN');
      const unknownType = await openIn(tx, form({ typeKey: 'NO_SUCH_TYPE' }));
      // Taken: an institute has it.
      const byInstitute = await openIn(tx, form({ slug: taken.slug }));
      // Held: another phone's unfinished request.
      const held = form();
      await openIn(tx, held);
      const byRequest = await openIn(tx, form({ slug: held.slug }));
      // Held: another phone's request waiting for approval, for 7 days from its writing.
      await settingsIn(tx, 'APPROVAL');
      const waiting = form();
      await openIn(tx, waiting);
      await settingsIn(tx, 'OPEN');
      const byWaiting = await openIn(tx, form({ slug: waiting.slug }));
      await tx.$executeRaw`SET LOCAL ROLE NONE`;
      await tx.$executeRaw`
        UPDATE signup_requests SET created_at = now() - interval '7 days 1 minute'
        WHERE phone_hash = ${waiting.hash}`;
      await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
      const afterSeven = await openIn(tx, form({ slug: waiting.slug }));
      return { unknownType, byInstitute, byRequest, byWaiting, afterSeven };
    });
    expect(seen.unknownType).toEqual({ outcome: 'UNKNOWN_INSTITUTE_TYPE' });
    expect(seen.byInstitute).toEqual({ outcome: 'SLUG_TAKEN' });
    expect(seen.byRequest).toEqual({ outcome: 'SLUG_TAKEN' });
    expect(seen.byWaiting).toEqual({ outcome: 'SLUG_TAKEN' });
    expect(seen.afterSeven.outcome).toBe('CREATE');
  });

  it('APPROVAL: the proven request waits (phone kept, no institute id); again the same phone: PENDING, nothing new', async () => {
    const f = form();
    const seen = await rolledBack(owner, async (tx) => {
      await settingsIn(tx, 'APPROVAL');
      const first = await openIn(tx, f);
      const again = await openIn(tx, form({ phone: f.phone }));
      await tx.$executeRaw`SET LOCAL ROLE NONE`;
      const rows = await tx.$queryRaw<
        { state: string; phone: string; queued_reason: string; institute_id: string | null }[]
      >`SELECT state::text, phone, queued_reason, institute_id::text
        FROM signup_requests WHERE phone_hash = ${f.hash}`;
      return { first, again, rows };
    });
    expect(seen.first).toEqual({ outcome: 'PENDING', reason: 'APPROVAL_MODE' });
    expect(seen.again).toEqual({ outcome: 'PENDING' });
    expect(seen.rows).toEqual([
      {
        state: 'PENDING_APPROVAL',
        phone: f.phone,
        queued_reason: 'APPROVAL_MODE',
        institute_id: null,
      },
    ]);
  });

  it('OPEN with caps: the 4th from one address today, and past the daily cap, wait for approval', async () => {
    const seen = await rolledBack(owner, async (tx) => {
      await settingsIn(tx, 'OPEN');
      const ip = randomIp();
      const three: string[] = [];
      for (let i = 0; i < 3; i += 1) three.push((await openIn(tx, form({ ip }))).outcome);
      const fourth = await openIn(tx, form({ ip }));
      // Another address is not held back by that one.
      const other = await openIn(tx, form());
      // The day's cap: as many as went through today already.
      await tx.$executeRaw`SET LOCAL ROLE NONE`;
      const [n] = await tx.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM signup_requests
        WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Dhaka') AT TIME ZONE 'Asia/Dhaka'
          AND queued_reason IS NULL`;
      await settingsIn(tx, 'OPEN', Math.min(n!.n, 1000));
      const pastCap = await openIn(tx, form());
      return { three, fourth, other, pastCap };
    });
    expect(seen.three).toEqual(['CREATE', 'CREATE', 'CREATE']);
    expect(seen.fourth).toEqual({ outcome: 'PENDING', reason: 'ADDRESS_CAP' });
    expect(seen.other.outcome).toBe('CREATE');
    expect(seen.pastCap).toEqual({ outcome: 'PENDING', reason: 'DAILY_CAP' });
  });

  it('what a row may hold: the plain phone only while unfinished; CORE always; a known reason', async () => {
    const f = form();
    await expect(
      rolledBack(owner, async (tx) => {
        await settingsIn(tx, 'OPEN');
        const { request } = await openIn(tx, f);
        await tx.$executeRaw`SET LOCAL ROLE NONE`;
        await tx.$executeRaw`
          UPDATE signup_requests SET state = 'ABANDONED' WHERE id = ${request!.id}::uuid`;
      }),
    ).rejects.toThrow(/signup_requests_phone/);
    for (const set of [
      `modules = '{FEES}'`,
      `queued_reason = 'BECAUSE'`,
      `phone_hash = 'x'`,
      `state = 'COMPLETED', phone = NULL`,
      `last_error = 'lower case'`,
    ]) {
      await expect(
        rolledBack(owner, async (tx) => {
          await settingsIn(tx, 'OPEN');
          const { request } = await openIn(tx, form());
          await tx.$executeRaw`SET LOCAL ROLE NONE`;
          await tx.$executeRawUnsafe(
            `UPDATE signup_requests SET ${set} WHERE id = '${request!.id}'::uuid`,
          );
        }),
        set,
      ).rejects.toThrow(CHECK);
    }
  });

  // ─────────────────────────── The steps and the trial (SS-6a.7, SS-6a.8) ───────────────────────────

  it('the steps: the person, the institute, then its trial from the settings, its modules from the institute; once', async () => {
    const f = form({ modules: ['FEES'] });
    const opened = await openCommitted(f);
    expect(opened.outcome).toBe('CREATE');
    const r = opened.request!;
    // Register before the institute exists: refused, nothing changes.
    await expect(registerOn(r.id)).rejects.toThrow(/PLATFORM_SIGNUP_STATE/);
    const userId = await userStep(r);
    expect(await rowOf(owner, r.id)).toMatchObject({
      state: 'USER_READY',
      user_id: userId,
      user_created: true,
    });
    // Again with the same person: nothing (a retry; what it said of the person stays); with
    // another: refused.
    await onPlatform(
      (tx) => tx.$executeRaw`
      SELECT platform_system_signup_user(${r.id}::uuid, ${userId}::uuid, false)`,
    );
    expect(await rowOf(owner, r.id)).toMatchObject({ user_created: true });
    await expect(
      onPlatform(
        (tx) => tx.$executeRaw`
        SELECT platform_system_signup_user(${r.id}::uuid, ${randomUUID()}::uuid, true)`,
      ),
    ).rejects.toThrow(/PLATFORM_SIGNUP_STATE/);
    await expect(
      onPlatform(
        (tx) => tx.$executeRaw`
        SELECT platform_system_signup_user(${r.id}::uuid, ${userId}::uuid, NULL)`,
      ),
    ).rejects.toThrow(/PLATFORM_BAD_SIGNUP/);
    // The institute's step before the institute exists: refused.
    await expect(
      onPlatform((tx) => tx.$executeRaw`SELECT platform_system_signup_institute(${r.id}::uuid)`),
    ).rejects.toThrow(/PLATFORM_SIGNUP_NO_INSTITUTE/);
    await instituteStep(r);
    expect(await rowOf(owner, r.id)).toMatchObject({ state: 'INSTITUTE_READY' });
    // Self-serve from its insert, with no plan until its trial is registered.
    expect(await originOf(r.instituteId!)).toEqual({ origin: 'SELF_SERVE', plans: 0 });
    // The institute's modules change before the trial is registered (an owner's switch would):
    // the audit row says what the institute has, never what the request asked for.
    await withTenant(owner, r.instituteId!, (tx) =>
      tx.tenantModule.updateMany({
        where: { moduleKey: 'LIBRARY' },
        data: { enabled: true, enabledAt: new Date() },
      }),
    );
    const [settings] = await owner.$queryRaw<{ days: number; cap: number }[]>`
      SELECT trial_days AS days, trial_sms_daily_cap AS cap FROM platform_settings`;
    const today = await todayIn(owner);
    const result = await registerOn(r.id);
    expect(result).toEqual({
      registered: true,
      tenantId: r.instituteId,
      trialEndsOn: plus(today, settings!.days),
    });
    const [tenant] = await withTenant(
      owner,
      r.instituteId!,
      (tx) => tx.$queryRaw<
        { origin: string; status: string; plan_name: string | null; trial: string; sms: number }[]
      >`
        SELECT t.origin::text, t.status::text, s.plan_name, s.trial_ends_on::text AS trial,
               s.sms_daily_cap AS sms
        FROM tenants t JOIN tenant_subscriptions s ON s.tenant_id = t.id
        WHERE t.id = ${r.instituteId}::uuid`,
    );
    expect(tenant).toEqual({
      origin: 'SELF_SERVE',
      status: 'TRIAL',
      plan_name: null,
      trial: plus(today, settings!.days),
      sms: settings!.cap,
    });
    const audits = await owner.$queryRaw<
      {
        actor: string;
        admin_id: string | null;
        ip: string | null;
        details: Record<string, unknown>;
      }[]
    >`
      SELECT actor::text, admin_id::text, ip, details FROM platform_audit_logs
      WHERE target_tenant_id = ${r.instituteId}::uuid AND action = 'INSTITUTE_CREATE'`;
    expect(audits).toEqual([
      {
        actor: 'SYSTEM',
        admin_id: null,
        ip: null,
        details: {
          cause: 'SELF_SERVE_SIGNUP',
          signupRequestId: r.id,
          name: f.nameBn,
          slug: f.slug,
          instituteType: f.typeKey,
          modules: ['CORE', 'FEES', 'LIBRARY'],
          trialDays: settings!.days,
          trialEndsOn: plus(today, settings!.days),
          smsDailyCap: settings!.cap,
        },
      },
    ]);
    // The request is finished and forgets the plain phone; the modules it asked for stay.
    const [done] = await owner.$queryRaw<
      { state: string; phone: string | null; modules: string[] }[]
    >`
      SELECT state::text, phone, modules::text[] FROM signup_requests WHERE id = ${r.id}::uuid`;
    expect(done).toEqual({ state: 'COMPLETED', phone: null, modules: ['CORE', 'FEES'] });
    // Again: nothing more (no second plan row, no second audit row).
    expect(await registerOn(r.id)).toEqual({ registered: false, tenantId: r.instituteId });
    const [count] = await owner.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM platform_audit_logs
      WHERE target_tenant_id = ${r.instituteId}::uuid AND action = 'INSTITUTE_CREATE'`;
    expect(count!.n).toBe(1);
    // One self-serve trial per phone (SS-6a.13): the phone is told to sign in, whatever it asks.
    const again = await rolledBack(owner, async (tx) => {
      await settingsIn(tx, 'OPEN');
      return openIn(tx, form({ phone: f.phone }));
    });
    expect(again).toEqual({ outcome: 'SIGN_IN_INSTEAD' });
  });

  it('register refuses an institute that is not the sign-up it expects; a plan chosen meanwhile is kept', async () => {
    // Made platform-made (as an admin's create), or with another link name than the request's:
    // never the request's institute, never registered.
    const opened = await openCommitted(form());
    const r = opened.request!;
    await userStep(r);
    await provision(r, { origin: 'PLATFORM' });
    await expect(
      onPlatform((tx) => tx.$executeRaw`SELECT platform_system_signup_institute(${r.id}::uuid)`),
    ).rejects.toThrow(/PLATFORM_SIGNUP_NO_INSTITUTE/);
    await expect(registerOn(r.id)).rejects.toThrow(/PLATFORM_SIGNUP_STATE/);
    const renamed = (await openCommitted(form())).request!;
    await userStep(renamed);
    await provision(renamed, { slug: randomSlug(), origin: 'PLATFORM' });
    await expect(
      onPlatform(
        (tx) => tx.$executeRaw`
        SELECT platform_system_signup_institute(${renamed.id}::uuid)`,
      ),
    ).rejects.toThrow(/PLATFORM_SIGNUP_NO_INSTITUTE/);
    // A plan row already there (a platform admin set one after a stopped sign-up; the owner's
    // /billing waits for the registration, finding 3): billed from it, so the request is finished
    // without a trial, and the plan row is left as it was.
    const second = (await openCommitted(form())).request!;
    await userStep(second);
    await instituteStep(second);
    const seen = await rolledBack(owner, async (tx) => {
      await setSignedContext(tx, { tenantId: second.instituteId });
      await tx.$executeRaw`
        INSERT INTO tenant_subscriptions (id, tenant_id, plan_name)
        VALUES (gen_random_uuid(), ${second.instituteId}::uuid, 'Standard')`;
      await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
      const [row] = await tx.$queryRaw<{ v: unknown }[]>`
        SELECT platform_system_register_institute(${second.id}::uuid) AS v`;
      const plans = await tx.$queryRaw<
        { plan: string | null; trial: string | null; sms: number | null }[]
      >`
        SELECT plan_name AS plan, trial_ends_on::text AS trial, sms_daily_cap AS sms
        FROM tenant_subscriptions WHERE tenant_id = ${second.instituteId}::uuid`;
      const [audit] = await tx.$queryRaw<{ details: Record<string, unknown> }[]>`
        SELECT details FROM platform_audit_logs
        WHERE target_tenant_id = ${second.instituteId}::uuid AND action = 'INSTITUTE_CREATE'`;
      return { result: row!.v, plans, audit: audit?.details, request: await rowOf(tx, second.id) };
    });
    expect(seen.result).toEqual({
      registered: true,
      tenantId: second.instituteId,
      trialEndsOn: null,
    });
    // The plan kept, with the trial's SMS ceiling where it had none (the security review of 6a,
    // finding 2): a self-serve institute never sends without one.
    const [trial] = await owner.$queryRaw<{ cap: number }[]>`
      SELECT trial_sms_daily_cap AS cap FROM platform_settings`;
    expect(seen.plans).toEqual([{ plan: 'Standard', trial: null, sms: trial!.cap }]);
    expect(seen.audit).toMatchObject({
      cause: 'SELF_SERVE_SIGNUP',
      signupRequestId: second.id,
      trialEndsOn: null,
      smsDailyCap: trial!.cap,
      planBefore: true,
    });
    expect(seen.request).toMatchObject({ state: 'COMPLETED', phone: null });
    // Finished here, so no committed request is left unfinished by this file (the API's nightly
    // job would try the mismatched ones every night).
    await registerOn(second.id);
    await owner.$executeRaw`
      UPDATE signup_requests SET state = 'ABANDONED', phone = NULL, last_error = 'TEST_DONE'
      WHERE id IN (${r.id}::uuid, ${renamed.id}::uuid)`;
  });

  it('register: limits an admin set before it (no plan, no trial end) never stand for a plan; the trial is set and ends', async () => {
    // The security review of 6a, finding 1: a row of limits alone is no plan, so the institute
    // gets its trial (else it would be a trial that never ends). The admin's limits stay; an SMS
    // ceiling the admin left empty gets the trial's (finding 2).
    const [settings] = await owner.$queryRaw<{ days: number; cap: number }[]>`
      SELECT trial_days AS days, trial_sms_daily_cap AS cap FROM platform_settings`;
    const today = await todayIn(owner);
    const seen: unknown[] = [];
    for (const smsCap of [null, 20]) {
      const r = (await openCommitted(form())).request!;
      await userStep(r);
      await instituteStep(r);
      await withPlatformSession(
        platform,
        session.tokenHash,
        (tx) =>
          tx.$executeRaw`
          SELECT platform_set_limits(${r.instituteId}::uuid, 50, ${smsCap}::int, NULL)`,
      );
      const result = await registerOn(r.id);
      const [row] = await withTenant(
        owner,
        r.instituteId!,
        (tx) =>
          tx.$queryRaw<
            {
              plan: string | null;
              trial: string | null;
              sms: number | null;
              students: number | null;
            }[]
          >`
          SELECT plan_name AS plan, trial_ends_on::text AS trial, sms_daily_cap AS sms,
                 student_limit AS students
          FROM tenant_subscriptions WHERE tenant_id = ${r.instituteId}::uuid`,
      );
      const [audit] = await owner.$queryRaw<{ details: Record<string, unknown> }[]>`
        SELECT details FROM platform_audit_logs
        WHERE target_tenant_id = ${r.instituteId}::uuid AND action = 'INSTITUTE_CREATE'`;
      seen.push({ result, row, audit: audit!.details });
      expect(result).toEqual({
        registered: true,
        tenantId: r.instituteId,
        trialEndsOn: plus(today, settings!.days),
      });
    }
    expect(seen).toMatchObject([
      {
        row: { plan: null, trial: plus(today, settings!.days), sms: settings!.cap, students: 50 },
        audit: { trialEndsOn: plus(today, settings!.days), smsDailyCap: settings!.cap },
      },
      {
        row: { plan: null, trial: plus(today, settings!.days), sms: 20, students: 50 },
        audit: { trialEndsOn: plus(today, settings!.days), smsDailyCap: 20 },
      },
    ]);
  });

  it("the app inserts a SELF_SERVE institute only as the context's institute a sign-up planned, with its link name", async () => {
    const r = (await openCommitted(form())).request!;
    const RLS = /row-level security/i;
    // Before the person's step (RECEIVED): no.
    await expect(provision(r)).rejects.toThrow(RLS);
    await userStep(r);
    // Another link name, or another institute with this one: no.
    await expect(provision(r, { slug: randomSlug() })).rejects.toThrow(RLS);
    // Not a trial (review round 1, B-N1): no.
    await expect(provision(r, { status: 'ACTIVE' })).rejects.toThrow(RLS);
    await expect(provision(r, { id: randomUUID() })).rejects.toThrow(RLS);
    // In another institute's context, the planned id and link name: no (the row is not the
    // context's institute).
    const other = await createTenant(app);
    await expect(
      withTenant(
        app,
        other.id,
        (tx) => tx.$executeRaw`
        INSERT INTO tenants (id, slug, name, institute_type_id, origin)
        SELECT ${r.instituteId}::uuid, ${r.slug}, 'Mine', institute_type_id, 'SELF_SERVE'
        FROM tenants WHERE id = ${other.id}::uuid`,
      ),
    ).rejects.toThrow(RLS);
    // The planned one: yes, once.
    await instituteStep(r);
    expect(await originOf(r.instituteId!)).toEqual({ origin: 'SELF_SERVE', plans: 0 });
    // Once the request has moved on (INSTITUTE_READY), the helper names nothing.
    const [planned] = await withTenant(
      app,
      r.instituteId!,
      (tx) => tx.$queryRaw<{ slug: string | null }[]>`SELECT signup_planned_slug() AS slug`,
    );
    expect(planned).toEqual({ slug: null });
    await registerOn(r.id);
  });

  it('5a-5: a sign-up then its students: each commit records a level the institute had (no origin flip)', async () => {
    const r = (await openCommitted(form())).request!;
    await userStep(r);
    await instituteStep(r);
    // Students before the trial is registered (an owner signed in after a stopped sign-up), then
    // after: covered from the insert (self-serve, in TRIAL), each commit its real level.
    await addStudents(r.instituteId!, 3, 'A');
    // Recorded at its own commit, not later by a flip of the origin.
    expect(await studentDays(r.instituteId!)).toEqual([['CHANGE', 3]]);
    await registerOn(r.id);
    await addStudents(r.instituteId!, 2, 'B');
    expect(await studentDays(r.instituteId!)).toEqual([
      ['CHANGE', 3],
      ['CHANGE', 5],
    ]);
  });

  it("an owner's choice on /billing waits for the sign-up's registration (the security review of 6a, finding 3)", async () => {
    // A choice before it would make the plan row without an SMS ceiling (the registration writes
    // the trial's). So billing_apply_subscription refuses while the institute's sign-up is not
    // COMPLETED, and lets the same choice past that check once it is.
    const r = (await openCommitted(form())).request!;
    const userId = await userStep(r);
    await instituteStep(r);
    const choose = () =>
      rolledBack(owner, async (tx) => {
        // The owner's membership, as the API's step 3 makes it (ACTIVE), in this transaction only.
        await setSignedContext(tx, { tenantId: r.instituteId });
        await tx.$executeRaw`
          INSERT INTO memberships (id, tenant_id, user_id, role, status)
          VALUES (gen_random_uuid(), ${r.instituteId}::uuid, ${userId}::uuid, 'OWNER', 'ACTIVE')`;
        await tx.$executeRaw`SET LOCAL ROLE jantrik_auth`;
        await setSignedContext(tx, { tenantId: r.instituteId, userId });
        try {
          await tx.$queryRaw`SELECT billing_subscribe(NULL, '{}'::text[], 'x', 'y')::text`;
          return 'CHOSEN';
        } catch (error) {
          const message = (error as Error).message;
          return /BILLING_[A-Z_]+/.exec(message)?.[0] ?? message;
        }
      });
    expect(await choose()).toBe('BILLING_CLOSED');
    expect(await originOf(r.instituteId!)).toEqual({ origin: 'SELF_SERVE', plans: 0 });
    await registerOn(r.id);
    // Past the sign-up check now: the versions given are stale, so the choice stops there.
    expect(await choose()).toBe('BILLING_CHANGED');
  });

  it('a failed try is counted; a link name lost before the institute was made abandons the request', async () => {
    const seen = await rolledBack(owner, async (tx) => {
      await settingsIn(tx, 'OPEN');
      const f = form();
      const { request } = await openIn(tx, f);
      const fail = async (code: string) => {
        const [row] = await tx.$queryRaw<{ s: string }[]>`
          SELECT platform_system_signup_failed(${request!.id}::uuid, ${code}) AS s`;
        return row!.s;
      };
      const first = await fail('INTERNAL');
      const second = await fail('not a code');
      const counted = await rowOf(tx, request!.id);
      const abandoned = await fail('SLUG_TAKEN');
      const after = await rowOf(tx, request!.id);
      // The phone and the name are free again.
      const reopened = await openIn(tx, form({ phone: f.phone, slug: f.slug }));
      return { first, second, counted, abandoned, after, reopened };
    });
    expect(seen.first).toBe('RECEIVED');
    expect(seen.second).toBe('RECEIVED');
    expect(seen.counted).toMatchObject({ attempts: 2, last_error: 'UNKNOWN', state: 'RECEIVED' });
    expect(seen.abandoned).toBe('ABANDONED');
    expect(seen.after).toMatchObject({ state: 'ABANDONED', phone: null, attempts: 3 });
    expect(seen.reopened.outcome).toBe('CREATE');
  });

  // ─────────────────────────── The nightly sweep (SS-6a.11) ───────────────────────────

  it('the sweep: rejected and abandoned requests go after 90 days; a 90-day wait is abandoned; stopped ones are listed', async () => {
    const seen = await rolledBack(owner, async (tx) => {
      await settingsIn(tx, 'OPEN');
      const old = (await openIn(tx, form())).request!;
      const young = (await openIn(tx, form())).request!;
      const stopped = (await openIn(tx, form())).request!;
      const running = (await openIn(tx, form())).request!;
      await settingsIn(tx, 'APPROVAL');
      const waitingHash = form().hash;
      await openIn(tx, { ...form(), hash: waitingHash });
      await tx.$executeRaw`SET LOCAL ROLE NONE`;
      await tx.$executeRaw`
        UPDATE signup_requests SET state = 'REJECTED', phone = NULL,
               updated_at = now() - interval '91 days',
               -- Only an admin rejects a queued request, with a reason (6c's CHECKs
               -- signup_requests_rejected and signup_requests_decision_queued).
               queued_reason = 'APPROVAL_MODE',
               decided_at = now() - interval '91 days', decided_by = ${session.adminId}::uuid,
               reject_reason = 'Not an institute'
        WHERE id = ${old.id}::uuid`;
      await tx.$executeRaw`
        UPDATE signup_requests SET state = 'ABANDONED', phone = NULL,
               updated_at = now() - interval '89 days'
        WHERE id = ${young.id}::uuid`;
      await tx.$executeRaw`
        UPDATE signup_requests SET updated_at = now() - interval '16 minutes'
        WHERE id = ${stopped.id}::uuid`;
      await tx.$executeRaw`
        UPDATE signup_requests SET updated_at = now() - interval '91 days'
        WHERE phone_hash = ${waitingHash}`;
      await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
      const [run] = await tx.$queryRaw<
        { v: { deleted: number; expired: number; unfinished: Request[] } }[]
      >`SELECT platform_system_signup_sweep() AS v`;
      await tx.$executeRaw`SET LOCAL ROLE NONE`;
      const left = await tx.$queryRaw<{ which: string; state: string; phone: string | null }[]>`
        SELECT CASE WHEN id = ${young.id}::uuid THEN 'young' ELSE 'waiting' END AS which,
               state::text, phone
        FROM signup_requests
        WHERE id IN (${old.id}::uuid, ${young.id}::uuid) OR phone_hash = ${waitingHash}
        ORDER BY 1`;
      return { run: run!.v, old, young, stopped, running, left };
    });
    expect(seen.run.deleted).toBeGreaterThanOrEqual(1);
    expect(seen.run.expired).toBeGreaterThanOrEqual(1);
    const listed = seen.run.unfinished.map((u) => u.id);
    expect(listed).toContain(seen.stopped.id);
    expect(listed).not.toContain(seen.running.id);
    expect(seen.run.unfinished.find((u) => u.id === seen.stopped.id)).toMatchObject({
      state: 'RECEIVED',
      phone: expect.stringMatching(/^\+8801/),
      instituteId: seen.stopped.instituteId,
    });
    // The old rejected one is gone; the younger abandoned one stays; the long wait is abandoned.
    expect(seen.left).toEqual([
      { which: 'waiting', state: 'ABANDONED', phone: null },
      { which: 'young', state: 'ABANDONED', phone: null },
    ]);
  });

  // ─────────────────────────── Review round 1 (PR #224) ───────────────────────────

  /** platform_system_signup_open on a given platform login, in its own transaction, held open. */
  const openOn = (client: PrismaClient, f: Form, holdMs = 0) =>
    client.$transaction(
      async (t) => {
        const tx = t as unknown as TenantTx;
        const opened = await openIn(tx, f);
        if (holdMs) await tx.$executeRaw`SELECT pg_sleep(${holdMs / 1000}::float8)`;
        return opened;
      },
      { timeout: 60_000, maxWait: 30_000 },
    );
  /** `a`, then `b` `delay` ms later, on their own connections; each one's answer or error. */
  const race = async <A, B>(a: () => Promise<A>, b: () => Promise<B>, delay = 300) => {
    const settle = <T>(p: Promise<T>) =>
      p.then(
        (value) => ({ value, error: undefined as string | undefined }),
        (e: unknown) => ({ value: undefined as T | undefined, error: (e as Error).message }),
      );
    const first = settle(a());
    await new Promise((r) => setTimeout(r, delay));
    return Promise.all([first, settle(b())]);
  };
  /**
   * The settings committed (OPEN, `cap`) while `fn` runs, then put back: two connections must see
   * them. Only this file reads them (the API's tests have their own database).
   */
  const withOpenCommitted = async <T>(fn: () => Promise<T>, cap = 1000): Promise<T> => {
    const [was] = await owner.$queryRaw<{ mode: string; cap: number }[]>`
      SELECT signup_mode::text AS mode, signup_daily_cap AS cap FROM platform_settings WHERE id = 1`;
    await owner.$executeRaw`
      UPDATE platform_settings SET signup_mode = 'OPEN', signup_daily_cap = ${cap} WHERE id = 1`;
    try {
      return await fn();
    } finally {
      await owner.$executeRaw`
        UPDATE platform_settings
        SET signup_mode = ${was!.mode}::signup_mode, signup_daily_cap = ${was!.cap} WHERE id = 1`;
    }
  };
  /** Committed requests a race made: finished here, so no nightly job ever tries them. */
  const abandonCommitted = (ids: (string | undefined)[]) =>
    owner.$executeRaw`
      UPDATE signup_requests SET state = 'ABANDONED', phone = NULL, last_error = 'TEST_DONE'
      WHERE id = ANY (${ids.filter((x): x is string => !!x)}::uuid[])
        AND state IN ('RECEIVED', 'USER_READY', 'INSTITUTE_READY')`;
  const todayCount = async () => {
    const [row] = await owner.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM signup_requests
      WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Dhaka') AT TIME ZONE 'Asia/Dhaka'
        AND queued_reason IS NULL`;
    return row!.n;
  };

  it('one decision at a time (B-M2): the same phone twice at once resumes, never a raw duplicate', async () => {
    const a = form();
    const b = form({ phone: a.phone, hash: a.hash });
    const [x, y] = await withOpenCommitted(() =>
      race(
        () => openOn(platform, a, 1500),
        () => openOn(platform2, b),
      ),
    );
    await abandonCommitted([x.value?.request?.id]);
    expect(x.error).toBeUndefined();
    expect(y.error).toBeUndefined();
    expect(x.value!.outcome).toBe('CREATE');
    expect(y.value).toMatchObject({ outcome: 'RESUME', request: { id: x.value!.request!.id } });
  });

  it("one decision at a time (B-M2): an address's 4th at once waits for approval", async () => {
    const ip = randomIp();
    const [x, y] = await withOpenCommitted(async () => {
      const two = [await openOn(platform, form({ ip })), await openOn(platform, form({ ip }))];
      await abandonCommitted(two.map((o) => o.request?.id));
      return race(
        () => openOn(platform, form({ ip }), 1500),
        () => openOn(platform2, form({ ip })),
      );
    });
    await abandonCommitted([x.value?.request?.id, y.value?.request?.id]);
    expect([x.value?.outcome, y.value?.outcome]).toEqual(['CREATE', 'PENDING']);
    expect(y.value).toEqual({ outcome: 'PENDING', reason: 'ADDRESS_CAP' });
  });

  it('one decision at a time (B-M2): the last place under the daily cap goes to one of two', async () => {
    const before = await todayCount();
    const [x, y] = await withOpenCommitted(
      () =>
        race(
          () => openOn(platform, form(), 1500),
          () => openOn(platform2, form()),
        ),
      Math.min(before + 1, 1000),
    );
    await abandonCommitted([x.value?.request?.id, y.value?.request?.id]);
    expect([x.value?.outcome, y.value?.outcome]).toEqual(['CREATE', 'PENDING']);
    expect(y.value).toEqual({ outcome: 'PENDING', reason: 'DAILY_CAP' });
  });

  it('one decision at a time (B-M2): two requests never hold one link name', async () => {
    const slug = randomSlug();
    const [x, y] = await withOpenCommitted(() =>
      race(
        () => openOn(platform, form({ slug }), 1500),
        () => openOn(platform2, form({ slug })),
      ),
    );
    await abandonCommitted([x.value?.request?.id, y.value?.request?.id]);
    expect([x.value?.outcome, y.value?.outcome]).toEqual(['CREATE', 'SLUG_TAKEN']);
  });

  it('a failed try waits for an institute being made for its request, and never abandons it (B-S3)', async () => {
    const r = (await openCommitted(form())).request!;
    await userStep(r);
    // The institute's insert holds its transaction open 2 s; the failed try comes 0.8 s in, with
    // a code that abandons a request whose institute does not exist.
    const [made, failed] = await race(
      () =>
        provision(r, {
          inTx: async (tx) => {
            await tx.$executeRaw`SELECT pg_sleep(2)`;
          },
        }),
      () =>
        platform2.$transaction(async (t) => {
          const [row] = await (t as unknown as TenantTx).$queryRaw<{ s: string }[]>`
            SELECT platform_system_signup_failed(${r.id}::uuid, 'SLUG_TAKEN') AS s`;
          return row!.s;
        }),
      800,
    );
    expect(made.error).toBeUndefined();
    expect(failed).toEqual({ value: 'USER_READY', error: undefined });
    expect(await rowOf(owner, r.id)).toMatchObject({
      state: 'USER_READY',
      phone: r.phone,
      attempts: 1,
      last_error: 'SLUG_TAKEN',
    });
    // Finished as the nightly job would: the institute's step, then its trial.
    await onPlatform(
      (tx) => tx.$executeRaw`SELECT platform_system_signup_institute(${r.id}::uuid)`,
    );
    expect((await registerOn(r.id)).registered).toBe(true);
    // The phone had its trial.
    const again = await rolledBack(owner, async (tx) => {
      await settingsIn(tx, 'OPEN');
      return openIn(tx, form({ phone: r.phone!, hash: hashOf(r.phone!) }));
    });
    expect(again).toEqual({ outcome: 'SIGN_IN_INSTEAD' });
  });

  it('the trial counts from the day the institute was made, in its time zone (B-S1)', async () => {
    const r = (await openCommitted(form())).request!;
    await userStep(r);
    await instituteStep(r);
    // Stopped three days ago after its institute was made (its owner could sign in and use it
    // since), registered now.
    await owner.$executeRaw`
      UPDATE signup_requests SET created_at = created_at - interval '3 days',
             updated_at = updated_at - interval '3 days'
      WHERE id = ${r.id}::uuid`;
    await withTenant(
      owner,
      r.instituteId!,
      (tx) => tx.$executeRaw`
      UPDATE tenants SET created_at = created_at - interval '3 days'
      WHERE id = ${r.instituteId}::uuid`,
    );
    const [made] = await withTenant(
      owner,
      r.instituteId!,
      (tx) =>
        tx.$queryRaw<{ d: string }[]>`
        SELECT ((created_at AT TIME ZONE timezone)::date)::text AS d FROM tenants
        WHERE id = ${r.instituteId}::uuid`,
    );
    const [settings] = await owner.$queryRaw<{ days: number }[]>`
      SELECT trial_days AS days FROM platform_settings`;
    expect(made!.d).toBe(plus(await todayIn(owner), -3));
    expect(await registerOn(r.id)).toEqual({
      registered: true,
      tenantId: r.instituteId,
      trialEndsOn: plus(made!.d, settings!.days),
    });
  });

  it('step 2 records whether the sign-up made the person; a resumed request says so (A3)', async () => {
    const r = (await openCommitted(form())).request!;
    expect(r.userCreated).toBeNull();
    await userStep(r, false);
    expect(await rowOf(owner, r.id)).toMatchObject({ state: 'USER_READY', user_created: false });
    const resumed = await rolledBack(owner, async (tx) => {
      await settingsIn(tx, 'OPEN');
      return openIn(tx, form({ phone: r.phone!, hash: hashOf(r.phone!) }));
    });
    expect(resumed).toMatchObject({ outcome: 'RESUME', request: { id: r.id, userCreated: false } });
    // A request that reached USER_READY always says it.
    await expect(
      rolledBack(owner, async (tx) => {
        await tx.$executeRaw`
          UPDATE signup_requests SET user_created = NULL WHERE id = ${r.id}::uuid`;
      }),
    ).rejects.toThrow(CHECK);
    await abandonCommitted([r.id]);
  });

  it("the phone's unfinished request names its institute, for the owner check to pass over (A4)", async () => {
    const resumable = async (hash: string) => {
      const [row] = await onPlatform(
        (tx) =>
          tx.$queryRaw<{ id: string | null }[]>`
          SELECT platform_system_signup_resumable(${hash})::text AS id`,
      );
      return row!.id;
    };
    const f = form();
    expect(await resumable(f.hash)).toBeNull();
    const r = (await openCommitted(f)).request!;
    expect(await resumable(f.hash)).toBe(r.instituteId);
    await userStep(r);
    await instituteStep(r);
    expect(await resumable(f.hash)).toBe(r.instituteId);
    await registerOn(r.id);
    // Finished: nothing to resume (the owner signs in).
    expect(await resumable(f.hash)).toBeNull();
    // Waiting for approval: no institute yet.
    const waiting = await rolledBack(owner, async (tx) => {
      await settingsIn(tx, 'APPROVAL');
      const g = form();
      await openIn(tx, g);
      await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
      const [row] = await tx.$queryRaw<{ id: string | null }[]>`
        SELECT platform_system_signup_resumable(${g.hash})::text AS id`;
      return row!.id;
    });
    expect(waiting).toBeNull();
    await expect(
      onPlatform((tx) => tx.$queryRaw`SELECT platform_system_signup_resumable('x')`),
    ).rejects.toThrow(/PLATFORM_BAD_SIGNUP/);
  });

  it('names: control, bidi and invisible characters are refused by the function and the table (A2)', async () => {
    const bad = [
      { ownerName: 'Rahima\n\u0007Khatun' },
      { nameEn: 'School \u202Eloohcs' },
      { nameBn: '\u200B\u200B\u200B' },
      { ownerName: 'Rahima \u2066Khatun\u2069' },
      { nameEn: '\uFEFFSchool' },
    ];
    for (const over of bad) {
      await expect(
        rolledBack(owner, async (tx) => {
          await settingsIn(tx, 'OPEN');
          await openIn(tx, form(over));
        }),
        JSON.stringify(over),
      ).rejects.toThrow(/PLATFORM_BAD_SIGNUP/);
    }
    // Bangla's joiners are names' own.
    const ok = await rolledBack(owner, async (tx) => {
      await settingsIn(tx, 'OPEN');
      return openIn(tx, form({ ownerName: 'র\u200D্যাব', nameBn: 'কৃষ্ণ\u200Cপুর স্কুল' }));
    });
    expect(ok.outcome).toBe('CREATE');
    await expect(
      rolledBack(owner, async (tx) => {
        await settingsIn(tx, 'OPEN');
        const { request } = await openIn(tx, form());
        await tx.$executeRaw`SET LOCAL ROLE NONE`;
        await tx.$executeRaw`
          UPDATE signup_requests SET owner_name = 'a' || chr(8238) || 'b'
          WHERE id = ${request!.id}::uuid`;
      }),
    ).rejects.toThrow(CHECK);
  });

  it('the functions’ reserved link names are the API’s, no more and no fewer (6b review round 1)', async () => {
    // The open's, and the approval's for an admin's pick (self-serve step 6c, review round 1).
    for (const fn of ['platform_system_signup_open', 'platform_approve_signup']) {
      const [def] = await owner.$queryRaw<{ src: string }[]>`
        SELECT pg_get_functiondef(p.oid) AS src
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = ${fn}`;
      const list = /p_slug\s+IN\s*\(([^)]*)\)/i.exec(def!.src)?.[1];
      expect(list, `the reserved list in ${fn}`).toBeDefined();
      const inSql = new Set([...list!.matchAll(/'([^']*)'/g)].map((m) => m[1]!));
      expect(inSql, fn).toEqual(new Set(RESERVED_SLUGS));
    }
  });

  it("the reserved link names are refused by the function too (B-N2), each of the API's", async () => {
    for (const slug of RESERVED_SLUGS) {
      await expect(
        rolledBack(owner, async (tx) => {
          await settingsIn(tx, 'OPEN');
          await openIn(tx, form({ slug }));
        }),
        slug,
      ).rejects.toThrow(/PLATFORM_BAD_SIGNUP/);
    }
  });

  it('the sweep forgets a completed request 90 days on: names, address and person (B-S4); one trial per phone holds', async () => {
    const seen = await rolledBack(owner, async (tx) => {
      await settingsIn(tx, 'OPEN');
      const old = form();
      const young = form();
      const o = (await openIn(tx, old)).request!;
      const y = (await openIn(tx, young)).request!;
      await tx.$executeRaw`SET LOCAL ROLE NONE`;
      for (const [id, days] of [
        [o.id, 91],
        [y.id, 89],
      ] as const) {
        await tx.$executeRaw`
          UPDATE signup_requests
          SET state = 'COMPLETED', phone = NULL, user_id = gen_random_uuid(), user_created = true,
              completed_at = now() - make_interval(days => ${days}::int)
          WHERE id = ${id}::uuid`;
      }
      await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
      const [run] = await tx.$queryRaw<{ v: { forgotten: number } }[]>`
        SELECT platform_system_signup_sweep() AS v`;
      await tx.$executeRaw`SET LOCAL ROLE NONE`;
      const rows = await tx.$queryRaw<
        {
          id: string;
          owner_name: string | null;
          bn: string | null;
          en: string | null;
          ip: string | null;
          user_id: string | null;
          forgotten: boolean;
          state: string;
          institute: boolean;
        }[]
      >`
        SELECT id::text, owner_name, institute_name_bn AS bn, institute_name_en AS en, ip,
               user_id::text, forgotten_at IS NOT NULL AS forgotten, state::text,
               institute_id IS NOT NULL AS institute
        FROM signup_requests WHERE id IN (${o.id}::uuid, ${y.id}::uuid)`;
      await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
      const again = await openIn(tx, form({ phone: old.phone, hash: old.hash }));
      return { run: run!.v, rows, o, y, again };
    });
    expect(seen.run.forgotten).toBeGreaterThanOrEqual(1);
    expect(seen.rows.find((r) => r.id === seen.o.id)).toEqual({
      id: seen.o.id,
      owner_name: null,
      bn: null,
      en: null,
      ip: null,
      user_id: null,
      forgotten: true,
      state: 'COMPLETED',
      institute: true,
    });
    expect(seen.rows.find((r) => r.id === seen.y.id)).toMatchObject({
      owner_name: 'Sign-up Owner',
      forgotten: false,
    });
    expect(seen.again).toEqual({ outcome: 'SIGN_IN_INSTEAD' });
    // Only a completed request is forgotten, and a forgotten one holds nothing of the person.
    for (const set of [`forgotten_at = now()`, `owner_name = NULL`, `ip = NULL`]) {
      await expect(
        rolledBack(owner, async (tx) => {
          await settingsIn(tx, 'OPEN');
          const { request } = await openIn(tx, form());
          await tx.$executeRaw`SET LOCAL ROLE NONE`;
          await tx.$executeRawUnsafe(
            `UPDATE signup_requests SET ${set} WHERE id = '${request!.id}'::uuid`,
          );
        }),
        set,
      ).rejects.toThrow(CHECK);
    }
  });

  it('the sweep lists the least recently tried first, so a request that keeps failing waits its turn (B-N6)', async () => {
    const seen = await rolledBack(owner, async (tx) => {
      await settingsIn(tx, 'OPEN');
      const older = (await openIn(tx, form())).request!;
      const newer = (await openIn(tx, form())).request!;
      await tx.$executeRaw`SET LOCAL ROLE NONE`;
      // The older one failed 16 minutes ago; the newer one was last tried an hour ago.
      await tx.$executeRaw`
        UPDATE signup_requests SET created_at = now() - interval '3 hours',
               updated_at = now() - interval '16 minutes', attempts = 5, last_error = 'INTERNAL'
        WHERE id = ${older.id}::uuid`;
      await tx.$executeRaw`
        UPDATE signup_requests SET created_at = now() - interval '2 hours',
               updated_at = now() - interval '1 hour'
        WHERE id = ${newer.id}::uuid`;
      await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
      const [run] = await tx.$queryRaw<{ v: { unfinished: Request[] } }[]>`
        SELECT platform_system_signup_sweep() AS v`;
      const ids = run!.v.unfinished.map((u) => u.id);
      return { older: ids.indexOf(older.id), newer: ids.indexOf(newer.id) };
    });
    expect(seen.newer).toBeGreaterThanOrEqual(0);
    expect(seen.older).toBeGreaterThan(seen.newer);
  });

  it('the requests an institute has unfinished are found by an index (B-N3)', async () => {
    const [index] = await owner.$queryRaw<{ def: string }[]>`
      SELECT indexdef AS def FROM pg_indexes
      WHERE tablename = 'signup_requests' AND indexname = 'signup_requests_unfinished_institute_idx'`;
    expect(index?.def).toMatch(/\(institute_id\) WHERE \(state <> 'COMPLETED'::signup_state\)/);
  });

  it("a sign-up code's row in the platform SMS log may hold the phone masked, nothing else may", async () => {
    const insert = (phone: string, purpose: string) =>
      rolledBack(
        owner,
        (tx) => tx.$executeRaw`
        INSERT INTO platform_sms_logs (id, phone, purpose, status, segments)
        VALUES (gen_random_uuid(), ${phone}, ${purpose}::platform_sms_purpose, 'SENT', 1)`,
      );
    await insert('+88017XXXXX678', 'OTP');
    await insert('+8801712345678', 'OTP');
    await expect(insert('+88017XXXXX678', 'TRIAL_REMINDER')).rejects.toThrow(CHECK);
    await expect(insert('+880XXXXXXXXXX', 'OTP')).rejects.toThrow(CHECK);
  });

  it("the trial marker: no role may update tenants.origin (a sign-up's institute is self-serve from its insert)", async () => {
    const writers = await owner.$queryRaw<{ grantee: string }[]>`
      SELECT DISTINCT grantee::text FROM information_schema.column_privileges
      WHERE table_name = 'tenants' AND column_name = 'origin' AND privilege_type = 'UPDATE'
        AND grantee <> 'jantrik_owner'
      ORDER BY 1`;
    expect(writers).toEqual([]);
    // The app's own role has no UPDATE on tenants at all (part 2 of the platform).
    await expect(
      app.$executeRaw`UPDATE tenants SET origin = 'SELF_SERVE' WHERE false`,
    ).rejects.toThrow(DENIED);
  });

  // ─────────────────────────── Review round 2 (1 Jan 2027) ───────────────────────────

  it("the phone's unfinished request is its own, never another phone's newer one (review round 2, M9)", async () => {
    const resumable = async (hash: string) => {
      const [row] = await onPlatform(
        (tx) =>
          tx.$queryRaw<{ id: string | null }[]>`
          SELECT platform_system_signup_resumable(${hash})::text AS id`,
      );
      return row!.id;
    };
    const mine = form();
    const r = (await openCommitted(mine)).request!;
    // Another phone's, unfinished and newer.
    const theirs = form();
    const o = (await openCommitted(theirs)).request!;
    try {
      expect(await resumable(mine.hash)).toBe(r.instituteId);
      expect(await resumable(theirs.hash)).toBe(o.instituteId);
      expect(await resumable(form().hash)).toBeNull();
    } finally {
      await abandonCommitted([r.id, o.id]);
    }
  });

  it("the app inserts a sign-up's institute only made now, in Asia/Dhaka; its trial never counts from a later day (review round 2, B)", async () => {
    const r = (await openCommitted(form())).request!;
    await userStep(r);
    const RLS = /row-level security/i;
    /** The planned institute inserted by the app, rolled back: `createdAt` is SQL. */
    const insert = (createdAt: string, timezone: string) =>
      rolledBack(app, async (tx) => {
        await setSignedContext(tx, { tenantId: r.instituteId });
        await tx.$executeRawUnsafe(
          `INSERT INTO tenants (id, slug, name, institute_type_id, origin, status, timezone,
                                created_at)
           SELECT $1::uuid, $2, 'Mine', it.id, 'SELF_SERVE', 'TRIAL', $3, ${createdAt}
           FROM institute_types it WHERE it.key = $4`,
          r.instituteId,
          r.slug,
          timezone,
          r.instituteTypeKey,
        );
      });
    // As made: now, in Asia/Dhaka (the only zone at launch); Prisma's created_at is the API's
    // clock as it sends the insert, a little after the statement's start (a minute's slack).
    await insert('now()', 'Asia/Dhaka');
    await insert(`statement_timestamp() + interval '50 seconds'`, 'Asia/Dhaka');
    // Made "a year from now" (B's probe: a trial that would end a year late), or past the slack.
    await expect(insert(`now() + interval '365 days'`, 'Asia/Dhaka')).rejects.toThrow(RLS);
    await expect(
      insert(`statement_timestamp() + interval '70 seconds'`, 'Asia/Dhaka'),
    ).rejects.toThrow(RLS);
    // Another zone moves its first day by one either way.
    await expect(insert('now()', 'Asia/Kolkata')).rejects.toThrow(RLS);
    await expect(insert('now()', 'Pacific/Kiritimati')).rejects.toThrow(RLS);
    // Made, then moved a year ahead by the owner role: the trial still counts from today.
    await instituteStep(r);
    await withTenant(
      owner,
      r.instituteId!,
      (tx) => tx.$executeRaw`
      UPDATE tenants SET created_at = now() + interval '365 days'
      WHERE id = ${r.instituteId}::uuid`,
    );
    const [settings] = await owner.$queryRaw<{ days: number }[]>`
      SELECT trial_days AS days FROM platform_settings`;
    expect(await registerOn(r.id)).toEqual({
      registered: true,
      tenantId: r.instituteId,
      trialEndsOn: plus(await todayIn(owner), settings!.days),
    });
  });

  it('made now never means a later Dhaka day: an insert at 23:59:30 with a created_at of 00:00:20 is refused (review round 3, nit)', async () => {
    const madeNow = async (createdAt: string, statementAt: string) => {
      const [row] = await app.$queryRaw<{ ok: boolean }[]>`
        SELECT signup_made_now(${createdAt}::timestamptz, ${statementAt}::timestamptz) AS ok`;
      return row!.ok;
    };
    // The reviewer's boundary: the statement at 23:59:30 Dhaka, created_at 50 s later, past
    // midnight; a registration run after midnight would count the trial from the next day.
    expect(await madeNow('2027-01-01T18:00:20Z', '2027-01-01T17:59:30Z')).toBe(false);
    // The same 50 s inside one Dhaka day pass, before midnight and after it.
    expect(await madeNow('2027-01-01T17:59:20Z', '2027-01-01T17:58:30Z')).toBe(true);
    expect(await madeNow('2027-01-01T18:01:10Z', '2027-01-01T18:00:20Z')).toBe(true);
    // Past the minute on the same day, refused as before; any earlier time passes.
    expect(await madeNow('2027-01-01T10:01:01Z', '2027-01-01T10:00:00Z')).toBe(false);
    expect(await madeNow('2026-12-31T10:00:00Z', '2027-01-01T10:00:00Z')).toBe(true);
    // The policy asks it of each sign-up's insert, at the statement's start.
    const [policy] = await owner.$queryRaw<{ check: string }[]>`
      SELECT with_check AS check FROM pg_policies
      WHERE tablename = 'tenants' AND policyname = 'app_insert_platform_origin'`;
    expect(policy!.check).toContain('signup_made_now(created_at, statement_timestamp())');
    // The policy runs as the inserting role: jantrik_app runs it, and no other login or PUBLIC.
    const [who] = await owner.$queryRaw<{ who: string[] }[]>`
      SELECT ARRAY(SELECT x FROM unnest(ARRAY['public', 'jantrik_app', 'jantrik_platform_app',
                                              'jantrik_login_app', 'jantrik_ingest_app',
                                              'jantrik_platform']) AS x
                   WHERE has_function_privilege(x, 'signup_made_now(timestamptz, timestamptz)',
                                                'EXECUTE')
                   ORDER BY 1) AS who`;
    expect(who!.who).toEqual(['jantrik_app']);
  });

  it('step 2 on a forgotten request is refused, as on any finished one of another person (review round 2, B nit)', async () => {
    const tried = (userId: string) =>
      rolledBack(owner, async (tx) => {
        await settingsIn(tx, 'OPEN');
        const { request } = await openIn(tx, form());
        await tx.$executeRaw`SET LOCAL ROLE NONE`;
        await tx.$executeRaw`
          UPDATE signup_requests
          SET state = 'COMPLETED', phone = NULL, user_id = NULL, user_created = true,
              completed_at = now() - interval '91 days', forgotten_at = now(), owner_name = NULL,
              institute_name_bn = NULL, institute_name_en = NULL, ip = NULL
          WHERE id = ${request!.id}::uuid`;
        await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
        await tx.$queryRaw`
          SELECT platform_system_signup_user(${request!.id}::uuid, ${userId}::uuid, true)::text`;
      });
    await expect(tried(randomUUID())).rejects.toThrow(/PLATFORM_SIGNUP_STATE/);
  });

  it('names (review round 2): default-ignorable characters and runs of over 4 marks are refused by the function and the table; real Bangla passes', async () => {
    const bad = [
      { ownerName: 'Rahima\u034FKhatun' },
      { ownerName: 'Rahima \uFE0F' },
      { nameEn: 'School \u{E0100}' },
      { nameBn: 'স্কুল\u17B4' },
      { nameBn: 'স্কুল\u17B5' },
      { nameEn: 'School \u{110BD}' },
      { nameEn: 'School \u{1D173}' },
      { ownerName: `R${'\u0301'.repeat(5)}ahima` },
      { nameBn: `স${'\u09BC'.repeat(119)}` },
    ];
    for (const over of bad) {
      await expect(
        rolledBack(owner, async (tx) => {
          await settingsIn(tx, 'OPEN');
          await openIn(tx, form(over));
        }),
        JSON.stringify(over),
      ).rejects.toThrow(/PLATFORM_BAD_SIGNUP/);
    }
    // Conjuncts, a vowel sign with candrabindu (and a nukta), the joiners, four marks at most.
    for (const over of [
      { ownerName: 'লক্ষ্মী রানী', nameBn: 'চাঁদপুর স্কুল' },
      { ownerName: 'র\u200D্যাব', nameBn: 'কৃষ্ণ\u200Cপুর ড\u09BC\u09BE\u0981 স্কুল' },
      { ownerName: `R${'\u0301'.repeat(4)}ahima` },
    ]) {
      const ok = await rolledBack(owner, async (tx) => {
        await settingsIn(tx, 'OPEN');
        return openIn(tx, form(over));
      });
      expect(ok.outcome, JSON.stringify(over)).toBe('CREATE');
    }
    for (const value of [`'a' || chr(917760) || 'b'`, `'a' || repeat(chr(769), 5)`]) {
      await expect(
        rolledBack(owner, async (tx) => {
          await settingsIn(tx, 'OPEN');
          const { request } = await openIn(tx, form());
          await tx.$executeRaw`SET LOCAL ROLE NONE`;
          await tx.$executeRawUnsafe(
            `UPDATE signup_requests SET institute_name_en = ${value}
             WHERE id = '${request!.id}'::uuid`,
          );
        }),
        value,
      ).rejects.toThrow(CHECK);
    }
  });

  it("a self-serve institute's admission code is logged as it is issued, only with room under its ceiling (review round 2, A)", async () => {
    type Room = { ceiling: number | null; smsLogId?: string | null };
    const code = async (
      tenantId: string,
      day: string,
      phone = '+8801711000000',
      body = 'Code ••••••',
      segments = 1,
    ) => {
      const [row] = await onPlatform(
        (tx) =>
          tx.$queryRaw<{ v: Room }[]>`
          SELECT platform_system_admission_code(${tenantId}::uuid, ${day}::date, ${phone},
                                                ${body}, ${segments}::int) AS v`,
      );
      return row!.v;
    };
    const codesOf = (tenantId: string) =>
      withTenant(
        owner,
        tenantId,
        (tx) =>
          tx.$queryRaw<
            {
              phone: string;
              purpose: string;
              status: string;
              segments: number;
              body: string;
              day: string;
            }[]
          >`
          SELECT phone, purpose::text, status::text, segments::int, body, local_date::text AS day
          FROM sms_logs WHERE purpose = 'ADMISSION_OTP' ORDER BY created_at, id`,
      );
    const today = await todayIn(owner);
    // A platform-made institute: nothing written (its job logs its code, as before).
    const made = await createTenant(app);
    expect(await code(made.id, today)).toEqual({ ceiling: null });
    expect(await codesOf(made.id)).toEqual([]);
    // A sign-up's: no room until its trial is registered (no ceiling yet is 0).
    const r = (await openCommitted(form())).request!;
    await userStep(r);
    await instituteStep(r);
    expect(await code(r.instituteId!, today)).toEqual({ ceiling: 0, smsLogId: null });
    await registerOn(r.id);
    const [trial] = await owner.$queryRaw<{ cap: number }[]>`
      SELECT trial_sms_daily_cap AS cap FROM platform_settings`;
    const cap = trial!.cap;
    // Today's SMS that count (queued or sent, the codes too) leave 2 places; failed, held and
    // cancelled ones, and other days', do not count.
    await withTenant(
      owner,
      r.instituteId!,
      (tx) => tx.$executeRaw`
      INSERT INTO sms_logs (id, tenant_id, phone, purpose, status, segments, body, local_date,
                            send_after)
      SELECT gen_random_uuid(), ${r.instituteId}::uuid, '+8801711000000', p::sms_purpose,
             s::sms_status, 1, 'x', d, now()
      FROM (SELECT 'ATTENDANCE_ABSENT', 'QUEUED', ${today}::date
            FROM generate_series(1, ${cap - 3}::int)
            UNION ALL VALUES ('ADMISSION_OTP', 'SENT', ${today}::date),
                             ('FEE_RECEIPT', 'FAILED', ${today}::date),
                             ('ATTENDANCE_ABSENT', 'HELD_OVER_LIMIT', ${today}::date),
                             ('BROADCAST', 'CANCELLED', ${today}::date),
                             ('BROADCAST', 'SENT', ${today}::date - 1)) AS v(p, s, d)`,
    );
    const first = await code(r.instituteId!, today, '+8801812345678', 'কোড ••••••', 2);
    expect(first).toEqual({ ceiling: cap, smsLogId: expect.any(String) });
    expect((await code(r.instituteId!, today)).smsLogId).toEqual(expect.any(String));
    expect(await code(r.instituteId!, today)).toEqual({ ceiling: cap, smsLogId: null });
    // Another day has its own room.
    expect((await code(r.instituteId!, plus(today, 1))).smsLogId).toEqual(expect.any(String));
    const logged = await codesOf(r.instituteId!);
    expect(logged.filter((l) => l.status === 'QUEUED')).toEqual([
      {
        phone: '+8801812345678',
        purpose: 'ADMISSION_OTP',
        status: 'QUEUED',
        segments: 2,
        body: 'কোড ••••••',
        day: today,
      },
      {
        phone: '+8801711000000',
        purpose: 'ADMISSION_OTP',
        status: 'QUEUED',
        segments: 1,
        body: 'Code ••••••',
        day: today,
      },
      {
        phone: '+8801711000000',
        purpose: 'ADMISSION_OTP',
        status: 'QUEUED',
        segments: 1,
        body: 'Code ••••••',
        day: plus(today, 1),
      },
    ]);
    // What is no code's row is refused.
    for (const [phone, body, segments] of [
      ['+880171100000', 'Code', 1],
      ['+8801711000000', '', 1],
      ['+8801711000000', 'Code', 0],
      ['+8801711000000', 'Code', 11],
      ['+8801711000000', 'x'.repeat(1001), 1],
    ] as [string, string, number][]) {
      await expect(
        code(r.instituteId!, plus(today, 2), phone, body, segments),
        JSON.stringify([phone, body.length, segments]),
      ).rejects.toThrow(/PLATFORM_BAD_REQUEST/);
    }
    await expect(code(randomUUID(), today)).rejects.toThrow(/PLATFORM_NOT_FOUND/);
    // Its rights: only the platform login runs it, under READ COMMITTED; jantrik_platform may
    // insert only a queued admission code's row, only these columns.
    const [grants] = await owner.$queryRaw<{ who: string[]; columns: string[]; policy: string }[]>`
      SELECT ARRAY(SELECT x FROM unnest(ARRAY['public', 'jantrik_app', 'jantrik_platform_app',
                                              'jantrik_login_app', 'jantrik_ingest_app']) AS x
                   WHERE has_function_privilege(x,
                     'platform_system_admission_code(uuid,date,text,text,integer)', 'EXECUTE')
                   ORDER BY 1) AS who,
             ARRAY(SELECT a.attname::text FROM pg_attribute a
                   WHERE a.attrelid = 'sms_logs'::regclass AND a.attnum > 0 AND NOT a.attisdropped
                     AND has_column_privilege('jantrik_platform', 'sms_logs', a.attname, 'INSERT')
                   ORDER BY 1) AS columns,
             (SELECT p.polcmd::text || ' ' || pg_get_expr(p.polwithcheck, p.polrelid)
              FROM pg_policy p WHERE p.polrelid = 'sms_logs'::regclass
                AND p.polroles = ARRAY['jantrik_platform'::regrole::oid]
                AND p.polcmd = 'a') AS policy`;
    expect(grants).toEqual({
      who: ['jantrik_platform_app'],
      columns: [
        'body',
        'id',
        'local_date',
        'phone',
        'purpose',
        'segments',
        'send_after',
        'status',
        'tenant_id',
      ],
      policy: "a ((purpose = 'ADMISSION_OTP'::sms_purpose) AND (status = 'QUEUED'::sms_status))",
    });
    for (const isolationLevel of ['RepeatableRead', 'Serializable'] as const) {
      await expect(
        platform.$transaction(
          (tx) => tx.$queryRaw`
          SELECT platform_system_admission_code(${made.id}::uuid, ${today}::date,
                                                '+8801711000000', 'Code', 1)`,
          { isolationLevel },
        ),
      ).rejects.toThrow(/PLATFORM_READ_COMMITTED/);
    }
  });
});
