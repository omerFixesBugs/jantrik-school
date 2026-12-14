import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// Importing a device log file: its texts (src/i18n/route-messages.ts).
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="deviceImport">{children}</RouteMessages>;
}
