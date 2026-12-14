import { Injectable, NotFoundException } from '@nestjs/common';
import type { DiaryEntry } from '@jantrik/db';
import {
  DIARY_CHECK_STATUSES,
  dateFromDb,
  type DiaryCheckRow,
  type DiaryCheckSaveResponse,
  type DiaryCheckSheetView,
  type DiaryCheckStatus,
  type IsoDate,
} from '@jantrik/shared';
import { onRegisterOn } from '../attendance/on-register.js';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { DiaryService } from './diary.service.js';

export interface DiaryChecksParsed {
  submissionId: string;
  baseVersion: number | null;
  rows: { studentId: string; status: DiaryCheckStatus; note: string | null }[];
}

type Access = Awaited<ReturnType<DiaryService['forCheck']>>;

/**
 * Checking homework (diary item 11, DI-2, HW4): the attendance register's twin. A homework's
 * sheet lists the students who see it on its day (the section's register, the subject's group,
 * an elective's choosers), everyone DONE until saved. Saved whole by the entry's writers until
 * the check window closes (`diaryCheckOpen`), idempotent per submissionId; a stale baseVersion
 * is 409 VERSION_CONFLICT and a roster that changed is 409 ROSTER_CHANGED, each with the sheet as
 * it is now. A student no longer on the roster leaves the sheet at the next save.
 */
@Injectable()
export class DiaryChecksService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly diary: DiaryService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  async sheet(entryId: string): Promise<DiaryCheckSheetView> {
    return this.view(await this.diary.forCheck(entryId, false));
  }

  async save(entryId: string, input: DiaryChecksParsed): Promise<DiaryCheckSaveResponse> {
    const tx = this.db.tx;
    const tenantId = this.context.requireTenantId();
    const access = await this.diary.forCheck(entryId, true);
    const current = await tx.diaryCheckSheet.findUnique({
      where: { tenantId_entryId: { tenantId, entryId } },
      select: { id: true, version: true, lastSubmissionId: true },
    });
    // A retry of a save already applied is answered from the sheet as it is now, before any rule
    // that could refuse it (the window may have closed since).
    if (current?.lastSubmissionId === input.submissionId) {
      return { sheet: await this.view(access), replayed: true };
    }
    if (access.why) throw refusal(access.why, access.today);
    if ((current?.version ?? null) !== input.baseVersion) {
      throw apiError(409, 'VERSION_CONFLICT', 'Someone else saved this check', {
        sheet: await this.view(access),
      });
    }
    const roster = await this.roster(access.entry);
    const ids = new Set(roster.map((s) => s.id));
    if (input.rows.length !== roster.length || input.rows.some((r) => !ids.has(r.studentId))) {
      throw apiError(409, 'ROSTER_CHANGED', 'The students of this homework changed', {
        sheet: await this.view(access),
      });
    }

    const userId = this.context.requirePrincipal().userId;
    const now = this.clock.now();
    const sheet = current
      ? await tx.diaryCheckSheet.update({
          where: { id: current.id },
          data: {
            version: { increment: 1 },
            lastSubmissionId: input.submissionId,
            checkedById: userId,
            checkedAt: now,
          },
          select: { id: true },
        })
      : await tx.diaryCheckSheet.create({
          data: {
            tenantId,
            entryId,
            lastSubmissionId: input.submissionId,
            checkedById: userId,
            checkedAt: now,
          },
          select: { id: true },
        });
    const before = new Map(
      (
        await tx.diaryCheck.findMany({
          where: { sheetId: sheet.id },
          select: { id: true, studentId: true, status: true, note: true },
        })
      ).map((c) => [c.studentId, c]),
    );
    let changed = 0;
    for (const row of input.rows) {
      const was = before.get(row.studentId);
      if (was && was.status === row.status && was.note === row.note) continue;
      changed += 1;
      if (was) {
        await tx.diaryCheck.update({
          where: { id: was.id },
          data: { status: row.status, note: row.note },
          select: { id: true },
        });
      } else {
        await tx.diaryCheck.create({
          data: {
            tenantId,
            sheetId: sheet.id,
            studentId: row.studentId,
            status: row.status,
            note: row.note,
          },
          select: { id: true },
        });
      }
    }
    const gone = [...before.keys()].filter((id) => !ids.has(id));
    if (gone.length > 0) {
      await tx.diaryCheck.deleteMany({ where: { sheetId: sheet.id, studentId: { in: gone } } });
    }
    const counts = Object.fromEntries(
      DIARY_CHECK_STATUSES.map((s) => [s, input.rows.filter((r) => r.status === s).length]),
    );
    await this.audit.record({
      entity: 'diary_check',
      entityId: sheet.id,
      action: current ? 'UPDATE' : 'CREATE',
      // Counts only: the notes are about children (never in the audit).
      newValues: { entryId, counts, changed, removed: gone.length },
    });
    return { sheet: await this.view(access), replayed: false };
  }

  private async view(access: Access): Promise<DiaryCheckSheetView> {
    const tx = this.db.tx;
    const tenantId = this.context.requireTenantId();
    const roster = await this.roster(access.entry);
    const sheet = await tx.diaryCheckSheet.findUnique({
      where: { tenantId_entryId: { tenantId, entryId: access.entry.id } },
      select: {
        version: true,
        lastSubmissionId: true,
        checkedById: true,
        checkedAt: true,
        checks: { select: { studentId: true, status: true, note: true } },
      },
    });
    const saved = new Map(sheet?.checks.map((c) => [c.studentId, c]));
    const names = sheet ? await staffNames(tx, [sheet.checkedById]) : null;
    const [entry] = await this.diary.entryViews([access.entry]);
    if (!entry) throw new NotFoundException('Entry not found');
    return {
      today: access.today,
      entry,
      rows: roster.map((student) => ({
        student,
        status: saved.get(student.id)?.status ?? 'DONE',
        note: saved.get(student.id)?.note ?? null,
      })),
      saved:
        sheet && names
          ? {
              version: sheet.version,
              submissionId: sheet.lastSubmissionId,
              checkedBy: staffRef(names, sheet.checkedById),
              checkedAt: sheet.checkedAt.toISOString(),
            }
          : null,
      canCheck: access.why === null,
    };
  }

  /**
   * The students who see this homework on its day, by roll: on the section's register that day,
   * of the subject's group when it has one, and among its choosers when it is an elective (the
   * same rule as the guardian's page, `diaryVisibleTo`).
   */
  private async roster(entry: DiaryEntry): Promise<DiaryCheckRow['student'][]> {
    const tx = this.db.tx;
    const section = await tx.section.findUniqueOrThrow({
      where: { id: entry.sectionId },
      select: { academicYearId: true },
    });
    const subject = entry.subjectId
      ? await tx.subject.findUnique({
          where: { id: entry.subjectId },
          select: { id: true, studyGroupId: true, isOptional: true },
        })
      : null;
    const rows = await tx.enrolment.findMany({
      where: {
        sectionId: entry.sectionId,
        academicYearId: section.academicYearId,
        student: onRegisterOn(dateFromDb(entry.entryDate) as IsoDate),
        ...(subject?.studyGroupId ? { studyGroupId: subject.studyGroupId } : {}),
        ...(subject?.isOptional ? { subjectChoices: { some: { subjectId: subject.id } } } : {}),
      },
      orderBy: [{ roll: { sort: 'asc', nulls: 'last' } }, { student: { studentCode: 'asc' } }],
      select: {
        roll: true,
        student: { select: { id: true, studentCode: true, nameBn: true, nameEn: true } },
      },
    });
    return rows.map((r) => ({ ...r.student, roll: r.roll }));
  }
}

function refusal(why: 'NOT_ASSIGNED' | 'ENTRY_WITHDRAWN' | 'CHECK_CLOSED', today: IsoDate) {
  switch (why) {
    case 'NOT_ASSIGNED':
      return apiError(403, 'NOT_ASSIGNED', 'You do not teach this in this section');
    case 'ENTRY_WITHDRAWN':
      return apiError(409, 'ENTRY_WITHDRAWN', 'This homework was withdrawn');
    case 'CHECK_CLOSED':
      return apiError(403, 'CHECK_CLOSED', 'Only an admin can check this homework now', { today });
  }
}
