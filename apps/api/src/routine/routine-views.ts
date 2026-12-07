import { createHash } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { Prisma, type TenantTx } from '@jantrik/db';
import {
  dateFromDb,
  routineVersionStates,
  type IsoDate,
  type RoutineCellInput,
  type RoutinePeriodView,
  type RoutinePrintHeader,
  type RoutineSectionRef,
  type RoutineShiftRef,
  type RoutineStaffMember,
  type RoutineTeacherRef,
  type RoutineVersionView,
  type RoutineYearRef,
} from '@jantrik/shared';
import { apiError } from '../common/api-error.js';
import { staffNames, staffRef } from '../staff/staff.module.js';

// The class routine's shared reads (docs/plans/class-routine.md): versions with their states, the
// version lock, refs and the print header.

/** Who may teach a class (as subject teachers): active teachers, admins and owners (RT-6). */
export const TEACHING_ROLES = ['TEACHER', 'ADMIN', 'OWNER'] as const;
/** Who reads every routine (RT-9). */
export const OFFICE_ROLES = ['OWNER', 'ADMIN', 'ACCOUNTANT'] as const;

/** A `time` column as "HH:MM" (whole minutes: the CHECK). */
export const timeOf = (d: Date): string => d.toISOString().slice(11, 16);
export const timeToDb = (hhmm: string): Date => new Date(`1970-01-01T${hhmm}:00.000Z`);

export const sectionSelect = {
  id: true,
  name: true,
  shiftId: true,
  isActive: true,
  sortOrder: true,
  academicYearId: true,
  classLevelId: true,
  classLevel: { select: { id: true, nameBn: true, nameEn: true, nameAr: true, sortOrder: true } },
} as const;

export type SectionRow = Prisma.SectionGetPayload<{ select: typeof sectionSelect }>;

export const sectionRef = (s: SectionRow): RoutineSectionRef => ({
  id: s.id,
  name: s.name,
  shiftId: s.shiftId,
  isActive: s.isActive,
  sortOrder: s.sortOrder,
  classLevel: { ...s.classLevel },
});

/** Class order, then the section's order and name. */
export const bySection = (a: RoutineSectionRef, b: RoutineSectionRef): number =>
  a.classLevel.sortOrder - b.classLevel.sortOrder ||
  a.classLevel.nameEn.localeCompare(b.classLevel.nameEn) ||
  a.sortOrder - b.sortOrder ||
  a.name.localeCompare(b.name) ||
  a.id.localeCompare(b.id);

export const periodSelect = {
  id: true,
  kind: true,
  label: true,
  shiftId: true,
  startTime: true,
  endTime: true,
} as const;

export const periodView = (
  p: Prisma.RoutinePeriodGetPayload<{ select: typeof periodSelect }>,
): RoutinePeriodView => ({
  id: p.id,
  kind: p.kind,
  label: p.label,
  shiftId: p.shiftId,
  startTime: timeOf(p.startTime),
  endTime: timeOf(p.endTime),
});

export async function shiftRefs(tx: TenantTx): Promise<RoutineShiftRef[]> {
  const rows = await tx.shift.findMany({ orderBy: [{ sortOrder: 'asc' }, { nameEn: 'asc' }] });
  return rows.map((r) => ({
    id: r.id,
    nameBn: r.nameBn,
    nameEn: r.nameEn,
    startTime: timeOf(r.startTime),
    endTime: timeOf(r.endTime),
    isActive: r.isActive,
  }));
}

export interface YearRow {
  id: string;
  name: string;
  startDate: Date;
  endDate: Date;
  isCurrent: boolean;
}

export const yearRef = (y: YearRow): RoutineYearRef => ({
  id: y.id,
  name: y.name,
  startDate: dateFromDb(y.startDate),
  endDate: dateFromDb(y.endDate),
  isCurrent: y.isCurrent,
});

export const yearSelect = {
  id: true,
  name: true,
  startDate: true,
  endDate: true,
  isCurrent: true,
} as const;

/** A year's versions, by date, with their last days, states and counts (RT-2). */
export async function yearVersions(
  tx: TenantTx,
  year: Pick<YearRow, 'id' | 'endDate'>,
  today: IsoDate,
): Promise<RoutineVersionView[]> {
  const rows = await tx.routineVersion.findMany({
    where: { academicYearId: year.id },
    select: {
      id: true,
      academicYearId: true,
      validFrom: true,
      note: true,
      _count: { select: { periods: true, entries: true } },
    },
  });
  return routineVersionStates(
    rows.map((r) => ({
      id: r.id,
      academicYearId: r.academicYearId,
      validFrom: dateFromDb(r.validFrom),
      note: r.note,
      periodCount: r._count.periods,
      cellCount: r._count.entries,
    })),
    dateFromDb(year.endDate),
    today,
  );
}

/** A version of this institute (404 otherwise), its year and the year's other versions. */
export async function loadVersion(
  tx: TenantTx,
  id: string,
  today: IsoDate,
): Promise<{ version: RoutineVersionView; versions: RoutineVersionView[]; year: YearRow }> {
  const row = await tx.routineVersion.findUnique({
    where: { id },
    select: { academicYear: { select: yearSelect } },
  });
  if (!row) throw new NotFoundException('Routine version not found');
  const versions = await yearVersions(tx, row.academicYear, today);
  return { version: versions.find((v) => v.id === id)!, versions, year: row.academicYear };
}

/**
 * Lock the version's row (FOR NO KEY UPDATE) before any write of its bell or cells: two writers of
 * one version take turns, and the second reads what the first saved (READ COMMITTED). The bell's
 * no-overlap trigger takes the same lock.
 */
export async function lockVersion(tx: TenantTx, id: string): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM routine_versions WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
  if (rows.length === 0) throw new NotFoundException('Routine version not found');
}

export const readOnly = () =>
  apiError(409, 'READ_ONLY', 'This routine is past: it is kept as it was');

/** A section's cells as the editor and the save use them. */
export const cellSelect = {
  id: true,
  weekday: true,
  periodId: true,
  subjectId: true,
  teacherId: true,
  roomId: true,
  note: true,
} as const;

export const cellInput = (
  c: Prisma.RoutineEntryGetPayload<{ select: typeof cellSelect }>,
): RoutineCellInput => ({
  weekday: c.weekday,
  periodId: c.periodId,
  subjectId: c.subjectId,
  teacherId: c.teacherId,
  roomId: c.roomId,
  note: c.note,
});

/** A fingerprint of a section's cells: the editor's revision (RT-14). Order does not matter. */
export function cellsRevision(cells: readonly RoutineCellInput[]): string {
  const lines = cells
    .map((c) =>
      [
        c.weekday,
        c.periodId,
        c.subjectId ?? '',
        c.teacherId ?? '',
        c.roomId ?? '',
        c.note ?? '',
      ].join('|'),
    )
    .sort();
  return createHash('sha256').update(lines.join('\n')).digest('base64url').slice(0, 22);
}

/** Teachers as cells show them: the institute's name for them and whether they still teach here. */
export async function teacherRefs(
  tx: TenantTx,
  ids: readonly (string | null)[],
): Promise<Map<string, RoutineTeacherRef>> {
  const unique = [...new Set(ids.filter((x): x is string => x !== null))];
  if (unique.length === 0) return new Map();
  const names = await staffNames(tx, unique);
  const active = new Set(
    (
      await tx.membership.findMany({
        where: { userId: { in: unique }, status: 'ACTIVE', role: { in: [...TEACHING_ROLES] } },
        select: { userId: true },
      })
    ).map((m) => m.userId),
  );
  return new Map(unique.map((id) => [id, { ...staffRef(names, id), active: active.has(id) }]));
}

/** Active staff who may teach, highest role first, then by name. */
export async function teachingStaff(tx: TenantTx): Promise<RoutineStaffMember[]> {
  const rows = await tx.membership.findMany({
    where: { status: 'ACTIVE', role: { in: [...TEACHING_ROLES] } },
    select: { role: true, userId: true },
  });
  const rank = { OWNER: 0, ADMIN: 1, TEACHER: 2 } as const;
  const names = await staffNames(tx, [...new Set(rows.map((r) => r.userId))]);
  const byUser = new Map<string, RoutineStaffMember>();
  for (const r of rows) {
    const role = r.role as RoutineStaffMember['role'];
    const seen = byUser.get(r.userId);
    if (!seen || rank[role] < rank[seen.role]) {
      byUser.set(r.userId, { ...staffRef(names, r.userId), role });
    }
  }
  return [...byUser.values()].sort(
    (a, b) => rank[a.role] - rank[b.role] || a.name.localeCompare(b.name),
  );
}

/** The institute as documents print it, and a section's class teacher (else its first). */
export async function routinePrintHeader(
  tx: TenantTx,
  sectionId: string | null,
): Promise<RoutinePrintHeader> {
  const tenant = await tx.tenant.findFirstOrThrow({ select: { name: true } });
  const profile = await tx.instituteProfile.findFirst({
    select: {
      nameBn: true,
      nameEn: true,
      addressBn: true,
      addressEn: true,
      phone: true,
      headTitleBn: true,
      headTitleEn: true,
      logoFileId: true,
    },
  });
  const teacher = sectionId
    ? await tx.sectionTeacher.findFirst({
        where: { sectionId },
        orderBy: [{ isClassTeacher: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
        select: { userId: true },
      })
    : null;
  const names = await staffNames(tx, teacher ? [teacher.userId] : []);
  return {
    institute: {
      name: tenant.name,
      nameBn: profile?.nameBn ?? null,
      nameEn: profile?.nameEn ?? null,
      addressBn: profile?.addressBn ?? null,
      addressEn: profile?.addressEn ?? null,
      phone: profile?.phone ?? null,
      headTitleBn: profile?.headTitleBn ?? null,
      headTitleEn: profile?.headTitleEn ?? null,
      logoFileId: profile?.logoFileId ?? null,
    },
    classTeacher: teacher ? staffRef(names, teacher.userId) : null,
  };
}

/** The Postgres error under a Prisma 7 error (the pg adapter's cause), if any. */
type DriverCause = {
  originalCode?: unknown;
  code?: unknown;
  constraint?: { index?: unknown } | null;
};
const driverCause = (error: Prisma.PrismaClientKnownRequestError): DriverCause | undefined =>
  (error.meta as { driverAdapterError?: { cause?: DriverCause } } | undefined)?.driverAdapterError
    ?.cause;

/** The cells' three keys (RT-8), by the name of the index that refused a row. */
const CELL_KEYS: Record<string, 'SECTION' | 'TEACHER' | 'ROOM'> = {
  routine_entries_section_slot: 'SECTION',
  routine_entries_teacher_slot: 'TEACHER',
  routine_entries_room_slot: 'ROOM',
};

/**
 * Which of a cell's keys refused a write (P2002, by the index's name): a section's slot (its week
 * saved meanwhile), a teacher's or a room's (a clash). Anything else: null.
 */
export function routineUniqueViolation(error: unknown): 'SECTION' | 'TEACHER' | 'ROOM' | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
    return null;
  }
  const index = driverCause(error)?.constraint?.index;
  if (typeof index === 'string') return CELL_KEYS[index] ?? null;
  // Without the adapter's detail, the message names the constraint.
  const named = Object.keys(CELL_KEYS).find((name) => error.message.includes(name));
  return named ? CELL_KEYS[named]! : null;
}

/**
 * The bell's no-overlap trigger refused it: SQLSTATE 23P01 (exclusion_violation), which only
 * `routine_periods_no_overlap` raises on the routine's tables.
 */
export function isBellOverlap(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  const cause = driverCause(error);
  return cause?.originalCode === '23P01' || cause?.code === '23P01';
}
