import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { DiaryEntry, Prisma } from '@jantrik/db';
import {
  DIARY_DUE_SOON_DAYS,
  DIARY_GENERAL,
  DIARY_GUARDIAN_DAYS,
  DIARY_KINDS,
  DIARY_WEEK_DAYS,
  addDays,
  dateFromDb,
  dateToDb,
  diaryCheckOpen,
  diaryDateAccess,
  diaryDueProblem,
  diaryWritableRange,
  nextWorkingDay,
  type ChildDiary,
  type ChildDiaryEntry,
  type ChildDiaryToday,
  type DiaryCheckCounts,
  type DiaryCheckStatus,
  type DiaryDateRefusal,
  type DiaryDateRules,
  type DiaryDay,
  type DiaryEntryResponse,
  type DiaryEntryView,
  type DiaryImageRef,
  type DiaryKind,
  type DiaryOverview,
  type DiaryPosted,
  type DiaryReadOnly,
  type DiarySectionsResponse,
  type DiarySubjectRef,
  type DiaryEntrySmsDraft,
  type DiaryUnreadCount,
  type DiaryWeek,
  type IsoDate,
  type SectionRef,
} from '@jantrik/shared';
import type { Redis } from 'ioredis';
import {
  AttendanceSettingsService,
  type AttendanceTenant,
} from '../attendance/attendance-settings.service.js';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { FILE_STORE, type FileStore } from '../files/file-store.js';
import { REDIS } from '../redis/redis.constants.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';

export interface DiaryEntryParsed {
  sectionId: string;
  subjectId: string | null;
  date: IsoDate;
  kind: DiaryKind;
  body: string;
  dueOn: IsoDate | null;
  submissionId: string;
  baseVersion: number | null;
}

export interface Caller {
  userId: string;
  isAdmin: boolean;
}

/** What changing an entry's photos needs: adding one (a live entry of an active section and subject) or removing one. */
export type PhotoChange = 'add' | 'remove';

/** What one person may do in one section (HW-3, HW-25). */
interface Who {
  /** OWNER/ADMIN or one of the section's teachers: every subject and the general notes. */
  all: boolean;
  /** The subjects this person teaches in the section (section_subject_teachers). */
  subjects: ReadonlySet<string>;
}

const canRead = (who: Who) => who.all || who.subjects.size > 0;
const canWrite = (who: Who, subjectId: string | null) =>
  who.all || (subjectId !== null && who.subjects.has(subjectId));

const sectionSelect = {
  id: true,
  name: true,
  isActive: true,
  classLevelId: true,
  classLevel: { select: { id: true, nameBn: true, nameEn: true } },
  academicYear: { select: { isCurrent: true, startDate: true, endDate: true } },
} as const;
type SectionRow = Prisma.SectionGetPayload<{ select: typeof sectionSelect }>;

const sectionOrder = [
  { classLevel: { sortOrder: 'asc' } },
  { sortOrder: 'asc' },
  { name: 'asc' },
] as const;

const subjectSelect = {
  id: true,
  nameBn: true,
  nameEn: true,
  nameAr: true,
  isActive: true,
  sortOrder: true,
  code: true,
} as const;
type SubjectRow = Prisma.SubjectGetPayload<{ select: typeof subjectSelect }>;
const subjectOrder = [{ sortOrder: 'asc' }, { code: 'asc' }] as const;

/**
 * Homework and the class diary (build program item 10b, docs/diary.md): one live entry per
 * section, subject (or the section's general note), day and kind. The section's teachers write
 * every subject and the general notes, a subject's teachers of the section that subject,
 * OWNER/ADMIN all (HW-3); all of them read the whole section (HW-25). Saves are idempotent per
 * submissionId and refuse a stale baseVersion (409 VERSION_CONFLICT with the live entry), as the
 * lesson evaluation's; a withdrawal is final and frees the day for a new entry (HW-28). A
 * guardian reads their own ACTIVE child's current-year section only (HW-11, `diaryVisibleTo` in
 * SQL: `visibleWhere`).
 */
@Injectable()
export class DiaryService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly access: TenantAccessService,
    private readonly audit: AuditService,
    private readonly settings: AttendanceSettingsService,
    private readonly clock: Clock,
    @Inject(FILE_STORE) private readonly files: FileStore,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  // ─────────────────────────── Staff: the list and the day ───────────────────────────

  async sections(): Promise<DiarySectionsResponse> {
    const tx = this.db.tx;
    const { today } = await this.settings.load();
    const caller = await this.caller();
    const mine = { userId: caller.userId };
    const sections = await tx.section.findMany({
      where: {
        academicYear: { isCurrent: true },
        isActive: true,
        ...(caller.isAdmin
          ? {}
          : { OR: [{ teachers: { some: mine } }, { subjectTeachers: { some: mine } }] }),
      },
      orderBy: [...sectionOrder],
      select: {
        ...sectionSelect,
        teachers: { where: mine, select: { id: true } },
        subjectTeachers: { where: mine, select: { subjectId: true } },
      },
    });
    const subjects = await tx.subject.findMany({
      where: {
        classLevelId: { in: [...new Set(sections.map((x) => x.classLevelId))] },
        isActive: true,
      },
      orderBy: [...subjectOrder],
      select: { ...subjectSelect, classLevelId: true },
    });
    const posted = await this.posted(
      sections.map((x) => x.id),
      today,
    );
    return {
      today,
      sections: sections.map((x) => {
        const who: Who = {
          all: caller.isAdmin || x.teachers.length > 0,
          subjects: new Set(x.subjectTeachers.map((t) => t.subjectId)),
        };
        return {
          section: refOf(x),
          subjects: subjects
            .filter((sub) => sub.classLevelId === x.classLevelId && canWrite(who, sub.id))
            .map(subjectRef),
          general: who.all,
          posted: posted.get(x.id) ?? {},
        };
      }),
    };
  }

  async day(sectionId: string, date?: IsoDate): Promise<DiaryDay> {
    const tx = this.db.tx;
    const tenant = await this.settings.load();
    const { today } = tenant;
    const caller = await this.caller();
    const section = await this.loadSection(sectionId);
    const who = await this.who(section.id, caller);
    if (!canRead(who)) throw notAssigned();
    const d = date ?? today;
    const rules = this.rules(tenant, section, caller);
    const access = diaryDateAccess(d, rules);
    if (!access.allowed && access.reason !== 'EDIT_WINDOW_CLOSED') {
      throw dateRefusal(access.reason, today);
    }
    const readOnly: DiaryReadOnly | null = !section.isActive
      ? 'SECTION_INACTIVE'
      : access.allowed
        ? null
        : access.reason;
    const rows = await tx.diaryEntry.findMany({
      where: { sectionId: section.id, entryDate: dateToDb(d) },
    });
    const subjects = await tx.subject.findMany({
      where: {
        classLevelId: section.classLevelId,
        OR: [
          { isActive: true },
          { id: { in: rows.flatMap((r) => (r.subjectId ? [r.subjectId] : [])) } },
        ],
      },
      orderBy: [...subjectOrder],
      select: subjectSelect,
    });
    const off = await this.settings.nonWorkingDays(d, addDays(d, 60), tenant.settings);
    const holidays = new Set(
      Object.entries(off).flatMap(([day, x]) => (x.reason === 'HOLIDAY' ? [day] : [])),
    );
    return {
      today,
      date: d,
      section: refOf(section),
      year: rules.year,
      readOnly,
      lateEdit: readOnly === null && access.allowed && access.lateEdit,
      writable: section.isActive ? diaryWritableRange(rules) : null,
      nonWorkingDay: off[d] ?? null,
      nextWorkingDay: nextWorkingDay(d, tenant.settings.weeklyOffDays, holidays),
      subjects: subjects.map((sub) => ({
        ...subjectRef(sub),
        isActive: sub.isActive,
        writable: readOnly === null && sub.isActive && canWrite(who, sub.id),
      })),
      general: readOnly === null && who.all,
      entries: await this.views(rows),
      siblings: readOnly === null ? await this.siblings(section, caller, d) : [],
    };
  }

  /**
   * "Also post to" (HW-6): this person's other current-year active sections of the same class,
   * with the subjects they write there (active ones), that day's posts, and the live entries there
   * of what they write: a copy to a section that has one goes on from its version.
   */
  private async siblings(
    section: SectionRow,
    caller: Caller,
    date: IsoDate,
  ): Promise<DiaryDay['siblings']> {
    const tx = this.db.tx;
    const mine = { userId: caller.userId };
    const others = await tx.section.findMany({
      where: {
        id: { not: section.id },
        classLevelId: section.classLevelId,
        academicYear: { isCurrent: true },
        isActive: true,
        ...(caller.isAdmin
          ? {}
          : { OR: [{ teachers: { some: mine } }, { subjectTeachers: { some: mine } }] }),
      },
      orderBy: [...sectionOrder],
      select: {
        ...sectionSelect,
        teachers: { where: mine, select: { id: true } },
        subjectTeachers: { where: mine, select: { subjectId: true } },
      },
    });
    if (others.length === 0) return [];
    const active = await tx.subject.findMany({
      where: { classLevelId: section.classLevelId, isActive: true },
      orderBy: [...subjectOrder],
      select: { id: true },
    });
    const live = await tx.diaryEntry.findMany({
      where: {
        sectionId: { in: others.map((x) => x.id) },
        entryDate: dateToDb(date),
        status: 'LIVE',
      },
    });
    const posted = postedOf(live);
    const views = await this.views(live);
    return others.map((x) => {
      const who: Who = {
        all: caller.isAdmin || x.teachers.length > 0,
        subjects: new Set(x.subjectTeachers.map((t) => t.subjectId)),
      };
      return {
        section: refOf(x),
        subjectIds: active.filter((sub) => canWrite(who, sub.id)).map((sub) => sub.id),
        general: who.all,
        posted: posted.get(x.id) ?? {},
        entries: views.filter((e) => e.sectionId === x.id && canWrite(who, e.subject?.id ?? null)),
      };
    });
  }

  // ─────────────────────────── Saving and withdrawing ───────────────────────────

  async save(input: DiaryEntryParsed): Promise<DiaryEntryResponse> {
    const tx = this.db.tx;
    const tenant = await this.settings.load();
    const { today } = tenant;
    const caller = await this.caller();
    const section = await this.loadSection(input.sectionId);
    const subject = input.subjectId
      ? await tx.subject.findFirst({
          where: { id: input.subjectId, classLevelId: section.classLevelId },
          select: subjectSelect,
        })
      : null;
    if (input.subjectId && !subject) throw new NotFoundException('Subject not found');
    const who = await this.who(section.id, caller);
    if (!canWrite(who, input.subjectId)) throw notAssigned();
    const key = {
      sectionId: section.id,
      subjectId: input.subjectId,
      entryDate: dateToDb(input.date),
      kind: input.kind,
    };
    // A retry of a request already applied is answered from the row as it is now (also once
    // withdrawn, or once the day's window closed), before any rule that could refuse it.
    const applied = await tx.diaryEntry.findFirst({
      where: { ...key, lastSubmissionId: input.submissionId },
    });
    if (applied) return this.answer(applied, today, true);

    if (!section.isActive) throw apiError(422, 'SECTION_INACTIVE', 'This section is deactivated');
    if (subject && !subject.isActive) {
      throw apiError(422, 'SUBJECT_INACTIVE', 'This subject is deactivated');
    }
    const access = diaryDateAccess(input.date, this.rules(tenant, section, caller));
    if (!access.allowed) throw dateRefusal(access.reason, today);
    const due = diaryDueProblem(input.kind, input.date, input.dueOn);
    if (due) {
      throw apiError(
        422,
        due,
        due === 'DUE_NOT_ALLOWED'
          ? 'Only homework has a due day'
          : 'A due day is from the next day to 30 days after',
      );
    }

    // The key's live entry (if any), locked: two saves of it are applied one after the other. A
    // wait over 5 s answers 409 BUSY (PrismaErrorFilter) rather than holding the request.
    await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM diary_entries
       WHERE section_id = ${section.id}::uuid
         AND subject_id IS NOT DISTINCT FROM ${input.subjectId}::uuid
         AND entry_date = ${key.entryDate}::date AND kind = ${input.kind}::diary_entry_kind
         AND status = 'LIVE'
       FOR NO KEY UPDATE`;

    if (locked) {
      const current = await tx.diaryEntry.findUniqueOrThrow({ where: { id: locked.id } });
      // Its own first copy, committed while this one waited.
      if (current.lastSubmissionId === input.submissionId) {
        return this.answer(current, today, true);
      }
      if (input.baseVersion !== current.version) {
        throw apiError(409, 'VERSION_CONFLICT', 'Someone else changed this entry', {
          entry: (await this.views([current]))[0],
        });
      }
      const dueBefore = current.dueOn ? dateFromDb(current.dueOn) : null;
      if (current.body === input.body && dueBefore === input.dueOn) {
        const same = await tx.diaryEntry.update({
          where: { id: current.id },
          data: { lastSubmissionId: input.submissionId },
        });
        return this.answer(same, today, false);
      }
      const updated = await tx.diaryEntry.update({
        where: { id: current.id },
        data: {
          body: input.body,
          dueOn: input.dueOn ? dateToDb(input.dueOn) : null,
          version: { increment: 1 },
          lastSubmissionId: input.submissionId,
          updatedById: caller.userId,
          editedAt: this.clock.now(),
        },
      });
      await this.audit.record({
        entity: 'diary_entry',
        entityId: current.id,
        action: 'UPDATE',
        // Never the text: its length only (HW-32).
        oldValues: { dueOn: dueBefore, bodyLength: current.body.length },
        newValues: {
          dueOn: input.dueOn,
          bodyLength: input.body.length,
          lateEdit: access.lateEdit,
        },
      });
      return this.answer(updated, today, false);
    }

    if (input.baseVersion !== null) {
      // The client names a version of an entry that is not live (withdrawn, or never saved).
      throw apiError(409, 'VERSION_CONFLICT', 'This entry is not there any more', {
        entry: null,
      });
    }
    // ON CONFLICT DO NOTHING: when another save created it a moment ago, this transaction stays
    // usable and the conflict carries what they saved.
    const [created] = await tx.diaryEntry.createManyAndReturn({
      data: [
        {
          tenantId: this.context.requireTenantId(),
          sectionId: section.id,
          classLevelId: section.classLevelId,
          subjectId: input.subjectId,
          entryDate: key.entryDate,
          kind: input.kind,
          body: input.body,
          dueOn: input.dueOn ? dateToDb(input.dueOn) : null,
          createdById: caller.userId,
          updatedById: caller.userId,
          lastSubmissionId: input.submissionId,
        },
      ],
      skipDuplicates: true,
    });
    if (!created) {
      const theirs = await tx.diaryEntry.findFirst({ where: { ...key, status: 'LIVE' } });
      // A copy of this very request (a retry racing the first): answered from the row.
      if (theirs?.lastSubmissionId === input.submissionId) return this.answer(theirs, today, true);
      throw apiError(409, 'VERSION_CONFLICT', 'Someone else just posted this', {
        entry: theirs ? (await this.views([theirs]))[0] : null,
      });
    }
    await this.audit.record({
      entity: 'diary_entry',
      entityId: created.id,
      action: 'CREATE',
      newValues: {
        sectionId: section.id,
        subjectId: input.subjectId,
        date: input.date,
        kind: input.kind,
        dueOn: input.dueOn,
        bodyLength: input.body.length,
        lateEdit: access.lateEdit,
      },
    });
    return this.answer(created, today, false);
  }

  /**
   * Takes an entry off every guardian's page, with a reason (HW-28): its writers within the day
   * rules; a deactivated section or subject still allows it. Final; a second one changes nothing.
   */
  async withdraw(id: string, reason: string): Promise<DiaryEntryResponse> {
    const tx = this.db.tx;
    const tenant = await this.settings.load();
    const { today } = tenant;
    const caller = await this.caller();
    await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM diary_entries WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    if (!locked) throw new NotFoundException('Entry not found');
    const current = await tx.diaryEntry.findUniqueOrThrow({ where: { id: locked.id } });
    const section = await this.loadSection(current.sectionId);
    const who = await this.who(section.id, caller);
    if (!canWrite(who, current.subjectId)) throw notAssigned();
    if (current.status === 'WITHDRAWN') return this.answer(current, today, true);
    const access = diaryDateAccess(
      dateFromDb(current.entryDate),
      this.rules(tenant, section, caller),
    );
    if (!access.allowed) throw dateRefusal(access.reason, today);
    const updated = await tx.diaryEntry.update({
      where: { id: current.id },
      data: {
        status: 'WITHDRAWN',
        withdrawnAt: this.clock.now(),
        withdrawnById: caller.userId,
        withdrawnReason: reason,
        updatedById: caller.userId,
        version: { increment: 1 },
      },
    });
    await this.audit.record({
      entity: 'diary_entry',
      entityId: current.id,
      action: 'UPDATE',
      oldValues: { status: 'LIVE' },
      newValues: { status: 'WITHDRAWN', reason, lateEdit: access.lateEdit },
    });
    return this.answer(updated, today, false);
  }

  // ─────────────────────────── Staff: the week and the overview ───────────────────────────

  async week(sectionId: string, from?: IsoDate): Promise<DiaryWeek> {
    const tx = this.db.tx;
    const tenant = await this.settings.load();
    const { today } = tenant;
    const caller = await this.caller();
    const section = await this.loadSection(sectionId);
    if (!canRead(await this.who(section.id, caller))) throw notAssigned();
    const start = from ?? addDays(today, -(DIARY_WEEK_DAYS - 1));
    const end = addDays(start, DIARY_WEEK_DAYS - 1);
    const rows = await tx.diaryEntry.findMany({
      where: { sectionId: section.id, entryDate: { gte: dateToDb(start), lte: dateToDb(end) } },
    });
    const views = await this.views(rows);
    const off = await this.settings.nonWorkingDays(start, end, tenant.settings);
    const profile = await tx.instituteProfile.findFirst({ select: { nameBn: true, nameEn: true } });
    return {
      today,
      from: start,
      to: end,
      section: refOf(section),
      institute: {
        name: tenant.name,
        nameBn: profile?.nameBn ?? null,
        nameEn: profile?.nameEn ?? null,
      },
      days: Array.from({ length: DIARY_WEEK_DAYS }, (_, i) => {
        const date = addDays(start, i);
        return {
          date,
          nonWorkingDay: off[date] ?? null,
          entries: views.filter((v) => v.date === date),
        };
      }),
    };
  }

  /**
   * Which classes got nothing on a day (HW-18): every current-year active section, the subjects
   * with a subject teacher and any other subject posted that day, and its general notes.
   */
  async overview(date?: IsoDate): Promise<DiaryOverview> {
    const tx = this.db.tx;
    const tenant = await this.settings.load();
    const { today } = tenant;
    const d = date ?? today;
    if (d > today) throw dateRefusal('FUTURE_DATE', today);
    const sections = await tx.section.findMany({
      where: { academicYear: { isCurrent: true }, isActive: true },
      orderBy: [...sectionOrder],
      select: {
        ...sectionSelect,
        subjectTeachers: { select: { subjectId: true } },
      },
    });
    const rows = await tx.diaryEntry.findMany({
      where: {
        sectionId: { in: sections.map((x) => x.id) },
        entryDate: dateToDb(d),
        status: 'LIVE',
      },
      select: { sectionId: true, subjectId: true, kind: true },
    });
    const subjectIds = new Set([
      ...sections.flatMap((x) => x.subjectTeachers.map((t) => t.subjectId)),
      ...rows.flatMap((r) => (r.subjectId ? [r.subjectId] : [])),
    ]);
    const subjects = await tx.subject.findMany({
      where: { id: { in: [...subjectIds] } },
      orderBy: [...subjectOrder],
      select: subjectSelect,
    });
    const off = await this.settings.nonWorkingDays(d, d, tenant.settings);
    return {
      today,
      date: d,
      nonWorkingDay: off[d] ?? null,
      sections: sections.map((x) => {
        const mine = rows.filter((r) => r.sectionId === x.id);
        const assigned = new Set(x.subjectTeachers.map((t) => t.subjectId));
        const kinds = (subjectId: string | null) =>
          sortKinds(mine.filter((r) => r.subjectId === subjectId).map((r) => r.kind));
        return {
          section: refOf(x),
          hasSubjectTeachers: assigned.size > 0,
          general: kinds(null),
          subjects: subjects
            .filter(
              (sub) =>
                (assigned.has(sub.id) && sub.isActive) || mine.some((r) => r.subjectId === sub.id),
            )
            .map((sub) => ({
              subject: subjectRef(sub),
              assigned: assigned.has(sub.id),
              posted: kinds(sub.id),
            })),
        };
      }),
    };
  }

  // ─────────────────────────── The guardian ───────────────────────────

  /** A guardian's own child only (404 otherwise, so an id reveals nothing). Read only. */
  async childDiary(studentId: string, to?: IsoDate): Promise<ChildDiary> {
    const tx = this.db.tx;
    const { today } = await this.settings.load();
    const child = await this.child(studentId);
    const end = to && to < today ? to : today;
    const start = addDays(end, -(DIARY_GUARDIAN_DAYS - 1));
    if (!child) {
      return { today, from: start, to: end, section: null, days: [], dueSoon: [], notDone: [] };
    }
    const visible = child.where;
    const rows = await tx.diaryEntry.findMany({
      where: { ...visible, entryDate: { gte: dateToDb(start), lte: dateToDb(end) } },
    });
    const due = await tx.diaryEntry.findMany({
      where: {
        ...visible,
        kind: 'HOMEWORK',
        dueOn: { gte: dateToDb(today), lte: dateToDb(addDays(today, DIARY_DUE_SOON_DAYS)) },
      },
    });
    const shown = await this.childViews(rows, studentId);
    const dates = [...new Set(shown.map((v) => v.date))].sort().reverse();
    return {
      today,
      from: start,
      to: end,
      section: child.section,
      days: dates.map((date) => ({ date, entries: shown.filter((v) => v.date === date) })),
      // Soonest first; the same day in the order of the day's entries.
      dueSoon: (await this.childViews(due, studentId)).sort((a, b) =>
        a.dueOn! < b.dueOn! ? -1 : a.dueOn! > b.dueOn! ? 1 : 0,
      ),
      notDone: await this.notDone(studentId, visible, today),
    };
  }

  /** The dashboard line's counts (HW-31): today's entries of each kind the child sees. */
  async childToday(studentId: string): Promise<ChildDiaryToday> {
    const { today } = await this.settings.load();
    const child = await this.child(studentId);
    if (!child) return { today, homework: 0, classwork: 0 };
    const rows = await this.db.tx.diaryEntry.groupBy({
      by: ['kind'],
      where: { ...child.where, entryDate: dateToDb(today) },
      _count: { _all: true },
    });
    const count = (kind: DiaryKind) => rows.find((r) => r.kind === kind)?._count._all ?? 0;
    return { today, homework: count('HOMEWORK'), classwork: count('CLASSWORK') };
  }

  /**
   * Live entries of the guardian's window (the last 7 days to today) that their ACTIVE children
   * see and they have not opened, by child and in all (DI-3c). Cached per person for 2 minutes
   * under the institute's diary version and the person's read version (as the notices' count,
   * P6-I): a count computed before a post or a read is cached under versions nobody reads again.
   */
  async unreadCount(): Promise<DiaryUnreadCount> {
    const { tenantId, userId } = this.context.requirePrincipal();
    const { today } = await this.settings.load();
    const [version, readVersion] = await this.redis.mget(
      diaryVersionKey(tenantId!),
      diaryReadVersionKey(tenantId!, userId),
    );
    const key = `tenant:${tenantId}:user:${userId}:diary:unread:${today}:v${version ?? '0'}:r${readVersion ?? '0'}`;
    const hit = await this.redis.get(key);
    if (hit !== null) return JSON.parse(hit) as DiaryUnreadCount;
    const links = await this.db.tx.studentGuardian.findMany({
      where: { guardian: { userId }, student: { deletedAt: null } },
      select: { studentId: true },
    });
    const children: Record<string, number> = {};
    const all = new Set<string>();
    for (const studentId of [...new Set(links.map((l) => l.studentId))]) {
      const ids = await this.unreadOf(studentId, today, userId);
      children[studentId] = ids.length;
      for (const id of ids) all.add(id);
    }
    const answer = { count: all.size, children };
    await this.redis.set(key, JSON.stringify(answer), 'EX', DIARY_UNREAD_TTL_SEC);
    return answer;
  }

  /**
   * The guardian's page has shown these entries of the child's diary: those of them in the window
   * that the child sees and the guardian has not read are marked read (others are ignored, so a
   * page never marks what it did not show); idempotent; their unread count drops after commit.
   */
  async markRead(studentId: string, shown: readonly string[]): Promise<void> {
    const { tenantId, userId } = this.context.requirePrincipal();
    const { today } = await this.settings.load();
    const wanted = new Set(shown);
    const ids = (await this.unreadOf(studentId, today, userId)).filter((id) => wanted.has(id));
    if (ids.length === 0) return;
    const { count } = await this.db.tx.diaryRead.createMany({
      data: ids.map((entryId) => ({ tenantId: tenantId!, entryId, userId })),
      skipDuplicates: true,
    });
    if (count > 0) {
      await this.context.afterCommit(async () => {
        // The counter outlives the counts it guards (2 minutes) and then expires.
        const key = diaryReadVersionKey(tenantId!, userId);
        await this.redis.multi().incr(key).expire(key, DIARY_READ_VERSION_TTL_SEC).exec();
      });
    }
  }

  /** The ids of the child's visible entries in the window to `today` the person has not read. */
  private async unreadOf(studentId: string, today: IsoDate, userId: string): Promise<string[]> {
    const child = await this.child(studentId);
    if (!child) return [];
    const rows = await this.db.tx.diaryEntry.findMany({
      where: {
        ...child.where,
        entryDate: {
          gte: dateToDb(addDays(today, -(DIARY_GUARDIAN_DAYS - 1))),
          lte: dateToDb(today),
        },
        reads: { none: { userId } },
      },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /**
   * The guardian's child (404 for anyone else's) and what they see: the SQL form of
   * `diaryVisibleTo` (review focus 1). Null when the child is not ACTIVE or has no section this
   * year: nothing to see.
   */
  private async child(
    studentId: string,
  ): Promise<{ section: SectionRef; where: Prisma.DiaryEntryWhereInput } | null> {
    const tx = this.db.tx;
    const userId = this.context.requirePrincipal().userId;
    const link = await tx.studentGuardian.findFirst({
      where: { studentId, guardian: { userId }, student: { deletedAt: null } },
      select: { id: true },
    });
    if (!link) throw new NotFoundException('Child not found');
    const enrolment = await tx.enrolment.findFirst({
      where: {
        studentId,
        academicYear: { isCurrent: true },
        sectionId: { not: null },
        student: { status: 'ACTIVE', deletedAt: null },
      },
      select: {
        academicYearId: true,
        studyGroupId: true,
        section: { select: sectionSelect },
      },
    });
    if (!enrolment?.section) return null;
    const chosen = await tx.studentSubjectChoice.findMany({
      where: { studentId, academicYearId: enrolment.academicYearId },
      select: { subjectId: true },
    });
    const group = enrolment.studyGroupId;
    return {
      section: refOf(enrolment.section),
      where: {
        sectionId: enrolment.section.id,
        status: 'LIVE',
        OR: [
          { subjectId: null },
          {
            subject: {
              AND: [
                group
                  ? { OR: [{ studyGroupId: null }, { studyGroupId: group }] }
                  : { studyGroupId: null },
                { OR: [{ isOptional: false }, { id: { in: chosen.map((c) => c.subjectId) } }] },
              ],
            },
          },
        ],
      },
    };
  }

  // ─────────────────────────── For the photos (DiaryImagesService) ───────────────────────────

  /**
   * Locks these entries (in id order, so two requests never wait on each other) and checks that
   * the caller may change their photos now: 404 for an unknown one, then as an edit of the text
   * (the writers, the day rules); adding needs a live entry of an active section and subject
   * (409 ENTRY_WITHDRAWN, 422), removing works on a withdrawn entry too.
   */
  async lockForPhotos(
    ids: readonly string[],
    change: PhotoChange,
  ): Promise<{ entries: Map<string, DiaryEntry>; caller: Caller; today: IsoDate }> {
    const tx = this.db.tx;
    const tenant = await this.settings.load();
    const caller = await this.caller();
    const sorted = [...new Set(ids)].sort();
    await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM diary_entries WHERE id = ANY(${sorted}::uuid[])
       ORDER BY id FOR NO KEY UPDATE`;
    if (locked.length !== sorted.length) throw new NotFoundException('Entry not found');
    const rows = await tx.diaryEntry.findMany({ where: { id: { in: sorted } } });
    const sections = new Map<string, SectionRow>();
    for (const row of rows) {
      const section = sections.get(row.sectionId) ?? (await this.loadSection(row.sectionId));
      sections.set(section.id, section);
      if (!canWrite(await this.who(section.id, caller), row.subjectId)) throw notAssigned();
      if (change === 'add') {
        if (row.status !== 'LIVE') {
          throw apiError(409, 'ENTRY_WITHDRAWN', 'This entry was withdrawn');
        }
        if (!section.isActive) {
          throw apiError(422, 'SECTION_INACTIVE', 'This section is deactivated');
        }
        if (row.subjectId) {
          const subject = await tx.subject.findUnique({
            where: { id: row.subjectId },
            select: { isActive: true },
          });
          if (!subject?.isActive) {
            throw apiError(422, 'SUBJECT_INACTIVE', 'This subject is deactivated');
          }
        }
      }
      const access = diaryDateAccess(
        dateFromDb(row.entryDate),
        this.rules(tenant, section, caller),
      );
      if (!access.allowed) throw dateRefusal(access.reason, tenant.today);
    }
    return { entries: new Map(rows.map((r) => [r.id, r])), caller, today: tenant.today };
  }

  /** Staff reading a photo: an entry of a section they read (404, 403). */
  async assertReadable(id: string): Promise<void> {
    const row = await this.db.tx.diaryEntry.findUnique({
      where: { id },
      select: { sectionId: true },
    });
    if (!row) throw new NotFoundException('Entry not found');
    await this.loadSection(row.sectionId); // the current year only, as the day and week screens
    if (!canRead(await this.who(row.sectionId, await this.caller()))) throw notAssigned();
  }

  /**
   * One live entry as a broadcast's starting point (DI-3d, HW-14): OWNER/ADMIN only (the route),
   * an entry of the current year's sections; a withdrawn one is 409 ENTRY_WITHDRAWN.
   */
  async smsDraft(id: string): Promise<DiaryEntrySmsDraft> {
    const entry = await this.db.tx.diaryEntry.findUnique({ where: { id } });
    if (!entry) throw new NotFoundException('Entry not found');
    const section = await this.loadSection(entry.sectionId);
    if (entry.status !== 'LIVE') {
      throw apiError(409, 'ENTRY_WITHDRAWN', 'A withdrawn entry is not sent');
    }
    const subject = entry.subjectId ? (await this.subjectsOf([entry])).get(entry.subjectId) : null;
    return {
      id: entry.id,
      classLevelId: section.classLevelId,
      sectionId: section.id,
      section: refOf(section),
      subject: subject ? subjectRef(subject) : null,
      date: dateFromDb(entry.entryDate),
      kind: entry.kind,
      body: entry.body,
    };
  }

  /** A guardian reading a photo: an entry their own child sees now (404 otherwise). */
  async assertChildSees(studentId: string, entryId: string): Promise<void> {
    const child = await this.child(studentId);
    const row = child
      ? await this.db.tx.diaryEntry.findFirst({
          where: { AND: [{ id: entryId }, child.where] },
          select: { id: true },
        })
      : null;
    if (!row) throw new NotFoundException('Entry not found');
  }

  /**
   * For a homework's check sheet (DiaryChecksService): the entry (404; 422 NOT_HOMEWORK), read by
   * the section's readers (403), and why this person may not save it now (null: they may): not
   * its writer, withdrawn, or past the check window (`diaryCheckOpen`). `lock`: the entry's row is
   * locked, so two saves of its sheet are applied one after the other.
   */
  async forCheck(
    id: string,
    lock: boolean,
  ): Promise<{
    entry: DiaryEntry;
    today: IsoDate;
    why: 'NOT_ASSIGNED' | 'ENTRY_WITHDRAWN' | 'CHECK_CLOSED' | null;
  }> {
    const tx = this.db.tx;
    const tenant = await this.settings.load();
    const caller = await this.caller();
    if (lock) {
      await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
      await tx.$queryRaw`SELECT id FROM diary_entries WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    }
    const entry = await tx.diaryEntry.findUnique({ where: { id } });
    if (!entry) throw new NotFoundException('Entry not found');
    if (entry.kind !== 'HOMEWORK') {
      throw apiError(422, 'NOT_HOMEWORK', 'Only homework is checked');
    }
    const section = await this.loadSection(entry.sectionId);
    const who = await this.who(section.id, caller);
    if (!canRead(who)) throw notAssigned();
    const date = dateFromDb(entry.entryDate);
    const dueOn = entry.dueOn ? dateFromDb(entry.dueOn) : null;
    const open = diaryCheckOpen(
      {
        date,
        dueOn,
        nextWorkingDay:
          dueOn || caller.isAdmin ? date : await this.nextWorkingDayAfter(date, tenant.settings),
      },
      {
        today: tenant.today,
        editWindowDays: tenant.settings.editWindowDays,
        isAdmin: caller.isAdmin,
      },
    );
    const why = !canWrite(who, entry.subjectId)
      ? 'NOT_ASSIGNED'
      : entry.status !== 'LIVE'
        ? 'ENTRY_WITHDRAWN'
        : !open
          ? 'CHECK_CLOSED'
          : null;
    return { entry, today: tenant.today, why };
  }

  /** The first working day after `date`: weekly off days and holidays skipped (the due-day rule). */
  private async nextWorkingDayAfter(
    date: IsoDate,
    settings: Parameters<AttendanceSettingsService['nonWorkingDays']>[2],
  ): Promise<IsoDate> {
    const off = await this.settings.nonWorkingDays(date, addDays(date, 60), settings);
    const holidays = new Set(
      Object.entries(off).flatMap(([day, x]) => (x.reason === 'HOLIDAY' ? [day] : [])),
    );
    return nextWorkingDay(date, settings.weeklyOffDays, holidays);
  }

  /** Staff views of these entries, with today, as the entry routes answer. */
  async entryAnswer(row: DiaryEntry, today: IsoDate, replayed: boolean) {
    return this.answer(row, today, replayed);
  }

  async entryViews(rows: DiaryEntry[]): Promise<DiaryEntryView[]> {
    return this.views(rows);
  }

  // ─────────────────────────── Rules ───────────────────────────

  private async caller(): Promise<Caller> {
    const p = this.context.requirePrincipal();
    const roles = await this.access.getRoles(p.tenantId!, p.userId);
    return { userId: p.userId, isAdmin: roles.includes('OWNER') || roles.includes('ADMIN') };
  }

  private rules(tenant: AttendanceTenant, section: SectionRow, caller: Caller): DiaryDateRules {
    return {
      today: tenant.today,
      year: {
        start: dateFromDb(section.academicYear.startDate),
        end: dateFromDb(section.academicYear.endDate),
      },
      editWindowDays: tenant.settings.editWindowDays,
      isAdmin: caller.isAdmin,
    };
  }

  /** A section of this institute (404) in the current year (422). */
  private async loadSection(id: string): Promise<SectionRow> {
    const section = await this.db.tx.section.findUnique({ where: { id }, select: sectionSelect });
    if (!section) throw new NotFoundException('Section not found');
    if (!section.academicYear.isCurrent) {
      throw apiError(422, 'SECTION_NOT_CURRENT', 'This section is not in the current year');
    }
    return section;
  }

  private async who(sectionId: string, caller: Caller): Promise<Who> {
    if (caller.isAdmin) return { all: true, subjects: new Set() };
    const tx = this.db.tx;
    const where = { sectionId, userId: caller.userId };
    if (await tx.sectionTeacher.findFirst({ where, select: { id: true } })) {
      return { all: true, subjects: new Set() };
    }
    const rows = await tx.sectionSubjectTeacher.findMany({ where, select: { subjectId: true } });
    return { all: false, subjects: new Set(rows.map((r) => r.subjectId)) };
  }

  /** Live entries of these sections on a day: section → subject id (or "general") → kinds. */
  private async posted(sectionIds: string[], date: IsoDate): Promise<Map<string, DiaryPosted>> {
    const rows = await this.db.tx.diaryEntry.findMany({
      where: { sectionId: { in: sectionIds }, entryDate: dateToDb(date), status: 'LIVE' },
      select: { sectionId: true, subjectId: true, kind: true },
    });
    return postedOf(rows);
  }

  // ─────────────────────────── Views ───────────────────────────

  private async answer(
    row: DiaryEntry,
    today: IsoDate,
    replayed: boolean,
  ): Promise<DiaryEntryResponse> {
    // A post, an edit or a withdrawal: every guardian's cached unread count is stale (DI-3c).
    if (!replayed) {
      const tenantId = this.context.requireTenantId();
      await this.context.afterCommit(() => this.redis.incr(diaryVersionKey(tenantId)));
    }
    return { today, entry: (await this.views([row]))[0]!, replayed };
  }

  /** Staff views, general notes first, then by subject, kind and when posted. */
  private async views(rows: DiaryEntry[]): Promise<DiaryEntryView[]> {
    const tx = this.db.tx;
    const subjects = await this.subjectsOf(rows);
    const images = await this.imagesOf(rows);
    const checks = await this.checksOf(rows);
    const names = await staffNames(tx, [
      ...new Set(
        rows.flatMap((r) => [
          r.createdById,
          r.updatedById,
          ...(r.withdrawnById ? [r.withdrawnById] : []),
        ]),
      ),
    ]);
    return sortRows(rows, subjects).map((r) => ({
      id: r.id,
      sectionId: r.sectionId,
      subject: r.subjectId ? subjectRef(subjects.get(r.subjectId)!) : null,
      date: dateFromDb(r.entryDate),
      kind: r.kind,
      body: r.body,
      dueOn: r.dueOn ? dateFromDb(r.dueOn) : null,
      status: r.status,
      author: staffRef(names, r.createdById),
      savedBy: staffRef(names, r.updatedById),
      editedAt: r.editedAt?.toISOString() ?? null,
      withdrawn:
        r.status === 'WITHDRAWN' && r.withdrawnAt && r.withdrawnById
          ? {
              at: r.withdrawnAt.toISOString(),
              by: staffRef(names, r.withdrawnById),
              reason: r.withdrawnReason ?? '',
            }
          : null,
      images: images.get(r.id) ?? [],
      checks: checks.get(r.id) ?? null,
      version: r.version,
      submissionId: r.lastSubmissionId,
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  /**
   * A guardian's views: no staff ids, versions or submission ids (HW-20); the author, and who
   * changed the text last when not the author (HW-35).
   */
  private async childViews(rows: DiaryEntry[], studentId: string): Promise<ChildDiaryEntry[]> {
    const subjects = await this.subjectsOf(rows);
    const images = await this.imagesOf(rows);
    const homework = rows.filter((r) => r.kind === 'HOMEWORK').map((r) => r.id);
    const checks = new Map(
      homework.length === 0
        ? []
        : (
            await this.db.tx.diaryCheck.findMany({
              where: { studentId, sheet: { entryId: { in: homework } } },
              select: { status: true, note: true, sheet: { select: { entryId: true } } },
            })
          ).map((c) => [c.sheet.entryId, { status: c.status, note: c.note }] as const),
    );
    const editor = (r: DiaryEntry) =>
      r.editedAt && r.updatedById !== r.createdById ? r.updatedById : null;
    const names = await staffNames(this.db.tx, [
      ...new Set(rows.flatMap((r) => [r.createdById, ...(editor(r) ? [r.updatedById] : [])])),
    ]);
    const person = (id: string | null) => {
      const n = id ? names.get(id) : undefined;
      return n ? { name: n.name, nameBn: n.nameBn } : null;
    };
    return sortRows(rows, subjects).map((r) => {
      const teacher = names.get(r.createdById);
      return {
        id: r.id,
        subject: r.subjectId ? subjectRef(subjects.get(r.subjectId)!) : null,
        date: dateFromDb(r.entryDate),
        kind: r.kind,
        body: r.body,
        dueOn: r.dueOn ? dateFromDb(r.dueOn) : null,
        teacher: teacher ? { name: teacher.name, nameBn: teacher.nameBn } : null,
        editedAt: r.editedAt?.toISOString() ?? null,
        editedBy: person(editor(r)),
        images: images.get(r.id) ?? [],
        check: checks.get(r.id) ?? null,
      };
    });
  }

  /** Each entry's photos by position (the files' sizes from the FileStore, never their bytes). */
  private async imagesOf(rows: DiaryEntry[]): Promise<Map<string, DiaryImageRef[]>> {
    if (rows.length === 0) return new Map();
    const images = await this.db.tx.diaryEntryImage.findMany({
      where: { entryId: { in: rows.map((r) => r.id) } },
      orderBy: { position: 'asc' },
      select: { entryId: true, position: true, fileId: true },
    });
    if (images.length === 0) return new Map();
    const metas = new Map(
      (await this.files.metaMany(images.map((i) => i.fileId))).map((m) => [m.id, m]),
    );
    const out = new Map<string, DiaryImageRef[]>();
    for (const i of images) {
      const meta = metas.get(i.fileId);
      if (!meta) continue;
      const list = out.get(i.entryId) ?? [];
      list.push({ position: i.position, id: meta.id, width: meta.width, height: meta.height });
      out.set(i.entryId, list);
    }
    return out;
  }

  /** Each checked homework's counts by status (DI-2). */
  private async checksOf(rows: DiaryEntry[]): Promise<Map<string, DiaryCheckCounts>> {
    const tx = this.db.tx;
    const homework = rows.filter((r) => r.kind === 'HOMEWORK').map((r) => r.id);
    if (homework.length === 0) return new Map();
    const sheets = await tx.diaryCheckSheet.findMany({
      where: { entryId: { in: homework } },
      select: { id: true, entryId: true },
    });
    if (sheets.length === 0) return new Map();
    const groups = await tx.diaryCheck.groupBy({
      by: ['sheetId', 'status'],
      where: { sheetId: { in: sheets.map((s) => s.id) } },
      _count: { _all: true },
    });
    const out = new Map<string, DiaryCheckCounts>();
    for (const s of sheets) {
      const counts: DiaryCheckCounts = { DONE: 0, PARTLY: 0, NOT_DONE: 0, EXCUSED: 0 };
      for (const g of groups) {
        if (g.sheetId === s.id) counts[g.status as DiaryCheckStatus] = g._count._all;
      }
      out.set(s.entryId, counts);
    }
    return out;
  }

  /** The child's homework checked "not done" this month (to today), by subject, most first. */
  private async notDone(
    studentId: string,
    visible: Prisma.DiaryEntryWhereInput,
    today: IsoDate,
  ): Promise<ChildDiary['notDone']> {
    const tx = this.db.tx;
    const rows = await tx.diaryCheck.findMany({
      where: {
        studentId,
        status: 'NOT_DONE',
        sheet: {
          entry: {
            AND: [
              visible,
              {
                entryDate: {
                  gte: dateToDb(`${today.slice(0, 8)}01` as IsoDate),
                  lte: dateToDb(today),
                },
              },
            ],
          },
        },
      },
      select: { sheet: { select: { entry: { select: { subjectId: true } } } } },
    });
    const counts = new Map<string | null, number>();
    for (const r of rows) {
      const key = r.sheet.entry.subjectId;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const ids = [...counts.keys()].filter((k): k is string => k !== null);
    const subjects = new Map(
      ids.length === 0
        ? []
        : (await tx.subject.findMany({ where: { id: { in: ids } }, select: subjectSelect })).map(
            (s) => [s.id, s] as const,
          ),
    );
    return [...counts]
      .map(([id, count]) => ({ subject: id ? subjectRef(subjects.get(id)!) : null, count }))
      .sort((a, b) => b.count - a.count);
  }

  private async subjectsOf(rows: DiaryEntry[]): Promise<Map<string, SubjectRow>> {
    const ids = [...new Set(rows.flatMap((r) => (r.subjectId ? [r.subjectId] : [])))];
    if (ids.length === 0) return new Map();
    const subjects = await this.db.tx.subject.findMany({
      where: { id: { in: ids } },
      select: subjectSelect,
    });
    return new Map(subjects.map((s) => [s.id, s]));
  }
}

/** The institute's diary version, bumped after every post, edit and withdrawal (DI-3c). */
export const diaryVersionKey = (tenantId: string) => `tenant:${tenantId}:diary:ver`;
/** The person's diary read version, bumped after their reads commit. */
export const diaryReadVersionKey = (tenantId: string, userId: string) =>
  `tenant:${tenantId}:user:${userId}:diary:readver`;
/** The unread count is cached this long per person; the read version outlives it. */
const DIARY_UNREAD_TTL_SEC = 120;
const DIARY_READ_VERSION_TTL_SEC = 3600;

const notAssigned = () => apiError(403, 'NOT_ASSIGNED', 'You do not teach this in this section');

function dateRefusal(reason: DiaryDateRefusal, today: IsoDate) {
  switch (reason) {
    case 'EDIT_WINDOW_CLOSED':
      return apiError(403, 'EDIT_WINDOW_CLOSED', 'Only an admin can change the diary of this day', {
        today,
      });
    case 'FUTURE_DATE':
      return apiError(422, 'FUTURE_DATE', 'The diary cannot be written for a future day', {
        today,
      });
    case 'OUTSIDE_YEAR':
      return apiError(422, 'OUTSIDE_YEAR', 'This day is outside the academic year', { today });
  }
}

const sortKinds = (kinds: DiaryKind[]): DiaryKind[] => DIARY_KINDS.filter((k) => kinds.includes(k));

/** Each section's posted kinds by subject id (or "general"). */
function postedOf(
  rows: { sectionId: string; subjectId: string | null; kind: DiaryKind }[],
): Map<string, DiaryPosted> {
  const out = new Map<string, DiaryPosted>();
  for (const r of rows) {
    const posted = out.get(r.sectionId) ?? {};
    const key = r.subjectId ?? DIARY_GENERAL;
    posted[key] = sortKinds([...(posted[key] ?? []), r.kind]);
    out.set(r.sectionId, posted);
  }
  return out;
}

/** Newest day first is the caller's business; within a day: general notes, subjects, kinds. */
function sortRows(rows: DiaryEntry[], subjects: Map<string, SubjectRow>): DiaryEntry[] {
  const rank = (r: DiaryEntry) =>
    r.subjectId ? (subjects.get(r.subjectId)?.sortOrder ?? 0) + 1 : 0;
  return [...rows].sort(
    (a, b) =>
      (a.entryDate < b.entryDate ? -1 : a.entryDate > b.entryDate ? 1 : 0) ||
      rank(a) - rank(b) ||
      (subjects.get(a.subjectId ?? '')?.code ?? '').localeCompare(
        subjects.get(b.subjectId ?? '')?.code ?? '',
      ) ||
      DIARY_KINDS.indexOf(a.kind) - DIARY_KINDS.indexOf(b.kind) ||
      a.createdAt.getTime() - b.createdAt.getTime(),
  );
}

const subjectRef = (s: {
  id: string;
  nameBn: string;
  nameEn: string;
  nameAr: string | null;
}): DiarySubjectRef => ({ id: s.id, nameBn: s.nameBn, nameEn: s.nameEn, nameAr: s.nameAr });

const refOf = (s: {
  id: string;
  name: string;
  classLevel: { id: string; nameBn: string; nameEn: string };
}): SectionRef => ({
  id: s.id,
  name: s.name,
  classLevel: { id: s.classLevel.id, nameBn: s.classLevel.nameBn, nameEn: s.classLevel.nameEn },
});
