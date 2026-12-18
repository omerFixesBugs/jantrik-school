import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// The question bank (phase 2 item 2a): its texts.
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="examQuestions">{children}</RouteMessages>;
}
