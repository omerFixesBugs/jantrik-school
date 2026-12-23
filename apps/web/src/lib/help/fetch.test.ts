import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchHelpPage } from './page';
import { fetchHelpRoutes } from './route-match';

// A response body nobody reads keeps its request open in Chromium: Playwright's `networkidle`
// never comes (the proxy run on #187, where the standalone server has no public/ and every
// index is a 404). So a failed answer's body is cancelled, never left unread.

/** A response whose body reports whether it was read to the end or cancelled. */
function answer(status: number, text: string) {
  const state = { read: false, cancelled: false };
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        controller.enqueue(bytes);
        controller.close();
        state.read = true;
      },
      cancel() {
        state.cancelled = true;
      },
      // Nothing is pulled until someone reads.
    },
    { highWaterMark: 0 },
  );
  return { response: new Response(body, { status }), state };
}

afterEach(() => vi.unstubAllGlobals());

describe('fetchHelpRoutes: any failure is an empty index, quietly', () => {
  it('a 404 (the not-found page): empty, and the body is cancelled', async () => {
    const { response, state } = answer(404, '<!DOCTYPE html><html>not found</html>');
    const fetch = vi.fn().mockResolvedValue(response);
    vi.stubGlobal('fetch', fetch);
    await expect(fetchHelpRoutes()).resolves.toEqual({});
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(state.cancelled || state.read).toBe(true);
  });

  it('a 500, no connection, not JSON, no routes: empty, never a rejection', async () => {
    for (const make of [
      () => Promise.resolve(answer(500, 'oops').response),
      () => Promise.reject(new TypeError('Failed to fetch')),
      () => Promise.resolve(answer(200, '<html>').response),
      () => Promise.resolve(answer(200, '{"routes":[]}').response),
      () => Promise.resolve(answer(200, 'null').response),
    ]) {
      vi.stubGlobal('fetch', vi.fn(make));
      await expect(fetchHelpRoutes()).resolves.toEqual({});
    }
  });

  it('the index', async () => {
    const { response } = answer(200, '{"routes":{"/students":"students","/students/import":null}}');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    await expect(fetchHelpRoutes()).resolves.toEqual({
      '/students': 'students',
      '/students/import': null,
    });
  });
});

describe('fetchHelpPage', () => {
  it('a 404: rejects (the sheet says so), and the body is cancelled', async () => {
    const { response, state } = answer(404, '<!DOCTYPE html><html>not found</html>');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    await expect(fetchHelpPage('students')).rejects.toThrow(/404/);
    expect(state.cancelled || state.read).toBe(true);
  });
});
