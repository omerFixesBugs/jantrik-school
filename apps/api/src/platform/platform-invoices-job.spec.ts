import { Logger } from '@nestjs/common';
import type { PlatformGenerateResult } from '@jantrik/shared';
import type { Job, Queue } from 'bullmq';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MONTHLY_INVOICES_JOB,
  PLATFORM_BILLING_QUEUE,
  PlatformInvoicesJob,
  PlatformInvoicesProcessor,
  STUDENT_DAYS_JOB,
} from './platform-invoices-job.js';
import type { PlatformSystemService } from './platform-system.js';

// The monthly invoice job (self-serve step 5a, SS-5a.8): one scheduler at 06:00 Dhaka on the 1st,
// retried as the daily trial job; a failed run fails the job by the error's name only. Since step
// 5a-2 (SS-5a2.2) the same queue's student-days job, once a day at 23:00 Dhaka: the day's level on
// a day with no change (a trigger on students records each change's peak as it happens, the fourth
// security scan of 30 Dec 2026), the same way.

afterEach(() => vi.restoreAllMocks());

const jobWith = (
  run: () => Promise<PlatformGenerateResult>,
  record: () => Promise<unknown> = () =>
    Promise.resolve({ day: '2027-01-15', institutes: 1, written: 1 }),
) => {
  const system = { generateInvoices: vi.fn(run), recordStudentDays: vi.fn(record) };
  const job = new PlatformInvoicesJob(system as unknown as PlatformSystemService);
  return { system, processor: new PlatformInvoicesProcessor({} as unknown as Queue, job) };
};

describe('PlatformInvoicesProcessor', () => {
  it('is the platform-billing queue’s, and upserts 06:00 Dhaka on the 1st and 23:00 Dhaka every day, each with three attempts', async () => {
    expect(PLATFORM_BILLING_QUEUE).toBe('platform-billing');
    expect(STUDENT_DAYS_JOB).toBe('student-days');
    const queue = { upsertJobScheduler: vi.fn(() => Promise.resolve()) };
    const processor = new PlatformInvoicesProcessor(
      queue as unknown as Queue,
      {} as unknown as PlatformInvoicesJob,
    );
    await processor.onModuleInit();
    const opts = {
      attempts: 3,
      backoff: { type: 'exponential', delay: 60_000 },
      removeOnComplete: true,
      removeOnFail: 50,
    };
    expect(queue.upsertJobScheduler.mock.calls).toEqual([
      [
        MONTHLY_INVOICES_JOB,
        { pattern: '0 6 1 * *', tz: 'Asia/Dhaka' },
        { name: MONTHLY_INVOICES_JOB, opts },
      ],
      [
        STUDENT_DAYS_JOB,
        { pattern: '0 23 * * *', tz: 'Asia/Dhaka' },
        { name: STUDENT_DAYS_JOB, opts },
      ],
    ]);
  });

  it('runs the month’s invoices or the day’s student counts once per job, by its name, and nothing for another', async () => {
    const { system, processor } = jobWith(() => Promise.resolve({ created: 3, skipped: {} }));
    await expect(processor.process({ name: MONTHLY_INVOICES_JOB } as Job)).resolves.toBeUndefined();
    expect(system.generateInvoices).toHaveBeenCalledTimes(1);
    expect(system.recordStudentDays).not.toHaveBeenCalled();
    await expect(processor.process({ name: STUDENT_DAYS_JOB } as Job)).resolves.toBeUndefined();
    expect(system.recordStudentDays).toHaveBeenCalledTimes(1);
    await expect(processor.process({ name: 'other' } as Job)).resolves.toBeUndefined();
    expect(system.generateInvoices).toHaveBeenCalledTimes(1);
    expect(system.recordStudentDays).toHaveBeenCalledTimes(1);
  });

  it('a failed student-days run fails the job for its retry, by the error’s name only', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { processor } = jobWith(
      () => Promise.resolve({ created: 0, skipped: {} }),
      () => Promise.reject(new TypeError('violates check 0190a000 Shapla')),
    );
    await expect(processor.process({ name: STUDENT_DAYS_JOB } as Job)).rejects.toThrow(
      'Student days: the run failed (TypeError); retrying',
    );
    expect(error).toHaveBeenCalledWith('Student days: the run failed: TypeError');
    for (const [line] of error.mock.calls) expect(String(line)).not.toMatch(/0190|Shapla/);
  });

  it('a failed run fails the job for its retry, by the error’s name only', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { processor } = jobWith(() => Promise.reject(new Error('duplicate key 0190a000 Shapla')));
    await expect(processor.process({ name: MONTHLY_INVOICES_JOB } as Job)).rejects.toThrow(
      'Monthly invoices: the run failed (Error); retrying',
    );
    expect(error).toHaveBeenCalledWith('Monthly invoices: the run failed: Error');
    for (const [line] of error.mock.calls) expect(String(line)).not.toMatch(/0190|Shapla/);
  });
});
