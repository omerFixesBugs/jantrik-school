import { Logger } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExitMove, InstituteExitService } from '../exits/institute-exit.service.js';
import type { LapsedTrial, PlatformSystemService, TrialLapse } from './platform-system.js';
import {
  PlatformTrialsProcessor,
  PlatformTrialsService,
  TRIAL_DAILY_JOB,
} from './platform-trials.js';

// The daily trial job (self-serve step 4a, SS-4a.5): after the lapse, each institute with an
// open TRIAL_LAPSED exit not yet read-only (those lapsed now, and any an earlier run left) goes
// the way an admin's exit does (listed for the sweep, then moved at once), one failing stops none
// of the rest, and the log carries counts only.

const lapsed: LapsedTrial[] = [
  { tenantId: '0190a000-0000-7000-8000-000000000001', accessEndsOn: '2027-01-02' },
  { tenantId: '0190a000-0000-7000-8000-000000000002', accessEndsOn: '2027-01-02' },
  { tenantId: '0190a000-0000-7000-8000-000000000003', accessEndsOn: '2027-01-02' },
];

const job = (moves: (ExitMove | Error)[]) => {
  const calls: string[] = [];
  const system = {
    lapseTrials: vi.fn((): Promise<TrialLapse> => Promise.resolve({ lapsed, pending: lapsed })),
  };
  const exits = {
    track: vi.fn((id: string) => {
      calls.push(`track ${id}`);
      return Promise.resolve();
    }),
    archiveIfDue: vi.fn((id: string) => {
      calls.push(`move ${id}`);
      const m = moves[calls.filter((c) => c.startsWith('move')).length - 1]!;
      return m instanceof Error ? Promise.reject(m) : Promise.resolve(m);
    }),
  };
  const service = new PlatformTrialsService(
    system as unknown as PlatformSystemService,
    exits as unknown as InstituteExitService,
  );
  return { service, calls, system, exits };
};

afterEach(() => vi.restoreAllMocks());

describe('PlatformTrialsService', () => {
  it('lists each lapsed institute for the sweep, then moves it; logs counts only', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service, calls } = job(['ARCHIVED', 'NOT_DUE', new Error('boom 0190a000')]);
    await expect(service.run()).resolves.toEqual({
      lapsed: 3,
      redriven: 0,
      readOnly: 1,
      failures: 1,
    });
    expect(calls).toEqual(lapsed.flatMap((l) => [`track ${l.tenantId}`, `move ${l.tenantId}`]));
    expect(log).toHaveBeenCalledWith('Trial lapse: 3 lapsed, 0 re-driven, 1 read-only, 1 failures');
    // The failure by its error's name, never its message or the institute.
    expect(error).toHaveBeenCalledWith('Trial lapse: a move to read-only failed: Error');
    for (const [line] of [...log.mock.calls, ...error.mock.calls]) {
      expect(String(line)).not.toMatch(/0190a000|boom/);
    }
  });

  // The review of #213 (SF1): listing and moving are tried apart, so a listing that fails (Redis)
  // still tries the move, and a move that fails was still listed for the sweep (above).
  it('a listing for the sweep that fails still tries the move', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service, calls, exits } = job(['ARCHIVED', 'ARCHIVED', 'ARCHIVED']);
    exits.track.mockRejectedValueOnce(new Error('redis down 0190a000'));
    await expect(service.run()).resolves.toEqual({
      lapsed: 3,
      redriven: 0,
      readOnly: 3,
      failures: 1,
    });
    expect(exits.archiveIfDue).toHaveBeenCalledWith(lapsed[0]!.tenantId);
    expect(calls).toEqual([
      `move ${lapsed[0]!.tenantId}`,
      ...lapsed.slice(1).flatMap((l) => [`track ${l.tenantId}`, `move ${l.tenantId}`]),
    ]);
    expect(error).toHaveBeenCalledWith('Trial lapse: a listing for the sweep failed: Error');
    for (const [line] of error.mock.calls) expect(String(line)).not.toMatch(/0190a000|redis/);
  });

  it('an institute whose listing and move both fail counts as one failure', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service, exits } = job([new Error('db'), 'ARCHIVED', 'ARCHIVED']);
    exits.track.mockRejectedValueOnce(new Error('redis'));
    await expect(service.run()).resolves.toEqual({
      lapsed: 3,
      redriven: 0,
      readOnly: 2,
      failures: 1,
    });
    expect(error).toHaveBeenCalledTimes(2);
  });

  // SF1: an earlier run's lapse whose move failed or never ran (the worker stopped after the
  // lapse's commit) is moved by this run, beside the ones it lapses now.
  it('moves, beside those it lapses now, the lapsed institutes an earlier run left unmoved', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { service, calls, system } = job(['ARCHIVED', 'ARCHIVED']);
    system.lapseTrials.mockResolvedValueOnce({
      lapsed: [lapsed[1]!],
      pending: [lapsed[0]!, lapsed[1]!],
    });
    await expect(service.run()).resolves.toEqual({
      lapsed: 1,
      redriven: 1,
      readOnly: 2,
      failures: 0,
    });
    expect(calls).toEqual(
      lapsed.slice(0, 2).flatMap((l) => [`track ${l.tenantId}`, `move ${l.tenantId}`]),
    );
    expect(log).toHaveBeenCalledWith('Trial lapse: 1 lapsed, 1 re-driven, 2 read-only, 0 failures');
  });

  it('a run that lapses nothing and finds nothing unmoved moves nothing', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { service, calls, system } = job([]);
    system.lapseTrials.mockResolvedValueOnce({ lapsed: [], pending: [] });
    await expect(service.run()).resolves.toEqual({
      lapsed: 0,
      redriven: 0,
      readOnly: 0,
      failures: 0,
    });
    expect(calls).toEqual([]);
  });
});

describe('PlatformTrialsProcessor', () => {
  // One scheduler for all instances at 09:00 Dhaka (SS-4a.5); a failed run is tried twice more,
  // a minute and then two later (the review of #213, N5): the run is idempotent, and a retry also
  // makes the moves still pending (SF1).
  it('upserts the 09:00 Dhaka scheduler with three attempts and exponential backoff', async () => {
    const queue = { upsertJobScheduler: vi.fn(() => Promise.resolve()) };
    const processor = new PlatformTrialsProcessor(
      queue as unknown as Queue,
      {} as unknown as PlatformTrialsService,
    );
    await processor.onModuleInit();
    expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
      TRIAL_DAILY_JOB,
      { pattern: '0 9 * * *', tz: 'Asia/Dhaka' },
      {
        name: TRIAL_DAILY_JOB,
        opts: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 60_000 },
          removeOnComplete: true,
          removeOnFail: 50,
        },
      },
    );
  });

  // A listing or move that failed fails the job after the run, so BullMQ's retry makes it a
  // minute later; the other institutes were all handled first (the review of #213, round 2).
  const processorWith = (result: { failures: number }) => {
    const trials = {
      run: vi.fn(() => Promise.resolve({ lapsed: 3, redriven: 0, readOnly: 2, ...result })),
    };
    const processor = new PlatformTrialsProcessor(
      {} as unknown as Queue,
      trials as unknown as PlatformTrialsService,
    );
    return { processor, trials };
  };

  it('fails the job after the run when a listing or move failed, so BullMQ retries it', async () => {
    const { processor, trials } = processorWith({ failures: 1 });
    await expect(processor.process({ name: TRIAL_DAILY_JOB } as Job)).rejects.toThrow(
      'Trial lapse: 1 listings or moves failed; retrying',
    );
    expect(trials.run).toHaveBeenCalledTimes(1);
  });

  it('completes the job when nothing failed, and runs nothing for another job name', async () => {
    const { processor, trials } = processorWith({ failures: 0 });
    await expect(processor.process({ name: TRIAL_DAILY_JOB } as Job)).resolves.toBeUndefined();
    await expect(processor.process({ name: 'other' } as Job)).resolves.toBeUndefined();
    expect(trials.run).toHaveBeenCalledTimes(1);
  });

  it('a real run with a failed move fails the job after moving the rest', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { service, calls } = job(['ARCHIVED', new Error('boom'), 'ARCHIVED']);
    const processor = new PlatformTrialsProcessor({} as unknown as Queue, service);
    await expect(processor.process({ name: TRIAL_DAILY_JOB } as Job)).rejects.toThrow(
      'Trial lapse: 1 listings or moves failed; retrying',
    );
    expect(calls.filter((c) => c.startsWith('move'))).toHaveLength(3);
  });
});
