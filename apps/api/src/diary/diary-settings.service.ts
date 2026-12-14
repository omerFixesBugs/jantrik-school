import { Injectable } from '@nestjs/common';
import {
  DIARY_EVENING_DEFAULT,
  eveningTimeAllowed,
  monthDates,
  todayAt,
  type DiaryEveningEstimate,
  type DiarySettingsInput,
  type DiarySettingsView,
} from '@jantrik/shared';
import { AttendanceSettingsService } from '../attendance/attendance-settings.service.js';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { AudienceService } from '../notices/audience.service.js';
import { Db } from '../tenancy/db.service.js';
import { DiaryDigestService, eveningCapOf } from './diary-digest.service.js';

/**
 * The class diary's settings (diary item 11, DI-3a, docs/diary.md): the evening SMS switch and
 * time, OWNER/ADMIN only, and what the evening SMS would cost before it is switched on (HW-13).
 * No row: the defaults (off, 17:00). Changes are audited.
 */
@Injectable()
export class DiarySettingsService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly settings: AttendanceSettingsService,
    private readonly audience: AudienceService,
    private readonly clock: Clock,
    private readonly digest: DiaryDigestService,
  ) {}

  async get(): Promise<DiarySettingsView> {
    const row = await this.db.tx.diarySettings.findFirst({
      select: { eveningSms: true, eveningTime: true, version: true },
    });
    if (row?.eveningSms) {
      // Lists the institute for the evening job again, should Redis have lost the set.
      const tenantId = this.context.requireTenantId();
      await this.context.afterCommit(() => this.digest.listEvening(tenantId, true));
    }
    return row ?? { eveningSms: false, eveningTime: DIARY_EVENING_DEFAULT, version: 0 };
  }

  /**
   * Saves the switch and the time from the version read (0: no row yet): 409 `VERSION_CONFLICT`
   * with the settings as they are now, 422 `QUIET_HOURS` for a time after 20:00 or before 08:00.
   */
  async set(input: DiarySettingsInput): Promise<DiarySettingsView> {
    if (!eveningTimeAllowed(input.eveningTime)) {
      throw apiError(422, 'QUIET_HOURS', 'The evening SMS is sent from 08:00 to 20:00');
    }
    const tx = this.db.tx;
    const { tenantId, userId } = this.context.requirePrincipal();
    const next = { eveningSms: input.eveningSms, eveningTime: input.eveningTime };
    // The evening job visits the institute from now on, or no longer (only once committed).
    await this.context.afterCommit(() => this.digest.listEvening(tenantId!, next.eveningSms));
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM diary_settings WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
    if (!locked) {
      if (input.baseVersion !== 0) throw await this.conflict();
      const [created] = await tx.diarySettings.createManyAndReturn({
        data: [{ tenantId: tenantId!, ...next, updatedById: userId }],
        skipDuplicates: true,
      });
      // Created by someone else meanwhile: their row stands.
      if (!created) throw await this.conflict();
      await this.audit.record({
        entity: 'diary_settings',
        entityId: created.id,
        action: 'CREATE',
        newValues: next,
      });
      return { ...next, version: created.version };
    }
    const current = await tx.diarySettings.findUniqueOrThrow({ where: { id: locked.id } });
    if (current.version !== input.baseVersion) throw await this.conflict();
    if (current.eveningSms === next.eveningSms && current.eveningTime === next.eveningTime) {
      return { ...next, version: current.version };
    }
    const saved = await tx.diarySettings.update({
      where: { id: current.id },
      data: { ...next, version: { increment: 1 }, updatedById: userId },
      select: { version: true },
    });
    await this.audit.record({
      entity: 'diary_settings',
      entityId: current.id,
      action: 'UPDATE',
      oldValues: { eveningSms: current.eveningSms, eveningTime: current.eveningTime },
      newValues: next,
    });
    return { ...next, version: saved.version };
  }

  /**
   * The evening SMS's cost this month (HW3): one SMS a working day per primary-guardian phone of
   * an ACTIVE student enrolled this year (as a broadcast to primary guardians counts them), at 1
   * and at 2 segments, by the platform's price. Every phone counts, as on a day when every section
   * has homework.
   */
  async estimate(): Promise<DiaryEveningEstimate> {
    const tenant = await this.settings.load();
    const month = todayAt(tenant.timezone, this.clock.now()).slice(0, 7);
    const days = monthDates(month);
    const off = await this.settings.nonWorkingDays(days[0]!, days.at(-1)!, tenant.settings);
    const workingDays = days.filter((d) => !off[d]).length;
    const audience = await this.audience.resolve('PRIMARY_GUARDIANS', []);
    const [rate] = await this.db.tx.$queryRaw<{ rate: number }[]>`
      SELECT sms_cost_per_segment_paisa AS rate FROM public.platform_settings`;
    const segmentPaisa = Number(rate?.rate ?? 0);
    const phones = audience.phones.length;
    const one = phones * workingDays;
    const dailyCap = await this.settings.smsDailyCap();
    const eveningCap = eveningCapOf(dailyCap);
    return {
      month,
      phones,
      withoutPhone: audience.withoutPhone,
      workingDays,
      segmentPaisa,
      sms: { one, two: one * 2 },
      costPaisa: { one: one * segmentPaisa, two: one * 2 * segmentPaisa },
      dailyCap,
      eveningCap,
      fits: phones <= eveningCap,
    };
  }

  private async conflict() {
    return apiError(409, 'VERSION_CONFLICT', 'The diary settings changed meanwhile', {
      current: await this.get(),
    });
  }
}
