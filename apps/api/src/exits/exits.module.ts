import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Module, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { DROPPED_QUEUES, EXIT_SWEEP_JOB, EXITS_QUEUE } from './exit-queues.js';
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
  }
}

/**
 * An institute's exit (docs/exit.md → The exit lifecycle, Read-only): the move to read-only and
 * its daily sweep. Registers every queue it drops jobs from (BullModule shares them by name).
 */
@Module({
  imports: [
    BullModule.registerQueue(...[...DROPPED_QUEUES, EXITS_QUEUE].map((name) => ({ name }))),
  ],
  providers: [InstituteExitService, ExitsProcessor],
  exports: [InstituteExitService],
})
export class ExitsModule {}
