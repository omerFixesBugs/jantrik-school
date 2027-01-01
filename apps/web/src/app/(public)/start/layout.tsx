import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

// The public sign-up pages (self-serve step 6b): their own texts; no login, no app shell.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('signup');
  return { title: t('title') };
}

export default function Layout({ children }: { children: ReactNode }) {
  return <RouteMessages area="start">{children}</RouteMessages>;
}
