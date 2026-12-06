import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { AuditService } from '../audit/audit.module.js';
import { RequestContext } from '../common/request-context.js';
import { TenantJobRunner, isInstituteClosed } from '../tenancy/tenant-job-runner.service.js';
import { AccountsPostingService } from './accounts-posting.service.js';

export const ACCOUNTS_POSTING_QUEUE = 'accounts-posting';
export const POSTING_SYNC_JOB = 'sync';
export const POSTING_NIGHTLY_JOB = 'accounts-posting-nightly';

/** The audit entities of the fees' and the donations' money (their own writes name them). */
const MONEY_ENTITIES = new Set(['fee_payment', 'donation', 'fund_disbursement', 'fund_transfer']);

/** Events per queued run; more goes on in the next job. */
const JOB_EVENTS = 2_000;

/**
 * Posting's queue (3b, docs/accounts.md → Posting): a run for an institute shortly after one of
 * its fee payments, donations, disbursements or transfers (or their voids) commits, and nightly
 * for every institute (02:30 in Dhaka) to catch anything missed. The fees and donations modules
 * are not changed: the books hear of their money through the audit entries they already write
 * (an observer that only queues, after commit, and never waits or fails their write).
 */
@Processor(ACCOUNTS_POSTING_QUEUE)
export class AccountsPostingProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(AccountsPostingProcessor.name);

  constructor(
    @InjectQueue(ACCOUNTS_POSTING_QUEUE) private readonly queue: Queue,
    private readonly posting: AccountsPostingService,
    private readonly jobs: TenantJobRunner,
    private readonly audit: AuditService,
    private readonly context: RequestContext,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    this.audit.observe((entry, tenantId) => {
      if (!MONEY_ENTITIES.has(entry.entity)) return;
      // Pushed to the transaction's after-commit list now; dropped if it rolls back.
      void this.context.afterCommit(() => this.enqueue(tenantId));
    });
    await this.queue.upsertJobScheduler(
      POSTING_NIGHTLY_JOB,
      { pattern: '30 2 * * *', tz: 'Asia/Dhaka' },
      { name: POSTING_NIGHTLY_JOB, opts: { removeOnComplete: true, removeOnFail: 50 } },
    );
  }

  /**
   * Queue a run for the institute, never waiting for Redis (the caller's response is not held up
   * by it). Runs queued within 2 s of each other are one run, which starts 2 s after the first:
   * every event queued in that window has committed by then.
   */
  enqueue(tenantId: string): void {
    void this.queue
      .add(
        POSTING_SYNC_JOB,
        { tenantId },
        {
          delay: 2_000,
          deduplication: { id: `sync:${tenantId}`, ttl: 2_000 },
          removeOnComplete: true,
          removeOnFail: 100,
        },
      )
      .catch((error: Error) => this.logger.warn(`Posting job not queued: ${error.message}`));
  }

  async process(job: Job<{ tenantId?: string }>): Promise<void> {
    if (job.name === POSTING_SYNC_JOB && job.data.tenantId) {
      await this.runFor(job.data.tenantId);
    } else if (job.name === POSTING_NIGHTLY_JOB) {
      const institutes = await this.jobs.runWithoutContext(
        (tx) => tx.$queryRaw<{ id: string }[]>`
          SELECT institute_id::text AS id FROM public.retention_institutes()`,
      );
      for (const { id } of institutes) await this.runFor(id);
    }
  }

  private async runFor(tenantId: string): Promise<void> {
    try {
      const r = await this.posting.run(tenantId, { maxEvents: JOB_EVENTS });
      if (!r.complete) this.enqueue(tenantId);
    } catch (error) {
      if (isInstituteClosed(error)) return;
      this.logger.error(`Posting for ${tenantId} failed: ${(error as Error).message}`);
    }
  }
}
