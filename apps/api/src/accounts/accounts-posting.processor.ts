import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { AuditService } from '../audit/audit.module.js';
import { RequestContext } from '../common/request-context.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';
import { TenantJobRunner, isInstituteClosed } from '../tenancy/tenant-job-runner.service.js';
import { AccountsPostingService, type PostingRunOptions } from './accounts-posting.service.js';

export const ACCOUNTS_POSTING_QUEUE = 'accounts-posting';
export const POSTING_SYNC_JOB = 'sync';
export const POSTING_NIGHTLY_JOB = 'accounts-posting-nightly';

/** The audit entities of the fees' and the donations' money (their own writes name them). */
const MONEY_ENTITIES = new Set(['fee_payment', 'donation', 'fund_disbursement', 'fund_transfer']);

/** Events per queued run; more goes on in the next job. */
const JOB_EVENTS = 2_000;

/** A run after a commit: the new events, then some held ones again. */
export const JOB_RUN: PostingRunOptions = { maxEvents: JOB_EVENTS, heldMax: 200 };
/**
 * The nightly run: also a week behind the cursor (a late commit, review round 1 of #80) and more
 * of the held ones.
 */
export const NIGHTLY_RUN: PostingRunOptions = {
  maxEvents: JOB_EVENTS,
  heldMax: 1_000,
  sweep: true,
};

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
    private readonly access: TenantAccessService,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    this.audit.observe((entry, tenantId) => {
      if (!MONEY_ENTITIES.has(entry.entity)) return;
      // Pushed to the transaction's after-commit list now; dropped if it rolls back. Nothing it
      // does can fail the write: every failure is caught and logged.
      Promise.resolve(this.context.afterCommit(() => this.enqueueIfOn(tenantId))).catch(
        (error: Error) => this.logger.warn(`Posting job not queued: ${error.message}`),
      );
    });
    await this.queue.upsertJobScheduler(
      POSTING_NIGHTLY_JOB,
      { pattern: '30 2 * * *', tz: 'Asia/Dhaka' },
      { name: POSTING_NIGHTLY_JOB, opts: { removeOnComplete: true, removeOnFail: 50 } },
    );
  }

  /** After a commit: queue a run, only for an institute with ACCOUNTS on. Never throws. */
  private enqueueIfOn(tenantId: string): Promise<void> {
    return Promise.resolve()
      .then(async () => {
        const modules = await this.access.getEnabledModules(tenantId);
        if (modules.includes('ACCOUNTS')) this.enqueue(tenantId);
      })
      .catch((error: Error) => this.logger.warn(`Posting job not queued: ${error.message}`));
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
      await this.runFor(job.data.tenantId, JOB_RUN);
    } else if (job.name === POSTING_NIGHTLY_JOB) {
      const institutes = await this.jobs.runWithoutContext(
        (tx) => tx.$queryRaw<{ id: string }[]>`
          SELECT institute_id::text AS id FROM public.retention_institutes()`,
      );
      for (const { id } of institutes) await this.runFor(id, NIGHTLY_RUN);
    }
  }

  private async runFor(tenantId: string, opts: PostingRunOptions): Promise<void> {
    try {
      const r = await this.posting.run(tenantId, opts);
      // Only new events left over queue another run; held ones wait for later runs.
      if (!r.complete) this.enqueue(tenantId);
    } catch (error) {
      if (isInstituteClosed(error)) return;
      this.logger.error(`Posting for ${tenantId} failed: ${(error as Error).message}`);
    }
  }
}
