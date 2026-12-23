import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  findOrCreateUser,
  withContext,
  withTenant,
  type PrismaClient,
  type TenantTx,
} from '../src/index.js';
import { appClient, asKiosk, createTenant, ownerClient, randomPhone } from './helpers.js';

// institute_exports after review round 2 of #58 (docs/exit.md): the platform may fail only a
// lost export, as STALE, now; an institute has one ready export at most; a download is recorded
// for the signed-in person only.

const RLS = /row-level security/i;

describe('institute_exports after review round 2', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let t: string;
  let user: string;
  let day = 0;

  const create = () =>
    withTenant(app, t, (tx) => {
      day++;
      return tx.instituteExport.create({
        data: { tenantId: t, requestedOn: new Date(Date.UTC(2032, 0, day)), requestedById: user },
      });
    });
  const finish = (tx: TenantTx, id: string) =>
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
            keyId: 'a1b2c3d4e5f60718',
          },
        });
      });
  /** An UPDATE as jantrik_platform (the role its functions run as), and the rows it changed. */
  const asPlatform = (sql: string) =>
    owner.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
      return tx.$executeRawUnsafe(sql);
    });

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    t = (await createTenant(app)).id;
    user = await withTenant(app, t, (tx) => findOrCreateUser(tx, randomPhone(), 'Owner T'));
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect()]);
  });

  it('the platform may fail only a lost export, as STALE and now (should-fix 1)', async () => {
    const fresh = await create();
    const failIt = (id: string, finishedAt = 'now()') =>
      asPlatform(`UPDATE institute_exports SET status = 'FAILED', failure = 'STALE',
                    finished_at = ${finishedAt}, updated_at = now() WHERE id = '${id}'`);
    // A fresh QUEUED export is not the platform's to fail.
    expect(await failIt(fresh.id)).toBe(0);
    // A run that started 5 minutes ago is alive.
    await withTenant(app, t, (tx) =>
      tx.instituteExport.update({
        where: { id: fresh.id },
        data: { status: 'RUNNING', startedAt: new Date(Date.now() - 5 * 60_000) },
      }),
    );
    expect(await failIt(fresh.id)).toBe(0);
    // Lost (started 40 minutes ago): STALE now, never another code or another time.
    await withTenant(app, t, (tx) =>
      tx.instituteExport.update({
        where: { id: fresh.id },
        data: { startedAt: new Date(Date.now() - 40 * 60_000) },
      }),
    );
    await expect(failIt(fresh.id, `now() - interval '10 years'`)).rejects.toThrow(RLS);
    await expect(
      asPlatform(`UPDATE institute_exports SET status = 'FAILED', failure = 'ERROR',
                    finished_at = now() WHERE id = '${fresh.id}'`),
    ).rejects.toThrow(RLS);
    expect(await failIt(fresh.id)).toBe(1);
  });

  it('an institute has at most one ready export (nit 5)', async () => {
    const a = await create();
    await withTenant(app, t, (tx) => finish(tx, a.id));
    const b = await create();
    await expect(withTenant(app, t, (tx) => finish(tx, b.id))).rejects.toThrow(
      /institute_exports_one_ready|Unique/i,
    );
    // Superseding the older one first, as the job does.
    await withTenant(app, t, async (tx) => {
      await tx.instituteExport.update({ where: { id: a.id }, data: { status: 'EXPIRED' } });
      // (The refused attempt rolled back its RUNNING step too.)
      await tx.instituteExport.update({
        where: { id: b.id },
        data: { status: 'RUNNING', startedAt: new Date() },
      });
      const now = new Date();
      await tx.instituteExport.update({
        where: { id: b.id },
        data: {
          status: 'READY',
          finishedAt: now,
          expiresAt: new Date(now.getTime() + 7 * 86_400_000),
          sizeBytes: 10n,
          sha256: 'b'.repeat(64),
          fileCount: 0,
          rowCount: 1n,
          keyId: 'a1b2c3d4e5f60718',
        },
      });
    });
  });

  it('a download is recorded for the signed-in person only (nit 6)', async () => {
    const other = await createTenant(app);
    const stranger = await withTenant(app, other.id, (tx) =>
      findOrCreateUser(tx, randomPhone(), 'Someone else'),
    );
    const [ready] = await withTenant(app, t, (tx) =>
      tx.instituteExport.findMany({ where: { status: 'READY' } }),
    );
    const download = (as: string | null, by: string) =>
      withContext(app, { tenantId: t, userId: as }, (tx) =>
        tx.instituteExport.update({
          where: { id: ready!.id },
          data: {
            downloadCount: { increment: 1 },
            lastDownloadedAt: new Date(),
            lastDownloadedById: by,
          },
        }),
      );
    await expect(download(user, stranger)).rejects.toThrow(/signed-in person|check_violation/i);
    await expect(download(null, user)).rejects.toThrow(/signed-in person|check_violation/i);
    await expect(download(user, user)).resolves.toMatchObject({ lastDownloadedById: user });
    // A kiosk login's context (no person, not a job; 9c, review of #185) records no download:
    // a download names its person (the CHECK institute_exports_downloads), never the context's,
    // so the check refuses any context without one, a job's as a kiosk login's (unchanged).
    for (const by of [user, null]) {
      await expect(
        asKiosk(app, t, (tx) =>
          tx.instituteExport.update({
            where: { id: ready!.id },
            data: {
              downloadCount: { increment: 1 },
              lastDownloadedAt: new Date(),
              lastDownloadedById: by,
            },
          }),
        ),
        String(by),
      ).rejects.toThrow(/signed-in person|check_violation|institute_exports_downloads/i);
    }
  });
});
