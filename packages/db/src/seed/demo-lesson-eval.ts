import { randomUUID } from 'node:crypto';
import { addDays, dateToDb, isoWeekday, todayIn, type IsoDate } from '@jantrik/shared';
import type { LessonMark, Prisma } from '../generated/prisma/client.js';
import type { TenantTx } from '../tenancy/context.js';
import { staffUser, type DemoContext } from './demo-common.js';
import { unit } from './past-attendance.js';

/** Calendar days of lesson marks before the seed date (today is left for the teachers to mark). */
export const LESSON_EVAL_DEMO_DAYS = 28;

/** The Urdu kitab's two books (verify the titles with a Qawmi madrasa). */
const URDU_BOOKS = [
  { nameBn: 'উর্দু কী পহেলী', nameEn: 'Urdu ki Paheli', nameAr: 'اردو کی پہلی' },
  { nameBn: 'উর্দু কী দোসরী', nameEn: 'Urdu ki Dusri', nameAr: 'اردو کی دوسری' },
];

/** Mostly good, some average, a few weak, an absence now and then; the same on every seed. */
const markOf = (key: string): LessonMark => {
  const r = unit(key);
  return r < 0.08 ? 'ABSENT' : r < 0.2 ? 'WEAK' : r < 0.45 ? 'AVERAGE' : 'GOOD';
};

/**
 * The demo madrasa's daily lesson evaluation (build program item 2, docs/lesson-evaluation.md):
 * two books under the Urdu kitab of মীযান, its teacher (`01331000004`, a subject teacher of মীযান
 * ক), and four weeks of marks for মীযান ক: মীযানুস সরফ (no books) by the class teacher and the
 * first Urdu book by the Urdu teacher, working days only (off days and holidays skipped),
 * deterministic so every seed is the same. Today is left empty.
 */
export async function seedMadrasaLessonEval(
  tx: TenantTx,
  ctx: DemoContext,
): Promise<{ books: number; marks: number }> {
  const ustad = staffUser(ctx, '01331000002');
  const urduTeacher = staffUser(ctx, '01331000004');
  const tenant = await tx.tenant.findFirstOrThrow({
    select: { timezone: true, attendanceSettings: { select: { weeklyOffDays: true } } },
  });
  const offDays = tenant.attendanceSettings?.weeklyOffDays ?? [5];
  const holidays = await tx.holiday.findMany({ select: { startDate: true, endDate: true } });
  const isHoliday = (d: IsoDate) =>
    holidays.some((h) => dateToDb(d) >= h.startDate && dateToDb(d) <= h.endDate);
  const today = todayIn(tenant.timezone);

  const section = await tx.section.findFirstOrThrow({
    where: { classLevel: { code: 'MIZAN' }, academicYear: { isCurrent: true }, name: 'ক' },
    select: {
      id: true,
      classLevelId: true,
      academicYear: { select: { startDate: true } },
      enrolments: { orderBy: { roll: 'asc' }, select: { student: { select: { id: true } } } },
    },
  });
  const subject = (code: string) =>
    tx.subject.findFirstOrThrow({
      where: { classLevelId: section.classLevelId, code },
      select: { id: true },
    });
  const sarf = await subject('MIZANUS_SARF');
  const urdu = await subject('URDU');

  const books = [];
  for (const [i, b] of URDU_BOOKS.entries()) {
    books.push(
      await tx.subjectBook.create({
        data: { tenantId: ctx.tenantId, subjectId: urdu.id, ...b, sortOrder: i + 1 },
      }),
    );
  }
  // The Urdu teacher teaches the Urdu kitab in মীযান ক (a subject teacher, not a section teacher).
  await tx.sectionSubjectTeacher.create({
    data: {
      tenantId: ctx.tenantId,
      sectionId: section.id,
      subjectId: urdu.id,
      classLevelId: section.classLevelId,
      userId: urduTeacher,
    },
  });

  const yearStart = section.academicYear.startDate.toISOString().slice(0, 10);
  const dates: IsoDate[] = [];
  for (let d = addDays(today, -LESSON_EVAL_DEMO_DAYS); d < today; d = addDays(d, 1)) {
    if (d < yearStart) continue; // stay inside this academic year
    if (!offDays.includes(isoWeekday(d)) && !isHoliday(d)) dates.push(d);
  }

  const rows: Prisma.LessonEvaluationCreateManyInput[] = [];
  const sheets = [
    { subjectId: sarf.id, bookId: null, by: ustad, key: 'sarf' },
    { subjectId: urdu.id, bookId: books[0]!.id, by: urduTeacher, key: 'urdu-1' },
  ];
  for (const sheet of sheets) {
    for (const [i, e] of section.enrolments.entries()) {
      for (const date of dates) {
        // A day now and then the teacher did not take this kitab with a student.
        const key = `lesson-eval:${sheet.key}:${i}:${date}`;
        if (unit(`${key}:skip`) < 0.05) continue;
        rows.push({
          tenantId: ctx.tenantId,
          studentId: e.student.id,
          sectionId: section.id,
          classLevelId: section.classLevelId,
          subjectId: sheet.subjectId,
          bookId: sheet.bookId,
          evalDate: dateToDb(date),
          mark: markOf(key),
          lastSubmissionId: randomUUID(),
          updatedById: sheet.by,
        });
      }
    }
  }
  await tx.lessonEvaluation.createMany({ data: rows });
  return { books: books.length, marks: rows.length };
}
