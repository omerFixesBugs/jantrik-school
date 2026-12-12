'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatCount,
  formatDate,
  type ReceiptBookDetail,
  type ReceiptBookView,
} from '@jantrik/shared';
import { BookOpenIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { BookStatePill, useCollectorName, useFunds } from '@/components/donations/chanda-kit';
import {
  DonationsTabs,
  donationKeys,
  useDonationError,
  useDonationRoles,
  useFundName,
} from '@/components/donations/kit';
import { EmptyState, LoadError } from '@/components/fees/counter/kit';
import { SectionCard, SelectField, TextField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { parseLeafNo } from '@/lib/chanda';

export default function ReceiptBooksPage() {
  return (
    <PageGate page="donations">
      <div className="flex flex-col gap-(--section-gap)">
        <DonationsTabs />
        <Books />
      </div>
    </PageGate>
  );
}

/**
 * Paper receipt books (DC-12…DC-15): each book's leaves, who holds it, how many leaves are used,
 * cancelled and unused; OWNER/ADMIN add books. Our receipt number stays the official one.
 */
function Books() {
  const t = useTranslations('donations.books');
  const tCommon = useTranslations('donations.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const describe = useDonationError();
  const { manages } = useDonationRoles();
  const fundName = useFundName();
  const collectorName = useCollectorName();
  const books = useQuery({
    queryKey: donationKeys.books(session?.tenant?.id),
    queryFn: () => client.api<ReceiptBookView[]>('/donations/books'),
  });
  const count = (n: number) => formatCount(n, locale);

  return (
    <div className="flex flex-col gap-(--section-gap)">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">{t('title')}</h1>
        <p className="text-muted-foreground max-w-prose text-sm">{t('subtitle')}</p>
      </div>
      {books.isPending ? (
        <Skeleton className="h-48 w-full" />
      ) : books.isError ? (
        <LoadError
          message={`${tCommon('loadFailed')} ${describe(books.error)}`}
          onRetry={() => void books.refetch()}
        />
      ) : books.data.length === 0 ? (
        <EmptyState
          icon={BookOpenIcon}
          title={t('none')}
          text={manages ? t('noneManager') : t('noneOthers')}
          testId="books-empty"
        />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2" data-testid="books-list">
          {books.data.map((b) => (
            <li
              key={b.id}
              className="bg-card rounded-card shadow-card flex flex-col gap-1 border p-(--panel-p)"
              data-testid="book-card"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <Link
                  href={`/donations/books/${b.id}`}
                  className="text-link font-mono text-lg font-semibold"
                >
                  {b.bookNo}
                </Link>
                <BookStatePill state={b.state} />
              </div>
              <p className="text-sm">
                {/* Leaf numbers are identifiers: ASCII. */}
                {t('leaves')}{' '}
                <span className="font-mono">
                  {b.firstLeaf}–{b.lastLeaf}
                </span>{' '}
                · {b.fund ? fundName(b.fund) : t('anyFund')}
              </p>
              {b.issue && (
                <p className="text-muted-foreground text-sm">
                  {b.issue.returnedOn
                    ? t('returnedBy', {
                        name: collectorName(b.issue.collector),
                        date: formatDate(b.issue.returnedOn, locale),
                      })
                    : t('heldBy', {
                        name: collectorName(b.issue.collector),
                        date: formatDate(b.issue.issuedOn, locale),
                      })}
                </p>
              )}
              <p className="text-sm tabular-nums">
                {t('counts', {
                  used: count(b.counts.used),
                  cancelled: count(b.counts.cancelled),
                  unused: count(b.counts.unused),
                })}
              </p>
            </li>
          ))}
        </ul>
      )}
      {manages && <NewBook />}
    </div>
  );
}

function NewBook() {
  const t = useTranslations('donations.books');
  const tCommon = useTranslations('donations.common');
  const { client } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const describe = useDonationError();
  const funds = useFunds();
  const fundName = useFundName();
  const [bookNo, setBookNo] = useState('');
  const [first, setFirst] = useState('1');
  const [last, setLast] = useState('');
  const [fundId, setFundId] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const firstLeaf = parseLeafNo(first);
    const lastLeaf = parseLeafNo(last);
    if (bookNo.trim() === '' || firstLeaf === null || lastLeaf === null) {
      setError(tCommon('required'));
      return;
    }
    if (lastLeaf < firstLeaf) {
      setError(t('lastBeforeFirst'));
      return;
    }
    setBusy(true);
    try {
      const book = await client.api<ReceiptBookDetail>('/donations/books', {
        method: 'POST',
        json: { bookNo, firstLeaf, lastLeaf, fundId: fundId || null, note },
      });
      void queryClient.invalidateQueries({ queryKey: ['donations', 'books'] });
      router.push(`/donations/books/${book.id}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 400) setError(t('invalid'));
      else setError(describe(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} noValidate>
      <SectionCard id="book-new" title={t('add')} hint={t('addHint')}>
        <div className="grid gap-(--gap) sm:grid-cols-3">
          <TextField
            id="book-no"
            label={t('bookNo')}
            hint={t('bookNoHint')}
            value={bookNo}
            onChange={setBookNo}
            autoComplete="off"
            className="font-mono"
            required
          />
          <TextField
            id="book-first"
            label={t('firstLeaf')}
            value={first}
            onChange={setFirst}
            inputMode="numeric"
            autoComplete="off"
            className="font-mono"
            required
          />
          <TextField
            id="book-last"
            label={t('lastLeaf')}
            value={last}
            onChange={setLast}
            inputMode="numeric"
            autoComplete="off"
            className="font-mono"
            required
          />
          <SelectField
            id="book-fund"
            label={t('fund')}
            hint={t('fundHint')}
            value={fundId}
            onChange={setFundId}
            placeholder={t('anyFund')}
            options={(funds.data?.funds ?? [])
              .filter((f) => f.isActive)
              .map((f) => ({ value: f.id, label: fundName(f) }))}
            className="sm:col-span-3"
          />
          <TextField
            id="book-note"
            label={t('note')}
            value={note}
            onChange={setNote}
            className="sm:col-span-3"
          />
        </div>
        {error && (
          <p className="text-destructive" role="alert" data-testid="book-error">
            {error}
          </p>
        )}
        <Button type="submit" disabled={busy} className="self-start" data-testid="book-submit">
          {t('add')}
        </Button>
      </SectionCard>
    </form>
  );
}
