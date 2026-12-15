import { Injectable, Module } from '@nestjs/common';
import { Db } from '../tenancy/db.service.js';

/** Dues of a student, for other modules (CLAUDE.md rule 4). */
@Injectable()
export class FeeUsage {
  constructor(private readonly db: Db) {}

  /** Dues of the student in that year (any status). */
  duesInYear(studentId: string, academicYearId: string): Promise<number> {
    return this.db.tx.feeDue.count({ where: { studentId, academicYearId } });
  }

  /** duesInYear for many students at once: only those with any (undoing a promotion run). */
  async duesInYearByStudent(
    studentIds: string[],
    academicYearId: string,
  ): Promise<Map<string, number>> {
    if (studentIds.length === 0) return new Map();
    const rows = await this.db.tx.feeDue.groupBy({
      by: ['studentId'],
      where: { studentId: { in: studentIds }, academicYearId },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.studentId, r._count._all]));
  }
}

/** No imports, so any module may use it without a cycle. */
@Module({ providers: [FeeUsage], exports: [FeeUsage] })
export class FeeUsageModule {}
