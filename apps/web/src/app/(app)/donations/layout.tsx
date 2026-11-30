import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// The donations area's texts (madrasa pack 2a): funds, receipts, statements, closing.
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="donations">{children}</RouteMessages>;
}
