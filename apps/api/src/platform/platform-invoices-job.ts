import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { PlatformSystemService } from './platform-system.js';
import { TRIAL_DAILY_JOB_OPTS } from './platform-trials.js';

/**
 * The monthly invoice job's queue (self-serve step 5a, SS-5a.8; the plan's 4c). Kept at read-only
 * (exit-queues.ts → KEPT_QUEUES): its one job names no institute.
 */
export const PLATFORM_BILLING_QUEUE = 'platform-billing';
export const MONTHLY_INVOICES_JOB = 'monthly-invoices';
/**
 * As the daily trial job's (TRIAL_DAILY_JOB_OPTS): a run that fails is tried twice more, a minute
 * and then two minutes later. The run is idempotent (an invoice already issued is `exists`), so a
 * retry issues only what the failed run did not.
 */
export const MONTHLY_INVOICES_JOB_OPTS = TRIAL_DAILY_JOB_OPTS;

/**
 * The month's invoices on its 1st (docs/plans/self-serve-saas.md → "Part 4 as built: subscribing
 * and the monthly invoices (5a)", SS-5a.8): `platform_system_generate_invoices` through
 * PlatformSystemService, as SYSTEM with cause MONTHLY_INVOICES, for the self-serve institutes due
 * (a platform-made one is the admin's button's, SS-15). Its log line has counts only (the
 * service's). A failure fails the job, so BullMQ retries it: logged and thrown by the error's name
 * only (a database error can contain row values, and BullMQ keeps the failed job's reason). The
 * admin's button keeps working beside it; each finds the other's invoices (`exists`).
 */
@Injectable()
export class PlatformInvoicesJob {
  private readonly logger = new Logger(PlatformInvoicesJob.name);

  constructor(private readonly system: PlatformSystemService) {}

  async run(): Promise<void> {
    try {
      await this.system.generateInvoices();
    } catch (error) {
      const name = (error as Error).name;
      this.logger.error(`Monthly invoices: the run failed: ${name}`);
      throw new Error(`Monthly invoices: the run failed (${name}); retrying`);
    }
  }
}

/** One scheduler for all API instances (BullMQ upserts it by id). */
@Processor(PLATFORM_BILLING_QUEUE)
export class PlatformInvoicesProcessor extends WorkerHost implements OnModuleInit {
  constructor(
    @InjectQueue(PLATFORM_BILLING_QUEUE) private readonly queue: Queue,
    private readonly job: PlatformInvoicesJob,
  ) {
    super();
  }

  /** 06:00 in Dhaka on the 1st, with MONTHLY_INVOICES_JOB_OPTS' retries. */
  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      MONTHLY_INVOICES_JOB,
      { pattern: '0 6 1 * *', tz: 'Asia/Dhaka' },
      { name: MONTHLY_INVOICES_JOB, opts: MONTHLY_INVOICES_JOB_OPTS },
    );
  }

  /** The month's run; a failure (thrown by the run) fails the job for BullMQ's retry. */
  async process(job: Job): Promise<void> {
    if (job.name !== MONTHLY_INVOICES_JOB) return;
    await this.job.run();
  }
}
