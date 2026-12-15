import { Injectable } from '@nestjs/common';
import {
  fallingMarks,
  type FallingExamRef,
  type FallingInput,
  type FallingMarksReport,
  type ResultRow,
  type Tabulation,
} from '@jantrik/shared';
import { Db } from '../../tenancy/db.service.js';
import { ExamResultsService } from './exam-results.service.js';

type Falling = FallingMarksReport['students'][number];

/**
 * Students needing attention, the exams half (workload item d): per class, the two latest
 * published exams of the current year (by start date, then publish time), compared student by
 * student from the published snapshots (the same rows as the tabulation). Only students still
 * ACTIVE are listed. OWNER/ADMIN (the controller).
 */
@Injectable()
export class ExamAttentionService {
  constructor(
    private readonly db: Db,
    private readonly results: ExamResultsService,
  ) {}

  async falling(): Promise<FallingMarksReport> {
    const tx = this.db.tx;
    const published = await tx.examClass.findMany({
      where: { isPublished: true, exam: { academicYear: { isCurrent: true } } },
      orderBy: [{ exam: { startsOn: 'desc' } }, { publishedAt: 'desc' }],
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

    const classes: FallingMarksReport['classes'] = [];
    const found: (Omit<Falling, 'guardianPhone'> & { order: number })[] = [];
    for (const [order, { latest, previous }] of pairs.entries()) {
      const latestRef = examRef(latest);
      const previousRef = examRef(previous);
      const classLevel = {
        id: latest.classLevel.id,
        nameBn: latest.classLevel.nameBn,
        nameEn: latest.classLevel.nameEn,
      };
      classes.push({ classLevel, previous: previousRef, latest: latestRef });
      // Published snapshots: no live computation (both classes are published).
      const now = await this.results.tabulation(latest.exam.id, latest.id);
      const before = await this.results.tabulation(previous.exam.id, previous.id);
      const beforeRows = new Map(before.rows.map((r) => [r.studentId, r]));
      const subjects = subjectsById(now);
      for (const row of now.rows) {
        const old = beforeRows.get(row.studentId);
        if (!old) continue;
        const fell = fallingMarks(
          fallingInput(old, before),
          fallingInput(row, now),
          latest.exam.resultMode === 'GPA',
        );
        if (!fell) continue;
        found.push({
          order,
          id: row.studentId,
          studentCode: row.studentCode,
          nameBn: row.nameBn,
          nameEn: row.nameEn,
          roll: row.roll,
          section: row.section,
          classLevel,
          previous: { ...previousRef, percentH: old.percentH },
          latest: { ...latestRef, percentH: row.percentH },
          dropH: fell.dropH,
          newlyFailed: fell.newlyFailed.map((id) => subjects.get(id)!),
        });
      }
    }

    const ids = found.map((f) => f.id);
    const active =
      ids.length === 0
        ? new Set<string>()
        : new Set(
            (
              await tx.student.findMany({
                where: { id: { in: ids }, status: 'ACTIVE', deletedAt: null },
                select: { id: true },
              })
            ).map((s) => s.id),
          );
    const phones = await this.primaryPhones([...active]);
    const students = found
      .filter((f) => active.has(f.id))
      .sort(
        (a, b) =>
          (b.dropH ?? -1) - (a.dropH ?? -1) ||
          a.order - b.order ||
          a.section.name.localeCompare(b.section.name, 'bn') ||
          (a.roll ?? Number.MAX_SAFE_INTEGER) - (b.roll ?? Number.MAX_SAFE_INTEGER) ||
          a.studentCode.localeCompare(b.studentCode),
      )
      .map(({ order: _order, ...f }) => ({ ...f, guardianPhone: phones.get(f.id) ?? null }));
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

/** The tabulation's subjects by subject id (exam subjects differ between exams). */
const subjectsById = (t: Tabulation) =>
  new Map(
    t.subjects.map((s) => [
      s.subject.id,
      {
        id: s.subject.id,
        code: s.subject.code,
        nameBn: s.subject.nameBn,
        nameEn: s.subject.nameEn,
      },
    ]),
  );

function fallingInput(row: ResultRow, t: Tabulation): FallingInput {
  const subjectOf = new Map(t.subjects.map((s) => [s.examSubjectId, s.subject.id]));
  return {
    percentH: row.percentH,
    absentFromAll: row.subjects.length > 0 && row.subjects.every((s) => s.status === 'ABSENT'),
    subjects: row.subjects.flatMap((s) => {
      const subjectId = subjectOf.get(s.examSubjectId);
      return subjectId ? [{ subjectId, passed: s.passed, optional: s.optional }] : [];
    }),
  };
}
