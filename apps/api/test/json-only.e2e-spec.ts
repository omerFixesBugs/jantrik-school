import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { withContext } from '@jantrik/db';
import type { Test } from 'supertest';
import { OTP_MAX_ATTEMPTS } from '../src/auth/otp.service.js';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  randomIp,
  waitForOtp,
  type Harness,
} from './support/harness.js';
import {
  createPlatformAdmin,
  ownerClient,
  platform,
  platformAdminCookie,
} from './support/platform.js';

// The sign-in routes accept only JSON (docs/auth.md → Requests from other sites). A page on
// another site can auto-submit a form (urlencoded, multipart or text/plain) with the attacker's
// own credentials; before this rule the API parsed it, `client` defaulted to web and the answer
// set the refresh cookie: the victim's browser was signed in as the attacker (login CSRF). A
// browser that sends Fetch Metadata is refused by plan C's rule first; one that sends none (an old
// browser) reached the handler. Now every write to /auth/* and /platform/* needs
// `Content-Type: application/json`, which a form can't send and a script on another site can't
// send without a preflight the API never answers: 415 JSON_REQUIRED, before the cookie parser,
// the body parsers, the guards, the rate limits and the handler.

const PASSWORD = 'correct horse battery staple';
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

type Body = Record<string, string>;
/** What another site's page can send without a preflight, and a write with no type at all. */
const NOT_JSON: [string, (req: Test, body: Body) => Test][] = [
  [
    'a plain form (urlencoded)',
    (req, body) => req.type('form').send(new URLSearchParams(body).toString()),
  ],
  [
    'a file form (multipart)',
    (req, body) => Object.entries(body).reduce((r, [k, v]) => r.field(k, v), req),
  ],
  [
    'a text form (text/plain, a JSON-looking body)',
    (req, body) => req.set('Content-Type', 'text/plain').send(JSON.stringify(body)),
  ],
  ['no Content-Type and no body', (req) => req],
  [
    'no Content-Type with a body',
    (req, body) => req.send(JSON.stringify(body)).unset('Content-Type'),
  ],
];

/** Every write route under /auth, with a body of the shape it takes. */
const AUTH_WRITES: [string, Body][] = [
  ['/auth/login', { identifier: '01700000000', password: 'whatever-password', client: 'web' }],
  ['/auth/otp/request', { phone: '01700000000' }],
  ['/auth/otp/verify', { phone: '01700000000', code: '123456', client: 'web' }],
  ['/auth/refresh', { refreshToken: 'x'.repeat(43) }],
  ['/auth/logout', { client: 'web' }],
  ['/auth/switch-tenant', { tenantId: '00000000-0000-4000-8000-000000000000' }],
];

const cookiesOf = (res: { headers: Record<string, unknown> }): string[] =>
  ([] as string[]).concat((res.headers['set-cookie'] as string[] | undefined) ?? []);
const refreshCookie = (res: { headers: Record<string, unknown> }) =>
  cookiesOf(res).find((c) => c.startsWith('jantrik_rt='));

const refused = (res: { body: unknown }) =>
  expect(res.body).toEqual({ statusCode: 415, code: 'JSON_REQUIRED', message: expect.any(String) });

describe('the sign-in routes accept only JSON (login CSRF in every browser)', () => {
  let h: Harness;
  let tenantId: string;

  beforeAll(async () => {
    h = await createHarness();
    tenantId = (await createTenant(h)).id;
  });

  afterAll(async () => {
    await h.close();
  });

  /** The per-address counters a request that reached the guards or a handler would leave. */
  const addressCounters = (ip: string) =>
    h.redis.exists(`rl:req-ip:${ip}`, `rl:login-ip:${ip}`, `rl:otp-ip:${ip}`);

  describe.each(AUTH_WRITES)('POST %s', (path, body) => {
    it.each(NOT_JSON)('%s → 415 JSON_REQUIRED, before any guard or limit', async (_, shape) => {
      const ip = randomIp();
      const res = await shape(http(h).post(path).set('X-Forwarded-For', ip), body).expect(415);
      refused(res);
      expect(cookiesOf(res)).toEqual([]);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(await addressCounters(ip)).toBe(0);
    });
  });

  it('refused before the body parsers: a form over their size limit still gets 415, not 413', async () => {
    // Nest's urlencoded parser refuses a body over 100 KB with 413. Had it read this one first
    // (the rule mounted after the parsers), the answer would be 413.
    const big = `identifier=01700000000&password=${'x'.repeat(150_000)}`;
    for (const path of ['/auth/login', '/platform/auth/login']) {
      const res = await http(h)
        .post(path)
        .set('X-Forwarded-For', randomIp())
        .type('form')
        .send(big);
      expect(`${path} → ${res.status}`).toBe(`${path} → 415`);
      refused(res);
    }
  });

  it('the counters checked above do exist after a JSON request (the control)', async () => {
    const ip = randomIp();
    await http(h)
      .post('/auth/login')
      .set('X-Forwarded-For', ip)
      .send({ identifier: '01700000000', password: 'whatever-password', client: 'web' })
      .expect(401);
    expect(await addressCounters(ip)).toBe(2); // req-ip and login-ip
  });

  it('an old browser (no Fetch Metadata) posting a login form from another site signs nobody in', async () => {
    const { phone } = await addMember(h, tenantId, { roles: ['ADMIN'], password: PASSWORD });
    const form = `identifier=${encodeURIComponent(phone)}&password=${encodeURIComponent(PASSWORD)}`;
    // What a browser without Fetch Metadata sends for a form another site's page auto-submits.
    const fromElsewhere = { Origin: 'https://evil.example', Referer: 'https://evil.example/' };
    // Express matches paths without regard to case or a trailing slash: so does the rule.
    for (const path of ['/auth/login', '/AUTH/LOGIN', '/auth/login/', '/Auth/Login/']) {
      const res = await http(h)
        .post(path)
        .set(fromElsewhere)
        .set('X-Forwarded-For', randomIp())
        .type('form')
        .send(form)
        .expect(415);
      refused(res);
      expect(cookiesOf(res)).toEqual([]);
    }
    // A current browser marks it as another site's: plan C's rule answers first.
    const marked = await http(h)
      .post('/auth/login')
      .set(fromElsewhere)
      .set('Sec-Fetch-Site', 'cross-site')
      .set('X-Forwarded-For', randomIp())
      .type('form')
      .send(form)
      .expect(403);
    expect(marked.body.code).toBe('CROSS_SITE_REFUSED');
  });

  it('a password login that is not JSON signs nobody in and counts no failed attempt', async () => {
    const { phone } = await addMember(h, tenantId, { roles: ['ADMIN'], password: PASSWORD });
    for (const [, shape] of NOT_JSON) {
      const right = await shape(http(h).post('/auth/login').set('X-Forwarded-For', randomIp()), {
        identifier: phone,
        password: PASSWORD,
        client: 'web',
      }).expect(415);
      expect(cookiesOf(right)).toEqual([]);
      // More wrong passwords than the account may try in 15 minutes.
      for (let i = 0; i < 6; i++) {
        await shape(http(h).post('/auth/login').set('X-Forwarded-For', randomIp()), {
          identifier: phone,
          password: 'a wrong password',
          client: 'web',
        }).expect(415);
      }
    }
    expect(await h.redis.exists(`rl:login-id:${phone}`)).toBe(0);
    // The app's own login (JSON) goes through at once.
    const ok = await http(h)
      .post('/auth/login')
      .set('X-Forwarded-For', randomIp())
      .send({ identifier: phone, password: PASSWORD, client: 'web' })
      .expect(200);
    expect(refreshCookie(ok)).toBeDefined();
  });

  it('a code request that is not JSON sends no SMS and uses none of the phone’s limits', async () => {
    const { phone } = await addMember(h, tenantId);
    for (const [, shape] of NOT_JSON) {
      await shape(http(h).post('/auth/otp/request').set('X-Forwarded-For', randomIp()), {
        phone,
      }).expect(415);
    }
    await sleep(300); // an SMS that had been queued would have arrived by now
    expect(h.sms.sentTo(phone)).toEqual([]);
    expect(
      await h.redis.exists(
        `rl:otp-phone-cooldown:${phone}`,
        `rl:otp-phone-15m:${phone}`,
        `rl:otp-phone-day:${phone}`,
      ),
    ).toBe(0);
    // The app's own request (JSON) is sent at once: nothing before it touched the phone's limits.
    await http(h)
      .post('/auth/otp/request')
      .set('X-Forwarded-For', randomIp())
      .send({ phone })
      .expect(202);
    await waitForOtp(h, phone);
    expect(h.sms.sentTo(phone)).toHaveLength(1);
  });

  it('a code check that is not JSON counts no attempt and does not use the code', async () => {
    const { phone } = await addMember(h, tenantId, { roles: ['GUARDIAN'] });
    const ip = randomIp();
    await http(h).post('/auth/otp/request').set('X-Forwarded-For', ip).send({ phone }).expect(202);
    const code = await waitForOtp(h, phone);
    const wrong = code === '000000' ? '111111' : '000000';
    // More wrong codes than a code allows (the last one burns it), then the right one.
    for (let i = 0; i <= OTP_MAX_ATTEMPTS; i++) {
      for (const [, shape] of NOT_JSON) {
        await shape(http(h).post('/auth/otp/verify').set('X-Forwarded-For', ip), {
          phone,
          code: wrong,
          client: 'web',
        }).expect(415);
      }
    }
    for (const [, shape] of NOT_JSON) {
      const res = await shape(http(h).post('/auth/otp/verify').set('X-Forwarded-For', ip), {
        phone,
        code,
        client: 'web',
      }).expect(415);
      expect(cookiesOf(res)).toEqual([]);
    }
    expect(await h.redis.exists(`otp:${phone}:attempts`, `rl:login-ip:${ip}`)).toBe(0);
    // The code is still there and unused: the app signs in with it.
    const ok = await http(h)
      .post('/auth/otp/verify')
      .set('X-Forwarded-For', ip)
      .send({ phone, code, client: 'web' })
      .expect(200);
    expect(refreshCookie(ok)).toBeDefined();
  });

  it('a refresh that is not JSON rotates nothing and sets no cookie; JSON with no body works', async () => {
    const { phone, userId } = await addMember(h, tenantId);
    const ip = randomIp();
    await http(h).post('/auth/otp/request').set('X-Forwarded-For', ip).send({ phone }).expect(202);
    const code = await waitForOtp(h, phone);
    const login = await http(h)
      .post('/auth/otp/verify')
      .set('X-Forwarded-For', ip)
      .send({ phone, code, client: 'web' })
      .expect(200);
    const jar = refreshCookie(login)!.split(';')[0]!;
    const raw = jar.slice('jantrik_rt='.length);
    const rotatedAt = async () =>
      (
        await withContext(h.prisma, { userId }, (tx) =>
          tx.refreshToken.findUniqueOrThrow({ where: { tokenHash: sha256(raw) } }),
        )
      ).rotatedAt;

    for (const [, shape] of NOT_JSON) {
      // The web's way (the cookie and the client header) and the mobile way (the token in the body).
      for (const [headers, body] of [
        [{ Cookie: jar, 'X-Jantrik-Client': 'web' }, { client: 'web' }],
        [{}, { refreshToken: raw }],
      ] as const) {
        const res = await shape(
          http(h).post('/auth/refresh').set(headers).set('X-Forwarded-For', randomIp()),
          body,
        ).expect(415);
        expect(cookiesOf(res)).toEqual([]);
      }
    }
    expect(await rotatedAt()).toBeNull();

    // The web app's refresh: JSON, with or without a body.
    const ok = await http(h)
      .post('/auth/refresh')
      .set('Cookie', jar)
      .set('X-Jantrik-Client', 'web')
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', randomIp())
      .expect(200);
    expect(refreshCookie(ok)).toBeDefined();
    expect(await rotatedAt()).not.toBeNull();
  });

  it('a logout that is not JSON ends no session; JSON with no body does', async () => {
    const { phone, userId } = await addMember(h, tenantId);
    const { accessToken } = await otpLogin(h, phone);
    for (const [, shape] of NOT_JSON) {
      await shape(
        http(h).post('/auth/logout').set(bearer(accessToken)).set('X-Forwarded-For', randomIp()),
        { client: 'web' },
      ).expect(415);
    }
    // The guards never ran: no request was counted for the person.
    expect(await h.redis.exists(`rl:req-user:${userId}`)).toBe(0);
    await http(h).get('/auth/me').set(bearer(accessToken)).expect(200);

    await http(h)
      .post('/auth/logout')
      .set(bearer(accessToken))
      .set('Content-Type', 'application/json')
      .expect(204);
    await http(h).get('/auth/me').set(bearer(accessToken)).expect(401);
  });

  it('JSON is application/json in any letter case, with parameters; nothing else', async () => {
    const { phone } = await addMember(h, tenantId, { roles: ['ADMIN'], password: PASSWORD });
    const body = JSON.stringify({ identifier: phone, password: PASSWORD, client: 'web' });
    for (const type of ['application/json', 'Application/JSON; charset=UTF-8']) {
      const ok = await http(h)
        .post('/auth/login')
        .set('X-Forwarded-For', randomIp())
        .set('Content-Type', type)
        .send(body)
        .expect(200);
      expect(refreshCookie(ok)).toBeDefined();
    }
    // A JSON body under any other type. The body parser reads only up to the first `;`, so it
    // would take the last value for JSON; but it is not one well-formed media type, and a browser
    // may read such a value differently.
    for (const type of [
      'application/json-patch+json',
      'application/vnd.api+json',
      'text/json',
      'application/json, text/plain',
      'text/plain; application/json',
      'application/json; x=, text/plain',
    ]) {
      const res = await http(h)
        .post('/auth/login')
        .set('X-Forwarded-For', randomIp())
        .set('Content-Type', type)
        .send(body);
      expect(`${type} → ${res.status}`).toBe(`${type} → 415`);
      expect(cookiesOf(res)).toEqual([]);
    }
  });

  it('reads under /auth are not affected', async () => {
    const { phone } = await addMember(h, tenantId);
    const { accessToken } = await otpLogin(h, phone);
    await http(h).get('/auth/me').set(bearer(accessToken)).expect(200);
    await http(h)
      .get('/auth/memberships')
      .set(bearer(accessToken))
      .set('Content-Type', 'text/plain')
      .expect(200);
    await http(h).head('/auth/me').set(bearer(accessToken)).expect(200);
  });

  it("the platform's writes need JSON too; its reads do not", async () => {
    const owner = ownerClient();
    try {
      const admin = await createPlatformAdmin(owner);
      // Every other check of the platform's would pass: its origin, host and client header.
      for (const [, shape] of NOT_JSON) {
        const res = await shape(platform(h).post('/platform/auth/login').unset('Content-Type'), {
          identifier: admin.phone,
          password: admin.password,
        }).expect(415);
        refused(res);
      }
    } finally {
      await owner.$disconnect();
    }
    const cookie = await platformAdminCookie(h);
    await platform(h, cookie).get('/platform/auth/me').expect(200);
    const other = await createTenant(h);
    const suspend = await platform(h, cookie)
      .post(`/platform/institutes/${other.id}/suspend`)
      .type('form')
      .send('reason=a+form+from+elsewhere');
    expect(suspend.status).toBe(415);
    refused(suspend);
    // A body-less write, as the platform's web app sends it: JSON with no body.
    await platform(h, cookie).post('/platform/auth/logout').expect(204);
    await platform(h, cookie).get('/platform/auth/me').expect(401);
  });

  it('other routes are not affected (the gateway posts forms)', async () => {
    const res = await http(h)
      .post('/public/payments/sslcommerz/no-such-school/ipn')
      .type('form')
      .send({ tran_id: 'x' });
    expect(res.status).not.toBe(415);
  });
});
