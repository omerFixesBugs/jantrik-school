'use client';

import {
  DIARY_WEEK_DAYS,
  addDays,
  formatDate,
  isIsoDate,
  type DiaryWeek,
  type IsoDate,
} from '@jantrik/shared';
import { ChevronLeftIcon, ChevronRightIcon, NotebookPenIcon, PrinterIcon } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Pill } from '@/components/kit/pill';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useLabel } from '@/lib/hooks';
import { displayUserName } from '@/lib/names';
import { useDiaryWeek } from './queries';
import {
  DiaryLoadError,
  EntryText,
  SubjectName,
  editorOf,
  sectionText,
  useByline,
  useDueText,
  useKindWord,
  useNonWorkingText,
} from './text';

/**
 * `/diary/week?section=&from=`: a section's seven days for its staff, by day and subject,
 * withdrawn entries struck through with the reason; printed on A4 portrait without them (HW-19).
 */
export function DiaryWeekView() {
  const t = useTranslations('diary.week');
  const tCommon = useTranslations('diary.common');
  const tDay = useTranslations('diary.day');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const sectionId = params.get('section') ?? '';
  const raw = params.get('from');
  const from = raw && isIsoDate(raw) ? raw : undefined;
  const q = useDiaryWeek(sectionId, from);
  const go = (f: IsoDate | null) =>
    router.replace(
      `${pathname}?${new URLSearchParams({ section: sectionId, ...(f ? { from: f } : {}) })}`,
      { scroll: false },
    );
  const back = (
    <ButtonLink href="/diary" variant="ghost" size="sm" className="min-h-11 w-fit print:hidden">
      <ChevronLeftIcon aria-hidden className="rtl:rotate-180" />
      {tDay('allSections', { section: label('section', 'Section', { inText: true }) })}
    </ButtonLink>
  );
  if (!sectionId) return back;
  if (q.isPending) {
    return (
      <div className="flex flex-col gap-3">
        {back}
        <Skeleton className="rounded-card h-96" />
      </div>
    );
  }
  if (q.isError) {
    return (
      <div className="flex flex-col gap-3">
        {back}
        <DiaryLoadError onRetry={() => void q.refetch()} />
      </div>
    );
  }
  const week = q.data;
  const prev = addDays(week.from, -DIARY_WEEK_DAYS);
  const next = addDays(week.from, DIARY_WEEK_DAYS);
  const defaultFrom = addDays(week.today, -(DIARY_WEEK_DAYS - 1));
  return (
    <div className="flex flex-col gap-4" data-testid="diary-week">
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        {back}
        <div className="flex flex-wrap gap-2">
          <ButtonLink
            href={`/diary?section=${sectionId}`}
            variant="outline"
            size="sm"
            className="min-h-11"
          >
            <NotebookPenIcon aria-hidden />
            {t('write')}
          </ButtonLink>
          <Button
            size="sm"
            className="min-h-11"
            onClick={() => window.print()}
            data-testid="diary-print"
          >
            <PrinterIcon aria-hidden />
            {t('print')}
          </Button>
        </div>
      </div>
      <nav
        className="flex items-center justify-between gap-2 print:hidden"
        aria-label={tCommon('weekNav')}
      >
        <Button
          variant="outline"
          size="icon"
          className="size-11"
          aria-label={tCommon('prevWeek')}
          onClick={() => go(prev)}
        >
          <ChevronLeftIcon aria-hidden className="rtl:rotate-180" />
        </Button>
        <p className="text-center font-semibold" aria-live="polite">
          {t('range', {
            from: formatDate(week.from, locale),
            to: formatDate(week.to, locale),
          })}
        </p>
        <Button
          variant="outline"
          size="icon"
          className="size-11"
          aria-label={tCommon('nextWeek')}
          disabled={next > week.today}
          onClick={() => go(next >= defaultFrom ? null : next)}
        >
          <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
        </Button>
      </nav>
      <WeekSheet week={week} locale={locale} />
    </div>
  );
}

function WeekSheet({ week, locale }: { week: DiaryWeek; locale: Locale }) {
  const t = useTranslations('diary.week');
  const tCommon = useTranslations('diary.common');
  const byline = useByline();
  const kindWord = useKindWord();
  const dueText = useDueText();
  const nonWorking = useNonWorkingText();
  const i = week.institute;
  const institute = (locale === 'bn' ? (i.nameBn ?? i.nameEn) : (i.nameEn ?? i.nameBn)) ?? i.name;
  return (
    <article
      className="diary-print print-area bg-card rounded-card flex flex-col gap-4 border p-4 sm:p-6 print:rounded-none print:border-0 print:p-0"
      data-testid="diary-week-sheet"
    >
      <header className="flex flex-col gap-0.5 text-center">
        <p className="text-lg font-semibold">{institute}</p>
        <p className="font-medium">
          {sectionText(week.section, locale)} · {t('title')}
        </p>
        <p className="text-muted-foreground text-sm print:text-black">
          {t('range', { from: formatDate(week.from, locale), to: formatDate(week.to, locale) })}
        </p>
      </header>
      {week.days.map((d) => {
        const off = nonWorking(d.nonWorkingDay);
        const live = d.entries.filter((e) => e.status === 'LIVE');
        return (
          <section key={d.date} className="diary-print-day flex flex-col gap-2 border-t pt-3">
            <h3 className="flex flex-wrap items-baseline gap-2 font-semibold">
              {formatDate(d.date, locale, 'full')}
              {off && <span className="text-muted-foreground text-sm font-normal">{off}</span>}
            </h3>
            {d.entries.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t('nothing')}</p>
            ) : (
              <ul className="flex flex-col gap-3">
                {d.entries.map((e) => {
                  const out = e.status === 'WITHDRAWN';
                  return (
                    <li
                      key={e.id}
                      className={out ? 'text-muted-foreground print:hidden' : undefined}
                      data-testid="diary-week-entry"
                    >
                      <p className="flex flex-wrap items-center gap-2 text-sm">
                        <SubjectName subject={e.subject} />
                        <Pill tone={e.kind === 'HOMEWORK' ? 'accent' : 'info'}>
                          {kindWord(e.kind)}
                        </Pill>
                        {out && <Pill tone="destructive">{tCommon('withdrawn')}</Pill>}
                      </p>
                      <EntryText body={e.body} className={out ? 'line-through' : undefined} />
                      {e.dueOn && !out && <p className="text-sm font-medium">{dueText(e.dueOn)}</p>}
                      <p className="text-muted-foreground text-xs print:text-black">
                        {byline(
                          displayUserName(e.author, locale),
                          e.editedAt,
                          editorOf(e) && displayUserName(editorOf(e)!, locale),
                        )}
                      </p>
                      {e.withdrawn && (
                        <p className="text-xs">
                          {tCommon('withdrawnBy', {
                            name: displayUserName(e.withdrawn.by, locale),
                            reason: e.withdrawn.reason,
                          })}
                        </p>
                      )}
                    </li>
                  );
                })}
                {live.length === 0 && (
                  <li className="hidden text-sm print:block">{t('nothing')}</li>
                )}
              </ul>
            )}
          </section>
        );
      })}
      <p className="text-muted-foreground text-end text-xs print:text-black">
        {t('printedOn', { date: formatDate(week.today, locale) })}
      </p>
    </article>
  );
}
