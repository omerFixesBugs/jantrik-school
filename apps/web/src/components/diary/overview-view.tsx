'use client';

import { addDays, formatCount, formatDate, isIsoDate, type IsoDate } from '@jantrik/shared';
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, MinusIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Pill } from '@/components/kit/pill';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useLabel, useMeContext } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { EveningSmsCard } from './evening-sms-card';
import { useDiaryOverview } from './queries';
import {
  DiaryLoadError,
  sectionText,
  useKindWord,
  useNonWorkingText,
  useSubjectText,
} from './text';

/**
 * `/diary/overview?date=` (OWNER/ADMIN, HW-18): which classes got nothing on a day: per section,
 * its subject teachers' subjects and what each got, its general note, any other subject posted.
 */
export function DiaryOverviewView() {
  const t = useTranslations('diary.overview');
  const tCommon = useTranslations('diary.common');
  const tDay = useTranslations('diary.day');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const kindWord = useKindWord();
  const subjectText = useSubjectText();
  const nonWorking = useNonWorkingText();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const raw = params.get('date');
  const date = raw && isIsoDate(raw) ? raw : undefined;
  const q = useDiaryOverview(date);
  // Subject teachers are set on the exams' setup (module EXAMS).
  const exams = Boolean(useMeContext().data?.modules.includes('EXAMS'));
  const go = (d: IsoDate | null) =>
    router.replace(d ? `${pathname}?date=${d}` : pathname, { scroll: false });
  const sectionWord = label('section', 'Section', { inText: true });
  const subjectWord = label('subject', tCommon('subject'), { inText: true });
  const back = (
    <ButtonLink href="/diary" variant="ghost" size="sm" className="min-h-11 w-fit">
      <ChevronLeftIcon aria-hidden className="rtl:rotate-180" />
      {tDay('allSections', { section: sectionWord })}
    </ButtonLink>
  );
  if (q.isPending) {
    return (
      <div className="flex flex-col gap-3">
        {back}
        <Skeleton className="rounded-card h-72" />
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
  const o = q.data;
  const prev = addDays(o.date, -1);
  const next = addDays(o.date, 1);
  const empty = o.sections.filter(
    (s) => s.general.length === 0 && s.subjects.every((x) => x.posted.length === 0),
  );
  const off = nonWorking(o.nonWorkingDay);
  return (
    <div className="flex flex-col gap-4" data-testid="diary-overview">
      {back}
      <nav className="flex items-center justify-between gap-2" aria-label={tCommon('dayNav')}>
        <Button
          variant="outline"
          size="icon"
          className="size-11"
          aria-label={tCommon('prevDay')}
          onClick={() => go(prev)}
        >
          <ChevronLeftIcon aria-hidden className="rtl:rotate-180" />
        </Button>
        <p className="text-center font-semibold" aria-live="polite">
          {o.date === o.today ? `${tCommon('today')} · ` : ''}
          {formatDate(o.date, locale, 'full')}
        </p>
        <Button
          variant="outline"
          size="icon"
          className="size-11"
          aria-label={tCommon('nextDay')}
          disabled={next > o.today}
          onClick={() => go(next === o.today ? null : next)}
        >
          <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
        </Button>
      </nav>
      <p className="text-muted-foreground text-sm">
        {t('intro', { section: sectionWord, subject: subjectWord })}
      </p>
      {off && <p className="bg-muted rounded-xl px-4 py-3 text-sm">{off}</p>}
      {o.sections.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('noSections', { section: sectionWord })}</p>
      ) : (
        <p className="font-medium" data-testid="diary-overview-summary">
          {t('summary', {
            missing: formatCount(empty.length, locale),
            total: formatCount(o.sections.length, locale),
          })}
        </p>
      )}
      <ul className="grid gap-3 md:grid-cols-2">
        {o.sections.map((s) => {
          const nothing = empty.includes(s);
          return (
            <li
              key={s.section.id}
              className={cn(
                'bg-card rounded-card flex flex-col border',
                nothing && 'border-warning/60',
              )}
              data-testid="diary-overview-section"
              data-empty={nothing}
            >
              <Link
                href={`/diary?section=${s.section.id}${o.date === o.today ? '' : `&date=${o.date}`}`}
                className="flex min-h-12 items-center gap-2 px-4 py-3"
              >
                <span className="min-w-0 flex-1 font-semibold">
                  {sectionText(s.section, locale)}
                </span>
                {nothing && <Pill tone="warning">{t('nothing')}</Pill>}
                <ChevronRightIcon aria-hidden className="size-4 rtl:rotate-180" />
              </Link>
              <ul className="flex flex-col divide-y border-t text-sm">
                <Row
                  name={tCommon('general')}
                  kinds={s.general.map(kindWord)}
                  missing={t('missing')}
                />
                {s.subjects.map((x) => (
                  <Row
                    key={x.subject.id}
                    name={subjectText(x.subject)}
                    note={x.assigned ? null : t('unassigned', { subject: subjectWord })}
                    kinds={x.posted.map(kindWord)}
                    missing={t('missing')}
                  />
                ))}
              </ul>
              {!s.hasSubjectTeachers && (
                <p className="text-muted-foreground flex flex-wrap items-center gap-2 border-t px-4 py-3 text-xs">
                  {t('noSubjectTeachers', { subject: subjectWord, section: sectionWord })}
                  {exams && (
                    <Link
                      href="/exams/setup?tab=teachers"
                      className="text-link underline-offset-4 hover:underline"
                    >
                      {t('setupLink', { subject: subjectWord })}
                    </Link>
                  )}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <EveningSmsCard />
    </div>
  );
}

function Row({
  name,
  note,
  kinds,
  missing,
}: {
  name: string;
  note?: string | null;
  kinds: string[];
  missing: string;
}) {
  return (
    <li className="flex min-h-11 items-center gap-2 px-4 py-2">
      {kinds.length > 0 ? (
        <CheckIcon aria-hidden className="text-success size-4 shrink-0" />
      ) : (
        <MinusIcon aria-hidden className="text-muted-foreground size-4 shrink-0" />
      )}
      <span className="min-w-0 flex-1">
        {name}
        {note && <span className="text-muted-foreground"> ({note})</span>}
      </span>
      <span className={kinds.length > 0 ? 'font-medium' : 'text-muted-foreground'}>
        {kinds.length > 0 ? kinds.join(', ') : missing}
      </span>
    </li>
  );
}
