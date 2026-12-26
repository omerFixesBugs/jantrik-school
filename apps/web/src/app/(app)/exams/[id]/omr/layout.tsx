import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// OMR sheets (exam tools part 3a): the keys, the results, the print and their texts.
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="examOmr">{children}</RouteMessages>;
}
