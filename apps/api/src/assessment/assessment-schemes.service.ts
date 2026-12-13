import { isDeepStrictEqual } from 'node:util';
import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@jantrik/db';
import {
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
      select: SCHEME_SELECT,
      orderBy: [{ retiredAt: { sort: 'asc', nulls: 'first' } }, { nameBn: 'asc' }, { id: 'asc' }],
    });
    return { schemes: rows.map(view) };
  }

  async one(id: string): Promise<AssessmentSchemeView> {
    const row = await this.db.tx.assessmentScheme.findFirst({
      where: { id },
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
    const before = await this.db.tx.assessmentScheme.findFirst({ where: { id } });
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
    const before = await tx.assessmentScheme.findFirst({ where: { id } });
    if (!before) throw new NotFoundException('No such assessment scheme');
    if (
      await tx.assessmentSchemeAssignment.findFirst({
        where: { schemeId: id },
        select: { id: true },
      })
    ) {
      throw apiError(409, 'IN_USE', 'A class uses this scheme: retire it instead');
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
    const existing = await tx.assessmentSchemeAssignment.findFirst({ where: key });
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
      where: { id: input.schemeId },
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
