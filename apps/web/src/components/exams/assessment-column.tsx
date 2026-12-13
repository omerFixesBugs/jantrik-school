'use client';

import { formatCount, formatDate, formatIdentifier, type ParsedMarks } from '@jantrik/shared';
import { CloudOffIcon, SaveIcon, TriangleAlertIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useRef } from 'react';
import { Pill } from '@/components/kit/pill';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAssessmentColumn } from '@/lib/assessment/use-column';
import { useExamError } from '@/lib/exams/api';
import { displayName } from '@/lib/names';
import { cn } from '@/lib/utils';
import { SyncPill } from './mark-entry';

/** One small assessment's marks, one student a line (phone-first), saved on its own. */
export function AssessmentColumnEntry({
  sectionId,
  subjectId,
  assessmentId,
}: {
  sectionId: string;
  subjectId: string;
  assessmentId: string;
}) {
  const t = useTranslations('exams.assessments');
  const tm = useTranslations('exams.marks');
  const locale = useLocale() as Locale;
  const describe = useExamError();
  const { view, draft, sync, controller } = useAssessmentColumn(sectionId, subjectId, assessmentId);
  const inputs = useRef(new Map<string, HTMLInputElement>());

  if (sync.kind === 'unavailable') {
    return (
      <Alert variant="destructive" data-testid="column-unavailable">
        <AlertDescription>{describe(sync.error)}</AlertDescription>
      </Alert>
    );
  }
  if (sync.kind === 'loading' || (!view && !draft)) return <Skeleton className="h-96 rounded-xl" />;
  if (!view || !draft) {
    return (
      <Alert data-testid="column-offline">
        <CloudOffIcon aria-hidden />
        <AlertDescription>{tm('offlineDraft')}</AlertDescription>
      </Alert>
    );
  }
  const { column, grid } = view;
  const full = formatCount(column.fullMarks, locale);
  const leaver =
    sync.kind === 'error' && sync.studentId
      ? draft.roster.find((s) => s.id === sync.studentId)
      : undefined;
  const error = (p: ParsedMarks) =>
    p.kind === 'invalid' ? tm(`invalid${p.reason}`, { full }) : null;
  const focusNext = (studentId: string) => {
    const rows = draft.roster.map((s) => s.id);
    const next = rows.slice(rows.indexOf(studentId) + 1).find((id) => inputs.current.has(id));
    if (next) inputs.current.get(next)?.focus();
    else (document.querySelector('[data-testid="column-save"]') as HTMLElement | null)?.focus();
  };

  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="column-entry">
      <header className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">{column.title}</h2>
        <p className="text-muted-foreground text-sm">
          {t('columnLine', {
            subject: displayName(grid.subject.nameBn, grid.subject.nameEn, locale),
            section: `${displayName(grid.section.classLevel.nameBn, grid.section.classLevel.nameEn, locale)} ${grid.section.name}`,
            part: view.part ? displayName(view.part.nameBn, view.part.nameEn, locale) : '',
            date: formatDate(column.heldOn, locale),
            full,
          })}
        </p>
        <SyncPill sync={sync} onRetry={() => controller.retryNow()} />
      </header>
      {sync.kind === 'roster-changed' && (
        <Alert data-testid="column-roster-changed">
          <TriangleAlertIcon aria-hidden />
          <AlertDescription>
            {t('rosterChanged', {
              added: formatCount(sync.added, locale),
              removed: formatCount(sync.removed, locale),
            })}
          </AlertDescription>
        </Alert>
      )}
      {sync.kind === 'error' && (
        <Alert variant="destructive" data-testid="column-error">
          <AlertDescription>
            {sync.code === 'LEFT_BEFORE' && leaver
              ? t('leftBefore', { name: displayName(leaver.nameBn, leaver.nameEn, locale) })
              : describe(new ApiError(sync.status ?? 409, sync.code, ''))}
          </AlertDescription>
        </Alert>
      )}
      <p className="text-muted-foreground text-sm">
        {view.makeUp ? t('typeHintMakeUp') : tm('typeHint')}
      </p>
      <ul
        className="bg-card divide-y overflow-hidden rounded-xl border shadow-xs"
        data-testid="column-list"
      >
        {draft.roster.map((st) => {
          const name = displayName(st.nameBn, st.nameEn, locale);
          const roll = st.roll != null ? formatIdentifier(st.roll) : '–';
          const parsed = controller.parsed(st.id);
          const absent = parsed.kind === 'absent';
          // Left before this day: nothing new for them (a mark saved before stays, or is cleared).
          const left = controller.leftBefore(st.id);
          const locked = left;
          const valueError = error(parsed);
          const madeUpParsed = controller.parsedMadeUp(st.id);
          const madeUpError = error(madeUpParsed);
          return (
            <li
              key={st.id}
              className="flex flex-wrap items-center gap-3 px-3 py-2.5 sm:px-4"
              data-testid="column-row"
            >
              <span className="font-numeric bg-canvas flex size-11 shrink-0 items-center justify-center rounded-full border text-base font-semibold">
                {roll}
              </span>
              <span className="line-clamp-2 min-w-0 flex-[1_1_8rem] text-base leading-snug font-medium break-words">
                {name}
                {left && (
                  <Pill tone="neutral" className="ms-2 align-middle">
                    {t('left')}
                  </Pill>
                )}
              </span>
              <div className="flex flex-wrap items-start gap-2">
                <input
                  ref={(el) => {
                    if (el && !locked) inputs.current.set(st.id, el);
                    else inputs.current.delete(st.id);
                  }}
                  id={`column-${st.id}`}
                  type="text"
                  inputMode="decimal"
                  enterKeyHint="next"
                  autoComplete="off"
                  aria-label={t('cellLabel', { roll, name, full })}
                  aria-invalid={!!valueError}
                  aria-describedby={valueError ? `column-${st.id}-error` : undefined}
                  disabled={locked}
                  value={draft.values[st.id] ?? ''}
                  onChange={(e) => controller.setValue(st.id, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      focusNext(st.id);
                    }
                  }}
                  onBlur={() => controller.flush()}
                  data-testid="column-input"
                  className={cn(
                    'border-input bg-card font-numeric h-12 w-24 rounded-md border px-3 text-end text-lg outline-none',
                    'focus-visible:border-ring focus-visible:ring-ring focus-visible:ring-3 disabled:opacity-70',
                    absent && 'bg-muted text-muted-foreground',
                    valueError && 'border-destructive',
                  )}
                />
                {locked && controller.changed(st.id) && (
                  <Button
                    type="button"
                    variant="outline"
                    size="lg"
                    aria-label={t('restoreLabel', { roll, name })}
                    onClick={() => controller.restore(st.id)}
                    data-testid="column-restore"
                  >
                    {t('restore')}
                  </Button>
                )}
                {locked && parsed.kind !== 'blank' && (
                  <Button
                    type="button"
                    variant="outline"
                    size="lg"
                    aria-label={t('clearLabel', { roll, name })}
                    onClick={() => controller.clear(st.id)}
                    data-testid="column-clear"
                  >
                    {t('clear')}
                  </Button>
                )}
                {!locked && (
                  <Button
                    type="button"
                    variant={absent ? 'default' : 'outline'}
                    size="lg"
                    className="min-w-14"
                    aria-pressed={absent}
                    aria-label={tm('absentLabel', { roll, name })}
                    onClick={() => controller.toggleAbsent(st.id)}
                    data-testid="column-absent"
                  >
                    {tm('absentShort')}
                  </Button>
                )}
              </div>
              {view.makeUp && absent && !locked && (
                <label className="flex basis-full items-center justify-end gap-2 text-sm">
                  {t('madeUp')}
                  <input
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    aria-label={t('madeUpLabel', { roll, name, full })}
                    aria-invalid={!!madeUpError}
                    value={draft.madeUp[st.id] ?? ''}
                    onChange={(e) => controller.setMadeUp(st.id, e.target.value)}
                    onBlur={() => controller.flush()}
                    data-testid="column-made-up"
                    className={cn(
                      'border-input bg-card font-numeric h-12 w-24 rounded-md border px-3 text-end text-lg outline-none',
                      'focus-visible:border-ring focus-visible:ring-ring focus-visible:ring-3',
                      madeUpError && 'border-destructive',
                    )}
                  />
                </label>
              )}
              {(valueError || madeUpError) && (
                <p
                  id={`column-${st.id}-error`}
                  className="text-destructive basis-full text-sm"
                  role="alert"
                >
                  {valueError ?? `${t('madeUp')}: ${madeUpError}`}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <div className="bg-card/95 sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center gap-3 border-t px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur print:hidden">
        <p className="text-sm font-medium" data-testid="column-progress">
          {tm('progress', {
            done: formatCount(controller.enteredCount(), locale),
            total: formatCount(draft.roster.length, locale),
          })}
        </p>
        <Button
          size="lg"
          className="ms-auto min-w-0 flex-[0_1_12rem]"
          disabled={!controller.canSave()}
          onClick={() => controller.flush()}
          data-testid="column-save"
        >
          <SaveIcon aria-hidden />
          {t('saveNow')}
        </Button>
      </div>
      {sync.kind === 'conflict' && (
        <Dialog open>
          <DialogContent data-testid="column-conflict">
            <DialogHeader>
              <DialogTitle>{tm('conflictTitle')}</DialogTitle>
              <DialogDescription>{t('conflictBody')}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => controller.keepTheirs()}>
                {tm('keepTheirs')}
              </Button>
              <Button onClick={() => void controller.keepMine()}>{tm('keepMine')}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
