import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// Daily lesson evaluation's texts (the sheet and its print; build program item 2).
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="lessonEval">{children}</RouteMessages>;
}
