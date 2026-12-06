import { Body, Controller, Get, Injectable, Put } from '@nestjs/common';
import {
  calendarSettingsSchema,
  type AcademicYearCalendar,
  type CalendarSettings,
  type CalendarSettingsInput,
  type HijriAdjustDays,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { RequireModule, Roles } from '../common/decorators.js';
import { RequestContext } from '../common/request-context.js';
import { zodDto } from '../common/zod.js';
import { Db } from '../tenancy/db.service.js';

class CalendarSettingsDto extends zodDto(calendarSettingsSchema) {}

/**
 * How the institute shows dates (madrasa pack 1c, docs/calendar.md): the Hijri date beside the
 * Gregorian and Bangla ones, and the institute's −1/0/+1 day. One row per institute
 * (calendar_settings), written on the first save; until then the institute type's default
 * (institute_types.show_hijri) and no adjustment. Every member reads it through GET /me/context.
 *
 * Also how new academic years are proposed (build program item 1, docs/calendar.md → The Hijri
 * academic year): GREGORIAN or HIJRI, in its own one-row table (academic_year_settings), until
 * then the type's institute_types.academic_year_calendar. Left as it is when a save omits it.
 */
@Injectable()
export class CalendarService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
  ) {}

  async get(): Promise<CalendarSettings> {
    const { type, row, yearRow } = await this.load();
    return calendarOf(type, row, yearRow);
  }

  async update(input: CalendarSettingsInput): Promise<CalendarSettings> {
    const principal = this.context.requirePrincipal();
    const tenantId = principal.tenantId!;
    // One save at a time per institute, taken before the row is read: of two first saves at once,
    // the second sees the first one's row (an UPDATE with the right old values, not a second CREATE).
    await this.db.tx
      .$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('calendar-settings:' || (SELECT app_current_tenant_id())::text, 0))`;
    const { type, row, yearRow } = await this.load();
    const before = calendarOf(type, row, yearRow);
    const next = {
      showHijri: input.showHijri,
      hijriAdjustDays: input.hijriAdjustDays,
    };
    // Compared with the stored row, not the settings in force: a first save equal to the type's
    // default still writes the institute's own choice (MH-4), as the appearance settings do.
    if (!row || row.showHijri !== next.showHijri || row.hijriAdjustDays !== next.hijriAdjustDays) {
      const saved = await this.db.tx.calendarSettings.upsert({
        where: { tenantId },
        create: { tenantId, ...next, updatedById: principal.userId },
        update: { ...next, updatedById: principal.userId },
        select: { id: true },
      });
      await this.audit.record({
        entity: 'calendar_settings',
        entityId: saved.id,
        action: row ? 'UPDATE' : 'CREATE',
        oldValues: { showHijri: before.showHijri, hijriAdjustDays: before.hijriAdjustDays },
        newValues: { ...next },
      });
    }
    const calendar = input.academicYearCalendar;
    if (calendar !== undefined && yearRow?.calendar !== calendar) {
      const saved = await this.db.tx.academicYearSettings.upsert({
        where: { tenantId },
        create: { tenantId, calendar, updatedById: principal.userId },
        update: { calendar, updatedById: principal.userId },
        select: { id: true },
      });
      await this.audit.record({
        entity: 'academic_year_settings',
        entityId: saved.id,
        action: yearRow ? 'UPDATE' : 'CREATE',
        oldValues: { academicYearCalendar: before.academicYearCalendar },
        newValues: { academicYearCalendar: calendar },
      });
    }
    return { ...next, academicYearCalendar: calendar ?? before.academicYearCalendar };
  }

  private async load() {
    const tx = this.db.tx;
    const [tenant, row, yearRow] = await Promise.all([
      tx.tenant.findFirstOrThrow({
        where: { id: this.context.requirePrincipal().tenantId! },
        select: { instituteType: { select: { showHijri: true, academicYearCalendar: true } } },
      }),
      tx.calendarSettings.findFirst({
        select: { id: true, showHijri: true, hijriAdjustDays: true },
      }),
      tx.academicYearSettings.findFirst({ select: { calendar: true } }),
    ]);
    return { type: tenant.instituteType, row, yearRow };
  }
}

/**
 * The settings in force: the saved rows, else the institute type's defaults (the Hijri date, the
 * academic year's calendar) and no adjustment.
 */
export function calendarOf(
  type: { showHijri: boolean; academicYearCalendar: AcademicYearCalendar },
  row: { showHijri: boolean; hijriAdjustDays: number } | null,
  yearRow: { calendar: AcademicYearCalendar } | null,
): CalendarSettings {
  return {
    showHijri: row?.showHijri ?? type.showHijri,
    // The CHECK keeps it to -1..1.
    hijriAdjustDays: (row?.hijriAdjustDays ?? 0) as HijriAdjustDays,
    academicYearCalendar: yearRow?.calendar ?? type.academicYearCalendar,
  };
}

@Controller('setup')
@RequireModule('CORE')
@Roles('OWNER', 'ADMIN')
export class CalendarController {
  constructor(private readonly calendar: CalendarService) {}

  @Get('calendar')
  get(): Promise<CalendarSettings> {
    return this.calendar.get();
  }

  @Put('calendar')
  update(@Body() dto: CalendarSettingsDto): Promise<CalendarSettings> {
    return this.calendar.update(dto);
  }
}
