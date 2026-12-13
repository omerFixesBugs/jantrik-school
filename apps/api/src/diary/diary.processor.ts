import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';
import { isInstituteClosed, TenantJobRunner } from '../tenancy/tenant-job-runner.service.js';
import {
  DIARY_EVENING_JOB,
  DIARY_QUEUE,
  DiaryDigestService,
  type DigestStep,
} from './diary-digest.service.js';

/** What one visit found, by institute: the run's step, or why it did not run. */
export type EveningVisit = DigestStep['kind'] | 'MODULE_OFF' | 'CLOSED' | 'ERROR';

/**
 * The `diary` queue (diary item 11, DI-3b): `diary-evening` every 5 minutes (on the clock, in
 * Dhaka time) visits the institutes listed in `diary:evening-tenants`, each in its own
 * transaction (`DiaryDigestService.run`). Only a closed institute leaves the set here (saving the
 * switch off removes it; reading it on adds it back); a DIARY module that is off is skipped, so
 * the evening SMS resumes when the module does. No phone in the job data or the logs: ids and
 * outcomes only.
 */
@Processor(DIARY_QUEUE)
export class DiaryProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(DiaryProcessor.name);

  constructor(
    @InjectQueue(DIARY_QUEUE) private readonly queue: Queue,
    private readonly jobs: TenantJobRunner,
    private readonly digest: DiaryDigestService,
    private readonly access: TenantAccessService,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    // One scheduler for every API instance, on the clock (no run as each instance starts); a lost
    // run is caught 5 minutes later (3 hours' grace).
    await this.queue.upsertJobScheduler(
      DIARY_EVENING_JOB,
      { pattern: '*/5 * * * *', tz: 'Asia/Dhaka' },
      { name: DIARY_EVENING_JOB, opts: { removeOnComplete: true, removeOnFail: 50 } },
    );
  }

  async process(job: Job): Promise<void> {
    if (job.name === DIARY_EVENING_JOB) await this.eveningAll();
  }

  /** Visits every listed institute; one failing never stops the others. */
  async eveningAll(): Promise<Map<string, EveningVisit>> {
    const done = new Map<string, EveningVisit>();
    for (const tenantId of await this.digest.eveningTenants()) {
      try {
        if (!(await this.access.getEnabledModules(tenantId)).includes('DIARY')) {
          done.set(tenantId, 'MODULE_OFF');
          continue;
        }
        const step = await this.jobs.run(tenantId, () => this.digest.run());
        if (step.kind === 'FAILED_OVER_CAP' || step.kind === 'EXPIRED') {
          this.logger.warn(`Diary evening SMS of institute ${tenantId}: ${step.kind}`);
        }
        done.set(tenantId, step.kind);
      } catch (error) {
        if (isInstituteClosed(error)) {
          await this.digest.listEvening(tenantId, false);
          done.set(tenantId, 'CLOSED');
          continue;
        }
        // The error's name only: a database error's text may quote a row (phones).
        this.logger.error(
          `Diary evening SMS of institute ${tenantId} failed: ${(error as Error).name}`,
        );
        done.set(tenantId, 'ERROR');
      }
    }
    return done;
  }
}
