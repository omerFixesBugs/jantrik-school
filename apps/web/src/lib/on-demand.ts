'use client';

import { useCallback, useState } from 'react';

/*
 * A part of a page that loads with plain import() when it is needed (docs/design.md → Performance
 * budget). Use it in place of next/dynamic for a part the page must survive without, such as the
 * marks sheet's import panel and office actions.
 *
 * next/dynamic is React.lazy. When a chunk fails to load (no connection, or a deploy replaced the
 * chunks while the page was open), it throws during render, and the root error page replaces the
 * whole screen. React.lazy also keeps the failure until a full reload.
 *
 * Here a failed load is only a rejected load(): the caller shows it inline, and the next load()
 * imports again. Turbopack forgets a chunk that failed, so the new import fetches it afresh.
 */

export interface OnDemand<T> {
  /** What the import gave, once a load has succeeded. */
  readonly value: T | undefined;
  /** Starts the import, or joins the one under way. Rejects if it cannot load. */
  load(): Promise<T>;
  /** load() ahead of need (pointer, focus, idle); a failure is silent, the user's tap shows it. */
  preload(): void;
}

export function onDemand<T>(importer: () => Promise<T>): OnDemand<T> {
  let value: T | undefined;
  let pending: Promise<T> | null = null;
  const load = (): Promise<T> => {
    if (value !== undefined) return Promise.resolve(value);
    pending ??= importer().then(
      (v) => {
        value = v;
        pending = null;
        return v;
      },
      (e: unknown) => {
        pending = null;
        throw e;
      },
    );
    return pending;
  };
  return {
    get value() {
      return value;
    },
    load,
    preload: () => void load().catch(() => undefined),
  };
}

export type OnDemandState = 'idle' | 'loading' | 'ready' | 'failed';

/** A part's state for a component: load() shows 'loading', then 'ready' or 'failed'. */
export function useOnDemand<T>(part: OnDemand<T>): {
  state: OnDemandState;
  value: T | undefined;
  load: () => void;
} {
  const [state, setState] = useState<OnDemandState>(() =>
    part.value === undefined ? 'idle' : 'ready',
  );
  const load = useCallback(() => {
    if (part.value !== undefined) {
      setState('ready');
      return;
    }
    setState('loading');
    part.load().then(
      () => setState('ready'),
      () => setState('failed'),
    );
  }, [part]);
  // A preload may have finished since: then it is ready, whatever the last load() said.
  return { state: part.value === undefined ? state : 'ready', value: part.value, load };
}

/** Runs `fn` once the browser is idle (after 2 s where it cannot tell); returns the cancel. */
export function whenIdle(fn: () => void): () => void {
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(fn, { timeout: 5000 });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(fn, 2000);
  return () => window.clearTimeout(id);
}
