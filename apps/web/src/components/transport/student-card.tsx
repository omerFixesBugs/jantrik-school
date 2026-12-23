'use client';

import { useQuery } from '@tanstack/react-query';
import { formatDate, formatWallClock, type StudentTransport } from '@jantrik/shared';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { SectionCard } from '@/components/form-kit';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';

// Apart from components/transport/kit.tsx, so the student's page loads only this (and the same
// query key as the transport pages: a write there reads this again).

/**
 * The student's route and stop (phase 2 item 5, P2-5.8), every staff role: where they ride from
 * now, with the way to the route, and where they rode before.
 */
export function StudentTransportCard({ studentId }: { studentId: string }) {
  const t = useTranslations('transport.student');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const q = useQuery({
    queryKey: ['transport', session?.tenant?.id, `/transport/students/${studentId}`],
    queryFn: () => client.api<StudentTransport>(`/transport/students/${idPart(studentId)}`),
    enabled: !!session?.tenant?.id,
  });
  const time = (hhmm: string | null) => (hhmm ? formatWallClock(hhmm, locale) : null);
  const current = q.data?.current;
  return (
    <SectionCard id="profile-transport" title={t('title')}>
      {q.isPending ? (
        <Skeleton className="h-16" />
      ) : !q.data ? (
        <p className="text-muted-foreground text-sm">{t('loadFailed')}</p>
      ) : !current ? (
        <p className="text-muted-foreground text-sm" data-testid="student-transport-none">
          {t('none')}
        </p>
      ) : (
        <div className="flex flex-col gap-1" data-testid="student-transport">
          <Link
            href={`/transport/routes/${idPart(current.route.id)}`}
            className="text-link w-fit font-medium hover:underline"
          >
            {current.route.name}
          </Link>
          <span className="text-sm">
            {t('stop', { stop: current.stop.name })}
            {current.stop.landmark ? ` (${current.stop.landmark})` : ''}
          </span>
          {(current.stop.pickupTime || current.stop.dropTime) && (
            <span className="text-muted-foreground text-sm">
              {[
                time(current.stop.pickupTime) &&
                  t('pickup', { time: time(current.stop.pickupTime)! }),
                time(current.stop.dropTime) && t('drop', { time: time(current.stop.dropTime)! }),
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          )}
          {current.vehicle && (
            <span className="text-muted-foreground text-sm">
              {t('vehicle', {
                number: current.vehicle.registrationNo,
                driver: current.vehicle.driverName,
              })}
            </span>
          )}
          <span className="text-muted-foreground text-sm">
            {t('since', { date: formatDate(current.fromDate, locale, 'medium') })}
          </span>
        </div>
      )}
      {q.data && q.data.history.length > 0 && (
        <details className="text-sm">
          <summary className="text-muted-foreground min-h-11 cursor-pointer content-center">
            {t('history')}
          </summary>
          <ul className="flex flex-col gap-1">
            {q.data.history.map((h) => (
              <li key={h.id}>
                {h.route.name} · {h.stop.name} ·{' '}
                <span className="text-muted-foreground">
                  {t('range', {
                    from: formatDate(h.fromDate, locale, 'medium'),
                    to: h.toDate ? formatDate(h.toDate, locale, 'medium') : '',
                  })}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </SectionCard>
  );
}
