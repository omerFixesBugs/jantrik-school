import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  bandLabel,
  computeClassResults,
  dateFromDb,
  formatMarks,
  summarizeClassResults,
  toCsv,
  type ClassResults,
  type ExamResultsSummary,
  type GradeBand,
  type GradeBandView,
  type MarkEntry,
  type MeritKey,
  type PublishCheck,
  type RemarksView,
  type ReportCard,
  type ReportCards,
  type ResultRow,
  type SaveRemarksInput,
  type SchemePreview,
  type SchemePreviewInput,
  type SchemePreviewIssue,
  type SchemePreviewResult,
  type SchemePreviewStudent,
  type SchemeSubjectResult,
  type StudentResult,
  type SubjectResult,
  type AssessmentSchemeContent,
  type ReportCardScheme,
  type Tabulation,
  type IsoDate,
} from '@jantrik/shared';
import {
  AssessmentResultsService,
  type EarlierExam,
  type ExamTotal,
  type SchemeFinal,
  type SchemeIssue,
  type SchemeResults,
  type SchemeWhatIf,
} from '../../assessment/assessment-results.service.js';
import { AttendanceStatsService } from '../../attendance/attendance-stats.service.js';
import { AuditService } from '../../audit/audit.module.js';
import { apiError } from '../../common/api-error.js';
import { RequestContext } from '../../common/request-context.js';
import { DocumentDataService } from '../../documents/document-data.service.js';
import { DocumentLayouts } from '../../documents/document-layouts.service.js';
import { StudentAccess } from '../../students/student-access.service.js';
import { Db } from '../../tenancy/db.service.js';
import { TenantAccessService } from '../../tenancy/tenant-access.service.js';
import { ExamAccessService, type ExamCaller } from '../exam-access.service.js';
import { ExamRosterService } from '../marks/exam-roster.service.js';
import { ExamService } from '../structure/exam.service.js';

const subjectRef = { select: { id: true, code: true, nameBn: true, nameEn: true } } as const;
/** Classes and subjects also carry their optional Arabic name (a Qawmi jamaat or kitab). */
const namedRef = {
  select: { id: true, code: true, nameBn: true, nameEn: true, nameAr: true },
} as const;

/** One subject in the published snapshot (exam_results.subjects). */
interface SnapshotSubject {
  examSubjectId: string;
  subjectId: string;
  optional: boolean;
  status: 'COMPLETE' | 'INCOMPLETE' | 'ABSENT';
  obtainedH: number;
  fullMarks: number;
  letter: string | null;
  gradePoint: number | null;
  passed: boolean;
  marks: Record<string, MarkEntry>;
  /**
   * FA3: graded by an assessment scheme (obtainedH is then its final mark). `exam` is this
   * exam's own subject total, which a later term counts.
   */
  scheme?: {
    schemeId: string;
    version: number;
    exam: { scoreH: number; absent: boolean };
    /** The earlier terms' exams counted, as they were published. */
    earlier: SchemeFinal['earlier'];
    terms: SchemeSubjectResult['terms'];
    /** FA4: the exam's last day at publish, where its term's feed ended (later edits aside). */
    termEndsOn?: IsoDate;
  };
}

type ClassContext = Awaited<ReturnType<ExamResultsService['classContext']>>;

/** A class's published cards before the print's layout and profile are added. */
export type ReportCardsBody = Omit<ReportCards, 'layout' | 'common'>;

/**
 * Results (docs/exams.md): a class's results are computed from its marks with the shared rules
 * (computeClassResults). Before publish the tabulation is a live preview; publishing stores a
 * snapshot (exam_results) and bumps the class's version, so guardians, report cards and SMS read
 * exactly what was published. Changes after that show as "stale" until republished.
 */
@Injectable()
export class ExamResultsService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly access: ExamAccessService,
    private readonly exams: ExamService,
    private readonly roster: ExamRosterService,
    private readonly studentAccess: StudentAccess,
    private readonly attendance: AttendanceStatsService,
    private readonly tenantAccess: TenantAccessService,
    private readonly layouts: DocumentLayouts,
    private readonly documentData: DocumentDataService,
    private readonly assessmentResults: AssessmentResultsService,
  ) {}

  private get tenantId(): string {
    return this.context.requirePrincipal().tenantId!;
  }

  // ─────────────────────────── Publish ───────────────────────────

  async publishCheck(examId: string, examClassId: string): Promise<PublishCheck> {
    const caller = await this.access.caller();
    if (!caller.isAdmin) throw new ForbiddenException();
    const ctx = await this.classContext(examId, examClassId);
    const live = await this.computeLive(ctx);
    return this.check(ctx, live);
  }

  /**
   * The recalculation preview (FA3b-2, docs/exams.md): one exam class with a term, not yet
   * published, graded as the publish check grades it now and as if the change were made; the
   * students whose final mark, grade or pass changes. Nothing is written or locked. OWNER/ADMIN,
   * as the publish check.
   */
  async schemePreview(
    examId: string,
    examClassId: string,
    input: SchemePreviewInput,
  ): Promise<SchemePreview> {
    const caller = await this.access.caller();
    if (!caller.isAdmin) throw new ForbiddenException();
    const ctx = await this.classContext(examId, examClassId);
    if (ctx.examClass.isPublished) {
      throw apiError(409, 'PUBLISHED', 'Published results do not change: unpublish to preview');
    }
    if (!ctx.examClass.assessmentTermKey) {
      throw apiError(
        422,
        'NO_TERM',
        'This exam is no term of a scheme: a scheme does not grade it',
      );
    }
    const whatIf = await this.assessmentResults.whatIf(
      input,
      ctx.exam.academicYearId,
      ctx.examClass.classLevelId,
    );
    const before = await this.computeLive(ctx);
    const after = await this.computeLive(ctx, false, whatIf);

    const whole = (r: StudentResult): SchemePreviewResult => ({
      complete: r.complete,
      obtainedH: r.totalH,
      fullMarks: r.fullMarks,
      passed: r.passed,
      letter: r.letter,
      gpaH: r.gpaH,
    });
    const part = (r: SubjectResult): SchemePreviewResult => ({
      complete: r.status !== 'INCOMPLETE',
      obtainedH: r.obtainedH,
      fullMarks: r.fullMarks,
      passed: r.passed,
      letter: r.letter,
      gpaH: null,
    });
    const same = (a: SchemePreviewResult, b: SchemePreviewResult) =>
      a.complete === b.complete &&
      a.obtainedH === b.obtainedH &&
      a.fullMarks === b.fullMarks &&
      a.passed === b.passed &&
      a.letter === b.letter &&
      a.gpaH === b.gpaH;
    const afterOf = new Map(after.outcome.students.map((st) => [st.studentId, st]));
    const who = new Map(before.candidates.map((c) => [c.studentId, c]));
    const students: SchemePreviewStudent[] = [];
    let unchanged = 0;
    // Two reads of the same roster and marks: only the schemes differ. A student or subject in
    // one and not the other (a change landing between the reads, READ COMMITTED) is left out.
    for (const b of before.outcome.students) {
      const a = afterOf.get(b.studentId);
      const c = who.get(b.studentId);
      if (!a || !c) continue;
      const subjects = b.subjects.flatMap((x) => {
        const y = a.subjects.find((s) => s.examSubjectId === x.examSubjectId);
        if (!y) return [];
        const was = part(x.result);
        const now = part(y.result);
        return same(was, now) ? [] : [{ subjectId: x.subjectId, before: was, after: now }];
      });
      const was = whole(b.result);
      const now = whole(a.result);
      if (subjects.length === 0 && same(was, now)) {
        unchanged += 1;
        continue;
      }
      students.push({
        studentId: b.studentId,
        studentCode: c.studentCode,
        nameBn: c.nameBn,
        nameEn: c.nameEn,
        sectionId: b.sectionId,
        roll: b.roll,
        before: was,
        after: now,
        subjects,
      });
    }
    // What the change brings: issues after that are not there now (by code, subject, section
    // and term; the count is the after one).
    const fresh = <T extends SchemePreviewIssue>(now: readonly T[], then: readonly T[]) => {
      const key = (x: T) => [x.code, x.subjectId, x.sectionId, x.termKey].join(':');
      const was = new Set(then.map(key));
      return now
        .filter((x) => !was.has(key(x)))
        .map(({ code, subjectId, sectionId, termKey, count }) => ({
          code,
          subjectId,
          sectionId,
          termKey,
          count,
        }));
    };
    const blockers = fresh(after.scheme?.blockers ?? [], before.scheme?.blockers ?? []);
    const warnings = fresh(after.scheme?.warnings ?? [], before.scheme?.warnings ?? []);
    return { examClassId, students, unchanged, blockers, warnings };
  }

  /**
   * Publish (or republish) one class: every sheet with students locked, every student complete.
   * Locks: the exam row FOR SHARE, then the exam class FOR UPDATE (sheet writes hold it FOR
   * SHARE), so no mark changes while the snapshot is written; with an assessment term (FA3), then
   * the class's assessment columns FOR SHARE (a column's save holds it FOR UPDATE). `baseVersion`
   * must be the version the admin saw (409 PUBLISH_CHANGED otherwise).
   */
  async publish(examId: string, examClassId: string, baseVersion: number): Promise<PublishCheck> {
    const caller = await this.access.caller();
    if (!caller.isAdmin) throw new ForbiddenException();
    const tx = this.db.tx;
    await tx.$queryRaw`SELECT id FROM exams WHERE id = ${examId}::uuid FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM exam_classes WHERE id = ${examClassId}::uuid FOR UPDATE`;
    const ctx = await this.classContext(examId, examClassId);
    if (ctx.exam.status === 'SETUP') throw apiError(409, 'NOT_OPEN', 'The exam is not open yet');
    if (ctx.examClass.publishedVersion !== baseVersion) {
      throw apiError(409, 'PUBLISH_CHANGED', 'The results were published meanwhile', {
        publishedVersion: ctx.examClass.publishedVersion,
      });
    }
    const live = await this.computeLive(ctx, true);
    const check = await this.check(ctx, live);
    // First: its students are incomplete too, but "set the parts" is what the office must do.
    const partless = check.blockers.subjectsWithoutMarks;
    if (partless.length > 0) {
      throw apiError(
        422,
        'SUBJECT_WITHOUT_MARKS',
        `Set the marks parts of ${partless.map((s) => s.subject.nameEn ?? s.subject.code).join(', ')} first`,
        { subjects: partless },
      );
    }
    if (
      check.blockers.unlockedSheets.length > 0 ||
      check.blockers.incompleteStudents > 0 ||
      check.blockers.scheme.length > 0
    ) {
      throw apiError(409, 'NOT_READY', 'Lock every sheet and complete every student first', {
        blockers: check.blockers,
      });
    }
    const version = ctx.examClass.publishedVersion + 1;
    const attendance = await this.attendanceFor(
      ctx,
      live.outcome.students.map((s) => s.studentId),
    );
    const remarks = new Map(live.candidates.map((c) => [c.studentId, c.remarks]));
    const tenantId = this.tenantId;
    await tx.examResult.deleteMany({ where: { examClassId } });
    await tx.examResult.createMany({
      data: live.outcome.students.map((s) => {
        const att = attendance?.get(s.studentId);
        const attTotal = att
          ? att.counts.present + att.counts.absent + att.counts.late + att.counts.leave
          : null;
        return {
          tenantId,
          examId,
          examClassId,
          classLevelId: ctx.examClass.classLevelId,
          studentId: s.studentId,
          sectionId: s.sectionId,
          roll: s.roll,
          totalH: s.result.totalH,
          fullMarks: s.result.fullMarks,
          percentH: s.result.percentH,
          gpaH: s.result.gpaH,
          gpaWithoutOptionalH: s.result.gpaWithoutOptionalH,
          letter: s.result.letter,
          passed: s.result.passed,
          failedSubjects: s.result.failedSubjects,
          classPosition: s.classPosition,
          sectionPosition: s.sectionPosition,
          attendancePresent: att ? att.counts.present + att.counts.late : null,
          attendanceTotal: attTotal,
          attendancePercentH: att && att.percent !== null ? Math.round(att.percent * 100) : null,
          remarks: remarks.get(s.studentId) ?? null,
          subjects: s.subjects.map((x): SnapshotSubject => {
            const key = `${x.examSubjectId}:${s.studentId}`;
            const final = live.scheme?.finals.get(key);
            const exam = live.examTotals.get(key);
            return {
              examSubjectId: x.examSubjectId,
              subjectId: x.subjectId,
              optional: x.optional,
              status: x.result.status,
              obtainedH: x.result.obtainedH,
              fullMarks: x.result.fullMarks,
              letter: x.result.letter,
              gradePoint: x.result.gradePoint,
              passed: x.result.passed,
              marks: x.marks,
              ...(final && exam
                ? {
                    scheme: {
                      schemeId: final.schemeId,
                      version: final.version,
                      exam: { scoreH: exam.scoreH, absent: exam.absent },
                      earlier: final.earlier,
                      terms: final.result.terms,
                      termEndsOn: dateFromDb(ctx.exam.endsOn),
                    },
                  }
                : {}),
            };
          }) as unknown as Prisma.InputJsonValue,
          publishedVersion: version,
        };
      }),
    });
    const now = new Date();
    await tx.examClass.update({
      where: { id: examClassId },
      data: {
        isPublished: true,
        publishedVersion: version,
        publishedAt: now,
        publishedById: caller.userId,
        unpublishedReason: null,
        gradingSnapshot: ctx.scheme
          ? ({
              schemeId: ctx.scheme.id,
              roundingMode: ctx.scheme.roundingMode,
              bands: ctx.bandViews,
              rules: ctx.rules,
              // FA3: the assessment schemes as they were (names and parts for the breakdown).
              ...(live.scheme && live.scheme.schemes.length > 0
                ? {
                    assessment: {
                      termKey: ctx.examClass.assessmentTermKey,
                      schemes: live.scheme.schemes,
                    },
                  }
                : {}),
            } as unknown as Prisma.InputJsonValue)
          : undefined,
        subjectStats: live.outcome.subjectStats as unknown as Prisma.InputJsonValue,
      },
    });
    // The columns it counted lock until an unpublish (409 PUBLISHED); none: any earlier uses go.
    await this.assessmentResults.recordUses(
      examClassId,
      { academicYearId: ctx.exam.academicYearId, classLevelId: ctx.examClass.classLevelId },
      live.scheme?.uses ?? [],
    );
    await this.audit.record({
      entity: 'exam_classes',
      entityId: examClassId,
      action: 'UPDATE',
      oldValues: { publishedVersion: ctx.examClass.publishedVersion },
      newValues: {
        action: 'PUBLISH',
        publishedVersion: version,
        students: live.outcome.students.length,
      },
    });
    return this.check(await this.classContext(examId, examClassId), live);
  }

  async unpublish(examId: string, examClassId: string, reason: string): Promise<PublishCheck> {
    const caller = await this.access.caller();
    if (!caller.isAdmin) throw new ForbiddenException();
    const tx = this.db.tx;
    await tx.$queryRaw`SELECT id FROM exams WHERE id = ${examId}::uuid FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM exam_classes WHERE id = ${examClassId}::uuid FOR UPDATE`;
    const ctx = await this.classContext(examId, examClassId);
    if (!ctx.examClass.isPublished)
      throw apiError(409, 'NOT_PUBLISHED', 'The results are not published');
    await tx.examClass.update({
      where: { id: examClassId },
      data: { isPublished: false, unpublishedReason: reason },
    });
    await this.assessmentResults.releaseUses(examClassId);
    await this.audit.record({
      entity: 'exam_classes',
      entityId: examClassId,
      action: 'UPDATE',
      oldValues: { isPublished: true, publishedVersion: ctx.examClass.publishedVersion },
      newValues: { action: 'UNPUBLISH', reason },
    });
    const fresh = await this.classContext(examId, examClassId);
    return this.check(fresh, await this.computeLive(fresh));
  }

  // ─────────────────────────── Tabulation ───────────────────────────

  async tabulation(examId: string, examClassId: string, sectionId?: string): Promise<Tabulation> {
    const caller = await this.access.caller();
    await this.assertSectionReader(caller, sectionId);
    const ctx = await this.classContext(examId, examClassId);
    const sections = await this.sectionNames(ctx);
    let rows: ResultRow[];
    if (ctx.examClass.isPublished) {
      const published = await this.db.tx.examResult.findMany({
        where: { examClassId, ...(sectionId ? { sectionId } : {}) },
        include: {
          candidate: {
            select: { student: { select: { studentCode: true, nameBn: true, nameEn: true } } },
          },
        },
      });
      rows = published.map((r) => ({
        studentId: r.studentId,
        studentCode: r.candidate.student.studentCode,
        nameBn: r.candidate.student.nameBn,
        nameEn: r.candidate.student.nameEn,
        roll: r.roll,
        section: { id: r.sectionId, name: sections.get(r.sectionId) ?? '' },
        subjects: (r.subjects as unknown as SnapshotSubject[]).map(toCell),
        totalH: r.totalH,
        fullMarks: r.fullMarks,
        percentH: r.percentH,
        gpaH: r.gpaH,
        gpaWithoutOptionalH: r.gpaWithoutOptionalH,
        letter: r.letter,
        passed: r.passed,
        failedSubjects: r.failedSubjects,
        classPosition: r.classPosition,
        sectionPosition: r.sectionPosition,
        complete: true,
      }));
    } else {
      // Only before publish: a published class reads its snapshot.
      const live = await this.computeLive(ctx);
      const info = new Map(live.candidates.map((c) => [c.studentId, c]));
      rows = live.outcome.students
        .filter((s) => !sectionId || s.sectionId === sectionId)
        .map((s) => {
          const c = info.get(s.studentId)!;
          return {
            studentId: s.studentId,
            studentCode: c.studentCode,
            nameBn: c.nameBn,
            nameEn: c.nameEn,
            roll: s.roll,
            section: { id: s.sectionId, name: sections.get(s.sectionId) ?? '' },
            subjects: s.subjects.map((x) =>
              toCell({
                examSubjectId: x.examSubjectId,
                subjectId: x.subjectId,
                optional: x.optional,
                status: x.result.status,
                obtainedH: x.result.obtainedH,
                fullMarks: x.result.fullMarks,
                letter: x.result.letter,
                gradePoint: x.result.gradePoint,
                passed: x.result.passed,
                marks: x.marks,
              }),
            ),
            totalH: s.result.totalH,
            fullMarks: s.result.fullMarks,
            percentH: s.result.percentH,
            gpaH: s.result.gpaH,
            gpaWithoutOptionalH: s.result.gpaWithoutOptionalH,
            letter: s.result.letter,
            passed: s.result.passed,
            failedSubjects: s.result.failedSubjects,
            classPosition: s.classPosition,
            sectionPosition: s.sectionPosition,
            complete: s.result.complete,
          };
        });
    }
    rows.sort(
      (a, b) =>
        (a.classPosition ?? Number.MAX_SAFE_INTEGER) -
          (b.classPosition ?? Number.MAX_SAFE_INTEGER) || (a.roll ?? 0) - (b.roll ?? 0),
    );
    return {
      exam: {
        id: ctx.exam.id,
        nameBn: ctx.exam.nameBn,
        nameEn: ctx.exam.nameEn,
        resultMode: ctx.exam.resultMode,
      },
      classLevel: ctx.classLevel,
      section: sectionId ? { id: sectionId, name: sections.get(sectionId) ?? '' } : null,
      source: ctx.examClass.isPublished ? 'PUBLISHED' : 'PREVIEW',
      publishedVersion: ctx.examClass.publishedVersion,
      stale: await this.isStale(ctx),
      schemeBreakdown: ctx.examClass.isPublished && snapshotSchemes(ctx).length > 0,
      gpaDecimals: ctx.rules.gpaDecimals,
      bands:
        ctx.exam.resultMode === 'MARKS'
          ? []
          : ctx.examClass.isPublished
            ? ((ctx.examClass.gradingSnapshot as { bands?: GradeBandView[] } | null)?.bands ??
              ctx.bandViews)
            : ctx.bandViews,
      subjects: ctx.subjects.map((s) => ({
        examSubjectId: s.id,
        subject: s.subject,
        fullMarks: s.components.reduce((n, c) => n + c.fullMarks, 0),
        components: s.components.map((c) => ({
          key: c.key,
          kind: c.kind,
          nameBn: c.nameBn,
          nameEn: c.nameEn,
          fullMarks: c.fullMarks,
          passMarks: c.passMarks,
        })),
      })),
      rows,
    };
  }

  // ─────────────────────────── Results summary (workload item c) ───────────────────────────

  /**
   * Pass/fail by class and section, per subject, and the fail list: each class's tabulation (live
   * before publish, the snapshot after) counted by `summarizeClassResults`; nothing is graded
   * again. OWNER/ADMIN read every class (or `examClassId`'s, or a section's); a class teacher
   * reads their own section only.
   */
  async resultsSummary(
    examId: string,
    query: { examClassId?: string; sectionId?: string },
  ): Promise<ExamResultsSummary> {
    const tx = this.db.tx;
    const caller = await this.access.caller();
    const exam = await this.exams.detail(examId);
    let sectionClassLevelId: string | null = null;
    if (query.sectionId) {
      const section = await tx.section.findFirst({
        where: { id: query.sectionId, academicYearId: exam.academicYearId },
        select: { classLevelId: true },
      });
      if (!section) throw new NotFoundException('Section not found');
      sectionClassLevelId = section.classLevelId;
    }
    if (!caller.isAdmin) {
      if (!query.sectionId) throw new ForbiddenException('Pick your section');
      const own = await tx.sectionTeacher.findFirst({
        where: { sectionId: query.sectionId, userId: caller.userId, isClassTeacher: true },
        select: { id: true },
      });
      if (!own) {
        throw apiError(403, 'NOT_CLASS_TEACHER', "Only the section's class teacher sees it");
      }
    }
    const classes = exam.classes.filter(
      (c) =>
        (!query.examClassId || c.id === query.examClassId) &&
        (!sectionClassLevelId || c.classLevel.id === sectionClassLevelId),
    );
    if (query.examClassId && classes.length === 0) {
      throw new NotFoundException('Exam class not found');
    }
    const summaries: ExamResultsSummary['classes'] = [];
    for (const c of classes) {
      const tab = await this.tabulation(examId, c.id, query.sectionId);
      summaries.push({
        examClassId: c.id,
        classLevel: c.classLevel,
        source: tab.source,
        stale: tab.stale,
        subjectNames: tab.subjects.map((x) => ({
          examSubjectId: x.examSubjectId,
          subject: x.subject,
        })),
        ...summarizeClassResults({
          mode: exam.resultMode,
          subjects: tab.subjects,
          bandLetters: [...tab.bands]
            .sort((a, b) => b.minPercent - a.minPercent)
            .map((b) => b.letter),
          rows: tab.rows,
        }),
      });
    }
    return {
      exam: { id: exam.id, nameBn: exam.nameBn, nameEn: exam.nameEn, resultMode: exam.resultMode },
      classes: summaries,
    };
  }

  /** The tabulation as CSV: ASCII digits, no guardian data (decision #19). */
  async tabulationCsv(
    examId: string,
    examClassId: string,
    sectionId: string | undefined,
    locale: 'bn' | 'en',
  ): Promise<{ filename: string; csv: string }> {
    const t = await this.tabulation(examId, examClassId, sectionId);
    const L = CSV_LABELS[locale];
    const gpa = t.exam.resultMode === 'GPA';
    const division = t.exam.resultMode === 'DIVISION';
    const graded = gpa || division;
    const grade = (letter: string | null) => bandLabel(letter, t.bands, locale) ?? '';
    const name = (x: { nameBn: string | null; nameEn: string | null }) =>
      locale === 'bn' ? (x.nameBn ?? x.nameEn ?? '') : (x.nameEn ?? x.nameBn ?? '');
    const header = [
      L.position,
      L.roll,
      L.section,
      L.id,
      L.name,
      ...t.subjects.flatMap((s) =>
        graded ? [s.subject.code, `${s.subject.code} ${L.grade}`] : [s.subject.code],
      ),
      L.total,
      L.percent,
      ...(gpa ? [L.gpa, L.grade] : division ? [L.division] : []),
      L.result,
    ];
    const body = t.rows.map((r) => [
      r.classPosition,
      r.roll,
      r.section.name,
      r.studentCode,
      name(r),
      ...t.subjects.flatMap((s) => {
        const cell = r.subjects.find((x) => x.examSubjectId === s.examSubjectId);
        const marks = cell
          ? cell.status === 'ABSENT'
            ? L.absent
            : formatMarks(cell.obtainedH, 'en')
          : '';
        return graded ? [marks, grade(cell?.letter ?? null)] : [marks];
      }),
      formatMarks(r.totalH, 'en'),
      formatMarks(r.percentH, 'en'),
      ...(gpa
        ? [r.gpaH === null ? '' : (r.gpaH / 100).toFixed(t.gpaDecimals), grade(r.letter)]
        : division
          ? [grade(r.letter)]
          : []),
      r.complete ? (r.passed ? L.pass : L.fail) : '',
    ]);
    return {
      filename: `tabulation-${t.classLevel.code}${t.section ? `-${t.section.id.slice(0, 8)}` : ''}.csv`,
      csv: toCsv([header, ...body]),
    };
  }

  /**
   * FA3c: the published breakdown of the subjects graded by a scheme as CSV, a line per student,
   * subject and part (ASCII digits, as the tabulation's; read from the snapshot only).
   */
  async schemeBreakdownCsv(
    examId: string,
    examClassId: string,
    sectionId: string | undefined,
    locale: 'bn' | 'en',
  ): Promise<{ filename: string; csv: string }> {
    const caller = await this.access.caller();
    await this.assertSectionReader(caller, sectionId);
    const ctx = await this.classContext(examId, examClassId);
    if (!ctx.examClass.isPublished) {
      throw apiError(409, 'NOT_PUBLISHED', 'The results are not published');
    }
    const L = CSV_LABELS[locale];
    const name = (x: { nameBn: string | null; nameEn: string | null }) =>
      locale === 'bn' ? (x.nameBn ?? x.nameEn ?? '') : (x.nameEn ?? x.nameBn ?? '');
    const sections = await this.sectionNames(ctx);
    const schemes = snapshotSchemes(ctx);
    const results = await this.db.tx.examResult.findMany({
      where: { examClassId, ...(sectionId ? { sectionId } : {}) },
      // By section name, then roll (sections.get below): a uuid order would be random.
      orderBy: [{ roll: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
      include: {
        candidate: {
          select: { student: { select: { studentCode: true, nameBn: true, nameEn: true } } },
        },
      },
    });
    const header = [
      L.roll,
      L.section,
      L.id,
      L.name,
      L.subject,
      L.term,
      L.part,
      L.got,
      L.of,
      L.line,
      L.share,
      L.subjectTotal,
    ];
    const bySection = [...results].sort((a, b) =>
      (sections.get(a.sectionId) ?? '').localeCompare(sections.get(b.sectionId) ?? ''),
    );
    const body = bySection.flatMap((r) =>
      (r.subjects as unknown as SnapshotSubject[]).flatMap((x) => {
        if (!x.scheme) return [];
        const card = schemeOnCard(x.scheme, schemes);
        const code = ctx.subjects.find((s) => s.id === x.examSubjectId)?.subject.code ?? '';
        return card.terms.flatMap((term) =>
          term.parts.map((p) => [
            r.roll,
            sections.get(r.sectionId) ?? '',
            r.candidate.student.studentCode,
            name(r.candidate.student),
            code,
            name(term),
            name(p),
            // Two number cells: "10/20" would open in a spreadsheet as a date (review round 1).
            p.aggregateH === null ? '' : formatMarks(p.aggregateH, 'en'),
            p.aggregateH === null ? '' : String(p.outOf),
            formatMarks(p.contributionH, 'en'),
            formatMarks(p.shareH, 'en'),
            formatMarks(x.obtainedH, 'en'),
          ]),
        );
      }),
    );
    return {
      filename: `breakdown-${ctx.classLevel.code}${sectionId ? `-${sectionId.slice(0, 8)}` : ''}.csv`,
      csv: toCsv([header, ...body]),
    };
  }

  // ─────────────────────────── Report cards ───────────────────────────

  /** Published report cards of a section, or of one student (staff). */
  async reportCards(
    examId: string,
    filter: { sectionId?: string; studentId?: string },
  ): Promise<ReportCards> {
    const caller = await this.access.caller();
    const tx = this.db.tx;
    await this.exams.detail(examId);
    const where = {
      examId,
      examClass: { isPublished: true },
      ...(filter.sectionId ? { sectionId: filter.sectionId } : {}),
      ...(filter.studentId ? { studentId: filter.studentId } : {}),
    };
    const first = await tx.examResult.findFirst({
      where,
      select: { examClassId: true, sectionId: true },
    });
    if (!first) throw new NotFoundException('No published results');
    await this.assertSectionReader(caller, first.sectionId);
    if (filter.sectionId && filter.sectionId !== first.sectionId) throw new NotFoundException();
    // Only the section just checked (the filters already imply it; this keeps it so if they change).
    const body = await this.buildCards(
      first.examClassId,
      { ...where, examClassId: first.examClassId, sectionId: first.sectionId },
      { asGuardian: false },
    );
    return this.withLayout(body, caller.isAdmin);
  }

  /** A guardian's own child's published report card (the caller is checked by the caller). */
  async childReportCard(examClassId: string, studentId: string): Promise<ReportCards> {
    const where = { examClassId, studentId, examClass: { isPublished: true } };
    const found = await this.db.tx.examResult.findFirst({ where, select: { id: true } });
    if (!found) throw new NotFoundException('No published result');
    return this.withLayout(await this.buildCards(examClassId, where, { asGuardian: true }), false);
  }

  /**
   * A published class's cards (or one section's) for issued marksheets (sprint 1 P9b, Task 14),
   * at the class's current published version; through ExamDocumentsReader only, after it has
   * taken the class FOR SHARE. OWNER/ADMIN (the route's roles): parents' names included (#19).
   */
  async cardsForDocuments(examClassId: string, sectionId?: string): Promise<ReportCardsBody> {
    return this.buildCards(
      examClassId,
      { examClassId, examClass: { isPublished: true }, ...(sectionId ? { sectionId } : {}) },
      // Issued marksheets keep today's content: the breakdown stays on the report card (it would
      // push a large scheme's documents past their size cap; review round 1 of FA3c).
      { asGuardian: false, withScheme: false },
    );
  }

  /**
   * The print's layout and profile (sprint 1 P9b, S29): the default MARKSHEET template's header,
   * footer and watermark (null: today's header), and the profile's fields. The head's signature
   * and the seal only for OWNER/ADMIN (F1), as their own image routes are.
   */
  private async withLayout(body: ReportCardsBody, withSignatures: boolean): Promise<ReportCards> {
    return {
      ...body,
      layout: await this.layouts.marksheetLayout(),
      common: await this.documentData.commonFor(withSignatures),
    };
  }

  private async buildCards(
    examClassId: string,
    where: Prisma.ExamResultWhereInput,
    opts: { asGuardian: boolean; withScheme?: boolean },
  ): Promise<ReportCardsBody> {
    const tx = this.db.tx;
    const examClass = await tx.examClass.findUniqueOrThrow({
      where: { id: examClassId },
      include: {
        classLevel: namedRef,
        exam: {
          include: {
            tenant: { select: { name: true } },
            academicYear: { select: { name: true } },
          },
        },
        subjects: {
          orderBy: { sortOrder: 'asc' },
          include: { subject: namedRef, components: { orderBy: { sortOrder: 'asc' } } },
        },
      },
    });
    const results = await tx.examResult.findMany({
      where,
      orderBy: [{ roll: 'asc' }],
      include: {
        section: { select: { id: true, name: true } },
        candidate: {
          select: {
            studyGroup: subjectRef,
            student: {
              select: {
                id: true,
                studentCode: true,
                nameBn: true,
                nameEn: true,
                photoFileId: true,
                fatherNameBn: true,
                fatherNameEn: true,
                motherNameBn: true,
                motherNameEn: true,
                enrolments: {
                  where: { academicYear: { isCurrent: true } },
                  select: { sectionId: true },
                },
              },
            },
          },
        },
      },
    });
    const classSize = await tx.examResult.count({ where: { examClassId } });
    const scope = opts.asGuardian ? null : await this.studentAccess.scope();
    const stats = (examClass.subjectStats ?? {}) as Record<string, { highestH: number }>;
    const snapshot = examClass.gradingSnapshot as {
      bands: GradeBandView[];
      rules: { gpaDecimals: number; gpaMax: number; optionalBonusAbove: number | null };
      assessment?: {
        schemes: { id: string; nameBn: string; nameEn: string; content: AssessmentSchemeContent }[];
      };
    } | null;
    const exam = examClass.exam;
    const cards: ReportCard[] = results.map((r) => {
      const st = r.candidate.student;
      const sees =
        opts.asGuardian ||
        (scope && StudentAccess.sees(scope, st.enrolments[0]?.sectionId ?? null));
      const subjects = r.subjects as unknown as SnapshotSubject[];
      return {
        student: {
          id: st.id,
          studentCode: st.studentCode,
          nameBn: st.nameBn,
          nameEn: st.nameEn,
          // The photo is part of the full record (as on the student's page).
          photoId: sees ? st.photoFileId : null,
          fatherNameBn: sees ? st.fatherNameBn : null,
          fatherNameEn: sees ? st.fatherNameEn : null,
          motherNameBn: sees ? st.motherNameBn : null,
          motherNameEn: sees ? st.motherNameEn : null,
        },
        section: r.section,
        studyGroup: r.candidate.studyGroup,
        roll: r.roll,
        subjects: subjects.map((x) => {
          const es = examClass.subjects.find((s) => s.id === x.examSubjectId);
          return {
            subject: es?.subject ?? { id: x.subjectId, code: '', nameBn: '', nameEn: '' },
            optional: x.optional,
            status: x.status,
            components: (es?.components ?? []).map((c) => ({
              key: c.key,
              nameBn: c.nameBn,
              nameEn: c.nameEn,
              fullMarks: c.fullMarks,
              mark: x.marks[c.key] ?? null,
            })),
            obtainedH: x.obtainedH,
            fullMarks: x.fullMarks,
            letter: x.letter,
            gradePoint: x.gradePoint,
            passed: x.passed,
            highestH: stats[x.examSubjectId]?.highestH ?? null,
            scheme:
              x.scheme && opts.withScheme !== false
                ? schemeOnCard(x.scheme, snapshot?.assessment?.schemes ?? [])
                : null,
          };
        }),
        totalH: r.totalH,
        fullMarks: r.fullMarks,
        percentH: r.percentH,
        gpaH: r.gpaH,
        gpaWithoutOptionalH: r.gpaWithoutOptionalH,
        letter: r.letter,
        passed: r.passed,
        failedSubjects: r.failedSubjects,
        classPosition: r.classPosition,
        sectionPosition: r.sectionPosition,
        classSize,
        attendance:
          r.attendanceTotal !== null && r.attendancePresent !== null
            ? {
                present: r.attendancePresent,
                total: r.attendanceTotal,
                percentH: r.attendancePercentH,
              }
            : null,
        remarks: r.remarks,
      };
    });
    return {
      institute: { name: exam.tenant.name },
      academicYear: exam.academicYear.name,
      exam: {
        id: exam.id,
        nameBn: exam.nameBn,
        nameEn: exam.nameEn,
        kind: exam.kind,
        resultMode: exam.resultMode,
        startsOn: dateFromDb(exam.startsOn),
        endsOn: dateFromDb(exam.endsOn),
        attendance:
          exam.attendanceFrom && exam.attendanceTo
            ? { from: dateFromDb(exam.attendanceFrom), to: dateFromDb(exam.attendanceTo) }
            : null,
      },
      classLevel: examClass.classLevel,
      publishedVersion: examClass.publishedVersion,
      publishedAt: examClass.publishedAt!.toISOString(),
      grading:
        exam.resultMode !== 'MARKS' && snapshot
          ? {
              bands: snapshot.bands,
              gpaDecimals: snapshot.rules.gpaDecimals,
              gpaMax: snapshot.rules.gpaMax,
              optionalBonusAbove: snapshot.rules.optionalBonusAbove,
            }
          : null,
      cards,
    };
  }

  // ─────────────────────────── Remarks ───────────────────────────

  async remarks(examId: string, sectionId: string): Promise<RemarksView> {
    const caller = await this.access.caller();
    await this.assertClassTeacher(caller, sectionId);
    return this.remarksView(examId, sectionId);
  }

  /** The class teacher writes remarks before publish; after it only an admin (then: republish). */
  async saveRemarks(examId: string, input: SaveRemarksInput): Promise<RemarksView> {
    const caller = await this.access.caller();
    await this.assertClassTeacher(caller, input.sectionId);
    const tx = this.db.tx;
    const [exam] = await tx.$queryRaw<{ status: string }[]>`
      SELECT status::text AS status FROM exams WHERE id = ${examId}::uuid FOR SHARE`;
    if (exam?.status !== 'OPEN') {
      throw apiError(409, 'NOT_OPEN', 'Remarks change only while the exam is open');
    }
    // Publish holds the exam class FOR UPDATE: a remark can't slip in beside its snapshot.
    await tx.$queryRaw`SELECT ec.id FROM exam_classes ec
      JOIN sections s ON s.tenant_id = ec.tenant_id AND s.class_level_id = ec.class_level_id
      WHERE ec.exam_id = ${examId}::uuid AND s.id = ${input.sectionId}::uuid FOR SHARE OF ec`;
    const before = await this.remarksView(examId, input.sectionId);
    if (before.isPublished && !caller.isAdmin) {
      throw apiError(403, 'PUBLISHED', 'Results are published: ask the office to change remarks');
    }
    const known = new Map(before.students.map((s) => [s.studentId, s.remarks]));
    const changed = input.remarks
      .filter((r) => known.has(r.studentId) && (known.get(r.studentId) ?? '') !== r.text)
      // Rows in one order, so two saves never wait on each other's rows (no deadlock).
      .sort((a, b) => a.studentId.localeCompare(b.studentId));
    if (input.remarks.some((r) => !known.has(r.studentId))) {
      throw apiError(422, 'UNKNOWN_STUDENT', 'A student is not in this section for this exam');
    }
    const now = new Date();
    for (const r of changed) {
      await tx.examCandidate.update({
        where: {
          tenantId_examId_studentId: { tenantId: this.tenantId, examId, studentId: r.studentId },
        },
        data: { remarks: r.text || null, remarksById: caller.userId, remarksAt: now },
      });
    }
    if (changed.length > 0) {
      await this.audit.record({
        entity: 'exam_remarks',
        entityId: input.sectionId,
        action: 'UPDATE',
        oldValues: changed.map((r) => ({
          studentId: r.studentId,
          remarks: known.get(r.studentId) ?? null,
        })),
        newValues: {
          examId,
          remarks: changed.map((r) => ({ studentId: r.studentId, remarks: r.text || null })),
        },
      });
    }
    return this.remarksView(examId, input.sectionId);
  }

  private async remarksView(examId: string, sectionId: string): Promise<RemarksView> {
    const tx = this.db.tx;
    await this.exams.detail(examId);
    const section = await tx.section.findUnique({
      where: { id: sectionId },
      select: { id: true, name: true, classLevelId: true },
    });
    if (!section) throw new NotFoundException('Section not found');
    const examClass = await tx.examClass.findFirst({
      where: { examId, classLevelId: section.classLevelId },
      select: { isPublished: true },
    });
    if (!examClass) throw new NotFoundException('The exam does not cover this section');
    const candidates = await tx.examCandidate.findMany({
      where: { examId, sectionId, status: 'ENROLLED' },
      orderBy: [{ roll: 'asc' }],
      select: {
        studentId: true,
        roll: true,
        remarks: true,
        student: { select: { studentCode: true, nameBn: true, nameEn: true } },
      },
    });
    return {
      section: { id: section.id, name: section.name },
      isPublished: examClass.isPublished,
      students: candidates.map((c) => ({
        studentId: c.studentId,
        studentCode: c.student.studentCode,
        nameBn: c.student.nameBn,
        nameEn: c.student.nameEn,
        roll: c.roll,
        remarks: c.remarks,
      })),
    };
  }

  // ─────────────────────────── Helpers ───────────────────────────

  async classContext(examId: string, examClassId: string) {
    const tx = this.db.tx;
    await this.exams.detail(examId);
    const examClass = await tx.examClass.findFirst({
      where: { id: examClassId, examId },
      include: {
        classLevel: {
          select: {
            id: true,
            code: true,
            nameBn: true,
            nameEn: true,
            nameAr: true,
            gradingSchemeId: true,
          },
        },
      },
    });
    if (!examClass) throw new NotFoundException('Exam class not found');
    const exam = await tx.exam.findUniqueOrThrow({ where: { id: examId } });
    const subjects = await tx.examSubject.findMany({
      where: { examClassId },
      orderBy: { sortOrder: 'asc' },
      include: {
        subject: namedRef,
        components: { orderBy: { sortOrder: 'asc' } },
        passGroups: true,
      },
    });
    const scheme = await tx.gradingScheme.findFirst({
      where: examClass.classLevel.gradingSchemeId
        ? { id: examClass.classLevel.gradingSchemeId }
        : { isDefault: true },
      include: { bands: { orderBy: { minPercent: 'desc' } } },
    });
    const bands: GradeBand[] =
      scheme?.bands.map((b) => ({
        minPercent: b.minPercent.toNumber(),
        letter: b.letter,
        gradePoint: b.gradePoint.toNumber(),
      })) ?? [];
    const bandViews: GradeBandView[] =
      scheme?.bands.map((b) => ({
        minPercent: b.minPercent.toNumber(),
        maxPercent: b.maxPercent.toNumber(),
        letter: b.letter,
        gradePoint: b.gradePoint.toNumber(),
        nameBn: b.nameBn,
        nameEn: b.nameEn,
        nameAr: b.nameAr,
      })) ?? [];
    const rules = {
      gpaMax: scheme?.gpaMax.toNumber() ?? 5,
      optionalBonusAbove: scheme?.optionalBonusAbove?.toNumber() ?? null,
      gpaDecimals: scheme?.gpaDecimals ?? 2,
      gpaRounding: scheme?.gpaRounding ?? 'TRUNCATE',
      compulsoryFailZero: scheme?.compulsoryFailZero ?? true,
    };
    const { gradingSchemeId: _g, ...classLevel } = examClass.classLevel;
    return { exam, examClass, classLevel, subjects, scheme, bands, bandViews, rules };
  }

  /**
   * The class's results from its marks now. With an assessment term (FA3) its subjects with a
   * scheme are graded by their final mark: a first pass gives each subject's exam total, the
   * scheme's parts are added, a second pass grades. `lock`: publishing (see publish).
   */
  private async computeLive(
    ctx: ClassContext,
    lock = false,
    whatIf?: SchemeWhatIf,
  ): Promise<{
    candidates: (Awaited<ReturnType<ExamRosterService['candidates']>>[number] & {
      remarks: string | null;
    })[];
    outcome: ClassResults;
    scheme: SchemeResults | null;
    /** By `${examSubjectId}:${studentId}`: the exam's own subject totals (with a term only). */
    examTotals: Map<string, ExamTotal>;
  }> {
    const tx = this.db.tx;
    const roster = await this.roster.candidates(ctx.exam.id, ctx.examClass.classLevelId);
    const remarks = await tx.examCandidate.findMany({
      where: { examId: ctx.exam.id, classLevelId: ctx.examClass.classLevelId },
      select: { studentId: true, remarks: true },
    });
    const remarkOf = new Map(remarks.map((r) => [r.studentId, r.remarks]));
    const rows = await tx.examMark.findMany({
      where: { examSubjectId: { in: ctx.subjects.map((s) => s.id) } },
      select: {
        examSubjectId: true,
        studentId: true,
        scoreH: true,
        absent: true,
        component: { select: { key: true } },
      },
    });
    const marks = new Map<string, Record<string, MarkEntry>>();
    for (const m of rows) {
      const k = `${m.examSubjectId}:${m.studentId}`;
      const rec = marks.get(k) ?? {};
      if (m.absent || m.scoreH !== null)
        rec[m.component.key] = { scoreH: m.scoreH, absent: m.absent };
      marks.set(k, rec);
    }
    const input: Parameters<typeof computeClassResults>[0] = {
      mode: ctx.exam.resultMode,
      bands: ctx.bands,
      roundingMode: ctx.scheme?.roundingMode ?? 'NONE',
      rules: ctx.rules,
      meritOrder: ctx.exam.meritOrder as MeritKey[],
      failedRanking: ctx.exam.failedRanking,
      subjects: ctx.subjects.map((s) => ({
        examSubjectId: s.id,
        subjectId: s.subjectId,
        studyGroupId: s.studyGroupId,
        isElective: s.isElective,
        passRule: s.passRule,
        components: s.components.map((c) => ({
          key: c.key,
          kind: c.kind,
          fullMarks: c.fullMarks,
          passMarks: c.passMarks,
        })),
        passGroups: s.passGroups.map((g) => ({ kind: g.kind, passMarks: g.passMarks })),
      })),
      candidates: roster.map((c) => ({
        studentId: c.studentId,
        sectionId: c.sectionId,
        roll: c.roll,
        studyGroupId: c.studyGroupId,
        choices: c.choices,
      })),
      marks,
    };
    let outcome = computeClassResults(input);
    const examTotals = new Map<string, ExamTotal>();
    let scheme: SchemeResults | null = null;
    const termKey = ctx.examClass.assessmentTermKey;
    if (termKey) {
      const students = outcome.students.map((st) => {
        const exam = new Map<string, ExamTotal>();
        for (const x of st.subjects) {
          const total = {
            scoreH: x.result.obtainedH,
            absent: x.result.status === 'ABSENT',
            fullMarks: x.result.fullMarks,
          };
          exam.set(x.examSubjectId, total);
          examTotals.set(`${x.examSubjectId}:${st.studentId}`, total);
        }
        return { studentId: st.studentId, sectionId: st.sectionId, exam };
      });
      scheme = await this.assessmentResults.compute({
        academicYearId: ctx.exam.academicYearId,
        classLevelId: ctx.examClass.classLevelId,
        termKey,
        subjects: ctx.subjects.map((s) => ({
          examSubjectId: s.id,
          subjectId: s.subjectId,
          fullMarks: s.components.reduce((n, c) => n + c.fullMarks, 0),
        })),
        students,
        earlierExam: (key) => this.earlierExam(ctx, key),
        termEndsOn: dateFromDb(ctx.exam.endsOn),
        lock,
        whatIf,
      });
      if (scheme.finals.size > 0) {
        outcome = computeClassResults({
          ...input,
          schemeFinals: new Map([...scheme.finals].map(([k, f]) => [k, f.result.obtainedH])),
        });
      }
    }
    return {
      candidates: roster.map((c) => ({ ...c, remarks: remarkOf.get(c.studentId) ?? null })),
      outcome,
      scheme,
      examTotals,
    };
  }

  /**
   * An earlier term's exam totals (FA3), from the published result of the year's exam bound to
   * that term in this class: what its parts added up to, never its own scheme mark. Null when
   * that exam is not published.
   */
  private async earlierExam(ctx: ClassContext, termKey: string): Promise<EarlierExam | null> {
    // One statement: the results and "published" read together (review round 2). Never locked:
    // two schemes may order the same terms differently.
    const rows = await this.db.tx.examResult.findMany({
      where: {
        examClass: {
          id: { not: ctx.examClass.id },
          classLevelId: ctx.examClass.classLevelId,
          assessmentTermKey: termKey,
          isPublished: true,
          exam: { academicYearId: ctx.exam.academicYearId },
        },
      },
      orderBy: { examClassId: 'asc' },
      select: {
        examClassId: true,
        publishedVersion: true,
        studentId: true,
        subjects: true,
        examClass: { select: { exam: { select: { endsOn: true } } } },
      },
    });
    if (rows.length === 0) return null;
    // One exam per term (TERM_TAKEN): the first, should two ever be found.
    const source = {
      examClassId: rows[0]!.examClassId,
      publishedVersion: rows[0]!.publishedVersion,
    };
    const totals = new Map<string, ExamTotal>();
    // FA4: the term's parts as published (a feed of an earlier term is never read again).
    const feeds = new Map<string, { aggregateH: number | null; outOf: number }>();
    const lines = new Set<string>();
    let endsOn: IsoDate | undefined;
    for (const r of rows.filter((x) => x.examClassId === source.examClassId)) {
      for (const x of r.subjects as unknown as SnapshotSubject[]) {
        lines.add(`${x.subjectId}:${r.studentId}`);
        endsOn ??= x.scheme?.termEndsOn;
        for (const c of x.scheme?.terms.find((t) => t.key === termKey)?.components ?? []) {
          feeds.set(`${x.subjectId}:${r.studentId}:${c.key}`, {
            aggregateH: c.aggregate.aggregateH,
            outOf: c.aggregate.outOf,
          });
        }
        if (x.fullMarks <= 0 || x.status === 'INCOMPLETE') continue;
        // Published before FA3 or without a scheme: its marks are the parts' sum.
        const exam = x.scheme?.exam ?? { scoreH: x.obtainedH, absent: x.status === 'ABSENT' };
        totals.set(`${x.subjectId}:${r.studentId}`, { ...exam, fullMarks: x.fullMarks });
      }
    }
    // The day stored at publish; an exam published before FA4 has only its live dates.
    return {
      totals,
      feeds,
      lines,
      endsOn: endsOn ?? dateFromDb(rows[0]!.examClass.exam.endsOn),
      ...source,
    };
  }

  private async check(
    ctx: ClassContext,
    live: Awaited<ReturnType<ExamResultsService['computeLive']>>,
  ): Promise<PublishCheck> {
    const tx = this.db.tx;
    const sheets = await tx.examMarkSheet.findMany({
      where: { examSubjectId: { in: ctx.subjects.map((s) => s.id) } },
      select: { examSubjectId: true, sectionId: true, status: true },
    });
    const sections = await this.sectionNames(ctx);
    const unlocked: PublishCheck['blockers']['unlockedSheets'] = [];
    for (const s of ctx.subjects) {
      const sectionIds = new Set(
        live.outcome.students
          .filter((st) => st.subjects.some((x) => x.examSubjectId === s.id))
          .map((st) => st.sectionId),
      );
      for (const sectionId of sectionIds) {
        const sheet = sheets.find((x) => x.examSubjectId === s.id && x.sectionId === sectionId);
        if (sheet?.status !== 'LOCKED') {
          unlocked.push({
            examSubjectId: s.id,
            subject: s.subject,
            section: { id: sectionId, name: sections.get(sectionId) ?? '' },
            status: sheet?.status ?? 'DRAFT',
          });
        }
      }
    }
    // A subject someone sits but without parts (full marks 0) has nothing to grade (review of #66).
    const subjectsWithoutMarks = ctx.subjects
      .filter(
        (s) =>
          s.components.length === 0 &&
          live.outcome.students.some((st) => st.subjects.some((x) => x.examSubjectId === s.id)),
      )
      .map((s) => ({ examSubjectId: s.id, subject: s.subject }));
    const drift = await this.exams.rosterDrift(ctx.exam.id, ctx.examClass.classLevelId);
    const pools = new Set(
      ctx.subjects.filter((s) => s.isElective).map((s) => s.studyGroupId ?? '*'),
    );
    // A scheme's blocker or warning with its subject and section named (FA3).
    const issue = <C extends string>(b: SchemeIssue<C>) => ({
      code: b.code,
      subject:
        (b.subjectId && ctx.subjects.find((s) => s.subjectId === b.subjectId)?.subject) || null,
      section: b.sectionId ? { id: b.sectionId, name: sections.get(b.sectionId) ?? '' } : null,
      termKey: b.termKey,
      count: b.count,
    });
    const missingChoices = live.candidates.filter(
      (c) => (pools.has('*') || pools.has(c.studyGroupId ?? '')) && c.choices.length === 0,
    ).length;
    return {
      examClassId: ctx.examClass.id,
      isPublished: ctx.examClass.isPublished,
      publishedVersion: ctx.examClass.publishedVersion,
      publishedAt: ctx.examClass.publishedAt?.toISOString() ?? null,
      stale: await this.isStale(ctx),
      blockers: {
        unlockedSheets: unlocked,
        incompleteStudents: live.outcome.incomplete.length,
        subjectsWithoutMarks,
        scheme: (live.scheme?.blockers ?? []).map(issue),
      },
      warnings: {
        rosterChanges: drift,
        missingChoices,
        scheme: (live.scheme?.warnings ?? []).map(issue),
      },
      students: live.outcome.students.length,
    };
  }

  /** Marks or remarks changed after the last publish. */
  private async isStale(ctx: ClassContext): Promise<boolean> {
    const at = ctx.examClass.publishedAt;
    if (!ctx.examClass.isPublished || !at) return false;
    const tx = this.db.tx;
    const [sheet, remark] = await Promise.all([
      tx.examMarkSheet.findFirst({
        where: { examSubjectId: { in: ctx.subjects.map((s) => s.id) }, updatedAt: { gt: at } },
        select: { id: true },
      }),
      tx.examCandidate.findFirst({
        where: {
          examId: ctx.exam.id,
          classLevelId: ctx.examClass.classLevelId,
          remarksAt: { gt: at },
        },
        select: { id: true },
      }),
    ]);
    return !!sheet || !!remark;
  }

  private async attendanceFor(ctx: ClassContext, studentIds: string[]) {
    if (!ctx.exam.attendanceFrom || !ctx.exam.attendanceTo) return null;
    const modules = await this.tenantAccess.getEnabledModules(this.tenantId);
    if (!modules.includes('ATTENDANCE')) return null;
    return this.attendance.percentByStudent(
      studentIds,
      dateFromDb(ctx.exam.attendanceFrom),
      dateFromDb(ctx.exam.attendanceTo),
    );
  }

  private async sectionNames(ctx: ClassContext): Promise<Map<string, string>> {
    const rows = await this.db.tx.section.findMany({
      where: { academicYearId: ctx.exam.academicYearId, classLevelId: ctx.examClass.classLevelId },
      select: { id: true, name: true },
    });
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  /** Admins read every section; a teacher of the section (section_teachers) reads that one. */
  private async assertSectionReader(
    caller: ExamCaller,
    sectionId: string | undefined,
  ): Promise<void> {
    if (caller.isAdmin) return;
    if (!sectionId) throw new ForbiddenException('Pick your section');
    const row = await this.db.tx.sectionTeacher.findFirst({
      where: { sectionId, userId: caller.userId },
      select: { id: true },
    });
    if (!row) throw apiError(403, 'NOT_ASSIGNED', 'You do not teach this section');
  }

  private async assertClassTeacher(caller: ExamCaller, sectionId: string): Promise<void> {
    if (caller.isAdmin) return;
    const row = await this.db.tx.sectionTeacher.findFirst({
      where: { sectionId, userId: caller.userId, isClassTeacher: true },
      select: { id: true },
    });
    if (!row) throw apiError(403, 'NOT_CLASS_TEACHER', 'Only the class teacher writes remarks');
  }
}

type SnapshotScheme = {
  id: string;
  nameBn: string;
  nameEn: string;
  content: AssessmentSchemeContent;
};

/** The schemes a class's publish used, as they were (its grading snapshot). */
function snapshotSchemes(ctx: { examClass: { gradingSnapshot: unknown } }): SnapshotScheme[] {
  const g = ctx.examClass.gradingSnapshot as { assessment?: { schemes?: SnapshotScheme[] } } | null;
  return g?.assessment?.schemes ?? [];
}

/**
 * FA3c: a subject's breakdown for the report card, from the snapshot alone: the numbers as
 * published and the names of the scheme as it was (a key stands in when the class's grading
 * snapshot has no copy of it).
 */
function schemeOnCard(
  b: NonNullable<SnapshotSubject['scheme']>,
  schemes: SnapshotScheme[],
): ReportCardScheme {
  const scheme = schemes.find((x) => x.id === b.schemeId);
  return {
    nameBn: scheme?.nameBn ?? '',
    nameEn: scheme?.nameEn ?? '',
    terms: b.terms.map((t) => {
      const term = scheme?.content.terms.find((x) => x.key === t.key);
      return {
        key: t.key,
        nameBn: term?.nameBn ?? t.key,
        nameEn: term?.nameEn ?? t.key,
        contributionH: t.contributionH,
        shareH: t.shareH,
        parts: t.components.map((c) => {
          const part = term?.components.find((x) => x.key === c.key);
          return {
            key: c.key,
            nameBn: part?.nameBn ?? c.key,
            nameEn: part?.nameEn ?? c.key,
            counted: c.aggregate.counted,
            aggregateH: c.aggregate.aggregateH,
            outOf: c.aggregate.outOf,
            contributionH: c.contributionH,
            shareH: c.shareH,
          };
        }),
      };
    }),
  };
}

const toCell = (x: SnapshotSubject) => ({
  examSubjectId: x.examSubjectId,
  optional: x.optional,
  status: x.status,
  obtainedH: x.obtainedH,
  fullMarks: x.fullMarks,
  letter: x.letter,
  gradePoint: x.gradePoint,
  passed: x.passed,
  marks: x.marks,
});

const CSV_LABELS = {
  bn: {
    position: 'মেধাক্রম',
    roll: 'রোল',
    section: 'শাখা',
    id: 'আইডি',
    name: 'নাম',
    grade: 'গ্রেড',
    total: 'মোট',
    percent: 'শতাংশ',
    gpa: 'জিপিএ',
    division: 'ডিভিশন',
    result: 'ফলাফল',
    pass: 'পাস',
    fail: 'ফেল',
    absent: 'অনুপস্থিত',
    subject: 'বিষয়',
    term: 'পর্ব',
    part: 'অংশ',
    got: 'প্রাপ্ত',
    of: 'পূর্ণমান',
    line: 'যোগ হলো',
    share: 'বরাদ্দ',
    subjectTotal: 'বিষয়ের মোট',
  },
  en: {
    position: 'Position',
    roll: 'Roll',
    section: 'Section',
    id: 'ID',
    name: 'Name',
    grade: 'Grade',
    total: 'Total',
    percent: 'Percent',
    gpa: 'GPA',
    division: 'Division',
    result: 'Result',
    pass: 'Pass',
    fail: 'Fail',
    absent: 'Absent',
    subject: 'Subject',
    term: 'Term',
    part: 'Part',
    got: 'Got',
    of: 'Full marks',
    line: 'Counts',
    share: 'Share',
    subjectTotal: 'Subject total',
  },
} as const;
