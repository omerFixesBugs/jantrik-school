import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// The owner's billing page's texts (self-serve step 5a): the plan, the choice, the invoices.
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="billing">{children}</RouteMessages>;
}
