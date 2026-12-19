import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// The asset register (phase 2 item 6, docs/assets.md): the list, an asset, its QR labels, the
// summary, service due, open problems, a room's list, the settings.
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="assets">{children}</RouteMessages>;
}
