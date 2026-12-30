import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { trialReminderSmsText } from '@jantrik/shared';
import type { Job, Queue } from 'bullmq';
import type { Env } from '../config/env.js';
import { InstituteExitService } from '../exits/institute-exit.service.js';
import { SmsService } from '../sms/sms.service.js';
import { PlatformSystemService, type TrialLapse } from './platform-system.js';

/**
 * The daily trial job's queue (self-serve step 4a, SS-4a.5). Kept at read-only (exit-queues.ts →
 * KEPT_QUEUES): its one job names no institute.
 */
export const PLATFORM_TRIALS_QUEUE = 'platform-trials';
export const TRIAL_DAILY_JOB = 'trial-daily';
/**
 * The daily job's options (review of #213, N5): a run that fails is tried twice more, a minute
 * and then two minutes later. A run fails when anything in it failed (TrialRunResult.failures;
 * PlatformTrialsProcessor.process throws after the run, so every other institute was still
 * handled). The run is idempotent: a retry lapses nothing new, makes again the moves still in its
 * `pending` (SF1), and sends no reminder already claimed (SS-4b.3).
 */
export const TRIAL_DAILY_JOB_OPTS = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 60_000 },
  removeOnComplete: true,
  removeOnFail: 50,
};

/** What one run did, as counts (its log line). */
export interface TrialRunResult {
  /** Institutes lapsed by this run. */
  lapsed: number;
  /** Lapsed by an earlier run but not yet read-only: their move made again (SF1). */
  redriven: number;
  /** Moved to read-only by this run. */
  readOnly: number;
  /**
   * Lifted by the lift's safety run (self-serve step 5b, SS-5b.11): a lapsed trial whose first
   * invoice is paid, the payment's own lift missed.
   */
  lifted: number;
  /** Institutes whose trial reminder this run claimed (self-serve step 4b, SS-4b.3). */
  reminded: number;
  /** Reminder SMS queued, one per owner's phone. */
  smsQueued: number;
  /** First invoices issued (self-serve step 5a, SS-5a.7). */
  firstInvoices: number;
  /**
   * What failed, each counted once: the lapse's transaction, an institute's listing for the sweep
   * or move, the lift's transaction (SS-5b.11), the reminders' claim, a reminder SMS that could
   * not be queued (SS-4b.4), the first invoices' transaction (SS-5a.7).
   */
  failures: number;
}

/**
 * The daily trial job (docs/plans/self-serve-saas.md → "Part 3 as built: the trial lapse (4a)",
 * SS-4a.5): self-serve trials that have ended become read-only. `platform_system_lapse` records a
 * TRIAL_LAPSED exit for each (the system actor, through PlatformSystemService); then each
 * institute with an open TRIAL_LAPSED exit not yet read-only (those lapsed now, and any whose
 * move an earlier run did not make) goes the way an admin's exit goes, with no new archive code
 * (docs/exit.md → Read-only): listed for the 00:05 sweep, and moved at once since its access has
 * ended (`InstituteExitService.archiveIfDue`: the status, sessions, devices, kiosks, gateway, SMS
 * and the dropped queues), as the platform route does after recording an exit that ends today.
 *
 * The move runs after the lapse's commit. One that fails fails the job once the run is done, so
 * BullMQ's retry makes it a minute later (TRIAL_DAILY_JOB_OPTS); one that never runs because the
 * worker stopped is made when BullMQ runs the stalled job again. Failing those, the next run makes
 * it (the review of #213, SF1), or before it the sweep (once listed, here or by the platform's
 * exit card) or the next sign-in, refresh or switch of any member (auth_my_pending_exits), as for
 * an admin's exit. The listing and the move are tried apart, so either failing still tries the
 * other. Idempotent: a second run lapses nothing new, and the move is idempotent itself. This
 * job's own log lines carry counts only; the shared move logs the institute's id, as it does for
 * an admin's exit.
 *
 * Then the reminders (self-serve step 4b, "Part 3 as built: reminders and switching modules
 * (4b)", SS-4b.1 to SS-4b.4): `platform_system_trial_reminders` claims the day's (7, 3, 1 and 0
 * days from the trial's end) and returns only those claimed now, so a retry or a stalled job's
 * re-run, which runs the whole job again, sends none twice. After that commit, one platform SMS
 * per owner's phone (`SmsService`, purpose TRIAL_REMINDER, one attempt). A failed lapse no longer
 * stops the reminders, and no institute's failure stops another's; each is counted, and any
 * failure fails the job for its retry.
 *
 * After the lapse and its moves, the lift's safety run (self-serve step 5b, "Part 4 as built:
 * paying by bKash, checked by hand (5b)", SS-5b.11): `platform_system_lift` lifts any lapsed trial
 * whose first invoice is paid and whose payment's own lift did not run (a payment recorded while
 * the previous release ran); a failure counts one and stops nothing after it.
 *
 * Last, the first invoices (self-serve step 5a, "Part 4 as built: subscribing and the monthly
 * invoices (5a)", SS-5a.7): `platform_system_first_invoices` issues each subscriber's first
 * invoice by days once its billing has started. After the lapse, the moves and the reminders, so
 * nothing before it waits on its locks; a failure counts one (it is idempotent: the retry issues
 * what this one did not).
 */
@Injectable()
export class PlatformTrialsService {
  private readonly logger = new Logger(PlatformTrialsService.name);

  constructor(
    private readonly system: PlatformSystemService,
    private readonly exits: InstituteExitService,
    private readonly sms: SmsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async run(): Promise<TrialRunResult> {
    const lapse = await this.lapse();
    const lift = await this.lift();
    const reminders = await this.remind();
    const first = await this.firstInvoices();
    const result = {
      ...lapse,
      ...lift,
      ...reminders,
      ...first,
      failures: lapse.failures + lift.failures + reminders.failures + first.failures,
    };
    this.logger.log(
      `Trial job: ${result.lapsed} lapsed, ${result.redriven} re-driven, ` +
        `${result.readOnly} read-only, ${result.lifted} lifted, ${result.reminded} reminded, ` +
        `${result.smsQueued} SMS queued, ${result.firstInvoices} first invoices, ` +
        `${result.failures} failures`,
    );
    return result;
  }

  /** The lift's safety run (SS-5b.11); a failed run counts one failure. */
  private async lift(): Promise<Pick<TrialRunResult, 'lifted' | 'failures'>> {
    try {
      return { lifted: (await this.system.lift()).lifted.length, failures: 0 };
    } catch (error) {
      // Not the message: database errors can contain row values.
      this.logger.error(`Lift: the run failed: ${(error as Error).name}`);
      return { lifted: 0, failures: 1 };
    }
  }

  /** The first invoices (SS-5a.7); a failed run counts one failure. */
  private async firstInvoices(): Promise<Pick<TrialRunResult, 'firstInvoices' | 'failures'>> {
    try {
      return { firstInvoices: (await this.system.firstInvoices()).created, failures: 0 };
    } catch (error) {
      // Not the message: database errors can contain row values.
      this.logger.error(`First invoices: the run failed: ${(error as Error).name}`);
      return { firstInvoices: 0, failures: 1 };
    }
  }

  /** The lapse and the moves (SS-4a.4, SS-4a.5); a failed lapse counts one failure. */
  private async lapse(): Promise<
    Pick<TrialRunResult, 'lapsed' | 'redriven' | 'readOnly' | 'failures'>
  > {
    let trial: TrialLapse;
    try {
      trial = await this.system.lapseTrials();
    } catch (error) {
      // Not the message: database errors can contain row values.
      this.logger.error(`Trial lapse: the lapse failed: ${(error as Error).name}`);
      return { lapsed: 0, redriven: 0, readOnly: 0, failures: 1 };
    }
    const { lapsed, pending } = trial;
    const lapsedNow = new Set(lapsed.map((l) => l.tenantId));
    let readOnly = 0;
    let failures = 0;
    for (const trial of pending) {
      let failed = false;
      // Not the messages: database errors can contain row values. No id either (counts only).
      try {
        await this.exits.track(trial.tenantId);
      } catch (error) {
        failed = true;
        this.logger.error(`Trial lapse: a listing for the sweep failed: ${(error as Error).name}`);
      }
      try {
        if ((await this.exits.archiveIfDue(trial.tenantId)) === 'ARCHIVED') readOnly++;
      } catch (error) {
        failed = true;
        this.logger.error(`Trial lapse: a move to read-only failed: ${(error as Error).name}`);
      }
      if (failed) failures++;
    }
    const redriven = pending.filter((p) => !lapsedNow.has(p.tenantId)).length;
    return { lapsed: lapsed.length, redriven, readOnly, failures };
  }

  /**
   * The day's reminders (SS-4b.2 to SS-4b.4): claimed first, then queued, one SMS per owner's
   * phone, in the institute's language. A failed claim counts one failure (nothing was claimed,
   * so the retry sends them); each SMS that cannot be queued counts one, and stays claimed.
   */
  private async remind(): Promise<Pick<TrialRunResult, 'reminded' | 'smsQueued' | 'failures'>> {
    let reminders;
    try {
      reminders = await this.system.trialReminders();
    } catch (error) {
      this.logger.error(`Trial reminders: the claim failed: ${(error as Error).name}`);
      return { reminded: 0, smsQueued: 0, failures: 1 };
    }
    const web = this.config.get('WEB_PUBLIC_URL', { infer: true });
    // /billing, where the owner chooses a plan (self-serve step 5a, SS-5a.11).
    const link = web ? `${web.replace(/\/$/, '')}/billing` : null;
    let smsQueued = 0;
    let failures = 0;
    for (const reminder of reminders) {
      const text = trialReminderSmsText({
        locale: reminder.locale === 'en' ? 'en' : 'bn',
        daysLeft: reminder.daysLeft,
        name: reminder.name,
        link,
      });
      for (const phone of reminder.phones) {
        try {
          await this.sms.send(phone, text, 'TRIAL_REMINDER');
          smsQueued++;
        } catch (error) {
          failures++;
          // Counts only: no phone, no institute.
          this.logger.error(
            `Trial reminders: an SMS could not be queued: ${(error as Error).name}`,
          );
        }
      }
    }
    return { reminded: reminders.length, smsQueued, failures };
  }
}

/** The daily trial job: one scheduler for all API instances (BullMQ upserts it by id). */
@Processor(PLATFORM_TRIALS_QUEUE)
export class PlatformTrialsProcessor extends WorkerHost implements OnModuleInit {
  constructor(
    @InjectQueue(PLATFORM_TRIALS_QUEUE) private readonly queue: Queue,
    private readonly trials: PlatformTrialsService,
  ) {
    super();
  }

  /** 09:00 in Dhaka (SS-4a.5; the reminders go out with it, SS-4b.4), with TRIAL_DAILY_JOB_OPTS' retries. */
  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      TRIAL_DAILY_JOB,
      { pattern: '0 9 * * *', tz: 'Asia/Dhaka' },
      { name: TRIAL_DAILY_JOB, opts: TRIAL_DAILY_JOB_OPTS },
    );
  }

  /**
   * Runs the day's job. Anything that failed fails the job after the run (every other institute
   * was handled), so BullMQ retries it (TRIAL_DAILY_JOB_OPTS); the retry lapses nothing new, makes
   * the moves still pending (review of #213, round 2) and sends no reminder already claimed
   * (SS-4b.4). Counts only in the error.
   */
  async process(job: Job): Promise<void> {
    if (job.name !== TRIAL_DAILY_JOB) return;
    const result = await this.trials.run();
    if (result.failures > 0) {
      throw new Error(`Trial job: ${result.failures} failures; retrying`);
    }
  }
}
