import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { PlatformSystemService } from './platform-system.js';
import { TRIAL_DAILY_JOB_OPTS } from './platform-trials.js';

/**
 * The monthly invoice job's queue (self-serve step 5a, SS-5a.8; the plan's 4c), and since step
 * 5a-2 (SS-5a2.2) the student-days job's. Kept at read-only (exit-queues.ts → KEPT_QUEUES):
 * neither job names an institute.
 */
export const PLATFORM_BILLING_QUEUE = 'platform-billing';
export const MONTHLY_INVOICES_JOB = 'monthly-invoices';
/**
 * The day's student counts, once a day at 23:00 in Dhaka (SS-5a2.2): the level of a day with no
 * change. Each change records its day itself, as it happens (triggers on students, SS-5a2.10; the
 * fourth security scan of 30 Dec 2026: any sample, at a fixed or a random time, can be planned
 * around; default, owner to confirm).
 */
export const STUDENT_DAYS_JOB = 'student-days';
/**
 * As the daily trial job's (TRIAL_DAILY_JOB_OPTS): a run that fails is tried twice more, a minute
 * and then two minutes later. The run is idempotent (an invoice already issued is `exists`), so a
 * retry issues only what the failed run did not. The student-days job's too: a later sample only
 * raises a day's count.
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

  /**
   * A sample of the day's student counts (self-serve step 5a-2, SS-5a2.2):
   * `platform_system_record_student_days` through PlatformSystemService, as SYSTEM with cause
   * STUDENT_DAYS. A failure fails the job for BullMQ's retry, logged and thrown by the error's
   * name only, as the month's run.
   */
  async recordStudentDays(): Promise<void> {
    try {
      await this.system.recordStudentDays();
    } catch (error) {
      const name = (error as Error).name;
      this.logger.error(`Student days: the run failed: ${name}`);
      throw new Error(`Student days: the run failed (${name}); retrying`);
    }
  }
}

/**
 * One scheduler per job for all API instances (BullMQ upserts each by id). One processor for the
 * queue, dispatching by the job's name: a second processor on the same queue would take (and
 * complete) the other's jobs.
 */
@Processor(PLATFORM_BILLING_QUEUE)
export class PlatformInvoicesProcessor extends WorkerHost implements OnModuleInit {
  constructor(
    @InjectQueue(PLATFORM_BILLING_QUEUE) private readonly queue: Queue,
    private readonly job: PlatformInvoicesJob,
  ) {
    super();
  }

  /**
   * The month's invoices at 06:00 in Dhaka on the 1st; the day's student counts at 23:00 in Dhaka
   * (so a month's last day is recorded before the 1st's 06:00 run). Both with
   * MONTHLY_INVOICES_JOB_OPTS' retries.
   */
  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      MONTHLY_INVOICES_JOB,
      { pattern: '0 6 1 * *', tz: 'Asia/Dhaka' },
      { name: MONTHLY_INVOICES_JOB, opts: MONTHLY_INVOICES_JOB_OPTS },
    );
    await this.queue.upsertJobScheduler(
      STUDENT_DAYS_JOB,
      { pattern: '0 23 * * *', tz: 'Asia/Dhaka' },
      { name: STUDENT_DAYS_JOB, opts: MONTHLY_INVOICES_JOB_OPTS },
    );
  }

  /** The job its name says; a failure (thrown by the run) fails the job for BullMQ's retry. */
  async process(job: Job): Promise<void> {
    if (job.name === MONTHLY_INVOICES_JOB) await this.job.run();
    else if (job.name === STUDENT_DAYS_JOB) await this.job.recordStudentDays();
  }
}
