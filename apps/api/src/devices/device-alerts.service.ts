import { Inject, Injectable } from '@nestjs/common';
import {
  DEVICE_CLOCK_WARNING_SEC,
  deviceState,
  localTimeOf,
  type DeviceAlert,
} from '@jantrik/shared';
import {
  AttendanceSettingsService,
  timeFromDb,
} from '../attendance/attendance-settings.service.js';
import type { Redis } from 'ioredis';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { REDIS } from '../redis/redis.constants.js';
import { Db } from '../tenancy/db.service.js';
import { ADMS_DEVICES, REVIEW_WINDOW_MS } from './devices.constants.js';
import { recentKioskLocks } from './kiosk-locks.js';

const MINUTE = 60_000;
/** A device offline (or never connected) this long is an alert. */
const OFFLINE_ALERT_MS = 10 * MINUTE;
const FLOOD_RECENT_MS = 24 * 60 * MINUTE;

const seconds = (hhmm: string): number => {
  const [h = 0, m = 0, s = 0] = hhmm.split(':').map(Number);
  return h * 3600 + m * 60 + s;
};

/**
 * What needs an admin's eye on the devices screen and the dashboard, for active devices:
 * OFFLINE, NEW_IP, FLOOD, HELD, CLOCK and KIOSK_LOCKED, in that order. ADMS terminals get every
 * alert but the last; a card kiosk only FLOOD, HELD (its taps go through the same per-minute cap)
 * and KIOSK_LOCKED (a kiosk login of it locked for unknown cards within the last day, 9c), never
 * OFFLINE: it is closed after the gate hours (the owner's answer of 22 Dec), and it has no
 * addresses or clock. A Hikvision terminal gets NEW_IP, FLOOD, HELD and CLOCK, not OFFLINE until
 * its heartbeats are confirmed on a real terminal (P2-10.21). A file-import terminal gets none.
 */
@Injectable()
export class DeviceAlertsService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly settings: AttendanceSettingsService,
    private readonly context: RequestContext,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async alerts(): Promise<DeviceAlert[]> {
    const tx = this.db.tx;
    const now = this.clock.now();
    // Devices that connect: ADMS terminals, Hikvision terminals and card kiosks (a file-import
    // terminal never calls).
    const devices = await tx.attendanceDevice.findMany({
      where: { isActive: true, OR: [ADMS_DEVICES, { brand: 'HIKVISION' }, { kind: 'KIOSK' }] },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        kind: true,
        brand: true,
        name: true,
        lastSeenAt: true,
        createdAt: true,
        clockOffsetSec: true,
        lastFloodAt: true,
        lastFloodDropped: true,
      },
    });
    if (devices.length === 0) return [];
    const ids = devices.map((d) => d.id);
    const named = (d: { id: string; name: string }) => ({ deviceId: d.id, deviceName: d.name });
    const alerts: DeviceAlert[] = [];

    if (await this.watchingForOffline(now)) {
      for (const d of devices) {
        if (d.kind === 'KIOSK' || d.brand === 'HIKVISION') continue;
        const state = deviceState(d.lastSeenAt, now, true);
        const since = d.lastSeenAt ?? d.createdAt;
        if (state === 'ONLINE' || state === 'INACTIVE') continue;
        if (now.getTime() - since.getTime() <= OFFLINE_ALERT_MS) continue;
        alerts.push({ kind: 'OFFLINE', ...named(d), state, since: since.toISOString() });
      }
    }

    // Untrusted addresses that sent punches lately (only such punches keep their address), one
    // row per device and address (GROUP BY in the database).
    const recent = new Date(now.getTime() - REVIEW_WINDOW_MS);
    const sources = await tx.devicePunch.groupBy({
      by: ['deviceId', 'sourceIp'],
      where: { deviceId: { in: ids }, receivedAt: { gte: recent }, sourceIp: { not: null } },
    });
    const sending = new Set(sources.map((s) => `${s.deviceId} ${s.sourceIp}`));
    const untrusted = await tx.deviceSourceIp.findMany({
      where: { deviceId: { in: ids }, trustedAt: null },
      orderBy: [{ lastSeenAt: 'desc' }, { id: 'desc' }],
    });
    for (const d of devices) {
      for (const a of untrusted) {
        if (a.deviceId !== d.id || !sending.has(`${a.deviceId} ${a.ip}`)) continue;
        alerts.push({
          kind: 'NEW_IP',
          ...named(d),
          ipId: a.id,
          ip: a.ip,
          punchCount: a.punchCount,
          lastSeenAt: a.lastSeenAt.toISOString(),
        });
      }
    }

    for (const d of devices) {
      if (d.lastFloodAt && now.getTime() - d.lastFloodAt.getTime() <= FLOOD_RECENT_MS) {
        alerts.push({
          kind: 'FLOOD',
          ...named(d),
          at: d.lastFloodAt.toISOString(),
          dropped: d.lastFloodDropped ?? 0,
        });
      }
    }

    const held = await tx.devicePunch.groupBy({
      by: ['deviceId'],
      where: {
        deviceId: { in: ids },
        flags: { has: 'BURST' },
        review: null,
        receivedAt: { gte: recent },
      },
      _count: { _all: true },
    });
    for (const d of devices) {
      const count = held.find((h) => h.deviceId === d.id)?._count._all ?? 0;
      if (count > 0) alerts.push({ kind: 'HELD', ...named(d), count });
    }

    for (const d of devices) {
      const offset = d.clockOffsetSec;
      if (offset === null || Math.abs(offset) < DEVICE_CLOCK_WARNING_SEC) continue;
      alerts.push({
        kind: 'CLOCK',
        ...named(d),
        minutes: Math.round(Math.abs(offset) / 60),
        ahead: offset > 0,
      });
    }

    // Kiosk logins of these kiosks locked within the last day, newest first; a revoked one is
    // dealt with already.
    const locks = await recentKioskLocks(this.redis, this.context.requireTenantId(), now);
    if (locks.length > 0) {
      const logins = await tx.kioskCredential.findMany({
        where: { id: { in: locks.map((l) => l.credentialId) }, revokedAt: null },
        select: { id: true, name: true, deviceId: true },
      });
      for (const lock of locks) {
        const login = logins.find((l) => l.id === lock.credentialId);
        const d = login && devices.find((x) => x.id === login.deviceId);
        if (!login || !d) continue;
        alerts.push({
          kind: 'KIOSK_LOCKED',
          ...named(d),
          loginId: login.id,
          loginName: login.name,
          at: lock.at.toISOString(),
        });
      }
    }
    return alerts;
  }

  /**
   * Offline devices matter on working days, from an hour before the earliest start (any active
   * shift's, or "school starts at") until the office closes.
   */
  private async watchingForOffline(now: Date): Promise<boolean> {
    const tenant = await this.settings.load();
    if ((await this.settings.nonWorkingDay(tenant.today, tenant.settings)) !== null) return false;
    const shifts = await this.db.tx.shift.findMany({
      where: { isActive: true },
      select: { startTime: true },
    });
    const earliest = Math.min(
      seconds(tenant.settings.deviceDefaultStart),
      ...shifts.map((s) => seconds(timeFromDb(s.startTime))),
    );
    const time = seconds(localTimeOf(now, tenant.timezone));
    return time >= earliest - 3600 && time <= seconds(tenant.settings.staffOfficeEnd);
  }
}
