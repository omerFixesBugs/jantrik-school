import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExitMove, InstituteExitService } from '../exits/institute-exit.service.js';
import type { LapsedTrial, PlatformSystemService } from './platform-system.js';
import { PlatformTrialsService } from './platform-trials.js';

// The daily trial job (self-serve step 4a, SS-4a.5): after the lapse, each lapsed institute goes
// the way an admin's exit does (listed for the sweep, then moved at once), one failing stops none
// of the rest, and the log carries counts only.

const lapsed: LapsedTrial[] = [
  { tenantId: '0190a000-0000-7000-8000-000000000001', accessEndsOn: '2027-01-02' },
  { tenantId: '0190a000-0000-7000-8000-000000000002', accessEndsOn: '2027-01-02' },
  { tenantId: '0190a000-0000-7000-8000-000000000003', accessEndsOn: '2027-01-02' },
];

const job = (moves: (ExitMove | Error)[]) => {
  const calls: string[] = [];
  const system = { lapseTrials: vi.fn(() => Promise.resolve(lapsed)) };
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
    await expect(service.run()).resolves.toEqual({ lapsed: 3, readOnly: 1, failures: 1 });
    expect(calls).toEqual(lapsed.flatMap((l) => [`track ${l.tenantId}`, `move ${l.tenantId}`]));
    expect(log).toHaveBeenCalledWith('Trial lapse: 3 lapsed, 1 read-only, 1 failures');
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
    await expect(service.run()).resolves.toMatchObject({ lapsed: 3, readOnly: 3, failures: 1 });
    expect(exits.archiveIfDue).toHaveBeenCalledWith(lapsed[0]!.tenantId);
    expect(calls).toEqual([
      `move ${lapsed[0]!.tenantId}`,
      ...lapsed.slice(1).flatMap((l) => [`track ${l.tenantId}`, `move ${l.tenantId}`]),
    ]);
    for (const [line] of error.mock.calls) expect(String(line)).not.toMatch(/0190a000|redis/);
  });

  it('a run that lapses nothing moves nothing', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { service, calls, system } = job([]);
    system.lapseTrials.mockResolvedValueOnce([]);
    await expect(service.run()).resolves.toEqual({ lapsed: 0, readOnly: 0, failures: 0 });
    expect(calls).toEqual([]);
  });
});
