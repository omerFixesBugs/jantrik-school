import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Module, type OnModuleInit } from '@nestjs/common';
import { RECYCLE_BIN_PURGE_RUN } from '@jantrik/shared';
import type { Job, Queue } from 'bullmq';
import { RecycleBinModule } from '../recycle-bin/recycle-bin.module.js';
import { RETENTION_JOB, RETENTION_QUEUE } from './log-retention.constants.js';
import { LogRetentionService } from './log-retention.service.js';

/** The daily log retention (docs/exit.md → Retention): every institute, 01:00 in Dhaka. */
@Processor(RETENTION_QUEUE)
export class LogRetentionProcessor extends WorkerHost implements OnModuleInit {
  constructor(
    @InjectQueue(RETENTION_QUEUE) private readonly queue: Queue,
    private readonly retention: LogRetentionService,
  ) {
    super();
  }

  /** One scheduler for all API instances (BullMQ upserts it by id). */
  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      RETENTION_JOB,
      // 01:00 in Dhaka: the recycle bin's last day shown counts on this time (recycleBinLastDay).
      { pattern: `0 ${RECYCLE_BIN_PURGE_RUN.hour} * * *`, tz: RECYCLE_BIN_PURGE_RUN.timeZone },
      { name: RETENTION_JOB, opts: { removeOnComplete: true, removeOnFail: 50 } },
    );
  }

  async process(job: Job): Promise<void> {
    if (job.name === RETENTION_JOB) await this.retention.sweep();
  }
}

/**
 * Retention of the SMS log and the audit log (institute exit X3; decisions X-J, X-K): the limits
 * are the database's (jantrik_auth definer functions); this module runs them daily.
 */
@Module({
  // RecycleBinModule: the recycle bin's purge is a step of this job (phase 2 item 7a, P2-7a.5).
  imports: [BullModule.registerQueue({ name: RETENTION_QUEUE }), RecycleBinModule],
  providers: [LogRetentionService, LogRetentionProcessor],
})
export class LogRetentionModule {}
