'use client';

import { useQuery } from '@tanstack/react-query';
import { BATCH_MAX_RECEIPTS, formatCount, type ReceiptBatch } from '@jantrik/shared';
import { ArrowLeftIcon, PrinterIcon } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense } from 'react';
import { DonationReceiptView, PaperChoice, useReceiptPaper } from '@/components/donations/receipt';
import { DonationsTabs, donationKeys, useDonationError } from '@/components/donations/kit';
import { LoadError } from '@/components/fees/counter/kit';
import { PageGate } from '@/components/page-gate';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { batchApiPath } from '@/lib/chanda';

export default function DonationReceiptsPrintPage() {
  return (
    <PageGate page="donations">
      <div className="flex flex-col gap-(--section-gap)">
        <DonationsTabs />
        <Suspense>
          <PrintBatch />
        </Suspense>
      </div>
    </PageGate>
  );
}

/**
 * Recorded receipts printed together (DC-16): the chosen ones, or a day's, each on its own A5
 * sheet or one after another on 80 mm paper, exactly as each receipt prints alone (a void one
 * says VOID).
 */
function PrintBatch() {
  const t = useTranslations('donations.batch');
  const tCommon = useTranslations('donations.common');
  const locale = useLocale() as Locale;
  const params = useSearchParams();
  const { client, session } = useAuth();
  const describe = useDonationError();
  const [paper, setPaper] = useReceiptPaper();
  const path = batchApiPath(params);
  const batch = useQuery({
    queryKey: donationKeys.batch(session?.tenant?.id, path ?? ''),
    queryFn: () => client.api<ReceiptBatch>(path!),
    enabled: !!path,
  });
  if (!path) {
    return <LoadError message={tCommon('notFound')} />;
  }
  if (batch.isPending) return <Skeleton className="mx-auto h-[28rem] w-full max-w-[148mm]" />;
  if (batch.isError) {
    const gone = batch.error instanceof ApiError && batch.error.status === 404;
    return (
      <LoadError
        message={gone ? tCommon('notFound') : `${tCommon('loadFailed')} ${describe(batch.error)}`}
        onRetry={gone ? undefined : () => void batch.refetch()}
      />
    );
  }
  const { receipts, total } = batch.data;
  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="batch-print-page">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <ButtonLink href="/donations/receipts" variant="ghost" size="sm" className="-ms-2">
          <ArrowLeftIcon aria-hidden className="rtl:rotate-180" />
          {tCommon('back')}
        </ButtonLink>
        <div className="flex flex-wrap items-center gap-2">
          <PaperChoice paper={paper} onChange={setPaper} />
          <Button
            onClick={() => window.print()}
            disabled={receipts.length === 0}
            data-testid="batch-print"
          >
            <PrinterIcon aria-hidden />
            {t('print', { count: formatCount(receipts.length, locale) })}
          </Button>
        </div>
      </div>
      {total > receipts.length && (
        <p className="text-sm print:hidden" role="status">
          {t('overLimit', {
            shown: formatCount(BATCH_MAX_RECEIPTS, locale),
            total: formatCount(total, locale),
          })}
        </p>
      )}
      {receipts.length === 0 ? (
        <p className="text-muted-foreground">{t('none')}</p>
      ) : (
        <div
          className="receipt-batch flex min-w-0 flex-col gap-6 overflow-x-auto print:overflow-visible"
          data-testid="receipt-batch"
          data-paper={paper}
        >
          {receipts.map((r) => (
            <DonationReceiptView key={r.id} receipt={r} paper={paper} />
          ))}
        </div>
      )}
    </div>
  );
}
