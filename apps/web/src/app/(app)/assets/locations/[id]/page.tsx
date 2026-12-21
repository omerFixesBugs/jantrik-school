'use client';

import { formatCount, formatDate, formatIdentifier, type AssetList } from '@jantrik/shared';
import { PrinterIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import {
  AssetsNotice,
  BackLink,
  ConditionPill,
  StatusPill,
  useAssetLocations,
  useAssetsError,
  useAssetsQuery,
} from '@/components/assets/kit';
import { PageGate } from '@/components/page-gate';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { idParam } from '@/lib/admission-leads';
import { named, personName } from '@/lib/assets';
import { idPart } from '@/lib/documents/ids';
import { useMeContext } from '@/lib/hooks';

/**
 * A room's list (P2-6.7): every asset at one location, to check against the room or to print and
 * pin up (A4, the list's limit of rows).
 */
export default function AssetLocationPage() {
  return (
    <PageGate page="assets">
      <LocationGate />
    </PageGate>
  );
}

function LocationGate() {
  const t = useTranslations('assets.room');
  const id = idParam(useParams<{ id: string }>().id);
  return id ? <Room id={id} /> : <AssetsNotice>{t('notFound')}</AssetsNotice>;
}

function Room({ id }: { id: string }) {
  const t = useTranslations('assets.room');
  const tc = useTranslations('assets.common');
  const locale = useLocale() as Locale;
  const describe = useAssetsError();
  const { data: context } = useMeContext();
  const locations = useAssetLocations();
  const q = useAssetsQuery<AssetList>(`/assets?locationId=${idPart(id)}`);
  const location = locations.data?.find((l) => l.id === id.toLowerCase());
  if (locations.data && !location) {
    return (
      <div className="flex flex-col gap-4">
        <BackLink href="/assets" label={tc('back')} />
        <AssetsNotice>{t('notFound')}</AssetsNotice>
      </div>
    );
  }
  if (q.isError) return <AssetsNotice>{describe(q.error)}</AssetsNotice>;
  if (!q.data || !location) return <Skeleton className="h-96 rounded-xl" />;
  const name = named(location, locale);
  const items = q.data.items;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <BackLink href="/assets/summary" label={t('back')} />
        <Button
          variant="outline"
          onClick={() => window.print()}
          disabled={items.length === 0}
          data-testid="room-print"
        >
          <PrinterIcon aria-hidden />
          {t('print')}
        </Button>
      </div>
      <div className="assets-print assets-print-room print-area flex flex-col gap-3">
        <header className="flex flex-col gap-0.5">
          <span className="text-muted-foreground hidden text-sm print:block">
            {context?.tenant.name}
          </span>
          <h2 className="text-xl font-semibold break-words" data-testid="room-name">
            {name}
          </h2>
          <p className="text-muted-foreground text-sm">
            {q.data.truncated
              ? t('cut', {
                  shown: formatCount(items.length, locale),
                  total: formatCount(q.data.total, locale),
                })
              : t('count', { count: q.data.total, shown: formatCount(q.data.total, locale) })}
            {' · '}
            {formatDate(q.data.today, locale, 'medium')}
          </p>
        </header>
        {items.length === 0 ? (
          <p className="bg-card text-muted-foreground rounded-xl border p-6 text-center">
            {t('empty')}
          </p>
        ) : (
          <div className="bg-card overflow-x-auto rounded-xl border shadow-xs print:overflow-visible">
            <table className="w-full text-sm" data-testid="room-table">
              <thead className="text-muted-foreground text-start">
                <tr className="border-b">
                  <th className="p-2 text-start font-medium">{t('tag')}</th>
                  <th className="p-2 text-start font-medium">{t('name')}</th>
                  <th className="p-2 text-start font-medium">{t('custodian')}</th>
                  <th className="p-2 text-start font-medium">{t('condition')}</th>
                  <th className="p-2 text-start font-medium">{t('status')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((a) => (
                  <tr key={a.id} className="border-b last:border-0" data-tag={a.tagCode}>
                    <td className="p-2 font-mono whitespace-nowrap">
                      <Link href={`/assets/${idPart(a.id)}`} className="text-link hover:underline">
                        {formatIdentifier(a.tagCode)}
                      </Link>
                    </td>
                    <td className="p-2 break-words">{a.name}</td>
                    <td className="p-2">{personName(a.custodian, locale) || '—'}</td>
                    <td className="p-2">
                      <ConditionPill condition={a.condition} />
                    </td>
                    <td className="p-2">
                      <StatusPill status={a.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
