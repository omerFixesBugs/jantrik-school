import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// The class diary's texts (the list, the day, the week and its print, the overview; item 10b).
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="diary">{children}</RouteMessages>;
}
