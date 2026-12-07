import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// The madrasa's Hifz settings (build program item 5): their texts on top of setup's.
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="setupHifz">{children}</RouteMessages>;
}
