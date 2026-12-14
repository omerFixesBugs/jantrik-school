import { randomUUID } from 'node:crypto';
import { addDays, dateToDb, todayIn } from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient } from '../src/index.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { appClient, createTenant, randomPhone } from './helpers.js';

// Substitute teachers (workload item 8, docs/routine.md → Substitutes): forced RLS on
// routine_substitutions in two institutes, the grants (DELETE allowed; UPDATE of the substitute
// and the note only), one substitute per cell and date, a substitute in one place per period, the
// composite section key and the CHECKs. Runs as jantrik_app.

const DENIED = /permission denied/i;
const CHECK = /check constraint/i;
const UNIQUE = /Unique constraint/i;

interface School {
  tenantId: string;
  sectionId: string;
  absentId: string;
  subId: string;
  otherSubId: string;
}

describe('routine substitutions RLS', () => {
  let app: PrismaClient;
  let a: School;
  let b: School;

  const school = async (): Promise<School> => {
    const t = await createTenant(app);
    return withTenant(app, t.id, async (tx) => {
      const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const level = await tx.classLevel.findFirstOrThrow({ orderBy: { sortOrder: 'asc' } });
      const section = await tx.section.create({
        data: { tenantId: t.id, academicYearId: year.id, classLevelId: level.id, name: 'ক' },
      });
      const teacher = async () => {
        const [u] = await tx.$queryRaw<{ id: string }[]>`
          SELECT app_find_or_create_user(${randomPhone()}, 'Teacher', NULL)::text AS id`;
        await tx.membership.create({ data: { tenantId: t.id, userId: u!.id, role: 'TEACHER' } });
        return u!.id;
      };
      return {
        tenantId: t.id,
        sectionId: section.id,
        absentId: await teacher(),
        subId: await teacher(),
        otherSubId: await teacher(),
      };
    });
  };

  const today = todayIn('Asia/Dhaka');
  let day = 0;
  const nextDate = () => dateToDb(addDays(today, day++));
  const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);

  const data = (
    s: School,
    over: Partial<Prisma.RoutineSubstitutionUncheckedCreateInput> = {},
  ): Prisma.RoutineSubstitutionUncheckedCreateInput => ({
    tenantId: s.tenantId,
    date: nextDate(),
    entryId: randomUUID(),
    sectionId: s.sectionId,
    startTime: time('10:00'),
    endTime: time('10:45'),
    absentTeacherId: s.absentId,
    substituteId: s.subId,
    ...over,
  });
  const add = (s: School, over: Partial<Prisma.RoutineSubstitutionUncheckedCreateInput> = {}) =>
    withTenant(app, s.tenantId, (tx) => tx.routineSubstitution.create({ data: data(s, over) }));

  beforeAll(async () => {
    app = appClient();
    a = await school();
    b = await school();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it("no context sees nothing; another institute sees, changes and writes none of A's", async () => {
    const r = await add(a);
    expect(await app.routineSubstitution.findMany()).toEqual([]);
    await withTenant(app, b.tenantId, async (tx) => {
      expect(await tx.routineSubstitution.findMany()).toEqual([]);
      expect((await tx.routineSubstitution.updateMany({ data: { note: 'x' } })).count).toBe(0);
      expect((await tx.routineSubstitution.deleteMany({})).count).toBe(0);
    });
    await expect(
      withTenant(app, b.tenantId, (tx) => tx.routineSubstitution.create({ data: data(a) })),
    ).rejects.toThrow(/row-level security/i);
    // B's own row naming A's section: the composite key finds nothing.
    await expect(add(b, { sectionId: a.sectionId })).rejects.toThrow(/Foreign key constraint/i);
    expect(
      await withTenant(app, a.tenantId, (tx) =>
        tx.routineSubstitution.count({ where: { id: r.id } }),
      ),
    ).toBe(1);
  });

  it('only the substitute and the note change; the office may remove a row', async () => {
    const r = await add(a);
    await withTenant(app, a.tenantId, (tx) =>
      tx.routineSubstitution.update({
        where: { id: r.id },
        data: { substituteId: a.otherSubId, note: 'প্রথম ঘণ্টা' },
      }),
    );
    for (const change of [
      { date: nextDate() },
      { entryId: randomUUID() },
      { absentTeacherId: a.otherSubId },
      { startTime: time('11:00') },
    ] satisfies Prisma.RoutineSubstitutionUncheckedUpdateInput[]) {
      await expect(
        withTenant(app, a.tenantId, (tx) =>
          tx.routineSubstitution.update({ where: { id: r.id }, data: change }),
        ),
      ).rejects.toThrow(DENIED);
    }
    await withTenant(app, a.tenantId, (tx) =>
      tx.routineSubstitution.delete({ where: { id: r.id } }),
    );
  });

  it('one substitute per cell and date, and a substitute in one place per period', async () => {
    const date = nextDate();
    const entryId = randomUUID();
    await add(a, { date, entryId });
    await expect(add(a, { date, entryId, substituteId: a.otherSubId })).rejects.toThrow(UNIQUE);
    // The same substitute, same date and start, another cell: refused.
    await expect(add(a, { date })).rejects.toThrow(UNIQUE);
    // Another period that day: fine.
    await add(a, { date, startTime: time('11:00'), endTime: time('11:45') });
  });

  it('the CHECKs: not the absent teacher, a real span, a short note', async () => {
    for (const bad of [
      { substituteId: a.absentId },
      { startTime: time('10:45'), endTime: time('10:00') },
      { note: '   ' },
      { note: 'x'.repeat(201) },
    ]) {
      await expect(add(a, bad)).rejects.toThrow(CHECK);
    }
  });
});
