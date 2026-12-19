'use client';

import { useMutation } from '@tanstack/react-query';
import {
  TRANSPORT_LIMITS,
  formatBdPhone,
  formatCount,
  formatDate,
  type IsoDate,
  type StudentTransport,
  type TransportRider,
  type TransportRouteDetail,
  type TransportRouteListItem,
  type TransportStopView,
} from '@jantrik/shared';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  DownloadIcon,
  PencilIcon,
  PlusIcon,
  PrinterIcon,
  UserPlusIcon,
} from 'lucide-react';
import Link from 'next/link';

import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { InactiveBadge, SectionCard, TextField, ToggleField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { FormDialog } from '@/components/setup/setup-kit';
import {
  BackLink,
  CallLink,
  RiderMeta,
  riderName,
  useStopTimes,
  useTransportError,
  useTransportManager,
  useTransportQuery,
  useTransportRefresh,
  useVehicleLine,
  RouteLoadFailed,
  RouteNotFound,
  useRouteIdParam,
} from '@/components/transport/kit';
import { RouteDialog } from '@/components/transport/route-dialog';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';
import { cn } from '@/lib/utils';

/**
 * A route (phase 2 item 5, P2-5.4, P2-5.7): its vehicle and seats, its stops in order (OWNER/ADMIN
 * add, change, reorder and turn them off) and the students riding from each, with the guardians'
 * phones for OWNER/ADMIN; students who left are listed apart until removed. The ways to assign
 * students, the CSV and the driver's print.
 */
export default function TransportRoutePage() {
  return (
    <PageGate page="transport">
      <RouteView />
    </PageGate>
  );
}

function RouteView() {
  const id = useRouteIdParam();
  return id ? <RouteBody id={id} /> : <RouteNotFound />;
}

function RouteBody({ id }: { id: string }) {
  const t = useTranslations('transport.route');
  const tc = useTranslations('transport.common');
  const locale = useLocale() as Locale;
  const manages = useTransportManager();
  const detail = useTransportQuery<TransportRouteDetail>(`/transport/routes/${id}`);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState<TransportRider | null>(null);
  if (detail.isPending) return <Skeleton className="h-96 rounded-xl" />;
  if (!detail.data) return <RouteLoadFailed error={detail.error} />;
  const route = detail.data;
  const riders = route.stops.reduce((n, s) => n + s.students.length, 0);
  return (
    <div className="flex flex-col gap-5">
      <BackLink href="/transport" label={tc('back')} />
      <RouteHeader route={route} onEdit={manages ? () => setEditing(true) : undefined} />
      <div className="flex flex-wrap gap-2 print:hidden">
        {manages && route.isActive && (
          <ButtonLink href={`/transport/routes/${idPart(route.id)}/assign`} data-testid="assign">
            <UserPlusIcon aria-hidden />
            {t('assign')}
          </ButtonLink>
        )}
        <ButtonLink
          variant="outline"
          href={`/transport/routes/${idPart(route.id)}/print`}
          data-testid="open-print"
        >
          <PrinterIcon aria-hidden />
          {t('print')}
        </ButtonLink>
        {manages && <CsvButton routeId={route.id} disabled={riders === 0} />}
      </div>
      <Stops route={route} manages={!!manages} />
      <SectionCard
        id="route-roster"
        title={t('rosterTitle', { count: formatCount(riders, locale) })}
        hint={manages ? t('rosterHintAdmin') : t('rosterHint')}
      >
        {route.truncated && (
          <p className="text-muted-foreground text-sm" data-testid="roster-truncated">
            {t('truncated', { rows: formatCount(TRANSPORT_LIMITS.rosterRows, locale) })}
          </p>
        )}
        <Roster route={route} manages={!!manages} onRemove={setRemoving} />
      </SectionCard>
      {route.left.length > 0 && (
        <SectionCard id="route-left" title={t('leftTitle')} hint={t('leftHint')}>
          <ul className="flex flex-col divide-y" data-testid="left-list">
            {route.left.map((r) => (
              <RiderRow
                key={r.assignmentId}
                rider={r}
                extra={t('leftStop', { stop: r.stop.name })}
                onRemove={manages ? () => setRemoving(r) : undefined}
              />
            ))}
          </ul>
        </SectionCard>
      )}
      {editing && <RouteDialog route={toListItem(route)} onClose={() => setEditing(false)} />}
      {removing && (
        <RemoveDialog rider={removing} today={route.today} onClose={() => setRemoving(null)} />
      )}
    </div>
  );
}

const toListItem = (r: TransportRouteDetail): TransportRouteListItem => ({
  ...r,
  stops: r.stops.map(({ students: _students, ...s }) => s),
});

function RouteHeader({ route, onEdit }: { route: TransportRouteDetail; onEdit?: () => void }) {
  const t = useTranslations('transport.route');
  const tc = useTranslations('transport.common');
  const locale = useLocale() as Locale;
  const vehicleLine = useVehicleLine();
  const v = route.vehicle;
  const over = v !== null && (route.vehicleRiders ?? 0) > v.seats;
  return (
    <section className="bg-card flex flex-col gap-3 rounded-xl border p-4 shadow-xs sm:p-5">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="flex flex-wrap items-center gap-2 text-xl font-semibold">
            <span className="break-words" data-testid="route-name">
              {route.name}
            </span>
            {route.code && (
              <span className="text-muted-foreground font-mono text-base">{route.code}</span>
            )}
            <InactiveBadge active={route.isActive} />
          </h1>
          <p className="text-muted-foreground text-sm">{v ? vehicleLine(v) : tc('noVehicle')}</p>
          {v && (
            <p
              className={cn(
                'text-sm',
                over ? 'text-destructive font-medium' : 'text-muted-foreground',
              )}
              data-testid="route-seats"
            >
              {tc('seatsUsed', {
                riders: formatCount(route.vehicleRiders ?? 0, locale),
                seats: formatCount(v.seats, locale),
              })}
              {over && ` · ${t('overSeats')}`}
            </p>
          )}
          {route.note && <p className="text-sm whitespace-pre-line">{route.note}</p>}
        </div>
        {onEdit && (
          <Button size="sm" variant="outline" onClick={onEdit} data-testid="edit-route">
            <PencilIcon aria-hidden />
            {t('edit')}
          </Button>
        )}
      </div>
      {v && (
        <div className="flex flex-wrap gap-x-6 gap-y-2 border-t pt-3 text-sm">
          <Person role={t('driver')} name={v.driverName} phone={v.driverPhone} />
          {v.helperName && <Person role={t('helper')} name={v.helperName} phone={v.helperPhone} />}
        </div>
      )}
    </section>
  );
}

function Person({ role, name, phone }: { role: string; name: string; phone: string | null }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="flex flex-col">
        <span className="text-muted-foreground">{role}</span>
        <span className="font-medium">{name}</span>
      </span>
      {phone && <CallLink phone={phone} name={name} />}
    </div>
  );
}

function CsvButton({ routeId, disabled }: { routeId: string; disabled: boolean }) {
  const t = useTranslations('transport.route');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const [busy, setBusy] = useState(false);
  async function download() {
    setBusy(true);
    try {
      const blob = await client.download(
        `/transport/routes/${idPart(routeId)}/roster.csv?locale=${locale}`,
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'transport-roster.csv';
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch {
      toast.error(t('csvFailed'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button
      variant="outline"
      onClick={() => void download()}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
    >
      <DownloadIcon aria-hidden />
      {t('csv')}
    </Button>
  );
}

function Stops({ route, manages }: { route: TransportRouteDetail; manages: boolean }) {
  const t = useTranslations('transport.route');
  const locale = useLocale() as Locale;
  const times = useStopTimes();
  const describe = useTransportError();
  const refresh = useTransportRefresh();
  const { client } = useAuth();
  const [editing, setEditing] = useState<TransportStopView | 'new' | null>(null);
  const active = route.stops.filter((s) => s.isActive);
  const order = useMutation({
    mutationFn: (ids: string[]) =>
      client.api(`/transport/routes/${idPart(route.id)}/stops/order`, {
        method: 'PUT',
        json: { ids },
      }),
    onSuccess: refresh,
    onError: (e) => toast.error(describe(e)),
  });
  const move = (i: number, by: number) => {
    const ids = active.map((s) => s.id);
    const [moved] = ids.splice(i, 1);
    ids.splice(i + by, 0, moved!);
    order.mutate(ids);
  };
  return (
    <SectionCard
      id="route-stops"
      title={t('stopsTitle')}
      hint={t('stopsHint')}
      actions={
        manages && route.isActive ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setEditing('new')}
            disabled={route.stops.length >= TRANSPORT_LIMITS.stops}
            data-testid="add-stop"
          >
            <PlusIcon aria-hidden />
            {t('addStop')}
          </Button>
        ) : undefined
      }
    >
      {route.stops.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('noStops')}</p>
      ) : (
        <ol className="flex flex-col divide-y" data-testid="stop-list">
          {route.stops.map((s) => {
            const i = active.indexOf(s);
            return (
              <li
                key={s.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2"
                data-testid="stop-row"
              >
                <span className="flex min-w-0 items-start gap-3">
                  <span
                    className={cn(
                      'bg-muted flex size-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold tabular-nums',
                      !s.isActive && 'opacity-50',
                    )}
                    aria-hidden
                  >
                    {s.isActive ? formatCount(i + 1, locale) : '–'}
                  </span>
                  <span className="flex min-w-0 flex-col">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className={cn('font-medium', !s.isActive && 'text-muted-foreground')}>
                        {s.name}
                      </span>
                      <InactiveBadge active={s.isActive} />
                    </span>
                    {s.landmark && (
                      <span className="text-muted-foreground text-sm">{s.landmark}</span>
                    )}
                    <span className="text-muted-foreground text-sm">
                      {[times(s), t('stopRiders', { count: formatCount(s.riders, locale) })]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                </span>
                {manages && (
                  <span className="flex flex-wrap items-center gap-1">
                    {s.isActive && (
                      <>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          onClick={() => move(i, -1)}
                          disabled={i === 0 || order.isPending}
                          aria-label={t('moveUp', { stop: s.name })}
                        >
                          <ArrowUpIcon aria-hidden />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          onClick={() => move(i, 1)}
                          disabled={i === active.length - 1 || order.isPending}
                          aria-label={t('moveDown', { stop: s.name })}
                        >
                          <ArrowDownIcon aria-hidden />
                        </Button>
                      </>
                    )}
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      onClick={() => setEditing(s)}
                      aria-label={t('editStop', { stop: s.name })}
                    >
                      <PencilIcon aria-hidden />
                    </Button>
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {editing && (
        <StopDialog
          routeId={route.id}
          stop={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </SectionCard>
  );
}

function StopDialog({
  routeId,
  stop,
  onClose,
}: {
  routeId: string;
  stop: TransportStopView | null;
  onClose: () => void;
}) {
  const t = useTranslations('transport.stopForm');
  const describe = useTransportError();
  const refresh = useTransportRefresh();
  const { client } = useAuth();
  const [name, setName] = useState(stop?.name ?? '');
  const [landmark, setLandmark] = useState(stop?.landmark ?? '');
  const [pickupTime, setPickupTime] = useState(stop?.pickupTime ?? '');
  const [dropTime, setDropTime] = useState(stop?.dropTime ?? '');
  const [active, setActive] = useState(stop?.isActive ?? true);
  const [touched, setTouched] = useState(false);
  const save = useMutation({
    mutationFn: () => {
      const json = {
        name: name.trim(),
        landmark: landmark.trim() || null,
        pickupTime: pickupTime || null,
        dropTime: dropTime || null,
      };
      return stop
        ? client.api(`/transport/stops/${idPart(stop.id)}`, {
            method: 'PATCH',
            json: { ...json, isActive: active },
          })
        : client.api(`/transport/routes/${idPart(routeId)}/stops`, { method: 'POST', json });
    },
    onSuccess: () => {
      refresh();
      toast.success(stop ? t('saved') : t('created'));
      onClose();
    },
    onError: (e) => toast.error(describe(e)),
  });
  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={stop ? t('editTitle') : t('newTitle')}
      submitLabel={t('save')}
      pending={save.isPending}
      noValidate
      testId="stop-dialog"
      onSubmit={() => {
        setTouched(true);
        if (name.trim()) save.mutate();
      }}
    >
      <TextField
        id="stop-name"
        label={t('name')}
        value={name}
        onChange={setName}
        maxLength={TRANSPORT_LIMITS.stopName}
        error={touched && !name.trim() ? t('required') : null}
        required
      />
      <TextField
        id="stop-landmark"
        label={t('landmark')}
        hint={t('landmarkHint')}
        value={landmark}
        onChange={setLandmark}
        maxLength={TRANSPORT_LIMITS.landmark}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          id="stop-pickup"
          type="time"
          label={t('pickup')}
          hint={t('pickupHint')}
          value={pickupTime}
          onChange={setPickupTime}
        />
        <TextField
          id="stop-drop"
          type="time"
          label={t('drop')}
          hint={t('dropHint')}
          value={dropTime}
          onChange={setDropTime}
        />
      </div>
      {stop && (
        <ToggleField
          id="stop-active"
          checked={active}
          onChange={setActive}
          label={t('active')}
          hint={t('activeHint')}
        />
      )}
    </FormDialog>
  );
}

function Roster({
  route,
  manages,
  onRemove,
}: {
  route: TransportRouteDetail;
  manages: boolean;
  onRemove: (rider: TransportRider) => void;
}) {
  const t = useTranslations('transport.route');
  const locale = useLocale() as Locale;
  const times = useStopTimes();
  const stops = route.stops.filter((s) => s.isActive || s.students.length > 0);
  if (stops.every((s) => s.students.length === 0)) {
    return <p className="text-muted-foreground text-sm">{t('noRiders')}</p>;
  }
  return (
    <div className="flex flex-col gap-4" data-testid="roster">
      {stops
        .filter((s) => s.students.length > 0)
        .map((s) => (
          <section key={s.id} className="flex flex-col gap-1" aria-labelledby={`roster-${s.id}`}>
            <h3
              id={`roster-${s.id}`}
              className="flex flex-wrap items-baseline gap-x-2 font-semibold"
            >
              <span>{s.name}</span>
              <span className="text-muted-foreground text-sm font-normal">
                {[times(s), t('stopRiders', { count: formatCount(s.students.length, locale) })]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </h3>
            <ul className="flex flex-col divide-y">
              {s.students.map((r) => (
                <RiderRow
                  key={r.assignmentId}
                  rider={r}
                  onRemove={manages ? () => onRemove(r) : undefined}
                />
              ))}
            </ul>
          </section>
        ))}
    </div>
  );
}

function RiderRow({
  rider: r,
  extra,
  onRemove,
}: {
  rider: TransportRider;
  extra?: string;
  onRemove?: () => void;
}) {
  const t = useTranslations('transport.route');
  const locale = useLocale() as Locale;
  const name = riderName(r, locale);
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2" data-testid="rider-row">
      <span className="flex min-w-0 flex-col">
        <Link
          href={`/students/${idPart(r.studentId)}`}
          className="text-link font-medium break-words hover:underline"
        >
          {name}
        </Link>
        <RiderMeta rider={r} />
        <span className="text-muted-foreground text-sm">
          {[extra, t('since', { date: formatDate(r.fromDate, locale, 'medium') })]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </span>
      <span className="flex flex-wrap items-center gap-2">
        {r.guardianPhone && (
          <CallLink
            phone={r.guardianPhone}
            name={name}
            label={t('callGuardian', { name, phone: formatBdPhone(r.guardianPhone) })}
          />
        )}
        {onRemove && (
          <Button size="sm" variant="outline" onClick={onRemove} data-testid="remove-rider">
            {t('remove')}
          </Button>
        )}
      </span>
    </li>
  );
}

/** Taking a student off transport from a date (P2-5.5): their row is closed, never deleted. */
function RemoveDialog({
  rider,
  today,
  onClose,
}: {
  rider: TransportRider;
  today: IsoDate;
  onClose: () => void;
}) {
  const t = useTranslations('transport.route');
  const locale = useLocale() as Locale;
  const describe = useTransportError();
  const refresh = useTransportRefresh();
  const { client } = useAuth();
  const [fromDate, setFromDate] = useState<string>(today);
  const remove = useMutation({
    mutationFn: () =>
      client.api<StudentTransport>(`/transport/assignments/${idPart(rider.assignmentId)}/end`, {
        method: 'POST',
        json: { fromDate: fromDate || today },
      }),
    onSuccess: () => {
      refresh();
      toast.success(t('removed'));
      onClose();
    },
    onError: (e) => toast.error(describe(e)),
  });
  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t('removeTitle', { name: riderName(rider, locale) })}
      description={t('removeHint')}
      submitLabel={t('removeConfirm')}
      pending={remove.isPending}
      noValidate
      testId="remove-dialog"
      onSubmit={() => remove.mutate()}
    >
      <TextField
        id="remove-from"
        type="date"
        label={t('removeFrom')}
        value={fromDate}
        onChange={setFromDate}
        max={today}
      />
    </FormDialog>
  );
}
