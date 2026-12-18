import { Body, Controller, Get, Injectable, Module, Post } from '@nestjs/common';
import { Prisma } from '@jantrik/db';
import {
  isLockableModule,
  moduleTrialRequestSchema,
  todayIn,
  trialDaysLeft,
  type IsoDate,
  type LockableModule,
  type ModuleTrialRequestView,
  type TrialStatus,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequireModule, Roles } from '../common/decorators.js';
import { RequestContext } from '../common/request-context.js';
import { zodDto } from '../common/zod.js';
import { Db } from '../tenancy/db.service.js';

class ModuleTrialRequestDto extends zodDto(moduleTrialRequestSchema) {}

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
 * Jantrik and switches nothing on (P2-1.4). No price, no payment: billing is not built.
 */
@Injectable()
export class PlanService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly context: RequestContext,
  ) {}

  /** The trial's last day and the days left, while the institute is in TRIAL with an end date. */
  async trial(): Promise<TrialStatus> {
    const tx = this.db.tx;
    const [tenant, plan] = await Promise.all([
      tx.tenant.findFirstOrThrow({ select: { status: true, timezone: true } }),
      tx.tenantSubscription.findFirst({ select: { trialEndsOn: true } }),
    ]);
    if (tenant.status !== 'TRIAL' || !plan?.trialEndsOn) return { trial: null };
    const endsOn = isoDate(plan.trialEndsOn);
    return { trial: { endsOn, daysLeft: trialDaysLeft(todayIn(tenant.timezone), endsOn) } };
  }

  /** The open trial requests, oldest first. */
  async requests(): Promise<ModuleTrialRequestView[]> {
    const rows = await this.db.tx.moduleTrialRequest.findMany({
      where: { status: 'OPEN' },
      orderBy: { createdAt: 'asc' },
      select: { id: true, moduleKey: true, createdAt: true },
    });
    return rows.flatMap((r) =>
      isLockableModule(r.moduleKey)
        ? [{ id: r.id, module: r.moduleKey, requestedAt: r.createdAt.toISOString() }]
        : [],
    );
  }

  /**
   * An owner asks Jantrik for a trial of a module the institute does not have: one open request
   * per module (409 TRIAL_ALREADY_REQUESTED), none for a module already on (409 MODULE_ALREADY_ON).
   * Audited. The institute's modules do not change.
   */
  async request(module: LockableModule): Promise<ModuleTrialRequestView> {
    const tx = this.db.tx;
    const on = await tx.tenantModule.findFirst({
      where: { moduleKey: module, enabled: true },
      select: { id: true },
    });
    if (on) throw apiError(409, 'MODULE_ALREADY_ON', 'This module is already on');
    const open = await tx.moduleTrialRequest.findFirst({
      where: { moduleKey: module, status: 'OPEN' },
      select: { createdAt: true },
    });
    if (open) throw alreadyRequested(open.createdAt);
    const principal = this.context.requirePrincipal();
    const row = await tx.moduleTrialRequest
      .create({
        data: {
          tenantId: this.context.requireTenantId(),
          moduleKey: module,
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

/** OWNER and ADMIN read the trial and the requests; only an OWNER asks for a trial. */
@Controller('plan')
@RequireModule('CORE')
@Roles('OWNER', 'ADMIN')
export class PlanController {
  constructor(private readonly plan: PlanService) {}

  @Get('trial')
  trial(): Promise<TrialStatus> {
    return this.plan.trial();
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
}

@Module({ controllers: [PlanController], providers: [PlanService] })
export class PlanModule {}
