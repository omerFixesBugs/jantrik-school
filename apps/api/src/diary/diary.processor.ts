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

/**
 * The `diary` queue (diary item 11, DI-3b): `diary-evening` every 5 minutes visits the institutes
 * listed in `diary:evening-tenants`, each in its own transaction (`DiaryDigestService.run`).
 * An institute whose switch is off, whose DIARY module is off, or which is closed leaves the
 * set. No phone in the job data or the logs: ids and outcomes only.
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
    // One scheduler for every API instance; a lost run is caught 5 minutes later (3 hours' grace).
    await this.queue.upsertJobScheduler(
      DIARY_EVENING_JOB,
      { every: 5 * 60_000 },
      { name: DIARY_EVENING_JOB, opts: { removeOnComplete: true, removeOnFail: 50 } },
    );
  }

  async process(job: Job): Promise<void> {
    if (job.name === DIARY_EVENING_JOB) await this.eveningAll();
  }

  /** Visits every listed institute; one failing never stops the others. */
  async eveningAll(): Promise<Map<string, DigestStep['kind'] | 'ERROR'>> {
    const done = new Map<string, DigestStep['kind'] | 'ERROR'>();
    for (const tenantId of await this.digest.eveningTenants()) {
      try {
        if (!(await this.access.getEnabledModules(tenantId)).includes('DIARY')) {
          await this.digest.listEvening(tenantId, false);
          done.set(tenantId, 'OFF');
          continue;
        }
        const step = await this.jobs.run(tenantId, () => this.digest.run());
        if (step.kind === 'OFF') await this.digest.listEvening(tenantId, false);
        if (step.kind === 'FAILED_OVER_CAP' || step.kind === 'EXPIRED') {
          this.logger.warn(`Diary evening SMS of institute ${tenantId}: ${step.kind}`);
        }
        done.set(tenantId, step.kind);
      } catch (error) {
        if (isInstituteClosed(error)) {
          await this.digest.listEvening(tenantId, false);
          done.set(tenantId, 'OFF');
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
