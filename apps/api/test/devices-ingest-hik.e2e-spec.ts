import { randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { connect, type Socket } from 'node:net';
import { Logger } from '@nestjs/common';
import type { Response } from 'supertest';
import { withTenant, type PrismaClient, type TenantTx } from '@jantrik/db';
import {
  HikTerminalSimulator,
  fakeJpeg,
  hikDateTime,
  type HikSimulatorOptions,
} from '@jantrik/device-sim';
import { PROCESS_PUNCHES_JOB, processPunchesJobId } from '../src/devices/devices.constants.js';
import { newHikCredentials } from '../src/devices/hik-credentials.js';
import { HIK_NONCE_TTL_SEC, hikKey } from '../src/ingest/hik.service.js';
import { FakeClock } from './support/clock.js';
import { createTenant, randomIp } from './support/harness.js';
import { createIngestHarness, ingestHttp, type IngestHarness } from './support/ingest.js';
import { captureOutput, findInDatabase, findInRedis } from './support/leaks.js';
import { ownerClient } from './support/platform.js';

// Hikvision terminals posting to the device receiver (`/hik/<key>`, phase 2 item 10a): digest
// authentication on top of the key, event bodies (JSON, XML, multipart with pictures), dropped
// events counted per code, and the limits. Terminals are driven with @jantrik/device-sim's
// HikTerminalSimulator; time comes from a FakeClock.

/** A Dhaka wall-clock time on 2026-10-20 as an instant. */
const at = (time: string) => new Date(`2026-10-20T${time}+06:00`);
const randomKey = () => randomBytes(16).toString('base64url');

/** `h` is the harness; `now` the receiver's clock (a FakeClock, or the real one). */
function setup(h: () => IngestHarness, now: () => Date) {
  const institute = (opts: { modules?: 'ATTENDANCE'[]; status?: 'SUSPENDED' } = {}) =>
    createTenant(h(), { modules: opts.modules ?? ['ATTENDANCE'], ...opts });
  /**
   * A Hikvision terminal registered an hour ago (its first address is then trusted), with its
   * key, user name and password as Jantrik showed them.
   */
  const addHik = (
    tenantId: string,
    opts: { isActive?: boolean; direction?: 'IN' | 'OUT' | 'BOTH' } = {},
  ) =>
    withTenant(h().prisma, tenantId, async (tx) => {
      const creds = newHikCredentials();
      const row = await tx.attendanceDevice.create({
        data: {
          tenantId,
          brand: 'HIKVISION',
          serialNo: null,
          ...creds.stored,
          name: 'Main gate',
          direction: opts.direction ?? 'BOTH',
          isActive: opts.isActive ?? true,
          createdAt: new Date(now().getTime() - 3600_000),
        },
      });
      return { ...row, ...creds.shown };
    });
  const terminal = (
    dev: { key: string; user: string; password: string },
    opts: Partial<HikSimulatorOptions> = {},
  ) =>
    new HikTerminalSimulator({
      baseUrl: h().baseUrl,
      key: dev.key,
      user: dev.user,
      password: dev.password,
      forwardedFor: randomIp(),
      ...opts,
    });
  return { institute, addHik, terminal };
}

const OK = { status: 200, body: 'OK' };
const CHALLENGE =
  /^Digest realm="Jantrik", qop="auth", nonce="[A-Za-z0-9_-]{22}", algorithm=MD5(, stale=true)?$/;

describe('Hikvision receiver', () => {
  const T0 = at('08:00:00');
  const clock = new FakeClock(T0);
  let h: IngestHarness;
  const { institute, addHik, terminal } = setup(
    () => h,
    () => clock.now(),
  );

  beforeAll(async () => {
    h = await createIngestHarness({ clock });
  });
  afterAll(async () => {
    await h.queue.obliterate({ force: true });
    await h.close();
  });
  beforeEach(() => clock.set(T0));
  afterEach(() => vi.restoreAllMocks());

  const inTenant = <T>(tenantId: string, fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(h.prisma, tenantId, fn);
  const punchesOf = (tenantId: string, deviceId: string) =>
    inTenant(tenantId, (tx) =>
      tx.devicePunch.findMany({
        where: { deviceId },
        orderBy: [{ deviceTime: 'asc' }, { deviceUserId: 'asc' }],
      }),
    );
  const deviceRow = (tenantId: string, id: string) =>
    inTenant(tenantId, (tx) => tx.attendanceDevice.findUniqueOrThrow({ where: { id } }));
  const refusedOf = async (keyId: string) =>
    (await h.redis.lrange('ingest:refused', 0, -1))
      .map((e) => JSON.parse(e) as { hik?: string; reason: string; ip: string })
      .filter((e) => e.hik === keyId);
  const refusalsFrom = async (ip: string) =>
    Number(await h.redis.get(`rl:ingest-refused-ip:${ip}`));

  it('a punch: the digest handshake, four fields kept, process-punches queued with { tenantId } only', async () => {
    const t = await institute();
    const dev = await addHik(t.id);
    const ip = randomIp();
    const term = terminal(dev, { forwardedFor: ip });
    // The first post is answered 401 with a nonce, the second carries the digest.
    expect(await term.punch('101', { at: at('07:55:00') })).toEqual({ ...OK, requests: 2 });
    // The nonce is used again with a growing nc; a picture rides along and is drained.
    expect(
      await term.punch('102', {
        at: at('07:58:30'),
        minor: 1,
        status: 'checkOut',
        picture: fakeJpeg(),
      }),
    ).toEqual({ ...OK, requests: 1 });
    const rows = await punchesOf(t.id, dev.id);
    expect(
      rows.map((r) => ({
        pin: r.deviceUserId,
        deviceTime: r.deviceTime.toISOString(),
        punchedAt: r.punchedAt.toISOString(),
        localDate: r.localDate.toISOString().slice(0, 10),
        receivedAt: r.receivedAt.toISOString(),
        verifyType: r.verifyType,
        state: r.state,
        direction: r.direction,
        flags: r.flags,
        sourceIp: r.sourceIp,
        importId: r.importId,
      })),
    ).toEqual([
      {
        pin: '101',
        deviceTime: '2026-10-20T07:55:00.000Z',
        punchedAt: '2026-10-20T01:55:00.000Z',
        localDate: '2026-10-20',
        receivedAt: T0.toISOString(),
        verifyType: 15,
        state: 0,
        direction: 'IN',
        flags: [],
        sourceIp: null,
        importId: null,
      },
      {
        pin: '102',
        deviceTime: '2026-10-20T07:58:30.000Z',
        punchedAt: '2026-10-20T01:58:30.000Z',
        localDate: '2026-10-20',
        receivedAt: T0.toISOString(),
        verifyType: 4,
        state: 1,
        direction: 'OUT',
        flags: [],
        sourceIp: null,
        importId: null,
      },
    ]);
    expect(await deviceRow(t.id, dev.id)).toMatchObject({
      lastSeenAt: T0,
      lastIp: ip,
      lastPunchAt: at('07:58:30'),
      hikDropped: {},
    });
    const job = await h.queue.getJob(processPunchesJobId(t.id));
    expect(job?.name).toBe(PROCESS_PUNCHES_JOB);
    expect(job?.data).toStrictEqual({ tenantId: t.id });

    // The same event again (a terminal resending) is stored once.
    expect(await term.punch('101', { at: at('07:55:00') })).toEqual({ ...OK, requests: 1 });
    expect(await punchesOf(t.id, dev.id)).toHaveLength(2);
    // Nothing of the exchange was counted as a refusal.
    expect(await h.redis.get(`rl:ingest-refused-ip:${ip}`)).toBeNull();
  });

  it('XML, multipart with the picture first, a numeric employeeNo; the time with or without its offset', async () => {
    const t = await institute();
    const dev = await addHik(t.id, { direction: 'IN' });
    const term = terminal(dev);
    expect((await term.punch('201', { at: at('07:40:00'), format: 'xml' })).status).toBe(200);
    expect(
      (
        await term.punch('202', {
          at: at('07:41:00'),
          numericId: true,
          picture: fakeJpeg(),
          pictureFirst: true,
        })
      ).status,
    ).toBe(200);
    // No offset: read in the institute's zone.
    expect((await term.punch('203', { at: at('07:42:00'), noOffset: true })).status).toBe(200);
    // A terminal on UTC: its offset makes the instant exact; device_time is Dhaka's wall clock.
    const utc = terminal(dev, { timeZone: 'UTC' });
    expect((await utc.punch('204', { at: at('07:43:00'), status: 'checkOut' })).status).toBe(200);
    expect(utc.eventBody('204', { at: at('07:43:00') }).text).toContain(
      `"dateTime":"${hikDateTime(at('07:43:00'), 'UTC')}"`,
    );
    const rows = await punchesOf(t.id, dev.id);
    expect(rows.map((r) => [r.deviceUserId, r.deviceTime.toISOString(), r.direction])).toEqual([
      ['201', '2026-10-20T07:40:00.000Z', 'IN'],
      ['202', '2026-10-20T07:41:00.000Z', 'IN'],
      ['203', '2026-10-20T07:42:00.000Z', 'IN'],
      // An IN device: checkOut does not turn it around.
      ['204', '2026-10-20T07:43:00.000Z', 'IN'],
    ]);
  });

  it('other events are counted per code and dropped; heartbeats, empty posts and the GET test only mark it seen', async () => {
    const t = await institute();
    const dev = await addHik(t.id);
    const term = terminal(dev);
    const json = (body: unknown) => ({ text: JSON.stringify(body), type: 'application/json' });
    const access = (fields: Record<string, unknown>, dateTime = hikDateTime(T0)) =>
      json({
        eventType: 'AccessControllerEvent',
        dateTime,
        AccessControllerEvent: { majorEventType: 5, subEventType: 75, ...fields },
      });
    const sent = [
      await term.accessEvent(21),
      await term.accessEvent(21, { format: 'xml', picture: fakeJpeg() }),
      await term.punch('101', { major: 3 }),
      await term.punch('abc'),
      await term.punch('0101'),
      await term.post(access({ employeeNoString: '101' }, '2026-02-30T08:00:00')),
      await term.post(access({})),
      await term.post({ text: 'not an event', type: 'application/json' }),
      await term.post(json({ eventType: 'VMD', dateTime: hikDateTime(T0) })),
    ];
    expect(sent.map((s) => s.status)).toEqual(sent.map(() => 200));
    expect(await punchesOf(t.id, dev.id)).toEqual([]);
    expect((await deviceRow(t.id, dev.id)).hikDropped).toEqual({
      '5/21': 2,
      '3/75': 1,
      BAD_ID: 3,
      BAD_TIME: 1,
      UNREADABLE: 1,
      'event:VMD': 1,
    });
    // Nothing queued: nothing was stored.
    expect(await h.queue.getJob(processPunchesJobId(t.id))).toBeUndefined();

    for (const [step, send] of [
      () => term.heartbeat(),
      () => term.heartbeat('xml'),
      () => term.send('POST'),
      () => term.test(),
    ].entries()) {
      clock.advance(60_000);
      expect({ ...(await send()), requests: 1 }).toEqual({ ...OK, requests: 1 });
      expect((await deviceRow(t.id, dev.id)).lastSeenAt, `step ${step}`).toEqual(clock.now());
    }
    expect(await punchesOf(t.id, dev.id)).toEqual([]);
    expect(Object.values((await deviceRow(t.id, dev.id)).hikDropped as object)).toHaveLength(6);
  });

  it('the nonce: reused with a growing nc; a replay, an unknown or an expired one gets a new nonce, stale, not counted; a forged nc moves nothing', async () => {
    const t = await institute();
    const dev = await addHik(t.id);
    const ip = randomIp();
    const term = terminal(dev, { forwardedFor: ip });
    expect(await term.heartbeat()).toEqual({ ...OK, requests: 2 });
    const { nonce } = term.session;
    const nonceKey = `ingest:hik-nonce:${nonce}`;
    const ttl = await h.redis.ttl(nonceKey);
    expect(ttl).toBeGreaterThan(HIK_NONCE_TTL_SEC - 10);
    expect(ttl).toBeLessThanOrEqual(HIK_NONCE_TTL_SEC);
    expect(await h.redis.zscore(nonceKey, 'nc')).toBe('1');

    const auth = term.authorization('POST');
    expect(await term.raw({ authorization: auth })).toEqual({ ...OK, wwwAuthenticate: null });
    expect(await h.redis.zscore(nonceKey, 'nc')).toBe('2');
    // The same nc again, then a lower one: replays, refused with a fresh nonce (stale) and not
    // counted, so a terminal that reuses an nc cannot get its address braked.
    for (const replay of [auth, term.authorization('POST', { nc: 1 })]) {
      const res = await term.raw({ authorization: replay });
      expect(res.status).toBe(401);
      expect(res.wwwAuthenticate).toMatch(CHALLENGE);
      expect(res.wwwAuthenticate).toMatch(/, stale=true$/);
    }
    expect(await refusalsFrom(ip)).toBe(0);
    expect(await refusedOf(hikKey(dev.key).id)).toEqual([]);

    // Someone reading the traffic sends the highest nc with a made-up response, from elsewhere:
    // refused as a wrong password, and the nonce's nc does not move, so the terminal goes on.
    const forged = term
      .authorization('POST', { nc: 0xffffffff })
      .replace(/response="[0-9a-f]{32}"/, `response="${'0'.repeat(32)}"`);
    const forger = await ingestHttp(h)
      .post(term.path)
      .set('X-Forwarded-For', randomIp())
      .set('Authorization', forged);
    expect(forger.status).toBe(401);
    expect(await h.redis.zscore(nonceKey, 'nc')).toBe('2');
    expect(await term.heartbeat()).toEqual({ ...OK, requests: 1 });
    expect(await h.redis.zscore(nonceKey, 'nc')).toBe('3');

    // A nonce never issued, or another key's: stale, not counted.
    const other = terminal(await addHik(t.id));
    await other.heartbeat();
    for (const foreign of ['A'.repeat(22), other.session.nonce!]) {
      const res = await term.raw({
        authorization: term.authorization('POST', { nonce: foreign, nc: 9 }),
      });
      expect(res.status).toBe(401);
      expect(res.wwwAuthenticate).toMatch(/, stale=true$/);
    }
    expect(await refusalsFrom(ip)).toBe(0);

    // Expired: the terminal takes the new nonce and goes on.
    await h.redis.del(nonceKey);
    expect(await term.heartbeat()).toEqual({ ...OK, requests: 2 });
    expect(term.session.nonce).not.toBe(nonce);
    expect(await refusalsFrom(ip)).toBe(0);
  });

  it('two copies of one valid request at once: one reaches the database and stores, the other gets a new nonce, stale', async () => {
    const t = await institute();
    const dev = await addHik(t.id);
    const ip = randomIp();
    const term = terminal(dev, { forwardedFor: ip });
    expect((await term.heartbeat()).status).toBe(200);
    const auth = term.authorization('POST');
    const event = term.eventBody('903', { at: at('07:59:00') });

    // The first copy to reach ingest_hik_resolve waits there for the second (300 ms at most), so
    // both would be past the nonce's read before either raised its nc.
    const query = h.ingestDb.$queryRaw.bind(h.ingestDb);
    const calls: string[] = [];
    let release = () => {};
    const second = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(h.ingestDb, '$queryRaw').mockImplementation(((
      sql: TemplateStringsArray,
      ...values: unknown[]
    ) => {
      const text = sql.join('?');
      const fn = /ingest_hik_\w+/.exec(text)?.[0] ?? 'other';
      calls.push(fn);
      if (fn !== 'ingest_hik_resolve') return query(sql, ...values);
      if (calls.filter((c) => c === fn).length === 2) release();
      return Promise.race([second, new Promise((r) => setTimeout(r, 300))]).then(() =>
        query(sql, ...values),
      );
    }) as never);
    const send = () =>
      ingestHttp(h)
        .post(term.path)
        .set('X-Forwarded-For', ip)
        .set('Authorization', auth)
        .set('Content-Type', event.type)
        .send(event.text);
    const answers = await Promise.all([send(), send()]);
    vi.restoreAllMocks();

    expect(answers.map((r) => r.status).sort()).toEqual([200, 401]);
    const refused = answers.find((r) => r.status === 401)!;
    expect(refused.headers['www-authenticate']).toMatch(/, stale=true$/);
    expect(calls).toEqual(['ingest_hik_resolve', 'ingest_hik_store_events']);
    expect((await punchesOf(t.id, dev.id)).map((r) => r.deviceUserId)).toEqual(['903']);
    expect(await refusalsFrom(ip)).toBe(0);
  });

  it('nc 2 and 3 at once from an untrusted address, 3 first: 2 gets a new nonce, stale, uncounted but charged to the untrusted budget', async () => {
    const t = await institute();
    const dev = await addHik(t.id);
    const term = terminal(dev);
    // Its first address is trusted; the next two come from another one.
    expect((await term.heartbeat()).status).toBe(200);
    const stranger = randomIp();
    const id = hikKey(dev.key).id;
    const budget = async () => Number(await h.redis.get(`rl:ingest-hik:${id}:untrusted`));
    const before = await budget();
    const two = term.authorization('POST', { nc: 2 });
    const three = term.authorization('POST', { nc: 3 });

    // nc 2 reaches ingest_hik_resolve first and waits there until nc 3 has been resolved and
    // raised the nonce's nc: both passed the nonce's read, 3 wins the raise.
    const query = h.ingestDb.$queryRaw.bind(h.ingestDb);
    let resolvedThree = () => {};
    const threeDone = new Promise<void>((r) => (resolvedThree = r));
    let reachedTwo = () => {};
    const twoIn = new Promise<void>((r) => (reachedTwo = r));
    const resolves: string[] = [];
    vi.spyOn(h.ingestDb, '$queryRaw').mockImplementation(((
      sql: TemplateStringsArray,
      ...values: unknown[]
    ) => {
      if (!sql.join('?').includes('ingest_hik_resolve')) return query(sql, ...values);
      const nc = values.includes('00000002') ? '2' : '3';
      resolves.push(nc);
      if (nc === '2') {
        reachedTwo();
        return threeDone
          .then(() => new Promise((r) => setTimeout(r, 200)))
          .then(() => query(sql, ...values));
      }
      return twoIn.then(() => query(sql, ...values)).finally(resolvedThree);
    }) as never);
    const send = (authorization: string) =>
      ingestHttp(h)
        .post(term.path)
        .set('X-Forwarded-For', stranger)
        .set('Authorization', authorization);
    const [second, third] = await Promise.all([send(two), send(three)]);
    vi.restoreAllMocks();

    expect(resolves.sort()).toEqual(['2', '3']);
    expect(third.status).toBe(200);
    expect(second.status).toBe(401);
    expect(second.headers['www-authenticate']).toMatch(/, stale=true$/);
    expect(await h.redis.zscore(`ingest:hik-nonce:${term.session.nonce}`, 'nc')).toBe('3');
    // The winner is charged as any untrusted call, and the loser once more.
    expect(await budget()).toBe(before + 2);
    expect(await refusalsFrom(stranger)).toBe(0);
    expect(await refusedOf(id)).toEqual([]);
  });

  it('a wrong key and a wrong password are answered alike and counted; only the log line tells them apart; nothing is written', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn');
    const t = await institute();
    const dev = await addHik(t.id);
    const ip = randomIp();
    const wrongPassword = terminal({ ...dev, password: 'Wrong2Wrong3abcd' }, { forwardedFor: ip });
    const wrongKey = terminal({ ...dev, key: randomKey() }, { forwardedFor: ip });
    const wrongUser = terminal({ ...dev, user: 'jtzzzzzzzz' }, { forwardedFor: ip });
    const answers: Response[] = [];
    for (const term of [wrongPassword, wrongKey, wrongUser]) {
      expect(await term.heartbeat()).toEqual({ status: 401, body: 'ERROR', requests: 2 });
      // Once more with the nonce just given, to see the whole answer.
      const res = await ingestHttp(h)
        .post(term.path)
        .set('X-Forwarded-For', ip)
        .set('Authorization', term.authorization('POST'));
      answers.push(res);
    }
    for (const res of answers) {
      expect([res.status, res.text]).toEqual([401, 'ERROR']);
      expect(res.headers['www-authenticate']).toMatch(CHALLENGE);
      expect(res.headers['www-authenticate']).not.toContain('stale');
    }
    const shape = (res: Response) =>
      Object.keys(res.headers)
        .filter((k) => k !== 'date')
        .sort()
        .map((k) => (k === 'www-authenticate' ? k : `${k}: ${String(res.headers[k])}`));
    expect(shape(answers[1]!)).toEqual(shape(answers[0]!));
    expect(shape(answers[2]!)).toEqual(shape(answers[0]!));
    // Each digest refused counts (two each); the first, unauthenticated posts do not.
    expect(await refusalsFrom(ip)).toBe(6);

    const own = hikKey(dev.key).id;
    const other = hikKey(wrongKey.path.slice(5)).id;
    expect((await refusedOf(own)).map((e) => e.reason)).toEqual([
      'DIGEST',
      'DIGEST',
      'DIGEST',
      'DIGEST',
    ]);
    expect((await refusedOf(other)).map((e) => [e.reason, e.ip])).toEqual([
      ['UNKNOWN', ip],
      ['UNKNOWN', ip],
    ]);
    const lines = warn.mock.calls.map((c) => String(c[0]));
    // One line per key per 10 minutes, by the start of the key's hash: never the key.
    expect(lines.filter((l) => l.startsWith('device refused: hik'))).toEqual([
      `device refused: hik ${own} (DIGEST) from ${ip}`,
      `device refused: hik ${other} (UNKNOWN) from ${ip}`,
    ]);
    expect(lines.join('\n')).not.toContain(dev.key);
    // Nothing was written: the device was never seen.
    const row = await deviceRow(t.id, dev.id);
    expect([row.lastSeenAt, row.lastIp]).toEqual([null, null]);
    expect(
      await inTenant(t.id, (tx) => tx.deviceSourceIp.count({ where: { deviceId: dev.id } })),
    ).toBe(0);
  });

  it('404 for what is not a key, not counted; malformed digests are counted', async () => {
    const ip = randomIp();
    for (const path of [
      '/hik/short',
      `/hik/${randomKey()}x`,
      '/hik/',
      `/hik/${'a'.repeat(21)}%2F`,
    ]) {
      const res = await ingestHttp(h).post(path).set('X-Forwarded-For', ip).send('{}');
      expect([path, res.status, res.text]).toEqual([path, 404, 'Not Found']);
    }
    expect(await h.redis.get(`rl:ingest-refused-ip:${ip}`)).toBeNull();

    const t = await institute();
    const dev = await addHik(t.id);
    const term = terminal(dev, { forwardedFor: ip });
    await term.heartbeat();
    const good = term.authorization('POST');
    for (const bad of [
      good.replace('realm="Jantrik"', 'realm="Other"'),
      good.replace(`uri="${term.path}"`, `uri="${term.path}?x"`),
      good.replace('qop=auth', 'qop=auth-int'),
      'Digest username="jt"',
    ]) {
      const res = await term.raw({ authorization: bad });
      expect(res.status).toBe(401);
      expect(res.wwwAuthenticate).toMatch(CHALLENGE);
    }
    expect(await refusalsFrom(ip)).toBe(4);
    expect(new Set((await refusedOf(hikKey(dev.key).id)).map((e) => e.reason))).toEqual(
      new Set(['AUTH_MALFORMED']),
    );
    // Another scheme starts an exchange like no header: not counted.
    expect((await term.raw({ authorization: 'Basic anQ6eA==' })).status).toBe(401);
    expect(await refusalsFrom(ip)).toBe(4);
  });

  it('403 for a switched-off device or an institute without attendance, only with the right password', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn');
    const ip = randomIp();
    const off = await addHik((await institute()).id, { isActive: false });
    const noModule = await addHik((await institute({ modules: [] })).id);
    const suspended = await addHik((await institute({ status: 'SUSPENDED' })).id);
    for (const [dev, reason] of [
      [off, 'INACTIVE'],
      [noModule, 'MODULE_OFF'],
      [suspended, 'INSTITUTE_INACTIVE'],
    ] as const) {
      expect(await terminal(dev, { forwardedFor: ip }).heartbeat()).toEqual({
        status: 403,
        body: 'ERROR',
        requests: 2,
      });
      expect(warn.mock.calls.map((c) => String(c[0]))).toContain(
        `device refused: hik ${hikKey(dev.key).id} (${reason}) from ${ip}`,
      );
      // A wrong password learns nothing about the device's state.
      expect(
        (await terminal({ ...dev, password: 'Wrong2Wrong3abcd' }, { forwardedFor: ip }).heartbeat())
          .status,
      ).toBe(401);
    }
  });

  it('a new key: the old key, user and password stop at once', async () => {
    const t = await institute();
    const dev = await addHik(t.id);
    const ip = randomIp();
    const old = terminal(dev, { forwardedFor: ip });
    expect((await old.heartbeat()).status).toBe(200);
    const next = newHikCredentials();
    await inTenant(t.id, (tx) =>
      tx.attendanceDevice.update({ where: { id: dev.id }, data: next.stored }),
    );
    // The old nonce is still the old key's: the database no longer knows the key.
    expect(await old.heartbeat()).toEqual({ status: 401, body: 'ERROR', requests: 1 });
    expect(await old.heartbeat()).toEqual({ status: 401, body: 'ERROR', requests: 1 });
    // The old password under the new key is refused too.
    expect((await terminal({ ...next.shown, password: dev.password }).heartbeat()).status).toBe(
      401,
    );
    expect(await terminal(next.shown, { forwardedFor: ip }).heartbeat()).toEqual({
      ...OK,
      requests: 2,
    });
  });

  it('a second source address flags NEW_IP and keeps the address', async () => {
    const t = await institute();
    const dev = await addHik(t.id);
    const own = randomIp();
    const stranger = randomIp();
    expect(
      (await terminal(dev, { forwardedFor: own }).punch('301', { at: at('07:50:00') })).status,
    ).toBe(200);
    expect(
      (await terminal(dev, { forwardedFor: stranger }).punch('302', { at: at('07:51:00') })).status,
    ).toBe(200);
    const rows = await punchesOf(t.id, dev.id);
    expect(rows.map((r) => [r.deviceUserId, r.flags, r.sourceIp])).toEqual([
      ['301', [], null],
      ['302', ['NEW_IP'], stranger],
    ]);
  });

  it('the clock: live events measure it; a backlog posted one event per request does not', async () => {
    const t = await institute();
    const dev = await addHik(t.id);
    const term = terminal(dev);
    const tick = () => clock.advance(5_000);
    expect((await term.heartbeat()).status).toBe(200);
    // Back after two hours offline: its events from 06:00 come one per request, seconds apart.
    // Each is older than the terminal's previous call: not a sample of its clock (three such
    // samples agree, and would set the offset to -2 hours and "correct" the rest).
    for (const time of ['06:00:00', '06:00:20', '06:00:40', '06:01:00']) {
      tick();
      expect((await term.punch('901', { at: at(time) })).status).toBe(200);
    }
    expect(await deviceRow(t.id, dev.id)).toMatchObject({ clockOffsetSec: null, clockSamples: [] });
    const backlog = await punchesOf(t.id, dev.id);
    expect(backlog.map((r) => r.flags)).toEqual([[], [], [], []]);

    // Live events from a clock a minute fast: three agreeing samples set the offset.
    for (let i = 0; i < 3; i++) {
      tick();
      const ahead = new Date(clock.now().getTime() + 60_000);
      expect((await term.punch('902', { at: ahead })).status).toBe(200);
    }
    expect(await deviceRow(t.id, dev.id)).toMatchObject({
      clockOffsetSec: 60,
      clockSamples: [60, 60, 60],
    });
  });

  it('the clock: a terminal 10 minutes slow is measured once it has been online longer, and corrected', async () => {
    const t = await institute();
    const dev = await addHik(t.id);
    const term = terminal(dev);
    expect((await term.heartbeat()).status).toBe(200);
    // Online for 15 minutes, an event a minute, each stamped 10 minutes behind. An event older
    // than the start of the run cannot be told from a backlog one: no sample until the run is
    // longer than the clock is slow; then three agree.
    for (let minute = 1; minute <= 15; minute++) {
      clock.advance(60_000);
      const behind = new Date(clock.now().getTime() - 600_000);
      expect((await term.punch('904', { at: behind })).status).toBe(200);
    }
    // -600 s: the CLOCK alert's (10 minutes slow), and every punch after the third sample is
    // corrected to when it happened, as a ZKTeco device's are.
    expect(await deviceRow(t.id, dev.id)).toMatchObject({
      clockOffsetSec: -600,
      clockSamples: [-600, -600, -600, -600, -600],
    });
    const rows = await punchesOf(t.id, dev.id);
    expect(rows).toHaveLength(15);
    expect(rows.slice(0, 13).every((r) => r.flags.length === 0)).toBe(true);
    for (const r of rows.slice(13)) {
      expect(r.flags).toEqual(['CLOCK_CORRECTED']);
      expect(r.punchedAt.getTime()).toBe(r.receivedAt.getTime());
    }
  });

  describe('biometric data never lands anywhere', () => {
    let owner: PrismaClient;
    beforeAll(() => {
      owner = ownerClient();
    });
    afterAll(async () => {
      await owner.$disconnect();
    });

    it('names, card numbers, temperatures, pictures and face data are kept nowhere; nor the key or password', async () => {
      const SENTINEL = `HIKSENTINEL${randomUUID().replace(/-/g, '')}`;
      const t = await institute();
      const dev = await addHik(t.id);
      const forms = (text: string) =>
        ['utf8', 'base64', 'hex'].map((form) => Buffer.from(text).toString(form as BufferEncoding));
      const needles = [...forms(SENTINEL), dev.key, dev.password];
      const unknown = terminal({ ...dev, key: randomKey() });

      const output = captureOutput();
      const term = terminal(dev);
      expect(await term.sendBiometricPayloads('901', SENTINEL)).toEqual([200, 200, 200, 200]);
      // A refusal in the same window: proves the log capture works.
      expect((await unknown.heartbeat()).status).toBe(401);
      vi.restoreAllMocks();

      const rows = await punchesOf(t.id, dev.id);
      expect(rows.map((r) => [r.deviceUserId, r.verifyType, r.state])).toEqual([
        ['901', 15, 0],
        ['901', 15, 0],
        ['901', 15, 0],
        ['901', 15, 0],
      ]);

      const inContext = (n: string[]) =>
        withTenant(owner, t.id, (tx) => findInDatabase(tx, n), { timeout: 20_000 });
      // Controls: the user name is kept (in the institute's context only).
      expect(await inContext([dev.user])).toContain('attendance_devices.hik_user');
      expect(await findInDatabase(owner, [dev.user])).toEqual([]);
      expect(await inContext(needles)).toEqual([]);
      expect(await findInDatabase(owner, needles)).toEqual([]);

      const unknownId = hikKey(unknown.path.slice(5)).id;
      expect(await findInRedis(h.redis, [unknownId])).toContain('ingest:refused');
      expect(await findInRedis(h.redis, needles)).toEqual([]);

      const logs = output.join('\n');
      expect(logs).toContain(`device refused: hik ${unknownId} (UNKNOWN)`);
      for (const needle of needles) expect(logs).not.toContain(needle);
    });
  });
});

describe('Hikvision receiver limits', () => {
  let h: IngestHarness;
  const { institute, addHik, terminal } = setup(
    () => h,
    () => new Date(),
  );

  beforeAll(async () => {
    h = await createIngestHarness({
      env: {
        INGEST_PER_IP_PER_MIN: '8',
        INGEST_PER_DEVICE_PER_MIN: '4',
        INGEST_PER_DEVICE_ALL_PER_MIN: '5',
        INGEST_REFUSED_PER_IP_PER_10MIN: '2',
        INGEST_MAX_DRAIN_BYTES: '65536',
      },
    });
  });
  afterAll(async () => {
    await h.close();
  });
  afterEach(() => vi.restoreAllMocks());

  it('429 per key and address, with Retry-After; another address goes on', async () => {
    const dev = await addHik((await institute()).id);
    const term = terminal(dev);
    expect((await term.heartbeat()).requests).toBe(2);
    expect((await term.heartbeat()).status).toBe(200);
    expect((await term.heartbeat()).status).toBe(200);
    const query = vi.spyOn(h.ingestDb, '$queryRaw');
    const res = await ingestHttp(h)
      .post(term.path)
      .set('X-Forwarded-For', randomIp())
      .set('Authorization', term.authorization('POST'));
    // Another address with the terminal's own Authorization: its own share.
    expect(res.status).toBe(200);
    query.mockClear();
    const limited = await term.heartbeat();
    expect([limited.status, limited.body]).toEqual([429, 'ERROR']);
    expect(query).not.toHaveBeenCalled();
    expect((await terminal(dev).heartbeat()).status).toBe(200);
  });

  it('too many refusals from an address: 429 without a database call, even for a good terminal', async () => {
    const dev = await addHik((await institute()).id);
    const ip = randomIp();
    const wrong = terminal({ ...dev, password: 'Wrong2Wrong3abcd' }, { forwardedFor: ip });
    expect((await wrong.heartbeat()).status).toBe(401);
    expect((await wrong.heartbeat()).status).toBe(401);
    const query = vi.spyOn(h.ingestDb, '$queryRaw');
    expect((await wrong.heartbeat()).status).toBe(429);
    expect((await terminal(dev, { forwardedFor: ip }).heartbeat()).status).toBe(429);
    expect(query).not.toHaveBeenCalled();
    expect((await terminal(dev).heartbeat()).status).toBe(200);
  });

  it('untrusted addresses share one budget per key; the trusted address is never charged', async () => {
    const dev = await addHik((await institute()).id);
    const own = terminal(dev);
    expect((await own.heartbeat()).status).toBe(200);
    for (let i = 0; i < 5; i++) expect((await terminal(dev).heartbeat()).status).toBe(200);
    const query = vi.spyOn(h.ingestDb, '$queryRaw');
    expect(await terminal(dev).heartbeat()).toEqual({ status: 429, body: 'ERROR', requests: 2 });
    expect(query).not.toHaveBeenCalled();
    expect((await own.heartbeat()).status).toBe(200);
  });

  /**
   * Sends a POST to `path` announcing a 1 GiB body and keeps writing (up to 16 MB) until the server
   * closes the connection. Whether it did, its answer if one arrived before the reset, and how
   * much of the body it read.
   */
  async function hugePost(path: string, headers: Record<string, string>) {
    const server = h.app.getHttpServer() as Server;
    const accepted: { socket: Socket; port: number | undefined }[] = [];
    const onConnection = (s: Socket) => accepted.push({ socket: s, port: s.remotePort });
    server.on('connection', onConnection);
    const url = new URL(h.baseUrl);
    const socket = connect(Number(url.port), url.hostname);
    await new Promise((resolve) => socket.once('connect', resolve));
    const localPort = socket.localPort;
    let response = '';
    let closed = false;
    socket.on('data', (d: Buffer) => (response += d.toString('latin1')));
    socket.on('error', () => undefined);
    socket.on('close', () => (closed = true));
    socket.write(
      `POST ${path} HTTP/1.1\r\nHost: receiver\r\nContent-Type: application/json\r\n` +
        Object.entries(headers)
          .map(([k, v]) => `${k}: ${v}\r\n`)
          .join('') +
        `Content-Length: ${2 ** 30}\r\n\r\n`,
    );
    const chunk = Buffer.alloc(64 * 1024, 'x');
    let written = 0;
    while (!closed && written < 16 * 2 ** 20) {
      written += chunk.length;
      if (!socket.write(chunk)) {
        await new Promise((resolve) => {
          socket.once('drain', resolve);
          socket.once('close', resolve);
        });
      }
    }
    socket.destroy();
    server.off('connection', onConnection);
    const ours = accepted.find((a) => a.port === localPort);
    return { closed, response, serverRead: ours?.socket.bytesRead ?? 0 };
  }

  it('a body past the drain limit: 413, the rest unread and the connection closed', async () => {
    const dev = await addHik((await institute()).id);
    const ip = randomIp();
    const term = terminal(dev, { forwardedFor: ip });
    expect((await term.heartbeat()).status).toBe(200);
    // Admitted (the body is read for its event part), and not (drained before the 401).
    for (const authorization of [term.authorization('POST'), undefined]) {
      const { closed, response, serverRead } = await hugePost(term.path, {
        'X-Forwarded-For': ip,
        ...(authorization ? { Authorization: authorization } : {}),
      });
      expect(closed).toBe(true);
      // About the 64 KB drain limit of this harness: far less than what was sent.
      expect(serverRead).toBeGreaterThan(65_536);
      expect(serverRead).toBeLessThan(2 ** 20);
      // When the answer arrives before the reset, it says so and closes.
      if (response) {
        expect(response).toMatch(/^HTTP\/1\.1 413 /);
        expect(response.toLowerCase()).toContain('connection: close');
      }
    }
    // Under the limit and the 64 KB kept, but not an event: read, counted UNREADABLE.
    const t2 = await institute();
    const dev2 = await addHik(t2.id);
    const term2 = terminal(dev2);
    expect((await term2.post({ text: 'y'.repeat(65_000), type: 'application/json' })).status).toBe(
      200,
    );
    const row = await withTenant(h.prisma, t2.id, (tx) =>
      tx.attendanceDevice.findUniqueOrThrow({ where: { id: dev2.id } }),
    );
    expect(row.hikDropped).toEqual({ UNREADABLE: 1 });
  });
});
