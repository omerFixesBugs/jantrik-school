import { Injectable, NotFoundException } from '@nestjs/common';
import type { HifzLesson, HifzParaStatus } from '@jantrik/db';
import {
  HIFZ_AMUKHTA_OVERDUE_DAYS,
  HIFZ_LESSON_KINDS,
  HIFZ_RECENT_DAYS,
  HIFZ_PACE_DAYS,
  addDays,
  dateFromDb,
  dateToDb,
  hifzPace,
  hifzParaMap,
  hifzProjection,
  hifzSummary,
  type HifzDay,
  type HifzDayStudent,
  type HifzHalaqasResponse,
  type HifzLessonFact,
  type HifzLessonKind,
  type HifzLessonResponse,
  type HifzLessonView,
  type HifzOverview,
  type HifzParaState,
  type HifzQuality,
  type HifzStudentRef,
  type HifzStudentReport,
  type IsoDate,
  type SectionRef,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { onRegisterOn } from '../attendance/on-register.js';
import {
  AttendanceSettingsService,
  type AttendanceTenant,
} from '../attendance/attendance-settings.service.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';

export interface LessonInput {
  studentId: string;
  sectionId: string;
  date: IsoDate;
  kind: HifzLessonKind;
  paraFrom: number;
  pageFrom: number | null;
  paraTo: number;
  pageTo: number | null;
  lines: number | null;
  quality: HifzQuality;
  mistakes: number;
  stumbles: number;
  note: string | null;
  completesPara: boolean;
  submissionId: string;
  baseVersion: number | null;
}

export interface ParaInput {
  state: HifzParaState;
  weak: boolean;
  memorizedOn: IsoDate | null;
}

interface Caller {
  userId: string;
  isAdmin: boolean;
}

interface Halaqa {
  id: string;
  academicYearId: string;
  yearStart: IsoDate;
  yearEnd: IsoDate;
  ref: SectionRef;
}

/** The fields a teacher writes; their change is what an UPDATE audits. */
const LESSON_FIELDS = [
  'paraFrom',
  'pageFrom',
  'paraTo',
  'pageTo',
  'lines',
  'quality',
  'mistakes',
  'stumbles',
  'note',
  'completesPara',
] as const;

const sectionSelect = {
  id: true,
  name: true,
  academicYearId: true,
  classLevel: { select: { id: true, nameBn: true, nameEn: true, tracksHifz: true } },
  academicYear: { select: { isCurrent: true, startDate: true, endDate: true } },
} as const;

/**
 * The Hifz tracker (docs/hifz.md). A halaqa is a current-year section of a class with
 * tracks_hifz; its teachers (section_teachers) hear and write its lessons, OWNER/ADMIN any.
 * Saves are idempotent per submissionId and refuse a stale baseVersion (409 VERSION_CONFLICT with
 * the current lesson), like attendance registers. Lock order: the lesson row first, then the
 * student's para rows in para order.
 */
@Injectable()
export class HifzService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly access: TenantAccessService,
    private readonly settings: AttendanceSettingsService,
    private readonly audit: AuditService,
  ) {}

  // ─────────────────────────── Halaqas and the day ───────────────────────────

  async halaqas(): Promise<HifzHalaqasResponse> {
    const tenant = await this.settings.load();
    const caller = await this.caller();
    const sections = await this.db.tx.section.findMany({
      where: {
        academicYear: { isCurrent: true },
        classLevel: { tracksHifz: true },
        ...(caller.isAdmin ? {} : { teachers: { some: { userId: caller.userId } } }),
      },
      orderBy: [{ classLevel: { sortOrder: 'asc' } }, { sortOrder: 'asc' }, { name: 'asc' }],
      select: {
        ...sectionSelect,
        _count: { select: { enrolments: { where: { student: onRegisterOn(tenant.today) } } } },
      },
    });
    const heard = await this.db.tx.hifzLesson.groupBy({
      by: ['sectionId', 'kind'],
      where: {
        sectionId: { in: sections.map((x) => x.id) },
        lessonDate: dateToDb(tenant.today),
        status: 'ACTIVE',
      },
      _count: { _all: true },
    });
    return {
      today: tenant.today,
      halaqas: sections.map((x) => ({
        section: refOf(x),
        studentCount: x._count.enrolments,
        heardToday: Object.fromEntries(
          HIFZ_LESSON_KINDS.map((k) => [
            k,
            heard.find((g) => g.sectionId === x.id && g.kind === k)?._count._all ?? 0,
          ]),
        ) as Record<HifzLessonKind, number>,
      })),
    };
  }

  async day(sectionId: string, date?: IsoDate): Promise<HifzDay> {
    const tenant = await this.settings.load();
    const caller = await this.caller();
    const halaqa = await this.halaqa(sectionId);
    await this.assertTeaches(halaqa.id, caller);
    const day = date ?? tenant.today;
    const access = this.dateAccess(day, tenant, caller);
    const roster = await this.db.tx.enrolment.findMany({
      where: {
        sectionId: halaqa.id,
        academicYearId: halaqa.academicYearId,
        student: onRegisterOn(day),
      },
      orderBy: [{ roll: { sort: 'asc', nulls: 'last' } }, { student: { studentCode: 'asc' } }],
      select: {
        roll: true,
        student: { select: { id: true, studentCode: true, nameBn: true, nameEn: true } },
      },
    });
    const ids = roster.map((e) => e.student.id);
    const lessons = await this.db.tx.hifzLesson.findMany({
      where: { studentId: { in: ids }, lessonDate: dateToDb(day), status: 'ACTIVE' },
    });
    const views = await this.views(lessons);
    // Each kind's last lesson before the day: the screen's prefill.
    const last =
      ids.length === 0
        ? []
        : await this.db.tx.$queryRaw<
            {
              student_id: string;
              kind: HifzLessonKind;
              lesson_date: Date;
              para_from: number;
              page_from: number | null;
              para_to: number;
              page_to: number | null;
              lines: number | null;
            }[]
          >`
            SELECT DISTINCT ON (student_id, kind) student_id::text, kind, lesson_date, para_from,
                   page_from, para_to, page_to, lines
            FROM hifz_lessons
            WHERE student_id = ANY(${ids}::uuid[]) AND lesson_date < ${dateToDb(day)}::date
              AND status = 'ACTIVE'
            ORDER BY student_id, kind, lesson_date DESC`;
    const memorized = await this.db.tx.hifzParaStatus.groupBy({
      by: ['studentId'],
      where: { studentId: { in: ids }, state: 'MEMORIZED' },
      _count: { _all: true },
    });
    return {
      today: tenant.today,
      date: day,
      section: halaqa.ref,
      canWrite: access.allowed,
      blockedReason: access.blockedReason,
      students: roster.map((e): HifzDayStudent => {
        const id = e.student.id;
        return {
          ...e.student,
          roll: e.roll,
          lessons: Object.fromEntries(
            views.filter((v) => v.studentId === id).map((v) => [v.kind, v]),
          ),
          last: Object.fromEntries(
            last
              .filter((l) => l.student_id === id)
              .map((l) => [
                l.kind,
                {
                  date: dateFromDb(l.lesson_date),
                  paraFrom: l.para_from,
                  pageFrom: l.page_from,
                  paraTo: l.para_to,
                  pageTo: l.page_to,
                  lines: l.lines,
                },
              ]),
          ),
          memorizedParas: memorized.find((m) => m.studentId === id)?._count._all ?? 0,
        };
      }),
    };
  }

  // ─────────────────────────── Saving and voiding ───────────────────────────

  async save(input: LessonInput): Promise<HifzLessonResponse> {
    const tx = this.db.tx;
    const tenant = await this.settings.load();
    const caller = await this.caller();
    const halaqa = await this.halaqa(input.sectionId);
    await this.assertTeaches(halaqa.id, caller);
    const access = this.dateAccess(input.date, tenant, caller);
    if (!access.allowed) {
      throw access.blockedReason === 'FUTURE_DATE'
        ? apiError(422, 'FUTURE_DATE', 'A lesson cannot be heard on a future date', {
            today: tenant.today,
          })
        : apiError(403, 'EDIT_WINDOW_CLOSED', 'Only an admin can change lessons of this date', {
            today: tenant.today,
          });
    }
    // The student is in this halaqa that day, in the halaqa's year.
    const enrolled = await tx.enrolment.findFirst({
      where: {
        sectionId: halaqa.id,
        academicYearId: halaqa.academicYearId,
        studentId: input.studentId,
        student: onRegisterOn(input.date),
      },
      select: { id: true },
    });
    if (!enrolled || input.date < halaqa.yearStart || input.date > halaqa.yearEnd) {
      throw apiError(422, 'NOT_IN_HALAQA', 'This student is not in this halaqa on that day');
    }

    const date = dateToDb(input.date);
    // The live lesson (if any), locked: two saves of it are applied one after the other.
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM hifz_lessons
      WHERE student_id = ${input.studentId}::uuid AND lesson_date = ${date}::date
        AND kind = ${input.kind}::hifz_lesson_kind AND status = 'ACTIVE'
      FOR UPDATE`;
    const fields = {
      paraFrom: input.paraFrom,
      pageFrom: input.pageFrom,
      paraTo: input.paraTo,
      pageTo: input.pageTo,
      lines: input.lines,
      quality: input.quality,
      mistakes: input.mistakes,
      stumbles: input.stumbles,
      note: input.note,
      completesPara: input.completesPara,
    };

    if (locked) {
      const current = await tx.hifzLesson.findUniqueOrThrow({ where: { id: locked.id } });
      if (current.lastSubmissionId === input.submissionId)
        return this.answer(current, tenant, true);
      if (input.baseVersion !== current.version) {
        throw apiError(409, 'VERSION_CONFLICT', 'Someone else changed this lesson', {
          lesson: (await this.views([current]))[0],
        });
      }
      const changed = LESSON_FIELDS.filter((k) => current[k] !== fields[k]);
      const updated = await tx.hifzLesson.update({
        where: { id: current.id },
        data:
          changed.length === 0
            ? { lastSubmissionId: input.submissionId }
            : {
                ...fields,
                heardById: caller.userId,
                version: { increment: 1 },
                lastSubmissionId: input.submissionId,
              },
      });
      if (changed.length > 0) {
        await this.audit.record({
          entity: 'hifz_lesson',
          entityId: current.id,
          action: 'UPDATE',
          oldValues: Object.fromEntries(changed.map((k) => [k, current[k]])),
          newValues: {
            ...Object.fromEntries(changed.map((k) => [k, updated[k]])),
            lateEdit: access.lateEdit,
          },
        });
        await this.syncParas(
          input.studentId,
          [...sabaqParas(current), ...sabaqParas(updated)],
          caller,
        );
      }
      return this.answer(updated, tenant, false);
    }

    // No live lesson. A retry of a save whose lesson was voided since is answered from that row.
    const earlier = await tx.hifzLesson.findFirst({
      where: {
        studentId: input.studentId,
        lessonDate: date,
        kind: input.kind,
        lastSubmissionId: input.submissionId,
      },
    });
    if (earlier) return this.answer(earlier, tenant, true);
    if (input.baseVersion !== null) {
      // The lesson the client changed was voided: nothing live to change.
      throw apiError(409, 'VERSION_CONFLICT', 'This lesson was voided', { lesson: null });
    }
    // ON CONFLICT DO NOTHING: when another save created it a moment ago, this transaction stays
    // usable and the conflict carries what they saved.
    const [created] = await tx.hifzLesson.createManyAndReturn({
      data: [
        {
          tenantId: tenant.id,
          studentId: input.studentId,
          sectionId: halaqa.id,
          lessonDate: date,
          kind: input.kind,
          ...fields,
          heardById: caller.userId,
          lastSubmissionId: input.submissionId,
        },
      ],
      skipDuplicates: true,
    });
    if (!created) {
      const theirs = await tx.hifzLesson.findFirst({
        where: { studentId: input.studentId, lessonDate: date, kind: input.kind, status: 'ACTIVE' },
      });
      throw apiError(409, 'VERSION_CONFLICT', 'Someone else just heard this lesson', {
        lesson: theirs ? (await this.views([theirs]))[0] : null,
      });
    }
    await this.audit.record({
      entity: 'hifz_lesson',
      entityId: created.id,
      action: 'CREATE',
      newValues: {
        studentId: input.studentId,
        sectionId: halaqa.id,
        date: input.date,
        kind: input.kind,
        ...fields,
        lateEdit: access.lateEdit,
      },
    });
    await this.syncParas(input.studentId, sabaqParas(created), caller);
    return this.answer(created, tenant, false);
  }

  /** OWNER/ADMIN: void a lesson with a reason (never deleted). A second void changes nothing. */
  async voidLesson(id: string, reason: string): Promise<HifzLessonResponse> {
    const tx = this.db.tx;
    const tenant = await this.settings.load();
    const caller = await this.caller();
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM hifz_lessons WHERE id = ${id}::uuid FOR UPDATE`;
    if (!locked) throw new NotFoundException('Lesson not found');
    const current = await tx.hifzLesson.findUniqueOrThrow({ where: { id } });
    if (current.status === 'VOID') return this.answer(current, tenant, false);
    const voided = await tx.hifzLesson.update({
      where: { id },
      data: {
        status: 'VOID',
        voidedAt: new Date(),
        voidedById: caller.userId,
        voidReason: reason,
        version: { increment: 1 },
      },
    });
    await this.audit.record({
      entity: 'hifz_lesson',
      entityId: id,
      action: 'UPDATE',
      oldValues: { status: 'ACTIVE' },
      newValues: { status: 'VOID', reason },
    });
    // Para map drift: a voided completing sabaq no longer memorises its para.
    await this.syncParas(current.studentId, sabaqParas(current), caller);
    return this.answer(voided, tenant, false);
  }

  // ─────────────────────────── Para states ───────────────────────────

  /** Set a para's state by hand (a student who joins with paras memorised, corrections). */
  async setPara(studentId: string, para: number, input: ParaInput): Promise<HifzStudentReport> {
    const tenant = await this.settings.load();
    const caller = await this.caller();
    await this.assertMayEditStudent(studentId, caller);
    const memorizedOn = input.state === 'MEMORIZED' ? (input.memorizedOn ?? tenant.today) : null;
    if (memorizedOn && memorizedOn > tenant.today) {
      throw apiError(422, 'FUTURE_DATE', 'A para cannot be memorised on a future date');
    }
    const row = await this.lockPara(studentId, para, caller);
    const next = {
      state: input.state,
      memorizedOn: memorizedOn ? dateToDb(memorizedOn) : null,
      weak: input.weak,
      completedByLessonId: null,
    };
    const same =
      row.state === next.state &&
      row.weak === next.weak &&
      row.completedByLessonId === null &&
      (row.memorizedOn ? dateFromDb(row.memorizedOn) : null) === memorizedOn;
    if (!same) {
      await this.db.tx.hifzParaStatus.update({
        where: { id: row.id },
        data: { ...next, updatedById: caller.userId },
      });
      await this.audit.record({
        entity: 'hifz_para_status',
        entityId: row.id,
        action: 'UPDATE',
        oldValues: paraJson(row),
        newValues: { para, state: next.state, memorizedOn, weak: next.weak, byHand: true },
      });
    }
    return this.report(studentId, tenant, true);
  }

  /**
   * Bring the student's para rows for these paras in line with the live sabaq lessons, in para
   * order: a para is MEMORIZED by its latest completing sabaq, IN_PROGRESS while a live sabaq
   * covers it. A state set by hand (no completing lesson named) is never changed, except that a
   * para not started becomes in progress once a sabaq covers it.
   */
  private async syncParas(studentId: string, paras: number[], caller: Caller): Promise<void> {
    const tx = this.db.tx;
    for (const para of [...new Set(paras)].sort((x, y) => x - y)) {
      const sabaqs = await tx.hifzLesson.findMany({
        where: {
          studentId,
          kind: 'SABAQ',
          status: 'ACTIVE',
          paraFrom: { lte: para },
          paraTo: { gte: para },
        },
        orderBy: [{ lessonDate: 'desc' }, { id: 'desc' }],
        select: { id: true, lessonDate: true, paraTo: true, completesPara: true },
      });
      const completing = sabaqs.find((l) => l.completesPara && l.paraTo === para) ?? null;
      const row = await this.lockPara(studentId, para, caller, { create: false });
      let next: {
        state: HifzParaState;
        memorizedOn: Date | null;
        completedByLessonId: string | null;
      } | null = null;
      const byHand = row !== null && row.completedByLessonId === null;
      if (completing) {
        if (!row || !(byHand && row.state === 'MEMORIZED')) {
          next = {
            state: 'MEMORIZED',
            memorizedOn: completing.lessonDate,
            completedByLessonId: completing.id,
          };
        }
      } else if (row && !byHand) {
        // Its completing sabaq is gone (voided or changed).
        next = {
          state: sabaqs.length > 0 ? 'IN_PROGRESS' : 'NOT_STARTED',
          memorizedOn: null,
          completedByLessonId: null,
        };
      } else if (sabaqs.length > 0 && (!row || row.state === 'NOT_STARTED')) {
        next = { state: 'IN_PROGRESS', memorizedOn: null, completedByLessonId: null };
      }
      if (!next) continue;
      const target = row ?? (await this.lockPara(studentId, para, caller));
      if (
        target.state === next.state &&
        target.completedByLessonId === next.completedByLessonId &&
        target.memorizedOn?.getTime() === next.memorizedOn?.getTime()
      ) {
        continue;
      }
      await tx.hifzParaStatus.update({
        where: { id: target.id },
        data: { ...next, updatedById: caller.userId },
      });
      await this.audit.record({
        entity: 'hifz_para_status',
        entityId: target.id,
        action: 'UPDATE',
        oldValues: paraJson(target),
        newValues: {
          para,
          state: next.state,
          memorizedOn: next.memorizedOn ? dateFromDb(next.memorizedOn) : null,
          lessonId: next.completedByLessonId,
        },
      });
    }
  }

  /**
   * The student's row for a para, locked (FOR UPDATE). Created NOT_STARTED first when missing
   * (ON CONFLICT DO NOTHING, so a concurrent creator does not fail this transaction), unless
   * `create` is false: then a missing row is null.
   */
  private async lockPara(
    studentId: string,
    para: number,
    caller: Caller,
    opts: { create: false },
  ): Promise<HifzParaStatus | null>;
  private async lockPara(studentId: string, para: number, caller: Caller): Promise<HifzParaStatus>;
  private async lockPara(
    studentId: string,
    para: number,
    caller: Caller,
    opts: { create: boolean } = { create: true },
  ): Promise<HifzParaStatus | null> {
    const tx = this.db.tx;
    const lock = () => tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM hifz_para_status
      WHERE student_id = ${studentId}::uuid AND para = ${para}::smallint FOR UPDATE`;
    let [found] = await lock();
    if (!found) {
      if (!opts.create) return null;
      await tx.hifzParaStatus.createMany({
        data: [
          {
            tenantId: this.context.requirePrincipal().tenantId!,
            studentId,
            para,
            state: 'NOT_STARTED',
            updatedById: caller.userId,
          },
        ],
        skipDuplicates: true,
      });
      [found] = await lock();
    }
    return tx.hifzParaStatus.findUniqueOrThrow({ where: { id: found!.id } });
  }

  // ─────────────────────────── Reports ───────────────────────────

  async studentReport(studentId: string): Promise<HifzStudentReport> {
    const tenant = await this.settings.load();
    const caller = await this.caller();
    await this.assertMayEditStudent(studentId, caller);
    return this.report(studentId, tenant, true);
  }

  /** A guardian's own child only (404 otherwise, so an id reveals nothing). Read only. */
  async childReport(studentId: string): Promise<HifzStudentReport> {
    const tenant = await this.settings.load();
    const userId = this.context.requirePrincipal().userId;
    const link = await this.db.tx.studentGuardian.findFirst({
      where: { studentId, guardian: { userId }, student: { deletedAt: null } },
      select: { id: true },
    });
    if (!link) throw new NotFoundException('Child not found');
    return this.report(studentId, tenant, false);
  }

  async overview(date?: IsoDate): Promise<HifzOverview> {
    const tenant = await this.settings.load();
    const day = date ?? tenant.today;
    const sections = await this.db.tx.section.findMany({
      where: { academicYear: { isCurrent: true }, classLevel: { tracksHifz: true } },
      orderBy: [{ classLevel: { sortOrder: 'asc' } }, { sortOrder: 'asc' }, { name: 'asc' }],
      select: {
        ...sectionSelect,
        enrolments: {
          where: { student: onRegisterOn(day) },
          select: {
            roll: true,
            student: { select: { id: true, nameBn: true, nameEn: true } },
          },
        },
      },
    });
    const students: HifzStudentRef[] = sections.flatMap((x) =>
      x.enrolments.map((e) => ({ ...e.student, roll: e.roll, sectionId: x.id })),
    );
    const ids = students.map((x) => x.id);
    const sabaq = await this.db.tx.hifzLesson.findMany({
      where: { studentId: { in: ids }, lessonDate: dateToDb(day), kind: 'SABAQ', status: 'ACTIVE' },
      select: { studentId: true },
    });
    const heard = new Set(sabaq.map((l) => l.studentId));
    // Weak paras: marked by hand, or the last revision in the last 90 days was weak.
    const rows = await this.db.tx.hifzParaStatus.findMany({ where: { studentId: { in: ids } } });
    const revisions = await this.db.tx.hifzLesson.findMany({
      where: {
        studentId: { in: ids },
        kind: { in: ['SABQI', 'AMUKHTA'] },
        status: 'ACTIVE',
        lessonDate: { gte: dateToDb(addDays(tenant.today, -90)) },
      },
      select: {
        studentId: true,
        lessonDate: true,
        kind: true,
        paraFrom: true,
        pageFrom: true,
        paraTo: true,
        pageTo: true,
        lines: true,
        quality: true,
        status: true,
      },
    });
    const amukhta = await this.db.tx.hifzLesson.groupBy({
      by: ['studentId'],
      where: { studentId: { in: ids }, kind: 'AMUKHTA', status: 'ACTIVE' },
      _max: { lessonDate: true },
    });
    const overdueBefore = addDays(tenant.today, -HIFZ_AMUKHTA_OVERDUE_DAYS);
    const weakParas: HifzOverview['weakParas'] = [];
    const amukhtaOverdue: HifzOverview['amukhtaOverdue'] = [];
    for (const student of students) {
      const map = hifzParaMap(
        rows.filter((r) => r.studentId === student.id).map(paraRow),
        revisions.filter((l) => l.studentId === student.id).map(fact),
      );
      const weak = map.filter((c) => c.weak).map((c) => c.para);
      if (weak.length > 0) weakParas.push({ student, paras: weak });
      if (map.some((c) => c.state === 'MEMORIZED')) {
        const last = amukhta.find((a) => a.studentId === student.id)?._max.lessonDate ?? null;
        const lastOn = last ? dateFromDb(last) : null;
        if (!lastOn || lastOn < overdueBefore)
          amukhtaOverdue.push({ student, lastAmukhtaOn: lastOn });
      }
    }
    return {
      today: tenant.today,
      date: day,
      halaqas: sections.map((x) => {
        const count = x.enrolments.length;
        const heardHere = x.enrolments.filter((e) => heard.has(e.student.id)).length;
        return {
          section: refOf(x),
          students: count,
          sabaqHeard: heardHere,
          missing: count - heardHere,
        };
      }),
      weakParas,
      amukhtaOverdue,
    };
  }

  private async report(
    studentId: string,
    tenant: AttendanceTenant,
    staff: boolean,
  ): Promise<HifzStudentReport> {
    const tx = this.db.tx;
    const student = await tx.student.findFirst({
      where: { id: studentId, deletedAt: null },
      select: { id: true, studentCode: true, nameBn: true, nameEn: true },
    });
    if (!student) throw new NotFoundException('Student not found');
    const enrolment = await this.halaqaEnrolment(studentId);
    const rows = await tx.hifzParaStatus.findMany({ where: { studentId } });
    const lessons = await tx.hifzLesson.findMany({
      where: { studentId, status: 'ACTIVE' },
      orderBy: [{ lessonDate: 'desc' }, { kind: 'asc' }],
    });
    const facts = lessons.map(fact);
    const paras = hifzParaMap(rows.map(paraRow), facts);
    const summary = hifzSummary(paras);
    const recentFrom = addDays(tenant.today, -(HIFZ_RECENT_DAYS - 1));
    const recent = lessons.filter((l) => dateFromDb(l.lessonDate) >= recentFrom);
    const firstSabaq = facts.filter((l) => l.kind === 'SABAQ').at(-1)?.date ?? null;
    const paceFrom = addDays(tenant.today, -(HIFZ_PACE_DAYS - 1));
    const off = await this.settings.nonWorkingDays(paceFrom, tenant.today, tenant.settings);
    const pace = hifzPace({
      lessons: facts,
      today: tenant.today,
      since: firstSabaq,
      weeklyOffDays: tenant.settings.weeklyOffDays,
      holidays: new Set(
        Object.entries(off)
          .filter(([, d]) => d.reason === 'HOLIDAY')
          .map(([d]) => d),
      ),
    });
    let canEdit = false;
    if (staff) {
      const caller = await this.caller();
      canEdit =
        caller.isAdmin ||
        (enrolment !== null && (await this.teaches(enrolment.sectionId, caller.userId)));
    }
    return {
      today: tenant.today,
      student: { ...student, roll: enrolment?.roll ?? null },
      section: enrolment?.ref ?? null,
      paras,
      summary,
      recent: await this.views(recent),
      pace,
      projectedCompletion: hifzProjection({
        memorizedParas: summary.memorized,
        pagesPerWeek: pace.pagesPerWeek,
        today: tenant.today,
      }),
      canEdit,
    };
  }

  // ─────────────────────────── Rules ───────────────────────────

  private async caller(): Promise<Caller> {
    const p = this.context.requirePrincipal();
    const roles = await this.access.getRoles(p.tenantId!, p.userId);
    return { userId: p.userId, isAdmin: roles.includes('OWNER') || roles.includes('ADMIN') };
  }

  /** A current-year section of a class that tracks Hifz. */
  private async halaqa(sectionId: string): Promise<Halaqa> {
    const section = await this.db.tx.section.findUnique({
      where: { id: sectionId },
      select: sectionSelect,
    });
    if (!section) throw new NotFoundException('Section not found');
    if (!section.academicYear.isCurrent) {
      throw apiError(
        422,
        'SECTION_NOT_CURRENT',
        'This section is not in the current academic year',
      );
    }
    if (!section.classLevel.tracksHifz) {
      throw apiError(422, 'NOT_A_HALAQA', 'This section is not a Hifz halaqa');
    }
    return {
      id: section.id,
      academicYearId: section.academicYearId,
      yearStart: dateFromDb(section.academicYear.startDate),
      yearEnd: dateFromDb(section.academicYear.endDate),
      ref: refOf(section),
    };
  }

  private async teaches(sectionId: string, userId: string): Promise<boolean> {
    const row = await this.db.tx.sectionTeacher.findFirst({
      where: { sectionId, userId },
      select: { id: true },
    });
    return row !== null;
  }

  /** The halaqa's teachers; OWNER/ADMIN any (403 NOT_ASSIGNED otherwise). */
  private async assertTeaches(sectionId: string, caller: Caller): Promise<void> {
    if (caller.isAdmin || (await this.teaches(sectionId, caller.userId))) return;
    throw apiError(403, 'NOT_ASSIGNED', 'You do not teach this halaqa');
  }

  /** The student's halaqa this year (a section of a class that tracks Hifz), if any. */
  private async halaqaEnrolment(
    studentId: string,
  ): Promise<{ sectionId: string; roll: number | null; ref: SectionRef } | null> {
    const e = await this.db.tx.enrolment.findFirst({
      where: {
        studentId,
        academicYear: { isCurrent: true },
        section: { classLevel: { tracksHifz: true } },
      },
      select: { roll: true, sectionId: true, section: { select: sectionSelect } },
    });
    if (!e?.sectionId || !e.section) return null;
    return { sectionId: e.sectionId, roll: e.roll, ref: refOf(e.section) };
  }

  /** OWNER/ADMIN: any student; a teacher: the students of their halaqas this year. */
  private async assertMayEditStudent(studentId: string, caller: Caller): Promise<void> {
    const student = await this.db.tx.student.findFirst({
      where: { id: studentId, deletedAt: null },
      select: { id: true },
    });
    if (!student) throw new NotFoundException('Student not found');
    if (caller.isAdmin) return;
    const enrolment = await this.halaqaEnrolment(studentId);
    if (enrolment && (await this.teaches(enrolment.sectionId, caller.userId))) return;
    throw apiError(403, 'NOT_ASSIGNED', 'This student is not in your halaqa');
  }

  /** As attendance: never the future; teachers within the edit window; admins any past date. */
  private dateAccess(
    date: IsoDate,
    tenant: AttendanceTenant,
    caller: Caller,
  ): {
    allowed: boolean;
    blockedReason: 'FUTURE_DATE' | 'EDIT_WINDOW_CLOSED' | null;
    lateEdit: boolean;
  } {
    if (date > tenant.today)
      return { allowed: false, blockedReason: 'FUTURE_DATE', lateEdit: false };
    const outside = date < addDays(tenant.today, -tenant.settings.editWindowDays);
    if (!outside) return { allowed: true, blockedReason: null, lateEdit: false };
    return caller.isAdmin
      ? { allowed: true, blockedReason: null, lateEdit: true }
      : { allowed: false, blockedReason: 'EDIT_WINDOW_CLOSED', lateEdit: false };
  }

  // ─────────────────────────── Views ───────────────────────────

  private async answer(
    row: HifzLesson,
    tenant: AttendanceTenant,
    replayed: boolean,
  ): Promise<HifzLessonResponse> {
    return { today: tenant.today, lesson: (await this.views([row]))[0]!, replayed };
  }

  private async views(rows: HifzLesson[]): Promise<HifzLessonView[]> {
    const names = await staffNames(this.db.tx, [...new Set(rows.map((r) => r.heardById))]);
    return rows.map((r) => ({
      id: r.id,
      studentId: r.studentId,
      sectionId: r.sectionId,
      date: dateFromDb(r.lessonDate),
      kind: r.kind,
      paraFrom: r.paraFrom,
      pageFrom: r.pageFrom,
      paraTo: r.paraTo,
      pageTo: r.pageTo,
      lines: r.lines,
      quality: r.quality,
      mistakes: r.mistakes,
      stumbles: r.stumbles,
      note: r.note,
      completesPara: r.completesPara,
      status: r.status,
      version: r.version,
      heardBy: staffRef(names, r.heardById),
      updatedAt: r.updatedAt.toISOString(),
      voidReason: r.voidReason,
    }));
  }
}

/** The paras a live-sabaq change can move: a sabaq's span (nothing for sabqi and amukhta). */
const sabaqParas = (l: Pick<HifzLesson, 'kind' | 'paraFrom' | 'paraTo'>): number[] =>
  l.kind === 'SABAQ'
    ? Array.from({ length: l.paraTo - l.paraFrom + 1 }, (_, i) => l.paraFrom + i)
    : [];

const refOf = (s: {
  id: string;
  name: string;
  classLevel: { id: string; nameBn: string; nameEn: string };
}): SectionRef => ({
  id: s.id,
  name: s.name,
  classLevel: { id: s.classLevel.id, nameBn: s.classLevel.nameBn, nameEn: s.classLevel.nameEn },
});

const paraRow = (r: HifzParaStatus) => ({
  para: r.para,
  state: r.state,
  memorizedOn: r.memorizedOn ? dateFromDb(r.memorizedOn) : null,
  weak: r.weak,
});

const paraJson = (r: HifzParaStatus) => ({
  para: r.para,
  state: r.state,
  memorizedOn: r.memorizedOn ? dateFromDb(r.memorizedOn) : null,
  weak: r.weak,
  lessonId: r.completedByLessonId,
});

const fact = (
  l: Pick<
    HifzLesson,
    | 'lessonDate'
    | 'kind'
    | 'paraFrom'
    | 'pageFrom'
    | 'paraTo'
    | 'pageTo'
    | 'lines'
    | 'quality'
    | 'status'
  >,
): HifzLessonFact => ({
  date: dateFromDb(l.lessonDate),
  kind: l.kind,
  paraFrom: l.paraFrom,
  pageFrom: l.pageFrom,
  paraTo: l.paraTo,
  pageTo: l.pageTo,
  lines: l.lines,
  quality: l.quality,
  status: l.status,
});
