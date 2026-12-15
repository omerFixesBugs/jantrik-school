import { Injectable, Module } from '@nestjs/common';
import { Db } from '../../tenancy/db.service.js';

/** Exam rosters a student is on, for other modules (CLAUDE.md rule 4). */
@Injectable()
export class ExamUsage {
  constructor(private readonly db: Db) {}

  /** Exam rosters of that year with the student on them. */
  candidatesInYear(studentId: string, academicYearId: string): Promise<number> {
    return this.db.tx.examCandidate.count({ where: { studentId, exam: { academicYearId } } });
  }

  /** candidatesInYear for many students at once: only those on any (undoing a promotion run). */
  async candidatesInYearByStudent(
    studentIds: string[],
    academicYearId: string,
  ): Promise<Map<string, number>> {
    if (studentIds.length === 0) return new Map();
    const rows = await this.db.tx.examCandidate.groupBy({
      by: ['studentId'],
      where: { studentId: { in: studentIds }, exam: { academicYearId } },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.studentId, r._count._all]));
  }
}

/** No imports, so any module may use it without a cycle. */
@Module({ providers: [ExamUsage], exports: [ExamUsage] })
export class ExamUsageModule {}
