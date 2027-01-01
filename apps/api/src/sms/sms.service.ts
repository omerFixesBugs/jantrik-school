import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { smsLength } from '@jantrik/shared';
import { DelayedError, type Job, type Queue } from 'bullmq';
import { RequestContext } from '../common/request-context.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { TenantJobRunner } from '../tenancy/tenant-job-runner.service.js';
import { SMS_PROVIDER, type SmsProvider } from './sms.providers.js';
import { EXPIRE_HELD_JOB, TenantSmsService, type TenantSmsJob } from './tenant-sms.service.js';

export const SMS_QUEUE = 'sms';

/** What a platform SMS is for (`platform_sms_logs.purpose`). */
export type PlatformSmsPurpose = 'OTP' | 'TRIAL_REMINDER' | 'INVOICE_REMINDER' | 'SIGNUP_DECISION';

/**
 * Platform SMS, Jantrik's own (not an institute's, never on its cap): login OTP, a self-serve
 * trial's reminders to its owners (self-serve step 4b, SS-4b.2), the invoice SMS to a
 * self-serve institute's owners (step 5c, SS-5c.9), and a platform admin's decision on a waiting
 * sign-up (step 6c, SS-6c.5, SS-6c.6).
 */
interface PlatformSmsJob {
  to: string;
  text: string;
  /** Left out for a login code (and on every job queued before step 4b). */
  purpose?: Exclude<PlatformSmsPurpose, 'OTP'>;
  /**
   * A sign-up code (self-serve step 6a, review round 1): its log row keeps the phone masked
   * (maskedPhone), as the code goes to anyone who asks for one. So does a sign-up's decision
   * (step 6c): its person may never have an account.
   */
  maskLog?: true;
}

/**
 * A phone as a sign-up code's log row keeps it: the operator digit and the last three
 * (+8801dXXXXXddd; platform_sms_logs_phone_bd_format allows it for an OTP row only).
 */
export const maskedPhone = (phone: string): string => `${phone.slice(0, 6)}XXXXX${phone.slice(-3)}`;

/**
 * A gateway's error as a masked row keeps it (self-serve step 6c, review rounds 1 and 2): each run
 * of digits, ASCII or Bangla, with 6 or more in all, masked, so an error that echoes the number or
 * a code never sits whole beside the masked phone (in the row or the log line). A run may be
 * written in groups joined by spaces, dashes, dots or brackets (+880 1712 345 678); its joiners are
 * kept.
 */
export const maskedError = (message: string): string =>
  message.replace(/[0-9০-৯](?:[\s\-.()]*[0-9০-৯])*/g, (run) =>
    (run.match(/[0-9০-৯]/g)?.length ?? 0) >= 6 ? run.replace(/[0-9০-৯]/g, 'X') : run,
  );

/** The platform SMS whose log row may keep the phone masked (platform_sms_logs_phone_bd_format). */
const MASKABLE: ReadonlySet<PlatformSmsPurpose> = new Set(['OTP', 'SIGNUP_DECISION']);
/** ...and those whose row must (the CHECK refuses the whole phone there). */
const ALWAYS_MASKED: ReadonlySet<PlatformSmsPurpose> = new Set(['SIGNUP_DECISION']);

export type SmsJob = PlatformSmsJob | TenantSmsJob;

const isTenantJob = (job: Job<SmsJob>): job is Job<TenantSmsJob> => job.name === 'tenant';

/** Retries for every SMS job (exponential from 2 s), but a reminder's. */
export const SMS_ATTEMPTS = 3;
/**
 * A trial reminder (SS-4b.3) or an invoice SMS (SS-5c.9) is sent in one attempt: its claim is made
 * before it is queued, so a gateway error logs it FAILED and it is not sent again. Missing one is
 * safer than two.
 */
export const TRIAL_REMINDER_SMS_ATTEMPTS = 1;

/**
 * Queues platform SMS (CLAUDE.md rule 5: slow work goes to the queue). Called during a request,
 * the job is enqueued only after the request transaction commits, and dropped if it rolls back.
 * Tenant SMS (logged and billed per tenant) go through TenantSmsService instead.
 */
@Injectable()
export class SmsService {
  constructor(
    @InjectQueue(SMS_QUEUE) private readonly queue: Queue<SmsJob>,
    private readonly context: RequestContext,
  ) {}

  async send(
    to: string,
    text: string,
    purpose: PlatformSmsPurpose = 'OTP',
    opts: { maskLog?: boolean } = {},
  ): Promise<void> {
    const job: PlatformSmsJob = {
      to,
      text,
      ...(purpose === 'OTP' ? {} : { purpose }),
      ...(opts.maskLog && MASKABLE.has(purpose) ? { maskLog: true as const } : {}),
    };
    await this.context.afterCommit(() =>
      this.queue.add('send', job, {
        attempts: purpose === 'OTP' ? SMS_ATTEMPTS : TRIAL_REMINDER_SMS_ATTEMPTS,
        backoff: { type: 'exponential', delay: 2_000 },
        // Messages can contain OTPs: never keep them in Redis after processing.
        removeOnComplete: true,
        removeOnFail: true,
      }),
    );
  }
}

@Processor(SMS_QUEUE)
export class SmsProcessor extends WorkerHost {
  private readonly logger = new Logger(SmsProcessor.name);

  constructor(
    @Inject(SMS_PROVIDER) private readonly provider: SmsProvider,
    private readonly prisma: PrismaService,
    private readonly runner: TenantJobRunner,
    private readonly tenantSms: TenantSmsService,
  ) {
    super();
  }

  async process(job: Job<SmsJob>, token?: string): Promise<void> {
    if (job.name === EXPIRE_HELD_JOB) return this.expireHeld();
    if (isTenantJob(job)) return this.processTenant(job, token);
    return this.processPlatform(job as Job<PlatformSmsJob>);
  }

  /**
   * Daily: SMS held over the cap and not released by an admin that day become EXPIRED. Visits
   * only the tenants recorded as having held SMS, each in its own RLS context.
   */
  async expireHeld(): Promise<void> {
    for (const { key, date, tenantIds } of await this.tenantSms.heldTenants()) {
      for (const tenantId of tenantIds) {
        try {
          const { today, expired } = await this.runner.run(tenantId, () =>
            this.tenantSms.expireHeldForTenant(),
          );
          if (expired > 0) this.logger.log(`expired ${expired} held SMS of tenant ${tenantId}`);
          if (date < today) await this.tenantSms.forgetHeldTenant(key, tenantId);
        } catch (error) {
          this.logger.error(`held SMS expiry failed for ${tenantId}: ${(error as Error).message}`);
        }
      }
    }
  }

  private async processPlatform(job: Job<PlatformSmsJob>): Promise<void> {
    const { to, text } = job.data;
    const purpose = job.data.purpose ?? 'OTP';
    const segments = smsLength(text).segments;
    // A sign-up code's or a sign-up decision's row keeps the phone masked (only those rows may be,
    // and a decision's must: platform_sms_logs_phone_bd_format), and then the gateway's error with
    // its digits masked (maskedError).
    const masked =
      ALWAYS_MASKED.has(purpose) || (job.data.maskLog === true && MASKABLE.has(purpose));
    const logged = masked ? maskedPhone(to) : to;
    try {
      await this.provider.send(to, text);
      await this.logPlatform(logged, purpose, 'SENT', segments, null);
    } catch (error) {
      const message = masked ? maskedError((error as Error).message) : (error as Error).message;
      // Never log job.data: it may contain an OTP.
      this.logger.error(`SMS job ${job.id} failed: ${message}`);
      if (isLastAttempt(job)) await this.logPlatform(logged, purpose, 'FAILED', segments, message);
      throw error;
    }
  }

  /**
   * One row per send attempt outcome, for cost tracking (a SENT row carries segments × the
   * platform's rate now). The body is never stored (OTP). createMany = plain INSERT: the app role
   * may insert into platform_sms_logs but not read it; it may read only the rate.
   */
  private async logPlatform(
    phone: string,
    purpose: PlatformSmsPurpose,
    status: 'SENT' | 'FAILED',
    segments: number,
    error: string | null,
  ): Promise<void> {
    let costPaisa: number | null = null;
    if (status === 'SENT') {
      try {
        // platform_settings has exactly one row (the app may read only the rate column).
        // In a transaction and schema-qualified, like every app query (P1-J8 review).
        const [rate] = await this.prisma.client.$transaction(
          (tx) => tx.$queryRaw<{ paisa: number }[]>`
            SELECT sms_cost_per_segment_paisa AS paisa FROM public.platform_settings`,
        );
        costPaisa = rate ? segments * rate.paisa : null;
      } catch (e) {
        // Without the rate the row is still logged (no cost) rather than lost.
        this.logger.error(`SMS rate read failed: ${(e as Error).message}`);
      }
    }
    try {
      await this.prisma.client.platformSmsLog.createMany({
        data: [
          {
            phone,
            purpose,
            status,
            segments,
            costPaisa,
            error: error?.slice(0, 500) ?? null,
          },
        ],
      });
    } catch (e) {
      // A logging failure must not turn a delivered SMS into a retry (a second SMS).
      this.logger.error(`platform_sms_logs insert failed: ${(e as Error).message}`);
    }
  }

  private async processTenant(job: Job<TenantSmsJob>, token?: string): Promise<void> {
    const { tenantId, smsLogId } = job.data;
    // 1. In the tenant's context: load the log row and decide whether it should still go out.
    const toSend = await this.runner.run(tenantId, () => this.tenantSms.prepare(smsLogId));
    if (!toSend) return;
    if ('later' in toSend) {
      // A broadcast SMS in quiet hours: the same job waits until 08:00 (B8).
      if (!token) return;
      await job.moveToDelayed(toSend.later.getTime(), token);
      throw new DelayedError();
    }
    // 2. Send outside any transaction (no DB connection held during the network call).
    try {
      await this.provider.send(toSend.phone, toSend.body);
    } catch (error) {
      this.logger.error(`tenant SMS ${smsLogId} failed: ${(error as Error).message}`);
      if (isLastAttempt(job)) {
        await this.runner.run(tenantId, () =>
          this.tenantSms.markFailed(smsLogId, (error as Error).message),
        );
      }
      throw error;
    }
    // 3. Record the result.
    await this.runner.run(tenantId, () => this.tenantSms.markSent(smsLogId));
  }
}

const isLastAttempt = (job: Job): boolean => job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
