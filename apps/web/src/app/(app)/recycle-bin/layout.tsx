import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// The recycle bin (phase 2 item 7a, docs/recycle-bin.md): deleted work kept 30 days, restored by
// owners and admins.
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="recycleBin">{children}</RouteMessages>;
}
