import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';
import { IS_DEMO } from '@/lib/demo';

// The demo server's "Try Jantrik" page and its inbox (docs/deploy-demo.md): no login, never indexed.
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function Layout({ children }: { children: ReactNode }) {
  // Only the demo server's build has these pages (NEXT_PUBLIC_JANTRIK_DEMO=1).
  if (!IS_DEMO) notFound();
  return <RouteMessages area="demo">{children}</RouteMessages>;
}
