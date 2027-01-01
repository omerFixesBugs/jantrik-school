import { Logger } from '@nestjs/common';
import type { PlatformGenerateResult } from '@jantrik/shared';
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

/** The offer as platform_system_billing_offer returns it (the tests' own prices). */
const offer = { models: 'BOTH', minimumPaisa: 0, onSale: true, version: 'v' };

/** What platform_system_record_student_days returns here (SS-5a2.2). */
const studentDays = { day: '2027-01-15', institutes: 12, written: 11 };

/** What platform_system_lift returns here (SS-5b.11): the institutes it lifted. */
const lifted = { lifted: ['0190e000-0000-7000-8000-000000000001'] };

/** A platform client whose transaction reports `level` and whose system run returns `result`. */
const service = (
  level: string,
  result: PlatformGenerateResult = { created: 2, skipped: { exists: 1 } },
) => {
  const queries: string[] = [];
  const tx = {
    $queryRaw: vi.fn((strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      queries.push(sql);
      if (sql.includes('transaction_isolation')) return Promise.resolve([{ level }]);
      if (sql.includes('platform_system_generate_invoices'))
        return Promise.resolve([{ v: result }]);
      if (sql.includes('platform_system_lapse')) return Promise.resolve([{ v: lapse }]);
      if (sql.includes('platform_system_first_invoices')) return Promise.resolve([{ v: result }]);
      if (sql.includes('platform_system_billing_offer')) return Promise.resolve([{ v: offer }]);
      if (sql.includes('platform_system_record_student_days'))
        return Promise.resolve([{ v: studentDays }]);
      if (sql.includes('platform_system_lift')) return Promise.resolve([{ v: lifted }]);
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
      await expect(system.firstInvoices(), level).rejects.toThrow(/not READ COMMITTED.*MD-31/);
      await expect(system.recordStudentDays(), level).rejects.toThrow(/not READ COMMITTED.*MD-31/);
      await expect(system.lift(), level).rejects.toThrow(/not READ COMMITTED.*MD-31/);
      // Self-serve step 6a: the sign-up's steps, its nightly sweep, and an admission code (whose
      // budgets are never spent).
      const id = '0190e000-0000-7000-8000-000000000001';
      for (const call of [
        () => system.signupMode(),
        () => system.signupUserReady(id, id, true),
        () => system.signupResumable('0'.repeat(64)),
        () =>
          system.admissionCode(
            { tenantId: id, day: '2027-01-01', phone: '+8801711000000', body: 'x', segments: 1 },
            () => {
              throw new Error('the budgets were asked');
            },
          ),
        () => system.signupInstituteReady(id),
        () => system.registerInstitute(id),
        () => system.signupFailed(id, 'INTERNAL'),
        () => system.signupSweep(),
      ]) {
        await expect(call(), level).rejects.toThrow(/not READ COMMITTED.*MD-31/);
      }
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

  // Self-serve step 5a (SS-5a.7, SS-5a.10): the first invoices, logged as counts only (the skips
  // worth reading), and the offer for /billing, which logs nothing.
  it('runs the first invoices and reads the offer in READ COMMITTED transactions', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { system, queries } = service('read committed', {
      created: 1,
      skipped: { exists: 4, voided: 1, noPlan: 9 },
    });
    await expect(system.firstInvoices()).resolves.toMatchObject({ created: 1 });
    expect(queries[1]).toContain('platform_system_first_invoices()');
    expect(log).toHaveBeenCalledWith(
      'First invoices: 1 created; 1 held by a void, 0 free, 0 too large',
    );
    log.mockClear();
    await expect(system.billingOffer()).resolves.toEqual(offer);
    expect(queries[3]).toContain('platform_system_billing_offer()');
    expect(log).not.toHaveBeenCalled();
  });

  // Self-serve step 5a-2 (SS-5a2.2): the day's student counts, in the same kind of transaction,
  // logged as counts only (never an institute).
  it('records the day’s student counts in a READ COMMITTED transaction and logs the counts only', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { system, queries } = service('read committed');
    await expect(system.recordStudentDays()).resolves.toEqual(studentDays);
    expect(queries).toHaveLength(2);
    expect(queries[0]).toContain("current_setting('transaction_isolation')");
    expect(queries[1]).toContain('platform_system_record_student_days()');
    expect(log).toHaveBeenCalledWith('Student days: 2027-01-15, 11 written of 12 institutes');
  });

  // Self-serve step 5b (SS-5b.11): the lift's safety run, in the same kind of transaction; the
  // job logs its count, this nothing.
  it('runs the lift in a READ COMMITTED transaction and returns the institutes it lifted', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { system, queries } = service('read committed');
    await expect(system.lift()).resolves.toEqual(lifted);
    expect(queries).toHaveLength(2);
    expect(queries[0]).toContain("current_setting('transaction_isolation')");
    expect(queries[1]).toContain('platform_system_lift()');
    expect(log).not.toHaveBeenCalled();
  });
});
