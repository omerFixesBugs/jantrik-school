import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type AttendanceDeviceRow, type DeviceSourceIp } from '@jantrik/db';
import {
  DEVICE_CLOCK_WARNING_SEC,
  deviceConnection,
  deviceState,
  type CreatedDevice,
  type DeviceAddress,
  type DeviceChanges,
  type DeviceCommandStatus,
  type DeviceCommandView,
  type DeviceList,
  type DeviceSyncResult,
  type DeviceView,
  type HikCredentials,
  type NewDevice,
  type TrustAddressResult,
} from '@jantrik/shared';
import type { Redis } from 'ioredis';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import type { Env } from '../config/env.js';
import { REDIS } from '../redis/redis.constants.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { DeviceAttendanceService } from './device-attendance.service.js';
import { deviceUsers, queueUpserts } from './device-users.js';
import { listDevicesTenant } from './devices.constants.js';
import { newHikCredentials } from './hik-credentials.js';
import { KioskLoginService } from './kiosk-login.service.js';

interface DeviceCounts {
  pending: number;
  failed: number;
  untrusted: number;
}
const NO_COUNTS: DeviceCounts = { pending: 0, failed: 0, untrusted: 0 };

const COMMANDS_SHOWN = 100;

/** The only unique index a device write can hit is the active serial number's. */
const isSerialTaken = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
// The same answer whoever holds it, here or in another institute.
const serialTaken = () =>
  apiError(409, 'SERIAL_TAKEN', "This serial number can't be added; contact Jantrik");

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/**
 * Devices, their commands and their source addresses (OWNER/ADMIN). Everything runs in the request
 * transaction and is audited. Lock order, as the device receiver's: a device's row first, then
 * its commands or addresses.
 */
@Injectable()
export class DevicesService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly config: ConfigService<Env, true>,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly deviceAttendance: DeviceAttendanceService,
    private readonly kioskLogins: KioskLoginService,
  ) {}

  async list(): Promise<DeviceList> {
    const tx = this.db.tx;
    const devices = await tx.attendanceDevice.findMany({
      orderBy: [{ isActive: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    const commands = await tx.deviceCommand.groupBy({
      by: ['deviceId', 'status'],
      where: { status: { in: ['PENDING', 'SENT', 'FAILED'] } },
      _count: { _all: true },
    });
    const untrusted = await tx.deviceSourceIp.groupBy({
      by: ['deviceId'],
      where: { trustedAt: null },
      _count: { _all: true },
    });
    const counts = new Map<string, DeviceCounts>();
    const of = (id: string) => {
      const c = counts.get(id) ?? { ...NO_COUNTS };
      counts.set(id, c);
      return c;
    };
    for (const c of commands) {
      if (c.status === 'FAILED') of(c.deviceId).failed += c._count._all;
      else of(c.deviceId).pending += c._count._all;
    }
    for (const u of untrusted) of(u.deviceId).untrusted = u._count._all;
    const now = this.clock.now();
    return {
      devices: devices.map((d) => this.toView(d, counts.get(d.id) ?? NO_COUNTS, now)),
      setup: {
        host: this.config.get('INGEST_PUBLIC_HOST', { infer: true }),
        port: this.config.get('INGEST_PUBLIC_PORT', { infer: true }),
      },
    };
  }

  /**
   * A serial number active anywhere is refused with SERIAL_TAKEN, never saying where. A card kiosk
   * (kind KIOSK) has none (the schema refuses one; a CHECK too): its taps come through the kiosk
   * API, never the receiver or a log file. A Hikvision terminal has none either: it gets a key, a
   * user name and a password, answered here once (P2-10.14); only their hashes are kept, and the
   * audit row says a key was issued, never what it is.
   */
  async create(input: NewDevice): Promise<CreatedDevice> {
    const me = this.context.requirePrincipal();
    const tenantId = me.tenantId!;
    const now = this.clock.now();
    const hik =
      input.kind === 'TERMINAL' && input.brand === 'HIKVISION' ? newHikCredentials() : null;
    let row: AttendanceDeviceRow;
    try {
      row = await this.db.tx.attendanceDevice.create({
        data: {
          tenantId,
          kind: input.kind,
          brand: input.brand,
          serialNo: input.kind === 'KIOSK' || hik ? null : input.serialNo,
          ...(hik ? hik.stored : {}),
          name: input.name,
          gate: input.gate,
          direction: input.direction,
          createdById: me.userId,
          updatedById: me.userId,
          createdAt: now,
          updatedAt: now,
        },
      });
    } catch (error) {
      if (isSerialTaken(error)) throw serialTaken();
      throw error;
    }
    await this.audit.record({
      entity: 'attendance_device',
      entityId: row.id,
      action: 'CREATE',
      newValues: {
        kind: row.kind,
        brand: row.brand,
        serialNo: row.serialNo,
        name: row.name,
        gate: row.gate,
        direction: row.direction,
        isActive: row.isActive,
        ...(hik ? { hikKey: 'issued' } : {}),
      },
    });
    await this.listInstitute();
    const view = this.toView(row, NO_COUNTS, now);
    return hik ? { ...view, hik: hik.shown } : view;
  }

  /**
   * A Hikvision terminal's new key, user name and password (P2-10.17), answered once: the old ones
   * stop working as this request commits (the receiver looks the key up by its hash, under the
   * same row lock). Audited as "replaced", never with the secrets or their hashes.
   */
  async newHikKey(id: string): Promise<HikCredentials> {
    const device = await this.lockDevice(id);
    if (device.brand !== 'HIKVISION') {
      throw apiError(409, 'NOT_HIKVISION', 'Only a Hikvision terminal has a key');
    }
    const hik = newHikCredentials();
    await this.db.tx.attendanceDevice.update({
      where: { id },
      data: { ...hik.stored, updatedById: this.context.requirePrincipal().userId },
    });
    await this.audit.record({
      entity: 'attendance_device',
      entityId: id,
      action: 'UPDATE',
      newValues: { hikKey: 'replaced' },
    });
    return hik.shown;
  }

  /**
   * Name, gate, direction, on/off and the serial number. The serial number of a device that has
   * ever connected is locked (its punches and addresses belong to that hardware). A card kiosk
   * never has one (422 KIOSK_NO_SERIAL); its kind never changes.
   */
  async update(id: string, patch: DeviceChanges): Promise<DeviceView> {
    const before = await this.lockDevice(id);
    if (before.kind === 'KIOSK' && patch.serialNo != null) {
      throw apiError(422, 'KIOSK_NO_SERIAL', 'A card kiosk has no serial number');
    }
    if (before.brand === 'HIKVISION' && patch.serialNo != null) {
      throw apiError(422, 'HIK_NO_SERIAL', 'A Hikvision terminal has no serial number');
    }
    await this.listInstitute();
    const next = {
      name: patch.name ?? before.name,
      gate: patch.gate === undefined ? before.gate : patch.gate,
      direction: patch.direction ?? before.direction,
      isActive: patch.isActive ?? before.isActive,
      serialNo: patch.serialNo === undefined ? before.serialNo : patch.serialNo,
    };
    if (next.serialNo !== before.serialNo && before.lastSeenAt !== null) {
      throw apiError(
        409,
        'SERIAL_LOCKED',
        'A device that has connected keeps its serial number; add the new one as another device',
      );
    }
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter(
      (k) => next[k] !== before[k],
    );
    if (changed.length === 0) return this.view(before);
    let row: AttendanceDeviceRow;
    try {
      row = await this.db.tx.attendanceDevice.update({
        where: { id },
        data: { ...next, updatedById: this.context.requirePrincipal().userId },
      });
    } catch (error) {
      if (isSerialTaken(error)) throw serialTaken();
      throw error;
    }
    // A kiosk switched off: its tablet logins are revoked at once (9c); switching it on again
    // restores none (pair the tablets again).
    const revokedLogins =
      before.kind === 'KIOSK' && before.isActive && !next.isActive
        ? await this.kioskLogins.revokeAllOf(id)
        : 0;
    // Now a file-import device: nothing will ever take its waiting commands (they would hold
    // everyone's sync state at "waiting").
    let cancelledCommands = 0;
    if (before.serialNo !== null && next.serialNo === null) {
      ({ count: cancelledCommands } = await this.db.tx.deviceCommand.updateMany({
        where: { deviceId: id, status: { in: ['PENDING', 'SENT'] } },
        data: { status: 'CANCELLED' },
      }));
    }
    await this.audit.record({
      entity: 'attendance_device',
      entityId: id,
      action: 'UPDATE',
      oldValues: Object.fromEntries(changed.map((k) => [k, before[k]])),
      newValues: {
        ...Object.fromEntries(changed.map((k) => [k, next[k]])),
        ...(cancelledCommands > 0 ? { cancelledCommands } : {}),
        ...(revokedLogins > 0 ? { revokedLogins } : {}),
      },
    });
    return this.view(row);
  }

  /**
   * Queue the name and ID of every active person with a device ID for this device (one
   * USER_UPSERT each), except those already waiting with the same payload.
   */
  async sync(id: string): Promise<DeviceSyncResult> {
    const tx = this.db.tx;
    const device = await this.lockDevice(id);
    if (!device.isActive) throw apiError(409, 'DEVICE_INACTIVE', 'This device is switched off');
    if (deviceConnection(device) !== 'ADMS') {
      throw apiError(
        409,
        'NO_ADMS',
        device.kind === 'KIOSK'
          ? 'A card kiosk gets no commands'
          : device.brand === 'HIKVISION'
            ? 'A Hikvision terminal gets no commands'
            : 'A file-import device gets no commands',
      );
    }
    await this.listInstitute();
    const { queued, skipped } = await queueUpserts(tx, {
      tenantId: device.tenantId,
      deviceIds: [id],
      users: await deviceUsers(tx),
      createdById: this.context.requirePrincipal().userId,
    });
    if (queued > 0) {
      // One row per sync, against the device; the counts only (the commands carry names).
      await this.audit.record({
        entity: 'device_command',
        entityId: id,
        action: 'CREATE',
        newValues: { kind: 'USER_UPSERT', queued, skipped },
      });
    }
    return { queued, skipped };
  }

  /** The latest commands (never their payload, which carries names). */
  async commands(id: string, status?: DeviceCommandStatus): Promise<DeviceCommandView[]> {
    await this.findDevice(id);
    const rows = await this.db.tx.deviceCommand.findMany({
      where: { deviceId: id, ...(status ? { status } : {}) },
      orderBy: { seq: 'desc' },
      take: COMMANDS_SHOWN,
      select: {
        seq: true,
        kind: true,
        deviceUserId: true,
        status: true,
        attempts: true,
        sentAt: true,
        doneAt: true,
        returnCode: true,
      },
    });
    return rows.map((c) => ({
      seq: c.seq.toString(),
      kind: c.kind,
      deviceUserId: c.deviceUserId,
      status: c.status,
      attempts: c.attempts,
      sentAt: iso(c.sentAt),
      doneAt: iso(c.doneAt),
      returnCode: c.returnCode,
    }));
  }

  /** The addresses the device called from, the latest first. */
  async addresses(id: string): Promise<DeviceAddress[]> {
    await this.findDevice(id);
    const rows = await this.db.tx.deviceSourceIp.findMany({
      where: { deviceId: id },
      orderBy: [{ lastSeenAt: 'desc' }, { id: 'desc' }],
    });
    return this.addressViews(rows);
  }

  /**
   * Trust an address: commands may go to it, and its punches stop being flagged. Its NEW_IP
   * punches nobody reviewed are marked OK by the same person at the same time.
   */
  async trust(id: string, ipId: string): Promise<TrustAddressResult> {
    const tx = this.db.tx;
    await this.lockDevice(id);
    // Punch rows change below: the institute's punch lock first, as processing and reviews take it.
    await this.deviceAttendance.lockPunches();
    const before = await this.findAddress(id, ipId);
    const me = this.context.requirePrincipal().userId;
    const now = this.clock.now();
    const row = await tx.deviceSourceIp.update({
      where: { id: ipId },
      data: { trustedAt: now, trustedById: me },
    });
    const reviewed = await tx.devicePunch.updateMany({
      where: { deviceId: id, sourceIp: before.ip, review: null, flags: { has: 'NEW_IP' } },
      data: { review: 'OK', reviewedById: me, reviewedAt: now },
    });
    await this.audit.record({
      entity: 'device_source_ip',
      entityId: ipId,
      action: 'UPDATE',
      oldValues: {
        ip: before.ip,
        trustedAt: iso(before.trustedAt),
        trustedById: before.trustedById,
      },
      newValues: {
        ip: row.ip,
        trustedAt: iso(row.trustedAt),
        trustedById: row.trustedById,
        reviewedPunches: reviewed.count,
      },
    });
    const [address] = await this.addressViews([row]);
    return { address: address!, reviewedPunches: reviewed.count };
  }

  /**
   * Stop trusting an address (one trusted automatically on first contact may have been someone
   * else's): it gets no commands, and its punches are flagged NEW_IP again.
   */
  async revoke(id: string, ipId: string): Promise<DeviceAddress> {
    await this.lockDevice(id);
    const before = await this.findAddress(id, ipId);
    const row = await this.db.tx.deviceSourceIp.update({
      where: { id: ipId },
      data: { trustedAt: null, trustedById: null },
    });
    await this.audit.record({
      entity: 'device_source_ip',
      entityId: ipId,
      action: 'UPDATE',
      oldValues: {
        ip: before.ip,
        trustedAt: iso(before.trustedAt),
        trustedById: before.trustedById,
      },
      newValues: { ip: row.ip, trustedAt: null, trustedById: null },
    });
    const [address] = await this.addressViews([row]);
    return address!;
  }

  /**
   * Lists the institute for the minute tick and retention once the request commits (nothing when
   * it fails). Each device change lists it again, so a lost set or a fresh seed heals.
   */
  private async listInstitute(): Promise<void> {
    const tenantId = this.context.requirePrincipal().tenantId!;
    const at = this.clock.now();
    await this.context.afterCommit(() => listDevicesTenant(this.redis, tenantId, at));
  }

  /** The device (404 when it is not this institute's). */
  private async findDevice(id: string): Promise<AttendanceDeviceRow> {
    const device = await this.db.tx.attendanceDevice.findUnique({ where: { id } });
    if (!device) throw new NotFoundException('Device not found');
    return device;
  }

  /**
   * The device row, locked until the request ends: the receiver locks it first too, so its
   * checks and this change see one another whole.
   */
  private async lockDevice(id: string): Promise<AttendanceDeviceRow> {
    const locked = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM attendance_devices WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    if (locked.length === 0) throw new NotFoundException('Device not found');
    return this.findDevice(id);
  }

  private async findAddress(deviceId: string, ipId: string): Promise<DeviceSourceIp> {
    const row = await this.db.tx.deviceSourceIp.findFirst({ where: { id: ipId, deviceId } });
    if (!row) throw new NotFoundException('Address not found');
    return row;
  }

  private async addressViews(rows: DeviceSourceIp[]): Promise<DeviceAddress[]> {
    const names = await staffNames(this.db.tx, [
      ...new Set(rows.flatMap((r) => (r.trustedById ? [r.trustedById] : []))),
    ]);
    return rows.map((r) => ({
      id: r.id,
      ip: r.ip,
      firstSeenAt: r.firstSeenAt.toISOString(),
      lastSeenAt: r.lastSeenAt.toISOString(),
      punchCount: r.punchCount,
      trusted: r.trustedAt !== null,
      trustedAt: iso(r.trustedAt),
      trustedBy:
        r.trustedAt === null ? null : r.trustedById ? staffRef(names, r.trustedById) : 'automatic',
    }));
  }

  /** One device with its counts. */
  private async view(device: AttendanceDeviceRow): Promise<DeviceView> {
    const tx = this.db.tx;
    const commands = await tx.deviceCommand.groupBy({
      by: ['status'],
      where: { deviceId: device.id, status: { in: ['PENDING', 'SENT', 'FAILED'] } },
      _count: { _all: true },
    });
    const untrusted = await tx.deviceSourceIp.count({
      where: { deviceId: device.id, trustedAt: null },
    });
    const count = (failed: boolean) =>
      commands
        .filter((c) => (c.status === 'FAILED') === failed)
        .reduce((sum, c) => sum + c._count._all, 0);
    return this.toView(
      device,
      { pending: count(false), failed: count(true), untrusted },
      this.clock.now(),
    );
  }

  private toView(d: AttendanceDeviceRow, counts: DeviceCounts, now: Date): DeviceView {
    return {
      id: d.id,
      kind: d.kind,
      brand: d.brand,
      serialNo: d.serialNo,
      name: d.name,
      gate: d.gate,
      direction: d.direction,
      isActive: d.isActive,
      state: deviceState(d.lastSeenAt, now, d.isActive),
      lastSeenAt: iso(d.lastSeenAt),
      lastPunchAt: iso(d.lastPunchAt),
      lastIp: d.lastIp,
      firmware: d.firmware,
      userCount: d.userCount,
      pushVersion: d.pushVersion,
      clockOffsetSec: d.clockOffsetSec,
      clockWarning:
        d.clockOffsetSec !== null && Math.abs(d.clockOffsetSec) >= DEVICE_CLOCK_WARNING_SEC,
      pendingCommands: counts.pending,
      failedCommands: counts.failed,
      lastFloodAt: iso(d.lastFloodAt),
      lastFloodDropped: d.lastFloodDropped,
      untrustedAddresses: counts.untrusted,
      hikDropped: d.brand === 'HIKVISION' ? (d.hikDropped as Record<string, number>) : null,
      createdAt: d.createdAt.toISOString(),
    };
  }
}
