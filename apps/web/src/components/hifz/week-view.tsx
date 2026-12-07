'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  HIFZ_PARAS,
  HIFZ_SHABINA_MAX_COUNT,
  addDays,
  formatCount,
  formatDate,
  formatIdentifier,
  formatTime,
  hifzWeekStart,
  isoWeekday,
  type HifzShabinaResponse,
  type HifzShabinaView,
  type HifzWeek,
  type HifzWeekStudent,
  type IsoDate,
} from '@jantrik/shared';
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  LoaderCircleIcon,
  PrinterIcon,
  SaveIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { invalidateHifz } from '@/lib/hifz/invalidate';
import {
  blankShabina,
  rememberUnanswered,
  sameShabina,
  setParasSet,
  shabinaConflict,
  shabinaFormOf,
  shabinaFormProblems,
  shabinaInput,
  type ShabinaForm,
} from '@/lib/hifz/shabina';
import { displayName, displayUserName } from '@/lib/names';
import { randomId } from '@/lib/uuid';
import { cn } from '@/lib/utils';
import { Stepper } from './kit';
import { useHijriText } from './print-kit';
import { useHifzWeek } from './queries';
import { HifzLoadError, QUALITY_TONE } from './text';

export const weekHref = (sectionId: string, weekOf?: IsoDate) =>
  `/hifz/week?section=${sectionId}${weekOf ? `&weekOf=${weekOf}` : ''}`;

/**
 * `/hifz/week?section=…[&weekOf=…]`: a halaqa's week, Saturday to Friday (HR-5): each student's
 * sabaq days and the weekly shabina form, saved per student on the spot (HR-6: no phone drafts; a
 * failed save keeps the form and says so). A week back or forward, never past this week.
 */
export function WeekView({ sectionId, weekOf }: { sectionId: string; weekOf?: IsoDate }) {
  const q = useHifzWeek(sectionId, weekOf);
  if (q.isError) return <HifzLoadError onRetry={() => void q.refetch()} />;
  if (q.isPending) return <Skeleton className="h-64" />;
  return <Week key={q.data.weekStart} week={q.data} />;
}

function Week({ week }: { week: HifzWeek }) {
  const t = useTranslations('hifz.week');
  const tEntry = useTranslations('hifz.entry');
  const tCommon = useTranslations('hifz.common');
  const locale = useLocale() as Locale;
  const hijri = useHijriText();
  const halaqa = `${displayName(week.section.classLevel.nameBn, week.section.classLevel.nameEn, locale)}, ${week.section.name}`;
  const prev = addDays(week.weekStart, -7);
  const next = addDays(week.weekStart, 7);
  const thisWeek = hifzWeekStart(week.today);
  const hijriFrom = hijri.date(week.weekStart);
  const hijriTo = hijri.date(week.weekEnd);
  return (
    <div className="flex flex-col gap-4" data-testid="hifz-week">
      <Link
        href={`/hifz?section=${week.section.id}`}
        className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm"
      >
        <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
        {t('dayLink')}
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col">
          <h2 className="text-lg font-semibold">
            {t('title')} · {halaqa}
          </h2>
          <p className="text-muted-foreground text-sm" data-testid="hifz-week-range">
            {tCommon('dateRange', {
              from: formatDate(week.weekStart, locale),
              to: formatDate(week.weekEnd, locale),
            })}
            {hijriFrom && hijriTo && ` · ${tCommon('dateRange', { from: hijriFrom, to: hijriTo })}`}
          </p>
        </div>
        <nav className="flex items-center gap-1" aria-label={t('title')}>
          {week.weekStart > week.firstWeek ? (
            <Link
              href={weekHref(week.section.id, prev)}
              className="hover:bg-muted inline-flex size-11 items-center justify-center rounded-md border"
              aria-label={t('prevWeek')}
            >
              <ChevronLeftIcon aria-hidden className="size-5 rtl:rotate-180" />
            </Link>
          ) : (
            <span className="size-11" aria-hidden />
          )}
          <span className="min-w-24 px-2 text-center text-sm font-medium">
            {week.weekStart === thisWeek ? t('thisWeek') : formatDate(week.weekStart, locale)}
          </span>
          {next <= thisWeek ? (
            <Link
              href={weekHref(week.section.id, next === thisWeek ? undefined : next)}
              className="hover:bg-muted inline-flex size-11 items-center justify-center rounded-md border"
              aria-label={t('nextWeek')}
            >
              <ChevronRightIcon aria-hidden className="size-5 rtl:rotate-180" />
            </Link>
          ) : (
            <span className="size-11" aria-hidden />
          )}
        </nav>
      </div>
      <div className="flex flex-wrap gap-2">
        <ButtonLink
          href={`/hifz/print/week?section=${week.section.id}&weekOf=${week.weekStart}`}
          variant="outline"
          size="sm"
          className="min-h-11"
        >
          <PrinterIcon aria-hidden />
          {tEntry('printWeek')}
        </ButtonLink>
      </div>
      {week.blockedReason && (
        <p className="bg-warning-soft rounded-xl px-4 py-3 text-sm" role="status">
          {t(`blocked.${week.blockedReason}`)}
        </p>
      )}
      {week.students.length === 0 ? (
        <p className="bg-card rounded-card border px-6 py-10 text-center">{t('empty')}</p>
      ) : (
        <ul className="grid gap-4 lg:grid-cols-2" data-testid="hifz-week-students">
          {week.students.map((s) => (
            <WeekCard key={s.id} week={week} student={s} />
          ))}
        </ul>
      )}
    </div>
  );
}

type SaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'error'; error: unknown }
  | { kind: 'conflict'; theirs: HifzShabinaView | null };

function WeekCard({ week, student }: { week: HifzWeek; student: HifzWeekStudent }) {
  const t = useTranslations('hifz.week');
  const tCommon = useTranslations('hifz.common');
  const tEntry = useTranslations('hifz.entry');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const [saved, setSaved] = useState<HifzShabinaView | null>(student.shabina);
  const [form, setForm] = useState<ShabinaForm>(() =>
    student.shabina ? shabinaFormOf(student.shabina) : blankShabina(),
  );
  const [baseVersion, setBaseVersion] = useState<number | null>(student.shabina?.version ?? null);
  // One id per revision of the form, so a retry of the same form is answered, not doubled.
  const [submissionId, setSubmissionId] = useState(randomId);
  const [state, setState] = useState<SaveState>({ kind: 'idle' });
  // Ids of saves whose answer never came: a 409 naming one of them is this card's own save.
  const [unanswered, setUnanswered] = useState<string[]>([]);
  const name = displayName(student.nameBn, student.nameEn, locale);
  const f = (n: number) => formatCount(n, locale);
  const changed = !sameShabina(form, saved);
  const problems = shabinaFormProblems(form);
  const edit = (next: ShabinaForm) => {
    setForm(next);
    setSubmissionId(randomId());
    if (state.kind === 'error') setState({ kind: 'idle' });
  };
  const send = async (base: number | null, id: string, lost: string[] = unanswered) => {
    setState({ kind: 'saving' });
    try {
      const res = await client.api<HifzShabinaResponse>('/hifz/shabina', {
        method: 'PUT',
        json: shabinaInput(form, {
          studentId: student.id,
          sectionId: week.section.id,
          weekStart: week.weekStart,
          submissionId: id,
          baseVersion: base,
        }),
      });
      setSaved(res.shabina);
      setForm(shabinaFormOf(res.shabina));
      setBaseVersion(res.shabina.version);
      setSubmissionId(randomId());
      setUnanswered([]);
      setState({ kind: 'idle' });
      invalidateHifz(queryClient, session?.tenant?.id, student.id);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && error.code === 'VERSION_CONFLICT') {
        const theirs =
          (error.body as { shabina?: HifzShabinaView | null } | undefined)?.shabina ?? null;
        const outcome = shabinaConflict(form, theirs, lost);
        if (theirs && outcome === 'settled') {
          setSaved(theirs);
          setBaseVersion(theirs.version);
          setUnanswered([]);
          setState({ kind: 'idle' });
          return;
        }
        if (theirs && outcome === 'rebase') {
          // This card's own earlier save whose answer was lost: go on from it, silently.
          setSaved(theirs);
          setBaseVersion(theirs.version);
          setUnanswered([]);
          return send(theirs.version, id, []);
        }
        setState({ kind: 'conflict', theirs });
        return;
      }
      // The save may have gone through with its answer lost (not when the server was busy).
      const busy = error instanceof ApiError && error.status === 409 && error.code === 'BUSY';
      if (
        !busy &&
        (error instanceof NetworkError || (error instanceof ApiError && error.status >= 500))
      )
        setUnanswered((kept) => rememberUnanswered(kept, id));
      setState({ kind: 'error', error });
    }
  };
  const days = new Set(
    student.lessons.filter((l) => l.kind === 'SABAQ').map((l) => l.date as IsoDate),
  );
  const weekdays = tCommon('weekdays').split(',');
  return (
    <li
      data-slot="card"
      className="bg-card rounded-card shadow-card flex flex-col border"
      data-testid={`hifz-week-student-${student.id}`}
    >
      <div className="flex items-center gap-3 px-4 pt-4">
        <span className="bg-primary-soft text-primary-ink flex size-11 shrink-0 items-center justify-center rounded-xl text-sm font-semibold tabular-nums">
          {student.roll != null ? formatIdentifier(student.roll) : '—'}
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <h3 className="truncate font-semibold">{name}</h3>
          <span className="text-muted-foreground text-sm">
            {t('sabaqDays', { n: days.size, count: f(days.size) })}
          </span>
        </div>
      </div>
      <ol className="grid grid-cols-7 gap-1 px-4 pt-3" aria-label={tCommon('kind.SABAQ')}>
        {week.dates.map((d) => {
          const sabaq = student.lessons.find((l) => l.kind === 'SABAQ' && l.date === d);
          return (
            <li
              key={d}
              className={cn(
                'flex min-h-11 flex-col items-center justify-center rounded-md border text-xs',
                sabaq ? QUALITY_TONE[sabaq.quality] : 'bg-canvas text-muted-foreground',
                d > week.today && 'opacity-50',
              )}
              aria-label={`${formatDate(d, locale)}: ${
                sabaq ? tCommon(`quality.${sabaq.quality}`) : tEntry('notHeard')
              }`}
            >
              <span aria-hidden>{weekdays[(isoWeekday(d) + 1) % 7]}</span>
              <span aria-hidden className="font-numeric">
                {sabaq ? <CheckIcon className="size-3.5" /> : f(Number(d.slice(8)))}
              </span>
            </li>
          );
        })}
      </ol>
      <fieldset
        className="flex flex-col gap-3 p-4"
        disabled={!week.canWrite || state.kind === 'saving'}
      >
        <legend className="sr-only">{tCommon('shabina')}</legend>
        <h4 className="font-semibold">{tCommon('shabina')}</h4>
        <div className="grid grid-cols-2 gap-2">
          <Stepper
            label={t('parasSet')}
            value={form.parasSet}
            min={0}
            max={HIFZ_PARAS}
            onChange={(n) => edit(setParasSet(form, n))}
            disabled={!week.canWrite}
            testId={`hifz-shabina-${student.id}-set`}
          />
          <Stepper
            label={t('parasRecited')}
            value={form.parasRecited}
            min={0}
            max={form.parasSet}
            onChange={(n) => edit({ ...form, parasRecited: n })}
            disabled={!week.canWrite}
            testId={`hifz-shabina-${student.id}-recited`}
          />
          <Stepper
            label={tCommon('lokma')}
            value={form.lokma}
            min={0}
            max={HIFZ_SHABINA_MAX_COUNT}
            onChange={(n) => edit({ ...form, lokma: n })}
            disabled={!week.canWrite}
            testId={`hifz-shabina-${student.id}-lokma`}
          />
          <Stepper
            label={tCommon('mistakes')}
            value={form.mistakes}
            min={0}
            max={HIFZ_SHABINA_MAX_COUNT}
            onChange={(n) => edit({ ...form, mistakes: n })}
            disabled={!week.canWrite}
            testId={`hifz-shabina-${student.id}-mistakes`}
          />
        </div>
        <p className="text-muted-foreground text-xs">{t('notHeld')}</p>
        <label className="flex flex-col gap-1">
          <span className="text-muted-foreground text-xs font-medium">{tCommon('remark')}</span>
          <textarea
            className="border-input bg-card min-h-11 rounded-md border px-3 py-2 text-base"
            rows={2}
            maxLength={300}
            value={form.remark}
            onChange={(ev) => edit({ ...form, remark: ev.target.value })}
            data-testid={`hifz-shabina-${student.id}-remark`}
          />
        </label>
        {problems.includes('RECITED_RANGE') && (
          <p className="text-destructive text-sm" role="alert">
            {t('recitedOver')}
          </p>
        )}
        {state.kind === 'error' && (
          <p className="text-destructive flex items-center gap-2 text-sm" role="alert">
            <TriangleAlertIcon aria-hidden className="size-4 shrink-0" />
            {state.error instanceof ApiError && state.error.code === 'EDIT_WINDOW_CLOSED'
              ? t('blocked.EDIT_WINDOW_CLOSED')
              : t('saveFailed')}
          </p>
        )}
        {state.kind === 'conflict' && (
          <div
            className="bg-destructive-soft/60 flex flex-col gap-2 rounded-xl px-3 py-3"
            role="alert"
          >
            {state.theirs && (
              <p className="text-sm">
                {t('conflict', {
                  name: displayUserName(state.theirs.recordedBy, locale),
                  time: formatTime(state.theirs.updatedAt, locale),
                  set: f(state.theirs.parasSet),
                  recited: f(state.theirs.parasRecited),
                  lokma: f(state.theirs.lokma),
                  mistakes: f(state.theirs.mistakes),
                })}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                className="min-h-11"
                onClick={() => {
                  const base = state.theirs?.version ?? null;
                  const id = randomId();
                  setSaved(state.theirs);
                  setBaseVersion(base);
                  setSubmissionId(id);
                  void send(base, id);
                }}
              >
                {tEntry('keepMine')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="min-h-11"
                onClick={() => {
                  const theirs = state.theirs;
                  setSaved(theirs);
                  setForm(theirs ? shabinaFormOf(theirs) : blankShabina());
                  setBaseVersion(theirs?.version ?? null);
                  setSubmissionId(randomId());
                  setState({ kind: 'idle' });
                }}
              >
                {tEntry('keepTheirs')}
              </Button>
            </div>
          </div>
        )}
        {week.canWrite && (
          <div className="flex flex-wrap items-center justify-end gap-3 border-t pt-3">
            <span className="text-muted-foreground text-sm" role="status">
              {changed ? t('unsaved') : saved ? t('saved') : null}
            </span>
            <Button
              onClick={() => void send(baseVersion, submissionId)}
              disabled={!changed || problems.length > 0 || state.kind === 'saving'}
              className="min-h-11"
              data-testid={`hifz-shabina-${student.id}-save`}
            >
              {state.kind === 'saving' ? (
                <LoaderCircleIcon aria-hidden className="animate-spin" />
              ) : (
                <SaveIcon aria-hidden />
              )}
              {t('save')}
            </Button>
          </div>
        )}
        {saved && !week.canWrite && (
          <p className="text-muted-foreground text-xs">
            {tEntry('recordedBy', { name: displayUserName(saved.recordedBy, locale) })}
          </p>
        )}
      </fieldset>
    </li>
  );
}
