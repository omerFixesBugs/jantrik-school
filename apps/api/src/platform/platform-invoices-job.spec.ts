import { Logger } from '@nestjs/common';
import type { PlatformGenerateResult } from '@jantrik/shared';
import type { Job, Queue } from 'bullmq';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MONTHLY_INVOICES_JOB,
  PLATFORM_BILLING_QUEUE,
  PlatformInvoicesJob,
  PlatformInvoicesProcessor,
} from './platform-invoices-job.js';
import type { PlatformSystemService } from './platform-system.js';

// The monthly invoice job (self-serve step 5a, SS-5a.8): one scheduler at 06:00 Dhaka on the 1st,
// retried as the daily trial job; a failed run fails the job by the error's name only.

afterEach(() => vi.restoreAllMocks());

const jobWith = (run: () => Promise<PlatformGenerateResult>) => {
  const system = { generateInvoices: vi.fn(run) };
  const job = new PlatformInvoicesJob(system as unknown as PlatformSystemService);
  return { system, processor: new PlatformInvoicesProcessor({} as unknown as Queue, job) };
};

describe('PlatformInvoicesProcessor', () => {
  it('is the platform-billing queue’s, and upserts 06:00 Dhaka on the 1st with three attempts', async () => {
    expect(PLATFORM_BILLING_QUEUE).toBe('platform-billing');
    const queue = { upsertJobScheduler: vi.fn(() => Promise.resolve()) };
    const processor = new PlatformInvoicesProcessor(
      queue as unknown as Queue,
      {} as unknown as PlatformInvoicesJob,
    );
    await processor.onModuleInit();
    expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
      MONTHLY_INVOICES_JOB,
      { pattern: '0 6 1 * *', tz: 'Asia/Dhaka' },
      {
        name: MONTHLY_INVOICES_JOB,
        opts: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 60_000 },
          removeOnComplete: true,
          removeOnFail: 50,
        },
      },
    );
  });

  it('runs the month’s invoices once per job, and nothing for another job name', async () => {
    const { system, processor } = jobWith(() => Promise.resolve({ created: 3, skipped: {} }));
    await expect(processor.process({ name: MONTHLY_INVOICES_JOB } as Job)).resolves.toBeUndefined();
    await expect(processor.process({ name: 'other' } as Job)).resolves.toBeUndefined();
    expect(system.generateInvoices).toHaveBeenCalledTimes(1);
  });

  it('a failed run fails the job for its retry, by the error’s name only', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { processor } = jobWith(() =>
      Promise.reject(new Error('duplicate key 0190a000 Shapla')),
    );
    await expect(processor.process({ name: MONTHLY_INVOICES_JOB } as Job)).rejects.toThrow(
      'Monthly invoices: the run failed (Error); retrying',
    );
    expect(error).toHaveBeenCalledWith('Monthly invoices: the run failed: Error');
    for (const [line] of error.mock.calls) expect(String(line)).not.toMatch(/0190|Shapla/);
  });
});
