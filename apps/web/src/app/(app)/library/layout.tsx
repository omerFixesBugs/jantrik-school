import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// The library (phase 2 item 4, docs/library.md): catalogue, desk, members, overdue, settings.
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="library">{children}</RouteMessages>;
}
