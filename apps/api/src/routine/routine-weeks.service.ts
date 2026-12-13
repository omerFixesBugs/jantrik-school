import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  ROUTINE_WEEK,
  classPeriodOrdinals,
  dateFromDb,
  dateToDb,
  defaultRoutineVersion,
  isoWeekday,
  periodsForShifts,
  routineDays,
  routineVersionOn,
  routineWorkingDays,
  toCsv,
  type IsoDate,
  type PersonRef,
  type RoutineCellView,
  type RoutineRoomRef,
  type RoutineVersionView,
  type RoutineWeek,
  type RoutineWeekKind,
  type UiLocale,
} from '@jantrik/shared';
import { AttendanceSettingsService } from '../attendance/attendance-settings.service.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';
import { sectionPeriods } from './routine-editor.service.js';
import { RoutineSubstitutesService } from './routine-substitutes.service.js';
import {
  OFFICE_ROLES,
  bySection,
  loadVersion,
  periodSelect,
  periodView,
  routinePrintHeader,
  sectionRef,
  sectionSelect,
  shiftRefs,
  teacherRefs,
  yearSelect,
  yearVersions,
  type SectionRow,
} from './routine-views.js';

export interface WeekQuery {
  versionId?: string;
  date?: IsoDate;
}

export interface CsvQuery extends WeekQuery {
  kind: RoutineWeekKind;
  id?: string;
  locale: UiLocale;
}

interface Caller {
  userId: string;
  office: boolean;
}

interface Scope {
  section?: SectionRow;
  teacher?: PersonRef;
  room?: RoutineRoomRef;
  /** The caller, for "my week" (their sections are listed). */
  me?: string;
}

const DAY_NAMES: Record<UiLocale, Record<number, string>> = {
  bn: {
    1: 'সোমবার',
    2: 'মঙ্গলবার',
    3: 'বুধবার',
    4: 'বৃহস্পতিবার',
    5: 'শুক্রবার',
    6: 'শনিবার',
    7: 'রবিবার',
  },
  en: {
    1: 'Monday',
    2: 'Tuesday',
    3: 'Wednesday',
    4: 'Thursday',
    5: 'Friday',
    6: 'Saturday',
    7: 'Sunday',
  },
};

/** The CSV's head; class, section and subject in the institute's own words (its labels). */
const CSV_HEAD: Record<UiLocale, Record<string, string>> = {
  bn: {
    day: 'দিন',
    period: 'পিরিয়ড',
    time: 'সময়',
    class_level: 'শ্রেণি',
    section: 'শাখা',
    subject: 'বিষয়',
    teacher: 'শিক্ষক',
    room: 'কক্ষ',
    note: 'মন্তব্য',
  },
  en: {
    day: 'Day',
    period: 'Period',
    time: 'Time',
    class_level: 'Class',
    section: 'Section',
    subject: 'Subject',
    teacher: 'Teacher',
    room: 'Room',
    note: 'Note',
  },
};

const cellViewSelect = {
  weekday: true,
  periodId: true,
  note: true,
  teacherId: true,
  section: { select: sectionSelect },
  subject: { select: { id: true, nameBn: true, nameEn: true, nameAr: true } },
  room: { select: { id: true, name: true, isActive: true } },
} as const;

/**
 * The routine's weeks (RT-9): a section's (the office, and a teacher of it: a section or subject
 * teacher, or one with a class in it), a teacher's (the office, or the teacher), a room's and the
 * master routine (the office), the caller's own, a guardian's child's; each also as CSV. The
 * version is the one asked for, the one in force on a date, or today's (else the next to come).
 */
@Injectable()
export class RoutineWeeksService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly access: TenantAccessService,
    private readonly settings: AttendanceSettingsService,
    private readonly substitutes: RoutineSubstitutesService,
  ) {}

  private async caller(): Promise<Caller> {
    const p = this.context.requirePrincipal();
    const roles = await this.access.getRoles(this.context.requireTenantId(), p.userId);
    return {
      userId: p.userId,
      office: roles.some((r) => (OFFICE_ROLES as readonly string[]).includes(r)),
    };
  }

  async sectionWeek(sectionId: string, q: WeekQuery): Promise<RoutineWeek> {
    const tx = this.db.tx;
    const section = await tx.section.findUnique({
      where: { id: sectionId },
      select: sectionSelect,
    });
    if (!section) throw new NotFoundException('Section not found');
    const caller = await this.caller();
    if (!caller.office) {
      const mine = { userId: caller.userId };
      const assigned = await tx.section.count({
        where: {
          id: sectionId,
          OR: [
            { teachers: { some: mine } },
            { subjectTeachers: { some: mine } },
            { routineEntries: { some: { teacherId: caller.userId } } },
          ],
        },
      });
      if (assigned === 0) {
        throw apiError(403, 'NOT_ASSIGNED', 'You do not teach in this section');
      }
    }
    return this.build('section', section.academicYearId, q, { sectionId }, { section });
  }

  async teacherWeek(userId: string, q: WeekQuery): Promise<RoutineWeek> {
    const caller = await this.caller();
    if (!caller.office && caller.userId !== userId) {
      throw apiError(403, 'NOT_ASSIGNED', 'Only your own routine');
    }
    const staff = await this.db.tx.membership.findFirst({
      where: { userId, role: { notIn: ['GUARDIAN', 'STUDENT'] } },
      select: { id: true },
    });
    if (!staff) throw new NotFoundException('Staff member not found');
    const names = await staffNames(this.db.tx, [userId]);
    return this.build(
      'teacher',
      null,
      q,
      { teacherId: userId },
      { teacher: staffRef(names, userId) },
    );
  }

  async myWeek(q: WeekQuery): Promise<RoutineWeek> {
    const userId = this.context.requirePrincipal().userId;
    const names = await staffNames(this.db.tx, [userId]);
    return this.build(
      'my',
      null,
      q,
      { teacherId: userId },
      { teacher: staffRef(names, userId), me: userId },
    );
  }

  async roomWeek(roomId: string, q: WeekQuery): Promise<RoutineWeek> {
    const room = await this.db.tx.classRoom.findUnique({
      where: { id: roomId },
      select: { id: true, name: true, isActive: true },
    });
    if (!room) throw new NotFoundException('Room not found');
    return this.build('room', null, q, { roomId }, { room });
  }

  async master(q: WeekQuery): Promise<RoutineWeek> {
    return this.build('master', null, q, {}, {});
  }

  /** A guardian's own child's section, read only (404 for anyone else's child). */
  async childWeek(studentId: string, date?: IsoDate): Promise<RoutineWeek> {
    const tx = this.db.tx;
    const userId = this.context.requirePrincipal().userId;
    const link = await tx.studentGuardian.findFirst({
      where: { studentId, guardian: { userId }, student: { deletedAt: null } },
      select: { student: { select: { status: true } } },
    });
    if (!link) throw new NotFoundException('Child not found');
    const enrolment = await tx.enrolment.findFirst({
      where: { studentId, academicYear: { isCurrent: true } },
      select: { academicYearId: true, section: { select: sectionSelect } },
    });
    const q = date ? { date } : {};
    // A child who has left (not ACTIVE) has no routine, as no class notice reaches them: the
    // week is empty, like a child with no section.
    if (!enrolment?.section || link.student.status !== 'ACTIVE') {
      return this.build('section', enrolment?.academicYearId ?? null, q, { id: { in: [] } }, {});
    }
    return this.build(
      'section',
      enrolment.section.academicYearId,
      q,
      { sectionId: enrolment.section.id },
      { section: enrolment.section },
    );
  }

  async csv(q: CsvQuery): Promise<{ filename: string; csv: string }> {
    let week: RoutineWeek;
    if (q.kind === 'section') week = await this.sectionWeek(q.id!, q);
    else if (q.kind === 'teacher') week = await this.teacherWeek(q.id!, q);
    else if (q.kind === 'my') week = await this.myWeek(q);
    else {
      if (!(await this.caller()).office) throw new ForbiddenException();
      week = q.kind === 'room' ? await this.roomWeek(q.id!, q) : await this.master(q);
    }
    const bn = q.locale === 'bn';
    const head = { ...CSV_HEAD[q.locale], ...(await this.labels(q.locale)) };
    const ordinals = classPeriodOrdinals(week.periods);
    const periods = new Map(week.periods.map((p) => [p.id, p]));
    const dayIndex = (d: number) => (ROUTINE_WEEK as readonly number[]).indexOf(d);
    const cells = [...week.cells].sort(
      (a, b) =>
        dayIndex(a.weekday) - dayIndex(b.weekday) ||
        (periods.get(a.periodId)?.startTime ?? '').localeCompare(
          periods.get(b.periodId)?.startTime ?? '',
        ) ||
        bySection(a.section, b.section),
    );
    const rows = [
      [
        head['day']!,
        head['period']!,
        head['time']!,
        head['class_level']!,
        head['section']!,
        head['subject']!,
        head['teacher']!,
        head['room']!,
        head['note']!,
      ],
      ...cells.map((c) => {
        const p = periods.get(c.periodId);
        return [
          DAY_NAMES[q.locale][c.weekday] ?? String(c.weekday),
          ordinals.get(c.periodId) ?? '',
          p ? `${p.startTime}-${p.endTime}` : '',
          bn ? c.section.classLevel.nameBn : c.section.classLevel.nameEn,
          c.section.name,
          c.subject ? (bn ? c.subject.nameBn : c.subject.nameEn) : '',
          c.teacher ? (bn ? (c.teacher.nameBn ?? c.teacher.name) : c.teacher.name) : '',
          c.room?.name ?? '',
          c.note ?? '',
        ];
      }),
    ];
    // ASCII only: the browser names the download itself; this is the fallback.
    return { filename: `routine-${q.kind}.csv`, csv: toCsv(rows) };
  }

  /** Class, section and subject as the institute calls them: its own, else its type's. */
  private async labels(locale: UiLocale): Promise<Record<string, string>> {
    const tx = this.db.tx;
    const keys = ['class_level', 'section', 'subject'];
    const tenant = await tx.tenant.findFirstOrThrow({ select: { instituteTypeId: true } });
    const [own, defaults] = [
      await tx.tenantLabel.findMany({ where: { key: { in: keys } } }),
      await tx.templateLabel.findMany({
        where: { instituteTypeId: tenant.instituteTypeId, key: { in: keys } },
      }),
    ];
    const out: Record<string, string> = {};
    for (const key of keys) {
      const row = own.find((x) => x.key === key) ?? defaults.find((x) => x.key === key);
      if (row) out[key] = locale === 'bn' ? row.valueBn : row.valueEn;
    }
    return out;
  }

  /** The version the week shows, and its year's versions. */
  private async pick(
    yearId: string | null,
    q: WeekQuery,
    today: IsoDate,
  ): Promise<{
    version: RoutineVersionView | null;
    versions: RoutineVersionView[];
    yearId: string | null;
  }> {
    const tx = this.db.tx;
    if (q.versionId) {
      const { version, versions, year } = await loadVersion(tx, q.versionId, today);
      if (yearId && year.id !== yearId) {
        throw apiError(422, 'NOT_IN_YEAR', "This section is not in this routine's academic year");
      }
      return { version, versions, yearId: year.id };
    }
    const year = yearId
      ? await tx.academicYear.findUnique({ where: { id: yearId }, select: yearSelect })
      : q.date
        ? await tx.academicYear.findFirst({
            where: { startDate: { lte: dateToDb(q.date) }, endDate: { gte: dateToDb(q.date) } },
            orderBy: [{ isCurrent: 'desc' }, { startDate: 'desc' }],
            select: yearSelect,
          })
        : await tx.academicYear.findFirst({ where: { isCurrent: true }, select: yearSelect });
    if (!year) return { version: null, versions: [], yearId: null };
    const versions = await yearVersions(tx, year, today);
    const inYear =
      !q.date || (q.date >= dateFromDb(year.startDate) && q.date <= dateFromDb(year.endDate));
    const version = q.date
      ? inYear
        ? routineVersionOn(versions, q.date)
        : null
      : defaultRoutineVersion(versions, today);
    return { version, versions, yearId: year.id };
  }

  private async build(
    kind: RoutineWeekKind,
    yearId: string | null,
    q: WeekQuery,
    filter: Prisma.RoutineEntryWhereInput,
    scope: Scope,
  ): Promise<RoutineWeek> {
    const tx = this.db.tx;
    const { today, settings } = await this.settings.load();
    const picked = await this.pick(yearId, q, today);
    const { version } = picked;
    const allPeriods = version
      ? (
          await tx.routinePeriod.findMany({
            where: { versionId: version.id },
            orderBy: { startTime: 'asc' },
            select: periodSelect,
          })
        ).map(periodView)
      : [];
    const rows = version
      ? await tx.routineEntry.findMany({
          where: { versionId: version.id, ...filter },
          select: cellViewSelect,
        })
      : [];
    const teachers = await teacherRefs(
      tx,
      rows.map((r) => r.teacherId),
    );
    const cells: RoutineCellView[] = rows.map((r) => ({
      weekday: r.weekday,
      periodId: r.periodId,
      section: sectionRef(r.section),
      subject: r.subject,
      teacher: r.teacherId ? (teachers.get(r.teacherId) ?? null) : null,
      room: r.room,
      note: r.note,
    }));
    const periods =
      kind === 'master'
        ? allPeriods
        : kind === 'section'
          ? sectionPeriods(allPeriods, scope.section?.shiftId ?? null, cells)
          : (() => {
              const shown = new Set([
                ...periodsForShifts(allPeriods, [
                  ...new Set(cells.map((c) => c.section.shiftId)),
                ]).map((p) => p.id),
                ...cells.map((c) => c.periodId),
              ]);
              return allPeriods.filter((p) => shown.has(p.id));
            })();
    const workingDays = routineWorkingDays(settings.weeklyOffDays);
    const off = await this.settings.nonWorkingDay(today, settings);
    return {
      today,
      kind,
      todayWeekday: isoWeekday(today),
      todayOff: off?.reason ?? null,
      version,
      versions: picked.versions,
      section: scope.section ? sectionRef(scope.section) : null,
      teacher: scope.teacher ?? null,
      room: scope.room ?? null,
      days: routineDays(
        workingDays,
        cells.map((c) => c.weekday),
      ),
      workingDays,
      periods,
      shifts: await shiftRefs(tx),
      sections: await this.sections(kind, picked.yearId, cells, scope.me),
      cells,
      print: await routinePrintHeader(tx, kind === 'section' ? (scope.section?.id ?? null) : null),
      cover:
        (kind === 'my' || kind === 'teacher') && scope.teacher
          ? await this.substitutes.cover(scope.teacher.id, today)
          : [],
    };
  }

  /** The master routine's rows (the year's sections), or the sections "my week" links to. */
  private async sections(
    kind: RoutineWeekKind,
    yearId: string | null,
    cells: RoutineCellView[],
    me: string | undefined,
  ) {
    if (kind !== 'master' && kind !== 'my') return [];
    const withCells = [...new Set(cells.map((c) => c.section.id))];
    if (!yearId) return [];
    const rows = await this.db.tx.section.findMany({
      where: {
        academicYearId: yearId,
        OR:
          kind === 'master'
            ? [{ isActive: true }, { id: { in: withCells } }]
            : [
                { teachers: { some: { userId: me } } },
                { subjectTeachers: { some: { userId: me } } },
                { id: { in: withCells } },
              ],
      },
      select: sectionSelect,
    });
    return rows.map(sectionRef).sort(bySection);
  }
}
