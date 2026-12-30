'use client';

import {
  formatBdPhone,
  formatCount,
  formatDate,
  formatTaka,
  formatTime,
  type PaymentClaimStatus,
  type PlatformPaymentClaim,
  type PlatformPaymentClaimPage,
} from '@jantrik/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, XIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useState } from 'react';
import { ChoiceChip, SectionCard } from '@/components/form-kit';
import { Pill, type PillTone } from '@/components/kit/pill';
import { calendarDate, usePlatformError } from '@/components/platform/institute-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { CLAIM_FILTERS, claimActions, type ClaimFilter } from '@/lib/platform/payment-claims';
import { platformApi } from '@/lib/platform/platform-api';

// Opened from a row: approving or rejecting loads then, not with the page.
const ClaimDecisionDialog = dynamic(
  () => import('@/components/platform/claim-decision-dialog').then((m) => m.ClaimDecisionDialog),
  { loading: () => null },
);

const PAGE_SIZE = 25;
const TONE: Record<PaymentClaimStatus, PillTone> = {
  PENDING: 'warning',
  APPROVED: 'success',
  REJECTED: 'destructive',
};

/**
 * "Payments to check" (self-serve step 5b, docs/plans/self-serve-saas.md → SS-5b.7 to SS-5b.10):
 * the owners' bKash claims, waiting ones first (oldest first), then the decided ones. Any admin
 * with a session checks each against Jantrik's bKash statement by hand, then approves it (a
 * payment of the amount they confirm, through the payment form's own SQL) or rejects it with a
 * reason the owner sees.
 */
export default function PlatformPaymentClaimsPage() {
  const t = useTranslations('platformClaims');
  const locale = useLocale() as Locale;
  const explain = usePlatformError();
  const [filter, setFilter] = useState<ClaimFilter>('PENDING');
  const [paging, setPaging] = useState({ filter, page: 1 });
  const page = paging.filter === filter ? paging.page : 1;
  const [open, setOpen] = useState<{
    claim: PlatformPaymentClaim;
    action: 'approve' | 'reject';
  } | null>(null);
  const params = new URLSearchParams({
    status: filter,
    page: String(page),
    pageSize: String(PAGE_SIZE),
  });
  const list = useQuery({
    queryKey: ['platform-payment-claims', params.toString()],
    queryFn: () => platformApi<PlatformPaymentClaimPage>(`/platform/payment-claims?${params}`),
    placeholderData: keepPreviousData,
  });
  const last = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.pageSize)) : 1;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="font-heading text-2xl font-semibold">{t('title')}</h1>
        <p className="text-muted-foreground max-w-prose">{t('hint')}</p>
      </div>
      <SectionCard id="payment-claims" title={t('listTitle')}>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('filter')}>
          {CLAIM_FILTERS.map((f) => (
            <ChoiceChip
              key={f}
              type="radio"
              name="claim-filter"
              checked={filter === f}
              onChange={() => setFilter(f)}
            >
              {t(`filter_${f}`)}
            </ChoiceChip>
          ))}
        </div>
        {list.isPending ? (
          <Skeleton className="h-40" />
        ) : list.isError ? (
          <Alert variant="destructive">
            <AlertDescription>{explain(list.error)}</AlertDescription>
          </Alert>
        ) : list.data.items.length === 0 ? (
          <p className="text-muted-foreground" data-testid="claims-empty">
            {filter === 'PENDING' ? t('emptyWaiting') : t('empty')}
          </p>
        ) : (
          <>
            <ul className="flex flex-col divide-y rounded-lg border" data-testid="claims">
              {list.data.items.map((c) => (
                <ClaimRow
                  key={c.id}
                  claim={c}
                  locale={locale}
                  onDecide={(action) => setOpen({ claim: c, action })}
                />
              ))}
            </ul>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-muted-foreground text-sm">
                {t('count', { count: formatCount(list.data.total, locale), n: list.data.total })}
              </p>
              {last > 1 && (
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    disabled={page <= 1}
                    onClick={() => setPaging({ filter, page: page - 1 })}
                  >
                    <ChevronLeftIcon aria-hidden />
                    {t('previous')}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={page >= last}
                    onClick={() => setPaging({ filter, page: page + 1 })}
                  >
                    {t('next')}
                    <ChevronRightIcon aria-hidden />
                  </Button>
                </div>
              )}
            </div>
          </>
        )}
      </SectionCard>
      {open && (
        <ClaimDecisionDialog
          claim={open.claim}
          action={open.action}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}

/** One claim: who, which invoice, what was sent, and its decision or the actions. */
function ClaimRow({
  claim: c,
  locale,
  onDecide,
}: {
  claim: PlatformPaymentClaim;
  locale: Locale;
  onDecide: (action: 'approve' | 'reject') => void;
}) {
  const t = useTranslations('platformClaims');
  const actions = claimActions(c);
  const when = (iso: string) =>
    `${formatDate(new Date(iso), locale, 'medium')} · ${formatTime(new Date(iso), locale)}`;
  const claimer = c.claimedBy
    ? locale === 'bn' && c.claimedBy.nameBn
      ? c.claimedBy.nameBn
      : c.claimedBy.name
    : null;
  return (
    <li
      className="flex flex-col gap-2 px-3 py-3 text-sm"
      data-testid="claim-row"
      data-status={c.status}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <Link
            href={`/platform/institutes/${c.tenant.id}`}
            className="text-link font-medium underline-offset-4 hover:underline"
          >
            {c.tenant.name}
          </Link>
          <span className="text-muted-foreground">{c.tenant.slug}</span>
        </span>
        <Pill tone={TONE[c.status]}>{t(`status_${c.status}`)}</Pill>
      </div>
      <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[max-content_1fr]">
        <dt className="text-muted-foreground">{t('claimed')}</dt>
        <dd className="flex flex-wrap gap-x-3">
          <span className="font-semibold tabular-nums">{formatTaka(c.amountPaisa, locale)}</span>
          <span className="font-mono tracking-wide" dir="ltr" data-testid="claim-trx">
            {c.trxId}
          </span>
          <span dir="ltr">{formatBdPhone(c.senderNumber)}</span>
        </dd>
        <dt className="text-muted-foreground">{t('invoice')}</dt>
        <dd className="flex flex-wrap gap-x-3">
          <span className="font-mono tracking-wide" dir="ltr">
            {c.invoice.reference}
          </span>
          <span>
            {t('invoicePeriod', {
              from: formatDate(calendarDate(c.invoice.periodStart), locale, 'medium'),
              to: formatDate(calendarDate(c.invoice.periodEnd), locale, 'medium'),
            })}
          </span>
          <span>
            {t('invoiceAmounts', {
              total: formatTaka(c.invoice.totalPaisa, locale),
              paid: formatTaka(c.invoice.paidPaisa, locale),
            })}
          </span>
          {c.invoice.status !== 'ISSUED' && (
            <span className="text-warning font-medium">{t(`invoice_${c.invoice.status}`)}</span>
          )}
        </dd>
        <dt className="text-muted-foreground">{t('by')}</dt>
        <dd>
          {claimer ? `${claimer} · ` : ''}
          {when(c.createdAt)}
        </dd>
        {c.decidedAt && (
          <>
            <dt className="text-muted-foreground">{t('decided')}</dt>
            <dd>
              {c.decidedBy ? `${c.decidedBy} · ` : ''}
              {when(c.decidedAt)}
              {c.rejectReason && ` · ${t('reason', { reason: c.rejectReason })}`}
            </dd>
          </>
        )}
      </dl>
      {actions.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {actions.includes('approve') && (
            <Button size="sm" onClick={() => onDecide('approve')} data-testid="claim-approve">
              <CheckIcon aria-hidden />
              {t('approve')}
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() => onDecide('reject')}
            data-testid="claim-reject"
          >
            <XIcon aria-hidden />
            {t('reject')}
          </Button>
        </div>
      )}
    </li>
  );
}
