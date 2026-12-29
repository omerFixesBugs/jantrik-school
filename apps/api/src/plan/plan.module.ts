import { Body, Controller, Get, Injectable, Module, Post, Put } from '@nestjs/common';
import { Prisma, type ModuleKey } from '@jantrik/db';
import {
  isLockableModule,
  moduleTrialRequestSchema,
  todayIn,
  trialDaysLeft,
  trialModuleSchema,
  type IsoDate,
  type LockableModule,
  type ModuleTrialRequestView,
  type PlanPackageView,
  type TrialModuleResult,
  type TrialStatus,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequireModule, Roles } from '../common/decorators.js';
import { raised } from '../common/prisma-error.filter.js';
import { RequestContext } from '../common/request-context.js';
import { zodDto } from '../common/zod.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';

class ModuleTrialRequestDto extends zodDto(moduleTrialRequestSchema) {}
class TrialModuleDto extends zodDto(trialModuleSchema) {}

const isoDate = (d: Date): IsoDate => d.toISOString().slice(0, 10);

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/** 409: this module has an open request already (with its date, when it is known). */
const alreadyRequested = (requestedAt?: Date) =>
  apiError(
    409,
    'TRIAL_ALREADY_REQUESTED',
    'A trial of this module is already requested',
    requestedAt ? { requestedAt: requestedAt.toISOString() } : undefined,
  );

/**
 * The institute's plan as its owners and admins see it (phase 2 item 1, docs/plans/phase2.md →
 * P2-1): the trial's days left, and owners' requests for a trial of a module the institute does
 * not have. Read-only towards the plan itself: `tenant_subscriptions` and `tenant_modules` are the
 * platform's, read here under RLS with the grants that exist (SELECT); a request only tells
 * Jantrik and switches nothing on (P2-1.4). The one exception is a self-serve institute's owner
 * during its trial (self-serve step 4b, SS-4b.8): `trial_set_module` switches its modules one at a
 * time, the database checking who and when. No price, no payment: billing is not built.
 */
@Injectable()
export class PlanService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly context: RequestContext,
    private readonly access: TenantAccessService,
  ) {}

  /**
   * Whether the institute signed itself up (SS-4b.5), and the trial's last day and the days left
   * while it is in TRIAL with an end date.
   */
  async trial(): Promise<TrialStatus> {
    const tx = this.db.tx;
    const [tenant, plan] = await Promise.all([
      tx.tenant.findFirstOrThrow({ select: { status: true, timezone: true, origin: true } }),
      tx.tenantSubscription.findFirst({ select: { trialEndsOn: true } }),
    ]);
    const selfServe = tenant.origin === 'SELF_SERVE';
    if (tenant.status !== 'TRIAL' || !plan?.trialEndsOn) return { selfServe, trial: null };
    const endsOn = isoDate(plan.trialEndsOn);
    return {
      selfServe,
      trial: { endsOn, daysLeft: trialDaysLeft(todayIn(tenant.timezone), endsOn) },
    };
  }

  /**
   * The owner of a self-serve institute switches one module on or off while the trial runs
   * (self-serve step 4b, SS-4b.6 to SS-4b.8). One module per call: two owners, or an owner and a
   * platform admin, never undo each other's switch of another module. `trial_set_module` checks
   * the person (an ACTIVE OWNER) and the trial (self-serve, TRIAL, not past its last day, no open
   * exit), writes only a real switch and audits it on both sides. Refusals: 403 TRIAL_NOT_OWNER,
   * 409 TRIAL_MODULES_CLOSED. After a commit that switched it, the institute's modules cache is
   * dropped, so a module switched off is refused at once, as after the platform's switch.
   */
  async setModule(module: LockableModule, enabled: boolean): Promise<TrialModuleResult> {
    const tenantId = this.context.requireTenantId();
    let result: TrialModuleResult;
    try {
      const [row] = await this.db.tx.$queryRaw<{ v: TrialModuleResult }[]>`
        SELECT public.trial_set_module(${module}::text, ${enabled}::boolean) AS v`;
      result = row!.v;
    } catch (error) {
      if (raised(error, 'TRIAL_NOT_OWNER')) {
        throw apiError(403, 'TRIAL_NOT_OWNER', 'Only the owner can switch modules');
      }
      if (raised(error, 'TRIAL_CLOSED')) {
        throw apiError(409, 'TRIAL_MODULES_CLOSED', 'Modules are switched here only in the trial');
      }
      throw error;
    }
    if (result.changed) await this.access.invalidateModulesAfterCommit(tenantId);
    return result;
  }

  /**
   * The institute's package while it pays by one (self-serve step 2c, SS-2c.8): its names and
   * modules as copied when the plan was saved, read only. No price: the plan's prices are the
   * platform's to show.
   */
  async package(): Promise<PlanPackageView> {
    const plan = await this.db.tx.tenantSubscription.findFirst({
      select: { pricing: true, packageNameBn: true, packageNameEn: true, packageModules: true },
    });
    if (plan?.pricing !== 'PACKAGE' || plan.packageNameBn === null || plan.packageNameEn === null) {
      return { package: null };
    }
    return {
      package: {
        nameBn: plan.packageNameBn,
        nameEn: plan.packageNameEn,
        modules: plan.packageModules.filter(isLockableModule),
      },
    };
  }

  /**
   * Each module's current off-period (P2-1.7): since when it is off, or null while it is on.
   * After provisioning only platform_set_module changes a tenant_modules row, and only on a real
   * switch, so a row's updated_at is when the module was last switched (off, since it is off now)
   * or the row was made. A module without a row was never switched: the institute's created_at
   * stands in. A request is made only while its module is off, so one from an earlier off-period
   * has seen the module switched on since: it no longer counts, though it stays OPEN until the
   * platform's inbox (queue item 7b) closes it.
   */
  private async offPeriods(): Promise<(module: ModuleKey) => Date | null> {
    const tx = this.db.tx;
    const rows = await tx.tenantModule.findMany({
      select: { moduleKey: true, enabled: true, updatedAt: true },
    });
    const tenant = await tx.tenant.findFirstOrThrow({ select: { createdAt: true } });
    const byKey = new Map(rows.map((r) => [r.moduleKey, r]));
    return (module) => {
      const row = byKey.get(module);
      if (!row) return tenant.createdAt;
      return row.enabled ? null : row.updatedAt;
    };
  }

  /** The open trial requests that still count, oldest first. */
  async requests(): Promise<ModuleTrialRequestView[]> {
    const offSince = await this.offPeriods();
    const rows = await this.db.tx.moduleTrialRequest.findMany({
      where: { status: 'OPEN' },
      orderBy: { createdAt: 'asc' },
      select: { id: true, moduleKey: true, moduleOffSince: true, createdAt: true },
    });
    return rows.flatMap((r) =>
      isLockableModule(r.moduleKey) &&
      offSince(r.moduleKey)?.getTime() === r.moduleOffSince.getTime()
        ? [{ id: r.id, module: r.moduleKey, requestedAt: r.createdAt.toISOString() }]
        : [],
    );
  }

  /**
   * An owner asks Jantrik for a trial of a module the institute does not have: one open request
   * per module and off-period (409 TRIAL_ALREADY_REQUESTED), none for a module already on (409
   * MODULE_ALREADY_ON). Audited. The institute's modules do not change.
   */
  async request(module: LockableModule): Promise<ModuleTrialRequestView> {
    const tx = this.db.tx;
    const offSince = (await this.offPeriods())(module);
    if (!offSince) throw apiError(409, 'MODULE_ALREADY_ON', 'This module is already on');
    const open = await tx.moduleTrialRequest.findFirst({
      where: { moduleKey: module, status: 'OPEN', moduleOffSince: offSince },
      select: { createdAt: true },
    });
    if (open) throw alreadyRequested(open.createdAt);
    const principal = this.context.requirePrincipal();
    const row = await tx.moduleTrialRequest
      .create({
        data: {
          tenantId: this.context.requireTenantId(),
          moduleKey: module,
          moduleOffSince: offSince,
          requestedById: principal.userId,
        },
        select: { id: true, createdAt: true },
      })
      .catch((error: unknown) => {
        // Two requests at once both passed the check above: the one-open index
        // (module_trial_requests_one_open, the only unique key a new row can hit) refuses the
        // later one. The transaction is spoilt, so its date cannot be read back here.
        if (isUniqueViolation(error)) throw alreadyRequested();
        throw error;
      });
    await this.audit.record({
      entity: 'module_trial_request',
      entityId: row.id,
      action: 'CREATE',
      newValues: { module, status: 'OPEN' },
    });
    return { id: row.id, module, requestedAt: row.createdAt.toISOString() };
  }
}

/**
 * OWNER and ADMIN read the trial and the requests; only an OWNER asks for a trial, or switches a
 * self-serve trial's modules.
 */
@Controller('plan')
@RequireModule('CORE')
@Roles('OWNER', 'ADMIN')
export class PlanController {
  constructor(private readonly plan: PlanService) {}

  @Get('trial')
  trial(): Promise<TrialStatus> {
    return this.plan.trial();
  }

  @Get('package')
  package(): Promise<PlanPackageView> {
    return this.plan.package();
  }

  @Get('module-requests')
  requests(): Promise<ModuleTrialRequestView[]> {
    return this.plan.requests();
  }

  @Post('module-requests')
  @Roles('OWNER')
  request(@Body() dto: ModuleTrialRequestDto): Promise<ModuleTrialRequestView> {
    return this.plan.request(dto.module);
  }

  /** Self-serve step 4b (SS-4b.8): one module on or off; answers its state and if it changed. */
  @Put('modules')
  @Roles('OWNER')
  setModule(@Body() dto: TrialModuleDto): Promise<TrialModuleResult> {
    return this.plan.setModule(dto.module, dto.enabled);
  }
}

@Module({ controllers: [PlanController], providers: [PlanService] })
export class PlanModule {}
