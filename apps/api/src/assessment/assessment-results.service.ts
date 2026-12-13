import { Injectable } from '@nestjs/common';
import {
  assessmentSource,
  assessmentSpecOf,
  schemeSubjectResult,
  type AssessmentInstanceScore,
  type AssessmentSchemeContent,
  type SchemeSubjectResult,
} from '@jantrik/shared';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';

/** One subject a class sits in an exam; the scheme's final mark is out of its full marks. */
export interface SchemeSubjectRef {
  examSubjectId: string;
  subjectId: string;
  fullMarks: number;
}

/** A student's exam total in a subject: an exam component's one instance. */
export interface ExamTotal {
  scoreH: number;
  absent: boolean;
  fullMarks: number;
}

export interface SchemeStudent {
  studentId: string;
  sectionId: string;
  /** This exam's totals by exam subject id, for the subjects the student sits. */
  exam: ReadonlyMap<string, ExamTotal>;
}

export type SchemeBlockerCode =
  'NO_ASSESSMENTS' | 'MAKE_UP_PENDING' | 'TERM_NOT_PUBLISHED' | 'FEED_NOT_READY';

/**
 * Shown, never stopping a publish (review round 1): students with a part where nothing counted
 * (it adds 0: absent from every class test left out, or missing from an earlier exam); cells not
 * entered; a subject whose scheme lacks this exam's term (graded from this exam, as before).
 */
export type SchemeWarningCode =
  'NOTHING_COUNTED' | 'NOT_ENTERED' | 'TERM_NOT_IN_SCHEME' | 'EXAM_NOT_COUNTED';

/** A blocker or a warning, with its count (parts, absences, subjects, students, cells). */
export interface SchemeIssue<C extends string> {
  code: C;
  /** Null for an earlier term's exam (it holds up every subject that counts it). */
  subjectId: string | null;
  sectionId: string | null;
  termKey: string | null;
  count: number;
}
export type SchemeBlocker = SchemeIssue<SchemeBlockerCode>;
export type SchemeWarning = SchemeIssue<SchemeWarningCode>;

/** An earlier term's exam, from its published result. */
export interface EarlierExam {
  /** By `${subjectId}:${studentId}`. */
  totals: ReadonlyMap<string, ExamTotal>;
  examClassId: string;
  publishedVersion: number;
}

export interface SchemeFinal {
  schemeId: string;
  version: number;
  /** The earlier terms' exams this result counted (a later card names them, as published). */
  earlier: { termKey: string; examClassId: string; publishedVersion: number }[];
  result: SchemeSubjectResult;
}

export interface SchemeResults {
  /** By `${examSubjectId}:${studentId}`. */
  finals: Map<string, SchemeFinal>;
  blockers: SchemeBlocker[];
  warnings: SchemeWarning[];
  /** What a publish records (assessment_scheme_uses): the columns it counted lock. */
  uses: { schemeId: string; termKeys: string[]; subjectIds: string[] }[];
  /** The schemes used, as they were (the class's grading snapshot keeps them). */
  schemes: {
    id: string;
    version: number;
    nameBn: string;
    nameEn: string;
    content: AssessmentSchemeContent;
  }[];
}

export interface SchemeComputeInput {
  academicYearId: string;
  classLevelId: string;
  /** The term this exam is (exam_classes.assessment_term_key). */
  termKey: string;
  subjects: readonly SchemeSubjectRef[];
  students: readonly SchemeStudent[];
  /**
   * An earlier term's exam, from its published result; null when no exam of that term is
   * published. The exams module reads its own tables.
   */
  earlierExam: (termKey: string) => Promise<EarlierExam | null>;
  /** Publishing: the class's columns are held FOR SHARE, so no save lands meanwhile. */
  lock?: boolean;
}

/**
 * A class's subjects graded by their assessment schemes (FA3, docs/exams.md): for the exams
 * module, which never reads assessment tables. The terms counted are the scheme's up to and
 * including the exam's own, weighted out of their sum; each part's aggregate comes from its
 * columns (entered by hand) or an exam's subject total (this exam for its own term, an earlier
 * term's from that exam's published result).
 */
@Injectable()
export class AssessmentResultsService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
  ) {}

  private get tenantId(): string {
    return this.context.requirePrincipal().tenantId!;
  }

  async compute(input: SchemeComputeInput): Promise<SchemeResults> {
    const tx = this.db.tx;
    const out: SchemeResults = {
      finals: new Map(),
      blockers: [],
      warnings: [],
      uses: [],
      schemes: [],
    };
    if (input.lock) {
      // After the exam class (FOR UPDATE, the caller's). The class first: a new column (create
      // holds it FOR SHARE) or an assignment change waits for the publish (review round 1).
      // Then the columns: a save holds its column FOR UPDATE.
      await tx.$queryRaw`SELECT id FROM class_levels WHERE id = ${input.classLevelId}::uuid
        FOR NO KEY UPDATE`;
      await tx.$queryRaw`SELECT id FROM assessments
        WHERE academic_year_id = ${input.academicYearId}::uuid
          AND class_level_id = ${input.classLevelId}::uuid
        FOR SHARE`;
    }
    const assigned = await tx.assessmentSchemeAssignment.findMany({
      where: { academicYearId: input.academicYearId, classLevelId: input.classLevelId },
      select: {
        subjectId: true,
        scheme: { select: { id: true, version: true, nameBn: true, nameEn: true, spec: true } },
      },
    });
    const classDefault = assigned.find((a) => a.subjectId === null)?.scheme ?? null;
    const schemeOf = (subjectId: string) =>
      assigned.find((a) => a.subjectId === subjectId)?.scheme ?? classDefault;

    // The subjects graded by a scheme, with the terms counted.
    const plans = input.subjects.flatMap((subject) => {
      const scheme = schemeOf(subject.subjectId);
      if (!scheme || subject.fullMarks <= 0) return [];
      const content = scheme.spec as unknown as AssessmentSchemeContent;
      const at = content.terms.findIndex((t) => t.key === input.termKey);
      const sitting = input.students.filter((st) => st.exam.has(subject.examSubjectId));
      if (at < 0) {
        out.warnings.push({
          code: 'TERM_NOT_IN_SCHEME',
          subjectId: subject.subjectId,
          sectionId: null,
          termKey: input.termKey,
          count: sitting.length,
        });
        return [];
      }
      const spec = { terms: assessmentSpecOf(content).terms.slice(0, at + 1) };
      return [{ subject, scheme, content, spec, sitting }];
    });
    if (plans.length === 0) return out;

    const termKeys = [...new Set(plans.flatMap((p) => p.spec.terms.map((t) => t.key)))];
    const columns = await tx.assessment.findMany({
      where: {
        academicYearId: input.academicYearId,
        classLevelId: input.classLevelId,
        schemeId: { in: [...new Set(plans.map((p) => p.scheme.id))] },
        subjectId: { in: plans.map((p) => p.subject.subjectId) },
        termKey: { in: termKeys },
      },
      // As the grid lists them: later columns have larger orders (LATEST).
      orderBy: [{ heldOn: 'asc' }, { title: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        sectionId: true,
        subjectId: true,
        schemeId: true,
        termKey: true,
        componentKey: true,
        fullMarks: true,
      },
    });
    const marks = columns.length
      ? await tx.assessmentMark.findMany({
          where: {
            assessmentId: { in: columns.map((c) => c.id) },
            OR: [{ scoreH: { not: null } }, { absent: true }],
          },
          select: {
            assessmentId: true,
            studentId: true,
            scoreH: true,
            absent: true,
            madeUpH: true,
          },
        })
      : [];
    const markOf = new Map(marks.map((m) => [`${m.assessmentId}:${m.studentId}`, m]));

    // An earlier term's exam, read once.
    const earlier = new Map<string, EarlierExam | null>();
    const notPublished = new Map<string, number>();
    for (const p of plans) {
      for (const term of p.spec.terms) {
        if (term.key === input.termKey) continue;
        if (!term.components.some((c) => assessmentSource(c.kind) === 'EXAM')) continue;
        if (!earlier.has(term.key)) earlier.set(term.key, await input.earlierExam(term.key));
        if (earlier.get(term.key) === null) {
          notPublished.set(term.key, (notPublished.get(term.key) ?? 0) + 1);
        }
      }
    }
    for (const [termKey, count] of notPublished) {
      out.blockers.push({
        code: 'TERM_NOT_PUBLISHED',
        subjectId: null,
        sectionId: null,
        termKey,
        count,
      });
    }

    for (const p of plans) {
      const { subject, scheme } = p;
      const mine = columns.filter(
        (c) => c.subjectId === subject.subjectId && c.schemeId === scheme.id,
      );
      const feeds = p.spec.terms
        .flatMap((t) => t.components)
        .filter((c) => {
          const source = assessmentSource(c.kind);
          return source === 'LESSON_EVAL' || source === 'HIFZ';
        });
      if (feeds.length > 0) {
        out.blockers.push({
          code: 'FEED_NOT_READY',
          subjectId: subject.subjectId,
          sectionId: null,
          termKey: null,
          count: feeds.length,
        });
      }
      // A part entered by hand needs a column in every section that sits the subject: this
      // term's, and an earlier term's without an exam (one with an exam was checked when that
      // exam was published, and is closed since; review rounds 1 and 2).
      const hasExam = (t: (typeof p.spec.terms)[number]) =>
        t.components.some((c) => assessmentSource(c.kind) === 'EXAM');
      const entered = p.spec.terms
        .filter((t) => t.key === input.termKey || !hasExam(t))
        .flatMap((t) =>
          t.components
            .filter((c) => assessmentSource(c.kind) === 'ENTRY')
            .map((c) => ({ termKey: t.key, key: c.key })),
        );
      for (const sectionId of new Set(p.sitting.map((st) => st.sectionId))) {
        const missing = entered.filter(
          (c) =>
            !mine.some(
              (col) =>
                col.sectionId === sectionId &&
                col.termKey === c.termKey &&
                col.componentKey === c.key,
            ),
        ).length;
        if (missing > 0) {
          out.blockers.push({
            code: 'NO_ASSESSMENTS',
            subjectId: subject.subjectId,
            sectionId,
            termKey: null,
            count: missing,
          });
        }
      }

      // This exam's term without an exam part: its marks only pass or fail the subject (FA-6).
      if (!hasExam(p.spec.terms.at(-1)!)) {
        out.warnings.push({
          code: 'EXAM_NOT_COUNTED',
          subjectId: subject.subjectId,
          sectionId: null,
          termKey: input.termKey,
          count: p.sitting.length,
        });
      }
      // The earlier exams counted, as published.
      const counted = p.spec.terms.flatMap((t) => {
        const from = t.key === input.termKey || !hasExam(t) ? null : earlier.get(t.key);
        return from
          ? [
              {
                termKey: t.key,
                examClassId: from.examClassId,
                publishedVersion: from.publishedVersion,
              },
            ]
          : [];
      });
      const pending = new Map<string, number>();
      const nothing = new Map<string, number>();
      const blanks = new Map<string, number>();
      const add = (m: Map<string, number>, k: string, n: number) => m.set(k, (m.get(k) ?? 0) + n);
      for (const st of p.sitting) {
        const scores: Record<string, AssessmentInstanceScore[]> = {};
        for (const term of p.spec.terms) {
          for (const c of term.components) {
            const source = assessmentSource(c.kind);
            if (source === 'ENTRY') {
              // The section's columns, and any other the student has a mark in (moved section).
              scores[c.key] = mine.flatMap((col, order) => {
                if (col.termKey !== term.key || col.componentKey !== c.key) return [];
                const m = markOf.get(`${col.id}:${st.studentId}`);
                if (col.sectionId !== st.sectionId) {
                  // Another section's column (the student moved): only what they got there. A
                  // make-up still due is left out: that grid no longer lists them (round 1).
                  if (!m || (m.absent && m.madeUpH === null && c.absentRule === 'MAKE_UP')) {
                    return [];
                  }
                }
                return [
                  {
                    order,
                    fullMarks: col.fullMarks,
                    scoreH: m?.scoreH ?? null,
                    absent: m?.absent ?? false,
                    madeUpH: m?.madeUpH ?? null,
                  },
                ];
              });
            } else if (source === 'EXAM') {
              const total =
                term.key === input.termKey
                  ? st.exam.get(subject.examSubjectId)
                  : earlier.get(term.key)?.totals.get(`${subject.subjectId}:${st.studentId}`);
              scores[c.key] = total ? [{ order: 0, ...total, madeUpH: null }] : [];
            }
            // LESSON_EVAL and HIFZ: FA4 (a blocker above until then).
          }
        }
        const result = schemeSubjectResult(p.spec, subject.fullMarks, scores);
        if (result.unresolved > 0) add(pending, st.sectionId, result.unresolved);
        if (result.noneCounted.length > 0) add(nothing, st.sectionId, 1);
        if (result.blank > 0) add(blanks, st.sectionId, result.blank);
        out.finals.set(`${subject.examSubjectId}:${st.studentId}`, {
          schemeId: scheme.id,
          version: scheme.version,
          earlier: counted,
          result,
        });
      }
      for (const [sectionId, count] of pending) {
        out.blockers.push({
          code: 'MAKE_UP_PENDING',
          subjectId: subject.subjectId,
          sectionId,
          termKey: null,
          count,
        });
      }
      for (const [code, counts] of [
        ['NOTHING_COUNTED', nothing],
        ['NOT_ENTERED', blanks],
      ] as const) {
        for (const [sectionId, count] of counts) {
          out.warnings.push({
            code,
            subjectId: subject.subjectId,
            sectionId,
            termKey: null,
            count,
          });
        }
      }
    }

    for (const p of plans) {
      let use = out.uses.find((u) => u.schemeId === p.scheme.id);
      if (!use) {
        use = { schemeId: p.scheme.id, termKeys: p.spec.terms.map((t) => t.key), subjectIds: [] };
        out.uses.push(use);
        out.schemes.push({
          id: p.scheme.id,
          version: p.scheme.version,
          nameBn: p.scheme.nameBn,
          nameEn: p.scheme.nameEn,
          content: p.content,
        });
      }
      use.subjectIds.push(p.subject.subjectId);
    }
    return out;
  }

  /** A publish: the schemes it used, so their counted columns lock (409 PUBLISHED). */
  async recordUses(
    examClassId: string,
    where: { academicYearId: string; classLevelId: string },
    uses: SchemeResults['uses'],
  ): Promise<void> {
    const tx = this.db.tx;
    await tx.assessmentSchemeUse.deleteMany({ where: { examClassId } });
    if (uses.length === 0) return;
    await tx.assessmentSchemeUse.createMany({
      data: uses.map((u) => ({
        tenantId: this.tenantId,
        examClassId,
        academicYearId: where.academicYearId,
        classLevelId: where.classLevelId,
        schemeId: u.schemeId,
        termKeys: u.termKeys,
        subjectIds: u.subjectIds,
      })),
    });
  }

  /** An unpublish: its columns open again. */
  async releaseUses(examClassId: string): Promise<void> {
    await this.db.tx.assessmentSchemeUse.deleteMany({ where: { examClassId } });
  }

  /** A column a published result counts takes no marks, edits or removal (409 PUBLISHED). */
  async assertNotCounted(column: {
    academicYearId: string;
    classLevelId: string;
    subjectId: string;
    schemeId: string;
    termKey: string;
  }): Promise<void> {
    const use = await this.db.tx.assessmentSchemeUse.findFirst({
      where: {
        academicYearId: column.academicYearId,
        classLevelId: column.classLevelId,
        schemeId: column.schemeId,
        termKeys: { has: column.termKey },
        subjectIds: { has: column.subjectId },
      },
      select: { id: true },
    });
    if (use) {
      throw apiError(409, 'PUBLISHED', 'A published result counts this term: unpublish it first');
    }
  }
}
