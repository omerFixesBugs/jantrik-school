import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// The books' texts (build program item 3): vouchers, transfers, reports, setup.
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="accounts">{children}</RouteMessages>;
}
