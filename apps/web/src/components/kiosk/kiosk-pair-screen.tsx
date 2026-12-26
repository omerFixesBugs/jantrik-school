'use client';

import { useMutation } from '@tanstack/react-query';
import {
  formatCount,
  KIOSK_PAIR_ALPHABET,
  KIOSK_PAIR_CODE_LENGTH,
  normalizeKioskPairCode,
  type KioskPairResult,
} from '@jantrik/shared';
import { CircleAlertIcon, LinkIcon, ScanLineIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, useSyncExternalStore, type FormEvent } from 'react';
import { LanguageToggle } from '@/components/language-toggle';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSeparator,
  InputOTPSlot,
} from '@/components/ui/input-otp';
import { Label } from '@/components/ui/label';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useErrorMessage } from '@/lib/hooks';
import { kioskLoginApi } from '@/lib/kiosk/login-api';

/**
 * A code as the page keeps it: normalised (any case, hyphens and spaces, Bangla digits, I/L/O),
 * then only characters of the code's alphabet, at most its length.
 */
export function cleanKioskPairCode(input: string): string {
  return [...normalizeKioskPairCode(input)]
    .filter((c) => KIOSK_PAIR_ALPHABET.includes(c))
    .join('')
    .slice(0, KIOSK_PAIR_CODE_LENGTH);
}

/**
 * The code a link carries in its fragment (`/kiosk/pair#<code>`, the devices screen's link and
 * QR): a whole code, or null. The fragment never reaches a server.
 */
export function codeFromFragment(hash: string): string | null {
  let text = hash.replace(/^#/, '');
  try {
    text = decodeURIComponent(text);
  } catch {
    return null;
  }
  const code = cleanKioskPairCode(text);
  return code.length === KIOSK_PAIR_CODE_LENGTH ? code : null;
}

/** Whole minutes of a 429's wait (its body's retryAfter, in seconds), at least 1. */
const waitMinutes = (error: ApiError): number => {
  const seconds = Number((error.body as { retryAfter?: unknown } | null)?.retryAfter);
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds / 60) : 1;
};

const GROUPS = [0, 4, 8];

/**
 * The code the page was opened with (`#<code>`), read once on the client, the fragment then taken
 * out of the address bar and the history. Null on the server, without a fragment, and after a
 * pairing.
 */
let linkedCode: string | null | undefined;
const readLinkedCode = (): string | null => {
  if (linkedCode === undefined) {
    const { hash, pathname, search } = window.location;
    linkedCode = hash ? codeFromFragment(hash) : null;
    if (hash) window.history.replaceState(window.history.state, '', pathname + search);
  }
  return linkedCode;
};
const noSubscription = () => () => undefined;

/*
 * Pairing a tablet as a kiosk (phase 2 item 9c; docs/devices.md → Kiosk login): the 12-character
 * code an owner or admin made on the devices screen (Tablet logins → Pair a tablet), once, within
 * 10 minutes, typed in three groups of four or filled in by the link (or its QR). The tablet then
 * has its own login (a cookie only the kiosk's routes read) and opens the kiosk at /kiosk, without
 * anyone's account.
 */
export function KioskPairScreen() {
  const t = useTranslations('devices.kiosk.login');
  const locale = useLocale() as Locale;
  const describe = useErrorMessage();
  const router = useRouter();
  const linked = useSyncExternalStore(noSubscription, readLinkedCode, () => null);
  // What was typed; until then, the link's code.
  const [typed, setTyped] = useState<string | null>(null);
  const code = typed ?? linked ?? '';
  const fromLink = typed === null && linked !== null;
  const pair = useMutation({
    mutationFn: (value: string) =>
      kioskLoginApi.api<KioskPairResult>('/kiosk/pair', { method: 'POST', json: { code: value } }),
    onSuccess: () => {
      linkedCode = null;
      router.replace('/kiosk');
    },
  });

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (code.length !== KIOSK_PAIR_CODE_LENGTH || pair.isPending) return;
    pair.mutate(code);
  };
  const error = pair.error;
  const message = !error
    ? null
    : !(error instanceof ApiError)
      ? describe(error)
      : error.code === 'KIOSK_PAIR_CODE_WRONG'
        ? t('wrongCode')
        : error.code === 'KIOSK_PAIR_REFUSED'
          ? t('refused')
          : error.code === 'KIOSK_PAIR_WAIT'
            ? t('wait', { minutes: formatCount(waitMinutes(error), locale) })
            : describe(error);
  return (
    <main className="flex min-h-svh flex-1 flex-col items-center justify-center gap-4 p-4 sm:p-6">
      <form
        onSubmit={submit}
        data-slot="card"
        className="bg-card rounded-card shadow-card flex w-full max-w-xl flex-col items-center gap-5 border p-5 text-center sm:p-8"
        data-testid="kiosk-pair"
      >
        <span className="bg-primary-soft text-primary-ink flex size-16 items-center justify-center rounded-2xl">
          <ScanLineIcon aria-hidden className="size-8" />
        </span>
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold">{t('title')}</h1>
          <p className="text-muted-foreground">{t('text')}</p>
        </div>
        <div className="flex flex-col items-center gap-2">
          <Label htmlFor="kiosk-pair-code">{t('code')}</Label>
          <InputOTP
            id="kiosk-pair-code"
            maxLength={KIOSK_PAIR_CODE_LENGTH}
            pattern="^[0-9A-Za-z০-৯]*$"
            pasteTransformer={cleanKioskPairCode}
            inputMode="text"
            autoCapitalize="characters"
            autoComplete="one-time-code"
            autoFocus
            value={code}
            onChange={(v) => {
              setTyped(cleanKioskPairCode(v));
              pair.reset();
            }}
            containerClassName="flex-wrap justify-center gap-y-2"
            data-testid="kiosk-pair-code"
          >
            {GROUPS.map((start, g) => (
              <div key={start} className="flex items-center" dir="ltr">
                {g > 0 && <InputOTPSeparator />}
                <InputOTPGroup>
                  {[0, 1, 2, 3].map((i) => (
                    <InputOTPSlot
                      key={i}
                      index={start + i}
                      className="size-10 font-mono text-lg sm:size-12 sm:text-xl"
                    />
                  ))}
                </InputOTPGroup>
              </div>
            ))}
          </InputOTP>
          {fromLink && (
            <p className="text-muted-foreground text-sm" data-testid="kiosk-pair-from-link">
              {t('fromLink')}
            </p>
          )}
        </div>
        {message && (
          <Alert variant="destructive" className="text-start" data-testid="kiosk-pair-error">
            <CircleAlertIcon aria-hidden />
            <AlertDescription>{message}</AlertDescription>
          </Alert>
        )}
        <Button
          type="submit"
          size="lg"
          className="h-12 w-full"
          disabled={pair.isPending || code.length !== KIOSK_PAIR_CODE_LENGTH}
          data-testid="kiosk-pair-submit"
        >
          <LinkIcon aria-hidden />
          {t('pairButton')}
        </Button>
      </form>
      <LanguageToggle />
    </main>
  );
}
