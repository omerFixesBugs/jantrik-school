'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  formatCount,
  formatIdentifier,
  toAsciiDigits,
  verifyCodeFromScan,
  type FeeStudentHit,
} from '@jantrik/shared';
import {
  ChevronRightIcon,
  ReceiptTextIcon,
  ScanQrCodeIcon,
  SearchIcon,
  SearchXIcon,
  UserSearchIcon,
  XIcon,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useCanScanCards } from '@/components/fees/counter/card-scan-support';
import {
  EmptyState,
  feeKeys,
  LoadError,
  phoneText,
  StudentStatusPill,
  usePlace,
} from '@/components/fees/counter/kit';
import { FeesTabs } from '@/components/fees/fees-tabs';
import { PageGate } from '@/components/page-gate';
import { PersonAvatar } from '@/components/person-avatar';
import { Button, ButtonLink } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { pick, useFeeRoles } from '@/lib/fees';
import { useDebounced, useErrorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { useUrlParams } from '@/lib/view-state';

// The camera dialog loads only when it is opened (Chrome on Android, macOS, ChromeOS).
const CardScannerDialog = dynamic(
  () => import('@/components/fees/counter/card-scanner').then((m) => m.CardScannerDialog),
  { loading: () => null },
);

/**
 * A card's code in what was typed or scanned: a verification URL (`…/v/…`, any case) or a bare
 * code, which always starts with a digit (0–7). A name read as a code (`O`, `I`, `L` stand for
 * digits in a typed code) is searched as a name instead.
 */
function scannedCardCode(text: string): string | null {
  if (!/\/v\//i.test(text) && !/^[0-7]/.test(text)) return null;
  return verifyCodeFromScan(text);
}

/**
 * Text never written into the address: a card's URL, or 20 or more characters that read as a code
 * the way the code reader reads them (any case, spaces and dashes dropped, `O` as `0`, `I` and
 * `L` as `1`): a whole code or most of one, its secret. The price: a long Latin name starting with
 * O, I or L is searched as usual but not kept in the address.
 */
function keepOutOfAddress(text: string): boolean {
  if (/\/v\//i.test(text) || verifyCodeFromScan(text) !== null) return true;
  const read = text
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  return /^[0-7][0-9A-Z]{19,}/.test(read);
}

/** The API returns at most this many hits (fee-students.service.ts). */
const HIT_LIMIT = 20;
/** The search's longest term (feeStudentSearchSchema); the field takes more for a scanned URL. */
const TERM_MAX = 80;

export default function FeesCounterPage() {
  return (
    <PageGate page="fees">
      <div className="flex flex-col gap-(--section-gap)">
        <FeesTabs />
        {/* The search lives in the URL (useSearchParams): Back from a ledger returns to it. */}
        <Suspense>
          <CounterSearch />
        </Suspense>
      </div>
    </PageGate>
  );
}

/**
 * The fee counter (docs/fees.md → Collecting cash), phone-first: one big search by name, student
 * ID or guardian phone (Bangla digits typed are searched as ASCII), then a card per student that
 * opens their ledger. The accountant sees guardian phones masked and searches a phone only by the
 * whole number (decision #19). The QR on a student's ID card opens their ledger at once (workload
 * item 1): a USB scanner types the card's URL into the search, a phone reads it with the camera.
 */
function CounterSearch() {
  const t = useTranslations('fees.counter.search');
  const locale = useLocale() as Locale;
  const describe = useErrorMessage();
  const router = useRouter();
  const { client, session } = useAuth();
  const { manages } = useFeeRoles();
  const { params, set } = useUrlParams();
  const [text, setText] = useState(() => params.get('q') ?? '');
  const typed = text.trim();
  const settled = useDebounced(typed, 300);
  const term = toAsciiDigits(settled).slice(0, TERM_MAX);
  const input = useRef<HTMLInputElement>(null);
  // A scanned card's code: looked up at once (a scanner types fast), never searched as a name.
  const cardCode = scannedCardCode(typed);
  const canScan = useCanScanCards();
  const [scanning, setScanning] = useState(false);

  // The settled search goes into the address (replace, not a new history entry); a card's code
  // never does (it is the card's secret, and Back must not open the student again).
  useEffect(() => {
    set({ q: settled && !keepOutOfAddress(settled) ? settled : null });
  }, [settled, set]);

  // A desk keyboard starts typing at once; a phone keeps its keyboard down until tapped.
  useEffect(() => {
    if (window.matchMedia('(pointer: fine)').matches) input.current?.focus();
  }, []);

  const search = useQuery({
    queryKey: feeKeys.search(session?.tenant?.id, term),
    queryFn: () => client.api<FeeStudentHit[]>(`/fees/students?q=${encodeURIComponent(term)}`),
    enabled: term.length > 0 && cardCode === null,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
  const hits = term && cardCode === null ? (search.data ?? []) : [];
  const waiting = typed !== settled || search.isFetching;

  const card = useQuery({
    queryKey: feeKeys.card(session?.tenant?.id, cardCode ?? ''),
    queryFn: () =>
      client.api<FeeStudentHit>(`/fees/students/by-card?code=${encodeURIComponent(cardCode!)}`),
    enabled: cardCode !== null,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  const cardError = cardCode !== null && card.isError ? card.error : null;

  // The card's student: straight to their ledger, as a click on their card would.
  useEffect(() => {
    if (card.data) router.push(`/fees/students/${card.data.id}`);
  }, [card.data, router]);

  // A card that was not found: at a desk (the field still focused, a USB scanner) its text is
  // selected, so the next scan replaces it; a phone keeps its keyboard down.
  useEffect(() => {
    if (cardError && document.activeElement === input.current) input.current?.select();
  }, [cardError]);

  const clear = () => {
    setText('');
    input.current?.focus();
  };

  const scanned = (raw: string) => {
    setScanning(false);
    setText(raw.trim());
  };

  return (
    <div className="flex flex-col gap-(--section-gap)">
      <div role="search" aria-label={t('label')} className="flex flex-col gap-1.5">
        <Label htmlFor="fees-search" className="text-base font-semibold">
          {t('label')}
        </Label>
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <SearchIcon
              aria-hidden
              className="text-muted-foreground pointer-events-none absolute start-4 top-1/2 size-5 -translate-y-1/2"
            />
            <Input
              ref={input}
              id="fees-search"
              type="search"
              inputMode="search"
              autoComplete="off"
              enterKeyHint="search"
              maxLength={200}
              placeholder={t('placeholder')}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                // One match: Enter opens it, the way a counter works through a queue.
                if (e.key === 'Enter' && cardCode === null && !waiting && hits.length === 1) {
                  router.push(`/fees/students/${hits[0]!.id}`);
                }
              }}
              aria-describedby="fees-search-hint"
              data-testid="fees-search"
              data-page-search
              className="h-14 rounded-full ps-12 pe-14 text-lg [&::-webkit-search-cancel-button]:appearance-none"
            />
            {text && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={clear}
                aria-label={t('clear')}
                className="absolute end-1.5 top-1/2 -translate-y-1/2 rounded-full"
              >
                <XIcon aria-hidden />
              </Button>
            )}
          </div>
          {canScan && (
            <Button
              type="button"
              variant="outline"
              onClick={() => setScanning(true)}
              data-testid="fees-scan-card"
              className="h-14 shrink-0 rounded-full px-4 sm:px-5"
            >
              <ScanQrCodeIcon aria-hidden className="size-5" />
              <span className="sr-only sm:not-sr-only">{t('scan')}</span>
            </Button>
          )}
        </div>
        <p id="fees-search-hint" className="text-muted-foreground text-sm">
          {t('hint')}
          {!manages && <> {t('hintMasked')}</>}
        </p>
      </div>

      {scanning && <CardScannerDialog onScan={scanned} onClose={() => setScanning(false)} />}

      {cardCode !== null ? (
        cardError ? (
          <CardProblem error={cardError} onClear={clear} onRetry={() => void card.refetch()} />
        ) : (
          <ul className="grid gap-(--gap) md:grid-cols-2 xl:grid-cols-3" aria-busy="true">
            <li>
              <Skeleton className="rounded-card h-28 w-full" />
            </li>
            <li className="sr-only" role="status">
              {t('cardOpening')}
            </li>
          </ul>
        )
      ) : !typed || !term ? (
        <EmptyState
          icon={UserSearchIcon}
          title={t('startTitle')}
          text={t('startText')}
          testId="fees-search-start"
          action={
            <ButtonLink href="/fees/closing" variant="outline" className="mt-1">
              <ReceiptTextIcon aria-hidden />
              {t('closingLink')}
            </ButtonLink>
          }
        />
      ) : search.isPending ? (
        <ul className="grid gap-(--gap) md:grid-cols-2 xl:grid-cols-3" aria-busy="true">
          {Array.from({ length: 4 }, (_, i) => (
            <li key={i}>
              <Skeleton className="rounded-card h-28 w-full" />
            </li>
          ))}
          <li className="sr-only">{t('searching')}</li>
        </ul>
      ) : search.isError ? (
        <LoadError
          message={`${t('loadFailed')} ${describe(search.error)}`}
          onRetry={() => void search.refetch()}
        />
      ) : hits.length === 0 ? (
        <EmptyState
          icon={SearchXIcon}
          title={t('noneTitle', { q: settled })}
          text={t('noneText')}
          testId="fees-search-empty"
          action={
            <Button variant="outline" className="mt-1" onClick={clear}>
              <XIcon aria-hidden />
              {t('clear')}
            </Button>
          }
        />
      ) : (
        <section aria-label={t('results')} className="flex flex-col gap-2">
          <p className="text-muted-foreground text-sm" aria-live="polite">
            {hits.length >= HIT_LIMIT
              ? t('foundMany', { count: formatCount(hits.length, locale) })
              : t('found', { count: formatCount(hits.length, locale), n: hits.length })}
          </p>
          <ul
            className={cn(
              'grid gap-(--gap) transition-opacity md:grid-cols-2 xl:grid-cols-3',
              waiting && 'opacity-70',
            )}
            data-testid="fees-hits"
          >
            {hits.map((s) => (
              <li key={s.id}>
                <HitCard student={s} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** A scanned card that opens nobody: not this institute's, cancelled, or the lookup failed. */
function CardProblem({
  error,
  onClear,
  onRetry,
}: {
  error: Error;
  onClear: () => void;
  onRetry: () => void;
}) {
  const t = useTranslations('fees.counter.search');
  const describe = useErrorMessage();
  const code = error instanceof ApiError ? error.code : undefined;
  if (code !== 'CARD_NOT_FOUND' && code !== 'CARD_REVOKED') {
    return <LoadError message={`${t('loadFailed')} ${describe(error)}`} onRetry={onRetry} />;
  }
  const revoked = code === 'CARD_REVOKED';
  return (
    <EmptyState
      icon={SearchXIcon}
      title={revoked ? t('cardRevokedTitle') : t('cardNotFoundTitle')}
      text={revoked ? t('cardRevokedText') : t('cardNotFoundText')}
      testId={revoked ? 'fees-card-revoked' : 'fees-card-not-found'}
      action={
        <Button variant="outline" className="mt-1" onClick={onClear}>
          <XIcon aria-hidden />
          {t('clear')}
        </Button>
      }
    />
  );
}

/** One student found: the whole card opens their ledger. IDs, rolls and phones stay ASCII. */
function HitCard({ student: s }: { student: FeeStudentHit }) {
  const t = useTranslations('fees.counter.search');
  const locale = useLocale() as Locale;
  const place = usePlace();
  const name = pick(locale, s);
  const g = s.guardian;
  return (
    <Link
      href={`/fees/students/${s.id}`}
      data-testid="fees-hit"
      data-code={s.studentCode}
      data-slot="card"
      className="bg-card rounded-card shadow-card lift focus-visible:ring-ring flex h-full items-center gap-3 border p-(--panel-p) outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
    >
      <PersonAvatar name={name} size="lg" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 truncate py-0.5 leading-snug font-semibold">{name}</span>
          <StudentStatusPill status={s.status} />
        </span>
        <span className="text-muted-foreground truncate text-sm">{place(s.enrolment, locale)}</span>
        <span className="text-muted-foreground text-sm">
          {t('id')}{' '}
          <span className="text-foreground font-medium tabular-nums" dir="ltr">
            {formatIdentifier(s.studentCode)}
          </span>
        </span>
        {g && (
          <span className="text-muted-foreground flex min-w-0 gap-1.5 text-sm">
            <span className="min-w-0 truncate">{pick(locale, g) || t('guardian')}</span>
            <span className="shrink-0 whitespace-nowrap tabular-nums" dir="ltr">
              {phoneText(g.phone)}
            </span>
          </span>
        )}
      </span>
      <ChevronRightIcon
        aria-hidden
        className="text-muted-foreground size-5 shrink-0 rtl:rotate-180"
      />
    </Link>
  );
}
