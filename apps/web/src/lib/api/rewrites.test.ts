import { readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { apiRewrites } from './rewrites';

// Plan C, C2: outside the production image, Next's rewrite sends /api/* to the API on this
// machine, as Caddy does in production. Never in the image: Caddy answers /api there.
describe('the /api rewrite (next.config.ts)', () => {
  it('development, Playwright and the perf builds: /api/* to the API on port 4000', () => {
    expect(apiRewrites({})).toEqual({
      beforeFiles: [{ source: '/api/:path*', destination: 'http://localhost:4000/:path*' }],
    });
  });

  it('JANTRIK_API_UPSTREAM names another API (the perf A/B serves two)', () => {
    for (const upstream of ['http://127.0.0.1:4100', 'http://127.0.0.1:4100/']) {
      expect(apiRewrites({ JANTRIK_API_UPSTREAM: upstream })).toEqual({
        beforeFiles: [{ source: '/api/:path*', destination: 'http://127.0.0.1:4100/:path*' }],
      });
    }
  });

  it.each(['localhost:4000', 'http://localhost:4000/api', 'ftp://localhost:4000', 'nope'])(
    'refuses an upstream that is not an http origin: %s',
    (upstream) => {
      expect(() => apiRewrites({ JANTRIK_API_UPSTREAM: upstream })).toThrow(/JANTRIK_API_UPSTREAM/);
    },
  );

  it('the production image (NEXT_OUTPUT=standalone): none, and refuses an upstream', () => {
    expect(apiRewrites({ NEXT_OUTPUT: 'standalone' })).toEqual([]);
    expect(() =>
      apiRewrites({ NEXT_OUTPUT: 'standalone', JANTRIK_API_UPSTREAM: 'http://localhost:4000' }),
    ).toThrow(/JANTRIK_API_UPSTREAM/);
  });

  it('the web app has no page or route handler under /api (Caddy sends that path to the API)', () => {
    const app = path.resolve(import.meta.dirname, '../../app');
    // Every first segment of an address; a route group `(name)` adds none, so look inside it.
    const first = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .flatMap((e) => (/^\(.*\)$/.test(e.name) ? first(path.join(dir, e.name)) : [e.name]));
    expect(first(app)).toContain('login');
    expect(first(app).map((s) => s.toLowerCase())).not.toContain('api');
  });
});
