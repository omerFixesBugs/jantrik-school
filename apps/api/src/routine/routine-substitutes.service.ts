import { Injectable, NotFoundException } from '@nestjs/common';
import {
  addDays,
  dateFromDb,
  dateToDb,
  isoWeekday,
  routineVersionOn,
  type AssignSubstituteInput,
  type IsoDate,
  type PersonRef,
  type RoutineCoverView,
  type RoutineSubstitutionView,
  type RoutineVersionView,
  type SubstitutePeriodView,
  type SubstituteSuggestion,
  type SubstitutesDay,
} from '@jantrik/shared';
import { AttendanceSettingsService } from '../attendance/attendance-settings.service.js';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { StaffLeaveCalendar } from '../staff-leave/staff-leave-calendar.js';
import { Db } from '../tenancy/db.service.js';
import {
  TEACHING_ROLES,
  bySection,
  periodSelect,
  periodView,
  sectionRef,
  sectionSelect,
  timeOf,
  yearSelect,
  yearVersions,
} from './routine-views.js';

const subjectSelect = { id: true, nameBn: true, nameEn: true, nameAr: true } as const;
const substitutionSelect = {
  id: true,
  date: true,
  entryId: true,
  startTime: true,
  endTime: true,
  absentTeacherId: true,
  substituteId: true,
  note: true,
  section: { select: sectionSelect },
} as const;

/** How many free teachers the office is offered per period, best first. */
const SUGGESTIONS = 8;

/**
 * Substitute teachers (workload item 8, docs/routine.md → Substitutes, SB-1 to SB-4): for a date,
 * the periods whose teacher is on leave, free teachers to take them, and the assignments. The
 * office (OWNER/ADMIN) assigns; the substitute and the absent teacher see it on their week.
 * Leave is read through StaffLeaveCalendar (SL-12); the routine is read as the week views read it.
 */
@Injectable()
export class RoutineSubstitutesService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly settings: AttendanceSettingsService,
    private readonly leave: StaffLeaveCalendar,
  ) {}

  /** The routine version in force on `date` (the academic year that holds it), or null. */
  private async versionOn(date: IsoDate, today: IsoDate): Promise<RoutineVersionView | null> {
    const year = await this.db.tx.academicYear.findFirst({
      where: { startDate: { lte: dateToDb(date) }, endDate: { gte: dateToDb(date) } },
      orderBy: [{ isCurrent: 'desc' }, { startDate: 'desc' }],
      select: yearSelect,
    });
    if (!year) return null;
    return routineVersionOn(await yearVersions(this.db.tx, year, today), date);
  }

  /** Assignments of one date take turns (the checks below read what the last one wrote). */
  private async lockDate(date: IsoDate): Promise<void> {
    const key = `routine-substitutes:${this.context.requireTenantId()}:${date}`;
    await this.db.tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }

  async day(date?: IsoDate): Promise<SubstitutesDay> {
    const tx = this.db.tx;
    const { today, settings } = await this.settings.load();
    const d = date ?? today;
    const off = (await this.settings.nonWorkingDay(d, settings))?.reason ?? null;
    const version = await this.versionOn(d, today);
    const weekday = isoWeekday(d);
    const [approvedLeaves, pending, subs] = await Promise.all([
      this.leave.approved(d, d),
      this.leave.pendingUserIds(d, d),
      tx.routineSubstitution.findMany({
        where: { date: dateToDb(d) },
        orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
        select: substitutionSelect,
      }),
    ]);
    const approved = new Set(approvedLeaves.map((l) => l.userId));
    const away = new Set([...approved, ...pending]);
    // The weekday's cells of the version: whose period is whose, and which cells still exist.
    const dayCells =
      version && !off
        ? await tx.routineEntry.findMany({
            where: { versionId: version.id, weekday },
            select: {
              id: true,
              teacherId: true,
              periodId: true,
              subjectId: true,
              subject: { select: subjectSelect },
              section: { select: sectionSelect },
              period: { select: periodSelect },
            },
          })
        : [];
    const awayCells = dayCells.filter((c) => c.teacherId !== null && away.has(c.teacherId));

    // Suggestions (SB-1, SB-4): active teachers not away, with no class in that period and not
    // already substituting at that time; fewest periods that day first, then the same subject.
    const staff = await tx.membership.findMany({
      where: { status: 'ACTIVE', role: { in: [...TEACHING_ROLES] } },
      select: { userId: true },
    });
    const candidates = [...new Set(staff.map((m) => m.userId))].filter((id) => !away.has(id));
    const load = new Map<string, number>();
    const bump = (id: string | null) => {
      if (id) load.set(id, (load.get(id) ?? 0) + 1);
    };
    dayCells.forEach((c) => bump(c.teacherId));
    subs.forEach((s) => bump(s.substituteId));
    const busyAt = new Set(
      dayCells.flatMap((c) => (c.teacherId ? [`${c.teacherId}|${c.period.id}`] : [])),
    );
    const subAt = new Set(subs.map((s) => `${s.substituteId}|${timeOf(s.startTime)}`));
    const subjects = [...new Set(awayCells.flatMap((c) => (c.subjectId ? [c.subjectId] : [])))];
    const teachesSubject = new Set(
      version && subjects.length > 0
        ? (
            await tx.routineEntry.findMany({
              where: {
                versionId: version.id,
                subjectId: { in: subjects },
                teacherId: { not: null },
              },
              select: { subjectId: true, teacherId: true },
              distinct: ['subjectId', 'teacherId'],
            })
          ).map((r) => `${r.teacherId}|${r.subjectId}`)
        : [],
    );
    const week = await tx.routineSubstitution.groupBy({
      by: ['substituteId'],
      where: { date: { gte: dateToDb(addDays(d, -6)), lte: dateToDb(d) } },
      _count: { _all: true },
    });
    const weekLoad = new Map(week.map((w) => [w.substituteId, w._count._all]));
    const names = await staffNames(tx, [
      ...new Set([
        ...candidates,
        ...awayCells.flatMap((c) => (c.teacherId ? [c.teacherId] : [])),
        ...subs.flatMap((s) => [s.absentTeacherId, s.substituteId]),
      ]),
    ]);

    const subView = (s: (typeof subs)[number], cellIds: Set<string>): RoutineSubstitutionView => ({
      id: s.id,
      date: dateFromDb(s.date),
      entryId: s.entryId,
      startTime: timeOf(s.startTime),
      endTime: timeOf(s.endTime),
      section: sectionRef(s.section),
      absentTeacher: staffRef(names, s.absentTeacherId),
      substitute: staffRef(names, s.substituteId),
      note: s.note,
      teacherBack: !approved.has(s.absentTeacherId),
      routineChanged: !cellIds.has(s.entryId),
    });
    const cellIds = new Set(dayCells.map((c) => c.id));
    const byEntry = new Map(subs.map((s) => [s.entryId, s]));
    const shown = new Set<string>();
    const periods: SubstitutePeriodView[] = awayCells.map((c) => {
      const teacherId = c.teacherId!;
      const leave = approved.has(teacherId) ? 'APPROVED' : 'PENDING';
      const sub = byEntry.get(c.id);
      if (sub && sub.absentTeacherId === teacherId) shown.add(sub.id);
      const start = timeOf(c.period.startTime);
      const suggestions: SubstituteSuggestion[] =
        leave === 'APPROVED'
          ? candidates
              .filter(
                (id) =>
                  id !== teacherId &&
                  !busyAt.has(`${id}|${c.period.id}`) &&
                  !subAt.has(`${id}|${start}`),
              )
              .map((id) => ({
                ...staffRef(names, id),
                periodsToday: load.get(id) ?? 0,
                weekSubstitutions: weekLoad.get(id) ?? 0,
                sameSubject: c.subjectId ? teachesSubject.has(`${id}|${c.subjectId}`) : false,
              }))
              .sort(
                (a, b) =>
                  a.periodsToday - b.periodsToday ||
                  Number(b.sameSubject) - Number(a.sameSubject) ||
                  a.name.localeCompare(b.name),
              )
              .slice(0, SUGGESTIONS)
          : [];
      return {
        entryId: c.id,
        period: periodView(c.period),
        section: sectionRef(c.section),
        subject: c.subject,
        teacher: staffRef(names, teacherId),
        leave,
        substitution: sub && sub.absentTeacherId === teacherId ? subView(sub, cellIds) : null,
        suggestions,
      };
    });
    periods.sort(
      (a, b) =>
        a.period.startTime.localeCompare(b.period.startTime) || bySection(a.section, b.section),
    );
    return {
      date: d,
      off,
      version,
      periods,
      stale: subs.filter((s) => !shown.has(s.id)).map((s) => subView(s, cellIds)),
    };
  }

  /**
   * A substitute for a cell on a date (a second call changes the substitute or the note). 409
   * DAY_OFF, NOT_ON_LEAVE (SB-1: approved leave only), SUBSTITUTE_AWAY, SUBSTITUTE_BUSY; 404 the
   * cell is not in that date's routine; 422 NOT_STAFF, SAME_TEACHER.
   */
  async assign(input: AssignSubstituteInput): Promise<SubstitutesDay> {
    const tx = this.db.tx;
    const { date } = input;
    await this.lockDate(date);
    const { today, settings } = await this.settings.load();
    if (await this.settings.nonWorkingDay(date, settings)) {
      throw apiError(409, 'DAY_OFF', 'No classes on this date');
    }
    const version = await this.versionOn(date, today);
    const cell = version
      ? await tx.routineEntry.findFirst({
          where: { id: input.entryId, versionId: version.id, weekday: isoWeekday(date) },
          select: {
            id: true,
            teacherId: true,
            periodId: true,
            sectionId: true,
            period: { select: { startTime: true, endTime: true } },
          },
        })
      : null;
    if (!cell) throw new NotFoundException('This period is not in the routine on that date');
    if (!cell.teacherId) throw apiError(409, 'NOT_ON_LEAVE', 'This period has no teacher');
    const approved = new Set((await this.leave.approved(date, date)).map((l) => l.userId));
    if (!approved.has(cell.teacherId)) {
      throw apiError(409, 'NOT_ON_LEAVE', 'The teacher has no approved leave on this date');
    }
    if (input.substituteId === cell.teacherId) {
      throw apiError(422, 'SAME_TEACHER', 'The substitute is the teacher on leave');
    }
    const staff = await tx.membership.count({
      where: { userId: input.substituteId, status: 'ACTIVE', role: { in: [...TEACHING_ROLES] } },
    });
    if (staff === 0) throw apiError(422, 'NOT_STAFF', 'Not an active teacher here');
    if (approved.has(input.substituteId)) {
      throw apiError(409, 'SUBSTITUTE_AWAY', 'The substitute is on leave on this date');
    }
    const [teaching, covering] = await Promise.all([
      tx.routineEntry.count({
        where: {
          versionId: version!.id,
          periodId: cell.periodId,
          weekday: isoWeekday(date),
          teacherId: input.substituteId,
        },
      }),
      tx.routineSubstitution.count({
        where: {
          date: dateToDb(date),
          substituteId: input.substituteId,
          startTime: cell.period.startTime,
          entryId: { not: cell.id },
        },
      }),
    ]);
    if (teaching + covering > 0) {
      throw apiError(409, 'SUBSTITUTE_BUSY', 'The substitute has a class in this period');
    }
    const userId = this.context.requirePrincipal().userId;
    const existing = await tx.routineSubstitution.findUnique({
      where: {
        tenantId_date_entryId: {
          tenantId: this.context.requireTenantId(),
          date: dateToDb(date),
          entryId: cell.id,
        },
      },
      select: { id: true, substituteId: true, note: true, absentTeacherId: true },
    });
    if (existing && existing.absentTeacherId !== cell.teacherId) {
      // The cell's teacher changed since (a routine edit): the old row is the office's to remove.
      throw apiError(409, 'ROUTINE_CHANGED', 'Remove the old substitution of this period first');
    }
    if (existing) {
      await tx.routineSubstitution.update({
        where: { id: existing.id },
        data: { substituteId: input.substituteId, note: input.note, assignedById: userId },
      });
      await this.audit.record({
        entity: 'routine_substitution',
        entityId: existing.id,
        action: 'UPDATE',
        oldValues: { substituteId: existing.substituteId, note: existing.note },
        newValues: { substituteId: input.substituteId, note: input.note },
      });
    } else {
      const row = await tx.routineSubstitution.create({
        data: {
          tenantId: this.context.requireTenantId(),
          date: dateToDb(date),
          entryId: cell.id,
          sectionId: cell.sectionId,
          startTime: cell.period.startTime,
          endTime: cell.period.endTime,
          absentTeacherId: cell.teacherId,
          substituteId: input.substituteId,
          note: input.note,
          assignedById: userId,
        },
        select: { id: true },
      });
      await this.audit.record({
        entity: 'routine_substitution',
        entityId: row.id,
        action: 'CREATE',
        newValues: {
          date,
          entryId: cell.id,
          absentTeacherId: cell.teacherId,
          substituteId: input.substituteId,
          note: input.note,
        },
      });
    }
    return this.day(date);
  }

  /** The office removes one (SB-3: a teacher back, a routine edited, a change of plan). */
  async remove(id: string): Promise<void> {
    const tx = this.db.tx;
    const seen = await tx.routineSubstitution.findUnique({ where: { id }, select: { date: true } });
    if (!seen) throw new NotFoundException('Substitution not found');
    await this.lockDate(dateFromDb(seen.date));
    const row = await tx.routineSubstitution.findUnique({
      where: { id },
      select: { date: true, entryId: true, absentTeacherId: true, substituteId: true, note: true },
    });
    if (!row) throw new NotFoundException('Substitution not found');
    await tx.routineSubstitution.delete({ where: { id } });
    await this.audit.record({
      entity: 'routine_substitution',
      entityId: id,
      action: 'DELETE',
      oldValues: { ...row, date: dateFromDb(row.date) },
    });
  }

  /**
   * A teacher's substitutions from `today` for 7 days, for their week and their day: the periods
   * they take for someone away, and their own periods someone else takes.
   */
  async cover(userId: string, today: IsoDate): Promise<RoutineCoverView[]> {
    const tx = this.db.tx;
    const rows = await tx.routineSubstitution.findMany({
      where: {
        OR: [{ substituteId: userId }, { absentTeacherId: userId }],
        date: { gte: dateToDb(today), lte: dateToDb(addDays(today, 6)) },
      },
      orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
      select: substitutionSelect,
    });
    if (rows.length === 0) return [];
    const cells = new Map(
      (
        await tx.routineEntry.findMany({
          where: { id: { in: rows.map((r) => r.entryId) } },
          select: { id: true, subject: { select: subjectSelect } },
        })
      ).map((c) => [c.id, c.subject]),
    );
    const names = await staffNames(tx, [
      ...new Set(rows.flatMap((r) => [r.absentTeacherId, r.substituteId])),
    ]);
    return rows.map((r) => {
      const covering = r.substituteId === userId;
      const other: PersonRef = staffRef(names, covering ? r.absentTeacherId : r.substituteId);
      const date = dateFromDb(r.date);
      return {
        id: r.id,
        date,
        weekday: isoWeekday(date),
        startTime: timeOf(r.startTime),
        endTime: timeOf(r.endTime),
        section: sectionRef(r.section),
        subject: cells.get(r.entryId) ?? null,
        role: covering ? 'COVERING' : 'COVERED',
        other,
      };
    });
  }
}
