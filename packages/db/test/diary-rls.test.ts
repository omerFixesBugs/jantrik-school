import { randomUUID } from 'node:crypto';
import { addDays, dateToDb, todayIn } from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient } from '../src/index.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { appClient, createTenant, ownerClient, randomPhone } from './helpers.js';

// The class diary (build program item 10b, docs/diary.md): forced RLS on diary_entries in two
// institutes, the grants (no DELETE, UPDATE by column), one live entry per section, subject (or a
// general note), day and kind, the composite keys (a subject of the section's class, nothing of
// another institute), the CHECKs and the two guards (created live, never dated ahead; withdrawn is
// final, the fixed columns never change, for the owner role too). Runs as jantrik_app.

const DENIED = /permission denied/i;

interface School {
  tenantId: string;
  sectionId: string;
  classLevelId: string;
  /** Two subjects of the section's class, and one of another class. */
  subjectId: string;
  otherSubjectId: string;
  foreignClassSubjectId: string;
  userId: string;
}

describe('class diary RLS', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let a: School;
  let b: School;

  /** A school with a section of its first class and a teacher. */
  const school = async (): Promise<School> => {
    const t = await createTenant(app, { modules: ['DIARY'] });
    return withTenant(app, t.id, async (tx) => {
      const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const [first, second] = await tx.classLevel.findMany({
        orderBy: { sortOrder: 'asc' },
        take: 2,
      });
      const [s1, s2] = await tx.subject.findMany({
        where: { classLevelId: first!.id },
        orderBy: { sortOrder: 'asc' },
        take: 2,
      });
      const foreign = await tx.subject.findFirstOrThrow({ where: { classLevelId: second!.id } });
      const section = await tx.section.create({
        data: { tenantId: t.id, academicYearId: year.id, classLevelId: first!.id, name: 'ক' },
      });
      const [user] = await tx.$queryRaw<{ id: string }[]>`
        SELECT app_find_or_create_user(${randomPhone()}, 'Teacher', NULL)::text AS id`;
      await tx.membership.create({ data: { tenantId: t.id, userId: user!.id, role: 'TEACHER' } });
      return {
        tenantId: t.id,
        sectionId: section.id,
        classLevelId: first!.id,
        subjectId: s1!.id,
        otherSubjectId: s2!.id,
        foreignClassSubjectId: foreign.id,
        userId: user!.id,
      };
    });
  };

  const today = todayIn('Asia/Dhaka');
  let day = 0;
  /** A fresh past day each call, so entries never meet the one-live-entry indexes by accident. */
  const nextDate = () => dateToDb(addDays(today, -300 + day++));

  const entryData = (
    s: School,
    over: Partial<Prisma.DiaryEntryUncheckedCreateInput> = {},
  ): Prisma.DiaryEntryUncheckedCreateInput => ({
    tenantId: s.tenantId,
    sectionId: s.sectionId,
    classLevelId: s.classLevelId,
    subjectId: s.subjectId,
    entryDate: nextDate(),
    kind: 'HOMEWORK',
    body: 'অনুশীলনী ৩.২, প্রশ্ন ১–৫',
    createdById: s.userId,
    updatedById: s.userId,
    lastSubmissionId: randomUUID(),
    ...over,
  });
  const addEntry = (s: School, over: Partial<Prisma.DiaryEntryUncheckedCreateInput> = {}) =>
    withTenant(app, s.tenantId, (tx) => tx.diaryEntry.create({ data: entryData(s, over) }));
  const withdraw = (s: School, id: string, client = app) =>
    withTenant(client, s.tenantId, (tx) =>
      tx.diaryEntry.update({
        where: { id },
        data: {
          status: 'WITHDRAWN',
          withdrawnAt: new Date(),
          withdrawnById: s.userId,
          withdrawnReason: 'ভুল শাখায়',
          version: { increment: 1 },
        },
      }),
    );

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    a = await school();
    b = await school();
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect()]);
  });

  it('no context sees nothing', async () => {
    await addEntry(a);
    expect(await app.diaryEntry.findMany()).toEqual([]);
  });

  it("another institute sees, changes and writes none of A's entries", async () => {
    await addEntry(a);
    await withTenant(app, b.tenantId, async (tx) => {
      expect(await tx.diaryEntry.findMany()).toEqual([]);
      expect((await tx.diaryEntry.updateMany({ data: { body: 'x' } })).count).toBe(0);
    });
    await expect(
      withTenant(app, b.tenantId, (tx) => tx.diaryEntry.create({ data: entryData(a) })),
    ).rejects.toThrow(/row-level security/i);
    // B's own entries naming A's section or subject: the composite keys find nothing.
    const FK = /Foreign key constraint/i;
    await expect(
      addEntry(b, { sectionId: a.sectionId, classLevelId: a.classLevelId, subjectId: null }),
    ).rejects.toThrow(FK);
    await expect(addEntry(b, { subjectId: a.subjectId })).rejects.toThrow(FK);
  });

  it("a subject of the section's class only; a general note has none", async () => {
    await expect(addEntry(a, { subjectId: a.foreignClassSubjectId })).rejects.toThrow(
      /Foreign key constraint/i,
    );
    await addEntry(a, { subjectId: null });
  });

  it('one live entry per section, subject (or general note), day and kind; a withdrawn one frees it', async () => {
    const date = nextDate();
    const first = await addEntry(a, { entryDate: date });
    await expect(addEntry(a, { entryDate: date, body: 'আবার' })).rejects.toThrow(
      /Unique constraint/i,
    );
    // The other kind, another subject and a general note that day are entries of their own.
    await addEntry(a, { entryDate: date, kind: 'CLASSWORK' });
    await addEntry(a, { entryDate: date, subjectId: a.otherSubjectId });
    await addEntry(a, { entryDate: date, subjectId: null });
    await expect(addEntry(a, { entryDate: date, subjectId: null })).rejects.toThrow(
      /Unique constraint/i,
    );
    await addEntry(a, { entryDate: date, subjectId: null, kind: 'CLASSWORK' });
    // Withdrawn, the key is free for a new entry; the withdrawn one stays.
    await withdraw(a, first.id);
    await addEntry(a, { entryDate: date, body: 'নতুন করে' });
    const rows = await withTenant(app, a.tenantId, (tx) =>
      tx.diaryEntry.findMany({
        where: { entryDate: date, subjectId: a.subjectId, kind: 'HOMEWORK' },
      }),
    );
    expect(rows.map((r) => r.status).sort()).toEqual(['LIVE', 'WITHDRAWN']);
  });

  it('no DELETE; the fixed columns are not granted; what a save or a withdrawal changes is', async () => {
    await addEntry(a);
    for (const sql of [
      'DELETE FROM diary_entries',
      'UPDATE diary_entries SET tenant_id = tenant_id',
      'UPDATE diary_entries SET section_id = section_id',
      'UPDATE diary_entries SET class_level_id = class_level_id',
      'UPDATE diary_entries SET subject_id = subject_id',
      'UPDATE diary_entries SET entry_date = entry_date',
      'UPDATE diary_entries SET kind = kind',
      'UPDATE diary_entries SET created_by_id = created_by_id',
      'UPDATE diary_entries SET created_at = created_at',
    ]) {
      await expect(withTenant(app, a.tenantId, (tx) => tx.$executeRawUnsafe(sql))).rejects.toThrow(
        DENIED,
      );
    }
    await withTenant(app, a.tenantId, async (tx) => {
      await tx.$executeRaw`UPDATE diary_entries SET body = body || ' ', due_on = NULL,
        updated_by_id = updated_by_id, edited_at = now(), version = version + 1,
        last_submission_id = gen_random_uuid(), updated_at = now() WHERE status = 'LIVE'`;
    });
  });

  it('the CHECKs', async () => {
    const date = nextDate();
    const bad: [string, RegExp, Partial<Prisma.DiaryEntryUncheckedCreateInput>][] = [
      ['empty body', /diary_entries_body/, { body: '' }],
      ['only spaces', /diary_entries_body/, { body: '  \n\t ' }],
      ['too long', /diary_entries_body/, { body: 'ক'.repeat(2001) }],
      ['due on class notes', /diary_entries_due/, { kind: 'CLASSWORK', dueOn: nextDate() }],
      ['due the same day', /diary_entries_due/, { entryDate: date, dueOn: date }],
      [
        'due 31 days later',
        /diary_entries_due/,
        { entryDate: date, dueOn: dateToDb(addDays(date.toISOString().slice(0, 10), 31)) },
      ],
    ];
    for (const [why, error, over] of bad) {
      await expect(addEntry(a, over), why).rejects.toThrow(error);
    }
    await addEntry(a, { body: 'ক'.repeat(2000) });
    const due = nextDate();
    await addEntry(a, {
      entryDate: due,
      dueOn: dateToDb(addDays(due.toISOString().slice(0, 10), 30)),
    });
    // A withdrawal names when, who and why (3–300 characters).
    const e = await addEntry(a);
    for (const data of [
      { status: 'WITHDRAWN' as const },
      { status: 'WITHDRAWN' as const, withdrawnAt: new Date(), withdrawnById: a.userId },
      {
        status: 'WITHDRAWN' as const,
        withdrawnAt: new Date(),
        withdrawnById: a.userId,
        withdrawnReason: ' ক ',
      },
      { withdrawnReason: 'a reason while live' },
    ]) {
      await expect(
        withTenant(app, a.tenantId, (tx) => tx.diaryEntry.update({ where: { id: e.id }, data })),
      ).rejects.toThrow(/diary_entries_withdrawn/);
    }
    await expect(
      withTenant(app, a.tenantId, (tx) =>
        tx.diaryEntry.update({ where: { id: e.id }, data: { version: 0 } }),
      ),
    ).rejects.toThrow(/diary_entries_version/);
  });

  it('created live at version 1, never dated after the institute’s today', async () => {
    for (const over of [
      { status: 'WITHDRAWN' as const },
      { version: 2 },
      { editedAt: new Date() },
      { withdrawnReason: 'x' },
    ]) {
      await expect(addEntry(a, over), JSON.stringify(over)).rejects.toThrow(
        /DIARY_ENTRY_CREATED_LIVE/,
      );
    }
    await expect(addEntry(a, { entryDate: dateToDb(addDays(today, 2)) })).rejects.toThrow(
      /DIARY_ENTRY_FUTURE_DATE/,
    );
    await addEntry(a, { entryDate: dateToDb(addDays(today, -1)) });
  });

  it('a withdrawn entry never changes, and the fixed columns never change (the owner role too)', async () => {
    const e = await addEntry(a);
    await withdraw(a, e.id);
    await expect(
      withTenant(app, a.tenantId, (tx) =>
        tx.diaryEntry.update({ where: { id: e.id }, data: { body: 'again' } }),
      ),
    ).rejects.toThrow(/DIARY_ENTRY_WITHDRAWN/);
    await expect(
      withTenant(owner, a.tenantId, (tx) =>
        tx.diaryEntry.update({
          where: { id: e.id },
          data: { status: 'LIVE', withdrawnAt: null, withdrawnById: null, withdrawnReason: null },
        }),
      ),
    ).rejects.toThrow(/DIARY_ENTRY_WITHDRAWN/);
    const live = await addEntry(a);
    for (const data of [
      { entryDate: nextDate() },
      { kind: 'CLASSWORK' as const },
      { subjectId: a.otherSubjectId },
      { createdById: randomUUID() },
    ]) {
      await expect(
        withTenant(owner, a.tenantId, (tx) =>
          tx.diaryEntry.update({ where: { id: live.id }, data }),
        ),
        JSON.stringify(data),
      ).rejects.toThrow(/DIARY_ENTRY_FIXED/);
    }
  });
});
