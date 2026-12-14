'use client';

import {
  DIARY_GUARDIAN_DAYS,
  addDays,
  formatCount,
  formatDate,
  isIsoDate,
  type ChildDiary,
  type ChildDiaryEntry,
  type IsoDate,
} from '@jantrik/shared';
import { ChevronLeftIcon, ChevronRightIcon, NotebookPenIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Pill } from '@/components/kit/pill';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useLabel } from '@/lib/hooks';
import { MarkChip } from './check-marks';
import { childPhotoPath, DiaryPhotos } from './photos';
import { useChildDiary, useGuardianDiaryOn, useMarkChildDiaryRead } from './queries';
import {
  DiaryLoadError,
  EntryText,
  SubjectName,
  sectionText,
  useByline,
  useDueText,
  useKindWord,
  useSubjectText,
} from './text';

/** The entries the page shows: the days' and "due soon". */
const shownIds = (d: ChildDiary): string[] => [
  ...new Set([
    ...d.days.flatMap((day) => day.entries.map((e) => e.id)),
    ...d.dueSoon.map((e) => e.id),
  ]),
];

/**
 * `/children/[id]/diary?to=`: a guardian's view of their child's class diary: seven days ending on
 * a day (today first), "due soon" on top (HW-30). The text is shown as typed.
 */
export function ChildDiaryView({ childId }: { childId: string }) {
  const t = useTranslations('diary.guardian');
  const tCommon = useTranslations('diary.common');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const raw = params.get('to');
  const to = raw && isIsoDate(raw) ? raw : undefined;
  const on = useGuardianDiaryOn();
  const q = useChildDiary(childId, to, on === true);
  // What the page shows leaves the unread count (DI-3c).
  useMarkChildDiaryRead(childId, on === true && q.data ? shownIds(q.data) : null);
  if (on === undefined) return null;
  const go = (d: IsoDate | null) =>
    router.replace(d ? `${pathname}?to=${d}` : pathname, { scroll: false });
  return (
    <div className="flex flex-col gap-4" data-testid="child-diary">
      <Link
        href="/dashboard"
        className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm"
      >
        <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
        {tCommon('back')}
      </Link>
      {!on ? (
        <p
          className="bg-card rounded-card border px-6 py-10 text-center"
          data-testid="child-diary-unavailable"
        >
          {tCommon('unavailable')}
        </p>
      ) : q.isPending ? (
        <Skeleton className="h-96" />
      ) : q.isError ? (
        <DiaryLoadError onRetry={() => void q.refetch()} />
      ) : (
        <>
          <header className="flex flex-col gap-1">
            <h2 className="flex items-center gap-2 text-xl font-semibold">
              <NotebookPenIcon aria-hidden className="text-primary size-5" />
              {t('title')}
            </h2>
            {q.data.section ? (
              <p className="text-muted-foreground text-sm">{sectionText(q.data.section, locale)}</p>
            ) : (
              <p className="text-muted-foreground text-sm">
                {t('noSection', { section: label('section', 'Section', { inText: true }) })}
              </p>
            )}
          </header>
          {q.data.notDone.length > 0 && <NotDone lines={q.data.notDone} locale={locale} />}
          {q.data.dueSoon.length > 0 && (
            <section
              className="border-primary/30 bg-primary-soft flex flex-col gap-2 rounded-xl border px-4 py-3"
              aria-labelledby="child-diary-due"
              data-testid="child-diary-due"
            >
              <h3 id="child-diary-due" className="font-semibold">
                {t('dueSoon')}
              </h3>
              <ul className="flex flex-col divide-y">
                {q.data.dueSoon.map((e) => (
                  <Entry key={e.id} entry={e} locale={locale} childId={childId} compact />
                ))}
              </ul>
            </section>
          )}
          <nav className="flex items-center justify-between gap-2" aria-label={tCommon('weekNav')}>
            <Button
              variant="outline"
              size="icon"
              className="size-11"
              aria-label={tCommon('prevWeek')}
              onClick={() => go(addDays(q.data.from, -1))}
            >
              <ChevronLeftIcon aria-hidden className="rtl:rotate-180" />
            </Button>
            <p className="text-center text-sm font-medium" aria-live="polite">
              {t('week', {
                from: formatDate(q.data.from, locale),
                to: formatDate(q.data.to, locale),
              })}
            </p>
            <Button
              variant="outline"
              size="icon"
              className="size-11"
              aria-label={tCommon('nextWeek')}
              disabled={q.data.to >= q.data.today}
              onClick={() => {
                const next = addDays(q.data.to, DIARY_GUARDIAN_DAYS);
                go(next >= q.data.today ? null : next);
              }}
            >
              <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
            </Button>
          </nav>
          {q.data.days.length === 0 ? (
            <p
              className="bg-card rounded-card text-muted-foreground border px-6 py-10 text-center"
              data-testid="child-diary-empty"
            >
              {t('nothing')}
            </p>
          ) : (
            q.data.days.map((d) => (
              <section
                key={d.date}
                className="bg-card rounded-card shadow-card flex flex-col border"
                data-testid="child-diary-day"
              >
                <h3 className="border-b px-4 py-3 font-semibold">
                  {d.date === q.data.today ? `${tCommon('today')} · ` : ''}
                  {formatDate(d.date, locale, 'full')}
                </h3>
                <ul className="flex flex-col divide-y">
                  {d.entries.map((e) => (
                    <Entry key={e.id} entry={e} locale={locale} childId={childId} />
                  ))}
                </ul>
              </section>
            ))
          )}
        </>
      )}
    </div>
  );
}

function Entry({
  entry,
  locale,
  childId,
  compact = false,
}: {
  entry: ChildDiaryEntry;
  locale: Locale;
  childId: string;
  compact?: boolean;
}) {
  const kindWord = useKindWord();
  const dueText = useDueText();
  const byline = useByline();
  const nameOf = (p: { name: string; nameBn: string | null } | null) =>
    p ? (locale === 'bn' ? (p.nameBn ?? p.name) : p.name) : null;
  const teacher = nameOf(entry.teacher);
  return (
    <li className="flex flex-col gap-1 px-4 py-3" data-testid="child-diary-entry">
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <SubjectName subject={entry.subject} />
        <Pill tone={entry.kind === 'HOMEWORK' ? 'accent' : 'info'}>{kindWord(entry.kind)}</Pill>
      </p>
      <EntryText body={entry.body} className={compact ? 'line-clamp-3' : undefined} />
      {entry.dueOn && <p className="text-sm font-medium">{dueText(entry.dueOn)}</p>}
      <DiaryPhotos images={entry.images} pathOf={childPhotoPath(childId, entry.id)} />
      {entry.check && (
        <p className="flex flex-wrap items-center gap-2 text-sm" data-testid="child-diary-check">
          <MarkChip status={entry.check.status} />
          {entry.check.note && (
            <span dir="auto" className="text-muted-foreground">
              {entry.check.note}
            </span>
          )}
        </p>
      )}
      {(teacher || entry.editedAt) && (
        <p className="text-muted-foreground text-xs" data-testid="child-diary-byline">
          {byline(teacher, entry.editedAt, nameOf(entry.editedBy))}
        </p>
      )}
    </li>
  );
}

/** This month's homework the teacher marked "not done", per subject (DI-2). */
function NotDone({ lines, locale }: { lines: ChildDiary['notDone']; locale: Locale }) {
  const t = useTranslations('diary.check');
  const subjectText = useSubjectText();
  return (
    <section
      className="border-destructive/30 bg-destructive-soft flex flex-col gap-1 rounded-xl border px-4 py-3"
      aria-labelledby="child-diary-not-done"
      data-testid="child-diary-not-done"
    >
      <h3 id="child-diary-not-done" className="font-semibold">
        {t('notDoneTitle')}
      </h3>
      <ul className="flex flex-col text-sm">
        {lines.map((l) => (
          <li key={l.subject?.id ?? 'general'}>
            {t('notDoneLine', {
              subject: subjectText(l.subject),
              count: formatCount(l.count, locale),
            })}
          </li>
        ))}
      </ul>
    </section>
  );
}
