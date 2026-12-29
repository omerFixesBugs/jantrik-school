import { randomInt } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { PlatformGenerateResult } from '@jantrik/shared';
import type { Job, JobsOptions, Queue } from 'bullmq';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MONTHLY_INVOICES_JOB,
  PLATFORM_BILLING_QUEUE,
  PlatformInvoicesJob,
  PlatformInvoicesProcessor,
  STUDENT_DAYS_HOUR_JOB,
  STUDENT_DAYS_JOB,
} from './platform-invoices-job.js';
import type { PlatformSystemService } from './platform-system.js';

// The monthly invoice job (self-serve step 5a, SS-5a.8): one scheduler at 06:00 Dhaka on the 1st,
// retried as the daily trial job; a failed run fails the job by the error's name only. Since step
// 5a-2 (SS-5a2.2) the same queue samples the day's student counts once an hour: a scheduler at
// :00 Dhaka adds one sample job for the hour, delayed by a random time from node:crypto, so it
// lands at an unpredictable moment before :55 (the security scans of 30 Dec 2026: a daily sample,
// then an hourly one at :30, is predictable).

// node:crypto's randomInt, mocked per test; by default the real one.
vi.mock('node:crypto', async (original) => {
  const crypto = await original<typeof import('node:crypto')>();
  return { ...crypto, randomInt: vi.fn(crypto.randomInt) };
});

afterEach(() => vi.restoreAllMocks());

const OPTS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 60_000 },
  removeOnComplete: true,
  removeOnFail: 50,
};
const MINUTE = 60_000;

/** A queue that, as BullMQ, ignores a job whose id it already holds. */
const fakeQueue = () => {
  const jobs = new Map<string, { name: string; opts: JobsOptions }>();
  const add = vi.fn((name: string, _data: unknown, opts: JobsOptions) => {
    if (!jobs.has(opts.jobId!)) jobs.set(opts.jobId!, { name, opts });
    return Promise.resolve({ id: opts.jobId });
  });
  return { jobs, add, upsertJobScheduler: vi.fn(() => Promise.resolve()) };
};
/** A processor on a fake queue, with no job behind it (the tick never runs one). */
const tickerOn = (queue: ReturnType<typeof fakeQueue>) =>
  new PlatformInvoicesProcessor(queue as unknown as Queue, {} as unknown as PlatformInvoicesJob);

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
  it('is the platform-billing queue’s, and upserts 06:00 Dhaka on the 1st and every hour at :00 Dhaka, each with three attempts', async () => {
    expect(PLATFORM_BILLING_QUEUE).toBe('platform-billing');
    expect(STUDENT_DAYS_HOUR_JOB).toBe('student-days-hour');
    expect(STUDENT_DAYS_JOB).toBe('student-days');
    const queue = fakeQueue();
    await tickerOn(queue).onModuleInit();
    expect(queue.upsertJobScheduler.mock.calls).toEqual([
      [
        MONTHLY_INVOICES_JOB,
        { pattern: '0 6 1 * *', tz: 'Asia/Dhaka' },
        { name: MONTHLY_INVOICES_JOB, opts: OPTS },
      ],
      [
        STUDENT_DAYS_HOUR_JOB,
        { pattern: '0 * * * *', tz: 'Asia/Dhaka' },
        { name: STUDENT_DAYS_HOUR_JOB, opts: OPTS },
      ],
    ]);
    // The schedulers add no sample themselves.
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('an hour’s tick adds exactly one sample, delayed by under 55 minutes, with the hour’s id', async () => {
    const queue = fakeQueue();
    const record = vi.fn(() => Promise.resolve({ day: '2027-01-15', institutes: 1, written: 1 }));
    const job = new PlatformInvoicesJob({
      recordStudentDays: record,
    } as unknown as PlatformSystemService);
    const processor = new PlatformInvoicesProcessor(queue as unknown as Queue, job);
    // 23:00 in Dhaka on 15 January 2027 (17:00 UTC).
    await processor.sampleLater(new Date('2027-01-15T17:00:00.000Z'));
    expect(queue.add).toHaveBeenCalledTimes(1);
    const [name, , opts] = queue.add.mock.calls[0]!;
    expect(name).toBe(STUDENT_DAYS_JOB);
    // The Dhaka date and hour (BullMQ refuses a ':' in a job's own id).
    expect(opts.jobId).toBe('student-days-2027-01-15-23');
    expect(opts.delay).toBeGreaterThanOrEqual(0);
    expect(opts.delay).toBeLessThan(55 * MINUTE);
    // The other jobs' retries and removal.
    expect(opts).toEqual({ ...OPTS, jobId: 'student-days-2027-01-15-23', delay: opts.delay });
    // The tick samples nothing itself: the sample job does, by its name.
    expect(record).not.toHaveBeenCalled();
    await processor.process({ name: STUDENT_DAYS_JOB } as Job);
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('a second tick in the same hour adds no second sample; the next hour’s adds its own', async () => {
    const queue = fakeQueue();
    const processor = tickerOn(queue);
    await processor.sampleLater(new Date('2027-01-15T04:00:00.000Z'));
    // A retried or repeated tick later in the same hour (10:20 in Dhaka): the same id.
    await processor.sampleLater(new Date('2027-01-15T04:20:00.000Z'));
    expect(queue.add.mock.calls.map(([, , o]) => o.jobId)).toEqual([
      'student-days-2027-01-15-10',
      'student-days-2027-01-15-10',
    ]);
    expect([...queue.jobs.keys()]).toEqual(['student-days-2027-01-15-10']);
    await processor.sampleLater(new Date('2027-01-15T05:00:00.000Z'));
    expect([...queue.jobs.keys()]).toEqual([
      'student-days-2027-01-15-10',
      'student-days-2027-01-15-11',
    ]);
    // 00:00 in Dhaka (18:00 UTC) is the next day's first hour.
    await processor.sampleLater(new Date('2027-01-15T18:00:00.000Z'));
    expect([...queue.jobs.keys()]).toContain('student-days-2027-01-16-00');
  });

  it('the delay is node:crypto’s randomInt, over what is left of the hour before :55', async () => {
    const random = vi.mocked(randomInt);
    random.mockImplementationOnce((() => 1_234_567) as unknown as typeof randomInt);
    const queue = fakeQueue();
    const processor = tickerOn(queue);
    await processor.sampleLater(new Date('2027-01-15T04:00:00.000Z'));
    expect(random).toHaveBeenLastCalledWith(0, 55 * MINUTE);
    expect(queue.add.mock.calls[0]![2].delay).toBe(1_234_567);
    // A tick run late (a retry at 11:20 in Dhaka) still samples before :55.
    random.mockImplementationOnce((() => 0) as unknown as typeof randomInt);
    await processor.sampleLater(new Date('2027-01-15T05:20:00.000Z'));
    expect(random).toHaveBeenLastCalledWith(0, 35 * MINUTE);
    expect(queue.add.mock.calls[1]![2].delay).toBe(0);
    // One past :55 samples at once.
    await processor.sampleLater(new Date('2027-01-15T06:58:00.000Z'));
    expect(random).toHaveBeenLastCalledWith(0, 1);
    expect(queue.add.mock.calls[2]![2].delay).toBe(0);
  });

  it('the hour’s tick, by its name, adds the hour’s sample', async () => {
    const queue = fakeQueue();
    await tickerOn(queue).process({ name: STUDENT_DAYS_HOUR_JOB } as Job);
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(queue.add.mock.calls[0]![0]).toBe(STUDENT_DAYS_JOB);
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
