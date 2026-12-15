import { Injectable, Module } from '@nestjs/common';
import { Db } from '../tenancy/db.service.js';

/** Attendance kept for a student, for other modules (CLAUDE.md rule 4). */
@Injectable()
export class AttendanceUsage {
  constructor(private readonly db: Db) {}

  /** Attendance records of the student in registers of that year's sections. */
  recordsInYear(studentId: string, academicYearId: string): Promise<number> {
    return this.db.tx.attendanceRecord.count({
      where: { studentId, session: { section: { academicYearId } } },
    });
  }

  /** recordsInYear for many students at once: only those with any (undoing a promotion run). */
  async recordsInYearByStudent(
    studentIds: string[],
    academicYearId: string,
  ): Promise<Map<string, number>> {
    if (studentIds.length === 0) return new Map();
    const rows = await this.db.tx.attendanceRecord.groupBy({
      by: ['studentId'],
      where: { studentId: { in: studentIds }, session: { section: { academicYearId } } },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.studentId, r._count._all]));
  }
}

/** No imports, so any module may use it without a cycle. */
@Module({ providers: [AttendanceUsage], exports: [AttendanceUsage] })
export class AttendanceUsageModule {}
