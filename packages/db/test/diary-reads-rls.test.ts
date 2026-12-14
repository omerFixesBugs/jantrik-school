import { randomUUID } from 'node:crypto';
import { addDays, dateToDb, todayIn } from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext, withTenant, type PrismaClient } from '../src/index.js';
import { appClient, createTenant, randomPhone } from './helpers.js';

// The diary's read rows (diary item 11, DI-3c, docs/plans/diary-item-11.md): forced RLS on
// diary_reads in two institutes; a read only for oneself (the restrictive policy), kept once,
// never changed or deleted; the entry must be the institute's own (composite key). Runs as
// jantrik_app.

const DENIED = /permission denied/i;
const FK = /Foreign key constraint/i;
const RLS = /row-level security/i;

interface School {
  tenantId: string;
  userId: string;
  entryId: string;
}

describe('diary reads RLS', () => {
  let app: PrismaClient;
  let a: School;
  let b: School;

  const school = async (): Promise<School> => {
    const t = await createTenant(app, { modules: ['DIARY'] });
    return withTenant(app, t.id, async (tx) => {
      const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const level = await tx.classLevel.findFirstOrThrow({ orderBy: { sortOrder: 'asc' } });
      const section = await tx.section.create({
        data: { tenantId: t.id, academicYearId: year.id, classLevelId: level.id, name: 'ক' },
      });
      const [user] = await tx.$queryRaw<{ id: string }[]>`
        SELECT app_find_or_create_user(${randomPhone()}, 'Guardian', NULL)::text AS id`;
      await tx.membership.create({ data: { tenantId: t.id, userId: user!.id, role: 'ADMIN' } });
      const entry = await tx.diaryEntry.create({
        data: {
          tenantId: t.id,
          sectionId: section.id,
          classLevelId: level.id,
          subjectId: null,
          entryDate: dateToDb(addDays(todayIn('Asia/Dhaka'), -1)),
          kind: 'HOMEWORK',
          body: 'অনুশীলনী ৩.১',
          createdById: user!.id,
          updatedById: user!.id,
          lastSubmissionId: randomUUID(),
        },
        select: { id: true },
      });
      return { tenantId: t.id, userId: user!.id, entryId: entry.id };
    });
  };
  const read = (as: School, data: { tenantId: string; entryId: string; userId: string }) =>
    withContext(app, { tenantId: as.tenantId, userId: as.userId }, (tx) =>
      tx.diaryRead.createMany({ data: [data], skipDuplicates: true }),
    );

  beforeAll(async () => {
    app = appClient();
    a = await school();
    b = await school();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it('a read only for oneself, kept once; another institute sees none and points at none', async () => {
    const other = await withTenant(app, a.tenantId, async (tx) => {
      const [user] = await tx.$queryRaw<{ id: string }[]>`
        SELECT app_find_or_create_user(${randomPhone()}, 'Other', NULL)::text AS id`;
      await tx.membership.create({
        data: { tenantId: a.tenantId, userId: user!.id, role: 'ADMIN' },
      });
      return user!.id;
    });
    await expect(
      read(a, { tenantId: a.tenantId, entryId: a.entryId, userId: other }),
    ).rejects.toThrow(RLS);
    for (let i = 0; i < 2; i++) {
      await read(a, { tenantId: a.tenantId, entryId: a.entryId, userId: a.userId });
    }
    expect(await withTenant(app, a.tenantId, (tx) => tx.diaryRead.count())).toBe(1);
    expect(await app.diaryRead.findMany()).toEqual([]);
    expect(await withTenant(app, b.tenantId, (tx) => tx.diaryRead.findMany())).toEqual([]);
    // B's person cannot write into A, nor point B's read at A's entry.
    await expect(
      read(b, { tenantId: a.tenantId, entryId: a.entryId, userId: b.userId }),
    ).rejects.toThrow(RLS);
    await expect(
      read(b, { tenantId: b.tenantId, entryId: a.entryId, userId: b.userId }),
    ).rejects.toThrow(FK);
  });

  it('never changed or deleted', async () => {
    for (const sql of ['UPDATE diary_reads SET read_at = now()', 'DELETE FROM diary_reads']) {
      await expect(
        withContext(app, { tenantId: a.tenantId, userId: a.userId }, (tx) =>
          tx.$executeRawUnsafe(sql),
        ),
      ).rejects.toThrow(DENIED);
    }
  });
});
