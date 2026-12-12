import { afterEach, describe, expect, it, vi } from 'vitest';
import { platformApi } from './platform-api';

// The API answers every write to /platform/* that is not JSON with 415 JSON_REQUIRED (docs/auth.md
// → Requests from other sites), body-less ones too (logout, an owner invitation's resend and
// cancel).

afterEach(() => vi.unstubAllGlobals());

function stubFetch(status: number) {
  const fetch = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(status === 204 ? null : '{}', { status }),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const header = (init: RequestInit, name: string) => new Headers(init.headers).get(name);

describe('platformApi', () => {
  it.each(['POST', 'PUT', 'PATCH', 'DELETE'] as const)(
    'a %s is JSON, with a body or without one',
    async (method) => {
      const fetch = stubFetch(204);
      await platformApi('/platform/auth/logout', { method });
      await platformApi('/platform/settings', { method, json: { smsCostPaisa: 30 } });
      const calls = fetch.mock.calls as [string, RequestInit][];
      const [url, bare] = calls[0]!;
      const withBody = calls[1]![1];
      expect(url).toBe('/api/platform/auth/logout');
      for (const init of [bare, withBody]) {
        expect(init.method).toBe(method);
        expect(init.credentials).toBe('include');
        expect(header(init, 'Content-Type')).toBe('application/json');
        expect(header(init, 'X-Jantrik-Client')).toBe('platform');
      }
      expect(bare.body).toBeUndefined();
      expect(withBody.body).toBe('{"smsCostPaisa":30}');
    },
  );

  it('a GET sends neither a body nor a Content-Type', async () => {
    const fetch = stubFetch(200);
    await platformApi('/platform/auth/me');
    const init = (fetch.mock.calls as [string, RequestInit][])[0]![1];
    expect(init.method).toBe('GET');
    expect(header(init, 'Content-Type')).toBeNull();
    expect(header(init, 'X-Jantrik-Client')).toBe('platform');
    expect(init.body).toBeUndefined();
  });
});
