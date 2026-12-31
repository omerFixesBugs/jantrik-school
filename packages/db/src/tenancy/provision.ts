import { v7 as uuidv7 } from 'uuid';
import {
  ModuleKey,
  type Locale,
  type Tenant,
  type TenantOrigin,
  type TenantStatus,
} from '../generated/prisma/client.js';
import type { PrismaClient } from '../client.js';
import { copyDefaultChart } from '../reference-data/accounts-chart.js';
import { withTenant, type TenantTx } from './context.js';

export interface ProvisionTenantInput {
  /** The new tenant's id (generated when omitted). */
  id?: string;
  slug: string;
  name: string;
  /** `institute_types.key`, e.g. COACHING, NCTB_SCHOOL_BN. */
  instituteTypeKey: string;
  /** CORE is always enabled. */
  modules?: ModuleKey[];
  status?: TenantStatus;
  /**
   * PLATFORM by default. SELF_SERVE only for the institute a sign-up request planned (self-serve
   * step 6a): the app's role may insert it only as the context's institute with that request's
   * link name (the tenants policy `app_insert_platform_origin`).
   */
  origin?: TenantOrigin;
  timezone?: string;
  /** Defaults to the institute type's default locale. */
  defaultLocale?: Locale;
  mainBranchName?: string;
  /** Creates the first academic year and marks it current. */
  academicYear?: { name: string; startDate: Date; endDate: Date };
}

/**
 * Create a tenant and COPY its institute type's template into it: labels, default grading
 * scheme + bands, study groups, departments, class levels and subjects, the default chart of accounts
 * and the General fund (build program item 3), plus attendance settings with the
 * type's default mode (absent SMS starts off: it costs the institute money). The copies are ordinary tenant rows
 * (with `source_template_id` for traceability), so each institute can customise them freely.
 *
 * Runs as the app role inside the new tenant's RLS context, in a single transaction.
 * `inTransaction` runs last in that same transaction (e.g. the owner invitation and the audit
 * entry of a platform-created institute), so either everything exists or nothing does.
 */
export async function provisionTenant(
  prisma: PrismaClient,
  input: ProvisionTenantInput,
  inTransaction?: (tx: TenantTx, tenant: Tenant) => Promise<void>,
): Promise<Tenant> {
  const type = await prisma.instituteType.findUnique({
    where: { key: input.instituteTypeKey },
    include: {
      labels: true,
      studyGroups: true,
      departments: true,
      classLevels: { include: { subjects: { include: { components: true, passGroups: true } } } },
      defaultGradingSchemeTemplate: { include: { bands: true } },
    },
  });
  if (!type || !type.isActive) {
    throw new Error(`Unknown or inactive institute type: ${input.instituteTypeKey}`);
  }

  const tenantId = input.id ?? uuidv7();
  const now = new Date();
  const modules = [...new Set<ModuleKey>(['CORE', ...(input.modules ?? [])])];

  return withTenant(
    prisma,
    tenantId,
    async (tx) => {
      const tenant = await tx.tenant.create({
        data: {
          id: tenantId,
          slug: input.slug,
          name: input.name,
          instituteTypeId: type.id,
          status: input.status ?? 'TRIAL',
          origin: input.origin ?? 'PLATFORM',
          timezone: input.timezone ?? 'Asia/Dhaka',
          defaultLocale: input.defaultLocale ?? type.defaultLocale,
        },
      });

      await tx.branch.create({
        data: { tenantId, name: input.mainBranchName ?? input.name, isMain: true },
      });

      // A row for every module, the ones not chosen switched off: the institute's own role may
      // insert module rows only now (no module rows yet), so none can be added later.
      await tx.tenantModule.createMany({
        data: Object.values(ModuleKey).map((moduleKey) => {
          const enabled = modules.includes(moduleKey);
          return { tenantId, moduleKey, enabled, enabledAt: enabled ? now : null };
        }),
      });

      await tx.tenantLabel.createMany({
        data: type.labels.map((l) => ({
          tenantId,
          key: l.key,
          valueBn: l.valueBn,
          valueEn: l.valueEn,
        })),
      });

      const schemeTemplate = type.defaultGradingSchemeTemplate;
      if (schemeTemplate) {
        const schemeId = uuidv7();
        await tx.gradingScheme.create({
          data: {
            id: schemeId,
            tenantId,
            nameBn: schemeTemplate.nameBn,
            nameEn: schemeTemplate.nameEn,
            roundingMode: schemeTemplate.roundingMode,
            gpaMax: schemeTemplate.gpaMax,
            optionalBonusAbove: schemeTemplate.optionalBonusAbove,
            gpaDecimals: schemeTemplate.gpaDecimals,
            gpaRounding: schemeTemplate.gpaRounding,
            compulsoryFailZero: schemeTemplate.compulsoryFailZero,
            defaultResultMode: schemeTemplate.defaultResultMode,
            isDefault: true,
            sourceTemplateId: schemeTemplate.id,
          },
        });
        await tx.gradeBand.createMany({
          data: schemeTemplate.bands.map((b) => ({
            tenantId,
            gradingSchemeId: schemeId,
            minPercent: b.minPercent,
            maxPercent: b.maxPercent,
            letter: b.letter,
            nameBn: b.nameBn,
            nameEn: b.nameEn,
            nameAr: b.nameAr,
            gradePoint: b.gradePoint,
          })),
        });
      }

      // Template id → new tenant id, so subjects can point at the copied rows.
      const studyGroupIds = new Map(type.studyGroups.map((g) => [g.id, uuidv7()]));
      await tx.studyGroup.createMany({
        data: type.studyGroups.map((g) => ({
          id: studyGroupIds.get(g.id)!,
          tenantId,
          code: g.code,
          nameBn: g.nameBn,
          nameEn: g.nameEn,
          sortOrder: g.sortOrder,
          sourceTemplateId: g.id,
        })),
      });

      // Departments (build program item 1): a Qawmi madrasa's Nurani, Nazera, Hifz and Kitab.
      const departmentIds = new Map(type.departments.map((d) => [d.id, uuidv7()]));
      await tx.department.createMany({
        data: type.departments.map((d) => ({
          id: departmentIds.get(d.id)!,
          tenantId,
          code: d.code,
          nameBn: d.nameBn,
          nameEn: d.nameEn,
          nameAr: d.nameAr,
          sortOrder: d.sortOrder,
          sourceTemplateId: d.id,
        })),
      });

      const classLevelIds = new Map(type.classLevels.map((c) => [c.id, uuidv7()]));
      await tx.classLevel.createMany({
        data: type.classLevels.map((c) => ({
          id: classLevelIds.get(c.id)!,
          tenantId,
          code: c.code,
          nameBn: c.nameBn,
          nameEn: c.nameEn,
          nameAr: c.nameAr,
          sortOrder: c.sortOrder,
          tracksHifz: c.tracksHifz,
          departmentId: c.templateDepartmentId
            ? (departmentIds.get(c.templateDepartmentId) ?? null)
            : null,
          sourceTemplateId: c.id,
        })),
      });

      const templateSubjects = type.classLevels.flatMap((c) => c.subjects);
      const subjectIds = new Map(templateSubjects.map((s) => [s.id, uuidv7()]));
      await tx.subject.createMany({
        data: type.classLevels.flatMap((c) =>
          c.subjects.map((s) => ({
            id: subjectIds.get(s.id)!,
            tenantId,
            classLevelId: classLevelIds.get(c.id)!,
            studyGroupId: s.templateStudyGroupId
              ? (studyGroupIds.get(s.templateStudyGroupId) ?? null)
              : null,
            code: s.code,
            nameBn: s.nameBn,
            nameEn: s.nameEn,
            nameAr: s.nameAr,
            isOptional: s.isOptional,
            passRule: s.passRule,
            sortOrder: s.sortOrder,
            sourceTemplateId: s.id,
          })),
        ),
      });
      // Default exam parts and combined pass marks (exams module).
      await tx.subjectComponent.createMany({
        data: templateSubjects.flatMap((s) =>
          s.components.map((c) => ({
            tenantId,
            subjectId: subjectIds.get(s.id)!,
            key: c.key,
            kind: c.kind,
            nameBn: c.nameBn,
            nameEn: c.nameEn,
            fullMarks: c.fullMarks,
            passMarks: c.passMarks,
            sortOrder: c.sortOrder,
            sourceTemplateId: c.id,
          })),
        ),
      });
      await tx.subjectPassGroup.createMany({
        data: templateSubjects.flatMap((s) =>
          s.passGroups.map((g) => ({
            tenantId,
            subjectId: subjectIds.get(s.id)!,
            kind: g.kind,
            passMarks: g.passMarks,
          })),
        ),
      });

      await tx.attendanceSettings.create({
        data: { tenantId, mode: type.attendanceMode, absentSmsEnabled: false },
      });

      // The default chart of accounts and the General fund (build program item 3, AC-1): data,
      // the same for every type; the books themselves start when an admin starts them.
      await copyDefaultChart(tx, tenantId);

      if (input.academicYear) {
        await tx.academicYear.create({
          data: { tenantId, ...input.academicYear, isCurrent: true },
        });
      }

      if (inTransaction) await inTransaction(tx, tenant);
      return tenant;
    },
    { timeout: 30_000 },
  );
}
