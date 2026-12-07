import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type Role, type StaffLeaveType } from '@jantrik/db';
import {
  DEFAULT_STAFF_LEAVE_TYPES,
  STAFF_ROLE_VALUES,
  cancelRequestOpen,
  dateFromDb,
  dateToDb,
  leaveBalances,
  leaveLastDecisionAt,
  leaveYearBounds,
  leaveYearOf,
  staffLeaveActions,
  staffLeaveDateProblem,
  staffLeaveEligible,
  type CreateStaffLeave,
  type IsoDate,
  type StaffLeaveApplicationView,
  type StaffLeaveBalanceView,
  type StaffLeaveDateProblem,
  type StaffLeaveListQuery,
  type StaffLeaveMine,
  type StaffLeavePerson,
  type StaffLeavePreview,
  type StaffLeavePreviewQuery,
  type StaffLeaveStatus,
  type StaffLeaveSummary,
  type StaffLeaveTypeCreate,
  type StaffLeaveTypeUpdate,
  type StaffLeaveTypeView,
  type StaffOnLeave,
  type StaffRole,
} from '@jantrik/shared';
import { AttendanceSettingsService } from '../attendance/attendance-settings.service.js';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';
import { StaffLeaveCalendar, workingDatesOn, type LeaveCalendar } from './staff-leave-calendar.js';

const STAFF = [...STAFF_ROLE_VALUES] as Role[];

const select = {
  id: true,
  userId: true,
  fromDate: true,
  toDate: true,
  reason: true,
  status: true,
  appliedById: true,
  clientRequestId: true,
  createdAt: true,
  decidedById: true,
  decidedAt: true,
  decisionNote: true,
  cancelRequestedAt: true,
  cancelRequestReason: true,
  cancelDeclinedAt: true,
  cancelDeclinedById: true,
  cancelDeclineNote: true,
  closedById: true,
  closedAt: true,
  closeReason: true,
  decisionSeenAt: true,
  leaveType: { select: { id: true, nameBn: true, nameEn: true } },
} as const satisfies Prisma.StaffLeaveApplicationSelect;
export type LeaveRow = Prisma.StaffLeaveApplicationGetPayload<{ select: typeof select }>;

/** What the views need to know about the caller (once per request). */
export interface LeaveCaller {
  me: string;
  tenantId: string;
  /** OWNER or ADMIN here. */
  isDecider: boolean;
  today: IsoDate;
  /** The attendance calendar's weekly off days now. */
  weeklyOffDays: number[];
}

const iso = (d: Date | null): string | null => d?.toISOString() ?? null;

export const typeView = (t: StaffLeaveType): StaffLeaveTypeView => ({
  id: t.id,
  nameBn: t.nameBn,
  nameEn: t.nameEn,
  yearlyDays: t.yearlyDays,
  paid: t.paid,
  sortOrder: t.sortOrder,
  isActive: t.isActive,
});
const typeValues = (t: StaffLeaveType) => {
  const { id: _id, ...values } = typeView(t);
  return values;
};

/** An application as the audit log keeps it (the reason's text too: it is the application). */
const auditValues = (r: LeaveRow) => ({
  userId: r.userId,
  typeId: r.leaveType.id,
  from: dateFromDb(r.fromDate),
  to: dateFromDb(r.toDate),
  reason: r.reason,
  status: r.status,
  appliedById: r.appliedById,
  decidedById: r.decidedById,
  decisionNote: r.decisionNote,
  cancelRequestedAt: iso(r.cancelRequestedAt),
  cancelRequestReason: r.cancelRequestReason,
  cancelDeclinedById: r.cancelDeclinedById,
  cancelDeclineNote: r.cancelDeclineNote,
  closedById: r.closedById,
  closeReason: r.closeReason,
});

const TYPE_ORDER = [
  { sortOrder: 'asc' },
  { nameBn: 'asc' },
  { id: 'asc' },
] as const satisfies Prisma.StaffLeaveTypeOrderByWithRelationInput[];

const DATE_MESSAGES: Record<StaffLeaveDateProblem, string> = {
  DATE_ORDER: 'The leave ends before it starts',
  TOO_LONG: 'One application covers at most 366 days',
  TOO_OLD: 'A leave starts at most 90 days before today',
  TOO_FAR: 'A leave ends at most 365 days after today',
};

const notFound = () => new NotFoundException('Application not found');
const notPending = () => apiError(409, 'NOT_PENDING', 'This application is no longer pending');
const notAllowed = (message: string) => apiError(403, 'NOT_ALLOWED', message);

/**
 * Staff leave (build program item 10a, docs/staff-leave.md; decisions SL-1 to SL-21), module
 * CORE: types with a yearly allowance, applications, decisions, cancelling, and what each person
 * sees. Days are working days on the attendance calendar as it is now (SL-6). Nobody decides
 * their own (SL-9; the database refuses it too). Every write is audited.
 */
@Injectable()
export class StaffLeaveService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly access: TenantAccessService,
    private readonly settings: AttendanceSettingsService,
    private readonly calendars: StaffLeaveCalendar,
  ) {}

  async caller(): Promise<LeaveCaller> {
    const p = this.context.requirePrincipal();
    const t = await this.settings.load();
    const roles = await this.access.getRoles(t.id, p.userId);
    return {
      me: p.userId,
      tenantId: t.id,
      isDecider: roles.includes('OWNER') || roles.includes('ADMIN'),
      today: t.today,
      weeklyOffDays: t.settings.weeklyOffDays,
    };
  }

  /** The calendar over every range given (one holidays query). */
  async calendar(c: LeaveCaller, ranges: { from: IsoDate; to: IsoDate }[]): Promise<LeaveCalendar> {
    if (ranges.length === 0) return { weeklyOffDays: c.weeklyOffDays, holidays: [] };
    const from = ranges.reduce((m, r) => (r.from < m ? r.from : m), ranges[0]!.from);
    const to = ranges.reduce((m, r) => (r.to > m ? r.to : m), ranges[0]!.to);
    return this.calendars.calendar(from, to, c.weeklyOffDays);
  }

  // ─────────────────────────── Types ───────────────────────────

  /** Deciders see every type; others the active ones. */
  async types(): Promise<StaffLeaveTypeView[]> {
    const c = await this.caller();
    const rows = await this.db.tx.staffLeaveType.findMany({
      where: c.isDecider ? {} : { isActive: true },
      orderBy: [...TYPE_ORDER],
    });
    return rows.map(typeView);
  }

  async createType(input: StaffLeaveTypeCreate): Promise<StaffLeaveTypeView> {
    await this.lockTypes();
    await this.assertNameFree(input.nameBn);
    const row = await this.db.tx.staffLeaveType.create({
      data: { tenantId: this.context.requireTenantId(), ...input },
    });
    await this.audit.record({
      entity: 'staff_leave_type',
      entityId: row.id,
      action: 'CREATE',
      newValues: typeValues(row),
    });
    return typeView(row);
  }

  /** Only what is sent changes; `isActive` false retires the type, true brings it back (SL-4). */
  async updateType(id: string, input: StaffLeaveTypeUpdate): Promise<StaffLeaveTypeView> {
    const tx = this.db.tx;
    await this.lockTypes();
    const current = await tx.staffLeaveType.findFirst({ where: { id } });
    if (!current) throw new NotFoundException('Leave type not found');
    const data = Object.fromEntries(
      Object.entries(input).filter(
        ([k, v]) => v !== undefined && v !== current[k as keyof StaffLeaveType],
      ),
    ) as StaffLeaveTypeUpdate;
    if (Object.keys(data).length === 0) return typeView(current);
    if (data.nameBn !== undefined) await this.assertNameFree(data.nameBn);
    const row = await tx.staffLeaveType.update({ where: { id }, data });
    await this.audit.record({
      entity: 'staff_leave_type',
      entityId: id,
      action: 'UPDATE',
      oldValues: typeValues(current),
      newValues: typeValues(row),
    });
    return typeView(row);
  }

  /** "Add the usual types" (SL-3): only while the institute has none. */
  async addDefaults(): Promise<StaffLeaveTypeView[]> {
    const tx = this.db.tx;
    await this.lockTypes();
    if ((await tx.staffLeaveType.count()) > 0) {
      throw apiError(409, 'TYPES_EXIST', 'This institute already has leave types');
    }
    const tenantId = this.context.requireTenantId();
    for (const t of DEFAULT_STAFF_LEAVE_TYPES) {
      const row = await tx.staffLeaveType.create({ data: { tenantId, ...t } });
      await this.audit.record({
        entity: 'staff_leave_type',
        entityId: row.id,
        action: 'CREATE',
        newValues: { ...typeValues(row), reason: 'usual_types' },
      });
    }
    return (await tx.staffLeaveType.findMany({ orderBy: [...TYPE_ORDER] })).map(typeView);
  }

  /** One type change at a time per institute (the name check and the usual types). */
  private async lockTypes(): Promise<void> {
    await this.db.tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(
        'staff-leave-types:' || (SELECT app_current_tenant_id())::text, 0))`;
  }

  /** A Bangla name is unique in the institute, retired types included (SL-4). */
  private async assertNameFree(nameBn: string): Promise<void> {
    const taken = await this.db.tx.staffLeaveType.findFirst({
      where: { nameBn },
      select: { id: true },
    });
    if (taken) throw apiError(409, 'NAME_TAKEN', 'Another leave type has this name');
  }

  // ─────────────────────────── People ───────────────────────────

  /**
   * People who may have leave here (SL-5): an active staff role and a staff profile; someone whose
   * only staff role is OWNER only when their attendance is kept. By name.
   */
  async eligiblePeople(userIds?: string[]): Promise<StaffLeavePerson[]> {
    const people = await this.peopleOf(userIds, true);
    return people.filter((p) => p.eligible).map(({ eligible: _e, ...p }) => p);
  }

  /** People with a staff profile here (`userIds`, or everyone with an active staff role). */
  async peopleOf(
    userIds: string[] | undefined,
    activeOnly = false,
  ): Promise<(StaffLeavePerson & { eligible: boolean })[]> {
    const tx = this.db.tx;
    const memberships = await tx.membership.findMany({
      where: {
        ...(userIds ? { userId: { in: userIds } } : {}),
        status: 'ACTIVE',
        role: { in: STAFF },
      },
      select: { userId: true, role: true },
    });
    const roles = new Map<string, Set<StaffRole>>();
    for (const m of memberships) {
      const set = roles.get(m.userId) ?? new Set<StaffRole>();
      set.add(m.role as StaffRole);
      roles.set(m.userId, set);
    }
    const ids = activeOnly || !userIds ? [...roles.keys()] : userIds;
    if (ids.length === 0) return [];
    const profiles = await tx.staffProfile.findMany({
      where: { userId: { in: ids } },
      select: { userId: true, name: true, nameBn: true, attendanceTracked: true },
    });
    return profiles
      .map((p) => {
        const mine = STAFF_ROLE_VALUES.filter((r) => roles.get(p.userId)?.has(r));
        return {
          userId: p.userId,
          name: p.name,
          nameBn: p.nameBn,
          roles: mine,
          eligible: staffLeaveEligible({ tracked: p.attendanceTracked, activeStaffRoles: mine }),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
  }

  /** GET /staff-leave/people (OWNER/ADMIN). */
  people(): Promise<StaffLeavePerson[]> {
    return this.eligiblePeople();
  }

  // ─────────────────────────── Views ───────────────────────────

  async views(
    rows: LeaveRow[],
    c: LeaveCaller,
    cal?: LeaveCalendar,
  ): Promise<StaffLeaveApplicationView[]> {
    if (rows.length === 0) return [];
    const calendar = cal ?? (await this.calendar(c, rows.map(rangeOf)));
    const ids = new Set<string>();
    for (const r of rows) {
      for (const id of [
        r.userId,
        r.appliedById,
        r.decidedById,
        r.cancelDeclinedById,
        r.closedById,
      ]) {
        if (id) ids.add(id);
      }
    }
    const names = await staffNames(this.db.tx, [...ids]);
    return rows.map((r): StaffLeaveApplicationView => {
      const { from, to } = rangeOf(r);
      const last = leaveLastDecisionAt({
        userId: r.userId,
        decidedAt: iso(r.decidedAt),
        cancelDeclinedAt: iso(r.cancelDeclinedAt),
        closedAt: iso(r.closedAt),
        closedById: r.closedById,
      });
      return {
        id: r.id,
        person: staffRef(names, r.userId),
        type: r.leaveType,
        from,
        to,
        workingDays: workingDatesOn(calendar, from, to).length,
        reason: r.reason,
        status: r.status,
        appliedBy: staffRef(names, r.appliedById),
        createdAt: r.createdAt.toISOString(),
        decidedBy: r.decidedById ? staffRef(names, r.decidedById) : null,
        decidedAt: iso(r.decidedAt),
        decisionNote: r.decisionNote,
        cancelRequest: r.cancelRequestedAt
          ? {
              at: r.cancelRequestedAt.toISOString(),
              reason: r.cancelRequestReason,
              declined: r.cancelDeclinedAt
                ? {
                    at: r.cancelDeclinedAt.toISOString(),
                    by: staffRef(names, r.cancelDeclinedById),
                    note: r.cancelDeclineNote ?? '',
                  }
                : null,
            }
          : null,
        closedBy: r.closedById ? staffRef(names, r.closedById) : null,
        closedAt: iso(r.closedAt),
        closeReason: r.closeReason,
        actions: staffLeaveActions({
          application: {
            userId: r.userId,
            appliedById: r.appliedById,
            status: r.status,
            fromDate: from,
            cancelRequestedAt: iso(r.cancelRequestedAt),
            cancelDeclinedAt: iso(r.cancelDeclinedAt),
          },
          me: c.me,
          isDecider: c.isDecider,
          today: c.today,
        }),
        unseen:
          r.userId === c.me &&
          last !== null &&
          (r.decisionSeenAt === null || new Date(last) > r.decisionSeenAt),
      };
    });
  }

  /**
   * Each type's year for one person: the active types, and retired ones with days that year.
   * `rows` are the person's applications that touch the year; `cal` covers them.
   */
  balanceViews(
    year: number,
    types: StaffLeaveType[],
    rows: { leaveTypeId: string; status: StaffLeaveStatus; fromDate: Date; toDate: Date }[],
    cal: LeaveCalendar,
  ): StaffLeaveBalanceView[] {
    const balances = leaveBalances({
      year,
      types,
      applications: rows.map((r) => ({
        typeId: r.leaveTypeId,
        status: r.status,
        workingDates: workingDatesOn(cal, dateFromDb(r.fromDate), dateFromDb(r.toDate)),
      })),
    });
    return types.flatMap((t, i) => {
      const b = balances[i]!;
      if (!t.isActive && b.taken === 0 && b.pending === 0) return [];
      return [{ ...b, type: typeView(t) }];
    });
  }

  /**
   * A person's year: balances and the applications that touch it (newest first). One's own page
   * for this year (`own`) also lists what is still to come next year, and every application
   * with a decision not seen yet, whatever its year or state, so opening it clears the count.
   */
  async personYear(
    userId: string,
    year: number,
    c: LeaveCaller,
    own = false,
  ): Promise<{ balances: StaffLeaveBalanceView[]; applications: StaffLeaveApplicationView[] }> {
    const tx = this.db.tx;
    const { from, to } = leaveYearBounds(year);
    const inYear = { fromDate: { lte: dateToDb(to) }, toDate: { gte: dateToDb(from) } };
    const unseen = own
      ? (
          await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM staff_leave_applications
            WHERE user_id = ${userId}::uuid AND ${unseenSql}`
        ).map((r) => r.id)
      : [];
    const rows = await tx.staffLeaveApplication.findMany({
      where: {
        userId,
        OR: [
          inYear,
          ...(own
            ? [
                {
                  toDate: { gte: dateToDb(c.today) },
                  status: { in: ['PENDING', 'APPROVED'] as StaffLeaveStatus[] },
                },
                ...(unseen.length > 0 ? [{ id: { in: unseen } }] : []),
              ]
            : []),
        ],
      },
      orderBy: [{ fromDate: 'desc' }, { createdAt: 'desc' }],
      select: { ...select, leaveTypeId: true },
    });
    const cal = await this.calendar(c, [{ from, to }, ...rows.map(rangeOf)]);
    const types = await tx.staffLeaveType.findMany({ orderBy: [...TYPE_ORDER] });
    return {
      balances: this.balanceViews(year, types, rows, cal),
      applications: await this.views(rows, c, cal),
    };
  }

  // ─────────────────────────── Reading ───────────────────────────

  /** GET /staff-leave/me: one's own year. */
  async mine(year?: number): Promise<StaffLeaveMine> {
    const c = await this.caller();
    const y = year ?? leaveYearOf(c.today);
    const eligible = (await this.eligiblePeople([c.me])).length > 0;
    const own = await this.personYear(c.me, y, c, y === leaveYearOf(c.today));
    return { today: c.today, year: y, eligible, isDecider: c.isDecider, ...own };
  }

  /** Deciders: everyone's (filtered); anyone else: their own. */
  async list(q: StaffLeaveListQuery): Promise<StaffLeaveApplicationView[]> {
    const c = await this.caller();
    // Each filter holds on its own (what waits leaves one's own out: both userId conditions).
    const where: Prisma.StaffLeaveApplicationWhereInput = c.isDecider
      ? {
          AND: [
            ...(q.userId ? [{ userId: q.userId }] : []),
            ...(q.status ? [{ status: q.status }] : []),
            ...(q.waiting ? [waitingWhere(c.me)] : []),
          ],
        }
      : { userId: c.me, ...(q.status ? { status: q.status } : {}) };
    if (q.year) {
      const { from, to } = leaveYearBounds(q.year);
      where.fromDate = { lte: dateToDb(to) };
      where.toDate = { gte: dateToDb(from) };
    }
    const rows = await this.db.tx.staffLeaveApplication.findMany({
      where,
      orderBy: [{ fromDate: 'desc' }, { createdAt: 'desc' }],
      take: 500,
      select,
    });
    return this.views(rows, c);
  }

  async get(id: string): Promise<StaffLeaveApplicationView> {
    const c = await this.caller();
    return (await this.views([await this.load(id, c)], c))[0]!;
  }

  /** The working days and the allowance before and after an application, written nowhere. */
  async preview(q: StaffLeavePreviewQuery): Promise<StaffLeavePreview> {
    const tx = this.db.tx;
    const c = await this.caller();
    const userId = q.userId ?? c.me;
    if (userId !== c.me && !c.isDecider) throw onBehalfRefused();
    const type = await tx.staffLeaveType.findFirst({ where: { id: q.typeId } });
    if (!type) throw unknownType();
    const problem = staffLeaveDateProblem({ from: q.from, to: q.to, today: c.today });
    if (problem === 'DATE_ORDER' || problem === 'TOO_LONG') {
      return { problem, workingDays: 0, byYear: [], balances: [], overlap: null };
    }
    const first = leaveYearOf(q.from);
    const last = leaveYearOf(q.to);
    const years = first === last ? [first] : [first, last];
    const others = await tx.staffLeaveApplication.findMany({
      where: {
        userId,
        leaveTypeId: type.id,
        status: { in: ['PENDING', 'APPROVED'] },
        fromDate: { lte: dateToDb(leaveYearBounds(last).to) },
        toDate: { gte: dateToDb(leaveYearBounds(first).from) },
      },
      select: { fromDate: true, toDate: true, status: true },
    });
    const cal = await this.calendar(c, [{ from: q.from, to: q.to }, ...others.map(rangeOf)]);
    const dates = workingDatesOn(cal, q.from, q.to);
    const applications = others.map((o) => ({
      typeId: type.id,
      status: o.status,
      workingDates: workingDatesOn(cal, dateFromDb(o.fromDate), dateFromDb(o.toDate)),
    }));
    const overlap = await this.overlapping(userId, q.from, q.to, ['PENDING', 'APPROVED']);
    return {
      problem,
      workingDays: dates.length,
      byYear: years.map((year) => ({
        year,
        days: dates.filter((d) => d.startsWith(`${year}-`)).length,
      })),
      balances: years.map((year) => ({
        year,
        before: leaveBalances({ year, types: [type], applications })[0]!,
        after: leaveBalances({
          year,
          types: [type],
          applications: [
            ...applications,
            { typeId: type.id, status: 'APPROVED', workingDates: dates },
          ],
        })[0]!,
      })),
      overlap,
    };
  }

  /** GET /staff-leave/summary: the menu's count and the dashboard card (SL-13, SL-19). */
  async summary(): Promise<StaffLeaveSummary> {
    const tx = this.db.tx;
    const c = await this.caller();
    const waiting = c.isDecider
      ? await tx.staffLeaveApplication.count({ where: waitingWhere(c.me) })
      : 0;
    const [counted] = await tx.$queryRaw<{ unseen: number }[]>`
      SELECT count(*)::int AS unseen FROM staff_leave_applications
      WHERE user_id = ${c.me}::uuid AND ${unseenSql}`;
    const unseen = counted?.unseen ?? 0;
    const upcoming = await tx.staffLeaveApplication.findMany({
      where: {
        userId: c.me,
        status: { in: ['PENDING', 'APPROVED'] },
        toDate: { gte: dateToDb(c.today) },
      },
      orderBy: [{ fromDate: 'asc' }, { id: 'asc' }],
      take: 3,
      select: {
        id: true,
        fromDate: true,
        toDate: true,
        status: true,
        leaveType: { select: { id: true, nameBn: true, nameEn: true } },
      },
    });
    return {
      today: c.today,
      isDecider: c.isDecider,
      waiting,
      unseen,
      onLeaveToday: c.isDecider ? await this.onLeave(c.today, c.today, c) : [],
      upcoming: upcoming.map((u) => ({
        id: u.id,
        type: u.leaveType,
        from: dateFromDb(u.fromDate),
        to: dateFromDb(u.toDate),
        status: u.status,
      })),
    };
  }

  /** Approved leaves with working days in `from`–`to`, counted inside it; earliest first. */
  async onLeave(from: IsoDate, to: IsoDate, c: LeaveCaller): Promise<StaffOnLeave[]> {
    const leaves = await this.calendars.approved(from, to);
    if (leaves.length === 0) return [];
    const cal = await this.calendar(c, [{ from, to }]);
    const names = await staffNames(this.db.tx, [...new Set(leaves.map((l) => l.userId))]);
    return leaves
      .map((l) => ({
        applicationId: l.applicationId,
        person: staffRef(names, l.userId),
        type: l.type,
        from: l.from,
        to: l.to,
        days: workingDatesOn(cal, l.from > from ? l.from : from, l.to < to ? l.to : to).length,
      }))
      .filter((l) => l.days > 0)
      .sort(
        (a, b) =>
          a.from.localeCompare(b.from) ||
          a.person.name.localeCompare(b.person.name) ||
          a.applicationId.localeCompare(b.applicationId),
      );
  }

  // ─────────────────────────── Writing ───────────────────────────

  /**
   * Apply, for oneself or (OWNER/ADMIN) for someone else. Idempotent per `clientRequestId`
   * (SL-17); never over another pending or approved application of the person (SL-7); the
   * allowance only warns (SL-8).
   */
  async create(input: CreateStaffLeave): Promise<StaffLeaveApplicationView> {
    const tx = this.db.tx;
    const c = await this.caller();
    const userId = input.userId ?? c.me;
    if (userId !== c.me && !c.isDecider) throw onBehalfRefused();
    await this.lockRequest(input.clientRequestId);
    const previous = await tx.staffLeaveApplication.findFirst({
      where: { clientRequestId: input.clientRequestId },
      select,
    });
    if (previous) {
      const same =
        previous.userId === userId &&
        previous.appliedById === c.me &&
        previous.leaveType.id === input.typeId &&
        dateFromDb(previous.fromDate) === input.from &&
        dateFromDb(previous.toDate) === input.to &&
        previous.reason === input.reason;
      if (!same) {
        throw apiError(
          422,
          'IDEMPOTENCY_MISMATCH',
          'This request id was used for another application',
        );
      }
      return { ...(await this.views([previous], c))[0]!, replayed: true };
    }
    if ((await this.eligiblePeople([userId])).length === 0) {
      throw apiError(422, 'NOT_ELIGIBLE', 'This person cannot have leave here');
    }
    const type = await tx.staffLeaveType.findFirst({
      where: { id: input.typeId },
      select: { id: true, isActive: true },
    });
    if (!type) throw unknownType();
    if (!type.isActive) throw apiError(422, 'TYPE_RETIRED', 'This leave type is retired');
    const problem = staffLeaveDateProblem({ from: input.from, to: input.to, today: c.today });
    if (problem) throw apiError(422, problem, DATE_MESSAGES[problem], { today: c.today });
    const cal = await this.calendar(c, [{ from: input.from, to: input.to }]);
    if (workingDatesOn(cal, input.from, input.to).length === 0) {
      throw apiError(422, 'NO_WORKING_DAYS', 'These days are all off days or holidays');
    }
    await this.lockPerson(userId);
    const overlap = await this.overlapping(userId, input.from, input.to, ['PENDING', 'APPROVED']);
    if (overlap) throw overlapError(overlap);
    const row = await tx.staffLeaveApplication.create({
      data: {
        tenantId: c.tenantId,
        userId,
        leaveTypeId: type.id,
        fromDate: dateToDb(input.from),
        toDate: dateToDb(input.to),
        reason: input.reason,
        appliedById: c.me,
        clientRequestId: input.clientRequestId,
      },
      select,
    });
    await this.audit.record({
      entity: 'staff_leave_application',
      entityId: row.id,
      action: 'CREATE',
      newValues: auditValues(row),
    });
    return (await this.views([row], c, cal))[0]!;
  }

  /** Approve a pending application (a decider, not the applicant); never over an approved one. */
  async approve(id: string, note: string | null): Promise<StaffLeaveApplicationView> {
    const c = await this.caller();
    const row = await this.locked(id, c, true);
    assertNotOwn(row, c);
    if (row.status !== 'PENDING') throw notPending();
    const { from, to } = rangeOf(row);
    const overlap = await this.overlapping(row.userId, from, to, ['APPROVED'], row.id);
    if (overlap) throw overlapError(overlap);
    return this.change(row, c, {
      status: 'APPROVED',
      decidedById: c.me,
      decidedAt: this.clock.now(),
      decisionNote: note,
    });
  }

  /** Refuse a pending application with a note (SL-10). */
  async refuse(id: string, note: string): Promise<StaffLeaveApplicationView> {
    const c = await this.caller();
    const row = await this.locked(id, c);
    assertNotOwn(row, c);
    if (row.status !== 'PENDING') throw notPending();
    return this.change(row, c, {
      status: 'REFUSED',
      decidedById: c.me,
      decidedAt: this.clock.now(),
      decisionNote: note,
    });
  }

  /** Withdraw an approved leave with a reason, any time (SL-10). */
  async withdraw(id: string, reason: string): Promise<StaffLeaveApplicationView> {
    const c = await this.caller();
    const row = await this.locked(id, c);
    assertNotOwn(row, c);
    if (row.status !== 'APPROVED') throw notApproved();
    return this.change(row, c, {
      status: 'WITHDRAWN',
      closedById: c.me,
      closedAt: this.clock.now(),
      closeReason: reason,
    });
  }

  /** Cancel a pending application: its applicant, or whoever entered it (SL-11). */
  async cancel(id: string): Promise<StaffLeaveApplicationView> {
    const c = await this.caller();
    const row = await this.locked(id, c);
    if (row.userId !== c.me && row.appliedById !== c.me) {
      throw notAllowed('Only the applicant, or whoever entered it, cancels an application');
    }
    if (row.status !== 'PENDING') throw notPending();
    return this.change(row, c, {
      status: 'CANCELLED',
      closedById: c.me,
      closedAt: this.clock.now(),
    });
  }

  /** The applicant asks to cancel an approved leave before it starts (SL-11). */
  async requestCancel(id: string, reason: string | null): Promise<StaffLeaveApplicationView> {
    const c = await this.caller();
    const row = await this.locked(id, c);
    if (row.userId !== c.me) throw notAllowed('Only the applicant asks to cancel their leave');
    if (row.status !== 'APPROVED') throw notApproved();
    if (c.today >= dateFromDb(row.fromDate)) throw leaveStarted();
    if (cancelRequestOpen(openOf(row))) {
      throw apiError(409, 'CANCEL_REQUEST_OPEN', 'A cancel request already waits for an answer');
    }
    // Asked again after a decline: the decline gives way to the new request.
    return this.change(row, c, {
      cancelRequestedAt: this.clock.now(),
      cancelRequestReason: reason,
      cancelDeclinedAt: null,
      cancelDeclinedById: null,
      cancelDeclineNote: null,
    });
  }

  /** Accept an open cancel request (a decider), only before the leave starts. */
  async acceptCancel(id: string): Promise<StaffLeaveApplicationView> {
    const c = await this.caller();
    const row = await this.locked(id, c);
    assertNotOwn(row, c);
    if (!cancelRequestOpen(openOf(row))) throw noCancelRequest();
    if (c.today >= dateFromDb(row.fromDate)) throw leaveStarted();
    return this.change(row, c, {
      status: 'CANCELLED',
      closedById: c.me,
      closedAt: this.clock.now(),
    });
  }

  /** Decline an open cancel request with a note: the leave stays approved. */
  async declineCancel(id: string, note: string): Promise<StaffLeaveApplicationView> {
    const c = await this.caller();
    const row = await this.locked(id, c);
    assertNotOwn(row, c);
    if (!cancelRequestOpen(openOf(row))) throw noCancelRequest();
    return this.change(row, c, {
      cancelDeclinedAt: this.clock.now(),
      cancelDeclinedById: c.me,
      cancelDeclineNote: note,
    });
  }

  /** The applicant opened their leave: decisions so far are seen (SL-13). */
  async markSeen(): Promise<void> {
    const c = await this.caller();
    await this.db.tx.$executeRaw`
      UPDATE staff_leave_applications SET decision_seen_at = ${this.clock.now()}
      WHERE user_id = ${c.me}::uuid AND ${unseenSql}`;
  }

  // ─────────────────────────── Helpers ───────────────────────────

  /** The application if the caller may see it (deciders: any; others: their own), else 404. */
  private async load(id: string, c: LeaveCaller): Promise<LeaveRow> {
    const row = await this.db.tx.staffLeaveApplication.findFirst({ where: { id }, select });
    if (!row) throw notFound();
    if (!c.isDecider && row.userId !== c.me && row.appliedById !== c.me) throw notFound();
    return row;
  }

  /** The application locked for a change (after the person's lock, for an approval). */
  private async locked(id: string, c: LeaveCaller, personLock = false): Promise<LeaveRow> {
    const seen = await this.load(id, c);
    if (personLock) await this.lockPerson(seen.userId);
    await this.db.tx.$queryRaw`
      SELECT id::text FROM staff_leave_applications WHERE id = ${id}::uuid FOR UPDATE`;
    return this.db.tx.staffLeaveApplication.findUniqueOrThrow({ where: { id }, select });
  }

  private async change(
    row: LeaveRow,
    c: LeaveCaller,
    data: Prisma.StaffLeaveApplicationUncheckedUpdateInput,
  ): Promise<StaffLeaveApplicationView> {
    const saved = await this.db.tx.staffLeaveApplication.update({
      where: { id: row.id },
      data,
      select,
    });
    await this.audit.record({
      entity: 'staff_leave_application',
      entityId: row.id,
      action: 'UPDATE',
      oldValues: auditValues(row),
      newValues: auditValues(saved),
    });
    return (await this.views([saved], c))[0]!;
  }

  /** One writer per request id: a retry in flight waits for the first, then finds its row. */
  private async lockRequest(id: string): Promise<void> {
    await this.db.tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(
        'staff-leave-req:' || (SELECT app_current_tenant_id())::text || ':' || ${id}, 0))`;
  }

  /** The person's leave lock: the same key the approval trigger takes (SL-7). */
  private async lockPerson(userId: string): Promise<void> {
    await this.db.tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(
        'staff-leave:' || (SELECT app_current_tenant_id())::text || ':' || ${userId}, 0))`;
  }

  /** The person's first application with one of `statuses` that overlaps `from`–`to`. */
  private async overlapping(
    userId: string,
    from: IsoDate,
    to: IsoDate,
    statuses: StaffLeaveStatus[],
    exceptId?: string,
  ): Promise<StaffLeavePreview['overlap']> {
    const found = await this.db.tx.staffLeaveApplication.findFirst({
      where: {
        userId,
        status: { in: statuses },
        fromDate: { lte: dateToDb(to) },
        toDate: { gte: dateToDb(from) },
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      orderBy: [{ fromDate: 'asc' }, { id: 'asc' }],
      select: { id: true, fromDate: true, toDate: true, status: true },
    });
    return found
      ? {
          id: found.id,
          from: dateFromDb(found.fromDate),
          to: dateFromDb(found.toDate),
          status: found.status,
        }
      : null;
  }
}

const rangeOf = (r: { fromDate: Date; toDate: Date }) => ({
  from: dateFromDb(r.fromDate),
  to: dateFromDb(r.toDate),
});
const openOf = (r: LeaveRow) => ({
  status: r.status,
  cancelRequestedAt: iso(r.cancelRequestedAt),
  cancelDeclinedAt: iso(r.cancelDeclinedAt),
});

/** What waits for a decider: others' pending applications and open cancel requests. */
const waitingWhere = (me: string): Prisma.StaffLeaveApplicationWhereInput => ({
  userId: { not: me },
  OR: [
    { status: 'PENDING' },
    { status: 'APPROVED', cancelRequestedAt: { not: null }, cancelDeclinedAt: null },
  ],
});

/**
 * Someone other than the applicant acted after the applicant last opened their leave: a decision,
 * a declined cancel request, or an end (a withdrawal, an accepted cancel request).
 */
const unseenSql = Prisma.sql`(
  (decided_at IS NOT NULL AND (decision_seen_at IS NULL OR decided_at > decision_seen_at))
  OR (cancel_declined_at IS NOT NULL
      AND (decision_seen_at IS NULL OR cancel_declined_at > decision_seen_at))
  OR (closed_at IS NOT NULL AND closed_by_id <> user_id
      AND (decision_seen_at IS NULL OR closed_at > decision_seen_at)))`;

function assertNotOwn(row: LeaveRow, c: LeaveCaller): void {
  if (row.userId === c.me) {
    throw apiError(403, 'OWN_APPLICATION', 'Nobody decides their own application');
  }
}
const onBehalfRefused = () =>
  apiError(403, 'ON_BEHALF_NOT_ALLOWED', 'Only an owner or admin applies for someone else');
const unknownType = () => apiError(422, 'UNKNOWN_TYPE', 'No such leave type here');
const notApproved = () => apiError(409, 'NOT_APPROVED', 'This leave is not approved');
const leaveStarted = () => apiError(409, 'LEAVE_STARTED', 'This leave has already started');
const noCancelRequest = () =>
  apiError(409, 'NO_CANCEL_REQUEST', 'No cancel request waits for an answer');
const overlapError = (overlap: NonNullable<StaffLeavePreview['overlap']>) =>
  apiError(409, 'OVERLAP', 'Another application of this person covers some of these days', {
    overlap,
  });
