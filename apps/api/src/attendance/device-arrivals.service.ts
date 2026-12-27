import { Injectable } from '@nestjs/common';
import {
  DEVICES_SEEN_WINDOW_MS,
  arrivalStatus,
  autoCloseEnd,
  cutoffTime,
  dateToDb,
  firstCountingIn,
  localTimeOf,
  type IsoDate,
  type PunchFlag,
} from '@jantrik/shared';
import { Clock } from '../common/clock.js';
import { idsOnDevices, idsSeenOnHikvision } from '../devices/device-users.js';
import { Db } from '../tenancy/db.service.js';
import { onRegisterOn } from './on-register.js';
import { timeFromDb, type AttendanceTenant } from './attendance-settings.service.js';

/** A student's arrival: the first IN punch that counts, PRESENT or LATE by the shift start. */
export interface Arrival {
  at: Date;
  status: 'PRESENT' | 'LATE';
}

/** What the device punches say about one section's day. */
export interface SectionDeviceDay {
  /** The section's shift start, or the institute's "school starts at" (HH:MM). */
  start: string;
  /** Start + cutoff minutes (HH:MM:SS). */
  cutoff: string;
  /** An hour after the cutoff (HH:MM:SS): from then on it waits for a person. */
  autoCloseEnd: string;
  /** The register's roster: the students a submit expects, by roll (all written on it). */
  students: string[];
  /**
   * Those of them who are ACTIVE. Only they are sent to a device, so only they count when deciding
   * whether to close (enrolled, arrived, missing, not on a device) and only they get absent SMS.
   */
  active: Set<string>;
  /** The ACTIVE ones with an arrival. */
  arrivals: Map<string, Arrival>;
  /**
   * How many ACTIVE ones cannot punch: no device ID, or neither confirmed on any active device nor
   * holding an active card while an active card kiosk exists (P2-9.14).
   */
  notOnDevice: number;
}

/** A student's device ID now. */
interface StudentId {
  studentId: string;
  deviceUserId: string;
}

/**
 * Students' arrivals from device punches, for the take screen, the today report, the cutoff and
 * closing a register from the device. Read only; the cutoff holds the institute's punch lock
 * around it.
 */
@Injectable()
export class DeviceArrivalsService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /**
   * For sections of the current year: their shift's cutoff, roster and arrivals on `date`, and how
   * many of their students cannot punch. A student can when they have a device ID and either a
   * device has them (`idsOnDevices`, the rule the people screen uses) or, while the institute has
   * an active card kiosk, they hold an active card (P2-9.14): the kiosk punches under their ID;
   * or an active Hikvision terminal sent an event with their ID in the last 60 days (P2-10.9).
   */
  async sectionDays(
    sectionIds: string[],
    date: IsoDate,
    tenant: AttendanceTenant,
  ): Promise<Map<string, SectionDeviceDay>> {
    if (sectionIds.length === 0) return new Map();
    const tx = this.db.tx;
    const sections = await tx.section.findMany({
      where: { id: { in: sectionIds } },
      select: { id: true, academicYearId: true, shift: { select: { startTime: true } } },
    });
    // The same students `AttendanceService.roster` returns for each section, in its order.
    const enrolments = await tx.enrolment.findMany({
      where: {
        OR: sections.map((s) => ({ sectionId: s.id, academicYearId: s.academicYearId })),
        student: onRegisterOn(date),
      },
      orderBy: [{ roll: { sort: 'asc', nulls: 'last' } }, { student: { studentCode: 'asc' } }],
      select: { sectionId: true, studentId: true, student: { select: { status: true } } },
    });
    // Only ACTIVE students are sent to devices, so only they count for closing (`active`).
    const active = new Set(
      enrolments.filter((e) => e.student.status === 'ACTIVE').map((e) => e.studentId),
    );
    const { deviceCutoffMinutes } = tenant.settings;
    const days = new Map<string, SectionDeviceDay>();
    for (const s of sections) {
      const start = startOf(s.shift, tenant);
      days.set(s.id, {
        start,
        cutoff: cutoffTime(start, deviceCutoffMinutes),
        autoCloseEnd: autoCloseEnd(start, deviceCutoffMinutes),
        students: [],
        active: new Set(),
        arrivals: new Map(),
        notOnDevice: 0,
      });
    }
    for (const e of enrolments) if (e.sectionId) days.get(e.sectionId)?.students.push(e.studentId);
    const starts = new Map<string, string>();
    for (const day of days.values()) for (const id of day.students) starts.set(id, day.start);
    const ids = await this.deviceIds([...starts.keys()]);
    const onDevices =
      ids.length > 0
        ? await idsOnDevices(
            tx,
            ids.map((p) => p.deviceUserId),
          )
        : null;
    const reachable = new Set(
      ids.filter((p) => onDevices?.has(p.deviceUserId)).map((p) => p.studentId),
    );
    for (const id of await this.carded(ids.filter((p) => !reachable.has(p.studentId)))) {
      reachable.add(id);
    }
    const unseen = ids.filter((p) => !reachable.has(p.studentId));
    const onHikvision = await idsSeenOnHikvision(
      tx,
      unseen.map((p) => p.deviceUserId),
      this.clock.now(),
    );
    for (const p of unseen) if (onHikvision.has(p.deviceUserId)) reachable.add(p.studentId);
    const arrivals = await this.arrivalsOf(ids, starts, date, tenant);
    for (const day of days.values()) {
      for (const id of day.students) {
        if (!active.has(id)) continue;
        day.active.add(id);
        const arrival = arrivals.get(id);
        if (arrival) day.arrivals.set(id, arrival);
        if (!reachable.has(id)) day.notOnDevice += 1;
      }
    }
    return days;
  }

  /** The section's shift start, or the institute's "school starts at" (HH:MM). */
  async sectionStart(sectionId: string, tenant: AttendanceTenant): Promise<string> {
    const section = await this.db.tx.section.findUnique({
      where: { id: sectionId },
      select: { shift: { select: { startTime: true } } },
    });
    return startOf(section?.shift ?? null, tenant);
  }

  /**
   * Each ACTIVE student's first IN punch of `date` that counts (not rejected, not a held BURST,
   * not STALE), under their device ID now, judged by their start (student id → HH:MM) and the
   * grace. Students without one, and students not ACTIVE (processing ignores their punches), are
   * left out.
   */
  async arrivals(
    starts: Map<string, string>,
    date: IsoDate,
    tenant: AttendanceTenant,
  ): Promise<Map<string, Arrival>> {
    return this.arrivalsOf(await this.deviceIds([...starts.keys()]), starts, date, tenant);
  }

  /** Whether an active device called in within the last 15 minutes (no lock is taken). */
  async devicesSeenRecently(now: Date): Promise<boolean> {
    const seen = await this.db.tx.attendanceDevice.findFirst({
      where: {
        isActive: true,
        lastSeenAt: { gte: new Date(now.getTime() - DEVICES_SEEN_WINDOW_MS) },
      },
      select: { id: true },
    });
    return seen !== null;
  }

  /**
   * Those of these students (each with a device ID) who hold an active card, when the institute
   * has an active card kiosk to tap it on; none otherwise.
   */
  private async carded(people: StudentId[]): Promise<string[]> {
    if (people.length === 0) return [];
    const tx = this.db.tx;
    const kiosk = await tx.attendanceDevice.findFirst({
      where: { isActive: true, kind: 'KIOSK' },
      select: { id: true },
    });
    if (!kiosk) return [];
    const cards = await tx.personCard.findMany({
      where: { studentId: { in: people.map((p) => p.studentId) }, endedAt: null },
      distinct: ['studentId'],
      select: { studentId: true },
    });
    return cards.flatMap((c) => (c.studentId ? [c.studentId] : []));
  }

  /** The device IDs of those of these students who are ACTIVE and not deleted. */
  private async deviceIds(studentIds: string[]): Promise<StudentId[]> {
    if (studentIds.length === 0) return [];
    const rows = await this.db.tx.devicePerson.findMany({
      where: {
        studentId: { in: studentIds },
        student: { status: 'ACTIVE', deletedAt: null },
      },
      select: { deviceUserId: true, studentId: true },
    });
    return rows.flatMap((r) =>
      r.studentId ? [{ studentId: r.studentId, deviceUserId: r.deviceUserId }] : [],
    );
  }

  private async arrivalsOf(
    people: StudentId[],
    starts: Map<string, string>,
    date: IsoDate,
    tenant: AttendanceTenant,
  ): Promise<Map<string, Arrival>> {
    const out = new Map<string, Arrival>();
    if (people.length === 0) return out;
    const punches = await this.db.tx.devicePunch.findMany({
      where: {
        deviceUserId: { in: people.map((p) => p.deviceUserId) },
        localDate: dateToDb(date),
        direction: 'IN',
      },
      select: {
        id: true,
        deviceUserId: true,
        punchedAt: true,
        direction: true,
        flags: true,
        review: true,
      },
    });
    const byPerson = new Map<string, typeof punches>();
    for (const p of punches) {
      const list = byPerson.get(p.deviceUserId) ?? [];
      list.push(p);
      byPerson.set(p.deviceUserId, list);
    }
    for (const person of people) {
      const first = firstCountingIn(
        (byPerson.get(person.deviceUserId) ?? []).map((p) => ({
          ...p,
          flags: p.flags as PunchFlag[],
        })),
      );
      if (!first) continue;
      out.set(person.studentId, {
        at: first.punchedAt,
        status: arrivalStatus(
          localTimeOf(first.punchedAt, tenant.timezone),
          starts.get(person.studentId)!,
          tenant.settings.deviceGraceMinutes,
        ),
      });
    }
    return out;
  }
}

/** A section's start: its shift's, or the institute's "school starts at" (HH:MM). */
export const startOf = (shift: { startTime: Date } | null, tenant: AttendanceTenant): string =>
  shift ? timeFromDb(shift.startTime) : tenant.settings.deviceDefaultStart;

/** Whether the local time of `now` is at or past a time of day (HH:MM:SS). */
export const cutoffPassed = (cutoff: string, now: Date, timeZone: string): boolean =>
  localTimeOf(now, timeZone) >= cutoff;
