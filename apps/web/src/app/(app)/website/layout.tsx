import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// The website builder (phase 2 item 8c, docs/website.md): the overview, a page's blocks, the
// website's notices, the gallery, the settings and the preview. Nothing here is public.
export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="website">{children}</RouteMessages>;
}
