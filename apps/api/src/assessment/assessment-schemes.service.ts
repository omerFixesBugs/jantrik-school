import { isDeepStrictEqual } from 'node:util';
import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@jantrik/db';
import {
  assessmentSource,
  findAssessmentPreset,
  presetContent,
  type AssessmentAssignmentsResponse,
  type AssessmentSchemeContent,
  type AssessmentSchemeView,
  type AssessmentSchemesResponse,
  type CreateAssessmentSchemeInput,
  type PutAssessmentAssignmentInput,
  type UpdateAssessmentSchemeInput,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

const SCHEME_SELECT = {
  id: true,
  nameBn: true,
  nameEn: true,
  presetKey: true,
  spec: true,
  version: true,
  retiredAt: true,
  updatedAt: true,
  _count: { select: { assignments: true } },
} as const;

type SchemeRow = Prisma.AssessmentSchemeGetPayload<{ select: typeof SCHEME_SELECT }>;

function view(row: SchemeRow): AssessmentSchemeView {
  return {
    id: row.id,
    nameBn: row.nameBn,
    nameEn: row.nameEn,
    presetKey: row.presetKey,
    content: row.spec as unknown as AssessmentSchemeContent,
    version: row.version,
    retired: row.retiredAt !== null,
    assignmentCount: row._count.assignments,
    updatedAt: row.updatedAt.toISOString(),
  };
}

const asJson = (content: AssessmentSchemeContent) => content as unknown as Prisma.InputJsonObject;

/**
 * An institute's assessment schemes and which class (or subject) uses which in a year (flexible
 * assessment FA1, docs/plans/flexible-assessment.md). OWNER/ADMIN, module EXAMS. Every write is
 * audited. Nothing here changes a result yet: publishing with a scheme comes in FA3, which also
 * locks a scheme a published result used (an edit there makes a new version).
 */
@Injectable()
export class AssessmentSchemesService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
  ) {}

  private get tenantId(): string {
    return this.context.requireTenantId();
  }

  async list(): Promise<AssessmentSchemesResponse> {
    const rows = await this.db.tx.assessmentScheme.findMany({
      // A teacher's override copy (FA3b) is not the office's to list, edit or assign.
      where: { override: null },
      select: SCHEME_SELECT,
      orderBy: [{ retiredAt: { sort: 'asc', nulls: 'first' } }, { nameBn: 'asc' }, { id: 'asc' }],
    });
    return { schemes: rows.map(view) };
  }

  async one(id: string): Promise<AssessmentSchemeView> {
    const row = await this.db.tx.assessmentScheme.findFirst({
      where: { id, override: null },
      select: SCHEME_SELECT,
    });
    if (!row) throw new NotFoundException('No such assessment scheme');
    return view(row);
  }

  async create(input: CreateAssessmentSchemeInput): Promise<AssessmentSchemeView> {
    let data: {
      nameBn: string;
      nameEn: string;
      presetKey: string | null;
      content: AssessmentSchemeContent;
    };
    if (input.presetKey !== undefined) {
      const preset = findAssessmentPreset(input.presetKey)!;
      data = {
        nameBn: preset.name.bn,
        nameEn: preset.name.en,
        presetKey: preset.key,
        content: presetContent(preset),
      };
    } else {
      data = {
        nameBn: input.nameBn!,
        nameEn: input.nameEn!,
        presetKey: null,
        content: input.content!,
      };
    }
    const row = await this.db.tx.assessmentScheme.create({
      data: {
        tenantId: this.tenantId,
        nameBn: data.nameBn,
        nameEn: data.nameEn,
        presetKey: data.presetKey,
        spec: asJson(data.content),
      },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'assessment_scheme',
      entityId: row.id,
      action: 'CREATE',
      newValues: {
        nameBn: data.nameBn,
        nameEn: data.nameEn,
        presetKey: data.presetKey,
        spec: asJson(data.content),
      },
    });
    return this.one(row.id);
  }

  /** An edit of the version named (409 STALE when someone saved in between). */
  async update(id: string, input: UpdateAssessmentSchemeInput): Promise<AssessmentSchemeView> {
    // Locked first (FA2 review round 1): a new column of this scheme, or a save of its marks,
    // waits for the edit (and the reverse), so the parts in use are read as they stay.
    await this.lockScheme(id, 'NO KEY UPDATE');
    const before = await this.db.tx.assessmentScheme.findFirst({ where: { id, override: null } });
    if (!before) throw new NotFoundException('No such assessment scheme');
    const data: Prisma.AssessmentSchemeUpdateManyMutationInput = {};
    const oldValues: Record<string, Prisma.InputJsonValue | null> = {};
    const newValues: Record<string, Prisma.InputJsonValue | null> = {};
    if (input.nameBn !== undefined && input.nameBn !== before.nameBn) {
      data.nameBn = input.nameBn;
      oldValues.nameBn = before.nameBn;
      newValues.nameBn = input.nameBn;
    }
    if (input.nameEn !== undefined && input.nameEn !== before.nameEn) {
      data.nameEn = input.nameEn;
      oldValues.nameEn = before.nameEn;
      newValues.nameEn = input.nameEn;
    }
    if (
      input.content !== undefined &&
      // Key order differs between the stored JSONB and a request: compare the values.
      !isDeepStrictEqual(input.content, before.spec)
    ) {
      await this.keepKeysInUse(
        id,
        input.content,
        before.spec as unknown as AssessmentSchemeContent,
      );
      data.spec = asJson(input.content);
      oldValues.spec = before.spec as Prisma.InputJsonValue;
      newValues.spec = asJson(input.content);
    }
    if (input.retired !== undefined && input.retired !== (before.retiredAt !== null)) {
      data.retiredAt = input.retired ? new Date() : null;
      oldValues.retired = before.retiredAt !== null;
      newValues.retired = input.retired;
    }
    if (input.version !== before.version) throw stale();
    if (Object.keys(data).length === 0) return this.one(id);
    // The version guards the write itself, so two edits of one version cannot both land.
    const written = await this.db.tx.assessmentScheme.updateMany({
      where: { id, version: input.version },
      data: { ...data, version: { increment: 1 } },
    });
    if (written.count !== 1) throw stale();
    await this.audit.record({
      entity: 'assessment_scheme',
      entityId: id,
      action: 'UPDATE',
      oldValues: { ...oldValues, version: before.version },
      newValues: { ...newValues, version: before.version + 1 },
    });
    return this.one(id);
  }

  /** Only a scheme no class uses; one in use is retired instead. */
  async remove(id: string): Promise<void> {
    const tx = this.db.tx;
    await this.lockScheme(id);
    const before = await tx.assessmentScheme.findFirst({ where: { id, override: null } });
    if (!before) throw new NotFoundException('No such assessment scheme');
    if (
      (await tx.assessmentSchemeAssignment.findFirst({
        where: { schemeId: id },
        select: { id: true },
      })) ||
      (await tx.assessment.findFirst({ where: { schemeId: id }, select: { id: true } })) ||
      // A teacher's override copies it (FA3b).
      (await tx.assessmentSchemeOverride.findFirst({
        where: { baseSchemeId: id },
        select: { id: true },
      })) ||
      // A published result graded by it (FA3): its content stays in the snapshot regardless.
      (await tx.assessmentSchemeUse.findFirst({ where: { schemeId: id }, select: { id: true } }))
    ) {
      throw apiError(
        409,
        'IN_USE',
        'A class or its assessments use this scheme: retire it instead',
      );
    }
    // Guarded by the version read: a second removal or an edit in between gets 409 STALE.
    const removed = await tx.assessmentScheme.deleteMany({
      where: { id, version: before.version },
    });
    if (removed.count !== 1) throw stale();
    await this.audit.record({
      entity: 'assessment_scheme',
      entityId: id,
      action: 'DELETE',
      oldValues: {
        nameBn: before.nameBn,
        nameEn: before.nameEn,
        presetKey: before.presetKey,
        spec: before.spec as Prisma.InputJsonValue,
        version: before.version,
      },
    });
  }

  /**
   * FA2: an edit keeps every term and part its assessments use (same keys, still entered by
   * hand), so their marks always have a part to count in (409 KEYS_IN_USE otherwise).
   */
  /** Also the recalculation preview's check (FA3b-2): it previews only what a save accepts. */
  async keepKeysInUse(
    schemeId: string,
    content: AssessmentSchemeContent,
    before: AssessmentSchemeContent,
  ): Promise<void> {
    const tx = this.db.tx;
    const used = await tx.assessment.findMany({
      where: { schemeId },
      distinct: ['termKey', 'componentKey'],
      select: { termKey: true, componentKey: true },
    });
    const part = (c: AssessmentSchemeContent, u: { termKey: string; componentKey: string }) =>
      c.terms
        .find((term) => term.key === u.termKey)
        ?.components.find((x) => x.key === u.componentKey);
    for (const u of used) {
      const component = part(content, u);
      if (!component || assessmentSource(component.kind) !== 'ENTRY') {
        throw apiError(409, 'KEYS_IN_USE', 'Assessments use this part: keep it', u);
      }
      // Make-up marks stay countable: the part keeps its make-up rule while it has any.
      if (
        part(before, u)?.absentRule === 'MAKE_UP' &&
        component.absentRule !== 'MAKE_UP' &&
        (await tx.assessmentMark.findFirst({
          where: { madeUpH: { not: null }, assessment: { schemeId, ...u } },
          select: { id: true },
        }))
      ) {
        throw apiError(409, 'KEYS_IN_USE', 'Make-up marks were given under this part', u);
      }
    }
  }

  /**
   * Creates and saves hold the scheme FOR SHARE; an edit takes FOR NO KEY UPDATE (an assignment's
   * foreign key check still passes), a delete FOR UPDATE.
   */
  private async lockScheme(id: string, mode: 'UPDATE' | 'NO KEY UPDATE' = 'UPDATE'): Promise<void> {
    if (mode === 'UPDATE') {
      await this.db.tx
        .$queryRaw`SELECT id FROM assessment_schemes WHERE id = ${id}::uuid FOR UPDATE`;
    } else {
      await this.db.tx
        .$queryRaw`SELECT id FROM assessment_schemes WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    }
  }

  /**
   * FA2: the scheme a subject resolves to (its own, else the class's) does not change while it
   * has assessments made under the old one (409 ASSESSMENTS_EXIST); delete those first. FA3
   * brings a recalculation preview for such a change.
   */
  private async keepSchemeOfAssessments(input: PutAssessmentAssignmentInput): Promise<void> {
    const tx = this.db.tx;
    const rows = await tx.assessmentSchemeAssignment.findMany({
      where: { academicYearId: input.academicYearId, classLevelId: input.classLevelId },
      select: { subjectId: true, schemeId: true },
    });
    const classDefault = rows.find((r) => r.subjectId === null)?.schemeId ?? null;
    let before: string | null;
    let after: string | null;
    let subjects: Prisma.AssessmentWhereInput['subjectId'];
    if (input.subjectId !== null) {
      before = rows.find((r) => r.subjectId === input.subjectId)?.schemeId ?? classDefault;
      after = input.schemeId ?? classDefault;
      subjects = input.subjectId;
    } else {
      // The class's default reaches only the subjects without their own.
      before = classDefault;
      after = input.schemeId;
      subjects = {
        notIn: rows.flatMap((r) => (r.subjectId === null ? [] : [r.subjectId])),
      };
    }
    if (before === null || before === after) return;
    const made = await tx.assessment.findFirst({
      where: {
        academicYearId: input.academicYearId,
        classLevelId: input.classLevelId,
        schemeId: before,
        subjectId: subjects,
      },
      select: { subjectId: true },
    });
    if (made) {
      throw apiError(409, 'ASSESSMENTS_EXIST', 'Assessments were made under the scheme in use', {
        subjectId: made.subjectId,
      });
    }
  }

  async assignments(academicYearId: string): Promise<AssessmentAssignmentsResponse> {
    const rows = await this.db.tx.assessmentSchemeAssignment.findMany({
      where: { academicYearId },
      select: { id: true, classLevelId: true, subjectId: true, schemeId: true },
      orderBy: [{ classLevelId: 'asc' }, { subjectId: { sort: 'asc', nulls: 'first' } }],
    });
    return { academicYearId, assignments: rows };
  }

  /**
   * Sets the scheme of a class level (subject null: its default) or of one of its subjects in a
   * year; schemeId null removes it. A retired scheme is offered to no new class.
   */
  async putAssignment(input: PutAssessmentAssignmentInput): Promise<AssessmentAssignmentsResponse> {
    const tx = this.db.tx;
    // Only a new or changed scheme needs an active class and subject: removing one never does.
    const active = input.schemeId === null ? {} : { isActive: true };
    const [year, classLevel, subject] = await Promise.all([
      tx.academicYear.findFirst({ where: { id: input.academicYearId }, select: { id: true } }),
      tx.classLevel.findFirst({
        where: { id: input.classLevelId, ...active },
        select: { id: true },
      }),
      input.subjectId === null
        ? null
        : tx.subject.findFirst({
            where: { id: input.subjectId, classLevelId: input.classLevelId, ...active },
            select: { id: true },
          }),
    ]);
    if (!year) throw new NotFoundException('No such academic year');
    if (!classLevel) throw new NotFoundException('No such class level');
    if (input.subjectId !== null && !subject) {
      throw new NotFoundException('No such subject in this class level');
    }
    const key = {
      academicYearId: input.academicYearId,
      classLevelId: input.classLevelId,
      subjectId: input.subjectId,
    };
    // One change of a class's schemes at a time, and none while a column of the class is being
    // made (it holds the class FOR SHARE): the guard below reads what stays (review round 1).
    await tx.$queryRaw`SELECT id FROM class_levels WHERE id = ${input.classLevelId}::uuid
      FOR NO KEY UPDATE`;
    const existing = await tx.assessmentSchemeAssignment.findFirst({ where: key });
    await this.keepSchemeOfAssessments(input);
    if (input.schemeId === null) {
      if (existing) {
        // Guarded by what was read: a second removal or a change in between gets 409 STALE.
        const removed = await tx.assessmentSchemeAssignment.deleteMany({
          where: { id: existing.id, schemeId: existing.schemeId },
        });
        if (removed.count !== 1) throw stale();
        await this.audit.record({
          entity: 'assessment_scheme_assignment',
          entityId: existing.id,
          action: 'DELETE',
          oldValues: { ...key, schemeId: existing.schemeId },
        });
      }
      return this.assignments(input.academicYearId);
    }
    if (existing?.schemeId === input.schemeId) return this.assignments(input.academicYearId);
    const scheme = await tx.assessmentScheme.findFirst({
      where: { id: input.schemeId, override: null },
      select: { retiredAt: true },
    });
    if (!scheme) throw new NotFoundException('No such assessment scheme');
    if (scheme.retiredAt) throw apiError(409, 'RETIRED', 'This scheme is retired');
    try {
      if (existing) {
        const changed = await tx.assessmentSchemeAssignment.updateMany({
          where: { id: existing.id, schemeId: existing.schemeId },
          data: { schemeId: input.schemeId },
        });
        if (changed.count !== 1) throw stale();
        await this.audit.record({
          entity: 'assessment_scheme_assignment',
          entityId: existing.id,
          action: 'UPDATE',
          oldValues: { ...key, schemeId: existing.schemeId },
          newValues: { ...key, schemeId: input.schemeId },
        });
      } else {
        const row = await tx.assessmentSchemeAssignment.create({
          data: { tenantId: this.tenantId, ...key, schemeId: input.schemeId },
          select: { id: true },
        });
        await this.audit.record({
          entity: 'assessment_scheme_assignment',
          entityId: row.id,
          action: 'CREATE',
          newValues: { ...key, schemeId: input.schemeId },
        });
      }
    } catch (error) {
      // Two people setting one class at once: the unique keys keep one row.
      if (isUniqueViolation(error)) throw stale();
      throw error;
    }
    return this.assignments(input.academicYearId);
  }
}

const stale = () =>
  apiError(409, 'STALE', 'Someone changed this in the meantime: reload and try again');
