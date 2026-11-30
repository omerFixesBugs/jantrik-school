import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  addDays,
  dateFromDb,
  dateToDb,
  isRemovedRange,
  kitchenCount,
  peakOccupancy,
  rangesOverlap,
  todayAt,
  type BoarderView,
  type BoardingAllotmentView,
  type BoardingChangeResult,
  type BoardingEndPreview,
  type BoardingRoomsResponse,
  type BoardingRoomView,
  type BoardingStudentRef,
  type UnchargedBoardingDue,
  type createAllotmentSchema,
  type createBoardingRoomSchema,
  type createMealAbsenceSchema,
  type createMealMemberSchema,
  type createMealPlanSchema,
  type DateRange,
  type endAllotmentSchema,
  type IsoDate,
  type KitchenCountView,
  type MealAbsenceSheet,
  type MealAbsenceView,
  type MealKind,
  type MealPlanMemberView,
  type MealPlanView,
  type moveAllotmentSchema,
  type updateBoardingRoomSchema,
  type updateMealPlanSchema,
} from '@jantrik/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { FeeDuesService } from '../fees/dues/fee-dues.service.js';
import { Db } from '../tenancy/db.service.js';

type RoomCreate = z.output<typeof createBoardingRoomSchema>;
type RoomUpdate = z.output<typeof updateBoardingRoomSchema>;
type AllotInput = z.output<typeof createAllotmentSchema>;
type MoveInput = z.output<typeof moveAllotmentSchema>;
type EndInput = z.output<typeof endAllotmentSchema>;
type PlanCreate = z.output<typeof createMealPlanSchema>;
type PlanUpdate = z.output<typeof updateMealPlanSchema>;
type MemberCreate = z.output<typeof createMealMemberSchema>;
type AbsenceCreate = z.output<typeof createMealAbsenceSchema>;

const studentSelect = { id: true, studentCode: true, nameBn: true, nameEn: true } as const;
type AllotmentRow = Prisma.BoardingAllotmentGetPayload<{
  include: {
    student: { select: typeof studentSelect };
    room: { select: { id: true; name: true } };
  };
}>;
type MemberRow = Prisma.MealPlanMemberGetPayload<{
  include: {
    student: { select: typeof studentSelect };
    mealPlan: { select: { id: true; nameBn: true; nameEn: true } };
  };
}>;

const allotmentInclude = {
  student: { select: studentSelect },
  room: { select: { id: true, name: true } },
} as const;
const memberInclude = {
  student: { select: studentSelect },
  mealPlan: { select: { id: true, nameBn: true, nameEn: true } },
} as const;

const range = (r: { fromDate: Date; toDate: Date | null }): DateRange => ({
  from: dateFromDb(r.fromDate),
  to: r.toDate ? dateFromDb(r.toDate) : null,
});
const heldToday = (r: DateRange, today: IsoDate) =>
  r.from <= today && (r.to === null || today <= r.to);

function allotmentView(a: AllotmentRow): BoardingAllotmentView {
  const r = range(a);
  return {
    id: a.id,
    student: a.student,
    room: a.room,
    seatLabel: a.seatLabel,
    fromDate: r.from,
    toDate: r.to,
    endReason: a.endReason,
    removed: isRemovedRange(r),
  };
}

function memberView(m: MemberRow): MealPlanMemberView {
  const r = range(m);
  return {
    id: m.id,
    student: m.student,
    plan: m.mealPlan,
    fromDate: r.from,
    toDate: r.to,
    endReason: m.endReason,
    removed: isRemovedRange(r),
  };
}

/** The reason a fee due cancelled by a seat's (a membership's) end carries (fees shows it). */
const seatEnded = (toDate: IsoDate, reason: string) =>
  `সিট ছেড়েছে (seat ended) ${toDate}: ${reason}`.slice(0, 500);
const planEnded = (toDate: IsoDate, reason: string) =>
  `খাবার বন্ধ (meal plan ended) ${toDate}: ${reason}`.slice(0, 500);

/**
 * Boarding (madrasa pack 2b, docs/boarding.md): rooms and seats, meal plans and their members,
 * meal absences and the kitchen count. Charges are fee dues: the fees module generates them from
 * what this module tells it (BoardingRoster); ending a seat or a membership asks the fees module
 * to cancel the later dues it no longer holds (MB-7). This module never writes fee tables.
 *
 * The database enforces the seat rules itself (migration 20261129140100); this service checks the
 * same rules first, under the same locks, so a client gets a clear code instead of a 500. Locks,
 * always in this order: the student's fee locks (FeeDuesService.lockStudentForAudience), the
 * student's boarding lock (advisory, with the institute in its key), the room's row (written,
 * so a concurrent closing or capacity cut fails under REPEATABLE READ instead of passing unseen:
 * review round 1 of #55).
 */
@Injectable()
export class BoardingService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly fees: FeeDuesService,
  ) {}

  private get tenantId(): string {
    return this.context.requireTenantId();
  }

  private get actor(): string {
    return this.context.requirePrincipal().userId;
  }

  async today(): Promise<IsoDate> {
    const t = await this.db.tx.tenant.findFirstOrThrow({ select: { timezone: true } });
    return todayAt(t.timezone, this.clock.now());
  }

  private async lockStudent(studentId: string, kind: 'boarding-student' | 'meal-member') {
    await this.fees.lockStudentForAudience(studentId);
    await this.db.tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`${kind}:${this.tenantId}:${studentId}`}, 0))`;
  }

  /** An active student of the institute (404 otherwise: another institute's is invisible). */
  private async student(id: string): Promise<BoardingStudentRef> {
    const s = await this.db.tx.student.findFirst({
      where: { id, deletedAt: null, status: 'ACTIVE' },
      select: studentSelect,
    });
    if (!s) throw new NotFoundException('Student not found');
    return s;
  }

  // ─────────────────────────── Rooms ───────────────────────────

  async rooms(): Promise<BoardingRoomsResponse> {
    const today = await this.today();
    const [rooms, live] = await Promise.all([
      this.db.tx.boardingRoom.findMany({ orderBy: [{ isActive: 'desc' }, { name: 'asc' }] }),
      this.db.tx.boardingAllotment.findMany({
        where: {
          fromDate: { lte: dateToDb(today) },
          OR: [{ toDate: null }, { toDate: { gte: dateToDb(today) } }],
        },
        include: allotmentInclude,
        orderBy: [{ seatLabel: 'asc' }, { fromDate: 'asc' }],
      }),
    ]);
    const views: BoardingRoomView[] = rooms.map((r) => {
      const occupants = live
        .filter((a) => a.roomId === r.id && heldToday(range(a), today))
        .map((a) => ({
          allotmentId: a.id,
          student: a.student,
          seatLabel: a.seatLabel,
          fromDate: dateFromDb(a.fromDate),
          toDate: a.toDate ? dateFromDb(a.toDate) : null,
        }));
      return {
        id: r.id,
        name: r.name,
        building: r.building,
        floor: r.floor,
        capacity: r.capacity,
        note: r.note,
        isActive: r.isActive,
        occupants,
        free: r.isActive ? Math.max(0, r.capacity - occupants.length) : 0,
      };
    });
    const active = views.filter((v) => v.isActive);
    const capacity = active.reduce((n, r) => n + r.capacity, 0);
    const occupied = active.reduce((n, r) => n + r.occupants.length, 0);
    return {
      today,
      rooms: views,
      totals: { capacity, occupied, free: active.reduce((n, r) => n + r.free, 0) },
    };
  }

  private async activeRoomNameTaken(name: string, exceptId?: string) {
    const row = await this.db.tx.boardingRoom.findFirst({
      where: { name, isActive: true, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { id: true },
    });
    return row !== null;
  }

  private async roomView(id: string): Promise<BoardingRoomView> {
    const view = (await this.rooms()).rooms.find((r) => r.id === id);
    if (!view) throw new NotFoundException('Room not found');
    return view;
  }

  async createRoom(input: RoomCreate): Promise<BoardingRoomView> {
    if (await this.activeRoomNameTaken(input.name)) {
      throw apiError(409, 'DUPLICATE', 'Another room already has this name', { field: 'name' });
    }
    const row = await this.db.tx.boardingRoom.create({
      data: {
        tenantId: this.tenantId,
        name: input.name,
        building: input.building ?? null,
        floor: input.floor ?? null,
        capacity: input.capacity,
        note: input.note ?? null,
        createdById: this.actor,
      },
    });
    await this.audit.record({
      entity: 'boarding_room',
      entityId: row.id,
      action: 'CREATE',
      newValues: {
        name: row.name,
        capacity: row.capacity,
        building: row.building,
        floor: row.floor,
      },
    });
    return this.roomView(row.id);
  }

  /** Peak seats held in a room from today on (capacity and closing checks, as the trigger). */
  private async peakFromToday(roomId: string, today: IsoDate): Promise<number> {
    const rows = await this.db.tx.boardingAllotment.findMany({
      where: { roomId },
      select: { fromDate: true, toDate: true },
    });
    return peakOccupancy(rows.map(range), { from: today, to: null });
  }

  async updateRoom(id: string, patch: RoomUpdate): Promise<BoardingRoomView> {
    const [locked] = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM boarding_rooms WHERE id = ${id}::uuid FOR UPDATE`;
    if (!locked) throw new NotFoundException('Room not found');
    const before = await this.db.tx.boardingRoom.findUniqueOrThrow({ where: { id } });
    const isActive = patch.isActive ?? before.isActive;
    const name = patch.name ?? before.name;
    if (isActive && (await this.activeRoomNameTaken(name, id))) {
      throw apiError(409, 'DUPLICATE', 'Another room already has this name', { field: 'name' });
    }
    const capacity = patch.capacity ?? before.capacity;
    if (capacity < before.capacity || (before.isActive && !isActive)) {
      const peak = await this.peakFromToday(id, await this.today());
      if (before.isActive && !isActive && peak > 0) {
        throw apiError(409, 'ROOM_IN_USE', 'Students hold seats in this room', { held: peak });
      }
      if (peak > capacity) {
        throw apiError(409, 'ROOM_FULL', 'The room holds more seats than that', { held: peak });
      }
    }
    const row = await this.db.tx.boardingRoom.update({
      where: { id },
      data: {
        name,
        building: patch.building === undefined ? before.building : patch.building,
        floor: patch.floor === undefined ? before.floor : patch.floor,
        note: patch.note === undefined ? before.note : patch.note,
        capacity,
        isActive,
      },
    });
    await this.audit.record({
      entity: 'boarding_room',
      entityId: id,
      action: 'UPDATE',
      oldValues: {
        name: before.name,
        building: before.building,
        floor: before.floor,
        capacity: before.capacity,
        note: before.note,
        isActive: before.isActive,
      },
      newValues: {
        name: row.name,
        building: row.building,
        floor: row.floor,
        capacity: row.capacity,
        note: row.note,
        isActive: row.isActive,
      },
    });
    return this.roomView(id);
  }

  // ─────────────────────────── Allotments ───────────────────────────

  async allotments(filter: {
    studentId?: string;
    roomId?: string;
  }): Promise<BoardingAllotmentView[]> {
    const rows = await this.db.tx.boardingAllotment.findMany({
      where: {
        ...(filter.studentId ? { studentId: filter.studentId } : {}),
        ...(filter.roomId ? { roomId: filter.roomId } : {}),
      },
      include: allotmentInclude,
      orderBy: [{ fromDate: 'desc' }, { createdAt: 'desc' }],
      take: 500,
    });
    return rows.map(allotmentView);
  }

  private async allotmentRow(id: string): Promise<AllotmentRow> {
    const row = await this.db.tx.boardingAllotment.findUnique({
      where: { id },
      include: allotmentInclude,
    });
    if (!row) throw new NotFoundException('Allotment not found');
    return row;
  }

  /**
   * The seat rules, checked under the student's and the room's locks (the trigger's, in its
   * order): the room is active, the student holds no other seat from that day on, nobody else
   * holds the label, the room never goes above its capacity.
   */
  private async checkSeat(input: {
    studentId: string;
    roomId: string;
    seatLabel: string | null;
    fromDate: IsoDate;
  }): Promise<void> {
    const tx = this.db.tx;
    const [room] = await tx.$queryRaw<{ capacity: number; is_active: boolean }[]>`
      UPDATE boarding_rooms SET updated_at = updated_at WHERE id = ${input.roomId}::uuid
      RETURNING capacity, is_active`;
    if (!room) throw new NotFoundException('Room not found');
    if (!room.is_active) throw apiError(422, 'ROOM_INACTIVE', 'This room is closed');
    const open: DateRange = { from: input.fromDate, to: null };
    const mine = await tx.boardingAllotment.findMany({
      where: { studentId: input.studentId },
      select: { fromDate: true, toDate: true },
    });
    if (mine.some((a) => rangesOverlap(range(a), open))) {
      throw apiError(409, 'SEAT_OVERLAP', 'The student already holds a seat then');
    }
    const inRoom = await tx.boardingAllotment.findMany({
      where: { roomId: input.roomId },
      select: { fromDate: true, toDate: true, seatLabel: true },
    });
    if (
      input.seatLabel &&
      inRoom.some((a) => a.seatLabel === input.seatLabel && rangesOverlap(range(a), open))
    ) {
      throw apiError(409, 'SEAT_TAKEN', 'Another student holds this seat then');
    }
    if (peakOccupancy(inRoom.map(range), open) >= room.capacity) {
      throw apiError(409, 'ROOM_FULL', 'The room has no free seat then', {
        capacity: room.capacity,
      });
    }
  }

  private async insertAllotment(input: {
    studentId: string;
    roomId: string;
    seatLabel: string | null;
    fromDate: IsoDate;
  }) {
    return this.db.tx.boardingAllotment.create({
      data: {
        tenantId: this.tenantId,
        studentId: input.studentId,
        roomId: input.roomId,
        seatLabel: input.seatLabel,
        fromDate: dateToDb(input.fromDate),
        createdById: this.actor,
      },
      include: allotmentInclude,
    });
  }

  /** A seat from a day (back-dating allowed: the missing dues appear on the next ledger open). */
  async allot(input: AllotInput): Promise<BoardingChangeResult<BoardingAllotmentView>> {
    // The stored id, never the request's string: the locks' keys are text (review round 2).
    const studentId = (await this.student(input.studentId)).id;
    await this.lockStudent(studentId, 'boarding-student');
    const seat = { ...input, studentId, seatLabel: input.seatLabel ?? null };
    await this.checkSeat(seat);
    const row = await this.insertAllotment(seat);
    await this.audit.record({
      entity: 'boarding_allotment',
      entityId: row.id,
      action: 'CREATE',
      newValues: {
        studentId: row.studentId,
        roomId: row.roomId,
        seatLabel: row.seatLabel,
        fromDate: input.fromDate,
      },
    });
    return {
      item: allotmentView(row),
      cancelledDues: [],
      unchargedDues: await this.unchargedAfter(studentId, 'BOARDERS'),
    };
  }

  /**
   * After a seat or a membership is made (review round 2 of #55, item 1): the student's dues are
   * made now, in this transaction (this year's months a seat's end cancelled come back), and every
   * month of that audience the student's ranges hold that still has no live due is listed, so the
   * office knows what nobody will charge (an earlier year, a closed head, an admin's cancel).
   */
  private async unchargedAfter(
    studentId: string,
    audience: 'BOARDERS' | 'MEAL_PLAN',
    mealPlanId: string | null = null,
  ): Promise<UnchargedBoardingDue[]> {
    await this.fees.ensureAfterAudienceChange(studentId);
    return this.fees.cancelledAudienceDuesHeld({ studentId, audience, mealPlanId });
  }

  /** Set the last day of a seat (the row is locked by the update itself). */
  private async setEnd(id: string, toDate: IsoDate, reason: string) {
    return this.db.tx.boardingAllotment.update({
      where: { id },
      data: {
        toDate: dateToDb(toDate),
        endReason: reason,
        endedById: this.actor,
        endedAt: this.clock.now(),
      },
      include: allotmentInclude,
    });
  }

  private checkEnd(row: { fromDate: Date; toDate: Date | null }, toDate: IsoDate) {
    const r = range(row);
    if (toDate < addDays(r.from, -1)) {
      throw apiError(422, 'END_BEFORE_START', 'A seat cannot end before it began');
    }
    if (r.to !== null && toDate > r.to) {
      throw apiError(409, 'END_EARLIER_ONLY', 'An end only moves earlier', { toDate: r.to });
    }
  }

  /**
   * The last day a seat is held (MB-7): later boarding dues nobody paid are cancelled through the
   * fees module; one with money on it refuses the end (409 PAID_BOARDING_DUE). The day before
   * the start removes an allotment made by mistake.
   */
  async end(id: string, input: EndInput): Promise<BoardingChangeResult<BoardingAllotmentView>> {
    const first = await this.allotmentRow(id);
    await this.lockStudent(first.studentId, 'boarding-student');
    const before = await this.allotmentRow(id);
    // Ended on that very day already: nothing changes (who ended it and why stay; item 8).
    if (before.toDate && dateFromDb(before.toDate) === input.toDate) {
      return { item: allotmentView(before), cancelledDues: [], unchargedDues: [] };
    }
    this.checkEnd(before, input.toDate);
    const row = await this.setEnd(id, input.toDate, input.reason);
    const cancelledDues = await this.fees.cancelUnheldAudienceDues({
      studentId: row.studentId,
      audience: 'BOARDERS',
      after: input.toDate,
      reason: seatEnded(input.toDate, input.reason),
    });
    await this.audit.record({
      entity: 'boarding_allotment',
      entityId: id,
      action: 'UPDATE',
      oldValues: { toDate: before.toDate ? dateFromDb(before.toDate) : null },
      newValues: {
        toDate: input.toDate,
        reason: input.reason,
        cancelledDues: cancelledDues.map((d) => d.id),
      },
    });
    return { item: allotmentView(row), cancelledDues, unchargedDues: [] };
  }

  /** The student's seats as they would be with this one ending on `toDate`. */
  private async seatsIfEnded(row: AllotmentRow, toDate: IsoDate): Promise<DateRange[]> {
    const seats = await this.db.tx.boardingAllotment.findMany({
      where: { studentId: row.studentId },
      select: { id: true, fromDate: true, toDate: true },
    });
    return seats.map((a) =>
      a.id === row.id ? { from: dateFromDb(a.fromDate), to: toDate } : range(a),
    );
  }

  /**
   * What ending a seat on `toDate` would do, changing nothing: the unpaid boarding dues it would
   * cancel and the paid ones that would refuse it (the end screen shows both before confirming).
   */
  async endPreview(id: string, toDate: IsoDate): Promise<BoardingEndPreview> {
    const row = await this.allotmentRow(id);
    if (row.toDate && dateFromDb(row.toDate) === toDate) return { cancels: [], blockedBy: [] };
    this.checkEnd(row, toDate);
    return this.fees.previewUnheldAudienceDues({
      studentId: row.studentId,
      audience: 'BOARDERS',
      after: toDate,
      ranges: await this.seatsIfEnded(row, toDate),
    });
  }

  /** The same for a meal plan membership (its plan's meal dues). */
  async memberEndPreview(id: string, toDate: IsoDate): Promise<BoardingEndPreview> {
    const row = await this.db.tx.mealPlanMember.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Membership not found');
    if (row.toDate && dateFromDb(row.toDate) === toDate) return { cancels: [], blockedBy: [] };
    this.checkEnd(row, toDate);
    const members = await this.db.tx.mealPlanMember.findMany({
      where: { studentId: row.studentId, mealPlanId: row.mealPlanId },
      select: { id: true, fromDate: true, toDate: true },
    });
    return this.fees.previewUnheldAudienceDues({
      studentId: row.studentId,
      audience: 'MEAL_PLAN',
      mealPlanId: row.mealPlanId,
      after: toDate,
      ranges: members.map((m) =>
        m.id === row.id ? { from: dateFromDb(m.fromDate), to: toDate } : range(m),
      ),
    });
  }

  /**
   * A room change (MB-3): the seat ends the day before `onDate` and the next starts on it, in one
   * transaction, so the month is charged once. A planned end of the old seat carries over.
   */
  async move(id: string, input: MoveInput): Promise<BoardingChangeResult<BoardingAllotmentView>> {
    const first = await this.allotmentRow(id);
    await this.lockStudent(first.studentId, 'boarding-student');
    const before = await this.allotmentRow(id);
    const r = range(before);
    if (isRemovedRange(r) || input.onDate < r.from || (r.to !== null && input.onDate > r.to)) {
      throw apiError(422, 'NOT_HELD', 'The seat is not held on that day');
    }
    const reason = 'কক্ষ বদল (room change)';
    await this.setEnd(id, addDays(input.onDate, -1), reason);
    const seat = {
      studentId: before.studentId,
      roomId: input.roomId,
      seatLabel: input.seatLabel ?? null,
      fromDate: input.onDate,
    };
    await this.checkSeat(seat);
    let next = await this.insertAllotment(seat);
    if (r.to !== null) next = await this.setEnd(next.id, r.to, before.endReason ?? reason);
    const cancelledDues = await this.fees.cancelUnheldAudienceDues({
      studentId: before.studentId,
      audience: 'BOARDERS',
      after: addDays(input.onDate, -1),
      reason: seatEnded(addDays(input.onDate, -1), reason),
    });
    await this.audit.record({
      entity: 'boarding_allotment',
      entityId: id,
      action: 'UPDATE',
      oldValues: { roomId: before.roomId, seatLabel: before.seatLabel, toDate: r.to },
      newValues: {
        movedTo: next.id,
        roomId: input.roomId,
        seatLabel: seat.seatLabel,
        onDate: input.onDate,
        cancelledDues: cancelledDues.map((d) => d.id),
      },
    });
    await this.audit.record({
      entity: 'boarding_allotment',
      entityId: next.id,
      action: 'CREATE',
      newValues: { ...seat, movedFrom: id },
    });
    return {
      item: allotmentView(next),
      cancelledDues,
      unchargedDues: await this.unchargedAfter(before.studentId, 'BOARDERS'),
    };
  }

  // ─────────────────────────── Meal plans ───────────────────────────

  async mealPlans(): Promise<MealPlanView[]> {
    const today = dateToDb(await this.today());
    const [plans, members] = await Promise.all([
      this.db.tx.mealPlan.findMany({ orderBy: [{ isActive: 'desc' }, { nameBn: 'asc' }] }),
      this.db.tx.mealPlanMember.groupBy({
        by: ['mealPlanId'],
        where: { fromDate: { lte: today }, OR: [{ toDate: null }, { toDate: { gte: today } }] },
        _count: { _all: true },
      }),
    ]);
    const counts = new Map(members.map((m) => [m.mealPlanId, m._count._all]));
    return plans.map((p) => ({
      id: p.id,
      nameBn: p.nameBn,
      nameEn: p.nameEn,
      meals: p.meals,
      isActive: p.isActive,
      members: counts.get(p.id) ?? 0,
    }));
  }

  private async planNameTaken(nameBn: string, exceptId?: string) {
    const row = await this.db.tx.mealPlan.findFirst({
      where: { nameBn, isActive: true, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { id: true },
    });
    return row !== null;
  }

  private async planView(id: string): Promise<MealPlanView> {
    const view = (await this.mealPlans()).find((p) => p.id === id);
    if (!view) throw new NotFoundException('Meal plan not found');
    return view;
  }

  async createMealPlan(input: PlanCreate): Promise<MealPlanView> {
    if (await this.planNameTaken(input.nameBn)) {
      throw apiError(409, 'DUPLICATE', 'Another meal plan already has this name', {
        field: 'nameBn',
      });
    }
    const row = await this.db.tx.mealPlan.create({
      data: {
        tenantId: this.tenantId,
        nameBn: input.nameBn,
        nameEn: input.nameEn ?? null,
        meals: input.meals,
        createdById: this.actor,
      },
    });
    await this.audit.record({
      entity: 'meal_plan',
      entityId: row.id,
      action: 'CREATE',
      newValues: { nameBn: row.nameBn, nameEn: row.nameEn, meals: row.meals },
    });
    return this.planView(row.id);
  }

  async updateMealPlan(id: string, patch: PlanUpdate): Promise<MealPlanView> {
    const [locked] = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM meal_plans WHERE id = ${id}::uuid FOR UPDATE`;
    if (!locked) throw new NotFoundException('Meal plan not found');
    const before = await this.db.tx.mealPlan.findUniqueOrThrow({ where: { id } });
    const nameBn = patch.nameBn ?? before.nameBn;
    const isActive = patch.isActive ?? before.isActive;
    // Closed only when nobody is on it from today on: its members would go on being charged
    // (review round 1 of #55, item 4; the trigger meal_plans_guard refuses the same).
    if (before.isActive && !isActive) {
      const today = dateToDb(await this.today());
      const members = await this.db.tx.mealPlanMember.findMany({
        where: { mealPlanId: id, OR: [{ toDate: null }, { toDate: { gte: today } }] },
        select: { fromDate: true, toDate: true },
      });
      const inUse = members.filter((m) => !isRemovedRange(range(m))).length;
      if (inUse > 0) {
        throw apiError(409, 'MEAL_PLAN_IN_USE', 'Students are on this meal plan', {
          members: inUse,
        });
      }
    }
    if (isActive && (await this.planNameTaken(nameBn, id))) {
      throw apiError(409, 'DUPLICATE', 'Another meal plan already has this name', {
        field: 'nameBn',
      });
    }
    const row = await this.db.tx.mealPlan.update({
      where: { id },
      data: {
        nameBn,
        nameEn: patch.nameEn === undefined ? before.nameEn : patch.nameEn,
        meals: patch.meals ?? before.meals,
        isActive,
      },
    });
    await this.audit.record({
      entity: 'meal_plan',
      entityId: id,
      action: 'UPDATE',
      oldValues: {
        nameBn: before.nameBn,
        nameEn: before.nameEn,
        meals: before.meals,
        isActive: before.isActive,
      },
      newValues: {
        nameBn: row.nameBn,
        nameEn: row.nameEn,
        meals: row.meals,
        isActive: row.isActive,
      },
    });
    return this.planView(id);
  }

  async members(planId: string): Promise<MealPlanMemberView[]> {
    const plan = await this.db.tx.mealPlan.findUnique({ where: { id: planId } });
    if (!plan) throw new NotFoundException('Meal plan not found');
    const rows = await this.db.tx.mealPlanMember.findMany({
      where: { mealPlanId: planId },
      include: memberInclude,
      orderBy: [{ fromDate: 'desc' }, { createdAt: 'desc' }],
      take: 500,
    });
    return rows.map(memberView);
  }

  /** One meal plan per student at a time (MB-5). */
  async addMember(
    planId: string,
    input: MemberCreate,
  ): Promise<BoardingChangeResult<MealPlanMemberView>> {
    const studentId = (await this.student(input.studentId)).id;
    await this.lockStudent(studentId, 'meal-member');
    const [plan] = await this.db.tx.$queryRaw<{ is_active: boolean }[]>`
      UPDATE meal_plans SET updated_at = updated_at WHERE id = ${planId}::uuid
      RETURNING is_active`;
    if (!plan) throw new NotFoundException('Meal plan not found');
    if (!plan.is_active) throw apiError(422, 'MEAL_PLAN_INACTIVE', 'This meal plan is closed');
    const mine = await this.db.tx.mealPlanMember.findMany({
      where: { studentId },
      select: { fromDate: true, toDate: true },
    });
    if (mine.some((m) => rangesOverlap(range(m), { from: input.fromDate, to: null }))) {
      throw apiError(409, 'MEAL_PLAN_OVERLAP', 'The student is already on a meal plan then');
    }
    const row = await this.db.tx.mealPlanMember.create({
      data: {
        tenantId: this.tenantId,
        studentId,
        mealPlanId: planId,
        fromDate: dateToDb(input.fromDate),
        createdById: this.actor,
      },
      include: memberInclude,
    });
    await this.audit.record({
      entity: 'meal_plan_member',
      entityId: row.id,
      action: 'CREATE',
      newValues: { studentId: row.studentId, mealPlanId: planId, fromDate: input.fromDate },
    });
    return {
      item: memberView(row),
      cancelledDues: [],
      unchargedDues: await this.unchargedAfter(studentId, 'MEAL_PLAN', planId),
    };
  }

  /** The last day on a plan: later meal dues nobody paid are cancelled (MB-7, as a seat). */
  async endMember(id: string, input: EndInput): Promise<BoardingChangeResult<MealPlanMemberView>> {
    const first = await this.db.tx.mealPlanMember.findUnique({ where: { id } });
    if (!first) throw new NotFoundException('Membership not found');
    await this.lockStudent(first.studentId, 'meal-member');
    const before = await this.db.tx.mealPlanMember.findUniqueOrThrow({
      where: { id },
      include: memberInclude,
    });
    if (before.toDate && dateFromDb(before.toDate) === input.toDate) {
      return { item: memberView(before), cancelledDues: [], unchargedDues: [] };
    }
    this.checkEnd(before, input.toDate);
    const row = await this.db.tx.mealPlanMember.update({
      where: { id },
      data: {
        toDate: dateToDb(input.toDate),
        endReason: input.reason,
        endedById: this.actor,
        endedAt: this.clock.now(),
      },
      include: memberInclude,
    });
    const cancelledDues = await this.fees.cancelUnheldAudienceDues({
      studentId: row.studentId,
      audience: 'MEAL_PLAN',
      mealPlanId: row.mealPlanId,
      after: input.toDate,
      reason: planEnded(input.toDate, input.reason),
    });
    await this.audit.record({
      entity: 'meal_plan_member',
      entityId: id,
      action: 'UPDATE',
      oldValues: { toDate: before.toDate ? dateFromDb(before.toDate) : null },
      newValues: {
        toDate: input.toDate,
        reason: input.reason,
        cancelledDues: cancelledDues.map((d) => d.id),
      },
    });
    return { item: memberView(row), cancelledDues, unchargedDues: [] };
  }

  // ─────────────────────────── Absences and the kitchen ───────────────────────────

  /** Memberships held on a day, with their plan's meals. */
  private async membersOn(date: IsoDate) {
    const day = dateToDb(date);
    return this.db.tx.mealPlanMember.findMany({
      where: { fromDate: { lte: day }, OR: [{ toDate: null }, { toDate: { gte: day } }] },
      include: {
        student: { select: studentSelect },
        mealPlan: { select: { id: true, nameBn: true, nameEn: true, meals: true } },
      },
      orderBy: { student: { studentCode: 'asc' } },
    });
  }

  async absenceSheet(date?: IsoDate): Promise<MealAbsenceSheet> {
    const day = date ?? (await this.today());
    const [members, absences] = await Promise.all([
      this.membersOn(day),
      this.db.tx.mealAbsence.findMany({
        where: { onDate: dateToDb(day) },
        include: { student: { select: studentSelect } },
        orderBy: [{ meal: 'asc' }, { createdAt: 'asc' }],
      }),
    ]);
    return {
      date: day,
      members: members
        .filter((m) => heldToday(range(m), day))
        .map((m) => ({
          student: m.student,
          plan: { id: m.mealPlan.id, nameBn: m.mealPlan.nameBn },
          meals: m.mealPlan.meals,
        })),
      absences: absences.map(absenceView),
    };
  }

  /** A member misses a meal of their plan (counts only, MB-10). */
  async addAbsence(input: AbsenceCreate): Promise<MealAbsenceView> {
    const member = (await this.membersOn(input.date)).find(
      (m) => m.studentId === input.studentId && heldToday(range(m), input.date),
    );
    if (!member || !member.mealPlan.meals.includes(input.meal)) {
      throw apiError(422, 'NOT_A_MEMBER', 'The student does not have this meal on that day');
    }
    const row = await this.db.tx.mealAbsence.create({
      data: {
        tenantId: this.tenantId,
        studentId: input.studentId,
        onDate: dateToDb(input.date),
        meal: input.meal,
        reason: input.reason ?? null,
        createdById: this.actor,
      },
      include: { student: { select: studentSelect } },
    });
    await this.audit.record({
      entity: 'meal_absence',
      entityId: row.id,
      action: 'CREATE',
      newValues: { studentId: row.studentId, date: input.date, meal: input.meal },
    });
    return absenceView(row);
  }

  async removeAbsence(id: string): Promise<void> {
    const row = await this.db.tx.mealAbsence.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Absence not found');
    await this.db.tx.mealAbsence.delete({ where: { id } });
    await this.audit.record({
      entity: 'meal_absence',
      entityId: id,
      action: 'DELETE',
      oldValues: { studentId: row.studentId, date: dateFromDb(row.onDate), meal: row.meal },
    });
  }

  /** How many eat each meal on a day (MB-16, MB-19). */
  async kitchen(date?: IsoDate): Promise<KitchenCountView> {
    const day = date ?? (await this.today());
    const [members, absences] = await Promise.all([
      this.membersOn(day),
      this.db.tx.mealAbsence.findMany({ where: { onDate: dateToDb(day) } }),
    ]);
    const plans = new Map<string, { id: string; meals: MealKind[] }>();
    for (const m of members)
      plans.set(m.mealPlan.id, { id: m.mealPlan.id, meals: m.mealPlan.meals });
    return {
      date: day,
      meals: kitchenCount({
        date: day,
        plans: [...plans.values()],
        members: members.map((m) => ({
          studentId: m.studentId,
          planId: m.mealPlanId,
          ...range(m),
        })),
        absences: absences.map((a) => ({ studentId: a.studentId, meal: a.meal })),
      }),
    };
  }

  // ─────────────────────────── One boarder ───────────────────────────

  async boarder(studentId: string): Promise<BoarderView> {
    const student = await this.db.tx.student.findFirst({
      where: { id: studentId, deletedAt: null },
      select: studentSelect,
    });
    if (!student) throw new NotFoundException('Student not found');
    const [allotments, memberships] = await Promise.all([
      this.db.tx.boardingAllotment.findMany({
        where: { studentId },
        include: allotmentInclude,
        orderBy: [{ fromDate: 'desc' }, { createdAt: 'desc' }],
      }),
      this.db.tx.mealPlanMember.findMany({
        where: { studentId },
        include: memberInclude,
        orderBy: [{ fromDate: 'desc' }, { createdAt: 'desc' }],
      }),
    ]);
    return {
      today: await this.today(),
      student,
      allotments: allotments.map(allotmentView),
      memberships: memberships.map(memberView),
    };
  }
}

function absenceView(
  a: Prisma.MealAbsenceGetPayload<{ include: { student: { select: typeof studentSelect } } }>,
): MealAbsenceView {
  return {
    id: a.id,
    student: a.student,
    date: dateFromDb(a.onDate),
    meal: a.meal,
    reason: a.reason,
  };
}
