'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useAuth } from '@/lib/auth/auth-provider';

/** Every support query starts with this key (the dashboard notice's too). */
export const SUPPORT_KEY = 'support';

/** A support query: keyed by the institute, so another institute's answer is never shown. */
export function useSupportQuery<T>(path: string | null) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: [SUPPORT_KEY, session?.tenant?.id, path],
    queryFn: () => client.api<T>(path!),
    enabled: path !== null,
  });
}

/**
 * After a write (or a read that marked replies seen): every support query is read again, but for
 * `except` (the path just read).
 */
export function useSupportRefresh() {
  const queryClient = useQueryClient();
  return useCallback(
    (except?: string) =>
      void queryClient.invalidateQueries({
        queryKey: [SUPPORT_KEY],
        predicate: (q) => except === undefined || q.queryKey[2] !== except,
      }),
    [queryClient],
  );
}
