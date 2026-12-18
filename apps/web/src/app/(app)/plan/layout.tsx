import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// The plan page's texts (phase 2 item 1): the trial, the modules, the setup checklist's switch.
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="plan">{children}</RouteMessages>;
}
