'use client';

import { useQuery } from '@tanstack/react-query';
import type { PayrollPayslipView } from '@jantrik/shared';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { LoadError } from '@/components/fees/counter/kit';
import { PageGate } from '@/components/page-gate';
import { payrollKeys, usePayrollError } from '@/components/payroll/kit';
import { PayslipPrint } from '@/components/payroll/print-screen';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/lib/auth/auth-provider';

/** One payslip on A4 (staff who prepare salaries; a person's own is under /me/payslips). */
export default function PayrollPayslipPrintPage() {
  return (
    <PageGate page="payroll">
      <OnePayslip />
    </PageGate>
  );
}

function OnePayslip() {
  const t = useTranslations('payroll.run');
  const tCommon = useTranslations('payroll.common');
  const { client, session } = useAuth();
  const describe = usePayrollError();
  const { id } = useParams<{ id: string }>();
  const payslip = useQuery({
    queryKey: payrollKeys.payslip(session?.tenant?.id, id),
    queryFn: () => client.api<PayrollPayslipView>(`/payroll/payslips/${id}`),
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
    <PayslipPrint
      payslips={[payslip.data]}
      backHref={`/payroll/runs/${payslip.data.runId}`}
      backLabel={t('back')}
    />
  );
}
