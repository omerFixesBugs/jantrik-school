import { addDays } from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import {
  addTerm,
  allocate,
  amountOf,
  cancelLeaf,
  createBook,
  createDonor,
  createPledge,
  issueBook,
  month,
  namedCollector,
  paidOf,
  payChanda,
  recordRequest,
  returnBook,
  staffCollector,
  useLeaf,
} from './chanda-support.js';
import { createFund, donate, donationsInstitute, today, voidEntry } from './donations-support.js';
import { appClient, ownerClient } from './helpers.js';

const TABLES = [
  'donation_collectors',
  'donor_pledges',
  'donor_pledge_terms',
  'donor_pledge_allocations',
  'donation_receipt_books',
  'donation_book_issues',
  'donation_book_leaves',
  'donation_chanda_requests',
] as const;

const DENIED = /permission denied/i;

/**
 * Monthly chanda (build program item 6, docs/donations.md → Monthly chanda): RLS, grants and the
 * database's own rules for pledges, the months a chanda donation pays, collectors and paper
 * receipt books, as jantrik_app (and the owner role where a rule must hold for it too).
 */
describe('monthly chanda: RLS, grants and money rules', () => {
  let app: PrismaClient;
  let owner: PrismaClient;

  beforeAll(() => {
    app = appClient();
    owner = ownerClient();
  });

  afterAll(async () => {
    await app.$disconnect();
    await owner.$disconnect();
  });

  /** An institute with a general fund (G), a lillah fund (L) and one donor with a ৳500 pledge. */
  async function setup(opts: { first?: string; last?: string | null; amount?: number } = {}) {
    const s = await donationsInstitute(app);
    return withTenant(app, s.tenantId, async (tx) => {
      const general = await createFund(tx, s, { kind: 'GENERAL', prefix: 'G', restricted: false });
      const lillah = await createFund(tx, s, { kind: 'LILLAH', prefix: 'L', restricted: true });
      const donorId = await createDonor(tx, s);
      const pledgeId = await createPledge(tx, s, {
        donorId,
        fundId: general,
        first: opts.first ?? month(-2),
        last: opts.last ?? null,
        amountPaisa: opts.amount ?? 50_000,
      });
      return { s, general, lillah, donorId, pledgeId, p: { pledgeId, donorId, fundId: general } };
    });
  }

  it('every table has forced RLS: another institute sees and writes nothing of it', async () => {
    const a = await setup();
    const b = await donationsInstitute(app);
    await withTenant(app, a.s.tenantId, async (tx) => {
      const collector = await namedCollector(tx, a.s);
      const book = await createBook(tx, a.s, { bookNo: 'B-1', first: 1, last: 50 });
      await issueBook(tx, a.s, book, collector);
      const gift = await payChanda(tx, a.s, a.p, [[month(-2), 50_000]]);
      await useLeaf(tx, a.s, book, 7, gift);
      await recordRequest(tx, a.s, { kind: 'BOOK_ISSUE', bookId: book, collectorId: collector });
    });
    for (const table of TABLES) {
      const [mine] = await withTenant(app, a.s.tenantId, (tx) =>
        tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM ${table}`),
      );
      const [theirs] = await withTenant(app, b.tenantId, (tx) =>
        tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM ${table}`),
      );
      expect(Number(mine!.n), table).toBeGreaterThan(0);
      expect(Number(theirs!.n), table).toBe(0);
      // No context: nothing at all.
      const [none] = await app.$queryRawUnsafe<{ n: bigint }[]>(
        `SELECT count(*) AS n FROM ${table}`,
      );
      expect(Number(none!.n), table).toBe(0);
    }
    // B's view of A's month: nothing asked, nothing paid.
    await withTenant(app, b.tenantId, async (tx) => {
      expect(await amountOf(tx, a.pledgeId, month(-2))).toBe(0);
      expect(await paidOf(tx, a.pledgeId, month(-2))).toBe(0);
    });
    // B cannot pledge A's donor or fund (the composite keys), nor write as A (WITH CHECK).
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        createPledge(tx, b, {
          donorId: a.donorId,
          fundId: a.general,
          first: month(),
          amountPaisa: 100,
        }),
      ),
    ).rejects.toThrow();
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        namedCollector(tx, { ...b, tenantId: a.s.tenantId }, 'অন্য কেউ'),
      ),
    ).rejects.toThrow();
  });

  it('a collector is a staff member of its own institute or a named person, never both', async () => {
    const a = await setup();
    const b = await donationsInstitute(app);
    const staff = await withTenant(app, a.s.tenantId, (tx) => staffCollector(tx, a.s));
    // The same staff member is a collector once.
    await expect(
      withTenant(
        app,
        a.s.tenantId,
        (tx) =>
          tx.$executeRaw`INSERT INTO donation_collectors (id, tenant_id, user_id, created_by_id, updated_at)
          VALUES (gen_random_uuid(), ${a.s.tenantId}::uuid, ${staff.userId}::uuid,
                  ${a.s.userId}::uuid, now())`,
      ),
    ).rejects.toThrow(/donation_collectors_one_per_user|Unique/i);
    // Another institute's staff member: the composite key refuses.
    await expect(
      withTenant(
        app,
        b.tenantId,
        (tx) =>
          tx.$executeRaw`INSERT INTO donation_collectors (id, tenant_id, user_id, created_by_id, updated_at)
          VALUES (gen_random_uuid(), ${b.tenantId}::uuid, ${staff.userId}::uuid,
                  ${b.userId}::uuid, now())`,
      ),
    ).rejects.toThrow();
    // Both or neither.
    for (const [user, name] of [
      [staff.userId, 'নাম'],
      [null, null],
    ] as const) {
      await expect(
        withTenant(
          app,
          a.s.tenantId,
          (tx) =>
            tx.$executeRaw`INSERT INTO donation_collectors (id, tenant_id, user_id, name, created_by_id, updated_at)
            VALUES (gen_random_uuid(), ${a.s.tenantId}::uuid, ${user}::uuid, ${name},
                    ${a.s.userId}::uuid, now())`,
        ),
      ).rejects.toThrow(/donation_collectors_who|donation_collectors_one_per_user/);
    }
    // Two active named collectors share no name; a deactivated one frees it.
    const karim = await withTenant(app, a.s.tenantId, (tx) => namedCollector(tx, a.s, 'করিম'));
    await expect(
      withTenant(app, a.s.tenantId, (tx) => namedCollector(tx, a.s, 'করিম')),
    ).rejects.toThrow(/donation_collectors_active_name|Unique/i);
    await withTenant(
      app,
      a.s.tenantId,
      (tx) =>
        tx.$executeRaw`UPDATE donation_collectors SET is_active = false WHERE id = ${karim}::uuid`,
    );
    await withTenant(app, a.s.tenantId, (tx) => namedCollector(tx, a.s, 'করিম'));
    // An inactive collector takes no pledge and no book.
    await expect(
      withTenant(
        app,
        a.s.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE donor_pledges SET collector_id = ${karim}::uuid WHERE id = ${a.pledgeId}::uuid`,
      ),
    ).rejects.toThrow(/DONATION_COLLECTOR_INACTIVE/);
    await expect(
      withTenant(app, a.s.tenantId, async (tx) => {
        const book = await createBook(tx, a.s, { bookNo: 'X1', first: 1, last: 10 });
        await issueBook(tx, a.s, book, karim);
      }),
    ).rejects.toThrow(/DONATION_COLLECTOR_INACTIVE/);
    // Who a collector is never changes (the owner role has the column, the trigger refuses).
    await expect(
      withTenant(
        owner,
        a.s.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE donation_collectors SET user_id = NULL, name = 'x y' WHERE id = ${staff.collectorId}::uuid`,
      ),
    ).rejects.toThrow(/DONATION_COLLECTOR_FIXED/);
  });

  it('no DELETE on any of the eight tables; history columns cannot be updated', async () => {
    const a = await setup();
    await withTenant(app, a.s.tenantId, async (tx) => {
      const collector = await namedCollector(tx, a.s);
      const book = await createBook(tx, a.s, { bookNo: 'B-2', first: 1, last: 10 });
      await issueBook(tx, a.s, book, collector);
      const gift = await payChanda(tx, a.s, a.p, [[month(-2), 50_000]]);
      await useLeaf(tx, a.s, book, 1, gift);
      await recordRequest(tx, a.s, { kind: 'PLEDGE_END', pledgeId: a.pledgeId });
    });
    for (const table of TABLES) {
      await expect(
        withTenant(app, a.s.tenantId, (tx) => tx.$executeRawUnsafe(`DELETE FROM ${table}`)),
        table,
      ).rejects.toThrow(DENIED);
    }
    const attempts = [
      `UPDATE donor_pledges SET fund_id = fund_id`,
      `UPDATE donor_pledges SET donor_id = donor_id`,
      `UPDATE donor_pledges SET first_month = first_month`,
      `UPDATE donor_pledge_terms SET amount_paisa = 1`,
      `UPDATE donor_pledge_allocations SET amount_paisa = 1`,
      `UPDATE donor_pledge_allocations SET month = month`,
      `UPDATE donation_receipt_books SET last_leaf = 5`,
      `UPDATE donation_book_issues SET collector_id = collector_id`,
      `UPDATE donation_book_leaves SET status = 'CANCELLED'`,
      `UPDATE donation_collectors SET user_id = user_id`,
      // Nothing changes a book's note (review round 1 of #88): no grant.
      `UPDATE donation_receipt_books SET note = 'x'`,
      `UPDATE donation_book_leaves SET collector_id = collector_id`,
      `UPDATE donor_pledge_allocations SET collector_id = collector_id`,
      `UPDATE donation_chanda_requests SET last_month = last_month`,
    ];
    for (const sql of attempts) {
      await expect(
        withTenant(app, a.s.tenantId, (tx) => tx.$executeRawUnsafe(sql)),
        sql,
      ).rejects.toThrow(DENIED);
    }
    // The owner role has every column; the triggers still refuse.
    const final = [
      [`UPDATE donor_pledges SET first_month = first_month - interval '1 month'`, /PLEDGE_FIXED/],
      [`UPDATE donor_pledge_terms SET amount_paisa = 1`, /PLEDGE_TERM_FINAL/],
      [`UPDATE donor_pledge_allocations SET amount_paisa = 1`, /CHANDA_FINAL/],
      [`UPDATE donation_receipt_books SET last_leaf = 5`, /BOOK_FIXED/],
      [`UPDATE donation_book_leaves SET leaf_no = 2`, /LEAF_FINAL/],
      [`UPDATE donation_chanda_requests SET last_month = last_month`, /REQUEST_FINAL/],
    ] as const;
    for (const [sql, code] of final) {
      await expect(
        withTenant(owner, a.s.tenantId, (tx) => tx.$executeRawUnsafe(sql)),
        sql,
      ).rejects.toThrow(code);
    }
  });

  it('pledge shape: months are the 1st, the end at most one before the first, a first version', async () => {
    const a = await setup();
    const bad = [
      [`${month().slice(0, 8)}15`, null],
      [month(), `${month(3).slice(0, 8)}15`],
      [month(), month(-2)],
    ] as const;
    for (const [first, last] of bad) {
      await expect(
        withTenant(app, a.s.tenantId, (tx) =>
          createPledge(tx, a.s, {
            donorId: a.donorId,
            fundId: a.general,
            first,
            last,
            amountPaisa: 100,
          }),
        ),
        `${first} ${last}`,
      ).rejects.toThrow(/donor_pledges_months/);
    }
    // The month before the first: no months at all (a pledge made by mistake) is allowed.
    await withTenant(app, a.s.tenantId, (tx) =>
      createPledge(tx, a.s, {
        donorId: a.donorId,
        fundId: a.general,
        first: month(),
        last: month(-1),
        amountPaisa: 100,
      }),
    );
    // A pledge without its first version does not commit.
    await expect(
      withTenant(
        app,
        a.s.tenantId,
        (tx) =>
          tx.$executeRaw`INSERT INTO donor_pledges (id, tenant_id, donor_id, fund_id, first_month,
            client_request_id, created_by_id, updated_at)
          VALUES (gen_random_uuid(), ${a.s.tenantId}::uuid, ${a.donorId}::uuid,
                  ${a.general}::uuid, ${month()}::date, gen_random_uuid(), ${a.s.userId}::uuid, now())`,
      ),
    ).rejects.toThrow(/DONATION_PLEDGE_NO_TERM/);
    // Version 1 is the first month's amount; versions run without a gap; within the pledge.
    await expect(
      withTenant(app, a.s.tenantId, async (tx) => {
        const [row] = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO donor_pledges (id, tenant_id, donor_id, fund_id, first_month,
            client_request_id, created_by_id, updated_at)
          VALUES (gen_random_uuid(), ${a.s.tenantId}::uuid, ${a.donorId}::uuid,
                  ${a.general}::uuid, ${month()}::date, gen_random_uuid(), ${a.s.userId}::uuid,
                  now()) RETURNING id::text`;
        await addTerm(tx, a.s, row!.id, 1, month(1), 100);
      }),
    ).rejects.toThrow(/DONATION_PLEDGE_TERM_FIRST/);
    await expect(
      withTenant(app, a.s.tenantId, (tx) => addTerm(tx, a.s, a.pledgeId, 3, month(), 100)),
    ).rejects.toThrow(/DONATION_PLEDGE_TERM_VERSION/);
    await expect(
      withTenant(app, a.s.tenantId, (tx) => addTerm(tx, a.s, a.pledgeId, 2, month(-3), 100)),
    ).rejects.toThrow(/DONATION_PLEDGE_TERM_MONTH/);
    // A closed fund takes no new pledge.
    await withTenant(
      app,
      a.s.tenantId,
      (tx) =>
        tx.$executeRaw`UPDATE donation_funds SET is_active = false WHERE id = ${a.lillah}::uuid`,
    );
    await expect(
      withTenant(app, a.s.tenantId, (tx) =>
        createPledge(tx, a.s, {
          donorId: a.donorId,
          fundId: a.lillah,
          first: month(),
          amountPaisa: 100,
        }),
      ),
    ).rejects.toThrow(/DONATION_FUND_INACTIVE/);
  });

  it('a month asks the latest version from it on; paused asks nothing', async () => {
    const a = await setup({ first: month(-2), amount: 50_000 });
    await withTenant(app, a.s.tenantId, async (tx) => {
      await addTerm(tx, a.s, a.pledgeId, 2, month(1), 70_000);
      await addTerm(tx, a.s, a.pledgeId, 3, month(3), null);
      await addTerm(tx, a.s, a.pledgeId, 4, month(5), 60_000);
      const asks = [];
      for (let i = -3; i <= 6; i++) asks.push(await amountOf(tx, a.pledgeId, month(i)));
      expect(asks).toEqual([0, 50_000, 50_000, 50_000, 70_000, 70_000, 0, 0, 60_000, 60_000]);
      // A later version from an earlier month replaces the scheduled ones.
      await addTerm(tx, a.s, a.pledgeId, 5, month(1), 40_000);
      expect(await amountOf(tx, a.pledgeId, month(6))).toBe(40_000);
      // The end bounds it.
      await tx.$executeRaw`UPDATE donor_pledges SET last_month = ${month(2)}::date WHERE id = ${a.pledgeId}::uuid`;
      expect(await amountOf(tx, a.pledgeId, month(2))).toBe(40_000);
      expect(await amountOf(tx, a.pledgeId, month(3))).toBe(0);
    });
  });

  it('chanda pays a month at most what it asks, of the pledge donor and fund, with its donation', async () => {
    const a = await setup({ first: month(-2), amount: 50_000 });
    // Part, then the rest, of a month; and two months at once.
    await withTenant(app, a.s.tenantId, async (tx) => {
      await payChanda(tx, a.s, a.p, [[month(-2), 20_000]]);
    });
    await withTenant(app, a.s.tenantId, async (tx) => {
      await payChanda(tx, a.s, a.p, [
        [month(-2), 30_000],
        [month(-1), 50_000],
      ]);
      expect(await paidOf(tx, a.pledgeId, month(-2))).toBe(50_000);
    });
    // Beyond what the month asks.
    await expect(
      withTenant(app, a.s.tenantId, (tx) => payChanda(tx, a.s, a.p, [[month(-2), 1]])),
    ).rejects.toThrow(/DONATION_CHANDA_OVERPAID/);
    // A month before the first, or a paused one, asks nothing.
    await expect(
      withTenant(app, a.s.tenantId, (tx) => payChanda(tx, a.s, a.p, [[month(-3), 100]])),
    ).rejects.toThrow(/DONATION_CHANDA_MONTH/);
    await withTenant(app, a.s.tenantId, (tx) => addTerm(tx, a.s, a.pledgeId, 2, month(2), null));
    await expect(
      withTenant(app, a.s.tenantId, (tx) => payChanda(tx, a.s, a.p, [[month(2), 100]])),
    ).rejects.toThrow(/DONATION_CHANDA_MONTH/);
    // Another donor's donation, another fund's, or an anonymous one.
    const other = await withTenant(app, a.s.tenantId, (tx) => createDonor(tx, a.s, 'অন্য দাতা'));
    for (const [fundId, donorId] of [
      [a.general, other],
      [a.lillah, a.donorId],
      [a.general, null],
    ] as const) {
      await expect(
        withTenant(app, a.s.tenantId, async (tx) => {
          const id = await donate(tx, a.s, fundId, 100, { donorId });
          await allocate(tx, a.s, id, a.pledgeId, month(), 100);
        }),
      ).rejects.toThrow(/DONATION_CHANDA_PLEDGE/);
    }
    // The months add up to the donation exactly, at commit.
    await expect(
      withTenant(app, a.s.tenantId, async (tx) => {
        const id = await donate(tx, a.s, a.general, 1_000, { donorId: a.donorId });
        await allocate(tx, a.s, id, a.pledgeId, month(), 900);
      }),
    ).rejects.toThrow(/DONATION_CHANDA_AMOUNT/);
    // One pledge per donation.
    await expect(
      withTenant(app, a.s.tenantId, async (tx) => {
        const second = await createPledge(tx, a.s, {
          donorId: a.donorId,
          fundId: a.general,
          first: month(),
          amountPaisa: 10_000,
        });
        const id = await donate(tx, a.s, a.general, 2_000, { donorId: a.donorId });
        await allocate(tx, a.s, id, a.pledgeId, month(), 1_000);
        await allocate(tx, a.s, id, second, month(1), 1_000);
      }),
    ).rejects.toThrow(/DONATION_CHANDA_AMOUNT/);
    // Months are recorded with their donation, never later.
    const earlier = await withTenant(app, a.s.tenantId, (tx) =>
      donate(tx, a.s, a.general, 100, { donorId: a.donorId }),
    );
    await expect(
      withTenant(app, a.s.tenantId, (tx) => allocate(tx, a.s, earlier, a.pledgeId, month(), 100)),
    ).rejects.toThrow(/DONATION_CHANDA_LATE/);
    // Nor after another donation of the fund in the same transaction.
    await expect(
      withTenant(app, a.s.tenantId, async (tx) => {
        const first = await donate(tx, a.s, a.general, 100, { donorId: a.donorId });
        await donate(tx, a.s, a.general, 100, { donorId: a.donorId });
        await allocate(tx, a.s, first, a.pledgeId, month(), 100);
      }),
    ).rejects.toThrow(/DONATION_CHANDA_LATE/);
    await withTenant(app, a.s.tenantId, async (tx) => {
      expect(await paidOf(tx, a.pledgeId, month())).toBe(0);
      expect(await paidOf(tx, a.pledgeId, month(-1))).toBe(50_000);
    });
  });

  it('two payments of one month at once: exactly one commits, never beyond the month', async () => {
    const a = await setup({ first: month(), amount: 50_000 });
    const other = appClient();
    try {
      const results = await Promise.allSettled([
        withTenant(app, a.s.tenantId, async (tx) => {
          await payChanda(tx, a.s, a.p, [[month(), 50_000]]);
          // Hold the pledge's lock a moment, so the other transaction waits for this commit.
          await tx.$executeRaw`SELECT pg_sleep(0.4)`;
        }),
        (async () => {
          await new Promise((r) => setTimeout(r, 100));
          return withTenant(other, a.s.tenantId, (tx) =>
            payChanda(tx, a.s, a.p, [[month(), 50_000]]),
          );
        })(),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(String(failed.reason)).toMatch(/DONATION_CHANDA_OVERPAID/);
    } finally {
      await other.$disconnect();
    }
    expect(await withTenant(app, a.s.tenantId, (tx) => paidOf(tx, a.pledgeId, month()))).toBe(
      50_000,
    );
  });

  it('a void frees its months: they can be paid again, ended before, or changed', async () => {
    const a = await setup({ first: month(-1), amount: 50_000 });
    const gift = await withTenant(app, a.s.tenantId, (tx) =>
      payChanda(tx, a.s, a.p, [
        [month(-1), 50_000],
        [month(), 50_000],
        [month(1), 50_000],
      ]),
    );
    // Paid ahead: the end cannot come before month +1, a pause from it is refused, a lower amount
    // too; a higher one is fine.
    await expect(
      withTenant(
        app,
        a.s.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE donor_pledges SET last_month = ${month()}::date WHERE id = ${a.pledgeId}::uuid`,
      ),
    ).rejects.toThrow(/DONATION_PLEDGE_MONTH_PAID/);
    await expect(
      withTenant(app, a.s.tenantId, (tx) => addTerm(tx, a.s, a.pledgeId, 2, month(1), null)),
    ).rejects.toThrow(/DONATION_PLEDGE_MONTH_PAID/);
    await expect(
      withTenant(app, a.s.tenantId, (tx) => addTerm(tx, a.s, a.pledgeId, 2, month(), 40_000)),
    ).rejects.toThrow(/DONATION_PLEDGE_MONTH_PAID/);
    await withTenant(app, a.s.tenantId, (tx) => addTerm(tx, a.s, a.pledgeId, 2, month(2), 60_000));
    // The void frees all three months in the same transaction as the void itself.
    await withTenant(app, a.s.tenantId, async (tx) => {
      await voidEntry(tx, a.s, 'donations', gift);
      for (const i of [-1, 0, 1]) expect(await paidOf(tx, a.pledgeId, month(i))).toBe(0);
    });
    await withTenant(app, a.s.tenantId, async (tx) => {
      await payChanda(tx, a.s, a.p, [[month(-1), 50_000]]);
      await addTerm(tx, a.s, a.pledgeId, 3, month(1), null);
      await tx.$executeRaw`UPDATE donor_pledges SET last_month = ${month(-1)}::date WHERE id = ${a.pledgeId}::uuid`;
    });
    // The months stay recorded against the void donation (history), they just do not count.
    const rows = await withTenant(
      app,
      a.s.tenantId,
      (tx) =>
        tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM donor_pledge_allocations
          WHERE donation_id = ${gift}::uuid`,
    );
    expect(Number(rows[0]!.n)).toBe(3);
  });

  it('a version and a payment of the same pledge at once: never a month paid beyond its amount', async () => {
    const a = await setup({ first: month(), amount: 50_000 });
    const other = appClient();
    try {
      const results = await Promise.allSettled([
        withTenant(app, a.s.tenantId, async (tx) => {
          await payChanda(tx, a.s, a.p, [[month(1), 50_000]]);
          await tx.$executeRaw`SELECT pg_sleep(0.4)`;
        }),
        (async () => {
          await new Promise((r) => setTimeout(r, 100));
          return withTenant(other, a.s.tenantId, (tx) =>
            addTerm(tx, a.s, a.pledgeId, 2, month(1), 20_000),
          );
        })(),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(String(failed.reason)).toMatch(/DONATION_PLEDGE_MONTH_PAID/);
    } finally {
      await other.$disconnect();
    }
  });

  it('receipt books: leaves in range, of an issued book, each once; issues open once at a time', async () => {
    const a = await setup({ first: month(-1), amount: 50_000 });
    const { book, collector } = await withTenant(app, a.s.tenantId, async (tx) => ({
      collector: await namedCollector(tx, a.s),
      book: await createBook(tx, a.s, { bookNo: 'B-7', first: 101, last: 150 }),
    }));
    // Never issued: no leaf.
    await expect(
      withTenant(app, a.s.tenantId, (tx) => cancelLeaf(tx, a.s, book, 101)),
    ).rejects.toThrow(/DONATION_BOOK_NOT_ISSUED/);
    const issued = await withTenant(app, a.s.tenantId, (tx) => issueBook(tx, a.s, book, collector));
    // One open issue per book.
    await expect(
      withTenant(app, a.s.tenantId, (tx) => issueBook(tx, a.s, book, collector)),
    ).rejects.toThrow(/donation_book_issues_one_open|Unique/i);
    // A leaf outside the book.
    await expect(
      withTenant(app, a.s.tenantId, async (tx) => {
        const id = await donate(tx, a.s, a.general, 100);
        await useLeaf(tx, a.s, book, 151, id);
      }),
    ).rejects.toThrow(/DONATION_LEAF_RANGE/);
    // Used once; a cancelled leaf is used too.
    await withTenant(app, a.s.tenantId, async (tx) => {
      const id = await payChanda(tx, a.s, a.p, [[month(-1), 50_000]]);
      await useLeaf(tx, a.s, book, 101, id, today());
      await cancelLeaf(tx, a.s, book, 102);
    });
    for (const leaf of [101, 102]) {
      await expect(
        withTenant(app, a.s.tenantId, async (tx) => {
          const id = await donate(tx, a.s, a.general, 100);
          await useLeaf(tx, a.s, book, leaf, id);
        }),
      ).rejects.toThrow(/donation_book_leaves_tenant_id_book_id_leaf_no_key|Unique/i);
    }
    // A leaf names its donation once.
    await expect(
      withTenant(app, a.s.tenantId, async (tx) => {
        const id = await donate(tx, a.s, a.general, 100);
        await useLeaf(tx, a.s, book, 103, id);
        await useLeaf(tx, a.s, book, 104, id);
      }),
    ).rejects.toThrow(/donation_book_leaves_tenant_id_donation_id_key|Unique/i);
    // Recorded with its donation, never later.
    const earlier = await withTenant(app, a.s.tenantId, (tx) => donate(tx, a.s, a.general, 100));
    await expect(
      withTenant(app, a.s.tenantId, (tx) => useLeaf(tx, a.s, book, 105, earlier)),
    ).rejects.toThrow(/DONATION_LEAF_LATE/);
    // Not dated after its donation.
    await expect(
      withTenant(app, a.s.tenantId, async (tx) => {
        const id = await donate(tx, a.s, a.general, 100);
        await useLeaf(tx, a.s, book, 105, id, addDays(today(), 1));
      }),
    ).rejects.toThrow(/DONATION_LEAF_DATE/);
    // A cancelled leaf gives its reason; a used one none.
    await expect(
      withTenant(app, a.s.tenantId, (tx) => cancelLeaf(tx, a.s, book, 106, null)),
    ).rejects.toThrow(/donation_book_leaves_shape/);
    await expect(
      withTenant(app, a.s.tenantId, (tx) => cancelLeaf(tx, a.s, book, 106, 'x')),
    ).rejects.toThrow(/donation_book_leaves_shape/);
    // Returned once, then final; issued again on or after its return only.
    await withTenant(app, a.s.tenantId, (tx) => returnBook(tx, a.s, issued));
    await expect(
      withTenant(app, a.s.tenantId, (tx) => returnBook(tx, a.s, issued)),
    ).rejects.toThrow(/DONATION_BOOK_RETURNED/);
    // A returned book's leaves can still be recorded (a leaf written before its return).
    await withTenant(app, a.s.tenantId, (tx) => cancelLeaf(tx, a.s, book, 110));
    await expect(
      withTenant(app, a.s.tenantId, (tx) =>
        issueBook(tx, a.s, book, collector, addDays(today(), -1)),
      ),
    ).rejects.toThrow(/DONATION_BOOK_ISSUE_ORDER/);
    await withTenant(app, a.s.tenantId, (tx) => issueBook(tx, a.s, book, collector));
  });

  it('a book for one fund takes that fund only; the book shape is checked', async () => {
    const a = await setup();
    const bad = [
      ['b-1', 1, 10],
      ['B 1', 1, 10],
      ['B-1', 0, 10],
      ['B-1', 10, 9],
      ['B-1', 1, 1001],
    ] as const;
    for (const [bookNo, first, last] of bad) {
      await expect(
        withTenant(app, a.s.tenantId, (tx) => createBook(tx, a.s, { bookNo, first, last })),
        `${bookNo} ${first}-${last}`,
      ).rejects.toThrow(/donation_receipt_books_(no|leaves)/);
    }
    await withTenant(app, a.s.tenantId, (tx) =>
      createBook(tx, a.s, { bookNo: 'B-1', first: 1, last: 1000 }),
    );
    await expect(
      withTenant(app, a.s.tenantId, (tx) =>
        createBook(tx, a.s, { bookNo: 'B-1', first: 1001, last: 1100 }),
      ),
    ).rejects.toThrow(/donation_receipt_books_tenant_id_book_no_key|Unique/i);
    await expect(
      withTenant(app, a.s.tenantId, async (tx) => {
        const collector = await namedCollector(tx, a.s);
        const book = await createBook(tx, a.s, {
          bookNo: 'L-1',
          first: 1,
          last: 10,
          fundId: a.lillah,
        });
        await issueBook(tx, a.s, book, collector);
        const id = await donate(tx, a.s, a.general, 100);
        await useLeaf(tx, a.s, book, 1, id);
      }),
    ).rejects.toThrow(/DONATION_BOOK_FUND/);
  });

  it('one leaf used twice at once: exactly one commits', async () => {
    const a = await setup();
    const book = await withTenant(app, a.s.tenantId, async (tx) => {
      const collector = await namedCollector(tx, a.s);
      const id = await createBook(tx, a.s, { bookNo: 'C-1', first: 1, last: 25 });
      await issueBook(tx, a.s, id, collector);
      return id;
    });
    const other = appClient();
    try {
      const results = await Promise.allSettled([
        withTenant(app, a.s.tenantId, async (tx) => {
          const id = await donate(tx, a.s, a.general, 1_000);
          await useLeaf(tx, a.s, book, 9, id);
          await tx.$executeRaw`SELECT pg_sleep(0.4)`;
        }),
        (async () => {
          await new Promise((r) => setTimeout(r, 100));
          return withTenant(other, a.s.tenantId, async (tx) => {
            const id = await donate(tx, a.s, a.lillah, 1_000);
            await useLeaf(tx, a.s, book, 9, id);
          });
        })(),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(String(failed.reason)).toMatch(
        /donation_book_leaves_tenant_id_book_id_leaf_no_key|Unique/i,
      );
    } finally {
      await other.$disconnect();
    }
    const rows = await withTenant(
      app,
      a.s.tenantId,
      (tx) =>
        tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM donations WHERE status = 'ACTIVE'`,
    );
    // The losing donation rolled back with its leaf.
    expect(Number(rows[0]!.n)).toBe(1);
  });

  it('an issue returned in part is refused; a return is not before its issue', async () => {
    const a = await setup();
    const { book, collector } = await withTenant(app, a.s.tenantId, async (tx) => ({
      collector: await namedCollector(tx, a.s),
      book: await createBook(tx, a.s, { bookNo: 'D-1', first: 1, last: 5 }),
    }));
    const issue = await withTenant(app, a.s.tenantId, (tx) => issueBook(tx, a.s, book, collector));
    await expect(
      withTenant(
        app,
        a.s.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE donation_book_issues SET returned_on = ${today()}::date WHERE id = ${issue}::uuid`,
      ),
    ).rejects.toThrow(/donation_book_issues_return/);
    await expect(
      withTenant(app, a.s.tenantId, (tx) => returnBook(tx, a.s, issue, addDays(today(), -1))),
    ).rejects.toThrow(/donation_book_issues_return/);
  });

  // ─────────────────────────── Review round 1 of #88 (DC-23 to DC-26) ───────────────────────────

  const collectorOf = async (tx: TenantTx, sql: string) => {
    const [row] = await tx.$queryRawUnsafe<{ c: string | null }[]>(sql);
    return row?.c ?? null;
  };

  it('a chanda month and a leaf record who collected them, whatever is given (DC-25)', async () => {
    const a = await setup();
    await withTenant(app, a.s.tenantId, async (tx) => {
      const first = await namedCollector(tx, a.s, 'প্রথম জন');
      const second = await namedCollector(tx, a.s, 'দ্বিতীয় জন');
      await tx.$executeRaw`
        UPDATE donor_pledges SET collector_id = ${first}::uuid WHERE id = ${a.pledgeId}::uuid`;
      const book = await createBook(tx, a.s, { bookNo: 'R-1', first: 1, last: 20 });
      const issue = await issueBook(tx, a.s, book, first);
      // Another collector named on the row is replaced by the pledge's own.
      const gift = await donate(tx, a.s, a.general, 50_000, { donorId: a.donorId });
      await tx.$executeRaw`
        INSERT INTO donor_pledge_allocations (id, tenant_id, donation_id, pledge_id, month,
                                              amount_paisa, collector_id, updated_at)
        VALUES (gen_random_uuid(), ${a.s.tenantId}::uuid, ${gift}::uuid, ${a.pledgeId}::uuid,
                ${month(-2)}::date, 50000, ${second}::uuid, now())`;
      await useLeaf(tx, a.s, book, 1, gift);
      const sql = (table: string, donation: string) =>
        `SELECT collector_id::text AS c FROM ${table} WHERE donation_id = '${donation}'`;
      expect(await collectorOf(tx, sql('donor_pledge_allocations', gift))).toBe(first);
      expect(await collectorOf(tx, sql('donation_book_leaves', gift))).toBe(first);
      // Returned and issued again the same day: a leaf recorded now is the new holder's; a
      // cancelled leaf too. The pledge given to the second collector: its next month is theirs,
      // the first month stays the first's.
      await returnBook(tx, a.s, issue);
      await issueBook(tx, a.s, book, second);
      await tx.$executeRaw`
        UPDATE donor_pledges SET collector_id = ${second}::uuid WHERE id = ${a.pledgeId}::uuid`;
      const next = await payChanda(tx, a.s, a.p, [[month(-1), 50_000]]);
      await useLeaf(tx, a.s, book, 2, next);
      await cancelLeaf(tx, a.s, book, 3);
      expect(await collectorOf(tx, sql('donor_pledge_allocations', next))).toBe(second);
      expect(await collectorOf(tx, sql('donation_book_leaves', next))).toBe(second);
      expect(await collectorOf(tx, sql('donor_pledge_allocations', gift))).toBe(first);
      expect(
        await collectorOf(
          tx,
          `SELECT collector_id::text AS c FROM donation_book_leaves WHERE leaf_no = 3`,
        ),
      ).toBe(second);
    });
  });

  it("a month at most 12 after the donation's; a leaf dated up to 365 days before it (DC-24)", async () => {
    const a = await setup();
    await expect(
      withTenant(app, a.s.tenantId, (tx) => payChanda(tx, a.s, a.p, [[month(13), 50_000]])),
    ).rejects.toThrow(/DONATION_CHANDA_AHEAD/);
    await withTenant(app, a.s.tenantId, (tx) => payChanda(tx, a.s, a.p, [[month(12), 50_000]]));
    const book = await withTenant(app, a.s.tenantId, async (tx) => {
      const id = await createBook(tx, a.s, { bookNo: 'P-1', first: 1, last: 10 });
      await issueBook(tx, a.s, id, await namedCollector(tx, a.s));
      return id;
    });
    const onLeaf = (leafNo: number, paperDate: string) =>
      withTenant(app, a.s.tenantId, async (tx) => {
        const gift = await donate(tx, a.s, a.general, 100);
        await useLeaf(tx, a.s, book, leafNo, gift, paperDate);
      });
    await expect(onLeaf(1, addDays(today(), -366))).rejects.toThrow(/DONATION_LEAF_DATE/);
    await onLeaf(2, addDays(today(), -365));
  });

  it('books may share leaf numbers; a number once in the institute, a leaf once in its book (DC-29)', async () => {
    const a = await setup();
    const book = (bookNo: string, first: number, last: number) =>
      withTenant(app, a.s.tenantId, (tx) => createBook(tx, a.s, { bookNo, first, last }));
    // Books that restart their leaves, yearly books, numbers of digits only: all accepted.
    const a1 = await book('A-1', 1, 50);
    const a2 = await book('A-2', 1, 50);
    await book('R-2026', 1, 100);
    await book('R-2027', 1, 100);
    await book('1', 1, 100);
    await book('2', 1, 100);
    await expect(book('A-1', 51, 100)).rejects.toThrow(
      /donation_receipt_books_tenant_id_book_no_key/,
    );
    // Leaf 7 of A-1 and leaf 7 of A-2 are two leaves; leaf 7 of A-1 again is refused.
    await withTenant(app, a.s.tenantId, async (tx) => {
      const collector = await namedCollector(tx, a.s);
      await issueBook(tx, a.s, a1, collector);
      await issueBook(tx, a.s, a2, collector);
      await cancelLeaf(tx, a.s, a1, 7);
      await cancelLeaf(tx, a.s, a2, 7);
    });
    await expect(withTenant(app, a.s.tenantId, (tx) => cancelLeaf(tx, a.s, a1, 7))).rejects.toThrow(
      /donation_book_leaves_tenant_id_book_id_leaf_no_key/,
    );
  });

  it('a pledge of a closed fund is not opened again nor ended later; ended earlier, it may be (DC-30)', async () => {
    const a = await setup({ last: month(2) });
    const close = (active: boolean) =>
      withTenant(
        owner,
        a.s.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE donation_funds SET is_active = ${active} WHERE id = ${a.general}::uuid`,
      );
    await close(false);
    const setLast = (last: string | null) =>
      withTenant(
        app,
        a.s.tenantId,
        (tx) =>
          tx.$executeRaw`
          UPDATE donor_pledges SET last_month = ${last}::date WHERE id = ${a.pledgeId}::uuid`,
      );
    await expect(setLast(null)).rejects.toThrow(/DONATION_FUND_INACTIVE/);
    await expect(setLast(month(3))).rejects.toThrow(/DONATION_FUND_INACTIVE/);
    await setLast(month(1));
    await close(true);
    await setLast(null);
  });

  it("a request's record names the state it left, and never changes (DC-23)", async () => {
    const a = await setup();
    const { book, collector } = await withTenant(app, a.s.tenantId, async (tx) => ({
      book: await createBook(tx, a.s, { bookNo: 'Q-1', first: 1, last: 10 }),
      collector: await namedCollector(tx, a.s),
    }));
    const record = (r: Parameters<typeof recordRequest>[2]) =>
      withTenant(app, a.s.tenantId, (tx) => recordRequest(tx, a.s, r));
    // An end names the pledge's last month as it now stands (open-ended here).
    await expect(
      record({ kind: 'PLEDGE_END', pledgeId: a.pledgeId, lastMonth: month() }),
    ).rejects.toThrow(/DONATION_REQUEST_STATE/);
    await record({ kind: 'PLEDGE_END', pledgeId: a.pledgeId, lastMonth: null });
    // An issue names the book's holder; a return, a book held by nobody.
    await expect(
      record({ kind: 'BOOK_ISSUE', bookId: book, collectorId: collector }),
    ).rejects.toThrow(/DONATION_REQUEST_STATE/);
    const issue = await withTenant(app, a.s.tenantId, (tx) => issueBook(tx, a.s, book, collector));
    await record({ kind: 'BOOK_ISSUE', bookId: book, collectorId: collector });
    await expect(record({ kind: 'BOOK_RETURN', bookId: book })).rejects.toThrow(
      /DONATION_REQUEST_STATE/,
    );
    await withTenant(app, a.s.tenantId, (tx) => returnBook(tx, a.s, issue));
    await record({ kind: 'BOOK_RETURN', bookId: book });
    // Another institute names none of these (RLS hides them; the composite keys refuse them).
    const b = await donationsInstitute(app);
    const asB = (r: Parameters<typeof recordRequest>[2]) =>
      withTenant(app, b.tenantId, (tx) => recordRequest(tx, b, r));
    await expect(
      asB({ kind: 'PLEDGE_END', pledgeId: a.pledgeId, lastMonth: null }),
    ).rejects.toThrow(/DONATION_PLEDGE_MISSING/);
    await expect(asB({ kind: 'BOOK_RETURN', bookId: book })).rejects.toThrow(
      /DONATION_BOOK_MISSING/,
    );
    const theirs = await withTenant(app, b.tenantId, async (tx) => {
      const bBook = await createBook(tx, b, { bookNo: 'Q-1', first: 1, last: 10 });
      await issueBook(tx, b, bBook, await namedCollector(tx, b));
      return bBook;
    });
    await expect(
      asB({ kind: 'BOOK_ISSUE', bookId: theirs, collectorId: collector }),
    ).rejects.toThrow();
    // The owner role sees past RLS: the composite keys refuse another institute's rows.
    await expect(
      withTenant(owner, b.tenantId, (tx) =>
        recordRequest(tx, b, { kind: 'PLEDGE_END', pledgeId: a.pledgeId, lastMonth: null }),
      ),
    ).rejects.toThrow(/donation_chanda_requests_tenant_id_pledge_id_fkey|DONATION_PLEDGE_MISSING/);
    // A return's note, and nothing else's.
    await record({ kind: 'BOOK_RETURN', bookId: book, note: 'ভালো অবস্থায় ফেরত' });
    await expect(
      record({ kind: 'PLEDGE_END', pledgeId: a.pledgeId, lastMonth: null, note: 'x' }),
    ).rejects.toThrow(/donation_chanda_requests_note/);
    // The shape: an end names a pledge only, an issue a book and a collector.
    await expect(
      record({ kind: 'PLEDGE_END', pledgeId: a.pledgeId, lastMonth: null, bookId: book }),
    ).rejects.toThrow(/donation_chanda_requests_shape/);
    await expect(record({ kind: 'BOOK_ISSUE', bookId: book })).rejects.toThrow(
      /donation_chanda_requests_shape/,
    );
  });
});
