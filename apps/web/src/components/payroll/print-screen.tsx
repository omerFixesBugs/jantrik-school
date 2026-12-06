'use client';

import type { PayrollPayslipView } from '@jantrik/shared';
import { PrinterIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { usePayrollSetup } from './kit';
import { PayslipDocument } from './payslip';

/**
 * Payslips on paper (A4 portrait, one a page: PB-6): the screen shows them as they print, with a
 * print button and the way back; nothing is kept on the device (the API answers no-store).
 */
export function PayslipPrint({
  payslips,
  backHref,
  backLabel,
}: {
  payslips: PayrollPayslipView[];
  backHref: string;
  backLabel: string;
}) {
  const tCommon = useTranslations('payroll.common');
  const setup = usePayrollSetup();
  return (
    <div className="flex flex-col gap-(--gap)">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link href={backHref} className="text-link text-sm">
          {backLabel}
        </Link>
        <Button
          variant="outline"
          size="sm"
          onClick={() => window.print()}
          data-testid="payroll-print"
        >
          <PrinterIcon aria-hidden />
          {tCommon('print')}
        </Button>
      </div>
      <div className="exam-print print-area flex flex-col gap-6" data-testid="payroll-print-area">
        {payslips.map((p) => (
          <PayslipDocument key={p.id} payslip={p} note={setup.data?.settings.payslipNote} />
        ))}
      </div>
    </div>
  );
}
