import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// The boarding area's texts (madrasa pack 2b): rooms, seats, meals, the kitchen, one boarder.
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="boarding">{children}</RouteMessages>;
}
