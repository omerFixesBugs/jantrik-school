import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { zeroModulePrices } from '@jantrik/shared';
import { withPlatformSession, withTenant, type PrismaClient } from '../src/index.js';
import {
  appClient,
  createTenant,
  newPlatformSession,
  ownerClient,
  platformClient,
} from './helpers.js';

// Self-serve step 2c (SS-2c.4): tenant_package_bands, the institute's copy of its package's bands.
// A tenant table under forced RLS: the institute reads its own rows, never another's, and writes
// none (only the platform functions do, and only they replace a copy).

const DENIED = /permission denied/i;

describe('tenant_package_bands isolation', () => {
  let app: PrismaClient;
  let platform: PrismaClient;
  let owner: PrismaClient;
  let session: { tokenHash: string };
  let packageId: string;
  let packageSeenAt: string;

  /** An institute on the test's package: bands 100 → ৳1,000 and open → `top` paisa. */
  const onPackage = async () => {
    const t = await createTenant(app);
    const prices = JSON.stringify(zeroModulePrices());
    await withPlatformSession(
      platform,
      session.tokenHash,
      (tx) => tx.$executeRaw`SELECT platform_set_plan(${t.id}::uuid, 'Package', 'PACKAGE',
        ${prices}::jsonb, 0, 0, ${packageId}::uuid, ${packageSeenAt}::timestamptz, 'MONTHLY', 0, 10,
        NULL, NULL, NULL)`,
    );
    return t;
  };

  beforeAll(async () => {
    app = appClient();
    platform = platformClient();
    owner = ownerClient();
    session = await newPlatformSession(owner);
    const bands = JSON.stringify([
      { upToStudents: 100, pricePaisa: 100_000 },
      { upToStudents: null, pricePaisa: 200_000 },
    ]);
    packageId = await withPlatformSession(platform, session.tokenHash, async (tx) => {
      const [row] = await tx.$queryRaw<{ id: string }[]>`
        SELECT platform_create_package('প্যাকেজ', ${`Bands RLS ${randomUUID().slice(0, 6)}`},
          '["ATTENDANCE"]'::jsonb, ${bands}::jsonb, true, NULL)::text AS id`;
      return row!.id;
    });
    const [listed] = await withPlatformSession(platform, session.tokenHash, async (tx) => {
      const [row] = await tx.$queryRaw<{ v: { id: string; updatedAt: string }[] }[]>`
        SELECT platform_list_packages() AS v`;
      return row!.v.filter((p) => p.id === packageId);
    });
    packageSeenAt = listed!.updatedAt;
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), platform.$disconnect(), owner.$disconnect()]);
  });

  it('an institute reads its own bands only', async () => {
    const a = await onPackage();
    const b = await onPackage();
    const seenByA = await withTenant(app, a.id, (tx) =>
      tx.tenantPackageBand.findMany({ orderBy: { upToStudents: { sort: 'asc', nulls: 'last' } } }),
    );
    expect(seenByA.map((r) => [r.tenantId, r.upToStudents, r.pricePaisa])).toEqual([
      [a.id, 100, 100_000],
      [a.id, null, 200_000],
    ]);
    const bRow = await withTenant(app, b.id, (tx) => tx.tenantPackageBand.findFirstOrThrow());
    expect(
      await withTenant(app, a.id, (tx) =>
        tx.tenantPackageBand.findUnique({ where: { id: bRow.id } }),
      ),
    ).toBeNull();
    // No context, no rows.
    expect(await app.tenantPackageBand.findMany()).toEqual([]);
  });

  it('an institute writes none: no insert, update or delete, not even its own', async () => {
    const a = await onPackage();
    const b = await onPackage();
    await expect(
      withTenant(app, a.id, (tx) =>
        tx.tenantPackageBand.updateMany({ data: { pricePaisa: 0 }, where: {} }),
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, a.id, (tx) => tx.$executeRaw`DELETE FROM tenant_package_bands`),
    ).rejects.toThrow(DENIED);
    for (const tenantId of [a.id, b.id]) {
      await expect(
        withTenant(app, a.id, (tx) =>
          tx.tenantPackageBand.create({ data: { tenantId, upToStudents: 50, pricePaisa: 0 } }),
        ),
      ).rejects.toThrow(DENIED);
    }
  });

  it('only the platform functions’ owner writes, and it never updates a band; the owner role sees none without a context', async () => {
    const privileges = async (role: string) => {
      const [row] = await owner.$queryRaw<{ privileges: string[] }[]>`
        SELECT ARRAY(SELECT p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p
                     WHERE has_table_privilege(${role}, 'tenant_package_bands', p)) AS privileges`;
      return row!.privileges;
    };
    expect(await privileges('jantrik_platform')).toEqual(['SELECT', 'INSERT', 'DELETE']);
    expect(await privileges('jantrik_app')).toEqual(['SELECT']);
    expect(await privileges('jantrik_platform_app')).toEqual([]);
    // Forced RLS: the table owner sees no institute's rows without a context either.
    await onPackage();
    expect(await owner.tenantPackageBand.count()).toBe(0);
  });

  it('a band is 1 to 1,000,000 students at ৳0 to ৳10,00,000, one per count and one open band', async () => {
    const a = await onPackage();
    for (const data of [{ pricePaisa: -1 }, { pricePaisa: 100_000_001 }]) {
      await expect(
        withTenant(owner, a.id, (tx) =>
          tx.tenantPackageBand.updateMany({ where: { upToStudents: 100 }, data }),
        ),
      ).rejects.toThrow(/tenant_package_bands_price/);
    }
    for (const upToStudents of [0, 1_000_001]) {
      await expect(
        withTenant(owner, a.id, (tx) =>
          tx.tenantPackageBand.updateMany({ where: { upToStudents: 100 }, data: { upToStudents } }),
        ),
      ).rejects.toThrow(/tenant_package_bands_up_to/);
    }
    for (const upToStudents of [100, null]) {
      await expect(
        withTenant(owner, a.id, (tx) =>
          tx.tenantPackageBand.create({ data: { tenantId: a.id, upToStudents, pricePaisa: 1 } }),
        ),
      ).rejects.toThrow(/Unique constraint|duplicate key/i);
    }
  });
});
