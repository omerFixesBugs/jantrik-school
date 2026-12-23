import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { findOrCreateUser, withContext, withTenant, type PrismaClient } from '../src/index.js';
import {
  appClient,
  asKiosk,
  createTenant,
  ingestClient,
  ownerClient,
  randomPhone,
} from './helpers.js';

// The card-punch kiosk's way in (phase 2 item 9a, Tier C): kiosk_store_punches and kiosk_seen,
// owned by jantrik_ingest, run by jantrik_app only, the institute and the person from the signed
// context; attendance_devices.kind, and import_store_punches refusing a kiosk.

type Tx = Parameters<Parameters<typeof withTenant>[2]>[0];

const SHA = 'b'.repeat(64);
const newSerial = () => `K${randomUUID().replace(/-/g, '').slice(0, 15).toUpperCase()}`;

/**
 * Yesterday in the institute's zone (Asia/Dhaka, +06:00): every "now" below is on that day, so the
 * hours, the 12-hour window and the minutes never depend on when the suite runs (a "now" in the
 * past is allowed; only one more than a minute ahead of the database's clock is refused).
 */
const DAY = new Date(Date.now() + 6 * 3600_000 - 86_400_000).toISOString().slice(0, 10);
const instant = (time: string, day = DAY) => new Date(`${day}T${time}+06:00`);
const wall = (time: string, day = DAY) => `${day} ${time}`;
const NOON = instant('12:00:00');

interface Tap {
  u?: string | null;
  t?: string | null;
  d?: string | null;
}
interface Result {
  u: string;
  t: Date;
  stored: boolean;
  flags: string[] | null;
}

const store = (tx: Tx, deviceId: string, rows: readonly (Tap | unknown)[], now: Date = NOON) =>
  tx.$queryRaw<Result[]>`
    SELECT * FROM kiosk_store_punches(${deviceId}::uuid, ${now}::timestamptz,
      ${JSON.stringify(rows)}::jsonb)`;
/** [u, wall-clock time, stored, flags] per row. */
const brief = (rows: Result[]) =>
  rows.map((r) => [r.u, r.t.toISOString().slice(0, 19).replace('T', ' '), r.stored, r.flags]);

const seen = (tx: Tx, deviceId: string, now: Date = NOON) =>
  tx.$executeRaw`SELECT kiosk_seen(${deviceId}::uuid, ${now}::timestamptz)`;

/** A refusal: its SQLSTATE and its message, as the driver reports a raised exception. */
const refused = (sqlState: string, marker: string) =>
  new RegExp(`Code: \`${sqlState}\`\\. Message: \`${marker}\``);
const NO_CONTEXT = refused('42501', 'KIOSK_NO_CONTEXT');
const NOT_FOUND = refused('P0002', 'KIOSK_DEVICE_NOT_FOUND');
const LOGIN_REFUSED = refused('42501', 'KIOSK_LOGIN_REFUSED');
const BAD_ROW = refused('22023', 'KIOSK_BAD_ROW');
const BAD_ROWS = refused('22023', 'KIOSK_BAD_ROWS');
const BAD_NOW = refused('22023', 'KIOSK_BAD_NOW');
const TOO_MANY = refused('22023', 'KIOSK_TOO_MANY_ROWS');

const importFile = (tx: Tx, deviceId: string, rows: object[], now: Date = NOON) =>
  tx.$queryRaw<{ import_id: string; stored: number; duplicates: number }[]>`
    SELECT * FROM import_store_punches(${deviceId}::uuid, 'attlog.dat', ${SHA},
      ${now}::timestamptz, ${JSON.stringify(rows)}::jsonb, ${rows.length}::int, 0::int)`;

async function institute(
  app: PrismaClient,
  settings: {
    deviceMaxPunchesPerMinute?: number;
    deviceHoursStart?: Date;
    deviceHoursEnd?: Date;
  } = {},
) {
  const tenantId = (await createTenant(app, { status: 'ACTIVE', modules: ['ATTENDANCE'] })).id;
  return withTenant(app, tenantId, async (tx) => {
    const userId = await findOrCreateUser(tx, randomPhone(), 'Kiosk');
    await tx.membership.create({ data: { tenantId, userId, role: 'STAFF' } });
    if (Object.keys(settings).length > 0) {
      await tx.attendanceSettings.update({ where: { tenantId }, data: settings });
    }
    const device = (data: {
      kind?: 'KIOSK' | 'TERMINAL';
      serialNo?: string | null;
      isActive?: boolean;
    }) =>
      tx.attendanceDevice
        .create({
          data: { tenantId, name: 'Gate', direction: 'BOTH', serialNo: null, ...data },
          select: { id: true },
        })
        .then((d) => d.id);
    return {
      tenantId,
      userId,
      kioskId: await device({ kind: 'KIOSK' }),
      inactiveKioskId: await device({ kind: 'KIOSK', isActive: false }),
      terminalId: await device({ serialNo: newSerial() }),
      fileDeviceId: await device({}),
    };
  });
}

describe('kiosk_store_punches and kiosk_seen', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let ingest: PrismaClient;
  let a: Awaited<ReturnType<typeof institute>>;
  let b: Awaited<ReturnType<typeof institute>>;
  const as = <T>(i: typeof a, fn: (tx: Tx) => Promise<T>) =>
    withContext(app, { tenantId: i.tenantId, userId: i.userId }, fn);
  /** A new active kiosk of the institute (its own punches, minutes and last seen). */
  const newKiosk = (i: typeof a) =>
    withTenant(app, i.tenantId, (tx) =>
      tx.attendanceDevice.create({
        data: { tenantId: i.tenantId, kind: 'KIOSK', name: 'Office kiosk', direction: 'BOTH' },
        select: { id: true },
      }),
    ).then((d) => d.id);
  const punchesOf = (i: typeof a, deviceId: string) =>
    withTenant(app, i.tenantId, (tx) =>
      tx.devicePunch.findMany({
        where: { deviceId },
        orderBy: [{ deviceTime: 'asc' }, { deviceUserId: 'asc' }],
      }),
    );
  const deviceOf = (i: typeof a, id: string) =>
    withTenant(app, i.tenantId, (tx) => tx.attendanceDevice.findUniqueOrThrow({ where: { id } }));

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

  it('stores taps as live card punches: state from the direction, verify 4, received now', async () => {
    const kiosk = await newKiosk(a);
    const res = await as(a, (tx) =>
      store(tx, kiosk, [
        { u: '101', t: wall('07:50:12'), d: 'IN' },
        { u: '9001', t: wall('11:58:00'), d: 'OUT' },
      ]),
    );
    expect(brief(res)).toEqual([
      ['101', wall('07:50:12'), true, []],
      ['9001', wall('11:58:00'), true, []],
    ]);
    const punches = await punchesOf(a, kiosk);
    expect(
      punches.map((p) => [p.deviceUserId, p.direction, p.state, p.verifyType, p.flags]),
    ).toEqual([
      ['101', 'IN', 0, 4, []],
      ['9001', 'OUT', 1, 4, []],
    ]);
    const first = punches[0]!;
    // In the institute's zone, received at "now", live (no import), not processed yet.
    expect(first.punchedAt.toISOString()).toBe(instant('07:50:12').toISOString());
    expect(first.localDate.toISOString().slice(0, 10)).toBe(DAY);
    expect(first.receivedAt.getTime()).toBe(NOON.getTime());
    expect(first).toMatchObject({
      tenantId: a.tenantId,
      importId: null,
      sourceIp: null,
      processedAt: null,
      outcome: null,
    });
  });

  it('dedupes by the second: a copy in the same call and a later call store nothing more', async () => {
    const kiosk = await newKiosk(a);
    const tap = { u: '102', t: wall('08:00:05'), d: 'IN' };
    const first = await as(a, (tx) => store(tx, kiosk, [tap, { ...tap, d: 'OUT' }]));
    expect(brief(first)).toEqual([
      ['102', wall('08:00:05'), true, []],
      ['102', wall('08:00:05'), false, []],
    ]);
    const again = await as(a, (tx) =>
      store(tx, kiosk, [tap, { u: '102', t: wall('08:00:06'), d: 'IN' }]),
    );
    expect(brief(again)).toEqual([
      ['102', wall('08:00:05'), false, []],
      ['102', wall('08:00:06'), true, []],
    ]);
    expect(
      (await punchesOf(a, kiosk)).map((p) => [p.deviceTime.toISOString(), p.direction]),
    ).toEqual([
      [`${DAY}T08:00:05.000Z`, 'IN'],
      [`${DAY}T08:00:06.000Z`, 'IN'],
    ]);
  });

  it('flags OUTSIDE_HOURS by the settings’ device hours, as the receiver does', async () => {
    const c = await institute(app, {
      deviceHoursStart: new Date('1970-01-01T06:30:00Z'),
      deviceHoursEnd: new Date('1970-01-01T18:00:00Z'),
    });
    const evening = instant('18:10:00');
    const res = await as(c, (tx) =>
      store(
        tx,
        c.kioskId,
        ['06:29:59', '06:30:00', '18:00:00', '18:00:01'].map((time, i) => ({
          u: String(201 + i),
          t: wall(time),
          d: 'IN',
        })),
        evening,
      ),
    );
    expect(res.map((r) => r.flags)).toEqual([['OUTSIDE_HOURS'], [], [], ['OUTSIDE_HOURS']]);
    expect((await punchesOf(c, c.kioskId)).map((p) => p.flags)).toEqual([
      ['OUTSIDE_HOURS'],
      [],
      [],
      ['OUTSIDE_HOURS'],
    ]);
  });

  it('without a settings row: the receiver’s default hours, 05:00 to 20:00', async () => {
    const c = await institute(app);
    // Only the schema owner may remove the row (the app has no DELETE on the settings).
    await withTenant(owner, c.tenantId, (tx) =>
      tx.attendanceSettings.delete({ where: { tenantId: c.tenantId } }),
    );
    const taps = (times: string[]) =>
      times.map((time, i) => ({ u: String(251 + i), t: wall(time), d: 'IN' }));
    const morning = await as(c, (tx) => store(tx, c.kioskId, taps(['04:59:59', '05:00:00'])));
    const evening = await as(c, (tx) =>
      store(tx, c.kioskId, taps(['20:00:00', '20:00:01']), instant('20:10:00')),
    );
    expect([...morning, ...evening].map((r) => r.flags)).toEqual([
      ['OUTSIDE_HOURS'],
      [],
      [],
      ['OUTSIDE_HOURS'],
    ]);
  });

  it('caps punches per kiosk and minute: from N held as BURST, from 5 x N dropped (and recorded)', async () => {
    const c = await institute(app, { deviceMaxPunchesPerMinute: 10 });
    // 50 taps in one minute (the most one call takes): 10 plain, then 40 BURST.
    const minute = Array.from({ length: 50 }, (_, i) => ({
      u: String(300 + i),
      t: wall(`11:30:${String(i).padStart(2, '0')}`),
      d: 'IN',
    }));
    const first = await as(c, (tx) => store(tx, c.kioskId, minute));
    expect(first.every((r) => r.stored)).toBe(true);
    expect(first.slice(0, 10).every((r) => r.flags!.length === 0)).toBe(true);
    expect(first.slice(10).every((r) => r.flags!.join() === 'BURST')).toBe(true);
    // The minute is full across calls: the 51st is dropped (flags NULL); a stored one is a
    // duplicate with its flags, not dropped; the next minute starts again.
    const next = await as(c, (tx) =>
      store(tx, c.kioskId, [
        { u: '350', t: wall('11:30:50'), d: 'IN' },
        minute[12]!,
        { u: '351', t: wall('11:31:00'), d: 'IN' },
      ]),
    );
    expect(brief(next)).toEqual([
      ['350', wall('11:30:50'), false, null],
      ['312', wall('11:30:12'), false, ['BURST']],
      ['351', wall('11:31:00'), true, []],
    ]);
    const stored = await punchesOf(c, c.kioskId);
    expect(stored).toHaveLength(51);
    expect(stored.filter((p) => p.flags.includes('BURST'))).toHaveLength(40);
    expect(await deviceOf(c, c.kioskId)).toMatchObject({
      lastFloodAt: NOON,
      lastFloodDropped: 1,
    });
  });

  it('records last_seen_at (each call) and last_punch_at (the latest stored, never earlier)', async () => {
    const kiosk = await newKiosk(a);
    await as(a, (tx) =>
      store(tx, kiosk, [
        { u: '401', t: wall('09:00:00'), d: 'IN' },
        { u: '402', t: wall('09:05:00'), d: 'IN' },
      ]),
    );
    expect(await deviceOf(a, kiosk)).toMatchObject({
      lastSeenAt: NOON,
      lastPunchAt: instant('09:05:00'),
      lastFloodAt: null,
    });
    // An older tap sent late: seen again, the latest punch stays.
    const later = instant('12:30:00');
    await as(a, (tx) => store(tx, kiosk, [{ u: '403', t: wall('08:00:00'), d: 'IN' }], later));
    expect(await deviceOf(a, kiosk)).toMatchObject({
      lastSeenAt: later,
      lastPunchAt: instant('09:05:00'),
    });
    // No taps: only seen.
    expect(await as(a, (tx) => store(tx, kiosk, [], instant('12:40:00')))).toEqual([]);
    expect(await deviceOf(a, kiosk)).toMatchObject({
      lastSeenAt: instant('12:40:00'),
      lastPunchAt: instant('09:05:00'),
    });
  });

  it('takes taps from 12 hours before "now" to a minute after it, and refuses the call otherwise', async () => {
    const kiosk = await newKiosk(a);
    const day0 = new Date(NOON.getTime() - 86_400_000).toISOString().slice(0, 10);
    for (const t of [wall('23:59:59', day0), wall('12:01:01')]) {
      await expect(
        as(a, (tx) =>
          store(tx, kiosk, [
            { u: '501', t: wall('10:00:00'), d: 'IN' },
            { u: '502', t, d: 'IN' },
          ]),
        ),
      ).rejects.toThrow(BAD_ROW);
    }
    expect(await punchesOf(a, kiosk)).toEqual([]);
    const ends = await as(a, (tx) =>
      store(tx, kiosk, [
        { u: '503', t: wall('00:00:00'), d: 'IN' },
        { u: '504', t: wall('12:01:00'), d: 'IN' },
      ]),
    );
    expect(ends.map((r) => r.stored)).toEqual([true, true]);
  });

  it('refuses the whole call for a row without an ID in the device ID format, a time or a direction', async () => {
    const kiosk = await newKiosk(a);
    const ok = { u: '601', t: wall('10:00:00'), d: 'IN' };
    for (const bad of [
      { ...ok, u: '0601' },
      { ...ok, u: '12' },
      { ...ok, u: '1234567890' },
      { ...ok, u: 'A12' },
      { ...ok, u: null },
      { ...ok, t: null },
      { ...ok, d: 'BOTH' },
      { ...ok, d: null },
      { u: ok.u, t: ok.t },
      // The time is exactly "YYYY-MM-DD hh:mm:ss", the institute's wall clock: anything a cast
      // would read differently is refused (a UTC "Z" would be stored 6 hours early).
      { ...ok, t: `${DAY}T04:00:00Z` },
      { ...ok, t: `${DAY}T10:00:00` },
      { ...ok, t: `${DAY} 10:00:00+06` },
      { ...ok, t: `${DAY} 10:00:00+00:00` },
      { ...ok, t: DAY },
      { ...ok, t: `${DAY} 10:00` },
      { ...ok, t: `${DAY} 09:59:59.6` },
      { ...ok, t: `${DAY} 24:00:00` },
      { ...ok, t: `${DAY} 10:00:60` },
      { ...ok, t: `${DAY.slice(0, 4)}-13-01 10:00:00` },
      { ...ok, t: `${DAY.slice(0, 7)}-32 10:00:00` },
      { ...ok, t: ` ${ok.t}` },
      { ...ok, t: 1_700_000_000 },
      // Every element an object, with a string ID and direction.
      1,
      null,
      'x',
      [ok],
      { ...ok, u: 601 },
      { ...ok, d: true },
      { ...ok, d: ['IN'] },
    ]) {
      await expect(
        as(a, (tx) => store(tx, kiosk, [{ ...ok, u: '602' }, bad])),
        JSON.stringify(bad),
      ).rejects.toThrow(BAD_ROW);
    }
    expect(await punchesOf(a, kiosk)).toEqual([]);
  });

  it('stores an ID in the format that nobody holds: device_people is the API’s check (processing: UNMAPPED)', async () => {
    const kiosk = await newKiosk(a);
    const [row] = await as(a, (tx) =>
      store(tx, kiosk, [{ u: '999999', t: wall('10:00:00'), d: 'IN' }]),
    );
    expect(row!.stored).toBe(true);
  });

  it('refuses more than 50 rows and rows that are not an array', async () => {
    const kiosk = await newKiosk(a);
    const rows = Array.from({ length: 51 }, (_, i) => ({
      u: String(700 + i),
      t: wall(`10:${String(i).padStart(2, '0')}:00`),
      d: 'IN',
    }));
    await expect(as(a, (tx) => store(tx, kiosk, rows))).rejects.toThrow(TOO_MANY);
    await expect(
      as(
        a,
        (tx) =>
          tx.$queryRaw`SELECT * FROM kiosk_store_punches(${kiosk}::uuid, ${NOON}::timestamptz,
            '{"u": "701"}'::jsonb)`,
      ),
    ).rejects.toThrow(BAD_ROWS);
    expect(await punchesOf(a, kiosk)).toEqual([]);
  });

  it('refuses a "now" more than a minute ahead of the database clock, missing or not finite', async () => {
    const ahead = new Date(Date.now() + 5 * 60_000);
    const t = new Date(ahead.getTime() + 6 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
    await expect(
      as(a, (tx) => store(tx, a.kioskId, [{ u: '801', t, d: 'IN' }], ahead)),
    ).rejects.toThrow(BAD_NOW);
    await expect(as(a, (tx) => seen(tx, a.kioskId, ahead))).rejects.toThrow(BAD_NOW);
    const kiosk = await newKiosk(a);
    for (const now of ['-infinity', 'infinity', null]) {
      await expect(
        as(
          a,
          (tx) =>
            tx.$queryRaw`SELECT * FROM kiosk_store_punches(${kiosk}::uuid,
              ${now}::timestamptz, '[]'::jsonb)`,
        ),
        String(now),
      ).rejects.toThrow(BAD_NOW);
      await expect(
        as(a, (tx) => tx.$executeRaw`SELECT kiosk_seen(${kiosk}::uuid, ${now}::timestamptz)`),
        String(now),
      ).rejects.toThrow(BAD_NOW);
    }
    expect(await deviceOf(a, kiosk)).toMatchObject({ lastSeenAt: null, lastPunchAt: null });
  });

  it('takes only an active kiosk of the context’s institute: anything else is not found', async () => {
    const tap = [{ u: '802', t: wall('10:00:00'), d: 'IN' }];
    for (const id of [b.kioskId, a.inactiveKioskId, a.terminalId, a.fileDeviceId, randomUUID()]) {
      await expect(
        as(a, (tx) => store(tx, id, tap)),
        id,
      ).rejects.toThrow(NOT_FOUND);
      await expect(
        as(a, (tx) => seen(tx, id)),
        id,
      ).rejects.toThrow(NOT_FOUND);
    }
    // Nothing was stored or seen for b, nor for a's other devices.
    expect(await withTenant(app, b.tenantId, (tx) => tx.devicePunch.count())).toBe(0);
    expect((await deviceOf(b, b.kioskId)).lastSeenAt).toBeNull();
    for (const id of [a.inactiveKioskId, a.terminalId, a.fileDeviceId]) {
      expect(await punchesOf(a, id)).toEqual([]);
      expect((await deviceOf(a, id)).lastSeenAt).toBeNull();
    }
  });

  it('needs the institute and the person from the signed context (42501)', async () => {
    const tap = [{ u: '803', t: wall('10:00:00'), d: 'IN' }];
    const contexts = [
      (fn: (tx: Tx) => Promise<unknown>) => withTenant(app, a.tenantId, fn),
      (fn: (tx: Tx) => Promise<unknown>) => withContext(app, { userId: a.userId }, fn),
      (fn: (tx: Tx) => Promise<unknown>) => withContext(app, {}, fn),
    ];
    for (const run of contexts) {
      await expect(run((tx) => store(tx, a.kioskId, tap))).rejects.toThrow(NO_CONTEXT);
      await expect(run((tx) => seen(tx, a.kioskId))).rejects.toThrow(NO_CONTEXT);
    }
    expect(await punchesOf(a, a.kioskId)).toEqual([]);
    // A forged context is refused by the context check itself.
    await expect(
      app.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.context', ${`v1:${a.tenantId}:${a.userId}:1:1:00`}, true)`;
        return store(tx as unknown as Tx, a.kioskId, tap);
      }),
    ).rejects.toThrow(/invalid request context/);
  });

  describe('a kiosk login (9c): the institute and the login from the signed context, no person', () => {
    /**
     * An active login of the kiosk, paired by a new ADMIN of the institute in their own request
     * (the API stores a token's SHA-256; any hex serves here).
     */
    const newLogin = async (i: typeof a, deviceId: string) => {
      const admin = await withTenant(app, i.tenantId, async (tx) => {
        const userId = await findOrCreateUser(tx, randomPhone(), 'Office');
        await tx.membership.create({ data: { tenantId: i.tenantId, userId, role: 'ADMIN' } });
        return userId;
      });
      const login = await withContext(app, { tenantId: i.tenantId, userId: admin }, (tx) =>
        tx.kioskCredential.create({
          data: {
            tenantId: i.tenantId,
            deviceId,
            tokenHash: randomBytes(32).toString('hex'),
            name: 'Gate tablet',
            createdById: admin,
          },
          select: { id: true },
        }),
      );
      return login.id;
    };
    /** Revoked by a job, naming no one (the person who revokes is not what is tested here). */
    const revoke = (i: typeof a, id: string) =>
      withTenant(app, i.tenantId, (tx) =>
        tx.kioskCredential.update({ where: { id }, data: { revokedAt: new Date() } }),
      );
    /** The kiosk login's own context: its institute and the login, signed; no person. */
    const asLogin = <T>(i: typeof a, login: string, fn: (tx: Tx) => Promise<T>) =>
      asKiosk(app, i.tenantId, fn, login);

    it('stores and sees for an active login of that kiosk, the same as a person does', async () => {
      const kiosk = await newKiosk(a);
      const login = await newLogin(a, kiosk);
      const res = await asLogin(a, login, (tx) =>
        store(tx, kiosk, [{ u: '901', t: wall('09:00:00'), d: 'IN' }]),
      );
      expect(brief(res)).toEqual([['901', wall('09:00:00'), true, []]]);
      const at = instant('09:00:30');
      expect(await asLogin(a, login, (tx) => seen(tx, kiosk, at))).toBe(1);
      expect(await deviceOf(a, kiosk)).toMatchObject({
        lastSeenAt: at,
        lastPunchAt: instant('09:00:00'),
      });
      const punches = await punchesOf(a, kiosk);
      expect(punches.map((p) => [p.deviceUserId, p.direction, p.verifyType])).toEqual([
        ['901', 'IN', 4],
      ]);
    });

    it('a person’s call stands unchanged', async () => {
      const kiosk = await newKiosk(a);
      await as(a, (tx) => store(tx, kiosk, [{ u: '902', t: wall('09:01:00'), d: 'IN' }]));
      await as(a, (tx) => seen(tx, kiosk));
      expect((await punchesOf(a, kiosk)).map((p) => p.deviceUserId)).toEqual(['902']);
    });

    it('a job’s context (the institute alone) or none: 42501; nobody names a login as an argument (review of #185)', async () => {
      const kiosk = await newKiosk(a);
      const login = await newLogin(a, kiosk);
      const tap = [{ u: '904', t: wall('09:03:00'), d: 'IN' }];
      for (const run of [
        (fn: (tx: Tx) => Promise<unknown>) => withContext(app, { tenantId: a.tenantId }, fn),
        (fn: (tx: Tx) => Promise<unknown>) => withContext(app, { userId: a.userId }, fn),
        (fn: (tx: Tx) => Promise<unknown>) => withContext(app, {}, fn),
      ]) {
        await expect(run((tx) => store(tx, kiosk, tap))).rejects.toThrow(NO_CONTEXT);
        await expect(run((tx) => seen(tx, kiosk))).rejects.toThrow(NO_CONTEXT);
      }
      // The login comes from the signed context only: 9c's draft took it as a fourth argument,
      // which a person's request (or a job's) could fill with any login's id. No such function now.
      const forged = (tx: Tx) =>
        tx.$queryRaw`SELECT * FROM kiosk_store_punches(${kiosk}::uuid, ${NOON}::timestamptz,
          ${JSON.stringify(tap)}::jsonb, ${login}::uuid)`;
      const forgedSeen = (tx: Tx) =>
        tx.$executeRaw`SELECT kiosk_seen(${kiosk}::uuid, ${NOON}::timestamptz, ${login}::uuid)`;
      for (const run of [
        (fn: (tx: Tx) => Promise<unknown>) => as(a, fn),
        (fn: (tx: Tx) => Promise<unknown>) => withContext(app, { tenantId: a.tenantId }, fn),
      ]) {
        await expect(run(forged)).rejects.toThrow(/does not exist/);
        await expect(run(forgedSeen)).rejects.toThrow(/does not exist/);
      }
      expect(await punchesOf(a, kiosk)).toEqual([]);
      expect((await deviceOf(a, kiosk)).lastSeenAt).toBeNull();
    });

    it('refuses a revoked login, another kiosk’s, another institute’s or an unknown one (42501)', async () => {
      const kiosk = await newKiosk(a);
      const otherKiosk = await newKiosk(a);
      const revokedLogin = await newLogin(a, kiosk);
      await revoke(a, revokedLogin);
      const otherKiosksLogin = await newLogin(a, otherKiosk);
      const bLogin = await newLogin(b, b.kioskId);
      const tap = [{ u: '905', t: wall('09:04:00'), d: 'IN' }];
      for (const login of [revokedLogin, otherKiosksLogin, bLogin, randomUUID()]) {
        await expect(
          asLogin(a, login, (tx) => store(tx, kiosk, tap)),
          login,
        ).rejects.toThrow(LOGIN_REFUSED);
        await expect(
          asLogin(a, login, (tx) => seen(tx, kiosk)),
          login,
        ).rejects.toThrow(LOGIN_REFUSED);
      }
      // B's login in B's context cannot reach A's kiosk either: it is not found there.
      await expect(asLogin(b, bLogin, (tx) => store(tx, kiosk, tap))).rejects.toThrow(NOT_FOUND);
      expect(await punchesOf(a, kiosk)).toEqual([]);
      expect((await deviceOf(a, kiosk)).lastSeenAt).toBeNull();
      expect((await deviceOf(b, b.kioskId)).lastSeenAt).toBeNull();
    });

    it('a login stops at once when its kiosk is turned off (not found), as for a person', async () => {
      const kiosk = await newKiosk(a);
      const login = await newLogin(a, kiosk);
      await withTenant(app, a.tenantId, (tx) =>
        tx.attendanceDevice.update({ where: { id: kiosk }, data: { isActive: false } }),
      );
      const tap = [{ u: '906', t: wall('09:05:00'), d: 'IN' }];
      await expect(asLogin(a, login, (tx) => store(tx, kiosk, tap))).rejects.toThrow(NOT_FOUND);
      await expect(asLogin(a, login, (tx) => seen(tx, kiosk))).rejects.toThrow(NOT_FOUND);
    });
  });

  it('kiosk_seen sets only last_seen_at of the kiosk', async () => {
    const kiosk = await newKiosk(a);
    const at = instant('07:00:00');
    expect(await as(a, (tx) => seen(tx, kiosk, at))).toBe(1);
    expect(await deviceOf(a, kiosk)).toMatchObject({
      lastSeenAt: at,
      lastPunchAt: null,
      lastFloodAt: null,
    });
    expect(await punchesOf(a, kiosk)).toEqual([]);
  });

  describe('the kiosk row lock', () => {
    /**
     * Runs `fn` in an institute transaction and keeps the transaction open, its locks held, until
     * `release()`. Wait for `started` before acting on the lock.
     */
    const holdOpen = (fn: (tx: Tx) => Promise<unknown>) => {
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      let ready!: () => void;
      const done = as(a, async (tx) => {
        await fn(tx);
        ready();
        await released;
      });
      const started = Promise.race([new Promise<void>((resolve) => (ready = resolve)), done]);
      return { started, release, done };
    };
    /** In a transaction that gives up a lock wait after 200 ms (55P03). */
    const impatient = <T>(fn: (tx: Tx) => Promise<T>) =>
      as(a, async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '200ms'");
        return fn(tx);
      });
    const LOCK_TIMEOUT = /Code: `55P03`/;

    it('a heartbeat holding the kiosk makes a store wait for it', async () => {
      const kiosk = await newKiosk(a);
      const tap = [{ u: '821', t: wall('10:20:00'), d: 'IN' }];
      const held = holdOpen((tx) => seen(tx, kiosk));
      await held.started;
      try {
        await expect(impatient((tx) => store(tx, kiosk, tap))).rejects.toThrow(LOCK_TIMEOUT);
      } finally {
        held.release();
        await held.done;
      }
      expect(await punchesOf(a, kiosk)).toEqual([]);
      expect((await as(a, (tx) => store(tx, kiosk, tap)))[0]!.stored).toBe(true);
    });

    it('a store holds the kiosk until it commits: a heartbeat waits for it', async () => {
      const kiosk = await newKiosk(a);
      const held = holdOpen((tx) => store(tx, kiosk, [{ u: '822', t: wall('10:21:00'), d: 'IN' }]));
      await held.started;
      try {
        await expect(impatient((tx) => seen(tx, kiosk, instant('12:05:00')))).rejects.toThrow(
          LOCK_TIMEOUT,
        );
      } finally {
        held.release();
        await held.done;
      }
      expect((await deviceOf(a, kiosk)).lastSeenAt).toEqual(NOON);
    });

    it('a store waiting for the kiosk counts what the holder stored (it reads after the lock)', async () => {
      const kiosk = await newKiosk(a);
      const tap = [{ u: '823', t: wall('10:22:00'), d: 'IN' }];
      const held = holdOpen((tx) => store(tx, kiosk, tap));
      await held.started;
      const waiting = as(a, (tx) => store(tx, kiosk, tap));
      try {
        // Until the second call waits on a lock (the app sees its own sessions).
        await vi.waitFor(
          async () => {
            const [row] = await app.$queryRaw<{ n: bigint }[]>`
              SELECT count(*) AS n FROM pg_stat_activity
              WHERE usename = current_user AND wait_event_type = 'Lock'
                AND query LIKE '%FROM kiosk_store_punches(%'`;
            if (row!.n === 0n) throw new Error('not waiting yet');
          },
          { timeout: 5_000, interval: 20 },
        );
      } finally {
        held.release();
        await held.done;
      }
      // Without the lock first, it would have read before the holder's commit and could not say
      // the tap was stored already (flags NULL), and its minute counts would miss the holder's.
      expect(brief(await waiting)).toEqual([['823', wall('10:22:00'), false, []]]);
      expect(await punchesOf(a, kiosk)).toHaveLength(1);
    });
  });

  it('two calls of one kiosk at once: one stores, the other finds them stored, no error', async () => {
    const kiosk = await newKiosk(a);
    for (let round = 0; round < 5; round++) {
      const rows = ['811', '812', '813'].map((u) => ({
        u,
        t: wall(`10:${String(10 + round).padStart(2, '0')}:00`),
        d: 'IN',
      }));
      const results = await Promise.all([
        as(a, (tx) => store(tx, kiosk, rows)),
        as(a, (tx) => store(tx, kiosk, rows)),
      ]);
      expect(results.map((r) => r.filter((x) => x.stored).length).sort()).toEqual([0, 3]);
      expect(results.flat().every((x) => x.flags?.length === 0)).toBe(true);
    }
    expect(await punchesOf(a, kiosk)).toHaveLength(15);
  });

  describe('attendance_devices.kind', () => {
    it('a kiosk has no serial number (CHECK), at insert or later', async () => {
      await expect(
        withTenant(app, a.tenantId, (tx) =>
          tx.attendanceDevice.create({
            data: {
              tenantId: a.tenantId,
              kind: 'KIOSK',
              serialNo: newSerial(),
              name: 'Kiosk',
              direction: 'IN',
            },
          }),
        ),
      ).rejects.toThrow(/attendance_devices_kiosk_no_serial/);
      await expect(
        withTenant(app, a.tenantId, (tx) =>
          tx.attendanceDevice.update({ where: { id: a.kioskId }, data: { serialNo: newSerial() } }),
        ),
      ).rejects.toThrow(/attendance_devices_kiosk_no_serial/);
    });

    it('jantrik_app sets it at insert only: it cannot UPDATE it', async () => {
      for (const id of [a.kioskId, a.terminalId]) {
        await expect(
          withTenant(
            app,
            a.tenantId,
            (tx) =>
              tx.$executeRaw`UPDATE attendance_devices SET kind = 'TERMINAL' WHERE id = ${id}::uuid`,
          ),
        ).rejects.toThrow(/permission denied/);
      }
      await expect(
        withTenant(app, a.tenantId, (tx) =>
          tx.attendanceDevice.update({ where: { id: a.kioskId }, data: { kind: 'TERMINAL' } }),
        ),
      ).rejects.toThrow(/permission denied/);
      expect((await deviceOf(a, a.kioskId)).kind).toBe('KIOSK');
      // A device is a terminal unless it says otherwise.
      expect((await deviceOf(a, a.terminalId)).kind).toBe('TERMINAL');
    });

    it('jantrik_app still cannot write punches itself', async () => {
      await expect(
        as(
          a,
          (tx) =>
            tx.$executeRaw`INSERT INTO device_punches (id, tenant_id, device_id, device_user_id,
            device_time, punched_at, local_date, received_at, direction)
            VALUES (gen_random_uuid(), ${a.tenantId}::uuid, ${a.kioskId}::uuid, '901', now(), now(),
                    current_date, now(), 'IN')`,
        ),
      ).rejects.toThrow(/permission denied/);
    });
  });

  describe('import_store_punches', () => {
    it('refuses a kiosk, and still stores a file for a terminal', async () => {
      const kiosk = await newKiosk(a);
      const row = { u: '951', t: wall('09:00:00'), s: 0, v: 1, d: 'IN' };
      await expect(as(a, (tx) => importFile(tx, kiosk, [row]))).rejects.toThrow(
        refused('P0002', 'IMPORT_DEVICE_NOT_FOUND'),
      );
      expect(await punchesOf(a, kiosk)).toEqual([]);
      const [done] = await as(a, (tx) => importFile(tx, a.fileDeviceId, [row]));
      expect(done).toMatchObject({ stored: 1, duplicates: 0 });
      const [punch] = await punchesOf(a, a.fileDeviceId);
      expect(punch).toMatchObject({ deviceUserId: '951', importId: done!.import_id });
    });

    it('keeps its signature, owner, grants and pinned search_path', async () => {
      const [fn] = await owner.$queryRaw<Record<string, unknown>[]>`
        SELECT pg_get_function_identity_arguments(p.oid) AS args,
               pg_get_function_result(p.oid) AS result,
               r.rolname AS owner, p.prosecdef AS definer, p.proconfig AS config,
               has_function_privilege('jantrik_app', p.oid, 'EXECUTE') AS app,
               has_function_privilege('jantrik_ingest_app', p.oid, 'EXECUTE') AS ingest_app,
               has_function_privilege('jantrik_platform_app', p.oid, 'EXECUTE') AS platform,
               COALESCE(EXISTS (SELECT 1 FROM aclexplode(p.proacl) x
                                WHERE x.grantee = 0 AND x.privilege_type = 'EXECUTE'), true)
                 AS public_exec,
               (SELECT count(*) FROM pg_proc q WHERE q.proname = p.proname)::int AS copies
        FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
        WHERE p.proname = 'import_store_punches'`;
      expect(fn).toEqual({
        args:
          'p_device_id uuid, p_file_name text, p_file_sha256 text, p_now timestamp with time zone, ' +
          'p_rows jsonb, p_rows_total integer, p_skipped integer',
        result: 'TABLE(import_id uuid, stored integer, duplicates integer)',
        owner: 'jantrik_ingest',
        definer: true,
        config: ['search_path=pg_catalog, public, pg_temp'],
        app: true,
        ingest_app: false,
        platform: false,
        public_exec: false,
        copies: 1,
      });
    });
  });

  it('only jantrik_app may run the kiosk functions; jantrik_ingest owns them, pinned', async () => {
    const rows = await owner.$queryRaw<Record<string, unknown>[]>`
      SELECT p.proname AS fn, pg_get_function_identity_arguments(p.oid) AS args,
             r.rolname AS owner, p.prosecdef AS definer, p.proconfig AS config,
             has_function_privilege('jantrik_app', p.oid, 'EXECUTE') AS app,
             has_function_privilege('jantrik_ingest_app', p.oid, 'EXECUTE') AS ingest_app,
             has_function_privilege('jantrik_platform_app', p.oid, 'EXECUTE') AS platform,
             COALESCE(EXISTS (SELECT 1 FROM aclexplode(p.proacl) x
                              WHERE x.grantee = 0 AND x.privilege_type = 'EXECUTE'), true)
               AS public_exec
      FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
      WHERE p.proname LIKE 'kiosk\_%' AND p.prorettype <> 'trigger'::regtype
      ORDER BY 1`;
    const pinned = {
      owner: 'jantrik_ingest',
      definer: true,
      config: ['search_path=pg_catalog, public, pg_temp'],
      app: true,
      ingest_app: false,
      platform: false,
      public_exec: false,
    };
    expect(rows).toEqual([
      // The idle rule of 23 Dec (kiosk-login-idle.test.ts): a plain function of three dates, no
      // definer, run by the app and by the kiosk functions' owner.
      {
        fn: 'kiosk_credential_active',
        args: 'p_revoked_at timestamp with time zone, p_last_used_at timestamp with time zone, p_created_at timestamp with time zone',
        owner: 'jantrik_owner',
        definer: false,
        config: null,
        app: true,
        ingest_app: false,
        platform: false,
        public_exec: false,
      },
      // 9a's arguments: a kiosk login (9c) comes from the signed context, never an argument
      // (review of #185; 9c's draft overloads dropped: one function each).
      { fn: 'kiosk_seen', args: 'p_device_id uuid, p_now timestamp with time zone', ...pinned },
      {
        fn: 'kiosk_store_punches',
        args: 'p_device_id uuid, p_now timestamp with time zone, p_rows jsonb',
        ...pinned,
      },
    ]);
    // The receiver's login cannot run them.
    await expect(
      ingest.$queryRaw`SELECT * FROM kiosk_store_punches(${a.kioskId}::uuid, now(), '[]'::jsonb)`,
    ).rejects.toThrow(/permission denied/);
    await expect(ingest.$queryRaw`SELECT kiosk_seen(${a.kioskId}::uuid, now())`).rejects.toThrow(
      /permission denied/,
    );
  });
});
