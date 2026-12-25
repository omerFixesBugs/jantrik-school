import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@jantrik/db';
import {
  dateFromDb,
  dateToDb,
  todayAt,
  type ClassRoomView,
  type IsoDate,
  type RoutineBellResponse,
  type RoutinePeriodKind,
  type RoutineVersionView,
  type RoutineVersionsResponse,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';
import { RoutineBinAdapter } from './routine-bin.adapter.js';
import {
  bySection,
  isBellOverlap,
  loadVersion,
  lockVersion,
  periodSelect,
  periodView,
  readOnly,
  sectionRef,
  sectionSelect,
  shiftRefs,
  teachingStaff,
  timeToDb,
  yearRef,
  yearSelect,
  yearVersions,
} from './routine-views.js';

export interface CreateVersionInput {
  academicYearId: string;
  validFrom: IsoDate;
  note: string | null;
  copyFromId: string | null;
}

export interface BellPeriodInput {
  id: string | null;
  kind: RoutinePeriodKind;
  label: string | null;
  shiftId: string | null;
  startTime: string;
  endTime: string;
}

export interface RoomInput {
  name: string;
  capacity: number | null;
  sortOrder: number;
}

export interface RoomPatch {
  name?: string;
  capacity?: number | null;
  sortOrder?: number;
  isActive?: boolean;
}

const roomSelect = {
  id: true,
  name: true,
  capacity: true,
  sortOrder: true,
  isActive: true,
  _count: { select: { entries: true } },
} as const;

const roomView = (r: Prisma.ClassRoomGetPayload<{ select: typeof roomSelect }>): ClassRoomView => ({
  id: r.id,
  name: r.name,
  capacity: r.capacity,
  sortOrder: r.sortOrder,
  isActive: r.isActive,
  cellCount: r._count.entries,
});

const roomNameTaken = () =>
  apiError(409, 'DUPLICATE', 'A room of this name exists', { field: 'name' });

/**
 * The routine's setup (OWNER/ADMIN; reads also ACCOUNTANT): the year's versions (RT-2), a
 * version's bell saved as a whole (RT-3), and the class rooms (RT-7). Every write is audited.
 */
@Injectable()
export class RoutineSetupService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly bin: RoutineBinAdapter,
  ) {}

  private get tenantId(): string {
    return this.context.requireTenantId();
  }

  private async today(): Promise<IsoDate> {
    const t = await this.db.tx.tenant.findFirstOrThrow({ select: { timezone: true } });
    return todayAt(t.timezone, this.clock.now());
  }

  // ─────────────────────────── Versions ───────────────────────────

  async versions(yearId?: string): Promise<RoutineVersionsResponse> {
    const tx = this.db.tx;
    const today = await this.today();
    const years = await tx.academicYear.findMany({
      orderBy: { startDate: 'desc' },
      select: yearSelect,
    });
    const year = yearId
      ? years.find((y) => y.id === yearId)
      : (years.find((y) => y.isCurrent) ?? years[0]);
    if (yearId && !year) throw new NotFoundException('Academic year not found');
    return {
      today,
      year: year ? yearRef(year) : null,
      years: years.map(yearRef),
      versions: year ? await yearVersions(tx, year, today) : [],
      sections: year
        ? (await tx.section.findMany({ where: { academicYearId: year.id }, select: sectionSelect }))
            .map(sectionRef)
            .sort(bySection)
        : [],
      teachers: await teachingStaff(tx),
    };
  }

  /**
   * A version from a date in its year: the year's first may start on any day of it (the days
   * before had no routine); a later one starts today or after, so what was in force stays as it
   * was (RT-2). Copied from another version: its bell, and from the same year its cells too.
   */
  async createVersion(input: CreateVersionInput): Promise<RoutineVersionView> {
    const tx = this.db.tx;
    const today = await this.today();
    const year = await tx.academicYear.findUnique({
      where: { id: input.academicYearId },
      select: yearSelect,
    });
    if (!year) throw new NotFoundException('Academic year not found');
    if (
      input.validFrom < dateFromDb(year.startDate) ||
      input.validFrom > dateFromDb(year.endDate)
    ) {
      throw apiError(422, 'OUTSIDE_YEAR', 'The date is not in this academic year');
    }
    const existing = await tx.routineVersion.findMany({
      where: { academicYearId: year.id },
      select: { validFrom: true },
    });
    if (existing.some((v) => dateFromDb(v.validFrom) === input.validFrom)) {
      throw apiError(409, 'DUPLICATE', 'A routine from this date exists', { field: 'validFrom' });
    }
    if (existing.length > 0 && input.validFrom < today) {
      throw apiError(422, 'DATE_IN_PAST', 'A new routine starts today or later');
    }
    const source = input.copyFromId
      ? await tx.routineVersion.findUnique({
          where: { id: input.copyFromId },
          select: { id: true, academicYearId: true },
        })
      : null;
    if (input.copyFromId && !source) throw new NotFoundException('Routine version not found');

    const version = await tx.routineVersion.create({
      data: {
        tenantId: this.tenantId,
        academicYearId: year.id,
        validFrom: dateToDb(input.validFrom),
        note: input.note,
        createdById: this.context.requirePrincipal().userId,
      },
    });
    let periods = 0;
    let cells = 0;
    if (source) {
      // The source's writers wait while it is copied (its bell and cells read as one).
      await lockVersion(tx, source.id);
      const from = await tx.routinePeriod.findMany({
        where: { versionId: source.id },
        orderBy: { startTime: 'asc' },
      });
      const ids = new Map<string, string>();
      for (const p of from) {
        const copy = await tx.routinePeriod.create({
          data: {
            tenantId: this.tenantId,
            versionId: version.id,
            kind: p.kind,
            label: p.label,
            shiftId: p.shiftId,
            startTime: p.startTime,
            endTime: p.endTime,
          },
        });
        ids.set(p.id, copy.id);
      }
      periods = from.length;
      if (source.academicYearId === year.id) {
        const rows = await tx.routineEntry.findMany({ where: { versionId: source.id } });
        cells = (
          await tx.routineEntry.createMany({
            data: rows.map((c) => ({
              tenantId: this.tenantId,
              versionId: version.id,
              periodId: ids.get(c.periodId)!,
              sectionId: c.sectionId,
              classLevelId: c.classLevelId,
              weekday: c.weekday,
              subjectId: c.subjectId,
              teacherId: c.teacherId,
              roomId: c.roomId,
              note: c.note,
            })),
          })
        ).count;
      }
    }
    await this.audit.record({
      entity: 'routine_version',
      entityId: version.id,
      action: 'CREATE',
      newValues: {
        academicYearId: year.id,
        validFrom: input.validFrom,
        note: input.note,
        copyFromId: source?.id ?? null,
        periods,
        cells,
      },
    });
    return (await yearVersions(tx, year, today)).find((v) => v.id === version.id)!;
  }

  async updateVersion(id: string, note: string | null): Promise<RoutineVersionView> {
    const tx = this.db.tx;
    await lockVersion(tx, id);
    const { version } = await loadVersion(tx, id, await this.today());
    if (version.state === 'PAST') throw readOnly();
    if (version.note !== note) {
      await tx.routineVersion.update({ where: { id }, data: { note } });
      await this.audit.record({
        entity: 'routine_version',
        entityId: id,
        action: 'UPDATE',
        oldValues: { note: version.note },
        newValues: { note },
      });
    }
    return { ...version, note };
  }

  /**
   * Only a version not yet in force, with its bell and cells (RT-2). Kept in the recycle bin
   * first, in this transaction (phase 2 item 7a): OWNER/ADMIN may restore it for 30 days while its
   * start day is still ahead.
   */
  async deleteVersion(id: string): Promise<void> {
    const tx = this.db.tx;
    await lockVersion(tx, id);
    const { version } = await loadVersion(tx, id, await this.today());
    if (version.state !== 'UPCOMING') {
      throw apiError(
        409,
        'VERSION_IN_FORCE',
        'A routine already in force is kept; make a new one from a later date',
      );
    }
    const binItemId = await this.bin.keep(id);
    await tx.routineEntry.deleteMany({ where: { versionId: id } });
    await tx.routinePeriod.deleteMany({ where: { versionId: id } });
    await tx.routineVersion.delete({ where: { id } });
    await this.audit.record({
      entity: 'routine_version',
      entityId: id,
      action: 'DELETE',
      oldValues: {
        validFrom: version.validFrom,
        note: version.note,
        periods: version.periodCount,
        cells: version.cellCount,
      },
      newValues: { binItemId },
    });
  }

  // ─────────────────────────── The bell ───────────────────────────

  async bell(id: string): Promise<RoutineBellResponse> {
    const tx = this.db.tx;
    const today = await this.today();
    const { version } = await loadVersion(tx, id, today);
    const periods = await tx.routinePeriod.findMany({
      where: { versionId: id },
      orderBy: { startTime: 'asc' },
      select: { ...periodSelect, _count: { select: { entries: true } } },
    });
    return {
      today,
      version,
      editable: version.state !== 'PAST',
      periods: periods.map((p) => ({ ...periodView(p), cellCount: p._count.entries })),
      shifts: await shiftRefs(tx),
    };
  }

  /**
   * The bell saved as a whole (RT-3): periods kept by id, new ones added, missing ones removed
   * while no cell is on them (409 PERIOD_IN_USE); a period's kind is fixed, so an unused one that
   * changes kind is replaced, and a used one keeps its kind and its shift (409 PERIOD_IN_USE). The
   * no-overlap trigger is deferred to the end of the writes, so a bell moved by ten minutes is
   * checked as a whole (the schema refused overlaps already; the trigger's own refusal is 422
   * BELL_OVERLAP, by its SQLSTATE).
   */
  async saveBell(id: string, periods: BellPeriodInput[]): Promise<RoutineBellResponse> {
    const tx = this.db.tx;
    await lockVersion(tx, id);
    const { version } = await loadVersion(tx, id, await this.today());
    if (version.state === 'PAST') throw readOnly();
    const current = await tx.routinePeriod.findMany({
      where: { versionId: id },
      orderBy: { startTime: 'asc' },
      select: { ...periodSelect, _count: { select: { entries: true } } },
    });
    const byId = new Map(current.map((p) => [p.id, p]));
    for (const p of periods) {
      if (p.id && !byId.has(p.id)) {
        throw apiError(422, 'UNKNOWN_PERIOD', 'A period is not of this routine', {
          periodId: p.id,
        });
      }
    }
    const shiftIds = [...new Set(periods.map((p) => p.shiftId).filter((x) => x !== null))];
    if (shiftIds.length > 0) {
      const found = await tx.shift.count({ where: { id: { in: shiftIds } } });
      if (found !== shiftIds.length) {
        throw apiError(422, 'UNKNOWN_SHIFT', 'A shift is not of this institute');
      }
    }
    const kept = new Set(periods.map((p) => p.id));
    const replaced = periods.filter((p) => p.id && byId.get(p.id)!.kind !== p.kind);
    const gone = [
      ...current.filter((p) => !kept.has(p.id)),
      ...replaced.map((p) => byId.get(p.id!)!),
    ];
    // A used period keeps its shift as it keeps its kind: its cells are of that shift's sections
    // (or, untagged, of any), so moving it would leave them on a period their section cannot see.
    const moved = periods.find((p) => {
      const old = p.id ? byId.get(p.id) : undefined;
      return (
        old !== undefined &&
        old.kind === p.kind &&
        old._count.entries > 0 &&
        periodView(old).shiftId !== p.shiftId
      );
    });
    const used = gone.find((p) => p._count.entries > 0) ?? (moved && byId.get(moved.id!));
    if (used) {
      throw apiError(409, 'PERIOD_IN_USE', 'A period with classes on it cannot be removed', {
        periodId: used.id,
      });
    }
    const before = current.map(periodView);
    let changed = gone.length;
    await tx.$executeRaw`SET CONSTRAINTS routine_periods_no_overlap DEFERRED`;
    if (gone.length > 0) {
      await tx.routinePeriod.deleteMany({ where: { id: { in: gone.map((p) => p.id) } } });
    }
    for (const p of periods) {
      const data = {
        label: p.label,
        shiftId: p.shiftId,
        startTime: timeToDb(p.startTime),
        endTime: timeToDb(p.endTime),
      };
      const old = p.id ? byId.get(p.id) : undefined;
      if (old && old.kind === p.kind) {
        const view = periodView(old);
        if (
          view.label === p.label &&
          view.shiftId === p.shiftId &&
          view.startTime === p.startTime &&
          view.endTime === p.endTime
        ) {
          continue;
        }
        await tx.routinePeriod.update({ where: { id: old.id }, data });
      } else {
        await tx.routinePeriod.create({
          data: { tenantId: this.tenantId, versionId: id, kind: p.kind, ...data },
        });
      }
      changed += 1;
    }
    try {
      await tx.$executeRaw`SET CONSTRAINTS routine_periods_no_overlap IMMEDIATE`;
    } catch (error) {
      if (isBellOverlap(error)) {
        throw apiError(422, 'BELL_OVERLAP', 'Two periods of the bell overlap');
      }
      throw error;
    }
    const after = await this.bell(id);
    if (changed > 0) {
      await this.audit.record({
        entity: 'routine_bell',
        entityId: id,
        action: 'UPDATE',
        oldValues: { periods: before.map((p) => ({ ...p })) },
        newValues: { periods: after.periods.map(({ cellCount: _, ...p }) => ({ ...p })) },
      });
    }
    return after;
  }

  // ─────────────────────────── Class rooms ───────────────────────────

  async rooms(): Promise<ClassRoomView[]> {
    const rows = await this.db.tx.classRoom.findMany({
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: roomSelect,
    });
    return rows.map(roomView);
  }

  async createRoom(input: RoomInput): Promise<ClassRoomView> {
    const tx = this.db.tx;
    if (await tx.classRoom.findFirst({ where: { name: input.name }, select: { id: true } })) {
      throw roomNameTaken();
    }
    const row = await tx.classRoom.create({
      data: { tenantId: this.tenantId, ...input },
      select: roomSelect,
    });
    await this.audit.record({
      entity: 'class_room',
      entityId: row.id,
      action: 'CREATE',
      newValues: { ...input },
    });
    return roomView(row);
  }

  async updateRoom(id: string, input: RoomPatch): Promise<ClassRoomView> {
    const tx = this.db.tx;
    const before = await tx.classRoom.findUnique({ where: { id }, select: roomSelect });
    if (!before) throw new NotFoundException('Room not found');
    const data = Object.fromEntries(
      Object.entries(input).filter(
        ([k, v]) => v !== undefined && before[k as keyof RoomPatch] !== v,
      ),
    ) as RoomPatch;
    if (Object.keys(data).length === 0) return roomView(before);
    if (
      data.name !== undefined &&
      (await tx.classRoom.findFirst({
        where: { name: data.name, id: { not: id } },
        select: { id: true },
      }))
    ) {
      throw roomNameTaken();
    }
    const row = await tx.classRoom.update({ where: { id }, data, select: roomSelect });
    await this.audit.record({
      entity: 'class_room',
      entityId: id,
      action: 'UPDATE',
      oldValues: Object.fromEntries(
        Object.keys(data).map((k) => [k, before[k as keyof RoomPatch] ?? null]),
      ),
      newValues: { ...data },
    });
    return roomView(row);
  }

  /** Only an unused room (409 IN_USE): one in use is deactivated instead. */
  async deleteRoom(id: string): Promise<void> {
    const tx = this.db.tx;
    const room = await tx.classRoom.findUnique({ where: { id }, select: roomSelect });
    if (!room) throw new NotFoundException('Room not found');
    if (room._count.entries > 0) {
      throw apiError(409, 'IN_USE', 'This room is in the routine: deactivate it instead', {
        usage: { cells: room._count.entries },
      });
    }
    await tx.classRoom.delete({ where: { id } });
    await this.audit.record({
      entity: 'class_room',
      entityId: id,
      action: 'DELETE',
      oldValues: { name: room.name, capacity: room.capacity },
    });
  }
}
