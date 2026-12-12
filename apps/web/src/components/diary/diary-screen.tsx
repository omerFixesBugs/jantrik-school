'use client';

import {
  DIARY_GENERAL,
  DIARY_KINDS,
  formatCount,
  formatDate,
  isIsoDate,
  type DiarySectionsResponse,
} from '@jantrik/shared';
import {
  CalendarRangeIcon,
  CheckIcon,
  ChevronRightIcon,
  CloudOffIcon,
  LayoutListIcon,
  NotebookPenIcon,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Pill } from '@/components/kit/pill';
import { ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { listDiaryDrafts } from '@/lib/diary/drafts';
import { useLabel, useMeContext } from '@/lib/hooks';
import { DiaryDayScreen } from './day-screen';
import { useDiarySections } from './queries';
import { DiaryLoadError, sectionText, useKindWord, useSubjectText } from './text';

/**
 * `/diary`: today's sections (each with what this person writes there and what was posted today);
 * `?section=&date=` opens a section's day. The choice lives in the URL, so a reload or a shared
 * link opens the same day.
 */
export function DiaryScreen() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const section = params.get('section');
  const rawDate = params.get('date');
  const date = rawDate && isIsoDate(rawDate) ? rawDate : undefined;
  if (section) {
    return (
      <DiaryDayScreen
        sectionId={section}
        date={date}
        onDate={(d) =>
          router.replace(
            `${pathname}?${new URLSearchParams({ section, ...(d ? { date: d } : {}) })}`,
            { scroll: false },
          )
        }
      />
    );
  }
  return <SectionList />;
}

function SectionList() {
  const t = useTranslations('diary.list');
  const tCommon = useTranslations('diary.common');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const { data: context } = useMeContext();
  const q = useDiarySections();
  const admin = Boolean(context?.roles.some((r) => r === 'OWNER' || r === 'ADMIN'));
  if (q.isPending) return <Skeleton className="rounded-card h-40" />;
  if (q.isError) return <DiaryLoadError onRetry={() => void q.refetch()} />;
  const data = q.data;
  return (
    <div className="flex flex-col gap-4" data-testid="diary">
      {admin && (
        <ButtonLink href="/diary/overview" variant="outline" className="min-h-11 w-fit">
          <LayoutListIcon aria-hidden />
          {t('overview')}
        </ButtonLink>
      )}
      <Drafts data={data} />
      {data.sections.length === 0 ? (
        <div
          className="bg-card rounded-card flex flex-col items-center gap-2 border px-6 py-10 text-center"
          data-testid="diary-no-sections"
        >
          <span className="bg-primary-soft text-primary-ink flex size-12 items-center justify-center rounded-xl">
            <NotebookPenIcon aria-hidden className="size-6" />
          </span>
          <p className="font-medium">
            {t('noSections', { section: label('section', 'Section', { inText: true }) })}
          </p>
          <p className="text-muted-foreground max-w-md text-sm">
            {t('noSectionsHint', {
              section: label('section', 'Section', { inText: true }),
              subject: label('subject', tCommon('subject'), { inText: true }),
            })}
          </p>
        </div>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2" data-testid="diary-sections">
          {data.sections.map((x) => (
            <SectionCard key={x.section.id} entry={x} locale={locale} />
          ))}
        </ul>
      )}
    </div>
  );
}

function SectionCard({
  entry,
  locale,
}: {
  entry: DiarySectionsResponse['sections'][number];
  locale: Locale;
}) {
  const t = useTranslations('diary.list');
  const kindWord = useKindWord();
  const subjectText = useSubjectText();
  const pairs = [
    ...(entry.general ? [{ key: DIARY_GENERAL, subject: null }] : []),
    ...entry.subjects.map((s) => ({ key: s.id, subject: s })),
  ];
  const postedPairs = pairs.filter((p) => (entry.posted[p.key] ?? []).length > 0);
  const href = `/diary?section=${entry.section.id}`;
  return (
    <li
      className="bg-card rounded-card shadow-card flex flex-col border"
      data-testid="diary-section"
      data-section={entry.section.id}
    >
      <Link href={href} className="flex min-h-14 items-center gap-3 px-4 py-3">
        <span className="min-w-0 flex-1 text-lg font-semibold">
          {sectionText(entry.section, locale)}
        </span>
        <ChevronRightIcon aria-hidden className="size-5 rtl:rotate-180" />
      </Link>
      <div className="flex flex-col gap-2 border-t px-4 py-3">
        <p className="text-muted-foreground text-sm">
          {postedPairs.length > 0 ? t('postedToday') : t('nothingToday')}
        </p>
        {postedPairs.length > 0 && (
          <ul className="flex flex-wrap gap-1.5">
            {postedPairs.map((p) => (
              <li key={p.key}>
                <Pill tone="success">
                  <CheckIcon aria-hidden className="size-3" />
                  {subjectText(p.subject)}:{' '}
                  {DIARY_KINDS.filter((k) => entry.posted[p.key]!.includes(k))
                    .map(kindWord)
                    .join(', ')}
                </Pill>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex flex-wrap gap-2 border-t px-4 py-3">
        <ButtonLink href={href} size="sm" className="min-h-11">
          {pairs.length > 0 ? t('write') : t('nothingToWrite')}
        </ButtonLink>
        <ButtonLink
          href={`/diary/week?section=${entry.section.id}`}
          size="sm"
          variant="outline"
          className="min-h-11"
        >
          <CalendarRangeIcon aria-hidden />
          {t('week')}
        </ButtonLink>
      </div>
    </li>
  );
}

/**
 * Days with entries still on this phone, a link to each: a day sends the saved ones (their answer
 * lost) when it opens; the others wait for their Save.
 */
function Drafts({ data }: { data: DiarySectionsResponse }) {
  const t = useTranslations('diary.list');
  const locale = useLocale() as Locale;
  const { session } = useAuth();
  if (typeof window === 'undefined' || !session?.tenant) return null;
  const drafts = listDiaryDrafts(session.user.id, session.tenant.id);
  if (drafts.length === 0) return null;
  const days = new Map<string, number>();
  for (const d of drafts) {
    const key = `${d.sectionId}|${d.date}`;
    days.set(key, (days.get(key) ?? 0) + 1);
  }
  return (
    <ul className="flex flex-col gap-2" data-testid="diary-drafts">
      {[...days].map(([key, count]) => {
        const [sectionId, date] = key.split('|') as [string, string];
        const section = data.sections.find((x) => x.section.id === sectionId)?.section;
        return (
          <li key={key}>
            <Link
              href={`/diary?${new URLSearchParams({ section: sectionId, date })}`}
              className="border-warning/40 bg-warning-soft flex min-h-11 items-center gap-3 rounded-xl border px-4 py-3 text-sm"
            >
              <CloudOffIcon aria-hidden className="text-warning size-5 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="font-medium">
                  {section ? `${sectionText(section, locale)} · ` : ''}
                  {formatDate(date, locale)}
                </span>
                <span className="block">{t('drafts', { count: formatCount(count, locale) })}</span>
              </span>
              <ChevronRightIcon aria-hidden className="size-4 rtl:rotate-180" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
