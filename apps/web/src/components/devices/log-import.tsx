'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DEVICE_LOG_GROUPS,
  DEVICE_LOG_MAX_BYTES,
  DEVICE_LOG_MAX_STORE,
  DEVICE_LOG_WINDOW_DAYS,
  formatCount,
  formatDate,
  formatDayMonth,
  formatTime,
  type DeviceList,
  type DeviceLogGroup,
  type DeviceLogImportView,
  type DeviceLogMapping,
  type DeviceLogPreview,
  type DeviceLogSampleRow,
} from '@jantrik/shared';
import { ArrowLeftIcon, FileUpIcon, TriangleAlertIcon, UploadIcon } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { DataTable, type DataColumn } from '@/components/data-table';
import { LoadError } from '@/components/fees/reports/kit';
import { SectionCard, SelectField } from '@/components/form-kit';
import { Pill, type PillTone } from '@/components/kit/pill';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { deviceKeys } from '@/lib/devices/keys';
import {
  draftFromMapping,
  importDevices,
  initialImportDevice,
  logImportQuery,
  mappingFromDraft,
  previewCounts,
  sampleInstant,
  type MappingDraft,
} from '@/lib/devices/log-import';
import { useMediaQuery } from '@/lib/media';
import { cn } from '@/lib/utils';
import { Ascii, formatSeen, useDevicesError, useInvalidateDevices } from './kit';

const GROUP_TONE: Record<DeviceLogGroup, PillTone> = {
  NEW: 'success',
  DUPLICATE_STORED: 'neutral',
  UNKNOWN_ID: 'warning',
  DUPLICATE_FILE: 'neutral',
  FUTURE: 'warning',
  OUTSIDE_WINDOW: 'neutral',
  INVALID: 'destructive',
};

/** The groups as shown: what would be stored first, then what is there already, then the rest. */
const GROUP_ORDER: DeviceLogGroup[] = [
  'NEW',
  'DUPLICATE_STORED',
  ...DEVICE_LOG_GROUPS.filter((g) => g !== 'NEW' && g !== 'DUPLICATE_STORED'),
];

/** The import's own errors (the file, its size, its rows); the devices' others otherwise. */
function useImportError() {
  const t = useTranslations('devices.import.errors');
  const locale = useLocale() as Locale;
  const fallback = useDevicesError();
  return useCallback(
    (error: unknown): string => {
      if (error instanceof ApiError) {
        switch (error.code) {
          case 'FILE_MISSING':
          case 'FILE_TYPE':
          case 'FILE_INVALID':
          case 'FILE_EMPTY':
          case 'IMPORT_CHANGED':
          case 'IMPORT_INVALID':
            return t(error.code);
          case 'TOO_MANY_ROWS': {
            const max = (error.body as { max?: number } | undefined)?.max ?? DEVICE_LOG_MAX_STORE;
            return t('TOO_MANY_ROWS', { max: formatCount(max, locale) });
          }
        }
        if (error.status === 413) return t('FILE_TOO_LARGE');
        if (error.status === 404) return t('notFound');
      }
      return fallback(error);
    },
    [t, locale, fallback],
  );
}

/**
 * Import a device's attendance log: choose the device and the file, see what it holds (nothing
 * stored), fix the columns when they were not found for sure, then store the new punches in one
 * batch. The imported files are listed below.
 */
export function LogImportScreen() {
  const t = useTranslations('devices.import');
  const locale = useLocale() as Locale;
  const params = useSearchParams();
  const message = useImportError();
  const invalidateDevices = useInvalidateDevices();
  const queryClient = useQueryClient();
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const f = (n: number) => formatCount(n, locale);

  const devices = useQuery({
    queryKey: deviceKeys.list(tenantId),
    queryFn: () => client.api<DeviceList>('/attendance/devices'),
  });
  const imports = useQuery({
    queryKey: deviceKeys.imports(tenantId),
    queryFn: () => client.api<DeviceLogImportView[]>('/attendance/device-imports'),
  });
  const active = devices.data ? importDevices(devices.data.devices) : [];

  // The device starts as the linked one (or the only one) once the list is in.
  const [chosen, setChosen] = useState<string | null>(null);
  const deviceId =
    chosen ?? (devices.data ? initialImportDevice(devices.data.devices, params.get('device')) : '');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<DeviceLogPreview | null>(null);
  /** The mapping the preview was made with (null: detected), sent again on confirm. */
  const [used, setUsed] = useState<DeviceLogMapping | null>(null);
  /** The mapping step: open when the columns were not found for sure. */
  const [draft, setDraft] = useState<MappingDraft | null>(null);
  const [head, setHead] = useState<string[][]>([]);
  const tooBig = file !== null && file.size > DEVICE_LOG_MAX_BYTES;

  const reset = () => {
    setPreview(null);
    setUsed(null);
    setDraft(null);
    setHead([]);
  };
  const send = <T,>(path: string, mapping: DeviceLogMapping | null) => {
    const body = new FormData();
    body.append('file', file!);
    return client.api<T>(`/attendance/device-imports${path}?${logImportQuery(deviceId, mapping)}`, {
      method: 'POST',
      body,
    });
  };

  const check = useMutation({
    mutationFn: (mapping: DeviceLogMapping | null) => send<DeviceLogPreview>('/preview', mapping),
    onSuccess: (p, mapping) => {
      setPreview(p);
      setUsed(mapping);
      setHead(p.head);
      if (p.format === 'TABLE' && !p.mappingSure) setDraft((d) => d ?? draftFromMapping(p.mapping));
      else if (mapping === null) setDraft(null);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'MAPPING_NEEDED') {
        setPreview(null);
        setHead((e.body as { head?: string[][] } | undefined)?.head ?? []);
        setDraft((d) => d ?? draftFromMapping(null));
        return;
      }
      toast.error(message(e));
    },
  });
  const confirm = useMutation({
    mutationFn: () => send<DeviceLogImportView>('', used),
    onSuccess: (r) => {
      void queryClient.invalidateQueries({ queryKey: ['attendance-device-imports'] });
      void queryClient.invalidateQueries({ queryKey: ['attendance-device-punches'] });
      invalidateDevices();
      toast.success(
        r.stored > 0
          ? t('stored', { count: f(r.stored), file: r.fileName })
          : t('storedNone', { file: r.fileName }),
      );
      setFile(null);
      reset();
    },
    onError: (e) => {
      // The device took punches meanwhile: the preview is out of date.
      if (e instanceof ApiError && e.code === 'IMPORT_CHANGED') setPreview(null);
      toast.error(message(e));
    },
  });

  const mapping = draft ? mappingFromDraft(draft) : null;
  const counts = preview ? previewCounts(preview) : null;

  return (
    <div className="flex flex-col gap-5" data-testid="device-import-page">
      <div className="flex flex-col gap-3">
        <ButtonLink
          variant="ghost"
          size="sm"
          href="/attendance/devices"
          className="-ms-2 self-start"
        >
          <ArrowLeftIcon aria-hidden />
          {t('back')}
        </ButtonLink>
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-xl font-semibold sm:text-2xl">{t('title')}</h2>
          <p className="text-muted-foreground max-w-prose">{t('subtitle')}</p>
        </div>
      </div>

      <SectionCard id="import-upload" title={t('uploadTitle')} hint={t('uploadHint')}>
        {devices.isPending ? (
          <Skeleton className="h-28 rounded-lg" />
        ) : devices.isError ? (
          <LoadError error={devices.error} onRetry={() => void devices.refetch()} />
        ) : active.length === 0 ? (
          <p className="text-muted-foreground text-sm" data-testid="import-no-devices">
            {t('noDevices')}
          </p>
        ) : (
          <div className="flex flex-col gap-4">
            <SelectField
              id="import-device"
              label={t('device')}
              value={deviceId}
              onChange={(v) => {
                setChosen(v);
                reset();
              }}
              placeholder={t('devicePick')}
              options={active.map((d) => ({ value: d.id, label: d.name }))}
              hint={t('deviceHint')}
              required
              className="sm:max-w-md"
            />
            <label
              className={cn(
                'bg-canvas hover:border-primary/50 flex min-h-28 cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed p-4 text-center',
                'has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-3',
              )}
            >
              <UploadIcon aria-hidden className="text-muted-foreground size-6" />
              <span className="font-medium break-all">{file ? file.name : t('choose')}</span>
              <span className="text-muted-foreground text-sm">
                {t('limits', { days: f(DEVICE_LOG_WINDOW_DAYS) })}
              </span>
              <input
                type="file"
                accept=".dat,.txt,.csv,.xlsx,text/csv,text/plain"
                className="sr-only"
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null);
                  reset();
                }}
                data-testid="import-file"
              />
            </label>
            {tooBig && (
              <p className="text-destructive text-sm" role="alert">
                {t('tooBig')}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                onClick={() => check.mutate(null)}
                disabled={!file || !deviceId || tooBig || check.isPending}
                data-testid="import-check"
              >
                <FileUpIcon aria-hidden />
                {t('check')}
              </Button>
            </div>
          </div>
        )}
      </SectionCard>

      {draft && (
        <MappingStep
          draft={draft}
          onChange={setDraft}
          head={head}
          needed={preview === null}
          valid={mapping !== null}
          pending={check.isPending}
          onCheck={() => mapping && check.mutate(mapping)}
        />
      )}

      {preview && counts && (
        <SectionCard id="import-preview" title={t('previewTitle')} hint={t('previewHint')}>
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap gap-2" aria-live="polite">
              <Pill tone="success">{t('countStore', { count: f(counts.store) })}</Pill>
              <Pill tone="neutral">{t('countAlready', { count: f(counts.already) })}</Pill>
              <Pill tone={counts.skipped > 0 ? 'warning' : 'neutral'}>
                {t('countSkipped', { count: f(counts.skipped) })}
              </Pill>
            </div>
            <div className="text-muted-foreground flex flex-col gap-1 text-sm">
              <p>
                <span className="text-foreground break-all">{preview.fileName}</span>
                {' · '}
                {t('rowsRead', { count: f(preview.rows) })}
              </p>
              {preview.firstDate && preview.lastDate && (
                <p>
                  {t('days', {
                    from: formatDate(preview.firstDate, locale),
                    to: formatDate(preview.lastDate, locale),
                  })}
                </p>
              )}
              <p>{t('window', { from: formatDate(preview.windowFrom, locale) })}</p>
              {preview.yearStart && preview.firstDate && preview.firstDate < preview.yearStart && (
                <p data-testid="import-before-year">
                  {t('beforeYear', { date: formatDate(preview.yearStart, locale) })}
                </p>
              )}
            </div>
            {preview.sameFileElsewhere && (
              <div
                role="status"
                className="border-warning/40 bg-warning-soft flex items-start gap-3 rounded-lg border px-4 py-3 text-sm"
                data-testid="import-same-file"
              >
                <TriangleAlertIcon aria-hidden className="text-warning mt-0.5 size-4 shrink-0" />
                <span>
                  {t('sameFile', {
                    device: preview.sameFileElsewhere.device.name,
                    date: formatDate(preview.sameFileElsewhere.createdAt, locale),
                  })}
                </span>
              </div>
            )}
            {GROUP_ORDER.filter((g) => preview.totals[g] > 0).map((g) => (
              <GroupSamples key={g} group={g} total={preview.totals[g]} rows={preview.samples[g]} />
            ))}
            <p className="text-muted-foreground text-sm">{t('manualWins')}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                onClick={() => confirm.mutate()}
                disabled={counts.store === 0 || confirm.isPending || check.isPending}
                data-testid="import-confirm"
              >
                {t('confirm', { count: f(counts.store) })}
              </Button>
              {counts.store === 0 && (
                <span className="text-muted-foreground text-sm">{t('nothingNew')}</span>
              )}
            </div>
          </div>
        </SectionCard>
      )}

      <SectionCard
        id="import-history"
        title={t('historyTitle')}
        hint={t('historyHint', { count: f(50) })}
      >
        {imports.isPending ? (
          <Skeleton className="h-24 rounded-lg" />
        ) : imports.isError ? (
          <LoadError error={imports.error} onRetry={() => void imports.refetch()} />
        ) : imports.data.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('historyEmpty')}</p>
        ) : (
          <ImportHistory rows={imports.data} />
        )}
      </SectionCard>
    </div>
  );
}

/** Choose the ID column and the time column(s) over the file's first rows. */
function MappingStep({
  draft,
  onChange,
  head,
  needed,
  valid,
  pending,
  onCheck,
}: {
  draft: MappingDraft;
  onChange: (draft: MappingDraft) => void;
  head: string[][];
  /** No preview yet: the columns were not found at all. */
  needed: boolean;
  valid: boolean;
  pending: boolean;
  onCheck: () => void;
}) {
  const t = useTranslations('devices.import');
  const locale = useLocale() as Locale;
  const width = Math.max(1, ...head.map((r) => r.length));
  const columns = Array.from({ length: width }, (_, i) => {
    const name = draft.header ? (head[0]?.[i] ?? '').trim() : '';
    const label = t('column', { n: formatCount(i + 1, locale) });
    return { value: String(i), label: name ? `${label} · ${name.slice(0, 30)}` : label };
  });
  const set = <K extends keyof MappingDraft>(k: K, v: MappingDraft[K]) =>
    onChange({ ...draft, [k]: v });
  const pick = (id: string, label: string, key: 'id' | 'dateTime' | 'date' | 'time' | 'state') => (
    <SelectField
      id={id}
      label={label}
      value={draft[key]}
      onChange={(v) => set(key, v)}
      placeholder={key === 'state' ? t('none') : t('pick')}
      options={columns}
      required={key !== 'state'}
    />
  );

  return (
    <SectionCard
      id="import-mapping"
      title={t('mappingTitle')}
      hint={needed ? t('mappingNeeded') : t('mappingUnsure')}
    >
      <div className="flex flex-col gap-4">
        {head.length > 0 && (
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-sm" data-testid="import-head">
              <caption className="sr-only">{t('mappingHead')}</caption>
              <thead>
                <tr className="text-muted-foreground border-b">
                  {columns.map((c, i) => (
                    <th
                      key={c.value}
                      scope="col"
                      className="px-3 py-2 text-start font-medium whitespace-nowrap"
                    >
                      {t('column', { n: formatCount(i + 1, locale) })}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {head.map((row, r) => (
                  <tr
                    key={r}
                    className={cn(
                      'border-b last:border-0',
                      r === 0 && draft.header && 'text-muted-foreground',
                    )}
                  >
                    {columns.map((c, i) => (
                      <td key={c.value} className="px-3 py-2 whitespace-nowrap">
                        <Ascii value={(row[i] ?? '').slice(0, 40)} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input
            type="checkbox"
            className="size-5"
            checked={draft.header}
            onChange={(e) => set('header', e.target.checked)}
          />
          <span>{t('header')}</span>
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          {pick('import-col-id', t('colIdLabel'), 'id')}
          <SelectField
            id="import-time-shape"
            label={t('timeShape')}
            value={draft.split ? 'TWO' : 'ONE'}
            onChange={(v) => set('split', v === 'TWO')}
            options={[
              { value: 'ONE', label: t('timeOne') },
              { value: 'TWO', label: t('timeTwo') },
            ]}
          />
          {draft.split ? (
            <>
              {pick('import-col-date', t('colDate'), 'date')}
              {pick('import-col-time', t('colTime'), 'time')}
            </>
          ) : (
            pick('import-col-datetime', t('colDateTime'), 'dateTime')
          )}
          {pick('import-col-state', t('colState'), 'state')}
        </div>
        {!valid && <p className="text-muted-foreground text-sm">{t('mappingIncomplete')}</p>}
        <div>
          <Button
            variant="outline"
            onClick={onCheck}
            disabled={!valid || pending}
            data-testid="import-check-again"
          >
            {t('checkAgain')}
          </Button>
        </div>
      </div>
    </SectionCard>
  );
}

/** One group of rows: what it means, and a few of its rows. */
function GroupSamples({
  group,
  total,
  rows,
}: {
  group: DeviceLogGroup;
  total: number;
  rows: DeviceLogSampleRow[];
}) {
  const t = useTranslations('devices.import');
  const locale = useLocale() as Locale;
  const f = (n: number) => formatCount(n, locale);
  const label = t(`group.${group}`);
  return (
    <section className="flex flex-col gap-2" data-testid={`import-group-${group}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="font-semibold">{label}</h4>
        <Pill tone={GROUP_TONE[group]}>{f(total)}</Pill>
      </div>
      <p className="text-muted-foreground text-sm">
        {t(`groupHint.${group}`, { days: f(DEVICE_LOG_WINDOW_DAYS) })}
      </p>
      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <caption className="sr-only">{t('sampleCaption', { group: label })}</caption>
            <thead>
              <tr className="text-muted-foreground border-b">
                <th scope="col" className="px-3 py-2 text-start font-medium">
                  {t('colLine')}
                </th>
                <th scope="col" className="px-3 py-2 text-start font-medium">
                  {t('colId')}
                </th>
                <th scope="col" className="px-3 py-2 text-start font-medium">
                  {t('colTime')}
                </th>
                <th scope="col" className="px-3 py-2 text-start font-medium">
                  {t('colPerson')}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const at = sampleInstant(r.time);
                return (
                  <tr key={r.line} className="border-b align-top last:border-0">
                    <td className="px-3 py-2">
                      <Ascii value={String(r.line)} />
                    </td>
                    <td className="px-3 py-2">
                      {r.id ? (
                        <Ascii value={r.id} className="font-semibold" />
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {at ? (
                        `${formatDayMonth(at, locale)}, ${formatTime(at, locale)}`
                      ) : r.time ? (
                        <Ascii value={r.time.slice(0, 40)} className="text-muted-foreground" />
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {r.person ? (
                        <>
                          {r.person.name || '—'}
                          {r.person.code ? (
                            <span className="text-muted-foreground">
                              {' ('}
                              <Ascii value={r.person.code} className="whitespace-nowrap" />
                              {')'}
                            </span>
                          ) : (
                            r.person.kind === 'STAFF' && (
                              <span className="text-muted-foreground"> ({t('staff')})</span>
                            )
                          )}
                        </>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {total > rows.length && (
        <p className="text-muted-foreground text-sm">
          {t('moreInGroup', { count: f(total - rows.length) })}
        </p>
      )}
    </section>
  );
}

/** The latest imports: a table at a desk, cards on a phone. */
function ImportHistory({ rows }: { rows: DeviceLogImportView[] }) {
  const t = useTranslations('devices.import');
  const locale = useLocale() as Locale;
  const wide = useMediaQuery('(min-width: 1024px)');
  const f = (n: number) => formatCount(n, locale);
  const days = (r: DeviceLogImportView) =>
    r.firstDate && r.lastDate
      ? r.firstDate === r.lastDate
        ? formatDayMonth(r.firstDate, locale)
        : `${formatDayMonth(r.firstDate, locale)} – ${formatDayMonth(r.lastDate, locale)}`
      : '—';
  const columns: DataColumn<DeviceLogImportView>[] = [
    { id: 'when', header: t('colWhen'), cell: (r) => formatSeen(r.createdAt, locale) },
    { id: 'device', header: t('colDevice'), cell: (r) => r.device.name },
    {
      id: 'file',
      header: t('colFile'),
      cell: (r) => <span className="break-all">{r.fileName}</span>,
    },
    { id: 'by', header: t('colBy'), cell: (r) => r.createdBy.name },
    { id: 'days', header: t('colDays'), cell: days },
    { id: 'stored', header: t('colStored'), align: 'end', cell: (r) => f(r.stored) },
    { id: 'dup', header: t('colDuplicates'), align: 'end', cell: (r) => f(r.duplicates) },
    { id: 'skipped', header: t('colSkipped'), align: 'end', cell: (r) => f(r.skipped) },
  ];
  if (wide) {
    return (
      <DataTable
        testId="import-history-table"
        caption={t('historyCaption')}
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        rowLabel={(r) => r.fileName}
      />
    );
  }
  return (
    <ul className="flex flex-col divide-y rounded-lg border" data-testid="import-history-cards">
      {rows.map((r) => (
        <li key={r.id} className="flex flex-col gap-1 px-4 py-3">
          <span className="font-semibold break-all">{r.fileName}</span>
          <span className="text-muted-foreground text-sm">
            {r.device.name} · {formatSeen(r.createdAt, locale)} · {r.createdBy.name}
          </span>
          <span className="text-muted-foreground text-sm">{days(r)}</span>
          <div className="flex flex-wrap gap-1.5">
            <Pill tone="success">{`${t('colStored')} ${f(r.stored)}`}</Pill>
            <Pill tone="neutral">{`${t('colDuplicates')} ${f(r.duplicates)}`}</Pill>
            <Pill tone="neutral">{`${t('colSkipped')} ${f(r.skipped)}`}</Pill>
          </div>
        </li>
      ))}
    </ul>
  );
}
