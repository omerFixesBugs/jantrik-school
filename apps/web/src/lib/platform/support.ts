import type { PlatformSupportCount } from '@jantrik/shared';
import { platformApi } from './platform-api';

/**
 * The OPEN count in the platform nav (P2-7b.6). Never on a timer: every platform request renews
 * the session's 30-minute idle time (docs/platform.md → Session), so a poll would keep an
 * unattended tab signed in for the whole 8 hours. It is read when the shell loads, on each page
 * the admin opens (the shell invalidates it), when the window gets focus again, and after the
 * platform's own ticket writes (the ticket page invalidates it).
 */
export const supportCountQuery = {
  queryKey: ['platform-support', 'count'] as const,
  queryFn: () => platformApi<PlatformSupportCount>('/platform/support/count'),
  refetchInterval: false as const,
  refetchIntervalInBackground: false,
  refetchOnWindowFocus: true,
  // Not when the network comes back: a flapping connection would read it again and again.
  refetchOnReconnect: false,
};

/**
 * Pages of a keyset list joined, each row once: a ticket whose last message moved it after the
 * page already loaded comes again on a later page (the first one stays).
 */
export function uniqueById<T extends { id: string }>(pages: readonly (readonly T[])[] | undefined) {
  const seen = new Set<string>();
  const rows: T[] = [];
  for (const row of pages?.flat() ?? []) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    rows.push(row);
  }
  return rows;
}
