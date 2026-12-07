'use client';

import { formatCount, formatTaka, type BoardYearResponse } from '@jantrik/shared';
import { CheckCircle2Icon, ChevronRightIcon, PencilLineIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { ExamsTabs, LoadError } from '@/components/exams/kit';
import { Pill } from '@/components/kit/pill';
import { InactiveBadge } from '@/components/form-kit';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useBoardQuery } from '@/lib/exam-boards/api';
import { displayName } from '@/lib/names';
import { Arabic, BackLink, BoardLogo, useExamYearText } from './kit';

// An exam year (build program item 7, BR-4 and BR-5): each marhala's list with its markaz, fees,
// candidates and total, and the year's total. The fees are the board's: information only.

export function BoardYearScreen({ yearId }: { yearId: string }) {
  const t = useTranslations('exams.boards');
  const locale = useLocale() as Locale;
  const yearText = useExamYearText();
  const q = useBoardQuery<BoardYearResponse>(`/exam-boards/years/${yearId}`);
  if (q.isPending) return <Skeleton className="h-72" />;
  if (q.isError) return <LoadError error={q.error} onRetry={() => void q.refetch()} />;
  const { board, year, lists, total } = q.data;
  const n = (x: number) => formatCount(x, locale);
  return (
    <div className="flex flex-col gap-(--section-gap)">
      <ExamsTabs />
      <div className="flex flex-col gap-2">
        <BackLink href="/exams/boards">{t('backToBoards')}</BackLink>
        <div className="flex items-center gap-3">
          <BoardLogo board={board} className="size-11 shrink-0" />
          <div className="flex min-w-0 flex-col">
            <h2 className="text-xl font-semibold break-words" data-testid="year-title">
              {yearText(year)}
            </h2>
            <p className="text-muted-foreground text-sm break-words">
              {displayName(board.nameBn, board.nameEn, locale)}
              {board.ilhaqNo && ` · ${t('board.ilhaqNo')}: ${board.ilhaqNo}`}
            </p>
          </div>
        </div>
      </div>
      <section
        className="bg-card rounded-card shadow-card flex flex-col gap-3 border p-(--panel-p)"
        aria-labelledby="year-lists-title"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 id="year-lists-title" className="text-base font-semibold">
            {t('marhala.title')}
          </h3>
          <p className="text-sm" data-testid="year-total">
            {t('yearTotal', {
              count: total.candidateCount,
              n: n(total.candidateCount),
              total: formatTaka(total.totalPaisa, locale),
            })}
          </p>
        </div>
        <p className="text-muted-foreground text-sm">{t('feesInfoOnly')}</p>
        {lists.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('marhala.empty')}</p>
        ) : (
          <ul className="flex flex-col divide-y rounded-lg border">
            {lists.map((l) => (
              <li key={l.marhala.id}>
                <Link
                  href={`/exams/boards/years/${yearId}/${l.marhala.id}`}
                  className="hover:bg-muted flex min-h-11 items-center gap-3 px-3 py-2.5"
                  data-testid="year-list-link"
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-medium break-words">
                        {displayName(l.marhala.nameBn, l.marhala.nameEn, locale)}
                      </span>
                      <Arabic value={l.marhala.nameAr} className="text-muted-foreground text-sm" />
                      <InactiveBadge active={l.marhala.isActive} />
                      {l.finalizedAt ? (
                        <Pill tone="success">
                          <CheckCircle2Icon aria-hidden className="size-3.5" />
                          {t('state.final')}
                        </Pill>
                      ) : (
                        l.candidateCount > 0 && (
                          <Pill tone="warning">
                            <PencilLineIcon aria-hidden className="size-3.5" />
                            {t('state.draft')}
                          </Pill>
                        )
                      )}
                    </span>
                    <span className="text-muted-foreground text-xs break-words">
                      {[
                        l.markazNameBn ? t('markaz.short', { name: l.markazNameBn }) : null,
                        t('perCandidate', { fee: formatTaka(l.totals.perCandidatePaisa, locale) }),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end text-sm">
                    <span className="font-medium">
                      {t('candidates', { count: l.candidateCount, n: n(l.candidateCount) })}
                    </span>
                    <span className="text-muted-foreground">
                      {formatTaka(l.totals.totalPaisa, locale)}
                    </span>
                  </span>
                  <ChevronRightIcon aria-hidden className="size-4 shrink-0 rtl:rotate-180" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
