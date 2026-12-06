import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient } from '../src/index.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { appClient, createTenant, randomPhone } from './helpers.js';

// Daily lesson evaluation (build program item 2, docs/lesson-evaluation.md): forced RLS on
// subject_books and lesson_evaluations in two institutes, the grants (no DELETE, UPDATE by
// column), one row per student, subject, book (or none) and day, the composite keys (a subject of
// the section's class, a book of that subject, nothing of another institute) and the CHECKs. Runs
// as jantrik_app.

const DENIED = /permission denied/i;

interface Madrasa {
  tenantId: string;
  sectionId: string;
  classLevelId: string;
  /** Two kitabs of the section's class, and one of another class. */
  subjectId: string;
  otherSubjectId: string;
  foreignClassSubjectId: string;
  studentId: string;
  userId: string;
}

describe('lesson evaluation RLS', () => {
  let app: PrismaClient;
  let a: Madrasa;
  let b: Madrasa;

  /** A Qawmi madrasa with a Mizan section, a student and an ustad. */
  const madrasa = async (): Promise<Madrasa> => {
    const t = await createTenant(app, { instituteTypeKey: 'QAWMI', modules: ['LESSON_EVAL'] });
    return withTenant(app, t.id, async (tx) => {
      const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const mizan = await tx.classLevel.findFirstOrThrow({ where: { code: 'MIZAN' } });
      const other = await tx.classLevel.findFirstOrThrow({ where: { code: 'CLASS_1' } });
      const [s1, s2] = await tx.subject.findMany({
        where: { classLevelId: mizan.id },
        orderBy: { sortOrder: 'asc' },
        take: 2,
      });
      const foreign = await tx.subject.findFirstOrThrow({ where: { classLevelId: other.id } });
      const section = await tx.section.create({
        data: { tenantId: t.id, academicYearId: year.id, classLevelId: mizan.id, name: 'ক' },
      });
      const student = await tx.student.create({
        data: { tenantId: t.id, studentCode: `L-${randomUUID().slice(0, 6)}`, nameEn: 'Talib' },
      });
      await tx.enrolment.create({
        data: {
          tenantId: t.id,
          studentId: student.id,
          academicYearId: year.id,
          classLevelId: mizan.id,
          sectionId: section.id,
          roll: 1,
        },
      });
      const [user] = await tx.$queryRaw<{ id: string }[]>`
        SELECT app_find_or_create_user(${randomPhone()}, 'Ustad', NULL)::text AS id`;
      await tx.membership.create({ data: { tenantId: t.id, userId: user!.id, role: 'TEACHER' } });
      return {
        tenantId: t.id,
        sectionId: section.id,
        classLevelId: mizan.id,
        subjectId: s1!.id,
        otherSubjectId: s2!.id,
        foreignClassSubjectId: foreign.id,
        studentId: student.id,
        userId: user!.id,
      };
    });
  };

  let day = 0;
  /** A fresh date each call, so rows never meet the one-row-per-day indexes by accident. */
  const nextDate = () => new Date(Date.UTC(2026, 0, 1 + day++));

  const markData = (
    m: Madrasa,
    over: Partial<Prisma.LessonEvaluationUncheckedCreateInput> = {},
  ): Prisma.LessonEvaluationUncheckedCreateInput => ({
    tenantId: m.tenantId,
    studentId: m.studentId,
    sectionId: m.sectionId,
    classLevelId: m.classLevelId,
    subjectId: m.subjectId,
    evalDate: nextDate(),
    mark: 'GOOD',
    lastSubmissionId: randomUUID(),
    updatedById: m.userId,
    ...over,
  });
  const addMark = (m: Madrasa, over: Partial<Prisma.LessonEvaluationUncheckedCreateInput> = {}) =>
    withTenant(app, m.tenantId, (tx) => tx.lessonEvaluation.create({ data: markData(m, over) }));
  const addBook = (m: Madrasa, nameBn: string, subjectId = m.subjectId) =>
    withTenant(app, m.tenantId, (tx) =>
      tx.subjectBook.create({ data: { tenantId: m.tenantId, subjectId, nameBn } }),
    );

  beforeAll(async () => {
    app = appClient();
    a = await madrasa();
    b = await madrasa();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it('no context sees nothing', async () => {
    await addMark(a);
    await addBook(a, 'নাহবেমীর');
    expect(await app.lessonEvaluation.findMany()).toEqual([]);
    expect(await app.subjectBook.findMany()).toEqual([]);
  });

  it("another institute sees, changes and writes none of A's books or marks", async () => {
    const book = await addBook(a, 'হিদায়াতুন নাহু');
    await addMark(a, { bookId: book.id });
    await withTenant(app, b.tenantId, async (tx) => {
      expect(await tx.lessonEvaluation.findMany()).toEqual([]);
      expect(await tx.subjectBook.findMany()).toEqual([]);
      expect((await tx.lessonEvaluation.updateMany({ data: { mark: 'WEAK' } })).count).toBe(0);
      expect((await tx.subjectBook.updateMany({ data: { isActive: false } })).count).toBe(0);
    });
    // Rows for institute A written while in B: refused by the policy.
    await expect(
      withTenant(app, b.tenantId, (tx) => tx.lessonEvaluation.create({ data: markData(a) })),
    ).rejects.toThrow(/row-level security/i);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.subjectBook.create({
          data: { tenantId: a.tenantId, subjectId: a.subjectId, nameBn: 'x' },
        }),
      ),
    ).rejects.toThrow(/row-level security/i);
    // B's own rows naming A's student, section, subject or book: the composite keys find nothing.
    const FK = /Foreign key constraint/i;
    await expect(addMark(b, { studentId: a.studentId })).rejects.toThrow(FK);
    await expect(addMark(b, { sectionId: a.sectionId })).rejects.toThrow(FK);
    await expect(addMark(b, { subjectId: a.subjectId })).rejects.toThrow(FK);
    await expect(addMark(b, { bookId: book.id })).rejects.toThrow(FK);
    await expect(addBook(b, 'y', a.subjectId)).rejects.toThrow(FK);
  });

  it("a subject of the section's class only; a book of that subject only", async () => {
    await expect(addMark(a, { subjectId: a.foreignClassSubjectId })).rejects.toThrow(
      /Foreign key constraint/i,
    );
    const book = await addBook(a, 'মীযানুস সরফ');
    await expect(addMark(a, { subjectId: a.otherSubjectId, bookId: book.id })).rejects.toThrow(
      /Foreign key constraint/i,
    );
    await addMark(a, { bookId: book.id });
  });

  it('one row per student, subject (or book) and day', async () => {
    const date = nextDate();
    await addMark(a, { evalDate: date });
    await expect(addMark(a, { evalDate: date, mark: 'WEAK' })).rejects.toThrow(
      /Unique constraint/i,
    );
    // Another subject the same day is a row of its own; so is each book of a subject.
    await addMark(a, { evalDate: date, subjectId: a.otherSubjectId });
    const b1 = await addBook(a, 'বই ১', a.otherSubjectId);
    const b2 = await addBook(a, 'বই ২', a.otherSubjectId);
    await addMark(a, { evalDate: date, subjectId: a.otherSubjectId, bookId: b1.id });
    await addMark(a, { evalDate: date, subjectId: a.otherSubjectId, bookId: b2.id });
    await expect(
      addMark(a, { evalDate: date, subjectId: a.otherSubjectId, bookId: b1.id }),
    ).rejects.toThrow(/Unique constraint/i);
    // A cleared mark is still the day's row.
    const cleared = nextDate();
    await addMark(a, { evalDate: cleared, mark: null });
    await expect(addMark(a, { evalDate: cleared })).rejects.toThrow(/Unique constraint/i);
  });

  it('no DELETE; a mark keeps its student, section, subject, book and day; a book its subject', async () => {
    await addMark(a);
    await addBook(a, 'আল-ফিকহ');
    for (const sql of [
      'DELETE FROM lesson_evaluations',
      'DELETE FROM subject_books',
      'UPDATE lesson_evaluations SET student_id = student_id',
      'UPDATE lesson_evaluations SET section_id = section_id',
      'UPDATE lesson_evaluations SET class_level_id = class_level_id',
      'UPDATE lesson_evaluations SET subject_id = subject_id',
      'UPDATE lesson_evaluations SET book_id = book_id',
      'UPDATE lesson_evaluations SET eval_date = eval_date',
      'UPDATE lesson_evaluations SET tenant_id = tenant_id',
      'UPDATE subject_books SET subject_id = subject_id',
      'UPDATE subject_books SET tenant_id = tenant_id',
    ]) {
      await expect(withTenant(app, a.tenantId, (tx) => tx.$executeRawUnsafe(sql))).rejects.toThrow(
        DENIED,
      );
    }
    // What a save, a clear or a book's edit changes is writable.
    await withTenant(app, a.tenantId, async (tx) => {
      await tx.$executeRaw`UPDATE lesson_evaluations SET mark = NULL, version = version + 1,
        last_submission_id = gen_random_uuid(), updated_by_id = updated_by_id, updated_at = now()`;
      await tx.$executeRaw`UPDATE subject_books SET name_bn = name_bn || ' ', name_en = 'Book',
        name_ar = 'كتاب', sort_order = 2, is_active = false, updated_at = now()`;
    });
  });

  it('the CHECKs', async () => {
    await expect(addMark(a, { version: 0 })).rejects.toThrow(/lesson_evaluations_version/);
    const bad: [string, Partial<Prisma.SubjectBookUncheckedCreateInput>][] = [
      ['empty name', { nameBn: '  ' }],
      ['long name', { nameBn: 'ক'.repeat(81) }],
      ['empty English', { nameEn: ' ' }],
      ['sort order', { sortOrder: 10000 }],
      ['Latin as Arabic', { nameAr: 'Nahw' }],
      ['a hidden mark in Arabic', { nameAr: 'نحو‏' }],
    ];
    for (const [why, over] of bad) {
      await expect(
        withTenant(app, a.tenantId, (tx) =>
          tx.subjectBook.create({
            data: { tenantId: a.tenantId, subjectId: a.subjectId, nameBn: `ok ${why}`, ...over },
          }),
        ),
        why,
      ).rejects.toThrow(/subject_books_/);
    }
    // A name is unique within its subject.
    await addBook(a, 'একই নাম');
    await expect(addBook(a, 'একই নাম')).rejects.toThrow(/Unique constraint/i);
    await addBook(a, 'একই নাম', a.otherSubjectId);
  });
});
