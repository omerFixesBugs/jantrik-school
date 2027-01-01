import type { Redis } from 'ioredis';
import type { AuditService } from '../audit/audit.module.js';
import type { Clock } from '../common/clock.js';
import type { RequestContext } from '../common/request-context.js';
import type { Db } from '../tenancy/db.service.js';
import { AttendanceSettingsService } from './attendance-settings.service.js';

// The plan's SMS ceiling against a fake request transaction (the security review of 6a, findings 2
// and 3): a self-serve institute never sends without a ceiling, whether it has no plan row yet or
// a row whose ceiling is empty; only a platform-made institute may have none. The rows themselves
// are covered by test/signup.e2e-spec.ts.

type Origin = 'PLATFORM' | 'SELF_SERVE';

function setup(row: { smsDailyCap: number | null } | null, origin: Origin) {
  const originReads: number[] = [];
  const tx = {
    tenantSubscription: { findFirst: vi.fn(async () => row) },
    // The origin read: the context's institute when it is self-serve, else nothing.
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      originReads.push(1);
      expect(strings.join('?')).toContain("t.origin = 'SELF_SERVE'");
      return origin === 'SELF_SERVE' ? [{ id: 'tenant' }] : [];
    }),
  };
  const service = new AttendanceSettingsService(
    { tx } as unknown as Db,
    {} as RequestContext,
    {} as AuditService,
    {} as Clock,
    {} as Redis,
  );
  return { service, originReads };
}

describe('AttendanceSettingsService.platformSmsCap: fails closed on a missing ceiling', () => {
  it('a ceiling on the plan row is the answer, for either origin, without reading the origin', async () => {
    for (const origin of ['PLATFORM', 'SELF_SERVE'] as const) {
      const { service, originReads } = setup({ smsDailyCap: 40 }, origin);
      expect(await service.platformSmsCap()).toBe(40);
      expect(originReads).toEqual([]);
    }
    expect(await setup({ smsDailyCap: 0 }, 'PLATFORM').service.platformSmsCap()).toBe(0);
  });

  it('a self-serve institute whose plan row has no ceiling sends none (finding 3)', async () => {
    const { service, originReads } = setup({ smsDailyCap: null }, 'SELF_SERVE');
    expect(await service.platformSmsCap()).toBe(0);
    expect(originReads).toEqual([1]);
  });

  it('a self-serve institute with no plan row yet sends none (finding 2)', async () => {
    expect(await setup(null, 'SELF_SERVE').service.platformSmsCap()).toBe(0);
  });

  it('only a platform-made institute goes without a ceiling: no row, or a row without one', async () => {
    expect(await setup({ smsDailyCap: null }, 'PLATFORM').service.platformSmsCap()).toBeNull();
    expect(await setup(null, 'PLATFORM').service.platformSmsCap()).toBeNull();
  });

  it('the cap in force under an empty self-serve ceiling is zero, whatever the institute set', async () => {
    const { service } = setup({ smsDailyCap: null }, 'SELF_SERVE');
    const settings = { dailySmsCap: 500 } as Parameters<typeof service.effectiveDailySmsCap>[0];
    expect(await service.effectiveDailySmsCap(settings)).toBe(0);
  });
});
