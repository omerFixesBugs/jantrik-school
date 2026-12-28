import { PRICED_MODULES } from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withPlatformSession, type PrismaClient, type TenantTx } from '../src/index.js';
import { appClient, newPlatformSession, ownerClient, platformClient } from './helpers.js';

// Self-serve step 2b (SS-2b.1, SS-2b.2): the list price of every module and the monthly minimum,
// Jantrik's own settings. A global table only jantrik_platform has rights on; set through audited
// platform functions. No price is written in code: the migration's rows are 0. Every change here
// is rolled back (the API's tests read the same database's list).

const DENIED = /permission denied/i;
const ROLLBACK = new Error('rolled back on purpose');

interface Settings {
  monthlyMinimumPaisa: number;
  updatedBy: string | null;
  modulePrices: {
    module: string;
    unitPaisa: number;
    updatedAt: string | null;
    updatedBy: string | null;
  }[];
}

describe('platform list prices and the monthly minimum', () => {
  let app: PrismaClient;
  let platform: PrismaClient;
  let owner: PrismaClient;
  let session: { adminId: string; tokenHash: string };

  /** One platform transaction, always rolled back; returns what `fn` returned. */
  const rolledBack = async <T>(fn: (tx: TenantTx) => Promise<T>): Promise<T> => {
    let result: { value: T } | undefined;
    await withPlatformSession(platform, session.tokenHash, async (tx) => {
      result = { value: await fn(tx) };
      throw ROLLBACK;
    }).catch((error: unknown) => {
      if (error !== ROLLBACK) throw error;
    });
    return result!.value;
  };
  const settings = async (tx: TenantTx) => {
    const [row] = await tx.$queryRaw<{ v: Settings }[]>`SELECT platform_get_settings() AS v`;
    return row!.v;
  };
  const setPrices = (tx: TenantTx, prices: unknown) =>
    tx.$executeRaw`SELECT platform_set_module_prices(${JSON.stringify(prices)}::jsonb, '127.0.0.1')`;
  /** This transaction's audit entries of `action` (newest first, as the platform reads them). */
  const auditOf = async (tx: TenantTx, action: string, since: Date) => {
    const rows = await tx.$queryRaw<
      { admin_name: string | null; action: string; created_at: Date; details: unknown }[]
    >`SELECT * FROM platform_list_audit(NULL, NULL, 50)`;
    return rows
      .filter((r) => r.action === action && r.created_at >= since)
      .map((r) => ({ admin: r.admin_name, details: r.details }));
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

  it('the new functions refuse without a platform session', async () => {
    for (const sql of [
      `SELECT platform_set_module_prices('{"CORE": 1}', NULL)`,
      `SELECT platform_set_monthly_minimum(0, NULL)`,
    ]) {
      await expect(platform.$queryRawUnsafe(sql)).rejects.toThrow(/platform session required/);
    }
  });

  it('only jantrik_platform has rights on the list: SELECT, INSERT, UPDATE; nobody deletes', async () => {
    const [row] = await owner.$queryRaw<{ granted: string[] }[]>`
      SELECT ARRAY(
        SELECT r || ':' || p
        FROM unnest(ARRAY['jantrik_app', 'jantrik_platform', 'jantrik_platform_app',
                          'jantrik_login_app', 'jantrik_ingest_app']) AS r
        CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p
        WHERE has_table_privilege(r, 'platform_module_prices', p)
        ORDER BY 1) AS granted`;
    expect(row!.granted).toEqual([
      'jantrik_platform:INSERT',
      'jantrik_platform:SELECT',
      'jantrik_platform:UPDATE',
    ]);
    await expect(app.$queryRaw`SELECT * FROM platform_module_prices`).rejects.toThrow(DENIED);
    // The app reads only the SMS rate of the settings row, never the minimum.
    await expect(
      app.$queryRaw`SELECT monthly_minimum_paisa FROM platform_settings`,
    ).rejects.toThrow(DENIED);
  });

  it('every module has a row, written by the migration at 0; the settings list them CORE first', async () => {
    const [row] = await owner.$queryRaw<{ keys: string[]; default_paisa: string | null }[]>`
      SELECT ARRAY(SELECT p.module_key::text AS k FROM platform_module_prices p
                   ORDER BY p.module_key) AS keys,
             (SELECT column_default FROM information_schema.columns
              WHERE table_name = 'platform_module_prices' AND column_name = 'unit_paisa')
               AS default_paisa`;
    expect(row!.keys).toEqual([...PRICED_MODULES]);
    expect(row!.default_paisa).toBe('0');
    const s = await rolledBack(settings);
    expect(s.modulePrices.map((p) => p.module)).toEqual([...PRICED_MODULES]);
    expect(s.modulePrices.every((p) => Number.isInteger(p.unitPaisa) && p.unitPaisa >= 0)).toBe(
      true,
    );
  });

  it('a price no admin has changed has neither a time nor a name (not the migration’s time)', async () => {
    const s = await rolledBack(settings);
    const untouched = s.modulePrices.filter((p) => p.updatedBy === null);
    // The API's tests change a few of the list's prices in this database, never every one.
    expect(untouched.length).toBeGreaterThan(0);
    expect(untouched.map((p) => [p.module, p.updatedAt])).toEqual(
      untouched.map((p) => [p.module, null]),
    );
  });

  it('sets any prices at once; only a change is written and audited, with who and when', async () => {
    const since = new Date(Date.now() - 1000);
    const { before, after, audit, silent } = await rolledBack(async (tx) => {
      const was = await settings(tx);
      const price = (s: Settings, m: string) => s.modulePrices.find((p) => p.module === m)!;
      const core = price(was, 'CORE').unitPaisa;
      // CORE changes; FEES is set to what it already is.
      await setPrices(tx, { CORE: core + 150, FEES: price(was, 'FEES').unitPaisa });
      const now = await settings(tx);
      const logged = await auditOf(tx, 'SETTINGS_MODULE_PRICES', since);
      // Nothing changed: nothing written.
      await setPrices(tx, { CORE: core + 150 });
      const again = await auditOf(tx, 'SETTINGS_MODULE_PRICES', since);
      return { before: was, after: now, audit: logged, silent: again };
    });
    const core = before.modulePrices.find((p) => p.module === 'CORE')!.unitPaisa;
    const fees = before.modulePrices.find((p) => p.module === 'FEES')!;
    expect(after.modulePrices.find((p) => p.module === 'CORE')).toMatchObject({
      unitPaisa: core + 150,
      updatedBy: expect.any(String),
      updatedAt: expect.any(String),
    });
    expect(after.modulePrices.find((p) => p.module === 'FEES')).toEqual(fees);
    expect(audit).toEqual([
      { admin: expect.any(String), details: { from: { CORE: core }, to: { CORE: core + 150 } } },
    ]);
    expect(silent).toHaveLength(1);
  });

  it('refuses an unknown module, a fraction, a negative or too large a price, or none', async () => {
    for (const bad of [
      {},
      { NOT_A_MODULE: 1 },
      { CORE: 1.5 },
      { CORE: -1 },
      { CORE: 100_000_001 },
      { CORE: '100' },
      [100],
    ]) {
      await expect(rolledBack((tx) => setPrices(tx, bad))).rejects.toThrow(/PLATFORM_BAD_PRICES/);
    }
  });

  it('the monthly minimum: set, audited from and to, in range', async () => {
    const since = new Date(Date.now() - 1000);
    const { was, now, audit } = await rolledBack(async (tx) => {
      const before = await settings(tx);
      await tx.$executeRaw`SELECT platform_set_monthly_minimum(${before.monthlyMinimumPaisa + 2500}::int, '127.0.0.1')`;
      return {
        was: before,
        now: await settings(tx),
        audit: await auditOf(tx, 'SETTINGS_MONTHLY_MINIMUM', since),
      };
    });
    expect(now.monthlyMinimumPaisa).toBe(was.monthlyMinimumPaisa + 2500);
    expect(now.updatedBy).toEqual(expect.any(String));
    expect(audit.map((a) => a.details)).toEqual([
      { from: was.monthlyMinimumPaisa, to: was.monthlyMinimumPaisa + 2500 },
    ]);
    for (const bad of [-1, 100_000_001, null]) {
      await expect(
        rolledBack((tx) => tx.$executeRaw`SELECT platform_set_monthly_minimum(${bad}::int, NULL)`),
      ).rejects.toThrow(/PLATFORM_BAD_PRICES/);
    }
  });

  it('a list change never touches an institute’s own prices', async () => {
    // The list and an institute's prices are different rows: no function copies between them yet
    // (step 5's billing_subscribe will, once, at subscribe).
    const [row] = await owner.$queryRaw<{ fns: string[] }[]>`
      SELECT ARRAY(SELECT p.proname::text FROM pg_proc p
                   WHERE p.pronamespace = 'public'::regnamespace
                     AND p.prosrc LIKE '%platform_module_prices%'
                     AND p.prosrc LIKE '%tenant_module_prices%'
                   ORDER BY 1) AS fns`;
    expect(row!.fns).toEqual([]);
  });
});
