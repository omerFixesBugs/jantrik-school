'use client';

import { formatCount, type TransportRouteListItem } from '@jantrik/shared';
import { BusIcon, ChevronRightIcon, PlusIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { InactiveBadge } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import {
  TransportNotice,
  useTransportManager,
  useTransportQuery,
  useVehicleLine,
} from '@/components/transport/kit';
import { RouteDialog } from '@/components/transport/route-dialog';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { idPart } from '@/lib/documents/ids';
import { cn } from '@/lib/utils';

/**
 * Transport (phase 2 item 5, docs/transport.md): the institute's routes with their vehicle, stops
 * and how many ride; the way to the vehicles. Every staff role reads; OWNER/ADMIN add routes.
 */
export default function TransportPage() {
  return (
    <PageGate page="transport">
      <Routes />
    </PageGate>
  );
}

function Routes() {
  const t = useTranslations('transport.home');
  const router = useRouter();
  const manages = useTransportManager();
  const routes = useTransportQuery<TransportRouteListItem[]>('/transport/routes');
  const [creating, setCreating] = useState(false);
  const list = routes.data ?? [];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted-foreground max-w-prose text-sm">{t('intro')}</p>
        <div className="flex flex-wrap gap-2">
          <ButtonLink variant="outline" href="/transport/vehicles" data-testid="open-vehicles">
            <BusIcon aria-hidden />
            {t('vehicles')}
          </ButtonLink>
          {manages && (
            <Button onClick={() => setCreating(true)} data-testid="new-route">
              <PlusIcon aria-hidden />
              {t('newRoute')}
            </Button>
          )}
        </div>
      </div>
      {routes.isPending ? (
        <Skeleton className="h-48 rounded-xl" />
      ) : routes.isError ? (
        <TransportNotice>{t('loadFailed')}</TransportNotice>
      ) : list.length === 0 ? (
        <TransportNotice>{manages ? t('emptyAdmin') : t('empty')}</TransportNotice>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2" data-testid="route-list">
          {list.map((r) => (
            <RouteCard key={r.id} route={r} />
          ))}
        </ul>
      )}
      {creating && (
        <RouteDialog
          route={null}
          onClose={() => setCreating(false)}
          onSaved={(r) => router.push(`/transport/routes/${idPart(r.id)}`)}
        />
      )}
    </div>
  );
}

function RouteCard({ route: r }: { route: TransportRouteListItem }) {
  const t = useTranslations('transport.home');
  const tc = useTranslations('transport.common');
  const locale = useLocale() as Locale;
  const vehicleLine = useVehicleLine();
  const active = r.stops.filter((s) => s.isActive);
  const over = r.vehicle !== null && (r.vehicleRiders ?? 0) > r.vehicle.seats;
  return (
    <li>
      <Link
        href={`/transport/routes/${idPart(r.id)}`}
        className="bg-card hover:bg-muted flex h-full flex-col gap-2 rounded-xl border p-4 shadow-xs transition-colors"
        data-testid="route-card"
      >
        <span className="flex items-start justify-between gap-2">
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="font-semibold break-words">{r.name}</span>
            {r.code && <span className="text-muted-foreground font-mono text-sm">{r.code}</span>}
            <InactiveBadge active={r.isActive} />
          </span>
          <ChevronRightIcon
            aria-hidden
            className="text-muted-foreground size-5 shrink-0 rtl:rotate-180"
          />
        </span>
        <span className="text-muted-foreground text-sm">
          {r.vehicle ? vehicleLine(r.vehicle) : tc('noVehicle')}
        </span>
        <span className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <span>{t('riders', { count: formatCount(r.riders, locale) })}</span>
          <span>{t('stops', { count: formatCount(active.length, locale) })}</span>
          {r.vehicle && (
            <span className={cn(over && 'text-destructive font-medium')}>
              {tc('seatsUsed', {
                riders: formatCount(r.vehicleRiders ?? 0, locale),
                seats: formatCount(r.vehicle.seats, locale),
              })}
            </span>
          )}
        </span>
        {active.length > 0 && (
          <span className="text-muted-foreground line-clamp-2 text-sm">
            {active.map((s) => s.name).join(' → ')}
          </span>
        )}
      </Link>
    </li>
  );
}
