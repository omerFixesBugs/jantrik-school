import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// A tablet paired as a kiosk (phase 2 item 9c): pairing and the kiosk, with no login and no app
// shell (src/i18n/route-messages.ts). Never indexed.
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="kioskLogin">{children}</RouteMessages>;
}
