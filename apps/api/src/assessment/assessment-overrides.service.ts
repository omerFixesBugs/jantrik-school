import { isDeepStrictEqual } from 'node:util';
import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@jantrik/db';
import {
  ASSESSMENT_NAME_MAX,
  overrideContent,
  overrideFits,
  type AssessmentOverrideView,
  type AssessmentOverridesResponse,
  type AssessmentSchemeContent,
  type AssessmentSectionSchemeView,
  type DecideAssessmentOverrideInput,
  type ProposeAssessmentOverrideInput,
  type UpdateAssessmentOverrideInput,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

const SCHEME_REF = { id: true, nameBn: true, nameEn: true, version: true, spec: true } as const;
const PERSON = { name: true, nameBn: true } as const;
const CODED = { id: true, code: true, nameBn: true, nameEn: true } as const;

const OVERRIDE_SELECT = {
  id: true,
  academicYearId: true,
  classLevelId: true,
  sectionId: true,
  subjectId: true,
  baseSchemeId: true,
  schemeId: true,
  status: true,
  version: true,
  note: true,
  decisionNote: true,
  proposedAt: true,
  decidedAt: true,
  classLevel: { select: CODED },
  section: { select: { id: true, name: true } },
  subject: { select: CODED },
  baseScheme: { select: SCHEME_REF },
  scheme: { select: { spec: true, _count: { select: { uses: true } } } },
  proposedBy: { select: PERSON },
  decidedBy: { select: PERSON },
} as const;

type OverrideRow = Prisma.AssessmentSchemeOverrideGetPayload<{ select: typeof OVERRIDE_SELECT }>;
type SchemeRef = Prisma.AssessmentSchemeGetPayload<{ select: typeof SCHEME_REF }>;

const contentOf = (spec: Prisma.JsonValue) => spec as unknown as AssessmentSchemeContent;
const asJson = (content: AssessmentSchemeContent) => content as unknown as Prisma.InputJsonObject;

/** `current`: the subject's scheme this year (null: none), for whether the override still fits. */
function view(row: OverrideRow, current: string | null): AssessmentOverrideView {
  const content = contentOf(row.scheme.spec);
  const base = contentOf(row.baseScheme.spec);
  return {
    id: row.id,
    academicYearId: row.academicYearId,
    classLevel: row.classLevel,
    section: row.section,
    subject: row.subject,
    base: {
      id: row.baseScheme.id,
      nameBn: row.baseScheme.nameBn,
      nameEn: row.baseScheme.nameEn,
      version: row.baseScheme.version,
      content: base,
    },
    schemeId: row.schemeId,
    content,
    status: row.status,
    version: row.version,
    note: row.note,
    decisionNote: row.decisionNote,
    proposedBy: row.proposedBy,
    proposedAt: row.proposedAt.toISOString(),
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    fits: current === row.baseSchemeId && overrideFits(base, content),
    inUse: row.scheme._count.uses > 0,
  };
}

/** The copy's name: the scheme's, with the section's (cut to the names' limit). */
function copyName(scheme: string, section: string): string {
  const suffix = ` (${section})`;
  return `${scheme.slice(0, Math.max(1, ASSESSMENT_NAME_MAX - suffix.length))}${suffix}`.slice(
    0,
    ASSESSMENT_NAME_MAX,
  );
}

interface Caller {
  userId: string;
  isAdmin: boolean;
}

/**
 * Flexible assessment FA3b (docs/plans/fa3b-overrides-preview.md): a teacher's copy of their
 * subject's scheme for one section, the numbers only. A subject teacher of that section (or
 * OWNER/ADMIN) proposes, edits and withdraws it; OWNER/ADMIN approve or reject it. It counts at
 * publish once approved and while it fits the subject's scheme (AssessmentResultsService).
 * Every change holds the class level FOR NO KEY UPDATE, as an assignment change does, so it
 * waits for a publish of the class and the reverse. Every write is audited.
 */
@Injectable()
export class AssessmentOverridesService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly access: TenantAccessService,
    private readonly audit: AuditService,
  ) {}

  private get tenantId(): string {
    return this.context.requireTenantId();
  }

  /** The office: a year's overrides, those waiting first. */
  async list(academicYearId: string): Promise<AssessmentOverridesResponse> {
    const rows = await this.db.tx.assessmentSchemeOverride.findMany({
      where: { academicYearId },
      select: OVERRIDE_SELECT,
      orderBy: [{ status: 'asc' }, { proposedAt: 'desc' }, { id: 'asc' }],
    });
    const current = await this.currentSchemes(academicYearId);
    return {
      overrides: rows.map((r) => view(r, current(r.classLevelId, r.subjectId)?.id ?? null)),
    };
  }

  /** The teacher's page: the subject's scheme in this section, and any override of it. */
  async section(sectionId: string, subjectId: string): Promise<AssessmentSectionSchemeView> {
    const ctx = await this.load(sectionId, subjectId, await this.caller());
    const scheme = await this.schemeOf(ctx);
    const row = await this.db.tx.assessmentSchemeOverride.findFirst({
      where: { academicYearId: ctx.section.academicYearId, sectionId, subjectId },
      select: OVERRIDE_SELECT,
    });
    return {
      scheme: scheme
        ? {
            id: scheme.id,
            nameBn: scheme.nameBn,
            nameEn: scheme.nameEn,
            version: scheme.version,
            content: contentOf(scheme.spec),
          }
        : null,
      override: row ? view(row, scheme?.id ?? null) : null,
    };
  }

  async propose(input: ProposeAssessmentOverrideInput): Promise<AssessmentOverrideView> {
    const tx = this.db.tx;
    const caller = await this.caller();
    const ctx = await this.load(input.sectionId, input.subjectId, caller);
    await this.lockClass(ctx.section.classLevelId);
    const base = await this.copyable(ctx, input.content);
    const content = overrideContent(contentOf(base.spec), input.content);
    const where = {
      academicYearId: ctx.section.academicYearId,
      sectionId: ctx.section.id,
      subjectId: ctx.subject.id,
    };
    if (await tx.assessmentSchemeOverride.findFirst({ where, select: { id: true } })) {
      throw apiError(409, 'EXISTS', 'This section already has an override: edit it');
    }
    let id: string;
    try {
      const copy = await tx.assessmentScheme.create({
        data: {
          tenantId: this.tenantId,
          nameBn: copyName(base.nameBn, ctx.section.name),
          nameEn: copyName(base.nameEn, ctx.section.name),
          presetKey: null,
          spec: asJson(content),
        },
        select: { id: true },
      });
      const row = await tx.assessmentSchemeOverride.create({
        data: {
          tenantId: this.tenantId,
          ...where,
          classLevelId: ctx.section.classLevelId,
          baseSchemeId: base.id,
          schemeId: copy.id,
          // A blank note is no note (zod trims it to '').
          note: input.note || null,
          proposedById: caller.userId,
        },
        select: { id: true },
      });
      id = row.id;
    } catch (error) {
      // Two proposals for one section at once: the unique key keeps one.
      if (isUniqueViolation(error)) {
        throw apiError(409, 'EXISTS', 'This section already has an override: edit it');
      }
      throw error;
    }
    await this.audit.record({
      entity: 'assessment_scheme_override',
      entityId: id,
      action: 'CREATE',
      newValues: {
        ...where,
        baseSchemeId: base.id,
        spec: asJson(content),
        note: input.note || null,
        status: 'PROPOSED',
      },
    });
    return this.one(id);
  }

  /** New numbers: proposed again (an approved override stops counting until approved again). */
  async update(id: string, input: UpdateAssessmentOverrideInput): Promise<AssessmentOverrideView> {
    const tx = this.db.tx;
    const caller = await this.caller();
    const before = await this.locked(id, caller, input.version);
    const base = await this.copyable(before.ctx, input.content);
    const content = overrideContent(contentOf(base.spec), input.content);
    const row = before.row;
    const note = input.note === undefined ? row.note : input.note || null;
    // The same numbers on the same scheme: nothing to approve again (review round 1); names
    // aside (both read with the scheme's). A rejected one is proposed again, whatever its numbers.
    if (
      row.status !== 'REJECTED' &&
      base.id === row.baseSchemeId &&
      isDeepStrictEqual(content, overrideContent(contentOf(base.spec), contentOf(row.scheme.spec)))
    ) {
      if (note === row.note) return this.one(id);
      const kept = await tx.assessmentSchemeOverride.updateMany({
        where: { id, version: input.version },
        data: { note, version: { increment: 1 } },
      });
      if (kept.count !== 1) throw stale();
      await this.audit.record({
        entity: 'assessment_scheme_override',
        entityId: id,
        action: 'UPDATE',
        oldValues: { note: row.note, version: row.version },
        newValues: { note, version: row.version + 1 },
      });
      return this.one(id);
    }
    await tx.assessmentScheme.update({
      where: { id: row.schemeId },
      data: {
        // The copy follows the scheme it copies now (its names too).
        nameBn: copyName(base.nameBn, before.ctx.section.name),
        nameEn: copyName(base.nameEn, before.ctx.section.name),
        spec: asJson(content),
        version: { increment: 1 },
      },
    });
    const written = await tx.assessmentSchemeOverride.updateMany({
      where: { id, version: input.version },
      data: {
        baseSchemeId: base.id,
        status: 'PROPOSED',
        note,
        decisionNote: null,
        decidedById: null,
        decidedAt: null,
        proposedById: caller.userId,
        proposedAt: new Date(),
        version: { increment: 1 },
      },
    });
    if (written.count !== 1) throw stale();
    await this.audit.record({
      entity: 'assessment_scheme_override',
      entityId: id,
      action: 'UPDATE',
      oldValues: {
        baseSchemeId: row.baseSchemeId,
        spec: row.scheme.spec as Prisma.InputJsonValue,
        note: row.note,
        status: row.status,
        version: row.version,
      },
      newValues: {
        baseSchemeId: base.id,
        spec: asJson(content),
        note,
        status: 'PROPOSED',
        version: row.version + 1,
      },
    });
    return this.one(id);
  }

  /** OWNER/ADMIN (the route's roles): approve, or reject with a note. */
  async decide(id: string, input: DecideAssessmentOverrideInput): Promise<AssessmentOverrideView> {
    const tx = this.db.tx;
    const caller = await this.caller();
    const { row, ctx } = await this.locked(id, caller, input.version);
    if (row.status !== 'PROPOSED') {
      throw apiError(409, 'NOT_PROPOSED', 'Only a proposed override is approved or rejected');
    }
    const current = await this.schemeOf(ctx);
    if (input.approve) {
      if (
        current?.id !== row.baseSchemeId ||
        !overrideFits(contentOf(current.spec), contentOf(row.scheme.spec))
      ) {
        throw apiError(
          409,
          'OUT_OF_DATE',
          "The subject's scheme changed since: the teacher proposes it again",
        );
      }
    }
    const status = input.approve ? 'APPROVED' : 'REJECTED';
    const decisionNote = input.note || null;
    const copy = await tx.assessmentScheme.findFirstOrThrow({
      where: { id: row.schemeId },
      select: { version: true },
    });
    const written = await tx.assessmentSchemeOverride.updateMany({
      where: { id, version: input.version, status: 'PROPOSED' },
      data: {
        status,
        decisionNote,
        decidedById: caller.userId,
        decidedAt: new Date(),
        version: { increment: 1 },
      },
    });
    if (written.count !== 1) throw stale();
    await this.audit.record({
      entity: 'assessment_scheme_override',
      entityId: id,
      action: 'UPDATE',
      oldValues: { status: row.status, version: row.version },
      // What was decided, and against which scheme (review round 1).
      newValues: {
        status,
        decisionNote,
        version: row.version + 1,
        schemeId: row.schemeId,
        schemeVersion: copy.version,
        spec: row.scheme.spec as Prisma.InputJsonValue,
        baseSchemeId: row.baseSchemeId,
        // The version the fit was checked against (a scheme edit takes no class lock).
        baseSchemeVersion: current?.id === row.baseSchemeId ? current.version : null,
      },
    });
    return this.one(id);
  }

  /** Deletes the override and its copy, unless a published result used it. */
  async withdraw(id: string, version: number): Promise<void> {
    const tx = this.db.tx;
    const caller = await this.caller();
    const { row } = await this.locked(id, caller, version);
    if (row.scheme._count.uses > 0) {
      throw apiError(409, 'IN_USE', 'A published result used it: unpublish that result first');
    }
    const removed = await tx.assessmentSchemeOverride.deleteMany({ where: { id, version } });
    if (removed.count !== 1) throw stale();
    await tx.assessmentScheme.delete({ where: { id: row.schemeId } });
    await this.audit.record({
      entity: 'assessment_scheme_override',
      entityId: id,
      action: 'DELETE',
      oldValues: {
        academicYearId: row.academicYearId,
        sectionId: row.sectionId,
        subjectId: row.subjectId,
        baseSchemeId: row.baseSchemeId,
        spec: row.scheme.spec as Prisma.InputJsonValue,
        note: row.note,
        status: row.status,
        version: row.version,
      },
    });
  }

  private async one(id: string): Promise<AssessmentOverrideView> {
    const row = await this.db.tx.assessmentSchemeOverride.findFirst({
      where: { id },
      select: OVERRIDE_SELECT,
    });
    if (!row) throw new NotFoundException('No such override');
    const current = await this.currentSchemes(row.academicYearId);
    return view(row, current(row.classLevelId, row.subjectId)?.id ?? null);
  }

  /**
   * An override, for a change: the class level, then the row, locked; the caller must teach the
   * subject in that section (or be OWNER/ADMIN); the version must be the one read.
   */
  private async locked(id: string, caller: Caller, version: number) {
    const tx = this.db.tx;
    const found = await tx.assessmentSchemeOverride.findFirst({
      where: { id },
      select: { classLevelId: true, sectionId: true, subjectId: true },
    });
    if (!found) throw new NotFoundException('No such override');
    const ctx = await this.load(found.sectionId, found.subjectId, caller);
    await this.lockClass(found.classLevelId);
    await tx.$queryRaw`SELECT id FROM assessment_scheme_overrides WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.assessmentSchemeOverride.findFirst({
      where: { id },
      select: OVERRIDE_SELECT,
    });
    if (!row) throw new NotFoundException('No such override');
    if (row.version !== version) throw stale();
    return { row, ctx };
  }

  /** The subject's scheme now, which the content must fit (the numbers only). */
  private async copyable(
    ctx: Awaited<ReturnType<AssessmentOverridesService['load']>>,
    content: AssessmentSchemeContent,
  ): Promise<SchemeRef> {
    const base = await this.schemeOf(ctx);
    if (!base) throw apiError(409, 'NO_SCHEME', 'This subject has no assessment scheme this year');
    if (!overrideFits(contentOf(base.spec), content)) {
      throw apiError(
        409,
        'PARTS_CHANGED',
        "An override changes the numbers only: keep the scheme's terms and parts",
      );
    }
    return base;
  }

  /** One change of a class's schemes at a time, and none during its publish. */
  private async lockClass(classLevelId: string): Promise<void> {
    await this.db.tx.$queryRaw`SELECT id FROM class_levels WHERE id = ${classLevelId}::uuid
      FOR NO KEY UPDATE`;
  }

  /** The subject's scheme in the section's year: its own, else the class's. */
  private async schemeOf(
    ctx: Awaited<ReturnType<AssessmentOverridesService['load']>>,
  ): Promise<SchemeRef | null> {
    const current = await this.currentSchemes(ctx.section.academicYearId, ctx.section.classLevelId);
    return current(ctx.section.classLevelId, ctx.subject.id);
  }

  private async currentSchemes(academicYearId: string, classLevelId?: string) {
    const rows = await this.db.tx.assessmentSchemeAssignment.findMany({
      where: { academicYearId, ...(classLevelId ? { classLevelId } : {}) },
      select: { classLevelId: true, subjectId: true, scheme: { select: SCHEME_REF } },
    });
    return (classLevel: string, subject: string): SchemeRef | null =>
      (
        rows.find((r) => r.classLevelId === classLevel && r.subjectId === subject) ??
        rows.find((r) => r.classLevelId === classLevel && r.subjectId === null)
      )?.scheme ?? null;
  }

  private async caller(): Promise<Caller> {
    const p = this.context.requirePrincipal();
    const roles = await this.access.getRoles(p.tenantId!, p.userId);
    return { userId: p.userId, isAdmin: roles.includes('OWNER') || roles.includes('ADMIN') };
  }

  /** The section and the subject (the class's own); a teacher must teach it there. */
  private async load(sectionId: string, subjectId: string, caller: Caller) {
    const tx = this.db.tx;
    const section = await tx.section.findFirst({
      where: { id: sectionId },
      select: { id: true, name: true, academicYearId: true, classLevelId: true },
    });
    const subject =
      section &&
      (await tx.subject.findFirst({
        where: { id: subjectId, classLevelId: section.classLevelId },
        select: { id: true },
      }));
    if (!section || !subject) throw new NotFoundException('No such section or subject');
    if (
      !caller.isAdmin &&
      !(await tx.sectionSubjectTeacher.findFirst({
        where: { sectionId, subjectId, userId: caller.userId },
        select: { id: true },
      }))
    ) {
      throw apiError(403, 'NOT_ASSIGNED', 'This subject in this section is not yours');
    }
    return { section, subject };
  }
}

const stale = () =>
  apiError(409, 'STALE', 'Someone changed this in the meantime: reload and try again');
