'use client';

import { useMutation } from '@tanstack/react-query';
import {
  TRANSPORT_LIMITS,
  formatCount,
  type TransportAssignResult,
  type TransportCandidate,
  type TransportClassOption,
  type TransportRouteDetail,
  type TransportVehicleFull,
} from '@jantrik/shared';
import { SearchIcon, UserPlusIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { SectionCard, SelectField, TextField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import {
  BackLink,
  RiderMeta,
  TransportNotice,
  VehicleFullDialog,
  riderName,
  useStopTimes,
  useTransportError,
  useTransportManager,
  useTransportQuery,
  useTransportRefresh,
  vehicleFullOf,
  RouteLoadFailed,
  RouteNotFound,
  useRouteIdParam,
} from '@/components/transport/kit';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';
import { useLabel } from '@/lib/hooks';
import { displayName } from '@/lib/names';

/**
 * Students to a stop of this route (OWNER/ADMIN, P2-5.5): pick a class or a section (in the
 * institute's own words) or search, tick the students, choose the stop and the first day. A
 * student on another stop is moved (the old stop ends the day before); one already on this stop
 * stays. A vehicle that would carry more than its seats asks to confirm (P2-5.6).
 */
export default function AssignPage() {
  return (
    <PageGate page="transport">
      <AssignGate />
    </PageGate>
  );
}

function AssignGate() {
  const id = useRouteIdParam();
  return id ? <AssignBody id={id} /> : <RouteNotFound />;
}

function AssignBody({ id }: { id: string }) {
  const t = useTranslations('transport.assign');
  const manages = useTransportManager();
  const detail = useTransportQuery<TransportRouteDetail>(`/transport/routes/${id}`);
  if (manages === null || detail.isPending) return <Skeleton className="h-96 rounded-xl" />;
  if (!manages) return <TransportNotice>{t('adminOnly')}</TransportNotice>;
  if (!detail.data) return <RouteLoadFailed error={detail.error} />;
  const route = detail.data;
  const back = <BackLink href={`/transport/routes/${idPart(route.id)}`} label={route.name} />;
  if (!route.isActive) {
    return (
      <div className="flex flex-col gap-4">
        {back}
        <TransportNotice>{t('routeOff')}</TransportNotice>
      </div>
    );
  }
  if (!route.stops.some((s) => s.isActive)) {
    return (
      <div className="flex flex-col gap-4">
        {back}
        <TransportNotice>{t('noStops')}</TransportNotice>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {back}
      <Assign route={route} />
    </div>
  );
}

function Assign({ route }: { route: TransportRouteDetail }) {
  const t = useTranslations('transport.assign');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const times = useStopTimes();
  const describe = useTransportError();
  const refresh = useTransportRefresh();
  const router = useRouter();
  const { client } = useAuth();
  const stops = route.stops.filter((s) => s.isActive);
  const [stopId, setStopId] = useState(stops[0]!.id);
  const [fromDate, setFromDate] = useState<string>(route.today);
  const [classLevelId, setClassLevelId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [full, setFull] = useState<TransportVehicleFull | null>(null);
  const classes = useTransportQuery<TransportClassOption[]>('/transport/classes');
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  else {
    if (classLevelId) params.set('classLevelId', classLevelId);
    if (sectionId) params.set('sectionId', sectionId);
  }
  const query = params.toString();
  const candidates = useTransportQuery<TransportCandidate[]>(
    query ? `/transport/candidates?${query}` : null,
  );
  const sections = classes.data?.find((c) => c.id === classLevelId)?.sections ?? [];
  const list = candidates.data ?? [];
  const here = (c: TransportCandidate) => c.current?.stopId === stopId;
  const open = list.filter((c) => !here(c));
  const allPicked = open.length > 0 && open.every((c) => picked.has(c.studentId));
  const tooMany = picked.size > TRANSPORT_LIMITS.studentsAtOnce;

  const toggle = (id: string, on: boolean) =>
    setPicked((old) => {
      const next = new Set(old);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const assign = useMutation({
    mutationFn: (confirmOverCapacity: boolean) =>
      client.api<TransportAssignResult>('/transport/assignments', {
        method: 'POST',
        json: {
          stopId,
          studentIds: [...picked],
          fromDate: fromDate || route.today,
          confirmOverCapacity,
        },
      }),
    onSuccess: (res) => {
      setFull(null);
      refresh();
      toast.success(
        t('done', {
          assigned: formatCount(res.assigned, locale),
          moved: formatCount(res.moved, locale),
          unchanged: formatCount(res.unchanged, locale),
        }),
      );
      router.push(`/transport/routes/${idPart(route.id)}`);
    },
    onError: (e) => {
      const over = vehicleFullOf(e);
      if (over) {
        setFull(over);
        return;
      }
      setFull(null);
      toast.error(describe(e));
    },
  });

  const stopOptions = stops.map((s, i) => {
    const when = times(s);
    return {
      value: s.id,
      label: `${formatCount(i + 1, locale)}. ${s.name}${when ? ` (${when})` : ''}`,
    };
  });

  return (
    <>
      <SectionCard id="assign-where" title={t('whereTitle', { route: route.name })}>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            id="assign-stop"
            label={t('stop')}
            value={stopId}
            onChange={setStopId}
            options={stopOptions}
          />
          <TextField
            id="assign-from"
            type="date"
            label={t('from')}
            hint={t('fromHint', { days: formatCount(TRANSPORT_LIMITS.backdateDays, locale) })}
            value={fromDate}
            onChange={setFromDate}
            max={route.today}
          />
        </div>
      </SectionCard>
      <SectionCard
        id="assign-who"
        title={t('whoTitle')}
        hint={t('whoHint', {
          classLevel: label('class_level', t('classWord'), { inText: true }),
        })}
      >
        <div className="flex flex-wrap items-end gap-3">
          <SelectField
            id="assign-class"
            label={label('class_level', t('classWord'))}
            value={classLevelId}
            onChange={(value) => {
              setClassLevelId(value);
              setSectionId('');
              setQ('');
              setTyped('');
            }}
            placeholder="—"
            options={(classes.data ?? []).map((c) => ({
              value: c.id,
              label: displayName(c.nameBn, c.nameEn, locale),
            }))}
            className="min-w-44"
          />
          <SelectField
            id="assign-section"
            label={label('section', t('sectionWord'))}
            value={sectionId}
            onChange={(value) => {
              setSectionId(value);
              setQ('');
              setTyped('');
            }}
            placeholder={t('allSections')}
            options={sections.map((s) => ({ value: s.id, label: s.name }))}
            disabled={!classLevelId}
            className="min-w-36"
          />
          <form
            className="flex flex-1 flex-wrap items-end gap-2"
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              setQ(typed.trim());
            }}
          >
            <TextField
              id="assign-q"
              label={t('search')}
              value={typed}
              onChange={setTyped}
              autoComplete="off"
              enterKeyHint="search"
              className="min-w-48 flex-1"
            />
            <Button type="submit" variant="outline" aria-label={t('searchGo')}>
              <SearchIcon aria-hidden />
            </Button>
          </form>
        </div>
        {!query ? (
          <p className="text-muted-foreground text-sm">
            {t('pickFirst', {
              classLevel: label('class_level', t('classWord'), { inText: true }),
            })}
          </p>
        ) : candidates.isPending ? (
          <Skeleton className="h-40" />
        ) : list.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('none')}</p>
        ) : (
          <div className="flex flex-col gap-2">
            <label className="flex min-h-11 items-center gap-3 border-b pb-2 text-sm font-medium">
              <input
                type="checkbox"
                className="size-5"
                checked={allPicked}
                disabled={open.length === 0}
                onChange={(e) =>
                  setPicked((old) => {
                    const next = new Set(old);
                    for (const c of open) {
                      if (e.target.checked) next.add(c.studentId);
                      else next.delete(c.studentId);
                    }
                    return next;
                  })
                }
                data-testid="pick-all"
              />
              {t('pickAll', { count: formatCount(open.length, locale) })}
            </label>
            <ul className="flex flex-col divide-y" data-testid="candidate-list">
              {list.map((c) => {
                const already = here(c);
                return (
                  <li key={c.studentId}>
                    <label className="flex min-h-11 items-start gap-3 py-2">
                      <input
                        type="checkbox"
                        className="mt-0.5 size-5 shrink-0"
                        checked={already || picked.has(c.studentId)}
                        disabled={already}
                        onChange={(e) => toggle(c.studentId, e.target.checked)}
                        data-testid="pick-student"
                      />
                      <span className="flex min-w-0 flex-col">
                        <span className="font-medium break-words">{riderName(c, locale)}</span>
                        <RiderMeta rider={c} />
                        {c.current && (
                          <span className="text-muted-foreground text-sm">
                            {already
                              ? t('alreadyHere')
                              : t('ridesNow', {
                                  route: c.current.routeName,
                                  stop: c.current.stopName,
                                })}
                          </span>
                        )}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </SectionCard>
      <div className="bg-background/95 sticky bottom-0 flex flex-wrap items-center justify-between gap-3 border-t py-3">
        <span className={tooMany ? 'text-destructive text-sm font-medium' : 'text-sm'}>
          {tooMany
            ? t('tooMany', { max: formatCount(TRANSPORT_LIMITS.studentsAtOnce, locale) })
            : t('picked', { count: formatCount(picked.size, locale) })}
        </span>
        <Button
          onClick={() => assign.mutate(false)}
          disabled={picked.size === 0 || tooMany || assign.isPending}
          aria-busy={assign.isPending || undefined}
          data-testid="assign-submit"
        >
          <UserPlusIcon aria-hidden />
          {t('submit')}
        </Button>
      </div>
      <VehicleFullDialog
        full={full}
        pending={assign.isPending}
        onCancel={() => setFull(null)}
        onConfirm={() => assign.mutate(true)}
      />
    </>
  );
}
