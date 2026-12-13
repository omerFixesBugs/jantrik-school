'use client';

import {
  defaultRoutineVersion,
  type RoutineVersionView,
  type RoutineWeek,
  type RoutineWeekKind,
} from '@jantrik/shared';
import {
  CalendarClockIcon,
  DownloadIcon,
  PencilLineIcon,
  PrinterIcon,
  Settings2Icon,
  UserRoundCheckIcon,
} from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useMeContext } from '@/lib/hooks';
import { routineCsvPath, routinePrintHref, type WeekTarget } from '@/lib/routine/week';
import { downloadRoutineCsv, useRoutineRooms, useRoutineVersions, useRoutineWeek } from './queries';
import {
  RoutineLoadError,
  VersionStatePill,
  personName,
  useRoutineWords,
  useSectionText,
  useValidity,
} from './text';
import { PickSelect } from './pick-select';
import { CoverList } from './cover-list';
import { MasterView, WeekView } from './week-view';

type View = RoutineWeekKind;

/** The version shown: its dates, its state, its note; a picker when the year has several. */
function VersionBar({
  version,
  versions,
  onPick,
}: {
  version: RoutineVersionView;
  versions: RoutineVersionView[];
  onPick: (id: string) => void;
}) {
  const t = useTranslations('routine.week');
  const validity = useValidity();
  return (
    <div
      className="bg-card rounded-card flex flex-wrap items-end justify-between gap-3 border px-4 py-3"
      data-testid="routine-version-bar"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <CalendarClockIcon aria-hidden className="text-muted-foreground size-4" />
          <span className="font-medium" data-testid="routine-validity">
            {validity(version)}
          </span>
          <VersionStatePill state={version.state} />
        </div>
        {version.note && <p className="text-muted-foreground text-sm">{version.note}</p>}
      </div>
      {versions.length > 1 && (
        <PickSelect
          id="routine-version"
          label={t('version')}
          value={version.id}
          onChange={onPick}
          options={versions.map((v) => ({ value: v.id, label: validity(v) }))}
          className="w-full sm:w-auto sm:min-w-72"
        />
      )}
    </div>
  );
}

/**
 * `/routine`: the office's views (a section's, a teacher's, a room's week, the master routine)
 * and a teacher's own ("my routine", today first on a phone), with print and CSV; OWNER/ADMIN also
 * reach the editor and the setup. The choice lives in the URL (`view`, `id`, `version`).
 */
export function RoutineScreen() {
  const t = useTranslations('routine.week');
  const tCommon = useTranslations('routine.common');
  const locale = useLocale() as Locale;
  const words = useRoutineWords();
  const sectionText = useSectionText();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const { client } = useAuth();
  const { data: context } = useMeContext();
  const roles = context?.roles ?? [];
  const office = roles.some((r) => r === 'OWNER' || r === 'ADMIN' || r === 'ACCOUNTANT');
  const admin = roles.some((r) => r === 'OWNER' || r === 'ADMIN');
  const teaches = roles.includes('TEACHER');
  const [csvState, setCsvState] = useState<'idle' | 'busy' | 'error'>('idle');

  const views: View[] = office
    ? [...(teaches || admin ? (['my'] as const) : []), 'section', 'teacher', 'room', 'master']
    : ['my', 'section'];
  const rawView = params.get('view') as View | null;
  const view: View = rawView && views.includes(rawView) ? rawView : teaches ? 'my' : views[0]!;
  const versionParam = params.get('version');

  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === '') next.delete(k);
      else next.set(k, v);
    }
    router.replace(`${pathname}?${next}`, { scroll: false });
  };

  const versions = useRoutineVersions(null, office);
  const rooms = useRoutineRooms(office && view === 'room');
  // A teacher's own week also lists the sections they may open.
  const mine = useRoutineWeek(
    view === 'my' || !office ? { kind: 'my', versionId: versionParam } : null,
  );

  const sectionOptions = office ? (versions.data?.sections ?? []) : (mine.data?.sections ?? []);
  const teacherOptions = versions.data?.teachers ?? [];
  const roomOptions = rooms.data ?? [];
  const idParam = params.get('id');
  const id =
    view === 'section'
      ? (sectionOptions.find((s) => s.id === idParam) ?? sectionOptions[0])?.id
      : view === 'teacher'
        ? (teacherOptions.find((s) => s.id === idParam) ?? teacherOptions[0])?.id
        : view === 'room'
          ? (roomOptions.find((s) => s.id === idParam) ?? roomOptions[0])?.id
          : undefined;
  const fallbackVersion =
    office && versions.data
      ? defaultRoutineVersion(versions.data.versions, versions.data.today)?.id
      : undefined;
  const versionId = versionParam ?? fallbackVersion ?? null;
  const target: WeekTarget | null =
    view === 'my'
      ? null
      : view === 'master' || id
        ? { kind: view, id: id ?? null, versionId }
        : null;
  const other = useRoutineWeek(target);
  const week: RoutineWeek | undefined = view === 'my' ? mine.data : other.data;
  const q = view === 'my' ? mine : other;

  if (office && versions.isPending) return <Skeleton className="rounded-card h-40" />;
  if (office && versions.isError) {
    return <RoutineLoadError onRetry={() => void versions.refetch()} />;
  }
  const noRoutine = office && versions.data?.versions.length === 0;

  const viewLabel: Record<View, string> = {
    my: t('views.my'),
    section: words.section(),
    teacher: t('views.teacher'),
    room: t('views.room'),
    master: t('views.master'),
  };
  const printTarget: WeekTarget = { kind: view, id: id ?? null, versionId: week?.version?.id };
  const downloadCsv = async () => {
    setCsvState('busy');
    try {
      await downloadRoutineCsv(client, routineCsvPath(printTarget, locale), t('csvFile'));
      setCsvState('idle');
    } catch {
      setCsvState('error');
    }
  };

  return (
    <div className="flex flex-col gap-4" data-testid="routine-screen">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          value={view}
          onChange={(v) => set({ view: v, id: null })}
          options={views.map((v) => ({ value: v, label: viewLabel[v] }))}
          label={t('viewLabel')}
          testId="routine-views"
          className="max-w-full overflow-x-auto"
        />
        {admin && (
          <ButtonLink
            variant="outline"
            href={`/routine/setup${versionId ? `?${new URLSearchParams({ version: versionId })}` : ''}`}
            data-testid="routine-setup-link"
          >
            <Settings2Icon aria-hidden />
            {t('setup')}
          </ButtonLink>
        )}
        {admin && (
          <ButtonLink
            variant="outline"
            href="/routine/substitutes"
            data-testid="routine-substitutes-link"
          >
            <UserRoundCheckIcon aria-hidden />
            {t('substitutes')}
          </ButtonLink>
        )}
      </div>

      {noRoutine ? (
        <div
          className="bg-card rounded-card flex flex-col items-center gap-2 border px-6 py-10 text-center"
          data-testid="routine-none"
        >
          <span className="bg-primary-soft text-primary-ink flex size-12 items-center justify-center rounded-xl">
            <CalendarClockIcon aria-hidden className="size-6" />
          </span>
          <p className="font-medium">{tCommon('noRoutine')}</p>
          <p className="text-muted-foreground max-w-md text-sm">
            {admin ? t('noRoutineAdmin') : t('noRoutineHint')}
          </p>
        </div>
      ) : (
        <>
          {(view === 'section' || view === 'teacher' || view === 'room') && (
            <PickSelect
              id="routine-pick"
              label={viewLabel[view]}
              value={id ?? ''}
              onChange={(v) => set({ id: v })}
              options={
                view === 'section'
                  ? sectionOptions.map((s) => ({ value: s.id, label: sectionText(s) }))
                  : view === 'teacher'
                    ? teacherOptions.map((p) => ({ value: p.id, label: personName(p, locale) }))
                    : roomOptions.map((r) => ({
                        value: r.id,
                        label: r.isActive ? r.name : `${r.name} (${tCommon('inactive')})`,
                      }))
              }
              className="sm:max-w-sm"
            />
          )}
          {q.isError ? (
            <RoutineLoadError onRetry={() => void q.refetch()} />
          ) : !week ? (
            target === null && view !== 'my' ? (
              <p className="text-muted-foreground">{t('nothingToPick')}</p>
            ) : (
              <Skeleton className="rounded-card h-64" />
            )
          ) : !week.version ? (
            <p className="text-muted-foreground" data-testid="routine-no-version">
              {tCommon('noRoutine')}
            </p>
          ) : (
            <>
              <VersionBar
                version={week.version}
                versions={week.versions}
                onPick={(v) => set({ version: v })}
              />
              <div className="flex flex-wrap items-center gap-2 print:hidden">
                <ButtonLink
                  variant="outline"
                  href={routinePrintHref(printTarget)}
                  data-testid="routine-print-link"
                >
                  <PrinterIcon aria-hidden />
                  {t('print')}
                </ButtonLink>
                <Button
                  variant="outline"
                  onClick={() => void downloadCsv()}
                  disabled={csvState === 'busy'}
                  data-testid="routine-csv"
                >
                  <DownloadIcon aria-hidden />
                  {t('csv')}
                </Button>
                {admin && view === 'section' && id && week.version.state !== 'PAST' && (
                  <ButtonLink
                    href={`/routine/edit?${new URLSearchParams({ version: week.version.id, section: id })}`}
                    data-testid="routine-edit-link"
                  >
                    <PencilLineIcon aria-hidden />
                    {t('edit')}
                  </ButtonLink>
                )}
                {csvState === 'error' && (
                  <span className="text-destructive text-sm" role="alert">
                    {t('csvError')}
                  </span>
                )}
              </div>
              {view === 'my' && week.cells.length === 0 && (
                <p className="text-muted-foreground" data-testid="routine-my-empty">
                  {t('myEmpty')}
                </p>
              )}
              {view === 'master' ? (
                <MasterView week={week} />
              ) : (
                <WeekView key={`${view}:${id ?? ''}:${week.version.id}`} week={week} kind={view} />
              )}
              {(view === 'my' || view === 'teacher') && <CoverList cover={week.cover} />}
              {view === 'my' && week.sections.length > 0 && (
                <section className="flex flex-col gap-2" aria-labelledby="routine-my-sections">
                  <h2 id="routine-my-sections" className="font-semibold">
                    {t('mySections', { section: words.section({ inText: true }) })}
                  </h2>
                  <ul className="flex flex-wrap gap-2">
                    {week.sections.map((s) => (
                      <li key={s.id}>
                        <Button
                          variant="outline"
                          className="min-h-11"
                          onClick={() => set({ view: 'section', id: s.id })}
                        >
                          {sectionText(s)}
                        </Button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
