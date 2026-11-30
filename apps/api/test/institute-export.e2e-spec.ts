import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import {
  EXIT_TABLES,
  createPrismaClient,
  excludedColumns,
  exportedTables,
  withContext,
  withTenant,
  type PrismaClient,
} from '@jantrik/db';
import type {
  InstituteExportLink,
  InstituteExportList,
  InstituteExportSummary,
  PlatformInstituteExport,
} from '@jantrik/shared';
import { strFromU8, unzipSync } from 'fflate';
import sharp from 'sharp';
import type { Response } from 'supertest';
import { ExportFiles } from '../src/exports/export-files.js';
import { InstituteExportProcessor } from '../src/exports/institute-export.processor.js';
import { FakeClock } from './support/clock.js';
import {
  addMember,
  bearer,
  createHarness,
  http,
  otpLogin,
  type Harness,
} from './support/harness.js';
import { platform, platformAdminCookie } from './support/platform.js';
import { school, type School } from './support/school.js';

// Institute exit X1 (docs/exit.md): the owner's full export. Only an active OWNER starts one
// (password again, once a day) or downloads it; links are one-time and short; the file is
// encrypted at rest; the ZIP holds every exported table complete, the friendly lists, the files,
// a README and a manifest whose hashes match, and never another institute's rows, a password
// hash, the gateway's ciphertext or the gateway's checkout session. Everything is audited.

const PASSWORD = 'Export-owner-pass-29';
const DAY = 86_400_000;

/** supertest: collect a binary body. */
const binary = (res: Response, done: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

describe('the institute export', () => {
  let h: Harness;
  let clock: FakeClock;
  let owner: PrismaClient;
  let a: School;
  let b: School;
  let ownerA: { userId: string; token: string };
  let ownerB: { userId: string; token: string };
  let ready: InstituteExportSummary;
  let zip: Record<string, Uint8Array>;
  const cipherA = `v1.${'Q'.repeat(40)}SECRETCIPHERTEXTOFA${'w'.repeat(20)}`;
  const smsMarkerB = 'OTHER-INSTITUTE-SMS-MARKER-7731';

  const list = async (token: string) =>
    (await http(h).get('/institute/exports').set(bearer(token)).expect(200))
      .body as InstituteExportList;
  const waitFor = async (token: string, id: string, status: string) =>
    vi.waitFor(
      async () => {
        const found = (await list(token)).exports.find((e) => e.id === id);
        if (found?.status !== status) throw new Error(`still ${found?.status}`);
        return found;
      },
      { timeout: 25_000, interval: 200 },
    );
  const download = (path: string) => http(h).get(path).buffer(true).parse(binary);
  const linkFor = async (token: string, id: string) =>
    (
      await http(h)
        .post(`/institute/exports/${id}/link`)
        .set(bearer(token))
        .send({ password: PASSWORD })
        .expect(200)
    ).body as InstituteExportLink;

  const ownerOf = async (s: School, password?: string) => {
    const m = await addMember(h, s.tenantId, {
      roles: ['OWNER'],
      name: 'Owner',
      ...(password ? { password } : {}),
    });
    return { userId: m.userId, token: (await otpLogin(h, m.phone)).accessToken };
  };

  const photo = (background: string) =>
    sharp({ create: { width: 64, height: 80, channels: 3, background } })
      .jpeg()
      .toBuffer();

  beforeAll(async () => {
    clock = new FakeClock(new Date());
    h = await createHarness({ clock });
    owner = createPrismaClient(process.env['DATABASE_MIGRATION_URL_TEST']!);
    a = await school(h);
    b = await school(h);
    ownerA = await ownerOf(a, PASSWORD);
    ownerB = await ownerOf(b, PASSWORD);
    for (const [s, colour] of [
      [a, '#2563eb'],
      [b, '#be123c'],
    ] as const) {
      await http(h)
        .put(`/students/${s.a[0]!.id}/photo`)
        .set(bearer(s.admin))
        .attach('file', await photo(colour), { filename: 'p.jpg', contentType: 'image/jpeg' })
        .expect(200);
    }
    // A gateway account with credentials, and another institute's SMS to look for.
    await withTenant(h.prisma, a.tenantId, (tx) =>
      tx.paymentGatewayAccount.create({
        data: {
          tenantId: a.tenantId,
          provider: 'SSLCOMMERZ',
          mode: 'SANDBOX',
          credentialsCiphertext: cipherA,
          credentialsHint: 'ab12',
          credentialsUpdatedAt: new Date(),
        },
        select: { id: true },
      }),
    );
    await withTenant(h.prisma, b.tenantId, (tx) =>
      tx.smsLog.create({
        data: {
          tenantId: b.tenantId,
          phone: b.a[0]!.phone,
          purpose: 'BROADCAST',
          status: 'SENT',
          segments: 1,
          body: smsMarkerB,
          localDate: new Date('2026-11-29'),
        },
        select: { id: true },
      }),
    );
  });

  afterAll(async () => {
    await owner.$disconnect();
    await h.close();
  });

  it('is the owner’s: an admin and a teacher get 403', async () => {
    for (const token of [a.admin, a.teacher]) {
      await http(h).get('/institute/exports').set(bearer(token)).expect(403);
      await http(h)
        .post('/institute/exports')
        .set(bearer(token))
        .send({ password: PASSWORD })
        .expect(403);
    }
  });

  it('needs the owner’s password again; an owner without one sets it first', async () => {
    const res = await http(h)
      .post('/institute/exports')
      .set(bearer(ownerA.token))
      .send({ password: 'not-the-password-1' })
      .expect(422);
    expect(res.body.code).toBe('PASSWORD_WRONG');
    const noPassword = await ownerOf(a);
    expect((await list(noPassword.token)).blockedBy).toBe('PASSWORD_NOT_SET');
    const refused = await http(h)
      .post('/institute/exports')
      .set(bearer(noPassword.token))
      .send({ password: 'anything-at-all' })
      .expect(409);
    expect(refused.body.code).toBe('PASSWORD_NOT_SET');
    expect((await list(ownerA.token)).exports).toEqual([]);
  });

  it('starts on the queue, one at a time, and becomes ready', async () => {
    const res = await http(h)
      .post('/institute/exports')
      .set(bearer(ownerA.token))
      .send({ password: PASSWORD })
      .expect(202);
    const started = res.body as InstituteExportSummary;
    expect(started).toMatchObject({
      status: 'QUEUED',
      requestedBy: { kind: 'OWNER', userId: ownerA.userId },
      downloadable: false,
    });
    ready = await waitFor(ownerA.token, started.id, 'READY');
    expect(ready).toMatchObject({ downloadable: true, failure: null, downloadCount: 0 });
    expect(ready.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(new Date(ready.expiresAt!).getTime() - new Date(ready.finishedAt!).getTime()).toBe(
      7 * DAY,
    );
    // Once a day.
    const again = await http(h)
      .post('/institute/exports')
      .set(bearer(ownerA.token))
      .send({ password: PASSWORD })
      .expect(409);
    expect(again.body.code).toBe('EXPORT_DAILY_LIMIT');
    expect((await list(ownerA.token)).blockedBy).toBe('DAILY_LIMIT');
    // Audited: asked, then ready.
    const audit = await withTenant(h.prisma, a.tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { entity: 'institute_export', entityId: started.id },
        orderBy: { createdAt: 'asc' },
      }),
    );
    expect(audit.map((r) => [r.action, r.actorUserId])).toEqual([
      ['CREATE', ownerA.userId],
      ['UPDATE', ownerA.userId],
    ]);
  });

  it('is encrypted at rest: the file on the volume is no ZIP and holds no name', async () => {
    const files = h.app.get(ExportFiles);
    const raw = await readFile(files.filePath(a.tenantId, ready.id));
    expect(raw.subarray(0, 4).toString('latin1')).toBe('JXE1');
    expect(raw.includes(Buffer.from('PK\u0003\u0004', 'latin1'))).toBe(false);
    expect(raw.includes(Buffer.from('student_code'))).toBe(false);
    // Private to the API's user (Unix modes; Windows has none).
    if (process.platform !== 'win32') {
      expect((await stat(files.filePath(a.tenantId, ready.id))).mode & 0o077).toBe(0);
    }
  });

  it('downloads once per link, as the owner, audited, and the ZIP matches what was recorded', async () => {
    const link = await linkFor(ownerA.token, ready.id);
    expect(link.path).toMatch(/^\/institute-exports\/download\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    const res = await download(link.path).expect(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toMatch(
      /^attachment; filename="jantrik-t-.*\.zip"$/,
    );
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.body as Buffer;
    expect(body.length).toBe(ready.sizeBytes);
    expect(createHash('sha256').update(body).digest('hex')).toBe(ready.sha256);
    zip = unzipSync(new Uint8Array(body));
    // Spent: the same link again, a changed one, garbage.
    await download(link.path).expect(404);
    await download(`${link.path.slice(0, -3)}AAA`).expect(404);
    await download('/institute-exports/download/nothing.here').expect(404);
    const row = (await list(ownerA.token)).exports.find((e) => e.id === ready.id)!;
    expect(row.downloadCount).toBe(1);
    const audit = await withTenant(h.prisma, a.tenantId, (tx) =>
      tx.auditLog.findFirst({
        where: { entity: 'institute_export', entityId: ready.id, action: 'UPDATE' },
        orderBy: { createdAt: 'desc' },
      }),
    );
    expect(audit).toMatchObject({ actorUserId: ownerA.userId });
    expect(audit?.newValues).toMatchObject({ downloaded: true, downloadCount: 1 });
  });

  it('holds every exported table complete, with matching hashes, a README and a manifest', async () => {
    const manifest = JSON.parse(strFromU8(zip['manifest.json']!)) as {
      institute: { id: string };
      files: {
        path: string;
        sha256: string;
        bytes: number;
        rows?: number;
        table?: string;
        kind: string;
      }[];
      excludedColumns: { table: string; column: string }[];
    };
    expect(manifest.institute.id).toBe(a.tenantId);
    for (const f of manifest.files) {
      const data = zip[f.path];
      expect(data, f.path).toBeDefined();
      expect(createHash('sha256').update(data!).digest('hex'), f.path).toBe(f.sha256);
      expect(data!.length, f.path).toBe(f.bytes);
    }
    const tables = manifest.files.filter((f) => f.kind === 'table');
    expect(tables.map((f) => f.table).sort()).toEqual(exportedTables());
    // Every table's rows, as the institute's own context counts them.
    const counts = await withTenant(h.prisma, a.tenantId, async (tx) => {
      const out: Record<string, number> = {};
      for (const t of exportedTables()) {
        const [row] = await tx.$queryRawUnsafe<{ n: bigint }[]>(
          `SELECT count(*) AS n FROM public."${t}"`,
        );
        out[t] = Number(row!.n);
      }
      return out;
    });
    // The audit log gained rows after the snapshot (ready, downloaded): it holds those before.
    counts['audit_logs']! -= await withTenant(h.prisma, a.tenantId, (tx) =>
      tx.auditLog.count({
        where: { entity: 'institute_export', entityId: ready.id, action: 'UPDATE' },
      }),
    );
    for (const f of tables) {
      expect(f.rows, f.table).toBe(counts[f.table!]);
      const lines = strFromU8(zip[f.path]!).split('\r\n').filter(Boolean);
      expect(lines.length - 1, f.table).toBe(counts[f.table!]);
    }
    // UTF-8 with a BOM, ids kept, money in paisa and taka, times in UTC and local.
    const students = strFromU8(zip['data/students.csv']!);
    expect(Buffer.from(zip['data/students.csv']!).subarray(0, 3).toString('hex')).toBe('efbbbf');
    // (strFromU8 drops the BOM, as TextDecoder does.)
    expect(students.startsWith('id,tenant_id,')).toBe(true);
    expect(students).toContain(a.a[0]!.id);
    expect(students.split('\r\n')[0]).toContain('created_at,created_at_local');
    const readme = strFromU8(zip['README.md']!);
    expect(readme).toContain('## বাংলা');
    expect(readme).toContain('## English');
    expect(readme).toContain('payment_gateway_accounts.credentials_ciphertext');
    // The friendly lists and the files.
    expect(strFromU8(zip['people/students.csv']!)).toContain('ছাত্র 1');
    expect(strFromU8(zip['people/guardians.csv']!)).toContain(a.a[0]!.phone);
    const photos = Object.keys(zip).filter((p) => p.startsWith('files/student-photo/'));
    expect(photos).toHaveLength(1);
    expect((await sharp(Buffer.from(zip[photos[0]!]!)).metadata()).format).toBe('jpeg');
    expect(manifest.excludedColumns).toContainEqual({
      table: 'payment_gateway_accounts',
      column: 'credentials_ciphertext',
      reason: expect.any(String),
    });
  });

  it('never holds another institute’s rows, a password hash or a secret column', async () => {
    const everything = Object.entries(zip)
      .filter(([p]) => !p.startsWith('files/'))
      .map(([, d]) => strFromU8(d))
      .join('\n');
    // Every id of the other institute's rows, in every exported table.
    const idsOfB = await withTenant(h.prisma, b.tenantId, async (tx) => {
      const out: string[] = [];
      for (const t of exportedTables()) {
        const cols = await tx.$queryRawUnsafe<{ c: string }[]>(
          `SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '${t}' AND column_name = 'id'`,
        );
        if (cols.length === 0) continue;
        const rows = await tx.$queryRawUnsafe<{ id: string }[]>(
          `SELECT id::text AS id FROM public."${t}"`,
        );
        out.push(...rows.map((r) => r.id));
      }
      return out;
    });
    expect(idsOfB.length).toBeGreaterThan(20);
    expect(idsOfB.filter((id) => everything.includes(id))).toEqual([]);
    expect(everything).not.toContain(b.tenantId);
    expect(everything).not.toContain(smsMarkerB);
    // B's photo bytes are not among A's files.
    const photoB = await withTenant(h.prisma, b.tenantId, (tx) =>
      tx.storedFile.findFirstOrThrow({ select: { sha256: true } }),
    );
    const fileHashes = Object.entries(zip)
      .filter(([p]) => p.startsWith('files/'))
      .map(([, d]) => createHash('sha256').update(d).digest('hex'));
    expect(fileHashes).not.toContain(photoB.sha256);
    // No password hash (the owner has one), no ciphertext, no checkout session, no tokens.
    const [hashRow] = await withContext(
      owner,
      { userId: ownerA.userId },
      (tx) =>
        tx.$queryRaw<
          { h: string }[]
        >`SELECT password_hash AS h FROM users WHERE id = ${ownerA.userId}::uuid`,
    );
    expect(hashRow!.h).toMatch(/^\$argon2/);
    expect(everything).not.toContain(hashRow!.h);
    expect(everything).not.toContain('$argon2');
    expect(everything).not.toContain(cipherA);
    expect(strFromU8(zip['data/payment_gateway_accounts.csv']!)).toContain('ab12');
    // Every excluded column (and every byte column written under files/) is missing from its
    // table's CSV header, which is written even for an empty table.
    const header = (p: string) => strFromU8(zip[p]!).split('\r\n')[0]!.split(',');
    const leftOut = [
      ...excludedColumns(),
      ...exportedTables().flatMap((table) => {
        const bytes = EXIT_TABLES[table]!.file?.bytes;
        return bytes ? [{ table, column: bytes }] : [];
      }),
    ];
    for (const [table, column] of [
      ['payment_gateway_accounts', 'credentials_ciphertext'],
      ['payment_intents', 'session_ref'],
      ['payment_intents', 'checkout_url'],
      ['issued_documents', 'verify_code_hash'],
      ['institute_exports', 'key_id'],
      ['admission_application_photos', 'bytes'],
    ]) {
      expect(leftOut).toContainEqual(expect.objectContaining({ table, column }));
    }
    for (const { table, column } of leftOut) {
      const path = `data/${table}.csv`;
      expect(zip[path], path).toBeDefined();
      expect(header(path), path).toContain('tenant_id');
      expect(header(path), `${table}.${column}`).not.toContain(column);
    }
    const global = /^data\/(users|sessions|refresh_tokens|platform_admins|app_context_key)\.csv$/;
    expect(Object.keys(zip).filter((p) => global.test(p))).toEqual([]);
    expect(Object.keys(zip)).not.toContain('data/tenants.csv');
    // The classification decides: every table in data/ is an exported one.
    for (const p of Object.keys(zip).filter((k) => k.startsWith('data/'))) {
      const t = p.slice(5, -4);
      expect(EXIT_TABLES[t]?.class, t).toMatch(/^(INSTITUTE|WORKING|JANTRIK_ACCOUNTS)$/);
    }
  });

  it('another institute’s owner, a demoted owner and a link past its time get nothing', async () => {
    // Another institute's owner cannot see or link A's export.
    await http(h)
      .post(`/institute/exports/${ready.id}/link`)
      .set(bearer(ownerB.token))
      .send({ password: PASSWORD })
      .expect(404);
    expect((await list(ownerB.token)).exports).toEqual([]);
    // A link of a person no longer an owner.
    const link = await linkFor(ownerA.token, ready.id);
    await withTenant(h.prisma, a.tenantId, (tx) =>
      tx.membership.updateMany({
        where: { userId: ownerA.userId, role: 'OWNER' },
        data: { status: 'DISABLED' },
      }),
    );
    await download(link.path).expect(404);
    await withTenant(h.prisma, a.tenantId, (tx) =>
      tx.membership.updateMany({
        where: { userId: ownerA.userId, role: 'OWNER' },
        data: { status: 'ACTIVE' },
      }),
    );
    // A link used after its 2 minutes.
    const late = await linkFor(ownerA.token, ready.id);
    clock.advance(3 * 60_000);
    await download(late.path).expect(404);
  });

  it('an export asked for by someone no longer an owner fails when it runs', async () => {
    const id = await withTenant(h.prisma, a.tenantId, async (tx) => {
      const row = await tx.instituteExport.create({
        data: {
          tenantId: a.tenantId,
          requestedOn: new Date('2027-01-05'),
          requestedById: (await tx.membership.findFirstOrThrow({ where: { role: 'TEACHER' } }))
            .userId,
        },
      });
      return row.id;
    });
    await h.app.get(InstituteExportProcessor).run({ tenantId: a.tenantId, exportId: id });
    const row = await withTenant(h.prisma, a.tenantId, (tx) =>
      tx.instituteExport.findUniqueOrThrow({ where: { id } }),
    );
    expect(row).toMatchObject({ status: 'FAILED', failure: 'ACTOR_NOT_OWNER' });
  });

  it('a platform admin starts one on the owner’s written request; it goes to the owner only', async () => {
    const cookie = await platformAdminCookie(h);
    const reason = 'Owner’s letter of 29 November 2026';
    const res = await platform(h, cookie)
      .post(`/platform/institutes/${b.tenantId}/exports`)
      .send({ reason })
      .expect(202);
    const [asked] = res.body as PlatformInstituteExport[];
    expect(asked).toMatchObject({ byPlatform: true, requestReason: reason });
    expect(Object.keys(asked!)).not.toContain('sha256');
    const done = await waitFor(ownerB.token, asked!.id, 'READY');
    expect(done.requestedBy).toEqual({ kind: 'PLATFORM', reason });
    // The platform sees the status, never a link or the file.
    const seen = (
      await platform(h, cookie).get(`/platform/institutes/${b.tenantId}/exports`).expect(200)
    ).body as PlatformInstituteExport[];
    expect(seen[0]).toMatchObject({ id: asked!.id, status: 'READY' });
    await platform(h, cookie).post(`/institute/exports/${asked!.id}/link`).expect(401);
    // Once a day for the platform too.
    const again = await platform(h, cookie)
      .post(`/platform/institutes/${b.tenantId}/exports`)
      .send({ reason })
      .expect(409);
    expect(again.body.code).toBe('EXPORT_DAILY_LIMIT');
    // The owner downloads it, and the README says who asked.
    const body = (await download((await linkFor(ownerB.token, asked!.id)).path).expect(200))
      .body as Buffer;
    const files = unzipSync(new Uint8Array(body));
    expect(strFromU8(files['README.md']!)).toContain('written request');
    const manifest = JSON.parse(strFromU8(files['manifest.json']!)) as {
      institute: { id: string };
    };
    expect(manifest.institute.id).toBe(b.tenantId);
  });

  it('expires after 7 days: the link is refused and the daily sweep deletes the file', async () => {
    const files = h.app.get(ExportFiles);
    clock.advance(8 * DAY);
    const row = (await list(ownerA.token)).exports.find((e) => e.id === ready.id)!;
    expect(row).toMatchObject({ status: 'EXPIRED', downloadable: false });
    await http(h)
      .post(`/institute/exports/${ready.id}/link`)
      .set(bearer(ownerA.token))
      .send({ password: PASSWORD })
      .expect(409);
    await h.app.get(InstituteExportProcessor).sweep();
    await expect(stat(files.filePath(a.tenantId, ready.id))).rejects.toThrow(/ENOENT/);
    const stored = await withTenant(h.prisma, a.tenantId, (tx) =>
      tx.instituteExport.findUniqueOrThrow({ where: { id: ready.id } }),
    );
    expect(stored.status).toBe('EXPIRED');
  });
});
