import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@jantrik/db';
import {
  applicableSubjects,
  assessmentSource,
  dateFromDb,
  dateToDb,
  parseMarks,
  type AssessmentGridStudent,
  type AssessmentGridView,
  type AssessmentInstanceView,
  type AssessmentMarkView,
  type AssessmentMineItem,
  type AssessmentSchemeContent,
  type CreateAssessmentInput,
  type IsoDate,
  type SaveAssessmentMarksInput,
  type SaveAssessmentMarksResult,
  type UpdateAssessmentInput,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';
import { AssessmentResultsService } from './assessment-results.service.js';

const INSTANCE_SELECT = {
  id: true,
  schemeId: true,
  termKey: true,
  componentKey: true,
  title: true,
  heldOn: true,
  fullMarks: true,
  version: true,
  updatedAt: true,
  updatedById: true,
} as const;

type InstanceRow = Prisma.AssessmentGetPayload<{ select: typeof INSTANCE_SELECT }>;

/** Only the view's fields (never the last submission id of a row read for a write). */
const instanceView = (r: InstanceRow): AssessmentInstanceView => ({
  id: r.id,
  schemeId: r.schemeId,
  termKey: r.termKey,
  componentKey: r.componentKey,
  title: r.title,
  heldOn: dateFromDb(r.heldOn),
  fullMarks: r.fullMarks,
  version: r.version,
  updatedAt: r.updatedAt.toISOString(),
  updatedById: r.updatedById,
});

interface Cell {
  scoreH: number | null;
  absent: boolean;
  madeUpH: number | null;
}
const BLANK: Cell = { scoreH: null, absent: false, madeUpH: null };
const sameCell = (a: Cell, b: Cell) =>
  a.scoreH === b.scoreH && a.absent === b.absent && a.madeUpH === b.madeUpH;

interface Caller {
  userId: string;
  isAdmin: boolean;
}

/**
 * Flexible assessment FA2: the small assessments of a section's subject (class tests,
 * homework…) and their marks, entered like an exam sheet's (a column saved whole, versioned,
 * idempotent per submission id). OWNER and ADMIN anywhere; a teacher only for a subject they
 * teach in that section. No result uses them yet (FA3).
 */
@Injectable()
export class AssessmentEntryService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly access: TenantAccessService,
    private readonly audit: AuditService,
    private readonly results: AssessmentResultsService,
  ) {}

  private get tenantId(): string {
    return this.context.requireTenantId();
  }

  async grid(sectionId: string, subjectId: string): Promise<AssessmentGridView> {
    const ctx = await this.load(sectionId, subjectId, await this.caller());
    const tx = this.db.tx;
    const scheme = await this.schemeFor(ctx);
    const rows = await tx.assessment.findMany({
      where: { sectionId, subjectId },
      orderBy: [{ heldOn: 'asc' }, { title: 'asc' }, { createdAt: 'asc' }],
      select: INSTANCE_SELECT,
    });
    const students = await this.students(ctx);
    return {
      academicYearId: ctx.section.academicYearId,
      section: { id: ctx.section.id, name: ctx.section.name, classLevel: ctx.section.classLevel },
      subject: {
        id: ctx.subject.id,
        code: ctx.subject.code,
        nameBn: ctx.subject.nameBn,
        nameEn: ctx.subject.nameEn,
      },
      scheme: scheme && {
        id: scheme.id,
        nameBn: scheme.nameBn,
        nameEn: scheme.nameEn,
        version: scheme.version,
        content: scheme.spec as unknown as AssessmentSchemeContent,
      },
      assessments: rows.map(instanceView),
      students,
      marks: await this.marks(
        rows.map((r) => r.id),
        students,
      ),
      canEdit: true,
    };
  }

  /**
   * The section's subjects the caller enters small assessments for in the current year, where a
   * scheme is in use: a teacher their own, OWNER and ADMIN every active one. By class, section,
   * subject.
   */
  async mine(): Promise<AssessmentMineItem[]> {
    const caller = await this.caller();
    const tx = this.db.tx;
    const year = await tx.academicYear.findFirst({
      where: { isCurrent: true },
      select: { id: true },
    });
    if (!year) return [];
    const uses = await tx.assessmentSchemeAssignment.findMany({
      where: { academicYearId: year.id },
      select: { classLevelId: true, subjectId: true, scheme: { select: { spec: true } } },
    });
    if (uses.length === 0) return [];
    // Only a scheme with a part entered by hand has anything to enter here (review of #116).
    const enters = (spec: unknown) =>
      (spec as AssessmentSchemeContent).terms.some((t) =>
        t.components.some((c) => assessmentSource(c.kind) === 'ENTRY'),
      );
    const classDefault = new Map(
      uses.filter((u) => u.subjectId === null).map((u) => [u.classLevelId, enters(u.scheme.spec)]),
    );
    const ownScheme = new Map(
      uses.flatMap((u) => (u.subjectId ? [[u.subjectId, enters(u.scheme.spec)] as const] : [])),
    );
    const sectionSelect = {
      id: true,
      name: true,
      sortOrder: true,
      classLevel: { select: { id: true, code: true, nameBn: true, nameEn: true, sortOrder: true } },
    } as const;
    const subjectSelect = {
      id: true,
      code: true,
      nameBn: true,
      nameEn: true,
      sortOrder: true,
      classLevelId: true,
    } as const;
    type SectionRow = Prisma.SectionGetPayload<{ select: typeof sectionSelect }>;
    type SubjectRow = Prisma.SubjectGetPayload<{ select: typeof subjectSelect }>;
    let pairs: { section: SectionRow; subject: SubjectRow }[];
    if (caller.isAdmin) {
      const sections = await tx.section.findMany({
        where: { academicYearId: year.id, isActive: true },
        select: sectionSelect,
      });
      const subjects = await tx.subject.findMany({
        where: {
          classLevelId: { in: [...new Set(sections.map((s) => s.classLevel.id))] },
          isActive: true,
        },
        select: subjectSelect,
      });
      pairs = sections.flatMap((section) =>
        subjects
          .filter((subject) => subject.classLevelId === section.classLevel.id)
          .map((subject) => ({ section, subject })),
      );
    } else {
      const own = await tx.sectionSubjectTeacher.findMany({
        where: {
          userId: caller.userId,
          section: { academicYearId: year.id, isActive: true },
          subject: { isActive: true },
        },
        select: { section: { select: sectionSelect }, subject: { select: subjectSelect } },
      });
      pairs = own;
    }
    pairs = pairs.filter(
      (p) => ownScheme.get(p.subject.id) ?? classDefault.get(p.section.classLevel.id) ?? false,
    );
    if (pairs.length === 0) return [];
    const counts = await tx.assessment.groupBy({
      by: ['sectionId', 'subjectId'],
      where: { sectionId: { in: [...new Set(pairs.map((p) => p.section.id))] } },
      _count: { _all: true },
    });
    const count = new Map(counts.map((c) => [`${c.sectionId}:${c.subjectId}`, c._count._all]));
    pairs.sort(
      (a, b) =>
        a.section.classLevel.sortOrder - b.section.classLevel.sortOrder ||
        a.section.sortOrder - b.section.sortOrder ||
        a.section.name.localeCompare(b.section.name) ||
        a.subject.sortOrder - b.subject.sortOrder ||
        a.subject.code.localeCompare(b.subject.code),
    );
    return pairs.map(({ section, subject }) => ({
      section: {
        id: section.id,
        name: section.name,
        classLevel: {
          id: section.classLevel.id,
          code: section.classLevel.code,
          nameBn: section.classLevel.nameBn,
          nameEn: section.classLevel.nameEn,
        },
      },
      subject: {
        id: subject.id,
        code: subject.code,
        nameBn: subject.nameBn,
        nameEn: subject.nameEn,
      },
      columns: count.get(`${section.id}:${subject.id}`) ?? 0,
    }));
  }

  /** A new column, for a part of the scheme in use that is entered by hand. */
  async create(input: CreateAssessmentInput): Promise<AssessmentInstanceView> {
    const caller = await this.caller();
    const ctx = await this.load(input.sectionId, input.subjectId, caller);
    const tx = this.db.tx;
    // Lock order (review round 1): the class (an assignment changing waits), then the scheme (an
    // edit or delete of it waits); the part is checked in the spec read under those locks.
    await tx.$queryRaw`SELECT id FROM class_levels WHERE id = ${ctx.section.classLevel.id}::uuid
      FOR SHARE`;
    const resolved = await this.schemeFor(ctx);
    if (!resolved) {
      throw apiError(409, 'NO_SCHEME', 'This subject has no assessment scheme this year');
    }
    await tx.$queryRaw`SELECT id FROM assessment_schemes WHERE id = ${resolved.id}::uuid FOR SHARE`;
    const scheme = await tx.assessmentScheme.findFirstOrThrow({
      where: { id: resolved.id },
      select: { id: true, spec: true },
    });
    const content = scheme.spec as unknown as AssessmentSchemeContent;
    const component = content.terms
      .find((t) => t.key === input.termKey)
      ?.components.find((c) => c.key === input.componentKey);
    if (!component) {
      throw apiError(422, 'UNKNOWN_PART', 'Not a part of this scheme', {
        termKey: input.termKey,
        componentKey: input.componentKey,
      });
    }
    if (assessmentSource(component.kind) !== 'ENTRY') {
      throw apiError(422, 'NOT_ENTERED', "This part's marks come from an exam or a register");
    }
    await this.inYear(ctx.section.academicYearId, input.heldOn);
    await this.results.assertNotCounted({
      academicYearId: ctx.section.academicYearId,
      classLevelId: ctx.section.classLevel.id,
      subjectId: ctx.subject.id,
      schemeId: scheme.id,
      termKey: input.termKey,
    });
    const row = await tx.assessment.create({
      data: {
        tenantId: this.tenantId,
        academicYearId: ctx.section.academicYearId,
        classLevelId: ctx.section.classLevel.id,
        sectionId: ctx.section.id,
        subjectId: ctx.subject.id,
        schemeId: scheme.id,
        termKey: input.termKey,
        componentKey: input.componentKey,
        title: input.title,
        heldOn: dateToDb(input.heldOn),
        fullMarks: input.fullMarks,
        createdById: caller.userId,
        updatedById: caller.userId,
      },
      select: INSTANCE_SELECT,
    });
    await this.audit.record({
      entity: 'assessment',
      entityId: row.id,
      action: 'CREATE',
      newValues: {
        sectionId: ctx.section.id,
        subjectId: ctx.subject.id,
        schemeId: scheme.id,
        termKey: input.termKey,
        componentKey: input.componentKey,
        title: input.title,
        heldOn: input.heldOn,
        fullMarks: input.fullMarks,
      },
    });
    return instanceView(row);
  }

  /**
   * Title, date or full marks, at the version named; full marks never below a mark given. Only a
   * full marks change raises the version (it decides which marks are valid): a renamed column
   * does not send open phones into a conflict. So the version guards the marks and the full marks
   * only; of two renames at once the later one stands. A date never moves past the leaving day of
   * a student with a mark (422 LEFT_BEFORE).
   */
  async update(id: string, input: UpdateAssessmentInput): Promise<AssessmentInstanceView> {
    const caller = await this.caller();
    const { row, ctx } = await this.lockInstance(id, caller);
    await this.assertOpen(row, ctx);
    if (input.version !== row.version) {
      throw apiError(409, 'VERSION_CONFLICT', 'Someone changed this assessment meanwhile', {
        assessment: instanceView(row),
      });
    }
    const before = instanceView(row);
    const data: Prisma.AssessmentUncheckedUpdateInput = {};
    const oldValues: Record<string, string | number> = {};
    const newValues: Record<string, string | number> = {};
    if (input.title !== undefined && input.title !== row.title) {
      data.title = input.title;
      oldValues.title = row.title;
      newValues.title = input.title;
    }
    if (input.heldOn !== undefined && input.heldOn !== before.heldOn) {
      await this.inYear(ctx.section.academicYearId, input.heldOn);
      const leaver = await this.db.tx.assessmentMark.findFirst({
        where: {
          assessmentId: id,
          OR: [{ scoreH: { not: null } }, { absent: true }],
          student: { leftOn: { lt: dateToDb(input.heldOn) } },
        },
        select: { studentId: true },
      });
      if (leaver) {
        throw apiError(422, 'LEFT_BEFORE', 'A student with a mark had left before this date', {
          studentId: leaver.studentId,
        });
      }
      data.heldOn = dateToDb(input.heldOn);
      oldValues.heldOn = before.heldOn;
      newValues.heldOn = input.heldOn;
    }
    if (input.fullMarks !== undefined && input.fullMarks !== row.fullMarks) {
      const over = await this.db.tx.assessmentMark.findFirst({
        where: {
          assessmentId: id,
          OR: [
            { scoreH: { gt: input.fullMarks * 100 } },
            { madeUpH: { gt: input.fullMarks * 100 } },
          ],
        },
        select: { studentId: true },
      });
      if (over) {
        throw apiError(422, 'INVALID_MARKS', 'A mark given is above the new full marks', {
          studentId: over.studentId,
          reason: 'OVER_FULL',
        });
      }
      data.fullMarks = input.fullMarks;
      oldValues.fullMarks = row.fullMarks;
      newValues.fullMarks = input.fullMarks;
    }
    if (Object.keys(data).length === 0) return before;
    const after = await this.db.tx.assessment.update({
      where: { id },
      data: {
        ...data,
        // Who saved the marks last: a new full mark counts (the version rises), a rename does not.
        ...(data.fullMarks !== undefined
          ? { version: { increment: 1 }, updatedById: caller.userId }
          : {}),
      },
      select: INSTANCE_SELECT,
    });
    await this.audit.record({
      entity: 'assessment',
      entityId: id,
      action: 'UPDATE',
      oldValues: { ...oldValues, version: row.version },
      newValues: { ...newValues, version: after.version },
    });
    return instanceView(after);
  }

  /** Only a column no mark was ever saved in (marks are never deleted). */
  async remove(id: string): Promise<void> {
    const caller = await this.caller();
    const { row, ctx } = await this.lockInstance(id, caller);
    await this.assertOpen(row, ctx);
    const tx = this.db.tx;
    if (await tx.assessmentMark.findFirst({ where: { assessmentId: id }, select: { id: true } })) {
      throw apiError(409, 'HAS_MARKS', 'Marks were saved in this assessment: it stays');
    }
    await tx.assessment.delete({ where: { id } });
    const before = instanceView(row);
    await this.audit.record({
      entity: 'assessment',
      entityId: id,
      action: 'DELETE',
      oldValues: {
        sectionId: ctx.section.id,
        subjectId: ctx.subject.id,
        schemeId: before.schemeId,
        termKey: before.termKey,
        componentKey: before.componentKey,
        title: before.title,
        heldOn: before.heldOn,
        fullMarks: before.fullMarks,
        version: before.version,
      },
    });
  }

  /**
   * The whole column, as typed (every student of the grid once). A retry of the last submission
   * is answered with the saved state; a save from an older version gets 409 VERSION_CONFLICT with
   * the column as it is now, never overwriting it.
   */
  async saveMarks(id: string, input: SaveAssessmentMarksInput): Promise<SaveAssessmentMarksResult> {
    const caller = await this.caller();
    const { row, ctx } = await this.lockInstance(id, caller);
    const tx = this.db.tx;
    const students = await this.students(ctx);
    const state = async (assessment: InstanceRow, replayed: boolean) => ({
      assessment: instanceView(assessment),
      marks: await this.marks([assessment.id], students),
      replayed,
    });
    if (row.lastSubmissionId === input.submissionId) return state(row, true);
    await this.assertOpen(row, ctx);
    if (input.baseVersion !== row.version) {
      throw apiError(409, 'VERSION_CONFLICT', 'Someone changed these marks meanwhile', {
        column: await state(row, false),
      });
    }
    const rosterIds = new Set(students.map((s) => s.studentId));
    const sent = new Set(input.entries.map((e) => e.studentId));
    if (sent.size !== rosterIds.size || [...sent].some((s) => !rosterIds.has(s))) {
      throw apiError(409, 'ROSTER_CHANGED', 'The students of this section changed', { students });
    }
    const absentRule = await this.absentRule(row);
    const cells = new Map<string, Cell>();
    for (const e of input.entries) {
      cells.set(e.studentId, this.parseCell(e, row.fullMarks, absentRule));
    }

    const existing = await tx.assessmentMark.findMany({
      where: { assessmentId: id },
      select: { id: true, studentId: true, scoreH: true, absent: true, madeUpH: true },
    });
    const current = new Map(existing.map((m) => [m.studentId, m]));
    // A student who left before the column's day sat no such test: no new mark for them (one
    // kept from before the leaving was recorded stays, and can be cleared).
    const heldOn = dateFromDb(row.heldOn);
    const leftBefore = new Set(
      students.filter((st) => st.leftOn !== null && st.leftOn < heldOn).map((st) => st.studentId),
    );
    const changes: { studentId: string; from: Cell; to: Cell }[] = [];
    for (const [studentId, to] of cells) {
      const was = current.get(studentId);
      const from: Cell = was
        ? { scoreH: was.scoreH, absent: was.absent, madeUpH: was.madeUpH }
        : BLANK;
      if (sameCell(from, to)) continue;
      if (leftBefore.has(studentId) && !sameCell(to, BLANK)) {
        throw apiError(422, 'LEFT_BEFORE', 'This student had left before this assessment', {
          studentId,
        });
      }
      changes.push({ studentId, from, to });
    }
    const create: Prisma.AssessmentMarkCreateManyInput[] = [];
    for (const ch of changes) {
      const was = current.get(ch.studentId);
      if (was) {
        await tx.assessmentMark.update({
          where: { id: was.id },
          data: { ...ch.to, updatedById: caller.userId },
        });
      } else {
        create.push({
          tenantId: this.tenantId,
          assessmentId: id,
          studentId: ch.studentId,
          ...ch.to,
          updatedById: caller.userId,
        });
      }
    }
    if (create.length > 0) await tx.assessmentMark.createMany({ data: create });
    const after = await tx.assessment.update({
      where: { id },
      data: {
        lastSubmissionId: input.submissionId,
        ...(changes.length > 0 ? { version: { increment: 1 }, updatedById: caller.userId } : {}),
      },
      select: INSTANCE_SELECT,
    });
    if (changes.length > 0) {
      await this.audit.record({
        entity: 'assessment',
        entityId: id,
        action: 'UPDATE',
        oldValues: { version: row.version },
        newValues: {
          version: after.version,
          marks: changes.map((c) => ({
            studentId: c.studentId,
            from: { ...c.from },
            to: { ...c.to },
          })),
        },
      });
    }
    return state(after, false);
  }

  // ─────────────────────────── Helpers ───────────────────────────

  private async caller(): Promise<Caller> {
    const p = this.context.requirePrincipal();
    const roles = await this.access.getRoles(p.tenantId!, p.userId);
    return { userId: p.userId, isAdmin: roles.includes('OWNER') || roles.includes('ADMIN') };
  }

  /** The section and the subject (the class's own); a teacher must teach it there. */
  private async load(sectionId: string, subjectId: string, caller: Caller) {
    const tx = this.db.tx;
    const section = await tx.section.findFirst({
      where: { id: sectionId },
      select: {
        id: true,
        name: true,
        academicYearId: true,
        classLevel: { select: { id: true, code: true, nameBn: true, nameEn: true } },
      },
    });
    const subject =
      section &&
      (await tx.subject.findFirst({
        where: { id: subjectId, classLevelId: section.classLevel.id },
        select: {
          id: true,
          code: true,
          nameBn: true,
          nameEn: true,
          isOptional: true,
          studyGroupId: true,
        },
      }));
    if (!section || !subject) throw new NotFoundException('No such section or subject');
    if (
      !caller.isAdmin &&
      !(await tx.sectionSubjectTeacher.findFirst({
        where: { sectionId, subjectId, userId: caller.userId },
        select: { id: true },
      }))
    ) {
      throw apiError(403, 'NOT_ASSIGNED', 'This subject in this section is not yours');
    }
    return { section, subject };
  }

  /** An assessment locked for this request (saves of one column run one at a time). */
  private async lockInstance(id: string, caller: Caller) {
    const tx = this.db.tx;
    const found = await tx.assessment.findFirst({
      where: { id },
      select: { sectionId: true, subjectId: true },
    });
    if (!found) throw new NotFoundException('No such assessment');
    const ctx = await this.load(found.sectionId, found.subjectId, caller);
    await tx.$queryRaw`SELECT id FROM assessments WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.assessment.findFirst({
      where: { id },
      select: { ...INSTANCE_SELECT, lastSubmissionId: true },
    });
    if (!row) throw new NotFoundException('No such assessment');
    return { row, ctx };
  }

  /** A column a published result counts is closed (409 PUBLISHED) until it is unpublished. */
  private assertOpen(row: InstanceRow, ctx: Awaited<ReturnType<AssessmentEntryService['load']>>) {
    return this.results.assertNotCounted({
      academicYearId: ctx.section.academicYearId,
      classLevelId: ctx.section.classLevel.id,
      subjectId: ctx.subject.id,
      schemeId: row.schemeId,
      termKey: row.termKey,
    });
  }

  /** The scheme in use this year: the subject's own, else the class's default. */
  private async schemeFor(ctx: Awaited<ReturnType<AssessmentEntryService['load']>>) {
    const rows = await this.db.tx.assessmentSchemeAssignment.findMany({
      where: {
        academicYearId: ctx.section.academicYearId,
        classLevelId: ctx.section.classLevel.id,
        OR: [{ subjectId: ctx.subject.id }, { subjectId: null }],
      },
      select: {
        subjectId: true,
        scheme: { select: { id: true, nameBn: true, nameEn: true, version: true, spec: true } },
      },
    });
    return (rows.find((r) => r.subjectId !== null) ?? rows[0])?.scheme ?? null;
  }

  /** The absent rule of the column's part, in the scheme it was made under. */
  private async absentRule(row: InstanceRow) {
    // Under the scheme's lock: an edit of the part waits for this save, and the reverse.
    await this.db.tx.$queryRaw`SELECT id FROM assessment_schemes
      WHERE id = ${row.schemeId}::uuid FOR SHARE`;
    const scheme = await this.db.tx.assessmentScheme.findFirst({
      where: { id: row.schemeId },
      select: { spec: true },
    });
    const content = scheme?.spec as unknown as AssessmentSchemeContent | undefined;
    const component = content?.terms
      .find((t) => t.key === row.termKey)
      ?.components.find((c) => c.key === row.componentKey);
    // The scheme keeps the parts its assessments use, entered by hand (FA2): never otherwise.
    if (!component || assessmentSource(component.kind) !== 'ENTRY') {
      throw apiError(409, 'UNKNOWN_PART', 'Not a part entered by hand in this scheme any more');
    }
    return component.absentRule;
  }

  /** The section's students this year who take the subject (group, elective choice), by roll. */
  private async students(
    ctx: Awaited<ReturnType<AssessmentEntryService['load']>>,
  ): Promise<AssessmentGridStudent[]> {
    const tx = this.db.tx;
    const year = await tx.academicYear.findFirstOrThrow({
      where: { id: ctx.section.academicYearId },
      select: { startDate: true },
    });
    // A student who left during the year stays, with their marks (review round 1; as attendance
    // keeps leavers for the days before they left); the grid shows when they left.
    const rows = await tx.enrolment.findMany({
      where: {
        sectionId: ctx.section.id,
        academicYearId: ctx.section.academicYearId,
        student: {
          deletedAt: null,
          OR: [{ leftOn: null }, { leftOn: { gte: year.startDate } }],
        },
      },
      orderBy: [{ roll: { sort: 'asc', nulls: 'last' } }, { student: { studentCode: 'asc' } }],
      select: {
        studentId: true,
        roll: true,
        studyGroupId: true,
        student: { select: { studentCode: true, nameBn: true, nameEn: true, leftOn: true } },
      },
    });
    const choices = await tx.studentSubjectChoice.findMany({
      where: {
        academicYearId: ctx.section.academicYearId,
        studentId: { in: rows.map((r) => r.studentId) },
      },
      select: { studentId: true, subjectId: true, kind: true },
    });
    const ref = {
      subjectId: ctx.subject.id,
      studyGroupId: ctx.subject.studyGroupId,
      isElective: ctx.subject.isOptional,
    };
    return rows
      .filter(
        (r) =>
          applicableSubjects(
            [ref],
            { studyGroupId: r.studyGroupId },
            choices.filter((c) => c.studentId === r.studentId),
          ).length > 0,
      )
      .map((r) => ({
        studentId: r.studentId,
        studentCode: r.student.studentCode,
        nameBn: r.student.nameBn,
        nameEn: r.student.nameEn,
        roll: r.roll,
        leftOn: r.student.leftOn ? dateFromDb(r.student.leftOn) : null,
      }));
  }

  /** The entered marks of these columns, for these students. */
  private async marks(
    assessmentIds: string[],
    students: AssessmentGridStudent[],
  ): Promise<AssessmentMarkView[]> {
    if (assessmentIds.length === 0 || students.length === 0) return [];
    return this.db.tx.assessmentMark.findMany({
      where: {
        assessmentId: { in: assessmentIds },
        studentId: { in: students.map((s) => s.studentId) },
        OR: [{ scoreH: { not: null } }, { absent: true }],
      },
      orderBy: [{ assessmentId: 'asc' }, { studentId: 'asc' }],
      select: { assessmentId: true, studentId: true, scoreH: true, absent: true, madeUpH: true },
    });
  }

  private parseCell(
    e: { studentId: string; value: string; madeUp?: string | null },
    fullMarks: number,
    absentRule: string,
  ): Cell {
    const invalid = (reason: string) =>
      apiError(422, 'INVALID_MARKS', 'Marks must be a number up to the full marks, or absent', {
        studentId: e.studentId,
        reason,
      });
    const parsed = parseMarks(e.value, fullMarks);
    if (parsed.kind === 'invalid') throw invalid(parsed.reason);
    const cell: Cell =
      parsed.kind === 'marks'
        ? { scoreH: parsed.hundredths, absent: false, madeUpH: null }
        : parsed.kind === 'absent'
          ? { scoreH: null, absent: true, madeUpH: null }
          : BLANK;
    const madeUp = (e.madeUp ?? '').trim();
    if (madeUp === '') return cell;
    if (!cell.absent || absentRule !== 'MAKE_UP') {
      throw apiError(422, 'NOT_MAKE_UP', 'A make-up mark is only for an absence, under make-up', {
        studentId: e.studentId,
      });
    }
    const made = parseMarks(madeUp, fullMarks);
    if (made.kind !== 'marks')
      throw invalid(made.kind === 'invalid' ? made.reason : 'NOT_A_NUMBER');
    return { ...cell, madeUpH: made.hundredths };
  }

  private async inYear(academicYearId: string, date: IsoDate): Promise<void> {
    const year = await this.db.tx.academicYear.findFirst({
      where: { id: academicYearId },
      select: { startDate: true, endDate: true },
    });
    if (!year || date < dateFromDb(year.startDate) || date > dateFromDb(year.endDate)) {
      throw apiError(422, 'OUTSIDE_YEAR', 'The date is outside the academic year');
    }
  }
}
