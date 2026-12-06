'use client';

import { useQuery } from '@tanstack/react-query';
import { formatTaka, type PayrollSheetView } from '@jantrik/shared';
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
  SlipStatus,
  downloadCsv,
  payrollKeys,
  useLabel,
  useMonth,
  usePayrollError,
  usePersonName,
} from '@/components/payroll/kit';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useMeContext } from '@/lib/hooks';

export default function PayrollSheetPage() {
  return (
    <PageGate page="payroll">
      <div className="flex flex-col gap-(--section-gap)">
        <PayrollTabs />
        <Sheet />
      </div>
    </PageGate>
  );
}

/**
 * The salary sheet (PY1 → The salary sheet): one row a person, one column a component, totals;
 * A4 landscape on paper with signature lines, and the same as CSV (ASCII digits, taka with two
 * decimals). A void payslip stays on the sheet, struck through, out of the totals.
 */
function Sheet() {
  const t = useTranslations('payroll.sheet');
  const tRun = useTranslations('payroll.run');
  const tCommon = useTranslations('payroll.common');
  const tKind = useTranslations('payroll.common.kind');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const { data: me } = useMeContext();
  const describe = usePayrollError();
  const person = usePersonName();
  const label = useLabel();
  const month = useMonth();
  const { id } = useParams<{ id: string }>();
  const [downloading, setDownloading] = useState(false);
  const sheet = useQuery({
    queryKey: payrollKeys.sheet(session?.tenant?.id, id),
    queryFn: () => client.api<PayrollSheetView>(`/payroll/runs/${id}/sheet`),
  });

  if (sheet.isPending) return <Skeleton className="h-96 w-full" aria-busy="true" />;
  if (sheet.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(sheet.error)}`}
        onRetry={() => void sheet.refetch()}
      />
    );
  }
  const s = sheet.data;
  const taka = (p: number) => formatTaka(p, locale);
  const title = `${t('title')} · ${month(s.run.month)} · ${tKind(s.run.kind)}`;

  return (
    <div className="print-area flex flex-col gap-(--gap)" data-testid="payroll-sheet">
      <div className="flex flex-wrap items-start justify-between gap-3 print:hidden">
        <div className="flex flex-col gap-1">
          <Link href={`/payroll/runs/${s.run.id}`} className="text-link w-fit text-sm">
            {tRun('back')}
          </Link>
          <h2 className="text-xl font-semibold">{title}</h2>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => window.print()}>
            <PrinterIcon aria-hidden />
            {tCommon('print')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={downloading}
            data-testid="payroll-sheet-csv"
            onClick={async () => {
              setDownloading(true);
              try {
                await downloadCsv(
                  client,
                  `/payroll/runs/${s.run.id}/sheet/csv?locale=${locale}`,
                  `salary-sheet-${s.run.month}.csv`,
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
      <div className="hidden print:block">
        <p className="text-lg font-semibold">{me?.tenant.name}</p>
        <p className="font-medium">{title}</p>
      </div>
      <div className="bg-card rounded-card print-unbound overflow-x-auto border print:border-0">
        <table className="register-table w-full text-sm" data-testid="payroll-sheet-table">
          <thead>
            <tr className="border-b">
              <th className="px-2 py-2 text-start font-medium">{t('code')}</th>
              <th className="px-2 py-2 text-start font-medium">{t('name')}</th>
              {s.columns.map((c) => (
                <th key={c.key} className="px-2 py-2 text-end font-medium">
                  {label(c.labelBn, c.labelEn)}
                </th>
              ))}
              <th className="px-2 py-2 text-end font-medium">{tCommon('gross')}</th>
              <th className="px-2 py-2 text-end font-medium">{tCommon('deductions')}</th>
              <th className="px-2 py-2 text-end font-medium">{tCommon('net')}</th>
              <th className="px-2 py-2 text-start font-medium">{t('number')}</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {s.rows.map((r) => (
              <tr
                key={r.payslipId}
                className={r.status === 'VOID' ? 'line-through' : undefined}
                data-testid={`payroll-sheet-row-${r.employeeCode}`}
              >
                <td className="px-2 py-1.5 font-mono whitespace-nowrap">{r.employeeCode}</td>
                <td className="px-2 py-1.5">
                  {person(r)}
                  <span className="text-muted-foreground block text-xs">
                    {label(r.designationBn, r.designationEn)}
                  </span>
                </td>
                {s.columns.map((c) => (
                  <td key={c.key} className="px-2 py-1.5 text-end whitespace-nowrap tabular-nums">
                    {r.amounts[c.key] ? taka(r.amounts[c.key]!) : ''}
                  </td>
                ))}
                <td className="px-2 py-1.5 text-end whitespace-nowrap tabular-nums">
                  {taka(r.grossPaisa)}
                </td>
                <td className="px-2 py-1.5 text-end whitespace-nowrap tabular-nums">
                  {taka(r.deductionsPaisa)}
                </td>
                <td className="px-2 py-1.5 text-end font-semibold whitespace-nowrap tabular-nums">
                  {taka(r.netPaisa)}
                </td>
                <td className="px-2 py-1.5 whitespace-nowrap">
                  <span className="font-mono">{r.number ?? ''}</span>{' '}
                  {r.status !== 'ISSUED' && <SlipStatus status={r.status} />}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t font-semibold">
              <td className="px-2 py-2" colSpan={2}>
                {tCommon('total')}
              </td>
              {s.columns.map((c) => (
                <td key={c.key} className="px-2 py-2 text-end whitespace-nowrap tabular-nums">
                  {taka(s.totals.amounts[c.key] ?? 0)}
                </td>
              ))}
              <td className="px-2 py-2 text-end whitespace-nowrap tabular-nums">
                {taka(s.totals.grossPaisa)}
              </td>
              <td className="px-2 py-2 text-end whitespace-nowrap tabular-nums">
                {taka(s.totals.deductionsPaisa)}
              </td>
              <td
                className="px-2 py-2 text-end whitespace-nowrap tabular-nums"
                data-testid="payroll-sheet-net"
              >
                {taka(s.totals.netPaisa)}
              </td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="mt-16 hidden grid-cols-3 gap-8 print:grid">
        {[t('signPrepared'), t('signChecked'), t('signApproved')].map((role) => (
          <div key={role} className="border-foreground border-t pt-1 text-center text-sm">
            {role}
          </div>
        ))}
      </div>
    </div>
  );
}
