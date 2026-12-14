import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  addDays,
  dateFromDb,
  dateToDb,
  DIARY_DIGEST_GENERAL,
  DIARY_DIGEST_LATE_MINUTES,
  diaryDigestText,
  diaryVisibleTo,
  inQuietHours,
  localTimeOf,
  type DiaryDigestChild,
  type DiaryEveningAlert,
  type IsoDate,
} from '@jantrik/shared';
import type { DiaryDigestOutcome } from '@jantrik/db';
import type { Redis } from 'ioredis';
import { AttendanceSettingsService } from '../attendance/attendance-settings.service.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { REDIS } from '../redis/redis.constants.js';
import { TenantSmsService } from '../sms/tenant-sms.service.js';
import { Db } from '../tenancy/db.service.js';

/** What the evening SMS may use of the daily cap: 10 % is kept for absent alerts and receipts. */
export const eveningCapOf = (dailyCap: number): number => Math.floor((dailyCap * 9) / 10);

/** The diary's queue: the evening SMS job, every 5 minutes. */
export const DIARY_QUEUE = 'diary';
export const DIARY_EVENING_JOB = 'diary-evening';
/**
 * Institutes whose evening SMS is on: the job visits only these. Added after commit when the
 * setting is saved on (and whenever it or the dashboard warning is read while on, to heal a lost
 * set); removed when it is saved off, or when the job finds the institute closed.
 */
export const DIARY_EVENING_TENANTS_KEY = 'diary:evening-tenants';

/** What one visit did. OFF: the switch is off (the institute leaves the set). */
export type DigestStep =
  | { kind: 'OFF' }
  | { kind: 'NOT_YET' }
  | { kind: 'DONE' }
  | { kind: DiaryDigestOutcome; phones: number; queued: number };

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Subjects in the timetable's order (sort order, then code); the general note last. */
type EntryRow = {
  sectionId: string;
  subject: {
    id: string;
    nameBn: string;
    studyGroupId: string | null;
    isOptional: boolean;
    sortOrder: number;
    code: string;
  } | null;
};
const bySubject = (a: EntryRow, b: EntryRow) => {
  if (!a.subject || !b.subject) return a.subject ? -1 : b.subject ? 1 : 0;
  return a.subject.sortOrder - b.subject.sortOrder || a.subject.code.localeCompare(b.subject.code);
};

/**
 * The evening SMS's run (diary item 11, DI-3b, docs/diary.md → The evening SMS): once a day at
 * the time set, on a working day with live homework, one SMS per primary-guardian phone of the
 * ACTIVE children who see some (siblings in one SMS, whatever their sections), all queued or none
 * within the daily cap less the 10 % reserve. The day's run row is written in the same
 * transaction, so a retried job sends nothing twice. Phones never leave the transaction (no job
 * payload, no log line).
 */
@Injectable()
export class DiaryDigestService implements OnModuleInit {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly settings: AttendanceSettingsService,
    private readonly sms: TenantSmsService,
    private readonly context: RequestContext,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  onModuleInit(): void {
    // A queued evening SMS is dropped before sending once the switch is turned off, once its
    // day is over, or in quiet hours (a backlog, or a worker down overnight): never late at night.
    this.sms.registerRelevanceCheck('DIARY_DIGEST', async ({ localDate }) => {
      const row = await this.db.tx.diarySettings.findFirst({ select: { eveningSms: true } });
      if (row?.eveningSms !== true) return false;
      const tenant = await this.settings.load();
      return localDate === tenant.today && !inQuietHours(this.clock.now(), tenant.timezone);
    });
  }

  /** Lists or unlists an institute for the job (after commit: the caller registers it). */
  async listEvening(tenantId: string, on: boolean): Promise<void> {
    if (on) await this.redis.sadd(DIARY_EVENING_TENANTS_KEY, tenantId);
    else await this.redis.srem(DIARY_EVENING_TENANTS_KEY, tenantId);
  }

  eveningTenants(): Promise<string[]> {
    return this.redis.smembers(DIARY_EVENING_TENANTS_KEY);
  }

  /** One visit of the job, inside the institute's transaction. */
  async run(): Promise<DigestStep> {
    const tx = this.db.tx;
    const setting = await tx.diarySettings.findFirst({
      select: { eveningSms: true, eveningTime: true },
    });
    if (!setting?.eveningSms) return { kind: 'OFF' };
    const tenant = await this.settings.load();
    const now = this.clock.now();
    const at = localTimeOf(now, tenant.timezone).slice(0, 5);
    if (at < setting.eveningTime) return { kind: 'NOT_YET' };
    // One visit at a time per institute; the day's row decides.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('diary-digest:' || (SELECT public.app_current_tenant_id())::text, 0))`;
    const runDate = dateToDb(tenant.today);
    if (await tx.diaryDigestRun.findFirst({ where: { runDate }, select: { id: true } })) {
      return { kind: 'DONE' };
    }
    const record = async (
      outcome: DiaryDigestOutcome,
      counts: { phones?: number; queued?: number; needed?: number; capLeft?: number } = {},
    ): Promise<DigestStep> => {
      await tx.diaryDigestRun.create({
        data: { tenantId: tenant.id, runDate, outcome, ...counts },
        select: { id: true },
      });
      return { kind: outcome, phones: counts.phones ?? 0, queued: counts.queued ?? 0 };
    };
    const late = minutesOf(at) - minutesOf(setting.eveningTime) > DIARY_DIGEST_LATE_MINUTES;
    if (late || inQuietHours(now, tenant.timezone)) return record('EXPIRED');
    const off = await this.settings.nonWorkingDays(tenant.today, tenant.today, tenant.settings);
    if (off[tenant.today]) return record('NOTHING_TO_SEND');
    const texts = await this.texts(tenant.today, tenant.name);
    if (texts.size === 0) return record('NOTHING_TO_SEND');
    const result = await this.sms.queueAll(
      [...texts].map(([phone, body]) => ({
        purpose: 'DIARY_DIGEST' as const,
        phone,
        body,
        dedupeKey: `diary:${phone}:${tenant.today}`,
      })),
      { dailyCap: eveningCapOf(await this.settings.smsDailyCap()), localDate: tenant.today },
    );
    if (result.outcome === 'OVER_CAP') {
      return record('FAILED_OVER_CAP', {
        phones: texts.size,
        needed: result.needed,
        capLeft: result.capLeft,
      });
    }
    return record('SENT', { phones: texts.size, queued: result.queued });
  }

  /**
   * Today's SMS by phone: each ACTIVE child of the current year in a section with live homework
   * today, with the subjects they see (`diaryVisibleTo`), on their primary guardians' phones;
   * siblings on one phone in class, section and roll order.
   */
  private async texts(today: IsoDate, institute: string): Promise<Map<string, string>> {
    const tx = this.db.tx;
    const entries: EntryRow[] = await tx.diaryEntry.findMany({
      where: { entryDate: dateToDb(today), kind: 'HOMEWORK', status: 'LIVE' },
      select: {
        sectionId: true,
        subject: {
          select: {
            id: true,
            nameBn: true,
            studyGroupId: true,
            isOptional: true,
            sortOrder: true,
            code: true,
          },
        },
      },
    });
    if (entries.length === 0) return new Map();
    entries.sort(bySubject);
    const year = await tx.academicYear.findFirst({
      where: { isCurrent: true },
      select: { id: true },
    });
    if (!year) return new Map();
    const enrolments = await tx.enrolment.findMany({
      where: {
        academicYearId: year.id,
        sectionId: { in: [...new Set(entries.map((e) => e.sectionId))] },
        student: { status: 'ACTIVE', deletedAt: null },
      },
      select: {
        studentId: true,
        sectionId: true,
        studyGroupId: true,
        roll: true,
        classLevel: { select: { sortOrder: true } },
        section: { select: { name: true } },
        student: {
          select: {
            nameBn: true,
            nameEn: true,
            guardians: {
              where: { isPrimary: true },
              select: { guardian: { select: { phone: true } } },
            },
          },
        },
      },
    });
    const choices = await tx.studentSubjectChoice.findMany({
      where: { academicYearId: year.id, studentId: { in: enrolments.map((e) => e.studentId) } },
      select: { studentId: true, subjectId: true },
    });
    const chosen = new Map<string, Set<string>>();
    for (const c of choices) {
      chosen.set(c.studentId, (chosen.get(c.studentId) ?? new Set()).add(c.subjectId));
    }
    enrolments.sort(
      (a, b) =>
        a.classLevel.sortOrder - b.classLevel.sortOrder ||
        (a.section?.name ?? '').localeCompare(b.section?.name ?? '') ||
        (a.roll ?? 0) - (b.roll ?? 0),
    );
    const byPhone = new Map<string, DiaryDigestChild[]>();
    for (const e of enrolments) {
      const child = {
        active: true,
        enrolment: {
          sectionId: e.sectionId,
          studyGroupId: e.studyGroupId,
          chosenSubjectIds: chosen.get(e.studentId) ?? new Set<string>(),
        },
      };
      const seen = entries.filter((entry) =>
        diaryVisibleTo(
          { status: 'LIVE', sectionId: entry.sectionId, subject: entry.subject },
          child,
        ),
      );
      if (seen.length === 0) continue;
      const subjects = seen.map((s) => s.subject?.nameBn ?? DIARY_DIGEST_GENERAL);
      const name = e.student.nameBn ?? e.student.nameEn ?? '';
      for (const phone of new Set(e.student.guardians.flatMap((g) => g.guardian.phone ?? []))) {
        const list = byPhone.get(phone) ?? [];
        list.push({ name, subjects });
        byPhone.set(phone, list);
      }
    }
    return new Map(
      [...byPhone].map(([phone, children]) => [phone, diaryDigestText(children, institute)]),
    );
  }

  /**
   * The OWNER/ADMIN dashboard's warning: runs in the last 3 days (today included) that sent
   * nothing because they did not fit the cap or came too late. Asked on every dashboard visit, it
   * also lists the institute for the job again while the switch is on (should Redis lose the set,
   * or the institute have left it while closed).
   */
  async alerts(): Promise<DiaryEveningAlert[]> {
    const { today } = await this.settings.load();
    const setting = await this.db.tx.diarySettings.findFirst({ select: { eveningSms: true } });
    if (setting?.eveningSms) {
      const tenantId = this.context.requireTenantId();
      await this.context.afterCommit(() => this.listEvening(tenantId, true));
    }
    const rows = await this.db.tx.diaryDigestRun.findMany({
      where: {
        outcome: { in: ['FAILED_OVER_CAP', 'EXPIRED'] },
        runDate: { gte: dateToDb(addDays(today, -2)) },
      },
      orderBy: { runDate: 'desc' },
      select: { runDate: true, outcome: true, needed: true, capLeft: true },
    });
    return rows.map((r) => ({
      date: dateFromDb(r.runDate),
      outcome: r.outcome === 'EXPIRED' ? 'EXPIRED' : 'FAILED_OVER_CAP',
      needed: r.needed,
      capLeft: r.capLeft,
    }));
  }
}
