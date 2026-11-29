import { randomUUID } from 'node:crypto';
import { addDays, todayIn } from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findOrCreateUser, withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import { appClient, createTenant, ownerClient, randomPhone, testYear } from './helpers.js';

const TABLES = [
  'boarding_rooms',
  'boarding_allotments',
  'meal_plans',
  'meal_plan_members',
  'meal_absences',
] as const;

const DENIED = /permission denied/i;
const Y = testYear();
const d = (md: string) => `${Y}-${md}`;
const today = () => todayIn('Asia/Dhaka');

interface Institute {
  tenantId: string;
  userId: string;
  students: string[];
  yearId: string;
}

async function institute(app: PrismaClient): Promise<Institute> {
  const tenantId = (await createTenant(app)).id;
  return withTenant(app, tenantId, async (tx) => {
    const userId = await findOrCreateUser(tx, randomPhone(), 'Boarding Admin');
    await tx.membership.create({ data: { tenantId, userId, role: 'ADMIN' } });
    const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
    const students: string[] = [];
    for (let i = 0; i < 4; i++) {
      const s = await tx.student.create({
        data: { tenantId, studentCode: `B-${randomUUID().slice(0, 8)}`, nameEn: `Boarder ${i}` },
      });
      students.push(s.id);
    }
    return { tenantId, userId, students, yearId: year.id };
  });
}

async function room(
  tx: TenantTx,
  s: Institute,
  capacity: number,
  name = `ঘর ${randomUUID().slice(0, 6)}`,
) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO boarding_rooms (id, tenant_id, name, capacity, created_by_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${name}, ${capacity}, ${s.userId}::uuid, now())
    RETURNING id::text`;
  return row!.id;
}

async function allot(
  tx: TenantTx,
  s: Institute,
  studentId: string,
  roomId: string,
  from: string,
  seat: string | null = null,
) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO boarding_allotments (id, tenant_id, student_id, room_id, seat_label, from_date,
                                     created_by_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${studentId}::uuid, ${roomId}::uuid, ${seat},
            ${from}::date, ${s.userId}::uuid, now())
    RETURNING id::text`;
  return row!.id;
}

async function end(tx: TenantTx, s: Institute, table: string, id: string, to: string | null) {
  await tx.$executeRawUnsafe(
    `UPDATE ${table} SET to_date = $1::date, end_reason = CASE WHEN $1::date IS NULL THEN NULL ELSE 'চলে গেছে' END,
       ended_by_id = CASE WHEN $1::date IS NULL THEN NULL ELSE $2::uuid END,
       ended_at = CASE WHEN $1::date IS NULL THEN NULL ELSE now() END, updated_at = now()
     WHERE id = $3::uuid`,
    to,
    s.userId,
    id,
  );
}

async function plan(tx: TenantTx, s: Institute, meals = `{BREAKFAST,LUNCH,DINNER}`) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO meal_plans (id, tenant_id, name_bn, meals, created_by_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${`পূর্ণ ${randomUUID().slice(0, 6)}`},
            ${meals}::meal_kind[], ${s.userId}::uuid, now())
    RETURNING id::text`;
  return row!.id;
}

async function member(tx: TenantTx, s: Institute, studentId: string, planId: string, from: string) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO meal_plan_members (id, tenant_id, student_id, meal_plan_id, from_date,
                                   created_by_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${studentId}::uuid, ${planId}::uuid,
            ${from}::date, ${s.userId}::uuid, now())
    RETURNING id::text`;
  return row!.id;
}

async function head(
  tx: TenantTx,
  s: Institute,
  audience: string,
  opts: { frequency?: string; mealPlanId?: string | null } = {},
) {
  const frequency = opts.frequency ?? 'MONTHLY';
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO fee_heads (id, tenant_id, name_bn, name_en, kind, frequency, due_day, audience,
                           meal_plan_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${`বোর্ডিং ${randomUUID().slice(0, 6)}`},
            'Boarding', 'OTHER', ${frequency}::fee_frequency,
            ${frequency === 'MONTHLY' ? 15 : null}::smallint, ${audience}::fee_head_audience,
            ${opts.mealPlanId ?? null}::uuid, now())
    RETURNING id::text`;
  return row!.id;
}

/** A due for one month (as the generator writes it), optionally with something paid on it. */
async function due(
  tx: TenantTx,
  s: Institute,
  studentId: string,
  headId: string,
  month: string,
  paidPaisa = 0,
) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO fee_dues (id, tenant_id, student_id, fee_head_id, academic_year_id, period_key,
                          period_start, due_date, amount_paisa, fine_type, fine_amount_paisa,
                          updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${studentId}::uuid, ${headId}::uuid,
            ${s.yearId}::uuid, ${`${Y}-${month}`}, ${d(`${month}-01`)}::date,
            ${d(`${month}-15`)}::date, 100000, 'NONE', 0, now())
    RETURNING id::text`;
  if (paidPaisa > 0) {
    await tx.$executeRaw`UPDATE fee_dues SET paid_principal_paisa = ${paidPaisa}
                         WHERE id = ${row!.id}::uuid`;
  }
  return row!.id;
}

/**
 * Boarding (madrasa pack 2b, docs/boarding.md): RLS, grants and the database's own seat rules as
 * jantrik_app (the owner role where a rule must hold for it too). Review focus 4 and 5.
 */
describe('boarding: RLS, grants, seats and the fee head audience', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let a: Institute;
  let b: Institute;

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    a = await institute(app);
    b = await institute(app);
  });

  afterAll(async () => {
    await app.$disconnect();
    await owner.$disconnect();
  });

  it('every table has forced RLS: another institute sees and writes nothing of it', async () => {
    const ids = await withTenant(app, a.tenantId, async (tx) => {
      const r = await room(tx, a, 4);
      await allot(tx, a, a.students[0]!, r, d('01-05'), 'A-1');
      const p = await plan(tx, a);
      await member(tx, a, a.students[0]!, p, d('01-05'));
      await tx.$executeRaw`
        INSERT INTO meal_absences (id, tenant_id, student_id, on_date, meal, created_by_id, updated_at)
        VALUES (gen_random_uuid(), ${a.tenantId}::uuid, ${a.students[0]!}::uuid, ${d('01-06')}::date,
                'LUNCH', ${a.userId}::uuid, now())`;
      return { room: r, plan: p };
    });
    for (const table of TABLES) {
      const [mine] = await withTenant(app, a.tenantId, (tx) =>
        tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM ${table}`),
      );
      const [theirs] = await withTenant(app, b.tenantId, (tx) =>
        tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM ${table}`),
      );
      expect(Number(mine!.n), table).toBeGreaterThan(0);
      expect(Number(theirs!.n), table).toBe(0);
    }
    const [none] = await app.$queryRaw<
      { n: bigint }[]
    >`SELECT count(*) AS n FROM boarding_allotments`;
    expect(Number(none!.n)).toBe(0);
    // B cannot put its student into A's room, nor A's student into its own (composite keys).
    await expect(
      withTenant(app, b.tenantId, (tx) => allot(tx, b, b.students[0]!, ids.room, d('01-05'))),
    ).rejects.toThrow();
    await expect(
      withTenant(app, b.tenantId, async (tx) =>
        allot(tx, b, a.students[1]!, await room(tx, b, 2), d('01-05')),
      ),
    ).rejects.toThrow();
    await expect(
      withTenant(app, b.tenantId, (tx) => member(tx, b, b.students[0]!, ids.plan, d('01-05'))),
    ).rejects.toThrow();
    // A meal head of B cannot name A's plan.
    await expect(
      withTenant(app, b.tenantId, (tx) => head(tx, b, 'MEAL_PLAN', { mealPlanId: ids.plan })),
    ).rejects.toThrow();
  });

  it('no DELETE but on meal absences; allotments and memberships change only their end', async () => {
    const s = await institute(app);
    const x = await withTenant(app, s.tenantId, async (tx) => {
      const r = await room(tx, s, 4);
      const p = await plan(tx, s);
      return {
        room: r,
        plan: p,
        allotment: await allot(tx, s, s.students[0]!, r, d('02-01')),
        member: await member(tx, s, s.students[0]!, p, d('02-01')),
      };
    });
    for (const table of [
      'boarding_rooms',
      'boarding_allotments',
      'meal_plans',
      'meal_plan_members',
    ]) {
      await expect(
        withTenant(app, s.tenantId, (tx) => tx.$executeRawUnsafe(`DELETE FROM ${table}`)),
        table,
      ).rejects.toThrow(DENIED);
    }
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE boarding_allotments SET room_id = ${x.room}::uuid WHERE id = ${x.allotment}::uuid`,
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) => tx.$executeRaw`UPDATE boarding_allotments SET from_date = ${d('01-01')}::date`,
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) => tx.$executeRaw`UPDATE meal_plan_members SET meal_plan_id = ${x.plan}::uuid`,
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) => tx.$executeRaw`UPDATE boarding_rooms SET created_by_id = NULL`,
      ),
    ).rejects.toThrow(DENIED);
    // A mistaken absence is deleted (no money effect: MB-10); one per student, day and meal.
    const absent = (tx: TenantTx) => tx.$executeRaw`
      INSERT INTO meal_absences (id, tenant_id, student_id, on_date, meal, created_by_id, updated_at)
      VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${s.students[0]!}::uuid, ${d('02-02')}::date,
              'DINNER', ${s.userId}::uuid, now())`;
    await withTenant(app, s.tenantId, absent);
    await expect(withTenant(app, s.tenantId, absent)).rejects.toThrow();
    const deleted = await withTenant(
      app,
      s.tenantId,
      (tx) => tx.$executeRaw`DELETE FROM meal_absences`,
    );
    expect(deleted).toBe(1);
  });

  it('one seat per student at a time: an overlapping allotment is refused, the next day is fine', async () => {
    const s = await institute(app);
    const [st] = s.students;
    const { r1, first } = await withTenant(app, s.tenantId, async (tx) => {
      const r1 = await room(tx, s, 4);
      return { r1, first: await allot(tx, s, st!, r1, d('03-01')) };
    });
    // Created open only: an allotment with an end is refused.
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`
          INSERT INTO boarding_allotments (id, tenant_id, student_id, room_id, from_date, to_date,
                                           end_reason, ended_by_id, ended_at, created_by_id, updated_at)
          VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${s.students[3]!}::uuid, ${r1}::uuid,
                  ${d('03-01')}::date, ${d('03-05')}::date, 'x', ${s.userId}::uuid, now(),
                  ${s.userId}::uuid, now())`,
      ),
    ).rejects.toThrow(/BOARDING_CREATED_OPEN/);
    await withTenant(app, s.tenantId, (tx) => end(tx, s, 'boarding_allotments', first, d('03-14')));
    await expect(
      withTenant(app, s.tenantId, async (tx) =>
        allot(tx, s, st!, await room(tx, s, 4), d('03-14')),
      ),
    ).rejects.toThrow(/BOARDING_SEAT_OVERLAP/);
    // Back-dated before the first one began: overlaps it (an open seat runs on).
    await expect(
      withTenant(app, s.tenantId, async (tx) =>
        allot(tx, s, st!, await room(tx, s, 4), d('02-01')),
      ),
    ).rejects.toThrow(/BOARDING_SEAT_OVERLAP/);
    const next = await withTenant(app, s.tenantId, async (tx) =>
      allot(tx, s, st!, await room(tx, s, 4), d('03-15')),
    );
    expect(next).toBeTruthy();
  });

  it('no double-booked seat: one label in one room is held by one student on any day', async () => {
    const s = await institute(app);
    const taken = await withTenant(app, s.tenantId, async (tx) => {
      const r = await room(tx, s, 6);
      await allot(tx, s, s.students[0]!, r, d('04-01'), 'A-1');
      return r;
    });
    await expect(
      withTenant(app, s.tenantId, (tx) => allot(tx, s, s.students[1]!, taken, d('04-10'), 'A-1')),
    ).rejects.toThrow(/BOARDING_SEAT_TAKEN/);
    const t = await institute(app);
    await withTenant(app, t.tenantId, async (tx) => {
      const r = await room(tx, t, 6);
      const first = await allot(tx, t, t.students[0]!, r, d('04-01'), 'A-1');
      await allot(tx, t, t.students[1]!, r, d('04-01'), 'A-2'); // another seat: fine
      await end(tx, t, 'boarding_allotments', first, d('04-09'));
      await allot(tx, t, t.students[2]!, r, d('04-10'), 'A-1'); // after it ended: fine
    });
  });

  it('capacity: never more seats held in a room than it has, on any day (also back-dated)', async () => {
    const s = await institute(app);
    await withTenant(app, s.tenantId, async (tx) => {
      const r = await room(tx, s, 1);
      const first = await allot(tx, s, s.students[0]!, r, d('01-01'));
      await end(tx, s, 'boarding_allotments', first, d('01-31'));
      await allot(tx, s, s.students[1]!, r, d('02-01'));
    });
    const r = await withTenant(
      app,
      s.tenantId,
      (tx) => tx.$queryRaw<{ id: string }[]>`SELECT id::text FROM boarding_rooms`,
    );
    // From 15 January the room would hold two on 15–31 January, and two from 1 February.
    await expect(
      withTenant(app, s.tenantId, (tx) => allot(tx, s, s.students[2]!, r[0]!.id, d('01-15'))),
    ).rejects.toThrow(/BOARDING_ROOM_FULL/);
    await expect(
      withTenant(app, s.tenantId, (tx) => allot(tx, s, s.students[2]!, r[0]!.id, d('06-01'))),
    ).rejects.toThrow(/BOARDING_ROOM_FULL/);
  });

  it('two allotments at once into a room with one free seat: exactly one commits', async () => {
    const s = await institute(app);
    const r = await withTenant(app, s.tenantId, (tx) => room(tx, s, 1));
    const other = appClient();
    try {
      const results = await Promise.allSettled([
        withTenant(app, s.tenantId, async (tx) => {
          await allot(tx, s, s.students[0]!, r, d('05-01'));
          await tx.$executeRaw`SELECT pg_sleep(0.4)`;
        }),
        (async () => {
          await new Promise((res) => setTimeout(res, 100));
          return withTenant(other, s.tenantId, (tx) => allot(tx, s, s.students[1]!, r, d('05-01')));
        })(),
      ]);
      expect(results.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
      const failed = results.find((x) => x.status === 'rejected') as PromiseRejectedResult;
      expect(String(failed.reason)).toMatch(/BOARDING_ROOM_FULL/);
    } finally {
      await other.$disconnect();
    }
  });

  it('two allotments at once for one student in two rooms: exactly one commits', async () => {
    const s = await institute(app);
    const [r1, r2] = await withTenant(app, s.tenantId, async (tx) => [
      await room(tx, s, 4),
      await room(tx, s, 4),
    ]);
    const other = appClient();
    try {
      const results = await Promise.allSettled([
        withTenant(app, s.tenantId, async (tx) => {
          await allot(tx, s, s.students[0]!, r1!, d('05-01'));
          await tx.$executeRaw`SELECT pg_sleep(0.4)`;
        }),
        (async () => {
          await new Promise((res) => setTimeout(res, 100));
          return withTenant(other, s.tenantId, (tx) =>
            allot(tx, s, s.students[0]!, r2!, d('05-01')),
          );
        })(),
      ]);
      expect(results.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
      const failed = results.find((x) => x.status === 'rejected') as PromiseRejectedResult;
      expect(String(failed.reason)).toMatch(/BOARDING_SEAT_OVERLAP/);
    } finally {
      await other.$disconnect();
    }
  });

  it('an end only moves earlier, never reopens; the day before the start removes a mistake', async () => {
    const s = await institute(app);
    const [st] = s.students;
    const { r, id } = await withTenant(app, s.tenantId, async (tx) => {
      const r = await room(tx, s, 4);
      return { r, id: await allot(tx, s, st!, r, d('06-10')) };
    });
    await withTenant(app, s.tenantId, (tx) => end(tx, s, 'boarding_allotments', id, d('06-30')));
    await withTenant(app, s.tenantId, (tx) => end(tx, s, 'boarding_allotments', id, d('06-20')));
    await expect(
      withTenant(app, s.tenantId, (tx) => end(tx, s, 'boarding_allotments', id, d('06-25'))),
    ).rejects.toThrow(/BOARDING_END_EARLIER_ONLY/);
    await expect(
      withTenant(app, s.tenantId, (tx) => end(tx, s, 'boarding_allotments', id, null)),
    ).rejects.toThrow(/BOARDING_END_EARLIER_ONLY/);
    // Before the day before the start: refused by the CHECK.
    await expect(
      withTenant(app, s.tenantId, (tx) => end(tx, s, 'boarding_allotments', id, d('06-08'))),
    ).rejects.toThrow(/boarding_allotments_range/);
    // The day before the start: removed (never held), so the student may get that very day again.
    await withTenant(app, s.tenantId, (tx) => end(tx, s, 'boarding_allotments', id, d('06-09')));
    await withTenant(app, s.tenantId, (tx) => allot(tx, s, st!, r, d('06-10')));
    // As the owner role too: the end never reopens.
    await expect(
      withTenant(
        owner,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE boarding_allotments SET to_date = NULL, end_reason = NULL,
                       ended_by_id = NULL, ended_at = NULL WHERE id = ${id}::uuid`,
      ),
    ).rejects.toThrow(/BOARDING_END_EARLIER_ONLY/);
  });

  it('a room: capacity never below the seats held today or later; deactivated only when empty', async () => {
    const s = await institute(app);
    const r = await withTenant(app, s.tenantId, async (tx) => {
      const r = await room(tx, s, 3);
      await allot(tx, s, s.students[0]!, r, today());
      await allot(tx, s, s.students[1]!, r, addDays(today(), 30));
      return r;
    });
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) => tx.$executeRaw`UPDATE boarding_rooms SET capacity = 1 WHERE id = ${r}::uuid`,
      ),
    ).rejects.toThrow(/BOARDING_ROOM_FULL/);
    await withTenant(
      app,
      s.tenantId,
      (tx) => tx.$executeRaw`UPDATE boarding_rooms SET capacity = 2 WHERE id = ${r}::uuid`,
    );
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) => tx.$executeRaw`UPDATE boarding_rooms SET is_active = false WHERE id = ${r}::uuid`,
      ),
    ).rejects.toThrow(/BOARDING_ROOM_IN_USE/);
    // A deactivated room takes no allotment.
    const empty = await withTenant(app, s.tenantId, async (tx) => {
      const e = await room(tx, s, 2);
      await tx.$executeRaw`UPDATE boarding_rooms SET is_active = false WHERE id = ${e}::uuid`;
      return e;
    });
    await expect(
      withTenant(app, s.tenantId, (tx) => allot(tx, s, s.students[2]!, empty, today())),
    ).rejects.toThrow(/BOARDING_ROOM_INACTIVE/);
    // CHECKs: capacity 1–100, a seat label is an ASCII identifier.
    await expect(withTenant(app, s.tenantId, (tx) => room(tx, s, 0))).rejects.toThrow(
      /boarding_rooms_capacity/,
    );
    await expect(
      withTenant(app, s.tenantId, async (tx) =>
        allot(tx, s, s.students[3]!, await room(tx, s, 2), today(), 'ক-১'),
      ),
    ).rejects.toThrow(/boarding_allotments_seat_label/);
  });

  it('meal plans: one membership per student at a time, across plans; meals never empty', async () => {
    const s = await institute(app);
    const [st] = s.students;
    const [full, lunch] = await withTenant(app, s.tenantId, async (tx) => [
      await plan(tx, s),
      await plan(tx, s, '{LUNCH}'),
    ]);
    const m = await withTenant(app, s.tenantId, (tx) => member(tx, s, st!, full!, d('03-01')));
    await expect(
      withTenant(app, s.tenantId, (tx) => member(tx, s, st!, lunch!, d('03-20'))),
    ).rejects.toThrow(/MEAL_PLAN_OVERLAP/);
    await withTenant(app, s.tenantId, (tx) => end(tx, s, 'meal_plan_members', m, d('03-14')));
    await withTenant(app, s.tenantId, (tx) => member(tx, s, st!, lunch!, d('03-15')));
    await expect(
      withTenant(app, s.tenantId, (tx) => end(tx, s, 'meal_plan_members', m, d('03-20'))),
    ).rejects.toThrow(/BOARDING_END_EARLIER_ONLY/);
    await expect(withTenant(app, s.tenantId, (tx) => plan(tx, s, '{}'))).rejects.toThrow(
      /meal_plans_meals/,
    );
  });

  it('fee heads: ALL by default; an audience is monthly only, fixed, and a meal head names its plan', async () => {
    const s = await institute(app);
    const p = await withTenant(app, s.tenantId, (tx) => plan(tx, s));
    // A head written as before 2b (no audience column given) is ALL.
    const legacy = await withTenant(app, s.tenantId, async (tx) => {
      const [row] = await tx.$queryRaw<{ id: string; audience: string }[]>`
        INSERT INTO fee_heads (id, tenant_id, name_bn, name_en, kind, frequency, due_day, updated_at)
        VALUES (gen_random_uuid(), ${s.tenantId}::uuid, 'বেতন', 'Tuition', 'TUITION', 'MONTHLY', 10, now())
        RETURNING id::text, audience::text`;
      return row!;
    });
    expect(legacy.audience).toBe('ALL');
    await expect(
      withTenant(app, s.tenantId, (tx) => head(tx, s, 'BOARDERS', { frequency: 'YEARLY' })),
    ).rejects.toThrow(/fee_heads_audience_monthly/);
    await expect(withTenant(app, s.tenantId, (tx) => head(tx, s, 'MEAL_PLAN'))).rejects.toThrow(
      /fee_heads_audience_meal_plan/,
    );
    await expect(
      withTenant(app, s.tenantId, (tx) => head(tx, s, 'BOARDERS', { mealPlanId: p })),
    ).rejects.toThrow(/fee_heads_audience_meal_plan/);
    const meals = await withTenant(app, s.tenantId, (tx) =>
      head(tx, s, 'MEAL_PLAN', { mealPlanId: p }),
    );
    // Fixed once created (MB-12), for the owner role too; the rest of a head still changes.
    for (const client of [app, owner]) {
      await expect(
        withTenant(
          client,
          s.tenantId,
          (tx) =>
            tx.$executeRaw`UPDATE fee_heads SET audience = 'ALL', meal_plan_id = NULL WHERE id = ${meals}::uuid`,
        ),
      ).rejects.toThrow(/FEE_HEAD_AUDIENCE_FIXED/);
      await expect(
        withTenant(
          client,
          s.tenantId,
          (tx) =>
            tx.$executeRaw`UPDATE fee_heads SET audience = 'BOARDERS' WHERE id = ${legacy.id}::uuid`,
        ),
      ).rejects.toThrow(/FEE_HEAD_AUDIENCE_FIXED/);
    }
    await withTenant(
      app,
      s.tenantId,
      (tx) =>
        tx.$executeRaw`UPDATE fee_heads SET name_en = 'Meals', due_day = 12 WHERE id = ${meals}::uuid`,
    );
    // Still monthly: a meal head cannot become yearly.
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE fee_heads SET frequency = 'YEARLY', due_day = NULL WHERE id = ${meals}::uuid`,
      ),
    ).rejects.toThrow(/fee_heads_audience_monthly/);
  });

  it('a seat whose later boarding due has money on it cannot end before that due date (MB-7)', async () => {
    const s = await institute(app);
    const [st] = s.students;
    const x = await withTenant(app, s.tenantId, async (tx) => {
      const r = await room(tx, s, 4);
      const h = await head(tx, s, 'BOARDERS');
      const id = await allot(tx, s, st!, r, d('01-01'));
      await due(tx, s, st!, h, '03'); // nothing paid
      await due(tx, s, st!, h, '04', 5_000); // something paid
      return { r, h, id };
    });
    // Ending on 10 April leaves April's paid due (15 April) without a seat: refused.
    await expect(
      withTenant(app, s.tenantId, (tx) => end(tx, s, 'boarding_allotments', x.id, d('04-10'))),
    ).rejects.toThrow(/BOARDING_PAID_DUE/);
    // Ending on 20 April keeps it held: fine. (The unpaid March due is the service's to cancel.)
    await withTenant(app, s.tenantId, (tx) => end(tx, s, 'boarding_allotments', x.id, d('04-20')));
    // A room change on 15 April (the seat ends on the 14th, the next starts on the 15th, in one
    // transaction) keeps the paid due held: the check runs at commit, so the move commits.
    const t = await institute(app);
    const y = await withTenant(app, t.tenantId, async (tx) => {
      const r = await room(tx, t, 4);
      const h = await head(tx, t, 'BOARDERS');
      const id = await allot(tx, t, t.students[0]!, r, d('01-01'));
      await due(tx, t, t.students[0]!, h, '04', 5_000);
      return { id, r2: await room(tx, t, 4) };
    });
    await withTenant(app, t.tenantId, async (tx) => {
      await end(tx, t, 'boarding_allotments', y.id, d('04-14'));
      await allot(tx, t, t.students[0]!, y.r2, d('04-15'));
    });
  });

  it('a membership whose later meal due has money on it cannot end before that due date', async () => {
    const s = await institute(app);
    const [st] = s.students;
    const x = await withTenant(app, s.tenantId, async (tx) => {
      const p = await plan(tx, s);
      const other = await plan(tx, s);
      const h = await head(tx, s, 'MEAL_PLAN', { mealPlanId: p });
      const h2 = await head(tx, s, 'MEAL_PLAN', { mealPlanId: other });
      const m = await member(tx, s, st!, p, d('01-01'));
      const m2 = await member(tx, s, s.students[1]!, other, d('01-01'));
      await due(tx, s, st!, h, '05', 5_000);
      await due(tx, s, s.students[1]!, h2, '06', 5_000);
      return { m, m2 };
    });
    await expect(
      withTenant(app, s.tenantId, (tx) => end(tx, s, 'meal_plan_members', x.m, d('05-10'))),
    ).rejects.toThrow(/MEAL_PLAN_PAID_DUE/);
    await withTenant(app, s.tenantId, (tx) => end(tx, s, 'meal_plan_members', x.m, d('05-20')));
    // The other student's June due is theirs alone: ending in May is refused for them only.
    await expect(
      withTenant(app, s.tenantId, (tx) => end(tx, s, 'meal_plan_members', x.m2, d('05-31'))),
    ).rejects.toThrow(/MEAL_PLAN_PAID_DUE/);
  });
});
