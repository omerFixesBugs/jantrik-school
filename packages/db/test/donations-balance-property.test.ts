import { fundBalance, type FundEntry } from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient } from '../src/index.js';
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
import { appClient } from './helpers.js';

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

interface Fund {
  id: string;
  name: string;
  restricted: boolean;
}
type Entry = FundEntry & { id: string; table: MoneyTable };

const SEEDS = [1, 2, 3, 4, 5];
const OPERATIONS = 150;

/**
 * Review focus 1 (zakat never leaks): over random donations, disbursements, transfers and voids,
 * an independent model says whether each operation must be accepted, and the database must agree
 * every time; afterwards every fund's balance equals the model's (donations − disbursements +
 * transfers in − transfers out, voids excluded), no balance is negative, a refused operation left
 * no row, and nothing ever left a restricted fund by transfer.
 */
describe('donations: the fund balance property', () => {
  let app: PrismaClient;

  beforeAll(() => {
    app = appClient();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  for (const seed of SEEDS) {
    it(`seed ${seed}: the database decides as the model, and balances match`, async () => {
      const rnd = prng(seed);
      const s: DonationsInstitute = await donationsInstitute(app);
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
      const entries: Entry[] = [];
      const balance = (f: Fund) => fundBalance(f.id, entries);
      const log: string[] = [];

      /** Run one operation in its own transaction: true if it committed. */
      const attempt = async (fn: Parameters<typeof withTenant>[2]) => {
        try {
          await withTenant(app, s.tenantId, fn);
          return true;
        } catch (error) {
          const text = String(error);
          // Only the database's own refusals count as "refused"; anything else is a bug.
          if (!/DONATION_|check_violation|23514/.test(text)) throw error;
          return false;
        }
      };

      for (let step = 0; step < OPERATIONS; step++) {
        const roll = rnd.int(1, 100);
        let expected: boolean;
        let accepted: boolean;
        let what: string;
        if (roll <= 35) {
          const f = rnd.pick(funds);
          const amount = rnd.int(1, 50_000);
          what = `donate ${amount} to ${f.name}`;
          expected = true;
          let id = '';
          accepted = await attempt(async (tx) => {
            id = await donate(tx, s, f.id, amount);
          });
          if (accepted) {
            entries.push({
              id,
              table: 'donations',
              type: 'DONATION',
              fundId: f.id,
              amountPaisa: amount,
              status: 'ACTIVE',
            });
          }
        } else if (roll <= 60) {
          const f = rnd.pick(funds);
          const amount = rnd.int(1, 60_000);
          const named = rnd.chance(0.7);
          what = `disburse ${amount} from ${f.name}${named ? ' to a beneficiary' : ''}`;
          expected = (!f.restricted || named) && balance(f) - amount >= 0;
          let id = '';
          accepted = await attempt(async (tx) => {
            id = await disburse(
              tx,
              s,
              f.id,
              amount,
              named ? rnd.pick(['student', 'name'] as const) : null,
            );
          });
          if (accepted) {
            entries.push({
              id,
              table: 'fund_disbursements',
              type: 'DISBURSEMENT',
              fundId: f.id,
              amountPaisa: amount,
              status: 'ACTIVE',
            });
          }
        } else if (roll <= 85) {
          const from = rnd.pick(funds);
          const to = rnd.pick(funds.filter((f) => f !== from));
          const amount = rnd.int(1, 60_000);
          what = `transfer ${amount} from ${from.name} to ${to.name}`;
          expected = !from.restricted && balance(from) - amount >= 0;
          let id = '';
          accepted = await attempt(async (tx) => {
            id = await transfer(tx, s, from.id, to.id, amount);
          });
          if (accepted) {
            entries.push({
              id,
              table: 'fund_transfers',
              type: 'TRANSFER',
              fromFundId: from.id,
              toFundId: to.id,
              amountPaisa: amount,
              status: 'ACTIVE',
            });
          }
        } else if (roll <= 98 && entries.length > 0) {
          const e = rnd.pick(entries);
          what = `void ${e.table} ${e.amountPaisa} (${e.status})`;
          // A void lowers the fund that received the money: the donation's, the transfer's
          // destination; a disbursement's void gives money back.
          const debited =
            e.type === 'DONATION'
              ? funds.find((f) => f.id === e.fundId)!
              : e.type === 'TRANSFER'
                ? funds.find((f) => f.id === e.toFundId)!
                : null;
          expected =
            e.status === 'ACTIVE' && (debited === null || balance(debited) - e.amountPaisa >= 0);
          accepted = await attempt((tx) => voidEntry(tx, s, e.table, e.id));
          if (accepted) e.status = 'VOID';
        } else {
          // Now and then the construction fund becomes restricted (never back).
          const f = funds[3]!;
          what = `restrict ${f.name}`;
          expected = true;
          accepted = await attempt(
            (tx) =>
              tx.$executeRaw`UPDATE donation_funds SET restricted = true WHERE id = ${f.id}::uuid`,
          );
          if (accepted) f.restricted = true;
        }
        log.push(`${step}: ${what} → ${accepted ? 'accepted' : 'refused'}`);
        const context = `seed ${seed}\n${log.slice(-8).join('\n')}`;
        expect(accepted, context).toBe(expected);

        const actual = await withTenant(app, s.tenantId, async (tx) => {
          const out: number[] = [];
          for (const f of funds) out.push(await balanceOf(tx, f.id));
          return out;
        });
        expect(actual, context).toEqual(funds.map(balance));
        expect(
          actual.every((b) => b >= 0),
          context,
        ).toBe(true);
      }

      // A refused operation left no row: the tables hold exactly the model's entries.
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
        const mine = entries.filter((e) => e.table === row.table);
        expect([Number(row.n), Number(row.voided)], `seed ${seed} ${row.table}`).toEqual([
          mine.length,
          mine.filter((e) => e.status === 'VOID').length,
        ]);
      }
      // Nothing left zakat or lillah by transfer, ever (live or void).
      const [out] = await withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$queryRaw<{ n: bigint }[]>`
          SELECT count(*) AS n FROM fund_transfers t
          JOIN donation_funds f ON f.id = t.from_fund_id
          WHERE f.kind IN ('ZAKAT', 'LILLAH')`,
      );
      expect(Number(out!.n), `seed ${seed}`).toBe(0);
    }, 120_000);
  }
});
