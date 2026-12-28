import { describe, expect, it } from 'vitest';
import {
  PACKAGE_MAX_BANDS,
  packageBandFor,
  packageBandsSchema,
  packageModulesOff,
  platformBillingModelsSchema,
  platformCreateInstituteSchema,
  platformCreatePackageSchema,
  platformMovePackageSchema,
  platformSetPlanSchema,
  platformUpdatePackageSchema,
  zeroModulePrices,
} from './platform.js';

// Self-serve step 2c (docs/plans/self-serve-saas.md → "4a as built: packages (2c)"): the list's
// packages, their bands, and a plan on a package. No package is written in code: these values are
// the tests' own.

const ID = '8d0f3c1e-6a59-4b8e-9d65-2f4a5b6c7d8e';
const SEEN = '2026-12-28T10:15:30.123456+00:00';
const open = { upToStudents: null, pricePaisa: 500_000 };
const bands = [
  { upToStudents: 200, pricePaisa: 150_000 },
  { upToStudents: 500, pricePaisa: 300_000 },
  open,
];
const pkg = { nameBn: 'মানক', nameEn: 'Standard', modules: ['ATTENDANCE', 'FEES'], bands };

describe('package bands', () => {
  it('at least one, rising, one open band and it is last, whole paisa in range', () => {
    for (const ok of [[open], bands, [{ upToStudents: 1, pricePaisa: 0 }, open]]) {
      expect(packageBandsSchema.safeParse(ok).success, JSON.stringify(ok)).toBe(true);
    }
    const many = [
      ...Array.from({ length: PACKAGE_MAX_BANDS - 1 }, (_, i) => ({
        upToStudents: (i + 1) * 10,
        pricePaisa: i,
      })),
      open,
    ];
    expect(packageBandsSchema.safeParse(many).success).toBe(true);
    for (const bad of [
      [], // none
      [{ upToStudents: 200, pricePaisa: 100 }], // no open band
      [open, { upToStudents: 200, pricePaisa: 100 }], // the open band not last
      [open, open], // two open bands
      [{ upToStudents: 200, pricePaisa: 1 }, { upToStudents: 200, pricePaisa: 2 }, open], // equal
      [{ upToStudents: 300, pricePaisa: 1 }, { upToStudents: 200, pricePaisa: 2 }, open], // falling
      [{ upToStudents: 0, pricePaisa: 1 }, open], // no students
      [{ upToStudents: 1_000_001, pricePaisa: 1 }, open], // too many
      [{ upToStudents: 2.5, pricePaisa: 1 }, open], // not whole
      [{ upToStudents: 200, pricePaisa: -1 }, open], // below ৳0
      [{ upToStudents: 200, pricePaisa: 100_000_001 }, open], // above ৳10,00,000
      [{ upToStudents: 200, pricePaisa: 1.5 }, open], // not whole paisa
      [{ pricePaisa: 1 }], // the open band must say so
      [{ ...open, extra: 1 }], // an unknown field
      [...many.slice(0, -1), { upToStudents: 1000, pricePaisa: 1 }, open], // 21 bands
    ]) {
      expect(packageBandsSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('the band for a count: up to its upper count, the open band above the rest', () => {
    expect([0, 200, 201, 500, 501, 10_000].map((n) => packageBandFor(bands, n))).toEqual([
      bands[0],
      bands[0],
      bands[1],
      bands[1],
      open,
      open,
    ]);
    expect(packageBandFor([], 5)).toBeUndefined();
  });
});

describe('packages', () => {
  it('a new package: names, modules (never CORE, none twice, none at all is fine), off sale unless asked', () => {
    expect(platformCreatePackageSchema.parse({ ...pkg, nameBn: '  মানক ' })).toEqual({
      ...pkg,
      nameBn: 'মানক',
      onSale: false,
    });
    expect(platformCreatePackageSchema.parse({ ...pkg, modules: [], onSale: true }).onSale).toBe(
      true,
    );
    for (const bad of [
      { ...pkg, nameBn: '  ' },
      { ...pkg, nameEn: 'x'.repeat(61) },
      { ...pkg, modules: ['CORE'] },
      { ...pkg, modules: ['FEES', 'FEES'] },
      { ...pkg, modules: ['NOPE'] },
      { ...pkg, bands: [] },
      { ...pkg, price: 100 },
    ]) {
      expect(platformCreatePackageSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('an edit sends every field and the updatedAt it showed; a move goes up or down', () => {
    const edit = { ...pkg, onSale: true, updatedAt: SEEN };
    // The time is kept as sent, microseconds too: the database compares it exactly.
    expect(platformUpdatePackageSchema.parse(edit).updatedAt).toBe(SEEN);
    const { updatedAt: _seen, ...noTime } = edit;
    const { onSale: _onSale, ...noOnSale } = edit;
    for (const bad of [noTime, noOnSale, { ...edit, updatedAt: '28 Dec 2026' }]) {
      expect(platformUpdatePackageSchema.safeParse(bad).success).toBe(false);
    }
    expect(platformMovePackageSchema.safeParse({ direction: 'UP' }).success).toBe(true);
    expect(platformMovePackageSchema.safeParse({ direction: 'DOWN' }).success).toBe(true);
    expect(platformMovePackageSchema.safeParse({ direction: 'LEFT' }).success).toBe(false);
    // Nothing else, as every package schema.
    expect(platformMovePackageSchema.safeParse({ direction: 'UP', places: 3 }).success).toBe(false);
  });

  it('the package’s modules that are off at the institute, in the package’s order', () => {
    expect(packageModulesOff(['ATTENDANCE', 'FEES', 'EXAMS'], ['CORE', 'FEES'])).toEqual([
      'ATTENDANCE',
      'EXAMS',
    ]);
    expect(packageModulesOff([], ['CORE'])).toEqual([]);
  });

  it('billing models: MODULES, PACKAGES or BOTH', () => {
    for (const billingModels of ['MODULES', 'PACKAGES', 'BOTH']) {
      expect(platformBillingModelsSchema.safeParse({ billingModels }).success).toBe(true);
    }
    for (const billingModels of ['ALL', 'both', '', null]) {
      expect(platformBillingModelsSchema.safeParse({ billingModels }).success).toBe(false);
    }
    // Nothing else.
    expect(
      platformBillingModelsSchema.safeParse({ billingModels: 'BOTH', smsCostPerSegmentPaisa: 1 })
        .success,
    ).toBe(false);
  });
});

describe('a plan on a package', () => {
  const plan = {
    planName: 'Standard',
    pricing: 'PACKAGE',
    modulePrices: zeroModulePrices(),
    minimumPaisa: 0,
    trialEndsOn: null,
    billingStartsOn: null,
  } as const;

  it('PACKAGE needs a package; a list time needs a package; module prices and the minimum stay required', () => {
    const ok = { ...plan, packageId: ID, packageListUpdatedAt: SEEN };
    expect(platformSetPlanSchema.parse(ok)).toMatchObject({
      pricing: 'PACKAGE',
      packageId: ID,
      packageListUpdatedAt: SEEN,
    });
    // The current package kept as copied: no time.
    expect(platformSetPlanSchema.safeParse({ ...ok, packageListUpdatedAt: null }).success).toBe(
      true,
    );
    // Other pricing: no package (the copy is kept), or one carried along.
    expect(platformSetPlanSchema.parse({ ...plan, pricing: 'PER_STUDENT' })).toMatchObject({
      packageId: null,
      packageListUpdatedAt: null,
    });
    expect(platformSetPlanSchema.safeParse({ ...ok, pricing: 'FLAT' }).success).toBe(true);
    const { modulePrices: _prices, ...noPrices } = ok;
    const { minimumPaisa: _minimum, ...noMinimum } = ok;
    for (const [bad, path] of [
      [plan, 'packageId'],
      [{ ...plan, packageId: null }, 'packageId'],
      [{ ...plan, pricing: 'PER_STUDENT', packageListUpdatedAt: SEEN }, 'packageListUpdatedAt'],
      [{ ...ok, packageId: 'not-a-uuid' }, 'packageId'],
      [{ ...ok, packageListUpdatedAt: '2026-12-28' }, 'packageListUpdatedAt'],
      [noPrices, 'modulePrices'],
      [noMinimum, 'minimumPaisa'],
    ] as const) {
      const result = platformSetPlanSchema.safeParse(bad);
      expect(result.success, JSON.stringify(bad)).toBe(false);
      expect(result.error?.issues.map((i) => i.path.join('.'))).toContain(path);
    }
  });

  it('a new institute’s plan follows the same rule', () => {
    const institute = {
      name: 'নতুন বিদ্যালয়',
      slug: 'new-school',
      instituteTypeKey: 'NCTB_SCHOOL_BN',
      owner: { phone: '01712345678', name: 'Owner' },
    };
    const { trialEndsOn: _t, billingStartsOn: _b, ...newPlan } = plan;
    expect(
      platformCreateInstituteSchema.safeParse({
        ...institute,
        plan: { ...newPlan, packageId: ID, packageListUpdatedAt: SEEN },
      }).success,
    ).toBe(true);
    expect(platformCreateInstituteSchema.safeParse({ ...institute, plan: newPlan }).success).toBe(
      false,
    );
  });
});
