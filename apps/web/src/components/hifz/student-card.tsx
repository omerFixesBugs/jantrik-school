'use client';

import {
  HIFZ_LESSON_KINDS,
  HIFZ_MAX_COUNT,
  HIFZ_MAX_PAGE,
  HIFZ_PARAS,
  formatCount,
  formatIdentifier,
  formatTime,
  type HifzDayStudent,
  type HifzLessonKind,
  type HifzSpan,
  type HifzTilawatSpan,
  type HifzTilawatView,
} from '@jantrik/shared';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CloudOffIcon,
  LoaderCircleIcon,
  SaveIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { ToggleField } from '@/components/form-kit';
import { Button } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import {
  DAY_ENTRY_KINDS,
  type EntryState,
  type EntryStatus,
  type HifzDayController,
  type TilawatEntryState,
} from '@/lib/hifz/day-controller';
import { tilawatStart, type LessonForm, type TilawatForm } from '@/lib/hifz/entry';
import { displayName, displayUserName } from '@/lib/names';
import { cn } from '@/lib/utils';
import { QualityChips, Stepper } from './kit';
import { QualityPill, useSpanText } from './text';

/**
 * One student's card on the ustad's day: sabaq, sabqi and amukhta, and the day's tilawat and
 * remark (HR-4), saved together.
 */
export function StudentCard({
  student,
  controller,
  canWrite,
}: {
  student: HifzDayStudent;
  controller: HifzDayController;
  canWrite: boolean;
}) {
  const t = useTranslations('hifz.entry');
  const tCommon = useTranslations('hifz.common');
  const locale = useLocale() as Locale;
  const name = displayName(student.nameBn, student.nameEn, locale);
  const unsent = controller.unsent(student.id);
  const sending = DAY_ENTRY_KINDS.some(
    (k) => controller.entry(student.id, k).status.kind === 'sending',
  );
  return (
    <li
      data-slot="card"
      className="bg-card rounded-card shadow-card flex flex-col border"
      data-testid={`hifz-student-${student.id}`}
    >
      <div className="flex items-center gap-3 px-4 pt-4">
        <span className="bg-primary-soft text-primary-ink flex size-11 shrink-0 items-center justify-center rounded-xl text-sm font-semibold tabular-nums">
          {student.roll != null ? formatIdentifier(student.roll) : '—'}
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <h3 className="truncate font-semibold">{name}</h3>
          <span className="text-muted-foreground text-sm">
            {tCommon('memorizedParas', {
              n: student.memorizedParas,
              count: formatCount(student.memorizedParas, locale),
            })}
          </span>
        </div>
        <Link
          href={`/hifz/students/${student.id}`}
          className="text-primary-ink inline-flex min-h-11 items-center gap-1 text-sm font-medium"
        >
          {t('openReport')}
          <ChevronRightIcon aria-hidden className="size-4 rtl:rotate-180" />
        </Link>
      </div>
      <div className="flex flex-col gap-2 p-3 sm:p-4">
        {HIFZ_LESSON_KINDS.map((kind) => (
          <LessonBlock
            key={kind}
            student={student}
            kind={kind}
            controller={controller}
            canWrite={canWrite}
          />
        ))}
        <TilawatBlock student={student} controller={controller} canWrite={canWrite} />
      </div>
      {canWrite && (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t px-4 py-3">
          <Button
            onClick={() => void controller.save(student.id)}
            disabled={unsent.length === 0 || sending}
            data-testid={`hifz-save-${student.id}`}
            className="min-h-11"
          >
            {sending ? (
              <LoaderCircleIcon aria-hidden className="animate-spin" />
            ) : (
              <SaveIcon aria-hidden />
            )}
            {t('save')}
          </Button>
        </div>
      )}
    </li>
  );
}

function LessonBlock({
  student,
  kind,
  controller,
  canWrite,
}: {
  student: HifzDayStudent;
  kind: HifzLessonKind;
  controller: HifzDayController;
  canWrite: boolean;
}) {
  const t = useTranslations('hifz.entry');
  const tCommon = useTranslations('hifz.common');
  const locale = useLocale() as Locale;
  const span = useSpanText();
  const e = controller.entry(student.id, kind);
  const [open, setOpen] = useState(false);
  const editing = open && canWrite;
  const last = student.last[kind];
  const set = (patch: Partial<LessonForm>) => controller.edit(student.id, kind, patch);
  const f = e.form;
  const panelId = `hifz-${student.id}-${kind}`;
  return (
    <section
      className={cn(
        'rounded-xl border',
        e.status.kind === 'conflict' || e.status.kind === 'error'
          ? 'border-destructive/50'
          : e.status.kind === 'idle' && e.saved
            ? 'bg-success-soft/40'
            : 'bg-canvas',
      )}
      aria-labelledby={`${panelId}-title`}
      data-testid={`hifz-block-${student.id}-${kind}`}
    >
      <button
        type="button"
        className="flex min-h-11 w-full items-center gap-3 px-3 py-2 text-start"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={panelId}
        disabled={!canWrite}
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <span id={`${panelId}-title`} className="font-semibold">
            {tCommon(`kind.${kind}`)}
          </span>
          <span className="text-muted-foreground truncate text-sm">
            {e.saved || e.touched
              ? span(f)
              : last
                ? t('lastTime', { span: span(last) })
                : t('notHeard')}
          </span>
        </span>
        {e.saved && e.status.kind === 'idle' && <QualityPill quality={e.saved.quality} />}
        {canWrite && (
          <ChevronDownIcon
            aria-hidden
            className={cn('size-5 shrink-0 transition-transform', open && 'rotate-180')}
          />
        )}
      </button>
      <StatusLine entry={e} />
      {e.status.kind === 'conflict' && (
        <Conflict
          entry={e}
          onMine={() => void controller.keepMine(student.id, kind)}
          onTheirs={() => controller.keepTheirs(student.id, kind)}
        />
      )}
      {editing && (
        <div id={panelId} className="flex flex-col gap-3 border-t px-3 py-3">
          <div className="grid grid-cols-2 gap-2">
            <Stepper
              label={`${t('from')}: ${tCommon('para')}`}
              value={f.paraFrom}
              min={1}
              max={HIFZ_PARAS}
              onChange={(n) => set({ paraFrom: n, paraTo: Math.max(n, f.paraTo) })}
              testId={`${panelId}-para-from`}
            />
            <PageStepper
              label={`${t('from')}: ${tCommon('page')}`}
              value={f.pageFrom}
              allowWhole={kind !== 'SABAQ'}
              onChange={(n) => set({ pageFrom: n })}
              testId={`${panelId}-page-from`}
            />
            <Stepper
              label={`${t('to')}: ${tCommon('para')}`}
              value={f.paraTo}
              min={1}
              max={HIFZ_PARAS}
              onChange={(n) => set({ paraTo: n, paraFrom: Math.min(n, f.paraFrom) })}
              testId={`${panelId}-para-to`}
            />
            <PageStepper
              label={`${t('to')}: ${tCommon('page')}`}
              value={f.pageTo}
              allowWhole={kind !== 'SABAQ'}
              onChange={(n) => set({ pageTo: n })}
              testId={`${panelId}-page-to`}
            />
          </div>
          <QualityChips
            name={`${panelId}-quality`}
            value={f.quality}
            onChange={(quality) => set({ quality })}
          />
          <div className="flex flex-col gap-1">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Stepper
                label={tCommon('mistakes')}
                value={f.mistakes}
                min={0}
                max={HIFZ_MAX_COUNT}
                onChange={(mistakes) => set({ mistakes })}
                testId={`${panelId}-mistakes`}
              />
              <Stepper
                label={tCommon('stumbles')}
                value={f.stumbles}
                min={0}
                max={HIFZ_MAX_COUNT}
                onChange={(stumbles) => set({ stumbles })}
                testId={`${panelId}-stumbles`}
              />
              {/* Not recorded (an old lesson) shows "—" until the ustad sets it (HR-3). */}
              <Stepper
                label={tCommon('lokma')}
                value={f.lokma ?? null}
                min={0}
                max={HIFZ_MAX_COUNT}
                onChange={(lokma) => set({ lokma })}
                testId={`${panelId}-lokma`}
              />
            </div>
            <p className="text-muted-foreground text-xs">{t('lokmaHint')}</p>
          </div>
          {kind === 'SABAQ' && (
            <ToggleField
              id={`${panelId}-completes`}
              checked={f.completesPara}
              onChange={(completesPara) => set({ completesPara })}
              label={t('completesPara')}
              hint={t('completesParaHint')}
            />
          )}
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground text-xs font-medium">{tCommon('note')}</span>
            <textarea
              className="border-input bg-card min-h-11 rounded-md border px-3 py-2 text-base"
              rows={2}
              maxLength={300}
              value={f.note}
              onChange={(ev) => set({ note: ev.target.value })}
            />
          </label>
          {e.saved && (
            <p className="text-muted-foreground text-xs">
              {t('heardBy', {
                name: displayUserName(e.saved.heardBy, locale),
              })}{' '}
              · {formatTime(e.saved.updatedAt, locale)}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/** A page, or the whole para (no page) where that is allowed. */
function PageStepper({
  label,
  value,
  allowWhole,
  onChange,
  testId,
}: {
  label: string;
  value: number | null;
  allowWhole: boolean;
  onChange: (n: number | null) => void;
  testId: string;
}) {
  const t = useTranslations('hifz.entry');
  if (value === null) {
    return (
      <div className="flex flex-col gap-1" data-testid={testId}>
        <span className="text-muted-foreground text-xs font-medium">{label}</span>
        <Button type="button" variant="outline" className="min-h-11" onClick={() => onChange(1)}>
          {t('wholePara')}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <Stepper
        label={label}
        value={value}
        min={1}
        max={HIFZ_MAX_PAGE}
        onChange={onChange}
        testId={testId}
      />
      {allowWhole && (
        <button
          type="button"
          className="text-primary-ink min-h-11 text-start text-sm underline-offset-4 hover:underline"
          onClick={() => onChange(null)}
        >
          {t('wholePara')}
        </button>
      )}
    </div>
  );
}

function StatusLine({
  entry,
  invalidText,
}: {
  entry: { status: EntryStatus<unknown> };
  invalidText?: string;
}) {
  const t = useTranslations('hifz.entry');
  const s = entry.status;
  if (s.kind === 'idle' || s.kind === 'conflict') return null;
  const text =
    s.kind === 'draft'
      ? t('status.draft')
      : s.kind === 'sending'
        ? t('status.sending')
        : s.kind === 'retrying'
          ? t('status.retrying')
          : s.error === 'INVALID'
            ? (invalidText ?? t('status.invalid'))
            : s.error instanceof ApiError && s.error.code === 'EDIT_WINDOW_CLOSED'
              ? t('status.windowClosed')
              : t('status.refused');
  const Icon =
    s.kind === 'error' ? TriangleAlertIcon : s.kind === 'sending' ? LoaderCircleIcon : CloudOffIcon;
  return (
    <p
      className={cn(
        'flex items-center gap-2 px-3 pb-2 text-sm',
        s.kind === 'error' ? 'text-destructive' : 'text-muted-foreground',
      )}
      role={s.kind === 'error' ? 'alert' : 'status'}
    >
      <Icon aria-hidden className={cn('size-4 shrink-0', s.kind === 'sending' && 'animate-spin')} />
      {text}
    </p>
  );
}

function Conflict({
  entry,
  onMine,
  onTheirs,
}: {
  entry: EntryState;
  onMine: () => void;
  onTheirs: () => void;
}) {
  const t = useTranslations('hifz.entry');
  const tCommon = useTranslations('hifz.common');
  const locale = useLocale() as Locale;
  const span = useSpanText();
  if (entry.status.kind !== 'conflict') return null;
  const theirs = entry.status.theirs;
  return (
    <div className="bg-destructive-soft/60 flex flex-col gap-2 px-3 py-3" role="alert">
      <p className="text-sm">
        {theirs
          ? t('conflictBy', {
              name: displayUserName(theirs.heardBy, locale),
              time: formatTime(theirs.updatedAt, locale),
              span: span(theirs),
              quality: tCommon(`quality.${theirs.quality}`),
            })
          : t('conflictVoided')}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" className="min-h-11" onClick={onMine}>
          {t('keepMine')}
        </Button>
        <Button size="sm" variant="outline" className="min-h-11" onClick={onTheirs}>
          {t('keepTheirs')}
        </Button>
      </div>
    </div>
  );
}

/** A tilawat's span in words, or nothing (null) when it names none. */
function tilawatSpan(s: HifzTilawatSpan): HifzSpan | null {
  return s.paraFrom !== null && s.paraTo !== null
    ? { paraFrom: s.paraFrom, pageFrom: s.pageFrom, paraTo: s.paraTo, pageTo: s.pageTo }
    : null;
}

/** "৫ পারা, পৃষ্ঠা ১–১০ · ভালো পড়েছে": a tilawat and its remark in one line. */
function useTilawatText() {
  const t = useTranslations('hifz.entry');
  const span = useSpanText();
  return (x: HifzTilawatSpan & { remark: string | null }): string | null => {
    const s = tilawatSpan(x);
    const remark = x.remark?.trim() || null;
    if (s) return remark ? `${span(s)} · ${remark}` : span(s);
    return remark ? t('tilawatRemarkOnly', { remark }) : null;
  };
}

/** The day's tilawat (what the student recited) and the ustad's remark (HR-4). */
function TilawatBlock({
  student,
  controller,
  canWrite,
}: {
  student: HifzDayStudent;
  controller: HifzDayController;
  canWrite: boolean;
}) {
  const t = useTranslations('hifz.entry');
  const tCommon = useTranslations('hifz.common');
  const locale = useLocale() as Locale;
  const span = useSpanText();
  const text = useTilawatText();
  const e: TilawatEntryState = controller.entry(student.id, 'TILAWAT');
  const [open, setOpen] = useState(false);
  const editing = open && canWrite;
  const f = e.form;
  const set = (patch: Partial<TilawatForm>) => controller.edit(student.id, 'TILAWAT', patch);
  const panelId = `hifz-${student.id}-TILAWAT`;
  const has = f.paraFrom !== null && f.paraTo !== null;
  const last = student.lastTilawat ?? null;
  const lastSpan = last ? tilawatSpan(last) : null;
  const summary =
    e.saved || e.touched
      ? (text({ ...f, remark: f.remark }) ?? t('tilawatNone'))
      : lastSpan
        ? t('lastTime', { span: span(lastSpan) })
        : t('tilawatNone');
  return (
    <section
      className={cn(
        'rounded-xl border',
        e.status.kind === 'conflict' || e.status.kind === 'error'
          ? 'border-destructive/50'
          : e.status.kind === 'idle' && e.saved
            ? 'bg-success-soft/40'
            : 'bg-canvas',
      )}
      aria-labelledby={`${panelId}-title`}
      data-testid={`hifz-block-${student.id}-TILAWAT`}
    >
      <button
        type="button"
        className="flex min-h-11 w-full items-center gap-3 px-3 py-2 text-start"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={panelId}
        disabled={!canWrite}
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <span id={`${panelId}-title`} className="font-semibold">
            {t('tilawatTitle')}
          </span>
          <span className="text-muted-foreground truncate text-sm">{summary}</span>
        </span>
        {canWrite && (
          <ChevronDownIcon
            aria-hidden
            className={cn('size-5 shrink-0 transition-transform', open && 'rotate-180')}
          />
        )}
      </button>
      <StatusLine entry={e} invalidText={t('statusTilawatInvalid')} />
      {e.status.kind === 'conflict' && (
        <TilawatConflict
          theirs={e.status.theirs}
          onMine={() => void controller.keepMine(student.id, 'TILAWAT')}
          onTheirs={() => controller.keepTheirs(student.id, 'TILAWAT')}
        />
      )}
      {editing && (
        <div id={panelId} className="flex flex-col gap-3 border-t px-3 py-3">
          <ToggleField
            id={`${panelId}-on`}
            checked={has}
            onChange={(on) => {
              const start = tilawatStart(student);
              set(
                on
                  ? {
                      paraFrom: start.paraFrom,
                      pageFrom: start.pageFrom,
                      paraTo: start.paraTo,
                      pageTo: start.pageTo,
                    }
                  : { paraFrom: null, pageFrom: null, paraTo: null, pageTo: null },
              );
            }}
            label={t('tilawatOn')}
            hint={t('tilawatOnHint')}
          />
          {has && (
            <div className="grid grid-cols-2 gap-2">
              <Stepper
                label={`${t('from')}: ${tCommon('para')}`}
                value={f.paraFrom}
                min={1}
                max={HIFZ_PARAS}
                onChange={(n) => set({ paraFrom: n, paraTo: Math.max(n, f.paraTo ?? n) })}
                testId={`${panelId}-para-from`}
              />
              <PageStepper
                label={`${t('from')}: ${tCommon('page')}`}
                value={f.pageFrom}
                allowWhole
                onChange={(n) => set({ pageFrom: n })}
                testId={`${panelId}-page-from`}
              />
              <Stepper
                label={`${t('to')}: ${tCommon('para')}`}
                value={f.paraTo}
                min={1}
                max={HIFZ_PARAS}
                onChange={(n) => set({ paraTo: n, paraFrom: Math.min(n, f.paraFrom ?? n) })}
                testId={`${panelId}-para-to`}
              />
              <PageStepper
                label={`${t('to')}: ${tCommon('page')}`}
                value={f.pageTo}
                allowWhole
                onChange={(n) => set({ pageTo: n })}
                testId={`${panelId}-page-to`}
              />
            </div>
          )}
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground text-xs font-medium">{tCommon('remark')}</span>
            <textarea
              className="border-input bg-card min-h-11 rounded-md border px-3 py-2 text-base"
              rows={2}
              maxLength={300}
              value={f.remark}
              onChange={(ev) => set({ remark: ev.target.value })}
              data-testid={`${panelId}-remark`}
            />
          </label>
          {e.saved && (
            <p className="text-muted-foreground text-xs">
              {t('recordedBy', { name: displayUserName(e.saved.recordedBy, locale) })} ·{' '}
              {formatTime(e.saved.updatedAt, locale)}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function TilawatConflict({
  theirs,
  onMine,
  onTheirs,
}: {
  theirs: HifzTilawatView | null;
  onMine: () => void;
  onTheirs: () => void;
}) {
  const t = useTranslations('hifz.entry');
  const locale = useLocale() as Locale;
  const text = useTilawatText();
  return (
    <div className="bg-destructive-soft/60 flex flex-col gap-2 px-3 py-3" role="alert">
      {theirs && (
        <p className="text-sm">
          {t('conflictTilawat', {
            name: displayUserName(theirs.recordedBy, locale),
            time: formatTime(theirs.updatedAt, locale),
            text: text(theirs) ?? t('tilawatNone'),
          })}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" className="min-h-11" onClick={onMine}>
          {t('keepMine')}
        </Button>
        <Button size="sm" variant="outline" className="min-h-11" onClick={onTheirs}>
          {t('keepTheirs')}
        </Button>
      </div>
    </div>
  );
}
