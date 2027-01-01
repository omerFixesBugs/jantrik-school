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
  type PlatformSignupDecision,
  type PlatformSignupRequestPage,
} from '@jantrik/shared';
import type { Request } from 'express';
import type { z } from 'zod';
import { ownsAnInstitute } from '../auth/login-lookup.js';
import { apiError } from '../common/api-error.js';
import { PlatformRoute } from '../common/decorators.js';
import { RequestContext } from '../common/request-context.js';
import { zodDto } from '../common/zod.js';
import { PlatformSignups } from '../platform/platform-signups.js';
import { PlatformSystemService } from '../platform/platform-system.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SmsService } from '../sms/sms.service.js';
import { failureCode, SignupSteps } from './signup-steps.js';
import { SignupTokens } from './signup-tokens.js';

class RequestQueryDto extends zodDto(platformSignupRequestQuerySchema) {}
class ApproveDto extends zodDto(platformApproveSignupSchema) {}
class ReasonDto extends zodDto(platformSignupReasonSchema) {}

/**
 * The platform's side of sign-up (self-serve step 6c, docs/plans/self-serve-saas.md → "Part 2 as
 * built: the platform side (6c)"): the requests page (SS-6c.3), approving a waiting request
 * (SS-6c.4, SS-6c.5), rejecting it (SS-6c.6) and granting a phone another trial (SS-6c.7). Any
 * platform admin with a session (the platform has no finer permissions). The database decides and
 * audits each, under its locks (the platform's definers, called by src/platform's PlatformSignups);
 * this adds what it cannot know: the phone's institutes (one trial per phone, SS-6a.13), the steps
 * after an approval and the SMS.
 */
@Injectable()
export class SignupDecisionsService {
  private readonly logger = new Logger(SignupDecisionsService.name);

  constructor(
    private readonly signups: PlatformSignups,
    private readonly system: PlatformSystemService,
    private readonly steps: SignupSteps,
    private readonly tokens: SignupTokens,
    private readonly sms: SmsService,
    private readonly prisma: PrismaService,
    private readonly context: RequestContext,
  ) {}

  list(q: z.output<typeof platformSignupRequestQuerySchema>): Promise<PlatformSignupRequestPage> {
    return this.signups.list(q);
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
    const request = await this.signups.approve(id, slug, ip);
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
    const { phone, locale } = await this.signups.reject(id, reason, ip);
    if (phone) {
      await this.sms.send(phone, signupRejectedSmsText(locale), 'SIGNUP_DECISION', {
        maskLog: true,
      });
    }
    return { id, decision: 'REJECTED' };
  }

  /** SS-6c.7: a completed request no longer holds its phone; the reason is kept and audited. */
  async release(id: string, reason: string, ip: string): Promise<PlatformSignupDecision> {
    await this.signups.release(id, reason, ip);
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
