'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatCount, formatDate, formatTaka, type ReceiptBookDetail } from '@jantrik/shared';
import { ArrowLeftIcon, PrinterIcon, TriangleAlertIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Fragment, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import {
  BookStatePill,
  Figure,
  PrintHeading,
  Signatures,
  TD,
  TH,
  TH_END,
  useCollectorName,
  useCollectors,
} from '@/components/donations/chanda-kit';
import {
  DonationsTabs,
  donationKeys,
  useDonationError,
  useDonationRoles,
  useFundName,
} from '@/components/donations/kit';
import { LoadError, StatusPill } from '@/components/fees/counter/kit';
import { SectionCard, SelectField, TextField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { parseLeafNo } from '@/lib/chanda';
import { pick } from '@/lib/fees';
import { randomId } from '@/lib/uuid';

export default function ReceiptBookPage() {
  return (
    <PageGate page="donations">
      <div className="flex flex-col gap-(--section-gap)">
        <DonationsTabs />
        <Book />
      </div>
    </PageGate>
  );
}

/**
 * One paper receipt book's reconciliation (DC-12…DC-15): every leaf used (with its receipt) or
 * cancelled (with its reason), the unused ones, the money recorded on it, who held it when;
 * OWNER/ADMIN issue it, take it back and cancel a spoiled leaf. Printable for the committee.
 */
function Book() {
  const t = useTranslations('donations.book');
  const tBooks = useTranslations('donations.books');
  const tCommon = useTranslations('donations.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const describe = useDonationError();
  const { manages } = useDonationRoles();
  const fundName = useFundName();
  const collectorName = useCollectorName();
  const { id } = useParams<{ id: string }>();
  const book = useQuery({
    queryKey: donationKeys.book(session?.tenant?.id, id),
    queryFn: () => client.api<ReceiptBookDetail>(`/donations/books/${id}`),
  });
  if (book.isPending) return <Skeleton className="h-96 w-full" />;
  if (book.isError) {
    const gone = book.error instanceof ApiError && book.error.status === 404;
    return (
      <LoadError
        message={gone ? tCommon('notFound') : `${tCommon('loadFailed')} ${describe(book.error)}`}
        onRetry={gone ? undefined : () => void book.refetch()}
      />
    );
  }
  const b = book.data;
  const taka = (paisa: number) => formatTaka(paisa, locale);
  const count = (n: number) => formatCount(n, locale);
  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="book-page">
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <ButtonLink href="/donations/books" variant="ghost" size="sm" className="-ms-2">
          <ArrowLeftIcon aria-hidden className="rtl:rotate-180" />
          {tCommon('back')}
        </ButtonLink>
        <Button variant="outline" onClick={() => window.print()}>
          <PrinterIcon aria-hidden />
          {tCommon('print')}
        </Button>
      </div>

      <div className="print-area flex flex-col gap-(--section-gap)">
        <PrintHeading title={t('printTitle', { book: b.bookNo })} />
        <section className="bg-card rounded-card shadow-card flex flex-col gap-3 border p-(--panel-p) print:border-0 print:p-0 print:shadow-none">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex flex-col gap-0.5">
              <h1 className="font-mono text-xl font-semibold" data-testid="book-no">
                {b.bookNo}
              </h1>
              <p className="text-sm">
                {tBooks('leaves')}{' '}
                <span className="font-mono">
                  {b.firstLeaf}–{b.lastLeaf}
                </span>{' '}
                · {b.fund ? fundName(b.fund) : tBooks('anyFund')}
              </p>
              {b.note && <p className="text-muted-foreground text-sm">{b.note}</p>}
            </div>
            <BookStatePill state={b.state} />
          </div>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="book-counts">
            <Figure label={t('used')} value={count(b.counts.used)} testId="book-used" />
            <Figure label={t('cancelled')} value={count(b.counts.cancelled)} />
            <Figure label={t('unused')} value={count(b.counts.unused)} testId="book-unused" />
            <Figure
              label={t('money')}
              value={t('moneyValue', {
                amount: taka(b.money.livePaisa),
                count: count(b.money.liveCount),
              })}
              testId="book-money"
            />
          </dl>
          {b.money.voidCount > 0 && (
            <p className="text-sm">
              {t('voidMoney', {
                amount: taka(b.money.voidPaisa),
                count: count(b.money.voidCount),
              })}
            </p>
          )}
          <p className="text-sm">
            <span className="font-medium">{t('unusedLeaves')}:</span>{' '}
            <span className="font-mono" data-testid="book-unused-ranges">
              {b.unusedRanges.length === 0
                ? t('noneUnused')
                : b.unusedRanges.map(([a, z]) => (a === z ? `${a}` : `${a}–${z}`)).join(', ')}
            </span>
          </p>
        </section>

        {b.overlaps.length > 0 && (
          // Books may share leaf numbers (DC-29): a warning, never a refusal.
          <div
            role="status"
            data-testid="book-overlaps"
            className="border-warning/40 bg-warning-soft rounded-card flex items-start gap-3 border px-4 py-3 print:hidden"
          >
            <TriangleAlertIcon aria-hidden className="text-warning mt-0.5 size-5 shrink-0" />
            <p className="text-sm">
              {t.rich('overlaps', {
                count: b.overlaps.length,
                books: () =>
                  b.overlaps.map((o, i) => (
                    <Fragment key={o.id}>
                      {i > 0 && ', '}
                      <Link
                        href={`/donations/books/${o.id}`}
                        className="font-mono font-medium underline underline-offset-2"
                      >
                        {o.bookNo} ({o.firstLeaf}–{o.lastLeaf})
                      </Link>
                    </Fragment>
                  )),
              })}
            </p>
          </div>
        )}

        {manages && (
          <div className="print:hidden">
            <IssueReturn book={b} />
          </div>
        )}

        <SectionCard id="book-issues" title={t('issues')}>
          {b.issues.length === 0 ? (
            <p className="text-muted-foreground">{t('neverIssued')}</p>
          ) : (
            <ul className="divide-y text-sm">
              {b.issues.map((i) => (
                <li key={i.id} className="py-2">
                  <span className="font-medium">{collectorName(i.collector)}</span> ·{' '}
                  {t('issuedOn', {
                    date: formatDate(i.issuedOn, locale),
                    by: pick(locale, { nameBn: i.issuedBy.nameBn, nameEn: i.issuedBy.name }),
                  })}
                  {i.returnedOn && (
                    <> · {t('returnedOn', { date: formatDate(i.returnedOn, locale) })}</>
                  )}
                  {i.note && <span className="text-muted-foreground"> · {i.note}</span>}
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        <SectionCard id="book-leaves" title={t('leavesTitle')}>
          {b.leaves.length === 0 ? (
            <p className="text-muted-foreground">{t('noLeaves')}</p>
          ) : (
            <div className="overflow-x-auto print:overflow-visible">
              <table className="w-full text-sm" data-testid="book-leaf-table">
                <thead>
                  <tr className="border-b">
                    <th className={TH_END}>{t('leaf')}</th>
                    <th className={TH}>{t('state')}</th>
                    <th className={TH}>{t('receipt')}</th>
                    <th className={TH}>{t('donor')}</th>
                    <th className={TH_END}>{t('amount')}</th>
                    <th className={TH}>{t('date')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {b.leaves.map((l) => (
                    <tr key={l.leafNo} data-testid="book-leaf" data-status={l.status}>
                      <td className={`${TD} text-end font-mono`}>{l.leafNo}</td>
                      <td className={TD}>
                        {l.status === 'CANCELLED' ? (
                          <StatusPill kind="cancelled">{t('leafCancelled')}</StatusPill>
                        ) : l.donation?.status === 'VOID' ? (
                          <StatusPill kind="void">{tCommon('void')}</StatusPill>
                        ) : (
                          t('leafUsed')
                        )}
                      </td>
                      <td className={TD}>
                        {l.donation ? (
                          <Link
                            href={`/donations/receipts/${l.donation.id}`}
                            className="text-link font-mono whitespace-nowrap"
                          >
                            {l.donation.receiptNumber}
                          </Link>
                        ) : (
                          <span className="text-muted-foreground">{l.reason}</span>
                        )}
                      </td>
                      <td className={TD}>
                        {l.donation ? (l.donation.donorName ?? tCommon('anonymous')) : ''}
                      </td>
                      <td className={`${TD} text-end whitespace-nowrap tabular-nums`}>
                        {l.donation ? taka(l.donation.amountPaisa) : ''}
                      </td>
                      <td className={`${TD} whitespace-nowrap`}>
                        {l.donation
                          ? formatDate(l.donation.receivedOn, locale)
                          : formatDate(l.createdAt, locale)}
                        {l.paperDate && (
                          <span className="text-muted-foreground">
                            {' '}
                            ({t('onPaper', { date: formatDate(l.paperDate, locale) })})
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </SectionCard>

        {manages && b.issues.length > 0 && b.counts.unused > 0 && <CancelLeaf book={b} />}
        <Signatures roles={[t('signCollector'), t('signAccountant'), t('signHead')]} />
      </div>
    </div>
  );
}

function IssueReturn({ book: b }: { book: ReceiptBookDetail }) {
  const t = useTranslations('donations.book');
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const describe = useDonationError();
  const collectors = useCollectors();
  const collectorName = useCollectorName();
  const [collectorId, setCollectorId] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  // A request id per issue and per return (DC-23): kept for a retry after a network error, so a
  // late retry is answered and never applied again.
  const issueRequest = useRef<string | null>(null);
  const returnRequest = useRef<string | null>(null);
  const key = donationKeys.book(session?.tenant?.id, b.id);
  const post = async (
    request: { current: string | null },
    path: string,
    json: Record<string, unknown>,
    done: string,
  ) => {
    request.current ??= randomId();
    setBusy(true);
    try {
      const next = await client.api<ReceiptBookDetail>(path, {
        method: 'POST',
        json: { ...json, clientRequestId: request.current },
      });
      request.current = null;
      queryClient.setQueryData(key, next);
      toast.success(done);
      setNote('');
    } catch (err) {
      if (!(err instanceof NetworkError)) request.current = null;
      toast.error(describe(err));
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: ['donations'] });
    }
  };
  const issued = b.state === 'ISSUED' && b.issue;
  return (
    <SectionCard id="book-issuing" title={issued ? t('returnTitle') : t('issueTitle')}>
      {issued ? (
        <div className="flex flex-col gap-(--gap)">
          <p>{t('heldNow', { name: collectorName(b.issue!.collector) })}</p>
          <TextField
            id="book-return-note"
            label={t('returnNote')}
            value={note}
            onChange={setNote}
          />
          <Button
            type="button"
            variant="outline"
            className="self-start"
            disabled={busy}
            onClick={() =>
              void post(returnRequest, `/donations/books/${b.id}/return`, { note }, t('returned'))
            }
            data-testid="book-return"
          >
            {t('return')}
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-end gap-2">
          <SelectField
            id="book-issue-collector"
            label={t('collector')}
            value={collectorId}
            onChange={(v) => {
              setCollectorId(v);
              issueRequest.current = null;
            }}
            placeholder={t('chooseCollector')}
            options={(collectors.data ?? [])
              .filter((c) => c.isActive)
              .map((c) => ({ value: c.id, label: collectorName(c) }))}
            className="min-w-56 flex-1"
          />
          <Button
            type="button"
            disabled={busy || !collectorId}
            onClick={() =>
              void post(
                issueRequest,
                `/donations/books/${b.id}/issue`,
                { collectorId },
                t('issued'),
              )
            }
            data-testid="book-issue"
          >
            {t('issue')}
          </Button>
          {collectors.data && collectors.data.every((c) => !c.isActive) && (
            <p className="text-muted-foreground w-full text-sm">{t('noCollectors')}</p>
          )}
        </div>
      )}
    </SectionCard>
  );
}

function CancelLeaf({ book: b }: { book: ReceiptBookDetail }) {
  const t = useTranslations('donations.book');
  const tCommon = useTranslations('donations.common');
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const describe = useDonationError();
  const [leaf, setLeaf] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const leafNo = parseLeafNo(leaf);
    if (leafNo === null || reason.trim().length < 3) {
      setError(tCommon('required'));
      return;
    }
    setBusy(true);
    try {
      const next = await client.api<ReceiptBookDetail>(`/donations/books/${b.id}/leaves`, {
        method: 'POST',
        json: { leafNo, reason },
      });
      queryClient.setQueryData(donationKeys.book(session?.tenant?.id, b.id), next);
      toast.success(t('leafCancelledDone', { leaf: String(leafNo) }));
      setLeaf('');
      setReason('');
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: ['donations', 'books'] });
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="print:hidden">
      <SectionCard id="book-cancel-leaf" title={t('cancelTitle')} hint={t('cancelHint')}>
        <div className="grid gap-(--gap) sm:grid-cols-3">
          <TextField
            id="book-cancel-leaf-no"
            label={t('leaf')}
            value={leaf}
            onChange={setLeaf}
            inputMode="numeric"
            autoComplete="off"
            className="font-mono"
            required
          />
          <TextField
            id="book-cancel-reason"
            label={t('reason')}
            hint={t('reasonHint')}
            value={reason}
            onChange={setReason}
            className="sm:col-span-2"
            required
          />
        </div>
        {error && (
          <p className="text-destructive" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" variant="outline" disabled={busy} className="self-start">
          {t('cancelLeaf')}
        </Button>
      </SectionCard>
    </form>
  );
}
