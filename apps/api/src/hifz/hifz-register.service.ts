import { Injectable, NotFoundException } from '@nestjs/common';
import type { HifzShabinaWeek, HifzTilawatRecord } from '@jantrik/db';
import {
  addDays,
  addMonths,
  dateFromDb,
  dateToDb,
  hifzMonthDays,
  hifzMonthSummary,
  hifzShabinaAccess,
  hifzWeekDates,
  hifzWeekEnd,
  hifzWeekStart,
  type HifzMonthLesson,
  type HifzMonthReport,
  type HifzSettings,
  type HifzShabinaCounts,
  type HifzShabinaResponse,
  type HifzTilawatResponse,
  type HifzTilawatSpan,
  type HifzWeek,
  type HifzWeekStudent,
  type IsoDate,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import {
  AttendanceSettingsService,
  type AttendanceTenant,
} from '../attendance/attendance-settings.service.js';
import { AttendanceStatsService } from '../attendance/attendance-stats.service.js';
import { onRegisterOn } from '../attendance/on-register.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';
import { HifzService, type Halaqa } from './hifz.service.js';
import { lessonViews, printHeader, shabinaViews, tilawatViews } from './hifz-views.js';

export interface TilawatInput extends HifzTilawatSpan {
  studentId: string;
  sectionId: string;
  date: IsoDate;
  remark: string | null;
  submissionId: string;
  baseVersion: number | null;
}

export interface ShabinaInput extends HifzShabinaCounts {
  studentId: string;
  sectionId: string;
  weekStart: IsoDate;
  remark: string | null;
  submissionId: string;
  baseVersion: number | null;
}

/** What a teacher writes on a tilawat record; their change is what an UPDATE audits. */
const TILAWAT_FIELDS = ['paraFrom', 'pageFrom', 'paraTo', 'pageTo', 'remark'] as const;
const SHABINA_FIELDS = ['parasSet', 'parasRecited', 'lokma', 'mistakes', 'remark'] as const;

/**
 * The full Hifz register (build program item 5, docs/hifz.md → The register): the daily tilawat
 * and remark, the weekly shabina (Saturday to Friday), the monthly report and the guardian view
 * switch. The halaqa and date rules are the tracker's (HifzService); saves are idempotent per
 * submissionId and refuse a stale baseVersion (409 VERSION_CONFLICT with the current row), as
 * lessons. Rows are never deleted: a cleared tilawat keeps its row.
 */
@Injectable()
export class HifzRegisterService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly access: TenantAccessService,
    private readonly settings: AttendanceSettingsService,
    private readonly stats: AttendanceStatsService,
    private readonly audit: AuditService,
    private readonly hifz: HifzService,
  ) {}

  // ─────────────────────────── The daily tilawat (HR-4) ───────────────────────────

  async saveTilawat(input: TilawatInput): Promise<HifzTilawatResponse> {
    const tx = this.db.tx;
    const tenant = await this.settings.load();
    const caller = await this.hifz.caller();
    const halaqa = await this.hifz.halaqa(input.sectionId);
    await this.hifz.assertTeaches(halaqa.id, caller);
    const access = this.hifz.dateAccess(input.date, tenant, caller);
    if (!access.allowed) throw blocked(access.blockedReason!, tenant.today);
    await this.assertInHalaqa(halaqa, input.studentId, input.date, input.date);

    const date = dateToDb(input.date);
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM hifz_tilawat_records
      WHERE student_id = ${input.studentId}::uuid AND record_date = ${date}::date
      FOR UPDATE`;
    const fields = {
      paraFrom: input.paraFrom,
      pageFrom: input.pageFrom,
      paraTo: input.paraTo,
      pageTo: input.pageTo,
      remark: input.remark,
    };
    const conflict = async (row: HifzTilawatRecord | null, message: string) =>
      apiError(409, 'VERSION_CONFLICT', message, {
        tilawat: row ? (await tilawatViews(tx, [row]))[0] : null,
      });

    if (locked) {
      const current = await tx.hifzTilawatRecord.findUniqueOrThrow({ where: { id: locked.id } });
      if (current.lastSubmissionId === input.submissionId) {
        return this.tilawatAnswer(current, tenant, true);
      }
      if (input.baseVersion !== current.version) {
        throw await conflict(current, 'Someone else changed this tilawat');
      }
      const changed = TILAWAT_FIELDS.filter((k) => current[k] !== fields[k]);
      const updated = await tx.hifzTilawatRecord.update({
        where: { id: current.id },
        data:
          changed.length === 0
            ? { lastSubmissionId: input.submissionId }
            : {
                ...fields,
                recordedById: caller.userId,
                version: { increment: 1 },
                lastSubmissionId: input.submissionId,
              },
      });
      if (changed.length > 0) {
        await this.audit.record({
          entity: 'hifz_tilawat',
          entityId: current.id,
          action: 'UPDATE',
          oldValues: Object.fromEntries(changed.map((k) => [k, current[k]])),
          newValues: {
            ...Object.fromEntries(changed.map((k) => [k, updated[k]])),
            lateEdit: access.lateEdit,
          },
        });
      }
      return this.tilawatAnswer(updated, tenant, false);
    }

    // Rows are never deleted, so a base version without a row is a stale client.
    if (input.baseVersion !== null) throw await conflict(null, 'This tilawat is not saved');
    const [created] = await tx.hifzTilawatRecord.createManyAndReturn({
      data: [
        {
          tenantId: tenant.id,
          studentId: input.studentId,
          sectionId: halaqa.id,
          recordDate: date,
          ...fields,
          recordedById: caller.userId,
          lastSubmissionId: input.submissionId,
        },
      ],
      skipDuplicates: true,
    });
    if (!created) {
      const theirs = await tx.hifzTilawatRecord.findFirst({
        where: { studentId: input.studentId, recordDate: date },
      });
      if (theirs?.lastSubmissionId === input.submissionId) {
        return this.tilawatAnswer(theirs, tenant, true);
      }
      throw await conflict(theirs, 'Someone else just wrote this tilawat');
    }
    await this.audit.record({
      entity: 'hifz_tilawat',
      entityId: created.id,
      action: 'CREATE',
      newValues: {
        studentId: input.studentId,
        sectionId: halaqa.id,
        date: input.date,
        ...fields,
        lateEdit: access.lateEdit,
      },
    });
    return this.tilawatAnswer(created, tenant, false);
  }

  // ─────────────────────────── The week and its shabina (HR-5, HR-6) ───────────────────────────

  /** Saturday to Friday of any week of the halaqa's year: a coming week reads as a blank sheet. */
  async week(sectionId: string, weekOf?: IsoDate): Promise<HifzWeek> {
    const tx = this.db.tx;
    const tenant = await this.settings.load();
    const caller = await this.hifz.caller();
    const halaqa = await this.hifz.halaqa(sectionId);
    await this.hifz.assertTeaches(halaqa.id, caller);
    const weekStart = hifzWeekStart(weekOf ?? tenant.today);
    const weekEnd = hifzWeekEnd(weekStart);
    if (weekEnd < halaqa.yearStart || weekStart > halaqa.yearEnd) {
      throw apiError(422, 'OUTSIDE_YEAR', 'This week is outside the academic year');
    }
    const access = hifzShabinaAccess({
      weekStart,
      today: tenant.today,
      editWindowDays: tenant.settings.editWindowDays,
      isAdmin: caller.isAdmin,
    });
    // Everyone on the register on any day of the week: a leaver stays on the week they left in.
    const roster = await tx.enrolment.findMany({
      where: {
        sectionId: halaqa.id,
        academicYearId: halaqa.academicYearId,
        student: onRegisterOn(weekStart),
      },
      orderBy: [{ roll: { sort: 'asc', nulls: 'last' } }, { student: { studentCode: 'asc' } }],
      select: {
        roll: true,
        student: {
          select: { id: true, studentCode: true, nameBn: true, nameEn: true, leftOn: true },
        },
      },
    });
    const ids = roster.map((e) => e.student.id);
    const span = { gte: dateToDb(weekStart), lte: dateToDb(weekEnd) };
    // The student's entries whichever halaqa heard them (HR-13): one register per student, as on
    // the day screen, so a student who moved halaqa brings this week's earlier days with him.
    const lessons = await lessonViews(
      tx,
      await tx.hifzLesson.findMany({
        where: { studentId: { in: ids }, lessonDate: span, status: 'ACTIVE' },
        orderBy: [{ lessonDate: 'asc' }, { kind: 'asc' }],
      }),
    );
    const tilawat = await tilawatViews(
      tx,
      await tx.hifzTilawatRecord.findMany({
        where: { studentId: { in: ids }, recordDate: span },
        orderBy: { recordDate: 'asc' },
      }),
    );
    const shabina = await shabinaViews(
      tx,
      await tx.hifzShabinaWeek.findMany({
        where: { studentId: { in: ids }, weekStart: dateToDb(weekStart) },
      }),
    );
    return {
      today: tenant.today,
      weekStart,
      weekEnd,
      dates: hifzWeekDates(weekStart),
      section: halaqa.ref,
      canWrite: access.allowed,
      blockedReason: access.blockedReason,
      firstWeek: hifzWeekStart(halaqa.yearStart),
      students: roster.map((e): HifzWeekStudent => ({
        ...e.student,
        leftOn: e.student.leftOn ? dateFromDb(e.student.leftOn) : null,
        roll: e.roll,
        lessons: lessons.filter((l) => l.studentId === e.student.id),
        tilawat: tilawat.filter((t) => t.studentId === e.student.id),
        shabina: shabina.find((w) => w.studentId === e.student.id) ?? null,
      })),
      print: await printHeader(tx, halaqa.id),
    };
  }

  async saveShabina(input: ShabinaInput): Promise<HifzShabinaResponse> {
    const tx = this.db.tx;
    const tenant = await this.settings.load();
    const caller = await this.hifz.caller();
    const halaqa = await this.hifz.halaqa(input.sectionId);
    await this.hifz.assertTeaches(halaqa.id, caller);
    const access = hifzShabinaAccess({
      weekStart: input.weekStart,
      today: tenant.today,
      editWindowDays: tenant.settings.editWindowDays,
      isAdmin: caller.isAdmin,
    });
    if (!access.allowed) throw blocked(access.blockedReason!, tenant.today);
    await this.assertInHalaqa(
      halaqa,
      input.studentId,
      input.weekStart,
      hifzWeekEnd(input.weekStart),
    );

    const weekStart = dateToDb(input.weekStart);
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM hifz_shabina_weeks
      WHERE student_id = ${input.studentId}::uuid AND week_start = ${weekStart}::date
      FOR UPDATE`;
    const fields = {
      parasSet: input.parasSet,
      parasRecited: input.parasRecited,
      lokma: input.lokma,
      mistakes: input.mistakes,
      remark: input.remark,
    };
    const conflict = async (row: HifzShabinaWeek | null, message: string) =>
      apiError(409, 'VERSION_CONFLICT', message, {
        shabina: row ? (await shabinaViews(tx, [row]))[0] : null,
      });

    if (locked) {
      const current = await tx.hifzShabinaWeek.findUniqueOrThrow({ where: { id: locked.id } });
      if (current.lastSubmissionId === input.submissionId) {
        return this.shabinaAnswer(current, tenant, true);
      }
      if (input.baseVersion !== current.version) {
        throw await conflict(current, "Someone else changed this week's shabina");
      }
      const changed = SHABINA_FIELDS.filter((k) => current[k] !== fields[k]);
      const updated = await tx.hifzShabinaWeek.update({
        where: { id: current.id },
        data:
          changed.length === 0
            ? { lastSubmissionId: input.submissionId }
            : {
                ...fields,
                recordedById: caller.userId,
                version: { increment: 1 },
                lastSubmissionId: input.submissionId,
              },
      });
      if (changed.length > 0) {
        await this.audit.record({
          entity: 'hifz_shabina',
          entityId: current.id,
          action: 'UPDATE',
          oldValues: Object.fromEntries(changed.map((k) => [k, current[k]])),
          newValues: {
            ...Object.fromEntries(changed.map((k) => [k, updated[k]])),
            lateEdit: access.lateEdit,
          },
        });
      }
      return this.shabinaAnswer(updated, tenant, false);
    }

    if (input.baseVersion !== null) {
      throw await conflict(null, "This week's shabina is not saved");
    }
    const [created] = await tx.hifzShabinaWeek.createManyAndReturn({
      data: [
        {
          tenantId: tenant.id,
          studentId: input.studentId,
          sectionId: halaqa.id,
          weekStart,
          ...fields,
          recordedById: caller.userId,
          lastSubmissionId: input.submissionId,
        },
      ],
      skipDuplicates: true,
    });
    if (!created) {
      const theirs = await tx.hifzShabinaWeek.findFirst({
        where: { studentId: input.studentId, weekStart },
      });
      if (theirs?.lastSubmissionId === input.submissionId) {
        return this.shabinaAnswer(theirs, tenant, true);
      }
      throw await conflict(theirs, "Someone else just wrote this week's shabina");
    }
    await this.audit.record({
      entity: 'hifz_shabina',
      entityId: created.id,
      action: 'CREATE',
      newValues: {
        studentId: input.studentId,
        sectionId: halaqa.id,
        weekStart: input.weekStart,
        ...fields,
        lateEdit: access.lateEdit,
      },
    });
    return this.shabinaAnswer(created, tenant, false);
  }

  // ─────────────────────────── The monthly report (HR-7, HR-8, HR-12) ───────────────────────────

  /** The student's halaqa teachers and OWNER/ADMIN (as the student's report). */
  async studentMonth(studentId: string, month?: string): Promise<HifzMonthReport> {
    const tenant = await this.settings.load();
    const caller = await this.hifz.caller();
    await this.hifz.assertMayEditStudent(studentId, caller);
    return this.monthReport(studentId, month, tenant);
  }

  /** A guardian's own child, while the madrasa shows Hifz to guardians (HR-10, HR-12). */
  async childMonth(studentId: string, month?: string): Promise<HifzMonthReport> {
    const tenant = await this.settings.load();
    await this.hifz.assertGuardianChild(studentId);
    return this.monthReport(studentId, month, tenant);
  }

  private async monthReport(
    studentId: string,
    monthIn: string | undefined,
    tenant: AttendanceTenant,
  ): Promise<HifzMonthReport> {
    const tx = this.db.tx;
    const student = await tx.student.findFirst({
      where: { id: studentId, deletedAt: null },
      select: { id: true, studentCode: true, nameBn: true, nameEn: true },
    });
    if (!student) throw new NotFoundException('Student not found');
    const year = await tx.academicYear.findFirst({
      where: { isCurrent: true },
      select: { startDate: true, endDate: true },
    });
    if (!year) throw apiError(422, 'NO_CURRENT_YEAR', 'There is no current academic year');
    const month = monthIn ?? tenant.today.slice(0, 7);
    const firstMonth = dateFromDb(year.startDate).slice(0, 7);
    if (month < firstMonth || month > dateFromDb(year.endDate).slice(0, 7)) {
      throw apiError(422, 'OUTSIDE_YEAR', 'This month is outside the academic year');
    }
    const from: IsoDate = `${month}-01`;
    const to = addDays(`${addMonths(month, 1)}-01`, -1);
    const enrolment = await this.hifz.halaqaEnrolment(studentId);

    const lessons = await lessonViews(
      tx,
      await tx.hifzLesson.findMany({
        where: {
          studentId,
          status: 'ACTIVE',
          lessonDate: { gte: dateToDb(from), lte: dateToDb(to) },
        },
        orderBy: [{ lessonDate: 'asc' }, { kind: 'asc' }],
      }),
    );
    const monthLessons: HifzMonthLesson[] = lessons.map((l) => ({
      date: l.date,
      kind: l.kind,
      paraFrom: l.paraFrom,
      pageFrom: l.pageFrom,
      paraTo: l.paraTo,
      pageTo: l.pageTo,
      lines: l.lines,
      quality: l.quality,
      status: l.status,
      mistakes: l.mistakes,
      stumbles: l.stumbles,
      lokma: l.lokma,
    }));
    const tilawat = (
      await tx.hifzTilawatRecord.findMany({
        where: { studentId, recordDate: { gte: dateToDb(from), lte: dateToDb(to) } },
        orderBy: { recordDate: 'asc' },
      })
    ).map((t) => ({
      date: dateFromDb(t.recordDate),
      paraFrom: t.paraFrom,
      pageFrom: t.pageFrom,
      paraTo: t.paraTo,
      pageTo: t.pageTo,
      remark: t.remark,
    }));
    // The weeks whose Friday falls in the month (HR-7).
    const shabina = await shabinaViews(
      tx,
      await tx.hifzShabinaWeek.findMany({
        where: {
          studentId,
          weekStart: { gte: dateToDb(addDays(from, -6)), lte: dateToDb(addDays(to, -6)) },
        },
        orderBy: { weekStart: 'asc' },
      }),
    );
    // Days present from the attendance register (null while ATTENDANCE is off), up to today.
    const modules = await this.access.getEnabledModules(this.context.requirePrincipal().tenantId!);
    const until = to < tenant.today ? to : tenant.today;
    const attendance = modules.includes('ATTENDANCE')
      ? from > until
        ? { present: 0, absent: 0, late: 0, leave: 0 }
        : ((await this.stats.percentByStudent([studentId], from, until)).get(studentId)?.counts ??
          null)
      : null;
    // One query at a time: the request's transaction is one connection.
    const now = await tx.hifzParaStatus.count({ where: { studentId, state: 'MEMORIZED' } });
    const inMonth = await tx.hifzParaStatus.count({
      where: {
        studentId,
        state: 'MEMORIZED',
        memorizedOn: { gte: dateToDb(from), lte: dateToDb(to) },
      },
    });
    return {
      today: tenant.today,
      month,
      firstMonth,
      student: { ...student, roll: enrolment?.roll ?? null },
      section: enrolment?.ref ?? null,
      summary: hifzMonthSummary({ month, lessons: monthLessons, tilawat, shabina, attendance }),
      days: hifzMonthDays({ month, lessons: monthLessons, tilawat }),
      shabina,
      memorized: { now, inMonth },
      print: await printHeader(tx, enrolment?.sectionId ?? null),
    };
  }

  // ─────────────────────────── Settings (HR-10) ───────────────────────────

  async getSettings(): Promise<HifzSettings> {
    return { guardianView: await this.hifz.guardianView() };
  }

  /** OWNER/ADMIN: the guardian view switch. The first change creates the row; changes audited. */
  async setSettings(input: HifzSettings): Promise<HifzSettings> {
    const tx = this.db.tx;
    const caller = await this.hifz.caller();
    const tenantId = this.context.requirePrincipal().tenantId!;
    const [created] = await tx.hifzSettings.createManyAndReturn({
      data: [{ tenantId, guardianView: input.guardianView, updatedById: caller.userId }],
      skipDuplicates: true,
    });
    if (created) {
      await this.audit.record({
        entity: 'hifz_settings',
        entityId: created.id,
        action: 'CREATE',
        newValues: { guardianView: input.guardianView },
      });
      return { guardianView: created.guardianView };
    }
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM hifz_settings WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
    const current = await tx.hifzSettings.findUniqueOrThrow({ where: { id: locked!.id } });
    if (current.guardianView !== input.guardianView) {
      await tx.hifzSettings.update({
        where: { id: current.id },
        data: { guardianView: input.guardianView, updatedById: caller.userId },
      });
      await this.audit.record({
        entity: 'hifz_settings',
        entityId: current.id,
        action: 'UPDATE',
        oldValues: { guardianView: current.guardianView },
        newValues: { guardianView: input.guardianView },
      });
    }
    return { guardianView: input.guardianView };
  }

  // ─────────────────────────── Rules and views ───────────────────────────

  /**
   * The student is in this halaqa, in the halaqa's year, on the register on `from` (a leaver
   * stays on the day or week they left in), and `from`–`to` meets the year (422 NOT_IN_HALAQA).
   */
  private async assertInHalaqa(
    halaqa: Halaqa,
    studentId: string,
    from: IsoDate,
    to: IsoDate,
  ): Promise<void> {
    const enrolled = await this.db.tx.enrolment.findFirst({
      where: {
        sectionId: halaqa.id,
        academicYearId: halaqa.academicYearId,
        studentId,
        student: onRegisterOn(from),
      },
      select: { id: true },
    });
    if (!enrolled || to < halaqa.yearStart || from > halaqa.yearEnd) {
      throw apiError(422, 'NOT_IN_HALAQA', 'This student is not in this halaqa then');
    }
  }

  private async tilawatAnswer(
    row: HifzTilawatRecord,
    tenant: AttendanceTenant,
    replayed: boolean,
  ): Promise<HifzTilawatResponse> {
    return { today: tenant.today, tilawat: (await tilawatViews(this.db.tx, [row]))[0]!, replayed };
  }

  private async shabinaAnswer(
    row: HifzShabinaWeek,
    tenant: AttendanceTenant,
    replayed: boolean,
  ): Promise<HifzShabinaResponse> {
    return { today: tenant.today, shabina: (await shabinaViews(this.db.tx, [row]))[0]!, replayed };
  }
}

/** A refused date or week, as the lessons answer it. */
const blocked = (reason: 'FUTURE_DATE' | 'EDIT_WINDOW_CLOSED', today: IsoDate) =>
  reason === 'FUTURE_DATE'
    ? apiError(422, 'FUTURE_DATE', 'Nothing can be written for a day or week still to come', {
        today,
      })
    : apiError(403, 'EDIT_WINDOW_CLOSED', 'Only an admin can change entries of this date', {
        today,
      });
