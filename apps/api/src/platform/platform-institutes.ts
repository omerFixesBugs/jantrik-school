import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Injectable,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  INVITATION_DAYS,
  PLATFORM_MODULES,
  platformCreateInstituteSchema,
  platformCancelExitSchema,
  platformExportRequestSchema,
  platformInstituteListQuerySchema,
  platformRecordExitSchema,
  platformLimitsSchema,
  platformSetPlanSchema,
  platformModuleSchema,
  platformOwnerSchema,
  platformStatusChangeSchema,
  todayAt,
  todayIn,
  type ExitKind,
  type IsoDate,
  type PlatformInstituteDetail,
  type PlatformInstituteExit,
  type PlatformInstituteExport,
  type PlatformInstituteListItem,
  type PlatformInstituteOptions,
  type PlatformInstituteOwner,
  type PlatformInstitutePage,
  type PlatformLimits,
  type PlatformModule,
  type PlatformOwnerStatus,
} from '@jantrik/shared';
import type { Request } from 'express';
import type { z } from 'zod';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { PlatformRoute, PlatformTxTimeout } from '../common/decorators.js';
import { RequestContext } from '../common/request-context.js';
import { zodDto } from '../common/zod.js';
import { InstituteExitService } from '../exits/institute-exit.service.js';
import { InstituteExportService } from '../exports/institute-export.service.js';
import { InstituteProvisioning } from '../tenancy/institute-provisioning.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';
import { PlatformDb, platformDbError } from './platform-db.js';

class CreateInstituteDto extends zodDto(platformCreateInstituteSchema) {}
class InstituteListQueryDto extends zodDto(platformInstituteListQuerySchema) {}
class StatusChangeDto extends zodDto(platformStatusChangeSchema) {}
class ModuleDto extends zodDto(platformModuleSchema) {}
class LimitsDto extends zodDto(platformLimitsSchema) {}
class SetPlanDto extends zodDto(platformSetPlanSchema) {}
class OwnerDto extends zodDto(platformOwnerSchema) {}
class ExportRequestDto extends zodDto(platformExportRequestSchema) {}
class RecordExitDto extends zodDto(platformRecordExitSchema) {}
class CancelExitDto extends zodDto(platformCancelExitSchema) {}

const INVITE_MS = INVITATION_DAYS * 24 * 3600 * 1000;
/** Institutes are created in Dhaka time unless the type says otherwise (all do today). */
const DEFAULT_TZ = 'Asia/Dhaka';

interface ListRow {
  id: string;
  name: string;
  slug: string;
  type_key: string;
  type_name_bn: string;
  type_name_en: string;
  status: PlatformInstituteListItem['status'];
  plan_name: string | null;
  trial_ends_on: Date | null;
  created_at: Date;
  owner_name: string | null;
  owner_name_bn: string | null;
  owner_phone: string | null;
  owner_status: string | null;
  owner_invited_at: Date | null;
  active_students: bigint;
  sms_this_month: bigint;
  overdue_count: bigint;
  overdue_paisa: bigint;
  total: bigint;
  origin: PlatformInstituteListItem['origin'];
  exit_kind: ExitKind | null;
  exit_delete_after: Date | null;
}

/**
 * Institutes as Jantrik's admins see them: metadata, plan, limits and counts, through the
 * platform functions (never an institute's students, guardians or attendance). Writes inside an
 * institute (creating it, its owner invitation) go through InstituteProvisioning, which runs as
 * the API's main role in its own transaction; the platform side (plan, platform audit) follows in
 * this request's platform transaction.
 */
@Injectable()
export class PlatformInstitutesService {
  constructor(
    private readonly db: PlatformDb,
    private readonly context: RequestContext,
    private readonly provisioning: InstituteProvisioning,
    private readonly access: TenantAccessService,
    private readonly exports: InstituteExportService,
    private readonly clock: Clock,
    private readonly exitAccess: InstituteExitService,
  ) {}

  private get adminId(): string {
    return this.context.requirePlatform().adminId;
  }

  async options(): Promise<PlatformInstituteOptions> {
    const [row] = await this.db.tx.$queryRaw<{ v: PlatformInstituteOptions }[]>`
      SELECT platform_institute_options() AS v`;
    return { types: row?.v.types ?? [], plans: [...(row?.v.plans ?? [])].sort() };
  }

  async list(q: z.output<typeof platformInstituteListQuerySchema>): Promise<PlatformInstitutePage> {
    const query = (offset: number, limit: number) => this.db.tx.$queryRaw<ListRow[]>`
      SELECT * FROM platform_list_institutes(${q.search || null}, ${q.type || null},
        ${q.status ?? null}, ${q.plan || null}, ${q.trialEnded ?? null}::boolean,
        ${q.overdue ?? null}::boolean,
        ${offset}::int, ${limit}::int, ${q.selfServe ?? null})`;
    const rows = await query((q.page - 1) * q.pageSize, q.pageSize);
    // Past the last page: still report the total.
    const total = rows[0]?.total ?? (q.page > 1 ? ((await query(0, 1))[0]?.total ?? 0n) : 0n);
    const today = todayIn(DEFAULT_TZ);
    return {
      items: rows.map((r) => {
        const trialEndsOn = r.trial_ends_on ? isoDate(r.trial_ends_on) : null;
        return {
          id: r.id,
          name: r.name,
          slug: r.slug,
          type: { key: r.type_key, nameBn: r.type_name_bn, nameEn: r.type_name_en },
          status: r.status,
          planName: r.plan_name,
          trialEndsOn,
          trialEnded: r.status === 'TRIAL' && trialEndsOn !== null && trialEndsOn < today,
          createdAt: r.created_at.toISOString(),
          owner: r.owner_status
            ? {
                name: r.owner_name,
                nameBn: r.owner_name_bn,
                phone: r.owner_phone,
                status: ownerStatus(r.owner_status, r.owner_invited_at),
                invitedAt: r.owner_invited_at?.toISOString() ?? null,
              }
            : null,
          activeStudents: Number(r.active_students),
          smsThisMonth: Number(r.sms_this_month),
          overdueCount: Number(r.overdue_count),
          overduePaisa: Number(r.overdue_paisa),
          origin: r.origin,
          openExit:
            r.exit_kind && r.exit_delete_after
              ? { kind: r.exit_kind, deleteAfter: isoDate(r.exit_delete_after) }
              : null,
        };
      }),
      total: Number(total),
      page: q.page,
      pageSize: q.pageSize,
    };
  }

  async detail(id: string): Promise<PlatformInstituteDetail> {
    const rows = await this.db.tx.$queryRaw<
      { v: RawDetail }[]
    >`SELECT platform_get_institute(${id}::uuid) AS v`.catch(platformDbError);
    return toDetail(rows[0]!.v);
  }

  /**
   * A new institute's package as `platform_register_institute` checks it (SS-2c.4): in the list,
   * on sale and as the form showed it (else 409 STALE), or 422 BAD_PACKAGE. The check holds the
   * package's row in this request's platform transaction, which stays open until the plan is
   * registered: an edit of the package waits meanwhile, so register cannot refuse it after the
   * institute is made (the review of 2c).
   */
  private async checkNewPackage(packageId: string | null, seenAt: string | null): Promise<void> {
    if (packageId === null) return;
    await this.db.tx.$executeRaw`
      SELECT platform_check_package(${packageId}::uuid, ${seenAt}::timestamptz)`.catch(
      platformDbError,
    );
  }

  /**
   * Provision a TRIAL institute with its owner invitation, then record the plan, limits and the
   * platform audit entry. The response is built from what was typed: the same whether or not
   * the owner's phone already belonged to someone.
   */
  /**
   * A link name a live sign-up request holds (self-serve step 6c, SS-6c.9: unfinished, or waiting
   * for approval under 7 days, SS-6a.14) is refused, so the request's approval does not fail on it.
   * Read without the sign-up's lock: a sign-up that takes the name in the moment between ends as
   * 6a's SLUG_TAKEN does.
   */
  private async refuseHeldSlug(slug: string): Promise<void> {
    const [row] = await this.db.tx.$queryRaw<{ held: boolean }[]>`
      SELECT platform_signup_slug_held(${slug}) AS held`;
    if (row?.held) {
      throw apiError(
        409,
        'SLUG_HELD',
        'A sign-up request holds this link name: reject it or pick another name',
        { field: 'slug' },
      );
    }
  }

  async create(input: z.output<typeof platformCreateInstituteSchema>, ip: string) {
    const year = input.academicYear ?? calendarYear(todayIn(DEFAULT_TZ));
    // The institute is made (and committed) before its plan: a package the plan's function would
    // refuse is refused first, so a refusal leaves no institute behind (self-serve step 2c), and
    // held until the plan is registered, so no edit meanwhile makes the plan's function refuse it.
    await this.checkNewPackage(input.plan.packageId, input.plan.packageListUpdatedAt);
    await this.refuseHeldSlug(input.slug);
    const { tenantId } = await this.provisioning.create(
      {
        name: input.name,
        slug: input.slug,
        instituteTypeKey: input.instituteTypeKey,
        modules: input.modules,
        academicYear: year,
        owner: input.owner,
      },
      { platformAdminId: this.adminId },
    );
    const p = input.plan;
    const details = {
      name: input.name,
      slug: input.slug,
      instituteType: input.instituteTypeKey,
      modules: input.modules,
      owner: { name: input.owner.name, phone: input.owner.phone },
      plan: p,
      trialEndsOn: input.trialEndsOn,
      limits: input.limits,
    };
    await this.db.tx.$executeRaw`
      SELECT platform_register_institute(${tenantId}::uuid, ${p.planName}, ${p.pricing},
        ${JSON.stringify(p.modulePrices)}::jsonb, ${p.minimumPaisa}::int,
        ${p.flatPaisa}::int, ${p.packageId}::uuid, ${p.packageListUpdatedAt}::timestamptz,
        ${p.cycle}, ${p.yearlyDiscountPercent}::int, ${p.dueDays}::int,
        ${input.trialEndsOn}::date, ${input.limits.studentLimit}::int,
        ${input.limits.smsDailyCap}::int, ${JSON.stringify(details)}::jsonb, ${ip})`.catch(
      platformDbError,
    );
    return {
      id: tenantId,
      name: input.name,
      slug: input.slug,
      owner: {
        name: input.owner.name,
        nameBn: input.owner.nameBn,
        phone: input.owner.phone,
        status: 'INVITED' as const,
        inviteExpiresAt: new Date(Date.now() + INVITE_MS).toISOString(),
      },
    };
  }

  async setStatus(
    id: string,
    action: 'SUSPEND' | 'REACTIVATE' | 'ACTIVATE',
    reason: string,
    ip: string,
  ) {
    await this.db.tx.$queryRaw`
      SELECT platform_set_institute_status(${id}::uuid, ${action}, ${reason}, ${ip})::text AS s`.catch(
      platformDbError,
    );
    return this.detail(id);
  }

  /**
   * The full export of an institute, started on its owner's written request (`reason`: the
   * request's reference; docs/exit.md, decision X-C). The file goes to the owner's settings page
   * only: the platform never downloads it. Queued after the platform transaction commits.
   */
  async requestExport(id: string, reason: string, ip: string): Promise<PlatformInstituteExport[]> {
    // Before the row is stored, so the daily sweep finds it even if its job is lost.
    await this.exports.track(id);
    const [row] = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT platform_request_institute_export(${id}::uuid, ${reason}, ${ip})::text AS id`.catch(
      platformDbError,
    );
    await this.context.afterCommit(() => this.exports.enqueue({ tenantId: id, exportId: row!.id }));
    return this.listExports(id);
  }

  /** The institute's last exports: metadata only. */
  async listExports(id: string): Promise<PlatformInstituteExport[]> {
    const [row] = await this.db.tx.$queryRaw<{ v: PlatformInstituteExport[] }[]>`
      SELECT platform_institute_exports(${id}::uuid) AS v`.catch(platformDbError);
    return row!.v;
  }

  /** The institute's exits, newest first (docs/exit.md → The exit lifecycle). */
  async listExits(id: string): Promise<PlatformInstituteExit[]> {
    const [row] = await this.db.tx.$queryRaw<{ v: PlatformInstituteExit[] }[]>`
      SELECT platform_institute_exits(${id}::uuid) AS v`.catch(platformDbError);
    const exits = row!.v;
    // An exit not read-only yet stays listed for the daily sweep (a lost list heals here too).
    if (exits.some((e) => !e.cancelledAt && !e.archivedAt && !e.deletedAt)) {
      await this.exitAccess.track(id);
    }
    return exits;
  }

  /**
   * Records the institute's exit (decisions X-A, X-L): its link name typed to confirm, a reason
   * and the dates. "Today" is the institute's date by the API's clock (the test clock in tests).
   * Nothing is blocked yet; the owners see the dates on their dashboard.
   */
  async recordExit(
    id: string,
    input: z.output<typeof platformRecordExitSchema>,
    ip: string,
  ): Promise<PlatformInstituteExit[]> {
    const { timezone } = await this.detail(id);
    const today = todayAt(timezone, this.clock.now());
    // Listed for the daily sweep before the exit is stored, so it is found even if this request's
    // after-commit step is lost.
    await this.exitAccess.track(id);
    await this.db.tx.$queryRaw`
      SELECT platform_record_exit(${id}::uuid, ${input.confirmSlug}, ${input.reason},
        ${today}::date, ${input.accessEndsOn}::date, ${input.exportUntil ?? null}::date,
        ${input.deleteAfter ?? null}::date, ${ip})::text AS id`.catch(platformDbError);
    // Access ends today: read-only at once, in the institute's own transaction after this commits.
    // The list answered is read before that move (archivedAt still null): the platform card reads
    // it again (review round 2, nit 2).
    if (input.accessEndsOn <= today) {
      await this.context.afterCommit(() => this.exitAccess.archiveIfDue(id));
    }
    return this.listExits(id);
  }

  /** Cancels the open exit (X-M): an institute already read-only returns to its status. */
  async cancelExit(id: string, reason: string, ip: string): Promise<PlatformInstituteExit[]> {
    await this.db.tx.$queryRaw`
      SELECT platform_cancel_exit(${id}::uuid, ${reason}, ${ip}) AS status`.catch(platformDbError);
    return this.listExits(id);
  }

  async setModule(id: string, module: PlatformModule, enabled: boolean, ip: string) {
    const [row] = await this.db.tx.$queryRaw<{ changed: boolean }[]>`
      SELECT platform_set_module(${id}::uuid, ${module}, ${enabled}, ${ip}) AS changed`.catch(
      platformDbError,
    );
    if (row?.changed) await this.access.invalidateModulesAfterCommit(id);
    return this.detail(id);
  }

  /**
   * The plan (pricing: a price for every module and the monthly minimum, a flat price, or a
   * package; cycle, trial end, first month invoiced); limits are separate. The package is copied
   * from the list in SQL (SS-2c.4): a new one, or "Use the list package" (a list time sent).
   */
  async setPlan(id: string, plan: z.output<typeof platformSetPlanSchema>, ip: string) {
    await this.db.tx.$executeRaw`
      SELECT platform_set_plan(${id}::uuid, ${plan.planName}, ${plan.pricing},
        ${JSON.stringify(plan.modulePrices)}::jsonb, ${plan.minimumPaisa}::int,
        ${plan.flatPaisa}::int, ${plan.packageId}::uuid, ${plan.packageListUpdatedAt}::timestamptz,
        ${plan.cycle},
        ${plan.yearlyDiscountPercent}::int, ${plan.dueDays}::int, ${plan.trialEndsOn}::date,
        ${plan.billingStartsOn}::date, ${ip})`.catch(platformDbError);
    return this.detail(id);
  }

  async setLimits(id: string, limits: PlatformLimits, ip: string) {
    await this.db.tx.$executeRaw`
      SELECT platform_set_limits(${id}::uuid, ${limits.studentLimit}::int,
        ${limits.smsDailyCap}::int, ${ip})`.catch(platformDbError);
    return this.detail(id);
  }

  async inviteOwner(id: string, owner: z.output<typeof platformOwnerSchema>, ip: string) {
    const { userId } = await this.provisioning.inviteOwner(id, owner, this.adminId);
    await this.audit(
      'INSTITUTE_OWNER_INVITE',
      id,
      userId,
      {
        name: owner.name,
        phone: owner.phone,
      },
      ip,
    );
    return this.detail(id);
  }

  async resendOwnerInvitation(id: string, userId: string, ip: string) {
    await this.provisioning.resendOwnerInvitation(id, userId, this.adminId);
    await this.audit('INSTITUTE_OWNER_REINVITE', id, userId, {}, ip);
    return this.detail(id);
  }

  async cancelOwnerInvitation(id: string, userId: string, ip: string) {
    await this.provisioning.cancelOwnerInvitation(id, userId, this.adminId);
    await this.audit('INSTITUTE_OWNER_CANCEL', id, userId, {}, ip);
    return this.detail(id);
  }

  private async audit(
    action: string,
    tenantId: string,
    userId: string,
    details: Record<string, unknown>,
    ip: string,
  ): Promise<void> {
    await this.db.tx.$queryRaw`
      SELECT platform_audit(${action}, ${tenantId}::uuid, 'membership', ${userId},
        ${JSON.stringify(details)}::jsonb, ${ip})::text AS id`;
  }
}

// ── mapping ──

interface RawDetail extends Omit<
  PlatformInstituteDetail,
  'owners' | 'trialEnded' | 'createdAt' | 'suspendedAt' | 'modules' | 'counts'
> {
  createdAt: string;
  suspendedAt: string | null;
  modules: {
    key: PlatformInstituteDetail['modules'][number]['key'];
    enabled: boolean;
    enabledAt: string | null;
  }[];
  owners: (Omit<PlatformInstituteOwner, 'status' | 'inviteExpiresAt'> & { status: string })[];
  counts: Omit<PlatformInstituteDetail['counts'], 'lastActivityAt'> & {
    lastActivityAt: string | null;
  };
}

function toDetail(v: RawDetail): PlatformInstituteDetail {
  const today = todayIn(v.timezone);
  const trialEndsOn = v.subscription?.trialEndsOn ?? null;
  return {
    ...v,
    createdAt: iso(v.createdAt)!,
    suspendedAt: iso(v.suspendedAt),
    modules: v.modules.map((m) => ({ ...m, enabledAt: iso(m.enabledAt) })),
    trialEnded: v.status === 'TRIAL' && trialEndsOn !== null && trialEndsOn < today,
    owners: v.owners.map((o) => {
      const invitedAt = o.invitedAt ? new Date(o.invitedAt) : null;
      const status = ownerStatus(o.status, invitedAt);
      return {
        ...o,
        status,
        invitedAt: invitedAt?.toISOString() ?? null,
        inviteExpiresAt:
          status === 'INVITED' && invitedAt
            ? new Date(invitedAt.getTime() + INVITE_MS).toISOString()
            : null,
      };
    }),
    counts: { ...v.counts, lastActivityAt: iso(v.counts.lastActivityAt) },
  };
}

function ownerStatus(status: string, invitedAt: Date | null): PlatformOwnerStatus {
  if (status === 'INVITED' && (invitedAt?.getTime() ?? 0) + INVITE_MS <= Date.now()) {
    return 'EXPIRED';
  }
  return status as PlatformOwnerStatus;
}

const iso = (value: string | null): string | null => (value ? new Date(value).toISOString() : null);
const isoDate = (d: Date): IsoDate => d.toISOString().slice(0, 10) as IsoDate;

/** January to December of today's year (named after it). */
function calendarYear(today: IsoDate) {
  const y = today.slice(0, 4);
  return { name: y, startDate: `${y}-01-01` as IsoDate, endDate: `${y}-12-31` as IsoDate };
}

const parseModule = (value: string): PlatformModule => {
  if (!(PLATFORM_MODULES as readonly string[]).includes(value)) {
    throw new BadRequestException('Unknown module');
  }
  return value as PlatformModule;
};

const ipOf = (req: Request) => req.ip ?? 'unknown';

@Controller('platform/institutes')
@PlatformRoute()
export class PlatformInstitutesController {
  constructor(private readonly institutes: PlatformInstitutesService) {}

  @Get()
  list(@Query() q: InstituteListQueryDto): Promise<PlatformInstitutePage> {
    return this.institutes.list(q);
  }

  @Get('options')
  options(): Promise<PlatformInstituteOptions> {
    return this.institutes.options();
  }

  @Post()
  @PlatformTxTimeout(60_000)
  create(@Body() dto: CreateInstituteDto, @Req() req: Request) {
    return this.institutes.create(dto, ipOf(req));
  }

  @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string): Promise<PlatformInstituteDetail> {
    return this.institutes.detail(id);
  }

  @Get(':id/exports')
  exports(@Param('id', ParseUUIDPipe) id: string): Promise<PlatformInstituteExport[]> {
    return this.institutes.listExports(id);
  }

  @Post(':id/exports')
  @HttpCode(202)
  requestExport(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ExportRequestDto,
    @Req() req: Request,
  ): Promise<PlatformInstituteExport[]> {
    return this.institutes.requestExport(id, dto.reason, ipOf(req));
  }

  @Get(':id/exits')
  exits(@Param('id', ParseUUIDPipe) id: string): Promise<PlatformInstituteExit[]> {
    return this.institutes.listExits(id);
  }

  /** Records the institute's exit: its link name typed to confirm, a reason, the dates. */
  @Post(':id/exits')
  recordExit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RecordExitDto,
    @Req() req: Request,
  ): Promise<PlatformInstituteExit[]> {
    return this.institutes.recordExit(id, dto, ipOf(req));
  }

  @Post(':id/exits/cancel')
  @HttpCode(200)
  cancelExit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelExitDto,
    @Req() req: Request,
  ): Promise<PlatformInstituteExit[]> {
    return this.institutes.cancelExit(id, dto.reason, ipOf(req));
  }

  @Post(':id/suspend')
  @HttpCode(200)
  suspend(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: StatusChangeDto,
    @Req() req: Request,
  ): Promise<PlatformInstituteDetail> {
    return this.institutes.setStatus(id, 'SUSPEND', dto.reason, ipOf(req));
  }

  @Post(':id/reactivate')
  @HttpCode(200)
  reactivate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: StatusChangeDto,
    @Req() req: Request,
  ): Promise<PlatformInstituteDetail> {
    return this.institutes.setStatus(id, 'REACTIVATE', dto.reason, ipOf(req));
  }

  /** TRIAL → ACTIVE: invoices start with the next month (unless the plan says otherwise). */
  @Post(':id/activate')
  @HttpCode(200)
  activate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: StatusChangeDto,
    @Req() req: Request,
  ): Promise<PlatformInstituteDetail> {
    return this.institutes.setStatus(id, 'ACTIVATE', dto.reason, ipOf(req));
  }

  @Put(':id/plan')
  setPlan(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetPlanDto,
    @Req() req: Request,
  ): Promise<PlatformInstituteDetail> {
    return this.institutes.setPlan(id, dto, ipOf(req));
  }

  @Put(':id/modules/:module')
  setModule(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('module') module: string,
    @Body() dto: ModuleDto,
    @Req() req: Request,
  ): Promise<PlatformInstituteDetail> {
    return this.institutes.setModule(id, parseModule(module), dto.enabled, ipOf(req));
  }

  @Put(':id/limits')
  setLimits(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: LimitsDto,
    @Req() req: Request,
  ): Promise<PlatformInstituteDetail> {
    return this.institutes.setLimits(id, dto, ipOf(req));
  }

  @Post(':id/owner-invitations')
  @HttpCode(200)
  inviteOwner(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: OwnerDto,
    @Req() req: Request,
  ): Promise<PlatformInstituteDetail> {
    return this.institutes.inviteOwner(id, dto, ipOf(req));
  }

  @Post(':id/owner-invitations/:userId/resend')
  @HttpCode(200)
  resend(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Req() req: Request,
  ): Promise<PlatformInstituteDetail> {
    return this.institutes.resendOwnerInvitation(id, userId, ipOf(req));
  }

  @Post(':id/owner-invitations/:userId/cancel')
  @HttpCode(200)
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Req() req: Request,
  ): Promise<PlatformInstituteDetail> {
    return this.institutes.cancelOwnerInvitation(id, userId, ipOf(req));
  }
}
