import { stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { getQueueToken } from '@nestjs/bullmq';
import { withContext, withTenant } from '@jantrik/db';
import type { InstituteExportLink, InstituteExportList } from '@jantrik/shared';
import type { Queue } from 'bullmq';
import type { Response } from 'supertest';
import { ExportEncryptor, exportFileKey, exportKeys } from '../src/exports/export-crypto.js';
import { EXPORTS_QUEUE, ExportFiles } from '../src/exports/export-files.js';
import { prepareSnapshot } from '../src/exports/export-writer.js';
import { InstituteExportProcessor } from '../src/exports/institute-export.processor.js';
import { Db } from '../src/tenancy/db.service.js';
import { TenantJobRunner } from '../src/tenancy/tenant-job-runner.service.js';
import { FakeClock } from './support/clock.js';
import {
  addMember,
  bearer,
  createHarness,
  http,
  otpLogin,
  type Harness,
} from './support/harness.js';
import { school, type School } from './support/school.js';

// Institute exit X1 after review round 1 of #58 (docs/exit.md): a failing disk fails the export
// cleanly, the snapshot's cursors read by index, a run lost to a restart or a lost job does not
// block the owner, a download needs the password again and names who downloaded, a file of
// another key is never counted, the newest ready export replaces the older one, HEAD spends
// nothing, the sweep audits a deletion only once it happened, and a wrong password is audited.

const PASSWORD = 'Review-owner-pass-30';
const MINUTE = 60_000;
const DAY = 86_400_000;

const binary = (res: Response, done: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

describe('the institute export after review round 1', () => {
  let h: Harness;
  let clock: FakeClock;
  let files: ExportFiles;
  let processor: InstituteExportProcessor;
  let queue: Queue;
  let a: School;
  let ownerA: { userId: string; token: string };
  let readyId: string;
  let day = 0;

  const list = async (token: string) =>
    (await http(h).get('/institute/exports').set(bearer(token)).expect(200))
      .body as InstituteExportList;
  const linkFor = async (token: string, id: string, password = PASSWORD) =>
    (
      await http(h)
        .post(`/institute/exports/${id}/link`)
        .set(bearer(token))
        .send({ password })
        .expect(200)
    ).body as InstituteExportLink;
  const row = (tenantId: string, id: string) =>
    withTenant(h.prisma, tenantId, (tx) => tx.instituteExport.findUniqueOrThrow({ where: { id } }));
  const waitReady = (token: string, id: string) =>
    vi.waitFor(
      async () => {
        const f = (await list(token)).exports.find((e) => e.id === id);
        if (f?.status !== 'READY') throw new Error(`still ${f?.status}`);
      },
      { timeout: 25_000, interval: 200 },
    );
  /** A QUEUED export of an owner on a day of its own (no job: the test runs it). */
  const queued = (tenantId: string, userId: string) =>
    withContext(h.prisma, { tenantId, userId }, async (tx) => {
      day++;
      const e = await tx.instituteExport.create({
        data: {
          tenantId,
          requestedOn: new Date(Date.UTC(2031, 0, day)),
          requestedById: userId,
        },
      });
      return e.id;
    });
  const ownerOf = async (s: School) => {
    const m = await addMember(h, s.tenantId, {
      roles: ['OWNER'],
      name: 'Owner',
      password: PASSWORD,
    });
    return { userId: m.userId, token: (await otpLogin(h, m.phone)).accessToken };
  };

  beforeAll(async () => {
    clock = new FakeClock(new Date());
    h = await createHarness({ clock });
    files = h.app.get(ExportFiles);
    processor = h.app.get(InstituteExportProcessor);
    queue = h.app.get<Queue>(getQueueToken(EXPORTS_QUEUE));
    a = await school(h);
    ownerA = await ownerOf(a);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await h.close();
  });

  it('a wrong password is audited in the institute, and nothing starts (nit 19)', async () => {
    await http(h)
      .post('/institute/exports')
      .set(bearer(ownerA.token))
      .send({ password: 'not-the-password-1' })
      .expect(422);
    const audit = await withTenant(h.prisma, a.tenantId, (tx) =>
      tx.auditLog.findFirst({ where: { entity: 'institute_export_password' } }),
    );
    expect(audit).toMatchObject({ actorUserId: ownerA.userId, entityId: ownerA.userId });
    expect(audit?.newValues).toEqual({ result: 'WRONG', step: 'start' });
    expect(JSON.stringify(audit)).not.toContain('not-the-password-1');
    expect((await list(ownerA.token)).exports).toEqual([]);
  });

  it('makes a READY export, written with the key’s fingerprint', async () => {
    const res = await http(h)
      .post('/institute/exports')
      .set(bearer(ownerA.token))
      .send({ password: PASSWORD })
      .expect(202);
    readyId = (res.body as { id: string }).id;
    await waitReady(ownerA.token, readyId);
    expect((await row(a.tenantId, readyId)).keyId).toBe(files.keys.id);
  });

  it('a link needs the password again; the download names who downloaded (should-fix 6)', async () => {
    await http(h).post(`/institute/exports/${readyId}/link`).set(bearer(ownerA.token)).expect(400);
    await http(h)
      .post(`/institute/exports/${readyId}/link`)
      .set(bearer(ownerA.token))
      .send({ password: 'not-the-password-2' })
      .expect(422);
    const wrong = await withTenant(h.prisma, a.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity: 'institute_export_password' } }),
    );
    expect(wrong.map((r) => r.newValues)).toContainEqual({ result: 'WRONG', step: 'link' });
    const link = await linkFor(ownerA.token, readyId);
    // HEAD (a probe, a crawler) spends nothing and counts nothing (nit 13).
    const head = await http(h).head(link.path).expect(200);
    expect(head.headers['content-type']).toBe('application/zip');
    expect((await row(a.tenantId, readyId)).downloadCount).toBe(0);
    await http(h).get(link.path).buffer(true).parse(binary).expect(200);
    await http(h).head(link.path).expect(404);
    const listed = (await list(ownerA.token)).exports.find((e) => e.id === readyId)!;
    expect(listed).toMatchObject({
      downloadCount: 1,
      lastDownloadedBy: { userId: ownerA.userId, name: 'Owner' },
    });
  });

  it('a file of another EXPORT_FILES_KEY is never counted: the export fails as KEY_ROTATED (should-fix 8)', async () => {
    const other = exportKeys({ NODE_ENV: 'test', EXPORT_FILES_KEY: 'r'.repeat(40) });
    const enc = new ExportEncryptor(exportFileKey(other, a.tenantId, readyId), { keyId: other.id });
    const body = Buffer.concat([
      ...enc.update(Buffer.from('PK\u0003\u0004 pretend zip')),
      ...enc.final(),
    ]);
    await writeFile(files.filePath(a.tenantId, readyId), body);
    const link = await linkFor(ownerA.token, readyId);
    const res = await http(h).get(link.path).buffer(true).parse(binary).expect(410);
    expect(JSON.parse((res.body as Buffer).toString()).code).toBe('EXPORT_UNREADABLE');
    expect(await row(a.tenantId, readyId)).toMatchObject({
      status: 'FAILED',
      failure: 'KEY_ROTATED',
      downloadCount: 1,
    });
    const audits = await withTenant(h.prisma, a.tenantId, (tx) =>
      tx.auditLog.count({
        where: {
          entity: 'institute_export',
          entityId: readyId,
          newValues: { path: ['downloaded'], equals: true },
        },
      }),
    );
    expect(audits).toBe(1);
    expect((await list(ownerA.token)).exports.find((e) => e.id === readyId)?.downloadable).toBe(
      false,
    );
  });

  it('the newest ready export replaces the older one, whose file goes (should-fix 10)', async () => {
    const first = await queued(a.tenantId, ownerA.userId);
    await processor.run({ tenantId: a.tenantId, exportId: first });
    expect((await row(a.tenantId, first)).status).toBe('READY');
    const second = await queued(a.tenantId, ownerA.userId);
    await processor.run({ tenantId: a.tenantId, exportId: second });
    expect((await row(a.tenantId, second)).status).toBe('READY');
    expect((await row(a.tenantId, first)).status).toBe('EXPIRED');
    await expect(stat(files.filePath(a.tenantId, first))).rejects.toThrow(/ENOENT/);
    const audit = await withTenant(h.prisma, a.tenantId, (tx) =>
      tx.auditLog.findFirstOrThrow({
        where: { entity: 'institute_export', entityId: first },
        orderBy: { createdAt: 'desc' },
      }),
    );
    expect(audit.newValues).toMatchObject({
      status: 'EXPIRED',
      reason: 'SUPERSEDED',
      supersededBy: second,
    });
  });

  it('a full or unwritable disk fails the export as DISK_ERROR / DISK_FULL; the worker lives on (must-fix 1)', async () => {
    const broken = await queued(a.tenantId, ownerA.userId);
    vi.spyOn(files, 'prepare').mockResolvedValue();
    vi.spyOn(files, 'partPath').mockReturnValue(
      path.join(tmpdir(), 'x1-no-such-folder', 'x.jxe.part'),
    );
    await processor.run({ tenantId: a.tenantId, exportId: broken });
    expect(await row(a.tenantId, broken)).toMatchObject({
      status: 'FAILED',
      failure: 'DISK_ERROR',
    });
    vi.restoreAllMocks();
    const full = await queued(a.tenantId, ownerA.userId);
    vi.spyOn(files, 'freeBytes').mockResolvedValue(10 * 1024 * 1024);
    await processor.run({ tenantId: a.tenantId, exportId: full });
    expect(await row(a.tenantId, full)).toMatchObject({ status: 'FAILED', failure: 'DISK_FULL' });
    // Still alive: the next export works.
    vi.restoreAllMocks();
    const fine = await queued(a.tenantId, ownerA.userId);
    await processor.run({ tenantId: a.tenantId, exportId: fine });
    expect((await row(a.tenantId, fine)).status).toBe('READY');
  });

  it('the snapshot reads its cursors as whole queries (cursor_tuple_fraction = 1, should-fix 3)', async () => {
    const jobs = h.app.get(TenantJobRunner);
    const db = h.app.get(Db);
    const [r] = await jobs.run(
      a.tenantId,
      async () => {
        await prepareSnapshot(db.tx);
        return db.tx.$queryRaw<
          { f: string }[]
        >`SELECT current_setting('cursor_tuple_fraction') AS f`;
      },
      { snapshot: true },
    );
    expect(r?.f).toBe('1');
  });

  it('MD-31: the snapshot is the one REPEATABLE READ transaction, read-only; every other job run is READ COMMITTED', async () => {
    const jobs = h.app.get(TenantJobRunner);
    const db = h.app.get(Db);
    const level = async () => {
      const [row] = await db.tx.$queryRaw<{ level: string; read_only: string }[]>`
        SELECT current_setting('transaction_isolation') AS level,
               current_setting('transaction_read_only') AS read_only`;
      return row;
    };
    expect(await jobs.run(a.tenantId, level, { snapshot: true })).toEqual({
      level: 'repeatable read',
      read_only: 'on',
    });
    expect(await jobs.run(a.tenantId, level)).toEqual({
      level: 'read committed',
      read_only: 'off',
    });
    expect(await jobs.run(a.tenantId, level, { actorUserId: ownerA.userId })).toEqual({
      level: 'read committed',
      read_only: 'off',
    });
  });

  it('a run lost to a worker restart fails as STALE after 35 minutes, and costs no try (should-fix 4)', async () => {
    const id = await queued(a.tenantId, ownerA.userId);
    await withTenant(h.prisma, a.tenantId, (tx) =>
      tx.instituteExport.update({
        where: { id },
        data: { status: 'RUNNING', startedAt: clock.now() },
      }),
    );
    // The stalled job comes back within a minute: the run may still be alive, so it is left.
    clock.advance(MINUTE);
    await processor.run({ tenantId: a.tenantId, exportId: id });
    expect((await row(a.tenantId, id)).status).toBe('RUNNING');
    clock.advance(35 * MINUTE);
    expect((await list(ownerA.token)).blockedBy).not.toBe('IN_PROGRESS');
    expect(await row(a.tenantId, id)).toMatchObject({ status: 'FAILED', failure: 'STALE' });
    // Three lost runs today still leave the owner a try.
    const b = await school(h);
    const ownerB = await ownerOf(b);
    for (let i = 0; i < 3; i++) {
      const today = await withTenant(h.prisma, b.tenantId, async (tx) => {
        const [t] = await tx.$queryRaw<{ d: string }[]>`
          SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM tenants`;
        return t!.d;
      });
      await withContext(h.prisma, { tenantId: b.tenantId, userId: ownerB.userId }, async (tx) => {
        const e = await tx.instituteExport.create({
          data: {
            tenantId: b.tenantId,
            requestedOn: new Date(today),
            requestedById: ownerB.userId,
          },
        });
        await tx.instituteExport.update({
          where: { id: e.id },
          data: { status: 'FAILED', failure: 'STALE', finishedAt: new Date() },
        });
      });
    }
    expect((await list(ownerB.token)).blockedBy).toBeNull();
  });

  it('a QUEUED export whose job was lost is queued again by the sweep, without a folder (should-fix 5)', async () => {
    const c = await school(h);
    const ownerC = await ownerOf(c);
    vi.spyOn(queue, 'add').mockRejectedValueOnce(new Error('Redis went away'));
    const res = await http(h)
      .post('/institute/exports')
      .set(bearer(ownerC.token))
      .send({ password: PASSWORD })
      .expect(202);
    const id = (res.body as { id: string }).id;
    await new Promise((r) => setTimeout(r, 300));
    expect((await row(c.tenantId, id)).status).toBe('QUEUED');
    vi.restoreAllMocks();
    await processor.sweep();
    await waitReady(ownerC.token, id);
  });

  it('the sweep audits a deleted file only once it is deleted (nit 18)', async () => {
    const latest = (await list(ownerA.token)).exports.find((e) => e.status === 'READY')!;
    clock.advance(8 * DAY);
    const remove = vi.spyOn(files, 'remove').mockRejectedValue(new Error('EBUSY'));
    await processor.sweep();
    expect(remove).toHaveBeenCalled();
    expect((await row(a.tenantId, latest.id)).status).toBe('READY');
    const early = await withTenant(h.prisma, a.tenantId, (tx) =>
      tx.auditLog.count({
        where: {
          entity: 'institute_export',
          entityId: latest.id,
          newValues: { path: ['fileDeleted'], equals: true },
        },
      }),
    );
    expect(early).toBe(0);
    vi.restoreAllMocks();
    await processor.sweep();
    expect((await row(a.tenantId, latest.id)).status).toBe('EXPIRED');
    await expect(stat(files.filePath(a.tenantId, latest.id))).rejects.toThrow(/ENOENT/);
  });
});
