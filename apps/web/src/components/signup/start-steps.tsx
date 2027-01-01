'use client';

import { formatBdPhone, formatCount, normalizeBdPhone, toAsciiDigits } from '@jantrik/shared';
import { CheckCircle2Icon, InfoIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  StartAlert,
  StepHeading,
  useStepProblem,
  type ShownProblem,
} from '@/components/signup/start-kit';
import { Turnstile, type CheckState } from '@/components/turnstile';
import { Button, ButtonLink } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/components/ui/input-otp';
import { Label } from '@/components/ui/label';
import type { Locale } from '@/i18n/config';
import { useCountdown } from '@/lib/hooks';
import { signupProblem, type StartEnd, type StartNotice } from '@/lib/signup';
import { requestSignupCode, verifySignupCode } from '@/lib/signup-api';
import type { SignupVerifyResponse } from '@jantrik/shared';

// The /start steps before the form (self-serve step 6b): the phone with the robot check, the
// code, and the ends, where nothing more is asked. Neither input has a `name`: a form sent before
// the page's script runs can never put a number or a code in the address (review round 1, B12).

/**
 * After a refusal the field takes the focus back, once the problem is on screen (its words are
 * what the field now points to): bump the returned counter to ask.
 */
function useFocusAfter(target: { current: HTMLElement | null }) {
  const [ask, setAsk] = useState(0);
  useEffect(() => {
    if (ask > 0) target.current?.focus();
  }, [ask, target]);
  return () => setAsk((n) => n + 1);
}

/** How long before a new code may be asked for (the login page's wait). */
const RESEND_AFTER_MS = 60_000;

/**
 * The phone, the robot check (`signup-otp`) and "Send code". The check (and Cloudflare's script,
 * where a site key is set) loads once the person reaches the number field, not on the first paint.
 */
export function PhoneStep({
  phone,
  onPhone,
  notice,
  focus,
  onSent,
  onEnd,
}: {
  phone: string;
  onPhone: (value: string) => void;
  notice: StartNotice;
  focus: boolean;
  onSent: (e164: string) => void;
  onEnd: (end: StartEnd) => void;
}) {
  const t = useTranslations('signup');
  const tErr = useTranslations('errors');
  const locale = useLocale() as Locale;
  const id = useId();
  const [robot, setRobot] = useState('');
  const [robotKey, setRobotKey] = useState(0);
  const [robotShown, setRobotShown] = useState(notice !== null || phone !== '');
  const [robotState, setRobotState] = useState<CheckState>('loading');
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const { message, show, blocked } = useStepProblem();
  const onRobot = useCallback((token: string) => setRobot(token), []);
  const input = useRef<HTMLInputElement>(null);
  const focusField = useFocusAfter(input);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const e164 = normalizeBdPhone(phone);
    setInvalid(!e164);
    if (!e164) {
      show(tErr('invalidPhone'));
      return focusField();
    }
    setRobotShown(true);
    // No token, nothing sent; "tick the box" only once there is one (the check's own line says
    // it is loading, or could not load).
    if (!robot) return show(robotShown && robotState === 'ready' ? t('robotNeeded') : null);
    setBusy(true);
    show(null);
    try {
      await requestSignupCode({ phone: e164, turnstileToken: robot, locale });
      onSent(e164);
    } catch (err) {
      const p = signupProblem(err);
      if (p.kind === 'end') onEnd(p.end);
      else {
        setInvalid(p.kind === 'phoneInvalid');
        show(p as ShownProblem);
        focusField();
      }
    } finally {
      // A token is single use: a new check for the next try.
      setRobot('');
      setRobotKey((k) => k + 1);
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate data-testid="start-phone">
      <div className="flex flex-col gap-1">
        <StepHeading focus={focus}>{t('phoneTitle')}</StepHeading>
        <p className="text-muted-foreground text-sm">{t('phoneText')}</p>
      </div>
      {notice === 'expired' && (
        <StartAlert message={t('expired')} tone="default" testId="start-expired" />
      )}
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-phone`}>{t('phone')}</Label>
        <Input
          ref={input}
          id={`${id}-phone`}
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          placeholder="01XXXXXXXXX"
          className="tabular-nums"
          dir="ltr"
          value={phone}
          onChange={(e) => onPhone(e.target.value)}
          onFocus={() => setRobotShown(true)}
          aria-invalid={invalid || undefined}
          aria-describedby={message ? `${id}-phone-hint ${id}-problem` : `${id}-phone-hint`}
          required
        />
        <p id={`${id}-phone-hint`} className="text-muted-foreground text-sm">
          {t('phoneHint')}
        </p>
      </div>
      {robotShown && (
        <Turnstile
          action="signup-otp"
          onToken={onRobot}
          onState={setRobotState}
          resetKey={robotKey}
          label={t('robotCheck')}
        />
      )}
      <StartAlert message={message} id={`${id}-problem`} />
      <Button type="submit" size="lg" disabled={busy || blocked} data-testid="start-send-code">
        {busy ? t('sending') : t('sendCode')}
      </Button>
      <p className="text-muted-foreground text-sm">
        {t('haveAccount')}{' '}
        <Link href="/login" className="text-primary-ink font-medium underline underline-offset-4">
          {t('signIn')}
        </Link>
      </p>
    </form>
  );
}

/** The 6-digit code → the sign-up token and the form's ticket. */
export function CodeStep({
  phone,
  sentAt,
  onVerified,
  onChangePhone,
  onEnd,
}: {
  phone: string;
  sentAt: number;
  onVerified: (answer: SignupVerifyResponse) => void;
  onChangePhone: () => void;
  onEnd: (end: StartEnd) => void;
}) {
  const t = useTranslations('signup');
  const tErr = useTranslations('errors');
  const locale = useLocale() as Locale;
  const id = useId();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const { message, show, blocked } = useStepProblem();
  const resendIn = useCountdown(sentAt + RESEND_AFTER_MS);
  const input = useRef<HTMLInputElement>(null);
  const focusField = useFocusAfter(input);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code)) {
      show(tErr('invalidCode'));
      return focusField();
    }
    setBusy(true);
    show(null);
    try {
      onVerified(await verifySignupCode({ phone, code }));
    } catch (err) {
      const p = signupProblem(err);
      if (p.kind === 'end') return onEnd(p.end);
      show(p as ShownProblem);
      setCode('');
      setBusy(false);
      focusField();
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate data-testid="start-code">
      <div className="flex flex-col gap-1">
        <StepHeading focus>{t('codeTitle')}</StepHeading>
        <p className="text-muted-foreground text-sm" aria-live="polite">
          {t('codeSentTo', { phone: formatBdPhone(phone) })}
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-code`}>{t('code')}</Label>
        <InputOTP
          ref={input}
          id={`${id}-code`}
          maxLength={6}
          value={code}
          // Bangla digits from a Bangla keyboard are taken; kept in ASCII.
          pattern="^[0-9০-৯]*$"
          onChange={(value) => setCode(toAsciiDigits(value))}
          inputMode="numeric"
          autoComplete="one-time-code"
          aria-invalid={message ? true : undefined}
          aria-describedby={message ? `${id}-problem` : undefined}
          data-testid="start-code-input"
        >
          <InputOTPGroup>
            {Array.from({ length: 6 }, (_, i) => (
              <InputOTPSlot key={i} index={i} />
            ))}
          </InputOTPGroup>
        </InputOTP>
      </div>
      <StartAlert message={message} id={`${id}-problem`} />
      <Button
        type="submit"
        size="lg"
        disabled={busy || blocked || code.length !== 6}
        data-testid="start-verify"
      >
        {busy ? t('verifying') : t('verify')}
      </Button>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <Button type="button" variant="link" className="px-0" onClick={onChangePhone}>
          {t('changePhone')}
        </Button>
        {resendIn > 0 ? (
          <span className="text-muted-foreground" aria-live="polite">
            {t('sendAgainIn', { seconds: formatCount(resendIn, locale) })}
          </span>
        ) : (
          <Button type="button" variant="link" className="px-0" onClick={onChangePhone}>
            {t('sendAgain')}
          </Button>
        )}
      </div>
    </form>
  );
}

const ENDS: Record<StartEnd, { title: string; text: string; signIn: boolean; done: boolean }> = {
  closed: { title: 'closedTitle', text: 'closedText', signIn: false, done: false },
  signInInstead: {
    title: 'signInInsteadTitle',
    text: 'signInInsteadText',
    signIn: true,
    done: false,
  },
  createdSignIn: {
    title: 'createdSignInTitle',
    text: 'createdSignInText',
    signIn: true,
    done: true,
  },
  pending: { title: 'pendingTitle', text: 'pendingText', signIn: false, done: true },
};

/** Where a sign-up ends on this page: one message, and Sign in where that is the way on. */
export function StartEndView({ end, focus }: { end: StartEnd; focus: boolean }) {
  const t = useTranslations('signup');
  const { title, text, signIn, done } = ENDS[end];
  const Icon = done ? CheckCircle2Icon : InfoIcon;
  return (
    <div className="flex flex-col items-start gap-3" data-testid={`start-end-${end}`}>
      <Icon aria-hidden className={done ? 'text-success size-10' : 'text-info size-10'} />
      <StepHeading focus={focus}>{t(title)}</StepHeading>
      <p>{t(text)}</p>
      {signIn && (
        <ButtonLink href="/login" size="lg" className="mt-2" data-testid="start-sign-in">
          {t('signIn')}
        </ButtonLink>
      )}
    </div>
  );
}
