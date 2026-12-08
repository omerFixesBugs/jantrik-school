'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  bellProblems,
  CLASS_ROOM_NAME_MAX,
  defaultRoutineVersion,
  formatCount,
  formatPeriodTime,
  normalizeClock,
  ROUTINE_LABEL_MAX,
  ROUTINE_MAX_PERIODS,
  ROUTINE_VERSION_NOTE_MAX,
  type BellProblem,
  type ClassRoomView,
  type RoutineBellResponse,
  type RoutinePeriodKind,
  type RoutineVersionsResponse,
  type RoutineVersionView,
} from '@jantrik/shared';
import { BellIcon, ChevronLeftIcon, DoorOpenIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import { DateInput } from '@/components/date-input';
import { ActionBar } from '@/components/form-layout';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button, ButtonLink } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { inputDigits, wholeNumber } from '@/lib/attendance/time-input';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage } from '@/lib/hooks';
import { displayName } from '@/lib/names';
import { cn } from '@/lib/utils';
import { PickSelect, SELECT_CLASS } from './pick-select';
import { invalidateRoutine, useRoutineBell, useRoutineRooms, useRoutineVersions } from './queries';
import { RoutineLoadError, VersionStatePill, useValidity } from './text';

/** A titled block of the setup page. */
function Panel({
  title,
  icon: Icon,
  hint,
  children,
  testId,
}: {
  title: string;
  icon: typeof BellIcon;
  hint?: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <section
      className="bg-card rounded-card flex flex-col gap-3 border p-4 sm:p-5"
      data-testid={testId}
    >
      <div className="flex items-start gap-3">
        <span className="bg-primary-soft text-primary-ink flex size-9 shrink-0 items-center justify-center rounded-lg">
          <Icon aria-hidden className="size-5" />
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="font-semibold">{title}</h2>
          {hint && <p className="text-muted-foreground text-sm">{hint}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}

/**
 * `/routine/setup` (OWNER/ADMIN): the year's routine versions (each valid from a date, RT-2), a
 * new one (copying the bell and the cells of another), the chosen version's bell (periods and
 * breaks by shift, RT-3) and the institute's class rooms.
 */
export function RoutineSetupScreen() {
  const t = useTranslations('routine.setup');
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const yearParam = params.get('year');
  const versions = useRoutineVersions(yearParam);
  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    router.replace(`${pathname}?${next}`, { scroll: false });
  };
  if (versions.isPending) return <Skeleton className="rounded-card h-64" />;
  if (versions.isError) return <RoutineLoadError onRetry={() => void versions.refetch()} />;
  const data = versions.data;
  const versionParam = params.get('version');
  const selected =
    data.versions.find((v) => v.id === versionParam) ??
    defaultRoutineVersion(data.versions, data.today);

  return (
    <div className="flex flex-col gap-4" data-testid="routine-setup">
      <Link
        href="/routine"
        className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm"
      >
        <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
        {t('backToRoutine')}
      </Link>
      {data.years.length > 1 && (
        <PickSelect
          id="routine-setup-year"
          label={t('year')}
          value={data.year?.id ?? ''}
          onChange={(v) => set({ year: v, version: null })}
          options={data.years.map((y) => ({ value: y.id, label: y.name }))}
          className="sm:max-w-xs"
        />
      )}
      {!data.year ? (
        <p className="text-muted-foreground">{t('noYear')}</p>
      ) : (
        <>
          <VersionsPanel
            data={data}
            selectedId={selected?.id ?? null}
            onSelect={(id) => set({ version: id })}
          />
          {selected && <BellPanel key={selected.id} versionId={selected.id} />}
        </>
      )}
      <RoomsPanel />
    </div>
  );
}

function VersionsPanel({
  data,
  selectedId,
  onSelect,
}: {
  data: RoutineVersionsResponse;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const t = useTranslations('routine.setup');
  const locale = useLocale() as Locale;
  const validity = useValidity();
  const [deleting, setDeleting] = useState<RoutineVersionView | null>(null);
  const firstSection = data.sections[0];
  return (
    <Panel
      title={t('versionsTitle')}
      icon={BellIcon}
      hint={t('versionsHint')}
      testId="routine-versions"
    >
      {data.versions.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('noVersions')}</p>
      ) : (
        <ul className="flex flex-col divide-y rounded-md border">
          {data.versions.map((v) => (
            <li
              key={v.id}
              className={cn(
                'flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5',
                v.id === selectedId && 'bg-primary-soft/40',
              )}
              data-testid="routine-version-row"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{validity(v)}</span>
                  <VersionStatePill state={v.state} />
                </span>
                <span className="text-muted-foreground text-sm">
                  {t('counts', {
                    periods: formatCount(v.periodCount, locale),
                    cells: formatCount(v.cellCount, locale),
                  })}
                  {v.note ? ` · ${v.note}` : ''}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant={v.id === selectedId ? 'secondary' : 'outline'}
                  size="sm"
                  className="min-h-11"
                  onClick={() => onSelect(v.id)}
                  aria-pressed={v.id === selectedId}
                  data-testid="routine-version-bell"
                >
                  {t('bell')}
                </Button>
                {firstSection && v.state !== 'PAST' && (
                  <ButtonLink
                    variant="outline"
                    size="sm"
                    className="min-h-11"
                    href={`/routine/edit?${new URLSearchParams({ version: v.id, section: firstSection.id })}`}
                    data-testid="routine-version-edit"
                  >
                    {t('editCells')}
                  </ButtonLink>
                )}
                {v.state === 'UPCOMING' && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-destructive min-h-11"
                    onClick={() => setDeleting(v)}
                    data-testid="routine-version-delete"
                  >
                    <Trash2Icon aria-hidden />
                    {t('delete')}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <NewVersionForm data={data} onCreated={onSelect} />
      {deleting && <DeleteVersionDialog version={deleting} onClose={() => setDeleting(null)} />}
    </Panel>
  );
}

function NewVersionForm({
  data,
  onCreated,
}: {
  data: RoutineVersionsResponse;
  onCreated: (id: string) => void;
}) {
  const t = useTranslations('routine.setup');
  const validity = useValidity();
  const describe = useErrorMessage();
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const year = data.year!;
  const first = data.versions.length === 0;
  const [validFrom, setValidFrom] = useState<string>(
    first || data.today < year.startDate ? year.startDate : data.today,
  );
  const [note, setNote] = useState('');
  const fallback = defaultRoutineVersion(data.versions, data.today);
  const [copyFrom, setCopyFrom] = useState<string>(fallback?.id ?? '');
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () =>
      client.api<RoutineVersionView>('/routine/versions', {
        method: 'POST',
        json: {
          academicYearId: year.id,
          validFrom,
          note: note.trim() || null,
          copyFromId: copyFrom || null,
        },
      }),
    onSuccess: (v) => {
      setNote('');
      setError(null);
      toast.success(t('created'));
      void invalidateRoutine(queryClient, session?.tenant?.id);
      onCreated(v.id);
    },
    onError: (e) => {
      if (
        e instanceof ApiError &&
        (e.code === 'OUTSIDE_YEAR' || e.code === 'DATE_IN_PAST' || e.code === 'DUPLICATE')
      ) {
        setError(t(`errors.${e.code}`));
      } else setError(describe(e));
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!validFrom) return;
    create.mutate();
  };
  return (
    <form
      onSubmit={submit}
      className="bg-canvas flex flex-col gap-3 rounded-md border p-3"
      data-testid="routine-new-version"
    >
      <h3 className="font-medium">{first ? t('firstVersion') : t('newVersion')}</h3>
      {!first && <p className="text-muted-foreground text-sm">{t('newVersionHint')}</p>}
      <div className="grid gap-3 md:grid-cols-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="routine-new-from">{t('validFrom')}</Label>
          <DateInput
            id="routine-new-from"
            value={validFrom}
            onValueChange={(v) => setValidFrom(v)}
            min={first || data.today < year.startDate ? year.startDate : data.today}
            max={year.endDate}
            required
            data-testid="routine-new-from"
          />
        </div>
        <PickSelect
          id="routine-new-copy"
          label={t('copyFrom')}
          value={copyFrom}
          onChange={setCopyFrom}
          options={[
            { value: '', label: t('copyNothing') },
            ...data.versions.map((v) => ({ value: v.id, label: validity(v) })),
          ]}
        />
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="routine-new-note">{t('note')}</Label>
          <Input
            id="routine-new-note"
            value={note}
            maxLength={ROUTINE_VERSION_NOTE_MAX}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('notePlaceholder')}
          />
        </div>
      </div>
      {error && (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      )}
      <Button
        type="submit"
        className="w-fit"
        disabled={create.isPending || !validFrom}
        data-testid="routine-new-version-submit"
      >
        <PlusIcon aria-hidden />
        {first ? t('createFirst') : t('create')}
      </Button>
    </form>
  );
}

function DeleteVersionDialog({
  version,
  onClose,
}: {
  version: RoutineVersionView;
  onClose: () => void;
}) {
  const t = useTranslations('routine.setup');
  const validity = useValidity();
  const describe = useErrorMessage();
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => client.api<void>(`/routine/versions/${version.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success(t('deleted'));
      void invalidateRoutine(queryClient, session?.tenant?.id);
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('deleteTitle')}</DialogTitle>
          <DialogDescription>{t('deleteText', { validity: validity(version) })}</DialogDescription>
        </DialogHeader>
        {remove.isError && (
          <p className="text-destructive text-sm" role="alert">
            {remove.error instanceof ApiError && remove.error.code === 'VERSION_IN_FORCE'
              ? t('errors.VERSION_IN_FORCE')
              : describe(remove.error)}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('keep')}
          </Button>
          <Button
            variant="destructive"
            onClick={() => remove.mutate()}
            disabled={remove.isPending}
            data-testid="routine-version-delete-confirm"
          >
            {t('deleteConfirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─────────────────────────── The bell ───────────────────────────

interface BellRow {
  key: string;
  id: string | null;
  kind: RoutinePeriodKind;
  label: string;
  shiftId: string;
  startTime: string;
  endTime: string;
  cellCount: number;
}

let rowSeq = 0;
const newKey = () => `new-${++rowSeq}`;

function BellPanel({ versionId }: { versionId: string }) {
  const t = useTranslations('routine.setup');
  const q = useRoutineBell(versionId);
  return (
    <Panel title={t('bellTitle')} icon={BellIcon} hint={t('bellHint')} testId="routine-bell">
      {q.isPending ? (
        <Skeleton className="h-48" />
      ) : q.isError ? (
        <RoutineLoadError onRetry={() => void q.refetch()} />
      ) : (
        <BellForm key={q.dataUpdatedAt} bell={q.data} />
      )}
    </Panel>
  );
}

/** "+40 minutes" from a typed time, for a new row after the last one. */
function plusMinutes(hhmm: string, minutes: number): string {
  const v = normalizeClock(hhmm);
  if (!v) return '';
  const total = Math.min(23 * 60 + 59, Number(v.slice(0, 2)) * 60 + Number(v.slice(3)) + minutes);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function BellForm({ bell }: { bell: RoutineBellResponse }) {
  const t = useTranslations('routine.setup');
  const tCommon = useTranslations('routine.common');
  const locale = useLocale() as Locale;
  const describe = useErrorMessage();
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const fromServer = (): BellRow[] =>
    bell.periods.map((p) => ({
      key: p.id,
      id: p.id,
      kind: p.kind,
      label: p.label ?? '',
      shiftId: p.shiftId ?? '',
      startTime: inputDigits(p.startTime, locale),
      endTime: inputDigits(p.endTime, locale),
      cellCount: p.cellCount,
    }));
  const [rows, setRows] = useState<BellRow[]>(fromServer);
  const [error, setError] = useState<string | null>(null);
  const editable = bell.editable;
  const shifts = bell.shifts.filter((s) => s.isActive || rows.some((r) => r.shiftId === s.id));
  const problems = bellProblems(
    rows.map((r) => ({ kind: r.kind, startTime: r.startTime, endTime: r.endTime })),
  );
  const problemAt = (i: number): BellProblem | undefined =>
    problems.find((p) => p.kind !== 'TOO_MANY' && p.index === i);
  const dirty =
    JSON.stringify(rows.map(({ key: _k, ...r }) => r)) !==
    JSON.stringify(fromServer().map(({ key: _k, ...r }) => r));

  const update = (key: string, patch: Partial<BellRow>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const add = (kind: RoutinePeriodKind) =>
    setRows((rs) => {
      const last = rs.at(-1);
      const start = last ? (normalizeClock(last.endTime) ?? '') : '';
      const end = start ? plusMinutes(start, kind === 'BREAK' ? 20 : 40) : '';
      return [
        ...rs,
        {
          key: newKey(),
          id: null,
          kind,
          label: kind === 'BREAK' ? t('breakDefault') : '',
          shiftId: last?.shiftId ?? '',
          startTime: inputDigits(start, locale),
          endTime: inputDigits(end, locale),
          cellCount: 0,
        },
      ];
    });

  const save = useMutation({
    mutationFn: () =>
      client.api<RoutineBellResponse>(`/routine/versions/${bell.version.id}/bell`, {
        method: 'PUT',
        json: {
          periods: rows.map((r) => ({
            id: r.id,
            kind: r.kind,
            label: r.label.trim() || null,
            shiftId: r.shiftId || null,
            startTime: normalizeClock(r.startTime) ?? r.startTime,
            endTime: normalizeClock(r.endTime) ?? r.endTime,
          })),
        },
      }),
    onSuccess: () => {
      setError(null);
      toast.success(t('bellSaved'));
      void invalidateRoutine(queryClient, session?.tenant?.id);
    },
    onError: (e) => {
      if (
        e instanceof ApiError &&
        e.code &&
        ['PERIOD_IN_USE', 'BELL_OVERLAP', 'UNKNOWN_SHIFT', 'UNKNOWN_PERIOD', 'READ_ONLY'].includes(
          e.code,
        )
      ) {
        setError(t(`errors.${e.code}`));
      } else setError(describe(e));
    },
  });

  const problemText = (p: BellProblem | undefined) =>
    !p
      ? null
      : p.kind === 'TIME'
        ? t('problems.time')
        : p.kind === 'ORDER'
          ? t('problems.order')
          : p.kind === 'OVERLAP'
            ? t('problems.overlap', { row: formatCount(p.other + 1, locale) })
            : null;

  return (
    <div className="flex flex-col gap-3">
      {!editable && (
        <Alert>
          <AlertDescription>{t('bellReadOnly')}</AlertDescription>
        </Alert>
      )}
      {rows.length === 0 && <p className="text-muted-foreground text-sm">{t('noPeriods')}</p>}
      <ol className="flex flex-col gap-2" data-testid="routine-bell-rows">
        {rows.map((r, i) => {
          const problem = problemAt(i);
          const used = r.cellCount > 0;
          const start = normalizeClock(r.startTime);
          const end = normalizeClock(r.endTime);
          return (
            <li
              key={r.key}
              className={cn(
                'grid grid-cols-2 items-end gap-2 rounded-md border p-2.5 md:grid-cols-[2rem_8rem_1fr_7rem_7rem_minmax(8rem,1fr)_auto]',
                r.kind === 'BREAK' && 'bg-muted/40',
                problem && 'border-destructive',
              )}
              data-testid="routine-bell-row"
            >
              <span className="text-muted-foreground font-numeric col-span-2 self-center text-sm md:col-span-1">
                {formatCount(i + 1, locale)}
              </span>
              <div className="flex flex-col gap-1">
                <Label htmlFor={`bell-kind-${r.key}`} className="text-xs">
                  {t('kind')}
                </Label>
                <select
                  id={`bell-kind-${r.key}`}
                  value={r.kind}
                  disabled={!editable || used}
                  onChange={(e) => update(r.key, { kind: e.target.value as RoutinePeriodKind })}
                  className={SELECT_CLASS}
                  data-testid="routine-bell-kind"
                >
                  <option value="CLASS">{t('kindClass')}</option>
                  <option value="BREAK">{t('kindBreak')}</option>
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor={`bell-shift-${r.key}`} className="text-xs">
                  {t('shift')}
                </Label>
                <select
                  id={`bell-shift-${r.key}`}
                  value={r.shiftId}
                  disabled={!editable || used || shifts.length === 0}
                  onChange={(e) => update(r.key, { shiftId: e.target.value })}
                  className={SELECT_CLASS}
                  data-testid="routine-bell-shift"
                >
                  <option value="">{t('allShifts')}</option>
                  {shifts.map((s) => (
                    <option key={s.id} value={s.id}>
                      {displayName(s.nameBn, s.nameEn, locale)}
                    </option>
                  ))}
                </select>
              </div>
              <TimeBox
                id={`bell-start-${r.key}`}
                label={t('start')}
                value={r.startTime}
                disabled={!editable}
                invalid={problem?.kind === 'TIME' && problem.field === 'startTime'}
                onChange={(v) => update(r.key, { startTime: v })}
                testId="routine-bell-start"
              />
              <TimeBox
                id={`bell-end-${r.key}`}
                label={t('end')}
                value={r.endTime}
                disabled={!editable}
                invalid={
                  (problem?.kind === 'TIME' && problem.field === 'endTime') ||
                  problem?.kind === 'ORDER'
                }
                onChange={(v) => update(r.key, { endTime: v })}
                testId="routine-bell-end"
              />
              <div className="col-span-2 flex flex-col gap-1 md:col-span-1">
                <Label htmlFor={`bell-label-${r.key}`} className="text-xs">
                  {t('label')}
                </Label>
                <Input
                  id={`bell-label-${r.key}`}
                  value={r.label}
                  maxLength={ROUTINE_LABEL_MAX}
                  disabled={!editable}
                  placeholder={r.kind === 'BREAK' ? t('breakDefault') : t('labelPlaceholder')}
                  onChange={(e) => update(r.key, { label: e.target.value })}
                  data-testid="routine-bell-label"
                />
              </div>
              <div className="col-span-2 flex items-center justify-end md:col-span-1">
                {editable && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-11"
                    disabled={used}
                    title={used ? t('periodUsed') : undefined}
                    aria-label={t('removePeriod', { row: formatCount(i + 1, locale) })}
                    onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                    data-testid="routine-bell-remove"
                  >
                    <Trash2Icon aria-hidden />
                  </Button>
                )}
              </div>
              <p
                className={cn(
                  'col-span-2 text-sm md:col-span-7',
                  problem ? 'text-destructive' : 'text-muted-foreground',
                )}
              >
                {problemText(problem) ?? (start && end ? formatPeriodTime(start, end, locale) : '')}
                {used && !problem
                  ? ` · ${t('usedBy', { count: formatCount(r.cellCount, locale) })}`
                  : ''}
              </p>
            </li>
          );
        })}
      </ol>
      {editable && (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            onClick={() => add('CLASS')}
            disabled={rows.length >= ROUTINE_MAX_PERIODS}
            data-testid="routine-bell-add"
          >
            <PlusIcon aria-hidden />
            {t('addPeriod')}
          </Button>
          <Button
            variant="outline"
            onClick={() => add('BREAK')}
            disabled={rows.length >= ROUTINE_MAX_PERIODS}
            data-testid="routine-bell-add-break"
          >
            <PlusIcon aria-hidden />
            {tCommon('break')}
          </Button>
        </div>
      )}
      {error && (
        <Alert variant="destructive" data-testid="routine-bell-error">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {editable && (
        <ActionBar note={dirty ? t('bellUnsaved') : undefined}>
          {dirty && (
            <Button
              variant="ghost"
              onClick={() => {
                setRows(fromServer());
                setError(null);
              }}
            >
              {t('discard')}
            </Button>
          )}
          <Button
            onClick={() => save.mutate()}
            disabled={!dirty || problems.length > 0 || save.isPending}
            data-testid="routine-bell-save"
          >
            {save.isPending ? t('saving') : t('saveBell')}
          </Button>
        </ActionBar>
      )}
    </div>
  );
}

function TimeBox({
  id,
  label,
  value,
  onChange,
  disabled,
  invalid,
  testId,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  disabled: boolean;
  invalid: boolean;
  testId: string;
}) {
  const locale = useLocale() as Locale;
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      <Input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        placeholder={locale === 'bn' ? '০৮:০০' : '08:00'}
        className="font-numeric"
        value={value}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => {
          const v = normalizeClock(value);
          if (v) onChange(inputDigits(v, locale));
        }}
        data-testid={testId}
      />
    </div>
  );
}

// ─────────────────────────── Rooms ───────────────────────────

function RoomsPanel() {
  const t = useTranslations('routine.setup');
  const tCommon = useTranslations('routine.common');
  const locale = useLocale() as Locale;
  const describe = useErrorMessage();
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const rooms = useRoutineRooms();
  const [name, setName] = useState('');
  const [capacity, setCapacity] = useState('');
  const [error, setError] = useState<string | null>(null);
  const refresh = () => invalidateRoutine(queryClient, session?.tenant?.id);
  const roomError = (e: unknown) =>
    e instanceof ApiError && (e.code === 'DUPLICATE' || e.code === 'IN_USE')
      ? t(`errors.room${e.code}`)
      : describe(e);
  const create = useMutation({
    mutationFn: () =>
      client.api<ClassRoomView>('/routine/rooms', {
        method: 'POST',
        json: {
          name: name.trim(),
          capacity: capacity.trim() ? (wholeNumber(capacity) ?? capacity) : null,
          sortOrder: (rooms.data?.length ?? 0) + 1,
        },
      }),
    onSuccess: () => {
      setName('');
      setCapacity('');
      setError(null);
      void refresh();
    },
    onError: (e) => setError(roomError(e)),
  });
  const patch = useMutation({
    mutationFn: (v: { id: string; isActive: boolean }) =>
      client.api<ClassRoomView>(`/routine/rooms/${v.id}`, {
        method: 'PATCH',
        json: { isActive: v.isActive },
      }),
    onSuccess: () => void refresh(),
    onError: (e) => setError(roomError(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => client.api<void>(`/routine/rooms/${id}`, { method: 'DELETE' }),
    onSuccess: () => void refresh(),
    onError: (e) => setError(roomError(e)),
  });
  return (
    <Panel title={t('roomsTitle')} icon={DoorOpenIcon} hint={t('roomsHint')} testId="routine-rooms">
      {rooms.isPending ? (
        <Skeleton className="h-24" />
      ) : rooms.isError ? (
        <RoutineLoadError onRetry={() => void rooms.refetch()} />
      ) : rooms.data.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('noRooms')}</p>
      ) : (
        <ul className="flex flex-col divide-y rounded-md border">
          {rooms.data.map((r) => (
            <li
              key={r.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2"
              data-testid="routine-room-row"
            >
              <span className={cn('font-medium', !r.isActive && 'text-muted-foreground')}>
                {r.name}
              </span>
              <span className="text-muted-foreground flex-1 text-sm">
                {[
                  r.capacity !== null
                    ? t('capacityOf', { count: formatCount(r.capacity, locale) })
                    : null,
                  r.cellCount > 0 ? t('usedBy', { count: formatCount(r.cellCount, locale) }) : null,
                  r.isActive ? null : tCommon('inactive'),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              <Button
                variant="outline"
                size="sm"
                className="min-h-11"
                onClick={() => patch.mutate({ id: r.id, isActive: !r.isActive })}
                disabled={patch.isPending}
              >
                {r.isActive ? t('deactivate') : t('activate')}
              </Button>
              {r.cellCount === 0 && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-11"
                  aria-label={t('removeRoom', { room: r.name })}
                  onClick={() => remove.mutate(r.id)}
                  disabled={remove.isPending}
                >
                  <Trash2Icon aria-hidden />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) create.mutate();
        }}
      >
        <div className="flex min-w-48 flex-1 flex-col gap-1.5">
          <Label htmlFor="routine-room-name">{t('roomName')}</Label>
          <Input
            id="routine-room-name"
            value={name}
            maxLength={CLASS_ROOM_NAME_MAX}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('roomPlaceholder')}
            data-testid="routine-room-name"
          />
        </div>
        <div className="flex w-32 flex-col gap-1.5">
          <Label htmlFor="routine-room-capacity">{t('capacity')}</Label>
          <Input
            id="routine-room-capacity"
            inputMode="numeric"
            value={capacity}
            onChange={(e) => setCapacity(e.target.value)}
          />
        </div>
        <Button
          type="submit"
          disabled={!name.trim() || create.isPending}
          data-testid="routine-room-add"
        >
          <PlusIcon aria-hidden />
          {t('addRoom')}
        </Button>
      </form>
      {error && (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      )}
    </Panel>
  );
}
