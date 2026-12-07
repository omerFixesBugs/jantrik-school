'use client';

import { useQuery } from '@tanstack/react-query';
import {
  BATCH_MAX_RECEIPTS,
  formatCount,
  formatMonth,
  formatTaka,
  type ReceiptBatch,
} from '@jantrik/shared';
import { PrinterIcon, ReceiptTextIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  useCollectorName,
  useCollectors,
  useInstituteToday,
} from '@/components/donations/chanda-kit';
import {
  DonationsTabs,
  donationKeys,
  useDonationError,
  useFundName,
} from '@/components/donations/kit';
import { EmptyState, LoadError } from '@/components/fees/counter/kit';
import { SelectField, TextField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { batchPrintHref, queryString } from '@/lib/chanda';
import { cn } from '@/lib/utils';

export default function DonationReceiptsPage() {
  return (
    <PageGate page="donations">
      <div className="flex flex-col gap-(--section-gap)">
        <DonationsTabs />
        <Receipts />
      </div>
    </PageGate>
  );
}

/**
 * A day's recorded receipts (DC-16: never money that was not recorded), of everyone, of who
 * recorded them, or of a field collector; chosen ones or all of them printed together.
 */
function Receipts() {
  const t = useTranslations('donations.batch');
  const tCommon = useTranslations('donations.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const describe = useDonationError();
  const fundName = useFundName();
  const collectorName = useCollectorName();
  const collectors = useCollectors();
  const today = useInstituteToday();
  const [date, setDate] = useState('');
  const [collectorId, setCollectorId] = useState('');
  const [mine, setMine] = useState(false);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const day = date || today?.today || '';
  const recordedById = mine ? (session?.user.id ?? null) : null;
  const q = queryString({ date: day, collectorId, recordedById });
  const batch = useQuery({
    queryKey: donationKeys.batch(session?.tenant?.id, q),
    queryFn: () => client.api<ReceiptBatch>(`/donations/receipts/batch?${q}`),
    enabled: !!day,
  });
  const taka = (paisa: number) => formatTaka(paisa, locale);
  const reset = () => setChosen(new Set());
  const receipts = batch.data?.receipts ?? [];
  const picked = receipts.filter((r) => chosen.has(r.id)).map((r) => r.id);
  const allPicked = receipts.length > 0 && picked.length === receipts.length;

  return (
    <div className="flex flex-col gap-(--section-gap)">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">{t('title')}</h1>
        <p className="text-muted-foreground max-w-prose text-sm">{t('subtitle')}</p>
      </div>
      <div className="grid gap-(--gap) sm:grid-cols-3">
        <TextField
          id="batch-date"
          label={t('date')}
          type="date"
          value={day}
          onChange={(v) => {
            setDate(v);
            reset();
          }}
          max={today?.today}
        />
        <SelectField
          id="batch-collector"
          label={t('collector')}
          hint={t('collectorHint')}
          value={collectorId}
          onChange={(v) => {
            setCollectorId(v);
            reset();
          }}
          placeholder={t('anyCollector')}
          options={(collectors.data ?? []).map((c) => ({ value: c.id, label: collectorName(c) }))}
        />
        <label className="flex min-h-(--control-h) items-center gap-2 self-end">
          <input
            type="checkbox"
            className="size-5"
            checked={mine}
            onChange={(e) => {
              setMine(e.target.checked);
              reset();
            }}
          />
          <span>{t('mine')}</span>
        </label>
      </div>

      {batch.isPending ? (
        <Skeleton className="h-48 w-full" />
      ) : batch.isError ? (
        <LoadError
          message={`${tCommon('loadFailed')} ${describe(batch.error)}`}
          onRetry={() => void batch.refetch()}
        />
      ) : receipts.length === 0 ? (
        <EmptyState icon={ReceiptTextIcon} title={t('none')} testId="batch-empty" />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex min-h-(--control-h) items-center gap-2">
              <input
                type="checkbox"
                className="size-5"
                checked={allPicked}
                onChange={(e) =>
                  setChosen(e.target.checked ? new Set(receipts.map((r) => r.id)) : new Set())
                }
                data-testid="batch-all"
              />
              <span>{t('chooseAll', { count: formatCount(receipts.length, locale) })}</span>
            </label>
            <div className="flex flex-wrap gap-2">
              <ButtonLink
                href={batchPrintHref({ ids: picked })}
                aria-disabled={picked.length === 0}
                tabIndex={picked.length === 0 ? -1 : undefined}
                className={cn(picked.length === 0 && 'pointer-events-none opacity-50')}
                data-testid="batch-print-chosen"
              >
                <PrinterIcon aria-hidden />
                {t('printChosen', { count: formatCount(picked.length, locale) })}
              </ButtonLink>
              <ButtonLink
                href={batchPrintHref({ date: day, collectorId, recordedById })}
                variant="outline"
                data-testid="batch-print-all"
              >
                <PrinterIcon aria-hidden />
                {t('printAll', { count: formatCount(receipts.length, locale) })}
              </ButtonLink>
            </div>
          </div>
          {batch.data.total > receipts.length && (
            <p className="text-sm" role="status">
              {t('overLimit', {
                shown: formatCount(BATCH_MAX_RECEIPTS, locale),
                total: formatCount(batch.data.total, locale),
              })}
            </p>
          )}
          <ul className="bg-card rounded-card divide-y border" data-testid="batch-list">
            {receipts.map((r) => (
              <li key={r.id} className="flex items-start gap-3 p-3">
                <input
                  type="checkbox"
                  className="mt-1 size-5 shrink-0"
                  checked={chosen.has(r.id)}
                  aria-label={t('choose', { number: r.receiptNumber })}
                  onChange={(e) => {
                    const next = new Set(chosen);
                    if (e.target.checked) next.add(r.id);
                    else next.delete(r.id);
                    setChosen(next);
                  }}
                  data-testid="batch-choose"
                />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <Link
                      href={`/donations/receipts/${r.id}`}
                      className="text-link font-mono font-medium"
                    >
                      {r.receiptNumber}
                    </Link>
                    <span className="font-semibold tabular-nums">{taka(r.amountPaisa)}</span>
                  </div>
                  <span className="text-sm break-words">
                    {r.donor?.name ?? tCommon('anonymous')} · {fundName(r.fund)}
                  </span>
                  {r.chanda && (
                    <span className="text-muted-foreground text-sm">
                      {r.chanda.months.map((m) => formatMonth(m.month, locale)).join(', ')}
                    </span>
                  )}
                  {r.paperLeaf && (
                    <span className="text-muted-foreground font-mono text-sm">
                      {r.paperLeaf.bookNo} / {r.paperLeaf.leafNo}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
