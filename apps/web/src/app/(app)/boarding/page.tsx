'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatCount,
  formatDate,
  type BoardingAllotmentView,
  type BoardingChangeResult,
  type BoardingOccupant,
  type BoardingRoomsResponse,
  type BoardingRoomView,
} from '@jantrik/shared';
import { ArrowRightLeftIcon, BedDoubleIcon, DoorOpenIcon, LogOutIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import {
  BoardingTabs,
  EndPreviewNote,
  FormError,
  StudentPicker,
  boardingKeys,
  useBoardingError,
  useBoardingRoles,
  useChangeNotice,
  useEndPreview,
  useStudentName,
} from '@/components/boarding/kit';
import { EmptyState, LoadError } from '@/components/fees/counter/kit';
import { SectionCard, SelectField, TextField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { canConfirmEnd } from '@/lib/boarding';

export default function BoardingPage() {
  return (
    <PageGate page="boarding">
      <div className="flex flex-col gap-(--section-gap)">
        <BoardingTabs />
        <Rooms />
      </div>
    </PageGate>
  );
}

type Action =
  | { kind: 'allot' }
  | { kind: 'move'; occupant: BoardingOccupant }
  | { kind: 'end'; occupant: BoardingOccupant };

/**
 * Rooms and seats (docs/boarding.md): who is where today and which seats are free; OWNER/ADMIN
 * give a seat, change a room and end a seat (the fees module cancels what an end no longer
 * charges, MB-7).
 */
function Rooms() {
  const t = useTranslations('boarding.rooms');
  const tCommon = useTranslations('boarding.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const { manages } = useBoardingRoles();
  const describe = useBoardingError();
  const [action, setAction] = useState<Action | null>(null);
  const rooms = useQuery({
    queryKey: boardingKeys.rooms(tenantId),
    queryFn: () => client.api<BoardingRoomsResponse>('/boarding/rooms'),
  });

  if (rooms.isPending) {
    return (
      <div className="grid gap-(--gap) sm:grid-cols-2" aria-busy="true">
        {[0, 1].map((i) => (
          <Skeleton key={i} className="h-48 w-full" />
        ))}
      </div>
    );
  }
  if (rooms.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(rooms.error)}`}
        onRetry={() => void rooms.refetch()}
      />
    );
  }
  const { totals } = rooms.data;
  const open = rooms.data.rooms.filter((r) => r.isActive);
  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="boarding-rooms">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-xl font-semibold">{t('title')}</h2>
          <p className="text-muted-foreground text-sm">{t('subtitle')}</p>
        </div>
        {manages && open.length > 0 && (
          <Button onClick={() => setAction({ kind: 'allot' })} data-testid="boarding-allot">
            <BedDoubleIcon aria-hidden />
            {t('allot')}
          </Button>
        )}
      </div>

      <dl className="grid grid-cols-3 gap-(--gap)" data-testid="boarding-totals">
        {(
          [
            ['capacity', totals.capacity],
            ['occupied', totals.occupied],
            ['free', totals.free],
          ] as const
        ).map(([key, value]) => (
          <div key={key} className="bg-card rounded-xl border p-3">
            <dt className="text-muted-foreground text-sm">{t(key)}</dt>
            <dd className="text-2xl font-semibold tabular-nums">{formatCount(value, locale)}</dd>
          </div>
        ))}
      </dl>

      {action?.kind === 'allot' && (
        <AllotForm rooms={open} today={rooms.data.today} onDone={() => setAction(null)} />
      )}

      {rooms.data.rooms.length === 0 ? (
        <EmptyState
          icon={DoorOpenIcon}
          title={t('emptyTitle')}
          text={t('emptyText')}
          action={
            manages ? (
              <ButtonLink href="/boarding/setup" variant="outline">
                {tCommon('room')}
              </ButtonLink>
            ) : undefined
          }
        />
      ) : (
        <ul className="grid gap-(--gap) lg:grid-cols-2">
          {rooms.data.rooms.map((room) => (
            <RoomCard
              key={room.id}
              room={room}
              rooms={open}
              today={rooms.data.today}
              action={action}
              setAction={setAction}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function RoomCard({
  room,
  rooms,
  today,
  action,
  setAction,
}: {
  room: BoardingRoomView;
  rooms: BoardingRoomView[];
  today: string;
  action: Action | null;
  setAction: (a: Action | null) => void;
}) {
  const t = useTranslations('boarding.rooms');
  const tCommon = useTranslations('boarding.common');
  const locale = useLocale() as Locale;
  const name = useStudentName();
  const { manages } = useBoardingRoles();
  const place = [room.building, room.floor].filter(Boolean).join(' · ');
  return (
    <li
      className="bg-card flex min-w-0 flex-col gap-3 rounded-xl border p-4"
      data-testid="boarding-room"
      data-room-name={room.name}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <h3 className="font-semibold wrap-break-word">{room.name}</h3>
          {place && <span className="text-muted-foreground text-sm">{place}</span>}
        </div>
        <span className="flex flex-wrap items-center gap-2 text-sm">
          {!room.isActive && (
            <span className="bg-muted rounded-full px-2.5 py-0.5 font-medium">
              {tCommon('inactive')}
            </span>
          )}
          <span className="font-semibold tabular-nums">
            {t('ofCapacity', {
              occupied: formatCount(room.occupants.length, locale),
              capacity: formatCount(room.capacity, locale),
            })}
          </span>
          {room.isActive && (
            <span
              className={
                room.free > 0
                  ? 'bg-success-soft text-success rounded-full px-2.5 py-0.5 font-medium'
                  : 'bg-muted rounded-full px-2.5 py-0.5 font-medium'
              }
              data-testid="boarding-room-free"
            >
              {t('freeSeats', { count: formatCount(room.free, locale) })}
            </span>
          )}
        </span>
      </div>
      {room.occupants.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('emptyRoom')}</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {room.occupants.map((o) => {
            const open =
              action && action.kind !== 'allot' && action.occupant.allotmentId === o.allotmentId;
            return (
              <li
                key={o.allotmentId}
                className="flex flex-col gap-2 p-3"
                data-testid="boarding-occupant"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-col">
                    <Link
                      href={`/boarding/students/${o.student.id}`}
                      className="text-link font-medium wrap-break-word hover:underline"
                    >
                      {name(o.student)}
                    </Link>
                    <span className="text-muted-foreground text-sm">
                      {o.seatLabel && (
                        <span className="text-foreground me-2 font-mono">{o.seatLabel}</span>
                      )}
                      {tCommon('since', { date: formatDate(o.fromDate, locale) })}
                      {o.toDate && ` · ${tCommon('until', { date: formatDate(o.toDate, locale) })}`}
                    </span>
                  </div>
                  {manages && (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setAction({ kind: 'move', occupant: o })}
                      >
                        <ArrowRightLeftIcon aria-hidden />
                        {t('move')}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setAction({ kind: 'end', occupant: o })}
                        data-testid="boarding-end"
                      >
                        <LogOutIcon aria-hidden />
                        {t('end')}
                      </Button>
                    </div>
                  )}
                </div>
                {open && action.kind === 'move' && (
                  <MoveForm
                    occupant={o}
                    rooms={rooms}
                    today={today}
                    onDone={() => setAction(null)}
                  />
                )}
                {open && action.kind === 'end' && (
                  <EndForm occupant={o} today={today} onDone={() => setAction(null)} />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

/** The shared submit of the three forms: send, tell what fees did, refresh the area. */
function useSeatChange(done: string, onDone: () => void) {
  const queryClient = useQueryClient();
  const notice = useChangeNotice();
  const describe = useBoardingError();
  const tCommon = useTranslations('boarding.common');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const run = async (send: () => Promise<BoardingChangeResult<BoardingAllotmentView>>) => {
    setError(null);
    setSaving(true);
    try {
      const result = await send();
      notice(result, done);
      await queryClient.invalidateQueries({ queryKey: ['boarding'] });
      await queryClient.invalidateQueries({ queryKey: ['fees'] });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError && err.status === 400 ? tCommon('required') : describe(err));
    } finally {
      setSaving(false);
    }
  };
  return { run, error, saving };
}

function roomOptions(rooms: BoardingRoomView[], locale: Locale, free: (count: string) => string) {
  return rooms.map((r) => ({
    value: r.id,
    label: `${r.name} · ${free(formatCount(r.free, locale))}`,
  }));
}

function AllotForm({
  rooms,
  today,
  onDone,
}: {
  rooms: BoardingRoomView[];
  today: string;
  onDone: () => void;
}) {
  const t = useTranslations('boarding.rooms');
  const tCommon = useTranslations('boarding.common');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const [student, setStudent] = useState<{ id: string; name: string } | null>(null);
  const [roomId, setRoomId] = useState(rooms.find((r) => r.free > 0)?.id ?? '');
  const [seat, setSeat] = useState('');
  const [fromDate, setFromDate] = useState(today);
  const change = useSeatChange(t('allotDone'), onDone);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!student || !roomId || !fromDate) return;
    void change.run(() =>
      client.api('/boarding/allotments', {
        method: 'POST',
        json: { studentId: student.id, roomId, seatLabel: seat, fromDate },
      }),
    );
  };
  return (
    <form onSubmit={submit} className="max-w-xl" noValidate data-testid="boarding-allot-form">
      <SectionCard id="boarding-allot" title={t('allotTitle')} hint={t('allotHint')}>
        <StudentPicker id="allot-student" value={student} onChange={setStudent} />
        <SelectField
          id="allot-room"
          label={tCommon('room')}
          value={roomId}
          onChange={setRoomId}
          placeholder="—"
          options={roomOptions(rooms, locale, (count) => t('freeSeats', { count }))}
          required
        />
        <TextField
          id="allot-seat"
          label={tCommon('seat')}
          hint={tCommon('seatHint')}
          value={seat}
          onChange={setSeat}
          autoComplete="off"
          className="font-mono"
        />
        <TextField
          id="allot-from"
          type="date"
          label={tCommon('fromDate')}
          value={fromDate}
          onChange={setFromDate}
          required
        />
        <FormError error={change.error} />
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            disabled={change.saving || !student}
            data-testid="boarding-allot-submit"
          >
            {change.saving ? tCommon('saving') : t('allot')}
          </Button>
          <Button type="button" variant="ghost" onClick={onDone}>
            {tCommon('cancel')}
          </Button>
        </div>
      </SectionCard>
    </form>
  );
}

function MoveForm({
  occupant,
  rooms,
  today,
  onDone,
}: {
  occupant: BoardingOccupant;
  rooms: BoardingRoomView[];
  today: string;
  onDone: () => void;
}) {
  const t = useTranslations('boarding.rooms');
  const tCommon = useTranslations('boarding.common');
  const locale = useLocale() as Locale;
  const name = useStudentName();
  const { client } = useAuth();
  const [roomId, setRoomId] = useState('');
  const [seat, setSeat] = useState('');
  const [onDate, setOnDate] = useState(today);
  const change = useSeatChange(t('moveDone'), onDone);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!roomId || !onDate) return;
    void change.run(() =>
      client.api(`/boarding/allotments/${occupant.allotmentId}/move`, {
        method: 'POST',
        json: { roomId, seatLabel: seat, onDate },
      }),
    );
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3 rounded-md border p-3" noValidate>
      <p className="font-medium">{t('moveTitle', { name: name(occupant.student) })}</p>
      <p className="text-muted-foreground text-sm">{t('moveHint')}</p>
      <SelectField
        id={`move-room-${occupant.allotmentId}`}
        label={tCommon('room')}
        value={roomId}
        onChange={setRoomId}
        placeholder="—"
        options={roomOptions(rooms, locale, (count) => t('freeSeats', { count }))}
        required
      />
      <TextField
        id={`move-seat-${occupant.allotmentId}`}
        label={tCommon('seat')}
        hint={tCommon('seatHint')}
        value={seat}
        onChange={setSeat}
        autoComplete="off"
        className="font-mono"
      />
      <TextField
        id={`move-on-${occupant.allotmentId}`}
        type="date"
        label={t('onDate')}
        value={onDate}
        onChange={setOnDate}
        required
      />
      <FormError error={change.error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={change.saving}>
          {change.saving ? tCommon('saving') : t('confirm')}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          {tCommon('cancel')}
        </Button>
      </div>
    </form>
  );
}

function EndForm({
  occupant,
  today,
  onDone,
}: {
  occupant: BoardingOccupant;
  today: string;
  onDone: () => void;
}) {
  const t = useTranslations('boarding.rooms');
  const tCommon = useTranslations('boarding.common');
  const name = useStudentName();
  const { client } = useAuth();
  const [toDate, setToDate] = useState(today);
  const [reason, setReason] = useState('');
  const change = useSeatChange(t('endDone'), onDone);
  // What this end would cancel, shown before confirming (review round 1 of #55).
  const preview = useEndPreview(`/boarding/allotments/${occupant.allotmentId}/end-preview`, toDate);
  const blocked = (preview.data?.blockedBy.length ?? 0) > 0;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!toDate || reason.trim().length < 3) return;
    void change.run(() =>
      client.api(`/boarding/allotments/${occupant.allotmentId}/end`, {
        method: 'PATCH',
        json: { toDate, reason },
      }),
    );
  };
  return (
    <form
      onSubmit={submit}
      className="flex flex-col gap-3 rounded-md border p-3"
      noValidate
      data-testid="boarding-end-form"
    >
      <p className="font-medium">{t('endTitle', { name: name(occupant.student) })}</p>
      <p className="text-muted-foreground text-sm">{t('endHint')}</p>
      <p className="text-muted-foreground text-sm">{t('wrongRoomHint')}</p>
      <TextField
        id={`end-to-${occupant.allotmentId}`}
        type="date"
        label={tCommon('toDate')}
        value={toDate}
        onChange={setToDate}
        required
      />
      <TextField
        id={`end-reason-${occupant.allotmentId}`}
        label={tCommon('reason')}
        value={reason}
        onChange={setReason}
        maxLength={200}
        required
      />
      <EndPreviewNote preview={preview.data} error={preview.error} />
      <FormError error={change.error} />
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={
            !canConfirmEnd({
              saving: change.saving,
              reason,
              loading: preview.isLoading,
              blocked,
            })
          }
          data-testid="boarding-end-submit"
        >
          {change.saving ? tCommon('saving') : t('confirm')}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          {tCommon('cancel')}
        </Button>
      </div>
    </form>
  );
}
