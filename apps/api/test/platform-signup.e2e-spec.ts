import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { provisionTenant, withTenant, type PrismaClient } from '@jantrik/db';
import {
  addDays,
  SIGNUP_TERMS_VERSION,
  SIGNUP_TOKEN_HEADER,
  signupApprovedSmsText,
  signupRejectedSmsText,
  zeroModulePrices,
  type PlatformInstitutePage,
  type PlatformSettings,
  type PlatformSignupRequest,
  type PlatformSignupRequestPage,
  type SignupOptions,
} from '@jantrik/shared';
import { TURNSTILE_DUMMY_TOKEN } from '../src/admission/public/turnstile.js';
import { PlatformSystemService, type SignupRequestView } from '../src/platform/platform-system.js';
import { SignupTermsGate } from '../src/platform/signup-terms-gate.js';
import { SIGNUP_OPTIONS_MEMO_MS } from '../src/signup/signup.service.js';
import { SignupSteps } from '../src/signup/signup-steps.js';
import { SignupTokens } from '../src/signup/signup-tokens.js';
import { SmsService } from '../src/sms/sms.service.js';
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
  testToday,
  testYear,
  yearRange,
  type Harness,
} from './support/harness.js';
import { ownerClient, platform, platformAdminCookie } from './support/platform.js';

// A phone's next sign-up code after 1 s (60 by default): the release test asks twice.
vi.hoisted(() => {
  process.env['OTP_PER_PHONE_COOLDOWN_SEC'] = '1';
});

/**
 * Self-serve step 6c (docs/plans/self-serve-saas.md → "Part 2 as built: the platform side (6c)"):
 * the sign-up card on the settings (SS-6c.1, SS-6c.2), the requests page (SS-6c.3), approving
 * (SS-6c.4, SS-6c.5), rejecting (SS-6c.6), another trial (SS-6c.7), the institute list's filters
 * (SS-6c.8) and held link names in the admin's create (SS-6c.9), through a platform admin's
 * session. SMS: the memory provider; the Terms gate: its provider, turned by the test. signup_mode
 * is set here on the database and put back; every request this file leaves live is abandoned.
 */
describe('self-serve sign-up: the platform side (6c)', () => {
  const clock = new FakeClock(new Date());
  let h: Harness;
  let owner: PrismaClient;
  let cookie: string;
  let was: { mode: string; cap: number };
  let system: PlatformSystemService;
  let tokens: SignupTokens;
  let steps: SignupSteps;

  const p = () => platform(h, cookie);
  const slug = () => `ps-${randomUUID().slice(0, 8)}`;
  const setSignup = async (mode: 'OPEN' | 'APPROVAL' | 'CLOSED', cap = 1000) => {
    await owner.$executeRaw`
      UPDATE platform_settings SET signup_mode = ${mode}::signup_mode, signup_daily_cap = ${cap}
      WHERE id = 1`;
  };
  const input = (
    phone: string,
    over: Partial<Parameters<PlatformSystemService['openSignup']>[0]> = {},
  ) => ({
    phone,
    phoneHash: tokens.phoneHash(phone),
    ip: randomIp(),
    locale: 'bn' as const,
    ownerName: 'Rahima Khatun',
    instituteNameBn: 'আলোর পথ স্কুল',
    instituteNameEn: 'Alor Poth School',
    instituteTypeKey: 'NCTB_SCHOOL_BN',
    slug: slug(),
    modules: ['FEES', 'EXAMS'],
    studentCount: 180,
    termsVersion: SIGNUP_TERMS_VERSION,
    ...over,
  });
  /** A request that waits for an admin (APPROVAL mode), as the submit writes it. */
  const waiting = async (phone = randomPhone(), over: Parameters<typeof input>[1] = {}) => {
    await setSignup('APPROVAL');
    const i = input(phone, over);
    expect(await system.openSignup(i)).toEqual({ outcome: 'PENDING', reason: 'APPROVAL_MODE' });
    const row = await requestOf(i.slug);
    return { phone, slug: i.slug, id: row!.id };
  };
  /** A sign-up that went ahead at once and finished (OPEN mode, the steps as the submit runs them). */
  const completed = async (phone = randomPhone()) => {
    await setSignup('OPEN');
    const i = input(phone);
    const opened = await system.openSignup(i);
    expect(opened.outcome).toBe('CREATE');
    const view = (opened as { request: SignupRequestView }).request;
    expect((await steps.finish(view)).registered).toBe(true);
    return { phone, slug: i.slug, id: view.id, tenantId: view.instituteId };
  };
  const requestOf = async (s: string) => {
    const [row] = await owner.$queryRaw<
      {
        id: string;
        state: string;
        phone: string | null;
        slug: string;
        institute_id: string | null;
        decided: boolean;
        reject_reason: string | null;
      }[]
    >`SELECT id::text, state::text, phone, slug, institute_id::text, decided_at IS NOT NULL AS decided,
             reject_reason
      FROM signup_requests WHERE slug = ${s} ORDER BY created_at DESC LIMIT 1`;
    return row;
  };
  const list = async (query: string) =>
    (await p().get(`/platform/signup-requests${query}`).expect(200))
      .body as PlatformSignupRequestPage;
  const listed = async (id: string, state = 'WAITING') =>
    (await list(`?state=${state}&pageSize=100`)).items.find((r) => r.id === id);
  const auditOf = (id: string) =>
    owner.$queryRaw<{ action: string; details: Record<string, unknown> }[]>`
      SELECT action, details FROM platform_audit_logs
      WHERE entity = 'signup_request' AND entity_id = ${id} ORDER BY created_at, action`;
  const lastSms = (phone: string, count: number) =>
    vi.waitFor(
      () => {
        const texts = h.sms.sentTo(phone);
        if (texts.length < count) throw new Error('no SMS yet');
        return texts;
      },
      { timeout: 15_000, interval: 50 },
    );

  beforeAll(async () => {
    h = await createHarness({ clock });
    owner = ownerClient();
    cookie = await platformAdminCookie(h);
    system = h.app.get(PlatformSystemService);
    tokens = h.app.get(SignupTokens);
    steps = h.app.get(SignupSteps);
    const [settings] = await owner.$queryRaw<{ mode: string; cap: number }[]>`
      SELECT signup_mode::text AS mode, signup_daily_cap AS cap FROM platform_settings WHERE id = 1`;
    was = settings!;
  });
  afterAll(async () => {
    await owner.$executeRaw`
      UPDATE signup_requests SET state = 'ABANDONED', phone = NULL, last_error = 'TEST_DONE'
      WHERE slug LIKE 'ps-%'
        AND state IN ('RECEIVED', 'USER_READY', 'INSTITUTE_READY', 'PENDING_APPROVAL')`;
    await owner.$executeRaw`
      UPDATE platform_settings
      SET signup_mode = ${was.mode}::signup_mode, signup_daily_cap = ${was.cap} WHERE id = 1`;
    await owner.$disconnect();
    await h.close();
  });
  afterEach(() => vi.restoreAllMocks());

  // ─────────────────────────── The settings (SS-6c.1, SS-6c.2) ───────────────────────────

  it('the sign-up card: only CLOSED while the Terms are not published; both values, audited', async () => {
    // The API's tests run with the Terms taken as published (vitest.config.ts): not here.
    vi.spyOn(h.app.get(SignupTermsGate), 'published').mockReturnValue(false);
    await setSignup('CLOSED', 30);
    const read = (await p().get('/platform/settings').expect(200)).body as PlatformSettings;
    expect(read).toMatchObject({
      signupMode: 'CLOSED',
      signupDailyCap: 30,
      signupTermsPublished: false,
    });
    for (const signupMode of ['OPEN', 'APPROVAL']) {
      const refused = await p()
        .put('/platform/settings/signup')
        .send({ signupMode, signupDailyCap: 50 })
        .expect(409);
      expect(refused.body).toMatchObject({ code: 'TERMS_NOT_PUBLISHED', field: 'signupMode' });
    }
    const [still] = await owner.$queryRaw<{ mode: string; cap: number }[]>`
      SELECT signup_mode::text AS mode, signup_daily_cap AS cap FROM platform_settings WHERE id = 1`;
    expect(still).toEqual({ mode: 'CLOSED', cap: 30 });
    // CLOSED, and the cap, always.
    const closed = await p()
      .put('/platform/settings/signup')
      .send({ signupMode: 'CLOSED', signupDailyCap: 40 })
      .expect(200);
    expect(closed.body).toMatchObject({ signupMode: 'CLOSED', signupDailyCap: 40 });
    // The Terms published (the owner's PR): any mode.
    vi.mocked(h.app.get(SignupTermsGate).published).mockReturnValue(true);
    const open = await p()
      .put('/platform/settings/signup')
      .send({ signupMode: 'APPROVAL', signupDailyCap: 25 })
      .expect(200);
    expect(open.body).toMatchObject({
      signupMode: 'APPROVAL',
      signupDailyCap: 25,
      signupTermsPublished: true,
    });
    const [audit] = await owner.$queryRaw<{ details: unknown }[]>`
      SELECT details FROM platform_audit_logs WHERE action = 'SETTINGS_SIGNUP'
      ORDER BY created_at DESC LIMIT 1`;
    expect(audit!.details).toEqual({
      from: { signupMode: 'CLOSED', signupDailyCap: 40 },
      to: { signupMode: 'APPROVAL', signupDailyCap: 25 },
    });
    for (const bad of [
      { signupMode: 'SOMETIMES', signupDailyCap: 10 },
      { signupMode: 'OPEN', signupDailyCap: 1001 },
      { signupMode: 'OPEN' },
    ]) {
      await p().put('/platform/settings/signup').send(bad).expect(400);
    }
    await platform(h)
      .put('/platform/settings/signup')
      .send({ signupMode: 'CLOSED', signupDailyCap: 10 })
      .expect(401);
  });

  it('the public sign-up follows the Terms: closed at every step while they are not published, whatever the mode (SS-6c.12)', async () => {
    const gate = h.app.get(SignupTermsGate);
    const open = async () => {
      clock.advance(SIGNUP_OPTIONS_MEMO_MS);
      const res = await http(h).get('/public/signup/options').set('X-Forwarded-For', randomIp());
      expect(res.status).toBe(200);
      return (res.body as SignupOptions).open;
    };
    const steps3 = (phone: string) =>
      Promise.all([
        http(h)
          .post('/public/signup/otp')
          .set('X-Forwarded-For', randomIp())
          .send({ phone, turnstileToken: TURNSTILE_DUMMY_TOKEN }),
        http(h)
          .post('/public/signup/otp/verify')
          .set('X-Forwarded-For', randomIp())
          .send({ phone, code: '000000' }),
        http(h)
          .post('/public/signup/submit')
          .set('X-Forwarded-For', randomIp())
          .set(SIGNUP_TOKEN_HEADER, tokens.sign(phone))
          .send({}),
      ]);
    const spy = vi.spyOn(gate, 'published');
    for (const mode of ['OPEN', 'APPROVAL'] as const) {
      await setSignup(mode);
      // Not published: the options closed, and the code, its check and the submit refused as
      // closed; nothing sent.
      spy.mockReturnValue(false);
      const phone = randomPhone();
      expect(await open(), mode).toBe(false);
      const refused = await steps3(phone);
      expect(
        refused.map((r) => [r.status, (r.body as { code?: string }).code]),
        mode,
      ).toEqual([
        [403, 'SIGNUP_CLOSED'],
        [403, 'SIGNUP_CLOSED'],
        [403, 'SIGNUP_CLOSED'],
      ]);
      expect(h.sms.sentTo(phone)).toEqual([]);
      // Published: open, and each step past the closed check (a code sent; a wrong code; no
      // ticket).
      spy.mockReturnValue(true);
      expect(await open(), mode).toBe(true);
      const [code, verify, submit] = await steps3(phone);
      expect([code!.status, verify!.status, submit!.status], mode).toEqual([202, 422, 422]);
      expect(verify!.body).toMatchObject({ code: 'SIGNUP_CODE_INVALID' });
      expect(submit!.body).toMatchObject({ code: 'SIGNUP_REJECTED' });
      await lastSms(phone, 1);
    }
    // CLOSED stays closed with the Terms published.
    await setSignup('CLOSED');
    expect(await open()).toBe(false);
  });

  // ─────────────────────────── The requests page (SS-6c.3) ───────────────────────────

  it('the list: waiting by default, the phone masked and never whole, only for a platform admin', async () => {
    const w = await waiting();
    const page = await list('');
    const row = page.items.find((r) => r.id === w.id);
    expect(row).toMatchObject({
      state: 'PENDING_APPROVAL',
      queuedReason: 'APPROVAL_MODE',
      instituteNameBn: 'আলোর পথ স্কুল',
      instituteNameEn: 'Alor Poth School',
      institute: null,
      type: { key: 'NCTB_SCHOOL_BN', nameBn: expect.any(String), nameEn: expect.any(String) },
      slug: w.slug,
      modules: ['CORE', 'FEES', 'EXAMS'],
      studentCount: 180,
      termsVersion: SIGNUP_TERMS_VERSION,
      phoneMasked: `${w.phone.slice(0, 6)}XXXXX${w.phone.slice(-3)}`,
      locale: 'bn',
      slugFree: true,
      decidedAt: null,
    } satisfies Partial<PlatformSignupRequest>);
    expect(page).toMatchObject({ page: 1, pageSize: 25, total: expect.any(Number) });
    expect(JSON.stringify(page)).not.toContain(w.phone.slice(4));
    // Other states, one at a time; nothing else.
    expect((await list('?state=UNFINISHED&pageSize=100')).items.map((r) => r.id)).not.toContain(
      w.id,
    );
    await p().get('/platform/signup-requests?state=ALL').expect(400);
    // No platform session, or an institute's person: refused.
    await platform(h).get('/platform/signup-requests').expect(401);
    const tenant = await createTenant(h);
    const member = await addMember(h, tenant.id, { roles: ['OWNER'] });
    const auth = await otpLogin(h, member.phone);
    await platform(h).get('/platform/signup-requests').set(bearer(auth.accessToken)).expect(401);
    await platform(h).post(`/platform/signup-requests/${w.id}/approve`).send({}).expect(401);
    await platform(h)
      .post(`/platform/signup-requests/${w.id}/reject`)
      .send({ reason: 'Not a school' })
      .expect(401);
    expect((await requestOf(w.slug))!.state).toBe('PENDING_APPROVAL');
  });

  // ─────────────────────────── Approve (SS-6c.4, SS-6c.5) ───────────────────────────

  it('approve: the steps make the institute at once; the approval SMS once; the owner signs in with a login code', async () => {
    const w = await waiting();
    const res = await p().post(`/platform/signup-requests/${w.id}/approve`).send({}).expect(200);
    expect(res.body).toEqual({ id: w.id, decision: 'APPROVED' });
    const row = await requestOf(w.slug);
    expect(row).toMatchObject({ state: 'COMPLETED', phone: null, decided: true });
    const tenantId = row!.institute_id!;
    const made = await withTenant(owner, tenantId, async (tx) => {
      const [t] = await tx.$queryRaw<{ origin: string; status: string; trial: string | null }[]>`
        SELECT t.origin::text, t.status::text, s.trial_ends_on::text AS trial
        FROM tenants t LEFT JOIN tenant_subscriptions s ON s.tenant_id = t.id
        WHERE t.id = ${tenantId}::uuid`;
      const modules = await tx.tenantModule.findMany({
        where: { tenantId, enabled: true },
        select: { moduleKey: true },
      });
      return { ...t, modules: modules.map((m) => m.moduleKey).sort() };
    });
    expect(made).toMatchObject({
      origin: 'SELF_SERVE',
      status: 'TRIAL',
      trial: expect.any(String),
      modules: ['CORE', 'EXAMS', 'FEES'],
    });
    const texts = await lastSms(w.phone, 1);
    expect(texts).toEqual([signupApprovedSmsText({ locale: 'bn', link: null })]);
    const [logged] = await owner.$queryRaw<{ phone: string }[]>`
      SELECT phone FROM platform_sms_logs WHERE purpose = 'SIGNUP_DECISION'
        AND phone = ${`${w.phone.slice(0, 6)}XXXXX${w.phone.slice(-3)}`}`;
    expect(logged).toBeDefined();
    expect((await auditOf(w.id)).map((a) => a.action)).toEqual(['SIGNUP_APPROVED']);
    // Approved twice: one institute, one SMS.
    const again = await p().post(`/platform/signup-requests/${w.id}/approve`).send({}).expect(409);
    expect(again.body).toMatchObject({ code: 'SIGNUP_NOT_WAITING' });
    // The owner signs in with a login code, into the new institute.
    const auth = await otpLogin(h, w.phone);
    expect(auth.tenant).toMatchObject({ id: tenantId, slug: w.slug });
    expect(auth.roles).toEqual(['OWNER']);
    expect(
      h.sms.sentTo(w.phone).filter((t) => t.startsWith('জান্ত্রিক: আপনার প্রতিষ্ঠান')),
    ).toHaveLength(1);
    // The list: completed, the institute's own name, decided by the admin.
    const done = await listed(w.id, 'COMPLETED');
    expect(done).toMatchObject({
      state: 'COMPLETED',
      institute: { id: tenantId, slug: w.slug },
      decidedBy: 'Test Platform Admin',
      phoneMasked: null,
    });
  });

  it('approve: a link name taken meanwhile is 409 and nothing changes; the admin picks another (audited)', async () => {
    const w = await waiting();
    // An institute made with the name meanwhile (by the platform, before 6c's check).
    await provisionTenant(h.prisma, {
      slug: w.slug,
      name: 'Took the name',
      instituteTypeKey: 'NCTB_SCHOOL_BN',
      academicYear: yearRange(testYear(h)),
    });
    expect((await listed(w.id))!.slugFree).toBe(false);
    const taken = await p().post(`/platform/signup-requests/${w.id}/approve`).send({}).expect(409);
    expect(taken.body).toMatchObject({ code: 'SLUG_TAKEN', field: 'slug' });
    expect((await requestOf(w.slug))!.state).toBe('PENDING_APPROVAL');
    await p()
      .post(`/platform/signup-requests/${w.id}/approve`)
      .send({ slug: 'platform' })
      .expect(400);
    await p()
      .post(`/platform/signup-requests/${w.id}/approve`)
      .send({ modules: ['HIFZ'] })
      .expect(400);
    const other = slug();
    await p().post(`/platform/signup-requests/${w.id}/approve`).send({ slug: other }).expect(200);
    const row = await requestOf(other);
    expect(row).toMatchObject({ id: w.id, state: 'COMPLETED', slug: other });
    expect((await auditOf(w.id))[0]!.details).toMatchObject({ slug: other, slugBefore: w.slug });
  });

  it('approve: steps or an SMS that fail after it are logged by their code alone, never the phone (the nightly job finishes it)', async () => {
    const digits = (phone: string) => phone.slice(4);
    const lines = () =>
      [...warn.mock.calls, ...error.mock.calls].map((c) => String(c[0])).join('\n');
    const warn = vi.spyOn(Logger.prototype, 'warn');
    const error = vi.spyOn(Logger.prototype, 'error');
    // The steps stop with an error that names the phone: the approval stands, counted for the
    // nightly job; the log has the code.
    const a = await waiting();
    vi.spyOn(steps, 'finish').mockRejectedValueOnce(
      new Error(`insert failed for ${a.phone} (${a.slug})`),
    );
    await p().post(`/platform/signup-requests/${a.id}/approve`).send({}).expect(200);
    expect(await requestOf(a.slug)).toMatchObject({ state: 'RECEIVED', decided: true });
    expect(lines()).toContain(`sign-up ${a.id}: stopped after its approval`);
    expect(lines()).toContain('INTERNAL');
    // The approval's SMS cannot be queued: the sign-up is done all the same; the log has the
    // error's name.
    const b = await waiting();
    vi.spyOn(h.app.get(SmsService), 'send').mockRejectedValueOnce(
      new Error(`gateway refused ${b.phone}`),
    );
    await p().post(`/platform/signup-requests/${b.id}/approve`).send({}).expect(200);
    expect((await requestOf(b.slug))!.state).toBe('COMPLETED');
    expect(lines()).toContain(`sign-up ${b.id}: the approval's SMS failed: Error`);
    for (const phone of [a.phone, b.phone]) expect(lines()).not.toContain(digits(phone));
    expect(lines()).not.toContain(a.slug);
  });

  it('approve: the SMS only from the run that registers the institute (SS-6c.5)', async () => {
    const queued = vi.spyOn(h.app.get(SmsService), 'send');
    const decisions = (phone: string) =>
      queued.mock.calls.filter(([to, , purpose]) => to === phone && purpose === 'SIGNUP_DECISION');
    const runs = vi.spyOn(steps, 'finish');
    // The registration fails: the institute is made, not registered; no SMS. The next run (the
    // nightly job's) registers it and sends the SMS, once.
    const a = await waiting();
    vi.spyOn(system, 'registerInstitute').mockRejectedValueOnce(new Error('register failed'));
    await p().post(`/platform/signup-requests/${a.id}/approve`).send({}).expect(200);
    await vi.waitFor(
      async () => {
        const [r] = await owner.$queryRaw<{ state: string; attempts: number }[]>`
          SELECT state::text, attempts FROM signup_requests WHERE id = ${a.id}::uuid`;
        if (r!.state !== 'INSTITUTE_READY' || r!.attempts < 1) throw new Error('not stopped yet');
      },
      { timeout: 15_000, interval: 50 },
    );
    expect(decisions(a.phone)).toEqual([]);
    const view = runs.mock.calls[0]![0];
    expect((await steps.finish({ ...view, state: 'INSTITUTE_READY' })).registered).toBe(true);
    expect(decisions(a.phone)).toHaveLength(1);
    // Run again on a request already registered (the approval's run and the nightly job's
    // overlapping): registered false, no second SMS.
    expect((await steps.finish({ ...view, state: 'INSTITUTE_READY' })).registered).toBe(false);
    expect(decisions(a.phone)).toHaveLength(1);
    expect(await lastSms(a.phone, 1)).toHaveLength(1);
  });

  it('approve passes over a released request of the phone (SS-6c.7): the phone, still owning its first institute, is approved again', async () => {
    const done = await completed();
    await p()
      .post(`/platform/signup-requests/${done.id}/release`)
      .send({ reason: 'The first institute closed' })
      .expect(200);
    const w = await waiting(done.phone);
    // Read in the approval's own transaction, under the open's lock: no second connection from
    // the platform's pool meanwhile (review round 1).
    const elsewhere = vi.spyOn(system, 'signupReleased');
    await p().post(`/platform/signup-requests/${w.id}/approve`).send({}).expect(200);
    expect(elsewhere).not.toHaveBeenCalled();
    const row = await requestOf(w.slug);
    expect(row).toMatchObject({ state: 'COMPLETED', decided: true });
    expect(row!.institute_id).not.toBe(done.tenantId);
  });

  it('approve: a phone that owns an institute now is refused (one trial per phone); nothing changes', async () => {
    const w = await waiting();
    const tenant = await createTenant(h);
    await addMember(h, tenant.id, { phone: w.phone, roles: ['OWNER'] });
    const refused = await p()
      .post(`/platform/signup-requests/${w.id}/approve`)
      .send({})
      .expect(409);
    expect(refused.body).toMatchObject({ code: 'SIGNUP_PHONE_OWNS_INSTITUTE' });
    expect(await requestOf(w.slug)).toMatchObject({ state: 'PENDING_APPROVAL', decided: false });
    expect(await auditOf(w.id)).toEqual([]);
    expect(h.sms.sentTo(w.phone)).toEqual([]);
  });

  // ─────────────────────────── Reject (SS-6c.6) ───────────────────────────

  it('reject: a reason, never sent; the phone cleared; the name and the phone free', async () => {
    const w = await waiting(randomPhone(), { locale: 'en' });
    await p().post(`/platform/signup-requests/${w.id}/reject`).send({ reason: 'no' }).expect(400);
    await p().post(`/platform/signup-requests/${w.id}/reject`).send({}).expect(400);
    const reason = 'Not an institute we serve';
    const res = await p()
      .post(`/platform/signup-requests/${w.id}/reject`)
      .send({ reason })
      .expect(200);
    expect(res.body).toEqual({ id: w.id, decision: 'REJECTED' });
    expect(await requestOf(w.slug)).toMatchObject({
      state: 'REJECTED',
      phone: null,
      decided: true,
      reject_reason: reason,
    });
    const texts = await lastSms(w.phone, 1);
    expect(texts).toEqual([signupRejectedSmsText('en')]);
    expect(texts.join(' ')).not.toContain(reason);
    expect(await auditOf(w.id)).toEqual([
      {
        action: 'SIGNUP_REJECTED',
        details: { reason, slug: w.slug, queuedReason: 'APPROVAL_MODE' },
      },
    ]);
    expect(await listed(w.id, 'REJECTED')).toMatchObject({
      rejectReason: reason,
      phoneMasked: null,
    });
    const again = await p()
      .post(`/platform/signup-requests/${w.id}/reject`)
      .send({ reason })
      .expect(409);
    expect(again.body).toMatchObject({ code: 'SIGNUP_NOT_WAITING' });
    // Another person takes the name; the phone may ask again.
    const next = await waiting(randomPhone(), { slug: w.slug });
    expect(next.slug).toBe(w.slug);
    expect((await waiting(w.phone)).id).not.toBe(w.id);
  });

  it('reject: a gateway error that echoes the number is stored and logged with the digits masked, beside the masked phone', async () => {
    const w = await waiting(randomPhone());
    const digits = w.phone.slice(1);
    vi.spyOn(h.sms, 'send').mockRejectedValueOnce(
      new Error(`gateway refused ${w.phone} (${digits.slice(2)}): code 4451`),
    );
    const error = vi.spyOn(Logger.prototype, 'error');
    await p()
      .post(`/platform/signup-requests/${w.id}/reject`)
      .send({ reason: 'Not an institute we serve' })
      .expect(200);
    const row = await vi.waitFor(
      async () => {
        const [r] = await owner.$queryRaw<{ phone: string; error: string | null }[]>`
          SELECT phone, error FROM platform_sms_logs
          WHERE purpose = 'SIGNUP_DECISION' AND status = 'FAILED'
            AND phone = ${`${w.phone.slice(0, 6)}XXXXX${w.phone.slice(-3)}`}
          ORDER BY created_at DESC LIMIT 1`;
        if (!r) throw new Error('no FAILED row yet');
        return r;
      },
      { timeout: 15_000, interval: 50 },
    );
    expect(row.error).toMatch(/^gateway refused \+X{13} \(X{11}\): code 4451$/);
    const logged = error.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toContain('failed: gateway refused');
    expect(logged).not.toMatch(/[0-9]{6,}/);
  });

  // ─────────────────────────── Another trial (SS-6c.7) ───────────────────────────

  it('another trial: a completed sign-up only, once, with a reason; the phone may then sign up again', async () => {
    const done = await completed();
    const w = await waiting();
    const notDone = await p()
      .post(`/platform/signup-requests/${w.id}/release`)
      .send({ reason: 'Wants another go' })
      .expect(409);
    expect(notDone.body).toMatchObject({ code: 'SIGNUP_NOT_RELEASABLE' });
    await p()
      .post(`/platform/signup-requests/${done.id}/release`)
      .send({ reason: 'x' })
      .expect(400);
    await p()
      .post(`/platform/signup-requests/${randomUUID()}/release`)
      .send({ reason: 'Wants another go' })
      .expect(404);
    // Before: the phone's sign-up is sent to sign in. The public sign-up with the Terms taken as
    // published (vitest.config.ts; SS-6c.12).
    expect(h.app.get(SignupTermsGate).published()).toBe(true);
    await setSignup('OPEN');
    const first = h.sms.sentTo(done.phone).length;
    const before = await http(h)
      .post('/public/signup/otp')
      .set('X-Forwarded-For', randomIp())
      .send({ phone: done.phone, turnstileToken: TURNSTILE_DUMMY_TOKEN })
      .expect(202);
    expect(before.body).toEqual({ expiresIn: 300 });
    const code = /(\d{6})/.exec((await lastSms(done.phone, first + 1)).at(-1)!)![1]!;
    const sent = await http(h)
      .post('/public/signup/otp/verify')
      .set('X-Forwarded-For', randomIp())
      .send({ phone: done.phone, code });
    expect(sent.status).toBe(409);
    expect(sent.body).toMatchObject({ code: 'SIGNUP_SIGN_IN_INSTEAD' });
    const reason = 'The first institute closed';
    const res = await p()
      .post(`/platform/signup-requests/${done.id}/release`)
      .send({ reason })
      .expect(200);
    expect(res.body).toEqual({ id: done.id, decision: 'TRIAL_RELEASED' });
    const again = await p()
      .post(`/platform/signup-requests/${done.id}/release`)
      .send({ reason })
      .expect(409);
    expect(again.body).toMatchObject({ code: 'SIGNUP_NOT_RELEASABLE' });
    // The institute's page finds its request, released.
    const page = await list(`?state=COMPLETED&institute=${done.tenantId}`);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      id: done.id,
      trialReleasedAt: expect.any(String),
      trialReleasedBy: 'Test Platform Admin',
      trialReleaseReason: reason,
    });
    const [audit] = await owner.$queryRaw<{ target: string; details: unknown }[]>`
      SELECT target_tenant_id::text AS target, details FROM platform_audit_logs
      WHERE action = 'SIGNUP_TRIAL_RELEASED' AND entity_id = ${done.id}`;
    expect(audit).toEqual({ target: done.tenantId, details: { reason, slug: done.slug } });
    // After: the phone, which still owns its first institute, may start a second.
    await new Promise((r) => setTimeout(r, 1100));
    const count = h.sms.sentTo(done.phone).length;
    await http(h)
      .post('/public/signup/otp')
      .set('X-Forwarded-For', randomIp())
      .send({ phone: done.phone, turnstileToken: TURNSTILE_DUMMY_TOKEN })
      .expect(202);
    const second = /(\d{6})/.exec((await lastSms(done.phone, count + 1)).at(-1)!)![1]!;
    await http(h)
      .post('/public/signup/otp/verify')
      .set('X-Forwarded-For', randomIp())
      .send({ phone: done.phone, code: second })
      .expect(200);
  });

  // ─────────────────────────── The institute list and the admin's create ───────────────────────────

  it('the institute list: signed up today; a registered one has a plan (SS-6c.8)', async () => {
    const done = await completed();
    const ids = async (filter: string) =>
      (
        (await p().get(`/platform/institutes?selfServe=${filter}&search=${done.slug}`).expect(200))
          .body as PlatformInstitutePage
      ).items.map((i) => i.id);
    expect(await ids('TODAY')).toEqual([done.tenantId]);
    expect(await ids('NO_PLAN')).toEqual([]);
    expect(await ids('ALL')).toEqual([done.tenantId]);
    await p().get('/platform/institutes?selfServe=SOMETIMES').expect(400);
  });

  it("the admin's create refuses a link name a sign-up request holds (SS-6c.9)", async () => {
    const w = await waiting();
    const res = await p()
      .post('/platform/institutes')
      .send({
        name: 'নতুন বিদ্যালয়',
        slug: w.slug,
        instituteTypeKey: 'NCTB_SCHOOL_BN',
        modules: ['ATTENDANCE'],
        owner: { phone: randomPhone(), name: 'Owner Typed', nameBn: 'মালিক' },
        plan: {
          planName: 'Standard',
          pricing: 'PER_STUDENT',
          modulePrices: { ...zeroModulePrices(), CORE: 1000, ATTENDANCE: 500 },
          minimumPaisa: 2000,
        },
        trialEndsOn: addDays(testToday(), 30),
      })
      .expect(409);
    expect(res.body).toMatchObject({ code: 'SLUG_HELD', field: 'slug' });
    const [made] = await owner.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM tenants WHERE slug = ${w.slug}`;
    expect(made!.n).toBe(0);
  });
});
