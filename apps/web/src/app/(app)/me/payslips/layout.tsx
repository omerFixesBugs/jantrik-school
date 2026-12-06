import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// A person's own payslips (build program item 4, PY-3).
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="myPayslips">{children}</RouteMessages>;
}
