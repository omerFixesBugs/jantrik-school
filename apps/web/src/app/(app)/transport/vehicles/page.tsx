'use client';

import { useMutation } from '@tanstack/react-query';
import {
  TRANSPORT_LIMITS,
  TRANSPORT_VEHICLE_KINDS,
  formatBdPhone,
  formatCount,
  normalizeBdPhone,
  toAsciiDigits,
  type TransportVehicleFull,
  type TransportVehicleKind,
  type TransportVehicleView,
} from '@jantrik/shared';
import { PencilIcon, PlusIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { InactiveBadge, SelectField, TextField, ToggleField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { FormDialog } from '@/components/setup/setup-kit';
import {
  BackLink,
  CallLink,
  TransportNotice,
  VehicleFullDialog,
  transportErrorCode,
  useTransportError,
  useTransportManager,
  useTransportQuery,
  useTransportRefresh,
  vehicleFullOf,
} from '@/components/transport/kit';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';
import { cn } from '@/lib/utils';

/**
 * The institute's vehicles (phase 2 item 5, P2-5.3): number, kind, seats, the driver and the
 * helper with their phones (tap to call), the routes each runs and how many ride. OWNER/ADMIN add
 * and change them; a vehicle is turned off, never deleted.
 */
export default function VehiclesPage() {
  return (
    <PageGate page="transport">
      <Vehicles />
    </PageGate>
  );
}

function Vehicles() {
  const t = useTranslations('transport.vehicles');
  const tc = useTranslations('transport.common');
  const manages = useTransportManager();
  const vehicles = useTransportQuery<TransportVehicleView[]>('/transport/vehicles');
  const [editing, setEditing] = useState<TransportVehicleView | 'new' | null>(null);
  const list = vehicles.data ?? [];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <BackLink href="/transport" label={tc('back')} />
        {manages && (
          <Button onClick={() => setEditing('new')} data-testid="new-vehicle">
            <PlusIcon aria-hidden />
            {t('add')}
          </Button>
        )}
      </div>
      {vehicles.isPending ? (
        <Skeleton className="h-48 rounded-xl" />
      ) : vehicles.isError ? (
        <TransportNotice>{tc('loadFailed')}</TransportNotice>
      ) : list.length === 0 ? (
        <TransportNotice>{manages ? t('emptyAdmin') : t('empty')}</TransportNotice>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2" data-testid="vehicle-list">
          {list.map((v) => (
            <VehicleCard
              key={v.id}
              vehicle={v}
              onEdit={manages ? () => setEditing(v) : undefined}
            />
          ))}
        </ul>
      )}
      {editing && (
        <VehicleDialog
          vehicle={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

function VehicleCard({
  vehicle: v,
  onEdit,
}: {
  vehicle: TransportVehicleView;
  onEdit?: () => void;
}) {
  const t = useTranslations('transport.vehicles');
  const tc = useTranslations('transport.common');
  const locale = useLocale() as Locale;
  const over = v.riders > v.seats;
  return (
    <li
      className="bg-card flex flex-col gap-3 rounded-xl border p-4 shadow-xs"
      data-testid="vehicle-card"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-semibold break-words">{v.registrationNo}</span>
            <InactiveBadge active={v.isActive} />
          </span>
          <span className="text-muted-foreground text-sm">
            {tc(`kind.${v.kind}`)} ·{' '}
            <span className={cn(over && 'text-destructive font-medium')}>
              {tc('seatsUsed', {
                riders: formatCount(v.riders, locale),
                seats: formatCount(v.seats, locale),
              })}
            </span>
          </span>
        </div>
        {onEdit && (
          <Button size="icon-sm" variant="ghost" onClick={onEdit} aria-label={t('edit')}>
            <PencilIcon aria-hidden />
          </Button>
        )}
      </div>
      <div className="flex flex-col gap-2 text-sm">
        <Person role={t('driver')} name={v.driverName} phone={v.driverPhone} />
        {v.helperName && <Person role={t('helper')} name={v.helperName} phone={v.helperPhone} />}
        <div className="flex flex-col gap-0.5">
          <span className="text-muted-foreground">{t('routes')}</span>
          <span>{v.routes.length ? v.routes.map((r) => r.name).join(', ') : t('noRoutes')}</span>
        </div>
        {v.note && (
          <div className="flex flex-col gap-0.5">
            <span className="text-muted-foreground">{t('note')}</span>
            <span className="break-words whitespace-pre-line">{v.note}</span>
          </div>
        )}
      </div>
    </li>
  );
}

function Person({ role, name, phone }: { role: string; name: string; phone: string | null }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-col gap-0.5">
        <span className="text-muted-foreground">{role}</span>
        <span className="font-medium">{name}</span>
      </div>
      {phone && <CallLink phone={phone} name={name} />}
    </div>
  );
}

type Form = {
  registrationNo: string;
  kind: TransportVehicleKind;
  seats: string;
  driverName: string;
  driverPhone: string;
  helperName: string;
  helperPhone: string;
  note: string;
};

function VehicleDialog({
  vehicle,
  onClose,
}: {
  vehicle: TransportVehicleView | null;
  onClose: () => void;
}) {
  const t = useTranslations('transport.vehicles');
  const tc = useTranslations('transport.common');
  const locale = useLocale() as Locale;
  const describe = useTransportError();
  const refresh = useTransportRefresh();
  const { client } = useAuth();
  const [v, setV] = useState<Form>({
    registrationNo: vehicle?.registrationNo ?? '',
    kind: vehicle?.kind ?? 'BUS',
    seats: vehicle ? String(vehicle.seats) : '',
    driverName: vehicle?.driverName ?? '',
    driverPhone: vehicle ? formatBdPhone(vehicle.driverPhone) : '',
    helperName: vehicle?.helperName ?? '',
    helperPhone: vehicle?.helperPhone ? formatBdPhone(vehicle.helperPhone) : '',
    note: vehicle?.note ?? '',
  });
  const [active, setActive] = useState(vehicle?.isActive ?? true);
  const [touched, setTouched] = useState(false);
  const [duplicate, setDuplicate] = useState<string | null>(null);
  const [full, setFull] = useState<TransportVehicleFull | null>(null);
  const set = (key: keyof Form) => (value: string) => setV((old) => ({ ...old, [key]: value }));

  const seats = Number(toAsciiDigits(v.seats.trim()));
  const problems: Partial<Record<keyof Form, string>> = {};
  if (!v.registrationNo.trim()) problems.registrationNo = t('required');
  if (
    !v.seats.trim() ||
    !Number.isInteger(seats) ||
    seats < TRANSPORT_LIMITS.seatsMin ||
    seats > TRANSPORT_LIMITS.seatsMax
  ) {
    problems.seats = t('seatsRange', {
      min: formatCount(TRANSPORT_LIMITS.seatsMin, locale),
      max: formatCount(TRANSPORT_LIMITS.seatsMax, locale),
    });
  }
  if (!v.driverName.trim()) problems.driverName = t('required');
  if (!normalizeBdPhone(v.driverPhone)) problems.driverPhone = t('badPhone');
  if (v.helperPhone.trim() && !normalizeBdPhone(v.helperPhone))
    problems.helperPhone = t('badPhone');
  const shown = touched ? problems : {};

  const save = useMutation({
    mutationFn: (confirmOverCapacity: boolean) => {
      const json = {
        registrationNo: v.registrationNo.trim(),
        kind: v.kind,
        seats,
        driverName: v.driverName.trim(),
        driverPhone: v.driverPhone.trim(),
        helperName: v.helperName.trim() || null,
        helperPhone: v.helperPhone.trim() || null,
        note: v.note.trim() || null,
      };
      return vehicle
        ? client.api<TransportVehicleView>(`/transport/vehicles/${idPart(vehicle.id)}`, {
            method: 'PATCH',
            json: { ...json, isActive: active, confirmOverCapacity },
          })
        : client.api<TransportVehicleView>('/transport/vehicles', { method: 'POST', json });
    },
    onSuccess: () => {
      setFull(null);
      refresh();
      toast.success(vehicle ? t('saved') : t('created'));
      onClose();
    },
    onError: (e) => {
      const over = vehicleFullOf(e);
      if (over) {
        setFull(over);
        return;
      }
      setFull(null);
      if (transportErrorCode(e) === 'VEHICLE_DUPLICATE') {
        setDuplicate(describe(e));
        return;
      }
      toast.error(describe(e));
    },
  });

  return (
    <>
      <FormDialog
        open
        onOpenChange={(open) => !open && onClose()}
        title={vehicle ? t('editTitle') : t('newTitle')}
        submitLabel={t('save')}
        pending={save.isPending}
        noValidate
        testId="vehicle-dialog"
        onSubmit={() => {
          setTouched(true);
          if (Object.keys(problems).length === 0) save.mutate(false);
        }}
      >
        <TextField
          id="vehicle-number"
          label={t('number')}
          hint={t('numberHint')}
          value={v.registrationNo}
          onChange={(value) => {
            setDuplicate(null);
            set('registrationNo')(value);
          }}
          maxLength={TRANSPORT_LIMITS.registrationNo}
          error={shown.registrationNo ?? duplicate}
          required
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            id="vehicle-kind"
            label={t('kind')}
            value={v.kind}
            onChange={(value) => setV((old) => ({ ...old, kind: value as TransportVehicleKind }))}
            options={TRANSPORT_VEHICLE_KINDS.map((k) => ({ value: k, label: tc(`kind.${k}`) }))}
          />
          <TextField
            id="vehicle-seats"
            label={t('seats')}
            value={v.seats}
            onChange={set('seats')}
            inputMode="numeric"
            error={shown.seats}
            required
          />
          <TextField
            id="vehicle-driver"
            label={t('driverName')}
            value={v.driverName}
            onChange={set('driverName')}
            maxLength={TRANSPORT_LIMITS.personName}
            error={shown.driverName}
            required
          />
          <TextField
            id="vehicle-driver-phone"
            label={t('driverPhone')}
            value={v.driverPhone}
            onChange={set('driverPhone')}
            type="tel"
            inputMode="tel"
            autoComplete="off"
            error={shown.driverPhone}
            required
          />
          <TextField
            id="vehicle-helper"
            label={t('helperName')}
            value={v.helperName}
            onChange={set('helperName')}
            maxLength={TRANSPORT_LIMITS.personName}
          />
          <TextField
            id="vehicle-helper-phone"
            label={t('helperPhone')}
            value={v.helperPhone}
            onChange={set('helperPhone')}
            type="tel"
            inputMode="tel"
            autoComplete="off"
            error={shown.helperPhone}
          />
        </div>
        <TextField
          id="vehicle-note"
          label={t('note')}
          value={v.note}
          onChange={set('note')}
          maxLength={TRANSPORT_LIMITS.note}
        />
        {vehicle && (
          <ToggleField
            id="vehicle-active"
            checked={active}
            onChange={setActive}
            label={t('active')}
            hint={t('activeHint')}
          />
        )}
      </FormDialog>
      <VehicleFullDialog
        full={full}
        pending={save.isPending}
        onCancel={() => setFull(null)}
        onConfirm={() => save.mutate(true)}
      />
    </>
  );
}
