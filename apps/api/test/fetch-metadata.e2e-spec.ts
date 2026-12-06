import {
  addMember,
  createHarness,
  createTenant,
  http,
  randomIp,
  randomPhone,
  waitForOtp,
  type Harness,
} from './support/harness.js';
import { createPlatformAdmin, ownerClient, platform, platformLogin } from './support/platform.js';

// Plan C, C6 (PC-5): /auth/* and /platform/* answer 403 CROSS_SITE_REFUSED when the browser says
// the request comes from another site (Sec-Fetch-Site: cross-site or same-site), before the rate
// limits and the database. No header passes (the mobile app, servers, old browsers, plain http on
// a LAN), and so do same-origin and none.

/** What a browser sends for a page elsewhere that auto-submits a plain form (login CSRF). */
const FORM_FROM_ELSEWHERE = {
  Origin: 'https://evil.example',
  'Sec-Fetch-Site': 'cross-site',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Dest': 'document',
};
const PASSWORD = 'correct horse battery staple';

const cookiesOf = (res: { headers: Record<string, unknown> }): string[] =>
  ([] as string[]).concat((res.headers['set-cookie'] as string[] | undefined) ?? []);

describe('Fetch Metadata on /auth and /platform (plan C, C6)', () => {
  let h: Harness;
  let tenantId: string;

  beforeAll(async () => {
    h = await createHarness();
    tenantId = (await createTenant(h)).id;
  });

  afterAll(async () => {
    await h.close();
  });

  describe.each(['cross-site', 'same-site'])('Sec-Fetch-Site: %s', (site) => {
    it.each([
      ['/auth/refresh', {}],
      ['/auth/login', { identifier: '01700000000', password: 'whatever-password' }],
      ['/auth/otp/request', { phone: '01700000000' }],
      ['/auth/otp/verify', { phone: '01700000000', code: '123456' }],
    ])('POST %s → 403 CROSS_SITE_REFUSED', async (path, body) => {
      const res = await http(h)
        .post(path)
        .set('Sec-Fetch-Site', site)
        .set('X-Forwarded-For', randomIp())
        .send(body)
        .expect(403);
      expect(res.body).toMatchObject({ statusCode: 403, code: 'CROSS_SITE_REFUSED' });
      expect(cookiesOf(res)).toEqual([]);
    });

    it('a platform route with every other check passing → 403 CROSS_SITE_REFUSED', async () => {
      const owner = ownerClient();
      try {
        const admin = await createPlatformAdmin(owner);
        const res = await platform(h)
          .post('/platform/auth/login')
          .set('Sec-Fetch-Site', site)
          .send({ identifier: admin.phone, password: admin.password })
          .expect(403);
        expect(res.body.code).toBe('CROSS_SITE_REFUSED');
        const { cookie } = await platformLogin(h, await createPlatformAdmin(owner));
        const me = await platform(h, cookie)
          .get('/platform/auth/me')
          .set('Sec-Fetch-Site', site)
          .expect(403);
        expect(me.body.code).toBe('CROSS_SITE_REFUSED');
      } finally {
        await owner.$disconnect();
      }
    });
  });

  it('answers as usual without the header, and with same-origin or none', async () => {
    for (const site of [undefined, 'same-origin', 'none']) {
      const send = (path: string, body: object) => {
        const req = http(h).post(path).set('X-Forwarded-For', randomIp());
        return (site ? req.set('Sec-Fetch-Site', site) : req).send(body);
      };
      await send('/auth/refresh', {}).expect(401);
      await send('/auth/login', {
        identifier: '01700000000',
        password: 'whatever-password',
      }).expect(401);
      // A phone of its own each time: one code a minute per phone.
      await send('/auth/otp/request', { phone: randomPhone() }).expect(202);
    }
  });

  it('login CSRF: a form posted from another site signs nobody in (password and code)', async () => {
    const { phone } = await addMember(h, tenantId, { roles: ['ADMIN'], password: PASSWORD });
    const login = await http(h)
      .post('/auth/login')
      .set(FORM_FROM_ELSEWHERE)
      .set('X-Forwarded-For', randomIp())
      .type('form')
      .send(`identifier=${encodeURIComponent(phone)}&password=${encodeURIComponent(PASSWORD)}`)
      .expect(403);
    expect(login.body.code).toBe('CROSS_SITE_REFUSED');
    expect(cookiesOf(login)).toEqual([]);
    // Express matches paths without regard to case: the guard does too.
    const upper = await http(h)
      .post('/AUTH/LOGIN')
      .set(FORM_FROM_ELSEWHERE)
      .set('X-Forwarded-For', randomIp())
      .type('form')
      .send(`identifier=${encodeURIComponent(phone)}&password=${encodeURIComponent(PASSWORD)}`);
    expect(upper.status).toBe(403);
    expect(cookiesOf(upper)).toEqual([]);

    const { phone: guardian } = await addMember(h, tenantId, { roles: ['GUARDIAN'] });
    const ip = randomIp();
    await http(h).post('/auth/otp/request').set('X-Forwarded-For', ip).send({ phone: guardian });
    const code = await waitForOtp(h, guardian);
    const verify = await http(h)
      .post('/auth/otp/verify')
      .set(FORM_FROM_ELSEWHERE)
      .set('X-Forwarded-For', ip)
      .type('form')
      .send(`phone=${encodeURIComponent(guardian)}&code=${code}`)
      .expect(403);
    expect(cookiesOf(verify)).toEqual([]);
    // Refused before the handler: the code was not used, so it still signs in from the app.
    const ok = await http(h)
      .post('/auth/otp/verify')
      .set('Sec-Fetch-Site', 'same-origin')
      .set('X-Forwarded-For', ip)
      .send({ phone: guardian, code })
      .expect(200);
    expect(cookiesOf(ok).some((c) => c.startsWith('jantrik_rt='))).toBe(true);
  });

  it('a code request posted from another site sends no SMS (it would cost Jantrik)', async () => {
    const { phone } = await addMember(h, tenantId);
    await http(h)
      .post('/auth/otp/request')
      .set(FORM_FROM_ELSEWHERE)
      .set('X-Forwarded-For', randomIp())
      .type('form')
      .send(`phone=${encodeURIComponent(phone)}`)
      .expect(403);
    // The same request from the app is sent at once: nothing before it touched the phone's limits.
    await http(h)
      .post('/auth/otp/request')
      .set('Sec-Fetch-Site', 'same-origin')
      .set('X-Forwarded-For', randomIp())
      .send({ phone })
      .expect(202);
    await waitForOtp(h, phone);
    expect(h.sms.sentTo(phone)).toHaveLength(1);
  });

  it('other routes are not affected (the public pages and the gateway are posted from elsewhere)', async () => {
    await http(h)
      .get('/health')
      .set('Sec-Fetch-Site', 'cross-site')
      .expect((res) => expect(res.body.code).not.toBe('CROSS_SITE_REFUSED'));
    const res = await http(h)
      .get('/public/verify/AAAAAAAAAAAAAAAAAAAAAAAAAA')
      .set('Sec-Fetch-Site', 'cross-site');
    expect(res.body.code).not.toBe('CROSS_SITE_REFUSED');
  });
});
