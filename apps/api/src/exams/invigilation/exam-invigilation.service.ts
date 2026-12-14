import { Injectable, NotFoundException } from '@nestjs/common';
import {
  addDays,
  dateFromDb,
  dateToDb,
  defaultInvigilators,
  MAX_INVIGILATORS_PER_ROOM,
  todayAt,
  type AddInvigilationInput,
  type CodedRef,
  type GenerateInvigilationInput,
  type InvigilationDutyView,
  type InvigilationRole,
  type InvigilationRoster,
  type InvigilationSittingView,
  type InvigilationTeacher,
  type IsoDate,
  type MyInvigilationDuty,
  type PersonRef,
  type SwapInvigilationInput,
  type UpdateInvigilationInput,
} from '@jantrik/shared';
import { AuditService } from '../../audit/audit.module.js';
import { apiError } from '../../common/api-error.js';
import { Clock } from '../../common/clock.js';
import { RequestContext } from '../../common/request-context.js';
import { staffNames, staffRef } from '../../staff/staff.module.js';
import { StaffLeaveCalendar, type ApprovedLeave } from '../../staff-leave/staff-leave-calendar.js';
import { Db } from '../../tenancy/db.service.js';
import { MARKS_ROLES } from '../setup/exam-staff.service.js';
import { ExamService } from '../structure/exam.service.js';

/** A teacher's duties shown ahead on their dashboard, today included. */
const MY_DAYS = 14;

const ROLE_RANK = { OWNER: 0, ADMIN: 1, TEACHER: 2 } as const;

interface PlanRoom {
  id: string;
  name: string;
  capacity: number;
  candidates: number;
  /** "classLevelId|subjectId" of the papers sat in this room now (IV-2). */
  papers: Set<string>;
}

interface PlanSitting {
  date: IsoDate;
  startTime: string;
  papers: { classLevel: CodedRef; subject: CodedRef }[];
  rooms: PlanRoom[];
}

interface Plan {
  sittings: PlanSitting[];
  unscheduledPapers: number;
  unseated: number;
}

interface Staff {
  /** Everyone who can be given a duty by hand, by role then name. */
  list: (PersonRef & { role: InvigilationTeacher['role'] })[];
  /** Who generation draws from: those with a TEACHER membership. */
  pool: Set<string>;
}

type DutyRow = {
  id: string;
  date: Date;
  startTime: string;
  roomId: string;
  teacherId: string;
  role: InvigilationRole;
  byHand: boolean;
};

const sittingKey = (date: IsoDate, startTime: string) => `${date}|${startTime}`;

/**
 * The exam invigilation roster (workload item 9, docs/exams.md → Invigilation). A sitting is a
 * date and start time of the exam's papers; its rooms are those where candidates of the classes
 * sitting a paper then are seated. Generation (IV-1 to IV-3) leaves out teachers on approved leave
 * that day and anyone already on duty at that sitting (in any exam), avoids a teacher's own
 * subject when someone else is free, and evens the duties out; it replaces only the duties not set
 * by hand. Every write takes the institute's roster lock and then the exam's row, so two writes
 * never give one teacher two rooms at once.
 */
@Injectable()
export class ExamInvigilationService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly exams: ExamService,
    private readonly leave: StaffLeaveCalendar,
    private readonly clock: Clock,
    private readonly context: RequestContext,
  ) {}

  // ─────────────────────────── Read ───────────────────────────

  async roster(examId: string): Promise<InvigilationRoster> {
    await this.exams.detail(examId);
    const tx = this.db.tx;
    const exam = await tx.exam.findUniqueOrThrow({
      where: { id: examId },
      select: {
        id: true,
        nameBn: true,
        nameEn: true,
        status: true,
        tenant: { select: { name: true } },
      },
    });
    const plan = await this.plan(examId);
    const rows = await this.duties(examId);
    const staff = await this.staff();
    const flags = await this.flagger(rows.map((r) => dateFromDb(r.date)));
    const byId = new Map(staff.list.map((s) => [s.id, s]));
    const names = await staffNames(
      tx,
      rows.map((r) => r.teacherId).filter((id) => !byId.has(id)),
    );
    const person = (id: string): PersonRef => {
      const s = byId.get(id);
      return s ? { id: s.id, name: s.name, nameBn: s.nameBn } : staffRef(names, id);
    };
    const view = (r: DutyRow, papers: Set<string>): InvigilationDutyView => ({
      id: r.id,
      teacher: person(r.teacherId),
      role: r.role,
      byHand: r.byHand,
      away: flags.away(r.teacherId, dateFromDb(r.date)),
      ownSubject: flags.own(r.teacherId, papers),
    });
    const placed = new Set<string>();
    const sittings: InvigilationSittingView[] = plan.sittings.map((s) => ({
      date: s.date,
      startTime: s.startTime,
      papers: s.papers,
      rooms: s.rooms.map((room) => {
        const here = rows.filter(
          (r) =>
            dateFromDb(r.date) === s.date && r.startTime === s.startTime && r.roomId === room.id,
        );
        for (const r of here) placed.add(r.id);
        return {
          room: { id: room.id, name: room.name, capacity: room.capacity },
          candidates: room.candidates,
          suggested: defaultInvigilators(room.capacity),
          duties: here
            .map((r) => view(r, room.papers))
            .sort(
              (a, b) =>
                (a.role === 'CHIEF' ? 0 : 1) - (b.role === 'CHIEF' ? 0 : 1) ||
                a.teacher.name.localeCompare(b.teacher.name),
            ),
        };
      }),
    }));
    const leftover = rows.filter((r) => !placed.has(r.id));
    const roomNames = new Map(
      (
        await tx.examRoom.findMany({
          where: { id: { in: [...new Set(leftover.map((r) => r.roomId))] } },
          select: { id: true, name: true },
        })
      ).map((r) => [r.id, r.name]),
    );
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(r.teacherId, (counts.get(r.teacherId) ?? 0) + 1);
    return {
      exam: { id: exam.id, nameBn: exam.nameBn, nameEn: exam.nameEn, status: exam.status },
      institute: { name: exam.tenant.name },
      sittings,
      stale: leftover.map((r) => ({
        ...view(r, new Set()),
        date: dateFromDb(r.date),
        startTime: r.startTime,
        room: { id: r.roomId, name: roomNames.get(r.roomId) ?? '' },
      })),
      teachers: staff.list.map((s) => ({ ...s, duties: counts.get(s.id) ?? 0 })),
      unscheduledPapers: plan.unscheduledPapers,
      unseated: plan.unseated,
    };
  }

  /**
   * The caller's own duties from today for MY_DAYS days, in exams that are open: only those still
   * in a sitting and room of the exam's plan (a duty left behind by a moved paper or redone seats
   * shows on the roster's stale list, not here).
   */
  async mine(): Promise<MyInvigilationDuty[]> {
    const tx = this.db.tx;
    const userId = this.context.requirePrincipal().userId;
    const t = await tx.tenant.findFirstOrThrow({ select: { timezone: true } });
    const today = todayAt(t.timezone, this.clock.now());
    const span = { gte: dateToDb(today), lte: dateToDb(addDays(today, MY_DAYS - 1)) };
    const own = await tx.examInvigilation.findMany({
      where: { teacherId: userId, date: span, exam: { status: 'OPEN' } },
      orderBy: [{ date: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        examId: true,
        date: true,
        startTime: true,
        roomId: true,
        role: true,
        exam: { select: { id: true, nameBn: true, nameEn: true } },
        room: { select: { id: true, name: true } },
      },
    });
    const standing = new Set<string>();
    for (const examId of new Set(own.map((o) => o.examId))) {
      for (const s of (await this.plan(examId)).sittings) {
        for (const r of s.rooms)
          standing.add(`${examId}|${sittingKey(s.date, s.startTime)}|${r.id}`);
      }
    }
    const current = own.filter((o) =>
      standing.has(`${o.examId}|${sittingKey(dateFromDb(o.date), o.startTime)}|${o.roomId}`),
    );
    if (current.length === 0) return [];
    const others = await tx.examInvigilation.findMany({
      where: {
        examId: { in: [...new Set(current.map((o) => o.examId))] },
        roomId: { in: [...new Set(current.map((o) => o.roomId))] },
        date: span,
        teacherId: { not: userId },
      },
      select: {
        examId: true,
        date: true,
        startTime: true,
        roomId: true,
        teacherId: true,
        role: true,
      },
    });
    const names = await staffNames(tx, [...new Set(others.map((o) => o.teacherId))]);
    return current.map((o) => ({
      id: o.id,
      exam: o.exam,
      date: dateFromDb(o.date),
      startTime: o.startTime,
      room: o.room,
      role: o.role,
      colleagues: others
        .filter(
          (x) =>
            x.examId === o.examId &&
            x.roomId === o.roomId &&
            x.startTime === o.startTime &&
            x.date.getTime() === o.date.getTime(),
        )
        .sort((a, b) => (a.role === 'CHIEF' ? 0 : 1) - (b.role === 'CHIEF' ? 0 : 1))
        .map((x) => ({ ...staffRef(names, x.teacherId), role: x.role })),
    }));
  }

  // ─────────────────────────── Write (OWNER/ADMIN) ───────────────────────────

  /**
   * Generate the roster (IV-1 to IV-3): the duties not set by hand are replaced; the hand-set ones
   * stay and count towards their room. Rooms take IV-1's default unless `perRoom` says otherwise.
   * A room is left short when nobody is free.
   */
  async generate(examId: string, input: GenerateInvigilationInput): Promise<InvigilationRoster> {
    await this.lockForWrite(examId);
    const tx = this.db.tx;
    const plan = await this.plan(examId);
    if (plan.sittings.length === 0) {
      throw apiError(
        409,
        'NO_SITTINGS',
        'No paper has a date and time with seated candidates: set the routine and the seats first',
      );
    }
    const removed = await tx.examInvigilation.deleteMany({ where: { examId, byHand: false } });
    const kept = await this.duties(examId);
    const staff = await this.staff();
    const dates = plan.sittings.map((s) => s.date);
    const flags = await this.flagger(dates);
    const elsewhere = await this.elsewhere(examId, dates);
    const pool = staff.list.filter((s) => staff.pool.has(s.id)).map((s) => s.id);
    const want = new Map(input.perRoom.map((r) => [r.roomId, r.count]));
    const count = new Map<string, number>();
    for (const r of kept) count.set(r.teacherId, (count.get(r.teacherId) ?? 0) + 1);
    const lastUsed = new Map<string, number>();
    let turn = 0;
    const userId = this.context.requirePrincipal().userId;
    const made: {
      date: Date;
      startTime: string;
      roomId: string;
      teacherId: string;
      role: InvigilationRole;
    }[] = [];
    let short = 0;
    for (const s of plan.sittings) {
      const here = kept.filter((r) => dateFromDb(r.date) === s.date && r.startTime === s.startTime);
      const taken = new Set([
        ...here.map((r) => r.teacherId),
        ...(elsewhere.get(sittingKey(s.date, s.startTime)) ?? []),
      ]);
      for (const room of s.rooms) {
        const inRoom = here.filter((r) => r.roomId === room.id);
        let hasChief = inRoom.some((r) => r.role === 'CHIEF');
        const needed = want.get(room.id) ?? defaultInvigilators(room.capacity);
        for (let k = inRoom.length; k < needed; k++) {
          const free = pool.filter((id) => !taken.has(id) && !flags.away(id, s.date));
          if (free.length === 0) {
            short += needed - k;
            break;
          }
          const order = new Map(pool.map((id, i) => [id, i]));
          // IV-2 (soft), then the fewest duties, then the longest since the last one: a round robin.
          const pick = free.sort(
            (a, b) =>
              Number(flags.own(a, room.papers)) - Number(flags.own(b, room.papers)) ||
              (count.get(a) ?? 0) - (count.get(b) ?? 0) ||
              (lastUsed.get(a) ?? -1) - (lastUsed.get(b) ?? -1) ||
              order.get(a)! - order.get(b)!,
          )[0]!;
          made.push({
            date: dateToDb(s.date),
            startTime: s.startTime,
            roomId: room.id,
            teacherId: pick,
            role: hasChief ? 'ASSISTANT' : 'CHIEF',
          });
          hasChief = true;
          taken.add(pick);
          count.set(pick, (count.get(pick) ?? 0) + 1);
          lastUsed.set(pick, turn++);
        }
      }
    }
    await tx.examInvigilation.createMany({
      data: made.map((m) => ({
        ...m,
        tenantId: this.context.requireTenantId(),
        examId,
        byHand: false,
        assignedById: userId,
      })),
    });
    await this.audit.record({
      entity: 'exam_invigilation',
      entityId: examId,
      action: 'UPDATE',
      newValues: {
        generated: made.length,
        kept: kept.length,
        replaced: removed.count,
        short,
        perRoom: input.perRoom,
      },
    });
    return this.roster(examId);
  }

  /** Add a duty by hand. */
  async add(examId: string, input: AddInvigilationInput): Promise<InvigilationRoster> {
    await this.lockForWrite(examId);
    const tx = this.db.tx;
    const plan = await this.plan(examId);
    const sitting = plan.sittings.find(
      (s) => s.date === input.date && s.startTime === input.startTime,
    );
    if (!sitting) {
      throw apiError(422, 'NOT_A_SITTING', 'No paper of this exam starts at this date and time');
    }
    if (!sitting.rooms.some((r) => r.id === input.roomId)) {
      throw apiError(422, 'ROOM_NOT_IN_SITTING', 'Nobody sits a paper in this room at this time');
    }
    const rows = await this.duties(examId);
    const inRoom = rows.filter(
      (r) =>
        dateFromDb(r.date) === input.date &&
        r.startTime === input.startTime &&
        r.roomId === input.roomId,
    );
    if (inRoom.length >= MAX_INVIGILATORS_PER_ROOM) {
      throw apiError(409, 'ROOM_FULL', 'The room has the most invigilators it can have', {
        max: MAX_INVIGILATORS_PER_ROOM,
      });
    }
    if (input.role === 'CHIEF' && inRoom.some((r) => r.role === 'CHIEF')) {
      throw apiError(409, 'CHIEF_TAKEN', 'The room already has a chief invigilator');
    }
    await this.assertFree(examId, input.teacherId, input.date, input.startTime, []);
    const row = await tx.examInvigilation.create({
      data: {
        tenantId: this.context.requireTenantId(),
        examId,
        date: dateToDb(input.date),
        startTime: input.startTime,
        roomId: input.roomId,
        teacherId: input.teacherId,
        role: input.role,
        byHand: true,
        assignedById: this.context.requirePrincipal().userId,
      },
    });
    await this.audit.record({
      entity: 'exam_invigilation',
      entityId: row.id,
      action: 'CREATE',
      newValues: { ...input, examId },
    });
    return this.roster(examId);
  }

  /** Give a duty to another teacher, or change its role; it becomes a hand-set duty. */
  async update(
    examId: string,
    dutyId: string,
    input: UpdateInvigilationInput,
  ): Promise<InvigilationRoster> {
    await this.lockForWrite(examId);
    const tx = this.db.tx;
    const row = await this.duty(examId, dutyId);
    const date = dateFromDb(row.date);
    const teacherId = input.teacherId ?? row.teacherId;
    const role = input.role ?? row.role;
    if (teacherId !== row.teacherId) {
      await this.assertFree(examId, teacherId, date, row.startTime, [row.id]);
    }
    if (role === 'CHIEF' && row.role !== 'CHIEF') {
      const chief = await tx.examInvigilation.findFirst({
        where: {
          examId,
          date: row.date,
          startTime: row.startTime,
          roomId: row.roomId,
          role: 'CHIEF',
        },
        select: { id: true },
      });
      if (chief) throw apiError(409, 'CHIEF_TAKEN', 'The room already has a chief invigilator');
    }
    await tx.examInvigilation.update({
      where: { id: row.id },
      data: {
        teacherId,
        role,
        byHand: true,
        assignedById: this.context.requirePrincipal().userId,
      },
    });
    await this.audit.record({
      entity: 'exam_invigilation',
      entityId: row.id,
      action: 'UPDATE',
      oldValues: { teacherId: row.teacherId, role: row.role, byHand: row.byHand },
      newValues: { teacherId, role, byHand: true },
    });
    return this.roster(examId);
  }

  /** Swap the teachers of two duties; both become hand-set. */
  async swap(examId: string, input: SwapInvigilationInput): Promise<InvigilationRoster> {
    await this.lockForWrite(examId);
    const tx = this.db.tx;
    const a = await this.duty(examId, input.a);
    const b = await this.duty(examId, input.b);
    if (a.teacherId === b.teacherId) {
      throw apiError(422, 'SAME_TEACHER', 'Both duties are the same teacher’s');
    }
    const ids = [a.id, b.id];
    await this.assertFree(examId, a.teacherId, dateFromDb(b.date), b.startTime, ids);
    await this.assertFree(examId, b.teacherId, dateFromDb(a.date), a.startTime, ids);
    const userId = this.context.requirePrincipal().userId;
    // One teacher per sitting is unique and checked row by row, so b goes and comes back with
    // the same id rather than two updates passing through a duplicate.
    await tx.examInvigilation.delete({ where: { id: b.id } });
    await tx.examInvigilation.update({
      where: { id: a.id },
      data: { teacherId: b.teacherId, byHand: true, assignedById: userId },
    });
    await tx.examInvigilation.create({
      data: {
        id: b.id,
        tenantId: this.context.requireTenantId(),
        examId,
        date: b.date,
        startTime: b.startTime,
        roomId: b.roomId,
        teacherId: a.teacherId,
        role: b.role,
        byHand: true,
        assignedById: userId,
      },
    });
    for (const [row, teacherId] of [
      [a, b.teacherId],
      [b, a.teacherId],
    ] as const) {
      await this.audit.record({
        entity: 'exam_invigilation',
        entityId: row.id,
        action: 'UPDATE',
        oldValues: { teacherId: row.teacherId, byHand: row.byHand },
        newValues: { teacherId, byHand: true, swappedWith: row === a ? b.id : a.id },
      });
    }
    return this.roster(examId);
  }

  async remove(examId: string, dutyId: string): Promise<void> {
    await this.lockForWrite(examId);
    const row = await this.duty(examId, dutyId);
    await this.db.tx.examInvigilation.delete({ where: { id: row.id } });
    await this.audit.record({
      entity: 'exam_invigilation',
      entityId: row.id,
      action: 'DELETE',
      oldValues: {
        date: dateFromDb(row.date),
        startTime: row.startTime,
        roomId: row.roomId,
        teacherId: row.teacherId,
        role: row.role,
        byHand: row.byHand,
      },
    });
  }

  // ─────────────────────────── Helpers ───────────────────────────

  /**
   * The institute's roster lock (a teacher is checked against every exam's duties; roster writes
   * take turns on it), then the exam's row FOR SHARE: the seat plan, the papers' times and the
   * status hold still (their writes lock the row FOR UPDATE) while marks entry, which shares it,
   * goes on. Only an open exam's roster changes.
   */
  private async lockForWrite(examId: string): Promise<void> {
    const tx = this.db.tx;
    const tenantId = this.context.requireTenantId();
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`exam-invigilation:${tenantId}`}, 0))`;
    await tx.$queryRaw`SELECT id FROM exams WHERE id = ${examId}::uuid FOR SHARE`;
    const exam = await tx.exam.findUnique({ where: { id: examId }, select: { status: true } });
    if (!exam) throw new NotFoundException('Exam not found');
    if (exam.status !== 'OPEN') {
      throw apiError(409, 'NOT_OPEN', 'The roster is made while the exam is open');
    }
  }

  private async duty(examId: string, dutyId: string): Promise<DutyRow> {
    const row = await this.db.tx.examInvigilation.findFirst({
      where: { id: dutyId, examId },
      select: dutySelect,
    });
    if (!row) throw new NotFoundException('Duty not found');
    return row;
  }

  private duties(examId: string): Promise<DutyRow[]> {
    return this.db.tx.examInvigilation.findMany({
      where: { examId },
      orderBy: [{ date: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
      select: dutySelect,
    });
  }

  /**
   * A teacher can take a duty at a sitting: active staff, not on approved leave that day, and on
   * no other duty then (in this exam or another), leaving out the rows in `ignore`.
   */
  private async assertFree(
    examId: string,
    teacherId: string,
    date: IsoDate,
    startTime: string,
    ignore: string[],
  ): Promise<void> {
    const tx = this.db.tx;
    const member = await tx.membership.findFirst({
      where: { userId: teacherId, status: 'ACTIVE', role: { in: [...MARKS_ROLES] } },
      select: { userId: true },
    });
    if (!member) throw apiError(422, 'NOT_STAFF', 'Only active teachers or admins invigilate');
    const flags = await this.flagger([date]);
    if (flags.away(teacherId, date)) {
      throw apiError(409, 'TEACHER_AWAY', 'The teacher is on approved leave that day');
    }
    const busy = await tx.examInvigilation.findFirst({
      where: { teacherId, date: dateToDb(date), startTime, id: { notIn: ignore } },
      select: { examId: true },
    });
    if (busy) {
      throw apiError(409, 'TEACHER_BUSY', 'The teacher is on another duty at this time', {
        otherExam: busy.examId !== examId,
      });
    }
  }

  /** Teachers on duty at each sitting in other exams on these dates. */
  private async elsewhere(examId: string, dates: IsoDate[]): Promise<Map<string, string[]>> {
    const rows = await this.db.tx.examInvigilation.findMany({
      where: { examId: { not: examId }, date: { in: [...new Set(dates)].map(dateToDb) } },
      select: { date: true, startTime: true, teacherId: true },
    });
    const out = new Map<string, string[]>();
    for (const r of rows) {
      const key = sittingKey(dateFromDb(r.date), r.startTime);
      out.set(key, [...(out.get(key) ?? []), r.teacherId]);
    }
    return out;
  }

  /** Approved leave on the dates given, and what each teacher teaches (IV-2). */
  private async flagger(dates: IsoDate[]) {
    const sorted = [...new Set(dates)].sort();
    const leaves: ApprovedLeave[] =
      sorted.length === 0 ? [] : await this.leave.approved(sorted[0]!, sorted.at(-1)!);
    const teaches = new Map<string, Set<string>>();
    for (const t of await this.db.tx.sectionSubjectTeacher.findMany({
      select: { userId: true, classLevelId: true, subjectId: true },
    })) {
      const set = teaches.get(t.userId) ?? new Set<string>();
      set.add(`${t.classLevelId}|${t.subjectId}`);
      teaches.set(t.userId, set);
    }
    return {
      away: (userId: string, date: IsoDate) =>
        leaves.some((l) => l.userId === userId && l.from <= date && date <= l.to),
      own: (userId: string, papers: Set<string>) => {
        const mine = teaches.get(userId);
        return !!mine && [...papers].some((p) => mine.has(p));
      },
    };
  }

  /**
   * Who can be given a duty: active OWNER, ADMIN and TEACHER members (by hand), and the pool for
   * generation (those with a TEACHER membership).
   */
  private async staff(): Promise<Staff> {
    const tx = this.db.tx;
    const rows = await tx.membership.findMany({
      where: { status: 'ACTIVE', role: { in: [...MARKS_ROLES] } },
      select: { role: true, userId: true },
    });
    const names = await staffNames(tx, [...new Set(rows.map((r) => r.userId))]);
    const byUser = new Map<string, Staff['list'][number]>();
    const pool = new Set<string>();
    for (const r of rows) {
      const role = r.role as InvigilationTeacher['role'];
      if (role === 'TEACHER') pool.add(r.userId);
      const seen = byUser.get(r.userId);
      if (!seen || ROLE_RANK[role] < ROLE_RANK[seen.role]) {
        byUser.set(r.userId, { ...staffRef(names, r.userId), role });
      }
    }
    return {
      list: [...byUser.values()].sort(
        (a, b) => ROLE_RANK[a.role] - ROLE_RANK[b.role] || a.name.localeCompare(b.name),
      ),
      pool,
    };
  }

  /** The exam's sittings: its papers' dates and times, each with the rooms that sit one then. */
  private async plan(examId: string): Promise<Plan> {
    const tx = this.db.tx;
    const papers = await tx.examSubject.findMany({
      where: { examId },
      orderBy: { sortOrder: 'asc' },
      select: {
        examDate: true,
        startTime: true,
        classLevelId: true,
        subjectId: true,
        subject: { select: { id: true, code: true, nameBn: true, nameEn: true } },
        examClass: {
          select: {
            classLevel: {
              select: { id: true, code: true, nameBn: true, nameEn: true, sortOrder: true },
            },
          },
        },
      },
    });
    const seated = await tx.examCandidate.groupBy({
      by: ['roomId', 'classLevelId'],
      where: { examId, status: 'ENROLLED', roomId: { not: null } },
      _count: { _all: true },
    });
    const unseated = await tx.examCandidate.count({
      where: { examId, status: 'ENROLLED', roomId: null },
    });
    const rooms = await tx.examRoom.findMany({
      where: { id: { in: [...new Set(seated.map((s) => s.roomId!))] } },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, rows: true, cols: true },
    });
    const sittings = new Map<string, PlanSitting & { classes: Map<string, Set<string>> }>();
    let unscheduledPapers = 0;
    for (const p of papers) {
      if (!p.examDate || !p.startTime) {
        unscheduledPapers++;
        continue;
      }
      const date = dateFromDb(p.examDate);
      const key = sittingKey(date, p.startTime);
      const s = sittings.get(key) ?? {
        date,
        startTime: p.startTime,
        papers: [],
        rooms: [],
        classes: new Map<string, Set<string>>(),
      };
      const { sortOrder: _sort, ...classLevel } = p.examClass.classLevel;
      s.papers.push({ classLevel, subject: p.subject });
      const subjects = s.classes.get(p.classLevelId) ?? new Set<string>();
      subjects.add(p.subjectId);
      s.classes.set(p.classLevelId, subjects);
      sittings.set(key, s);
    }
    const classOrder = new Map(
      papers.map((p) => [p.classLevelId, p.examClass.classLevel.sortOrder]),
    );
    const out: PlanSitting[] = [];
    for (const s of [...sittings.values()].sort(
      (a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime),
    )) {
      s.papers.sort(
        (a, b) => (classOrder.get(a.classLevel.id) ?? 0) - (classOrder.get(b.classLevel.id) ?? 0),
      );
      const sittingRooms: PlanRoom[] = [];
      for (const room of rooms) {
        const here = seated.filter((x) => x.roomId === room.id && s.classes.has(x.classLevelId));
        if (here.length === 0) continue;
        const roomPapers = new Set<string>();
        for (const x of here) {
          for (const subjectId of s.classes.get(x.classLevelId)!) {
            roomPapers.add(`${x.classLevelId}|${subjectId}`);
          }
        }
        sittingRooms.push({
          id: room.id,
          name: room.name,
          capacity: room.rows * room.cols,
          candidates: here.reduce((n, x) => n + x._count._all, 0),
          papers: roomPapers,
        });
      }
      if (sittingRooms.length === 0) continue;
      out.push({ date: s.date, startTime: s.startTime, papers: s.papers, rooms: sittingRooms });
    }
    return { sittings: out, unscheduledPapers, unseated };
  }
}

const dutySelect = {
  id: true,
  date: true,
  startTime: true,
  roomId: true,
  teacherId: true,
  role: true,
  byHand: true,
} as const;
