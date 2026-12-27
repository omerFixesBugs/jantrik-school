import { Injectable, InternalServerErrorException, type OnModuleInit } from '@nestjs/common';
import {
  STUDENT_STATUSES,
  recycleBinLabel,
  type RecycleBinPreviewBody,
  type RecycleBinRollLeftOut,
  type StudentProfile,
  type StudentStatus,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { parentGone, pgCode } from '../recycle-bin/bin-rows.js';
import {
  RecycleBinRegistry,
  type BinCaller,
  type BinRestoreNote,
  type BinRestoreOptions,
  type LoadedBinItem,
  type RecycleBinAdapter,
} from '../recycle-bin/recycle-bin.registry.js';
import { RecycleBinService } from '../recycle-bin/recycle-bin.service.js';
import { Db } from '../tenancy/db.service.js';
import { seatsTaken } from './section-seats.js';
import { assertStudentLimit } from './student-limit.js';

/** A roll "Deactivate" released (set to NULL): its enrolment, its section and the number. */
export interface ReleasedRoll {
  enrolmentId: string;
  sectionId: string;
  roll: number;
}

/** What "Deactivate" changed (the item's `snapshot.undo`): enough to undo it, nothing more. */
interface StudentUndo {
  statusBefore: StudentStatus;
  /** The `deleted_at` it set: a restore finds the student still so (and INACTIVE), or refuses. */
  deletedAt: string;
  rolls: ReleasedRoll[];
}

/** A full section the restore went into anyway (`overrideCapacity`): what the audit records. */
interface SeatOverride {
  sectionId: string;
  capacity: number;
  enrolled: number;
}

/** The student is as the deactivation left them: INACTIVE, with its `deleted_at`. */
const asLeft = (row: { status: string; deletedAt: Date | null }, undo: StudentUndo) =>
  row.status === 'INACTIVE' && row.deletedAt?.getTime() === Date.parse(undo.deletedAt);

/**
 * The students' kind of the recycle bin (the owner's decision of 20 Dec 2026, 7a, replacing
 * P2-7a.8): "Deactivate" keeps an item holding what it changed (the status before, its
 * `deleted_at`, the current year's rolls it released), never the student's rows: the row stays,
 * deactivated, so the item's snapshot has no tables and its purge removes only the item. OWNER/ADMIN
 * restore it (never a teacher: the bin refuses them first, RECYCLE_BIN_TEACHER_KINDS).
 */
@Injectable()
export class StudentBinAdapter implements RecycleBinAdapter, OnModuleInit {
  readonly kind = 'STUDENT' as const;

  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly registry: RecycleBinRegistry,
    private readonly bin: RecycleBinService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  /**
   * Keeps the deactivation of `before` (the student as it was, read under its row lock) in the
   * bin, in the deactivation's transaction; the item's id. The list shows the name, the class,
   * section and roll (the current year's placement, else the latest) and the status before.
   */
  async keep(
    before: StudentProfile,
    changed: { deletedAt: Date; rolls: ReleasedRoll[] },
  ): Promise<string> {
    const placement =
      before.enrolments.find((e) => e.academicYear.isCurrent) ?? before.enrolments[0] ?? null;
    const undo: StudentUndo = {
      statusBefore: before.status,
      deletedAt: changed.deletedAt.toISOString(),
      rolls: changed.rolls,
    };
    return this.bin.put({
      kind: 'STUDENT',
      entityId: before.id,
      label: recycleBinLabel(before.nameBn || before.nameEn || before.studentCode),
      summary: {
        kind: 'STUDENT',
        studentCode: before.studentCode,
        name: { nameBn: before.nameBn ?? '', nameEn: before.nameEn ?? '' },
        statusBefore: before.status,
        year: placement?.academicYear.name ?? null,
        classLevel: placement
          ? { nameBn: placement.classLevel.nameBn, nameEn: placement.classLevel.nameEn }
          : null,
        section: placement?.section?.name ?? null,
        roll: placement?.roll ?? null,
      },
      snapshot: { tables: [], undo: { ...undo } },
      heldFileIds: [],
    });
  }

  /**
   * Under the student's row lock (a deactivation or an edit waits): still as the deactivation
   * left them, else 409 STUDENT_CHANGED ("edit them directly"); back to ACTIVE counts against the
   * plan's student limit, as a return does (422 STUDENT_LIMIT), and takes a seat of the section of
   * their current year's class: one already full is 409 SECTION_FULL unless OWNER/ADMIN override
   * it (`overrideCapacity`, audited; the owner's decision of 22 Dec 2026, 7a). The status before
   * comes back and `deleted_at` is cleared; each released roll comes back where its enrolment is
   * still in that
   * section without a roll and no other student holds the number, else it is left out and the
   * answer says so (`rollsLeftOut`): the deactivation said the roll could be given to someone
   * else, and the student is not kept out for it. A roll taken by a write committing at the same
   * moment is 409 RESTORE_TAKEN with nothing changed (try again: it is then left out). Back ACTIVE
   * with no class in the current year (deactivated before the year began, so the promotion skipped
   * them), the answer names that year (`notEnrolledIn`): they are enrolled from the profile, as
   * the restore makes no enrolment (review round 3 of #168). Audited as the student's UPDATE with
   * `restoredFrom`.
   */
  async restore(
    item: LoadedBinItem,
    caller: BinCaller,
    options: BinRestoreOptions,
  ): Promise<BinRestoreNote> {
    const tx = this.db.tx;
    const undo = this.undo(item);
    const [row] = await tx.$queryRaw<{ status: string; deleted_at: Date | null }[]>`
      SELECT status::text AS status, deleted_at FROM students
      WHERE id = ${item.entityId}::uuid FOR UPDATE`;
    if (!row) throw parentGone('student');
    if (!asLeft({ status: row.status, deletedAt: row.deleted_at }, undo)) {
      throw apiError(409, 'STUDENT_CHANGED', 'The student was changed since; edit them directly');
    }
    let overridden: SeatOverride | null = null;
    if (undo.statusBefore === 'ACTIVE') {
      await assertStudentLimit(tx, this.context.requireTenantId());
      // Only an owner or admin reaches a student's restore; the override is theirs alone.
      overridden = await this.takeSeat(item.entityId, caller.isAdmin && options.overrideCapacity);
    }
    await tx.student.update({
      where: { id: item.entityId },
      data: { status: undo.statusBefore, deletedAt: null },
      select: { id: true },
    });
    const notEnrolledIn = await this.notEnrolledIn(item.entityId, undo.statusBefore);
    const back: ReleasedRoll[] = [];
    const leftOut: (ReleasedRoll & RecycleBinRollLeftOut)[] = [];
    for (const r of undo.rolls) {
      const [e] = await tx.$queryRaw<{ section_id: string | null; roll: number | null }[]>`
        SELECT section_id::text AS section_id, roll FROM enrolments
        WHERE id = ${r.enrolmentId}::uuid AND student_id = ${item.entityId}::uuid
        FOR UPDATE`;
      if (e?.section_id === r.sectionId && e.roll === null && !(await this.taken(r))) {
        await this.giveBack(r);
        back.push(r);
      } else {
        leftOut.push({ ...r, ...(await this.where(r)) });
      }
    }
    await this.audit.record({
      entity: 'student',
      entityId: item.entityId,
      action: 'UPDATE',
      oldValues: { status: 'INACTIVE', deletedAt: undo.deletedAt },
      newValues: {
        status: undo.statusBefore,
        softDeleted: false,
        rolls: back.map(({ enrolmentId, sectionId, roll }) => ({ enrolmentId, sectionId, roll })),
        rollsLeftOut: leftOut.map(({ enrolmentId, sectionId, roll }) => ({
          enrolmentId,
          sectionId,
          roll,
        })),
        notEnrolledIn,
        ...(overridden ? { capacityOverridden: true, ...overridden } : {}),
        restoredFrom: item.id,
      },
    });
    return {
      rollsLeftOut: leftOut.map(({ year, section, roll }) => ({ year, section, roll })),
      notEnrolledIn,
    };
  }

  /** The status before, each released roll and whether it can come back now, and any change. */
  async preview(item: LoadedBinItem): Promise<RecycleBinPreviewBody> {
    const tx = this.db.tx;
    const undo = this.undo(item);
    const row = await tx.student.findUnique({
      where: { id: item.entityId },
      select: { status: true, deletedAt: true },
    });
    const rolls: Extract<RecycleBinPreviewBody, { kind: 'STUDENT' }>['rolls'] = [];
    for (const r of undo.rolls) {
      const e = await tx.enrolment.findUnique({
        where: { id: r.enrolmentId },
        select: { studentId: true, sectionId: true, roll: true },
      });
      const free =
        e?.studentId === item.entityId &&
        e.sectionId === r.sectionId &&
        e.roll === null &&
        !(await this.taken(r));
      rolls.push({ ...(await this.where(r)), roll: r.roll, free });
    }
    return {
      kind: 'STUDENT',
      statusBefore: undo.statusBefore,
      changed: !row || !asLeft(row, undo),
      rolls,
      notEnrolledIn: await this.notEnrolledIn(item.entityId, undo.statusBefore),
    };
  }

  // ─────────────────────────── Helpers ───────────────────────────

  /**
   * The owner's decision of 22 Dec 2026 (7a): the student comes back into the section of their
   * current year's class (the restore changes no enrolment), so its capacity is checked as an
   * admission checks it (`seatsTaken`: ACTIVE students not deactivated; this one is not counted
   * yet). The section's row is locked first, as an admission locks it, so two restores (or a
   * restore and an admission) into one free seat take it one at a time. Already at or over its
   * capacity: 409 SECTION_FULL with the numbers and nothing changed, unless `override`; then what
   * was overridden, for the audit. No section, or no capacity set: never full (null).
   */
  private async takeSeat(studentId: string, override: boolean): Promise<SeatOverride | null> {
    const tx = this.db.tx;
    const [placed] = await tx.$queryRaw<{ section_id: string }[]>`
      SELECT e.section_id::text AS section_id
      FROM enrolments e JOIN academic_years y ON y.id = e.academic_year_id
      WHERE e.student_id = ${studentId}::uuid AND y.is_current AND e.section_id IS NOT NULL
      ORDER BY e.id
      LIMIT 1`;
    if (!placed) return null;
    const [section] = await tx.$queryRaw<{ name: string; capacity: number | null }[]>`
      SELECT name, capacity FROM sections WHERE id = ${placed.section_id}::uuid FOR UPDATE`;
    if (!section || section.capacity === null) return null;
    const enrolled = await seatsTaken(tx, placed.section_id);
    if (enrolled < section.capacity) return null;
    if (!override) {
      throw apiError(409, 'SECTION_FULL', 'The section is full', {
        sectionId: placed.section_id,
        sectionName: section.name,
        capacity: section.capacity,
        enrolled,
      });
    }
    return { sectionId: placed.section_id, capacity: section.capacity, enrolled };
  }

  /**
   * The current academic year's name when the student comes back ACTIVE with no enrolment in it;
   * else null (a leaver or a graduate is not expected to have one; no current year: nothing to say).
   */
  private async notEnrolledIn(
    studentId: string,
    statusBefore: StudentStatus,
  ): Promise<string | null> {
    if (statusBefore !== 'ACTIVE') return null;
    const tx = this.db.tx;
    const year = await tx.academicYear.findFirst({
      where: { isCurrent: true },
      select: { id: true, name: true },
    });
    if (!year) return null;
    const enrolled = await tx.enrolment.count({ where: { studentId, academicYearId: year.id } });
    return enrolled > 0 ? null : year.name;
  }

  /** Another enrolment of the section holds the number now. */
  private async taken(r: ReleasedRoll): Promise<boolean> {
    const other = await this.db.tx.enrolment.findFirst({
      where: { sectionId: r.sectionId, roll: r.roll },
      select: { id: true },
    });
    return other !== null;
  }

  /** The roll back on its enrolment; a number taken at this very moment: 409, nothing changed. */
  private async giveBack(r: ReleasedRoll): Promise<void> {
    try {
      await this.db.tx.enrolment.update({
        where: { id: r.enrolmentId },
        data: { roll: r.roll },
        select: { id: true },
      });
    } catch (error) {
      if (pgCode(error) === '23505') {
        throw apiError(409, 'RESTORE_TAKEN', 'The roll was given to someone else just now', {
          taken: 'roll',
          roll: r.roll,
        });
      }
      throw error;
    }
  }

  /** The year's and the section's names, for the screen (empty when the section is gone). */
  private async where(r: ReleasedRoll): Promise<{ year: string; section: string }> {
    const section = await this.db.tx.section.findUnique({
      where: { id: r.sectionId },
      select: { name: true, academicYear: { select: { name: true } } },
    });
    return { year: section?.academicYear.name ?? '', section: section?.name ?? '' };
  }

  private undo(item: LoadedBinItem): StudentUndo {
    const u = item.snapshot.undo as Partial<StudentUndo> | undefined;
    if (
      !u ||
      !STUDENT_STATUSES.includes(u.statusBefore as StudentStatus) ||
      typeof u.deletedAt !== 'string' ||
      !Array.isArray(u.rolls)
    ) {
      throw new InternalServerErrorException('A student item without what its delete changed');
    }
    return u as StudentUndo;
  }
}
