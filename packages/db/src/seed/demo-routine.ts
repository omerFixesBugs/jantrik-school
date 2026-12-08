import { routineWorkingDays } from '@jantrik/shared';
import type { RoutinePeriodKind } from '../generated/prisma/client.js';
import type { TenantTx } from '../tenancy/context.js';
import { staffUser, type DemoContext } from './demo-common.js';

// The demo class routines (build program item 9, docs/plans/class-routine.md): one version from
// the current year's first day, its bell, a few class rooms and a week of cells, deterministic so
// every seed is the same. Teachers alternate period by period, so no teacher and no room clashes.

const clock = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00Z`);

interface BellDef {
  kind: RoutinePeriodKind;
  start: string;
  end: string;
  label?: string;
  /** The shift's English name; none: every section's period. */
  shift?: string;
}

interface SectionWeek {
  classLevel: string;
  section: string;
  /** Two teachers by phone, taking turns period by period. */
  teachers: [string, string];
  room: string | null;
  /** A subject code that always goes to `special.teacher` (the Urdu kitab's own teacher). */
  special?: { subject: string; teacher: string };
}

export interface RoutineSeedResult {
  periods: number;
  rooms: number;
  cells: number;
}

async function seedRoutine(
  tx: TenantTx,
  ctx: DemoContext,
  bell: BellDef[],
  rooms: string[],
  weeks: SectionWeek[],
): Promise<RoutineSeedResult> {
  const tenant = await tx.tenant.findFirstOrThrow({
    select: { attendanceSettings: { select: { weeklyOffDays: true } } },
  });
  const days = routineWorkingDays(tenant.attendanceSettings?.weeklyOffDays ?? [5]);
  const year = await tx.academicYear.findFirstOrThrow({
    where: { isCurrent: true },
    select: { id: true, startDate: true },
  });
  const version = await tx.routineVersion.create({
    data: { tenantId: ctx.tenantId, academicYearId: year.id, validFrom: year.startDate },
    select: { id: true },
  });
  const shifts = await tx.shift.findMany({ select: { id: true, nameEn: true } });
  const periods: { id: string; kind: RoutinePeriodKind; shiftId: string | null }[] = [];
  for (const p of bell) {
    const shiftId = p.shift ? (shifts.find((s) => s.nameEn === p.shift)?.id ?? null) : null;
    periods.push(
      await tx.routinePeriod.create({
        data: {
          tenantId: ctx.tenantId,
          versionId: version.id,
          kind: p.kind,
          label: p.label ?? null,
          shiftId,
          startTime: clock(p.start),
          endTime: clock(p.end),
        },
        select: { id: true, kind: true, shiftId: true },
      }),
    );
  }
  const roomIds = new Map<string, string>();
  for (const [i, name] of rooms.entries()) {
    const row = await tx.classRoom.create({
      data: { tenantId: ctx.tenantId, name, sortOrder: i + 1 },
      select: { id: true },
    });
    roomIds.set(name, row.id);
  }

  let cells = 0;
  for (const w of weeks) {
    const section = await tx.section.findFirstOrThrow({
      where: {
        academicYear: { isCurrent: true },
        classLevel: { code: w.classLevel },
        name: w.section,
      },
      select: { id: true, classLevelId: true, shiftId: true },
    });
    const subjects = await tx.subject.findMany({
      where: {
        classLevelId: section.classLevelId,
        studyGroupId: null,
        isOptional: false,
        isActive: true,
      },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
      take: 6,
      select: { id: true, code: true },
    });
    if (subjects.length === 0) continue;
    // The section's class periods: its shift's and the untagged ones, in bell order.
    const classPeriods = periods.filter(
      (p) =>
        p.kind === 'CLASS' &&
        (section.shiftId === null || p.shiftId === null || p.shiftId === section.shiftId),
    );
    const teachers = w.teachers.map((t) => staffUser(ctx, t));
    const special = w.special ? staffUser(ctx, w.special.teacher) : null;
    const data = days.flatMap((weekday, i) =>
      classPeriods.map((period, p) => {
        const subject = subjects[(i + p) % subjects.length]!;
        const teacherId =
          special && subject.code === w.special!.subject ? special : teachers[(i + p) % 2]!;
        return {
          tenantId: ctx.tenantId,
          versionId: version.id,
          periodId: period.id,
          sectionId: section.id,
          classLevelId: section.classLevelId,
          weekday,
          subjectId: subject.id,
          teacherId,
          roomId: w.room ? (roomIds.get(w.room) ?? null) : null,
        };
      }),
    );
    await tx.routineEntry.createMany({ data });
    cells += data.length;
  }
  return { periods: periods.length, rooms: rooms.length, cells };
}

/**
 * Shapla (docs/demo-accounts.md): a morning bell (six periods and a tiffin break) and a day bell
 * (six periods and a break), four rooms, and the weeks of ৬ষ্ঠ ক and ৯ম ক (morning) and ৬ষ্ঠ খ
 * (day). Nasrin Akter teaches ৬ষ্ঠ ক and ৬ষ্ঠ খ, so her "my routine" spans both shifts.
 */
export function seedShaplaRoutine(tx: TenantTx, ctx: DemoContext): Promise<RoutineSeedResult> {
  const morning: BellDef[] = [
    { kind: 'CLASS', start: '07:30', end: '08:10', shift: 'Morning' },
    { kind: 'CLASS', start: '08:10', end: '08:50', shift: 'Morning' },
    { kind: 'CLASS', start: '08:50', end: '09:30', shift: 'Morning' },
    { kind: 'BREAK', start: '09:30', end: '09:50', label: 'টিফিন', shift: 'Morning' },
    { kind: 'CLASS', start: '09:50', end: '10:30', shift: 'Morning' },
    { kind: 'CLASS', start: '10:30', end: '11:10', shift: 'Morning' },
    { kind: 'CLASS', start: '11:10', end: '11:50', shift: 'Morning' },
  ];
  const day: BellDef[] = [
    { kind: 'CLASS', start: '12:40', end: '13:20', shift: 'Day' },
    { kind: 'CLASS', start: '13:20', end: '14:00', shift: 'Day' },
    { kind: 'CLASS', start: '14:00', end: '14:40', shift: 'Day' },
    { kind: 'BREAK', start: '14:40', end: '15:00', label: 'টিফিন', shift: 'Day' },
    { kind: 'CLASS', start: '15:00', end: '15:40', shift: 'Day' },
    { kind: 'CLASS', start: '15:40', end: '16:20', shift: 'Day' },
    { kind: 'CLASS', start: '16:20', end: '17:00', shift: 'Day' },
  ];
  return seedRoutine(
    tx,
    ctx,
    [...morning, ...day],
    ['১০১', '১০২', '১০৩', 'বিজ্ঞান ল্যাব'],
    [
      {
        classLevel: 'CLASS_6',
        section: 'ক',
        teachers: ['01711000002', '01711000003'],
        room: '১০১',
      },
      {
        classLevel: 'CLASS_9',
        section: 'ক',
        teachers: ['01911000999', '01711000001'],
        room: '১০২',
      },
      {
        classLevel: 'CLASS_6',
        section: 'খ',
        teachers: ['01711000002', '01911000999'],
        room: '১০১',
      },
    ],
  );
}

/**
 * The demo madrasa: one bell (four periods and a break, no shifts), one darskhana, and the week
 * of মীযান ক: the ustad teaches its kitabs, the Urdu kitab's own teacher the Urdu periods.
 */
export function seedMadrasaRoutine(tx: TenantTx, ctx: DemoContext): Promise<RoutineSeedResult> {
  return seedRoutine(
    tx,
    ctx,
    [
      { kind: 'CLASS', start: '08:00', end: '08:45' },
      { kind: 'CLASS', start: '08:45', end: '09:30' },
      { kind: 'BREAK', start: '09:30', end: '09:50', label: 'নাশতা' },
      { kind: 'CLASS', start: '09:50', end: '10:35' },
      { kind: 'CLASS', start: '10:35', end: '11:20' },
    ],
    ['দরসখানা ১'],
    [
      {
        classLevel: 'MIZAN',
        section: 'ক',
        teachers: ['01331000002', '01331000002'],
        room: 'দরসখানা ১',
        special: { subject: 'URDU', teacher: '01331000004' },
      },
    ],
  );
}
