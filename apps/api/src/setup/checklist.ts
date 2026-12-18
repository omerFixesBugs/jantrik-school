import { Body, Controller, Get, Injectable, Put } from '@nestjs/common';
import {
  setupChecklistStepsFor,
  setupChecklistSummary,
  setupChecklistUpdateSchema,
  type SetupChecklist,
  type SetupChecklistStep,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { RequireModule, Roles } from '../common/decorators.js';
import { RequestContext } from '../common/request-context.js';
import { zodDto } from '../common/zod.js';
import { Db } from '../tenancy/db.service.js';
import { OnboardingService } from './onboarding.js';

class SetupChecklistUpdateDto extends zodDto(setupChecklistUpdateSchema) {}

/** Roles that work beside the owner: a staff step is done once one of them is added. */
const STAFF_BESIDE_OWNER = ['ADMIN', 'TEACHER', 'ACCOUNTANT', 'STAFF'] as const;

/**
 * The dashboard's setup checklist (phase 2 item 1, docs/plans/phase2.md → P2-1.1): "x of n steps"
 * and the next one, for OWNER and ADMIN. Every step is worked out on each read from what the
 * institute already has, one existence check each under RLS; nothing is ticked by hand. Steps of
 * a module apply only while it is on. An owner may hide it for the whole institute (P2-1.2).
 */
@Injectable()
export class SetupChecklistService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly context: RequestContext,
    private readonly onboarding: OnboardingService,
  ) {}

  async get(): Promise<SetupChecklist> {
    const tx = this.db.tx;
    const modules = await tx.tenantModule.findMany({
      where: { enabled: true },
      select: { moduleKey: true },
    });
    const applies = setupChecklistStepsFor(modules.map((m) => m.moduleKey));
    const year = await tx.academicYear.findFirst({
      where: { isCurrent: true },
      select: { id: true },
    });
    const has = (row: unknown) => row !== null;
    const checks: Record<SetupChecklistStep, () => Promise<boolean>> = {
      // The address and a phone number: what letters, receipts and the admission page print.
      profile: async () => {
        const p = await tx.instituteProfile.findFirst({
          select: { addressBn: true, addressEn: true, phone: true },
        });
        return Boolean(p?.phone && (p.addressBn || p.addressEn));
      },
      year: async () => has(year),
      // A section in the current year (the classes come with the institute type).
      classes: async () =>
        year !== null &&
        has(
          await tx.section.findFirst({
            where: { academicYearId: year.id, isActive: true },
            select: { id: true },
          }),
        ),
      subjects: async () =>
        has(await tx.subject.findFirst({ where: { isActive: true }, select: { id: true } })),
      // Someone who works here besides the owners, invited or already in: an owner who is also
      // an admin does not count.
      staff: async () => {
        const live = { status: { in: ['ACTIVE' as const, 'INVITED' as const] } };
        const owners = await tx.membership.findMany({
          where: { role: 'OWNER', ...live },
          select: { userId: true },
        });
        return has(
          await tx.membership.findFirst({
            where: {
              role: { in: [...STAFF_BESIDE_OWNER] },
              ...live,
              userId: { notIn: owners.map((o) => o.userId) },
            },
            select: { id: true },
          }),
        );
      },
      students: async () =>
        has(await tx.student.findFirst({ where: { deletedAt: null }, select: { id: true } })),
      attendance: async () => has(await tx.attendanceSession.findFirst({ select: { id: true } })),
      // Off until an admin turns it on (no settings row: off, as the attendance settings say).
      sms: async () =>
        (await tx.attendanceSettings.findFirst({ select: { absentSmsEnabled: true } }))
          ?.absentSmsEnabled ?? false,
      fees: async () => has(await tx.feeHead.findFirst({ select: { id: true } })),
      exams: async () => has(await tx.exam.findFirst({ select: { id: true } })),
    };
    const steps: SetupChecklist['steps'] = [];
    // One at a time: they share the request's transaction (one connection).
    for (const key of applies) steps.push({ key, done: await checks[key]() });

    const [state, wizard] = await Promise.all([
      tx.setupChecklistState.findFirst({ select: { hiddenAt: true } }),
      this.onboarding.get(),
    ]);
    return {
      steps,
      ...setupChecklistSummary(steps),
      hidden: state?.hiddenAt != null,
      wizard: wizard.wizard && !wizard.completedAt ? { nextStep: wizard.nextStep } : null,
    };
  }

  /** Hide the checklist from the dashboard, or show it again (OWNER; audited when it changes). */
  async setHidden(hidden: boolean): Promise<SetupChecklist> {
    const tx = this.db.tx;
    // One change at a time per institute: the first hide creates the row, and two tabs doing it
    // at once would both try (the later one then reads the row the first saved).
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended('setup-checklist:' || (SELECT public.app_current_tenant_id())::text, 0))`;
    const before = await tx.setupChecklistState.findFirst({
      select: { id: true, hiddenAt: true },
    });
    const wasHidden = before?.hiddenAt != null;
    if (wasHidden !== hidden) {
      const hiddenAt = hidden ? new Date() : null;
      const row = before
        ? await tx.setupChecklistState.update({
            where: { id: before.id },
            data: { hiddenAt },
            select: { id: true },
          })
        : await tx.setupChecklistState.create({
            data: { tenantId: this.context.requireTenantId(), hiddenAt },
            select: { id: true },
          });
      await this.audit.record({
        entity: 'setup_checklist',
        entityId: row.id,
        action: before ? 'UPDATE' : 'CREATE',
        oldValues: before ? { hidden: wasHidden } : undefined,
        newValues: { hidden },
      });
    }
    return this.get();
  }
}

/** The setup checklist: OWNER and ADMIN read it; only an OWNER hides or shows it. */
@Controller('setup/checklist')
@RequireModule('CORE')
@Roles('OWNER', 'ADMIN')
export class SetupChecklistController {
  constructor(private readonly checklist: SetupChecklistService) {}

  @Get()
  get(): Promise<SetupChecklist> {
    return this.checklist.get();
  }

  @Put()
  @Roles('OWNER')
  update(@Body() dto: SetupChecklistUpdateDto): Promise<SetupChecklist> {
    return this.checklist.setHidden(dto.hidden);
  }
}
