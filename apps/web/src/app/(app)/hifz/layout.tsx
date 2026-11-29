import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// The Hifz tracker's texts (the ustad's day, a student's paras, the overview).
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="hifz">{children}</RouteMessages>;
}
