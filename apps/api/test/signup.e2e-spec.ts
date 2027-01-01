import { withContext, withTenant, type PrismaClient } from '@jantrik/db';
import {
  billingSubscriptionPayload,
  SIGNUP_TERMS_VERSION,
  type AuthResponse,
  type BillingView,
  type PlatformPackage,
} from '@jantrik/shared';
import { PhoneTokens } from '../src/admission/public/phone-token.js';
import { TURNSTILE_DUMMY_TOKEN, TurnstileVerifier } from '../src/admission/public/turnstile.js';
import { AuthService } from '../src/auth/auth.service.js';
import { findUserForLogin } from '../src/auth/login-lookup.js';
import { apiError } from '../src/common/api-error.js';
import { PlatformSystemService } from '../src/platform/platform-system.js';
import { SignupNightlyService } from '../src/signup/signup-nightly.js';
import { InstituteProvisioning } from '../src/tenancy/institute-provisioning.service.js';
import { FakeClock } from './support/clock.js';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  randomIp,
  randomPhone,
  type Harness,
} from './support/harness.js';
import { ownerClient, platform, platformAdminCookie } from './support/platform.js';

// A phone's next code after 1 s (60 by default): the shared budgets test asks several times.
vi.hoisted(() => {
  process.env['OTP_PER_PHONE_COOLDOWN_SEC'] = '1';
});

/**
 * Self-serve step 6a (docs/plans/self-serve-saas.md → "Part 2 as built: sign-up, the server side
 * (6a)"): the sign-up code, the sign-up token, the submit and its steps, the mode and the caps,
 * one trial per phone, the link names, the honeypot, the ticket and Turnstile, the nightly job.
 * Turnstile is the fake verifier, SMS the memory provider, the clock a FakeClock (the form's
 * ticket needs 15 s). signup_mode is set here on the database (CLOSED by default) and put back.
 */
describe('self-serve sign-up (6a)', () => {
  const clock = new FakeClock(new Date());
  let h: Harness;
  let owner: PrismaClient;
  let was: { mode: string; cap: number };

  const setSignup = async (mode: 'OPEN' | 'APPROVAL' | 'CLOSED', cap = 1000) => {
    await owner.$executeRaw`
      UPDATE platform_settings SET signup_mode = ${mode}::signup_mode, signup_daily_cap = ${cap}
      WHERE id = 1`;
  };
  const slug = () => `su-${Math.random().toString(36).slice(2, 10)}`;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const askCode = (
    phone: string,
    ip = randomIp(),
    turnstileToken = TURNSTILE_DUMMY_TOKEN,
    extra: Record<string, unknown> = {},
  ) =>
    http(h)
      .post('/public/signup/otp')
      .set('X-Forwarded-For', ip)
      .send({ phone, turnstileToken, ...extra });
  const lastCode = (phone: string, before: number) =>
    vi.waitFor(
      () => {
        const texts = h.sms.sentTo(phone);
        if (texts.length <= before) throw new Error('no code yet');
        return /(\d{6})/.exec(texts.at(-1)!)![1]!;
      },
      { timeout: 15_000, interval: 50 },
    );
  const verify = (phone: string, code: string, ip = randomIp()) =>
    http(h).post('/public/signup/otp/verify').set('X-Forwarded-For', ip).send({ phone, code });
  /** A proven phone: a code, read from the outbox, checked; the form's ticket 20 s old. */
  const prove = async (phone = randomPhone()) => {
    const before = h.sms.sentTo(phone).length;
    await askCode(phone).expect(202);
    const res = await verify(phone, await lastCode(phone, before)).expect(200);
    clock.advance(20_000);
    return {
      phone,
      token: res.body.signupToken as string,
      ticket: res.body.formTicket as string,
    };
  };
  const form = (over: Record<string, unknown> = {}) => ({
    ownerName: 'Rahima Khatun',
    instituteNameBn: 'আলোর পথ স্কুল',
    instituteNameEn: 'Alor Poth School',
    instituteTypeKey: 'NCTB_SCHOOL_BN',
    slug: slug(),
    modules: ['FEES', 'ATTENDANCE'],
    studentCount: 120,
    termsVersion: SIGNUP_TERMS_VERSION,
    ...over,
  });
  const body = (
    p: { ticket: string },
    over: Record<string, unknown> = {},
    extra: Record<string, unknown> = {},
  ) => ({
    ...form(over),
    turnstileToken: TURNSTILE_DUMMY_TOKEN,
    formTicket: p.ticket,
    website: '',
    ...extra,
  });
  const submit = (token: string | null, payload: object, ip = randomIp()) => {
    const req = http(h).post('/public/signup/submit').set('X-Forwarded-For', ip);
    return (token === null ? req : req.set('X-Signup-Token', token)).send(payload);
  };
  /** The request of a link name, as stored (the owner role: no login reads the table). */
  const requestOf = async (s: string) => {
    const [row] = await owner.$queryRaw<
      {
        id: string;
        state: string;
        phone: string | null;
        attempts: number;
        last_error: string | null;
        queued_reason: string | null;
        institute_id: string | null;
        modules: string[];
      }[]
    >`SELECT id::text, state::text, phone, attempts, last_error, queued_reason,
             institute_id::text, modules::text[]
      FROM signup_requests WHERE slug = ${s} ORDER BY created_at DESC LIMIT 1`;
    return row;
  };
  /** As the nightly job would find it: untouched for 16 minutes. */
  const stale = (s: string) =>
    owner.$executeRaw`
      UPDATE signup_requests SET updated_at = now() - interval '16 minutes' WHERE slug = ${s}`;
  /** The institute as the owner role reads it in its own context. */
  const instituteOf = (tenantId: string) =>
    withTenant(owner, tenantId, async (tx) => {
      const [t] = await tx.$queryRaw<
        {
          name: string;
          slug: string;
          status: string;
          origin: string;
          plan_name: string | null;
          trial: string | null;
          sms: number | null;
        }[]
      >`SELECT t.name, t.slug, t.status::text, t.origin::text, s.plan_name,
               s.trial_ends_on::text AS trial, s.sms_daily_cap AS sms
        FROM tenants t LEFT JOIN tenant_subscriptions s ON s.tenant_id = t.id
        WHERE t.id = ${tenantId}::uuid`;
      const modules = await tx.tenantModule.findMany({
        where: { tenantId, enabled: true },
        orderBy: { moduleKey: 'asc' },
        select: { moduleKey: true },
      });
      const owners = await tx.$queryRaw<{ phone: string; status: string }[]>`
        SELECT u.phone, m.status::text FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.tenant_id = ${tenantId}::uuid AND m.role = 'OWNER'`;
      const profile = await tx.instituteProfile.findFirst({
        where: { tenantId },
        select: { nameBn: true, nameEn: true },
      });
      const wizard = await tx.onboardingProgress.count({ where: { tenantId } });
      return { ...t, modules: modules.map((m) => m.moduleKey).sort(), owners, profile, wizard };
    });
  const todayPlus = async (days: number) => {
    const [row] = await owner.$queryRaw<{ d: string }[]>`
      SELECT (((now() AT TIME ZONE 'Asia/Dhaka')::date) + ${days}::int)::text AS d`;
    return row!.d;
  };
  /** The sessions of the person with this phone, counted in their own context (as RLS lets). */
  const sessionsOf = async (phone: string) => {
    const user = await findUserForLogin(h.prisma, { phone });
    if (!user) return 0;
    return withContext(h.prisma, { userId: user.id }, (tx) =>
      tx.session.count({ where: { userId: user.id } }),
    );
  };
  const trialSettings = async () => {
    const [row] = await owner.$queryRaw<{ days: number; cap: number }[]>`
      SELECT trial_days AS days, trial_sms_daily_cap AS cap FROM platform_settings WHERE id = 1`;
    return row!;
  };

  beforeAll(async () => {
    h = await createHarness({ clock });
    owner = ownerClient();
    const [settings] = await owner.$queryRaw<{ mode: string; cap: number }[]>`
      SELECT signup_mode::text AS mode, signup_daily_cap AS cap FROM platform_settings WHERE id = 1`;
    was = settings!;
    await setSignup('OPEN');
  });
  afterAll(async () => {
    await owner.$executeRaw`
      UPDATE platform_settings
      SET signup_mode = ${was.mode}::signup_mode, signup_daily_cap = ${was.cap} WHERE id = 1`;
    await owner.$disconnect();
    await h.close();
  });
  afterEach(() => vi.restoreAllMocks());

  it('OPEN: a code, a token, the form; the institute is a self-serve TRIAL with the picked modules, its owner ACTIVE and signed in', async () => {
    const phone = randomPhone();
    const before = h.sms.sentTo(phone).length;
    await askCode(phone, randomIp(), TURNSTILE_DUMMY_TOKEN, { locale: 'en' })
      .expect(202)
      .expect({ expiresIn: 300 });
    const code = await lastCode(phone, before);
    expect(h.sms.sentTo(phone).at(-1)).toBe(
      `Your Jantrik sign-up code is ${code}. It expires in 5 minutes. Do not share it.`,
    );
    const proven = await verify(phone, code).expect(200);
    expect(proven.headers['cache-control']).toBe('no-store');
    expect(proven.body).toEqual({
      signupToken: expect.any(String),
      expiresIn: 1800,
      formTicket: expect.any(String),
    });
    clock.advance(20_000);
    const s = slug();
    const res = await submit(
      proven.body.signupToken,
      body({ ticket: proven.body.formTicket }, { slug: s, modules: ['FEES', 'LIBRARY'] }),
    ).expect(201);
    expect(res.body).toMatchObject({
      outcome: 'CREATED',
      next: '/setup/welcome',
      accessToken: expect.any(String),
      tenant: { slug: s },
      roles: ['OWNER'],
      user: { name: 'Rahima Khatun' },
    });
    // The web client: the refresh token as the cookie only.
    expect(res.body.refreshToken).toBeUndefined();
    expect(String(res.headers['set-cookie'])).toMatch(/jantrik_rt=.+HttpOnly/);
    const tenantId = (res.body as AuthResponse).tenant!.id;
    const me = await http(h).get('/auth/me').set(bearer(res.body.accessToken)).expect(200);
    expect(me.body.tenant.id).toBe(tenantId);

    const trial = await trialSettings();
    expect(await instituteOf(tenantId)).toEqual({
      name: 'আলোর পথ স্কুল',
      slug: s,
      status: 'TRIAL',
      origin: 'SELF_SERVE',
      plan_name: null,
      trial: await todayPlus(trial.days),
      // 4a's trial SMS ceiling, through the registration.
      sms: trial.cap,
      // The picked ones and CORE; nothing else.
      modules: ['CORE', 'FEES', 'LIBRARY'],
      owners: [{ phone, status: 'ACTIVE' }],
      profile: { nameBn: 'আলোর পথ স্কুল', nameEn: 'Alor Poth School' },
      wizard: 1,
    });
    expect(await requestOf(s)).toMatchObject({
      state: 'COMPLETED',
      phone: null,
      institute_id: tenantId,
      modules: ['CORE', 'FEES', 'LIBRARY'],
    });
    // The token again, or a new code: the phone owns an institute now.
    await submit(proven.body.signupToken, body({ ticket: proven.body.formTicket }))
      .expect(409)
      .expect((r) => expect(r.body.code).toBe('SIGNUP_SIGN_IN_INSTEAD'));
    const again = h.sms.sentTo(phone).length;
    await sleep(1_100);
    await askCode(phone).expect(202);
    await verify(phone, await lastCode(phone, again))
      .expect(409)
      .expect((r) => expect(r.body.code).toBe('SIGNUP_SIGN_IN_INSTEAD'));
  });

  it('CLOSED: no code and no submit, with a clear code; nothing is sent', async () => {
    const p = await prove();
    await setSignup('CLOSED');
    try {
      const phone = randomPhone();
      await askCode(phone)
        .expect(403)
        .expect((r) => expect(r.body.code).toBe('SIGNUP_CLOSED'));
      expect(h.sms.sentTo(phone)).toEqual([]);
      const s = slug();
      await submit(p.token, body(p, { slug: s }))
        .expect(403)
        .expect((r) => expect(r.body.code).toBe('SIGNUP_CLOSED'));
      expect(await requestOf(s)).toBeUndefined();
    } finally {
      await setSignup('OPEN');
    }
    // A code sent while open is not checked once closed (review round 1): no token, no ticket.
    const later = randomPhone();
    const before = h.sms.sentTo(later).length;
    await askCode(later).expect(202);
    const code = await lastCode(later, before);
    await setSignup('CLOSED');
    try {
      await verify(later, code)
        .expect(403)
        .expect((r) => {
          expect(r.body.code).toBe('SIGNUP_CLOSED');
          expect(r.body.signupToken).toBeUndefined();
        });
    } finally {
      await setSignup('OPEN');
    }
  });

  it('APPROVAL: the proven request waits, nothing is made and nobody signed in; its link name is held', async () => {
    const p = await prove();
    const s = slug();
    await setSignup('APPROVAL');
    try {
      const res = await submit(p.token, body(p, { slug: s })).expect(202);
      expect(res.body).toEqual({ outcome: 'PENDING_APPROVAL' });
      expect(res.headers['set-cookie']).toBeUndefined();
      // Again: still waiting, nothing new.
      await submit(p.token, body(p, { slug: slug() }))
        .expect(202)
        .expect({ outcome: 'PENDING_APPROVAL' });
    } finally {
      await setSignup('OPEN');
    }
    expect(await requestOf(s)).toMatchObject({
      state: 'PENDING_APPROVAL',
      phone: p.phone,
      queued_reason: 'APPROVAL_MODE',
      institute_id: null,
    });
    // Another phone cannot take the held name.
    const other = await prove();
    await submit(other.token, body(other, { slug: s }))
      .expect(409)
      .expect((r) => expect(r.body.code).toBe('SLUG_TAKEN'));
  });

  it('caps: the 4th sign-up from one address today, and past the daily cap, wait for approval', async () => {
    const ip = randomIp();
    for (let i = 0; i < 3; i += 1) {
      const p = await prove();
      await submit(p.token, body(p), ip).expect(201);
    }
    const fourth = await prove();
    const s4 = slug();
    await submit(fourth.token, body(fourth, { slug: s4 }), ip)
      .expect(202)
      .expect({ outcome: 'PENDING_APPROVAL' });
    expect(await requestOf(s4)).toMatchObject({ queued_reason: 'ADDRESS_CAP' });
    // The day's cap: as many as went through today already.
    const [n] = await owner.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM signup_requests
      WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Dhaka') AT TIME ZONE 'Asia/Dhaka'
        AND queued_reason IS NULL`;
    await setSignup('OPEN', Math.min(n!.n, 1000));
    try {
      const p = await prove();
      const s = slug();
      await submit(p.token, body(p, { slug: s }))
        .expect(202)
        .expect({ outcome: 'PENDING_APPROVAL' });
      expect(await requestOf(s)).toMatchObject({ queued_reason: 'DAILY_CAP' });
    } finally {
      await setSignup('OPEN');
    }
  });

  it('one self-serve trial per phone: a phone that owns an institute is told to sign in instead', async () => {
    const t = await createTenant(h);
    const { phone } = await addMember(h, t.id, { roles: ['OWNER'] });
    // The code's answer says nothing about the phone.
    const before = h.sms.sentTo(phone).length;
    await askCode(phone).expect(202).expect({ expiresIn: 300 });
    await verify(phone, await lastCode(phone, before))
      .expect(409)
      .expect((r) => expect(r.body.code).toBe('SIGNUP_SIGN_IN_INSTEAD'));
    // Proven first, an owner by the time of the submit: refused there too, nothing written.
    const p = await prove();
    await addMember(h, t.id, { phone: p.phone, roles: ['OWNER'] });
    const s = slug();
    await submit(p.token, body(p, { slug: s }))
      .expect(409)
      .expect((r) => expect(r.body.code).toBe('SIGNUP_SIGN_IN_INSTEAD'));
    expect(await requestOf(s)).toBeUndefined();
    // Staff of another institute (not its owner) may sign up. They had an account before this
    // sign-up, so it signs nobody in (review round 1, A3): the institute is made, and they sign
    // in as they always do, with a login code (or their password). No session, no cookie.
    const teacher = await addMember(h, t.id, { roles: ['TEACHER'] });
    for (const client of ['web', 'mobile'] as const) {
      const phone = client === 'web' ? teacher.phone : (await addMember(h, t.id)).phone;
      const q = await prove(phone);
      const ts = slug();
      const res = await submit(q.token, body(q, { slug: ts }, { client })).expect(201);
      expect(res.body).toEqual({
        outcome: 'CREATED_SIGN_IN',
        next: '/login',
        tenant: { slug: ts },
      });
      expect(res.headers['set-cookie']).toBeUndefined();
      expect(await sessionsOf(phone)).toBe(0);
      const made = await requestOf(ts);
      expect(made).toMatchObject({ state: 'COMPLETED' });
      expect(await instituteOf(made!.institute_id!)).toMatchObject({
        status: 'TRIAL',
        owners: [{ phone, status: 'ACTIVE' }],
      });
      // The same token again: the phone owns an institute now.
      await submit(q.token, body(q))
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('SIGNUP_SIGN_IN_INSTEAD'));
    }
    await sleep(1_100); // the phone's code cooldown (1 s here)
    expect((await otpLogin(h, teacher.phone)).accessToken).toEqual(expect.any(String));
    expect(await sessionsOf(teacher.phone)).toBe(1);
  });

  it('names: a control, direction or invisible character is refused (422), never a 500 (A2)', async () => {
    const p = await prove();
    for (const over of [
      { instituteNameEn: 'Alor\u0000Poth' },
      { ownerName: 'Rahima\n\u0007Khatun' },
      { instituteNameEn: 'Alor \u202EPoth School' },
      { instituteNameBn: '\u200B\u200B\u200B' },
      { ownerName: '\u2066Rahima\u2069' },
      { instituteNameBn: '১২৩৪' },
    ]) {
      const res = await submit(p.token, body(p, over));
      expect([res.status, res.body.code], JSON.stringify(over)).toEqual([422, 'SIGNUP_INVALID']);
    }
    // ZWJ and ZWNJ are Bangla's own: kept. Runs of spaces become one.
    const s = slug();
    await submit(
      p.token,
      body(p, {
        slug: s,
        ownerName: '  Rahima   Khatun ',
        instituteNameBn: 'র\u200D্যাব\u200Cস্কুল',
      }),
    ).expect(201);
    const r = await requestOf(s);
    expect(await instituteOf(r!.institute_id!)).toMatchObject({
      name: 'র\u200D্যাব\u200Cস্কুল',
    });
  });

  it('the form: reserved, malformed and taken link names, an unknown type, bad or CORE modules, old Terms; CORE is always on', async () => {
    const p = await prove();
    const taken = await createTenant(h);
    for (const [over, status, code] of [
      [{ slug: 'admin' }, 422, 'SIGNUP_INVALID'],
      [{ slug: 'Bad_Name' }, 422, 'SIGNUP_INVALID'],
      [{ slug: taken.slug }, 409, 'SLUG_TAKEN'],
      [{ modules: ['TELEPORT'] }, 422, 'SIGNUP_INVALID'],
      [{ modules: ['CORE', 'FEES'] }, 422, 'SIGNUP_INVALID'],
      [{ termsVersion: '2020-01-01' }, 422, 'SIGNUP_INVALID'],
      [{ instituteTypeKey: 'NO_SUCH_TYPE' }, 422, 'UNKNOWN_INSTITUTE_TYPE'],
      [{ trialDays: 60 }, 422, 'SIGNUP_INVALID'],
    ] as const) {
      const res = await submit(p.token, body(p, over));
      expect([res.status, res.body.code], JSON.stringify(over)).toEqual([status, code]);
    }
    // No module picked: CORE alone, on.
    const res = await submit(p.token, body(p, { modules: [] })).expect(201);
    expect((await instituteOf(res.body.tenant.id)).modules).toEqual(['CORE']);
  });

  it('the honeypot, the ticket window and Turnstile fail closed; JSON only, never from another site', async () => {
    const phone = randomPhone();
    const before = h.sms.sentTo(phone).length;
    await askCode(phone).expect(202);
    const fresh = await verify(phone, await lastCode(phone, before)).expect(200);
    const p = { token: fresh.body.signupToken as string, ticket: fresh.body.formTicket as string };
    // Too soon (the form's ticket is under 15 s old).
    await submit(p.token, body(p))
      .expect(422)
      .expect((r) => expect(r.body.code).toBe('SIGNUP_REJECTED'));
    clock.advance(20_000);
    await submit(p.token, body(p, {}, { website: 'http://spam.example' }))
      .expect(422)
      .expect((r) => expect(r.body.code).toBe('SIGNUP_REJECTED'));
    const other = await prove();
    await submit(p.token, body(other))
      .expect(422)
      .expect((r) => expect(r.body.code).toBe('SIGNUP_REJECTED'));
    await submit(p.token, body(p, {}, { turnstileToken: 'fail' }))
      .expect(403)
      .expect((r) => expect(r.body.code).toBe('TURNSTILE_FAILED'));
    await submit(p.token, body(p, {}, { turnstileToken: 'down' }))
      .expect(503)
      .expect((r) => expect(r.body.code).toBe('TURNSTILE_UNAVAILABLE'));
    // Too old: a ticket past 2 h with a fresh token.
    const old = await prove();
    await sleep(1_100);
    clock.advance(2 * 3600_000);
    try {
      const renewed = await prove(old.phone);
      await submit(renewed.token, body(old))
        .expect(422)
        .expect((r) => expect(r.body.code).toBe('SIGNUP_REJECTED'));
    } finally {
      // The other tests' institutes are made in today's year.
      clock.set(new Date());
    }
    // The code: Turnstile first, nothing sent when it fails or cannot answer.
    const quiet = randomPhone();
    await askCode(quiet, randomIp(), 'fail')
      .expect(403)
      .expect((r) => expect(r.body.code).toBe('TURNSTILE_FAILED'));
    await askCode(quiet, randomIp(), 'down').expect(503);
    expect(h.sms.sentTo(quiet)).toEqual([]);
    // JSON only (415), and refused from another site (403), before anything else.
    await http(h)
      .post('/public/signup/otp')
      .set('Content-Type', 'text/plain')
      .send(`phone=${quiet}`)
      .expect(415);
    await http(h)
      .post('/public/signup/otp')
      .set('Sec-Fetch-Site', 'cross-site')
      .send({ phone: quiet, turnstileToken: TURNSTILE_DUMMY_TOKEN })
      .expect(403)
      .expect((r) => expect(r.body.code).toBe('CROSS_SITE_REFUSED'));
    expect(h.sms.sentTo(quiet)).toEqual([]);
  });

  it('per address, 10 code requests an hour, counted before Turnstile', async () => {
    const ip = randomIp();
    for (let i = 0; i < 10; i += 1) await askCode(randomPhone(), ip, 'fail').expect(403);
    await askCode(randomPhone(), ip, 'fail').expect(429);
    await askCode(randomPhone(), ip).expect(429);
  });

  it('a sign-up code never signs in, and a login code never proves a sign-up', async () => {
    const t = await createTenant(h);
    const { phone } = await addMember(h, t.id, { roles: ['TEACHER'] });
    const ip = randomIp();
    let before = h.sms.sentTo(phone).length;
    await askCode(phone).expect(202);
    const signupCode = await lastCode(phone, before);
    await http(h)
      .post('/auth/otp/verify')
      .set('X-Forwarded-For', ip)
      .send({ phone, code: signupCode, client: 'mobile' })
      .expect(401);
    before = h.sms.sentTo(phone).length;
    await http(h).post('/auth/otp/request').set('X-Forwarded-For', ip).send({ phone }).expect(202);
    const loginCode = await lastCode(phone, before);
    await verify(phone, loginCode)
      .expect(422)
      .expect((r) => expect(r.body.code).toBe('SIGNUP_CODE_INVALID'));
    // Each still works for its own purpose.
    await verify(phone, signupCode).expect(200);
    await http(h)
      .post('/auth/otp/verify')
      .set('X-Forwarded-For', ip)
      .send({ phone, code: loginCode, client: 'mobile' })
      .expect(200);
  });

  it("the phone's caps are shared with the login code, and a refused sign-up code spends nothing", async () => {
    const phone = randomPhone();
    // Three login codes (no account: none is sent, each is counted) and two sign-up codes.
    for (let i = 0; i < 3; i += 1) {
      await http(h).post('/auth/otp/request').set('X-Forwarded-For', randomIp()).send({ phone });
      await sleep(1_100);
    }
    for (let i = 0; i < 2; i += 1) {
      await askCode(phone).expect(202);
      await sleep(1_100);
    }
    expect(h.sms.sentTo(phone)).toHaveLength(2);
    await askCode(phone).expect(429);
    expect(h.sms.sentTo(phone)).toHaveLength(2);
    expect(await h.redis.get(`rl:otp-phone-15m:${phone}`)).toBe('5');
  });

  it('the sign-up token is no other token, and no other token is a sign-up token', async () => {
    const p = await prove();
    // Not an access token, not a refresh token.
    await http(h).get('/auth/me').set(bearer(p.token)).expect(401);
    const refreshed = await http(h)
      .post('/auth/refresh')
      .set('X-Forwarded-For', randomIp())
      .send({ refreshToken: p.token });
    expect([400, 401]).toContain(refreshed.status);
    // An access token, an admission phone token, nothing: refused at the submit.
    const t = await createTenant(h);
    const member = await addMember(h, t.id, { roles: ['TEACHER'] });
    const login = await otpLogin(h, member.phone);
    const admission = h.app.get(PhoneTokens).sign(t.id, p.phone, 'form');
    for (const token of [login.accessToken, login.refreshToken!, admission, null]) {
      await submit(token, body(p))
        .expect(401)
        .expect((r) => expect(r.body.code).toBe('SIGNUP_TOKEN_INVALID'));
    }
  });

  it('a failure after each step: the same token goes on from where it stopped, or the nightly job finishes it', async () => {
    const provisioning = h.app.get(InstituteProvisioning);
    const system = h.app.get(PlatformSystemService);
    const nightly = h.app.get(SignupNightlyService);

    // 1. Written, the person not yet: a retry with the same token resumes it and signs in.
    const a = await prove();
    const sa = slug();
    vi.spyOn(provisioning, 'findOrCreateOwner').mockRejectedValueOnce(new Error('boom'));
    await submit(a.token, body(a, { slug: sa }))
      .expect(503)
      .expect((r) => expect(r.body.code).toBe('SIGNUP_UNFINISHED'));
    expect(await requestOf(sa)).toMatchObject({
      state: 'RECEIVED',
      attempts: 1,
      last_error: 'INTERNAL',
    });
    // The retry's form may differ: the request's own values are made.
    const resumed = await submit(a.token, body(a, { slug: slug() })).expect(201);
    expect(resumed.body.tenant.slug).toBe(sa);
    expect(await requestOf(sa)).toMatchObject({ state: 'COMPLETED', phone: null });

    // 2. The person found, the institute not made: the nightly job makes it.
    const b = await prove();
    const sb = slug();
    vi.spyOn(provisioning, 'create').mockRejectedValueOnce(new Error('boom'));
    await submit(b.token, body(b, { slug: sb })).expect(503);
    expect(await requestOf(sb)).toMatchObject({ state: 'USER_READY', attempts: 1 });

    // 3. The institute made, its trial not registered: the nightly job registers it.
    const c = await prove();
    const sc = slug();
    vi.spyOn(system, 'registerInstitute').mockRejectedValueOnce(new Error('boom'));
    await submit(c.token, body(c, { slug: sc })).expect(503);
    const cr = await requestOf(sc);
    expect(cr).toMatchObject({ state: 'INSTITUTE_READY', attempts: 1 });
    // Self-serve from its insert (no origin flip later), with no plan until it is registered.
    expect(await instituteOf(cr!.institute_id!)).toMatchObject({
      origin: 'SELF_SERVE',
      status: 'TRIAL',
      trial: null,
      owners: [{ phone: c.phone, status: 'ACTIVE' }],
    });

    // Its owner may sign in meanwhile (the membership is ACTIVE): the self-serve institute with no
    // plan row yet sends no SMS until its trial is registered (the security review of 6a,
    // finding 2).
    const early = await otpLogin(h, c.phone);
    expect(early.tenant?.id).toBe(cr!.institute_id);
    const capped = await http(h).get('/attendance/settings').set(bearer(early.accessToken));
    expect(capped.status).toBe(200);
    expect(capped.body).toMatchObject({ platformSmsCap: 0, effectiveDailySmsCap: 0 });
    // Nor does a plan chosen on /billing meanwhile lift that (the security review of 6a, finding
    // 3): the choice waits for the registration, which writes the trial's ceiling. The offer is on
    // sale here (a package of this test's, off sale again after).
    clock.set(new Date());
    const admin = platform(h, await platformAdminCookie(h));
    const pkg = (
      await admin
        .post('/platform/packages')
        .send({
          nameBn: 'সাইন-আপ পরীক্ষা',
          nameEn: `Signup ${slug()}`,
          modules: ['ATTENDANCE'],
          bands: [{ upToStudents: null, pricePaisa: 50_000 }],
          onSale: true,
        })
        .expect(201)
    ).body as PlatformPackage;
    try {
      const v = (await http(h).get('/billing').set(bearer(early.accessToken)).expect(200))
        .body as BillingView;
      const chosen = await http(h)
        .put('/billing/subscription')
        .set(bearer(early.accessToken))
        .send(
          billingSubscriptionPayload({
            packageId: pkg.id,
            modules: [],
            version: v.version,
            offerVersion: v.offer?.version ?? '0'.repeat(32),
          }),
        );
      expect({ status: chosen.status, code: chosen.body.code }).toEqual({
        status: 409,
        code: 'BILLING_CLOSED',
      });
    } finally {
      await admin
        .put(`/platform/packages/${pkg.id}`)
        .send({
          nameBn: pkg.nameBn,
          nameEn: pkg.nameEn,
          modules: pkg.modules,
          bands: pkg.bands,
          onSale: false,
          updatedAt: pkg.updatedAt,
        })
        .expect(200);
    }
    const still = await http(h).get('/attendance/settings').set(bearer(early.accessToken));
    expect(still.body.platformSmsCap).not.toBeNull();
    expect(still.body).toMatchObject({ platformSmsCap: 0, effectiveDailySmsCap: 0 });
    expect(await instituteOf(cr!.institute_id!)).toMatchObject({ status: 'TRIAL', trial: null });
    await sleep(1_100); // the phone's login code cooldown (1 s here) before its next sign-in

    // Not yet: a submit may still be running for 15 minutes.
    await nightly.run();
    expect((await requestOf(sb))!.state).toBe('USER_READY');
    await stale(sb);
    await stale(sc);
    const run = await nightly.run();
    expect(run.finished).toBeGreaterThanOrEqual(2);
    const trial = await trialSettings();
    for (const [s, p] of [
      [sb, b],
      [sc, c],
    ] as const) {
      const r = await requestOf(s);
      expect(r).toMatchObject({ state: 'COMPLETED', phone: null });
      expect(await instituteOf(r!.institute_id!)).toMatchObject({
        slug: s,
        status: 'TRIAL',
        origin: 'SELF_SERVE',
        trial: await todayPlus(trial.days),
        owners: [{ phone: p.phone, status: 'ACTIVE' }],
      });
      // The owner signs in as anyone does, into the new institute.
      const signedIn = await otpLogin(h, p.phone);
      expect(signedIn.tenant?.id).toBe(r!.institute_id);
    }

    // 4. Registered, the sign-in failed: the institute is whole; the owner signs in later.
    const d = await prove();
    const sd = slug();
    vi.spyOn(h.app.get(AuthService), 'loginAfterSignup').mockRejectedValueOnce(new Error('boom'));
    await submit(d.token, body(d, { slug: sd })).expect(500);
    expect(await requestOf(sd)).toMatchObject({ state: 'COMPLETED' });
    expect((await otpLogin(h, d.phone)).roles).toEqual(['OWNER']);
  });

  it('a link name lost meanwhile abandons the request; the person sends the form again; the nightly job deletes it 90 days on', async () => {
    const provisioning = h.app.get(InstituteProvisioning);
    const p = await prove();
    const lost = slug();
    vi.spyOn(provisioning, 'create').mockRejectedValueOnce(
      apiError(409, 'SLUG_TAKEN', 'Another institute already uses this name in links'),
    );
    await submit(p.token, body(p, { slug: lost }))
      .expect(409)
      .expect((r) => expect(r.body.code).toBe('SLUG_TAKEN'));
    expect(await requestOf(lost)).toMatchObject({
      state: 'ABANDONED',
      phone: null,
      last_error: 'SLUG_TAKEN',
    });
    await submit(p.token, body(p)).expect(201);
    await owner.$executeRaw`
      UPDATE signup_requests SET updated_at = now() - interval '91 days' WHERE slug = ${lost}`;
    const run = await h.app.get(SignupNightlyService).run();
    expect(run.deleted).toBeGreaterThanOrEqual(1);
    expect(await requestOf(lost)).toBeUndefined();
  });

  it('a retry after the institute was made resumes it: its own sign-up is not "an institute already" (A4)', async () => {
    const system = h.app.get(PlatformSystemService);
    const c = await prove();
    const s = slug();
    vi.spyOn(system, 'registerInstitute').mockRejectedValueOnce(new Error('boom'));
    await submit(c.token, body(c, { slug: s }))
      .expect(503)
      .expect((r) => expect(r.body.code).toBe('SIGNUP_UNFINISHED'));
    expect(await requestOf(s)).toMatchObject({ state: 'INSTITUTE_READY' });
    // A new code for the phone is checked too (its token is another way back).
    const before = h.sms.sentTo(c.phone).length;
    await sleep(1_100);
    await askCode(c.phone).expect(202);
    await verify(c.phone, await lastCode(c.phone, before)).expect(200);
    // The same token finishes it and signs its owner in.
    const res = await submit(c.token, body(c, { slug: slug() })).expect(201);
    expect(res.body).toMatchObject({ outcome: 'CREATED', tenant: { slug: s }, roles: ['OWNER'] });
    const r = await requestOf(s);
    expect(r).toMatchObject({ state: 'COMPLETED', phone: null });
    expect(await instituteOf(r!.institute_id!)).toMatchObject({
      trial: await todayPlus((await trialSettings()).days),
    });
    expect(await sessionsOf(c.phone)).toBe(1);
    // Done now: the phone owns an institute.
    await submit(c.token, body(c))
      .expect(409)
      .expect((r2) => expect(r2.body.code).toBe('SIGNUP_SIGN_IN_INSTEAD'));
  });

  it('a teacher whose sign-up stopped after the person step is still not signed in on the retry (review round 2, M14)', async () => {
    const system = h.app.get(PlatformSystemService);
    const t = await createTenant(h);
    const teacher = await addMember(h, t.id, { roles: ['TEACHER'] });
    const q = await prove(teacher.phone);
    const s = slug();
    vi.spyOn(system, 'registerInstitute').mockRejectedValueOnce(new Error('boom'));
    await submit(q.token, body(q, { slug: s }))
      .expect(503)
      .expect((r) => expect(r.body.code).toBe('SIGNUP_UNFINISHED'));
    expect(await requestOf(s)).toMatchObject({ state: 'INSTITUTE_READY' });
    // The retry starts after the person's step: what that step recorded still decides.
    const res = await submit(q.token, body(q, { slug: s })).expect(201);
    expect(res.body).toEqual({ outcome: 'CREATED_SIGN_IN', next: '/login', tenant: { slug: s } });
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(await sessionsOf(teacher.phone)).toBe(0);
    expect(await requestOf(s)).toMatchObject({ state: 'COMPLETED' });
  });

  it('Turnstile is asked for the step it guards: signup-otp, then signup-submit (A-M5)', async () => {
    const asked = vi.spyOn(TurnstileVerifier.prototype, 'verify');
    const p = await prove();
    await submit(p.token, body(p)).expect(201);
    expect(asked.mock.calls.map((c) => c[2])).toEqual(['signup-otp', 'signup-submit']);
  });

  it('four submits at once with one token: one institute, one 201, one session (A-M8)', async () => {
    const p = await prove();
    const s = slug();
    const all = await Promise.all([0, 1, 2, 3].map(() => submit(p.token, body(p, { slug: s }))));
    const statuses = all.map((r) => r.status);
    expect(
      statuses.filter((x) => x === 201),
      JSON.stringify(statuses),
    ).toHaveLength(1);
    expect(
      statuses.filter((x) => x >= 500),
      JSON.stringify(statuses),
    ).toEqual([]);
    expect(await sessionsOf(p.phone)).toBe(1);
    expect(await requestOf(s)).toMatchObject({ state: 'COMPLETED' });
  });

  it("the platform's SMS log keeps a sign-up code's phone masked; a login code's in full", async () => {
    const phone = randomPhone();
    const masked = `${phone.slice(0, 6)}XXXXX${phone.slice(-3)}`;
    const rows = async (p: string) => {
      const [row] = await owner.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM platform_sms_logs WHERE phone = ${p} AND purpose = 'OTP'`;
      return row!.n;
    };
    const was = await rows(masked);
    await askCode(phone).expect(202);
    await vi.waitFor(async () => expect(await rows(masked)).toBe(was + 1), {
      timeout: 15_000,
      interval: 100,
    });
    expect(await rows(phone)).toBe(0);
  });

  it('overlapping nightly runs: each counts only what it finished itself', async () => {
    const provisioning = h.app.get(InstituteProvisioning);
    const system = h.app.get(PlatformSystemService);
    const nightly = h.app.get(SignupNightlyService);
    const b = await prove();
    const sb = slug();
    vi.spyOn(provisioning, 'create').mockRejectedValueOnce(new Error('boom'));
    await submit(b.token, body(b, { slug: sb })).expect(503);
    const c = await prove();
    const sc = slug();
    vi.spyOn(system, 'registerInstitute').mockRejectedValueOnce(new Error('boom'));
    await submit(c.token, body(c, { slug: sc })).expect(503);
    await stale(sb);
    await stale(sc);
    // Whatever else is waiting in this database is finished by these runs too: count it.
    const waiting = await owner.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM signup_requests
      WHERE state IN ('RECEIVED', 'USER_READY', 'INSTITUTE_READY')
        AND updated_at < now() - interval '15 minutes'`;
    const runs = await Promise.all([nightly.run(), nightly.run(), nightly.run()]);
    const [done] = await owner.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM signup_requests
      WHERE id = ANY (${waiting.map((w) => w.id)}::uuid[]) AND state = 'COMPLETED'`;
    expect(done!.n).toBeGreaterThanOrEqual(2);
    expect(
      runs.reduce((n, r) => n + r.finished, 0),
      JSON.stringify(runs),
    ).toBe(done!.n);
    for (const x of [sb, sc]) expect(await requestOf(x)).toMatchObject({ state: 'COMPLETED' });
  });

  it('the mobile client gets the refresh token in the body', async () => {
    const p = await prove();
    const res = await submit(p.token, body(p, {}, { client: 'mobile' })).expect(201);
    expect(res.body.refreshToken).toEqual(expect.any(String));
    expect(res.headers['set-cookie']).toBeUndefined();
  });
});
