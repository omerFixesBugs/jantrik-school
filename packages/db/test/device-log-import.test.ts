import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findOrCreateUser, withContext, withTenant, type PrismaClient } from '../src/index.js';
import { appClient, createTenant, ingestClient, ownerClient, randomPhone } from './helpers.js';

// The device log import's write path (docs/plans/device-log-import.md, Tier C):
// import_store_punches, owned by jantrik_ingest, run by jantrik_app only, takes the institute and
// the person from the signed context.

type Tx = Parameters<Parameters<typeof withTenant>[2]>[0];

const SHA = 'a'.repeat(64);
const newSerial = () => `T${randomUUID().replace(/-/g, '').slice(0, 15).toUpperCase()}`;

/** Now, to the second, and the institute's (Dhaka) wall clock `days` days earlier at `time`. */
const NOW = new Date(Math.floor(Date.now() / 1000) * 1000);
const dhakaDay = (days: number) =>
  new Date(NOW.getTime() + 6 * 3600_000 - days * 86_400_000).toISOString().slice(0, 10);
const at = (days: number, time = '08:00:00') => `${dhakaDay(days)} ${time}`;

interface Row {
  u: string;
  t: string;
  s?: number | null;
  v?: number | null;
  d: 'IN' | 'OUT';
  f?: string[];
}

const store = (
  tx: Tx,
  deviceId: string,
  rows: Row[],
  opts: { total?: number; skipped?: number; now?: Date } = {},
) =>
  tx.$queryRaw<{ import_id: string; stored: number; duplicates: number }[]>`
    SELECT * FROM import_store_punches(${deviceId}::uuid, 'attlog.dat', ${SHA},
      ${opts.now ?? NOW}::timestamptz, ${JSON.stringify(rows)}::jsonb,
      ${opts.total ?? rows.length + (opts.skipped ?? 0)}::int, ${opts.skipped ?? 0}::int)`;

async function institute(app: PrismaClient) {
  const tenantId = (await createTenant(app)).id;
  return withTenant(app, tenantId, async (tx) => {
    const userId = await findOrCreateUser(tx, randomPhone(), 'Admin');
    await tx.membership.create({ data: { tenantId, userId, role: 'ADMIN' } });
    const device = await tx.attendanceDevice.create({
      data: { tenantId, serialNo: null, name: 'Office (file)', direction: 'BOTH' },
    });
    const off = await tx.attendanceDevice.create({
      data: { tenantId, serialNo: newSerial(), name: 'Old', direction: 'IN', isActive: false },
    });
    return { tenantId, userId, deviceId: device.id, inactiveId: off.id };
  });
}

describe('import_store_punches', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let ingest: PrismaClient;
  let a: Awaited<ReturnType<typeof institute>>;
  let b: Awaited<ReturnType<typeof institute>>;
  const as = <T>(i: typeof a, fn: (tx: Tx) => Promise<T>) =>
    withContext(app, { tenantId: i.tenantId, userId: i.userId }, fn);

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    ingest = ingestClient();
    a = await institute(app);
    b = await institute(app);
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect(), ingest.$disconnect()]);
  });

  it('stores the rows in one batch, with the institute and the person from the context', async () => {
    const [res] = await as(a, (tx) =>
      store(
        tx,
        a.deviceId,
        [
          { u: '101', t: at(2, '07:55:00'), s: 0, v: 1, d: 'IN' },
          { u: '102', t: at(2, '21:10:00'), s: 1, d: 'OUT', f: ['OUTSIDE_HOURS'] },
        ],
        { skipped: 3 },
      ),
    );
    expect(res).toMatchObject({ stored: 2, duplicates: 0 });
    const batch = await as(a, (tx) =>
      tx.deviceLogImport.findUniqueOrThrow({ where: { id: res!.import_id } }),
    );
    expect(batch).toMatchObject({
      tenantId: a.tenantId,
      deviceId: a.deviceId,
      createdById: a.userId,
      fileName: 'attlog.dat',
      rowsTotal: 5,
      stored: 2,
      duplicates: 0,
      skipped: 3,
    });
    expect(batch.firstDate?.toISOString().slice(0, 10)).toBe(dhakaDay(2));
    const punches = await as(a, (tx) =>
      tx.devicePunch.findMany({
        where: { importId: res!.import_id },
        orderBy: { deviceTime: 'asc' },
      }),
    );
    expect(punches.map((p) => [p.deviceUserId, p.direction, p.flags, p.state])).toEqual([
      ['101', 'IN', [], 0],
      ['102', 'OUT', ['OUTSIDE_HOURS'], 1],
    ]);
    // Read in the institute's zone (Asia/Dhaka, +06:00), received now, not processed yet.
    expect(punches[0]!.punchedAt.toISOString()).toBe(
      new Date(`${at(2, '07:55:00').replace(' ', 'T')}+06:00`).toISOString(),
    );
    expect(punches[0]!.localDate.toISOString().slice(0, 10)).toBe(dhakaDay(2));
    expect(punches[0]!.receivedAt.getTime()).toBe(NOW.getTime());
    expect(punches[0]!.processedAt).toBeNull();
  });

  it('dedupes against stored punches (received or imported): the same file twice stores nothing', async () => {
    const rows: Row[] = [
      { u: '201', t: at(3), d: 'IN' },
      { u: '202', t: at(3), d: 'IN' },
    ];
    const [first] = await as(a, (tx) => store(tx, a.deviceId, rows));
    expect(first).toMatchObject({ stored: 2, duplicates: 0 });
    const [again] = await as(a, (tx) =>
      store(tx, a.deviceId, [...rows, { u: '203', t: at(3), d: 'IN' }]),
    );
    expect(again).toMatchObject({ stored: 1, duplicates: 2 });
    const batch = await as(a, (tx) =>
      tx.deviceLogImport.findUniqueOrThrow({ where: { id: again!.import_id } }),
    );
    expect(batch).toMatchObject({ stored: 1, duplicates: 2, rowsTotal: 3 });
    const count = await as(a, (tx) =>
      tx.devicePunch.count({ where: { deviceUserId: { in: ['201', '202', '203'] } } }),
    );
    expect(count).toBe(3);
    // Nothing new: a batch with nothing stored.
    const [none] = await as(a, (tx) => store(tx, a.deviceId, rows));
    expect(none).toMatchObject({ stored: 0, duplicates: 2 });
    const empty = await as(a, (tx) =>
      tx.deviceLogImport.findUniqueOrThrow({ where: { id: none!.import_id } }),
    );
    expect(empty).toMatchObject({ firstDate: null, lastDate: null });
  });

  it('refuses another institute’s device, an inactive device and a missing one alike', async () => {
    for (const id of [b.deviceId, a.inactiveId, randomUUID()]) {
      await expect(as(a, (tx) => store(tx, id, [{ u: '301', t: at(1), d: 'IN' }]))).rejects.toThrow(
        /IMPORT_DEVICE_NOT_FOUND/,
      );
    }
    // Nothing was stored for b.
    expect(await as(b, (tx) => tx.devicePunch.count())).toBe(0);
  });

  it('needs the institute and the person from the signed context', async () => {
    await expect(
      withTenant(app, a.tenantId, (tx) => store(tx, a.deviceId, [{ u: '302', t: at(1), d: 'IN' }])),
    ).rejects.toThrow(/IMPORT_NO_CONTEXT/);
    await expect(
      withContext(app, { userId: a.userId }, (tx) =>
        store(tx, a.deviceId, [{ u: '302', t: at(1), d: 'IN' }]),
      ),
    ).rejects.toThrow(/IMPORT_NO_CONTEXT/);
    // A forged context is refused by the context check itself.
    await expect(
      app.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.context', ${`v1:${a.tenantId}:${a.userId}:1:1:00`}, true)`;
        return store(tx as unknown as Tx, a.deviceId, [{ u: '302', t: at(1), d: 'IN' }]);
      }),
    ).rejects.toThrow(/invalid request context/);
  });

  it('refuses rows outside the window, in the future, with other flags, repeated or not an ID', async () => {
    const bad: Row[][] = [
      // The window is the last 30 days, today included: from today − 29.
      [{ u: '401', t: at(30, '23:59:59'), d: 'IN' }],
      [{ u: '401', t: `${dhakaDay(-1)} 08:00:00`, d: 'IN' }],
      [{ u: '401', t: at(1), d: 'IN', f: ['STALE'] }],
      [{ u: '401', t: at(1), d: 'IN', f: ['BURST'] }],
      [
        { u: '401', t: at(1), d: 'IN' },
        { u: '401', t: at(1), d: 'OUT' },
      ],
      [{ u: '0401', t: at(1), d: 'IN' }],
      [{ u: 'A12', t: at(1), d: 'IN' }],
    ];
    for (const rows of bad) {
      await expect(as(a, (tx) => store(tx, a.deviceId, rows))).rejects.toThrow(/IMPORT_BAD_ROW/);
    }
    // The window's first day is fine.
    const [ok] = await as(a, (tx) =>
      store(tx, a.deviceId, [{ u: '401', t: at(29, '00:00:00'), d: 'IN' }]),
    );
    expect(ok).toMatchObject({ stored: 1 });
  });

  it('refuses a "now" ahead of the database clock (it would move the window)', async () => {
    const ahead = new Date(Date.now() + 5 * 60_000);
    await expect(
      as(a, (tx) => store(tx, a.deviceId, [{ u: '402', t: at(1), d: 'IN' }], { now: ahead })),
    ).rejects.toThrow(/IMPORT_BAD_NOW/);
  });

  it('two imports of one device at once: one stores, the other finds them stored, no error', async () => {
    for (let round = 0; round < 5; round++) {
      const rows: Row[] = ['811', '812', '813'].map((u) => ({
        u,
        t: at(4, `07:${String(10 + round).padStart(2, '0')}:00`),
        d: 'IN',
      }));
      const results = await Promise.all([
        as(a, (tx) => store(tx, a.deviceId, rows)),
        as(a, (tx) => store(tx, a.deviceId, rows)),
      ]);
      const counts = results.map(([r]) => [r!.stored, r!.duplicates]).sort();
      expect(counts).toEqual([
        [0, 3],
        [3, 0],
      ]);
    }
  });

  it('an import racing the receiver on one device: both succeed, nothing twice, counts exact', async () => {
    const tenantId = (await createTenant(app, { status: 'ACTIVE', modules: ['ATTENDANCE'] })).id;
    const r = await withTenant(app, tenantId, async (tx) => {
      const userId = await findOrCreateUser(tx, randomPhone(), 'Admin');
      await tx.membership.create({ data: { tenantId, userId, role: 'ADMIN' } });
      const device = await tx.attendanceDevice.create({
        data: { tenantId, serialNo: newSerial(), name: 'Gate', direction: 'BOTH' },
      });
      return { tenantId, userId, deviceId: device.id, serialNo: device.serialNo!, inactiveId: '' };
    });
    const received = (pin: string, time: string) => ({
      device_user_id: pin,
      device_time: time,
      punched_at: `${time.replace(' ', 'T')}+06:00`,
      local_date: time.slice(0, 10),
      verify_type: 1,
      state: 0,
      direction: 'IN',
      flags: [],
    });
    for (let round = 0; round < 5; round++) {
      const t = (m: number) => at(5, `08:${String(m + round * 6).padStart(2, '0')}:00`);
      // The file: 901–904; the device sends 903–906 at the same moment (903 and 904 overlap).
      const file: Row[] = ['901', '902', '903', '904'].map((u, i) => ({ u, t: t(i), d: 'IN' }));
      const sent = ['903', '904', '905', '906'].map((u, i) => received(u, t(i + 2)));
      const [[imported]] = await Promise.all([
        as(r, (tx) => store(tx, r.deviceId, file)),
        ingest.$queryRaw<{ inserted: number; duplicates: number }[]>`
          SELECT * FROM ingest_store_punches(${r.serialNo}::text, '127.0.0.1'::inet,
            ${NOW}::timestamptz, ${JSON.stringify(sent)}::jsonb, NULL::text, '{}'::int[],
            NULL::int)`,
      ]);
      const punches = await withTenant(app, tenantId, (tx) =>
        tx.devicePunch.findMany({
          where: { deviceTime: { gte: new Date(`${t(0).replace(' ', 'T')}Z`) } },
          select: { deviceUserId: true, deviceTime: true, importId: true },
        }),
      );
      const ofRound = punches.filter(
        (p) => p.deviceTime.getTime() <= new Date(`${t(5).replace(' ', 'T')}Z`).getTime(),
      );
      // 901–906 once each; the batch's counts are what it stored and what it found.
      expect(new Set(ofRound.map((p) => p.deviceUserId)).size).toBe(6);
      expect(ofRound.length).toBe(6);
      const mine = ofRound.filter((p) => p.importId === imported!.import_id).length;
      expect(imported!.stored).toBe(mine);
      expect(imported!.stored + imported!.duplicates).toBe(4);
    }
  });

  it('refuses counts that do not add up', async () => {
    await expect(
      as(a, (tx) =>
        store(tx, a.deviceId, [{ u: '501', t: at(1), d: 'IN' }], { total: 5, skipped: 1 }),
      ),
    ).rejects.toThrow(/IMPORT_BAD_COUNTS/);
  });

  it('jantrik_app still cannot write punches or batches itself', async () => {
    await expect(
      as(
        a,
        (tx) =>
          tx.$executeRaw`INSERT INTO device_punches (id, tenant_id, device_id, device_user_id,
          device_time, punched_at, local_date, received_at, direction)
          VALUES (gen_random_uuid(), ${a.tenantId}::uuid, ${a.deviceId}::uuid, '601', now(), now(),
                  current_date, now(), 'IN')`,
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      as(
        a,
        (tx) =>
          tx.$executeRaw`INSERT INTO device_log_imports (id, tenant_id, device_id, created_by_id,
          file_name, file_sha256, rows_total, stored, duplicates, skipped)
          VALUES (gen_random_uuid(), ${a.tenantId}::uuid, ${a.deviceId}::uuid, ${a.userId}::uuid,
                  'x', ${SHA}, 0, 0, 0, 0)`,
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      as(a, (tx) => tx.$executeRaw`UPDATE device_log_imports SET stored = 99`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      as(a, (tx) => tx.$executeRaw`UPDATE device_punches SET import_id = NULL`),
    ).rejects.toThrow(/permission denied/);
  });

  it('each institute sees only its own batches', async () => {
    await as(b, (tx) => store(tx, b.deviceId, [{ u: '701', t: at(1), d: 'IN' }]));
    const seen = await as(b, (tx) => tx.deviceLogImport.findMany({ select: { tenantId: true } }));
    expect(seen.length).toBe(1);
    expect(seen.every((r) => r.tenantId === b.tenantId)).toBe(true);
  });

  it('only jantrik_app may run it; it is owned by jantrik_ingest and pinned', async () => {
    const [fn] = await owner.$queryRaw<
      {
        owner: string;
        definer: boolean;
        pinned: boolean;
        app: boolean;
        ingest_app: boolean;
        platform: boolean;
        public_exec: boolean;
      }[]
    >`
      SELECT r.rolname AS owner, p.prosecdef AS definer,
             'search_path=pg_catalog, public, pg_temp' = ANY(p.proconfig) AS pinned,
             has_function_privilege('jantrik_app', p.oid, 'EXECUTE') AS app,
             has_function_privilege('jantrik_ingest_app', p.oid, 'EXECUTE') AS ingest_app,
             has_function_privilege('jantrik_platform_app', p.oid, 'EXECUTE') AS platform,
             COALESCE(EXISTS (SELECT 1 FROM aclexplode(p.proacl) x
                              WHERE x.grantee = 0 AND x.privilege_type = 'EXECUTE'), true)
               AS public_exec
      FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
      WHERE p.proname = 'import_store_punches'`;
    expect(fn).toEqual({
      owner: 'jantrik_ingest',
      definer: true,
      pinned: true,
      app: true,
      ingest_app: false,
      platform: false,
      public_exec: false,
    });
    // The receiver's login cannot run it.
    await expect(
      ingest.$queryRaw`SELECT * FROM import_store_punches(${a.deviceId}::uuid, 'x', ${SHA},
        now(), '[]'::jsonb, 0, 0)`,
    ).rejects.toThrow(/permission denied/);
  });
});
