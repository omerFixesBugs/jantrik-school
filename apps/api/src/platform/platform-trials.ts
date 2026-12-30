import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { invoiceReference, invoiceSmsText, trialReminderSmsText } from '@jantrik/shared';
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
  /** Institutes whose trial this run lapsed. */
  lapsed: number;
  /**
   * Institutes this run lapsed for an unpaid invoice (self-serve step 5c, SS-5c.1): read-only from
   * tomorrow.
   */
  unpaid: number;
  /**
   * Lapsed by an earlier run (a trial, or an unpaid invoice) whose access has ended, not yet
   * read-only: their move made again (SF1).
   */
  redriven: number;
  /** Moved to read-only by this run (both lapses). */
  readOnly: number;
  /**
   * Lifted by the lift's safety run (self-serve step 5b, SS-5b.11): a lapsed trial whose first
   * invoice is paid, the payment's own lift missed.
   */
  lifted: number;
  /** Institutes whose trial reminder this run claimed (self-serve step 4b, SS-4b.3). */
  reminded: number;
  /** Invoice SMS this run claimed, one per open invoice and kind (self-serve step 5c, SS-5c.9). */
  invoiceReminded: number;
  /** SMS queued, one per owner's phone: the trial reminders' and the invoice SMS'. */
  smsQueued: number;
  /** First invoices issued (self-serve step 5a, SS-5a.7). */
  firstInvoices: number;
  /**
   * What failed, each counted once: either lapse's transaction, an institute's listing for the
   * sweep or move, the lift's transaction (SS-5b.11), the reminders' claim, a reminder SMS that
   * could not be queued (SS-4b.4), the first invoices' transaction (SS-5a.7), the invoice SMS'
   * claim, an invoice SMS that could not be queued (SS-5c.9).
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
 * Then the first invoices (self-serve step 5a, "Part 4 as built: subscribing and the monthly
 * invoices (5a)", SS-5a.7): `platform_system_first_invoices` issues each subscriber's first
 * invoice by days once its billing has started. After the lapse, the moves and the reminders, so
 * nothing before it waits on its locks; a failure counts one (it is idempotent: the retry issues
 * what this one did not).
 *
 * Self-serve step 5c ("Part 4 as built: the unpaid grace and the invoice SMS (5c)"): right after
 * the trial lapse, the unpaid lapse (`platform_system_unpaid_lapse`, SS-5c.1 to SS-5c.4) records
 * an UNPAID exit for each self-serve institute whose invoice is still open on its lapse day; its
 * access ends tomorrow, so the run lists it for the 00:05 sweep at once, and moves (as the
 * trial's) any whose access has ended and that is not read-only yet. Before the lift, so a
 * payment the lift missed is still found the same morning. Last, the invoice SMS
 * (`platform_system_invoice_reminders`, SS-5c.9): after the first invoices, so an invoice issued
 * this morning gets its issue-day SMS today; claimed first, then one SMS per owner's phone
 * (purpose INVOICE_REMINDER, one attempt), as the trial reminders. Each failure counts one and
 * stops nothing else.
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
    const trial = await this.lapse('Trial lapse', () => this.system.lapseTrials());
    const unpaid = await this.lapse('Unpaid lapse', () => this.system.lapseUnpaid());
    const lift = await this.lift();
    const reminders = await this.remind();
    const first = await this.firstInvoices();
    const invoices = await this.remindInvoices();
    const result: TrialRunResult = {
      lapsed: trial.lapsed,
      unpaid: unpaid.lapsed,
      redriven: trial.redriven + unpaid.redriven,
      readOnly: trial.readOnly + unpaid.readOnly,
      lifted: lift.lifted,
      reminded: reminders.reminded,
      invoiceReminded: invoices.invoiceReminded,
      smsQueued: reminders.smsQueued + invoices.smsQueued,
      firstInvoices: first.firstInvoices,
      failures:
        trial.failures +
        unpaid.failures +
        lift.failures +
        reminders.failures +
        first.failures +
        invoices.failures,
    };
    this.logger.log(
      `Trial job: ${result.lapsed} lapsed, ${result.unpaid} unpaid, ${result.redriven} re-driven, ` +
        `${result.readOnly} read-only, ${result.lifted} lifted, ${result.reminded} reminded, ` +
        `${result.invoiceReminded} invoice reminders, ${result.smsQueued} SMS queued, ` +
        `${result.firstInvoices} first invoices, ${result.failures} failures`,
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

  /**
   * A lapse and its moves (SS-4a.4, SS-4a.5; the unpaid one, SS-5c.4); a failed lapse counts one
   * failure. Each institute still to move (an earlier run's whose access has ended) and each
   * lapsed now is listed for the sweep, then moved if its access has ended (a trial's ends today;
   * an unpaid invoice's tomorrow, so the sweep or the next run moves it).
   */
  private async lapse(
    label: 'Trial lapse' | 'Unpaid lapse',
    record: () => Promise<TrialLapse>,
  ): Promise<{ lapsed: number; redriven: number; readOnly: number; failures: number }> {
    let run: TrialLapse;
    try {
      run = await record();
    } catch (error) {
      // Not the message: database errors can contain row values.
      this.logger.error(`${label}: the lapse failed: ${(error as Error).name}`);
      return { lapsed: 0, redriven: 0, readOnly: 0, failures: 1 };
    }
    const { lapsed, pending } = run;
    const lapsedNow = new Set(lapsed.map((l) => l.tenantId));
    const pendingIds = new Set(pending.map((p) => p.tenantId));
    let readOnly = 0;
    let failures = 0;
    for (const one of [...pending, ...lapsed.filter((l) => !pendingIds.has(l.tenantId))]) {
      let failed = false;
      // Not the messages: database errors can contain row values. No id either (counts only).
      try {
        await this.exits.track(one.tenantId);
      } catch (error) {
        failed = true;
        this.logger.error(`${label}: a listing for the sweep failed: ${(error as Error).name}`);
      }
      try {
        if ((await this.exits.archiveIfDue(one.tenantId)) === 'ARCHIVED') readOnly++;
      } catch (error) {
        failed = true;
        this.logger.error(`${label}: a move to read-only failed: ${(error as Error).name}`);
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

  /**
   * The day's invoice SMS (SS-5c.9, SS-5c.10): claimed first, then queued, one SMS per owner's
   * phone, in the institute's language. A failed claim counts one failure (nothing was claimed,
   * so the retry sends them); each SMS that cannot be queued counts one, and stays claimed.
   */
  private async remindInvoices(): Promise<{
    invoiceReminded: number;
    smsQueued: number;
    failures: number;
  }> {
    let reminders;
    try {
      reminders = await this.system.invoiceReminders();
    } catch (error) {
      this.logger.error(`Invoice SMS: the claim failed: ${(error as Error).name}`);
      return { invoiceReminded: 0, smsQueued: 0, failures: 1 };
    }
    let smsQueued = 0;
    let failures = 0;
    for (const reminder of reminders) {
      const text = invoiceSmsText({
        locale: reminder.locale === 'en' ? 'en' : 'bn',
        kind: reminder.kind,
        duePaisa: reminder.duePaisa,
        dueOn: reminder.dueOn,
        reference: invoiceReference(reminder.invoiceId),
        readOnlyOn: reminder.readOnlyOn,
        name: reminder.name,
      });
      for (const phone of reminder.phones) {
        try {
          await this.sms.send(phone, text, 'INVOICE_REMINDER');
          smsQueued++;
        } catch (error) {
          failures++;
          // Counts only: no phone, no institute.
          this.logger.error(`Invoice SMS: an SMS could not be queued: ${(error as Error).name}`);
        }
      }
    }
    return { invoiceReminded: reminders.length, smsQueued, failures };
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
