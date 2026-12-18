'use client';

import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { SetupChecklist } from '@jantrik/shared';
import { useAuth } from '@/lib/auth/auth-provider';

// The setup checklist's data (phase 2 item 1), without the dashboard's words: the plan page uses
// it too (lib/setup-checklist.ts adds the words).

/**
 * GET /setup/checklist (OWNER/ADMIN): the steps worked out on the server (phase 2 item 1). Read
 * again whenever the dashboard opens (staleTime 0): its steps follow what other pages save
 * (students, sections, staff), and their saves do not know about this query.
 */
export function useSetupChecklistData(enabled = true) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: ['setup-checklist', session?.tenant?.id],
    queryFn: () => client.api<SetupChecklist>('/setup/checklist'),
    enabled: enabled && Boolean(session?.tenant),
    staleTime: 0,
  });
}

/**
 * Forget the checklist after the setup wizard moved on or finished, so the dashboard never shows
 * the old "Continue setup" while it reads the checklist again.
 */
export function forgetSetupChecklist(queryClient: QueryClient) {
  queryClient.removeQueries({ queryKey: ['setup-checklist'] });
}

/** PUT /setup/checklist (OWNER): hide the checklist from the dashboard, or show it again. */
export function useHideChecklist() {
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (hidden: boolean) =>
      client.api<SetupChecklist>('/setup/checklist', { method: 'PUT', json: { hidden } }),
    onSuccess: (data) => queryClient.setQueryData(['setup-checklist', session?.tenant?.id], data),
  });
}
