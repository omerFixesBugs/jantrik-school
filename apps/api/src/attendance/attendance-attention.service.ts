import { Injectable } from '@nestjs/common';
import {
  ATTENTION_SCHOOL_DAYS,
  dateFromDb,
  dateToDb,
  isLowAttendance,
  type LowAttendanceReport,
} from '@jantrik/shared';
import { Db } from '../tenancy/db.service.js';
import { AttendanceSettingsService } from './attendance-settings.service.js';
import { AttendanceStatsService } from './attendance-stats.service.js';

/**
 * Students needing attention, the attendance half (workload item d): ACTIVE students of the
 * current year whose present % over the institute's last ATTENTION_SCHOOL_DAYS school days (dates
 * on which any register of the year was taken, up to today) is below the institute's threshold.
 * Counted as everywhere else: each day's first register, LEAVE as the institute's setting says.
 */
@Injectable()
export class AttendanceAttentionService {
  constructor(
    private readonly db: Db,
    private readonly settings: AttendanceSettingsService,
    private readonly stats: AttendanceStatsService,
  ) {}

  async lowAttendance(): Promise<LowAttendanceReport> {
    const tx = this.db.tx;
    const { today, settings } = await this.settings.load();
    const base = {
      to: today,
      thresholdPercent: settings.attentionAttendancePercent,
      leaveCountsAsAbsent: settings.leaveCountsAsAbsent,
    };
    const year = await tx.academicYear.findFirst({
      where: { isCurrent: true },
      select: { id: true },
    });
    if (!year) return { ...base, from: null, schoolDays: 0, students: [] };

    const days = await tx.$queryRaw<{ date: Date }[]>`
      SELECT DISTINCT s.date
      FROM attendance_sessions s
      JOIN sections sec ON sec.tenant_id = s.tenant_id AND sec.id = s.section_id
      WHERE sec.academic_year_id = ${year.id}::uuid AND s.date <= ${dateToDb(today)}::date
      ORDER BY s.date DESC
      LIMIT ${ATTENTION_SCHOOL_DAYS}`;
    if (days.length === 0) return { ...base, from: null, schoolDays: 0, students: [] };
    const from = dateFromDb(days.at(-1)!.date);

    const enrolments = await tx.enrolment.findMany({
      where: {
        academicYearId: year.id,
        section: { isActive: true },
        student: { status: 'ACTIVE', deletedAt: null },
      },
      select: {
        roll: true,
        student: { select: { id: true, studentCode: true, nameBn: true, nameEn: true } },
        section: { select: { id: true, name: true, sortOrder: true } },
        classLevel: { select: { id: true, nameBn: true, nameEn: true, sortOrder: true } },
      },
    });
    const stats = await this.stats.percentByStudent(
      enrolments.map((e) => e.student.id),
      from,
      today,
    );
    const low = enrolments.flatMap((e) => {
      const { counts, percent } = stats.get(e.student.id)!;
      return percent !== null &&
        isLowAttendance(
          counts,
          percent,
          settings.attentionAttendancePercent,
          settings.leaveCountsAsAbsent,
        )
        ? [{ e, counts, percent }]
        : [];
    });
    low.sort(
      (a, b) =>
        a.percent - b.percent ||
        a.e.classLevel.sortOrder - b.e.classLevel.sortOrder ||
        (a.e.section?.sortOrder ?? 0) - (b.e.section?.sortOrder ?? 0) ||
        (a.e.roll ?? Number.MAX_SAFE_INTEGER) - (b.e.roll ?? Number.MAX_SAFE_INTEGER) ||
        a.e.student.studentCode.localeCompare(b.e.student.studentCode),
    );
    const phones = await this.primaryPhones(low.map((x) => x.e.student.id));
    return {
      ...base,
      from,
      schoolDays: days.length,
      students: low.flatMap(({ e, counts, percent }) =>
        e.section
          ? [
              {
                ...e.student,
                roll: e.roll,
                section: { id: e.section.id, name: e.section.name },
                classLevel: {
                  id: e.classLevel.id,
                  nameBn: e.classLevel.nameBn,
                  nameEn: e.classLevel.nameEn,
                },
                guardianPhone: phones.get(e.student.id) ?? null,
                counts,
                percent,
              },
            ]
          : [],
      ),
    };
  }

  /** The primary guardian's phone per student (OWNER/ADMIN see them on the profile too). */
  private async primaryPhones(studentIds: string[]): Promise<Map<string, string>> {
    if (studentIds.length === 0) return new Map();
    const rows = await this.db.tx.studentGuardian.findMany({
      where: { studentId: { in: studentIds }, isPrimary: true },
      select: { studentId: true, guardian: { select: { phone: true } } },
    });
    return new Map(rows.map((r) => [r.studentId, r.guardian.phone]));
  }
}
