import { randomBytes } from 'node:crypto';
import { encodeVerifyCode } from '@jantrik/shared';
import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { RateLimiter } from '../../redis/rate-limiter.service.js';
import { DocumentVerifyService, VERIFY_LOOKUPS_AT_ONCE } from './verify.service.js';

// Review of #56, 9: every lookup holds a transaction on the API's shared pool, so a flood of valid
// codes from many addresses must not take every connection. At most VERIFY_LOOKUPS_AT_ONCE run at
// once in a process; past that, 503 with Retry-After, and no lookup.
describe('DocumentVerifyService: lookups at once', () => {
  const limits: Record<string, number> = {
    DOCUMENT_VERIFY_PER_ADDRESS_PER_MIN: 30,
    DOCUMENT_VERIFY_PER_ADDRESS_PER_HOUR: 300,
    DOCUMENT_VERIFY_MISSES_PER_HOUR: 50,
  };
  const make = () => {
    const limiter = {
      consumeIfAllowed: vi.fn(async () => undefined),
      peek: vi.fn(async () => ({ count: 0, retryAfter: 1 })),
      hit: vi.fn(async () => ({ allowed: true, retryAfter: 1 })),
    };
    const service = new DocumentVerifyService(
      {} as PrismaService,
      limiter as unknown as RateLimiter,
      { get: (k: string) => limits[k] } as never,
    );
    let open: () => void = () => undefined;
    const gate = new Promise<void>((r) => (open = r));
    const lookup = vi
      .spyOn(service as unknown as { lookup: () => Promise<null> }, 'lookup')
      .mockImplementation(async () => {
        await gate;
        return null;
      });
    return { service, lookup, open: () => open() };
  };
  const res = () =>
    ({ setHeader: vi.fn() }) as unknown as Response & { setHeader: ReturnType<typeof vi.fn> };
  const code = () => encodeVerifyCode(new Uint8Array(randomBytes(16)));

  it(`runs at most ${VERIFY_LOOKUPS_AT_ONCE} lookups at once; the next answers 503 with Retry-After`, async () => {
    expect(VERIFY_LOOKUPS_AT_ONCE).toBe(8);
    const { service, lookup, open } = make();
    const running = Array.from({ length: VERIFY_LOOKUPS_AT_ONCE }, (_, i) =>
      service.verify(code(), `203.0.113.${i + 1}`, res()),
    );
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(VERIFY_LOOKUPS_AT_ONCE));
    const busy = res();
    await expect(service.verify(code(), '198.51.100.1', busy)).rejects.toMatchObject({
      status: 503,
    });
    expect(busy.setHeader).toHaveBeenCalledWith('Retry-After', expect.stringMatching(/^\d+$/));
    expect(lookup).toHaveBeenCalledTimes(VERIFY_LOOKUPS_AT_ONCE);
    // A malformed code needs no lookup, so it is still answered (the same 404).
    await expect(service.verify('bad', '198.51.100.2', res())).rejects.toMatchObject({
      status: 404,
    });
    open();
    await Promise.allSettled(running);
    // The slots are given back, also by lookups that ended in a 404.
    const again = service.verify(code(), '198.51.100.3', res());
    await expect(again).rejects.toMatchObject({ status: 404 });
    expect(lookup).toHaveBeenCalledTimes(VERIFY_LOOKUPS_AT_ONCE + 1);
  });

  it('gives a slot back when the lookup fails', async () => {
    const { service, lookup } = make();
    lookup.mockRejectedValue(new Error('down'));
    for (let i = 0; i < VERIFY_LOOKUPS_AT_ONCE + 2; i++) {
      await expect(service.verify(code(), '203.0.113.9', res())).rejects.toThrow('down');
    }
  });
});

// Once an institute is gone the page says neutrally that it left, never "revoked" (the owner's
// request of 6 Dec 2026). Proposed, decisions-pending VX-b: the answer holds only that and the
// registered name, and it is a found code, so it never spends the not-found budget.
describe('DocumentVerifyService: an institute that left', () => {
  const make = (row: unknown, spentCount = 0) => {
    const limiter = {
      consumeIfAllowed: vi.fn(async () => undefined),
      peek: vi.fn(async () => ({ count: spentCount, retryAfter: 1 })),
      hit: vi.fn(async () => ({ allowed: true, retryAfter: 1 })),
    };
    const service = new DocumentVerifyService(
      {} as PrismaService,
      limiter as unknown as RateLimiter,
      {
        get: (k: string) =>
          ({
            DOCUMENT_VERIFY_PER_ADDRESS_PER_MIN: 30,
            DOCUMENT_VERIFY_PER_ADDRESS_PER_HOUR: 300,
            DOCUMENT_VERIFY_MISSES_PER_HOUR: 50,
          })[k],
      } as never,
    );
    vi.spyOn(service as unknown as { lookup: () => Promise<unknown> }, 'lookup').mockResolvedValue(
      row,
    );
    return { service, limiter };
  };
  const res = () => ({ setHeader: vi.fn() }) as unknown as Response;
  const code = () => encodeVerifyCode(new Uint8Array(randomBytes(16)));

  it('answers exactly the status and the registered name, and spends no miss (also once spent)', async () => {
    for (const spent of [0, 50]) {
      const { service, limiter } = make(
        { instituteName: 'Shapla High School', status: 'INSTITUTE_LEFT' },
        spent,
      );
      await expect(service.verify(code(), '203.0.113.7', res())).resolves.toStrictEqual({
        status: 'INSTITUTE_LEFT',
        institute: { name: 'Shapla High School' },
      });
      expect(limiter.hit).not.toHaveBeenCalled();
    }
  });

  it('a document answer is unchanged: VALID stays VALID, anything else is REVOKED', async () => {
    const row = {
      instituteName: 'Shapla High School',
      kind: 'TC',
      serialYear: 2026,
      serialNo: 12,
      studentNameBn: 'রাফি',
      studentNameEn: null,
      classLabelBn: null,
      classLabelEn: 'Class Six',
      issuedOn: '2026-03-15',
    };
    const valid = await make({ ...row, status: 'VALID' }).service.verify(code(), null, res());
    expect(valid).toStrictEqual({
      institute: { name: 'Shapla High School' },
      kind: 'TC',
      serial: expect.stringContaining('2026'),
      student: { nameBn: 'রাফি', nameEn: null },
      classAtIssue: { bn: null, en: 'Class Six' },
      issuedOn: '2026-03-15',
      status: 'VALID',
    });
    const revoked = await make({ ...row, status: 'REVOKED' }).service.verify(code(), null, res());
    expect(revoked).toMatchObject({ status: 'REVOKED', kind: 'TC' });
  });
});
