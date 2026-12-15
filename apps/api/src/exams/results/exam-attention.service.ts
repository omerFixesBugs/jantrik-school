import { Injectable } from '@nestjs/common';
import {
  fallingMarks,
  type FallingExamRef,
  type FallingInput,
  type FallingMarksReport,
} from '@jantrik/shared';
import { Db } from '../../tenancy/db.service.js';

type Falling = FallingMarksReport['students'][number];

/** One published result as the falling rule reads it (from the snapshot's subjects). */
interface ResultFacts {
  student_id: string;
  exam_class_id: string;
  percent_h: number;
  subjects: { subjectId: string; optional: boolean; status: string; passed: boolean }[] | null;
}

/**
 * Students needing attention, the exams half (workload item d): per class, the two latest
 * published exams of the current year (latest end date first, as ExamResultsReader orders them),
 * compared student by student from the published snapshots (`exam_results` of each class's
 * published version, the rows the tabulation shows). Read directly, in a fixed handful of
 * queries whatever the number of classes. Only students still ACTIVE and enrolled this year are
 * listed, with their current class, section and roll. OWNER/ADMIN (the controller).
 */
@Injectable()
export class ExamAttentionService {
  constructor(private readonly db: Db) {}

  async falling(): Promise<FallingMarksReport> {
    const tx = this.db.tx;
    const year = await tx.academicYear.findFirst({
      where: { isCurrent: true },
      select: { id: true },
    });
    if (!year) return { classes: [], students: [] };
    const published = await tx.examClass.findMany({
      where: { isPublished: true, exam: { academicYearId: year.id } },
      orderBy: [{ exam: { endsOn: 'desc' } }, { exam: { startsOn: 'desc' } }, { examId: 'desc' }],
      select: {
        id: true,
        exam: { select: { id: true, nameBn: true, nameEn: true, resultMode: true } },
        classLevel: { select: { id: true, nameBn: true, nameEn: true, sortOrder: true } },
      },
    });
    const byClass = new Map<string, typeof published>();
    for (const ec of published) {
      const list = byClass.get(ec.classLevel.id) ?? [];
      if (list.length < 2) byClass.set(ec.classLevel.id, [...list, ec]);
    }
    const pairs = [...byClass.values()]
      .filter((list) => list.length === 2)
      .map(([latest, previous]) => ({ latest: latest!, previous: previous! }))
      .sort((a, b) => a.latest.classLevel.sortOrder - b.latest.classLevel.sortOrder);
    const classes = pairs.map(({ latest, previous }) => ({
      classLevel: {
        id: latest.classLevel.id,
        nameBn: latest.classLevel.nameBn,
        nameEn: latest.classLevel.nameEn,
      },
      previous: examRef(previous),
      latest: examRef(latest),
    }));
    if (pairs.length === 0) return { classes, students: [] };

    // Each class's published version only; of the snapshot's subjects just what the rule needs.
    const examClassIds = pairs.flatMap((p) => [p.latest.id, p.previous.id]);
    const rows = await tx.$queryRaw<ResultFacts[]>`
      SELECT r.student_id, r.exam_class_id, r.percent_h,
        (SELECT jsonb_agg(jsonb_build_object(
            'subjectId', s->>'subjectId',
            'optional', (s->>'optional')::boolean,
            'status', s->>'status',
            'passed', (s->>'passed')::boolean))
          FROM jsonb_array_elements(r.subjects) s
          WHERE jsonb_typeof(r.subjects) = 'array') AS subjects
      FROM exam_results r
      JOIN exam_classes ec
        ON ec.tenant_id = r.tenant_id AND ec.id = r.exam_class_id
        AND ec.published_version = r.published_version
      WHERE r.exam_class_id = ANY(${examClassIds}::uuid[])`;
    const results = new Map<string, Map<string, ResultFacts>>();
    for (const r of rows) {
      const of = results.get(r.exam_class_id) ?? new Map<string, ResultFacts>();
      of.set(r.student_id, r);
      results.set(r.exam_class_id, of);
    }

    // A student who changed class mid-year can be in two pairs: the bigger fall is kept.
    const found = new Map<
      string,
      Pick<Falling, 'previous' | 'latest' | 'dropH'> & { newlyFailed: string[] }
    >();
    for (const { latest, previous } of pairs) {
      const before = results.get(previous.id) ?? new Map<string, ResultFacts>();
      for (const row of results.get(latest.id)?.values() ?? []) {
        const old = before.get(row.student_id);
        if (!old) continue;
        const fell = fallingMarks(
          fallingInput(old),
          fallingInput(row),
          latest.exam.resultMode === 'GPA',
        );
        if (!fell) continue;
        const kept = found.get(row.student_id);
        if (kept && (kept.dropH ?? -1) >= (fell.dropH ?? -1)) continue;
        found.set(row.student_id, {
          previous: { ...examRef(previous), percentH: old.percent_h },
          latest: { ...examRef(latest), percentH: row.percent_h },
          dropH: fell.dropH,
          newlyFailed: fell.newlyFailed,
        });
      }
    }
    if (found.size === 0) return { classes, students: [] };

    // Where each student is now (the attendance half shows the same), ACTIVE ones only.
    const ids = [...found.keys()];
    const failedIds = [...new Set([...found.values()].flatMap((f) => f.newlyFailed))];
    const [enrolments, subjects] = await Promise.all([
      tx.enrolment.findMany({
        where: {
          academicYearId: year.id,
          studentId: { in: ids },
          // As the attendance half: a section still in use.
          section: { isActive: true },
          student: { status: 'ACTIVE', deletedAt: null },
        },
        select: {
          roll: true,
          student: { select: { id: true, studentCode: true, nameBn: true, nameEn: true } },
          section: { select: { id: true, name: true, sortOrder: true } },
          classLevel: { select: { id: true, nameBn: true, nameEn: true, sortOrder: true } },
        },
      }),
      failedIds.length === 0
        ? Promise.resolve([])
        : tx.subject.findMany({
            where: { id: { in: failedIds } },
            select: { id: true, code: true, nameBn: true, nameEn: true },
          }),
    ]);
    // Phones only for those listed.
    const phones = await this.primaryPhones(enrolments.map((e) => e.student.id));
    const subjectById = new Map(subjects.map((s) => [s.id, s]));
    const students = enrolments
      .flatMap((e) => {
        const f = found.get(e.student.id);
        return f && e.section ? [{ e, section: e.section, f }] : [];
      })
      .sort(
        (a, b) =>
          (b.f.dropH ?? -1) - (a.f.dropH ?? -1) ||
          a.e.classLevel.sortOrder - b.e.classLevel.sortOrder ||
          a.section.sortOrder - b.section.sortOrder ||
          (a.e.roll ?? Number.MAX_SAFE_INTEGER) - (b.e.roll ?? Number.MAX_SAFE_INTEGER) ||
          a.e.student.studentCode.localeCompare(b.e.student.studentCode),
      )
      .map(({ e, section, f }): Falling => ({
        ...e.student,
        roll: e.roll,
        section: { id: section.id, name: section.name },
        classLevel: {
          id: e.classLevel.id,
          nameBn: e.classLevel.nameBn,
          nameEn: e.classLevel.nameEn,
        },
        guardianPhone: phones.get(e.student.id) ?? null,
        previous: f.previous,
        latest: f.latest,
        dropH: f.dropH,
        newlyFailed: f.newlyFailed.flatMap((id) => {
          const s = subjectById.get(id);
          return s ? [s] : [];
        }),
      }));
    return { classes, students };
  }

  /** The primary guardian's phone per student (as the result SMS finds the guardian). */
  private async primaryPhones(studentIds: string[]): Promise<Map<string, string>> {
    if (studentIds.length === 0) return new Map();
    const rows = await this.db.tx.studentGuardian.findMany({
      where: { studentId: { in: studentIds }, isPrimary: true },
      select: { studentId: true, guardian: { select: { phone: true } } },
    });
    return new Map(rows.map((r) => [r.studentId, r.guardian.phone]));
  }
}

const examRef = (ec: {
  id: string;
  exam: { id: string; nameBn: string; nameEn: string };
}): FallingExamRef => ({
  examId: ec.exam.id,
  examClassId: ec.id,
  nameBn: ec.exam.nameBn,
  nameEn: ec.exam.nameEn,
});

/** The rule's input from a snapshot: absent from every subject is not compared. */
function fallingInput(r: ResultFacts): FallingInput {
  const subjects = r.subjects ?? [];
  return {
    percentH: r.percent_h,
    absentFromAll: subjects.length > 0 && subjects.every((s) => s.status === 'ABSENT'),
    subjects: subjects.map((s) => ({
      subjectId: s.subjectId,
      passed: s.passed,
      optional: s.optional,
    })),
  };
}
