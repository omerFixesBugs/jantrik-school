import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

/** The government lists (workload item 4): their own words and the form kit's. */
export default function RosterExportsLayout({ children }: { children: ReactNode }) {
  return <RouteMessages area="rosterExports">{children}</RouteMessages>;
}
