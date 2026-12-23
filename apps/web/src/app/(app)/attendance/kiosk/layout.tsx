import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// The card kiosk (phase 2 item 9b-2): its picker, the kiosk and tap to assign
// (src/i18n/route-messages.ts).
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="kiosk">{children}</RouteMessages>;
}
