import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import { appClient, createTenant } from './helpers.js';

// The evening SMS runs (diary item 11, DI-3b, docs/plans/diary-item-11.md): forced RLS on
// diary_digest_runs in two institutes; one run per institute and day; insert and read only
// (never changed or deleted); the CHECKs on the counts and on the cap's numbers. Runs as
// jantrik_app.

const DENIED = /permission denied/i;
const UNIQUE = /Unique constraint/i;
const RLS = /row-level security/i;
const CHECK = (name: string) => new RegExp(name);

type Run = {
  runDate?: string;
  outcome?: 'SENT' | 'NOTHING_TO_SEND' | 'FAILED_OVER_CAP' | 'EXPIRED';
  phones?: number;
  queued?: number;
  needed?: number | null;
  capLeft?: number | null;
};

describe('diary digest runs RLS', () => {
  let app: PrismaClient;
  let a: string;
  let b: string;

  const inTenant = <T>(tenantId: string, fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(app, tenantId, fn);
  const add = (tenantId: string, run: Run = {}, forTenant = tenantId) =>
    inTenant(tenantId, (tx) =>
      tx.diaryDigestRun.create({
        data: {
          tenantId: forTenant,
          runDate: new Date(`${run.runDate ?? '2026-12-01'}T00:00:00Z`),
          outcome: run.outcome ?? 'SENT',
          phones: run.phones ?? 3,
          queued: run.queued ?? 3,
          needed: run.needed ?? null,
          capLeft: run.capLeft ?? null,
        },
      }),
    );

  beforeAll(async () => {
    app = appClient();
    a = (await createTenant(app, { modules: ['DIARY'] })).id;
    b = (await createTenant(app, { modules: ['DIARY'] })).id;
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it("no context sees nothing; another institute sees, changes and writes none of A's", async () => {
    const row = await add(a);
    expect(await app.diaryDigestRun.findMany()).toEqual([]);
    await inTenant(b, async (tx) => {
      expect(await tx.diaryDigestRun.findMany()).toEqual([]);
    });
    await expect(add(b, { runDate: '2026-12-02' }, a)).rejects.toThrow(RLS);
    expect(
      (await inTenant(a, (tx) => tx.diaryDigestRun.findUniqueOrThrow({ where: { id: row.id } })))
        .queued,
    ).toBe(3);
  });

  it('one run per institute and day; never changed or deleted', async () => {
    await expect(add(a)).rejects.toThrow(UNIQUE);
    // Another institute's run on the same day is its own.
    await add(b);
    const id = (await inTenant(a, (tx) => tx.diaryDigestRun.findFirstOrThrow())).id;
    for (const sql of [
      (tx: TenantTx) => tx.$executeRaw`DELETE FROM diary_digest_runs WHERE id = ${id}::uuid`,
      (tx: TenantTx) =>
        tx.$executeRaw`UPDATE diary_digest_runs SET outcome = 'EXPIRED' WHERE id = ${id}::uuid`,
      (tx: TenantTx) =>
        tx.$executeRaw`UPDATE diary_digest_runs SET queued = 0 WHERE id = ${id}::uuid`,
    ]) {
      await expect(inTenant(a, sql)).rejects.toThrow(DENIED);
    }
  });

  it('the counts, the cap numbers only for FAILED_OVER_CAP, nothing queued unless SENT', async () => {
    let day = 10;
    const next = () => `2026-12-${String(day++).padStart(2, '0')}`;
    const refused: [Run, string][] = [
      [{ phones: -1, queued: 0 }, 'diary_digest_runs_counts'],
      [{ phones: 2, queued: 3 }, 'diary_digest_runs_counts'],
      [{ outcome: 'FAILED_OVER_CAP', queued: 0 }, 'diary_digest_runs_over_cap'],
      [
        { outcome: 'FAILED_OVER_CAP', queued: 0, needed: 5, capLeft: 5 },
        'diary_digest_runs_over_cap',
      ],
      [{ outcome: 'SENT', needed: 5, capLeft: 1 }, 'diary_digest_runs_over_cap'],
      [{ outcome: 'EXPIRED', phones: 0, queued: 1 }, 'diary_digest_runs_counts'],
      [{ outcome: 'NOTHING_TO_SEND', phones: 2, queued: 1 }, 'diary_digest_runs_queued'],
    ];
    for (const [run, check] of refused) {
      await expect(add(a, { ...run, runDate: next() })).rejects.toThrow(CHECK(check));
    }
    await add(a, { outcome: 'FAILED_OVER_CAP', queued: 0, needed: 6, capLeft: 0, runDate: next() });
    await add(a, { outcome: 'EXPIRED', phones: 0, queued: 0, runDate: next() });
    await add(a, { outcome: 'NOTHING_TO_SEND', phones: 0, queued: 0, runDate: next() });
  });
});
