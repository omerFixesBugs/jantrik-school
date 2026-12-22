import { createHash, randomUUID } from 'node:crypto';
import { withTenant, type TenantTx } from '@jantrik/db';
import {
  KIOSK_LOGIN_LOCK_SEC,
  KIOSK_LOGIN_MAX,
  KIOSK_PAIR_ADDRESS_TRIES,
  KIOSK_PAIR_CODE_SEC,
  KIOSK_PAIR_TRIES,
  KIOSK_UNKNOWN_LIMIT,
  type DeviceAlert,
  type DeviceView,
  type KioskLoginConfig,
  type KioskLoginList,
  type KioskLoginView,
  type KioskPairResult,
  type KioskPairingView,
  type KioskTapsResult,
} from '@jantrik/shared';
import sharp from 'sharp';
import { KIOSK_REQUESTS_PER_IP_PER_MIN } from '../src/devices/kiosk-login.guard.js';
import { addressBucket } from '../src/ingest/ingest.service.js';
import { FakeClock } from './support/clock.js';
import {
  addMember,
  bearer,
  createHarness,
  http,
  otpLogin,
  randomIp,
  type Harness,
} from './support/harness.js';
import { platform, platformAdminCookie } from './support/platform.js';
import { dhaka } from './support/punches.js';
import { school, type School } from './support/school.js';

// A kiosk's own login (phase 2 item 9c, Tier C; docs/devices.md → Kiosk login): an OWNER or
// ADMIN makes a pairing code on a kiosk, a tablet trades it at POST /kiosk/pair for the
// jantrik_kiosk cookie, and that cookie reaches the kiosk's four routes under /kiosk only; no
// person's session reaches them. Revoking (or switching the kiosk off) stops it at once; the
// login's tap limits and its lock (with the devices screen's alert).

const DAY = '2026-10-21';
const at = (time: string) => dhaka(DAY, time);
/** Section A's roll 1 and 2: device IDs 101 and 102. */
const CARDS = ['3510000101', '3510000102'];

interface Setup extends School {
  /** The institute's slug: the tablet names its institute with it when it pairs. */
  slug: string;
  kiosk: DeviceView;
  /** An ADMIN with a user id (school() keeps only tokens). */
  office: { userId: string; token: string };
}

/** A paired tablet: its cookie header and the login's id. */
interface Tablet {
  cookie: string;
  loginId: string;
  /** The cookie's raw value: `<institute>.<token>`. */
  value: string;
}

const KIOSK = { 'X-Jantrik-Client': 'kiosk' };
const cookieOf = (res: { headers: Record<string, unknown> }) =>
  ([] as string[])
    .concat((res.headers['set-cookie'] as string[] | undefined) ?? [])
    .find((c) => c.startsWith('jantrik_kiosk='));

describe('kiosk login API (9c)', () => {
  const clock = new FakeClock(at('07:00:00'));
  let h: Harness;

  beforeAll(async () => {
    h = await createHarness({ clock });
  });
  afterAll(async () => {
    await h.close();
  });
  beforeEach(() => {
    clock.set(at('07:00:00'));
  });

  const inTenant = <T>(tenantId: string, fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(h.prisma, tenantId, fn);
  const get = (token: string, path: string) => http(h).get(path).set(bearer(token));
  const post = (token: string, path: string, body: object = {}) =>
    http(h).post(path).set(bearer(token)).send(body);

  const login = async (tenantId: string, roles: ('OWNER' | 'ADMIN' | 'STAFF' | 'TEACHER')[]) => {
    const m = await addMember(h, tenantId, { roles, name: 'Office' });
    return { userId: m.userId, token: (await otpLogin(h, m.phone)).accessToken };
  };
  const addKiosk = async (token: string, body: object = {}) =>
    (
      await post(token, '/attendance/devices', {
        kind: 'KIOSK',
        name: 'Gate kiosk',
        direction: 'IN',
        ...body,
      }).expect(201)
    ).body as DeviceView;

  /** A school with a kiosk, device IDs 101 and 102 with cards, and an ADMIN with a user id. */
  const setup = async (): Promise<Setup> => {
    const s = await school(h, { settings: { absentSmsEnabled: false } });
    const kiosk = await addKiosk(s.admin);
    await inTenant(s.tenantId, (tx) =>
      tx.devicePerson.createMany({
        data: s.a.slice(0, 2).map((st, i) => ({
          tenantId: s.tenantId,
          deviceUserId: String(101 + i),
          studentId: st.id,
        })),
      }),
    );
    for (const [i, st] of s.a.slice(0, 2).entries()) {
      await post(s.admin, '/attendance/cards', { studentId: st.id, cardNo: CARDS[i] }).expect(201);
    }
    const { slug } = await inTenant(s.tenantId, (tx) =>
      tx.tenant.findUniqueOrThrow({ where: { id: s.tenantId }, select: { slug: true } }),
    );
    return { ...s, slug, kiosk, office: await login(s.tenantId, ['ADMIN']) };
  };

  const makeCode = async (s: Setup, name = 'Gate tablet', kioskId = s.kiosk.id) =>
    (
      await post(s.office.token, `/attendance/devices/${kioskId}/kiosk-pairing`, { name }).expect(
        200,
      )
    ).body as KioskPairingView;
  /** The tablet's try: its institute (the slug, as the link or the tablet's field has it). */
  const pairReq = (code: string, institute: string, ip = randomIp()) =>
    http(h).post('/kiosk/pair').set(KIOSK).set('X-Forwarded-For', ip).send({ institute, code });
  const pair = async (s: Setup, name?: string): Promise<Tablet> => {
    const { code } = await makeCode(s, name);
    const res = await pairReq(code, s.slug).expect(200);
    const raw = cookieOf(res)!;
    const value = raw.split(';')[0]!.slice('jantrik_kiosk='.length);
    return {
      cookie: `jantrik_kiosk=${value}`,
      loginId: (res.body as KioskPairResult).login.id,
      value,
    };
  };
  /** A request of the tablet: its cookie, the kiosk client header, a fresh address. */
  const as = (t: Tablet | string) => {
    const cookie = typeof t === 'string' ? t : t.cookie;
    return {
      get: (path: string) =>
        http(h).get(path).set(KIOSK).set('Cookie', cookie).set('X-Forwarded-For', randomIp()),
      post: (path: string, body: object = {}) =>
        http(h)
          .post(path)
          .set(KIOSK)
          .set('Cookie', cookie)
          .set('X-Forwarded-For', randomIp())
          .send(body),
    };
  };
  const tap = (t: Tablet, cards: string[]) =>
    as(t).post('/kiosk/taps', { taps: cards.map((cardNo, i) => ({ id: `t${i}`, cardNo })) });
  const logins = async (s: Setup, kioskId = s.kiosk.id) =>
    (await get(s.office.token, `/attendance/devices/${kioskId}/kiosk-logins`).expect(200))
      .body as KioskLoginList;
  const revoke = (s: Setup, loginId: string, kioskId = s.kiosk.id) =>
    post(s.office.token, `/attendance/devices/${kioskId}/kiosk-logins/${loginId}/revoke`);
  /** A slug of the right shape that no institute has. */
  const nobody = () => `nobody-${randomUUID().slice(0, 8)}`;
  /** A code that is none of these. */
  const wrongFor = (...codes: string[]) =>
    ['00000000', '00000001', '00000002'].find((c) => !codes.includes(c))!;
  /** A random IPv6 group as addresses are counted: lower case, no leading zeros. */
  const hex = () => parseInt(randomUUID().slice(0, 4), 16).toString(16);
  const audits = (tenantId: string, entityId: string) =>
    inTenant(tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { entity: 'kiosk_credential', entityId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    );

  describe('pairing', () => {
    it('an ADMIN makes a code; the tablet pairs once and gets a cookie for /api/kiosk only', async () => {
      const s = await setup();
      const made = await makeCode(s, '  Gate tablet ');
      expect(made.code).toMatch(/^\d{8}$/);
      expect(made.name).toBe('Gate tablet');
      // The link to /kiosk/pair names the institute by its slug.
      expect(made).toMatchObject({ institute: s.slug });
      expect(new Date(made.expiresAt).getTime()).toBe(
        at('07:00:00').getTime() + KIOSK_PAIR_CODE_SEC * 1000,
      );
      const res = await pairReq(made.code, s.slug).expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const body = res.body as KioskPairResult;
      expect(body).toEqual({
        kiosk: { name: 'Gate kiosk' },
        login: { id: expect.any(String), name: 'Gate tablet' },
      });
      const raw = cookieOf(res)!;
      expect(raw).toMatch(/HttpOnly/i);
      expect(raw).toMatch(/SameSite=Strict/i);
      expect(raw).toMatch(/; Secure/i);
      expect(raw).toMatch(/; Path=\/api\/kiosk(;|$)/);
      expect(raw).not.toMatch(/Domain=/i);
      expect(raw).toMatch(/Max-Age=34560000/);
      const value = raw.split(';')[0]!.slice('jantrik_kiosk='.length);
      const [tenantId, token] = value.split('.');
      expect(tenantId).toBe(s.tenantId);
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      // Only the token's SHA-256 is stored, with the maker; the pairing is audited as theirs.
      const row = await inTenant(s.tenantId, (tx) =>
        tx.kioskCredential.findUniqueOrThrow({ where: { id: body.login.id } }),
      );
      expect(row).toMatchObject({
        deviceId: s.kiosk.id,
        name: 'Gate tablet',
        createdById: s.office.userId,
        tokenHash: createHash('sha256').update(token!).digest('hex'),
        revokedAt: null,
      });
      const [audit] = await audits(s.tenantId, row.id);
      expect(audit).toMatchObject({ action: 'CREATE', actorUserId: s.office.userId });
      expect(audit!.newValues).toMatchObject({ deviceId: s.kiosk.id, name: 'Gate tablet' });
      // Once only.
      const again = await pairReq(made.code, s.slug).expect(400);
      expect(again.body).toMatchObject({ code: 'KIOSK_PAIR_CODE_WRONG' });
      expect(cookieOf(again)).toBeUndefined();
      // The list shows it, never the token.
      const list = await logins(s);
      expect(list).toEqual({
        logins: [
          {
            id: row.id,
            name: 'Gate tablet',
            createdAt: row.createdAt.toISOString(),
            createdBy: { id: s.office.userId, name: expect.any(String), nameBn: null },
            lastUsedAt: null,
            lastIp: null,
            revokedAt: null,
            revokedBy: null,
          },
        ],
        truncated: false,
      });
      expect(JSON.stringify(list)).not.toContain(row.tokenHash);
    });

    it('a code lives 10 minutes; a new code replaces the kiosk’s last', async () => {
      const s = await setup();
      const first = await makeCode(s);
      const second = await makeCode(s);
      await pairReq(first.code, s.slug).expect(400);
      // The kiosk's current code expires (Redis keeps it KIOSK_PAIR_CODE_SEC).
      const codeKey = (await h.redis.get(`kiosk-pair-of:${s.tenantId}:${s.kiosk.id}`))!;
      expect(await h.redis.ttl(codeKey)).toBeGreaterThan(KIOSK_PAIR_CODE_SEC - 10);
      await h.redis.pexpire(codeKey, 1);
      await new Promise((r) => setTimeout(r, 20));
      await pairReq(second.code, s.slug).expect(400);
      expect((await logins(s)).logins).toEqual([]);
    });

    it('the tablet names its institute: another’s slug, or one nobody has, is a wrong code, the same answer', async () => {
      // Review of 9c (round 2): the tries are the institute's, so the code is looked up under the
      // institute it names. A slug nobody has takes the same path (one Redis script, no database
      // read) and the same answer, so the answer never tells whether an institute exists.
      const s = await setup();
      const t = await setup();
      const { code } = await makeCode(s);
      const missing = nobody();
      const wrong = await pairReq(wrongFor(code), s.slug).expect(400);
      const elsewhere = await pairReq(code, t.slug).expect(400);
      const none = await pairReq(code, missing).expect(400);
      expect(wrong.body).toMatchObject({ code: 'KIOSK_PAIR_CODE_WRONG' });
      for (const r of [elsewhere, none]) {
        expect(r.body).toEqual(wrong.body);
        expect(cookieOf(r)).toBeUndefined();
      }
      // Each is a wrong try of the institute it named, a slug nobody has included.
      for (const slug of [s.slug, t.slug, missing]) {
        expect(await h.redis.get(`rl:kiosk-pair-tries:${slug}`), slug).toBe('1');
      }
      await pairReq(code, s.slug).expect(200);
    });

    it(`${KIOSK_PAIR_TRIES} wrong codes for an institute end its pending codes, at once too; a new code works`, async () => {
      // Review of 9c (round 2): P2-9.12's five tries, per institute (a code typed names no code).
      const s = await setup();
      const back = await addKiosk(s.admin, { name: 'Back kiosk' });
      // Fewer than that: the code still pairs.
      const first = await makeCode(s);
      for (let i = 0; i < KIOSK_PAIR_TRIES - 1; i++) {
        await pairReq(wrongFor(first.code), s.slug).expect(400);
      }
      await pairReq(first.code, s.slug).expect(200);
      // A code on each kiosk, then wrong codes all at once from many addresses: both end.
      const a = await makeCode(s);
      const b = await makeCode(s, 'Back tablet', back.id);
      const miss = wrongFor(a.code, b.code);
      const answers = await Promise.all(
        Array.from({ length: KIOSK_PAIR_TRIES + 7 }, () => pairReq(miss, s.slug)),
      );
      expect(answers.map((r) => r.status)).toEqual(answers.map(() => 400));
      await pairReq(a.code, s.slug).expect(400);
      await pairReq(b.code, s.slug).expect(400);
      expect((await logins(s, back.id)).logins).toEqual([]);
      // The office makes a new one.
      await pair(s, 'Again');
    });

    it('wrong codes for one institute never hold up another’s right code', async () => {
      // Review of 9c (round 2): one counter for every institute let anyone block all pairing.
      const a = await setup();
      const b = await setup();
      const forA = await makeCode(a);
      const forB = await makeCode(b);
      await Promise.all(
        Array.from({ length: 20 }, () => pairReq(wrongFor(forA.code, forB.code), a.slug)),
      );
      // The old shared counter, full: no longer read.
      await h.redis.set('rl:kiosk-pair-all', 1000, 'EX', 600);
      try {
        await pairReq(forB.code, b.slug).expect(200);
      } finally {
        await h.redis.del('rl:kiosk-pair-all');
      }
    });

    it(`${KIOSK_PAIR_ADDRESS_TRIES[64]} wrong codes from an address make it wait (429), whatever institute they name`, async () => {
      const s = await setup();
      const { code } = await makeCode(s);
      const ip = randomIp();
      // The right code under slugs nobody has: wrong codes, none of them this institute's.
      for (let i = 0; i < KIOSK_PAIR_ADDRESS_TRIES[64]; i++) {
        await pairReq(code, nobody(), ip).expect(400);
      }
      const waiting = await pairReq(code, s.slug, ip).expect(429);
      expect(waiting.body).toMatchObject({ code: 'KIOSK_PAIR_WAIT' });
      expect(Number(waiting.headers['retry-after'])).toBeGreaterThan(0);
      // The right code was not spent by the refused try: another address pairs with it.
      await pairReq(code, s.slug).expect(200);
    });

    it('wrong codes at once from an address are counted one by one: the rest wait', async () => {
      // Review of 9c, finding 1: the tries were read before the code and counted after a miss, so
      // guesses sent together all got through.
      const s = await setup();
      const { code } = await makeCode(s);
      const ip = randomIp();
      const limit = KIOSK_PAIR_ADDRESS_TRIES[64];
      const n = limit + 7;
      const answers = await Promise.all(
        Array.from({ length: n }, () => pairReq(code, nobody(), ip)),
      );
      const statuses = answers.map((r) => r.status);
      expect(statuses.filter((x) => x === 400)).toHaveLength(limit);
      expect(statuses.filter((x) => x === 429)).toHaveLength(n - limit);
      // The right code from that address waits too; it is not spent.
      await pairReq(code, s.slug, ip).expect(429);
      await pairReq(code, s.slug).expect(200);
    });

    it('an IPv6 address counts by its /64, /56 and /48: for wrong codes and the tablet’s routes', async () => {
      // Review of 9c, finding 2 and round 2: one host holds a whole /64, a customer often a /56
      // or a /48, so single addresses were no limit.
      const s = await setup();
      const { code } = await makeCode(s);
      // A /64: its addresses share one count.
      const net = `2001:db8:${hex()}:${hex()}`;
      for (let i = 0; i < KIOSK_PAIR_ADDRESS_TRIES[64]; i++) {
        await pairReq(code, nobody(), `${net}::${i + 1}`).expect(400);
      }
      const waiting = await pairReq(code, s.slug, `${net}:1:2:3:4`).expect(429);
      expect(waiting.body).toMatchObject({ code: 'KIOSK_PAIR_WAIT' });
      // A /56: its /64s together, up to its higher limit.
      const n48 = `2001:db8:${hex()}`;
      const perNet = KIOSK_PAIR_ADDRESS_TRIES[64];
      const nets = KIOSK_PAIR_ADDRESS_TRIES[56] / perNet;
      for (let j = 0; j < nets; j++) {
        for (let i = 0; i < perNet; i++) {
          await pairReq(code, nobody(), `${n48}:ab${j + 10}::${i + 1}`).expect(400);
        }
      }
      await pairReq(code, s.slug, `${n48}:abff::1`).expect(429);
      // Another /56 of that /48 pairs no code either once the /48's count is full.
      await h.redis.set(`rl:kiosk-pair-ip:${n48}::/48`, KIOSK_PAIR_ADDRESS_TRIES[48], 'EX', 600);
      await pairReq(code, s.slug, `${n48}:cd01::1`).expect(429);
      // None of them spent the code: another network pairs with it.
      const paired = await pairReq(code, s.slug).expect(200);
      const cookie = cookieOf(paired)!.split(';')[0]!;
      // The routes' limit before the database: another address of the /64 spends the same.
      const bucket = addressBucket(`${net}::7`);
      expect(bucket).toBe(`${net}::/64`);
      await h.redis.set(`rl:kiosk-ip:${bucket}`, KIOSK_REQUESTS_PER_IP_PER_MIN, 'EX', 60);
      await http(h)
        .get('/kiosk/config')
        .set(KIOSK)
        .set('Cookie', cookie)
        .set('X-Forwarded-For', `${net}:aa:bb:cc:dd`)
        .expect(429);
      await as(cookie).get('/kiosk/config').expect(200);
    });

    it('switching the kiosk off ends its pending code; on again, the old code stays refused', async () => {
      // Review of 9c, finding 3: a code made before the switch-off paired a tablet after it.
      const s = await setup();
      const { code } = await makeCode(s);
      const pointer = `kiosk-pair-of:${s.tenantId}:${s.kiosk.id}`;
      const codeKey = (await h.redis.get(pointer))!;
      const pairing = (await h.redis.get(codeKey))!;
      const switchTo = (isActive: boolean) =>
        http(h)
          .patch(`/attendance/devices/${s.kiosk.id}`)
          .set(bearer(s.office.token))
          .send({ isActive })
          .expect(200);
      await switchTo(false);
      expect(await h.redis.exists(codeKey, pointer)).toBe(0);
      await pairReq(code, s.slug).expect(400);
      await switchTo(true);
      // As if the cleanup after the switch-off had failed (Redis down then): the code made before
      // it is still refused, by the kiosk's own record.
      await h.redis.set(codeKey, pairing, 'EX', KIOSK_PAIR_CODE_SEC);
      const refused = await pairReq(code, s.slug).expect(403);
      expect(refused.body).toMatchObject({ code: 'KIOSK_PAIR_REFUSED' });
      expect(await inTenant(s.tenantId, (tx) => tx.kioskCredential.count())).toBe(0);
      // A code made now pairs.
      await pair(s);
    });

    it('takes Bangla digits and the slug in any case; refuses a malformed code or slug (400) without counting it', async () => {
      const s = await setup();
      const { code } = await makeCode(s);
      const ip = randomIp();
      for (let i = 0; i < KIOSK_PAIR_ADDRESS_TRIES[64] + 1; i++) {
        await pairReq('12ab', s.slug, ip).expect(400);
      }
      for (const institute of ['', 'ab', 'Bad_Slug!', '-ab', `a${'b'.repeat(63)}`]) {
        await pairReq(code, institute, ip).expect(400);
      }
      await http(h)
        .post('/kiosk/pair')
        .set(KIOSK)
        .set('X-Forwarded-For', ip)
        .send({ code })
        .expect(400);
      expect(await h.redis.get(`rl:kiosk-pair-tries:${s.slug}`)).toBeNull();
      const bn = code.replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[Number(d)]!);
      await pairReq(`${bn.slice(0, 4)} ${bn.slice(4)}`, `  ${s.slug.toUpperCase()} `, ip).expect(
        200,
      );
    });

    it('a code only for an active kiosk of this institute, by OWNER or ADMIN, at most 5 logins', async () => {
      const s = await setup();
      const other = await setup();
      // Another institute's kiosk, a terminal, a kiosk switched off: not found.
      await post(s.office.token, `/attendance/devices/${other.kiosk.id}/kiosk-pairing`, {
        name: 'x',
      }).expect(404);
      const terminal = (
        await post(s.admin, '/attendance/devices', {
          serialNo: `T${randomUUID().replace(/-/g, '').slice(0, 11).toUpperCase()}`,
          name: 'Gate',
          direction: 'IN',
        }).expect(201)
      ).body as DeviceView;
      await post(s.office.token, `/attendance/devices/${terminal.id}/kiosk-pairing`, {
        name: 'x',
      }).expect(404);
      const off = await addKiosk(s.admin, { name: 'Off' });
      await http(h)
        .patch(`/attendance/devices/${off.id}`)
        .set(bearer(s.admin))
        .send({ isActive: false })
        .expect(200);
      await post(s.office.token, `/attendance/devices/${off.id}/kiosk-pairing`, {
        name: 'x',
      }).expect(404);
      // A malformed id or name.
      await post(s.office.token, '/attendance/devices/nope/kiosk-pairing', { name: 'x' }).expect(
        400,
      );
      await post(s.office.token, `/attendance/devices/${s.kiosk.id}/kiosk-pairing`, {
        name: 'two\nlines',
      }).expect(400);
      // STAFF and TEACHER: forbidden.
      for (const roles of [['STAFF'], ['TEACHER']] as const) {
        const m = await login(s.tenantId, [...roles]);
        await post(m.token, `/attendance/devices/${s.kiosk.id}/kiosk-pairing`, {
          name: 'x',
        }).expect(403);
        await get(m.token, `/attendance/devices/${s.kiosk.id}/kiosk-logins`).expect(403);
      }
      // At most KIOSK_LOGIN_MAX active logins: no code then (409), and a code made while there
      // was room is refused once the kiosk is full (403, spent).
      const tablets: Tablet[] = [];
      for (let i = 0; i < KIOSK_LOGIN_MAX - 1; i++) tablets.push(await pair(s, `Tablet ${i}`));
      const spare = await makeCode(s, 'Spare');
      await inTenant(s.tenantId, (tx) =>
        tx.kioskCredential.create({
          data: {
            tenantId: s.tenantId,
            deviceId: s.kiosk.id,
            tokenHash: createHash('sha256').update(randomUUID()).digest('hex'),
            name: 'Paired meanwhile',
            createdById: s.office.userId,
          },
        }),
      );
      const late = await pairReq(spare.code, s.slug).expect(403);
      expect(late.body).toMatchObject({ code: 'KIOSK_PAIR_REFUSED' });
      await pairReq(spare.code, s.slug).expect(400);
      const full = await post(s.office.token, `/attendance/devices/${s.kiosk.id}/kiosk-pairing`, {
        name: 'x',
      }).expect(409);
      expect(full.body).toMatchObject({ code: 'KIOSK_LOGIN_LIMIT' });
      await revoke(s, tablets[0]!.loginId).expect(200);
      await pair(s, 'Again');
    });

    it('the code maker no longer an ADMIN, the kiosk off or the institute suspended: refused, code spent', async () => {
      const s = await setup();
      const { code } = await makeCode(s);
      await inTenant(s.tenantId, (tx) =>
        tx.membership.updateMany({
          where: { userId: s.office.userId },
          data: { status: 'DISABLED' },
        }),
      );
      const refused = await pairReq(code, s.slug).expect(403);
      expect(refused.body).toMatchObject({ code: 'KIOSK_PAIR_REFUSED' });
      expect(cookieOf(refused)).toBeUndefined();
      await pairReq(code, s.slug).expect(400);

      const t = await setup();
      const next = await makeCode(t);
      await http(h)
        .patch(`/attendance/devices/${t.kiosk.id}`)
        .set(bearer(t.admin))
        .send({ isActive: false })
        .expect(200);
      // Switching the kiosk off ends its pending code too (review of 9c, finding 3).
      await pairReq(next.code, t.slug).expect(400);

      const u = await setup();
      const third = await makeCode(u);
      await platform(h, await platformAdminCookie(h))
        .post(`/platform/institutes/${u.tenantId}/suspend`)
        .send({ reason: 'invoice unpaid' })
        .expect(200);
      await pairReq(third.code, u.slug).expect(403);
      expect(await inTenant(u.tenantId, (tx) => tx.kioskCredential.count())).toBe(0);
    });

    it('needs X-Jantrik-Client: kiosk, JSON, and no other site', async () => {
      const s = await setup();
      const { code } = await makeCode(s);
      const noClient = await http(h)
        .post('/kiosk/pair')
        .set('X-Forwarded-For', randomIp())
        .send({ institute: s.slug, code })
        .expect(403);
      expect(noClient.body).toMatchObject({ code: 'KIOSK_CLIENT_REQUIRED' });
      const form = await http(h)
        .post('/kiosk/pair')
        .set(KIOSK)
        .set('Content-Type', 'application/x-www-form-urlencoded')
        .send(`institute=${s.slug}&code=${code}`)
        .expect(415);
      expect(form.body).toMatchObject({ code: 'JSON_REQUIRED' });
      const elsewhere = await http(h)
        .post('/kiosk/pair')
        .set(KIOSK)
        .set('Sec-Fetch-Site', 'cross-site')
        .send({ institute: s.slug, code })
        .expect(403);
      expect(elsewhere.body).toMatchObject({ code: 'CROSS_SITE_REFUSED' });
      // None of them spent the code.
      await pairReq(code, s.slug).expect(200);
    });
  });

  describe('the tablet’s routes', () => {
    it('config, taps, heartbeat and photo of its own kiosk; no person in them', async () => {
      const s = await setup();
      const png = await sharp({
        create: { width: 300, height: 400, channels: 3, background: { r: 20, g: 120, b: 60 } },
      })
        .png()
        .toBuffer();
      await http(h)
        .put(`/students/${s.a[0]!.id}/photo`)
        .set(bearer(s.admin))
        .attach('file', png, 'p.png')
        .expect(200);
      const t = await pair(s);
      const config = await as(t).get('/kiosk/config').expect(200);
      expect(config.headers['cache-control']).toBe('no-store');
      // The cookie is set again (a used tablet keeps it).
      expect(cookieOf(config)).toMatch(/Max-Age=34560000/);
      const body = config.body as KioskLoginConfig;
      expect(body).toMatchObject({
        kiosk: { id: s.kiosk.id, name: 'Gate kiosk', direction: 'IN' },
        login: { id: t.loginId, name: 'Gate tablet' },
        cardFormat: 'DECIMAL',
        serverTime: at('07:00:00').toISOString(),
      });
      clock.set(at('07:50:00'));
      const res = (await tap(t, [CARDS[0]!, '9999999999']).expect(200)).body as KioskTapsResult;
      expect(res.taps.map((x) => x.outcome)).toEqual(['IN', 'UNKNOWN_CARD']);
      const punches = await inTenant(s.tenantId, (tx) => tx.devicePunch.findMany());
      expect(punches.map((p) => [p.deviceId, p.deviceUserId, p.direction])).toEqual([
        [s.kiosk.id, '101', 'IN'],
      ]);
      const ticket = res.taps[0]!.person?.kind === 'STUDENT' ? res.taps[0]!.person.photo : null;
      expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const photo = await as(t).get(`/kiosk/photo/${ticket}`).expect(200);
      expect(photo.headers['content-type']).toBe('image/jpeg');
      // The login's ticket is the login's: a person on the same kiosk gets nothing with it, and
      // another tablet of the kiosk neither.
      await get(s.admin, `/attendance/kiosk/${s.kiosk.id}/photo/${ticket}`).expect(404);
      const other = await pair(s, 'Other tablet');
      await as(other).get(`/kiosk/photo/${ticket}`).expect(404);
      await as(t).get('/kiosk/photo/nope').expect(404);
      // The heartbeat.
      clock.set(at('07:51:00'));
      const seen = await as(t).post('/kiosk/seen').expect(200);
      expect(seen.body).toEqual({
        serverTime: at('07:51:00').toISOString(),
        cardFormat: 'DECIMAL',
      });
      expect(cookieOf(seen)).toBeDefined();
      const device = await inTenant(s.tenantId, (tx) =>
        tx.attendanceDevice.findUniqueOrThrow({ where: { id: s.kiosk.id } }),
      );
      expect(device.lastSeenAt).toEqual(at('07:51:00'));
      // Last used and its address (at most every 5 minutes).
      const row = await inTenant(s.tenantId, (tx) =>
        tx.kioskCredential.findUniqueOrThrow({ where: { id: t.loginId } }),
      );
      expect(row.lastUsedAt).not.toBeNull();
      expect(row.lastIp).toMatch(/^10\./);
    });

    it('the cookie is the only way in: none, a wrong one, another institute’s id, a person’s token', async () => {
      const s = await setup();
      const other = await setup();
      const t = await pair(s);
      const token = t.value.split('.')[1]!;
      await http(h).get('/kiosk/config').set(KIOSK).expect(401);
      for (const cookie of [
        'jantrik_kiosk=',
        `jantrik_kiosk=${s.tenantId}.${'A'.repeat(43)}`,
        // The same token under another institute: RLS finds nothing there.
        `jantrik_kiosk=${other.tenantId}.${token}`,
        `jantrik_kiosk=${token}`,
        `jantrik_kiosk=${t.value}x`,
      ]) {
        await as(cookie).get('/kiosk/config').expect(401);
        await as(cookie)
          .post('/kiosk/taps', { taps: [{ id: 'a', cardNo: CARDS[0] }] })
          .expect(401);
      }
      // A person's session never reaches the kiosk routes, alone or beside the cookie.
      await http(h).get('/kiosk/config').set(KIOSK).set(bearer(s.admin)).expect(401);
      await as(t).get('/kiosk/config').set(bearer(s.admin)).expect(401);
      // The login reaches nothing else: not as a bearer token, nor by its cookie.
      await get(token, '/attendance/kiosks').expect(401);
      await get(t.value, `/attendance/kiosk/${s.kiosk.id}/config`).expect(401);
      await http(h).get('/attendance/kiosks').set('Cookie', t.cookie).expect(401);
      // Without the client header: 403; from another site: 403; a form: 415.
      const noClient = await http(h)
        .get('/kiosk/config')
        .set('Cookie', t.cookie)
        .set('X-Forwarded-For', randomIp())
        .expect(403);
      expect(noClient.body).toMatchObject({ code: 'KIOSK_CLIENT_REQUIRED' });
      await as(t).get('/kiosk/config').set('Sec-Fetch-Site', 'same-site').expect(403);
      await http(h)
        .post('/kiosk/seen')
        .set(KIOSK)
        .set('Cookie', t.cookie)
        .set('Content-Type', 'text/plain')
        .send('x')
        .expect(415);
      // Still fine with everything right.
      await as(t).get('/kiosk/config').expect(200);
    });

    it('revoking stops the tablet at once; revoking again is 409; audited', async () => {
      const s = await setup();
      const t = await pair(s);
      const kept = await pair(s, 'Kept tablet');
      await as(t).get('/kiosk/config').expect(200);
      const done = (await revoke(s, t.loginId).expect(200)).body as KioskLoginView;
      expect(done).toMatchObject({
        id: t.loginId,
        revokedAt: expect.any(String),
        revokedBy: { id: s.office.userId },
      });
      await as(t).get('/kiosk/config').expect(401);
      await as(t).post('/kiosk/seen').expect(401);
      await tap(t, [CARDS[0]!]).expect(401);
      // The other tablet goes on.
      await tap(kept, [CARDS[0]!]).expect(200);
      const again = await revoke(s, t.loginId).expect(409);
      expect(again.body).toMatchObject({ code: 'KIOSK_LOGIN_REVOKED' });
      // Another kiosk's path or institute: not found.
      const back = await addKiosk(s.admin, { name: 'Back' });
      await revoke(s, kept.loginId, back.id).expect(404);
      const other = await setup();
      await revoke(other, kept.loginId, s.kiosk.id).expect(404);
      await revoke(other, kept.loginId, other.kiosk.id).expect(404);
      const [, revoked] = await audits(s.tenantId, t.loginId);
      expect(revoked).toMatchObject({ action: 'UPDATE', actorUserId: s.office.userId });
      expect(revoked!.newValues).toMatchObject({ reason: 'REVOKED' });
      // Revoked even without Redis's list: the database refuses it on its own.
      await h.redis.del(
        `revoked:kiosk:${createHash('sha256').update(t.value.split('.')[1]!).digest('hex')}`,
      );
      await as(t).get('/kiosk/config').expect(401);
    });

    it('switching the kiosk off revokes its logins; switching it on restores none', async () => {
      const s = await setup();
      const t = await pair(s);
      const u = await pair(s, 'Second');
      await http(h)
        .patch(`/attendance/devices/${s.kiosk.id}`)
        .set(bearer(s.office.token))
        .send({ isActive: false })
        .expect(200);
      await as(t).get('/kiosk/config').expect(401);
      await as(u).get('/kiosk/config').expect(401);
      await http(h)
        .patch(`/attendance/devices/${s.kiosk.id}`)
        .set(bearer(s.office.token))
        .send({ isActive: true })
        .expect(200);
      await as(t).get('/kiosk/config').expect(401);
      const list = await logins(s);
      expect(list.logins.map((l) => [l.name, l.revokedBy?.id])).toEqual([
        ['Second', s.office.userId],
        ['Gate tablet', s.office.userId],
      ]);
      const device = await inTenant(s.tenantId, (tx) =>
        tx.auditLog.findFirstOrThrow({
          where: { entity: 'attendance_device', entityId: s.kiosk.id, action: 'UPDATE' },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        }),
      );
      expect(device.newValues).toMatchObject({ isActive: false, revokedLogins: 2 });
      const [, revoked] = await audits(s.tenantId, t.loginId);
      expect(revoked!.newValues).toMatchObject({ reason: 'KIOSK_SWITCHED_OFF' });
    });

    it('a suspended institute or ATTENDANCE switched off: 403', async () => {
      const s = await setup();
      const t = await pair(s);
      const cookie = await platformAdminCookie(h);
      await platform(h, cookie)
        .put(`/platform/institutes/${s.tenantId}/modules/ATTENDANCE`)
        .send({ enabled: false })
        .expect(200);
      await as(t).get('/kiosk/config').expect(403);
      await platform(h, cookie)
        .put(`/platform/institutes/${s.tenantId}/modules/ATTENDANCE`)
        .send({ enabled: true })
        .expect(200);
      await as(t).get('/kiosk/config').expect(200);
      await platform(h, cookie)
        .post(`/platform/institutes/${s.tenantId}/suspend`)
        .send({ reason: 'invoice unpaid' })
        .expect(200);
      await as(t).get('/kiosk/config').expect(403);
      await tap(t, [CARDS[0]!]).expect(403);
    });
  });

  describe('the login’s limits', () => {
    it('60 taps a minute and 600 an hour (429 KIOSK_TOO_MANY_TAPS); a refused request spends nothing', async () => {
      const s = await setup();
      const t = await pair(s);
      const minute = `rl:kiosk-login-taps-min:${s.tenantId}:${t.loginId}`;
      const hour = `rl:kiosk-login-taps-hour:${s.tenantId}:${t.loginId}`;
      await tap(t, [CARDS[0]!]).expect(200);
      expect(await h.redis.get(minute)).toBe('1');
      await h.redis.set(minute, 55, 'KEEPTTL');
      const six = Array.from({ length: 6 }, () => CARDS[1]!);
      const refused = await tap(t, six).expect(429);
      expect(refused.body).toMatchObject({ code: 'KIOSK_TOO_MANY_TAPS' });
      expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
      expect(await h.redis.get(minute)).toBe('55');
      await tap(t, six.slice(1)).expect(200);
      expect(await h.redis.get(minute)).toBe('60');
      await h.redis.del(minute);
      await h.redis.set(hour, 599, 'KEEPTTL');
      await tap(t, [CARDS[0]!, CARDS[1]!]).expect(429);
      await tap(t, [CARDS[0]!]).expect(200);
      await tap(t, [CARDS[0]!]).expect(429);
      // A person on the same kiosk is not held by the login's limits.
      await post(s.admin, `/attendance/kiosk/${s.kiosk.id}/taps`, {
        taps: [{ id: 'p', cardNo: CARDS[1] }],
      }).expect(200);
    });

    it(`${KIOSK_UNKNOWN_LIMIT} unknown cards in 10 minutes lock the login for 10 minutes, shown as an alert`, async () => {
      const s = await setup();
      const t = await pair(s);
      const unknown = Array.from({ length: KIOSK_UNKNOWN_LIMIT }, (_, i) => `88${1000000 + i}`);
      const res = (await tap(t, unknown).expect(200)).body as KioskTapsResult;
      expect(res.taps.every((x) => x.outcome === 'UNKNOWN_CARD')).toBe(true);
      const lock = `rl:kiosk-pause-login:${s.tenantId}:${t.loginId}`;
      expect(await h.redis.ttl(lock)).toBeGreaterThan(KIOSK_LOGIN_LOCK_SEC - 10);
      const locked = await tap(t, [CARDS[0]!]).expect(429);
      expect(locked.body).toMatchObject({ code: 'KIOSK_SLOW_DOWN' });
      // The OWNERs and ADMINs see it on the devices screen.
      const alerts = (await get(s.office.token, '/attendance/devices/alerts').expect(200))
        .body as DeviceAlert[];
      expect(alerts.filter((a) => a.kind === 'KIOSK_LOCKED')).toEqual([
        {
          kind: 'KIOSK_LOCKED',
          deviceId: s.kiosk.id,
          deviceName: 'Gate kiosk',
          loginId: t.loginId,
          loginName: 'Gate tablet',
          at: at('07:00:00').toISOString(),
        },
      ]);
      // The kiosk's own pause (2 minutes) ends; the login stays locked; another tablet goes on.
      await h.redis.del(`rl:kiosk-pause:${s.tenantId}:${s.kiosk.id}`);
      await h.redis.del(`rl:kiosk-unknown:${s.tenantId}:${s.kiosk.id}`);
      await tap(t, [CARDS[0]!]).expect(429);
      const other = await pair(s, 'Other tablet');
      await tap(other, [CARDS[0]!]).expect(200);
      // Revoked: the alert goes.
      await revoke(s, t.loginId).expect(200);
      const after = (await get(s.office.token, '/attendance/devices/alerts').expect(200))
        .body as DeviceAlert[];
      expect(after.filter((a) => a.kind === 'KIOSK_LOCKED')).toEqual([]);
    });
  });
});
