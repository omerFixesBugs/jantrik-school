import {
  PRICED_MODULES,
  zeroModulePrices,
  type PlatformInstituteDetail,
  type PlatformSettings,
} from '@jantrik/shared';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  otpLogin,
  type Harness,
} from './support/harness.js';
import { ownerClient, platform, platformAdminCookie } from './support/platform.js';

// Self-serve step 2b (docs/plans/self-serve-saas.md → "4a as built: prices and the minimum (2b)",
// SS-2b.1, SS-2b.2): the list price of every module and the monthly minimum, set on
// /platform/settings and audited. No price is written in code: the tests bring their own and put
// the list back to 0 afterwards.

describe('platform: list prices and the monthly minimum', () => {
  let h: Harness;
  let cookie: string;
  const p = () => platform(h, cookie);
  const setPrices = (prices: unknown) =>
    p().put('/platform/settings/module-prices').send({ prices });
  const setMinimum = (monthlyMinimumPaisa: unknown) =>
    p().put('/platform/settings/monthly-minimum').send({ monthlyMinimumPaisa });
  const lastAudit = async (action: string) => {
    const owner = ownerClient();
    try {
      return await owner.platformAuditLog.findFirst({
        where: { action },
        orderBy: { createdAt: 'desc' },
      });
    } finally {
      await owner.$disconnect();
    }
  };

  beforeAll(async () => {
    h = await createHarness();
    cookie = await platformAdminCookie(h);
  });

  afterAll(async () => {
    // Back to the start for the other test files: every price and the minimum at 0.
    await setPrices(zeroModulePrices()).expect(200);
    await setMinimum(0).expect(200);
    await h.close();
  });

  it('platform session only', async () => {
    const t = await createTenant(h);
    const owner = (await otpLogin(h, (await addMember(h, t.id, { roles: ['OWNER'] })).phone))
      .accessToken;
    await platform(h).get('/platform/settings').set(bearer(owner)).expect(401);
    await platform(h)
      .put('/platform/settings/module-prices')
      .set(bearer(owner))
      .send({ prices: { CORE: 1 } })
      .expect(401);
    await platform(h)
      .put('/platform/settings/monthly-minimum')
      .set(bearer(owner))
      .send({ monthlyMinimumPaisa: 1 })
      .expect(401);
  });

  it('lists every module, CORE first; sets any of them, audited with the old and new price', async () => {
    const before = (await p().get('/platform/settings').expect(200)).body as PlatformSettings;
    expect(before.modulePrices.map((m) => m.module)).toEqual([...PRICED_MODULES]);
    await setPrices({ CORE: 0, HIFZ: 0 }).expect(200);
    const set = (await setPrices({ CORE: 1200, HIFZ: 300 }).expect(200)).body as PlatformSettings;
    const price = (m: string) => set.modulePrices.find((x) => x.module === m)!;
    expect(price('CORE')).toMatchObject({ unitPaisa: 1200, updatedBy: 'Test Platform Admin' });
    expect(price('HIFZ')).toMatchObject({ unitPaisa: 300, updatedBy: 'Test Platform Admin' });
    expect(new Date(price('CORE').updatedAt!).getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect((await lastAudit('SETTINGS_MODULE_PRICES'))?.details).toEqual({
      from: { CORE: 0, HIFZ: 0 },
      to: { CORE: 1200, HIFZ: 300 },
    });
  });

  it('refuses no price, an unknown module, a fraction, a negative or too large a price', async () => {
    for (const bad of [
      {},
      { NOT_A_MODULE: 1 },
      { CORE: 1.5 },
      { CORE: -1 },
      { CORE: 100_000_001 },
      { CORE: '100' },
      null,
    ]) {
      await setPrices(bad).expect(400);
    }
    await p().put('/platform/settings/module-prices').send({}).expect(400);
  });

  it('the monthly minimum: set and audited, ৳0 to ৳10,00,000', async () => {
    await setMinimum(0).expect(200);
    const set = (await setMinimum(5000).expect(200)).body as PlatformSettings;
    expect(set).toMatchObject({ monthlyMinimumPaisa: 5000, updatedBy: 'Test Platform Admin' });
    expect((await lastAudit('SETTINGS_MONTHLY_MINIMUM'))?.details).toEqual({ from: 0, to: 5000 });
    for (const bad of [-1, 100_000_001, 1.5, '5000', null]) await setMinimum(bad).expect(400);
  });

  it('a list change never touches an institute’s own prices', async () => {
    const t = await createTenant(h);
    const own = { ...zeroModulePrices(), CORE: 700 };
    await p()
      .put(`/platform/institutes/${t.id}/plan`)
      .send({
        planName: 'Standard',
        pricing: 'PER_STUDENT',
        modulePrices: own,
        minimumPaisa: 100,
        trialEndsOn: null,
        billingStartsOn: null,
      })
      .expect(200);
    await setPrices({ CORE: 9900 }).expect(200);
    await setMinimum(9900).expect(200);
    const d = (await p().get(`/platform/institutes/${t.id}`).expect(200))
      .body as PlatformInstituteDetail;
    expect(d.subscription).toMatchObject({ modulePrices: own, minimumPaisa: 100 });
  });
});
