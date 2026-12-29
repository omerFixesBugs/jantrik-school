import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { InstituteExitService } from '../exits/institute-exit.service.js';
import { PlatformSystemService } from './platform-system.js';

/**
 * The daily trial job's queue (self-serve step 4a, SS-4a.5). Kept at read-only (exit-queues.ts →
 * KEPT_QUEUES): its one job names no institute.
 */
export const PLATFORM_TRIALS_QUEUE = 'platform-trials';
export const TRIAL_DAILY_JOB = 'trial-daily';
/**
 * The daily job's options (review of #213, N5): a run that fails is tried twice more, a minute
 * and then two minutes later. A run fails when the lapse's transaction fails, or when any
 * institute's listing or move failed (PlatformTrialsProcessor.process throws after the run, so
 * every other institute was still handled). The run is idempotent: a retry lapses nothing new and
 * makes again the moves still in its `pending` (SF1).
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
  /** Institutes whose listing for the sweep or move failed (each counted once). */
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
 * an admin's exit. Step 4b adds the reminders here: they must be sent at most once a day, since a
 * retry or a stalled job's re-run runs the whole job again.
 */
@Injectable()
export class PlatformTrialsService {
  private readonly logger = new Logger(PlatformTrialsService.name);

  constructor(
    private readonly system: PlatformSystemService,
    private readonly exits: InstituteExitService,
  ) {}

  async run(): Promise<TrialRunResult> {
    const { lapsed, pending } = await this.system.lapseTrials();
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
    this.logger.log(
      `Trial lapse: ${lapsed.length} lapsed, ${redriven} re-driven, ${readOnly} read-only, ` +
        `${failures} failures`,
    );
    return { lapsed: lapsed.length, redriven, readOnly, failures };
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

  /** 09:00 in Dhaka (SS-4a.5; 4b's reminders go out with it), with TRIAL_DAILY_JOB_OPTS' retries. */
  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      TRIAL_DAILY_JOB,
      { pattern: '0 9 * * *', tz: 'Asia/Dhaka' },
      { name: TRIAL_DAILY_JOB, opts: TRIAL_DAILY_JOB_OPTS },
    );
  }

  /**
   * Runs the day's job. A listing or move that failed fails the job after the run (every other
   * institute was handled), so BullMQ retries it (TRIAL_DAILY_JOB_OPTS); the retry lapses nothing
   * new and makes the moves still pending (review of #213, round 2). Counts only in the error.
   */
  async process(job: Job): Promise<void> {
    if (job.name !== TRIAL_DAILY_JOB) return;
    const result = await this.trials.run();
    if (result.failures > 0) {
      throw new Error(`Trial lapse: ${result.failures} listings or moves failed; retrying`);
    }
  }
}
