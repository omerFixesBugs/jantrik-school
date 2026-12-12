'use client';

import { useQuery } from '@tanstack/react-query';
import { formatCount, formatDate, type ExamsSummary } from '@jantrik/shared';
import { BookOpenCheckIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { KpiTile } from '@/components/dashboard/kpi';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';

/**
 * The staff dashboard's exams tile: the exam whose marks are being entered, its sheets locked of
 * all (and the caller's own), or the next exam. Below the first screen: the page loads it on its own.
 */
export function ExamsTile() {
  const t = useTranslations('dashboard');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const summary = useQuery({
    queryKey: ['exams', session?.tenant?.id, '/exams/summary'],
    queryFn: () => client.api<ExamsSummary>('/exams/summary'),
  });
  const s = summary.data;
  const f = (n: number) => formatCount(n, locale);
  const examName = (e: { nameBn: string; nameEn: string }) =>
    locale === 'bn' ? e.nameBn : e.nameEn;
  const current = s?.current;
  const next = s?.upcoming[0];
  return (
    <KpiTile
      testId="module-card-exams"
      label={current ? t('examsMarks') : t('upcomingExam')}
      icon={BookOpenCheckIcon}
      href={current ? `/exams/${current.id}` : '/exams'}
      loading={summary.isPending}
      failed={summary.isError && !summary.data}
      value={
        current ? (
          f(current.sheets.locked)
        ) : next ? (
          <span className="text-2xl">{examName(next)}</span>
        ) : null
      }
      suffix={current && current.sheets.total > 0 ? `/ ${f(current.sheets.total)}` : undefined}
      hint={
        s &&
        (current
          ? [
              t('examsLocked', { exam: examName(current) }),
              current.sheets.submitted > 0 &&
                t('examsWaiting', { count: f(current.sheets.submitted) }),
              s.myPendingSheets > 0 && t('examsMine', { count: f(s.myPendingSheets) }),
            ]
              .filter(Boolean)
              .join(' · ')
          : next
            ? t('examsStarts', { date: formatDate(next.startsOn, locale) })
            : t('upcomingExamHint'))
      }
    />
  );
}
