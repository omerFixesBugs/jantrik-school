import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  withContext,
  withPlatformSession,
  withTenant,
  type PrismaClient,
  type TenantTx,
} from '../src/index.js';
import {
  appClient,
  createTenant,
  newPlatformSession,
  ownerClient,
  platformClient,
} from './helpers.js';

// Institute exit X2.1 (docs/exit.md → The exit lifecycle): tenant_exits is a platform table
// (Jantrik's record of an institute leaving, no RLS, grants only). Only the platform functions
// record and cancel an exit: the link name typed to confirm, a reason, the dates of X-L, one open
// exit per institute, audited in both logs. The institute's owners read only the dates of their
// own open exit, through auth_my_institute_exit(). "Today" is the caller's (the API's clock), so
// these tests pass a fixed date and never depend on the real one.

const DENIED = /permission denied/i;
const CHECK = /violates check constraint/i;
const TODAY = '2027-01-10';
const plus = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const day = (d: Date | string) => (typeof d === 'string' ? d : d.toISOString().slice(0, 10));

describe('tenant_exits and the platform exit functions', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let platform: PrismaClient;
  let session: { adminId: string; tokenHash: string };

  const asPlatform = <T>(fn: (tx: TenantTx) => Promise<T>) =>
    withPlatformSession(platform, session.tokenHash, fn);
  const record = (
    tenantId: string,
    slug: string,
    opts: {
      reason?: string;
      today?: string;
      accessEndsOn?: string;
      exportUntil?: string | null;
      deleteAfter?: string | null;
    } = {},
  ) =>
    asPlatform(async (tx) => {
      const [row] = await tx.$queryRaw<{ id: string }[]>`
        SELECT platform_record_exit(${tenantId}::uuid, ${slug},
          ${opts.reason ?? 'contract ended'}, ${opts.today ?? TODAY}::date,
          ${opts.accessEndsOn ?? plus(TODAY, 5)}::date, ${opts.exportUntil ?? null}::date,
          ${opts.deleteAfter ?? null}::date, '127.0.0.1')::text AS id`;
      return row!.id;
    });
  const cancel = (tenantId: string, reason = 'the school stays') =>
    asPlatform(async (tx) => {
      const [row] = await tx.$queryRaw<{ s: string }[]>`
        SELECT platform_cancel_exit(${tenantId}::uuid, ${reason}, '127.0.0.1') AS s`;
      return row!.s;
    });
  const exits = (tenantId: string) =>
    asPlatform(async (tx) => {
      const [row] = await tx.$queryRaw<{ v: Record<string, unknown>[] }[]>`
        SELECT platform_institute_exits(${tenantId}::uuid) AS v`;
      return row!.v;
    });
  const statusOf = (tenantId: string) =>
    withTenant(owner, tenantId, (tx) =>
      tx.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { status: true, suspendedFrom: true, suspendedAt: true },
      }),
    );
  const myExit = (tenantId: string) =>
    withTenant(
      app,
      tenantId,
      (tx) =>
        tx.$queryRaw<
          {
            access_ends_on: Date;
            export_until: Date;
            delete_after: Date;
            archived_at: Date | null;
            kind: string;
          }[]
        >`SELECT * FROM auth_my_institute_exit()`,
    );
  /** What the read-only start (X2.2) records, done here as the owner role. */
  const archiveAsOwner = (tenantId: string) =>
    withTenant(owner, tenantId, async (tx) => {
      const t = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } });
      await tx.tenantExit.updateMany({
        where: { instituteId: tenantId, cancelledAt: null },
        data: {
          archivedAt: new Date(),
          previousStatus: t.status,
          previousSuspendedFrom: t.suspendedFrom,
          previousSuspendedAt: t.suspendedAt,
        },
      });
      await tx.tenant.update({
        where: { id: tenantId },
        data: { status: 'ARCHIVED', suspendedFrom: null, suspendedAt: null },
      });
    });
  const newInstitute = async () => {
    const t = await createTenant(app, { status: 'ACTIVE' });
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

  it('is a platform table: the app role has no privilege on it, in any context', async () => {
    const t = await newInstitute();
    await record(t.id, t.slug);
    await withTenant(app, t.id, async (tx) => {
      await expect(tx.$queryRaw`SELECT id FROM tenant_exits`).rejects.toThrow(DENIED);
    });
    await expect(
      withTenant(app, t.id, (tx) => tx.$executeRaw`UPDATE tenant_exits SET reason = 'x'`),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, t.id, (tx) => tx.$executeRaw`DELETE FROM tenant_exits`),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(
        app,
        t.id,
        (tx) => tx.$executeRaw`INSERT INTO tenant_exits (id, institute_id, requested_by, reason,
          access_ends_on, export_until, delete_after)
          VALUES (gen_random_uuid(), ${t.id}::uuid, ${session.adminId}::uuid, 'mine',
                  '2027-02-01', '2027-03-10', '2027-03-10')`,
      ),
    ).rejects.toThrow(DENIED);
    // Nor may it run the platform functions.
    await expect(
      withTenant(
        app,
        t.id,
        (tx) => tx.$queryRaw`SELECT platform_cancel_exit(${t.id}::uuid, 'mine', 'x')`,
      ),
    ).rejects.toThrow(DENIED);
  });

  it("grants exactly the plan's privileges: the platform records and cancels, auth reads dates", async () => {
    const tables = await owner.$queryRaw<{ grantee: string; privilege: string }[]>`
      SELECT grantee, privilege_type AS privilege FROM information_schema.role_table_grants
      WHERE table_name = 'tenant_exits' AND grantee <> 'jantrik_owner'
      ORDER BY 1, 2`;
    expect(tables).toEqual([
      { grantee: 'jantrik_platform', privilege: 'INSERT' },
      { grantee: 'jantrik_platform', privilege: 'SELECT' },
    ]);
    const columns = await owner.$queryRaw<{ grantee: string; privilege: string; column: string }[]>`
      SELECT grantee, privilege_type AS privilege, column_name AS column
      FROM information_schema.column_privileges
      WHERE table_name = 'tenant_exits' AND grantee NOT IN ('jantrik_owner', 'jantrik_platform')
      ORDER BY 1, 2, 3`;
    // jantrik_auth reads the dates of the owners' notice (and, from X2.2, archives a due exit).
    const authSelect = columns
      .filter((c) => c.grantee === 'jantrik_auth' && c.privilege === 'SELECT')
      .map((c) => c.column);
    expect(authSelect).toEqual(
      expect.arrayContaining([
        'access_ends_on',
        'archived_at',
        'cancelled_at',
        'delete_after',
        'deleted_at',
        'export_until',
        'institute_id',
      ]),
    );
    expect(authSelect).not.toContain('reason');
    expect(authSelect).not.toContain('requested_by');
    expect(columns.filter((c) => !['jantrik_auth'].includes(c.grantee))).toEqual([]);
    const platformUpdate = await owner.$queryRaw<{ column: string }[]>`
      SELECT column_name AS column FROM information_schema.column_privileges
      WHERE table_name = 'tenant_exits' AND grantee = 'jantrik_platform'
        AND privilege_type = 'UPDATE' ORDER BY 1`;
    // Self-serve step 5b (SS-5b.13): and the deletion date a lapsed trial's first invoice holds.
    expect(platformUpdate.map((r) => r.column)).toEqual([
      'cancel_reason',
      'cancelled_at',
      'cancelled_by',
      'delete_after',
      'updated_at',
    ]);
  });

  it('records an exit only with the link name typed exactly and a reason', async () => {
    const t = await newInstitute();
    await expect(record(t.id, `${t.slug}x`)).rejects.toThrow(/PLATFORM_SLUG_MISMATCH/);
    await expect(record(t.id, t.slug.toUpperCase())).rejects.toThrow(/PLATFORM_SLUG_MISMATCH/);
    await expect(record(t.id, t.slug, { reason: '  x ' })).rejects.toThrow(
      /PLATFORM_REASON_REQUIRED/,
    );
    await expect(record('00000000-0000-7000-8000-000000000000', t.slug)).rejects.toThrow(
      /PLATFORM_NOT_FOUND/,
    );
    expect(await exits(t.id)).toEqual([]);
  });

  it('checks the dates (X-L): access from today, 30 days to export, the purge after that', async () => {
    const t = await newInstitute();
    await expect(record(t.id, t.slug, { accessEndsOn: plus(TODAY, -1) })).rejects.toThrow(
      /PLATFORM_EXIT_ACCESS_DATE/,
    );
    await expect(record(t.id, t.slug, { accessEndsOn: plus(TODAY, 367) })).rejects.toThrow(
      /PLATFORM_EXIT_ACCESS_DATE/,
    );
    const ends = plus(TODAY, 3);
    await expect(
      record(t.id, t.slug, { accessEndsOn: ends, exportUntil: plus(ends, 29) }),
    ).rejects.toThrow(/PLATFORM_EXIT_EXPORT_DATE/);
    await expect(
      record(t.id, t.slug, {
        accessEndsOn: ends,
        exportUntil: plus(ends, 40),
        deleteAfter: plus(ends, 39),
      }),
    ).rejects.toThrow(/PLATFORM_EXIT_DELETE_DATE/);
    // Today itself is allowed; the defaults: 30 days to export, the purge after its last day.
    const id = await record(t.id, t.slug, { accessEndsOn: TODAY });
    const [exit] = await exits(t.id);
    expect(exit).toMatchObject({
      id,
      accessEndsOn: TODAY,
      exportUntil: plus(TODAY, 30),
      deleteAfter: plus(TODAY, 30),
      reason: 'contract ended',
      requestedBy: 'Platform Tester',
      archivedAt: null,
      cancelledAt: null,
    });
    // Recording blocks nothing yet: the institute keeps its status until access ends.
    expect((await statusOf(t.id)).status).toBe('ACTIVE');
  });

  it('takes a longer export window and a later purge date', async () => {
    const t = await newInstitute();
    await record(t.id, t.slug, {
      accessEndsOn: plus(TODAY, 10),
      exportUntil: plus(TODAY, 70),
      deleteAfter: plus(TODAY, 90),
    });
    const [exit] = await exits(t.id);
    expect(exit).toMatchObject({ exportUntil: plus(TODAY, 70), deleteAfter: plus(TODAY, 90) });
  });

  it('audits a recorded exit in the platform log and the institute log', async () => {
    const t = await newInstitute();
    const id = await record(t.id, t.slug);
    const [platformRow] = await owner.platformAuditLog.findMany({
      where: { targetTenantId: t.id, action: 'INSTITUTE_EXIT_RECORDED' },
    });
    expect(platformRow).toMatchObject({
      adminId: session.adminId,
      entity: 'tenant_exit',
      entityId: id,
      details: expect.objectContaining({ reason: 'contract ended', status: 'ACTIVE' }),
    });
    const own = await withTenant(owner, t.id, (tx) =>
      tx.auditLog.findMany({ where: { entity: 'tenant_exit', entityId: id } }),
    );
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({ action: 'CREATE', actorUserId: null });
  });

  it('allows one open exit per institute; a cancelled one makes room for another', async () => {
    const t = await newInstitute();
    await record(t.id, t.slug);
    await expect(record(t.id, t.slug)).rejects.toThrow(/PLATFORM_EXIT_OPEN/);
    // The database's own rule, whatever the function does (as the owner role).
    await expect(
      owner.tenantExit.create({
        data: {
          instituteId: t.id,
          requestedById: session.adminId,
          reason: 'a second one',
          accessEndsOn: new Date(`${plus(TODAY, 5)}T00:00:00Z`),
          exportUntil: new Date(`${plus(TODAY, 35)}T00:00:00Z`),
          deleteAfter: new Date(`${plus(TODAY, 35)}T00:00:00Z`),
        },
      }),
    ).rejects.toThrow(/tenant_exits_one_open|Unique constraint/);
    expect(await cancel(t.id)).toBe('ACTIVE');
    await record(t.id, t.slug, { reason: 'leaving after all' });
    const list = await exits(t.id);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ reason: 'leaving after all', cancelledAt: null });
    expect(list[1]).toMatchObject({
      cancelReason: 'the school stays',
      cancelledBy: 'Platform Tester',
    });
  });

  it('refuses an exit for an institute that is already read-only or deleted', async () => {
    const t = await newInstitute();
    await record(t.id, t.slug);
    await archiveAsOwner(t.id);
    await cancel(t.id);
    await withTenant(owner, t.id, (tx) =>
      tx.tenant.update({ where: { id: t.id }, data: { status: 'ARCHIVED' } }),
    );
    await expect(record(t.id, t.slug)).rejects.toThrow(/PLATFORM_BAD_STATUS/);
    await withTenant(owner, t.id, (tx) =>
      tx.tenant.update({ where: { id: t.id }, data: { status: 'DELETED' } }),
    );
    await expect(record(t.id, t.slug)).rejects.toThrow(/PLATFORM_BAD_STATUS/);
  });

  it('cancelling before read-only keeps the status; after it, the previous status returns', async () => {
    const before = await newInstitute();
    await record(before.id, before.slug);
    expect(await cancel(before.id)).toBe('ACTIVE');
    await expect(cancel(before.id)).rejects.toThrow(/PLATFORM_NO_OPEN_EXIT/);

    const trial = await createTenant(app, { status: 'TRIAL' });
    await record(trial.id, trial.slug);
    await archiveAsOwner(trial.id);
    expect((await statusOf(trial.id)).status).toBe('ARCHIVED');
    expect(await cancel(trial.id)).toBe('TRIAL');
    expect(await statusOf(trial.id)).toEqual({
      status: 'TRIAL',
      suspendedFrom: null,
      suspendedAt: null,
    });
    const cancelled = await owner.platformAuditLog.findFirstOrThrow({
      where: { targetTenantId: trial.id, action: 'INSTITUTE_EXIT_CANCELLED' },
    });
    expect(cancelled.details).toMatchObject({ from: 'ARCHIVED', to: 'TRIAL' });
  });

  it('a suspended institute returns to its suspension, with what it returns to after', async () => {
    const t = await newInstitute();
    await asPlatform(
      (tx) => tx.$queryRaw`SELECT platform_set_institute_status(${t.id}::uuid, 'SUSPEND',
        'unpaid invoices', '127.0.0.1')::text`,
    );
    const suspended = await statusOf(t.id);
    await record(t.id, t.slug);
    await archiveAsOwner(t.id);
    expect(await cancel(t.id)).toBe('SUSPENDED');
    expect(await statusOf(t.id)).toEqual(suspended);
    expect(suspended.suspendedFrom).toBe('ACTIVE');
  });

  it('a purged exit cannot be cancelled', async () => {
    const t = await newInstitute();
    const id = await record(t.id, t.slug);
    await archiveAsOwner(t.id);
    await owner.tenantExit.update({
      where: { id },
      data: { deletedAt: new Date(), deletedById: session.adminId },
    });
    await expect(cancel(t.id)).rejects.toThrow(/PLATFORM_EXIT_PURGED/);
  });

  it('keeps its facts consistent (CHECKs, as the owner role)', async () => {
    const t = await newInstitute();
    const base = {
      instituteId: t.id,
      requestedById: session.adminId,
      reason: 'checking the rules',
      accessEndsOn: new Date(`${TODAY}T00:00:00Z`),
      exportUntil: new Date(`${plus(TODAY, 30)}T00:00:00Z`),
      deleteAfter: new Date(`${plus(TODAY, 30)}T00:00:00Z`),
    };
    const bad = [
      { exportUntil: new Date(`${plus(TODAY, 29)}T00:00:00Z`) },
      { deleteAfter: new Date(`${plus(TODAY, 29)}T00:00:00Z`) },
      { reason: 'no' },
      { archivedAt: new Date() }, // read-only without the status it came from
      { previousStatus: 'ACTIVE' as const }, // a previous status without read-only
      { archivedAt: new Date(), previousStatus: 'ARCHIVED' as const },
      {
        archivedAt: new Date(),
        previousStatus: 'ACTIVE' as const,
        previousSuspendedFrom: 'TRIAL' as const,
      },
      { cancelledAt: new Date() }, // cancelled without who and why
      { cancelledAt: new Date(), cancelledById: session.adminId, cancelReason: 'x' },
      { deletedAt: new Date(), deletedById: session.adminId }, // purged before read-only
      { certificate: { rows: 0 } }, // a certificate without the purge
    ];
    for (const data of bad) {
      await expect(owner.tenantExit.create({ data: { ...base, ...data } })).rejects.toThrow(CHECK);
    }
  });

  it("an institute's owners read only their own open exit's dates", async () => {
    const a = await newInstitute();
    const b = await newInstitute();
    await record(a.id, a.slug, { accessEndsOn: plus(TODAY, 7) });
    const [mine] = await myExit(a.id);
    expect(day(mine!.access_ends_on)).toBe(plus(TODAY, 7));
    expect(day(mine!.export_until)).toBe(plus(TODAY, 37));
    expect(day(mine!.delete_after)).toBe(plus(TODAY, 37));
    expect(mine!.archived_at).toBeNull();
    // Self-serve step 4a (SS-4a.3): and the exit's kind, for the owners' wording; never the
    // reason or who recorded it.
    expect(mine!.kind).toBe('ADMIN');
    expect(Object.keys(mine!).sort()).toEqual([
      'access_ends_on',
      'archived_at',
      'delete_after',
      'export_until',
      'kind',
    ]);
    expect(await myExit(b.id)).toEqual([]);
    // No institute, or only a person: nothing.
    expect(
      await withContext(app, {}, (tx) => tx.$queryRaw`SELECT * FROM auth_my_institute_exit()`),
    ).toEqual([]);
    await cancel(a.id);
    expect(await myExit(a.id)).toEqual([]);
  });
});
