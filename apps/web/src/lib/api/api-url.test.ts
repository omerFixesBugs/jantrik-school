import { describe, expect, it } from 'vitest';
import { API_URL, apiAddress } from './api-url';
import { API_URL as AUTH_API_URL } from '../auth/auth-client';

// Plan C, C1: the browser reaches the API on the page's own origin, under /api (PC-1). One
// relative address serves app., platform., a phone on the LAN and the development server.
describe('the API address', () => {
  it('is /api, relative, with no build setting', () => {
    expect(API_URL).toBe('/api');
    expect(AUTH_API_URL).toBe('/api');
  });

  it("puts an API path (the export's one-time link) under /api, on the page's origin", () => {
    expect(apiAddress('/institute/exports/e1/download?token=abc')).toBe(
      '/api/institute/exports/e1/download?token=abc',
    );
  });

  it.each(['https://evil.example/x', 'evil.example/x', '//evil.example/x', ''])(
    'refuses %j: only a path of the API',
    (path) => {
      expect(() => apiAddress(path)).toThrow();
    },
  );
});
