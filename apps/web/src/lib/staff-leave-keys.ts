import type { StaffLeaveSummary } from '@jantrik/shared';

// What the sidebar's leave count needs (components/staff-leave/leave-badge.tsx), apart from the
// rest of lib/staff-leave.ts so every page's first load carries only this (docs/design.md →
// Performance budget). lib/staff-leave.ts re-exports both.

/** Query keys: all under 'staff-leave', so one invalidation refreshes every leave screen. */
export const leaveKeys = {
  all: ['staff-leave'] as const,
  summary: (tenant: string | undefined) => ['staff-leave', tenant, 'summary'] as const,
  mine: (tenant: string | undefined, year: number | null) =>
    ['staff-leave', tenant, 'me', year] as const,
  types: (tenant: string | undefined) => ['staff-leave', tenant, 'types'] as const,
  people: (tenant: string | undefined) => ['staff-leave', tenant, 'people'] as const,
  list: (tenant: string | undefined, filter: string) =>
    ['staff-leave', tenant, 'list', filter] as const,
  preview: (tenant: string | undefined, query: string) =>
    ['staff-leave', tenant, 'preview', query] as const,
  register: (tenant: string | undefined, year: number | null) =>
    ['staff-leave', tenant, 'register', year] as const,
  person: (tenant: string | undefined, userId: string, year: number | null) =>
    ['staff-leave', tenant, 'person', userId, year] as const,
  overview: (tenant: string | undefined, month: string) =>
    ['staff-leave', tenant, 'overview', month] as const,
};

/**
 * The menu's count (SL-13): for a decider what waits for them plus their own decisions not
 * opened yet; for anyone else the latter.
 */
export function leaveBadgeCount(
  s: Pick<StaffLeaveSummary, 'isDecider' | 'waiting' | 'unseen'> | undefined,
): number {
  if (!s) return 0;
  return (s.isDecider ? s.waiting : 0) + s.unseen;
}
