import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// Transport (phase 2 item 5, docs/transport.md): routes, vehicles, a route's stops and students,
// assigning, the driver's print.
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="transport">{children}</RouteMessages>;
}
