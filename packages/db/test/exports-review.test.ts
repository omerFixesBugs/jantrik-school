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

// institute_exports after review round 1 of #58 (docs/exit.md): the platform's three tries a
// day, a lost export the platform may fail as STALE, a finished export's times frozen, an
// export whose file cannot open any more failing as KEY_ROTATED or FILE_LOST, and who downloaded.

const CHECK =
  /violates check constraint|check_violation|cannot go from|does not change|only moves forward/i;

describe('institute_exports after review round 1', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let platform: PrismaClient;
  let session: { adminId: string; tokenHash: string };

  const request = (tenantId: string) =>
    withPlatformSession(platform, session.tokenHash, async (tx) => {
      const [row] = await tx.$queryRaw<{ id: string }[]>`
        SELECT platform_request_institute_export(${tenantId}::uuid, 'Letter of 30 Nov', '127.0.0.1')::text AS id`;
      return row!.id;
    });
  const fail = (tenantId: string, id: string, failure = 'ERROR') =>
    withTenant(app, tenantId, (tx) =>
      tx.instituteExport.update({
        where: { id },
        data: { status: 'FAILED', failure, finishedAt: new Date() },
      }),
    );
  /** READY → FAILED when its file no longer opens: only the state and the code change. */
  const failReady = (tenantId: string, id: string, failure: string) =>
    withTenant(app, tenantId, (tx) =>
      tx.instituteExport.update({ where: { id }, data: { status: 'FAILED', failure } }),
    );
  /** QUEUED → RUNNING → READY, as the job does. */
  const finish = (tx: TenantTx, id: string, keyId = 'a1b2c3d4e5f60718') =>
    tx.instituteExport
      .update({ where: { id }, data: { status: 'RUNNING', startedAt: new Date() } })
      .then(() => {
        const now = new Date();
        return tx.instituteExport.update({
          where: { id },
          data: {
            status: 'READY',
            finishedAt: now,
            expiresAt: new Date(now.getTime() + 7 * 86_400_000),
            sizeBytes: 10n,
            sha256: 'a'.repeat(64),
            fileCount: 0,
            rowCount: 1n,
            keyId,
          },
        });
      });

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    platform = platformClient();
    session = await newPlatformSession(owner);
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect(), platform.$disconnect()]);
  });

  it('the platform may try at most three times a day, as the owner (nit 11)', async () => {
    const c = (await createTenant(app)).id;
    for (let i = 0; i < 3; i++) await fail(c, await request(c));
    await expect(request(c)).rejects.toThrow(/PLATFORM_EXPORT_DAILY_LIMIT/);
    // A STALE one (lost to a restart, not the institute's doing) does not count.
    const d = (await createTenant(app)).id;
    for (let i = 0; i < 2; i++) await fail(d, await request(d));
    await fail(d, await request(d), 'STALE');
    await expect(request(d)).resolves.toMatch(/^[0-9a-f-]{36}$/);
  });

  it('the platform fails a lost export as STALE and starts a new one (should-fix 5)', async () => {
    const c = (await createTenant(app)).id;
    const lost = await request(c);
    await expect(request(c)).rejects.toThrow(/PLATFORM_EXPORT_IN_PROGRESS/);
    // Its run started 40 minutes ago and never finished (a worker restart).
    await withTenant(app, c, (tx) =>
      tx.instituteExport.update({
        where: { id: lost },
        data: { status: 'RUNNING', startedAt: new Date(Date.now() - 40 * 60_000) },
      }),
    );
    const next = await request(c);
    const rows = await withTenant(app, c, (tx) =>
      tx.instituteExport.findMany({ select: { id: true, status: true, failure: true } }),
    );
    expect(rows).toEqual(
      expect.arrayContaining([
        { id: lost, status: 'FAILED', failure: 'STALE' },
        { id: next, status: 'QUEUED', failure: null },
      ]),
    );
    const audit = await withTenant(app, c, (tx) =>
      tx.auditLog.findFirst({
        where: { entity: 'institute_export', entityId: lost, action: 'UPDATE' },
      }),
    );
    expect(audit?.newValues).toMatchObject({ status: 'FAILED', failure: 'STALE' });
    // A run that is still alive (started 5 minutes ago) is not stale.
    await withTenant(app, c, (tx) =>
      tx.instituteExport.update({
        where: { id: next },
        data: { status: 'RUNNING', startedAt: new Date(Date.now() - 5 * 60_000) },
      }),
    );
    await expect(request(c)).rejects.toThrow(/PLATFORM_EXPORT_IN_PROGRESS/);
  });

  it('a finished export’s start time is frozen and its last download only moves forward (nit 12)', async () => {
    const d = (await createTenant(app)).id;
    const user = await withTenant(app, d, (tx) => findOrCreateUser(tx, randomPhone(), 'Owner D'));
    const e = await withTenant(app, d, (tx) =>
      tx.instituteExport.create({
        data: { tenantId: d, requestedOn: new Date('2026-11-30'), requestedById: user },
      }),
    );
    await withTenant(app, d, (tx) => finish(tx, e.id));
    const now = new Date();
    await withContext(app, { tenantId: d, userId: user }, (tx) =>
      tx.instituteExport.update({
        where: { id: e.id },
        data: { downloadCount: 1, lastDownloadedAt: now, lastDownloadedById: user },
      }),
    );
    for (const data of [
      { startedAt: new Date('2000-01-01') },
      { lastDownloadedAt: new Date('2000-01-01') },
      { downloadCount: 2, lastDownloadedAt: new Date(now.getTime() - 60_000) },
    ]) {
      await expect(
        withTenant(app, d, (tx) => tx.instituteExport.update({ where: { id: e.id }, data })),
        JSON.stringify(data),
      ).rejects.toThrow(CHECK);
    }
    // Who downloaded is recorded with the download (and only with one).
    await expect(
      withTenant(app, d, (tx) =>
        tx.instituteExport.update({ where: { id: e.id }, data: { lastDownloadedById: null } }),
      ),
    ).rejects.toThrow(CHECK);
    const row = await withTenant(app, d, (tx) =>
      tx.instituteExport.findUniqueOrThrow({ where: { id: e.id } }),
    );
    expect(row.lastDownloadedById).toBe(user);
  });

  it('a ready export whose file no longer opens fails (KEY_ROTATED, FILE_LOST), never for another reason (should-fix 8)', async () => {
    const t = (await createTenant(app)).id;
    const user = await withTenant(app, t, (tx) => findOrCreateUser(tx, randomPhone(), 'Owner T'));
    const make = async (day: string) => {
      const e = await withTenant(app, t, (tx) =>
        tx.instituteExport.create({
          data: { tenantId: t, requestedOn: new Date(day), requestedById: user },
        }),
      );
      await withTenant(app, t, (tx) => finish(tx, e.id));
      return e.id;
    };
    const a = await make('2026-12-01');
    await withContext(app, { tenantId: t, userId: user }, (tx) =>
      tx.instituteExport.update({
        where: { id: a },
        data: { downloadCount: 1, lastDownloadedAt: new Date(), lastDownloadedById: user },
      }),
    );
    await failReady(t, a, 'KEY_ROTATED');
    await withTenant(app, t, (tx) =>
      tx.instituteExport.update({ where: { id: a }, data: { status: 'EXPIRED' } }),
    ).then(
      () => expect.unreachable('a failed export stays failed'),
      (e: Error) => expect(e.message).toMatch(CHECK),
    );
    const b = await make('2026-12-02');
    await failReady(t, b, 'FILE_LOST');
    const c = await make('2026-12-03');
    await expect(failReady(t, c, 'ERROR')).rejects.toThrow(CHECK);
    // The key's fingerprint is on a ready export, 16 hex characters.
    await expect(
      withTenant(app, t, async (tx) => {
        const e = await tx.instituteExport.create({
          data: { tenantId: t, requestedOn: new Date('2026-12-04'), requestedById: user },
        });
        await finish(tx, e.id, 'not-a-key-id');
      }),
    ).rejects.toThrow(CHECK);
    await expect(
      withTenant(app, t, (tx) =>
        tx.instituteExport.update({ where: { id: c }, data: { keyId: 'ffffffffffffffff' } }),
      ),
    ).rejects.toThrow(CHECK);
  });
});
