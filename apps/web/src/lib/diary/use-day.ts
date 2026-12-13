'use client';

import { useQueryClient } from '@tanstack/react-query';
import type { DiaryDay, DiaryEntryInput, DiaryEntryResponse } from '@jantrik/shared';
import { useEffect, useReducer, useState } from 'react';
import { useAuth } from '@/lib/auth/auth-provider';
import { randomId } from '@/lib/uuid';
import { DiaryDayController } from './day-controller';
import { usePhotoQueue } from './photo-queue';

/** The day's rules bound to React: one controller per loaded day (a new day remounts). */
export function useDiaryDayController(day: DiaryDay) {
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const tenantId = session?.tenant?.id;
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  // The list, the week, the overview and the guardians' pages show what was saved.
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['diary', tenantId, 'sections'] });
    void queryClient.invalidateQueries({ queryKey: ['diary', tenantId, 'week'] });
    void queryClient.invalidateQueries({ queryKey: ['diary', tenantId, 'overview'] });
  };
  const [controller] = useState(
    () =>
      new DiaryDayController(day, {
        userId: session?.user.id ?? '',
        tenantId: tenantId ?? '',
        send: async (input: DiaryEntryInput) => {
          const res = await client.api<DiaryEntryResponse>('/diary/entries', {
            method: 'PUT',
            json: input,
          });
          invalidate();
          return res;
        },
        withdraw: async (id: string, reason: string) => {
          const res = await client.api<DiaryEntryResponse>(`/diary/entries/${id}/withdraw`, {
            method: 'POST',
            json: { reason },
          });
          invalidate();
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

  // Warn before leaving with entries the server does not have yet (they stay on the phone), or
  // photos still waiting to upload (they are lost with the page).
  const unsent = controller.unsentCount();
  const waitingPhotos = usePhotoQueue().items.length;
  useEffect(() => {
    if (unsent + waitingPhotos === 0) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsent, waitingPhotos]);

  return { controller, unsent };
}
