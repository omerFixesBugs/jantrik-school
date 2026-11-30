import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Module, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { EXIT_DROP_JOB, EXIT_SWEEP_JOB, EXITS_QUEUE } from './exit-queues.js';
import { InstituteExitService } from './institute-exit.service.js';

/** The daily sweep: institutes whose exit's access has ended become read-only (docs/exit.md). */
@Processor(EXITS_QUEUE)
export class ExitsProcessor extends WorkerHost implements OnModuleInit {
  constructor(
    @InjectQueue(EXITS_QUEUE) private readonly queue: Queue,
    private readonly exits: InstituteExitService,
  ) {
    super();
  }

  /** One scheduler for all API instances (BullMQ upserts it by id): 00:05 in Dhaka. */
  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      EXIT_SWEEP_JOB,
      { pattern: '5 0 * * *', tz: 'Asia/Dhaka' },
      { name: EXIT_SWEEP_JOB, opts: { removeOnComplete: true, removeOnFail: 50 } },
    );
  }

  async process(job: Job): Promise<void> {
    if (job.name === EXIT_SWEEP_JOB) await this.exits.sweep();
    if (job.name === EXIT_DROP_JOB) {
      await this.exits.dropQueuedJobs((job.data as { tenantId: string }).tenantId);
    }
  }
}

/**
 * An institute's exit (docs/exit.md → The exit lifecycle, Read-only): the move to read-only and
 * its daily sweep. The queues it drops jobs from are their own modules' (found by name through
 * ModuleRef, never registered again here: a second Queue of a name would be another instance,
 * not the one its module adds to).
 */
@Module({
  imports: [BullModule.registerQueue({ name: EXITS_QUEUE })],
  providers: [InstituteExitService, ExitsProcessor],
  exports: [InstituteExitService],
})
export class ExitsModule {}
