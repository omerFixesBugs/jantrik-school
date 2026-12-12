'use client';

import { useQuery } from '@tanstack/react-query';
import {
  formatDate,
  formatTaka,
  type PayrollBankAdviceRow,
  type PayrollBankAdviceView,
} from '@jantrik/shared';
import { DownloadIcon, PrinterIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { LoadError } from '@/components/fees/counter/kit';
import { PageGate } from '@/components/page-gate';
import {
  PayrollTabs,
  downloadCsv,
  payrollKeys,
  useMonth,
  usePayrollError,
  usePayrollSetup,
  usePersonName,
} from '@/components/payroll/kit';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useMeContext } from '@/lib/hooks';

export default function PayrollBankAdvicePage() {
  return (
    <PageGate page="payroll">
      <div className="flex flex-col gap-(--section-gap)">
        <PayrollTabs />
        <Advice />
      </div>
    </PageGate>
  );
}

/**
 * The bank advice (PY-19, **verify a bank's format**): a letter to the institute's bank listing
 * who is paid by bank, their account and routing numbers and what is left to pay; A4 portrait on
 * paper, and the same as a generic CSV. Nothing is sent to any bank from Jantrik.
 */
function Advice() {
  const t = useTranslations('payroll.advice');
  const tCommon = useTranslations('payroll.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const { data: me } = useMeContext();
  const describe = usePayrollError();
  const month = useMonth();
  const setup = usePayrollSetup();
  const { id } = useParams<{ id: string }>();
  const [downloading, setDownloading] = useState(false);
  const advice = useQuery({
    queryKey: payrollKeys.advice(session?.tenant?.id, id),
    queryFn: () => client.api<PayrollBankAdviceView>(`/payroll/runs/${id}/bank-advice`),
  });
  if (advice.isPending) return <Skeleton className="h-96 w-full" aria-busy="true" />;
  if (advice.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(advice.error)}`}
        onRetry={() => void advice.refetch()}
      />
    );
  }
  const a = advice.data;
  const today = setup.data?.today;
  const checked = a.rows.filter((r) => !r.accountChanged);
  const changed = a.rows.filter((r) => r.accountChanged);

  return (
    <div className="flex flex-col gap-(--gap)" data-testid="payroll-advice">
      <div className="flex flex-wrap items-start justify-between gap-3 print:hidden">
        <div className="flex flex-col gap-1">
          <Link href={`/payroll/runs/${a.run.id}`} className="text-link w-fit text-sm">
            {t('back')}
          </Link>
          <h2 className="text-xl font-semibold">{t('title', { month: month(a.run.month) })}</h2>
          <p className="text-muted-foreground text-sm">{t('verify')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => window.print()}>
            <PrinterIcon aria-hidden />
            {tCommon('print')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={downloading || a.rows.length === 0}
            data-testid="payroll-advice-csv"
            onClick={async () => {
              setDownloading(true);
              try {
                await downloadCsv(
                  client,
                  `/payroll/runs/${a.run.id}/bank-advice/csv`,
                  `bank-advice-${a.run.month}.csv`,
                );
              } catch (err) {
                toast.error(describe(err));
              } finally {
                setDownloading(false);
              }
            }}
          >
            <DownloadIcon aria-hidden />
            {t('csv')}
          </Button>
        </div>
      </div>
      <p className="text-muted-foreground text-xs print:hidden">{t('csvNote')}</p>
      {a.missing.length > 0 && (
        <p className="text-warning text-sm print:hidden" role="status">
          {t('missing', { names: a.missing.map((m) => `${m.employeeCode} ${m.name}`).join(', ') })}
        </p>
      )}
      {a.rows.length === 0 ? (
        <p className="text-muted-foreground" data-testid="payroll-advice-empty">
          {t('empty')}
        </p>
      ) : (
        <div className="exam-print print-area">
          <article className="exam-page mx-auto flex w-full max-w-[190mm] flex-col gap-4 border bg-white p-4 text-sm text-black">
            <header className="flex flex-col items-center gap-0.5 border-b border-black pb-2 text-center">
              <p className="text-base font-bold">{me?.tenant.name}</p>
            </header>
            {today && <p className="text-end">{t('date', { date: formatDate(today, locale) })}</p>}
            <div>
              <p>{t('to')}</p>
              <p className="text-xs">{t('toLine')}</p>
            </div>
            <p className="font-semibold">{t('subject', { month: month(a.run.month) })}</p>
            <p>{t('body')}</p>
            {checked.length > 0 && (
              <AdviceTable
                rows={checked}
                testId="payroll-advice-table"
                total={changed.length > 0 ? t('subtotal') : t('total')}
                totalPaisa={a.totalPaisa - a.changedPaisa}
                totalTestId={
                  changed.length > 0 ? 'payroll-advice-subtotal' : 'payroll-advice-total'
                }
              />
            )}
            {changed.length > 0 && (
              <section className="flex flex-col gap-1" data-testid="payroll-advice-changed">
                {/* Printed too (review round 1 of #82): an account changed after the approval was
                    never on the owner's approval screen; it is listed apart, with its own
                    subtotal, for the signer to check before signing. */}
                <p className="font-semibold">{t('changedTitle')}</p>
                <p className="text-xs">{t('changedText')}</p>
                <AdviceTable
                  rows={changed}
                  testId="payroll-advice-changed-table"
                  total={t('changedSubtotal')}
                  totalPaisa={a.changedPaisa}
                  totalTestId="payroll-advice-changed-total"
                  marked
                />
                <p
                  className="flex justify-between border-b border-black px-1 py-1 text-xs font-semibold"
                  data-testid="payroll-advice-total"
                >
                  <span>{t('total')}</span>
                  <span className="tabular-nums">{formatTaka(a.totalPaisa, locale)}</span>
                </p>
              </section>
            )}
            <div className="mt-10 grid grid-cols-2 gap-8 text-center text-xs">
              <p className="border-t border-black pt-1">{t('sign')}</p>
              <p className="border-t border-black pt-1">{t('sign2')}</p>
            </div>
          </article>
        </div>
      )}
    </div>
  );
}

/** The advice's table of accounts, with its (sub)total; `marked`: each row says it changed. */
function AdviceTable({
  rows,
  testId,
  total,
  totalPaisa,
  totalTestId,
  marked = false,
}: {
  rows: PayrollBankAdviceRow[];
  testId: string;
  total: string;
  totalPaisa: number;
  totalTestId: string;
  marked?: boolean;
}) {
  const t = useTranslations('payroll.advice');
  const locale = useLocale() as Locale;
  const person = usePersonName();
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-xs" data-testid={testId}>
        <thead>
          <tr className="border-y border-black">
            <th className="px-1 py-1 text-start">{t('code')}</th>
            <th className="px-1 py-1 text-start">{t('name')}</th>
            <th className="px-1 py-1 text-start">{t('bank')}</th>
            <th className="px-1 py-1 text-start">{t('account')}</th>
            <th className="px-1 py-1 text-start">{t('routing')}</th>
            <th className="px-1 py-1 text-end">{t('amount')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.payslipId} className="border-b border-black/30">
              <td className="px-1 py-1 font-mono">{r.employeeCode}</td>
              <td className="px-1 py-1">
                {person(r)}
                {marked && (
                  <span
                    className="block text-xs font-semibold"
                    data-testid={`payroll-advice-changed-${r.employeeCode}`}
                  >
                    {t('changed')}
                  </span>
                )}
              </td>
              <td className="px-1 py-1">
                {r.bankName}
                {r.bankBranch && <span className="block">{r.bankBranch}</span>}
              </td>
              <td className="px-1 py-1 font-mono">{r.accountNo}</td>
              <td className="px-1 py-1 font-mono">{r.routingNo}</td>
              <td className="px-1 py-1 text-end tabular-nums">
                {formatTaka(r.amountPaisa, locale)}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-b border-black font-semibold">
            <td className="px-1 py-1" colSpan={5}>
              {total}
            </td>
            <td className="px-1 py-1 text-end tabular-nums" data-testid={totalTestId}>
              {formatTaka(totalPaisa, locale)}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
