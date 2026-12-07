import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// Board registration's texts (src/i18n/route-messages.ts; build program item 7).
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="examBoards">{children}</RouteMessages>;
}
