import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// Documents' texts (sprint 1 P8; src/i18n/route-messages.ts).
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="documents">{children}</RouteMessages>;
}
