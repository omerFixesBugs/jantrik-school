import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scriptLoader, startCheck, type CheckState, type ScriptHost } from './turnstile-check';

// Cloudflare Turnstile's script and one widget (components/turnstile.tsx; review round 2 of 6b,
// S1 and S2): a script that answers without the API fails (and is loaded afresh next time); a
// slow script shows "failed" after 20 s but is never inserted twice, and a Try again renders as
// soon as it lands; a render that throws fails; never two widgets.

/** A page's <head>: the scripts inserted, each loaded or failed by the test. */
function fakeHost() {
  const scripts: { src: string; load: () => void; fail: () => void; removed: boolean }[] = [];
  let api = false;
  const host: ScriptHost = {
    ready: () => api,
    insert: (src, onload, onerror) => {
      const s = { src, load: onload, fail: onerror, removed: false };
      scripts.push(s);
      return () => {
        s.removed = true;
      };
    },
  };
  return {
    host,
    scripts,
    /** The script runs and defines the API (or not), then its load event. */
    land: (i: number, defines = true) => {
      if (defines) api = true;
      scripts[i]!.load();
    },
    live: () => scripts.filter((s) => !s.removed).length,
  };
}

describe('the script', () => {
  it('is inserted once while it loads, then taken as loaded', async () => {
    const h = fakeHost();
    const load = scriptLoader(h.host, 'api.js');
    const a = load();
    const b = load();
    expect(h.scripts).toHaveLength(1);
    h.land(0);
    await Promise.all([a, b]);
    await load();
    expect(h.scripts).toHaveLength(1);
  });

  it('a load that defines no API fails and is forgotten: the next try loads it afresh (S1)', async () => {
    const h = fakeHost();
    const load = scriptLoader(h.host, 'api.js');
    const first = load();
    h.land(0, false);
    await expect(first).rejects.toThrow();
    expect(h.live()).toBe(0);
    void load();
    expect(h.scripts).toHaveLength(2);
    expect(h.live()).toBe(1);
  });

  it('an error forgets the load and its element: the next try loads it afresh', async () => {
    const h = fakeHost();
    const load = scriptLoader(h.host, 'api.js');
    const first = load();
    h.scripts[0]!.fail();
    await expect(first).rejects.toThrow();
    expect(h.live()).toBe(0);
    void load();
    expect(h.scripts).toHaveLength(2);
  });
});

describe('one check', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const widgets = () => {
    const on = new Set<string>();
    let n = 0;
    return {
      on,
      render: () => {
        n += 1;
        on.add(`w${n}`);
        return `w${n}`;
      },
      remove: (id: string) => on.delete(id),
    };
  };

  it('loading, then ready with one widget; its end removes it', async () => {
    const h = fakeHost();
    const w = widgets();
    const states: CheckState[] = [];
    const stop = startCheck({
      load: scriptLoader(h.host, 'api.js'),
      render: w.render,
      remove: w.remove,
      onState: (s) => states.push(s),
      timeoutMs: 20_000,
    });
    h.land(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(states).toEqual(['loading', 'ready']);
    expect(w.on.size).toBe(1);
    stop();
    expect(w.on.size).toBe(0);
  });

  it('a render that throws is a failure, not a lasting "loading" (S1)', async () => {
    const h = fakeHost();
    const states: CheckState[] = [];
    startCheck({
      load: scriptLoader(h.host, 'api.js'),
      render: () => {
        throw new Error('bad sitekey');
      },
      remove: () => undefined,
      onState: (s) => states.push(s),
      timeoutMs: 20_000,
    });
    h.land(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(states).toEqual(['loading', 'failed']);
  });

  it('a script that defines no API fails at once, not after 20 s (S1)', async () => {
    const h = fakeHost();
    const states: CheckState[] = [];
    startCheck({
      load: scriptLoader(h.host, 'api.js'),
      render: () => 'w',
      remove: () => undefined,
      onState: (s) => states.push(s),
      timeoutMs: 20_000,
    });
    h.land(0, false);
    await vi.advanceTimersByTimeAsync(0);
    expect(states).toEqual(['loading', 'failed']);
  });

  it('slow: failed after 20 s; Try again joins the same load, renders when it lands, once (S2)', async () => {
    const h = fakeHost();
    const w = widgets();
    const load = scriptLoader(h.host, 'api.js');
    const first: CheckState[] = [];
    const stopFirst = startCheck({
      load,
      render: w.render,
      remove: w.remove,
      onState: (s) => first.push(s),
      timeoutMs: 20_000,
    });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(first).toEqual(['loading', 'failed']);
    // The download goes on: nothing removed, nothing forgotten.
    expect(h.live()).toBe(1);

    // Try again: the first check ends, a second starts on the same load.
    stopFirst();
    const second: CheckState[] = [];
    startCheck({
      load,
      render: w.render,
      remove: w.remove,
      onState: (s) => second.push(s),
      timeoutMs: 20_000,
    });
    expect(h.scripts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(6_000);
    h.land(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(second).toEqual(['loading', 'ready']);
    expect(first).toEqual(['loading', 'failed']);
    expect(w.on.size).toBe(1);
    expect(h.scripts).toHaveLength(1);
  });

  it('slow, and no Try again: the late script still renders the one widget', async () => {
    const h = fakeHost();
    const w = widgets();
    const states: CheckState[] = [];
    startCheck({
      load: scriptLoader(h.host, 'api.js'),
      render: w.render,
      remove: w.remove,
      onState: (s) => states.push(s),
      timeoutMs: 20_000,
    });
    await vi.advanceTimersByTimeAsync(26_000);
    h.land(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(states).toEqual(['loading', 'failed', 'ready']);
    expect(w.on.size).toBe(1);
  });

  it('a check ended before its script lands renders nothing', async () => {
    const h = fakeHost();
    const w = widgets();
    const stop = startCheck({
      load: scriptLoader(h.host, 'api.js'),
      render: w.render,
      remove: w.remove,
      onState: () => undefined,
      timeoutMs: 20_000,
    });
    stop();
    h.land(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(w.on.size).toBe(0);
  });
});
