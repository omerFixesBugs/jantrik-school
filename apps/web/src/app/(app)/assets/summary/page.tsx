'use client';

import {
  ASSET_CONDITIONS,
  ASSET_STATUSES,
  formatCount,
  type AssetCountRow,
  type AssetSummary,
} from '@jantrik/shared';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { SectionCard } from '@/components/form-kit';
import {
  AssetsNotice,
  BackLink,
  Stat,
  useAssetsError,
  useAssetsQuery,
} from '@/components/assets/kit';
import { PageGate } from '@/components/page-gate';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { named } from '@/lib/assets';
import { idPart } from '@/lib/documents/ids';

/**
 * The summary (P2-6.7): how many assets, by status, and of those on hand (not lost or disposed)
 * by condition, category and location; service due and open problems link to their lists.
 */
export default function AssetSummaryPage() {
  return (
    <PageGate page="assets">
      <Summary />
    </PageGate>
  );
}

function Summary() {
  const t = useTranslations('assets.summary');
  const tc = useTranslations('assets.common');
  const locale = useLocale() as Locale;
  const describe = useAssetsError();
  const q = useAssetsQuery<AssetSummary>('/assets/summary');
  if (q.isError) return <AssetsNotice>{describe(q.error)}</AssetsNotice>;
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />;
  const s = q.data;
  const counts = (rows: { key: string; label: string; count: number; href?: string }[]) => (
    <ul className="flex flex-col divide-y">
      {rows.map((r) => (
        <li key={r.key} className="flex items-center justify-between gap-3 py-2">
          {r.href ? (
            <Link href={r.href} className="text-link break-words hover:underline">
              {r.label}
            </Link>
          ) : (
            <span className="break-words">{r.label}</span>
          )}
          <span className="tabular-nums">{formatCount(r.count, locale)}</span>
        </li>
      ))}
    </ul>
  );
  const byList = (rows: AssetCountRow[], key: 'categoryId' | 'locationId') =>
    rows.length === 0 ? (
      <p className="text-muted-foreground text-sm">{t('nothing')}</p>
    ) : (
      counts(
        rows.map((r) => ({
          key: r.item?.id ?? 'none',
          label: r.item ? named(r.item, locale) : tc('none'),
          count: r.count,
          href: r.item
            ? key === 'locationId'
              ? `/assets/locations/${idPart(r.item.id)}`
              : `/assets?categoryId=${idPart(r.item.id)}`
            : undefined,
        })),
      )
    );

  return (
    <div className="flex flex-col gap-5">
      <BackLink href="/assets" label={tc('back')} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label={t('total')} value={s.total} testId="summary-total" />
        <Stat label={t('onHand')} value={s.onHand} testId="summary-on-hand" />
        <Stat
          label={t('openProblems')}
          value={s.openProblems}
          tone="destructive"
          href="/assets/problems"
          testId="summary-problems"
        />
        <Stat
          label={t('serviceDue')}
          value={s.serviceDue}
          tone="warning"
          href="/assets/service"
          testId="summary-service-due"
        />
        <Stat
          label={t('serviceOverdue')}
          value={s.serviceOverdue}
          tone="destructive"
          href="/assets/service"
          testId="summary-service-overdue"
        />
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <SectionCard id="summary-status" title={t('byStatus')}>
          {counts(
            ASSET_STATUSES.map((st) => ({
              key: st,
              label: tc(`status.${st}`),
              count: s.byStatus[st],
              href: `/assets?status=${st}`,
            })),
          )}
        </SectionCard>
        <SectionCard id="summary-condition" title={t('byCondition')} hint={t('onHandHint')}>
          {counts(
            ASSET_CONDITIONS.map((c) => ({
              key: c,
              label: tc(`condition.${c}`),
              count: s.byCondition[c],
              href: `/assets?condition=${c}`,
            })),
          )}
        </SectionCard>
        <SectionCard id="summary-category" title={t('byCategory')} hint={t('onHandHint')}>
          {byList(s.byCategory, 'categoryId')}
        </SectionCard>
        <SectionCard id="summary-location" title={t('byLocation')} hint={t('onHandHint')}>
          {byList(s.byLocation, 'locationId')}
        </SectionCard>
      </div>
    </div>
  );
}
