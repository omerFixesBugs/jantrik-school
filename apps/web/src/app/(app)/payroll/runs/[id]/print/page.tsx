'use client';

import { useQuery } from '@tanstack/react-query';
import type { PayrollRunView } from '@jantrik/shared';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { LoadError } from '@/components/fees/counter/kit';
import { PageGate } from '@/components/page-gate';
import { payrollKeys, usePayrollError } from '@/components/payroll/kit';
import { PayslipPrint } from '@/components/payroll/print-screen';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/lib/auth/auth-provider';

/** Every issued (and void) payslip of a run, one A4 page each. */
export default function PayrollRunPrintPage() {
  return (
    <PageGate page="payroll">
      <RunPrint />
    </PageGate>
  );
}

function RunPrint() {
  const t = useTranslations('payroll.run');
  const tCommon = useTranslations('payroll.common');
  const { client, session } = useAuth();
  const describe = usePayrollError();
  const { id } = useParams<{ id: string }>();
  const run = useQuery({
    queryKey: payrollKeys.run(session?.tenant?.id, id),
    queryFn: () => client.api<PayrollRunView>(`/payroll/runs/${id}`),
  });
  if (run.isPending) return <Skeleton className="h-96 w-full" aria-busy="true" />;
  if (run.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(run.error)}`}
        onRetry={() => void run.refetch()}
      />
    );
  }
  return (
    <PayslipPrint
      payslips={run.data.payslipList.filter((p) => p.status === 'ISSUED' || p.status === 'VOID')}
      backHref={`/payroll/runs/${id}`}
      backLabel={t('back')}
    />
  );
}
