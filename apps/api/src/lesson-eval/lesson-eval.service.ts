import { Injectable, NotFoundException } from '@nestjs/common';
import type { LessonEvaluation, SubjectBook } from '@jantrik/db';
import {
  LESSON_MARKS,
  dateFromDb,
  dateToDb,
  emptyLessonTotals,
  lessonEvalDateAccess,
  lessonEvalWritableRange,
  lessonMarkTotals,
  monthDates,
  todayAt,
  type ChildLessonEval,
  type IsoDate,
  type LessonEvalBook,
  type LessonEvalEntryResponse,
  type LessonEvalEntryView,
  type LessonEvalPickerSubject,
  type LessonEvalReadOnly,
  type LessonEvalSectionsResponse,
  type LessonEvalSheet,
  type LessonEvalStudent,
  type LessonMark,
  type LessonMarkTotals,
  type SectionRef,
} from '@jantrik/shared';
import { onRegisterOn } from '../attendance/on-register.js';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';

export interface EntryInput {
  sectionId: string;
  subjectId: string;
  bookId: string | null;
  studentId: string;
  date: IsoDate;
  mark: LessonMark | null;
  submissionId: string;
  baseVersion: number | null;
}

export interface SheetQuery {
  sectionId: string;
  subjectId: string;
  bookId: string | null;
  month: string;
}

interface Caller {
  userId: string;
  isAdmin: boolean;
}

/** A section, subject and book checked for one person: what a sheet and a save work on. */
interface Sheet {
  section: SectionRef & { academicYearId: string; classLevelId: string; isActive: boolean };
  year: { start: IsoDate; end: IsoDate };
  subject: {
    id: string;
    nameBn: string;
    nameEn: string;
    nameAr: string | null;
    isActive: boolean;
    studyGroupId: string | null;
    isOptional: boolean;
  };
  book: SubjectBook | null;
  /**
   * Why nothing may be saved on it (null: it is open): the section, subject or book is
   * deactivated, or no book was named while the subject has active books (BOOK_REQUIRED: the
   * marks given before it had books stay readable).
   */
  readOnly: LessonEvalReadOnly | null;
}

const sectionSelect = {
  id: true,
  name: true,
  isActive: true,
  academicYearId: true,
  classLevelId: true,
  classLevel: { select: { id: true, nameBn: true, nameEn: true } },
  academicYear: { select: { isCurrent: true, startDate: true, endDate: true } },
} as const;

const sectionOrder = [
  { classLevel: { sortOrder: 'asc' } },
  { sortOrder: 'asc' },
  { name: 'asc' },
] as const;

const bookOrder = [{ sortOrder: 'asc' }, { nameBn: 'asc' }] as const;

/**
 * Daily lesson evaluation (docs/lesson-evaluation.md): one mark per student, subject, book (or
 * none) and day. A section's teachers (section_teachers) and its subjects' teachers
 * (section_subject_teachers, their subject only) mark it; OWNER/ADMIN any. Saves are idempotent
 * per submissionId and refuse a stale baseVersion (409 VERSION_CONFLICT with the saved mark), as
 * the Hifz tracker's; a clear keeps the row with no mark.
 */
@Injectable()
export class LessonEvalService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly access: TenantAccessService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  // ─────────────────────────── Sections and the sheet ───────────────────────────

  async sections(): Promise<LessonEvalSectionsResponse> {
    const tx = this.db.tx;
    const today = await this.today();
    const caller = await this.caller();
    const mine = { userId: caller.userId };
    const sections = await tx.section.findMany({
      where: {
        academicYear: { isCurrent: true },
        isActive: true,
        ...(caller.isAdmin
          ? {}
          : { OR: [{ teachers: { some: mine } }, { subjectTeachers: { some: mine } }] }),
      },
      orderBy: [...sectionOrder],
      select: {
        ...sectionSelect,
        teachers: { where: mine, select: { id: true } },
        subjectTeachers: { where: mine, select: { subjectId: true } },
      },
    });
    const subjects = await tx.subject.findMany({
      where: { classLevelId: { in: [...new Set(sections.map((x) => x.classLevelId))] } },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
      select: {
        id: true,
        classLevelId: true,
        nameBn: true,
        nameEn: true,
        nameAr: true,
        isActive: true,
        books: { orderBy: [...bookOrder] },
      },
    });
    const visible = sections.map((x) => {
      const all = caller.isAdmin || x.teachers.length > 0;
      const assigned = new Set(x.subjectTeachers.map((t) => t.subjectId));
      return {
        section: x,
        subjects: subjects.filter(
          (sub) => sub.classLevelId === x.classLevelId && (all || assigned.has(sub.id)),
        ),
      };
    });
    // Marks given before a subject had books, per section (only subjects with active books ask).
    const pairs = visible.flatMap((v) =>
      v.subjects
        .filter((sub) => sub.books.some((b) => b.isActive))
        .map((sub) => [v.section.id, sub.id] as const),
    );
    const unbooked = new Set(
      pairs.length === 0
        ? []
        : (
            await tx.$queryRaw<{ sectionId: string; subjectId: string }[]>`
              SELECT p.section_id::text AS "sectionId", p.subject_id::text AS "subjectId"
                FROM unnest(${pairs.map((p) => p[0])}::uuid[], ${pairs.map((p) => p[1])}::uuid[])
                     AS p(section_id, subject_id)
               WHERE EXISTS (
                 SELECT 1 FROM lesson_evaluations e
                  WHERE e.section_id = p.section_id AND e.subject_id = p.subject_id
                    AND e.book_id IS NULL)`
          ).map((r) => `${r.sectionId}:${r.subjectId}`),
    );
    return {
      today,
      sections: visible.map((v) => ({
        section: refOf(v.section),
        subjects: v.subjects.map((sub): LessonEvalPickerSubject => ({
          id: sub.id,
          nameBn: sub.nameBn,
          nameEn: sub.nameEn,
          nameAr: sub.nameAr,
          isActive: sub.isActive,
          books: sub.books.map(bookView),
          unbookedMarks: unbooked.has(`${v.section.id}:${sub.id}`),
        })),
      })),
    };
  }

  async sheet(q: SheetQuery): Promise<LessonEvalSheet> {
    const tx = this.db.tx;
    const today = await this.today();
    const caller = await this.caller();
    const sheet = await this.load(q.sectionId, q.subjectId, q.bookId, caller);
    const dates = monthDates(q.month);
    const from = dates[0]!;
    const to = dates.at(-1)!;
    if (to < sheet.year.start || from > sheet.year.end) {
      throw apiError(422, 'OUTSIDE_YEAR', 'This month is outside the academic year');
    }
    const students = await this.roster(sheet, from);
    const ids = students.map((x) => x.id);
    const entries = await tx.lessonEvaluation.findMany({
      where: {
        studentId: { in: ids },
        subjectId: sheet.subject.id,
        bookId: sheet.book?.id ?? null,
        evalDate: { gte: dateToDb(from), lte: dateToDb(to) },
      },
      orderBy: [{ evalDate: 'asc' }],
    });
    const year = await tx.lessonEvaluation.groupBy({
      by: ['studentId', 'mark'],
      where: {
        studentId: { in: ids },
        subjectId: sheet.subject.id,
        bookId: sheet.book?.id ?? null,
        evalDate: { gte: dateToDb(sheet.year.start), lte: dateToDb(sheet.year.end) },
        mark: { not: null },
      },
      _count: { _all: true },
    });
    const classTeacher = await tx.sectionTeacher.findFirst({
      where: { sectionId: sheet.section.id, isClassTeacher: true },
      select: { userId: true },
    });
    const names = await staffNames(tx, classTeacher ? [classTeacher.userId] : []);
    const teacher = classTeacher ? names.get(classTeacher.userId) : undefined;
    const tenant = await tx.tenant.findFirstOrThrow({ select: { name: true } });
    const profile = await tx.instituteProfile.findFirst({
      select: { nameBn: true, nameEn: true, headTitleBn: true, headTitleEn: true },
    });
    return {
      today,
      month: q.month,
      dates,
      section: refOf(sheet.section),
      subject: {
        id: sheet.subject.id,
        nameBn: sheet.subject.nameBn,
        nameEn: sheet.subject.nameEn,
        nameAr: sheet.subject.nameAr,
        isActive: sheet.subject.isActive,
      },
      book: sheet.book ? bookView(sheet.book) : null,
      year: sheet.year,
      writable: sheet.readOnly
        ? null
        : lessonEvalWritableRange({ today, year: sheet.year, isAdmin: caller.isAdmin }),
      readOnly: sheet.readOnly,
      students,
      entries: await this.views(entries),
      yearTotals: Object.fromEntries(
        ids.map((id) => {
          const t = emptyLessonTotals();
          for (const g of year.filter((x) => x.studentId === id && x.mark)) {
            t[g.mark!] = g._count._all;
            t.marked += g._count._all;
          }
          return [id, t];
        }),
      ),
      classTeacher: teacher ? { name: teacher.name, nameBn: teacher.nameBn } : null,
      institute: {
        name: tenant.name,
        nameBn: profile?.nameBn ?? null,
        nameEn: profile?.nameEn ?? null,
        headTitleBn: profile?.headTitleBn ?? null,
        headTitleEn: profile?.headTitleEn ?? null,
      },
    };
  }

  // ─────────────────────────── Saving ───────────────────────────

  async save(input: EntryInput): Promise<LessonEvalEntryResponse> {
    const tx = this.db.tx;
    const today = await this.today();
    const caller = await this.caller();
    const sheet = await this.load(input.sectionId, input.subjectId, input.bookId, caller);
    if (sheet.readOnly) throw apiError(422, sheet.readOnly, READ_ONLY_MESSAGES[sheet.readOnly]);
    const access = lessonEvalDateAccess(input.date, {
      today,
      year: sheet.year,
      isAdmin: caller.isAdmin,
    });
    if (!access.allowed) {
      throw access.reason === 'EDIT_WINDOW_CLOSED'
        ? apiError(403, 'EDIT_WINDOW_CLOSED', 'Only an admin can change marks of this date', {
            today,
          })
        : access.reason === 'FUTURE_DATE'
          ? apiError(422, 'FUTURE_DATE', 'A lesson cannot be marked on a future date', { today })
          : apiError(422, 'OUTSIDE_YEAR', 'This date is outside the academic year', { today });
    }
    // The student is in this section that day, in its year, and takes the subject.
    const enrolled = await tx.enrolment.findFirst({
      where: {
        ...this.takes(sheet),
        studentId: input.studentId,
        student: onRegisterOn(input.date),
      },
      select: { id: true },
    });
    if (!enrolled) {
      throw apiError(422, 'NOT_IN_SECTION', 'This student is not in this section on that day');
    }

    const date = dateToDb(input.date);
    const bookId = sheet.book?.id ?? null;
    // The day's row (if any), locked: two saves of it are applied one after the other.
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM lesson_evaluations
      WHERE student_id = ${input.studentId}::uuid AND subject_id = ${sheet.subject.id}::uuid
        AND book_id IS NOT DISTINCT FROM ${bookId}::uuid AND eval_date = ${date}::date
      FOR NO KEY UPDATE`;

    if (locked) {
      const current = await tx.lessonEvaluation.findUniqueOrThrow({ where: { id: locked.id } });
      if (current.lastSubmissionId === input.submissionId) {
        return this.answer(current, today, true);
      }
      if (input.baseVersion !== current.version) {
        throw apiError(409, 'VERSION_CONFLICT', 'Someone else changed this mark', {
          entry: (await this.views([current]))[0],
        });
      }
      if (current.mark === input.mark) {
        const same = await tx.lessonEvaluation.update({
          where: { id: current.id },
          data: { lastSubmissionId: input.submissionId },
        });
        return this.answer(same, today, false);
      }
      const updated = await tx.lessonEvaluation.update({
        where: { id: current.id },
        data: {
          mark: input.mark,
          version: { increment: 1 },
          lastSubmissionId: input.submissionId,
          updatedById: caller.userId,
        },
      });
      await this.audit.record({
        entity: 'lesson_evaluation',
        entityId: current.id,
        action: 'UPDATE',
        oldValues: { mark: current.mark },
        newValues: { mark: updated.mark, lateEdit: access.lateEdit },
      });
      return this.answer(updated, today, false);
    }

    if (input.baseVersion !== null) {
      // The client names a version of a row that does not exist: nothing to change.
      throw apiError(409, 'VERSION_CONFLICT', 'This mark is not there any more', { entry: null });
    }
    // Clearing a day never marked: nothing to save.
    if (input.mark === null) return { today, entry: null, replayed: false };
    // ON CONFLICT DO NOTHING: when another save created it a moment ago, this transaction stays
    // usable and the conflict carries what they saved.
    const [created] = await tx.lessonEvaluation.createManyAndReturn({
      data: [
        {
          tenantId: this.context.requireTenantId(),
          studentId: input.studentId,
          sectionId: sheet.section.id,
          classLevelId: sheet.section.classLevelId,
          subjectId: sheet.subject.id,
          bookId,
          evalDate: date,
          mark: input.mark,
          lastSubmissionId: input.submissionId,
          updatedById: caller.userId,
        },
      ],
      skipDuplicates: true,
    });
    if (!created) {
      const theirs = await tx.lessonEvaluation.findFirst({
        where: { studentId: input.studentId, subjectId: sheet.subject.id, bookId, evalDate: date },
      });
      // A copy of this very request (a retry racing the first): answered from the row.
      if (theirs?.lastSubmissionId === input.submissionId) return this.answer(theirs, today, true);
      throw apiError(409, 'VERSION_CONFLICT', 'Someone else just marked this day', {
        entry: theirs ? (await this.views([theirs]))[0] : null,
      });
    }
    await this.audit.record({
      entity: 'lesson_evaluation',
      entityId: created.id,
      action: 'CREATE',
      newValues: {
        studentId: input.studentId,
        sectionId: sheet.section.id,
        subjectId: sheet.subject.id,
        bookId,
        date: input.date,
        mark: input.mark,
        lateEdit: access.lateEdit,
      },
    });
    return this.answer(created, today, false);
  }

  // ─────────────────────────── The guardian ───────────────────────────

  /** A guardian's own child only (404 otherwise, so an id reveals nothing). Read only. */
  async childReport(studentId: string, month?: string): Promise<ChildLessonEval> {
    const tx = this.db.tx;
    const today = await this.today();
    const userId = this.context.requirePrincipal().userId;
    const link = await tx.studentGuardian.findFirst({
      where: { studentId, guardian: { userId }, student: { deletedAt: null } },
      select: { id: true },
    });
    if (!link) throw new NotFoundException('Child not found');
    const m = month ?? today.slice(0, 7);
    const dates = monthDates(m);
    const enrolment = await tx.enrolment.findFirst({
      where: { studentId, academicYear: { isCurrent: true } },
      select: {
        section: { select: sectionSelect },
        academicYear: { select: { startDate: true, endDate: true } },
      },
    });
    const empty: ChildLessonEval = {
      today,
      month: m,
      dates,
      section: enrolment?.section ? refOf(enrolment.section) : null,
      year: null,
      subjects: [],
      monthTotals: emptyLessonTotals(),
      yearTotals: emptyLessonTotals(),
    };
    if (!enrolment) return empty;
    const year = {
      start: dateFromDb(enrolment.academicYear.startDate),
      end: dateFromDb(enrolment.academicYear.endDate),
    };
    const rows = await tx.lessonEvaluation.findMany({
      where: {
        studentId,
        evalDate: { gte: dateToDb(year.start), lte: dateToDb(year.end) },
        mark: { not: null },
      },
      select: {
        subjectId: true,
        bookId: true,
        evalDate: true,
        mark: true,
        subject: {
          select: { id: true, nameBn: true, nameEn: true, nameAr: true, sortOrder: true },
        },
        book: { select: { id: true, nameBn: true, nameEn: true, nameAr: true, sortOrder: true } },
      },
      orderBy: [{ evalDate: 'asc' }],
    });
    const groups = new Map<string, typeof rows>();
    for (const r of rows) {
      const key = `${r.subjectId}:${r.bookId ?? ''}`;
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    const inMonth = (d: Date) => dateFromDb(d).startsWith(m);
    const subjects = [...groups.values()]
      .sort((a, b) => {
        const x = a[0]!;
        const y = b[0]!;
        return (
          x.subject.sortOrder - y.subject.sortOrder ||
          x.subject.nameEn.localeCompare(y.subject.nameEn) ||
          (x.book?.sortOrder ?? -1) - (y.book?.sortOrder ?? -1) ||
          (x.book?.nameBn ?? '').localeCompare(y.book?.nameBn ?? '')
        );
      })
      .map((g) => {
        const first = g[0]!;
        const month = g.filter((r) => inMonth(r.evalDate));
        return {
          subject: {
            id: first.subject.id,
            nameBn: first.subject.nameBn,
            nameEn: first.subject.nameEn,
            nameAr: first.subject.nameAr,
          },
          book: first.book
            ? {
                id: first.book.id,
                nameBn: first.book.nameBn,
                nameEn: first.book.nameEn,
                nameAr: first.book.nameAr,
              }
            : null,
          marks: month.map((r) => ({ date: dateFromDb(r.evalDate), mark: r.mark! })),
          month: lessonMarkTotals(month.map((r) => r.mark)),
          year: lessonMarkTotals(g.map((r) => r.mark)),
        };
      });
    return {
      ...empty,
      year,
      subjects,
      monthTotals: sumTotals(subjects.map((x) => x.month)),
      yearTotals: sumTotals(subjects.map((x) => x.year)),
    };
  }

  /**
   * FA4 (docs/plans/fa4-feeds.md): these students' lesson marks in these subjects, every kitab,
   * from `from` to `to` (cleared rows left out), for an assessment scheme's feed. Read only: the
   * assessment module never reads lesson tables itself (architecture rule 4).
   */
  async marksFor(q: {
    studentIds: readonly string[];
    subjectIds: readonly string[];
    from: IsoDate;
    to: IsoDate;
  }): Promise<{ studentId: string; subjectId: string; date: IsoDate; mark: LessonMark }[]> {
    if (q.studentIds.length === 0 || q.subjectIds.length === 0 || q.from > q.to) return [];
    const rows = await this.db.tx.lessonEvaluation.findMany({
      where: {
        studentId: { in: [...q.studentIds] },
        subjectId: { in: [...q.subjectIds] },
        evalDate: { gte: dateToDb(q.from), lte: dateToDb(q.to) },
        mark: { not: null },
      },
      select: { studentId: true, subjectId: true, evalDate: true, mark: true },
    });
    return rows.map((r) => ({
      studentId: r.studentId,
      subjectId: r.subjectId,
      date: dateFromDb(r.evalDate),
      mark: r.mark!,
    }));
  }

  // ─────────────────────────── Rules ───────────────────────────

  private async today(): Promise<IsoDate> {
    const t = await this.db.tx.tenant.findFirstOrThrow({ select: { timezone: true } });
    return todayAt(t.timezone, this.clock.now());
  }

  private async caller(): Promise<Caller> {
    const p = this.context.requirePrincipal();
    const roles = await this.access.getRoles(p.tenantId!, p.userId);
    return { userId: p.userId, isAdmin: roles.includes('OWNER') || roles.includes('ADMIN') };
  }

  /**
   * A current-year section, a subject of its class, a book of that subject (or none), and the
   * person's assignment; whether it is open for saving (`readOnly`): a deactivated section,
   * subject or book is not, nor "no book" while the subject has active books (BOOK_REQUIRED, on
   * saves only: the marks given before it had books are still read and printed).
   */
  private async load(
    sectionId: string,
    subjectId: string,
    bookId: string | null,
    caller: Caller,
  ): Promise<Sheet> {
    const tx = this.db.tx;
    const section = await tx.section.findUnique({
      where: { id: sectionId },
      select: sectionSelect,
    });
    if (!section) throw new NotFoundException('Section not found');
    if (!section.academicYear.isCurrent) {
      throw apiError(422, 'SECTION_NOT_CURRENT', 'This section is not in the current year');
    }
    const subject = await tx.subject.findFirst({
      where: { id: subjectId, classLevelId: section.classLevelId },
      select: {
        id: true,
        nameBn: true,
        nameEn: true,
        nameAr: true,
        isActive: true,
        studyGroupId: true,
        isOptional: true,
      },
    });
    if (!subject) throw new NotFoundException('Subject not found');
    await this.assertAssigned(section.id, subject.id, caller);
    let book: SubjectBook | null = null;
    let bookRequired = false;
    if (bookId) {
      book = await tx.subjectBook.findFirst({ where: { id: bookId, subjectId: subject.id } });
      if (!book) throw new NotFoundException('Book not found');
    } else {
      bookRequired = !!(await tx.subjectBook.findFirst({
        where: { subjectId: subject.id, isActive: true },
        select: { id: true },
      }));
    }
    const readOnly: LessonEvalReadOnly | null = !section.isActive
      ? 'SECTION_INACTIVE'
      : !subject.isActive
        ? 'SUBJECT_INACTIVE'
        : book && !book.isActive
          ? 'BOOK_INACTIVE'
          : bookRequired
            ? 'BOOK_REQUIRED'
            : null;
    return {
      section: {
        ...refOf(section),
        academicYearId: section.academicYearId,
        classLevelId: section.classLevelId,
        isActive: section.isActive,
      },
      year: {
        start: dateFromDb(section.academicYear.startDate),
        end: dateFromDb(section.academicYear.endDate),
      },
      subject,
      book,
      readOnly,
    };
  }

  /** The section's teachers, the subject's teachers of that section; OWNER/ADMIN any. */
  private async assertAssigned(sectionId: string, subjectId: string, caller: Caller) {
    if (caller.isAdmin) return;
    const tx = this.db.tx;
    const where = { sectionId, userId: caller.userId };
    if (await tx.sectionTeacher.findFirst({ where, select: { id: true } })) return;
    if (await tx.sectionSubjectTeacher.findFirst({ where: { ...where, subjectId } })) return;
    throw apiError(403, 'NOT_ASSIGNED', 'You do not teach this subject in this section');
  }

  /** Enrolments that take the sheet's subject: its section and year, its group, its choosers. */
  private takes(sheet: Sheet) {
    return {
      sectionId: sheet.section.id,
      academicYearId: sheet.section.academicYearId,
      ...(sheet.subject.studyGroupId ? { studyGroupId: sheet.subject.studyGroupId } : {}),
      ...(sheet.subject.isOptional
        ? { subjectChoices: { some: { subjectId: sheet.subject.id } } }
        : {}),
    };
  }

  /** The sheet's students by roll: on the register on some day of the month. */
  private async roster(sheet: Sheet, from: IsoDate): Promise<LessonEvalStudent[]> {
    const rows = await this.db.tx.enrolment.findMany({
      where: { ...this.takes(sheet), student: onRegisterOn(from) },
      orderBy: [{ roll: { sort: 'asc', nulls: 'last' } }, { student: { studentCode: 'asc' } }],
      select: {
        roll: true,
        student: { select: { id: true, studentCode: true, nameBn: true, nameEn: true } },
      },
    });
    return rows.map((e) => ({ ...e.student, roll: e.roll }));
  }

  // ─────────────────────────── Views ───────────────────────────

  private async answer(
    row: LessonEvaluation,
    today: IsoDate,
    replayed: boolean,
  ): Promise<LessonEvalEntryResponse> {
    return { today, entry: (await this.views([row]))[0]!, replayed };
  }

  private async views(rows: LessonEvaluation[]): Promise<LessonEvalEntryView[]> {
    const names = await staffNames(this.db.tx, [...new Set(rows.map((r) => r.updatedById))]);
    return rows.map((r) => ({
      id: r.id,
      studentId: r.studentId,
      date: dateFromDb(r.evalDate),
      mark: r.mark,
      version: r.version,
      submissionId: r.lastSubmissionId,
      savedBy: staffRef(names, r.updatedById),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }
}

const READ_ONLY_MESSAGES: Record<LessonEvalReadOnly, string> = {
  SECTION_INACTIVE: 'This section is deactivated',
  SUBJECT_INACTIVE: 'This subject is deactivated',
  BOOK_INACTIVE: 'This book is deactivated',
  BOOK_REQUIRED: 'This subject is marked per book',
};

const sumTotals = (all: LessonMarkTotals[]): LessonMarkTotals => {
  const t = emptyLessonTotals();
  for (const x of all) {
    for (const m of LESSON_MARKS) t[m] += x[m];
    t.marked += x.marked;
  }
  return t;
};

export const bookView = (b: SubjectBook): LessonEvalBook => ({
  id: b.id,
  subjectId: b.subjectId,
  nameBn: b.nameBn,
  nameEn: b.nameEn,
  nameAr: b.nameAr,
  sortOrder: b.sortOrder,
  isActive: b.isActive,
});

const refOf = (s: {
  id: string;
  name: string;
  classLevel: { id: string; nameBn: string; nameEn: string };
}): SectionRef => ({
  id: s.id,
  name: s.name,
  classLevel: { id: s.classLevel.id, nameBn: s.classLevel.nameBn, nameEn: s.classLevel.nameEn },
});
