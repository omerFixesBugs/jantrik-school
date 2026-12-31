import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { PlatformSystemService } from '../platform/platform-system.js';
import { ABANDONING_FAILURES, failureCode, SignupSteps } from './signup-steps.js';

/**
 * The sign-up's nightly job's queue (self-serve step 6a, SS-6a.11). Kept at read-only
 * (exit-queues.ts → KEPT_QUEUES): its one job names no institute.
 */
export const SIGNUP_QUEUE = 'platform-signups';
export const SIGNUP_NIGHTLY_JOB = 'signup-nightly';
/** As the trial job's: a run that fails is tried twice more, a minute and two minutes later. */
export const SIGNUP_NIGHTLY_JOB_OPTS = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 60_000 },
  removeOnComplete: true,
  removeOnFail: 50,
};

/** What one run did, as counts (its log line). */
export interface SignupNightlyResult {
  /** Rejected and abandoned requests deleted (90 days after). */
  deleted: number;
  /** Requests that waited 90 days for approval, abandoned. */
  expired: number;
  /** Completed requests whose person was forgotten, 90 days on (review round 1, B-S4). */
  forgotten: number;
  /** Stopped requests this run finished (it registered their trial; review round 1: not one
   * another run, or a submit, registered meanwhile). */
  finished: number;
  /** Stopped requests abandoned now (their link name taken meanwhile). */
  abandoned: number;
  /** What failed: the sweep, or a request's steps (each counted, tried again next night). */
  failures: number;
}

/**
 * The nightly job (SS-6a.11), as SYSTEM: platform_system_signup_sweep deletes rejected and
 * abandoned requests 90 days on, abandons a request that waited 90 days for approval, forgets the
 * person of a request completed 90 days ago (review round 1, B-S4), and lists the requests a
 * submit left part-way (untouched for 15 minutes); each is finished here by the
 * submit's own steps (SignupSteps), so no institute is left without its trial end. Logs counts
 * only: never a phone, a name or an institute.
 */
@Injectable()
export class SignupNightlyService {
  private readonly logger = new Logger(SignupNightlyService.name);

  constructor(
    private readonly system: PlatformSystemService,
    private readonly steps: SignupSteps,
  ) {}

  async run(): Promise<SignupNightlyResult> {
    const result: SignupNightlyResult = {
      deleted: 0,
      expired: 0,
      forgotten: 0,
      finished: 0,
      abandoned: 0,
      failures: 0,
    };
    let unfinished;
    try {
      ({
        deleted: result.deleted,
        expired: result.expired,
        forgotten: result.forgotten,
        unfinished,
      } = await this.system.signupSweep());
    } catch (error) {
      this.logger.error(`Sign-ups: the sweep failed: ${(error as Error).name}`);
      return { ...result, failures: 1 };
    }
    for (const request of unfinished) {
      try {
        if ((await this.steps.finish(request)).registered) result.finished++;
      } catch (error) {
        // Counted on the request by the steps; one whose link name was taken meanwhile is
        // abandoned there and never tried again.
        if (ABANDONING_FAILURES.has(failureCode(error))) result.abandoned++;
        else {
          result.failures++;
          this.logger.error(`Sign-ups: a request could not be finished: ${(error as Error).name}`);
        }
      }
    }
    this.logger.log(
      `Sign-ups: ${result.finished} finished, ${result.abandoned} abandoned, ` +
        `${result.deleted} deleted, ${result.expired} expired, ${result.forgotten} forgotten; ` +
        `${result.failures} failures`,
    );
    return result;
  }
}

/** The nightly job: one scheduler for all API instances (BullMQ upserts it by id). */
@Processor(SIGNUP_QUEUE)
export class SignupNightlyProcessor extends WorkerHost implements OnModuleInit {
  constructor(
    @InjectQueue(SIGNUP_QUEUE) private readonly queue: Queue,
    private readonly nightly: SignupNightlyService,
  ) {
    super();
  }

  /** 02:30 in Dhaka, a quiet hour, with SIGNUP_NIGHTLY_JOB_OPTS' retries. */
  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      SIGNUP_NIGHTLY_JOB,
      { pattern: '30 2 * * *', tz: 'Asia/Dhaka' },
      { name: SIGNUP_NIGHTLY_JOB, opts: SIGNUP_NIGHTLY_JOB_OPTS },
    );
  }

  /** Anything that failed fails the job after the run, so BullMQ retries it (idempotent). */
  async process(job: Job): Promise<void> {
    if (job.name !== SIGNUP_NIGHTLY_JOB) return;
    const result = await this.nightly.run();
    if (result.failures > 0) {
      throw new Error(`Sign-up job: ${result.failures} failures; retrying`);
    }
  }
}
