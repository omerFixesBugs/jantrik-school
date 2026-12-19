'use client';

import { useMutation } from '@tanstack/react-query';
import {
  LIBRARY_LIMITS,
  addDays,
  daysOverdue,
  defaultDueOn,
  formatCount,
  formatDate,
  loanDaysFor,
  type LibraryCopyLookup,
  type LibraryLoanResult,
  type LibraryMemberDetail,
  type LibraryMemberHit,
  type LibrarySettingsView,
} from '@jantrik/shared';
import { ArrowUpFromLineIcon, CheckCircle2Icon, XIcon } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense, useState } from 'react';
import { toast } from 'sonner';
import { SectionCard, TextField, ToggleField } from '@/components/form-kit';
import {
  AccessionForm,
  BackLink,
  DueText,
  LibraryNotice,
  MemberMeta,
  StatePill,
  libraryErrorCode,
  useLibraryAccess,
  useLibraryError,
  useLibraryQuery,
  useLibraryRefresh,
} from '@/components/library/kit';
import { MemberSearch } from '@/components/library/member-search';
import { PageGate } from '@/components/page-gate';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { idParam } from '@/lib/admission-leads';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';
import { useMeContext } from '@/lib/hooks';
import { memberName } from '@/lib/library';

/**
 * Issue (P2-4.8): the copy by its accession number (typed, or a scanner's Enter), the member found
 * by name or student number, the dates (today and the usual due date unless changed: a paper
 * register's loans up to 60 days back). A late book or the limit stop it; OWNER/ADMIN may issue
 * anyway. The member stays chosen for their next book.
 */
export default function IssuePage() {
  return (
    <PageGate page="library">
      <Suspense fallback={<Skeleton className="h-96 rounded-xl" />}>
        <IssueGate />
      </Suspense>
    </PageGate>
  );
}

function IssueGate() {
  const t = useTranslations('library.desk');
  const access = useLibraryAccess();
  if (access.isPending) return <Skeleton className="h-96 rounded-xl" />;
  if (!access.data?.circulate) return <LibraryNotice>{t('keepersOnly')}</LibraryNotice>;
  return <Issue manage={access.data.manage} />;
}

function Issue({ manage }: { manage: boolean }) {
  const t = useTranslations('library.desk');
  const tc = useTranslations('library.common');
  const locale = useLocale() as Locale;
  const describe = useLibraryError();
  const refresh = useLibraryRefresh();
  const { client } = useAuth();
  const search = useSearchParams();
  const me = useMeContext();
  const settings = useLibraryQuery<LibrarySettingsView>('/library/settings');
  const [copy, setCopy] = useState<LibraryCopyLookup | null>(null);
  const [picked, setMember] = useState<LibraryMemberHit | null | undefined>(undefined);
  const [issuedOn, setIssuedOn] = useState('');
  const [dueOn, setDueOn] = useState('');
  const [blocked, setBlocked] = useState<string | null>(null);
  const [override, setOverride] = useState(false);
  const [done, setDone] = useState<LibraryLoanResult[]>([]);

  // A member's page links here with the member chosen (?student= or ?staff=).
  const studentId = idParam(search.get('student'));
  const staffId = idParam(search.get('staff'));
  const preset = useLibraryQuery<LibraryMemberDetail>(
    studentId
      ? `/library/members/students/${idPart(studentId)}`
      : staffId
        ? `/library/members/staff/${idPart(staffId)}`
        : null,
  );
  // Until someone picks (or clears) a member, the one from the address.
  const member = picked === undefined ? (preset.data ?? null) : picked;

  const lookup = useMutation({
    mutationFn: (accessionNo: string) =>
      client.api<LibraryCopyLookup>(
        `/library/copies/lookup?accessionNo=${encodeURIComponent(accessionNo)}`,
      ),
  });
  // A scan while the one before is still being looked up: the latest wins (a mutate call's own
  // callbacks run for the last call only), so an earlier, slower answer never replaces it.
  const find = (accessionNo: string) =>
    lookup.mutate(accessionNo, {
      onSuccess: (c) => {
        setCopy(c);
        setBlocked(null);
        setOverride(false);
      },
      onError: (e) => {
        setCopy(null);
        toast.error(describe(e));
      },
    });

  const issue = useMutation({
    mutationFn: () =>
      client.api<LibraryLoanResult>('/library/loans', {
        method: 'POST',
        json: {
          accessionNo: copy!.accessionNo,
          member: { kind: member!.kind, id: member!.id },
          ...(issuedOn ? { issuedOn } : {}),
          ...(dueOn ? { dueOn } : {}),
          override,
        },
      }),
    onSuccess: (r) => {
      refresh();
      setDone((old) => [r, ...old]);
      setCopy(null);
      setDueOn('');
      setBlocked(null);
      setOverride(false);
      if (member) {
        setMember({
          ...member,
          openLoans: member.openLoans + 1,
          overdueLoans: member.overdueLoans + (r.loan.daysOverdue > 0 ? 1 : 0),
        });
      }
      toast.success(t('issued', { title: r.loan.title.title }));
    },
    onError: (e) => {
      const code = libraryErrorCode(e);
      if (code === 'MEMBER_OVERDUE' || code === 'LOAN_LIMIT') setBlocked(describe(e));
      else toast.error(describe(e));
    },
  });

  const today = copy?.today ?? me.data?.today ?? null;
  const usualDue =
    member && settings.data && today
      ? defaultDueOn(issuedOn || today, loanDaysFor(settings.data, member.kind))
      : null;

  return (
    <div className="flex flex-col gap-5">
      <BackLink href="/library" label={tc('back')} />
      <SectionCard id="issue-book" title={t('book')}>
        <AccessionForm
          id="issue-accession"
          label={t('accession')}
          submitLabel={t('find')}
          onNumber={find}
          pending={lookup.isPending}
        />
        {copy && (
          <div
            className="bg-muted/50 flex flex-wrap items-center justify-between gap-3 rounded-lg p-3"
            data-testid="issue-copy"
          >
            <span className="flex min-w-0 flex-col gap-1">
              <span className="font-medium break-words">{copy.title.title}</span>
              <span className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-mono">{copy.accessionNo}</span>
                <StatePill state={copy.state} />
              </span>
              {copy.loan && (
                <span className="text-sm">
                  {t('outWith', { name: memberName(copy.loan.member, locale) })}{' '}
                  <DueText
                    loan={{
                      dueOn: copy.loan.dueOn,
                      daysOverdue: daysOverdue(copy.loan.dueOn, copy.today),
                    }}
                  />
                </span>
              )}
            </span>
            {copy.state === 'ON_LOAN' && (
              <ButtonLink size="sm" variant="outline" href="/library/return">
                {t('takeBack')}
              </ButtonLink>
            )}
            <Button
              size="icon-sm"
              variant="ghost"
              onClick={() => setCopy(null)}
              aria-label={t('clearBook')}
            >
              <XIcon aria-hidden />
            </Button>
          </div>
        )}
        {copy && copy.state !== 'AVAILABLE' && (
          <p className="text-destructive text-sm" role="alert">
            {t('notOnShelf', { state: tc(`state.${copy.state}`) })}
          </p>
        )}
      </SectionCard>

      <SectionCard id="issue-member" title={t('member')}>
        {member ? (
          <div
            className="bg-muted/50 flex flex-wrap items-center justify-between gap-3 rounded-lg p-3"
            data-testid="issue-member-chosen"
          >
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium break-words">{memberName(member, locale)}</span>
              <MemberMeta member={member} roles={member.roles} />
              <span className="text-sm">
                {t('memberLoans', {
                  open: formatCount(member.openLoans, locale),
                  late: formatCount(member.overdueLoans, locale),
                })}
              </span>
            </span>
            <Button size="sm" variant="outline" onClick={() => setMember(null)}>
              {t('changeMember')}
            </Button>
          </div>
        ) : (
          <MemberSearch
            id="issue-member-search"
            onPick={(m) => {
              setMember(m);
              setBlocked(null);
              setOverride(false);
            }}
          />
        )}
      </SectionCard>

      <SectionCard id="issue-dates" title={t('dates')} hint={t('datesHint')}>
        <div className="flex flex-wrap gap-3">
          <TextField
            id="issue-issued-on"
            label={t('issuedOn')}
            type="date"
            value={issuedOn}
            onChange={setIssuedOn}
            min={today ? addDays(today, -LIBRARY_LIMITS.backdateDays) : undefined}
            max={today ?? undefined}
          />
          <TextField
            id="issue-due-on"
            label={t('dueOn')}
            hint={
              usualDue ? t('usualDue', { date: formatDate(usualDue, locale, 'medium') }) : undefined
            }
            type="date"
            value={dueOn}
            onChange={setDueOn}
            min={usualDue ?? undefined}
          />
        </div>
      </SectionCard>

      {blocked && (
        <div className="bg-warning-soft flex flex-col gap-3 rounded-lg p-3" role="alert">
          <p className="text-warning text-sm font-medium" data-testid="issue-blocked">
            {blocked}
          </p>
          {manage && (
            <ToggleField
              id="issue-override"
              checked={override}
              onChange={setOverride}
              label={t('override')}
              hint={t('overrideHint')}
            />
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() => issue.mutate()}
          disabled={
            !copy ||
            copy.state !== 'AVAILABLE' ||
            !member ||
            issue.isPending ||
            (blocked !== null && !override)
          }
          data-testid="issue-submit"
        >
          <ArrowUpFromLineIcon aria-hidden />
          {t('issue')}
        </Button>
      </div>

      {done.length > 0 && (
        <SectionCard id="issue-done" title={t('issuedNow')}>
          <ul className="flex flex-col divide-y" data-testid="issue-done-list">
            {done.map((r) => (
              <li key={r.loan.id} className="flex items-start gap-2 py-2">
                <CheckCircle2Icon aria-hidden className="text-success mt-0.5 size-4 shrink-0" />
                <span className="flex min-w-0 flex-col">
                  <span className="break-words">
                    {r.loan.title.title} ·{' '}
                    <span className="font-mono">{r.loan.copy.accessionNo}</span>
                  </span>
                  <span className="text-muted-foreground text-sm">
                    {memberName(r.loan.member, locale)} ·{' '}
                    {t('dueDate', { date: formatDate(r.loan.dueOn, locale, 'medium') })}
                  </span>
                  {r.loan.daysOverdue > 0 && <DueText loan={r.loan} />}
                </span>
              </li>
            ))}
          </ul>
        </SectionCard>
      )}
    </div>
  );
}
