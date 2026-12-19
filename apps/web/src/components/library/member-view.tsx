'use client';

import { useMutation } from '@tanstack/react-query';
import {
  formatCount,
  formatDate,
  type LibraryLoanResult,
  type LibraryLoanView,
  type LibraryMemberDetail,
  type LibraryMemberKind,
} from '@jantrik/shared';
import { ArrowUpFromLineIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { SectionCard } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import {
  BackLink,
  CallButton,
  DueText,
  LibraryNotice,
  MemberMeta,
  Stat,
  libraryErrorCode,
  useLibraryAccess,
  useLibraryError,
  useLibraryQuery,
  useLibraryRefresh,
} from '@/components/library/kit';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';
import { memberName } from '@/lib/library';

/**
 * A member's page (P2-4.6): who, whether they may borrow, their books out (return or renew each
 * one) and what they borrowed before. OWNER/ADMIN may renew a late book.
 */
export function MemberView({ kind, id }: { kind: LibraryMemberKind; id: string }) {
  const t = useTranslations('library.member');
  const tc = useTranslations('library.common');
  const locale = useLocale() as Locale;
  const describe = useLibraryError();
  const access = useLibraryAccess();
  const path =
    kind === 'STUDENT'
      ? `/library/members/students/${idPart(id)}`
      : `/library/members/staff/${idPart(id)}`;
  const q = useLibraryQuery<LibraryMemberDetail>(access.data?.circulate ? path : null);

  if (access.isPending) return <Skeleton className="h-96 rounded-xl" />;
  if (!access.data?.circulate) return <LibraryNotice>{t('keepersOnly')}</LibraryNotice>;
  if (q.isError) return <LibraryNotice>{describe(q.error)}</LibraryNotice>;
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />;
  const m = q.data;
  const name = memberName(m, locale);

  return (
    <div className="flex flex-col gap-5">
      <BackLink href="/library/members" label={t('backToMembers')} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-xl font-semibold break-words" data-testid="member-name">
            {name}
          </h2>
          <MemberMeta member={m} roles={m.roles} />
          {!m.active && <Pill tone="warning">{t('notActive')}</Pill>}
        </div>
        <div className="flex flex-wrap gap-2">
          {m.guardianPhone && <CallButton phone={m.guardianPhone} name={name} />}
          {m.active && (
            <ButtonLink
              href={`/library/issue?${kind === 'STUDENT' ? 'student' : 'staff'}=${idPart(m.id)}`}
              data-testid="member-issue"
            >
              <ArrowUpFromLineIcon aria-hidden />
              {t('issue')}
            </ButtonLink>
          )}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label={t('out')} value={m.openLoans} testId="member-open" />
        <Stat label={t('late')} value={m.overdueLoans} tone="destructive" />
        <Stat label={t('max')} value={m.maxLoans} />
        <Stat label={t('loanDays')} value={m.loanDays} />
      </div>

      <SectionCard id="member-open-loans" title={t('openTitle')}>
        {m.open.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('noneOut')}</p>
        ) : (
          <ul className="flex flex-col divide-y" data-testid="member-open-list">
            {m.open.map((l) => (
              <OpenLoan key={l.id} loan={l} manage={access.data!.manage} active={m.active} />
            ))}
          </ul>
        )}
      </SectionCard>

      <SectionCard
        id="member-history"
        title={t('historyTitle')}
        hint={
          m.historyTotal > m.history.length
            ? t('historyCut', {
                shown: formatCount(m.history.length, locale),
                total: formatCount(m.historyTotal, locale),
              })
            : undefined
        }
      >
        {m.history.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('noHistory')}</p>
        ) : (
          <ul className="flex flex-col divide-y">
            {m.history.map((l) => (
              <li key={l.id} className="flex flex-col gap-0.5 py-2">
                <span className="break-words">
                  {l.title.title} · <span className="font-mono">{l.copy.accessionNo}</span>
                </span>
                <span className="text-muted-foreground text-sm">
                  {t('historyLine', {
                    issued: formatDate(l.issuedOn, locale, 'medium'),
                    closed: formatDate(l.closedOn ?? l.issuedOn, locale, 'medium'),
                  })}
                  {l.closedAs === 'LOST' && ` · ${tc('state.LOST')}`}
                  {l.daysOverdue > 0 &&
                    ` · ${t('wasLate', { days: formatCount(l.daysOverdue, locale) })}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </div>
  );
}

/** A book out: return it; renew it while the member still belongs (a member who left only returns). */
function OpenLoan({
  loan,
  manage,
  active,
}: {
  loan: LibraryLoanView;
  manage: boolean;
  active: boolean;
}) {
  const t = useTranslations('library.member');
  const locale = useLocale() as Locale;
  const describe = useLibraryError();
  const refresh = useLibraryRefresh();
  const { client } = useAuth();
  const [lateRenew, setLateRenew] = useState(false);
  const back = useMutation({
    mutationFn: () =>
      client.api<LibraryLoanResult>(`/library/loans/${idPart(loan.id)}/return`, {
        method: 'POST',
        json: {},
      }),
    onSuccess: () => {
      refresh();
      toast.success(t('returned'));
    },
    onError: (e) => toast.error(describe(e)),
  });
  const renew = useMutation({
    mutationFn: (override: boolean) =>
      client.api<LibraryLoanResult>(`/library/loans/${idPart(loan.id)}/renew`, {
        method: 'POST',
        json: { override },
      }),
    onSuccess: (r) => {
      refresh();
      setLateRenew(false);
      toast.success(t('renewed', { date: formatDate(r.loan.dueOn, locale, 'medium') }));
    },
    onError: (e) => {
      if (libraryErrorCode(e) === 'LOAN_OVERDUE' && manage) setLateRenew(true);
      toast.error(describe(e));
    },
  });
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3" data-testid="open-loan">
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="break-words">
          {loan.title.title} · <span className="font-mono">{loan.copy.accessionNo}</span>
        </span>
        <DueText loan={loan} />
        {loan.renewals > 0 && (
          <span className="text-muted-foreground text-xs">
            {t('renewals', { count: formatCount(loan.renewals, locale) })}
          </span>
        )}
      </span>
      <span className="flex flex-wrap gap-2">
        {active && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => renew.mutate(lateRenew)}
            disabled={renew.isPending}
            data-testid="loan-renew"
          >
            {lateRenew ? t('renewAnyway') : t('renew')}
          </Button>
        )}
        <Button
          size="sm"
          onClick={() => back.mutate()}
          disabled={back.isPending}
          data-testid="loan-return"
        >
          {t('return')}
        </Button>
      </span>
    </li>
  );
}
