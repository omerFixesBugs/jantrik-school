import { createHash } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type AttendanceDeviceRow } from '@jantrik/db';
import {
  DEVICE_LOG_GROUPS,
  DEVICE_LOG_MAX_STORE,
  DEVICE_LOG_SAMPLE,
  classifyDeviceLog,
  dateFromDb,
  deviceLogKey,
  deviceLogWindowFrom,
  guessDeviceLogMapping,
  localDateOf,
  localTimeOf,
  outsideHours,
  punchDirection,
  readDeviceLogTable,
  wallClockToUtc,
  type ClassifiedLogRow,
  type DeviceLogFormat,
  type DeviceLogGroup,
  type DeviceLogImportView,
  type DeviceLogMapping,
  type DeviceLogPerson,
  type DeviceLogPreview,
  type DeviceLogQuery,
  type DeviceLogRow,
  type DeviceLogSampleRow,
  type IsoDate,
} from '@jantrik/shared';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import {
  AttendanceSettingsService,
  type AttendanceTenant,
} from '../attendance/attendance-settings.service.js';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { REDIS } from '../redis/redis.constants.js';
import { staffNames } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { readDeviceLogFile } from './device-log-file.js';
import {
  DEVICES_QUEUE,
  PROCESS_PUNCHES_JOB,
  listDevicesTenant,
  processPunchesJobOptions,
} from './devices.constants.js';

/** Imports listed on the screen. */
const LISTED = 50;

export interface UploadedLog {
  buffer: Buffer;
  originalname: string;
}

/** The file read, its rows grouped. */
interface ReadLog {
  format: DeviceLogFormat;
  fileName: string;
  sha256: string;
  head: string[][];
  mapping: DeviceLogMapping | null;
  mappingSure: boolean;
  rows: ClassifiedLogRow<DeviceLogPerson>[];
  tenant: AttendanceTenant;
  device: AttendanceDeviceRow;
}

/**
 * Device log files (docs/devices.md → Importing a log file), OWNER/ADMIN: a preview that stores
 * nothing, then the confirm, which stores the new punches through `import_store_punches` (the
 * institute and the person from the signed context; the app has no INSERT on punches) and queues
 * the institute's punch processing after commit, as the receiver does.
 */
@Injectable()
export class DeviceLogImportService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly clock: Clock,
    private readonly settings: AttendanceSettingsService,
    private readonly audit: AuditService,
    @InjectQueue(DEVICES_QUEUE) private readonly queue: Queue,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async preview(file: UploadedLog | undefined, query: DeviceLogQuery): Promise<DeviceLogPreview> {
    const now = this.clock.now();
    const log = await this.read(file, query, now);
    const totals = Object.fromEntries(DEVICE_LOG_GROUPS.map((g) => [g, 0])) as Record<
      DeviceLogGroup,
      number
    >;
    const samples = Object.fromEntries(
      DEVICE_LOG_GROUPS.map((g): [DeviceLogGroup, DeviceLogSampleRow[]] => [g, []]),
    ) as Record<DeviceLogGroup, DeviceLogSampleRow[]>;
    for (const r of log.rows) {
      totals[r.group] += 1;
      if (samples[r.group].length < DEVICE_LOG_SAMPLE) {
        samples[r.group].push({
          line: r.line,
          id: r.id ?? r.rawId,
          time: r.deviceTime ?? r.rawTime,
          person: r.person,
        });
      }
    }
    const days = log.rows.filter((r) => r.group === 'NEW').map((r) => r.localDate!);
    return {
      format: log.format,
      fileName: log.fileName,
      head: log.head,
      mapping: log.mapping,
      mappingSure: log.mappingSure,
      rows: log.rows.length,
      totals,
      samples,
      firstDate: days.length ? days.reduce((a, b) => (a < b ? a : b)) : null,
      lastDate: days.length ? days.reduce((a, b) => (a > b ? a : b)) : null,
      windowFrom: windowFrom(now, log.tenant.timezone),
      yearStart: await this.yearStart(),
      sameFileElsewhere: await this.sameFileElsewhere(log),
    };
  }

  /**
   * Stores the file's NEW rows in one batch (the rows the device has already are passed too, so
   * the function counts them under its lock). Idempotent by the dedupe key: the same file again
   * stores nothing. Audited; the punch processing is queued after commit.
   */
  async confirm(
    file: UploadedLog | undefined,
    query: DeviceLogQuery,
  ): Promise<DeviceLogImportView> {
    // One clock reading for the grouping and the database's window (a midnight between two would
    // let the function refuse a row the grouping passed).
    const now = this.clock.now();
    const log = await this.read(file, query, now);
    const { tenant, device } = log;
    const pass = log.rows.filter((r) => r.group === 'NEW' || r.group === 'DUPLICATE_STORED');
    if (pass.length > DEVICE_LOG_MAX_STORE) {
      throw apiError(422, 'TOO_MANY_ROWS', `At most ${DEVICE_LOG_MAX_STORE} punches per import`, {
        max: DEVICE_LOG_MAX_STORE,
        rows: pass.length,
      });
    }
    const hours = { start: tenant.settings.deviceHoursStart, end: tenant.settings.deviceHoursEnd };
    const rows = pass.map((r) => {
      const at = wallClockToUtc(r.deviceTime!, tenant.timezone);
      return {
        u: r.id!,
        t: r.deviceTime!,
        s: r.state,
        v: r.verify,
        d: punchDirection(device.direction, r.state),
        f: outsideHours(localTimeOf(at, tenant.timezone), hours) ? ['OUTSIDE_HOURS'] : [],
      };
    });
    let stored: { import_id: string; stored: number; duplicates: number };
    try {
      [stored] = (await this.db.tx.$queryRaw<
        { import_id: string; stored: number; duplicates: number }[]
      >`
        SELECT import_id::text, stored, duplicates
        FROM public.import_store_punches(${device.id}::uuid, ${log.fileName}, ${log.sha256},
          ${now}::timestamptz, ${JSON.stringify(rows)}::jsonb, ${log.rows.length}::int,
          ${log.rows.length - pass.length}::int)`) as [typeof stored];
    } catch (error) {
      if (raised(error, 'IMPORT_DEVICE_NOT_FOUND')) throw new NotFoundException('Device not found');
      if (raised(error, 'IMPORT_CHANGED')) {
        throw apiError(409, 'IMPORT_CHANGED', 'The device received punches meanwhile; try again');
      }
      if (raised(error, 'IMPORT_TOO_MANY_ROWS')) {
        throw apiError(422, 'TOO_MANY_ROWS', `At most ${DEVICE_LOG_MAX_STORE} punches per import`, {
          max: DEVICE_LOG_MAX_STORE,
        });
      }
      // Guards: the rows were checked above by the same rules.
      if (
        ['IMPORT_BAD_ROW', 'IMPORT_BAD_ROWS', 'IMPORT_BAD_COUNTS'].some((m) => raised(error, m))
      ) {
        throw apiError(422, 'IMPORT_INVALID', 'The rows could not be stored; check the file again');
      }
      throw error;
    }
    await this.audit.record({
      entity: 'device_log_import',
      entityId: stored.import_id,
      action: 'CREATE',
      newValues: {
        deviceId: device.id,
        fileName: log.fileName,
        format: log.format,
        rowsTotal: log.rows.length,
        stored: stored.stored,
        duplicates: stored.duplicates,
        skipped: log.rows.length - pass.length,
      },
    });
    if (stored.stored > 0) {
      const tenantId = tenant.id;
      await this.context.afterCommit(async () => {
        await listDevicesTenant(this.redis, tenantId, now);
        await this.queue.add(PROCESS_PUNCHES_JOB, { tenantId }, processPunchesJobOptions(tenantId));
      });
    }
    const [view] = await this.views({ id: stored.import_id });
    return view!;
  }

  /** The current academic year's first day (a student's earlier day gets no register). */
  private async yearStart(): Promise<IsoDate | null> {
    const year = await this.db.tx.academicYear.findFirst({
      where: { isCurrent: true },
      select: { startDate: true },
    });
    return year ? dateFromDb(year.startDate) : null;
  }

  /** The latest import of the same file (SHA-256) for another device: storing it again doubles. */
  private async sameFileElsewhere(log: ReadLog): Promise<DeviceLogPreview['sameFileElsewhere']> {
    const other = await this.db.tx.deviceLogImport.findFirst({
      where: { fileSha256: log.sha256, deviceId: { not: log.device.id } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { createdAt: true, device: { select: { id: true, name: true } } },
    });
    return other ? { device: other.device, createdAt: other.createdAt.toISOString() } : null;
  }

  /** The latest imports, newest first. */
  list(): Promise<DeviceLogImportView[]> {
    return this.views({});
  }

  /** The file read and every row grouped against the device's stored punches and the IDs. */
  private async read(
    file: UploadedLog | undefined,
    query: DeviceLogQuery,
    now: Date,
  ): Promise<ReadLog> {
    if (!file) throw apiError(422, 'FILE_MISSING', 'Choose a file');
    // A terminal's log only: a card kiosk's punches are its taps (import_store_punches refuses
    // one too), so the preview refuses it as the confirm would.
    const device = await this.db.tx.attendanceDevice.findFirst({
      where: { id: query.deviceId, isActive: true, kind: 'TERMINAL' },
    });
    if (!device) throw new NotFoundException('Device not found');
    const fileName = cleanFileName(file.originalname);
    const parsed = await readDeviceLogFile(file.buffer, fileName);
    let rows: DeviceLogRow[];
    let mapping: DeviceLogMapping | null = null;
    let mappingSure = true;
    let head: string[][] = [];
    if (parsed.format === 'ATTLOG') {
      rows = parsed.rows;
    } else {
      head = parsed.grid.slice(0, 5);
      if (query.mapping) {
        mapping = query.mapping;
      } else {
        const guess = guessDeviceLogMapping(parsed.grid);
        mapping = guess.mapping;
        mappingSure = guess.sure;
      }
      if (!mapping) {
        throw apiError(422, 'MAPPING_NEEDED', 'Which columns hold the ID and the time?', { head });
      }
      rows = readDeviceLogTable(parsed.grid, mapping);
    }
    const tenant = await this.settings.load();
    return {
      format: parsed.format,
      fileName,
      sha256: createHash('sha256').update(file.buffer).digest('hex'),
      head,
      mapping,
      mappingSure,
      rows: await this.classify(rows, device, tenant, now),
      tenant,
      device,
    };
  }

  private async classify(
    rows: DeviceLogRow[],
    device: AttendanceDeviceRow,
    tenant: AttendanceTenant,
    now: Date,
  ): Promise<ClassifiedLogRow<DeviceLogPerson>[]> {
    const from = windowFrom(now, tenant.timezone);
    // Only rows that could be stored are looked up.
    const inWindow = rows.filter(
      (r) => r.id !== null && r.deviceTime !== null && r.deviceTime.slice(0, 10) >= from,
    );
    const ids = [...new Set(inWindow.map((r) => r.id!))];
    const people = await this.people(ids);
    const stored = new Set<string>();
    if (inWindow.length > 0) {
      const times = inWindow.map((r) => r.deviceTime!).sort();
      const punches = await this.db.tx.devicePunch.findMany({
        where: {
          deviceId: device.id,
          deviceUserId: { in: ids.filter((id) => people.has(id)) },
          deviceTime: { gte: wallClock(times[0]!), lte: wallClock(times.at(-1)!) },
        },
        select: { deviceUserId: true, deviceTime: true },
      });
      for (const p of punches) {
        stored.add(
          deviceLogKey(p.deviceUserId, p.deviceTime.toISOString().slice(0, 19).replace('T', ' ')),
        );
      }
    }
    return classifyDeviceLog(rows, {
      now,
      timeZone: tenant.timezone,
      person: (id) => people.get(id) ?? null,
      stored,
    });
  }

  /** Who each ID belongs to (students and staff; whether their punches apply is processing's). */
  private async people(ids: string[]): Promise<Map<string, DeviceLogPerson>> {
    const out = new Map<string, DeviceLogPerson>();
    if (ids.length === 0) return out;
    const rows = await this.db.tx.devicePerson.findMany({
      where: { deviceUserId: { in: ids } },
      select: {
        deviceUserId: true,
        staffUserId: true,
        student: { select: { nameBn: true, nameEn: true, studentCode: true } },
      },
    });
    const names = await staffNames(
      this.db.tx,
      rows.flatMap((r) => (r.staffUserId ? [r.staffUserId] : [])),
    );
    for (const r of rows) {
      if (r.student) {
        out.set(r.deviceUserId, {
          kind: 'STUDENT',
          name: r.student.nameBn || r.student.nameEn || r.student.studentCode,
          code: r.student.studentCode,
        });
      } else if (r.staffUserId) {
        const n = names.get(r.staffUserId);
        out.set(r.deviceUserId, { kind: 'STAFF', name: n?.nameBn || n?.name || '', code: null });
      }
    }
    return out;
  }

  private async views(where: { id?: string }): Promise<DeviceLogImportView[]> {
    const tx = this.db.tx;
    const rows = await tx.deviceLogImport.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: LISTED,
      include: { device: { select: { id: true, name: true } } },
    });
    const names = await staffNames(tx, [...new Set(rows.map((r) => r.createdById))]);
    return rows.map((r) => {
      // The institute's own name for who imported it (staff_profiles), never the global one.
      const staff = names.get(r.createdById);
      const createdBy = { id: r.createdById, name: staff?.nameBn || staff?.name || '' };
      return {
        id: r.id,
        device: r.device,
        createdBy,
        createdAt: r.createdAt.toISOString(),
        fileName: r.fileName,
        rowsTotal: r.rowsTotal,
        stored: r.stored,
        duplicates: r.duplicates,
        skipped: r.skipped,
        firstDate: r.firstDate ? dateFromDb(r.firstDate) : null,
        lastDate: r.lastDate ? dateFromDb(r.lastDate) : null,
      };
    });
  }
}

/** A `timestamp(0)` value as Prisma reads and writes it: the wall clock as UTC. */
const wallClock = (t: string) => new Date(`${t.replace(' ', 'T')}Z`);

/** The name as uploaded, without a path or control characters (C0 and C1), at most 200. */
function cleanFileName(name: string): string {
  const base = (name.split(/[\\/]/).pop() ?? '').replace(/\p{Cc}/gu, '').trim();
  // By code point, so a character outside the BMP is never cut in half.
  return Array.from(base).slice(0, 200).join('') || 'file';
}

/** Whether a database function raised this marker (its message). */
export function raised(error: unknown, marker: string): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  const cause = (error.meta as { driverAdapterError?: { cause?: { originalMessage?: unknown } } })
    ?.driverAdapterError?.cause;
  return (
    error.message.includes(marker) ||
    (typeof cause?.originalMessage === 'string' && cause.originalMessage.includes(marker))
  );
}

/**
 * The first day of the import window: the last 30 days there, today included, as the database
 * function counts it (never a fixed test date, which only the attendance screens use).
 */
function windowFrom(now: Date, timeZone: string): IsoDate {
  return deviceLogWindowFrom(localDateOf(now, timeZone));
}
