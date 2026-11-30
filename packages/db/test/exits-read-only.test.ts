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
  createStudent,
  createTenant,
  newPlatformSession,
  ownerClient,
  platformClient,
  randomPhone,
  tenantTableNames,
} from './helpers.js';

// Institute exit X2.2 (docs/exit.md → Read-only): from its exit's access_ends_on an institute is
// read-only (ARCHIVED). auth_archive_due_exit(p_today) makes the move in the institute's own
// context: the status it had is kept on the exit (for a cancel), everyone but its owners is
// signed out of it (their sessions there revoked), and nothing is deleted. jantrik_auth may only
// move an institute INTO read-only and only revoke sessions as INSTITUTE_ARCHIVED (restrictive
// policies). "Today" is the caller's (the API's clock): these tests pass fixed dates.

const TODAY = '2027-01-10';
const plus = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

describe('read-only from access_ends_on (auth_archive_due_exit)', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let platform: PrismaClient;
  let session: { adminId: string; tokenHash: string };

  const asPlatform = <T>(fn: (tx: TenantTx) => Promise<T>) =>
    withPlatformSession(platform, session.tokenHash, fn);
  const record = (t: { id: string; slug: string }, accessEndsOn: string) =>
    asPlatform(
      (tx) => tx.$queryRaw`SELECT platform_record_exit(${t.id}::uuid, ${t.slug}, 'contract ended',
        ${TODAY}::date, ${accessEndsOn}::date, NULL, NULL, '127.0.0.1')::text`,
    );
  const archive = (tenantId: string, today: string) =>
    withTenant(app, tenantId, async (tx) => {
      const [row] = await tx.$queryRaw<{ archived: boolean; revoked: string[] }[]>`
        SELECT archived, revoked_session_ids::text[] AS revoked
        FROM auth_archive_due_exit(${today}::date)`;
      return row!;
    });
  const statusOf = (tenantId: string) =>
    withTenant(owner, tenantId, (tx) =>
      tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { status: true } }),
    ).then((t) => t.status);
  /** A member with a live session whose selected institute is `active`. */
  const member = async (
    tenantId: string,
    role: 'OWNER' | 'TEACHER' | 'GUARDIAN',
    active: string | null,
  ) => {
    const userId = await withTenant(app, tenantId, async (tx) => {
      const id = await findOrCreateUser(tx, randomPhone(), `A ${role}`);
      await tx.membership.create({ data: { tenantId, userId: id, role } });
      return id;
    });
    const s = await withContext(app, { userId }, (tx) =>
      tx.session.create({
        data: {
          userId,
          activeTenantId: active,
          client: 'WEB',
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      }),
    );
    return { userId, sessionId: s.id };
  };
  const sessionOf = (userId: string, id: string) =>
    withContext(app, { userId }, (tx) =>
      tx.session.findUniqueOrThrow({
        where: { id },
        select: { revokedAt: true, revokeReason: true },
      }),
    );
  const newInstitute = async (status: 'ACTIVE' | 'TRIAL' = 'ACTIVE') => {
    const t = await createTenant(app, { status });
    return { id: t.id, slug: t.slug };
  };

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    platform = platformClient();
    session = await newPlatformSession(owner);
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect(), platform.$disconnect()]);
  });

  it('moves only on or after access_ends_on, once, and keeps the status it had', async () => {
    const t = await newInstitute('TRIAL');
    const ends = plus(TODAY, 3);
    await record(t, ends);
    expect(await archive(t.id, plus(ends, -1))).toEqual({ archived: false, revoked: [] });
    expect(await statusOf(t.id)).toBe('TRIAL');
    expect((await archive(t.id, ends)).archived).toBe(true);
    expect(await statusOf(t.id)).toBe('ARCHIVED');
    // Again (the sweep and a sign-in at once): nothing more.
    expect(await archive(t.id, plus(ends, 1))).toEqual({ archived: false, revoked: [] });
    const exit = await owner.tenantExit.findFirstOrThrow({ where: { instituteId: t.id } });
    expect(exit.archivedAt).not.toBeNull();
    expect(exit.previousStatus).toBe('TRIAL');
    // A cancel returns it to TRIAL (platform_cancel_exit).
    await asPlatform(
      (tx) => tx.$queryRaw`SELECT platform_cancel_exit(${t.id}::uuid, 'stays', '127.0.0.1')`,
    );
    expect(await statusOf(t.id)).toBe('TRIAL');
  });

  it('keeps a suspension to return to', async () => {
    const t = await newInstitute();
    await asPlatform(
      (tx) => tx.$queryRaw`SELECT platform_set_institute_status(${t.id}::uuid, 'SUSPEND',
        'unpaid invoices', '127.0.0.1')::text`,
    );
    await record(t, TODAY);
    expect((await archive(t.id, TODAY)).archived).toBe(true);
    const exit = await owner.tenantExit.findFirstOrThrow({ where: { instituteId: t.id } });
    expect(exit).toMatchObject({ previousStatus: 'SUSPENDED', previousSuspendedFrom: 'ACTIVE' });
    expect(exit.previousSuspendedAt).not.toBeNull();
  });

  it('does nothing without an open exit, or for another institute', async () => {
    const a = await newInstitute();
    const b = await newInstitute();
    expect(await archive(a.id, plus(TODAY, 400))).toEqual({ archived: false, revoked: [] });
    await record(a, TODAY);
    expect(await archive(b.id, TODAY)).toEqual({ archived: false, revoked: [] });
    expect(await statusOf(a.id)).toBe('ACTIVE');
    await asPlatform(
      (tx) => tx.$queryRaw`SELECT platform_cancel_exit(${a.id}::uuid, 'stays', '127.0.0.1')`,
    );
    expect(await archive(a.id, TODAY)).toEqual({ archived: false, revoked: [] });
    expect(await statusOf(a.id)).toBe('ACTIVE');
    // No institute in the context: nothing.
    const [none] = await withContext(
      app,
      {},
      (tx) =>
        tx.$queryRaw<
          { archived: boolean }[]
        >`SELECT archived FROM auth_archive_due_exit(${TODAY}::date)`,
    );
    expect(none!.archived).toBe(false);
  });

  it('signs everyone but the owners out of the institute, and only there', async () => {
    const a = await newInstitute();
    const b = await newInstitute();
    const own = await member(a.id, 'OWNER', a.id);
    const teacher = await member(a.id, 'TEACHER', a.id);
    const guardian = await member(a.id, 'GUARDIAN', a.id);
    const picker = await member(a.id, 'TEACHER', null); // no institute selected
    const elsewhere = await member(b.id, 'TEACHER', b.id);
    await record(a, TODAY);
    const { archived, revoked } = await archive(a.id, TODAY);
    expect(archived).toBe(true);
    expect([...revoked].sort()).toEqual([teacher.sessionId, guardian.sessionId].sort());
    for (const p of [teacher, guardian]) {
      expect(await sessionOf(p.userId, p.sessionId)).toMatchObject({
        revokeReason: 'INSTITUTE_ARCHIVED',
      });
    }
    for (const p of [own, picker, elsewhere]) {
      expect(await sessionOf(p.userId, p.sessionId)).toEqual({
        revokedAt: null,
        revokeReason: null,
      });
    }
  });

  it('deletes no row of institute data', async () => {
    const t = await newInstitute();
    await createStudent(app, t.id, 'S-RO-1');
    await member(t.id, 'TEACHER', t.id);
    const tables = (await tenantTableNames(app)).filter((n) => n !== 'tenants');
    const counts = () =>
      withTenant(owner, t.id, async (tx) => {
        const out: Record<string, number> = {};
        for (const table of tables) {
          const [row] = await tx.$queryRawUnsafe<{ n: number }[]>(
            `SELECT count(*)::int AS n FROM public."${table}"`,
          );
          out[table] = row!.n;
        }
        return out;
      });
    // Recorded first (its own audit row is an addition); then nothing is removed by the move.
    await record(t, TODAY);
    const before = await counts();
    expect(Object.values(before).reduce((s, n) => s + n, 0)).toBeGreaterThan(10);
    expect((await archive(t.id, TODAY)).archived).toBe(true);
    expect(await counts()).toEqual(before);
  });

  it('lists the person’s institutes whose exit is not read-only yet (for the sign-in)', async () => {
    const a = await newInstitute();
    const b = await newInstitute();
    const p = await member(a.id, 'TEACHER', a.id);
    await withTenant(app, b.id, (tx) =>
      tx.membership.create({ data: { tenantId: b.id, userId: p.userId, role: 'GUARDIAN' } }),
    );
    const pending = () =>
      withContext(
        app,
        { userId: p.userId },
        (tx) =>
          tx.$queryRaw<{ tenant_id: string; access_ends_on: Date; timezone: string }[]>`
          SELECT tenant_id::text, access_ends_on, timezone FROM auth_my_pending_exits()`,
      );
    expect(await pending()).toEqual([]);
    await record(a, plus(TODAY, 2));
    await record(b, TODAY);
    expect((await pending()).map((r) => r.tenant_id).sort()).toEqual([a.id, b.id].sort());
    await archive(b.id, TODAY);
    const left = await pending();
    expect(left).toEqual([
      {
        tenant_id: a.id,
        access_ends_on: new Date(`${plus(TODAY, 2)}T00:00:00Z`),
        timezone: 'Asia/Dhaka',
      },
    ]);
    // Only the verified person's own.
    expect(
      await withContext(app, {}, (tx) => tx.$queryRaw`SELECT * FROM auth_my_pending_exits()`),
    ).toEqual([]);
  });

  it('lets jantrik_auth only move an institute into read-only and only revoke as INSTITUTE_ARCHIVED', async () => {
    const t = await newInstitute();
    const p = await member(t.id, 'TEACHER', t.id);
    const asAuth = <T>(fn: (tx: TenantTx) => Promise<T>) =>
      withTenant(owner, t.id, async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE jantrik_auth`;
        return fn(tx);
      });
    await expect(
      asAuth((tx) => tx.$executeRaw`UPDATE public.tenants SET status = 'SUSPENDED'`),
    ).rejects.toThrow(/row-level security/i);
    await expect(
      asAuth(
        (
          tx,
        ) => tx.$executeRaw`UPDATE public.sessions SET revoked_at = now(), revoke_reason = 'LOGOUT'
          WHERE id = ${p.sessionId}::uuid`,
      ),
    ).rejects.toThrow(/row-level security/i);
    await expect(
      asAuth((tx) => tx.$executeRaw`UPDATE public.tenants SET name = 'x'`),
    ).rejects.toThrow(/permission denied/i);
    // Out of read-only: the row is not even visible to an update.
    await record(t, TODAY);
    await archive(t.id, TODAY);
    expect(
      await asAuth((tx) => tx.$executeRaw`UPDATE public.tenants SET status = 'ARCHIVED'`),
    ).toBe(0);
    expect(await statusOf(t.id)).toBe('ARCHIVED');
    // The app role itself still cannot write tenants, sessions of others, or the exit.
    await expect(
      withTenant(app, t.id, (tx) => tx.$executeRaw`UPDATE public.tenants SET status = 'ACTIVE'`),
    ).rejects.toThrow(/permission denied/i);
  });
});
