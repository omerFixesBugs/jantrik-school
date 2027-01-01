'use client';

import {
  SIGNUP_REQUEST_FILTERS,
  formatCount,
  formatDate,
  formatTime,
  type PlatformSignupRequest,
  type PlatformSignupRequestPage,
  type SignupRequestFilter,
  type SignupRequestState,
} from '@jantrik/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, RotateCcwIcon, XIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useState } from 'react';
import { ChoiceChip, SectionCard } from '@/components/form-kit';
import { Pill, type PillTone } from '@/components/kit/pill';
import { usePlatformError } from '@/components/platform/institute-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { platformApi } from '@/lib/platform/platform-api';
import {
  olderTerms,
  signupPhoneLabel,
  signupRequestActions,
  signupRequestName,
  type SignupDecisionAction,
} from '@/lib/platform/signup-requests';

// Opened from a row: deciding loads then, not with the page.
const SignupDecisionDialog = dynamic(
  () => import('@/components/platform/signup-decision-dialog').then((m) => m.SignupDecisionDialog),
  { loading: () => null },
);

const PAGE_SIZE = 25;
const TONE: Record<SignupRequestState, PillTone> = {
  PENDING_APPROVAL: 'warning',
  RECEIVED: 'info',
  USER_READY: 'info',
  INSTITUTE_READY: 'info',
  COMPLETED: 'success',
  REJECTED: 'destructive',
  ABANDONED: 'neutral',
};
const ACTION_ICON = { approve: CheckIcon, reject: XIcon, release: RotateCcwIcon } as const;

/**
 * "Sign-up requests" (self-serve step 6c, docs/plans/self-serve-saas.md → SS-6c.3 to SS-6c.7):
 * the website's sign-ups by state, newest first; waiting ones by default. A waiting request is
 * approved (the institute is made at once, its owner told by SMS) or rejected with a reason kept
 * for Jantrik; a completed one's phone may be granted another trial. The phone shows masked.
 */
export default function PlatformSignupRequestsPage() {
  const t = useTranslations('platformSignups');
  const locale = useLocale() as Locale;
  const explain = usePlatformError();
  const [filter, setFilter] = useState<SignupRequestFilter>('WAITING');
  const [paging, setPaging] = useState({ filter, page: 1 });
  const page = paging.filter === filter ? paging.page : 1;
  const [open, setOpen] = useState<{
    request: PlatformSignupRequest;
    action: SignupDecisionAction;
  } | null>(null);
  const params = new URLSearchParams({
    state: filter,
    page: String(page),
    pageSize: String(PAGE_SIZE),
  });
  const list = useQuery({
    queryKey: ['platform-signup-requests', params.toString()],
    queryFn: () => platformApi<PlatformSignupRequestPage>(`/platform/signup-requests?${params}`),
    placeholderData: keepPreviousData,
  });
  const last = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.pageSize)) : 1;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="font-heading text-2xl font-semibold">{t('title')}</h1>
        <p className="text-muted-foreground max-w-prose">{t('hint')}</p>
      </div>
      <SectionCard id="signup-requests" title={t('listTitle')}>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('filter')}>
          {SIGNUP_REQUEST_FILTERS.map((f) => (
            <ChoiceChip
              key={f}
              type="radio"
              name="signup-filter"
              checked={filter === f}
              onChange={() => setFilter(f)}
            >
              {t(`filter_${f}`)}
            </ChoiceChip>
          ))}
        </div>
        {list.isPending ? (
          <Skeleton className="h-40" />
        ) : list.isError ? (
          <Alert variant="destructive">
            <AlertDescription>{explain(list.error)}</AlertDescription>
          </Alert>
        ) : list.data.items.length === 0 ? (
          <p className="text-muted-foreground" data-testid="signups-empty">
            {t(`empty_${filter}`)}
          </p>
        ) : (
          <>
            <ul className="flex flex-col divide-y rounded-lg border" data-testid="signups">
              {list.data.items.map((r) => (
                <SignupRow
                  key={r.id}
                  request={r}
                  locale={locale}
                  onDecide={(action) => setOpen({ request: r, action })}
                />
              ))}
            </ul>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-muted-foreground text-sm">
                {t('count', { count: formatCount(list.data.total, locale), n: list.data.total })}
              </p>
              {last > 1 && (
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    disabled={page <= 1}
                    onClick={() => setPaging({ filter, page: page - 1 })}
                  >
                    <ChevronLeftIcon aria-hidden />
                    {t('previous')}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={page >= last}
                    onClick={() => setPaging({ filter, page: page + 1 })}
                  >
                    {t('next')}
                    <ChevronRightIcon aria-hidden />
                  </Button>
                </div>
              )}
            </div>
          </>
        )}
      </SectionCard>
      {open && (
        <SignupDecisionDialog
          request={open.request}
          action={open.action}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}

/** One request: the institute it asks for, who and when, and its decision or the actions. */
function SignupRow({
  request: r,
  locale,
  onDecide,
}: {
  request: PlatformSignupRequest;
  locale: Locale;
  onDecide: (action: SignupDecisionAction) => void;
}) {
  const t = useTranslations('platformSignups');
  const tModules = useTranslations('platformInstitutes.modules');
  const actions = signupRequestActions(r);
  const when = (iso: string) =>
    `${formatDate(new Date(iso), locale, 'medium')} · ${formatTime(new Date(iso), locale)}`;
  const phone = signupPhoneLabel(r.phoneMasked);
  const typeName = (locale === 'bn' ? r.type.nameBn : r.type.nameEn) ?? r.type.key;
  const name = signupRequestName(r, locale);
  return (
    <li
      className="flex flex-col gap-2 px-3 py-3 text-sm"
      data-testid="signup-row"
      data-state={r.state}
      data-slug={r.slug}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          {r.institute ? (
            <Link
              href={`/platform/institutes/${r.institute.id}`}
              className="text-link font-medium underline-offset-4 hover:underline"
            >
              {name}
            </Link>
          ) : (
            <span className="font-medium">{name}</span>
          )}
          <span className="text-muted-foreground" dir="ltr">
            {r.institute?.slug ?? r.slug}
          </span>
        </span>
        <Pill tone={TONE[r.state]}>{t(`state_${r.state}`)}</Pill>
      </div>
      {r.slugFree === false && (
        <p className="text-warning font-medium" data-testid="signup-slug-taken-note">
          {t('slugTakenNow')}
        </p>
      )}
      <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[max-content_1fr]">
        <dt className="text-muted-foreground">{t('asked')}</dt>
        <dd className="flex flex-wrap gap-x-3">
          <span>{when(r.createdAt)}</span>
          {phone && (
            <span dir="ltr" className="font-numeric" data-testid="signup-phone">
              {phone}
            </span>
          )}
          <span>{t(`locale_${r.locale}`)}</span>
        </dd>
        {!r.forgotten && r.instituteNameBn && r.instituteNameEn && (
          <>
            <dt className="text-muted-foreground">{t('names')}</dt>
            <dd className="break-words">
              {r.instituteNameBn} · {r.instituteNameEn}
            </dd>
          </>
        )}
        <dt className="text-muted-foreground">{t('type')}</dt>
        <dd className="flex flex-wrap gap-x-3">
          <span>{typeName}</span>
          <span>
            {r.studentCount === null
              ? t('studentsUnknown')
              : t('students', {
                  count: formatCount(r.studentCount, locale),
                  n: r.studentCount,
                })}
          </span>
        </dd>
        <dt className="text-muted-foreground">{t('modules')}</dt>
        <dd>{r.modules.map((m) => tModules(m)).join(', ')}</dd>
        {r.queuedReason && (
          <>
            <dt className="text-muted-foreground">{t('waitReason')}</dt>
            <dd>{t(`queued_${r.queuedReason}`)}</dd>
          </>
        )}
        <dt className="text-muted-foreground">{t('terms')}</dt>
        <dd className="flex flex-wrap gap-x-2">
          <span dir="ltr">{r.termsVersion}</span>
          {olderTerms(r) && <span className="text-warning">{t('termsOlder')}</span>}
        </dd>
        {r.decidedAt && (
          <>
            <dt className="text-muted-foreground">{t('decided')}</dt>
            <dd>
              {r.decidedBy ? `${r.decidedBy} · ` : ''}
              {when(r.decidedAt)}
              {r.rejectReason && ` · ${t('reasonLine', { reason: r.rejectReason })}`}
            </dd>
          </>
        )}
        {r.completedAt && (
          <>
            <dt className="text-muted-foreground">{t('completed')}</dt>
            <dd>{when(r.completedAt)}</dd>
          </>
        )}
        {r.trialReleasedAt && (
          <>
            <dt className="text-muted-foreground">{t('released')}</dt>
            <dd data-testid="signup-released">
              {r.trialReleasedBy ? `${r.trialReleasedBy} · ` : ''}
              {when(r.trialReleasedAt)}
              {r.trialReleaseReason && ` · ${t('reasonLine', { reason: r.trialReleaseReason })}`}
            </dd>
          </>
        )}
        {(r.state === 'RECEIVED' || r.state === 'USER_READY' || r.state === 'INSTITUTE_READY') &&
          r.attempts > 0 && (
            <>
              <dt className="text-muted-foreground">{t('tries')}</dt>
              <dd>
                {t('triesLine', { count: formatCount(r.attempts, locale), n: r.attempts })}
                {r.lastError && (
                  <span className="font-numeric" dir="ltr">
                    {' '}
                    · {r.lastError}
                  </span>
                )}
              </dd>
            </>
          )}
      </dl>
      {actions.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {actions.map((action) => {
            const Icon = ACTION_ICON[action];
            return (
              <Button
                key={action}
                size="sm"
                variant={action === 'approve' ? 'default' : 'outline'}
                onClick={() => onDecide(action)}
                data-testid={`signup-${action}`}
              >
                <Icon aria-hidden />
                {t(`action_${action}`)}
              </Button>
            );
          })}
        </div>
      )}
    </li>
  );
}
