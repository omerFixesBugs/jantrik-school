'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DONATION_METHODS,
  DONATION_METHODS_WITH_TRX,
  addMonths,
  endChangeAsksPast,
  formatCount,
  formatDate,
  formatMonth,
  formatTaka,
  continuationFirstMonth,
  lastAmount,
  monthRange,
  termMonthBounds,
  type DonationMethod,
  type DonationReceipt,
  type PledgeDetail,
  type ReceiptBookView,
} from '@jantrik/shared';
import { ArrowLeftIcon, ChartColumnIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import {
  Figure,
  MonthSelect,
  PledgeStatusPill,
  useCollectorName,
  useCollectors,
} from '@/components/donations/chanda-kit';
import {
  DonationsTabs,
  RestrictedBadge,
  donationKeys,
  useDonationError,
  useDonationRoles,
  useFundName,
} from '@/components/donations/kit';
import { LoadError } from '@/components/fees/counter/kit';
import { MoneyField } from '@/components/fees/money-field';
import { ChoiceChip, SectionCard, SelectField, TextField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { pick } from '@/lib/fees';
import { chandaStartMonths, parseLeafNo, previewChanda } from '@/lib/chanda';
import { cn } from '@/lib/utils';
import { randomId } from '@/lib/uuid';

export default function PledgePage() {
  return (
    <PageGate page="donations">
      <div className="flex flex-col gap-(--section-gap)">
        <DonationsTabs />
        <Pledge />
      </div>
    </PageGate>
  );
}

/**
 * One regular donor's monthly chanda: what it asks and what is due (a reminder, DC-10), collecting
 * it (a donation into the pledge's fund, oldest month first or from a month the donor names, from
 * a paper receipt book's leaf or not), every month with its receipts; OWNER/ADMIN change the
 * amount or pause it from a month on, end or reopen it, and set the collector and the note.
 */
function Pledge() {
  const t = useTranslations('donations.pledge');
  const tCommon = useTranslations('donations.common');
  const { client, session } = useAuth();
  const describe = useDonationError();
  const { manages } = useDonationRoles();
  const { id } = useParams<{ id: string }>();
  const pledge = useQuery({
    queryKey: donationKeys.pledge(session?.tenant?.id, id),
    queryFn: () => client.api<PledgeDetail>(`/donations/pledges/${id}`),
  });
  if (pledge.isPending) return <Skeleton className="h-96 w-full" />;
  if (pledge.isError) {
    const gone = pledge.error instanceof ApiError && pledge.error.status === 404;
    return (
      <LoadError
        message={gone ? tCommon('notFound') : `${tCommon('loadFailed')} ${describe(pledge.error)}`}
        onRetry={gone ? undefined : () => void pledge.refetch()}
      />
    );
  }
  const p = pledge.data;
  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="pledge-page">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ButtonLink href="/donations/chanda" variant="ghost" size="sm" className="-ms-2">
          <ArrowLeftIcon aria-hidden className="rtl:rotate-180" />
          {tCommon('back')}
        </ButtonLink>
        <ButtonLink
          href={`/donations/report?donor=${p.donor.id}`}
          variant="outline"
          size="sm"
          data-testid="pledge-report"
        >
          <ChartColumnIcon aria-hidden />
          {t('report')}
        </ButtonLink>
      </div>
      <Summary pledge={p} />
      <div className="grid items-start gap-(--section-gap) lg:grid-cols-2">
        <Collect pledge={p} />
        <Months pledge={p} />
      </div>
      {manages && <Manage pledge={p} />}
      <Terms pledge={p} />
      <span className="sr-only">{t('title')}</span>
    </div>
  );
}

function Summary({ pledge: p }: { pledge: PledgeDetail }) {
  const t = useTranslations('donations.pledge');
  const tChanda = useTranslations('donations.chanda');
  const locale = useLocale() as Locale;
  const fundName = useFundName();
  const collectorName = useCollectorName();
  const taka = (paisa: number) => formatTaka(paisa, locale);
  return (
    <section
      aria-labelledby="pledge-donor"
      className="bg-card rounded-card shadow-card flex flex-col gap-3 border p-(--panel-p)"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h1 id="pledge-donor" className="text-xl font-semibold break-words">
            {p.donor.name}
          </h1>
          {p.donor.phone && (
            <span className="text-muted-foreground font-mono text-sm">{p.donor.phone}</span>
          )}
          <span className="flex flex-wrap items-center gap-2 text-sm">
            {fundName(p.fund)}
            {p.fund.restricted && <RestrictedBadge />}
            {!p.fund.isActive && (
              <span className="text-muted-foreground" data-testid="pledge-fund-closed">
                ({t('fundClosed')})
              </span>
            )}
          </span>
        </div>
        <PledgeStatusPill status={p.status} />
      </div>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Figure
          label={t('perMonth')}
          value={p.amountPaisa === null ? tChanda('paused') : taka(p.amountPaisa)}
        />
        <Figure
          label={t('months')}
          value={
            p.lastMonth
              ? `${formatMonth(p.firstMonth, locale)} – ${formatMonth(p.lastMonth, locale)}`
              : t('fromOn', { month: formatMonth(p.firstMonth, locale) })
          }
        />
        <Figure label={t('dues')} value={taka(p.dues.duesPaisa)} testId="pledge-dues" />
        <Figure
          label={t('collector')}
          value={p.collector ? collectorName(p.collector) : t('noCollector')}
        />
      </dl>
      <p className="text-muted-foreground text-sm">
        {t('duesLine', {
          asked: taka(p.dues.askedPaisa),
          paid: taka(p.dues.paidPaisa),
          months: formatCount(p.dues.monthsBehind, locale),
        })}
        {p.dues.aheadPaisa > 0 && <> {t('ahead', { amount: taka(p.dues.aheadPaisa) })}</>}{' '}
        {t('reminder')}
      </p>
      {p.note && <p className="text-sm">{p.note}</p>}
    </section>
  );
}

/** Collecting chanda: a donation into the pledge's fund, written by the usual donation path. */
function Collect({ pledge: p }: { pledge: PledgeDetail }) {
  const t = useTranslations('donations.pledge');
  const tReceive = useTranslations('donations.receive');
  const tMethod = useTranslations('donations.method');
  const tCommon = useTranslations('donations.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const describe = useDonationError();
  const [amount, setAmount] = useState<number | null>(null);
  const [from, setFrom] = useState('');
  const [method, setMethod] = useState<DonationMethod>('CASH');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [onLeaf, setOnLeaf] = useState(false);
  const [bookId, setBookId] = useState('');
  const [leaf, setLeaf] = useState('');
  const [paperDate, setPaperDate] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const requestId = useRef<string | null>(null);
  const books = useQuery({
    queryKey: donationKeys.books(session?.tenant?.id),
    queryFn: () => client.api<ReceiptBookView[]>('/donations/books'),
    enabled: onLeaf,
  });
  const taka = (paisa: number) => formatTaka(paisa, locale);

  // A closed fund takes no payment (DC-33): its dues stay for the record only.
  if (!p.fund.isActive) {
    return (
      <SectionCard id="pledge-collect" title={t('collect')}>
        <p className="text-muted-foreground" data-testid="pledge-fund-closed-collect">
          {t('fundClosedCollect')}
        </p>
      </SectionCard>
    );
  }
  if (p.maxPaymentPaisa <= 0) {
    return (
      <SectionCard id="pledge-collect" title={t('collect')}>
        <p className="text-muted-foreground" data-testid="pledge-nothing-due">
          {t('nothingToCollect')}
        </p>
      </SectionCard>
    );
  }

  const startMonths = chandaStartMonths(p);
  const preview = amount && amount > 0 ? previewChanda(p, amount, from || null) : null;
  // A book now with a collector, or returned (DC-13: a leaf written before the return is still
  // recorded); the returned ones marked, after the others.
  const usableBooks = (books.data ?? [])
    .filter((b) => b.state !== 'IN_STOCK' && (!b.fund || b.fund.id === p.fund.id))
    .sort((a, b) => Number(a.state !== 'ISSUED') - Number(b.state !== 'ISSUED'));
  const needsRef = DONATION_METHODS_WITH_TRX.includes(method);
  const changed = () => {
    requestId.current = null;
    setError(null);
  };
  const thisMonth = p.months.find((m) => m.month === p.currentMonth);
  const chips = [
    p.dues.duesPaisa > 0
      ? { key: 'dues', paisa: Math.min(p.dues.duesPaisa, p.maxPaymentPaisa) }
      : null,
    thisMonth && thisMonth.remainingPaisa > 0
      ? { key: 'month', paisa: thisMonth.remainingPaisa }
      : null,
  ].filter((c): c is { key: 'dues' | 'month'; paisa: number } => c !== null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (amount === null || amount <= 0) {
      setError(tCommon('required'));
      return;
    }
    if (preview && preview.leftoverPaisa > 0) {
      setError(t('tooMuch', { amount: taka(preview.maxPaisa) }));
      return;
    }
    const leafNo = onLeaf ? parseLeafNo(leaf) : null;
    if (onLeaf && (!bookId || leafNo === null)) {
      setError(t('leafRequired'));
      return;
    }
    requestId.current ??= randomId();
    setSaving(true);
    try {
      const receipt = await client.api<DonationReceipt>('/donations/receipts', {
        method: 'POST',
        json: {
          fundId: p.fund.id,
          amountPaisa: amount,
          method,
          reference: method === 'CASH' ? null : reference,
          donorId: p.donor.id,
          pledgeId: p.id,
          chandaFrom: from || null,
          paperLeaf: onLeaf ? { bookId, leafNo, paperDate: paperDate || null } : null,
          note,
          clientRequestId: requestId.current,
        },
      });
      requestId.current = null;
      void queryClient.invalidateQueries({ queryKey: ['donations'] });
      router.push(`/donations/receipts/${receipt.id}`);
    } catch (err) {
      if (!(err instanceof NetworkError)) requestId.current = null;
      if (err instanceof ApiError && err.status === 400) setError(tCommon('required'));
      else setError(describe(err));
      if (err instanceof ApiError && err.status !== 400) {
        void queryClient.invalidateQueries({ queryKey: ['donations'] });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} noValidate>
      <SectionCard id="pledge-collect" title={t('collect')} hint={t('collectHint')}>
        <MoneyField
          id="chanda-amount"
          label={t('amount')}
          valuePaisa={amount}
          onChange={(v) => {
            setAmount(v);
            changed();
          }}
          hint={t('maxHint', { amount: taka(p.maxPaymentPaisa) })}
          required
          testId="chanda-amount"
        />
        {chips.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {chips.map((c) => (
              <Button
                key={c.key}
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setAmount(c.paisa);
                  changed();
                }}
              >
                {t(c.key === 'dues' ? 'fillDues' : 'fillMonth', { amount: taka(c.paisa) })}
              </Button>
            ))}
          </div>
        )}
        <MonthSelect
          id="chanda-from"
          label={t('from')}
          hint={t('fromHint')}
          value={from}
          onChange={(v) => {
            setFrom(v);
            changed();
          }}
          placeholder={t('oldestFirst')}
          months={startMonths}
        />
        {preview && preview.months.length > 0 && (
          <div className="bg-muted rounded-md p-3 text-sm" data-testid="chanda-preview">
            <p className="font-medium">{t('pays')}</p>
            <ul>
              {preview.months.map((m) => (
                <li key={m.month} className="flex justify-between gap-2">
                  <span>{formatMonth(m.month, locale)}</span>
                  <span className="tabular-nums">{taka(m.amountPaisa)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {preview && preview.leftoverPaisa > 0 && (
          <p className="text-destructive text-sm" role="status">
            {t('tooMuch', { amount: taka(preview.maxPaisa) })}
          </p>
        )}

        <div className="flex flex-wrap gap-2" role="group" aria-label={tReceive('method')}>
          {DONATION_METHODS.map((m) => (
            <ChoiceChip
              key={m}
              type="radio"
              name="chanda-method"
              checked={method === m}
              onChange={() => {
                setMethod(m);
                changed();
              }}
            >
              {tMethod(m)}
            </ChoiceChip>
          ))}
        </div>
        {method !== 'CASH' && (
          <TextField
            id="chanda-reference"
            label={tReceive('reference')}
            hint={tReceive('referenceHint')}
            value={reference}
            onChange={(v) => {
              setReference(v);
              changed();
            }}
            required={needsRef}
            autoComplete="off"
            className="font-mono"
          />
        )}

        <label className="flex min-h-(--control-h) items-center gap-2">
          <input
            type="checkbox"
            className="size-5"
            checked={onLeaf}
            onChange={(e) => {
              setOnLeaf(e.target.checked);
              changed();
            }}
            data-testid="chanda-on-leaf"
          />
          <span>{t('onLeaf')}</span>
        </label>
        {onLeaf && (
          <div className="grid gap-(--gap) rounded-md border p-3 sm:grid-cols-2">
            {books.isError ? (
              <p className="text-destructive text-sm sm:col-span-2">{describe(books.error)}</p>
            ) : books.data && usableBooks.length === 0 ? (
              <p className="text-muted-foreground text-sm sm:col-span-2">{t('noBooks')}</p>
            ) : (
              <SelectField
                id="chanda-book"
                label={t('book')}
                value={bookId}
                onChange={(v) => {
                  setBookId(v);
                  changed();
                }}
                placeholder={t('chooseBook')}
                options={usableBooks.map((b) => ({
                  value: b.id,
                  label: t(b.state === 'ISSUED' ? 'bookOption' : 'bookReturnedOption', {
                    book: b.bookNo,
                    first: String(b.firstLeaf),
                    last: String(b.lastLeaf),
                  }),
                }))}
                required
                className="sm:col-span-2"
              />
            )}
            <TextField
              id="chanda-leaf"
              label={t('leafNo')}
              value={leaf}
              onChange={(v) => {
                setLeaf(v);
                changed();
              }}
              inputMode="numeric"
              autoComplete="off"
              className="font-mono"
              required
            />
            <TextField
              id="chanda-paper-date"
              label={t('paperDate')}
              hint={t('paperDateHint')}
              type="date"
              value={paperDate}
              onChange={(v) => {
                setPaperDate(v);
                changed();
              }}
              max={p.today}
            />
          </div>
        )}
        <TextField
          id="chanda-note"
          label={tReceive('note')}
          value={note}
          onChange={(v) => {
            setNote(v);
            changed();
          }}
        />
        {error && (
          <p className="text-destructive" role="alert" data-testid="chanda-error">
            {error}
          </p>
        )}
        <Button type="submit" size="lg" disabled={saving} data-testid="chanda-submit">
          {saving ? tCommon('saving') : t('submit')}
        </Button>
      </SectionCard>
    </form>
  );
}

/** Every month up to now (and any paid ahead), newest first, with its receipts. */
function Months({ pledge: p }: { pledge: PledgeDetail }) {
  const t = useTranslations('donations.pledge');
  const locale = useLocale() as Locale;
  const taka = (paisa: number) => formatTaka(paisa, locale);
  const shown = p.months
    .filter((m) => m.month <= p.currentMonth || m.paidPaisa > 0)
    .slice()
    .reverse();
  return (
    <SectionCard id="pledge-months" title={t('monthsTitle')}>
      {shown.length === 0 ? (
        <p className="text-muted-foreground">{t('notStarted')}</p>
      ) : (
        <ul className="divide-y" data-testid="pledge-month-list">
          {shown.map((m) => {
            const state =
              m.amountPaisa === 0
                ? 'none'
                : m.remainingPaisa === 0
                  ? 'paid'
                  : m.paidPaisa > 0
                    ? 'part'
                    : 'due';
            return (
              <li
                key={m.month}
                className="flex flex-col gap-1 py-2"
                data-testid="pledge-month"
                data-month={m.month}
                data-state={state}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-medium">
                    {formatMonth(m.month, locale)}
                    {m.month > p.currentMonth && (
                      <span className="text-muted-foreground text-sm"> · {t('advance')}</span>
                    )}
                  </span>
                  <span
                    className={cn(
                      'text-sm tabular-nums',
                      state === 'due' && 'text-destructive font-medium',
                    )}
                  >
                    {state === 'none'
                      ? t('monthNone')
                      : t(`month_${state}`, {
                          paid: taka(m.paidPaisa),
                          asked: taka(m.amountPaisa),
                          left: taka(m.remainingPaisa),
                        })}
                  </span>
                </div>
                {m.payments.length > 0 && (
                  <ul className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
                    {m.payments.map((pay) => (
                      <li key={`${pay.donationId}-${m.month}`}>
                        <Link
                          href={`/donations/receipts/${pay.donationId}`}
                          className="text-link font-mono"
                        >
                          {pay.receiptNumber}
                        </Link>{' '}
                        <span className="tabular-nums">{taka(pay.amountPaisa)}</span>{' '}
                        <span className="text-muted-foreground">
                          {formatDate(pay.receivedOn, locale)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </SectionCard>
  );
}

/** OWNER/ADMIN: the amount or a pause from a month on, the end, the collector and the note. */
function Manage({ pledge: p }: { pledge: PledgeDetail }) {
  const t = useTranslations('donations.pledge');
  const tChanda = useTranslations('donations.chanda');
  const tCommon = useTranslations('donations.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const describe = useDonationError();
  const collectors = useCollectors();
  const collectorName = useCollectorName();
  const key = donationKeys.pledge(session?.tenant?.id, p.id);
  const ended = p.status === 'ENDED';
  const shape = { firstMonth: p.firstMonth, lastMonth: p.lastMonth, terms: p.terms };
  const bounds = termMonthBounds(shape, p.currentMonth);
  const termMonths = monthRange(bounds.min, bounds.max ?? addMonths(bounds.min, 24));
  const [kind, setKind] = useState<'AMOUNT' | 'PAUSE'>('AMOUNT');
  const [termFrom, setTermFrom] = useState('');
  const [termAmount, setTermAmount] = useState<number | null>(lastAmount(shape));
  const [endMonth, setEndMonth] = useState('');
  const [collectorId, setCollectorId] = useState(p.collector?.id ?? '');
  const [note, setNote] = useState(p.note ?? '');
  const [busy, setBusy] = useState<string | null>(null);
  const termRequest = useRef<string | null>(null);
  const endRequest = useRef<string | null>(null);
  const reopenRequest = useRef<string | null>(null);
  // DC-22: an end is never moved later, nor removed, when a past month would ask again.
  const endMonths = monthRange(p.endMin, addMonths(p.currentMonth, 24)).filter(
    (m) => !endChangeAsksPast(p.lastMonth, m, p.currentMonth),
  );
  const reopenPast = endChangeAsksPast(p.lastMonth, null, p.currentMonth);
  const taka = (paisa: number) => formatTaka(paisa, locale);

  const send = async (
    what: string,
    request: { current: string | null } | null,
    path: string,
    method: 'POST' | 'PATCH',
    json: Record<string, unknown>,
    done: string,
  ) => {
    if (request) request.current ??= randomId();
    setBusy(what);
    try {
      const next = await client.api<PledgeDetail>(path, {
        method,
        json: request ? { ...json, clientRequestId: request.current } : json,
      });
      if (request) request.current = null;
      queryClient.setQueryData(key, next);
      toast.success(done);
    } catch (err) {
      if (request && !(err instanceof NetworkError)) request.current = null;
      toast.error(describe(err));
    } finally {
      setBusy(null);
      void queryClient.invalidateQueries({ queryKey: ['donations'] });
    }
  };

  const from = termFrom && termMonths.includes(termFrom) ? termFrom : (termMonths[0] ?? '');
  const submitTerm = (e: FormEvent) => {
    e.preventDefault();
    if (!from || (kind === 'AMOUNT' && (termAmount === null || termAmount <= 0))) {
      toast.error(tCommon('required'));
      return;
    }
    void send(
      'term',
      termRequest,
      `/donations/pledges/${p.id}/terms`,
      'POST',
      kind === 'AMOUNT'
        ? { kind, fromMonth: from, amountPaisa: termAmount }
        : { kind, fromMonth: from },
      kind === 'AMOUNT'
        ? t('termSaved', { amount: taka(termAmount ?? 0), month: formatMonth(from, locale) })
        : t('pauseSaved', { month: formatMonth(from, locale) }),
    );
  };

  const lastChoice = endMonth && endMonths.includes(endMonth) ? endMonth : '';
  return (
    <SectionCard id="pledge-manage" title={t('manage')} hint={t('manageHint')}>
      {!ended && termMonths.length > 0 && (
        <form
          className="flex flex-col gap-(--gap) rounded-md border p-3"
          onSubmit={submitTerm}
          noValidate
          data-testid="pledge-term"
        >
          <div className="flex flex-wrap gap-2" role="group" aria-label={t('change')}>
            {(['AMOUNT', 'PAUSE'] as const).map((k) => (
              <ChoiceChip
                key={k}
                type="radio"
                name="pledge-term-kind"
                checked={kind === k}
                onChange={() => {
                  setKind(k);
                  termRequest.current = null;
                }}
              >
                {k === 'PAUSE' ? t('pause') : p.status === 'PAUSED' ? t('resume') : t('newAmount')}
              </ChoiceChip>
            ))}
          </div>
          <div className="grid gap-(--gap) sm:grid-cols-2">
            {kind === 'AMOUNT' && (
              <MoneyField
                id="pledge-term-amount"
                label={t('perMonth')}
                valuePaisa={termAmount}
                onChange={(v) => {
                  setTermAmount(v);
                  termRequest.current = null;
                }}
                required
              />
            )}
            <MonthSelect
              id="pledge-term-from"
              label={t('fromMonth')}
              hint={t('fromMonthHint')}
              value={from}
              onChange={(v) => {
                setTermFrom(v);
                termRequest.current = null;
              }}
              months={termMonths}
              required
            />
          </div>
          <Button type="submit" variant="outline" className="self-start" disabled={busy !== null}>
            {kind === 'PAUSE' ? t('pause') : t('saveAmount')}
          </Button>
        </form>
      )}

      <div className="flex flex-col gap-(--gap) rounded-md border p-3" data-testid="pledge-end">
        <p className="text-sm">
          {p.lastMonth ? t('endsAt', { month: formatMonth(p.lastMonth, locale) }) : t('openEnded')}
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <MonthSelect
            id="pledge-end-month"
            label={t('lastMonth')}
            hint={t('lastMonthHint')}
            value={lastChoice}
            onChange={(v) => {
              setEndMonth(v);
              endRequest.current = null;
            }}
            placeholder={t('chooseMonth')}
            months={endMonths}
            className="min-w-48 flex-1"
          />
          <Button
            type="button"
            variant="outline"
            disabled={busy !== null || !lastChoice}
            onClick={() =>
              void send(
                'end',
                endRequest,
                `/donations/pledges/${p.id}/end`,
                'POST',
                { lastMonth: lastChoice },
                t('endSaved', { month: formatMonth(lastChoice, locale) }),
              )
            }
          >
            {t('end')}
          </Button>
          {p.lastMonth && !reopenPast && (
            <Button
              type="button"
              variant="ghost"
              disabled={busy !== null}
              onClick={() =>
                void send(
                  'reopen',
                  reopenRequest,
                  `/donations/pledges/${p.id}/end`,
                  'POST',
                  { lastMonth: null },
                  t('reopened'),
                )
              }
            >
              {t('reopen')}
            </Button>
          )}
        </div>
        {p.lastMonth && reopenPast && (
          <p className="text-muted-foreground text-sm" data-testid="pledge-reopen-past">
            {t('reopenPast', { month: formatMonth(p.lastMonth, locale) })}{' '}
            {/* DC-31: a mistaken end is mended by a new pledge, filled from this one. */}
            <Link
              href={`/donations/chanda/new?after=${p.id}`}
              className="text-primary underline"
              data-testid="pledge-continue"
            >
              {t('newPledgeInstead', {
                month: formatMonth(continuationFirstMonth(p.lastMonth, p.currentMonth), locale),
              })}
            </Link>
          </p>
        )}
      </div>

      <div className="grid gap-(--gap) rounded-md border p-3 sm:grid-cols-2">
        <SelectField
          id="pledge-collector-edit"
          label={t('collector')}
          value={collectorId}
          onChange={setCollectorId}
          placeholder={t('noCollector')}
          options={(collectors.data ?? [])
            .filter((c) => c.isActive || c.id === p.collector?.id)
            .map((c) => ({
              value: c.id,
              label: c.isActive ? collectorName(c) : `${collectorName(c)} (${tChanda('inactive')})`,
            }))}
        />
        <TextField id="pledge-note-edit" label={t('note')} value={note} onChange={setNote} />
        <Button
          type="button"
          variant="outline"
          className="self-start"
          disabled={busy !== null}
          onClick={() =>
            void send(
              'edit',
              null,
              `/donations/pledges/${p.id}`,
              'PATCH',
              { collectorId: collectorId || null, note },
              t('saved'),
            )
          }
        >
          {t('save')}
        </Button>
      </div>
    </SectionCard>
  );
}

/** Each version of the amount from a month on: never changed, only followed by another. */
function Terms({ pledge: p }: { pledge: PledgeDetail }) {
  const t = useTranslations('donations.pledge');
  const locale = useLocale() as Locale;
  return (
    <SectionCard id="pledge-terms" title={t('history')}>
      <ol className="flex flex-col gap-1 text-sm" data-testid="pledge-history">
        {p.terms
          .slice()
          .reverse()
          .map((term) => (
            <li key={term.version}>
              {term.amountPaisa === null
                ? t('termPaused', { month: formatMonth(term.fromMonth, locale) })
                : t('termAmount', {
                    month: formatMonth(term.fromMonth, locale),
                    amount: formatTaka(term.amountPaisa, locale),
                  })}{' '}
              <span className="text-muted-foreground">
                · {pick(locale, { nameBn: term.createdBy.nameBn, nameEn: term.createdBy.name })} ·{' '}
                {formatDate(term.createdAt, locale)}
              </span>
            </li>
          ))}
      </ol>
    </SectionCard>
  );
}
