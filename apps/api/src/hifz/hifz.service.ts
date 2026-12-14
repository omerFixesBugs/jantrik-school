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
  hifzParaState,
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
  type HifzTilawatSpan,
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
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';
import { lessonViews, tilawatViews } from './hifz-views.js';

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
  /** লোকমা 0–99; left out: unchanged (HR-3). */
  lokma?: number | undefined;
  submissionId: string;
  baseVersion: number | null;
}

export interface ParaInput {
  state: HifzParaState;
  weak: boolean;
  memorizedOn: IsoDate | null;
}

export interface Caller {
  userId: string;
  isAdmin: boolean;
}

export interface Halaqa {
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
              completes_para: boolean;
            }[]
          >`
            SELECT DISTINCT ON (student_id, kind) student_id::text, kind, lesson_date, para_from,
                   page_from, para_to, page_to, lines, completes_para
            FROM hifz_lessons
            WHERE student_id = ANY(${ids}::uuid[]) AND lesson_date < ${dateToDb(day)}::date
              AND status = 'ACTIVE'
            ORDER BY student_id, kind, lesson_date DESC`;
    const memorized = await this.db.tx.hifzParaStatus.groupBy({
      by: ['studentId'],
      where: { studentId: { in: ids }, state: 'MEMORIZED' },
      _count: { _all: true },
    });
    // The day's tilawat and remark (HR-4), and each student's last tilawat before it (the prefill).
    const tilawat = await tilawatViews(
      this.db.tx,
      await this.db.tx.hifzTilawatRecord.findMany({
        where: { studentId: { in: ids }, recordDate: dateToDb(day) },
      }),
    );
    const lastTilawat =
      ids.length === 0
        ? []
        : await this.db.tx.$queryRaw<
            {
              student_id: string;
              record_date: Date;
              para_from: number;
              page_from: number | null;
              para_to: number;
              page_to: number | null;
            }[]
          >`
            SELECT DISTINCT ON (student_id) student_id::text, record_date, para_from, page_from,
                   para_to, page_to
            FROM hifz_tilawat_records
            WHERE student_id = ANY(${ids}::uuid[]) AND record_date < ${dateToDb(day)}::date
              AND para_from IS NOT NULL
            ORDER BY student_id, record_date DESC`;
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
                  completesPara: l.completes_para,
                },
              ]),
          ),
          memorizedParas: memorized.find((m) => m.studentId === id)?._count._all ?? 0,
          tilawat: tilawat.find((t) => t.studentId === id) ?? null,
          lastTilawat: lastTilawatOf(lastTilawat.find((t) => t.student_id === id)),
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
    // The live lesson (if any), locked: two saves of it are applied one after the other. FOR NO KEY
    // UPDATE, not FOR UPDATE: a para row's foreign-key check (FOR KEY SHARE on the sabaq it names)
    // in another transaction must not wait for this one, or a void and a save deadlock.
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM hifz_lessons
      WHERE student_id = ${input.studentId}::uuid AND lesson_date = ${date}::date
        AND kind = ${input.kind}::hifz_lesson_kind AND status = 'ACTIVE'
      FOR NO KEY UPDATE`;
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
      // Lokma (HR-2, HR-3): its own row, under this lesson's lock and version; left out, unchanged.
      const prompt = await tx.hifzLessonPrompt.findFirst({ where: { lessonId: current.id } });
      const lokmaBefore = prompt?.lokma ?? null;
      const lokmaChanged = input.lokma !== undefined && input.lokma !== lokmaBefore;
      const anyChange = changed.length > 0 || lokmaChanged;
      const updated = await tx.hifzLesson.update({
        where: { id: current.id },
        data: !anyChange
          ? { lastSubmissionId: input.submissionId }
          : {
              ...fields,
              heardById: caller.userId,
              version: { increment: 1 },
              lastSubmissionId: input.submissionId,
            },
      });
      if (lokmaChanged) await this.writeLokma(current.id, prompt?.id ?? null, input.lokma!);
      if (anyChange) {
        await this.audit.record({
          entity: 'hifz_lesson',
          entityId: current.id,
          action: 'UPDATE',
          oldValues: {
            ...Object.fromEntries(changed.map((k) => [k, current[k]])),
            ...(lokmaChanged ? { lokma: lokmaBefore } : {}),
          },
          newValues: {
            ...Object.fromEntries(changed.map((k) => [k, updated[k]])),
            ...(lokmaChanged ? { lokma: input.lokma } : {}),
            lateEdit: access.lateEdit,
          },
        });
      }
      if (changed.length > 0) {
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
      // A copy of this very request (a retry racing the first): answered from the row.
      if (theirs?.lastSubmissionId === input.submissionId) return this.answer(theirs, tenant, true);
      throw apiError(409, 'VERSION_CONFLICT', 'Someone else just heard this lesson', {
        lesson: theirs ? (await this.views([theirs]))[0] : null,
      });
    }
    if (input.lokma !== undefined) await this.writeLokma(created.id, null, input.lokma);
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
        lokma: input.lokma ?? null,
        lateEdit: access.lateEdit,
      },
    });
    await this.syncParas(input.studentId, sabaqParas(created), caller);
    return this.answer(created, tenant, false);
  }

  /**
   * A lesson's lokma row (HR-2): changed, or created on its first count. The caller holds the
   * lesson's row lock (or has just created the lesson), so no other request writes this row.
   */
  private async writeLokma(lessonId: string, promptId: string | null, lokma: number) {
    const tx = this.db.tx;
    if (promptId) {
      await tx.hifzLessonPrompt.update({ where: { id: promptId }, data: { lokma } });
    } else {
      await tx.hifzLessonPrompt.create({
        data: { tenantId: this.context.requirePrincipal().tenantId!, lessonId, lokma },
      });
    }
  }

  /** OWNER/ADMIN: void a lesson with a reason (never deleted). A second void changes nothing. */
  async voidLesson(id: string, reason: string): Promise<HifzLessonResponse> {
    const tx = this.db.tx;
    const tenant = await this.settings.load();
    const caller = await this.caller();
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM hifz_lessons WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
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
    await this.settlePara(studentId, para, caller, {
      state: input.state,
      memorizedOn,
      weak: input.weak,
    });
    return this.report(studentId, tenant, true);
  }

  /** The paras a changed or voided sabaq covered, in para order (the lesson row is locked). */
  private async syncParas(studentId: string, paras: number[], caller: Caller): Promise<void> {
    for (const para of [...new Set(paras)].sort((x, y) => x - y)) {
      await this.settlePara(studentId, para, caller);
    }
  }

  /**
   * A para's row from its hand state (`byHand`: the new one, set now) and the live sabaq lessons:
   * the further of the two is shown (`hifzParaState`, MP-34). The row is created (and that is
   * audited) when missing, then locked; the lessons are read after the lock, so a save of this
   * para's sabaq that held it has committed by then. Every change is audited.
   */
  private async settlePara(
    studentId: string,
    para: number,
    caller: Caller,
    byHand?: { state: HifzParaState; memorizedOn: IsoDate | null; weak: boolean },
  ): Promise<void> {
    const tx = this.db.tx;
    const { row, created } = await this.lockPara(studentId, para, caller);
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
    const hand = byHand
      ? { state: byHand.state, memorizedOn: byHand.memorizedOn }
      : row.handState
        ? {
            state: row.handState,
            memorizedOn: row.handMemorizedOn ? dateFromDb(row.handMemorizedOn) : null,
          }
        : null;
    const shown = hifzParaState({
      hand,
      completing: completing && {
        lessonId: completing.id,
        date: dateFromDb(completing.lessonDate),
      },
      covered: sabaqs.length > 0,
    });
    const next = {
      state: shown.state,
      memorizedOn: shown.memorizedOn,
      completedByLessonId: shown.completedByLessonId,
      handState: hand?.state ?? null,
      handMemorizedOn: hand?.state === 'MEMORIZED' ? hand.memorizedOn : null,
      weak: byHand ? byHand.weak : row.weak,
    };
    const before = paraJson(row);
    const same = (Object.keys(next) as (keyof typeof next)[]).every((k) => before[k] === next[k]);
    if (!same) {
      await tx.hifzParaStatus.update({
        where: { id: row.id },
        data: {
          ...next,
          memorizedOn: next.memorizedOn ? dateToDb(next.memorizedOn) : null,
          handMemorizedOn: next.handMemorizedOn ? dateToDb(next.handMemorizedOn) : null,
          updatedById: caller.userId,
        },
      });
    }
    if (!same || created) {
      await this.audit.record({
        entity: 'hifz_para_status',
        entityId: row.id,
        action: created ? 'CREATE' : 'UPDATE',
        ...(created ? {} : { oldValues: before }),
        newValues: { para, ...next, byHand: byHand !== undefined },
      });
    }
  }

  /**
   * The student's row for a para, locked (FOR UPDATE), created NOT_STARTED first when missing
   * (ON CONFLICT DO NOTHING, so a concurrent creator does not fail this transaction).
   */
  private async lockPara(
    studentId: string,
    para: number,
    caller: Caller,
  ): Promise<{ row: HifzParaStatus; created: boolean }> {
    const tx = this.db.tx;
    const lock = () => tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM hifz_para_status
      WHERE student_id = ${studentId}::uuid AND para = ${para}::smallint FOR UPDATE`;
    let [found] = await lock();
    let created = false;
    if (!found) {
      const { count } = await tx.hifzParaStatus.createMany({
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
      created = count === 1;
      [found] = await lock();
    }
    return {
      row: await tx.hifzParaStatus.findUniqueOrThrow({ where: { id: found!.id } }),
      created,
    };
  }

  // ─────────────────────────── Reports ───────────────────────────

  async studentReport(studentId: string): Promise<HifzStudentReport> {
    const tenant = await this.settings.load();
    const caller = await this.caller();
    await this.assertMayEditStudent(studentId, caller);
    return this.report(studentId, tenant, true);
  }

  /**
   * A guardian's own child only (404 otherwise, so an id reveals nothing), while the madrasa
   * shows Hifz to guardians (HR-10). Read only.
   */
  async childReport(studentId: string): Promise<HifzStudentReport> {
    const tenant = await this.settings.load();
    await this.assertGuardianChild(studentId);
    return this.report(studentId, tenant, false);
  }

  /**
   * FA4-H (docs/plans/fa4-feeds.md §3): these students' Hifz lessons (sabaq, sabqi and amukhta,
   * every halaqa) from `from` to `to`, with their quality, for an assessment scheme's Hifz feed.
   * Voided lessons never count. Read only: the assessment module never reads Hifz tables itself
   * (architecture rule 4).
   */
  async lessonsFor(q: {
    studentIds: readonly string[];
    from: IsoDate;
    to: IsoDate;
  }): Promise<{ studentId: string; date: IsoDate; quality: HifzQuality }[]> {
    if (q.studentIds.length === 0 || q.from > q.to) return [];
    const rows = await this.db.tx.hifzLesson.findMany({
      where: {
        studentId: { in: [...q.studentIds] },
        lessonDate: { gte: dateToDb(q.from), lte: dateToDb(q.to) },
        status: 'ACTIVE',
      },
      select: { studentId: true, lessonDate: true, quality: true },
    });
    return rows.map((r) => ({
      studentId: r.studentId,
      date: dateFromDb(r.lessonDate),
      quality: r.quality,
    }));
  }

  /**
   * A guardian Hifz route's checks: the guardian view first (403 HIFZ_GUARDIAN_VIEW_OFF while the
   * institute has it off, whatever the id, HR-10), then the child is theirs (404 otherwise).
   */
  async assertGuardianChild(studentId: string): Promise<void> {
    if (!(await this.guardianView())) {
      throw apiError(
        403,
        'HIFZ_GUARDIAN_VIEW_OFF',
        'This institute does not show Hifz records to guardians',
      );
    }
    const userId = this.context.requirePrincipal().userId;
    const link = await this.db.tx.studentGuardian.findFirst({
      where: { studentId, guardian: { userId }, student: { deletedAt: null } },
      select: { id: true },
    });
    if (!link) throw new NotFoundException('Child not found');
  }

  /** Do guardians see the Hifz pages? No settings row: the default, on (HR-10). */
  async guardianView(): Promise<boolean> {
    const row = await this.db.tx.hifzSettings.findFirst({ select: { guardianView: true } });
    return row?.guardianView ?? true;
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

  async caller(): Promise<Caller> {
    const p = this.context.requirePrincipal();
    const roles = await this.access.getRoles(p.tenantId!, p.userId);
    return { userId: p.userId, isAdmin: roles.includes('OWNER') || roles.includes('ADMIN') };
  }

  /** A current-year section of a class that tracks Hifz. */
  async halaqa(sectionId: string): Promise<Halaqa> {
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

  async teaches(sectionId: string, userId: string): Promise<boolean> {
    const row = await this.db.tx.sectionTeacher.findFirst({
      where: { sectionId, userId },
      select: { id: true },
    });
    return row !== null;
  }

  /** The halaqa's teachers; OWNER/ADMIN any (403 NOT_ASSIGNED otherwise). */
  async assertTeaches(sectionId: string, caller: Caller): Promise<void> {
    if (caller.isAdmin || (await this.teaches(sectionId, caller.userId))) return;
    throw apiError(403, 'NOT_ASSIGNED', 'You do not teach this halaqa');
  }

  /** The student's halaqa this year (a section of a class that tracks Hifz), if any. */
  async halaqaEnrolment(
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
  async assertMayEditStudent(studentId: string, caller: Caller): Promise<void> {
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
  dateAccess(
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

  private views(rows: HifzLesson[]): Promise<HifzLessonView[]> {
    return lessonViews(this.db.tx, rows);
  }
}

const lastTilawatOf = (
  row:
    | {
        record_date: Date;
        para_from: number;
        page_from: number | null;
        para_to: number;
        page_to: number | null;
      }
    | undefined,
): (HifzTilawatSpan & { date: IsoDate }) | null =>
  row
    ? {
        date: dateFromDb(row.record_date),
        paraFrom: row.para_from,
        pageFrom: row.page_from,
        paraTo: row.para_to,
        pageTo: row.page_to,
      }
    : null;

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
  handState: r.handState,
});

const paraJson = (r: HifzParaStatus) => ({
  state: r.state,
  memorizedOn: r.memorizedOn ? dateFromDb(r.memorizedOn) : null,
  completedByLessonId: r.completedByLessonId,
  handState: r.handState,
  handMemorizedOn: r.handMemorizedOn ? dateFromDb(r.handMemorizedOn) : null,
  weak: r.weak,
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
