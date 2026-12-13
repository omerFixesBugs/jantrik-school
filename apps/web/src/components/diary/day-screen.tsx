'use client';

import {
  DIARY_BODY_MAX,
  DIARY_KINDS,
  DIARY_MAX_IMAGES,
  DIARY_REASON_MAX,
  DIARY_REASON_MIN,
  addDays,
  diaryDueRange,
  diaryLength,
  formatCount,
  formatDate,
  formatTime,
  type DiaryDay,
  type DiaryEntryView,
  type DiaryKind,
  type IsoDate,
} from '@jantrik/shared';
import {
  CalendarRangeIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloudOffIcon,
  SendIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useId, useState } from 'react';
import { DateInput } from '@/components/date-input';
import { Pill } from '@/components/kit/pill';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { Button, ButtonLink } from '@/components/ui/button';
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
import type { DiaryDayController, DiaryEntryState } from '@/lib/diary/day-controller';
import { useDiaryDayController } from '@/lib/diary/use-day';
import { useHijri, useLabel } from '@/lib/hooks';
import { displayUserName } from '@/lib/names';
import { cn } from '@/lib/utils';
import { usePhotoQueue } from '@/lib/diary/photo-queue';
import {
  DiaryPhotoEditor,
  DiaryPhotos,
  staffPhotoPath,
  useCopyPhotos,
  usePhotoSender,
} from './photos';
import { CheckLink } from './check-marks';
import { SmsLink } from './sms-link';
import { useDiaryDay } from './queries';
import {
  DiaryLoadError,
  EntryText,
  editorOf,
  sectionText,
  useByline,
  useDueText,
  useKindWord,
  useNonWorkingText,
  useSubjectText,
} from './text';

const ERROR_CODES = [
  'EMPTY',
  'TOO_LONG',
  'DUE_NOT_ALLOWED',
  'DUE_OUT_OF_RANGE',
  'READ_ONLY',
  'FUTURE_DATE',
  'OUTSIDE_YEAR',
  'EDIT_WINDOW_CLOSED',
  'NOT_ASSIGNED',
  'SECTION_INACTIVE',
  'SUBJECT_INACTIVE',
  'SECTION_NOT_CURRENT',
] as const;
type ErrorCode = (typeof ERROR_CODES)[number] | 'other';

const errorCode = (error: unknown): ErrorCode => {
  const code = error instanceof ApiError ? error.code : typeof error === 'string' ? error : null;
  return (ERROR_CODES as readonly string[]).includes(code ?? '') ? (code as ErrorCode) : 'other';
};

/** A refusal's words, with this institute's words for a section and a subject (labels). */
function useErrorText() {
  const t = useTranslations('diary.day');
  const tCommon = useTranslations('diary.common');
  const label = useLabel();
  const section = label('section', 'Section', { inText: true });
  const subject = label('subject', tCommon('subject'), { inText: true });
  return (error: unknown) => t(`errors.${errorCode(error)}`, { section, subject });
}

/** `/diary?section=&date=`: one section's day, loaded fresh each time it opens. */
export function DiaryDayScreen({
  sectionId,
  date,
  onDate,
}: {
  sectionId: string;
  date: IsoDate | undefined;
  onDate: (date: IsoDate | null) => void;
}) {
  const t = useTranslations('diary.day');
  const label = useLabel();
  const q = useDiaryDay(sectionId, date);
  const back = (
    <ButtonLink href="/diary" variant="ghost" size="sm" className="min-h-11 w-fit">
      <ChevronLeftIcon aria-hidden className="rtl:rotate-180" />
      {t('allSections', { section: label('section', 'Section', { inText: true }) })}
    </ButtonLink>
  );
  if (q.isError) {
    return (
      <div className="flex flex-col gap-3">
        {back}
        <DiaryLoadError onRetry={() => void q.refetch()} />
      </div>
    );
  }
  // Built from the load it waited for, never from a snapshot in the cache.
  if (q.isPending || !q.isFetchedAfterMount) {
    return (
      <div className="flex flex-col gap-3">
        {back}
        <Skeleton className="rounded-card h-72" />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4" data-testid="diary-day">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {back}
        <ButtonLink
          href={`/diary/week?section=${sectionId}`}
          variant="outline"
          size="sm"
          className="min-h-11"
        >
          <CalendarRangeIcon aria-hidden />
          {t('week')}
        </ButtonLink>
      </div>
      {/* A new day starts a new controller from the server's state. */}
      <DayBody
        key={`${q.data.section.id}:${q.data.date}`}
        day={q.data}
        onDate={(d) => onDate(d === q.data.today ? null : d)}
        sectionWord={label('section', 'Section', { inText: true })}
      />
    </div>
  );
}

function DayBody({
  day,
  onDate,
  sectionWord,
}: {
  day: DiaryDay;
  onDate: (date: IsoDate) => void;
  sectionWord: string;
}) {
  const t = useTranslations('diary.day');
  const tCommon = useTranslations('diary.common');
  const locale = useLocale() as Locale;
  const hijriOf = useHijri();
  const nonWorking = useNonWorkingText();
  const subjectText = useSubjectText();
  const { controller, unsent } = useDiaryDayController(day);
  const [withdrawing, setWithdrawing] = useState<DiaryEntryView | null>(null);
  // The page's photo uploads, whichever card chose them (DI-1, HW-17).
  usePhotoSender(
    useCallback((changed: DiaryEntryView[]) => controller.photosChanged(changed), [controller]),
    useCallback((entryId: string) => controller.imagesOf(entryId), [controller]),
  );
  const pairs = controller.pairs();
  const mine = new Set(pairs.map((p) => p.subjectId ?? ''));
  const entries = controller.dayEntries();
  const others = entries.filter((e) => e.status === 'LIVE' && !mine.has(e.subject?.id ?? ''));
  const withdrawn = entries.filter((e) => e.status === 'WITHDRAWN');
  const prev = addDays(day.date, -1);
  const next = addDays(day.date, 1);
  const hijri = hijriOf(day.date);
  const off = nonWorking(day.nonWorkingDay);
  return (
    <>
      <h2 className="text-xl font-semibold" data-testid="diary-day-section">
        {sectionText(day.section, locale)}
      </h2>
      <nav className="flex items-center justify-between gap-2" aria-label={tCommon('dayNav')}>
        <Button
          variant="outline"
          size="icon"
          className="size-11"
          aria-label={tCommon('prevDay')}
          disabled={prev < day.year.start}
          onClick={() => onDate(prev)}
          data-testid="diary-prev-day"
        >
          <ChevronLeftIcon aria-hidden className="rtl:rotate-180" />
        </Button>
        <p className="flex min-w-0 flex-col items-center text-center" aria-live="polite">
          <span className="font-semibold" data-testid="diary-day-date">
            {day.date === day.today ? `${tCommon('today')} · ` : ''}
            {formatDate(day.date, locale, 'full')}
          </span>
          {hijri && <span className="text-muted-foreground text-xs">{hijri}</span>}
        </p>
        <Button
          variant="outline"
          size="icon"
          className="size-11"
          aria-label={tCommon('nextDay')}
          disabled={next > day.today}
          onClick={() => onDate(next)}
          data-testid="diary-next-day"
        >
          <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
        </Button>
      </nav>
      {off && <p className="bg-muted rounded-xl px-4 py-3 text-sm">{off}</p>}
      {day.readOnly && (
        <p className="bg-muted rounded-xl px-4 py-3 text-sm" role="status">
          {day.readOnly === 'SECTION_INACTIVE'
            ? t('readOnlySection', { section: sectionWord })
            : t('readOnlyWindow')}
        </p>
      )}
      {day.lateEdit && (
        <p className="bg-warning-soft rounded-xl px-4 py-3 text-sm" role="status">
          {t('lateEdit')}
        </p>
      )}
      {unsent > 0 && (
        <div
          className="border-warning/40 bg-warning-soft flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3 text-sm"
          data-testid="diary-unsent"
          role="status"
        >
          <CloudOffIcon aria-hidden className="text-warning size-5 shrink-0" />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="font-medium">
              {t('unsent', { count: formatCount(unsent, locale) })}
            </span>
            {/* Never sent by itself: a half-typed sentence waits for its Save (HW-29). */}
            {controller.statusCount('draft') > 0 && <span>{t('unsentDrafts')}</span>}
          </span>
          {/* Sends again what was saved and could not be sent; never a draft. */}
          {controller.statusCount('retrying') > 0 && (
            <Button
              size="sm"
              variant="outline"
              className="min-h-11"
              onClick={() => void controller.retryAll()}
              data-testid="diary-send-now"
            >
              <SendIcon aria-hidden />
              {t('sendNow')}
            </Button>
          )}
        </div>
      )}
      <Problems controller={controller} />

      {pairs.length > 0 ? (
        <section className="flex flex-col gap-3" aria-labelledby="diary-yours">
          <h3 id="diary-yours" className="text-muted-foreground text-sm font-semibold">
            {t('yours')}
          </h3>
          <ul className="flex flex-col gap-3">
            {pairs.map((p) => (
              <PairCard
                key={p.subjectId ?? 'general'}
                controller={controller}
                subjectId={p.subjectId}
                startOpen={pairs.length === 1}
                onWithdraw={setWithdrawing}
              />
            ))}
          </ul>
        </section>
      ) : (
        !day.readOnly && <p className="text-muted-foreground text-sm">{t('nothingYours')}</p>
      )}

      {others.length > 0 && (
        <section className="flex flex-col gap-2" aria-labelledby="diary-others">
          <h3 id="diary-others" className="text-muted-foreground text-sm font-semibold">
            {t('others')}
          </h3>
          <ul className="bg-card rounded-card flex flex-col divide-y border">
            {others.map((e) => (
              <ReadOnlyEntry key={e.id} entry={e} heading={subjectText(e.subject)} />
            ))}
          </ul>
        </section>
      )}

      {withdrawn.length > 0 && (
        <section className="flex flex-col gap-2" aria-labelledby="diary-withdrawn">
          <h3 id="diary-withdrawn" className="text-muted-foreground text-sm font-semibold">
            {t('withdrawnTitle')}
          </h3>
          <ul className="bg-card rounded-card flex flex-col divide-y border">
            {withdrawn.map((e) => (
              <ReadOnlyEntry key={e.id} entry={e} heading={subjectText(e.subject)} />
            ))}
          </ul>
        </section>
      )}

      {withdrawing && (
        <WithdrawDialog
          entry={withdrawing}
          controller={controller}
          onClose={() => setWithdrawing(null)}
        />
      )}
    </>
  );
}

/** Another person's entry (or a withdrawn one), read only. */
function ReadOnlyEntry({ entry, heading }: { entry: DiaryEntryView; heading: string }) {
  const tCommon = useTranslations('diary.common');
  const locale = useLocale() as Locale;
  const kindWord = useKindWord();
  const dueText = useDueText();
  const byline = useByline();
  const editor = editorOf(entry);
  const out = entry.status === 'WITHDRAWN';
  return (
    <li className="flex flex-col gap-1 px-4 py-3" data-testid="diary-read-entry">
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold">{heading}</span>
        <Pill tone={entry.kind === 'HOMEWORK' ? 'accent' : 'info'}>{kindWord(entry.kind)}</Pill>
        {out && <Pill tone="destructive">{tCommon('withdrawn')}</Pill>}
      </p>
      <EntryText body={entry.body} className={cn(out && 'text-muted-foreground line-through')} />
      {entry.dueOn && !out && <p className="text-sm font-medium">{dueText(entry.dueOn)}</p>}
      <DiaryPhotos images={entry.images} pathOf={staffPhotoPath(entry.id)} />
      <CheckLink entry={entry} />
      <SmsLink entry={entry} />
      <p className="text-muted-foreground text-xs">
        {byline(
          displayUserName(entry.author, locale),
          entry.editedAt,
          editor && displayUserName(editor, locale),
        )}
      </p>
      {entry.withdrawn && (
        <p className="text-muted-foreground text-xs" data-testid="diary-withdrawn-reason">
          {tCommon('withdrawnBy', {
            name: displayUserName(entry.withdrawn.by, locale),
            reason: entry.withdrawn.reason,
          })}
        </p>
      )}
    </li>
  );
}

/** One subject (or the general note) this person writes: both kinds, a card each opens. */
function PairCard({
  controller,
  subjectId,
  startOpen,
  onWithdraw,
}: {
  controller: DiaryDayController;
  subjectId: string | null;
  startOpen: boolean;
  onWithdraw: (entry: DiaryEntryView) => void;
}) {
  const t = useTranslations('diary.day');
  const locale = useLocale() as Locale;
  const kindWord = useKindWord();
  const subjectText = useSubjectText();
  const day = controller.day;
  const sectionId = day.section.id;
  const states = DIARY_KINDS.map((k) => controller.entry(sectionId, subjectId, k));
  const pending = states.find((s) => s.status.kind !== 'idle');
  const tPhotos = useTranslations('diary.photos');
  const savedIds = new Set(states.flatMap((s) => (s.saved ? [s.saved.id] : [])));
  const photosWaiting = usePhotoQueue().items.filter((p) => savedIds.has(p.entryId)).length;
  const [open, setOpen] = useState(startOpen || Boolean(pending));
  const [kind, setKind] = useState<DiaryKind>(pending?.kind ?? 'HOMEWORK');
  const panelId = useId();
  const subject = subjectId ? day.subjects.find((s) => s.id === subjectId) : null;
  const name = subjectText(subject ?? null);
  return (
    <li
      className="bg-card rounded-card shadow-card flex flex-col border"
      data-testid="diary-pair"
      data-subject={subjectId ?? 'general'}
    >
      <button
        type="button"
        className="flex min-h-14 items-center gap-3 px-4 py-3 text-start"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
      >
        {/* The name on its own line, what was posted and what waits below it: a long status never
            squeezes the name on a phone. */}
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="font-semibold">{name}</span>
          {(states.some((s) => s.saved) ||
            (pending && pending.status.kind !== 'sending') ||
            photosWaiting > 0) && (
            <span className="flex flex-wrap gap-1">
              {states.map((s) =>
                s.saved ? (
                  <Pill key={s.kind} tone="success">
                    <CheckIcon aria-hidden className="size-3" />
                    {kindWord(s.kind)}
                  </Pill>
                ) : null,
              )}
              {pending && pending.status.kind !== 'sending' && (
                <Pill tone="warning">{t(`status.${statusKey(pending)}`)}</Pill>
              )}
              {photosWaiting > 0 && (
                <Pill tone="warning">
                  {tPhotos('pending', { count: formatCount(photosWaiting, locale) })}
                </Pill>
              )}
            </span>
          )}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn('size-5 shrink-0 transition-transform', open && 'rotate-180')}
        />
      </button>
      {open && (
        <div id={panelId} className="flex flex-col gap-3 border-t px-4 py-4">
          <SegmentedControl
            label={t('kind')}
            value={kind}
            onChange={setKind}
            options={DIARY_KINDS.map((k) => ({ value: k, label: kindWord(k) }))}
            testId="diary-kind"
          />
          <Composer
            key={kind}
            controller={controller}
            subjectId={subjectId}
            kind={kind}
            label={`${name}: ${kindWord(kind)}`}
            onWithdraw={onWithdraw}
            locale={locale}
          />
        </div>
      )}
    </li>
  );
}

const statusKey = (s: DiaryEntryState): 'draft' | 'sending' | 'retrying' | 'conflict' | 'error' =>
  s.status.kind === 'idle' ? 'draft' : s.status.kind;

function Composer({
  controller,
  subjectId,
  kind,
  label,
  onWithdraw,
  locale,
}: {
  controller: DiaryDayController;
  subjectId: string | null;
  kind: DiaryKind;
  label: string;
  onWithdraw: (entry: DiaryEntryView) => void;
  locale: Locale;
}) {
  const t = useTranslations('diary.day');
  const errorText = useErrorText();
  const byline = useByline();
  const sectionWord = useLabel()('section', 'Section', { inText: true });
  const day = controller.day;
  const sectionId = day.section.id;
  const e = controller.entry(sectionId, subjectId, kind);
  const id = useId();
  const siblings = day.siblings.filter((s) =>
    subjectId === null ? s.general : s.subjectIds.includes(subjectId),
  );
  const [alsoTo, setAlsoTo] = useState<string[]>([]);
  const [picking, setPicking] = useState(false);
  const tPhotos = useTranslations('diary.photos');
  const photosChanged = useCallback(
    (entries: DiaryEntryView[]) => controller.photosChanged(entries),
    [controller],
  );
  const copyPhotos = useCopyPhotos(photosChanged);
  // The ticked sections' copies of this entry (live, the same text): photos follow the text there.
  // An entry someone wrote differently there keeps its own photos (the server checks it too).
  const copyTo = useCallback(() => {
    const source = controller.entry(sectionId, subjectId, kind).saved;
    if (source?.status !== 'LIVE') return [];
    return alsoTo.flatMap((sid) => {
      const saved = controller.entry(sid, subjectId, kind).saved;
      return saved?.status === 'LIVE' && saved.body === source.body ? [saved.id] : [];
    });
  }, [alsoTo, controller, sectionId, subjectId, kind]);
  const save = async () => {
    await controller.save({ sectionId, subjectId }, kind, alsoTo);
    const saved = controller.entry(sectionId, subjectId, kind).saved;
    if (saved?.status === 'LIVE' && saved.images.length > 0) await copyPhotos(saved.id, copyTo());
  };
  const edit = (patch: { body?: string; dueOn?: IsoDate | null }) =>
    controller.edit(sectionId, subjectId, kind, patch);
  const range = diaryDueRange(day.date);
  const tomorrow = addDays(day.date, 1);
  // Characters as the server counts them (an emoji is one).
  const length = diaryLength(e.form.body.trim());
  const status = e.status;
  return (
    <div className="flex flex-col gap-3" data-testid="diary-composer" data-kind={kind}>
      <label htmlFor={`${id}-body`} className="sr-only">
        {label}
      </label>
      <textarea
        id={`${id}-body`}
        dir="auto"
        rows={4}
        maxLength={DIARY_BODY_MAX}
        className="border-input bg-card focus-visible:border-ring focus-visible:ring-ring min-h-28 rounded-md border px-3 py-2 text-base outline-none focus-visible:ring-3"
        placeholder={t('placeholder')}
        value={e.form.body}
        onChange={(ev) => edit({ body: ev.target.value })}
        data-testid="diary-body"
      />
      <p
        className={cn(
          'text-muted-foreground -mt-2 text-end text-xs tabular-nums',
          length > DIARY_BODY_MAX && 'text-destructive',
        )}
      >
        {t('count', {
          count: formatCount(length, locale),
          max: formatCount(DIARY_BODY_MAX, locale),
        })}
      </p>
      {kind === 'HOMEWORK' && (
        <fieldset className="flex flex-col gap-2">
          <legend className="text-muted-foreground mb-1 text-sm">{t('due')}</legend>
          <div className="flex flex-wrap gap-2" data-testid="diary-due">
            {(
              [
                [null, t('dueNone')],
                [day.nextWorkingDay, `${t('dueNext')} (${formatDate(day.nextWorkingDay, locale)})`],
                ...(tomorrow !== day.nextWorkingDay
                  ? ([[tomorrow, t('dueTomorrow')]] as const)
                  : []),
              ] as const
            ).map(([value, text]) => (
              <Button
                key={value ?? 'none'}
                type="button"
                size="sm"
                variant={e.form.dueOn === value && !picking ? 'default' : 'outline'}
                className="min-h-11 min-w-11"
                aria-pressed={e.form.dueOn === value && !picking}
                onClick={() => {
                  setPicking(false);
                  edit({ dueOn: value });
                }}
              >
                {text}
              </Button>
            ))}
            <Button
              type="button"
              size="sm"
              variant={
                picking ||
                (e.form.dueOn !== null &&
                  e.form.dueOn !== day.nextWorkingDay &&
                  e.form.dueOn !== tomorrow)
                  ? 'default'
                  : 'outline'
              }
              className="min-h-11 min-w-11"
              onClick={() => setPicking(true)}
            >
              {t('duePick')}
            </Button>
          </div>
          {(picking ||
            (e.form.dueOn !== null &&
              e.form.dueOn !== day.nextWorkingDay &&
              e.form.dueOn !== tomorrow)) && (
            <label className="flex flex-col gap-1 text-sm" htmlFor={`${id}-due`}>
              {t('dueDate')}
              <DateInput
                id={`${id}-due`}
                value={e.form.dueOn ?? ''}
                min={range.from}
                max={range.to}
                onValueChange={(v) => edit({ dueOn: v || null })}
              />
            </label>
          )}
        </fieldset>
      )}
      {e.saved?.status === 'LIVE' ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="text-muted-foreground mb-1 text-sm">{tPhotos('title')}</legend>
          <DiaryPhotoEditor
            entry={e.saved}
            copyTo={copyTo}
            onChanged={photosChanged}
            disabled={day.readOnly !== null}
          />
        </fieldset>
      ) : (
        <p className="text-muted-foreground text-sm">
          {tPhotos('afterPost', { max: formatCount(DIARY_MAX_IMAGES, locale) })}
        </p>
      )}
      {e.saved && <CheckLink entry={e.saved} />}
      {e.saved && <SmsLink entry={e.saved} />}
      {siblings.length > 0 && (
        <fieldset className="flex flex-col gap-1" data-testid="diary-also">
          <legend className="text-muted-foreground mb-1 text-sm">
            {t('alsoPostTo', { section: sectionWord })}
          </legend>
          {siblings.map((s) => {
            const posted = (s.posted[subjectId ?? 'general'] ?? []).includes(kind);
            return (
              <label key={s.section.id} className="flex min-h-11 items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  className="size-5"
                  checked={alsoTo.includes(s.section.id)}
                  onChange={(ev) =>
                    setAlsoTo((v) =>
                      ev.target.checked
                        ? [...v, s.section.id]
                        : v.filter((x) => x !== s.section.id),
                    )
                  }
                />
                <span>{sectionText(s.section, locale)}</span>
                {posted && <span className="text-muted-foreground">({t('alreadyPosted')})</span>}
              </label>
            );
          })}
        </fieldset>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <p
          className="text-muted-foreground min-w-0 flex-1 text-sm"
          role="status"
          data-testid="diary-status"
          data-status={status.kind}
        >
          {status.kind === 'idle'
            ? e.saved
              ? e.savedAt
                ? t('status.saved', { time: formatTime(new Date(e.savedAt), locale) })
                : t('posted')
              : t('notPosted')
            : status.kind === 'error'
              ? errorText(status.error)
              : t(`status.${status.kind}`)}
        </p>
        {e.saved && (
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="min-h-11"
            disabled={day.readOnly !== null}
            onClick={() => onWithdraw(e.saved!)}
            data-testid="diary-withdraw"
          >
            {t('withdraw')}
          </Button>
        )}
        <Button
          type="button"
          className="min-h-11"
          disabled={status.kind === 'sending' || status.kind === 'idle'}
          onClick={() => void save()}
          data-testid="diary-save"
        >
          <SendIcon aria-hidden />
          {t('save')}
        </Button>
      </div>
      {e.saved?.editedAt && (
        <p className="text-muted-foreground text-xs">
          {byline(
            displayUserName(e.saved.author, locale),
            e.saved.editedAt,
            editorOf(e.saved) && displayUserName(editorOf(e.saved)!, locale),
          )}
        </p>
      )}
    </div>
  );
}

/** Conflicts and refusals (any section of the day): each kept until settled or dropped. */
function Problems({ controller }: { controller: DiaryDayController }) {
  const t = useTranslations('diary.day');
  const errorText = useErrorText();
  const locale = useLocale() as Locale;
  const kindWord = useKindWord();
  const subjectText = useSubjectText();
  const items = controller.problems();
  if (items.length === 0) return null;
  const day = controller.day;
  return (
    <section
      className="border-destructive/40 bg-destructive-soft flex flex-col gap-2 rounded-xl border px-4 py-3"
      aria-labelledby="diary-problems"
      data-testid="diary-problems"
    >
      <h3 id="diary-problems" className="flex items-center gap-2 text-sm font-semibold">
        <TriangleAlertIcon aria-hidden className="text-destructive size-4" />
        {t('problems')}
      </h3>
      <ul className="flex flex-col divide-y">
        {items.map((e) => {
          const section =
            e.sectionId === day.section.id
              ? day.section
              : day.siblings.find((s) => s.section.id === e.sectionId)?.section;
          const subject = e.subjectId
            ? (day.subjects.find((s) => s.id === e.subjectId) ?? null)
            : null;
          const what = [
            section ? sectionText(section, locale) : null,
            e.subjectId && !subject ? null : subjectText(subject),
            kindWord(e.kind),
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <li
              key={`${e.sectionId}:${e.subjectId}:${e.kind}`}
              className="flex flex-col gap-2 py-2 text-sm"
              data-testid="diary-problem"
            >
              <span className="font-medium">{what}</span>
              {e.status.kind === 'conflict' ? (
                <>
                  <span>
                    {e.status.theirs
                      ? t('conflict', {
                          who: displayUserName(e.status.theirs.savedBy, locale),
                          time: formatTime(e.status.theirs.updatedAt, locale),
                          theirs: e.status.theirs.body,
                        })
                      : t('conflictGone')}
                  </span>
                  <span className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      className="min-h-11"
                      onClick={() => void controller.keepMine(e.sectionId, e.subjectId, e.kind)}
                    >
                      {t('keepMine')}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="min-h-11"
                      onClick={() => controller.keepTheirs(e.sectionId, e.subjectId, e.kind)}
                    >
                      {t('keepTheirs')}
                    </Button>
                  </span>
                </>
              ) : (
                <span className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1">
                    {errorText(e.status.kind === 'error' ? e.status.error : null)}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    className="min-h-11"
                    onClick={() => controller.keepTheirs(e.sectionId, e.subjectId, e.kind)}
                  >
                    {t('discard')}
                  </Button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function WithdrawDialog({
  entry,
  controller,
  onClose,
}: {
  entry: DiaryEntryView;
  controller: DiaryDayController;
  onClose: () => void;
}) {
  const t = useTranslations('diary.day');
  const errorText = useErrorText();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = reason.trim();
  // Characters as the server counts them: two emoji are two, too short.
  const ok = diaryLength(trimmed) >= DIARY_REASON_MIN && diaryLength(trimmed) <= DIARY_REASON_MAX;
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await controller.withdraw(entry, trimmed);
      onClose();
    } catch (e) {
      setError(t('withdrawFailed', { reason: errorText(e) }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="diary-withdraw-dialog">
        <DialogHeader>
          <DialogTitle>{t('withdrawTitle')}</DialogTitle>
          <DialogDescription>{t('withdrawText')}</DialogDescription>
        </DialogHeader>
        <EntryText body={entry.body} className="bg-muted rounded-md px-3 py-2 text-sm" />
        <label className="flex flex-col gap-1 text-sm">
          {t('reason')}
          <textarea
            className="border-input bg-card min-h-11 rounded-md border px-3 py-2 text-base"
            rows={2}
            maxLength={DIARY_REASON_MAX}
            value={reason}
            onChange={(ev) => setReason(ev.target.value)}
            data-testid="diary-withdraw-reason"
          />
          <span className="text-muted-foreground text-xs">{t('reasonHint')}</span>
        </label>
        {error && (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" className="min-h-11" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            variant="destructive"
            className="min-h-11"
            disabled={!ok || busy}
            onClick={() => void submit()}
            data-testid="diary-withdraw-confirm"
          >
            {t('withdrawConfirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
