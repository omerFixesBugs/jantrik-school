'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  LockableModule,
  ModuleTrialRequestView,
  TrialModuleInput,
  TrialModuleResult,
} from '@jantrik/shared';
import { useTranslations } from 'next-intl';
import { useAuth } from '@/lib/auth/auth-provider';
import { moduleName } from '@/lib/module-names';
import { useNavLabel } from '@/lib/nav-label';

export { MODULE_NAV, moduleName, OWN_NAME } from '@/lib/module-names';

/** moduleName in a component. */
export function useModuleName(): (m: LockableModule) => string {
  const t = useTranslations('modules');
  const navLabel = useNavLabel();
  return (m) => moduleName(m, (key) => t(key), navLabel);
}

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

/**
 * PUT /plan/modules (OWNER, self-serve step 4b, SS-4b.8): one module on or off during a self-serve
 * trial; no other module changes. The institute's modules (the sidebar, the gates, /plan) come
 * from the context, read again after, so the page shows the server's state, another owner's or
 * the platform's switches included; so is the trial, which a refusal may have ended. The mutation
 * stays pending until both are read again.
 */
export function useSwitchTrialModule() {
  const { client } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: TrialModuleInput) =>
      client.api<TrialModuleResult>('/plan/modules', { method: 'PUT', json: input }),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ['me-context'] }),
        queryClient.invalidateQueries({ queryKey: ['plan-trial'] }),
      ]),
  });
}
