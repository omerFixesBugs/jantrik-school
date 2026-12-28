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

/** What one run did, as counts (its log line). */
export interface TrialRunResult {
  lapsed: number;
  readOnly: number;
  failures: number;
}

/**
 * The daily trial job (docs/plans/self-serve-saas.md → "Part 3 as built: the trial lapse (4a)",
 * SS-4a.5): self-serve trials that have ended become read-only. `platform_system_lapse` records a
 * TRIAL_LAPSED exit for each (the system actor, through PlatformSystemService); then each lapsed
 * institute goes the way an admin's exit goes, with no new archive code (docs/exit.md →
 * Read-only): listed for the 00:05 sweep, and moved at once since its access ends today
 * (`InstituteExitService.archiveIfDue`: the status, sessions, devices, kiosks, gateway, SMS and
 * the dropped queues), as the platform route does after recording an exit that ends today.
 *
 * After the lapse's commit: a list or move that fails here is retried by the sweep, the next
 * sign-in, refresh or switch of any member (auth_my_pending_exits), or the platform's next look,
 * as for an admin's exit. Idempotent: a second run lapses nothing new, and the move is idempotent
 * itself. Logs counts only, never an institute's name or id. Step 4b adds the reminders here.
 */
@Injectable()
export class PlatformTrialsService {
  private readonly logger = new Logger(PlatformTrialsService.name);

  constructor(
    private readonly system: PlatformSystemService,
    private readonly exits: InstituteExitService,
  ) {}

  async run(): Promise<TrialRunResult> {
    const lapsed = await this.system.lapseTrials();
    let readOnly = 0;
    let failures = 0;
    for (const trial of lapsed) {
      try {
        await this.exits.track(trial.tenantId);
        if ((await this.exits.archiveIfDue(trial.tenantId)) === 'ARCHIVED') readOnly++;
      } catch (error) {
        failures++;
        // Not the message: database errors can contain row values. No id either (counts only).
        this.logger.error(`Trial lapse: a move to read-only failed: ${(error as Error).name}`);
      }
    }
    this.logger.log(
      `Trial lapse: ${lapsed.length} lapsed, ${readOnly} read-only, ${failures} failures`,
    );
    return { lapsed: lapsed.length, readOnly, failures };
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

  /** 09:00 in Dhaka (SS-4a.5; 4b's reminders go out with it). */
  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      TRIAL_DAILY_JOB,
      { pattern: '0 9 * * *', tz: 'Asia/Dhaka' },
      { name: TRIAL_DAILY_JOB, opts: { removeOnComplete: true, removeOnFail: 50 } },
    );
  }

  async process(job: Job): Promise<void> {
    if (job.name === TRIAL_DAILY_JOB) await this.trials.run();
  }
}
