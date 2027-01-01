'use client';

import { formatBdPhone, normalizeBdPhone, toAsciiDigits } from '@jantrik/shared';
import { CheckCircle2Icon, InfoIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useCallback, useId, useState, type FormEvent } from 'react';
import {
  StartAlert,
  StepHeading,
  useStepProblem,
  type ShownProblem,
} from '@/components/signup/start-kit';
import { Turnstile } from '@/components/turnstile';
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
// code, and the ends, where nothing more is asked.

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
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const { message, show, blocked } = useStepProblem();
  const onRobot = useCallback((token: string) => setRobot(token), []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const e164 = normalizeBdPhone(phone);
    setInvalid(!e164);
    if (!e164) return show(tErr('invalidPhone'));
    setRobotShown(true);
    if (!robot) return show(t('robotNeeded'));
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
          id={`${id}-phone`}
          name="phone"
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
          aria-describedby={`${id}-phone-hint`}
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
          resetKey={robotKey}
          label={t('robotCheck')}
        />
      )}
      <StartAlert message={message} />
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
  const id = useId();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const { message, show, blocked } = useStepProblem();
  const resendIn = useCountdown(sentAt + RESEND_AFTER_MS);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code)) return show(tErr('invalidCode'));
    setBusy(true);
    show(null);
    try {
      onVerified(await verifySignupCode({ phone, code }));
    } catch (err) {
      const p = signupProblem(err);
      if (p.kind === 'end') onEnd(p.end);
      else show(p as ShownProblem);
      setCode('');
      setBusy(false);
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
          id={`${id}-code`}
          maxLength={6}
          value={code}
          // Bangla digits from a Bangla keyboard are taken; kept in ASCII.
          pattern="^[0-9০-৯]*$"
          onChange={(value) => setCode(toAsciiDigits(value))}
          inputMode="numeric"
          autoComplete="one-time-code"
          aria-invalid={message ? true : undefined}
          data-testid="start-code-input"
        >
          <InputOTPGroup>
            {Array.from({ length: 6 }, (_, i) => (
              <InputOTPSlot key={i} index={i} />
            ))}
          </InputOTPGroup>
        </InputOTP>
      </div>
      <StartAlert message={message} />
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
            {t('sendAgainIn', { seconds: resendIn })}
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
