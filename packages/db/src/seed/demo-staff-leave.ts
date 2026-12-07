import { randomUUID } from 'node:crypto';
import {
  addDays,
  dateToDb,
  DEFAULT_STAFF_LEAVE_TYPES,
  isoWeekday,
  type IsoDate,
} from '@jantrik/shared';
import type { TenantTx } from '../tenancy/context.js';
import { seedDay, staffUser, type DemoContext } from './demo-common.js';

// Staff leave's demo data (build program item 10a, SL-21, docs/staff-leave.md): every demo
// institute gets the usual leave types; Shapla also gets an approved leave coming up (Sharmin's
// sick leave a week ahead) and one waiting for a decision (Shahana's casual leave two weeks
// ahead). Both lie after the seed day, so no seeded attendance day changes (the staff attendance
// suite reads the month before it).

export interface StaffLeaveSeedResult {
  types: number;
  applications: number;
}

/** The usual three types (casual 10, sick 14, unpaid with no limit), as the types screen adds them. */
export async function seedStaffLeaveTypes(
  tx: TenantTx,
  ctx: DemoContext,
): Promise<StaffLeaveSeedResult> {
  const { count } = await tx.staffLeaveType.createMany({
    data: DEFAULT_STAFF_LEAVE_TYPES.map((t) => ({ tenantId: ctx.tenantId, ...t })),
  });
  return { types: count, applications: 0 };
}

/** `date`, or the first day after it that is not off (a weekly off day or a holiday). */
export function nextWorkingDay(date: IsoDate, isOff: (d: IsoDate) => boolean): IsoDate {
  let d = date;
  for (let i = 0; i < 366 && isOff(d); i += 1) d = addDays(d, 1);
  return d;
}

export async function seedShaplaStaffLeave(
  tx: TenantTx,
  ctx: DemoContext,
): Promise<StaffLeaveSeedResult> {
  const { types } = await seedStaffLeaveTypes(tx, ctx);
  const byName = new Map(
    (await tx.staffLeaveType.findMany({ select: { id: true, nameEn: true } })).map((t) => [
      t.nameEn,
      t.id,
    ]),
  );
  const year = await tx.academicYear.findFirstOrThrow({
    where: { isCurrent: true },
    select: { startDate: true, endDate: true },
  });
  const today = seedDay(year);
  const owner = staffUser(ctx, '01711000001');
  const sharmin = staffUser(ctx, '01911000999');
  const shahana = staffUser(ctx, '01711000004');
  const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
  // A seeded leave starts on a working day: not a weekly off day, not a holiday (2 December + 14
  // is Victory Day), so it always has a working day.
  const settings = await tx.attendanceSettings.findFirst({ select: { weeklyOffDays: true } });
  const weeklyOff = settings?.weeklyOffDays ?? [5];
  const holidays = await tx.holiday.findMany({ select: { startDate: true, endDate: true } });
  const isOff = (d: IsoDate) =>
    weeklyOff.includes(isoWeekday(d)) ||
    holidays.some((h) => dateToDb(d) >= h.startDate && dateToDb(d) <= h.endDate);
  const sickFrom = nextWorkingDay(addDays(today, 7), isOff);
  const casualDay = nextWorkingDay(addDays(today, 14), isOff);

  // Sharmin's sick leave, two days a week ahead: approved by the owner (and seen by her).
  const sick = await tx.staffLeaveApplication.create({
    data: {
      tenantId: ctx.tenantId,
      userId: sharmin,
      leaveTypeId: byName.get('Sick leave')!,
      fromDate: day(sickFrom),
      toDate: day(addDays(sickFrom, 1)),
      reason: 'ডাক্তারের পরামর্শে বিশ্রাম',
      appliedById: sharmin,
      clientRequestId: randomUUID(),
    },
    select: { id: true },
  });
  const decidedAt = new Date();
  await tx.staffLeaveApplication.update({
    where: { id: sick.id },
    data: {
      status: 'APPROVED',
      decidedById: owner,
      decidedAt,
      decisionNote: 'সুস্থ হয়ে উঠুন',
      decisionSeenAt: decidedAt,
    },
  });

  // Shahana's casual leave two weeks ahead, waiting for the owner or the admin.
  await tx.staffLeaveApplication.create({
    data: {
      tenantId: ctx.tenantId,
      userId: shahana,
      leaveTypeId: byName.get('Casual leave')!,
      fromDate: day(casualDay),
      toDate: day(casualDay),
      reason: 'পারিবারিক অনুষ্ঠান',
      appliedById: shahana,
      clientRequestId: randomUUID(),
    },
  });
  return { types, applications: 2 };
}
