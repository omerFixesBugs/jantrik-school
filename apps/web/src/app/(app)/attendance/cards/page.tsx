'use client';

import { LockIcon } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Suspense, useState } from 'react';
import { AttendanceTabs, isAdminRole } from '@/components/attendance/attendance-tabs';
import { CardsCsvMenu } from '@/components/devices/cards-csv';
import { CardsList, useCardsList } from '@/components/devices/cards-list';
import { ReaderTest } from '@/components/devices/cards-reader';
import { PageGate } from '@/components/page-gate';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Skeleton } from '@/components/ui/skeleton';
import { cardsFilterFromUrl, cardsFilterUrl, type CardsFilter } from '@/lib/devices/cards';
import { useMeContext } from '@/lib/hooks';

/** RFID cards (phase 2 item 9b-1, docs/devices.md → Cards): owners and admins only. */
export default function CardsPage() {
  const t = useTranslations('devices.cards');
  const { data: context } = useMeContext();
  return (
    <PageGate page="attendance">
      <div className="flex flex-col gap-5">
        <AttendanceTabs active="cards" />
        {isAdminRole(context?.roles) ? (
          <Suspense fallback={<Skeleton className="rounded-card h-96" />}>
            <CardsScreen />
          </Suspense>
        ) : (
          <>
            <h2 className="text-xl font-semibold sm:text-2xl">{t('title')}</h2>
            <Alert>
              <LockIcon aria-hidden />
              <AlertDescription>{t('adminOnly')}</AlertDescription>
            </Alert>
          </>
        )}
      </div>
    </PageGate>
  );
}

function CardsScreen() {
  const t = useTranslations('devices.cards');
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [filter, setFilterState] = useState<CardsFilter>(() => cardsFilterFromUrl(params));
  /** The filters stay in the URL, so a view can be linked and reloaded. */
  const setFilter = (next: CardsFilter) => {
    setFilterState(next);
    const q = cardsFilterUrl(params, next).toString();
    if (q !== params.toString())
      router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false });
  };
  // The same query as the list (shared by its key, kept across filters): the institute's card
  // format, null until the first page loads.
  const format = useCardsList(filter).data?.cardFormat ?? null;
  return (
    <div className="flex flex-col gap-5" data-testid="cards-page">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-xl font-semibold sm:text-2xl">{t('title')}</h2>
          <p className="text-muted-foreground max-w-prose">{t('subtitle')}</p>
        </div>
        <CardsCsvMenu />
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <CardsList filter={filter} onFilterChange={setFilter} />
        <ReaderTest format={format} />
      </div>
    </div>
  );
}
