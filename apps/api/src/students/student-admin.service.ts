import { Injectable, NotFoundException } from '@nestjs/common';
import type { GuardianRelation, Prisma } from '@jantrik/db';
import {
  dateFromDb,
  dateToDb,
  todayAt,
  type IsoDate,
  type LeaveInput,
  type StudentProfile,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { AttendanceUsage } from '../attendance/attendance-usage.js';
import { ExamUsage } from '../exams/setup/exam-usage.js';
import { SubjectChoicesCopier } from '../exams/setup/subject-choices-copier.js';
import { FeeUsage } from '../fees/fee-usage.js';
import { Db } from '../tenancy/db.service.js';
import { GuardianLinker } from './guardian-linker.service.js';
import { StudentAccess } from './student-access.service.js';
import { StudentBinAdapter } from './student-bin.adapter.js';
import { StudentCodesService } from './student-codes.service.js';
import { assertStudentLimit } from './student-limit.js';
import { StudentReturnHooks } from './student-return-hooks.js';

export interface StudentFieldsInput {
  nameBn?: string | null;
  nameEn?: string | null;
  dateOfBirth?: IsoDate | null;
  gender?: 'MALE' | 'FEMALE' | 'OTHER' | null;
  religion?: 'ISLAM' | 'HINDUISM' | 'CHRISTIANITY' | 'BUDDHISM' | 'OTHER' | null;
  bloodGroup?:
    | 'A_POSITIVE'
    | 'A_NEGATIVE'
    | 'B_POSITIVE'
    | 'B_NEGATIVE'
    | 'AB_POSITIVE'
    | 'AB_NEGATIVE'
    | 'O_POSITIVE'
    | 'O_NEGATIVE'
    | null;
  birthRegistrationNo?: string | null;
  fatherNameBn?: string | null;
  fatherNameEn?: string | null;
  motherNameBn?: string | null;
  motherNameEn?: string | null;
  presentAddress?: string | null;
  permanentAddress?: string | null;
  studentCode?: string | null;
  /** Required when the code changes (SID-2). */
  codeChangeReason?: string;
}

export interface GuardianInput {
  phone: string;
  nameBn: string | null;
  nameEn: string | null;
  relation: GuardianRelation;
  isPrimary: boolean;
  occupation: string | null;
  /** Pick this guardian of the institute, or add a new one on a phone others have (#6). */
  guardianId?: string | null;
  createNew?: boolean;
}

export interface EnrolmentInput {
  academicYearId: string;
  classLevelId: string;
  sectionId: string | null;
  studyGroupId: string | null;
  roll: number | null;
}

export type AdmissionData = StudentFieldsInput & {
  guardians: GuardianInput[];
  enrolment: EnrolmentInput;
};

const STUDENT_COLUMNS = [
  'nameBn',
  'nameEn',
  'gender',
  'religion',
  'bloodGroup',
  'birthRegistrationNo',
  'fatherNameBn',
  'fatherNameEn',
  'motherNameBn',
  'motherNameEn',
  'presentAddress',
  'permanentAddress',
  'studentCode',
] as const;

/**
 * Admission, profile edits, guardians, transfers and deactivation (OWNER/ADMIN). All through the
 * request RLS transaction; every id from the body is looked up under RLS first, so another
 * tenant's year/class/section/group is simply "not found". Everything is audited.
 */
@Injectable()
export class StudentAdminService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly codes: StudentCodesService,
    private readonly guardians: GuardianLinker,
    private readonly access: StudentAccess,
    private readonly clock: Clock,
    private readonly choices: SubjectChoicesCopier,
    private readonly attendanceUsage: AttendanceUsage,
    private readonly examUsage: ExamUsage,
    private readonly feeUsage: FeeUsage,
    private readonly returnHooks: StudentReturnHooks,
    private readonly bin: StudentBinAdapter,
  ) {}

  private get tenantId(): string {
    return this.context.requirePrincipal().tenantId!;
  }

  // ─────────────────────────── Admission ───────────────────────────

  /**
   * `fromApplication`: an approved admission application (sprint 1 P3a), always a new child, so the
   * December rule below holds even when the institute already marked that year current (P3-a18).
   */
  async admit(
    input: AdmissionData,
    opts: { fromApplication?: boolean } = {},
  ): Promise<StudentProfile> {
    const tx = this.db.tx;
    await this.assertStudentLimit();
    const { year, classCode } = await this.checkEnrolment(input.enrolment, null);
    await this.checkUnique(input.birthRegistrationNo ?? null, input.studentCode ?? null, null);
    const yearNumber = year.startDate.getUTCFullYear();
    // A typed or imported code is kept as given; one that fits the pattern moves its counter.
    if (input.studentCode) await this.codes.noteTaken(input.studentCode, yearNumber);
    const studentCode = input.studentCode ?? (await this.codes.next(yearNumber, classCode));
    // A child admitted into a year that has not started and is not current yet (in December, for
    // January) owes from that year's start (decision P3-K): recorded now, never derived later.
    // A current year that has not started is an institute's first year (existing students typed
    // in, P3-a10) or an early switch: only an approved application is known to be a new child.
    const tenant = await tx.tenant.findFirstOrThrow({ select: { timezone: true } });
    const yearStart = dateFromDb(year.startDate);
    const admissionDateForDues =
      (opts.fromApplication || !year.isCurrent) &&
      yearStart > todayAt(tenant.timezone, this.clock.now())
        ? year.startDate
        : null;

    const student = await tx.student.create({
      data: {
        tenantId: this.tenantId,
        ...pickStudent(input),
        studentCode,
        dateOfBirth: input.dateOfBirth ? dateToDb(input.dateOfBirth) : null,
        admissionDateForDues,
      },
      select: { id: true },
    });
    const enrolment = await tx.enrolment.create({
      data: { tenantId: this.tenantId, studentId: student.id, ...input.enrolment },
      select: { id: true },
    });
    const linked = [];
    for (const g of input.guardians) {
      const guardian = await this.guardians.findOrCreate(g);
      await this.guardians.link(student.id, guardian.id, g.relation, g.isPrimary);
      linked.push({
        guardianId: guardian.id,
        phone: g.phone,
        relation: g.relation,
        isPrimary: g.isPrimary,
        newGuardian: guardian.created,
        picked: Boolean(g.guardianId),
      });
    }
    await this.audit.record({
      entity: 'student',
      entityId: student.id,
      action: 'CREATE',
      newValues: {
        ...pickStudent(input),
        studentCode,
        dateOfBirth: input.dateOfBirth ?? null,
        admissionDateForDues: admissionDateForDues ? yearStart : null,
        enrolmentId: enrolment.id,
        enrolment: { ...input.enrolment },
        guardians: linked,
      },
    });
    return this.profile(student.id);
  }

  /**
   * The plan's student limit (set by Jantrik, tenant_subscriptions): room for `adding` more ACTIVE
   * students, else 422 STUDENT_LIMIT. A per-institute lock (held to the end of the transaction)
   * makes two admissions, an admission and an import row, or a return, take the last place one at
   * a time. Also used by undoing a promotion run, which makes its leavers ACTIVE again (workload
   * item e).
   */
  async assertStudentLimit(adding = 1): Promise<void> {
    await assertStudentLimit(this.db.tx, this.tenantId, adding);
  }

  /** The plan's student limit and the ACTIVE students now (no lock: for a preview), or null. */
  async studentLimitState(): Promise<{ limit: number; active: number } | null> {
    const tx = this.db.tx;
    const plan = await tx.tenantSubscription.findFirst({ select: { studentLimit: true } });
    if (plan?.studentLimit == null) return null;
    const active = await tx.student.count({ where: { status: 'ACTIVE', deletedAt: null } });
    return { limit: plan.studentLimit, active };
  }

  /**
   * Enrolment rules: the year, class level (active), section (active, in that year and class
   * level), group (active); the roll needs a section and must be free there; capacity respected.
   * `exceptEnrolmentId`: the enrolment being moved (transfer), which doesn't count against it.
   */
  async checkEnrolment(e: EnrolmentInput, exceptEnrolmentId: string | null) {
    const tx = this.db.tx;
    const year = await tx.academicYear.findUnique({
      where: { id: e.academicYearId },
      select: { id: true, startDate: true, isCurrent: true },
    });
    if (!year) throw new NotFoundException('Academic year not found');
    const classLevel = await tx.classLevel.findUnique({
      where: { id: e.classLevelId },
      select: { isActive: true, code: true },
    });
    if (!classLevel) throw new NotFoundException('Class level not found');
    if (!classLevel.isActive)
      throw apiError(422, 'INACTIVE', 'This class level is deactivated', { field: 'classLevelId' });
    if (e.sectionId) {
      const section = await tx.section.findUnique({
        where: { id: e.sectionId },
        select: { academicYearId: true, classLevelId: true, isActive: true, capacity: true },
      });
      if (!section) throw new NotFoundException('Section not found');
      if (section.academicYearId !== e.academicYearId || section.classLevelId !== e.classLevelId) {
        throw apiError(422, 'SECTION_MISMATCH', 'The section is not in that year and class', {
          field: 'sectionId',
        });
      }
      if (!section.isActive)
        throw apiError(422, 'INACTIVE', 'This section is deactivated', { field: 'sectionId' });
      if (section.capacity !== null) {
        // Lock the section so two admissions cannot both take the last seat.
        await tx.$queryRaw`SELECT id FROM sections WHERE id = ${e.sectionId}::uuid FOR UPDATE`;
        const enrolled = await tx.enrolment.count({
          where: {
            sectionId: e.sectionId,
            // Only students still here take a seat: a leaver frees theirs (review round 2).
            student: { deletedAt: null, status: 'ACTIVE' },
            ...(exceptEnrolmentId ? { id: { not: exceptEnrolmentId } } : {}),
          },
        });
        if (enrolled >= section.capacity) {
          throw apiError(422, 'SECTION_FULL', 'The section is full', {
            field: 'sectionId',
            capacity: section.capacity,
          });
        }
      }
      if (e.roll !== null) await this.assertRollFree(e.sectionId, e.roll, exceptEnrolmentId);
    } else if (e.roll !== null) {
      throw apiError(422, 'ROLL_NEEDS_SECTION', 'A roll needs a section', { field: 'roll' });
    }
    if (e.studyGroupId) {
      const group = await tx.studyGroup.findUnique({
        where: { id: e.studyGroupId },
        select: { isActive: true },
      });
      if (!group) throw new NotFoundException('Study group not found');
      if (!group.isActive)
        throw apiError(422, 'INACTIVE', 'This study group is deactivated', {
          field: 'studyGroupId',
        });
    }
    return { year, classCode: classLevel.code };
  }

  private async assertRollFree(sectionId: string, roll: number, exceptEnrolmentId: string | null) {
    const taken = await this.db.tx.enrolment.findFirst({
      where: { sectionId, roll, ...(exceptEnrolmentId ? { id: { not: exceptEnrolmentId } } : {}) },
      select: { id: true },
    });
    if (taken)
      throw apiError(409, 'ROLL_TAKEN', 'This roll is already taken in the section', {
        field: 'roll',
      });
  }

  /** birth_registration_no and student_code are unique per tenant (deactivated students too). */
  async checkUnique(birthReg: string | null, code: string | null, exceptStudentId: string | null) {
    const tx = this.db.tx;
    const not = exceptStudentId ? { id: { not: exceptStudentId } } : {};
    if (
      birthReg &&
      (await tx.student.findFirst({
        where: { birthRegistrationNo: birthReg, ...not },
        select: { id: true },
      }))
    ) {
      throw apiError(409, 'DUPLICATE', 'Another student has this birth registration number', {
        field: 'birthRegistrationNo',
      });
    }
    if (code && (await this.codes.isTaken(code, exceptStudentId ?? undefined))) {
      throw apiError(409, 'DUPLICATE', 'Another student has (or had) this student code', {
        field: 'studentCode',
      });
    }
  }

  // ─────────────────────────── Profile ───────────────────────────

  /**
   * GET /students/:id: the full record for OWNER/ADMIN and the teachers of the student's
   * current-year section; for other teachers (and for deactivated students) only the basics:
   * name, code, status and the current class/section/roll. The removed fields are not in the
   * JSON at all (null / empty), not just hidden by the UI.
   */
  async view(id: string): Promise<StudentProfile> {
    const p = await this.profile(id);
    const scope = await this.access.scope();
    const current = p.enrolments.find((e) => e.academicYear.isCurrent);
    // A deactivated student's full record is for OWNER/ADMIN only.
    if (scope.full || (!p.deletedAt && StudentAccess.sees(scope, current?.section?.id))) return p;
    return {
      ...p,
      access: 'basic',
      dateOfBirth: null,
      gender: null,
      religion: null,
      bloodGroup: null,
      birthRegistrationNo: null,
      fatherNameBn: null,
      fatherNameEn: null,
      motherNameBn: null,
      motherNameEn: null,
      presentAddress: null,
      permanentAddress: null,
      leaveReason: null,
      photoId: null,
      guardians: [],
      // The basics: the current class/section/roll, not the history.
      enrolments: current ? [current] : [],
    };
  }

  async profile(id: string): Promise<StudentProfile> {
    const s = await this.db.tx.student.findUnique({
      where: { id },
      include: {
        guardians: {
          orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
          include: {
            guardian: {
              select: {
                id: true,
                nameBn: true,
                nameEn: true,
                phone: true,
                occupation: true,
                user: {
                  select: {
                    memberships: {
                      where: { role: 'GUARDIAN', status: 'ACTIVE' },
                      select: { id: true },
                    },
                  },
                },
              },
            },
          },
        },
        enrolments: {
          orderBy: { academicYear: { startDate: 'desc' } },
          include: {
            academicYear: { select: { id: true, name: true, isCurrent: true } },
            classLevel: { select: { id: true, nameBn: true, nameEn: true } },
            section: { select: { id: true, name: true } },
            studyGroup: { select: { id: true, nameBn: true, nameEn: true } },
          },
        },
      },
    });
    if (!s) throw new NotFoundException('Student not found');
    return {
      id: s.id,
      studentCode: s.studentCode,
      nameBn: s.nameBn,
      nameEn: s.nameEn,
      dateOfBirth: s.dateOfBirth ? dateFromDb(s.dateOfBirth) : null,
      gender: s.gender,
      religion: s.religion,
      bloodGroup: s.bloodGroup,
      birthRegistrationNo: s.birthRegistrationNo,
      fatherNameBn: s.fatherNameBn,
      fatherNameEn: s.fatherNameEn,
      motherNameBn: s.motherNameBn,
      motherNameEn: s.motherNameEn,
      presentAddress: s.presentAddress,
      permanentAddress: s.permanentAddress,
      photoId: s.photoFileId,
      status: s.status,
      leftOn: s.leftOn ? dateFromDb(s.leftOn) : null,
      leaveReason: s.leaveReason,
      deletedAt: s.deletedAt?.toISOString() ?? null,
      createdAt: s.createdAt.toISOString(),
      access: 'full',
      guardians: s.guardians.map((l) => ({
        linkId: l.id,
        guardianId: l.guardian.id,
        nameBn: l.guardian.nameBn,
        nameEn: l.guardian.nameEn,
        phone: l.guardian.phone,
        occupation: l.guardian.occupation,
        relation: l.relation,
        isPrimary: l.isPrimary,
        canLogIn: (l.guardian.user?.memberships.length ?? 0) > 0,
      })),
      enrolments: s.enrolments.map((e) => ({
        id: e.id,
        academicYear: e.academicYear,
        classLevel: e.classLevel,
        section: e.section,
        studyGroup: e.studyGroup,
        roll: e.roll,
      })),
    };
  }

  async update(id: string, input: StudentFieldsInput): Promise<StudentProfile> {
    const before = await this.active(id);
    const nameBn = 'nameBn' in input ? input.nameBn : before.nameBn;
    const nameEn = 'nameEn' in input ? input.nameEn : before.nameEn;
    if (!nameBn && !nameEn) {
      throw apiError(422, 'NAME_REQUIRED', 'A name in Bangla or English is required', {
        field: 'nameBn',
      });
    }
    await this.checkUnique(input.birthRegistrationNo ?? null, input.studentCode ?? null, id);
    // SID-2: a new code needs a reason; the old one is retired, never given again.
    const codeChanged = input.studentCode !== undefined && input.studentCode !== before.studentCode;
    if (codeChanged) {
      if (!input.codeChangeReason) {
        throw apiError(422, 'REASON_REQUIRED', 'Say why the student code changes', {
          field: 'codeChangeReason',
        });
      }
      await this.db.tx.retiredStudentCode.create({
        data: {
          tenantId: this.tenantId,
          code: before.studentCode,
          studentId: id,
          reason: input.codeChangeReason,
          retiredById: this.context.requirePrincipal().userId,
        },
      });
      await this.codes.noteTaken(input.studentCode!, await this.codes.currentYear());
    }
    const data = {
      ...pickStudent(input),
      ...(input.dateOfBirth !== undefined
        ? { dateOfBirth: input.dateOfBirth ? dateToDb(input.dateOfBirth) : null }
        : {}),
    };
    await this.db.tx.student.update({ where: { id }, data });
    const after = await this.profile(id);
    const changed = Object.keys(data) as (keyof StudentProfile)[];
    await this.audit.record({
      entity: 'student',
      entityId: id,
      action: 'UPDATE',
      oldValues: Object.fromEntries(
        changed.map((k) => [k, before[k] ?? null]),
      ) as Prisma.InputJsonValue,
      newValues: {
        ...Object.fromEntries(changed.map((k) => [k, after[k] ?? null])),
        ...(codeChanged ? { codeChangeReason: input.codeChangeReason } : {}),
      } as Prisma.InputJsonValue,
    });
    return after;
  }

  // ─────────────────────────── Guardians ───────────────────────────

  async addGuardian(studentId: string, g: GuardianInput): Promise<StudentProfile> {
    const before = await this.active(studentId);
    if (before.guardians.some((x) => x.phone === g.phone)) {
      throw apiError(409, 'ALREADY_LINKED', 'This guardian is already linked', { field: 'phone' });
    }
    if (before.guardians.length >= 4)
      throw apiError(422, 'TOO_MANY_GUARDIANS', 'At most 4 guardians');
    const guardian = await this.guardians.findOrCreate(g);
    const isPrimary = g.isPrimary || before.guardians.length === 0;
    const linkId = await this.guardians.link(studentId, guardian.id, g.relation, isPrimary);
    await this.audit.record({
      entity: 'student_guardian',
      entityId: linkId,
      action: 'CREATE',
      newValues: {
        studentId,
        guardianId: guardian.id,
        phone: g.phone,
        relation: g.relation,
        isPrimary,
        newGuardian: guardian.created,
      },
    });
    return this.profile(studentId);
  }

  async updateGuardian(
    studentId: string,
    linkId: string,
    input: {
      relation?: GuardianRelation;
      isPrimary?: true;
      nameBn?: string | null;
      nameEn?: string | null;
      occupation?: string | null;
    },
  ): Promise<StudentProfile> {
    const tx = this.db.tx;
    const before = await this.active(studentId);
    const link = before.guardians.find((l) => l.linkId === linkId);
    if (!link) throw new NotFoundException('Guardian link not found');
    if (input.isPrimary && !link.isPrimary) {
      await tx.studentGuardian.updateMany({
        where: { studentId, isPrimary: true },
        data: { isPrimary: false },
      });
    }
    await tx.studentGuardian.update({
      where: { id: linkId },
      data: { relation: input.relation, ...(input.isPrimary ? { isPrimary: true } : {}) },
    });
    const guardianData = {
      ...(input.nameBn !== undefined ? { nameBn: input.nameBn } : {}),
      ...(input.nameEn !== undefined ? { nameEn: input.nameEn } : {}),
      ...(input.occupation !== undefined ? { occupation: input.occupation } : {}),
    };
    if (Object.keys(guardianData).length > 0) {
      const nameBn = 'nameBn' in input ? input.nameBn : link.nameBn;
      const nameEn = 'nameEn' in input ? input.nameEn : link.nameEn;
      if (!nameBn && !nameEn) {
        throw apiError(422, 'NAME_REQUIRED', 'A guardian needs a name', { field: 'nameBn' });
      }
      await tx.guardian.update({ where: { id: link.guardianId }, data: guardianData });
    }
    await this.audit.record({
      entity: 'student_guardian',
      entityId: linkId,
      action: 'UPDATE',
      oldValues: {
        relation: link.relation,
        isPrimary: link.isPrimary,
        nameBn: link.nameBn,
        nameEn: link.nameEn,
        occupation: link.occupation,
      },
      newValues: { ...input },
    });
    return this.profile(studentId);
  }

  async removeGuardian(studentId: string, linkId: string): Promise<StudentProfile> {
    const before = await this.active(studentId);
    const link = before.guardians.find((l) => l.linkId === linkId);
    if (!link) throw new NotFoundException('Guardian link not found');
    if (before.guardians.length === 1)
      throw apiError(409, 'GUARDIAN_REQUIRED', 'A student needs a guardian');
    if (link.isPrimary)
      throw apiError(409, 'PRIMARY_REQUIRED', 'Make another guardian primary first');
    await this.db.tx.studentGuardian.delete({ where: { id: linkId } });
    await this.audit.record({
      entity: 'student_guardian',
      entityId: linkId,
      action: 'DELETE',
      oldValues: {
        studentId,
        guardianId: link.guardianId,
        phone: link.phone,
        relation: link.relation,
      },
    });
    return this.profile(studentId);
  }

  // ─────────────────────────── Enrolment ───────────────────────────

  /** Move to another section of the same year and class level (new roll optional). */
  async transfer(
    studentId: string,
    input: { sectionId: string; roll: number | null },
  ): Promise<StudentProfile> {
    const tx = this.db.tx;
    const before = await this.active(studentId);
    const current = before.enrolments.find((e) => e.academicYear.isCurrent) ?? null;
    if (!current) throw apiError(422, 'NOT_ENROLLED', 'Not enrolled in the current year');
    if (current.section?.id === input.sectionId)
      throw apiError(422, 'SAME_SECTION', 'Already in this section', { field: 'sectionId' });
    await this.checkEnrolment(
      {
        academicYearId: current.academicYear.id,
        classLevelId: current.classLevel.id,
        sectionId: input.sectionId,
        studyGroupId: null,
        roll: input.roll,
      },
      current.id,
    );
    await tx.enrolment.update({
      where: { id: current.id },
      data: { sectionId: input.sectionId, roll: input.roll },
    });
    await this.audit.record({
      entity: 'enrolment',
      entityId: current.id,
      action: 'UPDATE',
      oldValues: { sectionId: current.section?.id ?? null, roll: current.roll },
      newValues: { sectionId: input.sectionId, roll: input.roll, reason: 'transfer' },
    });
    return this.profile(studentId);
  }

  /** Enrol in a year the student has no enrolment in yet. */
  async enrol(studentId: string, input: EnrolmentInput): Promise<StudentProfile> {
    const before = await this.active(studentId);
    if (before.enrolments.some((e) => e.academicYear.id === input.academicYearId)) {
      throw apiError(409, 'ALREADY_ENROLLED', 'Already enrolled in that year', {
        field: 'academicYearId',
      });
    }
    await this.checkEnrolment(input, null);
    const row = await this.db.tx.enrolment.create({
      data: { tenantId: this.tenantId, studentId, ...input },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'enrolment',
      entityId: row.id,
      action: 'CREATE',
      newValues: { studentId, ...input },
    });
    return this.profile(studentId);
  }

  /**
   * Soft delete: deleted_at + INACTIVE. Rolls are released (set to NULL) so the numbers can be
   * given to others; the old rolls stay in the audit log. Kept in the recycle bin first, in this
   * transaction (the owner's decision of 20 Dec 2026, 7a): an item with the status before and the
   * released rolls, so OWNER/ADMIN can restore the student for 30 days (StudentBinAdapter). The
   * student's row is locked first: two deactivations at once, the second waits and answers 409
   * DEACTIVATED (one item), and a restore from the bin waits for it.
   */
  async deactivate(studentId: string): Promise<StudentProfile> {
    const tx = this.db.tx;
    await tx.$queryRaw`SELECT id FROM students WHERE id = ${studentId}::uuid FOR UPDATE`;
    const before = await this.active(studentId);
    // Current year only: past years' rolls stay on their records. Read under their row locks, so
    // the item records exactly what this releases.
    const released = await tx.$queryRaw<
      { enrolment_id: string; section_id: string; roll: number }[]
    >`
      SELECT e.id::text AS enrolment_id, e.section_id::text AS section_id, e.roll
      FROM enrolments e JOIN academic_years y ON y.id = e.academic_year_id
      WHERE e.student_id = ${studentId}::uuid AND e.roll IS NOT NULL AND y.is_current
      ORDER BY e.id
      FOR UPDATE OF e`;
    const deletedAt = new Date();
    await tx.student.update({
      where: { id: studentId },
      data: { deletedAt, status: 'INACTIVE' },
    });
    if (released.length > 0) {
      await tx.enrolment.updateMany({
        where: { id: { in: released.map((r) => r.enrolment_id) } },
        data: { roll: null },
      });
    }
    const binItemId = await this.bin.keep(before, {
      deletedAt,
      rolls: released.map((r) => ({
        enrolmentId: r.enrolment_id,
        sectionId: r.section_id,
        roll: r.roll,
      })),
    });
    await this.audit.record({
      entity: 'student',
      entityId: studentId,
      action: 'DELETE',
      oldValues: {
        status: before.status,
        rolls: before.enrolments.map((e) => ({
          enrolmentId: e.id,
          sectionId: e.section?.id ?? null,
          roll: e.roll,
        })),
      },
      newValues: { status: 'INACTIVE', softDeleted: true, binItemId },
    });
    return this.profile(studentId);
  }

  /**
   * Corrects a placement in a year that is not current yet (P5-L: an applied promotion is final,
   * so a student promoted or kept back by mistake is fixed here): class, section and study group,
   * with the same checks as an enrolment (active class, section of that year and class, capacity),
   * the roll cleared. Only while nothing of that year depends on the placement yet: no
   * attendance, exam roster or fee dues there (409 ENROLMENT_IN_USE). Moving to another class
   * removes that year's subject choices of the old class's subjects. Audited.
   */
  async changePlacement(
    studentId: string,
    enrolmentId: string,
    input: { classLevelId: string; sectionId: string | null; studyGroupId: string | null },
  ): Promise<StudentProfile> {
    const tx = this.db.tx;
    // Lock first, then read (review round 2): the enrolment for the change, the two years
    // against a switch of the current year meanwhile.
    const [locked] = await tx.$queryRaw<{ academic_year_id: string }[]>`
      SELECT academic_year_id FROM enrolments
      WHERE id = ${enrolmentId}::uuid AND student_id = ${studentId}::uuid FOR UPDATE`;
    if (!locked) throw new NotFoundException('Enrolment not found');
    await tx.$queryRaw`
      SELECT id FROM academic_years
      WHERE id = ${locked.academic_year_id}::uuid OR is_current FOR SHARE`;
    const before = await this.active(studentId);
    const e = before.enrolments.find((x) => x.id === enrolmentId);
    if (!e) throw new NotFoundException('Enrolment not found');
    const [year, current] = await Promise.all([
      tx.academicYear.findUniqueOrThrow({
        where: { id: e.academicYear.id },
        select: { id: true, startDate: true, isCurrent: true },
      }),
      tx.academicYear.findFirst({ where: { isCurrent: true }, select: { startDate: true } }),
    ]);
    if (year.isCurrent || (current && year.startDate.getTime() <= current.startDate.getTime()))
      throw apiError(422, 'NOT_A_NEW_YEAR', 'Only a year that is not current yet; use a transfer', {
        field: 'enrolmentId',
      });
    const [attendance, exams, dues] = await Promise.all([
      this.attendanceUsage.recordsInYear(studentId, year.id),
      this.examUsage.candidatesInYear(studentId, year.id),
      this.feeUsage.duesInYear(studentId, year.id),
    ]);
    if (attendance + exams + dues > 0)
      throw apiError(409, 'ENROLMENT_IN_USE', 'This year already has records for the student', {
        attendance,
        exams,
        dues,
      });
    await this.checkEnrolment(
      {
        academicYearId: year.id,
        classLevelId: input.classLevelId,
        sectionId: input.sectionId,
        studyGroupId: input.studyGroupId,
        roll: null,
      },
      enrolmentId,
    );
    const removedChoices =
      e.classLevel.id === input.classLevelId && (e.studyGroup?.id ?? null) === input.studyGroupId
        ? []
        : await this.choices.removeNotTaken(
            studentId,
            year.id,
            input.classLevelId,
            input.studyGroupId,
          );
    await tx.enrolment.update({
      where: { id: enrolmentId },
      data: {
        classLevelId: input.classLevelId,
        sectionId: input.sectionId,
        studyGroupId: input.studyGroupId,
        roll: null,
      },
    });
    await this.audit.record({
      entity: 'enrolment',
      entityId: enrolmentId,
      action: 'UPDATE',
      oldValues: {
        classLevelId: e.classLevel.id,
        sectionId: e.section?.id ?? null,
        studyGroupId: e.studyGroup?.id ?? null,
        roll: e.roll,
      },
      newValues: { ...input, roll: null, reason: 'placement', removedChoices },
    });
    return this.profile(studentId);
  }

  // ─────────────────────────── Leaving (P5, S14) ───────────────────────────

  /**
   * The student leaves (graduated, transferred, dropped out, or inactive) on a date, with an
   * optional reason. Not a deletion: the ledger, the counter and history still find them; they
   * drop out of attendance, the due list and new dues (all read ACTIVE students). Rolls are kept
   * (history; a return finds them in place). Only an ACTIVE student leaves: the conditional
   * update makes two leaves at once answer ALREADY_LEFT to the second.
   */
  async leave(studentId: string, input: LeaveInput): Promise<StudentProfile> {
    const before = await this.active(studentId);
    if (before.status !== 'ACTIVE')
      throw apiError(422, 'ALREADY_LEFT', 'This student has already left', {
        status: before.status,
      });
    const { count } = await this.db.tx.student.updateMany({
      where: { id: studentId, status: 'ACTIVE', deletedAt: null },
      data: { status: input.status, leftOn: dateToDb(input.leftOn), leaveReason: input.reason },
    });
    if (count === 0) throw apiError(422, 'ALREADY_LEFT', 'This student has already left');
    await this.audit.record({
      entity: 'student',
      entityId: studentId,
      action: 'UPDATE',
      oldValues: { status: before.status },
      newValues: { status: input.status, leftOn: input.leftOn, leaveReason: input.reason },
    });
    return this.profile(studentId);
  }

  /**
   * A leaver's leaving corrected (sprint 1 P9b: a TC reissued with the right date, status or
   * reason; review round 1 of #57, item 5): the student stays a leaver (never ACTIVE here), so no
   * dues are generated; audited with the old values.
   */
  async correctLeaving(studentId: string, input: LeaveInput): Promise<void> {
    const before = await this.active(studentId);
    if (before.status === 'ACTIVE') throw apiError(422, 'NOT_LEFT', 'This student has not left');
    const { count } = await this.db.tx.student.updateMany({
      where: { id: studentId, status: { not: 'ACTIVE' }, deletedAt: null },
      data: { status: input.status, leftOn: dateToDb(input.leftOn), leaveReason: input.reason },
    });
    if (count === 0) throw apiError(422, 'NOT_LEFT', 'This student has not left');
    await this.audit.record({
      entity: 'student',
      entityId: studentId,
      action: 'UPDATE',
      oldValues: {
        status: before.status,
        leftOn: before.leftOn,
        leaveReason: before.leaveReason,
      },
      newValues: {
        status: input.status,
        leftOn: input.leftOn,
        leaveReason: input.reason,
        corrected: true,
      },
    });
  }

  /**
   * A leaver comes back (P5-J): ACTIVE again, the date and reason cleared. They count against
   * the student limit again, so the limit is checked as for an admission.
   */
  async returnStudent(studentId: string): Promise<StudentProfile> {
    const before = await this.active(studentId);
    if (before.status === 'ACTIVE') throw apiError(422, 'NOT_LEFT', 'This student has not left');
    await this.assertStudentLimit();
    const { count } = await this.db.tx.student.updateMany({
      where: { id: studentId, status: { not: 'ACTIVE' }, deletedAt: null },
      data: { status: 'ACTIVE', leftOn: null, leaveReason: null },
    });
    if (count === 0) throw apiError(422, 'NOT_LEFT', 'This student has not left');
    await this.audit.record({
      entity: 'student',
      entityId: studentId,
      action: 'UPDATE',
      oldValues: {
        status: before.status,
        leftOn: before.leftOn,
        leaveReason: before.leaveReason,
      },
      newValues: { status: 'ACTIVE', returned: true },
    });
    // In this transaction: the documents module revokes the live TC (sprint 1 P9b).
    await this.returnHooks.returned(studentId);
    return this.profile(studentId);
  }

  /** A student that exists and is not deactivated (writes need that). */
  private async active(id: string): Promise<StudentProfile> {
    const s = await this.profile(id);
    if (s.deletedAt) throw apiError(409, 'DEACTIVATED', 'This student is deactivated');
    return s;
  }
}

function pickStudent(input: StudentFieldsInput) {
  const out: Record<string, unknown> = {};
  for (const k of STUDENT_COLUMNS)
    if (input[k] !== undefined && !(k === 'studentCode' && input[k] === null)) out[k] = input[k];
  // studentCode is never null here (null = "generate one" is handled by the caller).
  return out as Omit<StudentFieldsInput, 'dateOfBirth' | 'studentCode'> & { studentCode?: string };
}
