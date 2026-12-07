import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// Staff leave's texts (build program item 10a): one's own leave, applying, the requests, the
// register and its print, the types.
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="staffLeave">{children}</RouteMessages>;
}
