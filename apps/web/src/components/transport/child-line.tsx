'use client';

import { useQuery } from '@tanstack/react-query';
import { formatBdPhone, formatWallClock, type ChildTransport } from '@jantrik/shared';
import { BusIcon, PhoneIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { buttonVariants } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';

// Apart from components/transport/kit.tsx, so the dashboard loads only this.

/**
 * The child card's transport line (phase 2 item 5, P2-5.2): the child's route and stop, the
 * pickup and drop times, the vehicle's number, and the driver and the helper to call. Nothing
 * until it is known, and nothing for a child who does not ride.
 */
export function ChildTransportLine({ childId }: { childId: string }) {
  const t = useTranslations('transport.guardian');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const q = useQuery({
    queryKey: ['transport', session?.tenant?.id, 'child', childId],
    queryFn: () => client.api<ChildTransport>(`/me/children/${idPart(childId)}/transport`),
    enabled: !!session?.tenant?.id,
  });
  const a = q.data?.assignment;
  if (!a) return null;
  const times = [
    a.stop.pickupTime ? t('pickup', { time: formatWallClock(a.stop.pickupTime, locale) }) : '',
    a.stop.dropTime ? t('drop', { time: formatWallClock(a.stop.dropTime, locale) }) : '',
  ].filter(Boolean);
  const crew = a.vehicle
    ? [
        { role: t('driver'), name: a.vehicle.driverName, phone: a.vehicle.driverPhone },
        ...(a.vehicle.helperName
          ? [{ role: t('helper'), name: a.vehicle.helperName, phone: a.vehicle.helperPhone }]
          : []),
      ]
    : [];
  return (
    <section
      className="flex flex-col gap-2 border-t px-4 py-4 sm:px-5"
      aria-labelledby={`child-transport-${childId}`}
      data-testid="child-transport-line"
    >
      <h4 id={`child-transport-${childId}`} className="flex items-center gap-2 font-semibold">
        <BusIcon aria-hidden className="text-muted-foreground size-4" />
        {t('title')}
      </h4>
      <p className="text-sm">
        <span className="font-medium">{a.route.name}</span> · {t('stop', { stop: a.stop.name })}
        {a.stop.landmark ? ` (${a.stop.landmark})` : ''}
      </p>
      {times.length > 0 && <p className="text-muted-foreground text-sm">{times.join(' · ')}</p>}
      {a.vehicle && (
        <p className="text-muted-foreground text-sm">
          {t('vehicle', { number: a.vehicle.registrationNo })}
        </p>
      )}
      {crew.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {crew.map((c) => (
            <li key={c.role} className="flex flex-wrap items-center gap-2 text-sm">
              <span>
                <span className="text-muted-foreground">{c.role}:</span> {c.name}
              </span>
              {c.phone && (
                <a
                  href={`tel:${c.phone}`}
                  className={buttonVariants({
                    variant: 'outline',
                    size: 'sm',
                    className: 'min-h-11 font-mono',
                  })}
                  aria-label={t('call', { name: c.name, phone: formatBdPhone(c.phone) })}
                  data-testid="call-crew"
                >
                  <PhoneIcon aria-hidden />
                  {formatBdPhone(c.phone)}
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
