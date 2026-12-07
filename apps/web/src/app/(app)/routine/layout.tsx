import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// The class routine's texts (the weeks, the editor, the setup and the prints; build program item 9).
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="routine">{children}</RouteMessages>;
}
