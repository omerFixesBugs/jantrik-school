import { Injectable, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@jantrik/db';
import {
  periodsForShift,
  routineCellChanges,
  routineConflicts,
  routineDays,
  routineSlotKey,
  routineWorkingDays,
  type RoutineCellInput,
  type RoutineConflict,
  type RoutineConflictView,
  type RoutineEditor,
  type RoutinePeriodView,
  type RoutineSaveResponse,
} from '@jantrik/shared';
import { AttendanceSettingsService } from '../attendance/attendance-settings.service.js';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import {
  TEACHING_ROLES,
  bySection,
  cellInput,
  cellSelect,
  cellsRevision,
  routineUniqueViolation,
  loadVersion,
  lockVersion,
  periodSelect,
  periodView,
  readOnly,
  sectionRef,
  sectionSelect,
  teachingStaff,
  type SectionRow,
} from './routine-views.js';

/** A section's columns: its shift's periods (or all, with no shift), and any its cells are on. */
export function sectionPeriods(
  periods: readonly RoutinePeriodView[],
  shiftId: string | null,
  cells: readonly { periodId: string }[],
): RoutinePeriodView[] {
  const shown = new Set([
    ...periodsForShift(periods, shiftId).map((p) => p.id),
    ...cells.map((c) => c.periodId),
  ]);
  return periods.filter((p) => shown.has(p.id));
}

const conflictMessage = 'A teacher or a room is in another class at that time';

/**
 * A section's week in a version (OWNER/ADMIN): the editor's data, and the whole week saved at
 * once (RT-14) under the version's lock, checked cell by cell (422 with the reason and the cell)
 * and for clashes with the other sections (409 ROUTINE_CONFLICT naming each, RT-8). The
 * database's three unique keys refuse the same, should a writer ever skip the lock.
 */
@Injectable()
export class RoutineEditorService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly settings: AttendanceSettingsService,
  ) {}

  private async section(sectionId: string, academicYearId: string): Promise<SectionRow> {
    const section = await this.db.tx.section.findUnique({
      where: { id: sectionId },
      select: sectionSelect,
    });
    if (!section) throw new NotFoundException('Section not found');
    if (section.academicYearId !== academicYearId) {
      throw apiError(422, 'NOT_IN_YEAR', "This section is not in this routine's academic year");
    }
    return section;
  }

  async editor(versionId: string, sectionId: string): Promise<RoutineEditor> {
    const tx = this.db.tx;
    const { today, settings } = await this.settings.load();
    const { version, year } = await loadVersion(tx, versionId, today);
    const section = await this.section(sectionId, year.id);
    const periods = (
      await tx.routinePeriod.findMany({
        where: { versionId },
        orderBy: { startTime: 'asc' },
        select: periodSelect,
      })
    ).map(periodView);
    const cells = (
      await tx.routineEntry.findMany({ where: { versionId, sectionId }, select: cellSelect })
    ).map(cellInput);
    const workingDays = routineWorkingDays(settings.weeklyOffDays);
    const used = <K extends 'subjectId' | 'roomId'>(key: K) => [
      ...new Set(cells.map((c) => c[key]).filter((x): x is string => x !== null)),
    ];
    const subjects = await tx.subject.findMany({
      where: {
        classLevelId: section.classLevelId,
        OR: [{ isActive: true }, { id: { in: used('subjectId') } }],
      },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
      select: { id: true, nameBn: true, nameEn: true, nameAr: true, isActive: true },
    });
    const subjectTeachers = await tx.sectionSubjectTeacher.findMany({
      where: { sectionId },
      orderBy: { createdAt: 'asc' },
      select: { subjectId: true, userId: true },
    });
    const staff = await teachingStaff(tx);
    const staffIds = new Set(staff.map((s) => s.id));
    const former = [
      ...new Set(
        cells.map((c) => c.teacherId).filter((x): x is string => x !== null && !staffIds.has(x)),
      ),
    ];
    const formerNames = await staffNames(tx, former);
    const rooms = await tx.classRoom.findMany({
      where: { OR: [{ isActive: true }, { id: { in: used('roomId') } }] },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, isActive: true },
    });
    const busy = await tx.routineEntry.findMany({
      where: {
        versionId,
        sectionId: { not: sectionId },
        OR: [{ teacherId: { not: null } }, { roomId: { not: null } }],
      },
      select: {
        weekday: true,
        periodId: true,
        teacherId: true,
        roomId: true,
        sectionId: true,
        section: { select: sectionSelect },
      },
    });
    return {
      today,
      version,
      editable: version.state !== 'PAST',
      section: sectionRef(section),
      days: routineDays(
        workingDays,
        cells.map((c) => c.weekday),
      ),
      workingDays,
      periods: sectionPeriods(periods, section.shiftId, cells),
      cells,
      revision: cellsRevision(cells),
      subjects: subjects.map((s) => ({
        ...s,
        teacherIds: subjectTeachers.filter((t) => t.subjectId === s.id).map((t) => t.userId),
      })),
      staff,
      formerTeachers: former.map((id) => staffRef(formerNames, id)),
      rooms,
      busy: busy.map(({ section: s, ...b }) => ({ ...b, section: sectionRef(s) })),
    };
  }

  async save(
    versionId: string,
    sectionId: string,
    input: { revision: string; cells: RoutineCellInput[] },
  ): Promise<RoutineSaveResponse> {
    const tx = this.db.tx;
    const { today, settings } = await this.settings.load();
    await lockVersion(tx, versionId);
    const { version, year } = await loadVersion(tx, versionId, today);
    if (version.state === 'PAST') throw readOnly();
    const section = await this.section(sectionId, year.id);
    const rows = await tx.routineEntry.findMany({
      where: { versionId, sectionId },
      select: cellSelect,
    });
    const before = rows.map(cellInput);
    const revision = cellsRevision(before);
    if (input.revision !== revision) {
      // A retry of a save that went through: answered as saved.
      if (cellsRevision(input.cells) === revision) return { revision, cells: before, changed: 0 };
      throw apiError(409, 'ROUTINE_CHANGED', 'Someone changed this routine meanwhile', {
        revision,
      });
    }
    const { added, changed, removed } = routineCellChanges(before, input.cells);
    const count = added.length + changed.length + removed.length;
    if (count === 0) return { revision, cells: before, changed: 0 };

    await this.check(tx, versionId, section, settings.weeklyOffDays, added, changed);
    const conflicts = routineConflicts(
      [...added, ...changed.map((c) => c.after)],
      await tx.routineEntry.findMany({
        where: {
          versionId,
          sectionId: { not: sectionId },
          OR: [{ teacherId: { not: null } }, { roomId: { not: null } }],
        },
        select: { weekday: true, periodId: true, teacherId: true, roomId: true, sectionId: true },
      }),
      sectionId,
    );
    if (conflicts.length > 0) {
      throw apiError(409, 'ROUTINE_CONFLICT', conflictMessage, {
        conflicts: await this.conflictViews(tx, conflicts),
      });
    }

    const idOf = new Map(rows.map((r) => [routineSlotKey(r.weekday, r.periodId), r.id]));
    const slotId = (c: RoutineCellInput) => idOf.get(routineSlotKey(c.weekday, c.periodId))!;
    try {
      if (removed.length > 0) {
        await tx.routineEntry.deleteMany({ where: { id: { in: removed.map(slotId) } } });
      }
      for (const { after } of changed) {
        await tx.routineEntry.update({
          where: { id: slotId(after) },
          data: {
            subjectId: after.subjectId,
            teacherId: after.teacherId,
            roomId: after.roomId,
            note: after.note,
          },
        });
      }
      if (added.length > 0) {
        await tx.routineEntry.createMany({
          data: added.map((c) => ({
            tenantId: this.context.requireTenantId(),
            versionId,
            periodId: c.periodId,
            sectionId,
            classLevelId: section.classLevelId,
            weekday: c.weekday,
            subjectId: c.subjectId,
            teacherId: c.teacherId,
            roomId: c.roomId,
            note: c.note,
          })),
        });
      }
    } catch (error) {
      // Another writer that skipped the version's lock: the database's keys said no. The section's
      // own slot is its week saved meanwhile; a teacher's or a room's key is a clash (its cell and
      // the other section are unknown here: the transaction is over, so the screen reloads who is
      // busy).
      const key = routineUniqueViolation(error);
      if (key === 'SECTION') {
        throw apiError(409, 'ROUTINE_CHANGED', 'Someone changed this routine meanwhile');
      }
      if (key) {
        throw apiError(409, 'ROUTINE_CONFLICT', conflictMessage, { conflicts: [], key });
      }
      throw error;
    }
    await this.audit.record({
      entity: 'routine_week',
      entityId: sectionId,
      action: 'UPDATE',
      oldValues: {
        versionId,
        cells: [...changed.map((c) => c.before), ...removed].map((c) => ({ ...c })),
      },
      newValues: {
        versionId,
        cells: [...changed.map((c) => c.after), ...added].map((c) => ({ ...c })),
        added: added.length,
        changed: changed.length,
        removed: removed.length,
      },
    });
    const cells = (
      await tx.routineEntry.findMany({ where: { versionId, sectionId }, select: cellSelect })
    ).map(cellInput);
    return { revision: cellsRevision(cells), cells, changed: count };
  }

  /**
   * New cells: a class period of this version the section sees, on a working day; then in new
   * and changed cells, each value that changed: a subject of the section's class, an active
   * teacher, admin or owner, an active room. Values a cell already had pass (a deactivated room
   * stays on the cells that have it).
   */
  private async check(
    tx: TenantTx,
    versionId: string,
    section: SectionRow,
    weeklyOffDays: readonly number[],
    added: RoutineCellInput[],
    changed: { before: RoutineCellInput; after: RoutineCellInput }[],
  ): Promise<void> {
    const work = [
      ...added.map((cell) => ({ cell, before: null as RoutineCellInput | null })),
      ...changed.map(({ before, after }) => ({ cell: after, before })),
    ];
    const fresh = <K extends 'subjectId' | 'teacherId' | 'roomId'>(key: K) => [
      ...new Set(
        work
          .filter((w) => w.cell[key] !== null && w.cell[key] !== w.before?.[key])
          .map((w) => w.cell[key] as string),
      ),
    ];
    const periods = new Map(
      (
        await tx.routinePeriod.findMany({
          where: { versionId, id: { in: [...new Set(added.map((c) => c.periodId))] } },
          select: { id: true, kind: true, shiftId: true },
        })
      ).map((p) => [p.id, p]),
    );
    const subjects = new Map(
      (
        await tx.subject.findMany({
          where: { id: { in: fresh('subjectId') } },
          select: { id: true, classLevelId: true, isActive: true },
        })
      ).map((s) => [s.id, s]),
    );
    const staff = new Set(
      (
        await tx.membership.findMany({
          where: {
            userId: { in: fresh('teacherId') },
            status: 'ACTIVE',
            role: { in: [...TEACHING_ROLES] },
          },
          select: { userId: true },
        })
      ).map((m) => m.userId),
    );
    const rooms = new Map(
      (
        await tx.classRoom.findMany({
          where: { id: { in: fresh('roomId') } },
          select: { id: true, isActive: true },
        })
      ).map((r) => [r.id, r]),
    );
    const working = new Set(routineWorkingDays(weeklyOffDays));
    for (const { cell, before } of work) {
      const where = { cell: { weekday: cell.weekday, periodId: cell.periodId } };
      const refuse = (code: string, message: string) => apiError(422, code, message, where);
      if (!before) {
        const period = periods.get(cell.periodId);
        if (!period) throw refuse('UNKNOWN_PERIOD', 'This period is not in this routine');
        if (period.kind !== 'CLASS') throw refuse('PERIOD_IS_BREAK', 'A break has no class');
        if (period.shiftId && section.shiftId && period.shiftId !== section.shiftId) {
          throw refuse('OTHER_SHIFT', "This period is another shift's");
        }
        if (!working.has(cell.weekday)) throw refuse('OFF_DAY', 'This day is a weekly off day');
      }
      if (cell.subjectId && cell.subjectId !== before?.subjectId) {
        const subject = subjects.get(cell.subjectId);
        if (!subject || subject.classLevelId !== section.classLevelId) {
          throw refuse('UNKNOWN_SUBJECT', "This subject is not of the section's class");
        }
        if (!subject.isActive) throw refuse('SUBJECT_INACTIVE', 'This subject is deactivated');
      }
      if (cell.teacherId && cell.teacherId !== before?.teacherId && !staff.has(cell.teacherId)) {
        throw refuse('NOT_STAFF', 'Not an active teacher here');
      }
      if (cell.roomId && cell.roomId !== before?.roomId) {
        const room = rooms.get(cell.roomId);
        if (!room) throw refuse('UNKNOWN_ROOM', 'This room is not of this institute');
        if (!room.isActive) throw refuse('ROOM_INACTIVE', 'This room is deactivated');
      }
    }
  }

  /** Each clash with the other section, the teacher's name and the room. */
  private async conflictViews(
    tx: TenantTx,
    conflicts: RoutineConflict[],
  ): Promise<RoutineConflictView[]> {
    const sections = new Map(
      (
        await tx.section.findMany({
          where: { id: { in: [...new Set(conflicts.map((c) => c.sectionId))] } },
          select: sectionSelect,
        })
      ).map((s) => [s.id, sectionRef(s)]),
    );
    const teacherIds = [
      ...new Set(conflicts.flatMap((c) => (c.kind === 'TEACHER' ? [c.teacherId] : []))),
    ];
    const names = await staffNames(tx, teacherIds);
    const rooms = new Map(
      (
        await tx.classRoom.findMany({
          where: { id: { in: conflicts.flatMap((c) => (c.kind === 'ROOM' ? [c.roomId] : [])) } },
          select: { id: true, name: true, isActive: true },
        })
      ).map((r) => [r.id, r]),
    );
    return conflicts
      .map((c) => ({
        weekday: c.weekday,
        periodId: c.periodId,
        kind: c.kind,
        teacher: c.kind === 'TEACHER' ? staffRef(names, c.teacherId) : null,
        room: c.kind === 'ROOM' ? (rooms.get(c.roomId) ?? null) : null,
        section: sections.get(c.sectionId)!,
      }))
      .sort((a, b) => bySection(a.section, b.section));
  }
}
