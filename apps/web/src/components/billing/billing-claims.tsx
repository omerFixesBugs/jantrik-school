'use client';

import {
  formatBdPhone,
  formatDate,
  formatTaka,
  type BillingClaim,
  type BillingClaimStatus,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { Pill, type PillTone } from '@/components/kit/pill';
import type { Locale } from '@/i18n/config';

// The owner's bKash claims and the steps to pay on /billing (self-serve step 5b, SS-5b.15). Loaded
// with the claim form (billing-pay.tsx), not with the page.

const TONE: Record<BillingClaimStatus, PillTone> = {
  PENDING: 'warning',
  APPROVED: 'success',
  REJECTED: 'destructive',
};

/**
 * How to pay an invoice by bKash: Send Money of what is due to Jantrik's number, with the
 * invoice's reference, then the TrxID from bKash's message below. The number and the reference in
 * ASCII digits (they are typed into bKash as they are).
 */
export function BillingPaySteps({
  amountPaisa,
  bkashNumber,
  reference,
}: {
  amountPaisa: number;
  bkashNumber: string;
  reference: string;
}) {
  const t = useTranslations('billing');
  const locale = useLocale() as Locale;
  return (
    <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm marker:font-semibold">
      <li>{t('payStep1')}</li>
      <li>
        {t('payStep2', {
          amount: formatTaka(amountPaisa, locale),
          number: formatBdPhone(bkashNumber),
        })}
      </li>
      <li>{t('payStep3', { reference })}</li>
      <li>{t('payStep4')}</li>
    </ol>
  );
}

/**
 * An invoice's claims, newest first: waiting ("we check bKash payments by hand"), approved, or
 * rejected with the admin's reason. Nothing when there are none.
 */
export function BillingClaimList({ claims }: { claims: BillingClaim[] }) {
  const t = useTranslations('billing');
  const locale = useLocale() as Locale;
  if (claims.length === 0) return null;
  return (
    <ul className="flex flex-col divide-y rounded-lg border" data-testid="billing-claims">
      {claims.map((c) => (
        <li
          key={c.id}
          className="flex flex-col gap-1 px-3 py-2.5 text-sm"
          data-status={c.status}
          data-testid="billing-claim"
        >
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Pill tone={TONE[c.status]}>{t(`claimStatus_${c.status}`)}</Pill>
            <span className="font-mono tracking-wide" dir="ltr">
              {c.trxId}
            </span>
            <span className="font-semibold tabular-nums">{formatTaka(c.amountPaisa, locale)}</span>
            <span className="text-muted-foreground">
              {formatDate(c.createdAt, locale, 'medium')}
            </span>
          </span>
          <span className="text-muted-foreground">
            {c.status === 'PENDING'
              ? t('claimWaiting')
              : c.status === 'APPROVED'
                ? t('claimApproved')
                : t('claimRejected', { reason: c.rejectReason ?? '' })}
          </span>
        </li>
      ))}
    </ul>
  );
}
