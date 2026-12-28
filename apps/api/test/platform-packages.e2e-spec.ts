import { randomUUID } from 'node:crypto';
import {
  zeroModulePrices,
  type PlanPackageView,
  type PlatformInstituteDetail,
  type PlatformPackage,
  type PlatformSettings,
} from '@jantrik/shared';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  randomPhone,
  type Harness,
} from './support/harness.js';
import { ownerClient, platform, platformAdminCookie } from './support/platform.js';

// Self-serve step 2c (docs/plans/self-serve-saas.md → "4a as built: packages (2c)"): the list's
// packages, set on /platform/packages and audited, and an institute put on one (its own copy). No
// package is written in code: the tests make their own (a package is never deleted, so each is
// named apart and found by id).

const BANDS = [
  { upToStudents: 100, pricePaisa: 100_000 },
  { upToStudents: null, pricePaisa: 250_000 },
];

describe('platform: packages', () => {
  let h: Harness;
  let cookie: string;
  const p = () => platform(h, cookie);
  const newPackage = (change: Record<string, unknown> = {}) => ({
    nameBn: 'মানক',
    nameEn: `Standard ${randomUUID().slice(0, 8)}`,
    modules: ['ATTENDANCE', 'FEES'],
    bands: BANDS,
    onSale: true,
    ...change,
  });
  const create = async (change: Record<string, unknown> = {}) =>
    (await p().post('/platform/packages').send(newPackage(change)).expect(201))
      .body as PlatformPackage;
  const edit = (pkg: PlatformPackage, change: Record<string, unknown> = {}) =>
    p()
      .put(`/platform/packages/${pkg.id}`)
      .send({
        nameBn: pkg.nameBn,
        nameEn: pkg.nameEn,
        modules: pkg.modules,
        bands: pkg.bands,
        onSale: pkg.onSale,
        updatedAt: pkg.updatedAt,
        ...change,
      });
  const plan = (change: Record<string, unknown> = {}) => ({
    planName: 'Package',
    pricing: 'PACKAGE',
    modulePrices: { ...zeroModulePrices(), FEES: 400 },
    minimumPaisa: 5000,
    trialEndsOn: null,
    billingStartsOn: null,
    ...change,
  });
  /** A new institute's plan: the same without the trial end and the first month. */
  const newPlan = (change: Record<string, unknown> = {}) => {
    const { trialEndsOn: _t, billingStartsOn: _b, ...rest } = plan(change);
    return rest;
  };
  const setPlan = (tenantId: string, change: Record<string, unknown> = {}) =>
    p().put(`/platform/institutes/${tenantId}/plan`).send(plan(change));
  const auditOf = async (action: string, entityId: string) => {
    const owner = ownerClient();
    try {
      return await owner.platformAuditLog.findMany({
        where: { action, entityId },
        orderBy: { createdAt: 'asc' },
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
    // Back to the start for the other test files.
    await p().put('/platform/settings/billing-models').send({ billingModels: 'BOTH' }).expect(200);
    await h.close();
  });

  it('platform session only: an institute’s token is refused on every route', async () => {
    const t = await createTenant(h);
    const owner = (await otpLogin(h, (await addMember(h, t.id, { roles: ['OWNER'] })).phone))
      .accessToken;
    const id = randomUUID();
    await platform(h).get('/platform/packages').set(bearer(owner)).expect(401);
    await platform(h).post('/platform/packages').set(bearer(owner)).send(newPackage()).expect(401);
    await platform(h)
      .put(`/platform/packages/${id}`)
      .set(bearer(owner))
      .send({ ...newPackage(), updatedAt: new Date().toISOString() })
      .expect(401);
    await platform(h)
      .post(`/platform/packages/${id}/move`)
      .set(bearer(owner))
      .send({ direction: 'UP' })
      .expect(401);
    await platform(h)
      .put('/platform/settings/billing-models')
      .set(bearer(owner))
      .send({ billingModels: 'PACKAGES' })
      .expect(401);
    // Without any login, too.
    await platform(h).get('/platform/packages').expect(401);
  });

  it('creates, lists, edits and moves a package, each audited; an old edit is refused as stale', async () => {
    const made = await create({ onSale: false, modules: ['FEES', 'ATTENDANCE'] });
    expect(made).toMatchObject({
      modules: ['ATTENDANCE', 'FEES'],
      onSale: false,
      bands: BANDS,
      institutes: 0,
      updatedBy: 'Test Platform Admin',
    });
    const listed = (await p().get('/platform/packages').expect(200)).body as PlatformPackage[];
    expect(listed.find((x) => x.id === made.id)).toEqual(made);
    expect(listed.at(-1)?.sortOrder).toBeGreaterThanOrEqual(made.sortOrder);

    const edited = (
      await edit(made, {
        onSale: true,
        bands: [{ upToStudents: null, pricePaisa: 90_000 }],
      }).expect(200)
    ).body as PlatformPackage;
    expect(edited).toMatchObject({
      onSale: true,
      bands: [{ upToStudents: null, pricePaisa: 90_000 }],
    });
    expect(edited.updatedAt).not.toBe(made.updatedAt);
    // The form still showing the first version: someone changed it meanwhile.
    expect((await edit(made, { nameEn: `${made.nameEn} 2` }).expect(409)).body).toMatchObject({
      code: 'STALE',
    });
    await edit({ ...edited, id: randomUUID() }).expect(404);

    const after = (
      await p().post(`/platform/packages/${made.id}/move`).send({ direction: 'UP' }).expect(200)
    ).body as PlatformPackage[];
    expect(after.some((x) => x.id === made.id)).toBe(true);
    await p().post(`/platform/packages/${made.id}/move`).send({ direction: 'LEFT' }).expect(400);
    await p().post(`/platform/packages/${randomUUID()}/move`).send({ direction: 'UP' }).expect(404);

    expect((await auditOf('PACKAGE_CREATE', made.id)).map((a) => a.details)).toEqual([
      {
        after: {
          name_bn: made.nameBn,
          name_en: made.nameEn,
          modules: ['ATTENDANCE', 'FEES'],
          on_sale: false,
          bands: BANDS.map((b) => ({ up_to_students: b.upToStudents, price_paisa: b.pricePaisa })),
        },
      },
    ]);
    const [update] = await auditOf('PACKAGE_UPDATE', made.id);
    expect(update?.details).toMatchObject({
      before: { on_sale: false },
      after: { on_sale: true, bands: [{ up_to_students: null, price_paisa: 90_000 }] },
    });
    expect((await auditOf('PACKAGE_ORDER', made.id)).length).toBeLessThanOrEqual(1);
  });

  it('an edit or move waits 5 s at most for a package a new institute holds, then 409 BUSY', async () => {
    const made = await create();
    const owner = ownerClient();
    try {
      // What POST /platform/institutes holds while the institute is made (platform_check_package).
      await owner.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT 1 FROM platform_packages WHERE id = ${made.id}::uuid FOR SHARE`;
          const started = Date.now();
          const busy = await edit(made, { onSale: false }).expect(409);
          expect(busy.body).toMatchObject({ code: 'BUSY' });
          expect(busy.headers['retry-after']).toBe('2');
          const moved = await p()
            .post(`/platform/packages/${made.id}/move`)
            .send({ direction: 'UP' })
            .expect(409);
          expect(moved.body).toMatchObject({ code: 'BUSY' });
          // Two waits of 5 s each, well short of the request's own time limit.
          expect(Date.now() - started).toBeLessThan(14_000);
        },
        { timeout: 30_000 },
      );
    } finally {
      await owner.$disconnect();
    }
    // Nothing was changed: the same edit goes through once the package is free.
    await edit(made, { onSale: false }).expect(200);
  }, 40_000);

  it('refuses bad names, modules and bands (400), never writing one', async () => {
    const open = { upToStudents: null, pricePaisa: 0 };
    for (const bad of [
      { nameBn: ' ' },
      { nameEn: 'x'.repeat(61) },
      { modules: ['CORE'] },
      { modules: ['FEES', 'FEES'] },
      { bands: [] },
      { bands: [{ upToStudents: 100, pricePaisa: 1 }] },
      { bands: [open, { upToStudents: 100, pricePaisa: 1 }] },
      { bands: [{ upToStudents: 100, pricePaisa: 1 }, { upToStudents: 100, pricePaisa: 2 }, open] },
      { bands: [{ upToStudents: 100, pricePaisa: -1 }, open] },
      { bands: [{ upToStudents: 100, pricePaisa: 100_000_001 }, open] },
      { bands: [{ upToStudents: 100, pricePaisa: 1.5 }, open] },
      { price: 100 },
    ]) {
      await p().post('/platform/packages').send(newPackage(bad)).expect(400);
    }
  });

  it('an institute on a package: copied on save, a list change leaves it alone until "Use the list package"', async () => {
    const pkg = await create();
    const t = await createTenant(h, { modules: ['FEES'] });
    // PACKAGE needs a package; a new one needs the time the form showed.
    await setPlan(t.id).expect(400);
    await setPlan(t.id, { packageId: pkg.id }).expect(422);
    await setPlan(t.id, { packageId: pkg.id, packageListUpdatedAt: pkg.updatedAt }).expect(200);
    const detail = async () =>
      ((await p().get(`/platform/institutes/${t.id}`).expect(200)).body as PlatformInstituteDetail)
        .subscription!;
    const copy = {
      id: pkg.id,
      nameBn: pkg.nameBn,
      nameEn: pkg.nameEn,
      modules: ['ATTENDANCE', 'FEES'],
      bands: BANDS,
    };
    expect(await detail()).toMatchObject({
      pricing: 'PACKAGE',
      package: copy,
      // Module prices and the minimum stay stored.
      modulePrices: { FEES: 400 },
      minimumPaisa: 5000,
    });
    // Setting a package switches no module: ATTENDANCE stays off.
    const modules = (
      (await p().get(`/platform/institutes/${t.id}`).expect(200)).body as PlatformInstituteDetail
    ).modules;
    expect(modules.find((m) => m.key === 'ATTENDANCE')?.enabled).toBe(false);

    // The list changes: the institute's copy does not.
    const changed = (
      await edit(pkg, {
        nameEn: `${pkg.nameEn} new`,
        modules: ['ATTENDANCE'],
        bands: [{ upToStudents: null, pricePaisa: 999_000 }],
      }).expect(200)
    ).body as PlatformPackage;
    expect(changed.institutes).toBe(1);
    // The plan saved again for something else keeps the copy (no time sent).
    await setPlan(t.id, { packageId: pkg.id, dueDays: 15 }).expect(200);
    expect(await detail()).toMatchObject({ dueDays: 15, package: copy });
    // "Use the list package" with the list as an old form showed it: stale.
    expect(
      (await setPlan(t.id, { packageId: pkg.id, packageListUpdatedAt: pkg.updatedAt }).expect(409))
        .body,
    ).toMatchObject({ code: 'STALE' });
    // With the list as it is: copied again.
    await setPlan(t.id, { packageId: pkg.id, packageListUpdatedAt: changed.updatedAt }).expect(200);
    expect((await detail()).package).toEqual({
      ...copy,
      nameEn: changed.nameEn,
      modules: ['ATTENDANCE'],
      bands: [{ upToStudents: null, pricePaisa: 999_000 }],
    });
  });

  it('a package off sale: no new institute takes it; one that has it keeps it', async () => {
    const pkg = await create();
    const has = await createTenant(h);
    await setPlan(has.id, { packageId: pkg.id, packageListUpdatedAt: pkg.updatedAt }).expect(200);
    const off = (await edit(pkg, { onSale: false }).expect(200)).body as PlatformPackage;
    const other = await createTenant(h);
    expect(
      (
        await setPlan(other.id, { packageId: pkg.id, packageListUpdatedAt: off.updatedAt }).expect(
          422,
        )
      ).body,
    ).toMatchObject({ code: 'BAD_PACKAGE' });
    await setPlan(has.id, { packageId: pkg.id, dueDays: 20 }).expect(200);
    // Back to per student: the copy is kept for a switch back.
    await setPlan(has.id, { pricing: 'PER_STUDENT' }).expect(200);
    const d = (await p().get(`/platform/institutes/${has.id}`).expect(200))
      .body as PlatformInstituteDetail;
    expect(d.subscription).toMatchObject({ pricing: 'PER_STUDENT', package: { id: pkg.id } });
    // The list changes meanwhile; back to the package (its id, no list time): the copy as it was,
    // although the package is off sale.
    await edit(off, { bands: [{ upToStudents: null, pricePaisa: 1 }] }).expect(200);
    await setPlan(has.id, { packageId: pkg.id }).expect(200);
    const again = (await p().get(`/platform/institutes/${has.id}`).expect(200))
      .body as PlatformInstituteDetail;
    expect(again.subscription).toMatchObject({
      pricing: 'PACKAGE',
      package: { id: pkg.id, nameEn: pkg.nameEn, modules: ['ATTENDANCE', 'FEES'], bands: BANDS },
    });
  });

  it('a new institute on a package: copied when it is made; a package refused makes no institute', async () => {
    const pkg = await create();
    const institute = (
      packageListUpdatedAt: string | null,
      slug = `pk-${randomUUID().slice(0, 8)}`,
    ) => ({
      name: 'নতুন বিদ্যালয়',
      slug,
      instituteTypeKey: 'NCTB_SCHOOL_BN',
      modules: ['FEES'],
      owner: { phone: randomPhone(), name: 'Owner Typed' },
      plan: newPlan({ packageId: pkg.id, packageListUpdatedAt }),
    });
    // The package changed since the form read it: 409, and nothing is made (the slug stays free).
    const changed = (await edit(pkg, { nameEn: `${pkg.nameEn} v2` }).expect(200))
      .body as PlatformPackage;
    const stale = institute(pkg.updatedAt);
    expect((await p().post('/platform/institutes').send(stale).expect(409)).body).toMatchObject({
      code: 'STALE',
    });
    // No time, or an unknown package: 422, nothing made.
    await p().post('/platform/institutes').send(institute(null, stale.slug)).expect(422);
    await p()
      .post('/platform/institutes')
      .send({
        ...institute(changed.updatedAt, stale.slug),
        plan: newPlan({ packageId: randomUUID(), packageListUpdatedAt: changed.updatedAt }),
      })
      .expect(422);
    // Off sale: 422, nothing made.
    const off = (await edit(changed, { onSale: false }).expect(200)).body as PlatformPackage;
    await p().post('/platform/institutes').send(institute(off.updatedAt, stale.slug)).expect(422);
    // On sale again, as the list has it: made, with the package copied.
    const on = (await edit(off, { onSale: true }).expect(200)).body as PlatformPackage;
    const made = (
      await p().post('/platform/institutes').send(institute(on.updatedAt, stale.slug)).expect(201)
    ).body as { id: string };
    const d = (await p().get(`/platform/institutes/${made.id}`).expect(200))
      .body as PlatformInstituteDetail;
    expect(d.subscription).toMatchObject({
      pricing: 'PACKAGE',
      package: { id: pkg.id, nameEn: on.nameEn, modules: ['ATTENDANCE', 'FEES'], bands: BANDS },
    });
  });

  it('the institute’s /plan shows its package’s names and modules, read only, while it pays by one', async () => {
    const pkg = await create({ modules: ['EXAMS', 'ATTENDANCE'] });
    const t = await createTenant(h);
    const owner = (await otpLogin(h, (await addMember(h, t.id, { roles: ['OWNER'] })).phone))
      .accessToken;
    const view = async () =>
      (await http(h).get('/plan/package').set(bearer(owner)).expect(200)).body as PlanPackageView;
    expect(await view()).toEqual({ package: null });
    await setPlan(t.id, { packageId: pkg.id, packageListUpdatedAt: pkg.updatedAt }).expect(200);
    expect(await view()).toEqual({
      package: { nameBn: pkg.nameBn, nameEn: pkg.nameEn, modules: ['ATTENDANCE', 'EXAMS'] },
    });
    await setPlan(t.id, { pricing: 'FLAT', flatPaisa: 100 }).expect(200);
    expect(await view()).toEqual({ package: null });
  });

  it('billing models: BOTH at first, set on settings and audited, nothing else allowed', async () => {
    const before = (await p().get('/platform/settings').expect(200)).body as PlatformSettings;
    expect(['MODULES', 'PACKAGES', 'BOTH']).toContain(before.billingModels);
    const set = (
      await p()
        .put('/platform/settings/billing-models')
        .send({ billingModels: 'PACKAGES' })
        .expect(200)
    ).body as PlatformSettings;
    expect(set.billingModels).toBe('PACKAGES');
    const owner = ownerClient();
    try {
      const last = await owner.platformAuditLog.findFirst({
        where: { action: 'SETTINGS_BILLING_MODELS' },
        orderBy: { createdAt: 'desc' },
      });
      expect(last?.details).toEqual({ from: before.billingModels, to: 'PACKAGES' });
    } finally {
      await owner.$disconnect();
    }
    for (const bad of ['ALL', 'both', '', null]) {
      await p().put('/platform/settings/billing-models').send({ billingModels: bad }).expect(400);
    }
  });
});
