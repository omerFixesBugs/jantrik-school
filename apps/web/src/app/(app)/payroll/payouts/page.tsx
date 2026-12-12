'use client';

import { useQuery } from '@tanstack/react-query';
import { formatCount, formatDate, type PayrollPayoutListView } from '@jantrik/shared';
import { BanknoteIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { EmptyState, LoadError, Panel } from '@/components/fees/counter/kit';
import { TextField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import {
  Money,
  PayrollTabs,
  payrollKeys,
  usePayrollError,
  usePayrollSetup,
  usePersonName,
} from '@/components/payroll/kit';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';

export default function PayrollPayoutsPage() {
  return (
    <PageGate page="payroll">
      <div className="flex flex-col gap-(--section-gap)">
        <PayrollTabs />
        <Payouts />
      </div>
    </PageGate>
  );
}

/**
 * The payout list (PY-26: apart from the fee closing): salary and advance payouts by day, with
 * totals by method and by who recorded them; void ones struck through and out of the totals.
 */
function Payouts() {
  const setup = usePayrollSetup();
  if (!setup.data) return <Skeleton className="h-64 w-full" aria-busy="true" />;
  return <PayoutList today={setup.data.today} />;
}

function PayoutList({ today }: { today: string }) {
  const t = useTranslations('payroll.payoutList');
  const tCommon = useTranslations('payroll.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const describe = usePayrollError();
  const person = usePersonName();
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const list = useQuery({
    queryKey: payrollKeys.payouts(session?.tenant?.id, from, to),
    queryFn: () => client.api<PayrollPayoutListView>(`/payroll/payouts?from=${from}&to=${to}`),
    enabled: Boolean(from && to),
  });
  return (
    <div className="flex flex-col gap-(--gap)" data-testid="payroll-payouts">
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-semibold">{t('title')}</h2>
        <p className="text-muted-foreground text-sm">{t('hint')}</p>
      </div>
      <div className="grid max-w-md grid-cols-2 gap-3">
        <TextField
          id="payroll-payouts-from"
          type="date"
          label={t('from')}
          value={from}
          onChange={setFrom}
          max={today}
        />
        <TextField
          id="payroll-payouts-to"
          type="date"
          label={t('to')}
          value={to}
          onChange={setTo}
          max={today}
        />
      </div>
      {list.isPending ? (
        <Skeleton className="h-40 w-full" aria-busy="true" />
      ) : list.isError ? (
        <LoadError
          message={`${tCommon('loadFailed')} ${describe(list.error)}`}
          onRetry={() => void list.refetch()}
        />
      ) : list.data.payouts.length === 0 ? (
        <EmptyState icon={BanknoteIcon} title={t('empty')} />
      ) : (
        <>
          <div className="grid gap-(--gap) sm:grid-cols-2">
            <Panel id="payroll-payouts-method" title={t('byMethod')}>
              <ul className="flex flex-col gap-1 text-sm">
                {list.data.byMethod.map((m) => (
                  <li key={m.method} className="flex justify-between gap-2">
                    <span>{tCommon(`method.${m.method}`)}</span>
                    <Money paisa={m.amountPaisa} />
                  </li>
                ))}
                <li className="flex justify-between gap-2 border-t pt-1 font-semibold">
                  <span>{t('total')}</span>
                  <Money paisa={list.data.totalPaisa} testId="payroll-payouts-total" />
                </li>
              </ul>
            </Panel>
            <Panel id="payroll-payouts-recorder" title={t('byRecorder')}>
              <ul className="flex flex-col gap-1 text-sm">
                {list.data.byRecorder.map((r) => (
                  <li key={r.recordedById} className="flex justify-between gap-2">
                    <span className="break-words">{r.recordedBy ?? '—'}</span>
                    <Money paisa={r.amountPaisa} />
                  </li>
                ))}
              </ul>
            </Panel>
          </div>
          {list.data.truncated && (
            <p
              className="text-muted-foreground text-sm"
              role="status"
              data-testid="payroll-payouts-truncated"
            >
              {t('truncated', {
                shown: formatCount(list.data.payouts.length, locale),
                count: formatCount(list.data.count, locale),
              })}
            </p>
          )}
          <ul className="bg-card rounded-card divide-y border text-sm">
            {list.data.payouts.map((p) => (
              <li
                key={p.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                data-status={p.status}
              >
                <span
                  className={`flex min-w-0 flex-col ${p.status === 'VOID' ? 'line-through' : ''}`}
                >
                  <span className="font-medium break-words">
                    <span className="font-mono">{p.employeeCode}</span> · {person(p)}
                  </span>
                  <span className="text-muted-foreground text-xs">
                    {formatDate(p.paidOn, locale)} · {tCommon(`method.${p.method}`)}
                    {p.reference && <span className="font-mono"> {p.reference}</span>} ·{' '}
                    {p.payslipNumber
                      ? t('forPayslip', { number: p.payslipNumber })
                      : t('forAdvance', { number: p.advanceNumber ?? '' })}
                  </span>
                </span>
                <Money paisa={p.amountPaisa} className="font-semibold" />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
