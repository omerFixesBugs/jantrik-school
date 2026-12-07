'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatTaka, type DonationReceipt } from '@jantrik/shared';
import { ArrowLeftIcon, BanIcon, HandHeartIcon, PrinterIcon } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  DonationsTabs,
  donationKeys,
  useDonationError,
  useDonationRoles,
} from '@/components/donations/kit';
import { DonationReceiptView, PaperChoice, useReceiptPaper } from '@/components/donations/receipt';
import { LoadError, StatusPill } from '@/components/fees/counter/kit';
import { ReasonDialog } from '@/components/fees/counter/reason-dialog';
import { PageGate } from '@/components/page-gate';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';

export default function DonationReceiptPage() {
  return (
    <PageGate page="donations">
      <div className="flex flex-col gap-(--section-gap)">
        <DonationsTabs />
        <ReceiptScreen />
      </div>
    </PageGate>
  );
}

/** A donation receipt: paper, print; OWNER/ADMIN may void it with a reason (then it says VOID). */
function ReceiptScreen() {
  const t = useTranslations('donations.receipt');
  const tCommon = useTranslations('donations.common');
  const locale = useLocale() as Locale;
  const describe = useDonationError();
  const queryClient = useQueryClient();
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const { manages } = useDonationRoles();
  const { id } = useParams<{ id: string }>();
  const key = donationKeys.receipt(tenantId, id);
  const receipt = useQuery({
    queryKey: key,
    queryFn: () => client.api<DonationReceipt>(`/donations/receipts/${id}`),
  });
  const [paper, setPaper] = useReceiptPaper();
  const [voiding, setVoiding] = useState(false);

  if (receipt.isPending) {
    return <Skeleton className="mx-auto h-[28rem] w-full max-w-[148mm]" aria-busy="true" />;
  }
  if (receipt.isError) {
    const gone = receipt.error instanceof ApiError && receipt.error.status === 404;
    return (
      <LoadError
        message={gone ? tCommon('notFound') : `${tCommon('loadFailed')} ${describe(receipt.error)}`}
        onRetry={gone ? undefined : () => void receipt.refetch()}
      />
    );
  }
  const r = receipt.data;
  const isVoid = r.status === 'VOID';
  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="donation-receipt-page">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <ButtonLink
          href={
            r.chanda ? `/donations/chanda/${r.chanda.pledgeId}` : `/donations/funds/${r.fund.id}`
          }
          variant="ghost"
          size="sm"
          className="-ms-2"
        >
          <ArrowLeftIcon aria-hidden className="rtl:rotate-180" />
          {tCommon('back')}
        </ButtonLink>
        <div className="flex flex-wrap items-center gap-2">
          <PaperChoice paper={paper} onChange={setPaper} />
          <Button onClick={() => window.print()} data-testid="donation-print">
            <PrinterIcon aria-hidden />
            {tCommon('print')}
          </Button>
          {manages && !isVoid && (
            <Button
              variant="destructive"
              onClick={() => setVoiding(true)}
              data-testid="donation-void-open"
            >
              <BanIcon aria-hidden />
              {t('voidOpen')}
            </Button>
          )}
        </div>
      </div>

      {isVoid && r.void && (
        <p className="flex flex-wrap items-center gap-2 text-sm print:hidden" role="status">
          <StatusPill kind="void">{tCommon('void')}</StatusPill>
          <span className="text-muted-foreground">{t('isVoid', { reason: r.void.reason })}</span>
        </p>
      )}

      <div className="min-w-0 overflow-x-auto print:overflow-visible">
        <DonationReceiptView receipt={r} paper={paper} />
      </div>

      <ButtonLink
        href={`/donations/receive?fund=${r.fund.id}`}
        variant="outline"
        className="self-center print:hidden"
      >
        <HandHeartIcon aria-hidden />
        {t('next')}
      </ButtonLink>

      {voiding && (
        <ReasonDialog
          open
          onOpenChange={(open) => !open && setVoiding(false)}
          title={t('voidTitle', { number: r.receiptNumber })}
          description={t('voidText', { amount: formatTaka(r.amountPaisa, locale) })}
          confirmLabel={t('voidConfirm')}
          testId="donation-void-dialog"
          reasonTestId="donation-void-reason"
          confirmTestId="donation-void-confirm"
          errorText={describe}
          onConfirm={async (reason) => {
            try {
              const next = await client.api<DonationReceipt>(`/donations/receipts/${r.id}/void`, {
                method: 'POST',
                json: { reason },
              });
              queryClient.setQueryData(key, next);
              toast.success(t('voided', { number: r.receiptNumber }));
              setVoiding(false);
            } finally {
              void queryClient.invalidateQueries({ queryKey: ['donations'] });
            }
          }}
        />
      )}
    </div>
  );
}
