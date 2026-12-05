'use client';

import {
  formatDate,
  formatIdentifier,
  normaliseVerifyCode,
  type PublicVerification,
} from '@jantrik/shared';
import { Building2Icon, CircleCheckIcon, CircleXIcon, SearchXIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState, type ReactNode } from 'react';
import { LanguageToggle } from '@/components/language-toggle';
import type { Locale } from '@/i18n/config';
import { ApiError, toApiError } from '@/lib/api/errors';
import { API_URL } from '@/lib/auth/auth-client';
import { cn } from '@/lib/utils';

// The public document verification page (sprint 1 P9a, docs/documents.md → Public verification).
// Fetched from the browser (as the public admission form, P3-U: a fetch on the web server would put
// every visitor behind its address in the per-address limits), with no credentials and no session.

export type VerifyState =
  | { kind: 'loading' }
  | { kind: 'found'; doc: PublicVerification }
  | { kind: 'notFound' }
  | { kind: 'limited' }
  | { kind: 'network' };

/** GET /public/verify/:code from the browser: no cookie, never cached. */
export async function fetchVerification(code: string): Promise<VerifyState> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}/public/verify/${encodeURIComponent(code)}`, {
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    return { kind: 'network' };
  }
  if (res.ok) return { kind: 'found', doc: (await res.json()) as PublicVerification };
  const error: ApiError = await toApiError(res);
  if (error.status === 404) return { kind: 'notFound' };
  if (error.status === 429) return { kind: 'limited' };
  return { kind: 'network' };
}

export function useVerification(code: string): [VerifyState, () => void] {
  const [state, setState] = useState<VerifyState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    // A text that cannot be a code is answered here, as the API would (no request).
    const text = normaliseVerifyCode(code);
    const run = text ? fetchVerification(text) : Promise.resolve<VerifyState>({ kind: 'notFound' });
    void run.then((s) => {
      if (live) setState(s);
    });
    return () => {
      live = false;
    };
  }, [code, attempt]);
  return [
    state,
    () => {
      setState({ kind: 'loading' });
      setAttempt((n) => n + 1);
    },
  ];
}

/** The page's frame: title, language switch, the card, the footer. Light first, phone first. */
export function VerifyFrame({ children }: { children: ReactNode }) {
  const t = useTranslations('documents.verify');
  return (
    <main className="bg-background mx-auto flex min-h-dvh w-full max-w-lg flex-col gap-5 px-4 py-5">
      <header className="flex items-center justify-between gap-3">
        <h1 className="text-lg font-semibold">{t('title')}</h1>
        <LanguageToggle />
      </header>
      {children}
      <p className="text-muted-foreground mt-auto text-xs">{t('footer')}</p>
    </main>
  );
}

function Row({ label, value, ascii }: { label: string; value: ReactNode; ascii?: boolean }) {
  if (value === null || value === undefined || value === '') return null;
  return (
    <div className="flex flex-col gap-0.5 py-2">
      <dt className="text-muted-foreground text-sm">{label}</dt>
      <dd className={cn('text-base font-medium', ascii && 'tracking-wide tabular-nums')}>
        {value}
      </dd>
    </div>
  );
}

/** Text an institute typed, isolated from what is around it (review of #56, 7). */
const Typed = ({ children }: { children: string | null }) =>
  children ? <bdi data-testid="verify-typed">{children}</bdi> : null;

/**
 * A paper of an institute that left Jantrik (deleted): neutral and never "revoked" (the owner's
 * request of 6 Dec 2026). Proposed (decisions-pending VX-b, VX-h): built like the not-found card,
 * never green or red, then the registered name as the found card shows it. Jantrik can no longer
 * check the paper, only the institute can.
 */
function InstituteLeft({ name }: { name: string }) {
  const t = useTranslations('documents.verify');
  return (
    <section
      className="rounded-card flex flex-col items-start gap-2 border p-5"
      data-testid="verify-left"
    >
      <Building2Icon aria-hidden className="text-muted-foreground size-10" />
      <h2 className="text-xl font-semibold">{t('left')}</h2>
      <p className="text-muted-foreground">{t('leftNote')}</p>
      <div className="mt-2 flex flex-col gap-0.5">
        <p className="text-muted-foreground text-sm">{t('institute')}</p>
        <h3 className="text-xl font-semibold" data-testid="verify-institute">
          <bdi>{name}</bdi>
        </h3>
      </div>
    </section>
  );
}

/** One card: VALID, REVOKED, the institute left, or not found, then the S32 fields only. */
export function VerifyResult({ state, onRetry }: { state: VerifyState; onRetry: () => void }) {
  const t = useTranslations('documents.verify');
  const locale = useLocale() as Locale;
  if (state.kind === 'loading') {
    return (
      <section className="rounded-card border p-5" aria-busy data-testid="verify-loading">
        <p className="text-muted-foreground">{t('checking')}</p>
      </section>
    );
  }
  if (state.kind === 'limited' || state.kind === 'network') {
    return (
      <section className="rounded-card flex flex-col gap-3 border p-5" data-testid="verify-error">
        <p>{t(state.kind)}</p>
        <button
          type="button"
          onClick={onRetry}
          className="text-primary-ink min-h-(--control-h) self-start text-sm font-medium underline"
        >
          {t('retry')}
        </button>
      </section>
    );
  }
  if (state.kind === 'notFound') {
    return (
      <section
        className="rounded-card flex flex-col items-start gap-2 border p-5"
        data-testid="verify-not-found"
      >
        <SearchXIcon aria-hidden className="text-muted-foreground size-10" />
        <h2 className="text-xl font-semibold">{t('notFound')}</h2>
        <p className="text-muted-foreground">{t('notFoundNote')}</p>
      </section>
    );
  }
  const { doc } = state;
  if (doc.status === 'INSTITUTE_LEFT') return <InstituteLeft name={doc.institute.name} />;
  const valid = doc.status === 'VALID';
  const name =
    locale === 'en'
      ? (doc.student.nameEn ?? doc.student.nameBn)
      : (doc.student.nameBn ?? doc.student.nameEn);
  const other = locale === 'en' ? doc.student.nameBn : doc.student.nameEn;
  const cls =
    locale === 'en'
      ? (doc.classAtIssue.en ?? doc.classAtIssue.bn)
      : (doc.classAtIssue.bn ?? doc.classAtIssue.en);
  return (
    <section
      className="rounded-card flex flex-col gap-4 border p-5"
      data-testid="verify-result"
      data-status={doc.status}
    >
      <div
        className={cn(
          'flex items-center gap-3 rounded-lg p-3',
          valid ? 'bg-success-soft text-success' : 'bg-destructive/10 text-destructive',
        )}
      >
        {valid ? (
          <CircleCheckIcon aria-hidden className="size-10 shrink-0" />
        ) : (
          <CircleXIcon aria-hidden className="size-10 shrink-0" />
        )}
        <div className="flex flex-col">
          <h2 className="text-2xl font-bold" data-testid="verify-status">
            {valid ? t('valid') : t('revoked')}
          </h2>
          <p className="text-foreground text-sm">{valid ? t('validNote') : t('revokedNote')}</p>
        </div>
      </div>
      {/* The registered name leads the card: an institute cannot change it (P9-G). */}
      <div className="flex flex-col gap-0.5">
        <p className="text-muted-foreground text-sm">{t('institute')}</p>
        <h3 className="text-xl font-semibold" data-testid="verify-institute">
          <bdi>{doc.institute.name}</bdi>
        </h3>
      </div>
      <dl className="divide-y">
        <Row label={t('kindLabel')} value={t(`kind.${doc.kind}`)} />
        <Row label={t('serial')} value={formatIdentifier(doc.serial)} ascii />
        <Row
          label={t('student')}
          value={
            name ? (
              <>
                <Typed>{name}</Typed>
                {other && other !== name && (
                  <>
                    {' · '}
                    <Typed>{other}</Typed>
                  </>
                )}
              </>
            ) : null
          }
        />
        <Row label={t('classAtIssue')} value={cls ? <Typed>{cls}</Typed> : null} />
        <Row label={t('issuedOn')} value={formatDate(doc.issuedOn, locale, 'long')} />
      </dl>
      <p className="text-sm font-medium">{t('compare')}</p>
    </section>
  );
}
