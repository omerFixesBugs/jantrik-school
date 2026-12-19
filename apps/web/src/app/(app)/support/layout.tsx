import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// Support tickets (phase 2 item 7b, docs/platform.md → Support): the list, a new ticket, a thread.
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="support">{children}</RouteMessages>;
}
