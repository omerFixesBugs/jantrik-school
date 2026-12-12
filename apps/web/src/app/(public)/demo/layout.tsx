import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// The demo server's "Try Jantrik" page and its inbox (docs/deploy-demo.md): no login, never indexed.
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="demo">{children}</RouteMessages>;
}
