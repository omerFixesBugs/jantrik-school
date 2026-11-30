import type { HifzDay, IsoDate } from '@jantrik/shared';

/**
 * GET /hifz/halaqas/:sectionId/day (the server's today when `date` is left out). Fetched again
 * every time the day opens (review round 1 of #53): the screen builds its own state from the load
 * it waits for, so a snapshot from the cache (a lesson heard since, one voided) is never its
 * start. A refetch while it is open changes nothing on screen; a save that meets a newer lesson
 * gets the conflict prompt.
 */
export function hifzDayQueryOptions(
  api: (path: string) => Promise<unknown>,
  tenantId: string | undefined,
  sectionId: string,
  date?: IsoDate,
) {
  return {
    queryKey: ['hifz-day', tenantId, sectionId, date ?? 'today'] as const,
    queryFn: () =>
      api(
        `/hifz/halaqas/${sectionId}/day${date ? `?date=${encodeURIComponent(date)}` : ''}`,
      ) as Promise<HifzDay>,
    refetchOnMount: 'always' as const,
    staleTime: 0,
    refetchOnWindowFocus: false,
  };
}

/**
 * A "today" view (no date picked) is over once the server's today has moved on: a tab left open
 * overnight must not save yesterday's lessons as today's work, so the screen loads the new day.
 */
export function dayIsOver(x: {
  shownDate: IsoDate;
  serverToday: IsoDate | undefined;
  todayView: boolean;
}): boolean {
  return x.todayView && x.serverToday !== undefined && x.serverToday !== x.shownDate;
}
