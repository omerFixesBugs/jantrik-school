'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatBdPhone,
  formatCount,
  formatDate,
  formatWallClock,
  type IsoDate,
  type TransportRider,
  type TransportStopView,
  type TransportVehicleFull,
  type TransportVehicleRef,
} from '@jantrik/shared';
import { ChevronLeftIcon, PhoneIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, type ReactNode } from 'react';
import { ConfirmDialog } from '@/components/setup/setup-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { buttonVariants } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage, useLabel, useMeContext } from '@/lib/hooks';
import { displayName } from '@/lib/names';
import { rollText, routeIdParam } from '@/lib/transport';
import { cn } from '@/lib/utils';

/** Every transport query starts with this key (a write invalidates them all). */
export const TRANSPORT_KEY = 'transport';

/** A transport query: keyed by the institute, so another institute's answer is never shown. */
export function useTransportQuery<T>(path: string | null, ...key: unknown[]) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: [TRANSPORT_KEY, session?.tenant?.id, path, ...key],
    queryFn: () => client.api<T>(path!),
    enabled: path !== null,
  });
}

/** After a write: every transport query is read again (and the student pages' cards). */
export function useTransportRefresh() {
  const queryClient = useQueryClient();
  return useCallback(
    () => void queryClient.invalidateQueries({ queryKey: [TRANSPORT_KEY] }),
    [queryClient],
  );
}

/** OWNER/ADMIN change transport (P2-5.2); every other staff role reads it. */
export function useTransportManager(): boolean | null {
  const { data } = useMeContext();
  if (!data) return null;
  return data.roles.some((r) => r === 'OWNER' || r === 'ADMIN');
}

/** The error's API code, if any. */
export const transportErrorCode = (e: unknown): string | null =>
  e instanceof ApiError ? ((e.body as { code?: string } | null)?.code ?? e.code ?? null) : null;

/** The counts of a 409 `VEHICLE_FULL`, or null for any other error. */
export function vehicleFullOf(e: unknown): TransportVehicleFull | null {
  if (transportErrorCode(e) !== 'VEHICLE_FULL' || !(e instanceof ApiError)) return null;
  return e.body as TransportVehicleFull;
}

/** An API error in words: transport's own codes, then the app's (forbidden, network …). */
export function useTransportError() {
  const t = useTranslations('transport.errors');
  const describe = useErrorMessage();
  const locale = useLocale() as Locale;
  return useCallback(
    (e: unknown): string => {
      const code = transportErrorCode(e);
      const body = e instanceof ApiError ? (e.body as Record<string, unknown> | null) : null;
      // Students whose earlier ride ends too late for the date (review round 1 S1).
      if (code === 'START_DATE' && Array.isArray(body?.['studentIds'])) {
        return t('START_DATE_STUDENTS', {
          students: formatCount(body['studentIds'].length, locale),
          earliest:
            typeof body['earliest'] === 'string'
              ? formatDate(body['earliest'] as IsoDate, locale, 'medium')
              : '',
          latest:
            typeof body['latest'] === 'string'
              ? formatDate(body['latest'] as IsoDate, locale, 'medium')
              : '',
        });
      }
      if (code && t.has(code)) {
        const count = (key: string) =>
          typeof body?.[key] === 'number' ? formatCount(body[key], locale) : '';
        const date = (key: string) =>
          typeof body?.[key] === 'string' ? formatDate(body[key] as IsoDate, locale, 'medium') : '';
        return t(code, {
          number: typeof body?.['registrationNo'] === 'string' ? body['registrationNo'] : '',
          routes: count('routes'),
          count: count('count'),
          limit: count('limit'),
          seats: count('seats'),
          riders: count('riders'),
          adding: count('adding'),
          earliest: date('earliest'),
          latest: date('latest'),
          students: Array.isArray(body?.['studentIds'])
            ? formatCount(body['studentIds'].length, locale)
            : '',
        });
      }
      if (e instanceof ApiError && (e.status === 400 || e.status === 422)) return t('checkForm');
      return describe(e);
    },
    [t, describe, locale],
  );
}

/**
 * Going over a vehicle's seats (P2-5.6): the counts, and OWNER/ADMIN confirm to go on (the
 * override is audited).
 */
export function VehicleFullDialog({
  full,
  pending,
  onCancel,
  onConfirm,
}: {
  full: TransportVehicleFull | null;
  pending?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const t = useTranslations('transport.common');
  const locale = useLocale() as Locale;
  return (
    <ConfirmDialog
      open={full !== null}
      onOpenChange={(open) => !open && onCancel()}
      title={t('fullTitle')}
      body={
        full
          ? t('fullBody', {
              seats: formatCount(full.seats, locale),
              riders: formatCount(full.riders, locale),
              adding: formatCount(full.adding, locale),
              total: formatCount(full.riders + full.adding, locale),
            })
          : ''
      }
      confirmLabel={t('fullConfirm')}
      pending={pending}
      onConfirm={onConfirm}
    />
  );
}

/** "← পরিবহন" (or another page) above a page's content. */
export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      href={href}
      className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm print:hidden"
    >
      <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
      {label}
    </Link>
  );
}

/** The route's id in the address (`[id]`), or null when it is not an id at all. */
export function useRouteIdParam(): string | null {
  return routeIdParam(useParams<{ id: string }>().id);
}

/** A route that is not there: a broken address, or one this institute does not have. */
export function RouteNotFound() {
  const t = useTranslations('transport.common');
  return (
    <Alert data-testid="transport-not-found">
      <AlertDescription>{t('notFound')}</AlertDescription>
    </Alert>
  );
}

/** A route that did not load: not found on a 404, else the load error. */
export function RouteLoadFailed({ error }: { error: unknown }) {
  const t = useTranslations('transport.common');
  if (error instanceof ApiError && error.status === 404) return <RouteNotFound />;
  return <TransportNotice>{t('loadFailed')}</TransportNotice>;
}

export function TransportNotice({ children }: { children: ReactNode }) {
  return (
    <Alert>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

/** A phone to call (tap-to-call on a phone): the number as 01XXX-XXXXXX. */
export function CallLink({
  phone,
  name,
  label,
  testId,
  className,
}: {
  phone: string;
  /** Who is called ("Call {name}: {phone}"), unless `label` says it whole. */
  name: string;
  /** The button's whole accessible name (e.g. a student's guardian). */
  label?: string;
  testId?: string;
  className?: string;
}) {
  const t = useTranslations('transport.common');
  const shown = formatBdPhone(phone);
  return (
    <a
      href={`tel:${phone}`}
      className={buttonVariants({
        variant: 'outline',
        size: 'sm',
        className: cn('min-h-11 font-mono sm:min-h-9', className),
      })}
      aria-label={label ?? t('call', { name, phone: shown })}
      data-testid={testId}
    >
      <PhoneIcon aria-hidden />
      {shown}
    </a>
  );
}

/** "সকালে ৭:১০ · বিকেলে ১:৪০" for a stop (empty when it has no times). */
export function useStopTimes() {
  const t = useTranslations('transport.common');
  const locale = useLocale() as Locale;
  return useCallback(
    (stop: Pick<TransportStopView, 'pickupTime' | 'dropTime'>): string =>
      [
        stop.pickupTime ? t('pickupAt', { time: formatWallClock(stop.pickupTime, locale) }) : '',
        stop.dropTime ? t('dropAt', { time: formatWallClock(stop.dropTime, locale) }) : '',
      ]
        .filter(Boolean)
        .join(' · '),
    [t, locale],
  );
}

/** A vehicle in a line: "ঢাকা মেট্রো-ব ১১-২২৩৩ · বাস · ৪০ আসন". */
export function useVehicleLine() {
  const t = useTranslations('transport.common');
  const locale = useLocale() as Locale;
  return useCallback(
    (v: Pick<TransportVehicleRef, 'registrationNo' | 'kind' | 'seats'>): string =>
      [
        v.registrationNo,
        t(`kind.${v.kind}`),
        t('seatsCount', { count: formatCount(v.seats, locale) }),
      ].join(' · '),
    [t, locale],
  );
}

/** A student's name in the UI language ("—" when unnamed). */
export const riderName = (r: Pick<TransportRider, 'nameBn' | 'nameEn'>, locale: Locale) =>
  displayName(r.nameBn, r.nameEn, locale) || '—';

/** "ষষ্ঠ শ্রেণি · ক · রোল ৩ · SHS-2026-0001", with the institute's own words. */
export function RiderMeta({
  rider,
}: {
  rider: Pick<TransportRider, 'classLevel' | 'section' | 'roll' | 'studentCode'>;
}) {
  const t = useTranslations('transport.common');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const parts: string[] = [];
  if (rider.classLevel) {
    parts.push(displayName(rider.classLevel.nameBn, rider.classLevel.nameEn, locale));
  }
  if (rider.section) parts.push(rider.section.name);
  if (rider.roll !== null) {
    parts.push(t('roll', { label: label('roll', t('rollWord')), roll: rollText(rider.roll) }));
  }
  parts.push(rider.studentCode);
  return <span className="text-muted-foreground text-sm">{parts.join(' · ')}</span>;
}
