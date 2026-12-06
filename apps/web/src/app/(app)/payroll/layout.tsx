import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// Payroll's texts (build program item 4): runs, employees, structures, setup, sheet, payslips.
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="payroll">{children}</RouteMessages>;
}
