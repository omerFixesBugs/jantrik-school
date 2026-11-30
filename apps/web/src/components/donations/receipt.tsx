'use client';

import { amountInWords, formatDate, formatTaka, type DonationReceipt } from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import type { Locale } from '@/i18n/config';
import { pick } from '@/lib/fees';
import { cn } from '@/lib/utils';

export type DonationReceiptPaper = 'a5' | '80';

/**
 * A donation receipt (docs/donations.md → Receipts), printed alone (`.print-area`) on A5 or
 * 80 mm thermal paper, black on white, like the fee receipt. The fund's name is prominent (a
 * zakat receipt says zakat); the donor's name is shown, never their phone (MD-9). Amounts and
 * dates in Bangla digits in bn; the receipt number and the reference always ASCII (identifiers).
 * A void receipt says VOID in words, with the reason.
 */
export function DonationReceiptView({
  receipt,
  paper = 'a5',
}: {
  receipt: DonationReceipt;
  paper?: DonationReceiptPaper;
}) {
  const t = useTranslations('donations.receipt');
  const tCommon = useTranslations('donations.common');
  const tMethod = useTranslations('donations.method');
  const tKind = useTranslations('donations.kind');
  const locale = useLocale() as Locale;
  const isVoid = receipt.status === 'VOID';
  const narrow = paper === '80';
  const fundName = pick(locale, { nameBn: receipt.fund.nameBn, nameEn: receipt.fund.nameEn });
  return (
    <article
      className={cn(
        'receipt print-area relative mx-auto flex flex-col gap-3 border bg-white p-4 text-black',
        narrow ? 'max-w-[80mm] text-[13px]' : 'max-w-[148mm] text-sm',
      )}
      data-paper={paper}
      data-testid="donation-receipt"
      data-status={receipt.status}
      aria-label={`${t('title')} ${receipt.receiptNumber}`}
    >
      {isVoid && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden"
        >
          <span className="-rotate-12 rounded border-4 border-black px-4 py-1 text-5xl font-bold tracking-wide opacity-25">
            {tCommon('void')}
          </span>
        </div>
      )}
      <header className="flex flex-col items-center gap-0.5 border-b border-black pb-2 text-center">
        <p className="text-base font-bold">{receipt.institute.name}</p>
        <p className="font-semibold">{t('title')}</p>
        <p
          className="mt-1 rounded border border-black px-3 py-0.5 font-bold"
          data-testid="receipt-fund"
        >
          {fundName}
          <span className="font-normal"> · {tKind(receipt.fund.kind)}</span>
        </p>
      </header>

      <dl className={cn('grid gap-x-3 gap-y-1', narrow ? 'grid-cols-1' : 'grid-cols-2')}>
        <div className="flex flex-wrap gap-x-1">
          <dt className="shrink-0">{t('number')}:</dt>
          <dd className="font-mono font-semibold whitespace-nowrap" data-testid="receipt-number">
            {receipt.receiptNumber}
          </dd>
        </div>
        <div className="flex flex-wrap gap-x-1">
          <dt className="shrink-0">{t('date')}:</dt>
          <dd>{formatDate(receipt.receivedOn, locale, 'long')}</dd>
        </div>
        <div className={cn('flex flex-wrap gap-x-1', !narrow && 'col-span-2')}>
          <dt className="shrink-0">{t('donor')}:</dt>
          <dd className="font-semibold" data-testid="receipt-donor">
            {receipt.donor?.name ?? tCommon('anonymous')}
          </dd>
        </div>
      </dl>

      <div className="flex items-baseline justify-between gap-3 border-y border-black py-2">
        <span className="font-semibold">{t('amount')}</span>
        <span className="text-lg font-bold tabular-nums" data-testid="receipt-amount">
          {formatTaka(receipt.amountPaisa, locale)}
        </span>
      </div>
      <p>
        <span className="font-semibold">{t('inWords')}:</span>{' '}
        <span data-testid="receipt-in-words">{amountInWords(receipt.amountPaisa, locale)}</span>
      </p>

      <dl className="grid gap-y-1">
        <div className="flex flex-wrap gap-x-1">
          <dt className="shrink-0">{t('method')}:</dt>
          <dd>{tMethod(receipt.method)}</dd>
        </div>
        {receipt.reference && (
          <div className="flex flex-wrap gap-x-1">
            <dt className="shrink-0">{t('reference')}:</dt>
            <dd className="font-mono break-all">{receipt.reference}</dd>
          </div>
        )}
        {receipt.note && (
          <div className="flex flex-wrap gap-x-1">
            <dt className="shrink-0">{t('note')}:</dt>
            <dd>{receipt.note}</dd>
          </div>
        )}
        <div className="flex flex-wrap gap-x-1">
          <dt className="shrink-0">{t('collectedBy')}:</dt>
          <dd>
            {pick(locale, { nameBn: receipt.collectedBy.nameBn, nameEn: receipt.collectedBy.name })}
          </dd>
        </div>
      </dl>

      {isVoid && receipt.void && (
        <p className="border border-black p-2" data-testid="receipt-void">
          <span className="font-bold">{tCommon('void')}</span> · {t('voidReason')}:{' '}
          {receipt.void.reason} · {t('voidedBy')}:{' '}
          {pick(locale, { nameBn: receipt.void.by.nameBn, nameEn: receipt.void.by.name })} ·{' '}
          {formatDate(receipt.void.at, locale)}
        </p>
      )}
      <p className="text-center">{t('thanks')}</p>
      {!narrow && (
        <p className="mt-6 self-end border-t border-black px-6 pt-1 text-center">
          {t('signature')}
        </p>
      )}
    </article>
  );
}
