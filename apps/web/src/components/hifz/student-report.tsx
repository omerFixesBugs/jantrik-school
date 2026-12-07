'use client';

import {
  HIFZ_PACE_DAYS,
  HIFZ_PARA_STATES,
  formatCount,
  formatDate,
  formatIdentifier,
  formatMonth,
  type HifzLessonView,
  type HifzParaCell,
  type HifzParaState,
  type HifzStudentReport,
} from '@jantrik/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  CalendarRangeIcon,
  CheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { ToggleField } from '@/components/form-kit';
import { DateInput } from '@/components/date-input';
import { Button, ButtonLink } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { paraDialogStart } from '@/lib/hifz/entry';
import { invalidateHifz } from '@/lib/hifz/invalidate';
import { useErrorMessage } from '@/lib/hooks';
import { displayName } from '@/lib/names';
import { cn } from '@/lib/utils';
import { QualityPill, useSpanText } from './text';

const STATE_STYLE: Record<HifzParaState, string> = {
  MEMORIZED: 'bg-primary text-primary-foreground border-primary',
  IN_PROGRESS: 'bg-primary-soft text-primary-ink border-primary-ink/40',
  NOT_STARTED: 'bg-card text-muted-foreground border-dashed',
};
const STATE_ICON = {
  MEMORIZED: CheckIcon,
  IN_PROGRESS: CircleDotIcon,
  NOT_STARTED: CircleDashedIcon,
} as const;

/** The 30 paras: memorised (filled, a tick), in progress (soft, a dot), not started (dashed). */
export function ParaMap({
  paras,
  onPick,
}: {
  paras: HifzParaCell[];
  /** Staff who may set a para's state: a cell opens it. */
  onPick?: (cell: HifzParaCell) => void;
}) {
  const t = useTranslations('hifz.common');
  const locale = useLocale() as Locale;
  return (
    <div className="flex flex-col gap-3">
      <ol className="grid grid-cols-5 gap-2 sm:grid-cols-10" data-testid="hifz-para-map">
        {paras.map((c) => {
          const Icon = STATE_ICON[c.state];
          const label = `${t('para')} ${formatCount(c.para, locale)}: ${t(`paraState.${c.state}`)}${c.weak ? `, ${t('weak')}` : ''}`;
          const body = (
            <>
              <span className="text-base font-semibold tabular-nums">
                {formatCount(c.para, locale)}
              </span>
              <span className="flex items-center gap-0.5">
                <Icon aria-hidden className="size-3.5" />
                {c.weak && <TriangleAlertIcon aria-hidden className="text-warning size-3.5" />}
              </span>
            </>
          );
          const className = cn(
            'flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-xl border',
            STATE_STYLE[c.state],
            c.weak && 'ring-warning ring-2 ring-offset-1',
          );
          return (
            <li key={c.para} data-state={c.state} data-weak={c.weak || undefined}>
              {onPick ? (
                <button
                  type="button"
                  className={cn(className, 'w-full')}
                  aria-label={label}
                  onClick={() => onPick(c)}
                >
                  {body}
                </button>
              ) : (
                <span className={className} role="img" aria-label={label}>
                  {body}
                </span>
              )}
            </li>
          );
        })}
      </ol>
      <ul className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {HIFZ_PARA_STATES.map((s) => {
          const Icon = STATE_ICON[s];
          return (
            <li key={s} className="flex items-center gap-1">
              <span
                className={cn(
                  'inline-flex size-4 items-center justify-center rounded border',
                  STATE_STYLE[s],
                )}
              >
                <Icon aria-hidden className="size-3" />
              </span>
              {t(`paraState.${s}`)}
            </li>
          );
        })}
        <li className="flex items-center gap-1">
          <TriangleAlertIcon aria-hidden className="text-warning size-4" />
          {t('weak')}
        </li>
      </ul>
    </div>
  );
}

/** A student's Hifz: the summary, the para map, pace and projection, the last 30 days. */
export function StudentReport({
  report,
  /** OWNER/ADMIN: lessons can be voided from the list. */
  canVoid = false,
  /** The student's monthly report (staff's or the guardian's route). */
  monthHref,
}: {
  report: HifzStudentReport;
  canVoid?: boolean;
  monthHref?: string;
}) {
  const t = useTranslations('hifz.report');
  const tCommon = useTranslations('hifz.common');
  const locale = useLocale() as Locale;
  const span = useSpanText();
  const [editing, setEditing] = useState<HifzParaCell | null>(null);
  const [voiding, setVoiding] = useState<HifzLessonView | null>(null);
  const f = (n: number) => formatCount(n, locale);
  const name = displayName(report.student.nameBn, report.student.nameEn, locale);
  return (
    <div className="flex flex-col gap-4" data-testid="hifz-report">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-xl font-semibold">{name}</h2>
          <p className="text-muted-foreground text-sm">
            {report.section
              ? `${displayName(report.section.classLevel.nameBn, report.section.classLevel.nameEn, locale)}, ${report.section.name}`
              : t('noHalaqa')}
            {report.student.roll != null && ` · ${formatIdentifier(report.student.roll)}`}
          </p>
        </div>
        {monthHref && (
          <ButtonLink
            href={monthHref}
            variant="outline"
            className="min-h-11"
            data-testid="hifz-month-link"
          >
            <CalendarRangeIcon aria-hidden />
            {t('openMonth')}
          </ButtonLink>
        )}
      </div>
      <dl className="grid grid-cols-3 gap-2">
        {(
          [
            [t('summaryMemorized'), report.summary.memorized],
            [t('summaryInProgress'), report.summary.inProgress],
            [t('summaryWeak'), report.summary.weak],
          ] as const
        ).map(([term, n]) => (
          <div
            key={term}
            data-slot="card"
            className="bg-card rounded-card shadow-card flex flex-col gap-1 border p-3"
          >
            <dt className="text-muted-foreground text-xs">{term}</dt>
            <dd className="font-numeric text-2xl font-light tabular-nums">{f(n)}</dd>
          </div>
        ))}
      </dl>
      <section
        data-slot="card"
        className="bg-card rounded-card shadow-card flex flex-col gap-3 border p-(--panel-p)"
        aria-labelledby="hifz-map-title"
      >
        <div className="flex flex-col gap-1">
          <h3 id="hifz-map-title" className="font-semibold">
            {t('mapTitle')}
          </h3>
          {report.canEdit && <p className="text-muted-foreground text-sm">{t('mapHint')}</p>}
        </div>
        <ParaMap paras={report.paras} onPick={report.canEdit ? setEditing : undefined} />
      </section>
      <div className="grid gap-3 sm:grid-cols-2">
        <section
          data-slot="card"
          className="bg-card rounded-card shadow-card flex flex-col gap-1 border p-(--panel-p)"
        >
          <h3 className="text-muted-foreground text-sm">{t('paceTitle')}</h3>
          <p className="text-lg font-semibold" data-testid="hifz-pace">
            {report.pace.pagesPerWeek !== null
              ? t('pace', { pages: f(report.pace.pagesPerWeek) })
              : t('paceNone')}
          </p>
          <p className="text-muted-foreground text-xs">
            {t('paceHint', { days: f(HIFZ_PACE_DAYS), working: f(report.pace.workingDays) })}
          </p>
        </section>
        <section
          data-slot="card"
          className="bg-card rounded-card shadow-card flex flex-col gap-1 border p-(--panel-p)"
        >
          <h3 className="text-muted-foreground text-sm">{t('projectionTitle')}</h3>
          <p className="text-lg font-semibold">
            {report.summary.memorized >= 30
              ? t('complete')
              : report.projectedCompletion
                ? formatMonth(report.projectedCompletion.slice(0, 7), locale)
                : t('projectionNone')}
          </p>
        </section>
      </div>
      <section
        data-slot="card"
        className="bg-card rounded-card shadow-card flex flex-col gap-3 border p-(--panel-p)"
        aria-labelledby="hifz-recent-title"
      >
        <h3 id="hifz-recent-title" className="font-semibold">
          {t('recentTitle')}
        </h3>
        {report.recent.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('recentEmpty')}</p>
        ) : (
          <ul className="flex flex-col divide-y" data-testid="hifz-recent">
            {report.recent.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <span className="text-muted-foreground w-24 shrink-0 text-sm">
                  {formatDate(l.date, locale)}
                </span>
                <span className="font-medium">{tCommon(`kind.${l.kind}`)}</span>
                <span className="flex-auto text-sm break-words">{span(l)}</span>
                <QualityPill quality={l.quality} />
                <span className="text-muted-foreground text-xs">
                  {/* Lokma "—": heard before it was counted (not recorded, HR-1). */}
                  {tCommon('countsWithLokma', {
                    mistakes: f(l.mistakes),
                    stumbles: f(l.stumbles),
                    lokma: l.lokma === null ? '—' : f(l.lokma),
                  })}
                </span>
                {canVoid && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="min-h-11"
                    onClick={() => setVoiding(l)}
                  >
                    {t('voidAction')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      {editing && (
        <ParaDialog
          studentId={report.student.id}
          cell={editing}
          today={report.today}
          onClose={() => setEditing(null)}
        />
      )}
      {voiding && <VoidDialog lesson={voiding} onClose={() => setVoiding(null)} />}
    </div>
  );
}

function ParaDialog({
  studentId,
  cell,
  today,
  onClose,
}: {
  studentId: string;
  cell: HifzParaCell;
  today: string;
  onClose: () => void;
}) {
  const t = useTranslations('hifz.report');
  const tCommon = useTranslations('hifz.common');
  const locale = useLocale() as Locale;
  const describe = useErrorMessage();
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  // The hand marks, never the computed weak (review round 1 of #53, item 3).
  const [start] = useState(() => paraDialogStart(cell, today));
  const [state, setState] = useState<HifzParaState>(start.state);
  const [weak, setWeak] = useState(start.weak);
  const [memorizedOn, setMemorizedOn] = useState(start.memorizedOn);
  const save = useMutation({
    mutationFn: () =>
      client.api<HifzStudentReport>(`/hifz/students/${studentId}/paras/${cell.para}`, {
        method: 'PUT',
        json: { state, weak, memorizedOn: state === 'MEMORIZED' ? memorizedOn : null },
      }),
    onSuccess: (report) => {
      queryClient.setQueryData(['hifz-student', session?.tenant?.id, studentId, 'staff'], report);
      invalidateHifz(queryClient, session?.tenant?.id);
      toast.success(t('stateSaved'));
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="hifz-para-dialog">
        <DialogHeader>
          <DialogTitle>{t('editTitle', { para: formatCount(cell.para, locale) })}</DialogTitle>
        </DialogHeader>
        <fieldset className="flex flex-col gap-2">
          <legend className="text-muted-foreground mb-1 text-sm">{t('stateLabel')}</legend>
          {HIFZ_PARA_STATES.map((s) => (
            <label
              key={s}
              className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border px-3"
            >
              <input
                type="radio"
                name="para-state"
                checked={state === s}
                onChange={() => setState(s)}
                className="accent-primary size-4"
              />
              {tCommon(`paraState.${s}`)}
            </label>
          ))}
        </fieldset>
        {state === 'MEMORIZED' && (
          <label className="flex flex-col gap-1 text-sm">
            {t('memorizedOnLabel')}
            <DateInput
              id="para-memorized-on"
              value={memorizedOn}
              onValueChange={(v) => v && setMemorizedOn(v)}
              max={today}
            />
          </label>
        )}
        <ToggleField id="para-weak" checked={weak} onChange={setWeak} label={t('markWeak')} />
        {cell.weak && !cell.weakByHand && (
          <p className="text-muted-foreground text-sm" data-testid="para-weak-by-revision">
            {t('weakByRevision')}
          </p>
        )}
        {save.isError && <p className="text-destructive text-sm">{describe(save.error)}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending}>
            {t('saveState')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function VoidDialog({ lesson, onClose }: { lesson: HifzLessonView; onClose: () => void }) {
  const t = useTranslations('hifz.report');
  const describe = useErrorMessage();
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const go = useMutation({
    mutationFn: () =>
      client.api(`/hifz/lessons/${lesson.id}/void`, { method: 'POST', json: { reason } }),
    onSuccess: () => {
      invalidateHifz(queryClient, session?.tenant?.id, lesson.studentId);
      toast.success(t('voided'));
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('voidTitle')}</DialogTitle>
          <DialogDescription>{t('voidText')}</DialogDescription>
        </DialogHeader>
        <label className="flex flex-col gap-1 text-sm">
          {t('voidReason')}
          <textarea
            className="border-input bg-card min-h-11 rounded-md border px-3 py-2 text-base"
            rows={2}
            maxLength={300}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        {go.isError && <p className="text-destructive text-sm">{describe(go.error)}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            variant="destructive"
            onClick={() => go.mutate()}
            disabled={go.isPending || reason.trim().length < 3}
          >
            {t('voidConfirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
