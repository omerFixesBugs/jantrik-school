'use client';

import { useQuery } from '@tanstack/react-query';
import type { KioskView } from '@jantrik/shared';
import { IdCardIcon, InfoIcon, ScanLineIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { isAdminRole } from '@/components/attendance/attendance-tabs';
import { KioskEmpty, KioskLoadError, seenText } from '@/components/kiosk/kiosk-kit';
import { PageGate } from '@/components/page-gate';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { deviceKeys } from '@/lib/devices/keys';
import { useMeContext } from '@/lib/hooks';

/**
 * The card kiosks (phase 2 item 9b-2, P2-9.17): open one on the computer with the reader; owners
 * and admins also give cards by tapping them. OWNER, ADMIN and STAFF (the kiosk API's roles).
 */
export default function KioskPickerPage() {
  return (
    <PageGate page="kiosk">
      <KioskPicker />
    </PageGate>
  );
}

function KioskPicker() {
  const t = useTranslations('devices.kiosk.picker');
  const tDir = useTranslations('devices.kiosk.direction');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const { data: context } = useMeContext();
  const admin = isAdminRole(context?.roles);
  const kiosks = useQuery({
    queryKey: deviceKeys.kiosks(session?.tenant?.id),
    queryFn: () => client.api<KioskView[]>('/attendance/kiosks'),
  });
  return (
    <div className="flex flex-col gap-5" data-testid="kiosk-picker">
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-semibold sm:text-2xl">{t('title')}</h2>
        <p className="text-muted-foreground max-w-3xl">{t('subtitle')}</p>
      </div>
      <Alert>
        <InfoIcon aria-hidden />
        <AlertDescription>{t('advice')}</AlertDescription>
      </Alert>
      {kiosks.isPending ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <Skeleton className="rounded-card h-44" />
          <Skeleton className="rounded-card h-44" />
        </div>
      ) : kiosks.isError ? (
        <KioskLoadError error={kiosks.error} onRetry={() => void kiosks.refetch()} />
      ) : kiosks.data.length === 0 ? (
        <KioskEmpty
          icon={ScanLineIcon}
          title={t('none')}
          hint={admin ? t('noneAdmin') : t('noneStaff')}
          action={
            admin ? (
              <ButtonLink variant="outline" href="/attendance/devices">
                {t('devicesLink')}
              </ButtonLink>
            ) : undefined
          }
          testId="kiosk-none"
        />
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {kiosks.data.map((k) => (
            <li
              key={k.id}
              data-slot="card"
              className="bg-card rounded-card shadow-card flex flex-col gap-4 border p-(--panel-p)"
              data-testid="kiosk-card"
            >
              <div className="flex items-start gap-3">
                <span className="bg-primary-soft text-primary-ink flex size-11 shrink-0 items-center justify-center rounded-xl">
                  <ScanLineIcon aria-hidden className="size-5" />
                </span>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <h3 className="text-base font-semibold break-words">{k.name}</h3>
                  <p className="text-muted-foreground text-sm">
                    {[k.gate, tDir(k.direction)].filter(Boolean).join(' · ')}
                  </p>
                  <p className="text-muted-foreground text-sm">
                    {k.lastSeenAt
                      ? t('lastSeen', { time: seenText(k.lastSeenAt, locale) })
                      : t('neverOpened')}
                  </p>
                </div>
              </div>
              <div className="mt-auto flex flex-wrap gap-2">
                <ButtonLink
                  href={`/attendance/kiosk/${k.id}`}
                  aria-label={t('openName', { name: k.name })}
                  data-testid="kiosk-open"
                >
                  <ScanLineIcon aria-hidden />
                  {t('open')}
                </ButtonLink>
                {admin && (
                  <ButtonLink
                    variant="outline"
                    href={`/attendance/kiosk/${k.id}/assign`}
                    data-testid="kiosk-assign"
                  >
                    <IdCardIcon aria-hidden />
                    {t('assign')}
                  </ButtonLink>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
