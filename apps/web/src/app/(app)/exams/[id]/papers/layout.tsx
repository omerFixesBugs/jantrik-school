import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// Question papers (phase 2 item 2b): their texts.
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="examPapers">{children}</RouteMessages>;
}
