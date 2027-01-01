'use client';

import { formatCount } from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import type { Locale } from '@/i18n/config';
import { useCountdown } from '@/lib/hooks';
import type { SignupProblem } from '@/lib/signup';

// The small parts the /start steps share (self-serve step 6b): a step's heading, which takes the
// focus when the step appears after another, and a problem's words.

/**
 * A step's heading. `focus`: the step replaced another, so the heading takes the focus (a screen
 * reader reads where the person now is); not on the page's first paint.
 */
export function StepHeading({
  focus,
  children,
  testId,
}: {
  focus: boolean;
  children: ReactNode;
  testId?: string;
}) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) ref.current?.focus();
  }, [focus]);
  return (
    <h2 ref={ref} tabIndex={-1} className="text-xl font-semibold outline-none" data-testid={testId}>
      {children}
    </h2>
  );
}

/**
 * An alert read out when it appears; nothing when there is no message. A step's one live line:
 * its fields point to it (`id`) and say nothing aloud themselves (review round 1, B13).
 */
export function StartAlert({
  message,
  tone = 'destructive',
  testId,
  id,
}: {
  message: string | null;
  tone?: 'destructive' | 'default';
  testId?: string;
  id?: string;
}) {
  return (
    <div aria-live={tone === 'destructive' ? 'assertive' : 'polite'}>
      {message && (
        <Alert variant={tone} data-testid={testId} id={id}>
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

/** The kinds of problem a step shows as a line (ends, fields and the expiry are handled apart). */
export type ShownProblem = Exclude<
  SignupProblem,
  { kind: 'end' } | { kind: 'fields' } | { kind: 'expired' } | { kind: 'unfinished' }
>;

/**
 * A step's problem: its words, with a live countdown for 429 (and `blocked` while it runs). A
 * local problem (a number to fix, the robot check not ticked) is words already.
 */
export function useStepProblem() {
  const t = useTranslations('signup');
  const tErr = useTranslations('errors');
  const locale = useLocale() as Locale;
  const [problem, setProblem] = useState<ShownProblem | string | null>(null);
  const [blockedUntil, setBlockedUntil] = useState<number | null>(null);
  const seconds = useCountdown(blockedUntil);

  const show = (p: ShownProblem | string | null) => {
    setProblem(p);
    setBlockedUntil(
      p && typeof p !== 'string' && p.kind === 'rateLimited'
        ? Date.now() + p.retryAfter * 1000
        : null,
    );
  };

  let message: string | null = null;
  if (typeof problem === 'string') message = problem;
  else if (problem) {
    switch (problem.kind) {
      case 'rateLimited':
        message =
          seconds > 0 ? tErr('rateLimited', { seconds: formatCount(seconds, locale) }) : null;
        break;
      case 'wrongCode':
        message = t('wrongCode');
        break;
      case 'phoneInvalid':
        message = tErr('invalidPhone');
        break;
      case 'robotFailed':
        message = t('robotFailed');
        break;
      case 'robotDown':
        message = t('robotDown');
        break;
      case 'rejected':
        message = t('rejected');
        break;
      case 'network':
        message = tErr('network');
        break;
      default:
        message = tErr('generic');
    }
  }
  return { message, show, blocked: seconds > 0 };
}
