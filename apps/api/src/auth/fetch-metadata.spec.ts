import type { NextFunction, Request, Response } from 'express';
import { isFromAnotherSite, refuseCrossSite } from './fetch-metadata.js';

// Plan C, C6 (PC-5): /auth/* and /platform/* refuse what a browser marks as coming from another
// site. Under plan C every real browser call of ours is same-origin.

describe('isFromAnotherSite (Sec-Fetch-Site)', () => {
  it.each([
    ['cross-site', true],
    ['same-site', true],
    ['CROSS-SITE', true],
    [' same-site ', true],
    ['same-origin', false],
    ['none', false],
    [undefined, false],
    ['', false],
  ])('%s → %s', (value, refused) => {
    expect(isFromAnotherSite(value)).toBe(refused);
  });
});

describe('refuseCrossSite (the middleware)', () => {
  function run(secFetchSite: string | undefined) {
    const req = { get: (name: string) => (name === 'Sec-Fetch-Site' ? secFetchSite : undefined) };
    const res = { status: vi.fn(), json: vi.fn() };
    res.status.mockReturnValue(res);
    const next = vi.fn();
    refuseCrossSite(req as unknown as Request, res as unknown as Response, next as NextFunction);
    return { res, next };
  }

  it('answers 403 CROSS_SITE_REFUSED for another site, without going on', () => {
    for (const value of ['cross-site', 'same-site']) {
      const { res, next } = run(value);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ statusCode: 403, code: 'CROSS_SITE_REFUSED' }),
      );
      expect(next).not.toHaveBeenCalled();
    }
  });

  it('lets same-origin, a typed address (none) and clients without the header through', () => {
    for (const value of ['same-origin', 'none', undefined]) {
      const { res, next } = run(value);
      expect(next).toHaveBeenCalledOnce();
      expect(res.status).not.toHaveBeenCalled();
    }
  });
});
