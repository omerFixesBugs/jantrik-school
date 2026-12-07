'use client';

import { useQuery } from '@tanstack/react-query';
import { formatTaka, type MyAdvanceSummary, type MyPayslipSummary } from '@jantrik/shared';
import { ChevronRightIcon, ReceiptTextIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { EmptyState, LoadError } from '@/components/fees/counter/kit';
import { PageGate } from '@/components/page-gate';
import {
  Money,
  SlipStatus,
  payrollKeys,
  useMonth,
  usePayrollError,
} from '@/components/payroll/kit';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';

export default function MyPayslipsPage() {
  return (
    <PageGate page="myPayslips">
      <div className="flex max-w-xl flex-col gap-(--section-gap)">
        <MyPayslips />
        <MyAdvances />
      </div>
    </PageGate>
  );
}

/** A person's own issued (and void) payslips, newest first (PY-3); phone first. */
function MyPayslips() {
  const t = useTranslations('payroll.my');
  const tCommon = useTranslations('payroll.common');
  const { client, session } = useAuth();
  const describe = usePayrollError();
  const month = useMonth();
  const mine = useQuery({
    queryKey: payrollKeys.mine(session?.tenant?.id),
    queryFn: () => client.api<MyPayslipSummary[]>('/me/payslips'),
  });
  if (mine.isPending) return <Skeleton className="h-64 w-full" aria-busy="true" />;
  if (mine.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(mine.error)}`}
        onRetry={() => void mine.refetch()}
      />
    );
  }
  if (mine.data.length === 0) {
    return (
      <EmptyState
        icon={ReceiptTextIcon}
        title={t('empty')}
        text={t('emptyText')}
        testId="my-payslips-empty"
      />
    );
  }
  return (
    <div className="flex max-w-xl flex-col gap-(--gap)" data-testid="my-payslips">
      <h2 className="text-xl font-semibold">{t('title')}</h2>
      <ul className="bg-card rounded-card divide-y border">
        {mine.data.map((p) => (
          <li key={p.id}>
            <Link
              href={`/me/payslips/${p.id}`}
              className="hover:bg-muted flex min-h-14 items-center justify-between gap-3 px-3 py-2"
              data-testid={`my-payslip-${p.month}`}
            >
              <span className="flex min-w-0 flex-col">
                <span className="font-medium">{month(p.month)}</span>
                <span className="text-muted-foreground font-mono text-xs">{p.number}</span>
              </span>
              <span className="flex items-center gap-2">
                <Money paisa={p.netPaisa} className="font-semibold" />
                {p.status === 'VOID' && <SlipStatus status="VOID" />}
                <ChevronRightIcon aria-hidden className="text-muted-foreground size-4" />
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground text-xs">{tCommon('noStore')}</p>
    </div>
  );
}

/** 4b: the person's own advances and loans, the balance only (PY-20). */
function MyAdvances() {
  const t = useTranslations('payroll.my');
  const tAdvances = useTranslations('payroll.advances');
  const tCommon = useTranslations('payroll.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const describe = usePayrollError();
  const mine = useQuery({
    queryKey: payrollKeys.myAdvances(session?.tenant?.id),
    queryFn: () => client.api<MyAdvanceSummary[]>('/me/payslips/advances'),
  });
  // A load that failed says so (review round 2 of #82): never an empty page that looks like none.
  if (mine.isError) {
    return (
      <section className="flex flex-col gap-2" data-testid="my-advances">
        <h2 className="text-lg font-semibold">{t('advances')}</h2>
        <LoadError
          message={`${tCommon('loadFailed')} ${describe(mine.error)}`}
          onRetry={() => void mine.refetch()}
        />
      </section>
    );
  }
  if (!mine.data || mine.data.length === 0) return null;
  return (
    <section className="flex flex-col gap-2" data-testid="my-advances">
      <h2 className="text-lg font-semibold">{t('advances')}</h2>
      <ul className="bg-card rounded-card divide-y border">
        {mine.data.map((a) => (
          <li key={a.id} className="flex min-h-14 items-center justify-between gap-3 px-3 py-2">
            <span className="flex min-w-0 flex-col">
              <span className="font-medium">{tAdvances(`kinds.${a.kind}`)}</span>
              <span className="text-muted-foreground font-mono text-xs">{a.number}</span>
            </span>
            <span className="text-end text-sm">
              {a.status === 'SETTLED'
                ? tAdvances('status.SETTLED')
                : t('advanceLeft', {
                    left: formatTaka(a.leftPaisa, locale),
                    amount: formatTaka(a.amountPaisa, locale),
                  })}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
