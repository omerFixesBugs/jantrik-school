'use client';

import { useLocale } from 'next-intl';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useAuth } from '@/lib/auth/auth-provider';
import { useInvalidateExams } from '@/lib/exams/api';
import { ColumnController } from './column-controller';

/** One small-assessment column on screen. The rules live in ColumnController. */
export function useAssessmentColumn(sectionId: string, subjectId: string, assessmentId: string) {
  const { client, session } = useAuth();
  const invalidate = useInvalidateExams();
  const locale = useLocale() === 'en' ? 'en' : 'bn';
  const [controller] = useState(
    () =>
      new ColumnController({
        api: (path, init) => client.api(path, init),
        userId: session?.user.id ?? '',
        tenantId: session?.tenant?.id ?? '',
        sectionId,
        subjectId,
        assessmentId,
        locale,
        onSaved: () => invalidate(),
      }),
  );

  useEffect(() => {
    controller.start();
    return () => controller.dispose();
  }, [controller]);

  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  // Warn before leaving with marks the server does not have yet (they stay on the phone).
  const unsent = ['local', 'sending', 'retrying', 'conflict', 'roster-changed', 'error'].includes(
    state.sync.kind,
  );
  useEffect(() => {
    if (!unsent) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsent]);

  return { ...state, controller };
}
