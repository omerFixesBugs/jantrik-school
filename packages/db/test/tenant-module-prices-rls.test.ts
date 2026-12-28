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

// Self-serve step 2b (SS-2b.3): tenant_module_prices, the institute's own price of each module.
// A tenant table under forced RLS: the institute reads its own rows, never another's, and writes
// none (only the platform functions do); nobody deletes one.

const DENIED = /permission denied/i;

describe('tenant_module_prices isolation', () => {
  let app: PrismaClient;
  let platform: PrismaClient;
  let owner: PrismaClient;
  let session: { tokenHash: string };

  /** An institute with a plan: every module's row, CORE at `core` paisa. */
  const withPrices = async (core: number) => {
    const t = await createTenant(app);
    const prices = JSON.stringify({ ...zeroModulePrices(), CORE: core });
    await withPlatformSession(
      platform,
      session.tokenHash,
      (tx) => tx.$executeRaw`SELECT platform_set_plan(${t.id}::uuid, 'Standard', 'PER_STUDENT',
        ${prices}::jsonb, 0, 0, NULL, NULL, 'MONTHLY', 0, 10, NULL, NULL, NULL)`,
    );
    return t;
  };

  beforeAll(async () => {
    app = appClient();
    platform = platformClient();
    owner = ownerClient();
    session = await newPlatformSession(owner);
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), platform.$disconnect(), owner.$disconnect()]);
  });

  it('an institute reads its own prices only', async () => {
    const a = await withPrices(1000);
    const b = await withPrices(2000);
    const seenByA = await withTenant(app, a.id, (tx) => tx.tenantModulePrice.findMany());
    expect(new Set(seenByA.map((p) => p.tenantId))).toEqual(new Set([a.id]));
    expect(seenByA.find((p) => p.moduleKey === 'CORE')?.unitPaisa).toBe(1000);
    const bRow = await withTenant(app, b.id, (tx) =>
      tx.tenantModulePrice.findFirstOrThrow({ where: { moduleKey: 'CORE' } }),
    );
    expect(
      await withTenant(app, a.id, (tx) =>
        tx.tenantModulePrice.findUnique({ where: { id: bRow.id } }),
      ),
    ).toBeNull();
    // No context, no rows.
    expect(await app.tenantModulePrice.findMany()).toEqual([]);
  });

  it('an institute writes none: no insert, update or delete, not even its own', async () => {
    const a = await withPrices(1000);
    const b = await withPrices(2000);
    await expect(
      withTenant(app, a.id, (tx) =>
        tx.tenantModulePrice.updateMany({ data: { unitPaisa: 0 }, where: {} }),
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, a.id, (tx) => tx.$executeRaw`DELETE FROM tenant_module_prices`),
    ).rejects.toThrow(DENIED);
    for (const tenantId of [a.id, b.id]) {
      await expect(
        withTenant(app, a.id, (tx) =>
          tx.tenantModulePrice.create({ data: { tenantId, moduleKey: 'DIARY', unitPaisa: 0 } }),
        ),
      ).rejects.toThrow(DENIED);
    }
  });

  it('the platform functions’ owner may not delete one, and the owner role sees none without a context', async () => {
    const [row] = await owner.$queryRaw<{ privileges: string[] }[]>`
      SELECT ARRAY(SELECT p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p
                   WHERE has_table_privilege('jantrik_platform', 'tenant_module_prices', p))
        AS privileges`;
    expect(row!.privileges).toEqual(['SELECT', 'INSERT', 'UPDATE']);
    const [app_] = await owner.$queryRaw<{ privileges: string[] }[]>`
      SELECT ARRAY(SELECT p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p
                   WHERE has_table_privilege('jantrik_app', 'tenant_module_prices', p))
        AS privileges`;
    expect(app_!.privileges).toEqual(['SELECT']);
    // Forced RLS: the table owner sees no institute's rows without a context either.
    await withPrices(500);
    expect(await owner.tenantModulePrice.count()).toBe(0);
  });

  it('a price is whole paisa from ৳0 to ৳10,00,000, one row per module', async () => {
    const a = await withPrices(1000);
    for (const unitPaisa of [-1, 100_000_001]) {
      await expect(
        withTenant(owner, a.id, (tx) =>
          tx.tenantModulePrice.update({
            where: { tenantId_moduleKey: { tenantId: a.id, moduleKey: 'CORE' } },
            data: { unitPaisa },
          }),
        ),
      ).rejects.toThrow(/tenant_module_prices_unit/);
    }
    await expect(
      withTenant(owner, a.id, (tx) =>
        tx.tenantModulePrice.create({ data: { tenantId: a.id, moduleKey: 'CORE', unitPaisa: 1 } }),
      ),
    ).rejects.toThrow(/Unique constraint|duplicate key/i);
  });
});
