import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import { appClient, createTenant, ownerClient, setSignedContext } from './helpers.js';

// Self-serve step 2b (docs/plans/self-serve-saas.md → "4a as built: prices and the minimum (2b)",
// SS-2b.4): the prices of CORE, ATTENDANCE, FEES and EXAMS move from tenant_subscriptions' four
// columns into tenant_module_prices, for every subscription that exists at deploy, by a migration
// run as jantrik_platform. The migration's own file is run here as the migration role runs it,
// inside an owner transaction that is always rolled back (as module-keys-backfill.test.ts does):
// the script reaches every institute in the database, and other test files' institutes must never
// see it.

const ROLLBACK = new Error('rolled back on purpose');
const SQL = readFileSync(
  path.resolve(
    import.meta.dirname,
    '../prisma/migrations/20261228102400_module_prices_copy_existing/migration.sql',
  ),
  'utf8',
);

describe('module prices: the old columns copied into rows', () => {
  let app: PrismaClient;
  let owner: PrismaClient;

  /** An owner transaction that is always rolled back; returns what `fn` returned. */
  const rolledBack = async <T>(fn: (tx: TenantTx) => Promise<T>): Promise<T> => {
    let result: { value: T } | undefined;
    await owner
      .$transaction(
        async (tx) => {
          result = { value: await fn(tx) };
          throw ROLLBACK;
        },
        { timeout: 60_000 },
      )
      .catch((error: unknown) => {
        if (error !== ROLLBACK) throw error;
      });
    return result!.value;
  };
  const runMigration = (tx: TenantTx) => tx.$executeRawUnsafe(SQL);

  /** The institute's price rows and both audit trails, read as the owner in its context. */
  const stateOf = async (tx: TenantTx, tenantId: string) => {
    await setSignedContext(tx, { tenantId });
    const prices = await tx.tenantModulePrice.findMany({
      orderBy: { moduleKey: 'asc' },
      select: { moduleKey: true, unitPaisa: true },
    });
    const instituteLogs = await tx.auditLog.count();
    const platformLogs = await tx.platformAuditLog.count({ where: { targetTenantId: tenantId } });
    return { prices, instituteLogs, platformLogs };
  };

  /**
   * An institute whose plan was set before 2b: a subscription with the four columns and no price
   * row (as the owner, in its context: the platform functions no longer write the columns).
   */
  const planBefore = async (prices: [number, number, number, number]) => {
    const t = await createTenant(app);
    await withTenant(owner, t.id, (tx) =>
      tx.tenantSubscription.create({
        data: {
          tenantId: t.id,
          planName: 'Standard',
          corePaisa: prices[0],
          attendancePaisa: prices[1],
          feesPaisa: prices[2],
          examsPaisa: prices[3],
        },
      }),
    );
    return t.id;
  };

  beforeAll(() => {
    app = appClient();
    owner = ownerClient();
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect()]);
  });

  it('runs as jantrik_platform, inserts only, and adds no grant, policy, role or function', () => {
    const code = SQL.replace(/--.*$/gm, '');
    expect(code).toMatch(/^\s*SET ROLE jantrik_platform;/);
    expect(code.trimEnd()).toMatch(/RESET ROLE;$/);
    expect(code).not.toMatch(/\b(GRANT|REVOKE|CREATE|ALTER|DROP|POLICY|DELETE)\b/i);
    expect(code).toMatch(/ON CONFLICT \(tenant_id, module_key\) DO NOTHING/);
    expect(code).not.toMatch(/DO\s+UPDATE|UPDATE\s+(public\.)?\w+\s+SET/i);
  });

  it('a plan from before gets a row for each of the four with its column’s amount, 0 included; not audited', async () => {
    const id = await planBefore([1000, 500, 0, 250]);
    const [before, s] = await rolledBack(async (tx) => {
      const was = await stateOf(tx, id);
      await runMigration(tx);
      return [was, await stateOf(tx, id)];
    });
    expect(before!.prices).toEqual([]);
    expect(s!.prices).toEqual([
      { moduleKey: 'CORE', unitPaisa: 1000 },
      { moduleKey: 'ATTENDANCE', unitPaisa: 500 },
      { moduleKey: 'FEES', unitPaisa: 0 },
      { moduleKey: 'EXAMS', unitPaisa: 250 },
    ]);
    expect([s!.instituteLogs, s!.platformLogs]).toEqual([
      before!.instituteLogs,
      before!.platformLogs,
    ]);
  });

  it('a row already there is kept; a second run changes nothing', async () => {
    const id = await planBefore([1000, 500, 700, 0]);
    await withTenant(owner, id, (tx) =>
      tx.tenantModulePrice.create({ data: { tenantId: id, moduleKey: 'CORE', unitPaisa: 1200 } }),
    );
    const [first, second] = await rolledBack(async (tx) => {
      await runMigration(tx);
      const once = await stateOf(tx, id);
      await runMigration(tx);
      return [once, await stateOf(tx, id)];
    });
    expect(first!.prices).toEqual([
      { moduleKey: 'CORE', unitPaisa: 1200 },
      { moduleKey: 'ATTENDANCE', unitPaisa: 500 },
      { moduleKey: 'FEES', unitPaisa: 700 },
      { moduleKey: 'EXAMS', unitPaisa: 0 },
    ]);
    expect(second).toEqual(first);
  });

  it('an institute without a plan gets nothing', async () => {
    const t = await createTenant(app);
    const s = await rolledBack(async (tx) => {
      await runMigration(tx);
      return stateOf(tx, t.id);
    });
    expect(s.prices).toEqual([]);
  });
});
