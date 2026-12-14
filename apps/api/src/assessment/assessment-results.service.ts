import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  ASSESSMENT_LIMITS,
  addDays,
  assessmentSource,
  assessmentSpecOf,
  dateFromDb,
  feedInstances,
  feedPointsOk,
  isFeed,
  type FeedSource,
  overrideFits,
  schemeSubjectResult,
  type AssessmentInstanceScore,
  type AssessmentKind,
  type AssessmentSchemeContent,
  type FeedDay,
  type IsoDate,
  type SchemePreviewInput,
  type SchemeSubjectResult,
} from '@jantrik/shared';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { HifzService } from '../hifz/hifz.service.js';
import { LessonEvalService } from '../lesson-eval/lesson-eval.service.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';
import { AssessmentSchemesService } from './assessment-schemes.service.js';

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
  | 'NO_ASSESSMENTS'
  | 'MAKE_UP_PENDING'
  | 'TERM_NOT_PUBLISHED'
  | 'FEED_NOT_READY'
  /** FA4: an earlier term published without this feed part (republish it). */
  | 'FEED_NOT_PUBLISHED'
  // FA3b: a section's override waiting for approval, or no longer fitting the subject's scheme.
  | 'OVERRIDE_PROPOSED'
  | 'OVERRIDE_OUT_OF_DATE';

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
  /** The exam's last day when it was published: a later term's feed starts the day after (FA4). */
  endsOn: IsoDate;
  /** `${subjectId}:${studentId}` with a published line, so a missing feed part is told apart. */
  lines: ReadonlySet<string>;
  /**
   * The term's parts as published, by `${subjectId}:${studentId}:${componentKey}`: a feed of an
   * earlier term counts as published, never read again (FA4).
   */
  feeds: ReadonlyMap<string, { aggregateH: number | null; outOf: number }>;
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
  /** This exam's last day: the end of this term's feed (FA4). */
  termEndsOn: IsoDate;
  /** Publishing: the class's columns are held FOR SHARE, so no save lands meanwhile. */
  lock?: boolean;
  /** The recalculation preview (FA3b-2): grade as if this change were made. Never with `lock`. */
  whatIf?: SchemeWhatIf;
}

/** An override approved, or a scheme with other numbers (its terms and parts as sent). */
export type SchemeWhatIf =
  { overrideId: string } | { schemeId: string; content: AssessmentSchemeContent };

/** An override's copy with the subject's scheme's feed points tables (its parts sit in the same places). */
function withBasePoints(
  base: AssessmentSchemeContent,
  copy: AssessmentSchemeContent,
): AssessmentSchemeContent {
  return {
    terms: copy.terms.map((term, i) => ({
      ...term,
      components: term.components.map((c, j) => {
        const b = base.terms[i]?.components[j];
        return b && isFeed(assessmentSource(c.kind)) ? { ...c, points: b.points ?? null } : c;
      }),
    })),
  };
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
    private readonly schemes: AssessmentSchemesService,
    private readonly lessonEval: LessonEvalService,
    private readonly hifz: HifzService,
    private readonly tenantAccess: TenantAccessService,
  ) {}

  private get tenantId(): string {
    return this.context.requirePrincipal().tenantId!;
  }

  /**
   * The preview's change, checked (FA3b-2) as the real step checks it, so the preview never shows
   * what Approve or Save would refuse: an override of this class and year waiting for approval
   * and still fitting the subject's scheme (409 OUT_OF_DATE, as a decision); or one of the
   * office's schemes this class uses (422 NOT_USED), with content a save accepts (409
   * KEYS_IN_USE). Never an override's copy (404).
   */
  async whatIf(
    input: SchemePreviewInput,
    academicYearId: string,
    classLevelId: string,
  ): Promise<SchemeWhatIf> {
    const tx = this.db.tx;
    const assigned = await tx.assessmentSchemeAssignment.findMany({
      where: { academicYearId, classLevelId },
      select: { subjectId: true, scheme: { select: { id: true, spec: true } } },
    });
    if (input.overrideId) {
      const o = await tx.assessmentSchemeOverride.findUnique({
        where: { id: input.overrideId },
        select: {
          id: true,
          academicYearId: true,
          classLevelId: true,
          subjectId: true,
          status: true,
          baseSchemeId: true,
          scheme: { select: { spec: true } },
        },
      });
      if (!o) throw new NotFoundException('Override not found');
      if (o.academicYearId !== academicYearId || o.classLevelId !== classLevelId) {
        throw apiError(422, 'OTHER_CLASS', 'This override is for another class or year');
      }
      if (o.status !== 'PROPOSED') {
        throw apiError(409, 'NOT_PROPOSED', 'Only an override waiting for approval is previewed');
      }
      const current = (
        assigned.find((a) => a.subjectId === o.subjectId) ??
        assigned.find((a) => a.subjectId === null)
      )?.scheme;
      if (
        current?.id !== o.baseSchemeId ||
        !overrideFits(
          current.spec as unknown as AssessmentSchemeContent,
          o.scheme.spec as unknown as AssessmentSchemeContent,
        )
      ) {
        throw apiError(409, 'OUT_OF_DATE', 'The subject’s scheme changed: propose it again');
      }
      return { overrideId: o.id };
    }
    const scheme = await tx.assessmentScheme.findFirst({
      where: { id: input.schemeId!, override: null },
      select: { id: true, spec: true },
    });
    if (!scheme) throw new NotFoundException('Scheme not found');
    if (!assigned.some((a) => a.scheme.id === scheme.id)) {
      throw apiError(422, 'NOT_USED', 'This class does not use the scheme this year');
    }
    const content = input.content as AssessmentSchemeContent;
    await this.schemes.keepKeysInUse(
      scheme.id,
      content,
      scheme.spec as unknown as AssessmentSchemeContent,
    );
    return { schemeId: scheme.id, content };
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
    if (input.lock && input.whatIf) throw new Error('A preview never publishes');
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
    const whatIf = input.whatIf;
    // The preview's scheme with other numbers, wherever the class uses it.
    const edited = <T extends { id: string; spec: Prisma.JsonValue }>(scheme: T): T =>
      whatIf && 'schemeId' in whatIf && scheme.id === whatIf.schemeId
        ? { ...scheme, spec: whatIf.content as unknown as Prisma.JsonValue }
        : scheme;
    const assigned = (
      await tx.assessmentSchemeAssignment.findMany({
        where: { academicYearId: input.academicYearId, classLevelId: input.classLevelId },
        select: {
          subjectId: true,
          scheme: { select: { id: true, version: true, nameBn: true, nameEn: true, spec: true } },
        },
      })
    ).map((a) => ({ ...a, scheme: edited(a.scheme) }));
    const classDefault = assigned.find((a) => a.subjectId === null)?.scheme ?? null;
    const schemeOf = (subjectId: string) =>
      assigned.find((a) => a.subjectId === subjectId)?.scheme ?? classDefault;
    // FA3b: a section's override (read under the class level's lock, as the assignments).
    const overrides = (
      await tx.assessmentSchemeOverride.findMany({
        where: { academicYearId: input.academicYearId, classLevelId: input.classLevelId },
        select: {
          id: true,
          sectionId: true,
          subjectId: true,
          status: true,
          baseSchemeId: true,
          scheme: { select: { id: true, version: true, nameBn: true, nameEn: true, spec: true } },
        },
      })
    ).map((o) =>
      // The preview's override approved (an approval keeps its numbers as they are).
      whatIf && 'overrideId' in whatIf && o.id === whatIf.overrideId
        ? { ...o, status: 'APPROVED' as const }
        : o,
    );

    // The subjects graded by a scheme, with the terms counted: one plan a scheme, for the
    // sections it grades (the subject's, or a section's approved override of it).
    const plans = input.subjects.flatMap((subject) => {
      const base = schemeOf(subject.subjectId);
      if (!base || subject.fullMarks <= 0) return [];
      const baseContent = base.spec as unknown as AssessmentSchemeContent;
      const at = baseContent.terms.findIndex((t) => t.key === input.termKey);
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
      const bySection = new Map<string, typeof base>();
      for (const sectionId of new Set(sitting.map((st) => st.sectionId))) {
        const o = overrides.find(
          (x) => x.sectionId === sectionId && x.subjectId === subject.subjectId,
        );
        if (!o || o.status === 'REJECTED') continue;
        const count = sitting.filter((st) => st.sectionId === sectionId).length;
        const fits =
          o.baseSchemeId === base.id &&
          overrideFits(baseContent, o.scheme.spec as unknown as AssessmentSchemeContent);
        if (o.status === 'PROPOSED' || !fits) {
          // Graded by the subject's scheme meanwhile (the preview), never published so. Out of
          // date first: a proposed one that no longer fits cannot be approved as it is.
          out.blockers.push({
            code: fits ? 'OVERRIDE_PROPOSED' : 'OVERRIDE_OUT_OF_DATE',
            subjectId: subject.subjectId,
            sectionId,
            termKey: null,
            count,
          });
          continue;
        }
        bySection.set(sectionId, o.scheme);
      }
      const groups = new Map<string, { scheme: typeof base; sitting: typeof sitting }>();
      if (sitting.length === 0) groups.set(base.id, { scheme: base, sitting: [] });
      for (const st of sitting) {
        const scheme = bySection.get(st.sectionId) ?? base;
        const group = groups.get(scheme.id) ?? { scheme, sitting: [] };
        group.sitting.push(st);
        groups.set(scheme.id, group);
      }
      return [...groups.values()].map(({ scheme, sitting: theirs }) => {
        const own = scheme.spec as unknown as AssessmentSchemeContent;
        // An override keeps the scheme's points tables (FA4, review round 1).
        const content = scheme.id === base.id ? own : withBasePoints(baseContent, own);
        // An override keeps the scheme's terms and parts: the same terms counted.
        const spec = { terms: assessmentSpecOf(content).terms.slice(0, at + 1) };
        // The columns are made under the subject's scheme, whichever grades them.
        return { subject, scheme, columnSchemeId: base.id, content, spec, sitting: theirs };
      });
    });
    if (plans.length === 0) return out;

    const termKeys = [...new Set(plans.flatMap((p) => p.spec.terms.map((t) => t.key)))];
    const columns = await tx.assessment.findMany({
      where: {
        academicYearId: input.academicYearId,
        classLevelId: input.classLevelId,
        schemeId: { in: [...new Set(plans.map((p) => p.columnSchemeId))] },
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
    // The subjects waiting for each term (a subject with an override has two plans).
    const notPublished = new Map<string, Set<string>>();
    for (const p of plans) {
      for (const term of p.spec.terms) {
        if (term.key === input.termKey) continue;
        if (!term.components.some((c) => assessmentSource(c.kind) === 'EXAM')) continue;
        if (!earlier.has(term.key)) earlier.set(term.key, await input.earlierExam(term.key));
        if (earlier.get(term.key) === null) {
          notPublished.set(
            term.key,
            (notPublished.get(term.key) ?? new Set<string>()).add(p.subject.subjectId),
          );
        }
      }
    }
    for (const [termKey, subjects] of notPublished) {
      out.blockers.push({
        code: 'TERM_NOT_PUBLISHED',
        subjectId: null,
        sectionId: null,
        termKey,
        count: subjects.size,
      });
    }

    // FA4: the lesson evaluation feed and (FA4-H) the Hifz feed, each while its module is on;
    // read once a window.
    const feedOf =
      (source: FeedSource) => (t: { components: readonly { kind: AssessmentKind }[] }) =>
        t.components.some((c) => assessmentSource(c.kind) === source);
    const lessonFeed = feedOf('LESSON_EVAL');
    const hifzFeed = feedOf('HIFZ');
    const lessonSubjects = [
      ...new Set(
        plans.filter((p) => p.spec.terms.some(lessonFeed)).map((p) => p.subject.subjectId),
      ),
    ];
    const anyHifz = plans.some((p) => p.spec.terms.some(hifzFeed));
    const modules =
      lessonSubjects.length > 0 || anyHifz
        ? await this.tenantAccess.getEnabledModules(this.tenantId)
        : [];
    const lessonOn = lessonSubjects.length > 0 && modules.includes('LESSON_EVAL');
    const hifzOn = anyHifz && modules.includes('HIFZ');
    const feedSwitch: Record<FeedSource, boolean> = { LESSON_EVAL: lessonOn, HIFZ: hifzOn };
    const feedOn = (source: FeedSource) => feedSwitch[source];
    let yearStart: IsoDate | undefined;
    const yearStartsOn = async () =>
      (yearStart ??= dateFromDb(
        (
          await tx.academicYear.findUniqueOrThrow({
            where: { id: input.academicYearId },
            select: { startDate: true },
          })
        ).startDate,
      ));
    const windows = new Map<string, Map<string, FeedDay[]>>();
    const lessonDays = async (from: IsoDate, to: IsoDate) => {
      const k = `${from}:${to}`;
      if (!windows.has(k)) {
        const byKey = new Map<string, FeedDay[]>();
        for (const r of await this.lessonEval.marksFor({
          studentIds: input.students.map((st) => st.studentId),
          subjectIds: lessonSubjects,
          from,
          to,
        })) {
          const key = `${r.subjectId}:${r.studentId}`;
          const list = byKey.get(key) ?? [];
          list.push({ date: r.date, mark: r.mark });
          byKey.set(key, list);
        }
        windows.set(k, byKey);
      }
      return windows.get(k)!;
    };
    // The Hifz feed's lessons, by student (a Hifz lesson has no subject: every Hifz part counts
    // the student's lessons of the window).
    const hifzWindows = new Map<string, Map<string, FeedDay[]>>();
    const hifzDays = async (from: IsoDate, to: IsoDate) => {
      const k = `${from}:${to}`;
      if (!hifzWindows.has(k)) {
        const byStudent = new Map<string, FeedDay[]>();
        for (const r of await this.hifz.lessonsFor({
          studentIds: input.students.map((st) => st.studentId),
          from,
          to,
        })) {
          const list = byStudent.get(r.studentId) ?? [];
          list.push({ date: r.date, mark: r.quality });
          byStudent.set(r.studentId, list);
        }
        hifzWindows.set(k, byStudent);
      }
      return hifzWindows.get(k)!;
    };

    // An earlier term published without a feed part: the students by `${subjectId}:${termKey}`.
    const feedUnpublished = new Map<string, Set<string>>();
    const fed = new Set<string>();
    for (const p of plans) {
      const { subject, scheme } = p;
      const mine = columns.filter(
        (c) => c.subjectId === subject.subjectId && c.schemeId === p.columnSchemeId,
      );
      // A feed not ready (FA4): its module off (lesson evaluation, or Hifz for FA4-H), no points
      // table (a scheme saved before FA4) or a term without an exam (nothing ends the window).
      const feeds = p.spec.terms.flatMap((t) =>
        t.components.filter((c) => {
          const source = assessmentSource(c.kind);
          return (
            isFeed(source) &&
            (!feedOn(source) ||
              !feedPointsOk(source, c.points) ||
              !t.components.some((x) => assessmentSource(x.kind) === 'EXAM'))
          );
        }),
      );
      // Once a subject: an override has the same parts.
      if (feeds.length > 0 && !fed.has(subject.subjectId)) {
        fed.add(subject.subjectId);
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
      // This term's lesson evaluations: from the day after the latest earlier term's exam (the
      // year's first day) to this exam's last day.
      let days: Map<string, FeedDay[]> | null = null;
      let hifzByStudent: Map<string, FeedDay[]> | null = null;
      const current = p.spec.terms.find((t) => t.key === input.termKey);
      const windowFrom = async () => {
        const lastEnd = p.spec.terms.reduce<IsoDate | null>((a, t) => {
          const end = t.key === input.termKey ? undefined : earlier.get(t.key)?.endsOn;
          return end && (a === null || end > a) ? end : a;
        }, null);
        return lastEnd ? addDays(lastEnd, 1) : await yearStartsOn();
      };
      if (lessonOn && current && lessonFeed(current)) {
        days = await lessonDays(await windowFrom(), input.termEndsOn);
      }
      if (hifzOn && current && hifzFeed(current)) {
        hifzByStudent = await hifzDays(await windowFrom(), input.termEndsOn);
      }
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
            } else if (isFeed(source)) {
              if (term.key === input.termKey) {
                // This term's days (none while the feed is not ready: a blocker above): a lesson
                // evaluation's of this subject, or (FA4-H) every Hifz lesson of the student.
                const feedDays =
                  source === 'HIFZ'
                    ? hifzByStudent?.get(st.studentId)
                    : days?.get(`${subject.subjectId}:${st.studentId}`);
                const fedOn = source === 'HIFZ' ? hifzByStudent : days;
                scores[c.key] =
                  fedOn && c.points && feedPointsOk(source, c.points)
                    ? feedInstances(c.points, feedDays ?? [])
                    : [];
              } else {
                // An earlier term's, as published: its aggregate, one instance. A student with a
                // published line but not this part: that term was published without it (a
                // blocker); one without a line (joined later) counts nothing, as for the exam.
                const e = earlier.get(term.key);
                const line = `${subject.subjectId}:${st.studentId}`;
                const f = e?.feeds.get(`${line}:${c.key}`);
                if (!f && e?.lines.has(line)) {
                  const k = `${subject.subjectId}:${term.key}`;
                  feedUnpublished.set(k, (feedUnpublished.get(k) ?? new Set()).add(st.studentId));
                }
                scores[c.key] =
                  f &&
                  f.aggregateH !== null &&
                  Number.isInteger(f.outOf) &&
                  f.outOf >= 1 &&
                  f.outOf <= ASSESSMENT_LIMITS.subjectFullMarks &&
                  f.aggregateH >= 0 &&
                  f.aggregateH <= f.outOf * 100
                    ? [
                        {
                          order: 0,
                          fullMarks: f.outOf,
                          scoreH: f.aggregateH,
                          absent: false,
                          madeUpH: null,
                        },
                      ]
                    : [];
              }
            }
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
    for (const [k, students] of feedUnpublished) {
      const [subjectId, termKey] = k.split(':') as [string, string];
      out.blockers.push({
        code: 'FEED_NOT_PUBLISHED',
        subjectId,
        sectionId: null,
        termKey,
        count: students.size,
      });
    }

    const useOf = (schemeId: string, termKeys: string[], subjectId: string) => {
      let use = out.uses.find((u) => u.schemeId === schemeId);
      if (!use) {
        use = { schemeId, termKeys, subjectIds: [] };
        out.uses.push(use);
      }
      if (!use.subjectIds.includes(subjectId)) use.subjectIds.push(subjectId);
    };
    for (const p of plans) {
      const termKeys = p.spec.terms.map((t) => t.key);
      useOf(p.scheme.id, termKeys, p.subject.subjectId);
      // An override's columns are the subject's scheme's: they lock too (409 PUBLISHED).
      if (p.columnSchemeId !== p.scheme.id) {
        useOf(p.columnSchemeId, termKeys, p.subject.subjectId);
      }
      if (!out.schemes.some((x) => x.id === p.scheme.id)) {
        out.schemes.push({
          id: p.scheme.id,
          version: p.scheme.version,
          nameBn: p.scheme.nameBn,
          nameEn: p.scheme.nameEn,
          content: p.content,
        });
      }
    }
    // A subject graded by two schemes (an override) reports once: the counts added.
    out.blockers = mergeIssues(out.blockers);
    out.warnings = mergeIssues(out.warnings);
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

function mergeIssues<C extends string>(issues: SchemeIssue<C>[]): SchemeIssue<C>[] {
  const merged = new Map<string, SchemeIssue<C>>();
  for (const issue of issues) {
    const key = [issue.code, issue.subjectId, issue.sectionId, issue.termKey].join('|');
    const seen = merged.get(key);
    if (seen) seen.count += issue.count;
    else merged.set(key, { ...issue });
  }
  return [...merged.values()];
}
