import { randomUUID } from 'node:crypto';
import { addDays, dateToDb, todayIn } from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import { appClient, createStudent, createTenant, randomPhone } from './helpers.js';

// Homework checks (diary item 11, DI-2, docs/plans/diary-item-11.md): forced RLS on
// diary_check_sheets and diary_checks in two institutes; the grants (a sheet is never deleted and
// changes only its version and who checked; a row changes only its status and note, and is
// deleted when its student leaves the roster); a sheet only on a homework entry, once; a student
// once per sheet; the note's CHECK. Runs as jantrik_app.

const DENIED = /permission denied/i;
const FK = /Foreign key constraint/i;
const UNIQUE = /Unique constraint/i;
const RLS = /row-level security/i;
const CHECK = (name: string) => new RegExp(name);

interface School {
  tenantId: string;
  sectionId: string;
  classLevelId: string;
  subjectId: string;
  userId: string;
  studentId: string;
}

describe('homework checks RLS', () => {
  let app: PrismaClient;
  let a: School;
  let b: School;

  const inTenant = <T>(s: School, fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(app, s.tenantId, fn);

  const school = async (): Promise<School> => {
    const t = await createTenant(app, { modules: ['DIARY'] });
    const { student } = await createStudent(app, t.id);
    return withTenant(app, t.id, async (tx) => {
      const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const level = await tx.classLevel.findFirstOrThrow({ orderBy: { sortOrder: 'asc' } });
      const subject = await tx.subject.findFirstOrThrow({ where: { classLevelId: level.id } });
      const section = await tx.section.create({
        data: { tenantId: t.id, academicYearId: year.id, classLevelId: level.id, name: 'ক' },
      });
      const [user] = await tx.$queryRaw<{ id: string }[]>`
        SELECT app_find_or_create_user(${randomPhone()}, 'Teacher', NULL)::text AS id`;
      await tx.membership.create({ data: { tenantId: t.id, userId: user!.id, role: 'TEACHER' } });
      return {
        tenantId: t.id,
        sectionId: section.id,
        classLevelId: level.id,
        subjectId: subject.id,
        userId: user!.id,
        studentId: student.id,
      };
    });
  };

  const today = todayIn('Asia/Dhaka');
  let day = 0;
  const addEntry = (s: School, kind: 'HOMEWORK' | 'CLASSWORK' = 'HOMEWORK') =>
    inTenant(s, (tx) =>
      tx.diaryEntry.create({
        data: {
          tenantId: s.tenantId,
          sectionId: s.sectionId,
          classLevelId: s.classLevelId,
          subjectId: s.subjectId,
          // A fresh past day each call: the one-live-entry indexes never meet by accident.
          entryDate: dateToDb(addDays(today, -300 + day++)),
          kind,
          body: 'অনুশীলনী ৩.১',
          createdById: s.userId,
          updatedById: s.userId,
          lastSubmissionId: randomUUID(),
        },
        select: { id: true },
      }),
    ).then((e) => e.id);

  const addSheet = (s: School, entryId: string, over: { entryKind?: 'CLASSWORK' } = {}) =>
    inTenant(s, (tx) =>
      tx.diaryCheckSheet.create({
        data: {
          tenantId: s.tenantId,
          entryId,
          lastSubmissionId: randomUUID(),
          checkedById: s.userId,
          checkedAt: new Date(),
          ...over,
        },
        select: { id: true },
      }),
    ).then((x) => x.id);

  const addCheck = (s: School, sheetId: string, note: string | null = null, studentId?: string) =>
    inTenant(s, (tx) =>
      tx.diaryCheck.create({
        data: {
          tenantId: s.tenantId,
          sheetId,
          studentId: studentId ?? s.studentId,
          status: 'DONE',
          note,
        },
        select: { id: true },
      }),
    ).then((x) => x.id);

  beforeAll(async () => {
    app = appClient();
    a = await school();
    b = await school();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it("no context sees nothing; another institute sees, changes and points at none of A's checks", async () => {
    const sheetId = await addSheet(a, await addEntry(a));
    const checkId = await addCheck(a, sheetId);
    expect(await app.diaryCheckSheet.findMany()).toEqual([]);
    expect(await app.diaryCheck.findMany()).toEqual([]);
    await inTenant(b, async (tx) => {
      expect(await tx.diaryCheckSheet.findMany({ where: { id: sheetId } })).toEqual([]);
      expect(await tx.diaryCheck.findMany({ where: { id: checkId } })).toEqual([]);
      expect(
        await tx.$executeRaw`UPDATE diary_checks SET status = 'NOT_DONE' WHERE id = ${checkId}::uuid`,
      ).toBe(0);
      expect(await tx.$executeRaw`DELETE FROM diary_checks WHERE id = ${checkId}::uuid`).toBe(0);
    });
    // A's institute written while in B: refused by the policy.
    await expect(
      inTenant(b, (tx) =>
        tx.diaryCheck.create({
          data: { tenantId: a.tenantId, sheetId, studentId: a.studentId, status: 'DONE' },
        }),
      ),
    ).rejects.toThrow(RLS);
    // B's own rows naming A's entry, A's sheet or A's student: the composite keys find nothing.
    await expect(addSheet(b, await addEntry(a))).rejects.toThrow(FK);
    await expect(addCheck(b, sheetId)).rejects.toThrow(FK);
    const sheetB = await addSheet(b, await addEntry(b));
    await expect(addCheck(b, sheetB, null, a.studentId)).rejects.toThrow(FK);
    await inTenant(a, async (tx) => {
      expect(await tx.diaryCheck.findUniqueOrThrow({ where: { id: checkId } })).toMatchObject({
        status: 'DONE',
      });
    });
  });

  it('grants: a sheet changes its version and checker only and is never deleted; a row its status and note', async () => {
    const entryId = await addEntry(a);
    const sheetId = await addSheet(a, entryId);
    const checkId = await addCheck(a, sheetId);
    await inTenant(a, async (tx) => {
      await tx.diaryCheckSheet.update({
        where: { id: sheetId },
        data: { version: 2, lastSubmissionId: randomUUID(), checkedAt: new Date() },
      });
      await tx.diaryCheck.update({
        where: { id: checkId },
        data: { status: 'PARTLY', note: 'অর্ধেক করেছে' },
      });
    });
    for (const sql of [
      (tx) =>
        tx.$executeRaw`UPDATE diary_check_sheets SET entry_id = ${entryId}::uuid WHERE id = ${sheetId}::uuid`,
      (tx) => tx.$executeRaw`DELETE FROM diary_check_sheets WHERE id = ${sheetId}::uuid`,
      (tx) =>
        tx.$executeRaw`UPDATE diary_checks SET student_id = ${a.studentId}::uuid WHERE id = ${checkId}::uuid`,
      (tx) =>
        tx.$executeRaw`UPDATE diary_checks SET sheet_id = ${sheetId}::uuid WHERE id = ${checkId}::uuid`,
    ] satisfies ((tx: TenantTx) => Promise<number>)[]) {
      await expect(inTenant(a, sql)).rejects.toThrow(DENIED);
    }
    // A student who left the roster: their row goes.
    await inTenant(a, (tx) => tx.diaryCheck.delete({ where: { id: checkId } }));
    await inTenant(a, async (tx) => {
      expect(await tx.diaryCheck.count({ where: { sheetId } })).toBe(0);
    });
  });

  it('a sheet: on a homework entry only, once; a student once per sheet; the note plain, trimmed, at most 200', async () => {
    // Classwork: the kind-bound key, and the CHECK when the kind is named.
    const classwork = await addEntry(a, 'CLASSWORK');
    await expect(addSheet(a, classwork)).rejects.toThrow(FK);
    await expect(addSheet(a, classwork, { entryKind: 'CLASSWORK' })).rejects.toThrow(
      CHECK('diary_check_sheets_entry_kind'),
    );
    const entryId = await addEntry(a);
    const sheetId = await addSheet(a, entryId);
    await expect(addSheet(a, entryId)).rejects.toThrow(UNIQUE);
    await expect(
      inTenant(a, (tx) =>
        tx.diaryCheckSheet.update({ where: { id: sheetId }, data: { version: 0 } }),
      ),
    ).rejects.toThrow(CHECK('diary_check_sheets_version'));

    await addCheck(a, sheetId, 'x'.repeat(200));
    await expect(addCheck(a, sheetId)).rejects.toThrow(UNIQUE);
    const sheet2 = await addSheet(a, await addEntry(a));
    for (const note of ['', ' padded', 'padded ', 'x'.repeat(201), 'লাইন\nভাঙা', 'বাম‮ডান']) {
      await expect(addCheck(a, sheet2, note)).rejects.toThrow(CHECK('diary_checks_note'));
    }
    // The joiners Bangla needs stay allowed.
    await addCheck(a, sheet2, 'ক্‍ষ');
  });
});
