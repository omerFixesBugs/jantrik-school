// Cloudflare Turnstile's script and one widget, without React or the DOM (components/turnstile.tsx
// gives them the page; turnstile-check.test.ts covers them). Review round 2 of 6b, S1 and S2.

/**
 * Where the check stands: `ready` once there is a box to tick (the stand-in at once), `loading`
 * while Cloudflare's script loads, `failed` when it could not, or not yet after a while (with a
 * button to try again). A page says "tick the box" only when it is `ready`.
 */
export type CheckState = 'loading' | 'ready' | 'failed';

/** The page's side: whether the API is there, and one script element in its head. */
export interface ScriptHost {
  ready: () => boolean;
  /** Inserts the script; returns how to take it out again. */
  insert: (src: string, onload: () => void, onerror: () => void) => () => void;
}

/**
 * Loads the script once: while a load is under way every caller shares it (the element is never
 * inserted twice). A load that fails, or that runs but defines no API (a captive portal's page,
 * a broken copy), is forgotten and its element taken out, so the next call loads it afresh. A
 * slow load is never given up here: only the check's own timer says "failed" meanwhile.
 */
export function scriptLoader(host: ScriptHost, src: string): () => Promise<void> {
  let pending: Promise<void> | null = null;
  return () => {
    if (host.ready()) return Promise.resolve();
    pending ??= new Promise<void>((resolve, reject) => {
      const fail = (why: string) => {
        pending = null;
        remove();
        reject(new Error(why));
      };
      const remove = host.insert(
        src,
        () => (host.ready() ? resolve() : fail('turnstile: no API')),
        () => fail('turnstile: not loaded'),
      );
    });
    return pending;
  };
}

/**
 * One check, from its start to its end (the returned function): `loading`, then `ready` with one
 * widget, or `failed` when the load fails, when the render throws, or after `timeoutMs` without
 * the script. A script that lands after that still renders (the person need not ask again); a
 * check ended first renders nothing, and its end removes its widget.
 */
export function startCheck(opts: {
  load: () => Promise<void>;
  /** Renders the widget and returns its id; throws when it cannot. */
  render: () => string;
  remove: (id: string) => void;
  onState: (state: CheckState) => void;
  timeoutMs: number;
}): () => void {
  let live = true;
  let id: string | null = null;
  opts.onState('loading');
  const timer = setTimeout(() => {
    if (live && id === null) opts.onState('failed');
  }, opts.timeoutMs);
  opts.load().then(
    () => {
      clearTimeout(timer);
      if (!live) return;
      try {
        id = opts.render();
        opts.onState('ready');
      } catch {
        opts.onState('failed');
      }
    },
    () => {
      clearTimeout(timer);
      if (live) opts.onState('failed');
    },
  );
  return () => {
    live = false;
    clearTimeout(timer);
    if (id !== null) opts.remove(id);
  };
}
