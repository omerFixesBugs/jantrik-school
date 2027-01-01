import { BullModule } from '@nestjs/bullmq';
import { Body, Controller, Get, HttpCode, Module, Post, Query, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  platformAuditQuerySchema,
  platformLoginSchema,
  platformVerifySchema,
  type PlatformAdminInfo,
  type PlatformAuditEntry,
  type PlatformLoginResponse,
  type PlatformVerifyResponse,
} from '@jantrik/shared';
import type { Request, Response } from 'express';
import { AuthModule } from '../auth/auth.module.js';
import { ExitsModule } from '../exits/exits.module.js';
import { ExportsModule } from '../exports/exports.module.js';
import { PlatformRoute } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { refreshCookieSecure } from '../config/dev-lan.js';
import type { Env } from '../config/env.js';
import { PlatformAuthService } from './platform-auth.service.js';
import { PlatformBillingController, PlatformBillingService } from './platform-billing.js';
import { PlatformDb } from './platform-db.js';
import { PlatformInstitutesController, PlatformInstitutesService } from './platform-institutes.js';
import {
  PLATFORM_BILLING_QUEUE,
  PlatformInvoicesJob,
  PlatformInvoicesProcessor,
} from './platform-invoices-job.js';
import { PlatformPackagesController, PlatformPackagesService } from './platform-packages.js';
import { PlatformSignups } from './platform-signups.js';
import { SignupTermsGate } from './signup-terms-gate.js';
import {
  PlatformPaymentClaimsController,
  PlatformPaymentClaimsService,
} from './platform-payment-claims.js';
import { PlatformPrismaService } from './platform-prisma.service.js';
import { PlatformSupportController, PlatformSupportService } from './platform-support.js';
import { PlatformSystemService } from './platform-system.js';
import {
  PLATFORM_TRIALS_QUEUE,
  PlatformTrialsProcessor,
  PlatformTrialsService,
} from './platform-trials.js';
import { PlatformUsageController, PlatformUsageService } from './platform-usage.js';
import { PLATFORM_COOKIE, PLATFORM_COOKIE_PATH, PLATFORM_MAX_SEC } from './platform.constants.js';

class PlatformLoginDto extends zodDto(platformLoginSchema) {}
class PlatformVerifyDto extends zodDto(platformVerifySchema) {}
class PlatformAuditQueryDto extends zodDto(platformAuditQuerySchema) {}

/**
 * /platform: Jantrik's own admins. Separate from institute auth in every way. Every route is a
 * platform session route unless it says `@PlatformRoute('login')`.
 */
@Controller('platform')
@PlatformRoute()
export class PlatformController {
  constructor(
    private readonly auth: PlatformAuthService,
    private readonly db: PlatformDb,
    private readonly config: ConfigService<Env, true>,
  ) {}

  @PlatformRoute('login')
  @Post('auth/login')
  @HttpCode(200)
  login(@Body() dto: PlatformLoginDto, @Req() req: Request): Promise<PlatformLoginResponse> {
    return this.auth.login(dto.identifier, dto.password, req.ip ?? 'unknown');
  }

  @PlatformRoute('login')
  @Post('auth/verify')
  @HttpCode(200)
  async verify(
    @Body() dto: PlatformVerifyDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PlatformVerifyResponse> {
    const { token, backupCodes } = await this.auth.verify(
      dto.challengeId,
      dto.code,
      req.ip ?? 'unknown',
      req.get('user-agent') ?? null,
    );
    res.cookie(PLATFORM_COOKIE, token, {
      ...this.cookieOptions(),
      maxAge: PLATFORM_MAX_SEC * 1000,
    });
    res.setHeader('Cache-Control', 'no-store');
    const admin = await this.auth.adminForToken(token);
    return { admin, ...(backupCodes ? { backupCodes } : {}) };
  }

  @PlatformRoute()
  @Post('auth/logout')
  @HttpCode(204)
  async logout(@Res({ passthrough: true }) res: Response): Promise<void> {
    await this.auth.logout(this.db.tx);
    res.clearCookie(PLATFORM_COOKIE, this.cookieOptions());
  }

  @PlatformRoute()
  @Get('auth/me')
  me(): Promise<PlatformAdminInfo> {
    return this.auth.me(this.db.tx);
  }

  @PlatformRoute()
  @Get('audit')
  audit(@Query() q: PlatformAuditQueryDto): Promise<PlatformAuditEntry[]> {
    return this.auth.audit(this.db.tx, q.before, q.beforeId, q.limit);
  }

  private cookieOptions() {
    return {
      httpOnly: true,
      secure: refreshCookieSecure({
        NODE_ENV: this.config.get('NODE_ENV', { infer: true }),
        DEV_LAN: this.config.get('DEV_LAN', { infer: true }),
        COOKIE_SECURE: this.config.get('COOKIE_SECURE', { infer: true }),
      }),
      sameSite: 'strict' as const,
      path: PLATFORM_COOKIE_PATH,
    };
  }
}

@Module({
  imports: [
    AuthModule,
    ExportsModule,
    ExitsModule,
    // The daily trial job (self-serve step 4a, SS-4a.5).
    BullModule.registerQueue({ name: PLATFORM_TRIALS_QUEUE }),
    // The monthly invoice job (self-serve step 5a, SS-5a.8).
    BullModule.registerQueue({ name: PLATFORM_BILLING_QUEUE }),
  ],
  controllers: [
    PlatformController,
    PlatformInstitutesController,
    PlatformBillingController,
    // "Payments to check": the owners' bKash claims (self-serve step 5b, SS-5b.7).
    PlatformPaymentClaimsController,
    PlatformPackagesController,
    PlatformUsageController,
    PlatformSupportController,
  ],
  providers: [
    PlatformAuthService,
    PlatformDb,
    PlatformPrismaService,
    PlatformInstitutesService,
    PlatformBillingService,
    PlatformPaymentClaimsService,
    PlatformPackagesService,
    PlatformUsageService,
    PlatformSupportService,
    // Whether the approved Terms are published (self-serve step 6c, SS-6c.2).
    SignupTermsGate,
    // The admin's sign-up functions (self-serve step 6c); src/signup's routes use them.
    PlatformSignups,
    // The system functions (self-serve step 3): no route. The daily trial job (step 4a) runs the
    // lapse, the lift's safety run (step 5b), the reminders and the first invoices; the monthly
    // job (step 5a) the month's invoices.
    PlatformSystemService,
    PlatformTrialsService,
    PlatformTrialsProcessor,
    PlatformInvoicesJob,
    PlatformInvoicesProcessor,
  ],
  // The global PlatformAuthGuard and PlatformContextInterceptor (registered in AppModule) need
  // the first two; the owner's /billing (src/billing, self-serve step 5a) the system functions.
  exports: [
    PlatformDb,
    PlatformPrismaService,
    PlatformSystemService,
    SignupTermsGate,
    PlatformSignups,
  ],
})
export class PlatformModule {}
