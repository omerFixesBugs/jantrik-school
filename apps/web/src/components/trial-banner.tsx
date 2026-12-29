'use client';

import { dateToDb, formatCount, formatDate, type TrialStatus } from '@jantrik/shared';
import { useQuery } from '@tanstack/react-query';
import { ChevronRightIcon, HourglassIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { cn } from '@/lib/utils';

/** The last week of a trial (and after it) is a warning; before that, information. */
const WARN_DAYS = 7;

/** GET /plan/trial (OWNER/ADMIN): self-serve or not, and the trial's last day and days left. */
export function useTrial(enabled = true) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: ['plan-trial', session?.tenant?.id],
    queryFn: () => client.api<TrialStatus>('/plan/trial'),
    enabled: enabled && Boolean(session?.tenant),
    staleTime: 10 * 60_000,
  });
}

/**
 * For owners and admins while the institute is in its trial (phase 2 item 1, P2-1.3): the days
 * left to the trial's last day, in the institute's calendar. No price and no pay button (billing is
 * not built); it links to the plan page. Nothing without a trial end date.
 *
 * A self-serve institute's (self-serve step 4b, SS-4b.5) is its owners' alone, and asks them to
 * choose their plan on /billing (self-serve step 5a, SS-5a.12). Platform-created institutes' admins
 * keep seeing it, linking to /plan, as before.
 */
export function TrialBanner({
  owner,
  link = true,
  className = 'mb-4',
}: {
  /** The person is an owner of the institute. */
  owner: boolean;
  link?: boolean;
  className?: string;
}) {
  const t = useTranslations('plan.trial');
  const locale = useLocale() as Locale;
  const q = useTrial();
  const trial = q.data?.trial;
  const selfServe = q.data?.selfServe ?? false;
  if (!trial || (selfServe && !owner)) return null;
  const date = formatDate(dateToDb(trial.endsOn), locale, 'medium');
  const warn = trial.daysLeft <= WARN_DAYS;
  const title =
    trial.daysLeft > 0
      ? t('daysLeft', { days: formatCount(trial.daysLeft, locale), n: trial.daysLeft })
      : trial.daysLeft === 0
        ? t('lastDay')
        : t('ended', { date });
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border px-4 py-3',
        warn ? 'border-warning/40 bg-warning-soft' : 'border-primary/30 bg-primary-soft',
        className,
      )}
      role="status"
      data-testid="trial-banner"
    >
      <HourglassIcon
        aria-hidden
        className={cn('size-5 shrink-0', warn ? 'text-warning' : 'text-primary-ink')}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium">{title}</span>
        <span className="text-muted-foreground text-sm">
          {trial.daysLeft >= 0
            ? t('endsOn', { date })
            : selfServe
              ? t('endedTextSelfServe')
              : t('endedText')}
        </span>
      </div>
      {link && (
        <Link
          href={selfServe ? '/billing' : '/plan'}
          className="text-primary-ink inline-flex min-h-(--control-h) items-center gap-1 text-sm font-medium underline-offset-4 hover:underline"
        >
          {selfServe ? t('choosePlan') : t('seePlan')}
          <ChevronRightIcon aria-hidden className="size-4" />
        </Link>
      )}
    </div>
  );
}
