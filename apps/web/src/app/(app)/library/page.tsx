'use client';

import {
  formatCount,
  formatDate,
  formatTime,
  type IsoDate,
  type LibraryActivity,
  type LibraryMostBorrowed,
  type LibrarySummary,
} from '@jantrik/shared';
import {
  AlarmClockIcon,
  ArrowDownToLineIcon,
  ArrowUpFromLineIcon,
  BookOpenIcon,
  SearchIcon,
  Settings2Icon,
  TagIcon,
  UsersIcon,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { SectionCard, TextField } from '@/components/form-kit';
import {
  LibraryNotice,
  MemberLink,
  Stat,
  useLibraryAccess,
  useLibraryError,
  useLibraryQuery,
} from '@/components/library/kit';
import { PageGate } from '@/components/page-gate';
import { ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';

/**
 * The library's home (phase 2 item 4, P2-4.10): for OWNER/ADMIN and keepers the counts, the desk's
 * quick actions, the latest issues and returns and the most borrowed titles; for every other staff
 * member the way to the catalogue.
 */
export default function LibraryHomePage() {
  return (
    <PageGate page="library">
      <Home />
    </PageGate>
  );
}

function Home() {
  const t = useTranslations('library.home');
  const access = useLibraryAccess();
  if (access.isPending) return <Skeleton className="h-96 rounded-xl" />;
  if (!access.data?.circulate) {
    return (
      <div className="bg-card flex flex-col items-start gap-3 rounded-xl border p-6 shadow-xs">
        <p className="text-muted-foreground max-w-prose">{t('readerText')}</p>
        <ButtonLink href="/library/catalogue" data-testid="library-catalogue">
          <SearchIcon aria-hidden />
          {t('catalogue')}
        </ButtonLink>
      </div>
    );
  }
  return <Desk manage={access.data.manage} />;
}

function Desk({ manage }: { manage: boolean }) {
  const t = useTranslations('library.home');
  const tc = useTranslations('library.common');
  const describe = useLibraryError();
  const summary = useLibraryQuery<LibrarySummary>('/library/summary');
  const s = summary.data;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap gap-2">
        <ButtonLink href="/library/issue" data-testid="library-issue">
          <ArrowUpFromLineIcon aria-hidden />
          {t('issue')}
        </ButtonLink>
        <ButtonLink variant="outline" href="/library/return" data-testid="library-return">
          <ArrowDownToLineIcon aria-hidden />
          {t('return')}
        </ButtonLink>
        <ButtonLink variant="outline" href="/library/catalogue" data-testid="library-catalogue">
          <BookOpenIcon aria-hidden />
          {t('catalogue')}
        </ButtonLink>
        <ButtonLink variant="outline" href="/library/members">
          <UsersIcon aria-hidden />
          {t('members')}
        </ButtonLink>
        <ButtonLink variant="outline" href="/library/overdue" data-testid="library-overdue">
          <AlarmClockIcon aria-hidden />
          {t('overdue')}
        </ButtonLink>
        <ButtonLink variant="outline" href="/library/labels?recent=1">
          <TagIcon aria-hidden />
          {t('labels')}
        </ButtonLink>
        {manage && (
          <ButtonLink variant="outline" href="/library/settings" data-testid="library-settings">
            <Settings2Icon aria-hidden />
            {t('settings')}
          </ButtonLink>
        )}
      </div>

      {summary.isError ? (
        <LibraryNotice>{describe(summary.error)}</LibraryNotice>
      ) : !s ? (
        <Skeleton className="h-40 rounded-xl" />
      ) : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="library-counts">
          <Stat label={t('titles')} value={s.titles} testId="count-titles" />
          <Stat label={t('copies')} value={s.copies} testId="count-copies" />
          <Stat
            label={tc('state.AVAILABLE')}
            value={s.byState.AVAILABLE}
            testId="count-available"
          />
          <Stat label={tc('state.ON_LOAN')} value={s.byState.ON_LOAN} testId="count-on-loan" />
          <Stat
            label={t('overdueCount')}
            value={s.overdue}
            tone="destructive"
            href="/library/overdue"
            testId="count-overdue"
          />
          <Stat label={t('dueToday')} value={s.dueToday} tone="warning" testId="count-due-today" />
          <Stat label={tc('state.DAMAGED')} value={s.byState.DAMAGED} tone="warning" />
          <Stat label={tc('state.LOST')} value={s.byState.LOST} tone="destructive" />
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        <SectionCard id="library-recent" title={t('recent')}>
          {!s ? (
            <Skeleton className="h-32" />
          ) : s.recent.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t('noRecent')}</p>
          ) : (
            <ul className="flex flex-col divide-y" data-testid="recent-list">
              {s.recent.map((a) => (
                <Activity key={`${a.kind}-${a.loanId}`} a={a} />
              ))}
            </ul>
          )}
        </SectionCard>
        {s && <MostBorrowed today={s.today} />}
      </div>
    </div>
  );
}

function Activity({ a }: { a: LibraryActivity }) {
  const t = useTranslations('library.home');
  const locale = useLocale() as Locale;
  return (
    <li className="flex flex-col gap-0.5 py-2">
      <span className="text-sm">
        <span className="font-medium">{t(`activity.${a.kind}`)}</span>
        {' · '}
        <MemberLink member={a.member} />
      </span>
      <span className="text-muted-foreground text-sm break-words">
        {a.title} · <span className="font-mono">{a.accessionNo}</span> ·{' '}
        {formatDate(a.at, locale, 'medium')} {formatTime(a.at, locale)}
      </span>
    </li>
  );
}

function MostBorrowed({ today }: { today: IsoDate }) {
  const t = useTranslations('library.home');
  const locale = useLocale() as Locale;
  const describe = useLibraryError();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const most = useLibraryQuery<LibraryMostBorrowed>(`/library/most-borrowed?${params}`);
  return (
    <SectionCard id="library-most" title={t('mostBorrowed')} hint={t('mostBorrowedHint')}>
      <div className="flex flex-wrap gap-3">
        <TextField
          id="most-from"
          label={t('from')}
          type="date"
          value={from}
          onChange={setFrom}
          max={to || today}
        />
        <TextField
          id="most-to"
          label={t('to')}
          type="date"
          value={to}
          onChange={setTo}
          min={from || undefined}
          max={today}
        />
      </div>
      {most.isError ? (
        <LibraryNotice>{describe(most.error)}</LibraryNotice>
      ) : !most.data ? (
        <Skeleton className="h-24" />
      ) : (
        <>
          <p className="text-muted-foreground text-sm">
            {t('range', {
              from: formatDate(most.data.from, locale, 'medium'),
              to: formatDate(most.data.to, locale, 'medium'),
            })}
          </p>
          {most.data.rows.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t('noLoans')}</p>
          ) : (
            <ol className="flex flex-col divide-y">
              {most.data.rows.map((r) => (
                <li key={r.title.id} className="flex items-baseline justify-between gap-3 py-2">
                  <span className="min-w-0 break-words">
                    {r.title.title}
                    {r.title.authors && (
                      <span className="text-muted-foreground text-sm"> · {r.title.authors}</span>
                    )}
                  </span>
                  <span className="text-sm tabular-nums">
                    {t('loans', { count: formatCount(r.loans, locale) })}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </SectionCard>
  );
}
