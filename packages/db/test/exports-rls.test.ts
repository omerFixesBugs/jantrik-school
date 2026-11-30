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
  createTenant,
  newPlatformSession,
  ownerClient,
  platformClient,
  randomPhone,
} from './helpers.js';

// Institute exit X1.2 (docs/exit.md): institute_exports is a tenant table like every other,
// history (no DELETE, UPDATE by column), one export in progress and one that did not fail per
// institute and day, a state that only moves forward, and a platform admin's request on the
// owner's written request that sees metadata only.

const DENIED = /permission denied/i;
const CHECK =
  /violates check constraint|check_violation|cannot go from|created QUEUED|does not change|cannot be downloaded/i;

describe('institute_exports', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let platform: PrismaClient;
  let a: string;
  let b: string;
  let userA: string;
  const today = '2026-11-29';

  const asA = <T>(fn: (tx: TenantTx) => Promise<T>) => withTenant(app, a, fn);
  const insert = (tenantId: string, data: Record<string, unknown> = {}) =>
    withTenant(app, tenantId, (tx) =>
      tx.instituteExport.create({
        data: {
          tenantId,
          requestedOn: new Date(`${today}T00:00:00Z`),
          requestedById: userA,
          ...data,
        },
      }),
    );
  /** Moves an export through RUNNING to READY, as the job does. */
  const finish = (id: string) =>
    asA(async (tx) => {
      // One ready export per institute: the job supersedes the older one first (review round 2).
      await tx.instituteExport.updateMany({
        where: { status: 'READY' },
        data: { status: 'EXPIRED' },
      });
      await tx.instituteExport.update({
        where: { id },
        data: { status: 'RUNNING', startedAt: new Date() },
      });
      const now = new Date();
      await tx.instituteExport.update({
        where: { id },
        data: {
          status: 'READY',
          finishedAt: now,
          expiresAt: new Date(now.getTime() + 7 * 86_400_000),
          sizeBytes: 1234n,
          sha256: 'a'.repeat(64),
          keyId: '0123456789abcdef',
          fileCount: 3,
          rowCount: 10n,
        },
      });
    });

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    platform = platformClient();
    a = (await createTenant(app)).id;
    b = (await createTenant(app)).id;
    userA = await withTenant(app, a, (tx) => findOrCreateUser(tx, randomPhone(), 'Owner A'));
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect(), platform.$disconnect()]);
  });

  it('is invisible to another institute, and cannot be written for one', async () => {
    const mine = await insert(a);
    const seen = await withTenant(app, b, (tx) => tx.instituteExport.findMany());
    expect(seen.map((r) => r.id)).not.toContain(mine.id);
    await expect(
      withTenant(app, b, (tx) =>
        tx.instituteExport.create({
          data: { tenantId: a, requestedOn: new Date(), requestedById: userA },
        }),
      ),
    ).rejects.toThrow(/row-level security|violates/i);
    // No context: nothing.
    expect(await app.instituteExport.findMany()).toEqual([]);
    // The test's own: fail it, so the other tests may start one today.
    await asA((tx) =>
      tx.instituteExport.update({
        where: { id: mine.id },
        data: { status: 'FAILED', failure: 'TEST', finishedAt: new Date() },
      }),
    );
  });

  it('has no DELETE, and only the columns a step changes are updatable', async () => {
    const e = await insert(a);
    await expect(asA((tx) => tx.$executeRaw`DELETE FROM institute_exports`)).rejects.toThrow(
      DENIED,
    );
    for (const sql of [
      `UPDATE institute_exports SET requested_by_id = NULL`,
      `UPDATE institute_exports SET tenant_id = '${b}'`,
      `UPDATE institute_exports SET requested_on = DATE '2020-01-01'`,
      `UPDATE institute_exports SET request_reason = 'x'`,
      `UPDATE institute_exports SET requested_at = now()`,
    ]) {
      await expect(
        asA((tx) => tx.$executeRawUnsafe(sql)),
        sql,
      ).rejects.toThrow(DENIED);
    }
    await asA((tx) =>
      tx.instituteExport.update({
        where: { id: e.id },
        data: { status: 'FAILED', failure: 'TEST', finishedAt: new Date() },
      }),
    );
  });

  it('one in progress per institute, one that did not fail per day', async () => {
    const first = await insert(a);
    await expect(insert(a)).rejects.toThrow(/institute_exports_one_in_progress|Unique/i);
    await finish(first.id);
    // READY today: another today is refused, tomorrow's is fine (then failed, to free it).
    await expect(insert(a)).rejects.toThrow(/institute_exports_one_a_day|Unique/i);
    const tomorrow = await insert(a, { requestedOn: new Date('2026-11-30T00:00:00Z') });
    await asA((tx) =>
      tx.instituteExport.update({
        where: { id: tomorrow.id },
        data: { status: 'FAILED', failure: 'TEST', finishedAt: new Date() },
      }),
    );
    // Another institute is not limited by this one's.
    const other = await insert(b, {});
    expect(other.tenantId).toBe(b);
  });

  it('only moves forward, and a finished export never changes but for its downloads', async () => {
    const day = new Date('2026-12-01T00:00:00Z');
    const e = await insert(a, { requestedOn: day });
    // Created QUEUED only.
    await expect(
      insert(a, { requestedOn: new Date('2026-12-02T00:00:00Z'), status: 'READY' }),
    ).rejects.toThrow(CHECK);
    await finish(e.id);
    for (const data of [
      { status: 'RUNNING' as const },
      { status: 'QUEUED' as const },
      { sha256: 'b'.repeat(64) },
      { sizeBytes: 1n },
      { expiresAt: new Date(Date.now() + 30 * 86_400_000) },
    ]) {
      await expect(
        asA((tx) => tx.instituteExport.update({ where: { id: e.id }, data })),
        JSON.stringify(data, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v)),
      ).rejects.toThrow(CHECK);
    }
    // A download is counted (with its time, CHECK).
    await expect(
      asA((tx) => tx.instituteExport.update({ where: { id: e.id }, data: { downloadCount: 1 } })),
    ).rejects.toThrow(CHECK);
    // Recorded for the signed-in person (review round 2).
    await withContext(app, { tenantId: a, userId: userA }, (tx) =>
      tx.instituteExport.update({
        where: { id: e.id },
        data: { downloadCount: 1, lastDownloadedAt: new Date(), lastDownloadedById: userA },
      }),
    );
    await asA((tx) =>
      tx.instituteExport.update({ where: { id: e.id }, data: { status: 'EXPIRED' } }),
    );
    await expect(
      withContext(app, { tenantId: a, userId: userA }, (tx) =>
        tx.instituteExport.update({
          where: { id: e.id },
          data: { downloadCount: 2, lastDownloadedAt: new Date(), lastDownloadedById: userA },
        }),
      ),
    ).rejects.toThrow(CHECK);
  });

  it('CHECKs: one requester, a failure is a code, READY has its file facts', async () => {
    const day = (d: number) => new Date(`2026-12-${String(10 + d).padStart(2, '0')}T00:00:00Z`);
    await expect(insert(a, { requestedOn: day(1), requestedById: null })).rejects.toThrow(CHECK);
    await expect(insert(a, { requestedOn: day(2), requestReason: 'on paper' })).rejects.toThrow(
      CHECK,
    );
    const e = await insert(a, { requestedOn: day(3) });
    await expect(
      asA((tx) =>
        tx.instituteExport.update({
          where: { id: e.id },
          data: { status: 'FAILED', failure: 'db said: Rahim, 01711…', finishedAt: new Date() },
        }),
      ),
    ).rejects.toThrow(CHECK);
    await asA((tx) =>
      tx.instituteExport.update({
        where: { id: e.id },
        data: { status: 'RUNNING', startedAt: new Date() },
      }),
    );
    await expect(
      asA((tx) =>
        tx.instituteExport.update({
          where: { id: e.id },
          data: { status: 'READY', finishedAt: new Date() },
        }),
      ),
    ).rejects.toThrow(CHECK);
    await asA((tx) =>
      tx.instituteExport.update({
        where: { id: e.id },
        data: { status: 'FAILED', failure: 'TEST', finishedAt: new Date() },
      }),
    );
  });

  describe('a platform admin on the owner’s written request', () => {
    let session: { adminId: string; tokenHash: string };
    let c: string;
    const request = (tenantId: string, reason: string | null = 'Letter of 29 Nov from the owner') =>
      withPlatformSession(platform, session.tokenHash, async (tx) => {
        const [row] = await tx.$queryRaw<{ id: string }[]>`
          SELECT platform_request_institute_export(${tenantId}::uuid, ${reason}, '127.0.0.1')::text AS id`;
        return row!.id;
      });
    const listFor = (tenantId: string) =>
      withPlatformSession(platform, session.tokenHash, async (tx) => {
        const [row] = await tx.$queryRaw<{ v: Record<string, unknown>[] }[]>`
          SELECT platform_institute_exports(${tenantId}::uuid) AS v`;
        return row!.v;
      });

    beforeAll(async () => {
      session = await newPlatformSession(owner);
      c = (await createTenant(app)).id;
    });

    it('starts an export, audited in both logs, and the owner sees it', async () => {
      const id = await request(c);
      const row = await withTenant(app, c, (tx) =>
        tx.instituteExport.findUniqueOrThrow({ where: { id } }),
      );
      expect(row).toMatchObject({
        status: 'QUEUED',
        requestedById: null,
        requestedByPlatformAdminId: session.adminId,
        requestReason: 'Letter of 29 Nov from the owner',
      });
      const audit = await withTenant(app, c, (tx) =>
        tx.auditLog.findFirstOrThrow({ where: { entity: 'institute_export', entityId: id } }),
      );
      expect(audit).toMatchObject({ actorUserId: null, action: 'CREATE' });
      const [platformAudit] = await owner.$queryRaw<{ action: string }[]>`
        SELECT action FROM platform_audit_logs WHERE entity_id = ${id}`;
      expect(platformAudit?.action).toBe('INSTITUTE_EXPORT_REQUESTED');
      const listed = await listFor(c);
      expect(listed[0]).toMatchObject({ id, status: 'QUEUED', byPlatform: true });
      expect(Object.keys(listed[0]!)).not.toContain('sha256');
    });

    it('refuses without a reason, for an unknown institute, while one runs, and twice a day', async () => {
      await expect(request(c, 'no')).rejects.toThrow(/PLATFORM_REASON_REQUIRED/);
      await expect(request(c, null)).rejects.toThrow(/PLATFORM_REASON_REQUIRED/);
      await expect(request('00000000-0000-4000-8000-000000000000')).rejects.toThrow(
        /PLATFORM_NOT_FOUND/,
      );
      await expect(request(c)).rejects.toThrow(/PLATFORM_EXPORT_IN_PROGRESS/);
      const [running] = await withTenant(app, c, (tx) =>
        tx.instituteExport.findMany({ where: { status: 'QUEUED' } }),
      );
      await withTenant(app, c, async (tx) => {
        await tx.instituteExport.update({
          where: { id: running!.id },
          data: { status: 'RUNNING', startedAt: new Date() },
        });
        const now = new Date();
        await tx.instituteExport.update({
          where: { id: running!.id },
          data: {
            status: 'READY',
            finishedAt: now,
            expiresAt: new Date(now.getTime() + 86_400_000),
            sizeBytes: 10n,
            sha256: 'c'.repeat(64),
            keyId: '0123456789abcdef',
            fileCount: 1,
            rowCount: 1n,
          },
        });
      });
      await expect(request(c)).rejects.toThrow(/PLATFORM_EXPORT_DAILY_LIMIT/);
    });

    it('needs a live platform session, and only jantrik_platform_app may run it', async () => {
      await expect(
        withPlatformSession(
          platform,
          'f'.repeat(64),
          (tx) =>
            tx.$queryRaw`SELECT platform_request_institute_export(${c}::uuid, 'a written request', NULL)`,
        ),
      ).rejects.toThrow(/PLATFORM_SESSION|platform session|not authenticated/i);
      await expect(
        withContext(
          app,
          { tenantId: c },
          (tx) =>
            tx.$queryRaw`SELECT platform_request_institute_export(${c}::uuid, 'a written request', NULL)`,
        ),
      ).rejects.toThrow(DENIED);
    });

    it('the platform reads metadata only: no hash, no file facts beyond the size', async () => {
      await expect(
        owner.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
          return tx.$queryRaw`SELECT sha256 FROM institute_exports`;
        }),
      ).rejects.toThrow(DENIED);
      await expect(
        owner.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
          // It may only fail a lost export as STALE (review round 1, should-fix 5): no other column.
          return tx.$executeRaw`UPDATE institute_exports SET sha256 = NULL, request_reason = 'x'`;
        }),
      ).rejects.toThrow(DENIED);
      // It may not insert an owner's request in their name.
      await expect(
        owner.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
          return tx.$executeRaw`INSERT INTO institute_exports (id, tenant_id, requested_on, requested_by_id)
            VALUES (gen_random_uuid(), ${c}::uuid, DATE '2027-01-01', ${userA}::uuid)`;
        }),
      ).rejects.toThrow(DENIED);
    });
  });
});
