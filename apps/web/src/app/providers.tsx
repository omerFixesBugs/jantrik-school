'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { Toaster } from '@/components/ui/sonner';
import { ApiError } from '@/lib/api/errors';
import { AuthProvider } from '@/lib/auth/auth-provider';

declare global {
  interface Window {
    /** Set once React has hydrated; read by the boot watchdog (boot-watchdog.ts). */
    __jantrikHydrated?: boolean;
  }
}

export function Providers({ children }: { children: ReactNode }) {
  // The platform area (Jantrik's own admins) has its own login, and the public admission form
  // (/apply) needs none: no institute session is restored there (no /auth/refresh call).
  const path = usePathname() ?? '';
  // Nor on the public document verification page (/v, sprint 1 P9a), nor on a tablet paired as
  // a kiosk (/kiosk, phase 2 item 9c: its own login, never a person's session).
  const platform =
    path.startsWith('/platform') ||
    path.startsWith('/apply') ||
    path === '/v' ||
    path.startsWith('/v/') ||
    path === '/kiosk' ||
    path.startsWith('/kiosk/') ||
    // Nor on the sign-up pages and their Terms (self-serve step 6b, SS-6b.8): a CREATED answer's
    // session is the only one /start takes.
    path === '/start' ||
    path.startsWith('/start/') ||
    path === '/terms';
  // The page is alive: tell the boot watchdog, and take down its banner if a slow start showed it.
  useEffect(() => {
    window.__jantrikHydrated = true;
    document.querySelector('[data-testid="boot-failure"]')?.remove();
  }, []);

  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            refetchOnWindowFocus: false,
            // Retry network hiccups, and a short "too many requests" after the wait it asks for;
            // never another 4xx (they won't fix themselves).
            retry: (count, error) => {
              if (error instanceof ApiError && error.status === 429) {
                return count < 2 && (error.retryAfter ?? 60) <= 10;
              }
              return !(error instanceof ApiError && error.status < 500) && count < 2;
            },
            retryDelay: (count, error) =>
              error instanceof ApiError && error.status === 429
                ? ((error.retryAfter ?? 1) + 0.25) * 1000
                : Math.min(1000 * 2 ** count, 30_000),
          },
        },
      }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider inactive={platform}>{children}</AuthProvider>
      <Toaster position="top-center" />
    </QueryClientProvider>
  );
}
