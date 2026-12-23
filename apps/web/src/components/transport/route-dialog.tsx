'use client';

import { useMutation } from '@tanstack/react-query';
import {
  TRANSPORT_LIMITS,
  type TransportRouteListItem,
  type TransportVehicleFull,
  type TransportVehicleView,
} from '@jantrik/shared';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { SelectField, TextField, ToggleField } from '@/components/form-kit';
import { FormDialog } from '@/components/setup/setup-kit';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';
import {
  VehicleFullDialog,
  useTransportError,
  useTransportQuery,
  useTransportRefresh,
  useVehicleLine,
  vehicleFullOf,
} from './kit';

/**
 * A new route, or a route's details (OWNER/ADMIN, P2-5.4): its name, code, vehicle and note, and
 * on or off. A vehicle that would carry more than its seats asks to confirm (P2-5.6).
 */
export function RouteDialog({
  route,
  onClose,
  onSaved,
}: {
  route: TransportRouteListItem | null;
  onClose: () => void;
  onSaved?: (route: TransportRouteListItem) => void;
}) {
  const t = useTranslations('transport.routeForm');
  const describe = useTransportError();
  const refresh = useTransportRefresh();
  const vehicleLine = useVehicleLine();
  const { client } = useAuth();
  const vehicles = useTransportQuery<TransportVehicleView[]>('/transport/vehicles');
  const [name, setName] = useState(route?.name ?? '');
  const [code, setCode] = useState(route?.code ?? '');
  const [vehicleId, setVehicleId] = useState(route?.vehicle?.id ?? '');
  const [note, setNote] = useState(route?.note ?? '');
  const [active, setActive] = useState(route?.isActive ?? true);
  const [touched, setTouched] = useState(false);
  const [full, setFull] = useState<TransportVehicleFull | null>(null);
  const save = useMutation({
    mutationFn: (confirmOverCapacity: boolean) => {
      const json = {
        name: name.trim(),
        code: code.trim() || null,
        vehicleId: vehicleId || null,
        note: note.trim() || null,
      };
      return route
        ? client.api<TransportRouteListItem>(`/transport/routes/${idPart(route.id)}`, {
            method: 'PATCH',
            json: { ...json, isActive: active, confirmOverCapacity },
          })
        : client.api<TransportRouteListItem>('/transport/routes', { method: 'POST', json });
    },
    onSuccess: (saved) => {
      setFull(null);
      refresh();
      toast.success(route ? t('saved') : t('created'));
      onSaved?.(saved);
      onClose();
    },
    onError: (e) => {
      const over = vehicleFullOf(e);
      if (over && route) {
        setFull(over);
        return;
      }
      setFull(null);
      toast.error(describe(e));
    },
  });
  // Active vehicles, and the route's own even when it is turned off (so it stays shown).
  const options = (vehicles.data ?? [])
    .filter((v) => v.isActive || v.id === route?.vehicle?.id)
    .map((v) => ({ value: v.id, label: vehicleLine(v) }));
  return (
    <>
      <FormDialog
        open
        onOpenChange={(open) => !open && onClose()}
        title={route ? t('editTitle') : t('newTitle')}
        description={t('hint')}
        submitLabel={t('save')}
        pending={save.isPending}
        noValidate
        testId="route-dialog"
        onSubmit={() => {
          setTouched(true);
          if (name.trim()) save.mutate(false);
        }}
      >
        <TextField
          id="route-name"
          label={t('name')}
          value={name}
          onChange={setName}
          maxLength={TRANSPORT_LIMITS.routeName}
          error={touched && !name.trim() ? t('required') : null}
          required
        />
        <TextField
          id="route-code"
          label={t('code')}
          hint={t('codeHint')}
          value={code}
          onChange={setCode}
          maxLength={TRANSPORT_LIMITS.routeCode}
        />
        <SelectField
          id="route-vehicle"
          label={t('vehicle')}
          hint={options.length === 0 ? t('noVehicles') : undefined}
          value={vehicleId}
          onChange={setVehicleId}
          placeholder={t('noVehicle')}
          options={options}
        />
        <TextField
          id="route-note"
          label={t('note')}
          value={note}
          onChange={setNote}
          maxLength={TRANSPORT_LIMITS.note}
        />
        {route && (
          <ToggleField
            id="route-active"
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
