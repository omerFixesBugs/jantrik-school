import { addDays } from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient, withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import {
  Y,
  allot,
  d,
  due,
  end,
  head,
  institute,
  member,
  plan,
  room,
  today,
  type Institute,
} from './boarding-support.js';
import { APP_URL } from './env.js';
import { appClient, ownerClient, withTenantAt, type IsolationLevelName } from './helpers.js';

/** Cancel a due as the boarding module's end does (cancelled_unheld) or as an admin does. */
async function cancel(tx: TenantTx, s: Institute, dueId: string, unheld: boolean) {
  await tx.$executeRaw`
    UPDATE fee_dues SET status = 'CANCELLED', cancelled_at = now(), cancelled_by_id = ${s.userId}::uuid,
      cancel_reason = 'সিট ছেড়েছে', cancelled_unheld = ${unheld}, updated_at = now()
    WHERE id = ${dueId}::uuid`;
}

const count = (
  client: PrismaClient,
  s: Institute,
  studentId: string,
  headId: string,
  month: string,
) =>
  withTenant(client, s.tenantId, async (tx) => {
    const [row] = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM fee_dues
      WHERE student_id = ${studentId}::uuid AND fee_head_id = ${headId}::uuid
        AND period_key = ${`${Y}-${month}`}`;
    return row!.n;
  });

/**
 * Money review round 1 of #55 (boarding): the database side of the fixes. A month a seat's end
 * cancelled comes back when a seat holds it again (item 1); the audience day never leaves the
 * due's month (item 2); the seat triggers hold under REPEATABLE READ (item 3); a meal plan closes
 * only when empty (item 4); the paid-due guard waits for a payment in flight (item 6); an end is
 * made once (item 8).
 */
describe('boarding: money review round 1', () => {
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

  describe('item 1: a due a seat’s end cancelled (cancelled_unheld) can be made again', () => {
    it('one live due per student, head, year and period; a boarding cancellation frees the key, an admin one does not', async () => {
      const s = await institute(app);
      const [st] = s.students;
      const h = await withTenant(app, s.tenantId, (tx) => head(tx, s, 'BOARDERS'));
      const first = await withTenant(app, s.tenantId, (tx) => due(tx, s, st!, h, '03'));
      // Two live dues for one period: refused (the generator's ON CONFLICT DO NOTHING relies on it).
      await expect(withTenant(app, s.tenantId, (tx) => due(tx, s, st!, h, '03'))).rejects.toThrow();
      // A seat's end cancels it: the month may be generated again, once.
      await withTenant(app, s.tenantId, (tx) => cancel(tx, s, first, true));
      const second = await withTenant(app, s.tenantId, (tx) => due(tx, s, st!, h, '03'));
      await expect(withTenant(app, s.tenantId, (tx) => due(tx, s, st!, h, '03'))).rejects.toThrow();
      expect(await count(app, s, st!, h, '03')).toBe(2);
      // An admin's cancel (not cancelled_unheld) keeps the period taken: never generated again.
      await withTenant(app, s.tenantId, (tx) => cancel(tx, s, second, false));
      await expect(withTenant(app, s.tenantId, (tx) => due(tx, s, st!, h, '03'))).rejects.toThrow();
      expect(await count(app, s, st!, h, '03')).toBe(2);
    });

    it('cancelled_unheld only on a cancelled due, set with the cancel and never changed afterwards', async () => {
      const s = await institute(app);
      const [st] = s.students;
      const h = await withTenant(app, s.tenantId, (tx) => head(tx, s, 'BOARDERS'));
      const id = await withTenant(app, s.tenantId, (tx) => due(tx, s, st!, h, '04'));
      await expect(
        withTenant(
          app,
          s.tenantId,
          (tx) =>
            tx.$executeRaw`UPDATE fee_dues SET cancelled_unheld = true WHERE id = ${id}::uuid`,
        ),
      ).rejects.toThrow(/fee_dues_cancelled_unheld/);
      await withTenant(app, s.tenantId, (tx) => cancel(tx, s, id, false));
      // A cancelled due never changes again (fees' own trigger): an admin cancel stays one.
      await expect(
        withTenant(
          owner,
          s.tenantId,
          (tx) =>
            tx.$executeRaw`UPDATE fee_dues SET cancelled_unheld = true WHERE id = ${id}::uuid`,
        ),
      ).rejects.toThrow(/cancelled due cannot be changed/);
    });

    it('two generations at once of a month freed by a seat’s end make one due (ON CONFLICT DO NOTHING)', async () => {
      const s = await institute(app);
      const [st] = s.students;
      const h = await withTenant(app, s.tenantId, (tx) => head(tx, s, 'BOARDERS'));
      const old = await withTenant(app, s.tenantId, (tx) => due(tx, s, st!, h, '05'));
      await withTenant(app, s.tenantId, (tx) => cancel(tx, s, old, true));
      const insert = (client: PrismaClient) =>
        withTenant(client, s.tenantId, async (tx) => {
          await tx.$executeRaw`
            INSERT INTO fee_dues (id, tenant_id, student_id, fee_head_id, academic_year_id, period_key,
                                  period_start, due_date, amount_paisa, fine_type, fine_amount_paisa,
                                  updated_at)
            VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${st!}::uuid, ${h}::uuid,
                    ${s.yearId}::uuid, ${`${Y}-05`}, ${d('05-01')}::date, ${d('05-15')}::date,
                    100000, 'NONE', 0, now())
            ON CONFLICT DO NOTHING`;
          await tx.$executeRaw`SELECT pg_sleep(0.3)`;
        });
      const other = appClient();
      try {
        await Promise.all([insert(app), insert(other)]);
      } finally {
        await other.$disconnect();
      }
      const live = await withTenant(app, s.tenantId, async (tx) => {
        const [row] = await tx.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM fee_dues
          WHERE student_id = ${st!}::uuid AND fee_head_id = ${h}::uuid AND status = 'OPEN'`;
        return row!.n;
      });
      expect(live).toBe(1);
    });
  });

  describe('item 2: the paid-due guard tests the audience day, as the planner and the cancellation', () => {
    it('a due whose 7-day grace falls in the next month is held by a seat that ends on its month’s last day', async () => {
      const s = await institute(app);
      const [st] = s.students;
      const x = await withTenant(app, s.tenantId, async (tx) => {
        const h = await head(tx, s, 'BOARDERS');
        const id = await allot(tx, s, st!, await room(tx, s, 4), d('10-28'));
        // October's due, moved to 4 November by the grace, with money on it.
        await due(tx, s, st!, h, '10', 5_000, d('11-04'));
        return { id };
      });
      await withTenant(app, s.tenantId, (tx) =>
        end(tx, s, 'boarding_allotments', x.id, d('10-31')),
      );
    });

    it('…and the same for a meal due', async () => {
      const s = await institute(app);
      const [st] = s.students;
      const x = await withTenant(app, s.tenantId, async (tx) => {
        const p = await plan(tx, s);
        const h = await head(tx, s, 'MEAL_PLAN', { mealPlanId: p });
        const m = await member(tx, s, st!, p, d('10-28'));
        await due(tx, s, st!, h, '10', 5_000, d('11-04'));
        return { m };
      });
      await withTenant(app, s.tenantId, (tx) => end(tx, s, 'meal_plan_members', x.m, d('10-31')));
    });
  });

  // The app's transactions are READ COMMITTED since MD-31; these open transactions at the level
  // given (withTenantAt), so the triggers' own guards stay tested as defence in depth.
  describe('item 3: the seat triggers under REPEATABLE READ', () => {
    const at = async () => createPrismaClient(APP_URL, { max: 1 });
    /** `first` holds its transaction open a moment; `second` starts inside it. */
    async function race(
      s: Institute,
      level: IsolationLevelName,
      first: (tx: TenantTx) => Promise<unknown>,
      second: (tx: TenantTx) => Promise<unknown>,
    ) {
      const a = await at();
      const b = await at();
      try {
        return await Promise.allSettled([
          withTenantAt(a, s.tenantId, level, async (tx) => {
            await first(tx);
            await tx.$executeRaw`SELECT pg_sleep(0.5)`;
          }),
          (async () => {
            await new Promise((r) => setTimeout(r, 100));
            return withTenantAt(b, s.tenantId, level, second);
          })(),
        ]);
      } finally {
        await Promise.all([a.$disconnect(), b.$disconnect()]);
      }
    }
    const held = (s: Institute, where: 'room' | 'student', id: string) =>
      withTenant(app, s.tenantId, async (tx) => {
        const rows =
          where === 'room'
            ? await tx.$queryRaw<{ n: number }[]>`
                SELECT count(*)::int AS n FROM boarding_allotments WHERE room_id = ${id}::uuid`
            : await tx.$queryRaw<{ n: number }[]>`
                SELECT count(*)::int AS n FROM boarding_allotments WHERE student_id = ${id}::uuid`;
        return rows[0]!.n;
      });
    const statuses = (r: PromiseSettledResult<unknown>[]) => r.map((x) => x.status).sort();
    /** READ COMMITTED: exactly one commits. REPEATABLE READ: the per-student rules refuse to run
     *  (40001, as 2a's TrxId check), so at most one commits; the invariants hold either way. */
    const atMostOne = (level: string, r: PromiseSettledResult<unknown>[]) => {
      if (level === 'READ COMMITTED') expect(statuses(r)).toEqual(['fulfilled', 'rejected']);
      else expect(r.filter((x) => x.status === 'fulfilled').length).toBeLessThanOrEqual(1);
    };

    for (const level of ['READ COMMITTED', 'REPEATABLE READ'] as const) {
      it(`${level}: two seats at once into a room with one free seat: one commits`, async () => {
        const s = await institute(app);
        const r = await withTenant(app, s.tenantId, (tx) => room(tx, s, 1));
        const results = await race(
          s,
          level,
          (tx) => allot(tx, s, s.students[0]!, r, d('05-01')),
          (tx) => allot(tx, s, s.students[1]!, r, d('05-01')),
        );
        atMostOne(level, results);
        expect(await held(s, 'room', r)).toBeLessThanOrEqual(1);
      });

      it(`${level}: one student into two rooms at once: one commits`, async () => {
        const s = await institute(app);
        const [r1, r2] = await withTenant(app, s.tenantId, async (tx) => [
          await room(tx, s, 4),
          await room(tx, s, 4),
        ]);
        const results = await race(
          s,
          level,
          (tx) => allot(tx, s, s.students[0]!, r1!, d('05-01')),
          (tx) => allot(tx, s, s.students[0]!, r2!, d('05-01')),
        );
        atMostOne(level, results);
        expect(await held(s, 'student', s.students[0]!)).toBeLessThanOrEqual(1);
      });

      it(`${level}: a seat racing the room's closing: never a closed room with a seat`, async () => {
        const s = await institute(app);
        const r = await withTenant(app, s.tenantId, (tx) => room(tx, s, 2));
        const results = await race(
          s,
          level,
          (tx) => allot(tx, s, s.students[0]!, r, today()),
          (tx) => tx.$executeRaw`UPDATE boarding_rooms SET is_active = false WHERE id = ${r}::uuid`,
        );
        expect(statuses(results)).toEqual(['fulfilled', 'rejected']);
        const [row] = await withTenant(
          app,
          s.tenantId,
          (tx) =>
            tx.$queryRaw<{ is_active: boolean }[]>`
            SELECT is_active FROM boarding_rooms WHERE id = ${r}::uuid`,
        );
        // Never a closed room with a seat in it.
        expect(row!.is_active || (await held(s, 'room', r)) === 0).toBe(true);
      });

      it(`${level}: a seat racing a capacity cut: never more seats than the capacity`, async () => {
        const s = await institute(app);
        const r = await withTenant(app, s.tenantId, async (tx) => {
          const r = await room(tx, s, 2);
          await allot(tx, s, s.students[0]!, r, today());
          return r;
        });
        const results = await race(
          s,
          level,
          (tx) => allot(tx, s, s.students[1]!, r, today()),
          (tx) => tx.$executeRaw`UPDATE boarding_rooms SET capacity = 1 WHERE id = ${r}::uuid`,
        );
        expect(statuses(results)).toEqual(['fulfilled', 'rejected']);
        const [row] = await withTenant(
          app,
          s.tenantId,
          (tx) =>
            tx.$queryRaw<{ capacity: number }[]>`
            SELECT capacity FROM boarding_rooms WHERE id = ${r}::uuid`,
        );
        expect(await held(s, 'room', r)).toBeLessThanOrEqual(row!.capacity);
      });

      it(`${level}: two memberships at once for one student: one commits`, async () => {
        const s = await institute(app);
        const [p1, p2] = await withTenant(app, s.tenantId, async (tx) => [
          await plan(tx, s),
          await plan(tx, s),
        ]);
        const results = await race(
          s,
          level,
          (tx) => member(tx, s, s.students[0]!, p1!, d('05-01')),
          (tx) => member(tx, s, s.students[0]!, p2!, d('05-01')),
        );
        atMostOne(level, results);
      });

      it(`${level}: a payment on a boarding due racing the seat's end: never both (item 6)`, async () => {
        const s = await institute(app);
        const x = await withTenant(app, s.tenantId, async (tx) => {
          const h = await head(tx, s, 'BOARDERS');
          const id = await allot(tx, s, s.students[0]!, await room(tx, s, 4), d('01-01'));
          return { id, dueId: await due(tx, s, s.students[0]!, h, '04') };
        });
        const results = await race(
          s,
          level,
          (tx) =>
            tx.$executeRaw`UPDATE fee_dues SET paid_principal_paisa = 5000 WHERE id = ${x.dueId}::uuid`,
          (tx) => end(tx, s, 'boarding_allotments', x.id, d('04-10')),
        );
        expect(statuses(results)).toEqual(['fulfilled', 'rejected']);
      });
    }
  });

  describe('item 4: a meal plan closes only when nobody is on it from today on', () => {
    it('refused with a member from today on; allowed once the membership ended before today', async () => {
      const s = await institute(app);
      const x = await withTenant(app, s.tenantId, async (tx) => {
        const p = await plan(tx, s);
        return { p, m: await member(tx, s, s.students[0]!, p, addDays(today(), -30)) };
      });
      const close = () =>
        withTenant(
          app,
          s.tenantId,
          (tx) => tx.$executeRaw`UPDATE meal_plans SET is_active = false WHERE id = ${x.p}::uuid`,
        );
      await expect(close()).rejects.toThrow(/MEAL_PLAN_IN_USE/);
      // A member who joins later counts too.
      const later = await withTenant(app, s.tenantId, async (tx) => {
        const p = await plan(tx, s);
        await member(tx, s, s.students[1]!, p, addDays(today(), 10));
        return p;
      });
      await expect(
        withTenant(
          app,
          s.tenantId,
          (tx) => tx.$executeRaw`UPDATE meal_plans SET is_active = false WHERE id = ${later}::uuid`,
        ),
      ).rejects.toThrow(/MEAL_PLAN_IN_USE/);
      await withTenant(app, s.tenantId, (tx) =>
        end(tx, s, 'meal_plan_members', x.m, addDays(today(), -1)),
      );
      await close();
    });
  });

  describe('item 8: an end is made once', () => {
    it('ending an ended seat again on the same day is refused, for the owner role too', async () => {
      const s = await institute(app);
      const id = await withTenant(app, s.tenantId, async (tx) =>
        allot(tx, s, s.students[0]!, await room(tx, s, 4), d('02-01')),
      );
      await withTenant(app, s.tenantId, (tx) => end(tx, s, 'boarding_allotments', id, d('02-20')));
      for (const client of [app, owner]) {
        await expect(
          withTenant(
            client,
            s.tenantId,
            (tx) =>
              tx.$executeRaw`UPDATE boarding_allotments SET end_reason = 'অন্য কারণ', ended_at = now()
                           WHERE id = ${id}::uuid`,
          ),
        ).rejects.toThrow(/BOARDING_ALREADY_ENDED/);
      }
      // Earlier is still allowed (an end set back).
      await withTenant(app, s.tenantId, (tx) => end(tx, s, 'boarding_allotments', id, d('02-10')));
    });
  });
});

/**
 * Money review round 2 of #55 (boarding): cancelled_unheld belongs to boarding and meal dues only
 * (item 2), and the room and plan row writes of round 1 hold when the two sides run at different
 * isolation levels (item 6: a seat or membership at READ COMMITTED, the closing or cut at
 * REPEATABLE READ).
 */
describe('boarding: money review round 2', () => {
  let app: PrismaClient;

  beforeAll(() => {
    app = appClient();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it('item 2: only a due of a BOARDERS or MEAL_PLAN head can be cancelled as unheld', async () => {
    const s = await institute(app);
    const [st] = s.students;
    const x = await withTenant(app, s.tenantId, async (tx) => {
      const all = await head(tx, s, 'ALL');
      const boarding = await head(tx, s, 'BOARDERS');
      return {
        allDue: await due(tx, s, st!, all, '03'),
        boardingDue: await due(tx, s, st!, boarding, '03'),
      };
    });
    await expect(
      withTenant(app, s.tenantId, (tx) => cancel(tx, s, x.allDue, true)),
    ).rejects.toThrow(/FEE_DUE_UNHELD_AUDIENCE/);
    // An admin's cancel of the same due is untouched by the rule.
    await withTenant(app, s.tenantId, (tx) => cancel(tx, s, x.allDue, false));
    await withTenant(app, s.tenantId, (tx) => cancel(tx, s, x.boardingDue, true));
  });

  // `second` is opened at REPEATABLE READ directly (withTenantAt): the app's own transactions are
  // READ COMMITTED since MD-31, and the row writes stay as defence in depth.
  describe('item 6: mixed isolation levels', () => {
    const at = async () => createPrismaClient(APP_URL, { max: 1 });
    /**
     * `first` at READ COMMITTED holds its transaction open; `second` at REPEATABLE READ starts
     * inside it. `second` waits for `first`'s write (a signal, not a fixed delay: a slow runner
     * once let `second` write first and the order flip).
     */
    async function mixed(
      s: Institute,
      first: (tx: TenantTx) => Promise<unknown>,
      second: (tx: TenantTx) => Promise<unknown>,
    ) {
      const a = await at();
      const b = await at();
      let wrote!: () => void;
      const firstWrote = new Promise<void>((resolve) => (wrote = resolve));
      try {
        return await Promise.allSettled([
          withTenantAt(a, s.tenantId, 'READ COMMITTED', async (tx) => {
            try {
              await first(tx);
            } finally {
              wrote();
            }
            await tx.$executeRaw`SELECT pg_sleep(0.5)`;
          }),
          (async () => {
            await firstWrote;
            return withTenantAt(b, s.tenantId, 'REPEATABLE READ', async (tx) => {
              // Take the snapshot before the seat commits, as a long REPEATABLE READ session would.
              await tx.$queryRaw`SELECT 1`;
              await second(tx);
            });
          })(),
        ]);
      } finally {
        await Promise.all([a.$disconnect(), b.$disconnect()]);
      }
    }
    const seats = (s: Institute, roomId: string) =>
      withTenant(app, s.tenantId, async (tx) => {
        const [row] = await tx.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM boarding_allotments WHERE room_id = ${roomId}::uuid`;
        return row!.n;
      });

    it('a seat at READ COMMITTED against the room closing at REPEATABLE READ: never a closed room with a seat', async () => {
      const s = await institute(app);
      const r = await withTenant(app, s.tenantId, (tx) => room(tx, s, 2));
      const results = await mixed(
        s,
        (tx) => allot(tx, s, s.students[0]!, r, today()),
        (tx) => tx.$executeRaw`UPDATE boarding_rooms SET is_active = false WHERE id = ${r}::uuid`,
      );
      expect(results.map((x) => x.status)).toEqual(['fulfilled', 'rejected']);
      const [row] = await withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$queryRaw<{ is_active: boolean }[]>`
          SELECT is_active FROM boarding_rooms WHERE id = ${r}::uuid`,
      );
      expect(row!.is_active).toBe(true);
      expect(await seats(s, r)).toBe(1);
    });

    it('a seat at READ COMMITTED against a capacity cut at REPEATABLE READ: never more seats than the capacity', async () => {
      const s = await institute(app);
      const r = await withTenant(app, s.tenantId, async (tx) => {
        const r = await room(tx, s, 2);
        await allot(tx, s, s.students[0]!, r, today());
        return r;
      });
      const results = await mixed(
        s,
        (tx) => allot(tx, s, s.students[1]!, r, today()),
        (tx) => tx.$executeRaw`UPDATE boarding_rooms SET capacity = 1 WHERE id = ${r}::uuid`,
      );
      expect(results.map((x) => x.status)).toEqual(['fulfilled', 'rejected']);
      const [row] = await withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$queryRaw<{ capacity: number }[]>`
          SELECT capacity FROM boarding_rooms WHERE id = ${r}::uuid`,
      );
      expect(row!.capacity).toBe(2);
      expect(await seats(s, r)).toBe(2);
    });

    it('a membership at READ COMMITTED against the plan closing at REPEATABLE READ: never a closed plan with a member', async () => {
      const s = await institute(app);
      const p = await withTenant(app, s.tenantId, (tx) => plan(tx, s));
      const results = await mixed(
        s,
        (tx) => member(tx, s, s.students[0]!, p, today()),
        (tx) => tx.$executeRaw`UPDATE meal_plans SET is_active = false WHERE id = ${p}::uuid`,
      );
      expect(results.map((x) => x.status)).toEqual(['fulfilled', 'rejected']);
      const [row] = await withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$queryRaw<
            { is_active: boolean }[]
          >`SELECT is_active FROM meal_plans WHERE id = ${p}::uuid`,
      );
      expect(row!.is_active).toBe(true);
    });
  });
});
