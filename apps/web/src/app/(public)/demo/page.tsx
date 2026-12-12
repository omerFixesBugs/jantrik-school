'use client';

import {
  formatBdPhone,
  normalizeBdPhone,
  type DemoAccount,
  type DemoInboxMessage,
  type DemoInfo,
  type DemoInstituteKey,
} from '@jantrik/shared';
import { useQuery } from '@tanstack/react-query';
import { InboxIcon, KeyRoundIcon, MessageSquareTextIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Logo } from '@/components/brand';
import { LanguageToggle } from '@/components/language-toggle';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { LOCALE_COOKIE, type Locale } from '@/i18n/config';
import { NetworkError, toApiError } from '@/lib/api/errors';
import { API_URL, type Session } from '@/lib/auth/auth-client';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage } from '@/lib/hooks';

const INSTITUTES: DemoInstituteKey[] = ['shapla', 'alo', 'qawmi', 'aliya'];
const CODE_WAIT_MS = 20_000;

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, { cache: 'no-store' }).catch(() => {
    throw new NetworkError();
  });
  if (!res.ok) throw await toApiError(res);
  return (await res.json()) as T;
}

/** The signed-in person's language, as the sign-in page keeps it. */
function saveLocale(locale: string): void {
  document.cookie = `${LOCALE_COOKIE}=${locale}; Path=/; Max-Age=31536000; SameSite=Lax`;
}

/** A sign-in code in an SMS text: "…code is 123456…" or "…কোড: 123456…" (auth's OTP texts). */
const CODE_IN_TEXT = /(?:code|কোড)\D{0,4}(\d{6})(?!\d)/i;

const inboxOf = (phone: string) =>
  getJson<DemoInboxMessage[]>(`/public/demo/inbox?phone=${encodeURIComponent(phone)}`);
const messageKey = (m: DemoInboxMessage) => `${m.at}|${m.text}`;

/**
 * Ask for a sign-in code, then read it from the demo inbox (the code goes through the queue, so it
 * takes a moment): the first new message carrying a code. What the inbox held before the request is
 * ignored, so neither the browser's clock nor an older code matters. Null after 20 seconds.
 */
async function waitForCode(phone: string, onAsked: () => void): Promise<string | null> {
  const before = new Set((await inboxOf(phone)).map(messageKey));
  const askedAt = Date.now();
  const res = await fetch(`${API_URL}/auth/otp/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone }),
  }).catch(() => {
    throw new NetworkError();
  });
  if (!res.ok) throw await toApiError(res);
  onAsked();
  while (Date.now() - askedAt < CODE_WAIT_MS) {
    await new Promise((r) => setTimeout(r, 1000));
    // Newest first: the first new message with a code is the one just asked for.
    for (const m of await inboxOf(phone)) {
      if (before.has(messageKey(m))) continue;
      const code = CODE_IN_TEXT.exec(m.text)?.[1];
      if (code) return code;
    }
  }
  return null;
}

/**
 * The demo server's "Try Jantrik" page (docs/deploy-demo.md): one tap signs in as a seeded person
 * through the ordinary sign-in (the public demo password, or a code read from the demo inbox).
 */
export default function DemoPage() {
  const t = useTranslations('demo');
  const tRoles = useTranslations('roles');
  const describe = useErrorMessage();
  const router = useRouter();
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const info = useQuery({
    queryKey: ['demo-info'],
    queryFn: () => getJson<DemoInfo>('/public/demo'),
  });

  const finish = (s: Session) => {
    if (s.user.locale !== locale) saveLocale(s.user.locale);
    router.replace(s.tenant ? '/dashboard' : '/select-institute');
    router.refresh();
  };

  const signIn = async (account: DemoAccount) => {
    const phone = normalizeBdPhone(account.phone);
    if (!phone || !info.data) return;
    setBusy(account.phone);
    setError(null);
    setStatus(t('signingIn'));
    try {
      if (account.method === 'password') {
        finish(
          await client.login('/auth/login', { identifier: phone, password: info.data.password }),
        );
        return;
      }
      const code = await waitForCode(phone, () => setStatus(t('waitingCode')));
      if (!code) {
        setError(t('codeMissing'));
        return;
      }
      finish(await client.login('/auth/otp/verify', { phone, code }));
    } catch (e) {
      setError(describe(e));
    } finally {
      setBusy(null);
      setStatus(null);
    }
  };

  return (
    <main className="bg-canvas flex min-h-svh flex-1 flex-col">
      <div className="bg-linear-to-br from-hero-from to-hero-to text-hero-foreground">
        <div className="mx-auto flex w-full max-w-5xl items-center justify-between px-4 py-3 sm:px-6">
          <Logo inverted />
          <LanguageToggle onBrand />
        </div>
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-2 px-4 pt-2 pb-8 sm:px-6">
          <h1 className="font-heading text-2xl font-semibold sm:text-3xl">{t('title')}</h1>
          <p className="max-w-2xl opacity-90">{t('subtitle')}</p>
        </div>
      </div>
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-4 py-6 sm:px-6">
        <p className="text-muted-foreground text-sm">{t('note')}</p>
        <div aria-live="polite" className="flex flex-col gap-2">
          {status && <p className="text-sm">{status}</p>}
          {error && (
            <Alert variant="destructive">
              <AlertDescription className="flex flex-wrap items-center gap-2">
                {error}
                <Link href="/demo/inbox" className="text-link underline-offset-4 hover:underline">
                  {t('stripInbox')}
                </Link>
              </AlertDescription>
            </Alert>
          )}
        </div>
        {info.isError && (
          <Alert variant="destructive">
            <AlertDescription>{t('unavailable')}</AlertDescription>
          </Alert>
        )}
        {info.data && (
          <div className="grid gap-4 md:grid-cols-2">
            {INSTITUTES.map((key) => (
              <section
                key={key}
                className="bg-card flex flex-col gap-3 rounded-2xl border p-4 sm:p-5"
              >
                <div>
                  <h2 className="text-lg font-semibold">{t(`institutes.${key}`)}</h2>
                  <p className="text-muted-foreground text-sm">{t(`institutes.${key}Kind`)}</p>
                </div>
                <ul className="flex flex-col gap-2">
                  {info.data.accounts
                    .filter((a) => a.institute === key)
                    .map((a) => (
                      <li key={a.phone}>
                        <Button
                          variant="outline"
                          className="h-auto w-full justify-between gap-3 py-2.5"
                          disabled={busy !== null}
                          onClick={() => void signIn(a)}
                        >
                          <span className="flex items-center gap-2">
                            {a.method === 'password' ? (
                              <KeyRoundIcon aria-hidden className="size-4" />
                            ) : (
                              <MessageSquareTextIcon aria-hidden className="size-4" />
                            )}
                            {tRoles(a.role.toUpperCase())}
                            {a.method === 'code' && (
                              <span className="text-muted-foreground text-xs">({t('byCode')})</span>
                            )}
                          </span>
                          <span className="text-muted-foreground font-mono text-sm" dir="ltr">
                            {busy === a.phone ? '…' : formatBdPhone(normalizeBdPhone(a.phone)!)}
                          </span>
                        </Button>
                      </li>
                    ))}
                </ul>
              </section>
            ))}
          </div>
        )}
        <Link
          href="/demo/inbox"
          className="text-link flex items-center gap-2 self-start text-sm underline-offset-4 hover:underline"
        >
          <InboxIcon aria-hidden className="size-4" />
          {t('stripInbox')}
        </Link>
      </div>
    </main>
  );
}
