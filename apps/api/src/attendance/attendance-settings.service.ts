import { Inject, Injectable } from '@nestjs/common';
import {
  ATTENTION_PERCENT_DEFAULT,
  DEFAULT_ABSENT_SMS_TEMPLATE,
  DEVICE_SETTINGS_DEFAULTS,
  KIOSK_SETTINGS_DEFAULTS,
  addDays,
  dateToDb,
  isoWeekday,
  todayAt,
  type AttendanceMode,
  type AttendanceSettings,
  type AttendanceSettingsUpdate,
  type DeviceAttendanceSettings,
  type IsoDate,
  type KioskSettings,
  type NonWorkingDay,
} from '@jantrik/shared';
import type { Redis } from 'ioredis';
import { AuditService } from '../audit/audit.module.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { listDevicesTenant } from '../devices/devices.constants.js';
import { REDIS } from '../redis/redis.constants.js';
import { Db } from '../tenancy/db.service.js';

/** "HH:MM" ⇄ a TIME column (Prisma maps it to a Date on 1970-01-01 UTC), as for shifts. */
export const timeToDb = (t: string): Date => new Date(`1970-01-01T${t}:00Z`);
export const timeFromDb = (d: Date): string => d.toISOString().slice(11, 16);

/** The stored settings (or the institute type's defaults) without derived values. */
export interface StoredSettings extends DeviceAttendanceSettings, KioskSettings {
  mode: AttendanceMode;
  weeklyOffDays: number[];
  editWindowDays: number;
  leaveCountsAsAbsent: boolean;
  absentSmsEnabled: boolean;
  absentSmsTemplate: string | null;
  absentSmsDelayMinutes: number;
  dailySmsCap: number | null;
  attentionAttendancePercent: number;
}

export interface AttendanceTenant {
  id: string;
  name: string;
  timezone: string;
  /** Today in the tenant's timezone, from the server clock (the Clock, which tests move). */
  today: IsoDate;
  settings: StoredSettings;
}

@Injectable()
export class AttendanceSettingsService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /**
   * Tenant, today and settings. Tenants created before the attendance module have no settings
   * row yet: they get the institute type's defaults until an admin saves the settings.
   */
  async load(): Promise<AttendanceTenant> {
    const tx = this.db.tx;
    const tenant = await tx.tenant.findFirstOrThrow({
      select: {
        id: true,
        name: true,
        timezone: true,
        attendanceSettings: true,
        instituteType: { select: { attendanceMode: true } },
      },
    });
    const row = tenant.attendanceSettings;
    const settings: StoredSettings = row
      ? {
          mode: row.mode,
          weeklyOffDays: row.weeklyOffDays,
          editWindowDays: row.editWindowDays,
          leaveCountsAsAbsent: row.leaveCountsAsAbsent,
          absentSmsEnabled: row.absentSmsEnabled,
          absentSmsTemplate: row.absentSmsTemplate,
          absentSmsDelayMinutes: row.absentSmsDelayMinutes,
          dailySmsCap: row.dailySmsCap,
          deviceAutoMark: row.deviceAutoMark,
          deviceGraceMinutes: row.deviceGraceMinutes,
          deviceCutoffMinutes: row.deviceCutoffMinutes,
          deviceDefaultStart: timeFromDb(row.deviceDefaultStart),
          entrySmsEnabled: row.entrySmsEnabled,
          exitSmsEnabled: row.exitSmsEnabled,
          staffOfficeStart: timeFromDb(row.staffOfficeStart),
          staffOfficeEnd: timeFromDb(row.staffOfficeEnd),
          staffLateGraceMinutes: row.staffLateGraceMinutes,
          staffEarlyGraceMinutes: row.staffEarlyGraceMinutes,
          deviceHoursStart: timeFromDb(row.deviceHoursStart),
          deviceHoursEnd: timeFromDb(row.deviceHoursEnd),
          deviceMaxPunchesPerMinute: row.deviceMaxPunchesPerMinute,
          staffDeviceIdStart: row.staffDeviceIdStart,
          punchRetentionDays: row.punchRetentionDays,
          attentionAttendancePercent: row.attentionAttendancePercent,
          kioskRepeatMinutes: row.kioskRepeatMinutes,
          kioskOutFrom: timeFromDb(row.kioskOutFrom),
          kioskCardFormat: row.kioskCardFormat,
        }
      : {
          mode: tenant.instituteType.attendanceMode,
          weeklyOffDays: [5],
          editWindowDays: 0,
          leaveCountsAsAbsent: false,
          absentSmsEnabled: false,
          absentSmsTemplate: null,
          absentSmsDelayMinutes: 10,
          dailySmsCap: null,
          attentionAttendancePercent: ATTENTION_PERCENT_DEFAULT,
          ...DEVICE_SETTINGS_DEFAULTS,
          ...KIOSK_SETTINGS_DEFAULTS,
        };
    return {
      id: tenant.id,
      name: tenant.name,
      timezone: tenant.timezone,
      today: todayAt(tenant.timezone, this.clock.now()),
      settings,
    };
  }

  async get(): Promise<AttendanceSettings> {
    const { settings } = await this.load();
    return this.toResponse(settings);
  }

  async update(input: AttendanceSettingsUpdate) {
    const tx = this.db.tx;
    const before = (await this.load()).settings;
    const tenantId = this.context.requirePrincipal().tenantId!;
    const settings: StoredSettings = {
      mode: input.mode,
      weeklyOffDays: [...new Set(input.weeklyOffDays)].sort(),
      editWindowDays: input.editWindowDays,
      leaveCountsAsAbsent: input.leaveCountsAsAbsent,
      absentSmsEnabled: input.absentSmsEnabled,
      absentSmsTemplate: input.absentSmsTemplate,
      absentSmsDelayMinutes: input.absentSmsDelayMinutes,
      dailySmsCap: input.dailySmsCap,
      deviceAutoMark: input.deviceAutoMark,
      deviceGraceMinutes: input.deviceGraceMinutes,
      deviceCutoffMinutes: input.deviceCutoffMinutes,
      deviceDefaultStart: input.deviceDefaultStart,
      entrySmsEnabled: input.entrySmsEnabled,
      exitSmsEnabled: input.exitSmsEnabled,
      staffOfficeStart: input.staffOfficeStart,
      staffOfficeEnd: input.staffOfficeEnd,
      staffLateGraceMinutes: input.staffLateGraceMinutes,
      staffEarlyGraceMinutes: input.staffEarlyGraceMinutes,
      deviceHoursStart: input.deviceHoursStart,
      deviceHoursEnd: input.deviceHoursEnd,
      deviceMaxPunchesPerMinute: input.deviceMaxPunchesPerMinute,
      staffDeviceIdStart: input.staffDeviceIdStart,
      punchRetentionDays: input.punchRetentionDays,
      // Left out by a client built before it: unchanged.
      attentionAttendancePercent:
        input.attentionAttendancePercent ?? before.attentionAttendancePercent,
      kioskRepeatMinutes: input.kioskRepeatMinutes ?? before.kioskRepeatMinutes,
      kioskOutFrom: input.kioskOutFrom ?? before.kioskOutFrom,
      kioskCardFormat: input.kioskCardFormat ?? before.kioskCardFormat,
    };
    const data = {
      ...settings,
      deviceDefaultStart: timeToDb(settings.deviceDefaultStart),
      staffOfficeStart: timeToDb(settings.staffOfficeStart),
      staffOfficeEnd: timeToDb(settings.staffOfficeEnd),
      deviceHoursStart: timeToDb(settings.deviceHoursStart),
      deviceHoursEnd: timeToDb(settings.deviceHoursEnd),
      kioskOutFrom: timeToDb(settings.kioskOutFrom),
    };
    const row = await tx.attendanceSettings.upsert({
      where: { tenantId },
      create: { tenantId, ...data },
      update: data,
      select: { id: true },
    });
    await this.audit.record({
      entity: 'attendance_settings',
      entityId: row.id,
      action: 'UPDATE',
      oldValues: { ...before },
      newValues: { ...settings },
    });
    if (settings.deviceAutoMark) {
      // The minute tick writes the registers only for listed institutes (after commit).
      const at = this.clock.now();
      await this.context.afterCommit(() => listDevicesTenant(this.redis, tenantId, at));
    }
    return this.toResponse(settings);
  }

  /**
   * The SMS cap in force: the tenant's own (or 2 × active students), but never above the ceiling
   * Jantrik set on the plan (decision 2 of step 8).
   */
  async effectiveDailySmsCap(settings: StoredSettings): Promise<number> {
    const own = settings.dailySmsCap ?? (await this.automaticSmsCap());
    const ceiling = await this.platformSmsCap();
    return ceiling === null ? own : Math.min(own, ceiling);
  }

  /** The daily SMS cap in force, for other modules sending SMS (it is shared by every purpose). */
  async smsDailyCap(): Promise<number> {
    return this.effectiveDailySmsCap((await this.load()).settings);
  }

  /** 2 × active students. */
  private async automaticSmsCap(): Promise<number> {
    return (await this.db.tx.student.count({ where: { status: 'ACTIVE', deletedAt: null } })) * 2;
  }

  /**
   * The plan's SMS ceiling (tenant_subscriptions, written only by the platform). Closed on a
   * missing ceiling, not only on a missing row (the security review of 6a, findings 2 and 3): a
   * self-serve institute without one (no plan row yet, a sign-up stopped before its trial was
   * registered; or a row whose ceiling is empty) sends none; only a platform-made institute may
   * have no ceiling. Zero, not the trial's ceiling: the institutes' role does not read the trial
   * settings (4a's pin), and the registration that writes it follows within minutes, or that
   * night; an admin who wants a self-serve institute uncapped sets a high ceiling (default, owner
   * to confirm).
   */
  async platformSmsCap(): Promise<number | null> {
    const plan = await this.db.tx.tenantSubscription.findFirst({ select: { smsDailyCap: true } });
    if (plan?.smsDailyCap != null) return plan.smsDailyCap;
    const selfServe = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT t.id::text AS id FROM public.tenants t
      WHERE t.id = (SELECT public.app_current_tenant_id()) AND t.origin = 'SELF_SERVE'`;
    return selfServe.length > 0 ? 0 : null;
  }

  /** Why `date` is not a working day, or null when it is. */
  async nonWorkingDay(date: IsoDate, settings: StoredSettings): Promise<NonWorkingDay | null> {
    const holiday = await this.db.tx.holiday.findFirst({
      where: { startDate: { lte: dateToDb(date) }, endDate: { gte: dateToDb(date) } },
      orderBy: { startDate: 'asc' },
      select: { nameBn: true, nameEn: true },
    });
    if (holiday) return { reason: 'HOLIDAY', ...holiday };
    if (settings.weeklyOffDays.includes(isoWeekday(date))) return { reason: 'OFF_DAY' };
    return null;
  }

  /** Every non-working date from `from` to `to` (inclusive), in one query. */
  async nonWorkingDays(
    from: IsoDate,
    to: IsoDate,
    settings: StoredSettings,
  ): Promise<Record<IsoDate, NonWorkingDay>> {
    const holidays = await this.db.tx.holiday.findMany({
      where: { startDate: { lte: dateToDb(to) }, endDate: { gte: dateToDb(from) } },
      orderBy: { startDate: 'asc' },
      select: { startDate: true, endDate: true, nameBn: true, nameEn: true },
    });
    const out: Record<IsoDate, NonWorkingDay> = {};
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const day = dateToDb(d);
      const h = holidays.find((x) => x.startDate <= day && x.endDate >= day);
      if (h) out[d] = { reason: 'HOLIDAY', nameBn: h.nameBn, nameEn: h.nameEn };
      else if (settings.weeklyOffDays.includes(isoWeekday(d))) out[d] = { reason: 'OFF_DAY' };
    }
    return out;
  }

  private async toResponse(s: StoredSettings): Promise<AttendanceSettings> {
    return {
      ...s,
      effectiveAbsentSmsTemplate: s.absentSmsTemplate ?? DEFAULT_ABSENT_SMS_TEMPLATE,
      automaticSmsCap: await this.automaticSmsCap(),
      platformSmsCap: await this.platformSmsCap(),
      effectiveDailySmsCap: await this.effectiveDailySmsCap(s),
    };
  }
}
