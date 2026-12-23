'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, type ReactNode } from 'react';
import { AppShell, ShellSkeleton } from '@/components/app-shell';
import { ConnectionScreen } from '@/components/connection-screen';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { isBarePath } from '@/lib/kiosk/bare';
import { useAuth } from '@/lib/auth/auth-provider';
import { NetworkError } from '@/lib/api/errors';
import { useErrorMessage, useMeContext } from '@/lib/hooks';
import { clearRecents } from '@/lib/recents';
import { resetLook } from '@/lib/theme';

/**
 * Protected area. UX routing only — the API is the security boundary:
 * signed out → /login, no institute selected → /select-institute, otherwise the page is bound
 * to the session's institute (sent as X-Jantrik-Tenant) and /me/context is loaded once.
 */
export function AppFrame({ children }: { children: ReactNode }) {
  const { client, status, session, retry } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const t = useTranslations('common');
  const describe = useErrorMessage();
  // The page is bound to the first institute it sees. If the session later moves to another
  // institute, AuthClient blocks the page and shows the "institute changed" dialog instead of
  // following silently.
  const boundTenant =
    client?.getPageTenant() ?? (status === 'signed-in' ? (session?.tenant?.id ?? null) : null);

  useEffect(() => {
    if (status === 'signed-out') {
      // However the session ended (sign-out, expiry, revoked): the palette's recent records and
      // this person's look go (the next person starts from the default).
      clearRecents();
      resetLook();
      router.replace(`/login?next=${encodeURIComponent(pathname)}`);
    } else if (status === 'signed-in' && session && !client.getPageTenant()) {
      if (session.tenant) client.setPageTenant(session.tenant.id);
      else router.replace('/select-institute');
    }
  }, [status, session, client, router, pathname]);

  const context = useMeContext(Boolean(boundTenant));
  // The card kiosk has no shell; once it has the context it keeps running through a failed
  // refetch, as it queues taps while offline (phase 2 item 9b-2, P2-9.9).
  const bare = isBarePath(pathname);
  if (bare && boundTenant && context.data) {
    return (
      <AppShell context={context.data} bare>
        {children}
      </AppShell>
    );
  }

  // The API can't be reached: keep the person signed in and keep trying.
  if (status === 'unreachable') return <ConnectionScreen onRetry={retry} />;
  if (context.isError && context.error instanceof NetworkError) {
    return <ConnectionScreen onRetry={() => void context.refetch()} />;
  }
  if (!boundTenant || context.isPending) {
    return bare ? (
      <main className="flex min-h-svh flex-1 items-center justify-center p-6" aria-busy="true">
        <Skeleton className="rounded-card h-48 w-full max-w-xl" />
      </main>
    ) : (
      <ShellSkeleton />
    );
  }
  if (context.isError) {
    return (
      <main className="flex flex-1 items-center justify-center p-4">
        <Alert variant="destructive" className="max-w-md">
          <AlertDescription className="flex flex-col gap-3">
            {describe(context.error)}
            <Button variant="outline" onClick={() => void context.refetch()}>
              {t('retry')}
            </Button>
          </AlertDescription>
        </Alert>
      </main>
    );
  }
  return <AppShell context={context.data}>{children}</AppShell>;
}
