import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient, withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import {
  balanceOf,
  createFund,
  disburse,
  donate,
  donationsInstitute,
  transfer,
  voidEntry,
  type DonationsInstitute,
  type MoneyTable,
} from './donations-support.js';
import { APP_URL } from './env.js';
import { appClient, withTenantAt, type IsolationLevelName } from './helpers.js';

/** A small seeded PRNG (mulberry32): the same seed replays the same operations. */
function prng(seed: number) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
    chance: (p: number) => next() < p,
  };
}
type Rnd = ReturnType<typeof prng>;

interface Fund {
  id: string;
  name: string;
  restricted: boolean;
}

/** An entry as the model keeps it: what it moved, and whether it is still live. */
interface Entry {
  id: string;
  table: MoneyTable;
  /** Per fund: what the entry added (+) or took (−) while live. */
  moves: [fundId: string, paisa: number][];
  live: boolean;
}

/**
 * The model's own arithmetic: a running ledger per fund, moved by each committed operation (a
 * donation adds, a payment out takes, a transfer takes from one and adds to the other, a void
 * undoes its entry's moves). It does not use the shared fundBalance, so it is independent of the
 * code under test.
 */
class Ledger {
  private readonly balance = new Map<string, number>();
  readonly entries: Entry[] = [];
  of(fundId: string): number {
    return this.balance.get(fundId) ?? 0;
  }
  apply(moves: Entry['moves'], sign: 1 | -1): void {
    for (const [fundId, paisa] of moves) this.balance.set(fundId, this.of(fundId) + sign * paisa);
  }
  add(entry: Omit<Entry, 'live'>): void {
    this.entries.push({ ...entry, live: true });
    this.apply(entry.moves, 1);
  }
  void(entry: Entry): void {
    entry.live = false;
    this.apply(entry.moves, -1);
  }
}

/** The database's refusals, by the code the triggers raise. */
const REFUSAL = {
  restricted: 'DONATION_FUND_RESTRICTED',
  beneficiary: 'DONATION_BENEFICIARY_REQUIRED',
  low: 'DONATION_FUND_BALANCE_LOW',
  voidOnly: 'DONATION_ENTRY_VOID_ONLY',
} as const;
type Refusal = (typeof REFUSAL)[keyof typeof REFUSAL];
/** Under concurrency a writer may also lose to another and roll back (nothing written). */
const RETRYABLE = /could not serialize|40001|deadlock detected|40P01/i;

/** One random operation: what it is, what the model expects, and how to run it. */
interface Operation {
  what: string;
  /** null: accepted; otherwise the refusal (sequential runs only). */
  expect: () => Refusal | null;
  run: (tx: TenantTx) => Promise<void>;
  /** The model's change once it committed. */
  commit: () => void;
}

function randomOperation(
  rnd: Rnd,
  s: DonationsInstitute,
  funds: Fund[],
  ledger: Ledger,
): Operation {
  const roll = rnd.int(1, 100);
  if (roll <= 35) {
    const f = rnd.pick(funds);
    const amount = rnd.int(1, 50_000);
    let id = '';
    return {
      what: `donate ${amount} to ${f.name}`,
      expect: () => null,
      run: async (tx) => {
        id = await donate(tx, s, f.id, amount);
      },
      commit: () => ledger.add({ id, table: 'donations', moves: [[f.id, amount]] }),
    };
  }
  if (roll <= 60) {
    const f = rnd.pick(funds);
    const amount = rnd.int(1, 60_000);
    const named = rnd.chance(0.7);
    const who = rnd.pick(['student', 'name'] as const);
    let id = '';
    return {
      what: `disburse ${amount} from ${f.name}${named ? ' to a beneficiary' : ''}`,
      expect: () =>
        f.restricted && !named
          ? REFUSAL.beneficiary
          : ledger.of(f.id) - amount < 0
            ? REFUSAL.low
            : null,
      run: async (tx) => {
        id = await disburse(tx, s, f.id, amount, named ? who : null);
      },
      commit: () => ledger.add({ id, table: 'fund_disbursements', moves: [[f.id, -amount]] }),
    };
  }
  if (roll <= 85) {
    const from = rnd.pick(funds);
    const to = rnd.pick(funds.filter((f) => f !== from));
    const amount = rnd.int(1, 60_000);
    let id = '';
    return {
      what: `transfer ${amount} from ${from.name} to ${to.name}`,
      expect: () =>
        from.restricted ? REFUSAL.restricted : ledger.of(from.id) - amount < 0 ? REFUSAL.low : null,
      run: async (tx) => {
        id = await transfer(tx, s, from.id, to.id, amount);
      },
      commit: () =>
        ledger.add({
          id,
          table: 'fund_transfers',
          moves: [
            [from.id, -amount],
            [to.id, amount],
          ],
        }),
    };
  }
  if (roll <= 98 && ledger.entries.length > 0) {
    const e = rnd.pick(ledger.entries);
    return {
      what: `void ${e.table} ${JSON.stringify(e.moves)} (${e.live ? 'live' : 'void'})`,
      // The void undoes the entry's moves; a fund it would take below zero refuses it.
      expect: () =>
        !e.live
          ? REFUSAL.voidOnly
          : e.moves.some(([fundId, paisa]) => ledger.of(fundId) - paisa < 0)
            ? REFUSAL.low
            : null,
      run: (tx) => voidEntry(tx, s, e.table, e.id),
      commit: () => ledger.void(e),
    };
  }
  // Now and then the construction fund becomes restricted (never back).
  const f = funds[3]!;
  return {
    what: `restrict ${f.name}`,
    expect: () => null,
    run: async (tx) => {
      await tx.$executeRaw`UPDATE donation_funds SET restricted = true WHERE id = ${f.id}::uuid`;
    },
    commit: () => {
      f.restricted = true;
    },
  };
}

/**
 * Run one operation in its own transaction: null if it committed, else the error text. With a
 * level, the transaction is opened at it directly (withTenantAt): the app's own are READ COMMITTED
 * since MD-31, and the funds' guards stay tested at REPEATABLE READ as defence in depth.
 */
async function attempt(
  client: PrismaClient,
  s: DonationsInstitute,
  op: Operation,
  level?: IsolationLevelName,
) {
  try {
    if (level) await withTenantAt(client, s.tenantId, level, op.run);
    else await withTenant(client, s.tenantId, op.run);
    return null;
  } catch (error) {
    return String(error);
  }
}

async function setUp(app: PrismaClient) {
  const s = await donationsInstitute(app);
  const funds: Fund[] = await withTenant(app, s.tenantId, async (tx) => [
    {
      id: await createFund(tx, s, { kind: 'ZAKAT', prefix: 'Z', restricted: true }),
      name: 'zakat',
      restricted: true,
    },
    {
      id: await createFund(tx, s, { kind: 'LILLAH', prefix: 'L', restricted: true }),
      name: 'lillah',
      restricted: true,
    },
    {
      id: await createFund(tx, s, { kind: 'GENERAL', prefix: 'G', restricted: false }),
      name: 'general',
      restricted: false,
    },
    {
      id: await createFund(tx, s, { kind: 'CONSTRUCTION', prefix: 'C', restricted: false }),
      name: 'construction',
      restricted: false,
    },
  ]);
  return { s, funds, ledger: new Ledger() };
}

/** Every fund's balance equals the ledger and none is negative. */
async function expectBalances(
  app: PrismaClient,
  s: DonationsInstitute,
  funds: Fund[],
  ledger: Ledger,
  context: string,
) {
  const actual = await withTenant(app, s.tenantId, async (tx) => {
    const out: number[] = [];
    for (const f of funds) out.push(await balanceOf(tx, f.id));
    return out;
  });
  expect(actual, context).toEqual(funds.map((f) => ledger.of(f.id)));
  expect(
    actual.every((b) => b >= 0),
    context,
  ).toBe(true);
}

/** A refused operation left no row, and nothing ever left zakat or lillah by transfer. */
async function expectNoTrace(
  app: PrismaClient,
  s: DonationsInstitute,
  ledger: Ledger,
  label: string,
) {
  const counts = await withTenant(
    app,
    s.tenantId,
    (tx) =>
      tx.$queryRaw<{ table: string; n: bigint; voided: bigint }[]>`
      SELECT 'donations' AS table, count(*) AS n, count(*) FILTER (WHERE status = 'VOID') AS voided FROM donations
      UNION ALL SELECT 'fund_disbursements', count(*), count(*) FILTER (WHERE status = 'VOID') FROM fund_disbursements
      UNION ALL SELECT 'fund_transfers', count(*), count(*) FILTER (WHERE status = 'VOID') FROM fund_transfers`,
  );
  for (const row of counts) {
    const mine = ledger.entries.filter((e) => e.table === row.table);
    expect([Number(row.n), Number(row.voided)], `${label} ${row.table}`).toEqual([
      mine.length,
      mine.filter((e) => !e.live).length,
    ]);
  }
  const [out] = await withTenant(
    app,
    s.tenantId,
    (tx) =>
      tx.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM fund_transfers t
      JOIN donation_funds f ON f.id = t.from_fund_id
      WHERE f.kind IN ('ZAKAT', 'LILLAH')`,
  );
  expect(Number(out!.n), label).toBe(0);
}

/**
 * Review focus 1 (zakat never leaks). Over random donations, payments out, transfers and voids an
 * independent model (a running ledger per fund) says whether each operation must be accepted or
 * which refusal the database must raise, and the database must agree every time; every fund's
 * balance equals the ledger, none is negative, a refused operation left no row, and nothing ever
 * left a restricted fund by transfer. The concurrent variants (review round 1 of #54, nit 9) run
 * two operations at once on two connections, at READ COMMITTED and at REPEATABLE READ.
 */
describe('donations: the fund balance property', () => {
  let app: PrismaClient;

  beforeAll(() => {
    app = appClient();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    it(`seed ${seed}: the database decides as the model, refusal by refusal`, async () => {
      const rnd = prng(seed);
      const { s, funds, ledger } = await setUp(app);
      const log: string[] = [];
      for (let step = 0; step < 150; step++) {
        const op = randomOperation(rnd, s, funds, ledger);
        const expected = op.expect();
        const error = await attempt(app, s, op);
        log.push(`${step}: ${op.what} → ${error ? 'refused' : 'accepted'}`);
        const context = `seed ${seed}\n${log.slice(-8).join('\n')}\n${error ?? ''}`;
        if (expected === null) {
          expect(error, context).toBeNull();
          op.commit();
        } else {
          // Refused, and for the reason the model gives (never another error passing as one).
          expect(error, context).toContain(expected);
        }
        await expectBalances(app, s, funds, ledger, context);
      }
      await expectNoTrace(app, s, ledger, `seed ${seed}`);
    }, 120_000);
  }

  for (const level of ['READ COMMITTED', 'REPEATABLE READ'] as const) {
    it(`two connections at once, ${level}: balances match the committed operations, never below zero`, async () => {
      const rnd = prng(level === 'READ COMMITTED' ? 11 : 12);
      const { s, funds, ledger } = await setUp(app);
      const connection = async () => createPrismaClient(APP_URL, { max: 1 });
      const a = await connection();
      const b = await connection();
      // Some money first, so the pairs below compete for it.
      for (const f of funds) {
        await withTenant(app, s.tenantId, async (tx) => {
          const id = await donate(tx, s, f.id, 40_000);
          ledger.add({ id, table: 'donations', moves: [[f.id, 40_000]] });
        });
      }
      let committed = 0;
      let lost = 0;
      try {
        for (let round = 0; round < 40; round++) {
          const first = randomOperation(rnd, s, funds, ledger);
          const second = randomOperation(rnd, s, funds, ledger);
          const [x, y] = await Promise.all([
            attempt(a, s, first, level),
            attempt(b, s, second, level),
          ]);
          const context = `${level} round ${round}: ${first.what} → ${x ?? 'ok'} | ${second.what} → ${y ?? 'ok'}`;
          for (const [op, error] of [
            [first, x],
            [second, y],
          ] as const) {
            if (error === null) {
              op.commit();
              committed++;
            } else {
              // Either a refusal the triggers raise, or (concurrency) a lost race: never anything else.
              expect(
                Object.values(REFUSAL).some((code) => error.includes(code)) ||
                  RETRYABLE.test(error),
                `${context}\n${error}`,
              ).toBe(true);
              if (RETRYABLE.test(error)) lost++;
            }
          }
          await expectBalances(app, s, funds, ledger, context);
        }
      } finally {
        await Promise.all([a.$disconnect(), b.$disconnect()]);
      }
      expect(committed).toBeGreaterThan(20);
      await expectNoTrace(app, s, ledger, level);
      // Under REPEATABLE READ some pairs on the same fund must have lost a race instead of both
      // writing; under READ COMMITTED the second simply waits.
      if (level === 'READ COMMITTED') expect(lost).toBe(0);
    }, 180_000);
  }
});
