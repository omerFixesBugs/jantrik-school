import { stat } from 'node:fs/promises';
import { withContext, withTenant } from '@jantrik/db';
import type { InstituteExportLink } from '@jantrik/shared';
import type { Redis } from 'ioredis';
import type { Response } from 'supertest';
import { EXPORT_OPEN_TENANTS_KEY, ExportFiles } from '../src/exports/export-files.js';
import { InstituteExportProcessor } from '../src/exports/institute-export.processor.js';
import { InstituteExportService } from '../src/exports/institute-export.service.js';
import { REDIS } from '../src/redis/redis.constants.js';
import {
  addMember,
  bearer,
  createHarness,
  http,
  otpLogin,
  type Harness,
} from './support/harness.js';
import { school, type School } from './support/school.js';

// Institute exit X1 after review round 2 of #58 (docs/exit.md): passing trouble opening a file
// changes nothing (503), a link is checked for its person before its file, the open-exports set
// keeps lower-case ids and loses no institute to a race, a worker that shuts down fails its
// export as STALE, and a run that lost its claim never publishes a file.

const PASSWORD = 'Review2-owner-pass-30';

const binary = (res: Response, done: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};
const errno = (code: string) => Object.assign(new Error(`${code}: refused`), { code });

describe('the institute export after review round 2', () => {
  let h: Harness;
  let files: ExportFiles;
  let processor: InstituteExportProcessor;
  let exportsService: InstituteExportService;
  let redis: Redis;
  let a: School;
  let ownerA: { userId: string; token: string };
  let readyId: string;
  let day = 0;

  const linkFor = async (token: string, id: string) =>
    (
      await http(h)
        .post(`/institute/exports/${id}/link`)
        .set(bearer(token))
        .send({ password: PASSWORD })
        .expect(200)
    ).body as InstituteExportLink;
  const row = (id: string) =>
    withTenant(h.prisma, a.tenantId, (tx) =>
      tx.instituteExport.findUniqueOrThrow({ where: { id } }),
    );
  const queued = () =>
    withContext(h.prisma, { tenantId: a.tenantId, userId: ownerA.userId }, async (tx) => {
      day++;
      const e = await tx.instituteExport.create({
        data: {
          tenantId: a.tenantId,
          requestedOn: new Date(Date.UTC(2033, 0, day)),
          requestedById: ownerA.userId,
        },
      });
      return e.id;
    });

  beforeAll(async () => {
    h = await createHarness();
    files = h.app.get(ExportFiles);
    processor = h.app.get(InstituteExportProcessor);
    exportsService = h.app.get(InstituteExportService);
    redis = h.app.get<Redis>(REDIS);
    a = await school(h);
    const m = await addMember(h, a.tenantId, {
      roles: ['OWNER'],
      name: 'Owner',
      password: PASSWORD,
    });
    ownerA = { userId: m.userId, token: (await otpLogin(h, m.phone)).accessToken };
    readyId = await queued();
    await processor.run({ tenantId: a.tenantId, exportId: readyId });
    expect((await row(readyId)).status).toBe('READY');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await h.close();
  });

  it('passing trouble opening the file answers 503 and changes nothing (should-fix 2)', async () => {
    const link = await linkFor(ownerA.token, readyId);
    for (const code of ['EMFILE', 'EACCES', 'EIO', 'EBUSY']) {
      vi.spyOn(files, 'openExisting').mockRejectedValue(errno(code));
      const head = await http(h).head(link.path);
      expect(head.status, code).toBe(503);
      const get = await http(h).get(link.path).buffer(true).parse(binary);
      expect(get.status, code).toBe(503);
      vi.restoreAllMocks();
    }
    expect(await row(readyId)).toMatchObject({ status: 'READY', downloadCount: 0 });
    // The link was not spent by the trouble: it still works.
    await http(h).get(link.path).buffer(true).parse(binary).expect(200);
    expect((await row(readyId)).downloadCount).toBe(1);
  });

  it('a link of someone no longer an owner is refused before its file is looked at (nit 4)', async () => {
    const link = await linkFor(ownerA.token, readyId);
    // The person is no longer an owner.
    const path = files.filePath(a.tenantId, readyId);
    const good = await stat(path);
    await withTenant(h.prisma, a.tenantId, (tx) =>
      tx.membership.updateMany({
        where: { userId: ownerA.userId, role: 'OWNER' },
        data: { status: 'DISABLED' },
      }),
    );
    const open = vi.spyOn(files, 'openExisting');
    await http(h).get(link.path).buffer(true).parse(binary).expect(404);
    expect(open).not.toHaveBeenCalled();
    await withTenant(h.prisma, a.tenantId, (tx) =>
      tx.membership.updateMany({
        where: { userId: ownerA.userId, role: 'OWNER' },
        data: { status: 'ACTIVE' },
      }),
    );
    expect((await row(readyId)).status).toBe('READY');
    expect((await stat(path)).size).toBe(good.size);
  });

  it('the open-exports set keeps lower-case ids, drops what is not one, and loses no institute to a race (nit 7)', async () => {
    const upper = a.tenantId.toUpperCase();
    await exportsService.track(upper);
    expect(await redis.zscore(EXPORT_OPEN_TENANTS_KEY, a.tenantId)).not.toBeNull();
    expect(await redis.zscore(EXPORT_OPEN_TENANTS_KEY, upper)).toBeNull();
    await redis.zadd(EXPORT_OPEN_TENANTS_KEY, 1, 'not-a-uuid');
    // The sweep read the set (score s0); the institute starts another export meanwhile.
    const [seen] = (await exportsService.openTenants()).filter((t) => t.tenantId === a.tenantId);
    await new Promise((r) => setTimeout(r, 5));
    await exportsService.track(a.tenantId);
    await exportsService.untrack(a.tenantId, seen!.score);
    expect(await redis.zscore(EXPORT_OPEN_TENANTS_KEY, a.tenantId)).not.toBeNull();
    await processor.sweep();
    expect(await redis.zscore(EXPORT_OPEN_TENANTS_KEY, 'not-a-uuid')).toBeNull();
  });

  it('a worker that shuts down fails its export as STALE; the run then publishes nothing (nit 8)', async () => {
    const id = await queued();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const inside = new Promise<void>((r) => (entered = r));
    const prepare = files.prepare.bind(files);
    vi.spyOn(files, 'prepare').mockImplementation(async (tenantId: string) => {
      entered();
      await held;
      return prepare(tenantId);
    });
    const running = processor.run({ tenantId: a.tenantId, exportId: id });
    await inside;
    await processor.beforeApplicationShutdown();
    expect(await row(id)).toMatchObject({ status: 'FAILED', failure: 'STALE' });
    release();
    await running;
    expect(await row(id)).toMatchObject({ status: 'FAILED', failure: 'STALE' });
    await expect(stat(files.filePath(a.tenantId, id))).rejects.toThrow(/ENOENT/);
  });

  it('a run whose claim was taken by another worker never publishes its file (nit 8)', async () => {
    const id = await queued();
    const prepare = files.prepare.bind(files);
    vi.spyOn(files, 'prepare').mockImplementation(async (tenantId: string) => {
      // Another worker takes the export again (a new start) while this run goes on.
      await withTenant(h.prisma, a.tenantId, (tx) =>
        tx.instituteExport.update({
          where: { id },
          data: { startedAt: new Date(Date.now() + 1000) },
        }),
      );
      return prepare(tenantId);
    });
    const before = (await row(readyId)).status;
    await processor.run({ tenantId: a.tenantId, exportId: id });
    expect((await row(id)).status).toBe('RUNNING');
    await expect(stat(files.filePath(a.tenantId, id))).rejects.toThrow(/ENOENT/);
    // The institute's ready export is untouched.
    expect((await row(readyId)).status).toBe(before);
  });

  it('two runs of one export write to different part files (nit 8)', () => {
    expect(files.partPath(a.tenantId, readyId, 1)).not.toBe(files.partPath(a.tenantId, readyId, 2));
  });
});
