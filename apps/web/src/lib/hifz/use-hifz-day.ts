'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { HifzDay, HifzLessonInput, HifzLessonResponse, IsoDate } from '@jantrik/shared';
import { useEffect, useReducer, useState } from 'react';
import { useAuth } from '@/lib/auth/auth-provider';
import { randomId } from '@/lib/uuid';
import { HifzDayController } from './day-controller';

/** GET /hifz/halaqas/:sectionId/day (the date from the server when left out). */
export function useHifzDayQuery(sectionId: string, date?: IsoDate) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: ['hifz-day', session?.tenant?.id, sectionId, date ?? 'today'],
    queryFn: () =>
      client.api<HifzDay>(
        `/hifz/halaqas/${sectionId}/day${date ? `?date=${encodeURIComponent(date)}` : ''}`,
      ),
    // The screen keeps its own state from the first load; a refetch would not replace it.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
}

/** The day's rules bound to React: one controller per loaded day (a new day remounts). */
export function useHifzDayController(day: HifzDay, sectionName: string) {
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const [controller] = useState(
    () =>
      new HifzDayController(day, {
        userId: session?.user.id ?? '',
        tenantId: session?.tenant?.id ?? '',
        sectionName,
        send: async (input: HifzLessonInput) => {
          const res = await client.api<HifzLessonResponse>('/hifz/lessons', {
            method: 'PUT',
            json: input,
          });
          void queryClient.invalidateQueries({ queryKey: ['hifz-halaqas'] });
          void queryClient.invalidateQueries({
            queryKey: ['hifz-student', session?.tenant?.id, input.studentId],
          });
          return res;
        },
        newId: randomId,
        onChange: rerender,
      }),
  );
  useEffect(() => {
    controller.start();
    return () => controller.destroy();
  }, [controller]);

  // Warn before leaving with lessons the server does not have yet (they stay on the phone).
  const unsent = controller.unsentCount();
  useEffect(() => {
    if (unsent === 0) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsent]);

  return { controller, unsent };
}
