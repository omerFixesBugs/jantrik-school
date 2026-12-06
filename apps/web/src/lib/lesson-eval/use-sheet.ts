'use client';

import type {
  LessonEvalEntryInput,
  LessonEvalEntryResponse,
  LessonEvalSheet,
} from '@jantrik/shared';
import { useEffect, useReducer, useState } from 'react';
import { useAuth } from '@/lib/auth/auth-provider';
import { randomId } from '@/lib/uuid';
import { LessonSheetController } from './sheet-controller';

/** The sheet's rules bound to React: one controller per loaded sheet (a new sheet remounts). */
export function useLessonSheetController(sheet: LessonEvalSheet) {
  const { client, session } = useAuth();
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const [controller] = useState(
    () =>
      new LessonSheetController(sheet, {
        userId: session?.user.id ?? '',
        tenantId: session?.tenant?.id ?? '',
        send: (input: LessonEvalEntryInput) =>
          client.api<LessonEvalEntryResponse>('/lesson-eval/entries', {
            method: 'PUT',
            json: input,
          }),
        newId: randomId,
        onChange: rerender,
      }),
  );
  useEffect(() => {
    controller.start();
    return () => controller.destroy();
  }, [controller]);

  // Warn before leaving with marks the server does not have yet (they stay on the phone).
  const unsent = controller.unsentCount();
  useEffect(() => {
    if (unsent === 0) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsent]);

  return { controller, unsent };
}
