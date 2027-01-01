'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { scriptLoader, startCheck, type CheckState } from '@/lib/turnstile-check';

// Cloudflare Turnstile (decision P3-M): the public admission form and the sign-up pages (/start,
// self-serve step 6b) ask for one before each code request and each submit. Each page passes its
// own words for the stand-in's label; the loading and failed lines are `common`'s.

/** The token the test stand-in hands out (the API's fake verifier and Cloudflare's test keys). */
const DUMMY_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';
const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? '';
const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
/**
 * A script not there after this long shows "failed" with Try again; its load goes on, and a
 * widget appears as soon as it lands (lib/turnstile-check.ts).
 */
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

/** The page's head for the loader: one script element, taken out again when it fails. */
const loadScript = scriptLoader(
  {
    ready: () => Boolean(window.turnstile),
    insert: (src, onload, onerror) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = onload;
      s.onerror = onerror;
      document.head.append(s);
      return () => s.remove();
    },
  },
  SCRIPT,
);

export type { CheckState };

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
    const el = box.current;
    if (!SITE_KEY || !el) return;
    return startCheck({
      load: loadScript,
      render: () => {
        try {
          return window.turnstile!.render(el, {
            sitekey: SITE_KEY,
            action,
            callback: onToken,
            'expired-callback': () => onToken(''),
            'error-callback': () => onToken(''),
          });
        } catch (error) {
          // Whatever it left in the box goes: a new try starts from an empty one.
          el.replaceChildren();
          throw error;
        }
      },
      remove: (id) => window.turnstile?.remove(id),
      onState: setState,
      timeoutMs: SCRIPT_TIMEOUT_MS,
    });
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
