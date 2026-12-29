import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlatformPrismaService } from './platform-prisma.service.js';
import { PlatformSystemService } from './platform-system.js';

// The system run's transaction (SS-3.5; the review of #212): a lock-then-read money path, so it
// runs READ COMMITTED only, read back inside the transaction as withPlatformSession does (MD-31,
// docs/database.md → Querying). At any other level it refuses before the system function runs.

/** What the lapse returns here: one lapsed now, one an earlier run left unmoved (SF1). */
const lapse = {
  lapsed: [{ tenantId: 't-1', accessEndsOn: '2027-01-02' }],
  pending: [
    { tenantId: 't-0', accessEndsOn: '2027-01-01' },
    { tenantId: 't-1', accessEndsOn: '2027-01-02' },
  ],
};

/** A platform client whose transaction reports `level` and whose system run returns `result`. */
const service = (level: string, result = { created: 2, skipped: { exists: 1 } }) => {
  const queries: string[] = [];
  const tx = {
    $queryRaw: vi.fn((strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      queries.push(sql);
      if (sql.includes('transaction_isolation')) return Promise.resolve([{ level }]);
      if (sql.includes('platform_system_generate_invoices'))
        return Promise.resolve([{ v: result }]);
      if (sql.includes('platform_system_lapse')) return Promise.resolve([{ v: lapse }]);
      return Promise.reject(new Error(`unexpected query: ${sql}`));
    }),
  };
  const prisma = {
    client: { $transaction: vi.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)) },
  } as unknown as PlatformPrismaService;
  return { system: new PlatformSystemService(prisma), queries };
};

afterEach(() => vi.restoreAllMocks());

describe('PlatformSystemService', () => {
  it('runs the system function in a READ COMMITTED transaction and logs the counts only', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { system, queries } = service('read committed');
    await expect(system.generateInvoices()).resolves.toEqual({
      created: 2,
      skipped: { exists: 1 },
    });
    expect(queries).toHaveLength(2);
    expect(queries[0]).toContain("current_setting('transaction_isolation')");
    expect(queries[1]).toContain('platform_system_generate_invoices()');
    expect(log).toHaveBeenCalledWith('Monthly invoices: 2 created; skipped: exists 1');
  });

  it('refuses at any other level, before the system function runs', async () => {
    for (const level of ['repeatable read', 'serializable', 'read uncommitted']) {
      const { system, queries } = service(level);
      await expect(system.generateInvoices(), level).rejects.toThrow(/not READ COMMITTED.*MD-31/);
      await expect(system.lapseTrials(), level).rejects.toThrow(/not READ COMMITTED.*MD-31/);
      expect(queries.some((q) => q.includes('platform_system_'))).toBe(false);
    }
  });

  // Self-serve step 4a (SS-4a.4): the trial lapse, in the same kind of transaction.
  it('runs the trial lapse in a READ COMMITTED transaction and returns the lapsed and the unmoved', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { system, queries } = service('read committed');
    await expect(system.lapseTrials()).resolves.toEqual(lapse);
    expect(queries).toHaveLength(2);
    expect(queries[0]).toContain("current_setting('transaction_isolation')");
    expect(queries[1]).toContain('platform_system_lapse()');
    // It logs nothing of them: the job logs its counts.
    expect(log).not.toHaveBeenCalled();
  });
});
