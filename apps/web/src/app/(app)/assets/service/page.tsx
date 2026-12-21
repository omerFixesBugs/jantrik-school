'use client';

import {
  ASSET_LIMITS,
  formatCount,
  formatDate,
  formatIdentifier,
  type AssetServiceDue,
} from '@jantrik/shared';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import {
  AssetsNotice,
  BackLink,
  ServicePill,
  useAssetsError,
  useAssetsQuery,
} from '@/components/assets/kit';
import { PageGate } from '@/components/page-gate';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { named } from '@/lib/assets';
import { idPart } from '@/lib/documents/ids';

/**
 * Service due (P2-6.6): assets on hand whose next service is past or within the next 7 days, the
 * earliest first.
 */
export default function AssetServicePage() {
  return (
    <PageGate page="assets">
      <Service />
    </PageGate>
  );
}

function Service() {
  const t = useTranslations('assets.service');
  const tc = useTranslations('assets.common');
  const locale = useLocale() as Locale;
  const describe = useAssetsError();
  const q = useAssetsQuery<AssetServiceDue>('/assets/service-due');
  return (
    <div className="flex flex-col gap-4">
      <BackLink href="/assets" label={tc('back')} />
      <p className="text-muted-foreground max-w-prose">
        {t('intro', { days: formatCount(ASSET_LIMITS.serviceDueDays, locale) })}
      </p>
      {q.isError ? (
        <AssetsNotice>{describe(q.error)}</AssetsNotice>
      ) : !q.data ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : q.data.rows.length === 0 ? (
        <p className="bg-card text-muted-foreground rounded-xl border p-6 text-center">
          {t('none')}
        </p>
      ) : (
        <>
          {q.data.truncated && (
            <AssetsNotice>
              {t('cut', { shown: formatCount(q.data.rows.length, locale) })}
            </AssetsNotice>
          )}
          <ul className="flex flex-col gap-2" data-testid="service-list">
            {q.data.rows.map((a) => (
              <li key={a.id}>
                <Link
                  href={`/assets/${idPart(a.id)}`}
                  className="bg-card hover:bg-muted flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 shadow-xs transition-colors"
                  data-testid="service-row"
                  data-tag={a.tagCode}
                >
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-mono text-sm font-medium">
                        {formatIdentifier(a.tagCode)}
                      </span>
                      <span className="font-medium break-words">{a.name}</span>
                    </span>
                    <span className="text-muted-foreground text-sm break-words">
                      {[named(a.location, locale), named(a.category, locale)]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  <span className="flex flex-wrap items-center gap-2 text-sm">
                    {a.nextServiceOn && formatDate(a.nextServiceOn, locale, 'medium')}
                    <ServicePill on={a.nextServiceOn} today={q.data.today} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
