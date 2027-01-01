import {
  Body,
  Controller,
  Get,
  HttpCode,
  Injectable,
  Logger,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  platformApproveSignupSchema,
  platformSignupReasonSchema,
  platformSignupRequestQuerySchema,
  signupRejectedSmsText,
  type ModuleKey,
  type PlatformSignupDecision,
  type PlatformSignupRequest,
  type PlatformSignupRequestPage,
  type SignupQueueReason,
  type SignupRequestState,
  type UiLocale,
} from '@jantrik/shared';
import type { Request } from 'express';
import type { z } from 'zod';
import { ownsAnInstitute } from '../auth/login-lookup.js';
import { apiError } from '../common/api-error.js';
import { PlatformRoute } from '../common/decorators.js';
import { RequestContext } from '../common/request-context.js';
import { zodDto } from '../common/zod.js';
import { PlatformDb, platformDbError } from '../platform/platform-db.js';
import { PlatformSystemService, type SignupRequestView } from '../platform/platform-system.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SmsService } from '../sms/sms.service.js';
import { failureCode, SignupSteps } from './signup-steps.js';
import { SignupTokens } from './signup-tokens.js';

class RequestQueryDto extends zodDto(platformSignupRequestQuerySchema) {}
class ApproveDto extends zodDto(platformApproveSignupSchema) {}
class ReasonDto extends zodDto(platformSignupReasonSchema) {}

/** A row of platform_list_signup_requests. */
interface RequestRow {
  id: string;
  state: SignupRequestState;
  queued_reason: SignupQueueReason | null;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
  decided_at: Date | null;
  decided_by_name: string | null;
  reject_reason: string | null;
  trial_released_at: Date | null;
  trial_released_by_name: string | null;
  trial_release_reason: string | null;
  institute_id: string | null;
  institute_name: string | null;
  institute_slug: string | null;
  institute_name_bn: string | null;
  institute_name_en: string | null;
  type_key: string;
  type_name_bn: string | null;
  type_name_en: string | null;
  slug: string;
  modules: ModuleKey[];
  student_count: number | null;
  terms_version: string;
  phone_masked: string | null;
  locale: UiLocale;
  attempts: number;
  last_error: string | null;
  forgotten: boolean;
  slug_free: boolean | null;
  total: bigint;
}

const iso = (d: Date | null) => d?.toISOString() ?? null;

/**
 * The platform's side of sign-up (self-serve step 6c, docs/plans/self-serve-saas.md → "Part 2 as
 * built: the platform side (6c)"): the requests page (SS-6c.3), approving a waiting request
 * (SS-6c.4, SS-6c.5), rejecting it (SS-6c.6) and granting a phone another trial (SS-6c.7). Any
 * platform admin with a session (the platform has no finer permissions). The database decides and
 * audits each, under its locks (the platform_* definers); this adds what it cannot know: the
 * phone's institutes (one trial per phone, SS-6a.13), the steps after an approval and the SMS.
 */
@Injectable()
export class SignupDecisionsService {
  private readonly logger = new Logger(SignupDecisionsService.name);

  constructor(
    private readonly db: PlatformDb,
    private readonly system: PlatformSystemService,
    private readonly steps: SignupSteps,
    private readonly tokens: SignupTokens,
    private readonly sms: SmsService,
    private readonly prisma: PrismaService,
    private readonly context: RequestContext,
  ) {}

  async list(
    q: z.output<typeof platformSignupRequestQuerySchema>,
  ): Promise<PlatformSignupRequestPage> {
    const query = (offset: number, limit: number) => this.db.tx.$queryRaw<RequestRow[]>`
      SELECT * FROM platform_list_signup_requests(${q.state}, ${q.institute ?? null}::uuid,
                                                  ${offset}::int, ${limit}::int)`;
    const rows = await query((q.page - 1) * q.pageSize, q.pageSize);
    const total = rows[0]?.total ?? (q.page > 1 ? ((await query(0, 1))[0]?.total ?? 0n) : 0n);
    return {
      items: rows.map((r): PlatformSignupRequest => ({
        id: r.id,
        state: r.state,
        queuedReason: r.queued_reason,
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
        completedAt: iso(r.completed_at),
        decidedAt: iso(r.decided_at),
        decidedBy: r.decided_by_name,
        rejectReason: r.reject_reason,
        trialReleasedAt: iso(r.trial_released_at),
        trialReleasedBy: r.trial_released_by_name,
        trialReleaseReason: r.trial_release_reason,
        institute:
          r.institute_name !== null && r.institute_id !== null && r.institute_slug !== null
            ? { id: r.institute_id, name: r.institute_name, slug: r.institute_slug }
            : null,
        instituteNameBn: r.institute_name_bn,
        instituteNameEn: r.institute_name_en,
        type: { key: r.type_key, nameBn: r.type_name_bn, nameEn: r.type_name_en },
        slug: r.slug,
        modules: r.modules,
        studentCount: r.student_count,
        termsVersion: r.terms_version,
        phoneMasked: r.phone_masked,
        locale: r.locale,
        attempts: r.attempts,
        lastError: r.last_error,
        forgotten: r.forgotten,
        slugFree: r.slug_free,
      })),
      total: Number(total),
      page: q.page,
      pageSize: q.pageSize,
    };
  }

  /**
   * SS-6c.4: the database moves a waiting request on (its link name checked again, or the admin's
   * `slug`); before the commit, one trial per phone again: a phone that owns an institute now
   * (its released requests' aside, SS-6c.7) is refused and nothing changes. After the commit, 6a's
   * steps make the person, the institute and the trial at once; a step that fails leaves the
   * request where it stopped (counted), and the nightly job finishes it. The SMS goes from the run
   * that registers it (SignupSteps, SS-6c.5).
   */
  async approve(id: string, slug: string | undefined, ip: string): Promise<PlatformSignupDecision> {
    const [row] = await this.db.tx.$queryRaw<{ v: SignupRequestView }[]>`
      SELECT platform_approve_signup(${id}::uuid, ${slug ?? null}::text, ${ip}) AS v`.catch(
      platformDbError,
    );
    const request = row!.v;
    const released = await this.system.signupReleased(this.tokens.phoneHash(request.phone));
    if (await ownsAnInstitute(this.prisma.client, request.phone, released)) {
      throw apiError(
        409,
        'SIGNUP_PHONE_OWNS_INSTITUTE',
        'This phone owns an institute already (one free trial per phone): reject the request',
      );
    }
    await this.context.afterCommit(() =>
      this.steps.finish(request).then(
        () => undefined,
        // Only the error's code (failureCode, as the request records it): a database error's
        // message can carry the phone, a name or the link name.
        (error: unknown) =>
          this.logger.warn(
            `sign-up ${request.id}: stopped after its approval (the nightly job finishes it): ${failureCode(error)}`,
          ),
      ),
    );
    return { id, decision: 'APPROVED' };
  }

  /**
   * SS-6c.6: REJECTED with the reason (kept on the request and in the audit), the phone cleared
   * and the link name free; the person's SMS (after the commit) never carries the reason.
   */
  async reject(id: string, reason: string, ip: string): Promise<PlatformSignupDecision> {
    const [row] = await this.db.tx.$queryRaw<{ v: { phone: string | null; locale: UiLocale } }[]>`
      SELECT platform_reject_signup(${id}::uuid, ${reason}, ${ip}) AS v`.catch(platformDbError);
    const { phone, locale } = row!.v;
    if (phone) {
      await this.sms.send(phone, signupRejectedSmsText(locale), 'SIGNUP_DECISION', {
        maskLog: true,
      });
    }
    return { id, decision: 'REJECTED' };
  }

  /** SS-6c.7: a completed request no longer holds its phone; the reason is kept and audited. */
  async release(id: string, reason: string, ip: string): Promise<PlatformSignupDecision> {
    await this.db.tx.$executeRaw`
      SELECT platform_release_signup_trial(${id}::uuid, ${reason}, ${ip})`.catch(platformDbError);
    return { id, decision: 'TRIAL_RELEASED' };
  }
}

const ipOf = (req: Request) => req.ip ?? 'unknown';

@Controller('platform/signup-requests')
@PlatformRoute()
export class SignupDecisionsController {
  constructor(private readonly decisions: SignupDecisionsService) {}

  @Get()
  list(@Query() q: RequestQueryDto): Promise<PlatformSignupRequestPage> {
    return this.decisions.list(q);
  }

  @Post(':id/approve')
  @HttpCode(200)
  approve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApproveDto,
    @Req() req: Request,
  ): Promise<PlatformSignupDecision> {
    return this.decisions.approve(id, dto.slug, ipOf(req));
  }

  @Post(':id/reject')
  @HttpCode(200)
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReasonDto,
    @Req() req: Request,
  ): Promise<PlatformSignupDecision> {
    return this.decisions.reject(id, dto.reason, ipOf(req));
  }

  @Post(':id/release')
  @HttpCode(200)
  release(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReasonDto,
    @Req() req: Request,
  ): Promise<PlatformSignupDecision> {
    return this.decisions.release(id, dto.reason, ipOf(req));
  }
}
