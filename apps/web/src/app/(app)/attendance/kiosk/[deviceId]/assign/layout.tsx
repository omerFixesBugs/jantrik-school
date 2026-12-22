import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// Tap to assign (P2-9.17): the cards' words too (the Test reader box, the errors).
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="kioskAssign">{children}</RouteMessages>;
}
