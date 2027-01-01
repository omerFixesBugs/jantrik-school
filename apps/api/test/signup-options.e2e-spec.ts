import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@jantrik/db';
import {
  LOCKABLE_MODULES,
  SIGNUP_TERMS_VERSION,
  zeroModulePrices,
  type PlatformPackage,
  type SignupOptions,
} from '@jantrik/shared';
import { SIGNUP_OPTIONS_MEMO_MS } from '../src/signup/signup.service.js';
import { FakeClock } from './support/clock.js';
import { createHarness, http, randomIp, type Harness } from './support/harness.js';
import { ownerClient, platform, platformAdminCookie } from './support/platform.js';

/**
 * Self-serve step 6b, SS-6b.1 (docs/plans/self-serve-saas.md → "Part 2 as built: the /start pages
 * (6b)"): GET /public/signup/options, what the sign-up form offers before anyone is known. Whether
 * sign-up is open (never which mode), the active types with their starting sets (SS-17), the list's
 * prices and packages on sale, and the Terms' version. Nothing private; limited per address;
 * cacheable for a minute (a refusal never); kept in the API a few seconds, so each change here
 * moves the fake clock past that before reading again. The prices are set through the platform's
 * own routes and put back to 0. No settings row is src/signup/signup-options.spec.ts's: no test
 * here deletes the row other test files share.
 */
describe('self-serve sign-up: the form’s choices (6b)', () => {
  let h: Harness;
  let owner: PrismaClient;
  let cookie: string;
  let was: string;
  const clock = new FakeClock(new Date());
  const p = () => platform(h, cookie);
  /** Past the API's few seconds: the next read sees the database again. */
  const later = () => clock.advance(SIGNUP_OPTIONS_MEMO_MS);
  const setMode = async (mode: 'OPEN' | 'APPROVAL' | 'CLOSED') => {
    await owner.$executeRaw`
      UPDATE platform_settings SET signup_mode = ${mode}::signup_mode WHERE id = 1`;
    later();
  };
  const options = (ip = randomIp()) =>
    http(h).get('/public/signup/options').set('X-Forwarded-For', ip);

  beforeAll(async () => {
    h = await createHarness({ clock });
    owner = ownerClient();
    cookie = await platformAdminCookie(h);
    const [row] = await owner.$queryRaw<{ mode: string }[]>`
      SELECT signup_mode::text AS mode FROM platform_settings WHERE id = 1`;
    was = row!.mode;
  });
  afterAll(async () => {
    await owner.$executeRaw`
      UPDATE platform_settings SET signup_mode = ${was}::signup_mode WHERE id = 1`;
    await owner.$disconnect();
    await h.close();
  });

  it('says whether sign-up is open, never which mode; cacheable for a minute', async () => {
    await setMode('CLOSED');
    const closed = await options().expect(200);
    expect(closed.headers['cache-control']).toBe('public, max-age=60');
    expect((closed.body as SignupOptions).open).toBe(false);
    for (const mode of ['OPEN', 'APPROVAL'] as const) {
      await setMode(mode);
      const res = await options().expect(200);
      expect((res.body as SignupOptions).open, mode).toBe(true);
      // The mode's names in capitals, and no mode or cap under any name.
      expect(res.text).not.toMatch(/APPROVAL|CLOSED|"OPEN"/);
      expect(res.text).not.toMatch(/signup_?mode|"mode"|daily_?cap/i);
    }
  });

  it('nothing private: only the form’s choices and the Terms’ version', async () => {
    const body = (await options().expect(200)).body as SignupOptions;
    expect(Object.keys(body).sort()).toEqual(['open', 'prices', 'termsVersion', 'types']);
    expect(Object.keys(body.prices).sort()).toEqual([
      'minimumPaisa',
      'models',
      'modulePrices',
      'onSale',
      'packages',
    ]);
    expect(body.termsVersion).toBe(SIGNUP_TERMS_VERSION);
    for (const t of body.types) {
      expect(Object.keys(t).sort()).toEqual(['key', 'nameBn', 'nameEn', 'startingModules']);
    }
  });

  it('the active types in the list’s order, each with its starting set (SS-17)', async () => {
    const body = (await options().expect(200)).body as SignupOptions;
    const active = await owner.instituteType.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }],
      select: { key: true, nameBn: true, nameEn: true },
    });
    expect(body.types.map(({ key, nameBn, nameEn }) => ({ key, nameBn, nameEn }))).toEqual(active);
    const every = ['ATTENDANCE', 'FEES', 'EXAMS', 'NOTICES', 'DOCUMENTS'];
    const ordered = (keys: string[]) => LOCKABLE_MODULES.filter((m) => keys.includes(m));
    for (const t of body.types) {
      // In the modules' order; never CORE (always on), Admission or Online payments (unticked).
      expect(t.startingModules, t.key).toEqual(
        ordered(t.key === 'QAWMI' ? [...every, 'HIFZ', 'DONATIONS', 'BOARDING'] : every),
      );
    }
    expect(body.types.map((t) => t.key)).toEqual(
      expect.arrayContaining(['COACHING', 'NCTB_SCHOOL_BN', 'NCTB_SCHOOL_EN', 'QAWMI', 'ALIYA']),
    );

    // A type taken off the list is not offered.
    await owner.$executeRaw`UPDATE institute_types SET is_active = false WHERE key = 'ALIYA'`;
    later();
    try {
      const after = (await options().expect(200)).body as SignupOptions;
      expect(after.types.map((t) => t.key)).not.toContain('ALIYA');
    } finally {
      await owner.$executeRaw`UPDATE institute_types SET is_active = true WHERE key = 'ALIYA'`;
      later();
    }
  });

  it('the list’s prices and the packages on sale; onSale false while nothing is priced', async () => {
    // Other test files (billing's, the db package's on one local database) may leave their own
    // packages on sale: each check here is about the packages this test makes, never the whole list.
    const ids = (o: SignupOptions) => o.prices.packages.map((x) => x.id);
    /** Nothing priced: onSale only if a package is offered, and every offered one is on sale. */
    const onlyOthers = async (o: SignupOptions) => {
      expect(o.prices.minimumPaisa).toBe(0);
      expect(Object.values(o.prices.modulePrices).every((v) => v === 0)).toBe(true);
      expect(o.prices.onSale).toBe(o.prices.packages.length > 0);
      const onSale = await owner.$queryRaw<{ id: string }[]>`
        SELECT id::text FROM platform_packages WHERE on_sale`;
      expect(onSale.map((r) => r.id)).toEqual(expect.arrayContaining(ids(o)));
    };
    await onlyOthers((await options().expect(200)).body as SignupOptions);

    let made: PlatformPackage | null = null;
    let kept: PlatformPackage | null = null;
    try {
      await p()
        .put('/platform/settings/module-prices')
        .send({ prices: { ...zeroModulePrices(), CORE: 1000, FEES: 500 } })
        .expect(200);
      await p()
        .put('/platform/settings/monthly-minimum')
        .send({ monthlyMinimumPaisa: 150_000 })
        .expect(200);
      made = (
        await p()
          .post('/platform/packages')
          .send({
            nameBn: 'শুরুর প্যাকেজ',
            nameEn: `Start ${randomUUID().slice(0, 8)}`,
            modules: ['ATTENDANCE', 'FEES'],
            bands: [
              { upToStudents: 200, pricePaisa: 200_000 },
              { upToStudents: null, pricePaisa: 300_000 },
            ],
            onSale: true,
          })
          .expect(201)
      ).body as PlatformPackage;
      // Made off sale: never offered.
      kept = (
        await p()
          .post('/platform/packages')
          .send({
            nameBn: 'রাখা প্যাকেজ',
            nameEn: `Kept ${randomUUID().slice(0, 8)}`,
            modules: ['EXAMS'],
            bands: [{ upToStudents: null, pricePaisa: 100_000 }],
            onSale: false,
          })
          .expect(201)
      ).body as PlatformPackage;

      later();
      const priced = (await options().expect(200)).body as SignupOptions;
      expect(priced.prices.onSale).toBe(true);
      expect(ids(priced)).not.toContain(kept.id);
      expect(priced.prices.minimumPaisa).toBe(150_000);
      expect(priced.prices.modulePrices).toMatchObject({ CORE: 1000, FEES: 500, EXAMS: 0 });
      const offered = priced.prices.packages.find((x) => x.id === made!.id);
      // As /billing's offer has it, without its change time.
      expect(offered).toEqual({
        id: made.id,
        nameBn: 'শুরুর প্যাকেজ',
        nameEn: made.nameEn,
        modules: ['ATTENDANCE', 'FEES'],
        bands: [
          { upToStudents: 200, pricePaisa: 200_000 },
          { upToStudents: null, pricePaisa: 300_000 },
        ],
      });
    } finally {
      await p()
        .put('/platform/settings/module-prices')
        .send({ prices: zeroModulePrices() })
        .expect(200);
      await p()
        .put('/platform/settings/monthly-minimum')
        .send({ monthlyMinimumPaisa: 0 })
        .expect(200);
      if (made) {
        // Off sale again for the other test files (a package is never deleted).
        const list = (await p().get('/platform/packages').expect(200)).body as PlatformPackage[];
        const mine = list.find((x) => x.id === made!.id)!;
        await p()
          .put(`/platform/packages/${mine.id}`)
          .send({
            nameBn: mine.nameBn,
            nameEn: mine.nameEn,
            modules: mine.modules,
            bands: mine.bands,
            onSale: false,
            updatedAt: mine.updatedAt,
          })
          .expect(200);
      }
    }
    later();
    const after = (await options().expect(200)).body as SignupOptions;
    // Put off sale again: no longer offered, and with nothing priced, onSale as the rest has it.
    expect(ids(after)).not.toContain(made!.id);
    expect(ids(after)).not.toContain(kept!.id);
    await onlyOthers(after);
  });

  it('60 a minute per address, then 429 with Retry-After, never kept; another address goes on', async () => {
    const ip = randomIp();
    for (let i = 0; i < 60; i += 1) await options(ip).expect(200);
    const refused = await options(ip).expect(429);
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    // A refusal is never kept by a browser or a cache in between (review round 1, A1).
    expect(refused.headers['cache-control']).toBe('no-store');
    await options().expect(200);
  });

  it('its limit and the code’s are apart, both ways', async () => {
    await setMode('OPEN');
    const code = (ip: string, body: object) =>
      http(h).post('/public/signup/otp').set('X-Forwarded-For', ip).send(body);

    // The options' 60 spent: the code's request still reaches Turnstile (refused there, no SMS).
    const reader = randomIp();
    for (let i = 0; i < 60; i += 1) await options(reader).expect(200);
    await options(reader).expect(429);
    const otp = await code(reader, { phone: '01799000901', turnstileToken: 'fail' }).expect(403);
    expect(otp.body.code).toBe('TURNSTILE_FAILED');

    // The code's 10 spent (each refused as a bad number: nothing sent): the options still answer.
    const asker = randomIp();
    for (let i = 0; i < 10; i += 1) await code(asker, {}).expect(400);
    await code(asker, {}).expect(429);
    await options(asker).expect(200);
  });

  it('kept a few seconds in the API: a change shows once that time is up', async () => {
    await setMode('OPEN');
    expect(((await options().expect(200)).body as SignupOptions).open).toBe(true);
    await owner.$executeRaw`UPDATE platform_settings SET signup_mode = 'CLOSED' WHERE id = 1`;
    expect(((await options().expect(200)).body as SignupOptions).open).toBe(true);
    clock.advance(SIGNUP_OPTIONS_MEMO_MS - 1);
    expect(((await options().expect(200)).body as SignupOptions).open).toBe(true);
    clock.advance(1);
    expect(((await options().expect(200)).body as SignupOptions).open).toBe(false);
  });

  it('refused from another site, as every sign-up route', async () => {
    await options().set('Sec-Fetch-Site', 'cross-site').expect(403);
    await options().set('Sec-Fetch-Site', 'same-origin').expect(200);
  });
});
