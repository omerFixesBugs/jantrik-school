'use client';

import {
  TRANSPORT_LIMITS,
  formatBdPhone,
  formatCount,
  formatDate,
  formatIdentifier,
  type TransportRouteDetail,
} from '@jantrik/shared';
import { PrinterIcon } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Fragment } from 'react';
import { PageGate } from '@/components/page-gate';
import {
  BackLink,
  TransportNotice,
  riderName,
  useStopTimes,
  useTransportQuery,
  useVehicleLine,
} from '@/components/transport/kit';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { idPart } from '@/lib/documents/ids';
import { useLabel, useMeContext } from '@/lib/hooks';
import { displayName } from '@/lib/names';

/**
 * The driver's list (phase 2 item 5, P2-5.7): the route, its vehicle and crew, and stop by stop
 * the students to pick up, on A4 portrait. The guardians' phones only for OWNER/ADMIN (P2-5.2).
 */
export default function TransportPrintPage() {
  return (
    <PageGate page="transport">
      <PrintView />
    </PageGate>
  );
}

function PrintView() {
  const t = useTranslations('transport.print');
  const tc = useTranslations('transport.common');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const times = useStopTimes();
  const vehicleLine = useVehicleLine();
  const { data: context } = useMeContext();
  const { id } = useParams<{ id: string }>();
  const detail = useTransportQuery<TransportRouteDetail>(`/transport/routes/${idPart(id)}`);
  if (detail.isPending) return <Skeleton className="h-96 rounded-xl" />;
  if (!detail.data) return <TransportNotice>{tc('loadFailed')}</TransportNotice>;
  const route = detail.data;
  const v = route.vehicle;
  const stops = route.stops.filter((s) => s.isActive);
  const riders = stops.reduce((n, s) => n + s.students.length, 0);
  const crew = v
    ? [
        `${t('driver')}: ${v.driverName} ${formatBdPhone(v.driverPhone)}`,
        v.helperName
          ? `${t('helper')}: ${v.helperName}${v.helperPhone ? ` ${formatBdPhone(v.helperPhone)}` : ''}`
          : '',
      ]
        .filter(Boolean)
        .join(' · ')
    : '';
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <BackLink href={`/transport/routes/${idPart(route.id)}`} label={route.name} />
        <Button onClick={() => window.print()} data-testid="print-now">
          <PrinterIcon aria-hidden />
          {t('print')}
        </Button>
      </div>
      <article
        className="transport-print print-area bg-card flex flex-col gap-3 rounded-xl border p-4 print:rounded-none print:border-0 print:p-0"
        data-testid="transport-print"
      >
        <header className="flex flex-col items-center gap-1 text-center">
          <p className="text-xl font-semibold">{context?.tenant.name}</p>
          <h1 className="text-lg font-semibold">
            {t('title', { route: route.name })}
            {route.code ? ` (${route.code})` : ''}
          </h1>
          <p className="text-sm">{v ? vehicleLine(v) : tc('noVehicle')}</p>
          {crew && <p className="text-sm">{crew}</p>}
          <p className="text-sm">
            {t('date', { date: formatDate(route.today, locale, 'medium') })} ·{' '}
            {t('count', { count: formatCount(riders, locale) })}
          </p>
        </header>
        {route.truncated && (
          <p className="text-center text-sm">
            {t('truncated', { rows: formatCount(TRANSPORT_LIMITS.rosterRows, locale) })}
          </p>
        )}
        {riders === 0 ? (
          <p className="text-muted-foreground text-center text-sm">{t('empty')}</p>
        ) : (
          <div className="print-unbound overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b-2 border-current">
                  <th className="w-8 px-1 py-1 text-start">#</th>
                  <th className="px-1 py-1 text-start">{t('colStudent')}</th>
                  <th className="px-1 py-1 text-start">
                    {[
                      label('class_level', t('classWord')),
                      label('section', t('sectionWord')),
                      label('roll', t('rollWord')),
                    ].join(' · ')}
                  </th>
                  {route.phones && <th className="px-1 py-1 text-start">{t('colPhone')}</th>}
                  <th className="w-16 px-1 py-1 text-start">{t('colTick')}</th>
                </tr>
              </thead>
              <tbody>
                {stops
                  .filter((s) => s.students.length > 0)
                  .map((s, i) => (
                    <Fragment key={s.id}>
                      <tr className="bg-muted print:bg-transparent">
                        <th
                          colSpan={route.phones ? 5 : 4}
                          className="border-b px-1 pt-2 pb-1 text-start font-semibold"
                          scope="colgroup"
                        >
                          {formatCount(i + 1, locale)}. {s.name}
                          {s.landmark ? ` (${s.landmark})` : ''}
                          {times(s) ? ` · ${times(s)}` : ''}
                        </th>
                      </tr>
                      {s.students.map((r, j) => (
                        <tr key={r.assignmentId} className="border-b align-top">
                          <td className="px-1 py-1 tabular-nums">{formatCount(j + 1, locale)}</td>
                          <td className="px-1 py-1">
                            {riderName(r, locale)}
                            <br />
                            <span className="font-mono text-xs">
                              {formatIdentifier(r.studentCode)}
                            </span>
                          </td>
                          <td className="px-1 py-1">
                            {[
                              r.classLevel
                                ? displayName(r.classLevel.nameBn, r.classLevel.nameEn, locale)
                                : '',
                              r.section?.name ?? '',
                              r.roll !== null ? formatCount(r.roll, locale) : '',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </td>
                          {route.phones && (
                            <td className="px-1 py-1 font-mono">
                              {r.guardianPhone ? formatBdPhone(r.guardianPhone) : ''}
                            </td>
                          )}
                          <td className="px-1 py-1" />
                        </tr>
                      ))}
                    </Fragment>
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </article>
    </div>
  );
}
