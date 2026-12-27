import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient } from '../src/index.js';
import { appClient, createTenant, ingestClient, ownerClient } from './helpers.js';

// Hikvision terminals (phase 2 item 10a, Tier C): the receiver's two functions for them,
// ingest_hik_resolve and ingest_hik_store_events. They take the key's SHA-256 and the digest's
// fields, never a tenant or device id; the digest is checked inside the database against the
// stored HA1, which (with the key's hash) the app login may write but never read.
// docs/database.md → Devices → Hikvision terminals.

const REALM = 'Jantrik';
const T0 = new Date('2026-10-20T02:00:00Z');
const MIN = 60_000;
const after = (ms: number) => new Date(T0.getTime() + ms);
const IP = '103.4.5.6';
const URI_PREFIX = '/hik/';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const md5 = (s: string) => createHash('md5').update(s).digest('hex');

interface Terminal {
  id: string;
  key: string;
  user: string;
  password: string;
}

/** A key, user name and password as the API makes them (the forms only matter here). */
const credentials = () => ({
  key: randomBytes(16).toString('base64url'),
  user: `jt${randomBytes(4).toString('hex')}`,
  password: `Ab1${randomBytes(8).toString('hex')}`,
});

/** The Authorization fields a terminal sends for `uri` with `nonce` and `nc`. */
function digest(
  t: { key: string; user: string; password: string },
  opts: { nonce?: string; nc?: number; cnonce?: string; user?: string; password?: string } = {},
) {
  const user = opts.user ?? t.user;
  const nonce = opts.nonce ?? randomBytes(16).toString('base64url');
  const nc = (opts.nc ?? 1).toString(16).padStart(8, '0');
  const cnonce = opts.cnonce ?? randomBytes(8).toString('hex');
  const ha1 = md5(`${user}:${REALM}:${opts.password ?? t.password}`);
  const ha2 = md5(`POST:${URI_PREFIX}${t.key}`);
  return {
    keyHash: sha256(t.key),
    user,
    nonce,
    nc,
    cnonce,
    ha2,
    response: md5(`${ha1}:${nonce}:${nc}:${cnonce}:auth:${ha2}`),
  };
}
type Digest = ReturnType<typeof digest>;

interface PunchRow {
  device_user_id: string;
  device_time: string;
  punched_at: string;
  local_date: string;
  verify_type: number | null;
  state: number | null;
  direction: 'IN' | 'OUT';
  flags: string[];
}

/** A punch as the receiver passes it; `time` is the Dhaka wall clock. */
const punch = (pin: string, time: string): PunchRow => ({
  device_user_id: pin,
  device_time: time,
  punched_at: `${time.replace(' ', 'T')}+06:00`,
  local_date: time.slice(0, 10),
  verify_type: 15,
  state: 0,
  direction: 'IN',
  flags: [],
});

const refused = (refusal: string) => ({
  accepted: false,
  refusal,
  time_zone: null,
  direction: null,
  clock_offset_sec: null,
  clock_samples: null,
  registered_on: null,
  hours_start: null,
  hours_end: null,
  max_per_minute: null,
  previous_seen_at: null,
  ip_trusted: null,
});

describe('Hikvision ingest functions', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let ingest: PrismaClient;
  let a: string;

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    ingest = ingestClient();
    a = (await createTenant(app, { status: 'ACTIVE', modules: ['ATTENDANCE'] })).id;
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect(), ingest.$disconnect()]);
  });

  /** A Hikvision terminal added as the API adds one (the app login, in the institute's context). */
  const addTerminal = (tenantId: string, opts: { isActive?: boolean } = {}) =>
    withTenant(app, tenantId, async (tx): Promise<Terminal> => {
      const c = credentials();
      const row = await tx.attendanceDevice.create({
        data: {
          tenantId,
          brand: 'HIKVISION',
          name: 'Face terminal',
          direction: 'BOTH',
          isActive: opts.isActive ?? true,
          createdAt: new Date(T0.getTime() - 3600_000),
          hikKeyHash: sha256(c.key),
          hikUser: c.user,
          hikDigestHa1: md5(`${c.user}:${REALM}:${c.password}`),
        },
      });
      return { id: row.id, ...c };
    });
  const deviceRow = (tenantId: string, id: string) =>
    withTenant(app, tenantId, (tx) => tx.attendanceDevice.findUniqueOrThrow({ where: { id } }));
  const punchesOf = (tenantId: string, deviceId: string) =>
    withTenant(app, tenantId, (tx) =>
      tx.devicePunch.findMany({ where: { deviceId }, orderBy: { deviceTime: 'asc' } }),
    );
  const addressesOf = (tenantId: string, deviceId: string) =>
    withTenant(app, tenantId, (tx) =>
      tx.deviceSourceIp.findMany({ where: { deviceId }, orderBy: { firstSeenAt: 'asc' } }),
    );

  const resolve = async (d: Digest, opts: { now?: Date; ip?: string | null } = {}) => {
    const rows = await ingest.$queryRaw<Record<string, unknown>[]>`
      SELECT accepted, refusal, time_zone, direction::text AS direction, clock_offset_sec,
             clock_samples, registered_on::text AS registered_on,
             hours_start::text AS hours_start, hours_end::text AS hours_end, max_per_minute,
             previous_seen_at, ip_trusted
      FROM ingest_hik_resolve(${d.keyHash}::text, ${d.user}::text, ${d.nonce}::text,
                              ${d.nc}::text, ${d.cnonce}::text, ${d.ha2}::text,
                              ${d.response}::text, ${opts.ip === undefined ? IP : opts.ip}::inet,
                              ${opts.now ?? T0}::timestamptz)`;
    expect(rows).toHaveLength(1);
    return rows[0]!;
  };

  const store = (
    d: Digest,
    rows: PunchRow[],
    opts: {
      now?: Date;
      ip?: string | null;
      dropped?: Record<string, unknown>;
      samples?: number[];
      offset?: number | null;
    } = {},
  ) =>
    ingest.$queryRaw<
      { tenant_id: string; inserted: number; duplicates: number; held: number; dropped: number }[]
    >`SELECT * FROM ingest_hik_store_events(${d.keyHash}::text, ${d.user}::text, ${d.nonce}::text,
        ${d.nc}::text, ${d.cnonce}::text, ${d.ha2}::text, ${d.response}::text,
        ${opts.ip === undefined ? IP : opts.ip}::inet, ${opts.now ?? T0}::timestamptz,
        ${JSON.stringify(rows)}::jsonb, ${JSON.stringify(opts.dropped ?? {})}::jsonb,
        ${opts.samples ?? []}::int[], ${opts.offset ?? null}::int)`;

  it('the app login writes the key hash and HA1 but cannot read them; the receiver reads no table', async () => {
    const t = await addTerminal(a);
    // Each refusal in its own transaction (an error ends the one it happens in).
    for (const sql of [
      `SELECT hik_key_hash FROM attendance_devices WHERE id = '${t.id}'`,
      `SELECT hik_digest_ha1 FROM attendance_devices WHERE id = '${t.id}'`,
      'SELECT * FROM attendance_devices',
    ]) {
      await expect(withTenant(app, a, (tx) => tx.$queryRawUnsafe(sql))).rejects.toThrow(
        /permission denied/i,
      );
    }
    // The user name and the counts are readable; Prisma omits the two (CLIENT_OMIT).
    const row = await deviceRow(a, t.id);
    expect(row.hikUser).toBe(t.user);
    expect(row.hikDropped).toEqual({});
    expect(Object.keys(row)).not.toContain('hikKeyHash');
    expect(Object.keys(row)).not.toContain('hikDigestHa1');
    for (const sql of [
      'SELECT * FROM attendance_devices LIMIT 1',
      "SELECT * FROM ingest_hik_find_device('x', 'x', 'x', 'x', 'x', 'x', 'x')",
      "SELECT * FROM ingest_hik_find_device_at('x', 'x', 'x', 'x', 'x', 'x', 'x', NULL, now())",
    ]) {
      await expect(ingest.$queryRawUnsafe(sql)).rejects.toThrow(/permission denied/i);
    }
    for (const sql of [
      "SELECT * FROM ingest_hik_resolve('x', 'x', 'x', 'x', 'x', 'x', 'x', NULL, now())",
      "SELECT * FROM ingest_hik_store_events('x', 'x', 'x', 'x', 'x', 'x', 'x', NULL, now(), '[]', '{}', '{}', NULL)",
    ]) {
      await expect(app.$queryRawUnsafe(sql)).rejects.toThrow(/permission denied/i);
    }
  });

  it('CHECKs: a Hikvision device has its three secrets, no serial and is a terminal; no other has any', async () => {
    const c = credentials();
    const hik = {
      hikKeyHash: sha256(c.key),
      hikUser: c.user,
      hikDigestHa1: md5(`${c.user}:${REALM}:${c.password}`),
    };
    const base = { tenantId: a, name: 'X', direction: 'IN' as const };
    const bad = [
      { ...base, brand: 'HIKVISION' as const },
      { ...base, brand: 'HIKVISION' as const, ...hik, serialNo: 'ABC12345' },
      { ...base, brand: 'HIKVISION' as const, ...hik, kind: 'KIOSK' as const },
      { ...base, brand: 'HIKVISION' as const, ...hik, hikUser: null },
      { ...base, brand: 'HIKVISION' as const, ...hik, hikDigestHa1: null },
      { ...base, brand: 'ZKTECO' as const, ...hik },
      { ...base, brand: 'HIKVISION' as const, ...hik, hikKeyHash: 'A'.repeat(64) },
      { ...base, brand: 'HIKVISION' as const, ...hik, hikUser: 'Admin' },
      { ...base, brand: 'HIKVISION' as const, ...hik, hikDigestHa1: 'x'.repeat(32) },
    ];
    for (const data of bad) {
      await expect(
        withTenant(app, a, (tx) => tx.attendanceDevice.create({ data })),
      ).rejects.toThrow(/attendance_devices_hik/);
    }
    // The counts are an object, written by the receiver only (no UPDATE grant for the app).
    const t = await addTerminal(a);
    await expect(
      withTenant(app, a, (tx) =>
        tx.attendanceDevice.update({ where: { id: t.id }, data: { hikDropped: { x: 1 } } }),
      ),
    ).rejects.toThrow(/permission denied/i);
  });

  it('a right key and digest resolves the device, records the visit and the first address', async () => {
    const t = await addTerminal(a);
    expect(await resolve(digest(t))).toEqual({
      accepted: true,
      refusal: null,
      time_zone: 'Asia/Dhaka',
      direction: 'BOTH',
      clock_offset_sec: null,
      clock_samples: [],
      registered_on: '2026-10-20',
      hours_start: '05:00:00',
      hours_end: '20:00:00',
      max_per_minute: 60,
      previous_seen_at: null,
      ip_trusted: true,
    });
    const row = await deviceRow(a, t.id);
    expect(row.lastSeenAt).toEqual(T0);
    expect(row.lastIp).toBe(IP);
    expect((await addressesOf(a, t.id)).map((i) => [i.ip, i.trustedAt !== null])).toEqual([
      [IP, true],
    ]);
    // Later: the previous visit, and a new address is not trusted.
    const again = await resolve(digest(t), { now: after(MIN), ip: '103.9.9.9' });
    expect(again).toMatchObject({ accepted: true, previous_seen_at: T0, ip_trusted: false });
  });

  it('an unknown key and a wrong password are refused alike, and write nothing', async () => {
    const t = await addTerminal(a);
    const other = credentials();
    for (const d of [
      digest({ ...other }),
      digest({ ...t, key: `${t.key.slice(0, 21)}x` }),
      { ...digest(t), keyHash: 'not a hash' },
      { ...digest(t), keyHash: null as unknown as string },
    ]) {
      expect(await resolve(d)).toEqual(refused('UNKNOWN'));
    }
    for (const d of [
      digest(t, { password: 'wrong' }),
      digest(t, { user: 'jtother1' }),
      { ...digest(t), response: '0'.repeat(32) },
      { ...digest(t), nc: '1' },
      { ...digest(t), nonce: 'short' },
      { ...digest(t), cnonce: 'with space' },
      { ...digest(t), cnonce: 'quo"te' },
      { ...digest(t), ha2: 'x' },
      { ...digest(t), user: null as unknown as string },
    ]) {
      expect(await resolve(d)).toEqual(refused('DIGEST'));
    }
    expect((await deviceRow(a, t.id)).lastSeenAt).toBeNull();
    expect(await addressesOf(a, t.id)).toEqual([]);
    // Another terminal's right digest does not open this one.
    const u = await addTerminal(a);
    expect(await resolve({ ...digest(u), keyHash: sha256(t.key) })).toEqual(refused('DIGEST'));
  });

  it('refuses a switched-off device, an institute not active and attendance off, only with the right digest', async () => {
    const off = await addTerminal(a, { isActive: false });
    expect(await resolve(digest(off))).toEqual(refused('INACTIVE'));
    expect(await resolve(digest(off, { password: 'x' }))).toEqual(refused('DIGEST'));
    const suspended = await createTenant(app, { status: 'SUSPENDED', modules: ['ATTENDANCE'] });
    expect(await resolve(digest(await addTerminal(suspended.id)))).toEqual(
      refused('INSTITUTE_INACTIVE'),
    );
    const noModule = await createTenant(app, { status: 'TRIAL', modules: [] });
    expect(await resolve(digest(await addTerminal(noModule.id)))).toEqual(refused('MODULE_OFF'));
  });

  it('a new key: the old key stops at once, the new one works', async () => {
    const t = await addTerminal(a);
    const next = credentials();
    await withTenant(app, a, (tx) =>
      tx.attendanceDevice.update({
        where: { id: t.id },
        data: {
          hikKeyHash: sha256(next.key),
          hikUser: next.user,
          hikDigestHa1: md5(`${next.user}:${REALM}:${next.password}`),
        },
      }),
    );
    expect(await resolve(digest(t))).toEqual(refused('UNKNOWN'));
    expect(await resolve(digest({ ...next }))).toMatchObject({ accepted: true });
  });

  it('stores events into its own institute, with the dedupe key, NEW_IP and the address count', async () => {
    const b = (await createTenant(app, { status: 'TRIAL', modules: ['ATTENDANCE'] })).id;
    const t = await addTerminal(b);
    const d = digest(t);
    expect((await resolve(d)).accepted).toBe(true);
    const rows = [punch('2026001', '2026-10-20 07:55:10'), punch('2026002', '2026-10-20 07:55:20')];
    expect(await store(d, rows)).toEqual([
      { tenant_id: b, inserted: 2, duplicates: 0, held: 0, dropped: 0 },
    ]);
    // The same event posted again (a retry) is a duplicate.
    expect(await store(digest(t, { nc: 2 }), [rows[0]!])).toEqual([
      { tenant_id: b, inserted: 0, duplicates: 1, held: 0, dropped: 0 },
    ]);
    // From an address the device does not trust: NEW_IP with the address.
    await store(digest(t, { nc: 3 }), [punch('2026003', '2026-10-20 07:56:00')], {
      ip: '103.7.7.7',
      now: after(MIN),
    });
    const stored = await punchesOf(b, t.id);
    expect(stored.map((p) => [p.deviceUserId, p.flags, p.sourceIp, p.verifyType])).toEqual([
      ['2026001', [], null, 15],
      ['2026002', [], null, 15],
      ['2026003', ['NEW_IP'], '103.7.7.7', 15],
    ]);
    // Nothing landed in the other institute, which cannot see them.
    expect(
      await withTenant(app, a, (tx) => tx.devicePunch.count({ where: { deviceId: t.id } })),
    ).toBe(0);
    const addresses = await addressesOf(b, t.id);
    expect(addresses.map((i) => [i.ip, i.punchCount])).toEqual([
      [IP, 2],
      ['103.7.7.7', 1],
    ]);
    expect((await deviceRow(b, t.id)).lastPunchAt).toEqual(new Date('2026-10-20T01:56:00Z'));
  });

  it('a wrong digest stores nothing and counts nothing', async () => {
    const t = await addTerminal(a);
    const d = digest(t, { password: 'nope' });
    expect(
      await store(d, [punch('2026001', '2026-10-20 07:55:10')], { dropped: { '5/21': 1 } }),
    ).toEqual([]);
    expect(await punchesOf(a, t.id)).toEqual([]);
    expect((await deviceRow(a, t.id)).hikDropped).toEqual({});
  });

  it('counts dropped events per code; past 48 codes new ones go under OTHER', async () => {
    const t = await addTerminal(a);
    await store(digest(t), [], { dropped: { '5/21': 2, BAD_ID: 1 } });
    await store(digest(t, { nc: 2 }), [], { dropped: { '5/21': 3, 'event:videoloss': 1 } });
    expect((await deviceRow(a, t.id)).hikDropped).toEqual({
      '5/21': 5,
      BAD_ID: 1,
      'event:videoloss': 1,
    });
    // Fill up to 48 codes, then a new code is counted under OTHER; a known one still adds up.
    for (let batch = 0; batch < 3; batch += 1) {
      const codes = Object.fromEntries(
        Array.from({ length: 15 }, (_, i) => [`5/${100 + batch * 15 + i}`, 1]),
      );
      await store(digest(t, { nc: 3 + batch }), [], { dropped: codes });
    }
    await store(digest(t, { nc: 10 }), [], { dropped: { '5/999': 4, '5/21': 1 } });
    const counts = (await deviceRow(a, t.id)).hikDropped as Record<string, number>;
    expect(Object.keys(counts)).toHaveLength(49);
    expect(counts['OTHER']).toBe(4);
    expect(counts['5/21']).toBe(6);
    expect(counts['5/999']).toBeUndefined();
  });

  it('refuses bad rows and bad counts before touching anything', async () => {
    const t = await addTerminal(a);
    const many = Array.from({ length: 101 }, (_, i) =>
      punch(String(1000 + i), '2026-10-20 07:55:10'),
    );
    await expect(store(digest(t), many)).rejects.toThrow(/INGEST_TOO_MANY_ROWS/);
    for (const dropped of [
      { 'has space': 1 },
      { x: 0 },
      { x: -1 },
      { x: 1.5 },
      { x: '1' },
      { x: 100001 },
      Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`c${i}`, 1])),
    ]) {
      await expect(store(digest(t), [], { dropped })).rejects.toThrow(/INGEST_BAD_DROPPED/);
    }
    await expect(
      ingest.$queryRaw`SELECT * FROM ingest_hik_store_events('x', 'x', 'x', 'x', 'x', 'x', 'x',
        NULL, now(), '{}', '{}', '{}', NULL)`,
    ).rejects.toThrow(/INGEST_BAD_ROWS/);
    expect((await deviceRow(a, t.id)).lastSeenAt).toBeNull();
  });

  it('the per-minute cap holds Hikvision events as it holds ZKTeco punches', async () => {
    const t = await createTenant(app, { status: 'ACTIVE', modules: ['ATTENDANCE'] });
    await withTenant(app, t.id, (tx) =>
      tx.attendanceSettings.update({
        where: { tenantId: t.id },
        data: { deviceMaxPunchesPerMinute: 10 },
      }),
    );
    const term = await addTerminal(t.id);
    const rows = Array.from({ length: 12 }, (_, i) =>
      punch(String(3000 + i), `2026-10-20 07:58:${String(i).padStart(2, '0')}`),
    );
    expect(await store(digest(term), rows)).toEqual([
      { tenant_id: t.id, inserted: 12, duplicates: 0, held: 2, dropped: 0 },
    ]);
  });

  it('a device of another brand or with a serial number is never reached by a key', async () => {
    // The ZKTeco serial path cannot reach a Hikvision device either: it has no serial number.
    const t = await addTerminal(a);
    const [row] = await ingest.$queryRaw<{ refusal: string }[]>`
      SELECT refusal FROM ingest_resolve(${randomUUID().slice(0, 8).toUpperCase()}::text,
                                         NULL::inet, now(), NULL::text, NULL::int, NULL::text)`;
    expect(row!.refusal).toBe('UNKNOWN');
    expect((await deviceRow(a, t.id)).serialNo).toBeNull();
  });
});
