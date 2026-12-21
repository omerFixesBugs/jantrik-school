import { Injectable, NotFoundException } from '@nestjs/common';
import { searchStudentIds, type Prisma } from '@jantrik/db';
import {
  TRANSPORT_LIMITS,
  addDays,
  changeDateProblem,
  dateFromDb,
  dateToDb,
  earliestChangeDate,
  formatBdPhone,
  lastDayBefore,
  overCapacity,
  toAsciiDigits,
  toCsv,
  type AssignTransport,
  type ChildTransport,
  type EndTransportAssignment,
  type IsoDate,
  type StudentTransport,
  type TransportAssignResult,
  type TransportAssignmentView,
  type TransportCandidate,
  type TransportCandidatesQuery,
  type TransportClassOption,
  type TransportRider,
  type TransportRouteDetail,
} from '@jantrik/shared';
import { AuditService, type AuditEntry } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';
import { TransportAccessService } from './transport-access.service.js';
import {
  TransportFleetService,
  VEHICLE_REF_SELECT,
  vehicleFull,
} from './transport-fleet.service.js';

const NIL_UUID = '00000000-0000-0000-0000-000000000000';

/** The first day after `date` (a closed ride's last day): the earliest a new ride may start. */
const dayAfter = (date: IsoDate): IsoDate => addDays(date, 1);

/** An assignment as the student's page and the guardian's card show it. */
const ASSIGNMENT_SELECT = {
  id: true,
  fromDate: true,
  toDate: true,
  endReason: true,
  route: {
    select: { id: true, name: true, code: true, vehicle: { select: VEHICLE_REF_SELECT } },
  },
  stop: {
    select: { id: true, name: true, landmark: true, pickupTime: true, dropTime: true },
  },
} satisfies Prisma.TransportAssignmentSelect;

type AssignmentRow = Prisma.TransportAssignmentGetPayload<{ select: typeof ASSIGNMENT_SELECT }>;

/** A rider's student, as the roster reads them (this year's enrolment, the primary guardian). */
const riderStudentSelect = (yearId: string) =>
  ({
    id: true,
    nameBn: true,
    nameEn: true,
    studentCode: true,
    status: true,
    deletedAt: true,
    enrolments: {
      where: { academicYearId: yearId },
      take: 1,
      select: {
        roll: true,
        classLevel: { select: { id: true, nameBn: true, nameEn: true, sortOrder: true } },
        section: { select: { id: true, name: true } },
      },
    },
    guardians: {
      where: { isPrimary: true },
      take: 1,
      select: { guardian: { select: { phone: true } } },
    },
  }) satisfies Prisma.StudentSelect;

type RiderStudent = Prisma.StudentGetPayload<{ select: ReturnType<typeof riderStudentSelect> }>;

/**
 * Students on transport (phase 2 item 5, P2-5.5 to P2-5.8): assigning, moving and removing them
 * (OWNER/ADMIN), the route's roster, its CSV and the driver's print, the student's page (every
 * staff role) and the guardian's card. Assignments are history: a change closes the open one and
 * opens another; nothing is deleted.
 *
 * Locks: the students' advisory locks (by id), then the route's and the stop's rows (FOR SHARE,
 * so turning them off waits), then the vehicle's advisory lock for its seats.
 */
@Injectable()
export class TransportRidersService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly access: TransportAccessService,
    private readonly fleet: TransportFleetService,
    private readonly context: RequestContext,
  ) {}

  /** The current academic year's id (a nil id when none is current, so nothing matches). */
  private async yearId(): Promise<string> {
    const year = await this.db.tx.academicYear.findFirst({
      where: { isCurrent: true },
      select: { id: true },
    });
    return year?.id ?? NIL_UUID;
  }

  // ─────────────────────────── The route page ───────────────────────────

  /**
   * GET /transport/routes/:id (every staff role, P2-5.7): stops in order with their students
   * (enrolled this year) and counts; open assignments of students who left, apart; the guardians'
   * phones for OWNER/ADMIN only (P2-5.2). A deactivated student is listed apart for OWNER/ADMIN
   * only (they end the ride), as on the student's page; the counts keep their seat until then.
   */
  async detail(routeId: string): Promise<TransportRouteDetail> {
    const route = await this.fleet.route(routeId);
    const manages = await this.access.manages();
    const yearId = await this.yearId();
    // At most `rosterRows` (the first to ride kept); `truncated` when more ride (review round 1 N2).
    const open = await this.db.tx.transportAssignment.findMany({
      where: { routeId, endedAt: null },
      orderBy: [{ fromDate: 'asc' }, { id: 'asc' }],
      take: TRANSPORT_LIMITS.rosterRows + 1,
      select: {
        id: true,
        stopId: true,
        fromDate: true,
        student: { select: riderStudentSelect(yearId) },
      },
    });
    const truncated = open.length > TRANSPORT_LIMITS.rosterRows;
    if (truncated) open.length = TRANSPORT_LIMITS.rosterRows;
    const riders = open.map((a) => ({
      stopId: a.stopId,
      enrolled: isEnrolled(a.student),
      deactivated: a.student.deletedAt !== null,
      sort: sortKey(a.student),
      rider: rider(a.id, dateFromDb(a.fromDate), a.student, manages),
    }));
    riders.sort((x, y) => (x.sort < y.sort ? -1 : x.sort > y.sort ? 1 : 0));
    const stopNames = new Map(route.stops.map((s) => [s.id, s.name]));
    return {
      ...route,
      today: await this.access.today(),
      phones: manages,
      truncated,
      stops: route.stops.map((s) => ({
        ...s,
        students: riders.filter((r) => r.enrolled && r.stopId === s.id).map((r) => r.rider),
      })),
      left: riders
        .filter((r) => !r.enrolled && (manages || !r.deactivated))
        .map((r) => ({ ...r.rider, stop: { id: r.stopId, name: stopNames.get(r.stopId) ?? '' } })),
    };
  }

  /**
   * GET /transport/routes/:id/roster.csv (OWNER/ADMIN, P2-5.7): stop by stop, its students (UTF-8
   * with a BOM, ASCII digits, phones as 01XXX-XXXXXX; class, section and roll headed with the
   * institute's own words; cells that start like a formula escaped by `toCsv`).
   */
  async rosterCsv(
    routeId: string,
    locale: 'bn' | 'en',
  ): Promise<{ text: string; truncated: boolean }> {
    const route = await this.detail(routeId);
    const words = await this.labels(locale);
    const bn = locale === 'bn';
    const header = bn
      ? [
          'স্টপের ক্রম',
          'স্টপ',
          'সকালে ওঠা',
          'বিকেলে নামা',
          'শিক্ষার্থী',
          'শিক্ষার্থী নম্বর',
          words['class_level'] ?? 'শ্রেণি',
          words['section'] ?? 'শাখা',
          words['roll'] ?? 'রোল',
          'অভিভাবকের মোবাইল',
          'যেদিন থেকে',
        ]
      : [
          'Stop no.',
          'Stop',
          'Pickup',
          'Drop',
          'Student',
          'Student no.',
          words['class_level'] ?? 'Class',
          words['section'] ?? 'Section',
          words['roll'] ?? 'Roll',
          'Guardian phone',
          'From',
        ];
    const name = (bnName: string | null, enName: string | null) =>
      (bn ? (bnName ?? enName) : (enName ?? bnName)) ?? '';
    const rows: (string | number | null)[][] = [header];
    route.stops
      .filter((s) => s.isActive)
      .forEach((s, i) => {
        for (const r of s.students) {
          rows.push([
            i + 1,
            s.name,
            s.pickupTime ?? '',
            s.dropTime ?? '',
            name(r.nameBn, r.nameEn),
            r.studentCode,
            r.classLevel ? name(r.classLevel.nameBn, r.classLevel.nameEn) : '',
            r.section?.name ?? '',
            r.roll,
            r.guardianPhone ? formatBdPhone(r.guardianPhone) : '',
            r.fromDate,
          ]);
        }
      });
    return { text: toCsv(rows), truncated: route.truncated };
  }

  /** Class, section and roll as the institute calls them: its own, else its type's. */
  private async labels(locale: 'bn' | 'en'): Promise<Record<string, string>> {
    const tx = this.db.tx;
    const keys = ['class_level', 'section', 'roll'];
    const tenant = await tx.tenant.findFirstOrThrow({ select: { instituteTypeId: true } });
    const own = await tx.tenantLabel.findMany({ where: { key: { in: keys } } });
    const defaults = await tx.templateLabel.findMany({
      where: { instituteTypeId: tenant.instituteTypeId, key: { in: keys } },
    });
    const out: Record<string, string> = {};
    for (const key of keys) {
      const row = own.find((x) => x.key === key) ?? defaults.find((x) => x.key === key);
      if (row) out[key] = locale === 'bn' ? row.valueBn : row.valueEn;
    }
    return out;
  }

  // ─────────────────────────── Assigning ───────────────────────────

  /**
   * POST /transport/assignments (OWNER/ADMIN, P2-5.5, P2-5.6): students to one stop from a date.
   * Each must be enrolled this year (422 `NOT_ENROLLED` with the ids); one on another stop is
   * moved (the old assignment ends the day before; never before its own start, 422
   * `START_DATE`); one already on this stop is left as is. A new ride never starts on or before
   * the last day of one of the student's closed rides (422 `START_DATE` with the students). A vehicle that would carry more than
   * its seats is 409 `VEHICLE_FULL` unless confirmed, which the audit rows record.
   */
  async assign(input: AssignTransport): Promise<TransportAssignResult> {
    const tx = this.db.tx;
    const today = await this.access.today();
    const fromDate = input.fromDate ?? today;
    if (changeDateProblem(fromDate, today)) throw startDate(earliestChangeDate(today), today);
    const ids = [...input.studentIds].sort();
    for (const id of ids) await this.access.lock(`student:${id}`);

    const stop = await this.shareStop(input.stopId);
    const yearId = await this.yearId();
    const enrolled = await tx.student.findMany({
      where: {
        id: { in: ids },
        deletedAt: null,
        status: 'ACTIVE',
        enrolments: { some: { academicYearId: yearId } },
      },
      select: { id: true },
    });
    const ok = new Set(enrolled.map((s) => s.id));
    const notEnrolled = ids.filter((id) => !ok.has(id));
    if (notEnrolled.length > 0) {
      throw apiError(422, 'NOT_ENROLLED', 'Only students enrolled this year ride', {
        field: 'studentIds',
        studentIds: notEnrolled,
      });
    }

    const open = await tx.transportAssignment.findMany({
      where: { studentId: { in: ids }, endedAt: null },
      select: {
        id: true,
        studentId: true,
        stopId: true,
        routeId: true,
        fromDate: true,
        route: { select: { vehicleId: true, isActive: true } },
      },
    });
    const unchanged = open.filter((o) => o.stopId === stop.id);
    const moving = open.filter((o) => o.stopId !== stop.id);
    const staying = new Set(unchanged.map((o) => o.studentId));
    const coming = ids.filter((id) => !staying.has(id));

    // A new ride starts on or after the open one's first day (it is moved) and after the last day
    // of every closed one (rides never overlap, review round 1 S1). Read under the students' locks.
    const firstFree = new Map<string, IsoDate>();
    for (const o of moving) firstFree.set(o.studentId, dateFromDb(o.fromDate));
    const closed = coming.length
      ? await tx.transportAssignment.groupBy({
          by: ['studentId'],
          where: { studentId: { in: coming }, endedAt: { not: null } },
          _max: { toDate: true },
        })
      : [];
    for (const c of closed) {
      if (!c._max.toDate) continue;
      const after = dayAfter(dateFromDb(c._max.toDate));
      const was = firstFree.get(c.studentId);
      if (!was || after > was) firstFree.set(c.studentId, after);
    }
    const early = [...firstFree].filter(([, first]) => fromDate < first);
    if (early.length > 0) {
      const earliest = early.map(([, first]) => first).sort()[early.length - 1]!;
      throw startDate(earliest, today, early.map(([studentId]) => studentId).sort());
    }

    let over: { vehicleId: string; seats: number; riders: number; adding: number } | null = null;
    if (stop.vehicleId && coming.length > 0) {
      const vehicleId = stop.vehicleId;
      await this.access.lock(`vehicle:${vehicleId}`);
      const vehicle = await tx.transportVehicle.findUniqueOrThrow({
        where: { id: vehicleId },
        select: { seats: true },
      });
      const already = new Set(
        moving
          .filter((o) => o.route.vehicleId === vehicleId && o.route.isActive)
          .map((o) => o.studentId),
      );
      const adding = coming.filter((id) => !already.has(id)).length;
      const riders = await this.fleet.vehicleRiders(vehicleId);
      if (overCapacity(vehicle.seats, riders, adding)) {
        if (!input.confirmOverCapacity) throw vehicleFull(vehicle.seats, riders, adding);
        over = { vehicleId, seats: vehicle.seats, riders, adding };
      }
    }

    const now = this.access.now();
    const userId = this.access.userId;
    const toDate = lastDayBefore(fromDate);
    if (moving.length > 0) {
      await tx.transportAssignment.updateMany({
        where: { id: { in: moving.map((o) => o.id) }, endedAt: null },
        data: {
          toDate: dateToDb(toDate),
          endedAt: now,
          endedById: userId,
          endReason: 'MOVED',
        },
      });
    }
    const created = coming.length
      ? await tx.transportAssignment.createManyAndReturn({
          data: coming.map((studentId) => ({
            tenantId: this.access.tenantId,
            studentId,
            routeId: stop.routeId,
            stopId: stop.id,
            fromDate: dateToDb(fromDate),
            startedById: userId,
            startedAt: now,
          })),
          select: { id: true, studentId: true },
        })
      : [];
    const movedFrom = new Map(moving.map((o) => [o.studentId, o]));
    const entries: AuditEntry[] = [
      ...moving.map((o): AuditEntry => ({
        entity: 'transport_assignment',
        entityId: o.id,
        action: 'UPDATE',
        oldValues: { endedAt: null },
        newValues: { toDate, endReason: 'MOVED', studentId: o.studentId },
      })),
      ...created.map((c): AuditEntry => {
        const was = movedFrom.get(c.studentId);
        return {
          entity: 'transport_assignment',
          entityId: c.id,
          action: 'CREATE',
          newValues: {
            studentId: c.studentId,
            routeId: stop.routeId,
            stopId: stop.id,
            fromDate,
            ...(was ? { movedFrom: { assignmentId: was.id, stopId: was.stopId } } : {}),
            ...(over ? { overCapacity: over } : {}),
          },
        };
      }),
    ];
    await this.audit.recordMany(entries);
    return {
      today,
      assigned: created.length - moving.length,
      moved: moving.length,
      unchanged: unchanged.length,
    };
  }

  /**
   * A stop with its route, both active (422 `STOP_INACTIVE`; 404), their rows held FOR SHARE so
   * neither is turned off (nor the route's vehicle changed) until this transaction ends.
   */
  private async shareStop(
    stopId: string,
  ): Promise<{ id: string; routeId: string; vehicleId: string | null }> {
    const tx = this.db.tx;
    const head = await tx.transportStop.findUnique({
      where: { id: stopId },
      select: { routeId: true },
    });
    if (!head) throw new NotFoundException('Stop not found');
    const routes = await tx.$queryRaw<{ is_active: boolean; vehicle_id: string | null }[]>`
      SELECT is_active, vehicle_id FROM public.transport_routes
        WHERE id = ${head.routeId}::uuid FOR SHARE`;
    const stops = await tx.$queryRaw<{ is_active: boolean }[]>`
      SELECT is_active FROM public.transport_stops WHERE id = ${stopId}::uuid FOR SHARE`;
    const route = routes[0];
    const stop = stops[0];
    if (!route || !stop) throw new NotFoundException('Stop not found');
    if (!route.is_active || !stop.is_active) {
      throw apiError(422, 'STOP_INACTIVE', 'This stop or its route is turned off', {
        field: 'stopId',
      });
    }
    return { id: stopId, routeId: head.routeId, vehicleId: route.vehicle_id };
  }

  /**
   * POST /transport/assignments/:id/end (OWNER/ADMIN, P2-5.5): the student no longer rides from
   * `fromDate` (today when omitted; 422 `START_DATE` before the assignment's first day or out of
   * the window); 409 `ASSIGNMENT_CLOSED` when it is closed already.
   */
  async end(id: string, input: EndTransportAssignment): Promise<StudentTransport> {
    const tx = this.db.tx;
    const head = await tx.transportAssignment.findUnique({
      where: { id },
      select: { studentId: true },
    });
    if (!head) throw new NotFoundException('Assignment not found');
    await this.access.lock(`student:${head.studentId}`);
    const rows = await tx.$queryRaw<{ from_date: Date; ended_at: Date | null }[]>`
      SELECT from_date, ended_at FROM public.transport_assignments
        WHERE id = ${id}::uuid FOR UPDATE`;
    const row = rows[0];
    if (!row) throw new NotFoundException('Assignment not found');
    if (row.ended_at !== null) {
      throw apiError(409, 'ASSIGNMENT_CLOSED', 'This student was moved or removed already');
    }
    const today = await this.access.today();
    const first = dateFromDb(row.from_date);
    const fromDate = input.fromDate ?? today;
    if (changeDateProblem(fromDate, today, first)) {
      throw startDate(earliestChangeDate(today, first), today);
    }
    const toDate = lastDayBefore(fromDate);
    await tx.transportAssignment.update({
      where: { id },
      data: {
        toDate: dateToDb(toDate),
        endedAt: this.access.now(),
        endedById: this.access.userId,
        endReason: 'REMOVED',
      },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'transport_assignment',
      entityId: id,
      action: 'UPDATE',
      oldValues: { endedAt: null },
      newValues: { toDate, endReason: 'REMOVED', studentId: head.studentId },
    });
    return this.student(head.studentId);
  }

  // ─────────────────────────── The picker ───────────────────────────

  /** GET /transport/classes (OWNER/ADMIN): the active classes with this year's sections. */
  async classes(): Promise<TransportClassOption[]> {
    const yearId = await this.yearId();
    return this.db.tx.classLevel.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        nameBn: true,
        nameEn: true,
        sections: {
          where: { academicYearId: yearId, isActive: true },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
          select: { id: true, name: true },
        },
      },
    });
  }

  /**
   * GET /transport/candidates (OWNER/ADMIN, P2-5.5): students enrolled this year (ACTIVE) of a
   * class, a section or found by name or number (Bangla digits too), with where they ride now.
   */
  async candidates(q: TransportCandidatesQuery): Promise<TransportCandidate[]> {
    const tx = this.db.tx;
    const yearId = await this.yearId();
    const ids = q.q
      ? await searchStudentIds(tx, { term: toAsciiDigits(q.q), limit: TRANSPORT_LIMITS.candidates })
      : null;
    if (ids && ids.length === 0) return [];
    const rows = await tx.enrolment.findMany({
      where: {
        academicYearId: yearId,
        ...(ids ? { studentId: { in: ids } } : {}),
        ...(q.classLevelId ? { classLevelId: q.classLevelId } : {}),
        ...(q.sectionId ? { sectionId: q.sectionId } : {}),
        student: { status: 'ACTIVE', deletedAt: null },
      },
      orderBy: [
        { classLevel: { sortOrder: 'asc' } },
        { section: { name: 'asc' } },
        { roll: 'asc' },
        { studentId: 'asc' },
      ],
      take: TRANSPORT_LIMITS.candidates,
      select: {
        roll: true,
        classLevel: { select: { id: true, nameBn: true, nameEn: true } },
        section: { select: { id: true, name: true } },
        student: {
          select: {
            id: true,
            nameBn: true,
            nameEn: true,
            studentCode: true,
            transportAssignments: {
              where: { endedAt: null },
              take: 1,
              select: {
                id: true,
                route: { select: { id: true, name: true } },
                stop: { select: { id: true, name: true } },
              },
            },
          },
        },
      },
    });
    return rows.map((e) => {
      const a = e.student.transportAssignments[0];
      return {
        studentId: e.student.id,
        nameBn: e.student.nameBn,
        nameEn: e.student.nameEn,
        studentCode: e.student.studentCode,
        classLevel: e.classLevel,
        section: e.section,
        roll: e.roll,
        current: a
          ? {
              assignmentId: a.id,
              routeId: a.route.id,
              routeName: a.route.name,
              stopId: a.stop.id,
              stopName: a.stop.name,
            }
          : null,
      };
    });
  }

  // ─────────────────────────── A student's transport ───────────────────────────

  /**
   * GET /transport/students/:id (every staff role, P2-5.8): the current stop and the earlier. A
   * deactivated student is OWNER/ADMIN's alone, as on the student's page (they end the ride):
   * 404 for anyone else.
   */
  async student(studentId: string): Promise<StudentTransport> {
    const tx = this.db.tx;
    const s = await tx.student.findUnique({
      where: { id: studentId },
      select: { deletedAt: true },
    });
    if (!s || (s.deletedAt && !(await this.access.manages()))) {
      throw new NotFoundException('Student not found');
    }
    // One query after another: the request's transaction is one connection (review round 1 N5).
    const current = await tx.transportAssignment.findFirst({
      where: { studentId, endedAt: null },
      select: ASSIGNMENT_SELECT,
    });
    const history = await tx.transportAssignment.findMany({
      where: { studentId, endedAt: { not: null } },
      orderBy: [{ fromDate: 'desc' }, { endedAt: 'desc' }, { id: 'desc' }],
      take: TRANSPORT_LIMITS.history,
      select: ASSIGNMENT_SELECT,
    });
    return {
      today: await this.access.today(),
      current: current ? assignmentView(current) : null,
      history: history.map((h) => ({ ...assignmentView(h), vehicle: null })),
    };
  }

  /**
   * GET /me/children/:id/transport (the guardian, P2-5.2): their own child's current route, stop,
   * times, vehicle and driver; nothing for a child who has left; 404 for anyone else's child.
   */
  async child(studentId: string): Promise<ChildTransport> {
    const tx = this.db.tx;
    const userId = this.context.requirePrincipal().userId;
    const link = await tx.studentGuardian.findFirst({
      where: { studentId, guardian: { userId }, student: { deletedAt: null } },
      select: { student: { select: { status: true } } },
    });
    if (!link) throw new NotFoundException('Child not found');
    if (link.student.status !== 'ACTIVE') return { assignment: null };
    const row = await tx.transportAssignment.findFirst({
      where: { studentId, endedAt: null },
      select: ASSIGNMENT_SELECT,
    });
    return { assignment: row ? assignmentView(row) : null };
  }
}

function assignmentView(r: AssignmentRow): TransportAssignmentView {
  return {
    id: r.id,
    route: { id: r.route.id, name: r.route.name, code: r.route.code },
    stop: r.stop,
    vehicle: r.route.vehicle,
    fromDate: dateFromDb(r.fromDate),
    toDate: r.toDate ? dateFromDb(r.toDate) : null,
    endReason: r.endReason,
  };
}

/** Enrolled this year and still here (P2-5.5): else listed apart, to close. */
const isEnrolled = (s: RiderStudent): boolean =>
  s.status === 'ACTIVE' && s.deletedAt === null && s.enrolments.length > 0;

/** Class order, section, roll, name: the roster's order. */
function sortKey(s: RiderStudent): string {
  const e = s.enrolments[0];
  const pad = (n: number, w: number) => String(n).padStart(w, '0');
  return [
    pad(e?.classLevel.sortOrder ?? 99999, 6),
    e?.section?.name ?? '\uffff',
    pad(e?.roll ?? 999999, 7),
    s.nameBn ?? s.nameEn ?? '',
    s.id,
  ].join('\u0000');
}

function rider(
  assignmentId: string,
  fromDate: IsoDate,
  s: RiderStudent,
  phones: boolean,
): TransportRider {
  const e = s.enrolments[0];
  return {
    assignmentId,
    studentId: s.id,
    nameBn: s.nameBn,
    nameEn: s.nameEn,
    studentCode: s.studentCode,
    classLevel: e
      ? { id: e.classLevel.id, nameBn: e.classLevel.nameBn, nameEn: e.classLevel.nameEn }
      : null,
    section: e?.section ?? null,
    roll: e?.roll ?? null,
    guardianPhone: phones ? (s.guardians[0]?.guardian.phone ?? null) : null,
    fromDate,
  };
}

/** 422 `START_DATE`: the window a change may take effect in. */
function startDate(earliest: IsoDate, latest: IsoDate, studentIds?: string[]) {
  return apiError(422, 'START_DATE', 'The date is out of the allowed range', {
    field: 'fromDate',
    earliest,
    latest,
    ...(studentIds ? { studentIds } : {}),
  });
}
