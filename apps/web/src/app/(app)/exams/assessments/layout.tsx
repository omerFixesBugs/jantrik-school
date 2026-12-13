import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// Class tests and other small assessments (FA2): their texts and marks entry's.
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="examAssessments">{children}</RouteMessages>;
}
