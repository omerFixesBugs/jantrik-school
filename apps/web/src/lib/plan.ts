'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LockableModule, ModuleTrialRequestView } from '@jantrik/shared';
import { useAuth } from '@/lib/auth/auth-provider';
import type { NavKey } from '@/lib/navigation';

/** Each module's page in the sidebar: its name comes from there (nav.<key>). */
export const MODULE_NAV: Record<LockableModule, NavKey> = {
  ATTENDANCE: 'attendance',
  FEES: 'fees',
  EXAMS: 'exams',
  HIFZ: 'hifz',
  DONATIONS: 'donations',
  BOARDING: 'boarding',
  LESSON_EVAL: 'lessonEval',
  ACCOUNTS: 'accounts',
  PAYROLL: 'payroll',
  DIARY: 'diary',
  ADMISSION_CRM: 'admissionFollowUps',
  LIBRARY: 'library',
  ASSETS: 'assets',
};

const key = (tenantId: string | undefined) => ['plan-module-requests', tenantId];

/** GET /plan/module-requests (OWNER/ADMIN): the open trial requests. */
export function useModuleRequests(enabled = true) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: key(session?.tenant?.id),
    queryFn: () => client.api<ModuleTrialRequestView[]>('/plan/module-requests'),
    enabled: enabled && Boolean(session?.tenant),
  });
}

/** POST /plan/module-requests (OWNER): ask Jantrik for a trial; nothing is switched on. */
export function useRequestTrial() {
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (module: LockableModule) =>
      client.api<ModuleTrialRequestView>('/plan/module-requests', {
        method: 'POST',
        json: { module },
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: key(session?.tenant?.id) }),
  });
}
