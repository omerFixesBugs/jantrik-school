'use client';

import { useQuery } from '@tanstack/react-query';
import {
  formatDate,
  formatTaka,
  type BoarderView,
  type FeeDueView,
  type FeeLedger,
} from '@jantrik/shared';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import {
  BoardingTabs,
  boardingKeys,
  useBoardingError,
  useStudentName,
} from '@/components/boarding/kit';
import { LoadError, StatusPill } from '@/components/fees/counter/kit';
import { SectionCard } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { pick, usePeriodLabel } from '@/lib/fees';
import { useMeContext } from '@/lib/hooks';

export default function BoarderPage() {
  return (
    <PageGate page="boarding">
      <div className="flex flex-col gap-(--section-gap)">
        <BoardingTabs />
        <Boarder />
      </div>
    </PageGate>
  );
}

/**
 * One boarder (docs/boarding.md): their seats and meal plans over time, and their boarding and
 * meal charges as the fees module holds them (the dues of BOARDERS and MEAL_PLAN heads, from the
 * fee ledger; paid at the fee counter like any due).
 */
function Boarder() {
  const t = useTranslations('boarding.boarder');
  const tCommon = useTranslations('boarding.common');
  const locale = useLocale() as Locale;
  const { id } = useParams<{ id: string }>();
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const me = useMeContext();
  const describe = useBoardingError();
  const name = useStudentName();
  const period = usePeriodLabel();
  const fees = me.data?.modules.includes('FEES') ?? false;
  const boarder = useQuery({
    queryKey: boardingKeys.boarder(tenantId, id),
    queryFn: () => client.api<BoarderView>(`/boarding/students/${id}`),
  });
  const ledger = useQuery({
    queryKey: ['fees', 'ledger', tenantId, id, 'boarding'],
    queryFn: () => client.api<FeeLedger>(`/fees/students/${id}/ledger`),
    enabled: fees,
  });
  if (boarder.isPending) return <Skeleton className="h-96 w-full" />;
  if (boarder.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(boarder.error)}`}
        onRetry={() => void boarder.refetch()}
      />
    );
  }
  const b = boarder.data;
  const range = (from: string, to: string | null, removed: boolean) =>
    removed
      ? tCommon('removed')
      : to
        ? tCommon('range', { from: formatDate(from, locale), to: formatDate(to, locale) })
        : `${tCommon('since', { date: formatDate(from, locale) })} · ${tCommon('open')}`;
  const charges: FeeDueView[] = (ledger.data?.dues ?? []).filter(
    (d) => d.head.audience === 'BOARDERS' || d.head.audience === 'MEAL_PLAN',
  );
  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="boarder">
      <div className="flex min-w-0 flex-col gap-1">
        <h2 className="text-xl font-semibold wrap-break-word">
          {t('title', { name: name(b.student) })}
        </h2>
        <span className="text-muted-foreground font-mono text-sm">{b.student.studentCode}</span>
      </div>
      <div className="grid gap-(--gap) lg:grid-cols-2">
        <SectionCard id="boarder-seats" title={t('seats')}>
          {b.allotments.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t('noSeats')}</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {b.allotments.map((a) => (
                <li key={a.id} className="flex flex-col gap-0.5 p-3">
                  <span className="font-medium">
                    {a.room.name}
                    {a.seatLabel && <span className="ms-2 font-mono">{a.seatLabel}</span>}
                  </span>
                  <span className="text-muted-foreground text-sm">
                    {range(a.fromDate, a.toDate, a.removed)}
                    {a.endReason && !a.removed && ` · ${a.endReason}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
        <SectionCard id="boarder-plans" title={t('plans')}>
          {b.memberships.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t('noPlans')}</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {b.memberships.map((m) => (
                <li key={m.id} className="flex flex-col gap-0.5 p-3">
                  <span className="font-medium">{pick(locale, m.plan) || m.plan.nameBn}</span>
                  <span className="text-muted-foreground text-sm">
                    {range(m.fromDate, m.toDate, m.removed)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>
      {fees && (
        <SectionCard
          id="boarder-charges"
          title={t('charges')}
          hint={t('chargesHint')}
          actions={
            <ButtonLink href={`/fees/students/${id}`} size="sm" variant="outline">
              {t('ledger')}
            </ButtonLink>
          }
        >
          {ledger.isPending ? (
            <Skeleton className="h-24 w-full" />
          ) : charges.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t('noCharges')}</p>
          ) : (
            <ul className="divide-y rounded-md border" data-testid="boarder-charges-list">
              {charges.map((d) => (
                <li
                  key={d.id}
                  className="flex flex-wrap items-center justify-between gap-2 p-3"
                  data-testid="boarder-charge"
                  data-period={d.periodKey}
                  data-status={d.status}
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium wrap-break-word">
                      {pick(locale, d.head)} · {period(d)}
                    </span>
                    <span className="text-muted-foreground text-sm">
                      {t('dueOn', { date: formatDate(d.dueDate, locale) })} ·{' '}
                      {formatTaka(d.amountPaisa - d.concessionPaisa, locale)}
                      {d.status === 'CANCELLED' && d.cancelReason && ` · ${d.cancelReason}`}
                    </span>
                  </span>
                  {d.status === 'CANCELLED' ? (
                    <StatusPill kind="cancelled">{t('cancelled')}</StatusPill>
                  ) : d.balance.total === 0 ? (
                    <StatusPill kind="paid">{t('paid')}</StatusPill>
                  ) : d.overdue ? (
                    <StatusPill kind="overdue">
                      {t('owed', { amount: formatTaka(d.balance.total, locale) })}
                    </StatusPill>
                  ) : (
                    <span className="text-sm font-semibold tabular-nums">
                      {t('owed', { amount: formatTaka(d.balance.total, locale) })}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      )}
    </div>
  );
}
