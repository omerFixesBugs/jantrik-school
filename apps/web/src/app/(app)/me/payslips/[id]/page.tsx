'use client';

import { useQuery } from '@tanstack/react-query';
import type { PayrollPayslipView } from '@jantrik/shared';
import { PrinterIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { LoadError } from '@/components/fees/counter/kit';
import { PageGate } from '@/components/page-gate';
import { payrollKeys, usePayrollError } from '@/components/payroll/kit';
import { PayslipDocument } from '@/components/payroll/payslip';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/lib/auth/auth-provider';

export default function MyPayslipPage() {
  return (
    <PageGate page="myPayslips">
      <MyPayslip />
    </PageGate>
  );
}

/** One of the person's own payslips, as it prints (another's or a draft is "not found"). */
function MyPayslip() {
  const t = useTranslations('payroll.my');
  const tCommon = useTranslations('payroll.common');
  const { client, session } = useAuth();
  const describe = usePayrollError();
  const { id } = useParams<{ id: string }>();
  const payslip = useQuery({
    queryKey: payrollKeys.myPayslip(session?.tenant?.id, id),
    queryFn: () => client.api<PayrollPayslipView>(`/me/payslips/${id}`),
  });
  if (payslip.isPending) return <Skeleton className="h-96 w-full" aria-busy="true" />;
  if (payslip.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(payslip.error)}`}
        onRetry={() => void payslip.refetch()}
      />
    );
  }
  return (
    <div className="flex flex-col gap-(--gap)">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link href="/me/payslips" className="text-link text-sm">
          {t('back')}
        </Link>
        <Button variant="outline" size="sm" onClick={() => window.print()}>
          <PrinterIcon aria-hidden />
          {tCommon('print')}
        </Button>
      </div>
      <div className="exam-print print-area" data-testid="my-payslip">
        <PayslipDocument payslip={payslip.data} />
      </div>
    </div>
  );
}
