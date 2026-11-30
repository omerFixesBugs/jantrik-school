import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// The public document verification page (sprint 1 P9a): its own texts; no login, no app shell.
// next.config.ts adds Referrer-Policy: no-referrer and X-Robots-Tag: noindex (decision P9-U).
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="verify">{children}</RouteMessages>;
}
