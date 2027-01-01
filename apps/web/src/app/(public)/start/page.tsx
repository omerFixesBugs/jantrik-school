'use client';

import { formatCount, type SignupOptions, type SignupSubmitResponse } from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useReducer, useState, type ComponentProps } from 'react';
import { AlphabetStrip, Logo } from '@/components/brand';
import { BrandPanel } from '@/components/brand-panel';
import { LanguageToggle } from '@/components/language-toggle';
import type { StartForm } from '@/components/signup/start-form';
import { StartAlert, StepHeading } from '@/components/signup/start-kit';
import { CodeStep, PhoneStep, StartEndView } from '@/components/signup/start-steps';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { onDemand, useOnDemand, whenIdle } from '@/lib/on-demand';
import { START, startReducer, submitAnswer, type StartEvent } from '@/lib/signup';
import type { StartValues } from '@/lib/signup-form';
import { fetchSignupOptions } from '@/lib/signup-api';
import { cn } from '@/lib/utils';

// The public sign-up pages (self-serve step 6b, docs/plans/self-serve-saas.md → "Part 2 as
// built: the /start pages (6b)"): the phone, its code, the form, and the answer of 6a's submit.
// No session is restored here (SS-6b.8); the sign-up token lives in this page's memory only. The
// form's half (its code and lib/signup-form.ts) loads with its step, not on the first paint (B17).

/** The form: loaded when its step is reached (or ahead, once the code step is idle). */
const formPart = onDemand(() => import('@/components/signup/start-form'));

export default function StartPage() {
  return (
    <Suspense>
      <Start />
    </Suspense>
  );
}

function Start() {
  const t = useTranslations('signup');
  const tCommon = useTranslations('common');
  const tLogin = useTranslations('login');
  const locale = useLocale() as Locale;
  const router = useRouter();
  const { client } = useAuth();
  // `?type=` seeds the first values only (SS-20, SS-6b.3).
  const params = useSearchParams();
  const [typeParam] = useState(() => params.get('type'));

  const [options, setOptions] = useState<SignupOptions | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [state, dispatch] = useReducer(startReducer, START);
  // A step that replaced another takes the focus to its heading; the first paint does not.
  const [moved, setMoved] = useState(false);
  // The form's values, kept here across an expiry; null until the form first seeds them (from
  // the options and `?type=`). `typed`: the person has typed or picked something in it.
  const [values, setValues] = useState<StartValues | null>(null);
  const [typed, setTyped] = useState(false);
  const [done, setDone] = useState(false);
  const [phone, setPhone] = useState('');
  const [sentAt, setSentAt] = useState(0);

  const go = (event: StartEvent) => {
    setMoved(true);
    dispatch(event);
  };

  useEffect(() => {
    let live = true;
    fetchSignupOptions().then(
      (o) => {
        if (!live) return;
        setOptions(o);
        setLoadFailed(false);
      },
      () => live && setLoadFailed(true),
    );
    return () => {
      live = false;
    };
  }, [attempt]);

  /**
   * The Terms changed under the form (review round 1, A6): the options again, from the API. The
   * form holds its submit meanwhile, and after a failure until another try brings them (round 2,
   * N2): it never sends the old version.
   */
  const [termsReload, setTermsReload] = useState<'idle' | 'loading' | 'failed'>('idle');
  const reloadOptions = useCallback(() => {
    setTermsReload('loading');
    fetchSignupOptions(true).then(
      (o) => {
        setOptions(o);
        setTermsReload('idle');
      },
      () => setTermsReload('failed'),
    );
  }, []);

  const step = state.step;
  // Fetch the form's code while the person reads their SMS.
  useEffect(() => (step.step === 'code' ? whenIdle(formPart.preload) : undefined), [step.step]);

  // Leaving with the form typed in loses it: the browser asks first, until the sign-up ends
  // (review round 1, B16; SS-6b.17), and never over the closed line (round 2, N5).
  const guard = typed && !done && options?.open !== false && step.step !== 'end';
  useEffect(() => {
    if (!guard) return;
    const ask = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [guard]);

  const onValues = useCallback(
    (update: (v: StartValues | null) => StartValues, byHand: boolean) => {
      setValues(update);
      if (byHand) setTyped(true);
    },
    [],
  );

  const onAnswer = (answer: SignupSubmitResponse) => {
    const next = submitAnswer(answer);
    if (next.kind === 'end') return go({ type: 'end', end: next.end });
    // CREATED: the new owner is signed in (the API set the refresh cookie); on to the setup.
    setDone(true);
    if (answer.outcome === 'CREATED') client.acceptLogin(answer);
    router.replace(next.next);
  };

  const closed = options !== null && !options.open;
  const index = step.step === 'phone' ? 1 : step.step === 'code' ? 2 : step.step === 'form' ? 3 : 0;

  // The phone and code steps need no options: they show on the first paint (the server's HTML),
  // and the options arrive meanwhile. Closed (rare) replaces whatever step is on screen.
  let body;
  if (closed) body = <StartEndView end="closed" focus={false} />;
  else if (step.step === 'end') body = <StartEndView end={step.end} focus={moved} />;
  else if (step.step === 'phone') {
    body = (
      <PhoneStep
        phone={phone}
        onPhone={setPhone}
        notice={state.notice}
        focus={moved}
        onSent={(e164) => {
          setSentAt(Date.now());
          go({ type: 'codeSent', phone: e164 });
        }}
        onEnd={(end) => go({ type: 'end', end })}
      />
    );
  } else if (step.step === 'code') {
    body = (
      <CodeStep
        phone={step.phone}
        sentAt={sentAt}
        onVerified={(r) => go({ type: 'verified', ...r, now: Date.now() })}
        onChangePhone={() => go({ type: 'changePhone' })}
        onEnd={(end) => go({ type: 'end', end })}
      />
    );
  } else {
    body = (
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-1">
          <StepHeading focus={moved}>{t('formTitle')}</StepHeading>
          <p className="text-muted-foreground text-sm">{t('formText')}</p>
        </div>
        {state.notice === 'unfinished' && (
          <StartAlert message={t('unfinished')} tone="default" testId="start-unfinished" />
        )}
        {options ? (
          <FormStep
            options={options}
            type={typeParam}
            values={values}
            onValues={onValues}
            onTermsChanged={reloadOptions}
            termsReload={termsReload}
            token={step.token}
            ticket={step.ticket}
            expiresAt={step.expiresAt}
            onAnswer={onAnswer}
            onExpired={() => go({ type: 'expired' })}
            onUnfinished={() => dispatch({ type: 'unfinished' })}
            onEnd={(end) => go({ type: 'end', end })}
          />
        ) : loadFailed ? (
          <div className="flex flex-col items-start gap-3">
            <StartAlert message={t('loadFailed')} />
            <Button variant="outline" onClick={() => setAttempt((n) => n + 1)}>
              {tCommon('retry')}
            </Button>
          </div>
        ) : (
          <FormSkeleton />
        )}
      </div>
    );
  }

  return (
    <main className="bg-canvas grid min-h-svh flex-1 grid-cols-1 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
      <BrandPanel />
      <section className="flex min-w-0 flex-col">
        <div className="bg-linear-to-br from-hero-from to-hero-to text-hero-foreground flex items-center justify-between px-4 py-3 lg:bg-none lg:px-8 lg:py-6 lg:text-inherit">
          <Logo inverted className="lg:hidden" />
          <span className="hidden lg:block" />
          <span className="lg:hidden">
            <LanguageToggle onBrand />
          </span>
          <span className="hidden lg:block">
            <LanguageToggle />
          </span>
        </div>
        {/* Phone: a short brand band above the card. */}
        <div className="bg-linear-to-br from-hero-from to-hero-to text-hero-foreground flex flex-col gap-4 overflow-hidden px-4 pt-2 pb-14 lg:hidden">
          <p className="font-heading max-w-xs text-2xl leading-snug font-semibold">
            {tLogin('brandHeadline')}
          </p>
          <AlphabetStrip />
        </div>
        <div className="flex flex-1 flex-col items-center px-4 pb-10 lg:justify-center lg:px-8">
          <div
            className={cn(
              'bg-card relative z-10 -mt-8 w-full rounded-2xl border p-5 shadow-lg sm:p-8 lg:mt-0',
              step.step === 'form' && !closed ? 'max-w-2xl' : 'max-w-md',
            )}
          >
            <div className="mb-6 flex flex-col gap-1">
              <h1 className="text-2xl font-semibold">{t('title')}</h1>
              {/* "A few minutes, a free trial": not under an end (closed, sent, made, sign in). */}
              {!closed && step.step !== 'end' && (
                <p className="text-muted-foreground">{t('subtitle')}</p>
              )}
              {index > 0 && !closed && (
                <p className="text-primary-ink mt-2 text-sm font-medium" data-testid="start-step">
                  {t('stepOf', { n: formatCount(index, locale), total: formatCount(3, locale) })}
                </p>
              )}
            </div>
            {body}
          </div>
        </div>
      </section>
    </main>
  );
}

/** The form's step: its code loads now (a failure is shown here, with another try). */
function FormStep(props: ComponentProps<typeof StartForm>) {
  const t = useTranslations('signup');
  const tCommon = useTranslations('common');
  const part = useOnDemand(formPart);
  const { state, load } = part;
  useEffect(() => {
    if (state === 'idle') load();
  }, [state, load]);
  if (part.value) {
    const { StartForm } = part.value;
    return <StartForm {...props} />;
  }
  if (state === 'failed') {
    return (
      <div className="flex flex-col items-start gap-3">
        <StartAlert message={t('formFailed')} />
        <Button variant="outline" onClick={load}>
          {tCommon('retry')}
        </Button>
      </div>
    );
  }
  return <FormSkeleton />;
}

function FormSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true">
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}
