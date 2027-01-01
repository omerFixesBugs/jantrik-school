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
import {
  appClient,
  newPlatformSession,
  ownerClient,
  platformClient,
  randomPhone,
  setSignedContext,
  testYear,
  yearRange,
} from './helpers.js';

// Self-serve step 6c (docs/plans/self-serve-saas.md → "Part 2 as built: the platform side (6c)"):
// a platform admin lists the sign-up requests (SS-6c.3), approves a waiting one (SS-6c.4), rejects
// it (SS-6c.6), grants a phone another trial (SS-6c.7), and the admin's create asks whether a
// request holds a link name (SS-6c.9); the settings read and the institute list's new filters
// (SS-6c.1, SS-6c.8).
//
// As signup-requests.test.ts: the database is shared and never wiped, so a settings change is
// committed by no test here; a waiting request is written in a transaction that sets APPROVAL,
// opens and puts the settings back before it commits. Whatever a test commits it finishes
// (abandoned, or a completed self-serve trial ending in the future).

const CHECK = /violates check constraint/i;
const SESSION = /platform session required/;
const ROLLBACK = new Error('rolled back on purpose');
const IP = '127.0.0.1';

const hashOf = (phone: string) => createHash('sha256').update(`test:${phone}`).digest('hex');
const randomIp = () =>
  `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
const randomSlug = () => `sd-${randomUUID().slice(0, 8)}`;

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
    locale: 'en',
    ownerName: 'Waiting Owner',
    nameBn: 'অপেক্ষার স্কুল',
    nameEn: 'Waiting School',
    typeKey: 'NCTB_SCHOOL_BN',
    slug: randomSlug(),
    modules: ['FEES', 'EXAMS'],
    studentCount: 240,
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
  userCreated: boolean | null;
  instituteId: string | null;
  attempts: number;
  createdAt: string;
  decidedAt: string | null;
}
interface Opened {
  outcome: string;
  reason?: string;
  request?: Request;
}
interface Listed {
  id: string;
  state: string;
  queued_reason: string | null;
  decided_at: Date | null;
  decided_by_name: string | null;
  reject_reason: string | null;
  trial_released_at: Date | null;
  trial_released_by_name: string | null;
  trial_release_reason: string | null;
  institute_id: string | null;
  institute_name: string | null;
  institute_slug: string | null;
  institute_name_bn: string | null;
  institute_name_en: string | null;
  type_key: string;
  type_name_en: string | null;
  slug: string;
  modules: string[];
  student_count: number | null;
  terms_version: string;
  phone_masked: string | null;
  locale: string;
  forgotten: boolean;
  slug_free: boolean | null;
  total: bigint;
}

describe('self-serve step 6c: the platform decides sign-up requests', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let platform: PrismaClient;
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
        { timeout: 60_000, maxWait: 20_000 },
      )
      .catch((error: unknown) => {
        if (error !== ROLLBACK) throw error;
      });
    return result!.value;
  };
  /** What `fn` raised (its message), or null; the transaction goes on either way (a savepoint). */
  const attempt = async (tx: TenantTx, fn: () => Promise<unknown>) => {
    await tx.$executeRaw`SAVEPOINT attempt`;
    try {
      await fn();
      await tx.$executeRaw`RELEASE SAVEPOINT attempt`;
      return null;
    } catch (error) {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT attempt`;
      return (error as Error).message;
    }
  };
  /** This transaction's settings (locked until it ends); the platform functions' owner after. */
  const settingsIn = async (tx: TenantTx, mode: 'OPEN' | 'APPROVAL' | 'CLOSED', cap = 1000) => {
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
  /** The platform functions' owner with the test admin's live session. */
  const asAdmin = async (tx: TenantTx) => {
    await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
    await tx.$executeRaw`SELECT set_config('app.platform_session', ${session.tokenHash}, true)`;
  };
  const asOwner = (tx: TenantTx) => tx.$executeRaw`SET LOCAL ROLE NONE`;
  const openIn = async (tx: TenantTx, f: Form): Promise<Opened> => {
    const [row] = await tx.$queryRaw<{ v: Opened }[]>`
      SELECT platform_system_signup_open(${f.phone}, ${f.hash}, ${f.ip}, ${f.locale},
        ${f.ownerName}, ${f.nameBn}, ${f.nameEn}, ${f.typeKey}, ${f.slug}, ${f.modules}::text[],
        ${f.studentCount}::int, ${f.terms}) AS v`;
    return row!.v;
  };
  const idOf = async (client: PrismaClient | TenantTx, hash: string) => {
    const [row] = await client.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM signup_requests WHERE phone_hash = ${hash}
      ORDER BY created_at DESC LIMIT 1`;
    return row!.id;
  };
  /** A waiting request in this transaction (APPROVAL mode, then the settings back); its id. */
  const waitingIn = async (tx: TenantTx, f: Form) => {
    const was = await settingsIn(tx, 'APPROVAL');
    expect(await openIn(tx, f)).toEqual({ outcome: 'PENDING', reason: 'APPROVAL_MODE' });
    await restoreIn(tx, was);
    return idOf(tx, f.hash);
  };
  /** The same, committed. */
  const waitingCommitted = (f: Form) =>
    owner.$transaction((t) => waitingIn(t as unknown as TenantTx, f), {
      timeout: 30_000,
      maxWait: 20_000,
    });
  /** A request that went ahead at once (OPEN mode), in this transaction. */
  const receivedIn = async (tx: TenantTx, f: Form) => {
    const was = await settingsIn(tx, 'OPEN');
    const opened = await openIn(tx, f);
    await restoreIn(tx, was);
    return opened.request!;
  };
  const approveIn = async (tx: TenantTx, id: string, slug: string | null = null) => {
    const [row] = await tx.$queryRaw<{ v: Request }[]>`
      SELECT platform_approve_signup(${id}::uuid, ${slug}::text, ${IP}) AS v`;
    return row!.v;
  };
  const rejectIn = async (tx: TenantTx, id: string, reason: string) => {
    const [row] = await tx.$queryRaw<{ v: { phone: string | null; locale: string } }[]>`
      SELECT platform_reject_signup(${id}::uuid, ${reason}, ${IP}) AS v`;
    return row!.v;
  };
  const releaseIn = (tx: TenantTx, id: string, reason: string) =>
    tx.$executeRaw`SELECT platform_release_signup_trial(${id}::uuid, ${reason}, ${IP})`;
  const listIn = (
    tx: TenantTx,
    state: string | null,
    institute: string | null = null,
    offset = 0,
    limit = 100,
  ) =>
    tx.$queryRaw<Listed[]>`
      SELECT * FROM platform_list_signup_requests(${state}::text, ${institute}::uuid,
                                                  ${offset}::int, ${limit}::int)`;
  const rowOf = async (client: PrismaClient | TenantTx, id: string) => {
    const [row] = await client.$queryRaw<
      {
        state: string;
        phone: string | null;
        slug: string;
        institute_id: string | null;
        queued_reason: string | null;
        decided_by: string | null;
        decided: boolean;
        reject_reason: string | null;
        released: boolean;
        trial_released_by: string | null;
        trial_release_reason: string | null;
      }[]
    >`SELECT state::text, phone, slug, institute_id::text, queued_reason, decided_by::text,
             decided_at IS NOT NULL AS decided, reject_reason,
             trial_released_at IS NOT NULL AS released, trial_released_by::text,
             trial_release_reason
      FROM signup_requests WHERE id = ${id}::uuid`;
    return row!;
  };
  const auditOf = (client: PrismaClient | TenantTx, id: string) =>
    client.$queryRaw<
      {
        action: string;
        actor: string;
        admin_id: string | null;
        target_tenant_id: string | null;
        entity: string | null;
        details: Record<string, unknown>;
        ip: string | null;
      }[]
    >`SELECT action, actor::text, admin_id::text, target_tenant_id::text, entity, details, ip
      FROM platform_audit_logs
      WHERE entity = 'signup_request' AND entity_id = ${id}
      ORDER BY created_at, action`;

  /** The steps (SS-6a.7), as the API's SignupSteps runs them: the person, the institute, the trial. */
  const onPlatform = <T>(fn: (tx: TenantTx) => Promise<T>) =>
    platform.$transaction((t) => fn(t as unknown as TenantTx), { timeout: 30_000 });
  const userStep = async (r: Request) => {
    const userId = await withTenant(app, r.instituteId!, (tx) =>
      findOrCreateUser(tx, r.phone!, r.ownerName),
    );
    await onPlatform(
      (tx) => tx.$executeRaw`
      SELECT platform_system_signup_user(${r.id}::uuid, ${userId}::uuid, true)`,
    );
  };
  const instituteStep = async (r: Request) => {
    await provisionTenant(app, {
      id: r.instituteId!,
      slug: r.slug,
      name: r.instituteNameBn,
      instituteTypeKey: r.instituteTypeKey,
      modules: r.modules as ModuleKey[],
      status: 'TRIAL',
      origin: 'SELF_SERVE',
      academicYear: yearRange(testYear()),
    });
    await onPlatform(
      (tx) => tx.$executeRaw`SELECT platform_system_signup_institute(${r.id}::uuid)`,
    );
  };
  const registerOn = async (id: string) => {
    const [row] = await onPlatform(
      (tx) => tx.$queryRaw<{ v: { registered: boolean; tenantId: string } }[]>`
        SELECT platform_system_register_institute(${id}::uuid) AS v`,
    );
    return row!.v;
  };
  /** A completed sign-up (OPEN mode, committed): the request and its institute's id. */
  const completedCommitted = async (f: Form) => {
    const r = await owner.$transaction((t) => receivedIn(t as unknown as TenantTx, f), {
      timeout: 30_000,
      maxWait: 20_000,
    });
    await userStep(r);
    await instituteStep(r);
    expect((await registerOn(r.id)).registered).toBe(true);
    return r;
  };
  /** Committed requests a test made and did not finish: no nightly job ever tries them. */
  const abandonCommitted = (ids: string[]) =>
    owner.$executeRaw`
      UPDATE signup_requests SET state = 'ABANDONED', phone = NULL, last_error = 'TEST_DONE'
      WHERE id = ANY (${ids}::uuid[])
        AND state IN ('RECEIVED', 'USER_READY', 'INSTITUTE_READY', 'PENDING_APPROVAL')`;
  /** The institute list's ids for one self-serve filter, searched by link name. */
  const institutesIn = async (slug: string, selfServe: string) =>
    (
      await withPlatformSession(
        platform,
        session.tokenHash,
        (tx) => tx.$queryRaw<{ id: string }[]>`
          SELECT id::text FROM platform_list_institutes(${slug}, NULL, NULL, NULL, NULL, NULL, 0,
                                                        100, ${selfServe}::text)`,
      )
    ).map((r) => r.id);

  // ─────────────────────────── The functions and their rights ───────────────────────────

  const FUNCTIONS = [
    'platform_list_signup_requests(text,uuid,integer,integer)',
    'platform_approve_signup(uuid,text,text)',
    'platform_reject_signup(uuid,text,text)',
    'platform_release_signup_trial(uuid,text,text)',
    'platform_signup_slug_held(text)',
    'platform_system_signup_released(text)',
  ];

  it('each function: a definer of jantrik_platform, pinned, EXECUTE for jantrik_platform_app only', async () => {
    for (const fn of FUNCTIONS) {
      const [row] = await owner.$queryRaw<
        { definer: boolean; owner: string; config: string[] | null; who: string[] }[]
      >`
        SELECT p.prosecdef AS definer, p.proowner::regrole::text AS owner, p.proconfig AS config,
               ARRAY(SELECT r FROM unnest(ARRAY['public', 'jantrik_app', 'jantrik_platform_app',
                                                'jantrik_login_app', 'jantrik_ingest_app']) AS r
                     WHERE has_function_privilege(r, ${fn}::regprocedure, 'EXECUTE')
                     ORDER BY 1) AS who
        FROM pg_proc p WHERE p.oid = ${fn}::regprocedure`;
      expect(row, fn).toEqual({
        definer: true,
        owner: 'jantrik_platform',
        config: ['search_path=pg_catalog, public, pg_temp'],
        who: ['jantrik_platform_app'],
      });
    }
    // The view the steps read a request through stays its owner's alone.
    const [view] = await owner.$queryRaw<{ who: string[] }[]>`
      SELECT ARRAY(SELECT r FROM unnest(ARRAY['public', 'jantrik_app', 'jantrik_platform_app',
                                              'jantrik_platform']) AS r
                   WHERE has_function_privilege(r, 'signup_request_view(uuid)', 'EXECUTE')
                   ORDER BY 1) AS who`;
    expect(view!.who).toEqual(['jantrik_platform']);
  });

  it("an admin's function needs a live session; the system one does not, and wants a hash", async () => {
    const id = randomUUID();
    for (const call of [
      platform.$queryRaw`SELECT * FROM platform_list_signup_requests(NULL, NULL, 0, 10)`,
      // A page no row matches is refused too: the gate runs before the scan.
      platform.$queryRaw`SELECT * FROM platform_list_signup_requests('WAITING', ${id}::uuid, 0, 10)`,
      platform.$queryRaw`SELECT platform_approve_signup(${id}::uuid, NULL, ${IP})`,
      platform.$queryRaw`SELECT platform_reject_signup(${id}::uuid, 'Not a school', ${IP})`,
      platform.$queryRaw`SELECT platform_release_signup_trial(${id}::uuid, 'Lost it', ${IP})`,
      platform.$queryRaw`SELECT platform_signup_slug_held('any-name')`,
      // Made again in place by 6c: still an admin's only.
      platform.$queryRaw`SELECT platform_get_settings()`,
      platform.$queryRaw`SELECT * FROM platform_list_institutes(NULL, NULL, NULL, NULL, NULL, NULL, 0, 10, 'TODAY')`,
      platform.$queryRaw`SELECT * FROM platform_list_institutes(NULL, NULL, NULL, NULL, NULL, NULL, 0, 10, 'NO_PLAN')`,
    ]) {
      await expect(call).rejects.toThrow(SESSION);
    }
    const [none] = await platform.$queryRaw<{ v: string[] }[]>`
      SELECT platform_system_signup_released(${hashOf(randomPhone())}) AS v`;
    expect(none!.v).toEqual([]);
    await expect(
      platform.$queryRaw`SELECT platform_system_signup_released('not-a-hash')`,
    ).rejects.toThrow(/PLATFORM_BAD_SIGNUP/);
    await expect(app.$queryRaw`SELECT platform_signup_slug_held('any-name')`).rejects.toThrow(
      /permission denied/i,
    );
  });

  it('approve, reject and release run under READ COMMITTED only', async () => {
    const id = randomUUID();
    for (const sql of [
      `SELECT platform_approve_signup('${id}'::uuid, NULL, '${IP}')`,
      `SELECT platform_reject_signup('${id}'::uuid, 'Not a school', '${IP}')`,
      `SELECT platform_release_signup_trial('${id}'::uuid, 'Lost it', '${IP}')`,
    ]) {
      for (const isolationLevel of ['RepeatableRead', 'Serializable'] as const) {
        await expect(
          platform.$transaction(
            async (tx) => {
              await tx.$executeRaw`SELECT set_config('app.platform_session', ${session.tokenHash}, true)`;
              return tx.$queryRawUnsafe(sql);
            },
            { isolationLevel },
          ),
          `${sql} ${isolationLevel}`,
        ).rejects.toThrow(/PLATFORM_READ_COMMITTED/);
      }
    }
  });

  // ─────────────────────────── Approve (SS-6c.4) ───────────────────────────

  it('approve: the waiting request goes on (RECEIVED, its institute id, who decided), audited; the steps then make the institute', async () => {
    const f = form();
    const id = await waitingCommitted(f);
    const view = await withPlatformSession(platform, session.tokenHash, (tx) => approveIn(tx, id));
    expect(view).toMatchObject({
      id,
      state: 'RECEIVED',
      phone: f.phone,
      locale: 'en',
      slug: f.slug,
      modules: ['CORE', 'FEES', 'EXAMS'],
      studentCount: 240,
      instituteId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      decidedAt: expect.any(String),
    });
    expect(await rowOf(owner, id)).toMatchObject({
      state: 'RECEIVED',
      queued_reason: 'APPROVAL_MODE',
      decided: true,
      decided_by: session.adminId,
      reject_reason: null,
    });
    expect(await auditOf(owner, id)).toEqual([
      {
        action: 'SIGNUP_APPROVED',
        actor: 'ADMIN',
        admin_id: session.adminId,
        target_tenant_id: null,
        entity: 'signup_request',
        details: {
          slug: f.slug,
          slugBefore: null,
          instituteType: 'NCTB_SCHOOL_BN',
          modules: ['CORE', 'FEES', 'EXAMS'],
          studentCount: 240,
          termsVersion: '2026-12-31',
          queuedReason: 'APPROVAL_MODE',
          instituteId: view.instituteId,
        },
        ip: IP,
      },
    ]);
    // The steps as for any request (SS-6a.7). Before the trial's registration the institute is
    // "self-serve, no plan" (SS-6c.8); after it, it has its trial, and was made today.
    await userStep(view);
    await instituteStep(view);
    expect(await institutesIn(f.slug, 'NO_PLAN')).toEqual([view.instituteId]);
    expect(await registerOn(id)).toMatchObject({ registered: true, tenantId: view.instituteId });
    expect(await institutesIn(f.slug, 'NO_PLAN')).toEqual([]);
    expect(await institutesIn(f.slug, 'TODAY')).toEqual([view.instituteId]);
    expect(await institutesIn(f.slug, 'ALL')).toEqual([view.instituteId]);
    expect(await institutesIn(f.slug, 'SOMETIMES')).toEqual([]);
    expect((await rowOf(owner, id)).state).toBe('COMPLETED');
  });

  it('approve refuses a request that does not wait: not found, went ahead, rejected, approved already', async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const waiting = await waitingIn(tx, form());
      const received = (await receivedIn(tx, form())).id;
      const rejected = await waitingIn(tx, form());
      await asAdmin(tx);
      await rejectIn(tx, rejected, 'Not an institute');
      await approveIn(tx, waiting);
      return {
        missing: await attempt(tx, () => approveIn(tx, randomUUID())),
        received: await attempt(tx, () => approveIn(tx, received)),
        rejected: await attempt(tx, () => approveIn(tx, rejected)),
        again: await attempt(tx, () => approveIn(tx, waiting)),
        rejectApproved: await attempt(tx, () => rejectIn(tx, waiting, 'Changed my mind')),
        rejectReceived: await attempt(tx, () => rejectIn(tx, received, 'Not an institute')),
        audits: (await auditOf(tx, waiting)).map((a) => a.action),
      };
    });
    expect(seen.missing).toMatch(/PLATFORM_NOT_FOUND/);
    expect(seen.received).toMatch(/PLATFORM_SIGNUP_NOT_WAITING/);
    expect(seen.rejected).toMatch(/PLATFORM_SIGNUP_NOT_WAITING/);
    expect(seen.again).toMatch(/PLATFORM_SIGNUP_NOT_WAITING/);
    expect(seen.rejectApproved).toMatch(/PLATFORM_SIGNUP_NOT_WAITING/);
    expect(seen.rejectReceived).toMatch(/PLATFORM_SIGNUP_NOT_WAITING/);
    expect(seen.audits).toEqual(['SIGNUP_APPROVED']);
  });

  it("approve checks the link name again: an institute's, another live request's (a hold lasts 7 days), or the admin's pick (audited)", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      // An institute took the name while the request waited.
      const a = form();
      const aId = await waitingIn(tx, a);
      await asOwner(tx);
      const took = randomUUID();
      await setSignedContext(tx, { tenantId: took });
      await tx.$executeRaw`
        INSERT INTO tenants (id, slug, name, institute_type_id)
        SELECT ${took}::uuid, ${a.slug}, 'Took the name', id
        FROM institute_types WHERE key = 'NCTB_SCHOOL_BN'`;
      await tx.$executeRaw`SELECT set_config('app.context', '', true)`;
      // Another request went ahead with the name once this one had waited 7 days.
      const b = form();
      const bId = await waitingIn(tx, b);
      await asOwner(tx);
      await tx.$executeRaw`
        UPDATE signup_requests SET created_at = now() - interval '8 days' WHERE id = ${bId}::uuid`;
      const other = await receivedIn(tx, form({ slug: b.slug }));
      // A third, free.
      const c = form();
      const cId = await waitingIn(tx, c);
      await asAdmin(tx);
      const listed = await listIn(tx, 'WAITING');
      const free = Object.fromEntries(
        listed.filter((r) => [aId, bId, cId].includes(r.id)).map((r) => [r.id, r.slug_free]),
      );
      const picked = randomSlug();
      return {
        free,
        other: other.state,
        a: await attempt(tx, () => approveIn(tx, aId)),
        b: await attempt(tx, () => approveIn(tx, bId)),
        // The admin's pick: not the other institute's, not a held one, a valid link name.
        aTaken: await attempt(tx, () => approveIn(tx, aId, b.slug)),
        bad: await attempt(tx, () => approveIn(tx, aId, 'Not A Slug')),
        short: await attempt(tx, () => approveIn(tx, aId, 'ab')),
        reserved: await attempt(tx, () => approveIn(tx, aId, 'platform')),
        heldByC: await attempt(tx, () => approveIn(tx, aId, c.slug)),
        aPicked: (await approveIn(tx, aId, picked)).slug,
        picked,
        aRow: await rowOf(tx, aId),
        aAudit: (await auditOf(tx, aId)).map((x) => x.details),
        a0: a.slug,
        // The same name the admin picked is now held by the approved request.
        cTakes: await attempt(tx, () => approveIn(tx, cId, picked)),
        cOwn: (await approveIn(tx, cId)).slug,
        c0: c.slug,
      };
    });
    expect(seen.other).toBe('RECEIVED');
    expect(Object.values(seen.free).sort()).toEqual([false, false, true]);
    expect(seen.a).toMatch(/PLATFORM_SLUG_TAKEN/);
    expect(seen.b).toMatch(/PLATFORM_SLUG_TAKEN/);
    expect(seen.aTaken).toMatch(/PLATFORM_SLUG_TAKEN/);
    expect(seen.bad).toMatch(/PLATFORM_BAD_SLUG/);
    expect(seen.short).toMatch(/PLATFORM_BAD_SLUG/);
    expect(seen.reserved).toMatch(/PLATFORM_BAD_SLUG/);
    expect(seen.heldByC).toMatch(/PLATFORM_SLUG_TAKEN/);
    expect(seen.aPicked).toBe(seen.picked);
    expect(seen.aRow).toMatchObject({ state: 'RECEIVED', slug: seen.picked });
    expect(seen.aAudit).toEqual([
      expect.objectContaining({ slug: seen.picked, slugBefore: seen.a0 }),
    ]);
    expect(seen.cTakes).toMatch(/PLATFORM_SLUG_TAKEN/);
    expect(seen.cOwn).toBe(seen.c0);
  });

  it('approve refuses a request whose type is no longer offered', async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const id = await waitingIn(tx, form());
      await asOwner(tx);
      await tx.$executeRaw`UPDATE institute_types SET is_active = false WHERE key = 'NCTB_SCHOOL_BN'`;
      await asAdmin(tx);
      return { refused: await attempt(tx, () => approveIn(tx, id)), row: await rowOf(tx, id) };
    });
    expect(seen.refused).toMatch(/PLATFORM_SIGNUP_TYPE_GONE/);
    expect(seen.row).toMatchObject({ state: 'PENDING_APPROVAL', decided: false });
  });

  it('two admins approve at once: one approval, one institute id', async () => {
    const f = form();
    const id = await waitingCommitted(f);
    const approveOn = (client: PrismaClient, holdMs = 0) =>
      withPlatformSession(
        client,
        session.tokenHash,
        async (tx) => {
          const view = await approveIn(tx, id);
          if (holdMs) await tx.$executeRaw`SELECT pg_sleep(${holdMs / 1000}::float8)`;
          return view;
        },
        { timeout: 60_000, maxWait: 30_000 },
      );
    const settle = <T>(p: Promise<T>) =>
      p.then(
        (value) => ({ value, error: undefined as string | undefined }),
        (e: unknown) => ({ value: undefined as T | undefined, error: (e as Error).message }),
      );
    const first = settle(approveOn(platform, 1500));
    await new Promise((r) => setTimeout(r, 300));
    const [x, y] = await Promise.all([first, settle(approveOn(platform2))]);
    const row = await rowOf(owner, id);
    const audits = await auditOf(owner, id);
    await abandonCommitted([id]);
    expect(x.error).toBeUndefined();
    expect(y.error).toMatch(/PLATFORM_SIGNUP_NOT_WAITING/);
    expect(row).toMatchObject({ state: 'RECEIVED', institute_id: x.value!.instituteId });
    expect(audits.map((a) => a.action)).toEqual(['SIGNUP_APPROVED']);
  });

  it("approve holds the open's lock: an open for the same name meanwhile waits, then finds it taken (review round 1)", async () => {
    const f = form();
    const id = await waitingCommitted(f);
    // Waiting over 7 days: its name no longer holds an open off (SS-6a.30), so only the lock keeps
    // the approval's check and an open's apart.
    await owner.$executeRaw`
      UPDATE signup_requests SET created_at = now() - interval '8 days' WHERE id = ${id}::uuid`;
    const settle = <T>(p: Promise<T>) =>
      p.then(
        (value) => ({ value, error: undefined as string | undefined }),
        (e: unknown) => ({ value: undefined as T | undefined, error: (e as Error).message }),
      );
    const approving = settle(
      withPlatformSession(
        platform,
        session.tokenHash,
        async (tx) => {
          const view = await approveIn(tx, id);
          await tx.$executeRaw`SELECT pg_sleep(1.5)`;
          return view;
        },
        { timeout: 60_000, maxWait: 30_000 },
      ),
    );
    await new Promise((r) => setTimeout(r, 300));
    const opening = settle(
      rolledBack(owner, async (tx) => {
        const was = await settingsIn(tx, 'OPEN');
        const opened = await openIn(tx, form({ slug: f.slug }));
        await restoreIn(tx, was);
        return opened;
      }),
    );
    const [approved, opened] = await Promise.all([approving, opening]);
    const row = await rowOf(owner, id);
    await abandonCommitted([id]);
    expect(approved.error).toBeUndefined();
    expect(row).toMatchObject({ state: 'RECEIVED', slug: f.slug });
    expect(opened.error).toBeUndefined();
    expect(opened.value).toEqual({ outcome: 'SLUG_TAKEN' });
  });

  it('a request waiting over 7 days holds its name no longer: a newer one with the name is free and approved (SS-6a.30)', async () => {
    const old = form();
    const seen = await rolledBack(owner, async (tx) => {
      const oldId = await waitingIn(tx, old);
      await asOwner(tx);
      await tx.$executeRaw`
        UPDATE signup_requests SET created_at = now() - interval '8 days' WHERE id = ${oldId}::uuid`;
      const newId = await waitingIn(tx, form({ slug: old.slug }));
      await asAdmin(tx);
      const [newest] = await listIn(tx, 'WAITING', null, 0, 1);
      const approved = await attempt(tx, () => approveIn(tx, newId));
      return { newId, newest, approved, row: await rowOf(tx, newId) };
    });
    expect(seen.newest).toMatchObject({ id: seen.newId, slug: old.slug, slug_free: true });
    expect(seen.approved).toBeNull();
    expect(seen.row).toMatchObject({ state: 'RECEIVED', slug: old.slug });
  });

  // ─────────────────────────── Reject (SS-6c.6) ───────────────────────────

  it('reject: a reason; REJECTED, the phone cleared (returned once), the name and the phone free; audited', async () => {
    const f = form({ locale: 'bn' });
    const seen = await rolledBack(owner, async (tx) => {
      const id = await waitingIn(tx, f);
      await asAdmin(tx);
      const short = await attempt(tx, () => rejectIn(tx, id, '  no '));
      const empty = await attempt(tx, () => rejectIn(tx, id, ''));
      const long = await attempt(tx, () => rejectIn(tx, id, 'x'.repeat(501)));
      const held = (
        await tx.$queryRaw<{ v: boolean }[]>`
        SELECT platform_signup_slug_held(${f.slug}) AS v`
      )[0]!.v;
      const answer = await rejectIn(tx, id, '  Not an institute we serve  ');
      const heldAfter = (
        await tx.$queryRaw<{ v: boolean }[]>`
        SELECT platform_signup_slug_held(${f.slug}) AS v`
      )[0]!.v;
      const row = await rowOf(tx, id);
      const audit = await auditOf(tx, id);
      const listed = (await listIn(tx, 'REJECTED')).find((r) => r.id === id);
      // The same phone may sign up again, and another person may take the name.
      const samePhone = await receivedIn(tx, form({ phone: f.phone, hash: f.hash }));
      const sameName = await receivedIn(tx, form({ slug: f.slug }));
      return {
        short,
        empty,
        long,
        held,
        answer,
        heldAfter,
        row,
        audit,
        listed,
        samePhone,
        sameName,
      };
    });
    expect(seen.short).toMatch(/PLATFORM_REASON_REQUIRED/);
    expect(seen.empty).toMatch(/PLATFORM_REASON_REQUIRED/);
    expect(seen.long).toMatch(/PLATFORM_REASON_REQUIRED/);
    expect(seen.held).toBe(true);
    expect(seen.answer).toEqual({ phone: f.phone, locale: 'bn' });
    expect(seen.heldAfter).toBe(false);
    expect(seen.row).toMatchObject({
      state: 'REJECTED',
      phone: null,
      decided: true,
      decided_by: session.adminId,
      reject_reason: 'Not an institute we serve',
      institute_id: null,
    });
    expect(seen.audit).toEqual([
      expect.objectContaining({
        action: 'SIGNUP_REJECTED',
        actor: 'ADMIN',
        admin_id: session.adminId,
        details: {
          reason: 'Not an institute we serve',
          slug: f.slug,
          queuedReason: 'APPROVAL_MODE',
        },
        ip: IP,
      }),
    ]);
    expect(seen.listed).toMatchObject({
      state: 'REJECTED',
      phone_masked: null,
      reject_reason: 'Not an institute we serve',
      decided_by_name: 'Platform Tester',
    });
    expect(seen.samePhone.state).toBe('RECEIVED');
    expect(seen.sameName.slug).toBe(f.slug);
  });

  // ─────────────────────────── Another trial (SS-6c.7) ───────────────────────────

  it('another trial: a completed request only, once, with a reason; the phone may sign up again', async () => {
    const f = form();
    const done = await completedCommitted(f);
    const seen = await rolledBack(owner, async (tx) => {
      const waiting = await waitingIn(tx, form());
      const before = await receivedIn(tx, form({ phone: f.phone, hash: f.hash })).catch(() => null);
      await asAdmin(tx);
      const [releasedBefore] = await tx.$queryRaw<{ v: string[] }[]>`
        SELECT platform_system_signup_released(${f.hash}) AS v`;
      const short = await attempt(tx, () => releaseIn(tx, done.id, 'no'));
      const notDone = await attempt(tx, () => releaseIn(tx, waiting, 'Wants another go'));
      const missing = await attempt(tx, () => releaseIn(tx, randomUUID(), 'Wants another go'));
      await releaseIn(tx, done.id, '  The first institute closed  ');
      const twice = await attempt(tx, () => releaseIn(tx, done.id, 'Again please'));
      const row = await rowOf(tx, done.id);
      const audit = await auditOf(tx, done.id);
      const listed = (await listIn(tx, 'COMPLETED', done.instituteId)).map((r) => ({
        id: r.id,
        released: r.trial_released_at !== null,
        by: r.trial_released_by_name,
        why: r.trial_release_reason,
        name: r.institute_name,
      }));
      const [released] = await tx.$queryRaw<{ v: string[] }[]>`
        SELECT platform_system_signup_released(${f.hash}) AS v`;
      const again = await receivedIn(tx, form({ phone: f.phone, hash: f.hash }));
      return {
        before,
        releasedBefore,
        short,
        notDone,
        missing,
        twice,
        row,
        audit,
        listed,
        released,
        again,
      };
    });
    // Before the release the phone's sign-up was sent to sign in (SS-6a.13): no request, and no
    // released request of its phone.
    expect(seen.before).toBeUndefined();
    expect(seen.releasedBefore!.v).toEqual([]);
    expect(seen.short).toMatch(/PLATFORM_REASON_REQUIRED/);
    expect(seen.notDone).toMatch(/PLATFORM_SIGNUP_NOT_RELEASABLE/);
    expect(seen.missing).toMatch(/PLATFORM_NOT_FOUND/);
    expect(seen.twice).toMatch(/PLATFORM_SIGNUP_NOT_RELEASABLE/);
    expect(seen.row).toMatchObject({
      state: 'COMPLETED',
      released: true,
      trial_released_by: session.adminId,
      trial_release_reason: 'The first institute closed',
    });
    expect(seen.audit.filter((a) => a.action === 'SIGNUP_TRIAL_RELEASED')).toEqual([
      expect.objectContaining({
        actor: 'ADMIN',
        admin_id: session.adminId,
        target_tenant_id: done.instituteId,
        details: { reason: 'The first institute closed', slug: f.slug },
      }),
    ]);
    expect(seen.listed).toEqual([
      {
        id: done.id,
        released: true,
        by: 'Platform Tester',
        why: 'The first institute closed',
        name: f.nameBn,
      },
    ]);
    expect(seen.released!.v).toEqual([done.instituteId]);
    expect(seen.again).toMatchObject({ state: 'RECEIVED', phone: f.phone });
  });

  // ─────────────────────────── The list (SS-6c.3) ───────────────────────────

  it('the list: by state, newest first, the phone masked, a forgotten person never shown, one page and the total', async () => {
    const done = await completedCommitted(form());
    const phone = randomPhone();
    const seen = await rolledBack(owner, async (tx) => {
      const first = await waitingIn(tx, form({ phone, hash: hashOf(phone) }));
      await asOwner(tx);
      await tx.$executeRaw`
        UPDATE signup_requests SET created_at = now() - interval '1 minute'
        WHERE id = ${first}::uuid`;
      const second = await waitingIn(tx, form());
      const received = (await receivedIn(tx, form())).id;
      // The person forgotten (SS-6a.25): the institute's own name stays.
      await asOwner(tx);
      await tx.$executeRaw`
        UPDATE signup_requests
        SET owner_name = NULL, institute_name_bn = NULL, institute_name_en = NULL, ip = NULL,
            user_id = NULL, forgotten_at = now()
        WHERE id = ${done.id}::uuid`;
      await asAdmin(tx);
      const waiting = await listIn(tx, 'WAITING');
      const all = await listIn(tx, null);
      const unfinished = await listIn(tx, 'UNFINISHED');
      const completed = await listIn(tx, 'COMPLETED', done.instituteId);
      const page = await listIn(tx, 'WAITING', null, 1, 1);
      const bogus = await listIn(tx, 'SOMETIMES');
      return { first, second, received, waiting, all, unfinished, completed, page, bogus };
    });
    const mine = seen.waiting.filter((r) => [seen.first, seen.second].includes(r.id));
    expect(mine.map((r) => r.id)).toEqual([seen.second, seen.first]);
    expect(seen.waiting.every((r) => r.state === 'PENDING_APPROVAL')).toBe(true);
    expect(mine[1]).toMatchObject({
      queued_reason: 'APPROVAL_MODE',
      phone_masked: `${phone.slice(0, 6)}XXXXX${phone.slice(-3)}`,
      institute_name_en: 'Waiting School',
      institute_name_bn: 'অপেক্ষার স্কুল',
      institute_id: null,
      institute_name: null,
      type_key: 'NCTB_SCHOOL_BN',
      type_name_en: expect.any(String),
      modules: ['CORE', 'FEES', 'EXAMS'],
      student_count: 240,
      terms_version: '2026-12-31',
      locale: 'en',
      forgotten: false,
      slug_free: true,
      decided_at: null,
    });
    expect(Number(mine[0]!.total)).toBeGreaterThanOrEqual(Math.max(2, seen.waiting.length));
    const ids = seen.all.map((r) => r.id);
    expect(ids).toContain(seen.received);
    expect(seen.unfinished.map((r) => r.id)).toContain(seen.received);
    expect(seen.unfinished.map((r) => r.id)).not.toContain(seen.first);
    expect(seen.completed).toHaveLength(1);
    expect(seen.completed[0]).toMatchObject({
      id: done.id,
      state: 'COMPLETED',
      forgotten: true,
      phone_masked: null,
      institute_name_bn: null,
      institute_name_en: null,
      institute_name: done.instituteNameBn,
      institute_slug: done.slug,
      slug_free: null,
    });
    expect(seen.page).toHaveLength(1);
    expect(seen.page[0]!.total).toBe(seen.waiting[0]!.total);
    expect(seen.bogus).toEqual([]);
  });

  it('the list: 100 a page at most, 25 unless asked, at least 1', async () => {
    const seen = await rolledBack(owner, async (tx) => {
      await asAdmin(tx);
      const [one] = await listIn(tx, null, null, 0, 1);
      // Over 100 requests in all: as many waiting ones as needed, in this transaction.
      const need = Math.max(0, 101 - Number(one?.total ?? 0));
      if (need > 0) {
        const was = await settingsIn(tx, 'APPROVAL');
        for (let i = 0; i < need; i += 1) await openIn(tx, form());
        await restoreIn(tx, was);
        await asAdmin(tx);
      }
      return {
        big: (await listIn(tx, null, null, 0, 1000)).length,
        unasked: (
          await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM platform_list_signup_requests(NULL, NULL, 0, NULL)`
        ).length,
        none: (await listIn(tx, null, null, 0, 0)).length,
      };
    });
    expect(seen).toEqual({ big: 100, unasked: 25, none: 1 });
  });

  // ─────────────────────────── The rest ───────────────────────────

  it("a held link name, for the admin's create: a live request's, not a rejected or long-waiting one's", async () => {
    const seen = await rolledBack(owner, async (tx) => {
      const live = form();
      await receivedIn(tx, live);
      const old = form();
      const oldId = await waitingIn(tx, old);
      await asOwner(tx);
      await tx.$executeRaw`
        UPDATE signup_requests SET created_at = now() - interval '8 days' WHERE id = ${oldId}::uuid`;
      await asAdmin(tx);
      const held = async (slug: string) =>
        (await tx.$queryRaw<{ v: boolean }[]>`SELECT platform_signup_slug_held(${slug}) AS v`)[0]!
          .v;
      return {
        live: await held(live.slug),
        old: await held(old.slug),
        none: await held(randomSlug()),
      };
    });
    expect(seen).toEqual({ live: true, old: false, none: false });
  });

  it('the CHECKs: only a queued request carries a decision, and a queued one goes on only by an approval (review round 1)', async () => {
    const done = await completedCommitted(form());
    const seen = await rolledBack(owner, async (tx) => {
      const waiting = await waitingIn(tx, form());
      await asOwner(tx);
      return {
        neverQueued: await attempt(
          tx,
          () => tx.$executeRaw`
          UPDATE signup_requests SET decided_at = now(), decided_by = ${session.adminId}::uuid
          WHERE id = ${done.id}::uuid`,
        ),
        goesOn: await attempt(
          tx,
          () => tx.$executeRaw`
          UPDATE signup_requests SET state = 'RECEIVED', institute_id = gen_random_uuid()
          WHERE id = ${waiting}::uuid`,
        ),
        // The nightly sweep's abandon of a request nobody decided stays allowed.
        abandoned: await attempt(
          tx,
          () => tx.$executeRaw`
          UPDATE signup_requests SET state = 'ABANDONED', phone = NULL, last_error = 'NOT_DECIDED'
          WHERE id = ${waiting}::uuid`,
        ),
      };
    });
    expect(seen.neverQueued).toMatch(/signup_requests_decision_queued/);
    expect(seen.goesOn).toMatch(/signup_requests_queued_decided/);
    expect(seen.abandoned).toBeNull();
  });

  it("the 90 days' forgetting clears another trial's reason, keeping when and who; a forgotten request's release keeps none (review round 1)", async () => {
    const released = await completedCommitted(form());
    const later = await completedCommitted(form());
    const forget = (tx: TenantTx, id: string) => tx.$executeRaw`
      UPDATE signup_requests
      SET owner_name = NULL, institute_name_bn = NULL, institute_name_en = NULL, ip = NULL,
          user_id = NULL, forgotten_at = now()
      WHERE id = ${id}::uuid`;
    const seen = await rolledBack(owner, async (tx) => {
      await asAdmin(tx);
      await releaseIn(tx, released.id, 'The first institute closed');
      await asOwner(tx);
      await tx.$executeRaw`
        UPDATE signup_requests SET completed_at = now() - interval '91 days'
        WHERE id = ${released.id}::uuid`;
      // A forgotten row keeps no reason: the CHECK.
      const kept = await attempt(tx, () => forget(tx, released.id));
      await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
      await tx.$executeRaw`SELECT platform_system_signup_sweep()`;
      const swept = await rowOf(tx, released.id);
      // Released after its forgetting: the reason in the audit only.
      await asOwner(tx);
      await forget(tx, later.id);
      await asAdmin(tx);
      await releaseIn(tx, later.id, 'Lost the first one');
      return {
        kept,
        swept,
        later: await rowOf(tx, later.id),
        audit: (await auditOf(tx, later.id)).find((a) => a.action === 'SIGNUP_TRIAL_RELEASED'),
      };
    });
    expect(seen.kept).toMatch(/signup_requests_released/);
    expect(seen.swept).toMatchObject({
      state: 'COMPLETED',
      released: true,
      trial_released_by: session.adminId,
      trial_release_reason: null,
    });
    expect(seen.later).toMatchObject({
      released: true,
      trial_released_by: session.adminId,
      trial_release_reason: null,
    });
    expect(seen.audit!.details).toMatchObject({ reason: 'Lost the first one' });
  });

  it('the institute list: a deleted self-serve institute is never "self-serve, no plan" (review round 1)', async () => {
    const f = form();
    const r = await owner.$transaction((t) => receivedIn(t as unknown as TenantTx, f), {
      timeout: 30_000,
      maxWait: 20_000,
    });
    await userStep(r);
    await instituteStep(r);
    expect(await institutesIn(f.slug, 'NO_PLAN')).toEqual([r.instituteId]);
    await withTenant(
      owner,
      r.instituteId!,
      (tx) => tx.$executeRaw`
        UPDATE tenants SET status = 'DELETED'::tenant_status WHERE id = ${r.instituteId}::uuid`,
    );
    const after = await institutesIn(f.slug, 'NO_PLAN');
    await abandonCommitted([r.id]);
    expect(after).toEqual([]);
  });

  it('the settings read the sign-up mode and the daily cap', async () => {
    const seen = await rolledBack(owner, async (tx) => {
      await settingsIn(tx, 'APPROVAL', 17);
      await asAdmin(tx);
      const [row] = await tx.$queryRaw<{ v: Record<string, unknown> }[]>`
        SELECT platform_get_settings() AS v`;
      return row!.v;
    });
    expect(seen).toMatchObject({ signupMode: 'APPROVAL', signupDailyCap: 17 });
  });

  it('the CHECKs: who decided with when; a waiting request undecided; a rejection with its reason; a release on a completed request with who and why', async () => {
    const done = await completedCommitted(form());
    const seen = await rolledBack(owner, async (tx) => {
      const waiting = await waitingIn(tx, form());
      await asOwner(tx);
      const by = session.adminId;
      return [
        await attempt(
          tx,
          () => tx.$executeRaw`
          UPDATE signup_requests SET decided_at = now() WHERE id = ${done.id}::uuid`,
        ),
        await attempt(
          tx,
          () => tx.$executeRaw`
          UPDATE signup_requests SET decided_at = now(), decided_by = ${by}::uuid
          WHERE id = ${waiting}::uuid`,
        ),
        await attempt(
          tx,
          () => tx.$executeRaw`
          UPDATE signup_requests SET state = 'REJECTED', phone = NULL, decided_at = now(),
                 decided_by = ${by}::uuid
          WHERE id = ${waiting}::uuid`,
        ),
        await attempt(
          tx,
          () => tx.$executeRaw`
          UPDATE signup_requests SET reject_reason = 'Not now' WHERE id = ${done.id}::uuid`,
        ),
        await attempt(
          tx,
          () => tx.$executeRaw`
          UPDATE signup_requests SET trial_released_at = now(), trial_released_by = ${by}::uuid,
                 trial_release_reason = 'Lost it'
          WHERE id = ${waiting}::uuid`,
        ),
        await attempt(
          tx,
          () => tx.$executeRaw`
          UPDATE signup_requests SET trial_released_at = now(), trial_released_by = ${by}::uuid
          WHERE id = ${done.id}::uuid`,
        ),
        await attempt(
          tx,
          () => tx.$executeRaw`
          UPDATE signup_requests SET trial_released_at = now(), trial_released_by = ${by}::uuid,
                 trial_release_reason = 'Lost it'
          WHERE id = ${done.id}::uuid`,
        ),
      ];
    });
    expect(seen.slice(0, 6)).toEqual(Array(6).fill(expect.stringMatching(CHECK)));
    expect(seen[6]).toBeNull();
  });

  it("a decision's SMS row in the platform SMS log holds the phone masked, never whole; a code's either", async () => {
    const insert = (phone: string, purpose: string) =>
      rolledBack(
        owner,
        (tx) => tx.$executeRaw`
        INSERT INTO platform_sms_logs (id, phone, purpose, status, segments)
        VALUES (gen_random_uuid(), ${phone}, ${purpose}::platform_sms_purpose, 'SENT', 1)`,
      );
    await insert('+88017XXXXX678', 'SIGNUP_DECISION');
    // Review round 1: its person may never have an account, so the whole phone is refused.
    await expect(insert('+8801712345678', 'SIGNUP_DECISION')).rejects.toThrow(CHECK);
    await expect(insert('+880XXXXXXXXXX', 'SIGNUP_DECISION')).rejects.toThrow(CHECK);
    // A code's row either way (a sign-up's masked, a login's whole); every other row whole only.
    await insert('+88017XXXXX678', 'OTP');
    await insert('+8801712345678', 'OTP');
    await insert('+8801712345678', 'INVOICE_REMINDER');
    await insert('+8801712345678', 'TRIAL_REMINDER');
    await expect(insert('+88017XXXXX678', 'INVOICE_REMINDER')).rejects.toThrow(CHECK);
    await expect(insert('+88017XXXXX678', 'TRIAL_REMINDER')).rejects.toThrow(CHECK);
  });
});
