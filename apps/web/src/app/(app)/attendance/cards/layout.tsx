import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// RFID cards (phase 2 item 9b-1): its texts (src/i18n/route-messages.ts).
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="deviceCards">{children}</RouteMessages>;
}
