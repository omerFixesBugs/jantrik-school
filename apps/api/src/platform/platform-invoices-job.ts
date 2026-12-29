import { randomInt } from 'node:crypto';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { dhakaHour, todayIn } from '@jantrik/shared';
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
 * The hour's tick (SS-5a2.2): every hour at :00 in Dhaka a scheduler adds that hour's sample of the
 * day's student counts (STUDENT_DAYS_JOB), delayed to a random moment before :55. It samples
 * nothing itself. The security scans of 30 Dec 2026 (default, owner to confirm): a sample at a
 * fixed time, once a day or each hour at :30, lets an owner switch students off around it.
 */
export const STUDENT_DAYS_HOUR_JOB = 'student-days-hour';
/** One sample of the day's student counts (SS-5a2.2): one per hour, its id the Dhaka hour's. */
export const STUDENT_DAYS_JOB = 'student-days';
/** A sample lands before this much of its hour has passed: :55, so 23:xx's is still that day's. */
export const STUDENT_DAYS_WINDOW_MS = 55 * 60_000;
const HOUR_MS = 3_600_000;

/**
 * As the daily trial job's (TRIAL_DAILY_JOB_OPTS): a run that fails is tried twice more, a minute
 * and then two minutes later. The run is idempotent (an invoice already issued is `exists`), so a
 * retry issues only what the failed run did not. The student-days jobs' too: a later sample only
 * raises a day's count, and a retried tick adds no second sample for its hour (the job's id).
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
   * The month's invoices at 06:00 in Dhaka on the 1st; the hour's tick every hour at :00 in Dhaka
   * (its sample lands before :55, so a day's last is before midnight, and the 1st's 06:00 run
   * reads a month whose days are all recorded). Both with MONTHLY_INVOICES_JOB_OPTS' retries.
   */
  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      MONTHLY_INVOICES_JOB,
      { pattern: '0 6 1 * *', tz: 'Asia/Dhaka' },
      { name: MONTHLY_INVOICES_JOB, opts: MONTHLY_INVOICES_JOB_OPTS },
    );
    await this.queue.upsertJobScheduler(
      STUDENT_DAYS_HOUR_JOB,
      { pattern: '0 * * * *', tz: 'Asia/Dhaka' },
      { name: STUDENT_DAYS_HOUR_JOB, opts: MONTHLY_INVOICES_JOB_OPTS },
    );
  }

  /**
   * The hour's sample (SS-5a2.2): one job, delayed by node:crypto's randomInt over what is left of
   * the hour before :55 (all 55 minutes for a tick on time; at once for one run after :55), so
   * nobody can tell the moment in advance. Its id is the Dhaka date and hour
   * (`student-days-2027-01-15-23`; BullMQ refuses ':' in an id), so a retried or repeated tick adds
   * no second sample while the hour's waits or runs. One that already ran is removed
   * (removeOnComplete, as the other jobs), and a later duplicate would only sample again: harmless,
   * as a sample keeps a count true at its moment. Asia/Dhaka is a whole hour from UTC (no daylight
   * saving), so the time into its hour is the UTC one's.
   */
  async sampleLater(now: Date = new Date()): Promise<void> {
    const left = Math.max(1, STUDENT_DAYS_WINDOW_MS - (now.getTime() % HOUR_MS));
    const hour = String(dhakaHour(now)).padStart(2, '0');
    await this.queue.add(
      STUDENT_DAYS_JOB,
      {},
      {
        ...MONTHLY_INVOICES_JOB_OPTS,
        jobId: `${STUDENT_DAYS_JOB}-${todayIn('Asia/Dhaka', now)}-${hour}`,
        delay: randomInt(0, left),
      },
    );
  }

  /** The job its name says; a failure (thrown by the run) fails the job for BullMQ's retry. */
  async process(job: Job): Promise<void> {
    if (job.name === MONTHLY_INVOICES_JOB) await this.job.run();
    else if (job.name === STUDENT_DAYS_HOUR_JOB) await this.sampleLater();
    else if (job.name === STUDENT_DAYS_JOB) await this.job.recordStudentDays();
  }
}
