import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient } from '../src/index.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { appClient, createTenant, randomPhone, testYear } from './helpers.js';

// The invigilation roster (workload item 9, docs/exams.md → Invigilation): forced RLS on
// exam_invigilations in two institutes, the grants (DELETE allowed; UPDATE of the teacher, the
// role and the hand flag only), a teacher in one room per sitting, one chief per room and
// sitting, the composite exam and room keys and the start time's CHECK. Runs as jantrik_app.

const DENIED = /permission denied/i;
const UNIQUE = /Unique constraint/i;

interface School {
  tenantId: string;
  examId: string;
  roomId: string;
  otherRoomId: string;
  t1: string;
  t2: string;
}

describe('exam invigilations RLS', () => {
  let app: PrismaClient;
  let a: School;
  let b: School;

  const school = async (): Promise<School> => {
    const t = await createTenant(app);
    return withTenant(app, t.id, async (tx) => {
      const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const exam = await tx.exam.create({
        data: {
          tenantId: t.id,
          academicYearId: year.id,
          kind: 'ANNUAL',
          nameBn: 'বার্ষিক',
          nameEn: 'Annual',
          startsOn: new Date(`${testYear()}-11-01`),
          endsOn: new Date(`${testYear()}-11-20`),
          resultMode: 'GPA',
          meritOrder: ['GPA', 'ROLL'],
          failedRanking: 'AFTER_PASSED',
        },
      });
      const room = (name: string) =>
        tx.examRoom.create({ data: { tenantId: t.id, name, rows: 6, cols: 5 } });
      const teacher = async () => {
        const [u] = await tx.$queryRaw<{ id: string }[]>`
          SELECT app_find_or_create_user(${randomPhone()}, 'Teacher', NULL)::text AS id`;
        await tx.membership.create({ data: { tenantId: t.id, userId: u!.id, role: 'TEACHER' } });
        return u!.id;
      };
      return {
        tenantId: t.id,
        examId: exam.id,
        roomId: (await room('Room 101')).id,
        otherRoomId: (await room('Room 102')).id,
        t1: await teacher(),
        t2: await teacher(),
      };
    });
  };

  let minute = 0;
  /** A fresh sitting each call, so rows never meet the uniques by accident. */
  const nextTime = () => {
    const m = minute++;
    return `${String(8 + Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  };
  const date = new Date(`${testYear()}-11-02`);

  const data = (
    s: School,
    over: Partial<Prisma.ExamInvigilationUncheckedCreateInput> = {},
  ): Prisma.ExamInvigilationUncheckedCreateInput => ({
    tenantId: s.tenantId,
    examId: s.examId,
    date,
    startTime: nextTime(),
    roomId: s.roomId,
    teacherId: s.t1,
    role: 'CHIEF',
    ...over,
  });
  const add = (s: School, over: Partial<Prisma.ExamInvigilationUncheckedCreateInput> = {}) =>
    withTenant(app, s.tenantId, (tx) => tx.examInvigilation.create({ data: data(s, over) }));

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
    expect(await app.examInvigilation.findMany()).toEqual([]);
    await withTenant(app, b.tenantId, async (tx) => {
      expect(await tx.examInvigilation.findMany()).toEqual([]);
      expect((await tx.examInvigilation.updateMany({ data: { byHand: true } })).count).toBe(0);
      expect((await tx.examInvigilation.deleteMany({})).count).toBe(0);
    });
    await expect(
      withTenant(app, b.tenantId, (tx) => tx.examInvigilation.create({ data: data(a) })),
    ).rejects.toThrow(/row-level security/i);
    // B's own row naming A's exam or room: the composite keys find nothing.
    await expect(add(b, { examId: a.examId })).rejects.toThrow(/Foreign key constraint/i);
    await expect(add(b, { roomId: a.roomId })).rejects.toThrow(/Foreign key constraint/i);
    expect(
      await withTenant(app, a.tenantId, (tx) => tx.examInvigilation.count({ where: { id: r.id } })),
    ).toBe(1);
  });

  it('only the teacher, the role and the hand flag change; a duty may be removed', async () => {
    const r = await add(a);
    await withTenant(app, a.tenantId, (tx) =>
      tx.examInvigilation.update({
        where: { id: r.id },
        data: { teacherId: a.t2, role: 'ASSISTANT', byHand: true },
      }),
    );
    for (const change of [
      { roomId: a.otherRoomId },
      { startTime: nextTime() },
      { date: new Date(`${testYear()}-11-03`) },
    ] satisfies Prisma.ExamInvigilationUncheckedUpdateInput[]) {
      await expect(
        withTenant(app, a.tenantId, (tx) =>
          tx.examInvigilation.update({ where: { id: r.id }, data: change }),
        ),
      ).rejects.toThrow(DENIED);
    }
    await withTenant(app, a.tenantId, (tx) => tx.examInvigilation.delete({ where: { id: r.id } }));
  });

  it('a teacher in one room per sitting; one chief per room and sitting', async () => {
    const startTime = nextTime();
    await add(a, { startTime });
    await expect(add(a, { startTime, roomId: a.otherRoomId })).rejects.toThrow(UNIQUE);
    await expect(add(a, { startTime, teacherId: a.t2 })).rejects.toThrow(UNIQUE);
    await add(a, { startTime, teacherId: a.t2, role: 'ASSISTANT' });
  });

  it('the start time is "HH:MM"', async () => {
    for (const startTime of ['9:00', '24:00', '10:60', '10:00:00']) {
      await expect(add(a, { startTime })).rejects.toThrow(/check constraint/i);
    }
  });
});
