import { BullModule, Processor, WorkerHost } from '@nestjs/bullmq';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Logger,
  Module,
  Post,
  Put,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  sslcommerzCredentialsSchema,
  type GatewayAccountView,
  type GatewayTestQueued,
} from '@jantrik/shared';
import { DelayedError, type Job } from 'bullmq';
import { DemoLocked, RequireModule, Roles } from '../common/decorators.js';
import { RequestContext } from '../common/request-context.js';
import { zodDto } from '../common/zod.js';
import type { Env } from '../config/env.js';
import { FeeOnlineHooks } from '../fees/fee-online-hooks.js';
import { FeesModule } from '../fees/fees.module.js';
import { CheckoutService } from './checkout.service.js';
import { ConfirmService, PaymentJobError } from './confirm.service.js';
import { GatewayAccountService } from './gateway-account.service.js';
import { GuardianPaymentsController } from './guardian-payments.controller.js';
import { PaymentCredentialsService } from './payment-credentials.service.js';
import { PaymentEventsService } from './payment-events.service.js';
import { PAYMENTS_CONFIG, paymentsConfig } from './payments.config.js';
import {
  ACCOUNT_TEST_JOB,
  CHECKOUT_INIT_JOB,
  CONFIRM_JOB,
  PAYMENTS_QUEUE,
  PAYMENTS_SWEEP_JOB,
  RECONCILE_JOB,
  UNMATCHED_CHECK_JOB,
  type AccountTestJobData,
  type IntentJobData,
  type ReconcileJobData,
  type UnmatchedJobData,
} from './payments.constants.js';
import { PAYMENT_PROVIDER } from './provider.js';
import { GatewaySignalsController } from './public/gateway-signals.controller.js';
import { GatewaySignalsService } from './public/gateway-signals.service.js';
import { ReconcileJobError, ReconcileQueue, ReconcileService } from './reconcile.service.js';
import { OnlinePaymentsReportController } from './online-report.controller.js';
import { OnlinePaymentsReportService } from './online-report.service.js';
import { OnlinePaymentsController } from './review.controller.js';
import { ReviewService } from './review.service.js';
import { SettleService } from './settle.service.js';
import { SslcommerzProvider } from './sslcommerz/sslcommerz.provider.js';
import { isInstituteClosed } from '../tenancy/tenant-job-runner.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';

class SslcommerzCredentialsDto extends zodDto(sslcommerzCredentialsSchema) {}

/**
 * The institute's SSLCommerz account (docs/payments.md → Gateway accounts): the OWNER only (where
 * money goes), and only with the fee and online payment modules on (FEES alone until self-serve
 * step 2a; ONLINE_PAYMENTS needs FEES, SS-2a.5).
 */
@Controller('fees/online-payments/account')
@RequireModule('FEES', 'ONLINE_PAYMENTS')
@Roles('OWNER')
export class GatewayAccountController {
  constructor(private readonly accounts: GatewayAccountService) {}

  @Get()
  view(): Promise<GatewayAccountView> {
    return this.accounts.view();
  }

  /** Write-only: the values never come back, in this answer or any other. */
  @Put()
  @DemoLocked()
  save(@Body() dto: SslcommerzCredentialsDto): Promise<GatewayAccountView> {
    return this.accounts.saveCredentials(dto);
  }

  @Post('test')
  @HttpCode(202)
  @DemoLocked()
  test(): Promise<GatewayTestQueued> {
    return this.accounts.requestTest();
  }

  @Post('enable')
  @HttpCode(200)
  @DemoLocked()
  enable(): Promise<GatewayAccountView> {
    return this.accounts.enable();
  }

  @Post('disable')
  @HttpCode(200)
  @DemoLocked()
  disable(): Promise<GatewayAccountView> {
    return this.accounts.disable();
  }
}

/**
 * The payments queue's jobs (data: ids only). A failure is logged by job name and error name
 * only: a gateway's answer, a URL or a credential never reaches a log line or a failed job. Only
 * `confirm` and `reconcile` fail their job (a fixed code), so BullMQ retries them; a `confirm`
 * that found the payment's query slot taken waits in the queue as the same job (P7a2-x32).
 */
@Processor(PAYMENTS_QUEUE)
export class PaymentsProcessor extends WorkerHost {
  private readonly logger = new Logger(PaymentsProcessor.name);

  constructor(
    private readonly accounts: GatewayAccountService,
    private readonly checkout: CheckoutService,
    private readonly confirm: ConfirmService,
    private readonly reconcile: ReconcileService,
  ) {
    super();
  }

  async process(job: Job, token?: string): Promise<void> {
    let laterMs: number | null = null;
    try {
      switch (job.name) {
        case ACCOUNT_TEST_JOB:
          await this.accounts.runTest(job.data as AccountTestJobData);
          break;
        case CHECKOUT_INIT_JOB:
          await this.checkout.runInit(job.data as IntentJobData);
          break;
        case CONFIRM_JOB: {
          const result = await this.confirm.run(job.data as IntentJobData);
          if (result.kind === 'LATER') laterMs = result.delayMs;
          break;
        }
        case UNMATCHED_CHECK_JOB:
          await this.confirm.unmatchedCheck(job.data as UnmatchedJobData);
          break;
        case RECONCILE_JOB:
          await this.reconcile.run(job.data as ReconcileJobData);
          break;
        case PAYMENTS_SWEEP_JOB:
          await this.reconcile.sweep();
          break;
      }
    } catch (error) {
      // A read-only institute (its exit, docs/exit.md): refused, never retried. Its steps stay
      // listed (they run again if the exit is cancelled).
      if (isInstituteClosed(error)) throw error;
      this.logger.error(`Payments job ${job.name} failed: ${(error as Error).name}`);
      if (job.name === CONFIRM_JOB) {
        // Retried with a fixed code only (never the error itself: it could carry an answer).
        throw error instanceof PaymentJobError ? error : new Error('CONFIRM_FAILED');
      }
      if (job.name === RECONCILE_JOB) {
        // Retried (3 attempts); after the last one the step stays listed for the sweep.
        throw error instanceof PaymentJobError || error instanceof ReconcileJobError
          ? error
          : new Error('RECONCILE_FAILED');
      }
    }
    if (laterMs !== null) {
      // Not an attempt: the same job (same id) waits until the payment's query slot frees.
      if (!token) throw new Error('CONFIRM_LATER');
      await job.moveToDelayed(Date.now() + laterMs, token);
      throw new DelayedError();
    }
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: PAYMENTS_QUEUE }), FeesModule],
  // The account's controller first: its fixed paths win over OnlinePaymentsController's :id.
  controllers: [
    GatewayAccountController,
    OnlinePaymentsController,
    OnlinePaymentsReportController,
    GuardianPaymentsController,
    GatewaySignalsController,
  ],
  providers: [
    {
      provide: PAYMENTS_CONFIG,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => paymentsConfig(config),
    },
    SslcommerzProvider,
    { provide: PAYMENT_PROVIDER, useExisting: SslcommerzProvider },
    PaymentCredentialsService,
    GatewayAccountService,
    PaymentEventsService,
    CheckoutService,
    SettleService,
    ConfirmService,
    ReconcileQueue,
    ReconcileService,
    ReviewService,
    OnlinePaymentsReportService,
    GatewaySignalsService,
    PaymentsProcessor,
  ],
  exports: [
    PaymentCredentialsService,
    PAYMENT_PROVIDER,
    PAYMENTS_CONFIG,
    ConfirmService,
    SettleService,
    CheckoutService,
  ],
})
export class PaymentsModule implements OnModuleInit {
  constructor(
    private readonly hooks: FeeOnlineHooks,
    private readonly checkout: CheckoutService,
    private readonly settle: SettleService,
    private readonly reconcile: ReconcileService,
    private readonly review: ReviewService,
    private readonly access: TenantAccessService,
    private readonly context: RequestContext,
  ) {}

  /**
   * The request's institute has the ONLINE_PAYMENTS module on (self-serve 2a; FEES is the fee
   * pages' own guard): without it the fee pages offer no online payment and count none to check
   * (SS-2a.6), as its routes refuse them.
   */
  private async onlineOn(): Promise<boolean> {
    const modules = await this.access.getEnabledModules(this.context.requireTenantId());
    return modules.includes('ONLINE_PAYMENTS');
  }

  /**
   * The module's part in fees (FeeOnlineHooks), registered once at start: the counter's "online
   * payment in progress", the guardian's "pay online", a gateway receipt's online part, and a
   * void sending the intent back to review. The guardian's "pay online" and the count to check
   * need ONLINE_PAYMENTS; the rest is about money already paid and stays.
   */
  onModuleInit(): void {
    this.hooks.register({
      pendingDueIds: (studentId) => this.checkout.pendingDueIds(studentId),
      guardianOnline: async (studentId) =>
        (await this.onlineOn())
          ? this.checkout.guardianOnline(studentId)
          : { available: false, inProgress: null },
      receiptOnline: (intentId) => this.settle.receiptOnline(intentId),
      gatewayVoided: (payment) => this.settle.gatewayVoided(payment),
      nightly: (tenantId) => this.reconcile.requeueTenant(tenantId),
      toReviewCount: async () => ((await this.onlineOn()) ? this.review.count() : 0),
      chargesOf: (intentIds) => this.settle.chargesOf(intentIds),
    });
  }
}
