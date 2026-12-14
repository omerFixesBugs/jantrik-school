'use client';

import {
  formatCount,
  formatDate,
  LONG_ABSENCE_DAYS,
  toBanglaDigits,
  typicalExamMarks,
  yearProgress,
  type AttentionItem,
  type MeContext,
  type StudentsSummary,
} from '@jantrik/shared';
import {
  BellRingIcon,
  ChevronRightIcon,
  ClipboardListIcon,
  MessageSquareWarningIcon,
  PhoneCallIcon,
  SparklesIcon,
  TrendingDownIcon,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Panel } from '@/components/dashboard/attendance-overview';
import { Donut } from '@/components/story-charts';
import type { Locale } from '@/i18n/config';
import { useLabel } from '@/lib/hooks';
import { bnGenitive, displayName } from '@/lib/names';
import { cn } from '@/lib/utils';

// Students by class sits below the first screen and renders when near it (Deferred): the bar
// chart's code loads then, not with the page (the donut shares story-charts with the KPI tiles).
const BarList = dynamic(() => import('@/components/charts').then((m) => m.BarList), { ssr: false });

/*
 * The principal's dashboard (docs/design.md → Dashboards): what needs them first, where the year
 * stands, who the students are (the hero: hero.tsx; today in one line: insight.tsx). The numbers
 * come from the reports the page already loads; @jantrik/shared decides what to say
 * (dashboardInsight, attentionItems), this file says it. The page loads these panels on their own
 * (overview-parts.ts), with the first requests for their data, so other roles carry none of them.
 */

// ───────────────────────────── Needs attention ─────────────────────────────

const ATTENTION_ICON = {
  longAbsence: PhoneCallIcon,
  heldSms: MessageSquareWarningIcon,
  notTaken: ClipboardListIcon,
  belowTarget: TrendingDownIcon,
  setup: SparklesIcon,
} as const;

/** What needs the principal first, most urgent first; a calm line when all is well. */
export function AttentionCard({
  items,
  sectionName,
  setupStep,
  target,
}: {
  items: AttentionItem[];
  sectionName: (id: string) => string;
  setupStep: { title: string; href: string } | null;
  target: number;
}) {
  const t = useTranslations('dashboard');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const f = (n: number) => formatCount(n, locale);
  const section = label('section', 'Section', { inText: true });
  const row = (item: AttentionItem): { text: ReactNode; detail?: string; href: string } | null => {
    switch (item.kind) {
      case 'longAbsence':
        return {
          text: t('attLongAbsence', {
            count: f(item.students.length),
            days: f(LONG_ABSENCE_DAYS),
          }),
          href: '/attendance/today',
        };
      case 'heldSms':
        return { text: t('attHeldSms', { count: f(item.count) }), href: '#held-sms' };
      case 'notTaken':
        return {
          text: t('attNotTaken', {
            count: f(item.sectionIds.length),
            section,
            sectionOf: locale === 'bn' ? bnGenitive(section) : section,
          }),
          detail: item.sectionIds.slice(0, 3).map(sectionName).join(', '),
          href: '/attendance/today',
        };
      case 'belowTarget':
        return {
          text: t('attBelowTarget', {
            count: f(item.sections.length),
            section,
            target: f(target),
          }),
          detail: item.sections
            .slice(0, 3)
            .map((s) => `${sectionName(s.sectionId)} ${f(Math.round(s.percent))}%`)
            .join(', '),
          href: '/attendance/register',
        };
      case 'setup':
        return setupStep
          ? { text: t('attSetup', { step: setupStep.title }), href: setupStep.href }
          : null;
    }
  };
  const rows = items.flatMap((item) => {
    const r = row(item);
    return r ? [{ item, ...r }] : [];
  });
  return (
    <Panel testId="attention" title={t('attentionTitle')}>
      {rows.length === 0 ? (
        <p className="text-muted-foreground flex items-center gap-2 text-sm">
          <BellRingIcon aria-hidden className="size-4" />
          {t('attentionNone')}
        </p>
      ) : (
        <ul className="-my-1 flex flex-col">
          {rows.map(({ item, text, detail, href }) => {
            const Icon = ATTENTION_ICON[item.kind];
            const tone =
              item.severity >= 3
                ? 'bg-destructive-soft text-destructive'
                : item.severity === 2
                  ? 'bg-warning-soft text-warning'
                  : 'bg-primary-soft text-primary-ink';
            return (
              <li key={item.kind}>
                <Link
                  href={href}
                  data-testid={`attention-${item.kind}`}
                  className="hover:bg-muted/60 focus-visible:ring-ring -mx-2 flex min-h-(--control-h) items-center gap-3 rounded-xl px-2 py-2 outline-none focus-visible:ring-2"
                >
                  <span
                    className={cn(
                      'flex size-9 shrink-0 items-center justify-center rounded-xl',
                      tone,
                    )}
                  >
                    <Icon aria-hidden className="size-4.5" />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="text-sm font-medium">{text}</span>
                    {detail && (
                      <span className="text-muted-foreground truncate text-xs">{detail}</span>
                    )}
                  </span>
                  <ChevronRightIcon
                    aria-hidden
                    className="text-muted-foreground size-4 shrink-0 rtl:rotate-180"
                  />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

// ───────────────────────────── Students by class ─────────────────────────────

export function StudentsByClass({ summary }: { summary: StudentsSummary }) {
  const t = useTranslations('dashboard');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const f = (n: number) => formatCount(n, locale);
  const student = label('student', 'Student', { inText: true });
  const classLevel = label('class_level', 'Class', { inText: true });
  const items = summary.byClass
    .filter((c) => c.count > 0)
    .map((c) => ({
      key: c.classLevel.id,
      label: displayName(c.classLevel.nameBn, c.classLevel.nameEn, locale),
      value: c.count,
      display: t('byClassCount', { count: f(c.count) }),
    }));
  const total = items.reduce((sum, i) => sum + i.value, 0);
  const title = t('byClassTitle', { student, classLevel });
  return (
    <Panel testId="students-by-class" title={title}>
      {total === 0 ? (
        <p className="text-muted-foreground text-sm">{t('byClassNone', { student })}</p>
      ) : items.length > 5 ? (
        // Many classes: a bar each (in class order), never a fold into "other".
        <BarList
          title={title}
          max={Math.max(...items.map((i) => i.value))}
          items={items.map((i) => ({ ...i, value: i.value }))}
        />
      ) : (
        <Donut
          items={items}
          title={title}
          total={{ display: f(total), label: t('byClassTotal') }}
          formatShare={(share) => `${f(Math.round(share * 100))}%`}
          formatOther={(n) => t('byClassCount', { count: f(n) })}
        />
      )}
    </Panel>
  );
}

// ───────────────────────────── The term timeline ─────────────────────────────

/**
 * Where the academic year stands: start to end, today, how far through, and the exams an
 * institute of this type usually holds (hollow, "usually in June": the exams module will place
 * the real ones).
 */
export function TermTimeline({ context }: { context: MeContext }) {
  const t = useTranslations('dashboard');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const f = (n: number) => formatCount(n, locale);
  const year = context.academicYear;
  const yearLabel = label('academic_year', 'Academic Year');
  if (!year) {
    return (
      <Panel testId="term-timeline" title={yearLabel}>
        <p className="text-muted-foreground text-sm">{t('yearNone', { label: yearLabel })}</p>
      </Panel>
    );
  }
  const progress = yearProgress(year.startDate, year.endDate, context.today);
  const marks = typicalExamMarks(context.tenant.instituteType.key, year.startDate, year.endDate);
  const month = (date: string) =>
    new Intl.DateTimeFormat(locale === 'bn' ? 'bn-BD' : 'en-GB', {
      month: 'long',
      timeZone: 'UTC',
    }).format(new Date(`${date}T00:00:00Z`));
  return (
    <Panel
      testId="term-timeline"
      title={`${yearLabel} ${locale === 'bn' ? toBanglaDigits(year.name) : year.name}`}
      aside={
        <span className="text-muted-foreground text-sm">
          {t('yearDaysLeft', { count: f(progress.daysLeft), n: progress.daysLeft })}
        </span>
      }
    >
      <p className="font-numeric flex flex-wrap items-baseline gap-x-2">
        <span className="text-3xl leading-none font-light">{f(Math.round(progress.percent))}%</span>
        <span className="text-muted-foreground text-sm">
          {t('yearWeek', { week: f(progress.week), weeks: f(progress.weeks) })}
        </span>
      </p>
      <div className="relative mt-2 mb-1 h-2.5">
        <div
          role="progressbar"
          aria-label={t('yearProgressLabel', { label: yearLabel })}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress.percent)}
          aria-valuetext={t('yearProgressText', {
            percent: f(Math.round(progress.percent)),
            week: f(progress.week),
            weeks: f(progress.weeks),
          })}
          className="bg-muted absolute inset-0 overflow-hidden rounded-full"
        >
          <div
            className="bg-primary h-full rounded-full"
            style={{ width: `${progress.percent}%` }}
          />
        </div>
        {/* Today: a ring on the track, the word under it. */}
        <span
          aria-hidden
          className="bg-card border-primary absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px]"
          style={{ left: `${progress.percent}%` }}
        />
        {/* The usual exams: hollow markers on the track (named in the list under it). */}
        {marks.map((m) => (
          <span
            key={m.key}
            aria-hidden
            className="bg-card border-input absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-dashed"
            style={{ left: `${m.percent}%` }}
          />
        ))}
      </div>
      <div className="text-muted-foreground flex justify-between text-xs">
        <span>{formatDate(year.startDate, locale, 'medium')}</span>
        <span>{formatDate(year.endDate, locale, 'medium')}</span>
      </div>
      {marks.length > 0 && (
        // A wrapping list, so long names never run into each other on a phone.
        <ul className="flex flex-wrap gap-x-5 gap-y-1.5 border-t pt-3 text-sm">
          {marks.map((m) => (
            <li key={m.key} className="flex items-center gap-2">
              <span
                aria-hidden
                className="border-input size-3 shrink-0 rounded-full border-2 border-dashed"
              />
              <span className="font-medium">{t(`exam_${m.key}`)}</span>
              <span className="text-muted-foreground">
                {t('examUsually', { month: month(m.date) })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
