import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// A subject's books for lesson evaluation (build program item 2): their texts on top of setup's.
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="setupBooks">{children}</RouteMessages>;
}
