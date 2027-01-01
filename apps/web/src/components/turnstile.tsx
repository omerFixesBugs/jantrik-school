'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';

// Cloudflare Turnstile (decision P3-M): the public admission form and the sign-up pages (/start,
// self-serve step 6b) ask for one before each code request and each submit. Each page passes its
// own words for the stand-in's label; the loading and failed lines are `common`'s.

/** The token the test stand-in hands out (the API's fake verifier and Cloudflare's test keys). */
const DUMMY_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';
const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? '';
const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
/** A script still not there after this long is as good as failed: the person may try again. */
const SCRIPT_TIMEOUT_MS = 20_000;

interface TurnstileApi {
  render: (
    el: HTMLElement,
    opts: {
      sitekey: string;
      action: string;
      callback: (token: string) => void;
      'expired-callback': () => void;
      'error-callback': () => void;
    },
  ) => string;
  remove: (id: string) => void;
}
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<void> | null = null;
/**
 * Loads Cloudflare's script once, only when a check is shown (never on the first paint). A
 * failure or a timeout forgets the try, so the next one loads it again.
 */
function loadScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    const fail = () => {
      window.clearTimeout(timer);
      loading = null;
      s.remove();
      reject(new Error('turnstile'));
    };
    const timer = window.setTimeout(fail, SCRIPT_TIMEOUT_MS);
    s.src = SCRIPT;
    s.async = true;
    s.onload = () => {
      window.clearTimeout(timer);
      resolve();
    };
    s.onerror = fail;
    document.head.append(s);
  });
  return loading;
}

/**
 * Where the check stands: `ready` once there is a box to tick (the stand-in at once), `loading`
 * while Cloudflare's script loads, `failed` when it could not (with a button to try again).
 * A page says "tick the box" only when it is `ready` (review round 1, B10).
 */
export type CheckState = 'loading' | 'ready' | 'failed';

/**
 * Cloudflare Turnstile (decision P3-M). Each code request and each submit needs a fresh token:
 * no token, nothing is sent. Without a site key (CI, the e2e suite) a plain "I am not a robot"
 * box stands in; only the API's fake verifier accepts its token.
 */
export function Turnstile({
  action,
  onToken,
  onState,
  resetKey,
  label,
}: {
  action: 'admission-otp' | 'admission-submit' | 'signup-otp' | 'signup-submit';
  onToken: (token: string) => void;
  /** Told each change of the check's state (the stand-in: `ready` when it appears). */
  onState?: (state: CheckState) => void;
  /** Change it to get a new widget (a token is single use). */
  resetKey: number;
  /** The stand-in's words ("I am not a robot"). */
  label: string;
}) {
  const t = useTranslations('common');
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<CheckState>(SITE_KEY ? 'loading' : 'ready');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    onState?.(state);
  }, [state, onState]);

  useEffect(() => {
    if (!SITE_KEY || !box.current) return;
    let id: string | null = null;
    let live = true;
    setState('loading');
    loadScript().then(
      () => {
        if (!live || !box.current || !window.turnstile) return;
        id = window.turnstile.render(box.current, {
          sitekey: SITE_KEY,
          action,
          callback: onToken,
          'expired-callback': () => onToken(''),
          'error-callback': () => onToken(''),
        });
        setState('ready');
      },
      () => {
        if (live) setState('failed');
      },
    );
    return () => {
      live = false;
      if (id) window.turnstile?.remove(id);
    };
  }, [action, onToken, resetKey, attempt]);

  if (!SITE_KEY) {
    return (
      <label className="flex min-h-11 items-center gap-3 rounded-md border px-3 text-sm">
        <input
          key={resetKey}
          type="checkbox"
          className="accent-primary size-5"
          onChange={(e) => onToken(e.target.checked ? DUMMY_TOKEN : '')}
          data-testid="turnstile-standin"
        />
        {label}
      </label>
    );
  }
  return (
    <div className="flex flex-col gap-2" data-check={state}>
      <div ref={box} className={state === 'ready' ? 'min-h-16' : undefined} />
      <div aria-live="polite">
        {state === 'loading' && (
          <p className="text-muted-foreground flex min-h-11 items-center text-sm" role="status">
            {t('checkLoading')}
          </p>
        )}
        {state === 'failed' && (
          <div className="flex flex-col items-start gap-2">
            <p className="text-destructive text-sm">{t('checkFailed')}</p>
            <Button type="button" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
              {t('retry')}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
