import { Injectable } from '@nestjs/common';
import {
  dateFromDb,
  dateToDb,
  leaveWorkingDates,
  type IsoDate,
  type StaffLeaveTypeRef,
} from '@jantrik/shared';
import { Db } from '../tenancy/db.service.js';

/** An approved leave, as the staff attendance views read it. */
export interface ApprovedLeave {
  applicationId: string;
  userId: string;
  type: StaffLeaveTypeRef;
  from: IsoDate;
  to: IsoDate;
}

/** The attendance calendar of a span: weekly off days now and the holidays in it (SL-6). */
export interface LeaveCalendar {
  weeklyOffDays: readonly number[];
  holidays: { startDate: IsoDate; endDate: IsoDate }[];
}

/** A range's working dates on a calendar loaded for a span that covers it. */
export const workingDatesOn = (cal: LeaveCalendar, from: IsoDate, to: IsoDate): IsoDate[] =>
  leaveWorkingDates({ from, to, weeklyOffDays: cal.weeklyOffDays, holidays: cal.holidays });

/**
 * Staff leave as other modules read it (decision SL-12): the approved leaves in a span, and the
 * calendar their working days are counted on. Staff attendance reads leave only through this; it
 * never writes a staff day for a leave.
 */
@Injectable()
export class StaffLeaveCalendar {
  constructor(private readonly db: Db) {}

  /** Approved leaves of anyone that overlap `from`–`to`, earliest first. */
  async approved(from: IsoDate, to: IsoDate): Promise<ApprovedLeave[]> {
    const rows = await this.db.tx.staffLeaveApplication.findMany({
      where: {
        status: 'APPROVED',
        fromDate: { lte: dateToDb(to) },
        toDate: { gte: dateToDb(from) },
      },
      orderBy: [{ fromDate: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        userId: true,
        fromDate: true,
        toDate: true,
        leaveType: { select: { id: true, nameBn: true, nameEn: true } },
      },
    });
    return rows.map((r) => ({
      applicationId: r.id,
      userId: r.userId,
      type: r.leaveType,
      from: dateFromDb(r.fromDate),
      to: dateFromDb(r.toDate),
    }));
  }

  /**
   * Who has a leave still waiting for a decision that overlaps `from`–`to` (workload item 8,
   * SB-1: the substitutes page shows such a period as "pending", without suggestions).
   */
  async pendingUserIds(from: IsoDate, to: IsoDate): Promise<Set<string>> {
    const rows = await this.db.tx.staffLeaveApplication.findMany({
      where: {
        status: 'PENDING',
        fromDate: { lte: dateToDb(to) },
        toDate: { gte: dateToDb(from) },
      },
      select: { userId: true },
    });
    return new Set(rows.map((r) => r.userId));
  }

  /** The calendar for `from`–`to`: the weekly off days given (the settings now) and holidays. */
  async calendar(
    from: IsoDate,
    to: IsoDate,
    weeklyOffDays: readonly number[],
  ): Promise<LeaveCalendar> {
    const rows = await this.db.tx.holiday.findMany({
      where: { startDate: { lte: dateToDb(to) }, endDate: { gte: dateToDb(from) } },
      select: { startDate: true, endDate: true },
    });
    return {
      weeklyOffDays,
      holidays: rows.map((h) => ({
        startDate: dateFromDb(h.startDate),
        endDate: dateFromDb(h.endDate),
      })),
    };
  }
}
